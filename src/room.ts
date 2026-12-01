import { DurableObject } from "cloudflare:workers";
import { cleanAnswer, cleanName, isValidId, normalizeName } from "./validation";

// ルーム 1 つ = Durable Object 1 つ。状態はすべて SQLite に置き、接続ごとの属性は
// WebSocket の attachment に保持する（Hibernation 対応）。

type Role = "participant" | "admin";
type Mark = "correct" | "wrong" | null;
type QuestionStatus = "open" | "published";

/** 接続ごとの属性（serializeAttachment で保持） */
interface Attachment {
  authed: boolean;
  role?: Role;
  clientId?: string;
  pid?: number | null;
  viewRound?: number;
}

interface Question {
  round: number;
  status: QuestionStatus;
}

interface AnswerRow {
  seq: number;
  rank: number;
  pid: number;
  name: string;
  answer: string;
  mark: Mark;
  clientId: string;
}

type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_joined"
  | "invalid_name"
  | "name_taken"
  | "invalid_answer"
  | "not_accepting"
  | "already_submitted"
  | "not_found"
  | "rate_limited"
  | "room_full";

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  bad_request: "不正なリクエストです",
  unauthorized: "この操作は許可されていません",
  not_joined: "名前が登録されていません",
  invalid_name: "名前は 1〜20 文字で入力してください",
  name_taken: "その名前は使われています。別の名前を入力してください",
  invalid_answer: "回答は 1〜200 文字で入力してください",
  not_accepting: "この問題の回答受付は終了しています",
  already_submitted: "回答済みです（送り直しは許可されていません）",
  not_found: "対象が見つかりません",
  rate_limited: "送信が多すぎます。少し待ってから再度お試しください",
  room_full: "満員のため接続できません",
};

/** 独自の切断コード（6.2 節） */
export const CloseCode = {
  unauthorized: 4401,
  roomNotFound: 4404,
  replaced: 4408,
  roomFull: 4409,
  expired: 4410,
  policyViolation: 1008,
} as const;

const HOUR_MS = 60 * 60 * 1000;
const EXPIRE_FIRST_MS = 24 * HOUR_MS; // 作成時の alarm
const EXPIRE_CHECK_MS = 25 * HOUR_MS; // 24h + last_activity_at 更新間引き 1h
const ACTIVITY_THROTTLE_MS = HOUR_MS;
const MAX_PARTICIPANTS = 100;
const MAX_ADMINS = 5;
const MAX_MESSAGE_BYTES = 4096;
const RATE_PER_SEC = 5;
const RATE_BURST = 10;
const RATE_MAX_CONSECUTIVE_VIOLATIONS = 10;
/** ハートビートの文字列（public/common.js と一致させる） */
export const HEARTBEAT_PING = "ping";
export const HEARTBEAT_PONG = "pong";

interface Bucket {
  tokens: number;
  last: number;
  violations: number;
}

type Msg = Record<string, unknown> & { type: string };

/** 配信先（6.3 節） */
interface BroadcastTargets {
  participants: boolean;
  admins: boolean;
  except?: WebSocket;
}

export class Room extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  // レート制限カウンタはメモリ上のみ（ハイバネーションで消えてよい）
  private readonly buckets = new Map<WebSocket, Bucket>();
  private lastActivityCache: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // ハートビート: クライアントの "ping" にはランタイムが "pong" を返す。
    // DO を起こさず、webSocketMessage（レート制限を含む）にも届かない。
    // "ping" は JSON として不正なので、JSON プロトコルのメッセージと衝突しない。
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG));
    // スキーマはルーム作成時（init）にだけ作る。存在しない roomId への接続で
    // ストレージを書き込まないため、コンストラクタでは何もしない。
  }

  // ------------------------------------------------------------------
  // RPC: ルーム作成
  // ------------------------------------------------------------------

  /** ルームを初期化する。既に存在すれば false（roomId 衝突） */
  async init(roomId: string, adminTokenHash: string): Promise<boolean> {
    if (this.roomExists()) return false;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`
        CREATE TABLE meta (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE participants (
          id              INTEGER PRIMARY KEY,
          client_id       TEXT NOT NULL UNIQUE,
          name            TEXT NOT NULL,
          normalized_name TEXT NOT NULL UNIQUE,
          created_at      INTEGER NOT NULL
        );
        CREATE TABLE questions (
          round        INTEGER PRIMARY KEY,
          status       TEXT NOT NULL CHECK (status IN ('open','published')),
          created_at   INTEGER NOT NULL,
          published_at INTEGER
        );
        CREATE TABLE answers (
          seq         INTEGER PRIMARY KEY AUTOINCREMENT,
          round       INTEGER NOT NULL REFERENCES questions(round),
          client_id   TEXT NOT NULL REFERENCES participants(client_id),
          answer      TEXT NOT NULL,
          mark        TEXT CHECK (mark IN ('correct','wrong')),
          submit_id   TEXT NOT NULL,
          received_at INTEGER NOT NULL,
          UNIQUE (round, client_id)
        );
        -- 受理済みの submitId をすべて記録する（古い submitId の遅延再送対策）
        CREATE TABLE IF NOT EXISTS submit_ids (
          round     INTEGER NOT NULL,
          client_id TEXT NOT NULL,
          submit_id TEXT NOT NULL,
          PRIMARY KEY (round, client_id, submit_id)
        );
      `);
      const meta: Array<[string, string]> = [
        ["room_id", roomId],
        ["admin_token_hash", adminTokenHash],
        ["created_at", String(now)],
        ["last_activity_at", String(now)],
        ["allow_resubmit", "0"],
        ["current_round", "1"],
      ];
      for (const [k, v] of meta) {
        this.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?)", k, v);
      }
      this.sql.exec(
        "INSERT INTO questions (round, status, created_at) VALUES (1, 'open', ?)",
        now,
      );
    });
    this.lastActivityCache = now;
    await this.ctx.storage.setAlarm(now + EXPIRE_FIRST_MS);
    return true;
  }

  // ------------------------------------------------------------------
  // WebSocket 受付
  // ------------------------------------------------------------------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Upgrade Required", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ authed: false } satisfies Attachment);
    // FR-26: ルームがなければ受け付けた直後に 4404 で閉じる
    if (!this.roomExists()) {
      server.close(CloseCode.roomNotFound, "room_not_found");
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (!this.consumeRateLimit(ws)) return;

    if (typeof message !== "string") return this.sendError(ws, "bad_request");
    if (
      message.length > MAX_MESSAGE_BYTES ||
      new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES
    ) {
      return this.sendError(ws, "bad_request");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return this.sendError(ws, "bad_request");
    }
    if (!isMsg(parsed)) return this.sendError(ws, "bad_request");
    const msg = parsed;

    if (!this.roomExists()) {
      ws.close(CloseCode.roomNotFound, "room_not_found");
      return;
    }

    const att = getAttachment(ws);
    if (!att.authed) {
      // 接続後最初は必ず hello。それ以外を先に送ると切断する
      if (msg.type !== "hello") {
        ws.close(CloseCode.policyViolation, "hello_required");
        return;
      }
      return this.handleHello(ws, msg);
    }

    this.touchActivity();

    if (att.role === "participant") {
      switch (msg.type) {
        case "join":
          return this.handleJoin(ws, att, msg);
        case "rename":
          return this.handleRename(ws, att, msg);
        case "submit":
          return this.handleSubmit(ws, att, msg);
        case "hello":
          return this.sendError(ws, "bad_request");
        case "publish":
        case "next_question":
        case "set_mark":
        case "set_settings":
        case "get_round":
          return this.sendError(ws, "unauthorized");
        default:
          return this.sendError(ws, "bad_request");
      }
    }

    if (att.role !== "admin") {
      // 認証済みなのにロールが不明な接続は受け付けない
      ws.close(CloseCode.policyViolation, "invalid_role");
      return;
    }

    switch (msg.type) {
      case "publish":
        return this.handlePublish(ws, msg);
      case "next_question":
        return this.handleNextQuestion(ws, msg);
      case "set_mark":
        return this.handleSetMark(ws, msg);
      case "set_settings":
        return this.handleSetSettings(ws, msg);
      case "get_round":
        return this.handleGetRound(ws, att, msg);
      case "hello":
        return this.sendError(ws, "bad_request");
      case "join":
      case "rename":
      case "submit":
        return this.sendError(ws, "unauthorized");
      default:
        return this.sendError(ws, "bad_request");
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.buckets.delete(ws);
    // 休止可能な WebSocket では close への自動応答が返らないため、ここで閉じ返す
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      // すでに閉じている
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.buckets.delete(ws);
  }

  // ------------------------------------------------------------------
  // 有効期限（FR-25）
  // ------------------------------------------------------------------

  async alarm(): Promise<void> {
    if (!this.roomExists()) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const lastActivity = Number(this.getMeta("last_activity_at") ?? "0");
    const expireAt = lastActivity + EXPIRE_CHECK_MS;
    if (Date.now() < expireAt) {
      await this.ctx.storage.setAlarm(expireAt);
      return;
    }
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(CloseCode.expired, "expired");
      } catch {
        // 既に閉じている接続は無視する
      }
    }
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    this.lastActivityCache = null;
    this.buckets.clear();
  }

  // ------------------------------------------------------------------
  // hello（FR-2 / FR-8 / FR-22 / FR-27）
  // ------------------------------------------------------------------

  private async handleHello(ws: WebSocket, msg: Msg): Promise<void> {
    if (msg.role === "admin") {
      const token = msg.adminToken;
      if (typeof token !== "string" || token.length === 0 || token.length > 256) {
        ws.close(CloseCode.unauthorized, "unauthorized");
        return;
      }
      if (!(await this.verifyAdminToken(token))) {
        ws.close(CloseCode.unauthorized, "unauthorized");
        return;
      }
      // 上限判定は await の後、serializeAttachment の直前に同期的に行う。
      // 同時に届いた hello が await 中に並行しても、先に再開した接続の
      // authed: true がここで数えられるため、上限を超えて認証されない。
      if (ws.readyState !== WebSocket.OPEN) return;
      const admins = this.openSockets(ws).filter((s) => {
        const a = getAttachment(s);
        return a.authed && a.role === "admin";
      });
      if (admins.length >= MAX_ADMINS) {
        ws.close(CloseCode.roomFull, "room_full");
        return;
      }
      const att: Attachment = {
        authed: true,
        role: "admin",
        viewRound: this.currentQuestion().round,
      };
      ws.serializeAttachment(att);
      this.touchActivity();
      this.send(ws, this.adminState(att));
      return;
    }

    if (msg.role === "participant") {
      const clientId = msg.clientId;
      if (!isValidId(clientId)) return this.sendError(ws, "bad_request");

      // 同じ clientId の既存接続は上限判定の前に 4408 で閉じて置き換える
      for (const s of this.openSockets(ws)) {
        const a = getAttachment(s);
        if (a.authed && a.role === "participant" && a.clientId === clientId) {
          try {
            s.close(CloseCode.replaced, "replaced");
          } catch {
            // 既に閉じている
          }
        }
      }
      const participants = this.openSockets(ws).filter((s) => {
        const a = getAttachment(s);
        return a.authed && a.role === "participant";
      });
      if (participants.length >= MAX_PARTICIPANTS) {
        ws.close(CloseCode.roomFull, "room_full");
        return;
      }
      const row = this.sql
        .exec<{ id: number }>("SELECT id FROM participants WHERE client_id = ?", clientId)
        .toArray()[0];
      const att: Attachment = {
        authed: true,
        role: "participant",
        clientId,
        pid: row ? row.id : null,
      };
      ws.serializeAttachment(att);
      this.touchActivity();
      this.send(ws, this.participantState(att, this.sharedParticipantView()));
      return;
    }

    this.sendError(ws, "bad_request");
  }

  // ------------------------------------------------------------------
  // 参加者の操作
  // ------------------------------------------------------------------

  private handleJoin(ws: WebSocket, att: Attachment, msg: Msg): void {
    // 登録済みの接続からの join は bad_request（FR-8）
    if (att.pid != null || !att.clientId) return this.sendError(ws, "bad_request");
    const name = cleanName(msg.name);
    if (name === null) return this.sendError(ws, "invalid_name");
    const normalized = normalizeName(name);
    if (this.isNameTaken(normalized, null)) return this.sendError(ws, "name_taken");

    const row = this.sql
      .exec<{ id: number }>(
        "INSERT INTO participants (client_id, name, normalized_name, created_at) VALUES (?, ?, ?, ?) RETURNING id",
        att.clientId,
        name,
        normalized,
        Date.now(),
      )
      .one();
    const next: Attachment = { ...att, pid: row.id };
    ws.serializeAttachment(next);
    this.send(ws, this.participantState(next, this.sharedParticipantView()));
    this.send(ws, { type: "ack", for: "join" });
  }

  private handleRename(ws: WebSocket, att: Attachment, msg: Msg): void {
    if (att.pid == null) return this.sendError(ws, "not_joined");
    const name = cleanName(msg.name);
    if (name === null) return this.sendError(ws, "invalid_name");
    const normalized = normalizeName(name);
    // 自分自身と同じ正規化名（大文字小文字の違いなど）は許可する（FR-11）
    if (this.isNameTaken(normalized, att.pid)) return this.sendError(ws, "name_taken");

    this.sql.exec(
      "UPDATE participants SET name = ?, normalized_name = ? WHERE id = ?",
      name,
      normalized,
      att.pid,
    );
    const shared = this.sharedParticipantView();
    this.send(ws, this.participantState(att, shared));
    this.send(ws, { type: "ack", for: "rename" });
    this.broadcast({
      participants: shared.question.status === "published",
      admins: true,
      except: ws,
    });
  }

  /** FR-13 の順に判定する */
  private handleSubmit(ws: WebSocket, att: Attachment, msg: Msg): void {
    // 1. 名前未登録
    if (att.pid == null || !att.clientId) return this.sendError(ws, "not_joined");
    const { round, submitId } = msg;
    if (!Number.isSafeInteger(round) || !isValidId(submitId)) {
      return this.sendError(ws, "bad_request");
    }
    // 2. 入力検証（FR-14）
    const answer = cleanAnswer(msg.answer);
    if (answer === null) return this.sendError(ws, "invalid_answer");

    // 3. 冪等チェック: この問題で既に受理した submitId なら何も変更せず ack。
    //    最新の回答だけでなく過去に受理した submitId も対象にする（送り直し後に
    //    古い送信の再送が遅れて届いても、新しい回答を上書きしない）。
    const known = this.sql
      .exec(
        "SELECT 1 FROM submit_ids WHERE round = ? AND client_id = ? AND submit_id = ?",
        round as number,
        att.clientId,
        submitId,
      )
      .toArray().length;
    if (known) {
      this.send(ws, this.submitAck(submitId, round as number, att.clientId));
      return;
    }
    const existing = this.sql
      .exec<{ seq: number }>(
        "SELECT seq FROM answers WHERE round = ? AND client_id = ?",
        round as number,
        att.clientId,
      )
      .toArray()[0];

    // 4. 現在の問題でない、または公開済み
    const current = this.currentQuestion();
    if (round !== current.round || current.status !== "open") {
      return this.sendError(ws, "not_accepting");
    }

    // 5. 既存回答あり・送り直し不許可
    if (existing && !this.allowResubmit()) return this.sendError(ws, "already_submitted");

    // 5. 再送信（FR-17）/ 6. 新規挿入。DELETE・INSERT と submitId の記録を同一
    //    トランザクションで実行する（間に await を挟まない）
    const clientId = att.clientId;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      if (existing) this.sql.exec("DELETE FROM answers WHERE seq = ?", existing.seq);
      this.sql.exec(
        "INSERT INTO answers (round, client_id, answer, mark, submit_id, received_at) VALUES (?, ?, ?, NULL, ?, ?)",
        current.round,
        clientId,
        answer,
        submitId,
        now,
      );
      this.sql.exec(
        "INSERT INTO submit_ids (round, client_id, submit_id) VALUES (?, ?, ?)",
        current.round,
        clientId,
        submitId,
      );
    });

    this.send(ws, this.participantState(att, this.sharedParticipantView()));
    this.send(ws, this.submitAck(submitId, current.round, clientId));
    // 受付中は他の参加者には送らない（6.3 節）
    this.broadcast({ participants: false, admins: true });
  }

  // ------------------------------------------------------------------
  // 管理者の操作
  // ------------------------------------------------------------------

  private handlePublish(ws: WebSocket, msg: Msg): void {
    if (!Number.isSafeInteger(msg.round)) return this.sendError(ws, "bad_request");
    const current = this.currentQuestion();
    if (msg.round !== current.round || current.status !== "open") {
      // 状態と合わない要求は何もせず最新状態を返す（FR-4）
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    this.sql.exec(
      "UPDATE questions SET status = 'published', published_at = ? WHERE round = ?",
      Date.now(),
      current.round,
    );
    this.broadcast({ participants: true, admins: true });
  }

  private handleNextQuestion(ws: WebSocket, msg: Msg): void {
    if (!Number.isSafeInteger(msg.fromRound)) return this.sendError(ws, "bad_request");
    const current = this.currentQuestion();
    if (msg.fromRound !== current.round || current.status !== "published") {
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    const nextRound = current.round + 1;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT INTO questions (round, status, created_at) VALUES (?, 'open', ?)",
        nextRound,
        Date.now(),
      );
      this.setMeta("current_round", String(nextRound));
    });
    // 全管理者接続の表示中ラウンドを新しい問題に切り替える（FR-5）
    for (const s of this.authedSockets("admin")) {
      s.serializeAttachment({ ...getAttachment(s), viewRound: nextRound });
    }
    this.broadcast({ participants: true, admins: true });
  }

  private handleSetMark(ws: WebSocket, msg: Msg): void {
    const { seq, mark } = msg;
    if (!Number.isSafeInteger(seq) || !(mark === "correct" || mark === "wrong" || mark === null)) {
      return this.sendError(ws, "bad_request");
    }
    const row = this.sql
      .exec<{ round: number }>("SELECT round FROM answers WHERE seq = ?", seq as number)
      .toArray()[0];
    if (!row) return this.sendError(ws, "not_found");
    this.sql.exec("UPDATE answers SET mark = ? WHERE seq = ?", mark, seq as number);
    const current = this.currentQuestion();
    // 受付中の問題の正誤は参加者に送らない（FR-21）
    this.broadcast({
      participants: current.status === "published" && row.round === current.round,
      admins: true,
    });
  }

  private handleSetSettings(ws: WebSocket, msg: Msg): void {
    if (typeof msg.allowResubmit !== "boolean") return this.sendError(ws, "bad_request");
    this.setMeta("allow_resubmit", msg.allowResubmit ? "1" : "0");
    this.broadcast({ participants: true, admins: true });
  }

  private handleGetRound(ws: WebSocket, att: Attachment, msg: Msg): void {
    const round = msg.round;
    if (!Number.isSafeInteger(round)) return this.sendError(ws, "bad_request");
    const exists = this.sql
      .exec("SELECT 1 FROM questions WHERE round = ?", round as number)
      .toArray().length;
    if (!exists) return this.sendError(ws, "not_found");
    const next: Attachment = { ...att, viewRound: round as number };
    ws.serializeAttachment(next);
    this.send(ws, this.adminState(next));
  }

  // ------------------------------------------------------------------
  // state の組み立て（6.2 節）
  // ------------------------------------------------------------------

  /** 参加者 state のうち接続によらない部分（配信 1 回につき 1 度だけ計算する） */
  private sharedParticipantView(): {
    allowResubmit: boolean;
    question: Question;
    results: AnswerRow[] | null;
  } {
    const question = this.currentQuestion();
    return {
      allowResubmit: this.allowResubmit(),
      question,
      results: question.status === "published" ? this.answersOf(question.round) : null,
    };
  }

  private participantState(
    att: Attachment,
    shared: ReturnType<Room["sharedParticipantView"]>,
  ): Record<string, unknown> {
    const me =
      att.pid != null
        ? (this.sql
            .exec<{ pid: number; name: string }>(
              "SELECT id AS pid, name FROM participants WHERE id = ?",
              att.pid,
            )
            .toArray()[0] ?? null)
        : null;
    const my =
      att.clientId != null
        ? this.sql
            .exec<{ answer: string; submit_id: string }>(
              "SELECT answer, submit_id FROM answers WHERE round = ? AND client_id = ?",
              shared.question.round,
              att.clientId,
            )
            .toArray()[0]
        : undefined;
    const state: Record<string, unknown> = {
      type: "state",
      roomId: this.getMeta("room_id"),
      allowResubmit: shared.allowResubmit,
      me: me ? { pid: me.pid, name: me.name } : null,
      question: shared.question,
      myAnswer: my ? { answer: my.answer, submitId: my.submit_id } : null,
    };
    // 公開済みのときだけ全回答を含める。clientId は含めない（FR-23）
    if (shared.results) {
      state.results = shared.results.map((r) => ({
        rank: r.rank,
        pid: r.pid,
        name: r.name,
        answer: r.answer,
        mark: r.mark,
        mine: r.clientId === att.clientId,
      }));
    }
    return state;
  }

  private adminState(att: Attachment): Record<string, unknown> {
    const current = this.currentQuestion();
    const rounds = this.sql
      .exec<{ round: number; status: QuestionStatus; answerCount: number }>(
        `SELECT q.round AS round, q.status AS status, COUNT(a.seq) AS answerCount
           FROM questions q LEFT JOIN answers a ON a.round = q.round
          GROUP BY q.round ORDER BY q.round`,
      )
      .toArray();
    const viewRound =
      att.viewRound != null && att.viewRound >= 1 && att.viewRound <= current.round
        ? att.viewRound
        : current.round;
    return {
      type: "state",
      roomId: this.getMeta("room_id"),
      allowResubmit: this.allowResubmit(),
      currentRound: current.round,
      rounds,
      viewRound,
      answers: this.answersOf(viewRound).map((r) => ({
        seq: r.seq,
        rank: r.rank,
        pid: r.pid,
        name: r.name,
        answer: r.answer,
        mark: r.mark,
      })),
    };
  }

  /** 問題内の回答をサーバー到着順（seq 昇順）で返す。名前は現在の名前を引く（FR-12） */
  private answersOf(round: number): AnswerRow[] {
    return this.sql
      .exec<{
        seq: number;
        rank: number;
        pid: number;
        name: string;
        answer: string;
        mark: Mark;
        client_id: string;
      }>(
        `SELECT a.seq AS seq,
                ROW_NUMBER() OVER (PARTITION BY a.round ORDER BY a.seq) AS rank,
                p.id AS pid, p.name AS name, a.answer AS answer, a.mark AS mark,
                a.client_id AS client_id
           FROM answers a JOIN participants p ON p.client_id = a.client_id
          WHERE a.round = ?
          ORDER BY a.seq`,
        round,
      )
      .toArray()
      .map((r) => ({
        seq: r.seq,
        rank: r.rank,
        pid: r.pid,
        name: r.name,
        answer: r.answer,
        mark: r.mark,
        clientId: r.client_id,
      }));
  }

  // ------------------------------------------------------------------
  // 配信
  // ------------------------------------------------------------------

  private broadcast(targets: BroadcastTargets): void {
    let shared: ReturnType<Room["sharedParticipantView"]> | null = null;
    for (const s of this.ctx.getWebSockets()) {
      if (s === targets.except || s.readyState !== WebSocket.OPEN) continue;
      const att = getAttachment(s);
      if (!att.authed) continue;
      if (att.role === "admin" && targets.admins) {
        this.send(s, this.adminState(att));
      } else if (att.role === "participant" && targets.participants) {
        shared ??= this.sharedParticipantView();
        this.send(s, this.participantState(att, shared));
      }
    }
  }

  private send(ws: WebSocket, data: unknown): void {
    try {
      ws.send(JSON.stringify(data));
    } catch {
      // 切断済みの接続への送信は無視する
    }
  }

  /** submit の ack。冪等一致のときに端末が状態を合わせられるよう、現在の回答を添える */
  private submitAck(submitId: string, round: number, clientId: string): Record<string, unknown> {
    const my = this.sql
      .exec<{ answer: string; submit_id: string }>(
        "SELECT answer, submit_id FROM answers WHERE round = ? AND client_id = ?",
        round,
        clientId,
      )
      .toArray()[0];
    return {
      type: "ack",
      for: "submit",
      submitId,
      myAnswer: my ? { answer: my.answer, submitId: my.submit_id } : null,
    };
  }

  private sendError(ws: WebSocket, code: ErrorCode): void {
    this.send(ws, { type: "error", code, message: ERROR_MESSAGES[code] });
  }

  // ------------------------------------------------------------------
  // レート制限（FR-28）: トークンバケット、毎秒 5・バースト 10
  // ------------------------------------------------------------------

  private consumeRateLimit(ws: WebSocket): boolean {
    const now = Date.now();
    let b = this.buckets.get(ws);
    if (!b) {
      b = { tokens: RATE_BURST, last: now, violations: 0 };
      this.buckets.set(ws, b);
    }
    b.tokens = Math.min(RATE_BURST, b.tokens + ((now - b.last) / 1000) * RATE_PER_SEC);
    b.last = now;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      b.violations = 0;
      return true;
    }
    b.violations += 1;
    if (b.violations > RATE_MAX_CONSECUTIVE_VIOLATIONS) {
      ws.close(CloseCode.policyViolation, "rate_limited");
      this.buckets.delete(ws);
    } else {
      this.sendError(ws, "rate_limited");
    }
    return false;
  }

  // ------------------------------------------------------------------
  // ストレージ補助
  // ------------------------------------------------------------------

  private roomExists(): boolean {
    return (
      this.sql
        .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
        .toArray().length > 0
    );
  }

  private getMeta(key: string): string | null {
    const row = this.sql
      .exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
      .toArray()[0];
    return row ? row.value : null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  private allowResubmit(): boolean {
    return this.getMeta("allow_resubmit") === "1";
  }

  private currentQuestion(): Question {
    return this.sql
      .exec<{ round: number; status: QuestionStatus }>(
        `SELECT round, status FROM questions
          WHERE round = (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'current_round')`,
      )
      .one();
  }

  private isNameTaken(normalized: string, selfPid: number | null): boolean {
    const row = this.sql
      .exec<{ id: number }>("SELECT id FROM participants WHERE normalized_name = ?", normalized)
      .toArray()[0];
    return row !== undefined && row.id !== selfPid;
  }

  /** 8 章: last_activity_at は前回記録から 1 時間以上経ったときだけ更新する */
  private touchActivity(): void {
    const now = Date.now();
    if (this.lastActivityCache === null) {
      this.lastActivityCache = Number(this.getMeta("last_activity_at") ?? "0");
    }
    if (now - this.lastActivityCache >= ACTIVITY_THROTTLE_MS) {
      this.setMeta("last_activity_at", String(now));
      this.lastActivityCache = now;
    }
  }

  private async verifyAdminToken(token: string): Promise<boolean> {
    const stored = this.getMeta("admin_token_hash");
    if (!stored) return false;
    const presented = await sha256Hex(token);
    const enc = new TextEncoder();
    const a = enc.encode(presented);
    const b = enc.encode(stored);
    if (a.byteLength !== b.byteLength) return false;
    return crypto.subtle.timingSafeEqual(a, b);
  }

  private openSockets(except: WebSocket): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((s) => s !== except && s.readyState === WebSocket.OPEN);
  }

  private authedSockets(role: Role): WebSocket[] {
    return this.ctx.getWebSockets().filter((s) => {
      const a = getAttachment(s);
      return a.authed && a.role === role;
    });
  }
}

function getAttachment(ws: WebSocket): Attachment {
  const a = ws.deserializeAttachment() as Attachment | null;
  return a ?? { authed: false };
}

function isMsg(v: unknown): v is Msg {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    typeof (v as { type?: unknown }).type === "string"
  );
}

/** SHA-256 の 16 進文字列 */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
