// biome-ignore-all lint/correctness/noVoidTypeReturn: void のメソッドで `return this.sendError(...)` として早期に抜ける書き方をそろえて使う
import { DurableObject } from "cloudflare:workers";
import {
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  ROOM_IMAGES_MAX_BYTES,
  ROUND_IMAGE_MAX_BYTES,
  type RoundImageType,
} from "./shared/constants";
import type {
  AckMessage,
  AdminState,
  ErrorCode,
  ErrorMessage,
  Mark,
  ParticipantState,
  Question,
  QuestionStatus,
  Role,
  RoundImage,
} from "./shared/protocol";
import { computeRanking, type Ranking } from "./shared/ranking";
import { cleanAnswer, cleanName, isValidId, normalizeName, sniffImageType } from "./validation";

// ルーム 1 つ = Durable Object 1 つ。状態はすべて SQLite に置き、接続ごとの属性は
// WebSocket の attachment に保持する（Hibernation 対応）。

// 通信のメッセージの型は src/shared/protocol.ts（画面と共有する）。

/** 接続ごとの属性（serializeAttachment で保持） */
interface Attachment {
  authed: boolean;
  role?: Role;
  clientId?: string;
  pid?: number | null;
  viewRound?: number;
  /** 主催者が順位ページを開いている（state に ranking を入れる） */
  watchRanking?: boolean;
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

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  bad_request: "不正なリクエストです",
  unauthorized: "この操作は許可されていません",
  not_joined: "名前が登録されていません",
  invalid_name: "名前は 1〜20 文字で入力してください",
  name_taken: "その名前は使われています。別の名前を入力してください",
  invalid_answer: "回答は 1〜200 文字で入力してください",
  not_accepting: "この問題の回答受付は終了しています",
  stale_epoch: "問題がリセットされたため、この回答は受け付けませんでした",
  reload_required: "問題がリセットされました。ページを読み込み直してから回答してください",
  already_submitted: "回答済みです（送り直しは許可されていません）",
  not_found: "対象が見つかりません",
  rate_limited: "送信が多すぎます。少し待ってから再度お試しください",
  room_full: "満員のため接続できません",
};

/**
 * epoch のない主催者の操作・画像の送信（この機能より前の主催者画面）がリセット後に届いたときの文言
 * （参加者向けの reload_required の文言は「回答してください」で終わるので、主催者には別の文言にする）
 */
export const ADMIN_RELOAD_MESSAGE = "問題がリセットされました。ページを読み込み直してください";

/** 受付中の問題の最終順位を発表している間の送信を断る文言（not_accepting） */
export const RANKING_ANNOUNCED_MESSAGE = "順位の発表中は回答を受け付けていません";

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
/** 問題の画像の送信は 1 ルームにつき 1 分間に 10 回まで */
const IMAGE_UPLOAD_LIMIT = 10;
const IMAGE_UPLOAD_WINDOW_MS = 60 * 1000;

/** ハートビートの文字列（画面と共有する。src/shared/constants.ts） */
export { HEARTBEAT_PING, HEARTBEAT_PONG };

interface Bucket {
  tokens: number;
  last: number;
  violations: number;
}

type Msg = Record<string, unknown> & { type: string };

/**
 * 問題の画像の表。rev は削除しても残し（data を NULL にする）、送り直したら続きの番号にする。
 * 問題のリセットで表を空にしても番号が戻らないよう、それまでの最大の rev を meta の image_rev_floor に残し、
 * 新しく置く画像はその次の番号から始める
 */
const ROUND_IMAGES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS round_images (
    round      INTEGER PRIMARY KEY REFERENCES questions(round),
    rev        INTEGER NOT NULL,
    type       TEXT,
    data       BLOB,
    updated_at INTEGER NOT NULL
  );
`;

/** 画像の送信・削除の結果（Worker が HTTP の応答にする。src/index.ts） */
export type RoundImageWriteResult =
  | { ok: true; image: RoundImage | null }
  | {
      ok: false;
      status: 401 | 403 | 404 | 409 | 412 | 413 | 415 | 429 | 507;
      error:
        | "unauthorized"
        | "forbidden"
        | "not_found"
        | "not_current_round"
        | "stale_epoch"
        | "reload_required"
        | "too_large"
        | "storage_full"
        | "unsupported_type"
        | "rate_limited";
      /** 429 のとき、次に送れるまでの秒数 */
      retryAfter?: number;
    };

/** 画像の送信・削除を断る理由 */
export type ImageWriteDenial = Extract<RoundImageWriteResult, { ok: false }>;

/** 配信する画像 */
export interface StoredRoundImage {
  type: RoundImageType;
  data: ArrayBuffer;
  rev: number;
}

/** 配信先（6.3 節）。admins が "ranking" なら、順位ページを開いている主催者の接続にだけ配る */
interface BroadcastTargets {
  participants: boolean;
  admins: boolean | "ranking";
  except?: WebSocket;
}

export class Room extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  // レート制限カウンタはメモリ上のみ（ハイバネーションで消えてよい）
  private readonly buckets = new Map<WebSocket, Bucket>();
  private lastActivityCache: number | null = null;
  /** 画像の送信時刻（1 分間の回数の制限用。メモリ上のみで、ハイバネーションで消えてよい） */
  private imageUploads: number[] = [];
  /** round_images の表を作ったか（この機能より前に作られたルームには表がないので、最初に使うときに作る） */
  private imageTableReady = false;
  /**
   * 最終順位の控え（メモリ上のみ。ハイバネーションで消えてよい）。順位を変えうる操作（判定・公開・名前の変更・
   * 参加・リセット・失効）で捨て、次に要るときに 1 度だけ計算し直す（受付中の問題への送信などでは作り直さない）
   */
  private rankingCache: Ranking | null = null;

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
        ${ROUND_IMAGES_SCHEMA}
      `);
      const meta: Array<[string, string]> = [
        ["room_id", roomId],
        ["admin_token_hash", adminTokenHash],
        ["created_at", String(now)],
        ["last_activity_at", String(now)],
        // 新しいルームは送り直しを許可して始める（主催者が設定で不許可にできる）。
        // 既存のルームは保存済みの値を使い、値がなければ不許可（allowResubmit()）のまま
        ["allow_resubmit", "1"],
        ["current_round", "1"],
      ];
      for (const [k, v] of meta) {
        this.sql.exec("INSERT INTO meta (key, value) VALUES (?, ?)", k, v);
      }
      this.sql.exec("INSERT INTO questions (round, status, created_at) VALUES (1, 'open', ?)", now);
    });
    this.lastActivityCache = now;
    this.imageTableReady = true;
    await this.ctx.storage.setAlarm(now + EXPIRE_FIRST_MS);
    return true;
  }

  // ------------------------------------------------------------------
  // RPC: 問題の画像（HTTP は src/index.ts が受け、ここでは認証・検証・保存・配信を行う）
  // ------------------------------------------------------------------

  /** 画像を返す。ルーム・問題・画像のどれかがなければ null */
  async getRoundImage(round: number): Promise<StoredRoundImage | null> {
    if (!this.roomExists()) return null;
    this.ensureImageTable();
    const row = this.sql
      .exec<{ type: RoundImageType; data: ArrayBuffer; rev: number }>(
        "SELECT type, data, rev FROM round_images WHERE round = ? AND data IS NOT NULL",
        round,
      )
      .toArray()[0];
    return row ? { type: row.type, data: row.data, rev: row.rev } : null;
  }

  /**
   * 画像の送信を受け付けるかを、本文を受け取る前に判定する（Worker はこれが通ってから本文を読む）。
   * size は Content-Length の値。epoch は画面の state の epoch（?epoch=。省けば null）。
   * 判定の順: ルーム → 認証 → epoch → 問題 → 現在の問題か → 大きさ → ルームの合計 → 回数の制限
   */
  async checkRoundImageUpload(
    round: number,
    token: string | null,
    size: number,
    epoch: number | null,
  ): Promise<ImageWriteDenial | null> {
    const denied = await this.authorizeImageWrite(round, token, epoch);
    if (denied) return denied;
    return this.uploadDenial(round, size, false);
  }

  /**
   * 現在の問題の画像を置き換える。token は Authorization: Bearer の値（なければ null）。
   * 本文を受け取ったあとも checkRoundImageUpload と同じ判定をやり直し（間に状態が変わりうる。本文を受け取る間に
   * 問題がリセットされたら、リセット前に選んだ画像を新しい第1問に付けない）、中身の形式を確かめる
   */
  async putRoundImage(
    round: number,
    token: string | null,
    data: ArrayBuffer,
    epoch: number | null,
  ): Promise<RoundImageWriteResult> {
    const denied = await this.authorizeImageWrite(round, token, epoch);
    if (denied) return denied;
    const bytes = new Uint8Array(data);
    if (bytes.byteLength > ROUND_IMAGE_MAX_BYTES) return { ok: false, status: 413, error: "too_large" };
    const type = sniffImageType(bytes);
    if (type === null) return { ok: false, status: 415, error: "unsupported_type" };
    const rejected = this.uploadDenial(round, bytes.byteLength, true);
    if (rejected) return rejected;
    const now = Date.now();
    const { rev } = this.sql
      .exec<{ rev: number }>(
        `INSERT INTO round_images (round, rev, type, data, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(round) DO UPDATE
             SET rev = rev + 1, type = excluded.type, data = excluded.data, updated_at = excluded.updated_at
         RETURNING rev`,
        round,
        this.imageRevFloor() + 1,
        type,
        data,
        now,
      )
      .one();
    this.broadcast({ participants: true, admins: true });
    return { ok: true, image: { rev } };
  }

  /** 現在の問題の画像を消す（なくても成功）。rev は残し、送り直したら続きの番号にする */
  async deleteRoundImage(round: number, token: string | null, epoch: number | null): Promise<RoundImageWriteResult> {
    const denied = await this.authorizeImageWrite(round, token, epoch);
    if (denied) return denied;
    const changed = this.sql.exec(
      "UPDATE round_images SET type = NULL, data = NULL, updated_at = ? WHERE round = ? AND data IS NOT NULL",
      Date.now(),
      round,
    ).rowsWritten;
    if (changed > 0) this.broadcast({ participants: true, admins: true });
    return { ok: true, image: null };
  }

  /**
   * 送信の大きさ・ルームの合計・回数の制限の判定。受け付けるなら null。
   * record が true なら、受け付けた送信を回数の制限に数える
   */
  private uploadDenial(round: number, size: number, record: boolean): ImageWriteDenial | null {
    if (size > ROUND_IMAGE_MAX_BYTES) return { ok: false, status: 413, error: "too_large" };
    // ルームの画像の合計（置き換える現在の問題の画像は数えない）
    const { total } = this.sql
      .exec<{ total: number }>(
        "SELECT COALESCE(SUM(length(data)), 0) AS total FROM round_images WHERE round != ? AND data IS NOT NULL",
        round,
      )
      .one();
    if (total + size > ROOM_IMAGES_MAX_BYTES) return { ok: false, status: 507, error: "storage_full" };
    const now = Date.now();
    this.imageUploads = this.imageUploads.filter((t) => now - t < IMAGE_UPLOAD_WINDOW_MS);
    if (this.imageUploads.length >= IMAGE_UPLOAD_LIMIT) {
      const oldest = this.imageUploads[0] ?? now;
      const retryAfter = Math.max(1, Math.ceil((oldest + IMAGE_UPLOAD_WINDOW_MS - now) / 1000));
      return { ok: false, status: 429, error: "rate_limited", retryAfter };
    }
    if (record) this.imageUploads.push(now);
    return null;
  }

  /** 画像の送信・削除の共通の判定。許可するなら null */
  private async authorizeImageWrite(
    round: number,
    token: string | null,
    epoch: number | null,
  ): Promise<ImageWriteDenial | null> {
    if (!this.roomExists()) return { ok: false, status: 404, error: "not_found" };
    if (token === null || token.length === 0) return { ok: false, status: 401, error: "unauthorized" };
    // WebSocket の主催者の hello と同じ照合（ハッシュを timingSafeEqual で比べる）
    if (token.length > 256 || !(await this.verifyAdminToken(token))) {
      return { ok: false, status: 403, error: "forbidden" };
    }
    // 照合の await の間に問題が進んだり失効したりしうるので、ここから先は同期的に判定して書き込む
    if (!this.roomExists()) return { ok: false, status: 404, error: "not_found" };
    const currentEpoch = this.epoch();
    // ?epoch= のない送信（この機能より前の画面）は、リセットしていないルーム（epoch 0）でだけ受け付ける。
    // リセット後は読み直しを促す（古い画面は 409 を「現在の問題だけ」と出すので、409 にはしない）
    if (epoch === null && currentEpoch !== 0) return { ok: false, status: 412, error: "reload_required" };
    // 画面が見ていた問題が、リセットでなくなっている
    if (epoch !== null && epoch !== currentEpoch) return { ok: false, status: 409, error: "stale_epoch" };
    const exists = this.sql.exec("SELECT 1 FROM questions WHERE round = ?", round).toArray().length;
    if (!exists) return { ok: false, status: 404, error: "not_found" };
    // 画像を変えられるのは現在の問題だけ（過去の問題の画像は読むだけ）
    if (round !== this.currentQuestion().round) return { ok: false, status: 409, error: "not_current_round" };
    this.ensureImageTable();
    this.touchActivity();
    return null;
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
    if (message.length > MAX_MESSAGE_BYTES || new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) {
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
        case "reset_rounds":
        case "announce_ranking":
        case "end_ranking_announcement":
        case "watch_ranking":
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
      case "reset_rounds":
        return this.handleResetRounds();
      case "announce_ranking":
        return this.handleAnnounceRanking(ws, msg);
      case "end_ranking_announcement":
        return this.handleEndRankingAnnouncement(ws, msg);
      case "watch_ranking":
        return this.handleWatchRanking(ws, att, msg);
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
    // 問題の画像（round_images）もここで一緒に消える
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    this.lastActivityCache = null;
    this.buckets.clear();
    this.imageUploads = [];
    this.imageTableReady = false;
    this.rankingCache = null;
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
        // 順位ページを開いたまま再接続した
        watchRanking: msg.watchRanking === true,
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
    this.rankingCache = null;
    const next: Attachment = { ...att, pid: row.id };
    ws.serializeAttachment(next);
    this.send(ws, this.participantState(next, this.sharedParticipantView()));
    this.send(ws, { type: "ack", for: "join" });
    // 参加者は順位の対象なので、順位ページを開いている主催者と、発表中なら参加者にも配る
    this.broadcast({ participants: this.rankingAnnounced(), admins: "ranking", except: ws });
  }

  private handleRename(ws: WebSocket, att: Attachment, msg: Msg): void {
    if (att.pid == null) return this.sendError(ws, "not_joined");
    const name = cleanName(msg.name);
    if (name === null) return this.sendError(ws, "invalid_name");
    const normalized = normalizeName(name);
    // 自分自身と同じ正規化名（大文字小文字の違いなど）は許可する（FR-11）
    if (this.isNameTaken(normalized, att.pid)) return this.sendError(ws, "name_taken");

    this.sql.exec("UPDATE participants SET name = ?, normalized_name = ? WHERE id = ?", name, normalized, att.pid);
    this.rankingCache = null;
    const shared = this.sharedParticipantView();
    this.send(ws, this.participantState(att, shared));
    this.send(ws, { type: "ack", for: "rename" });
    this.broadcast({
      // 発表中は順位の名前も変わる
      participants: shared.question.status === "published" || shared.ranking !== null,
      admins: true,
      except: ws,
    });
  }

  /** FR-13 の順に判定する */
  private handleSubmit(ws: WebSocket, att: Attachment, msg: Msg): void {
    // 1. 名前未登録
    if (att.pid == null || !att.clientId) return this.sendError(ws, "not_joined");
    const { round, submitId } = msg;
    const epoch = msg.epoch;
    if (!Number.isSafeInteger(round) || !isValidId(submitId) || (epoch !== undefined && !Number.isSafeInteger(epoch))) {
      return this.sendError(ws, "bad_request");
    }
    const currentEpoch = this.epoch();
    // epoch のない submit（この機能より前の画面）は、リセットしていないルーム（epoch 0）でだけ受け付ける。
    // リセット後は、その画面が出すお知らせ（msg.message）で読み直しを促す
    if (epoch === undefined && currentEpoch !== 0) return this.sendError(ws, "reload_required");
    // リセット前の問題への回答（リセットと行き違った送信や、その遅れた再送）は、新しい問題に入れない。
    // 画面はリセットの state で送信中を片づけているので、この応答では何も出さない
    if (epoch !== undefined && epoch !== currentEpoch) return this.sendError(ws, "stale_epoch");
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
      .exec<{ seq: number }>("SELECT seq FROM answers WHERE round = ? AND client_id = ?", round as number, att.clientId)
      .toArray()[0];

    // 4. 現在の問題でない、または公開済み。受付中でも、最終順位の発表中は受け付けない
    //    （発表は回答のない受付中の問題でだけ始められる。発表と送信は await を挟まず 1 件ずつ処理するので、
    //    送信が先なら発表が断り、発表が先ならここで断る）
    const current = this.currentQuestion();
    if (round !== current.round || current.status !== "open") {
      return this.sendError(ws, "not_accepting");
    }
    if (this.rankingAnnounced()) return this.sendError(ws, "not_accepting", RANKING_ANNOUNCED_MESSAGE);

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

  /**
   * 主催者の操作（publish・next_question・set_mark・get_round・announce_ranking・end_ranking_announcement）の epoch を確かめる。
   * 整数でなければ bad_request。省いた操作（この機能より前の画面）は、リセットしていないルーム（epoch 0）では通し、
   * リセット後は reload_required で読み直しを促す。今の epoch と違えば（問題のリセットと行き違った操作）何も変えず、
   * お知らせも出さずに最新の state を返す。どれかで応答したら true
   */
  private rejectStaleAdminOp(ws: WebSocket, msg: Msg): boolean {
    const epoch = msg.epoch;
    if (epoch !== undefined && !Number.isSafeInteger(epoch)) {
      this.sendError(ws, "bad_request");
      return true;
    }
    const current = this.epoch();
    if (epoch === undefined) {
      if (current === 0) return false;
      this.sendError(ws, "reload_required", ADMIN_RELOAD_MESSAGE);
      return true;
    }
    if (epoch === current) return false;
    this.send(ws, this.adminState(getAttachment(ws)));
    return true;
  }

  private handlePublish(ws: WebSocket, msg: Msg): void {
    if (this.rejectStaleAdminOp(ws, msg)) return;
    if (!Number.isSafeInteger(msg.round)) return this.sendError(ws, "bad_request");
    const current = this.currentQuestion();
    // 状態と合わない要求は何もせず最新状態を返す（FR-4）。受付中の問題の最終順位を発表している間も公開しない
    // （発表を終えてから公開する）
    if (msg.round !== current.round || current.status !== "open" || this.rankingAnnounced()) {
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    this.sql.exec(
      "UPDATE questions SET status = 'published', published_at = ? WHERE round = ?",
      Date.now(),
      current.round,
    );
    this.rankingCache = null;
    this.broadcast({ participants: true, admins: true });
  }

  private handleNextQuestion(ws: WebSocket, msg: Msg): void {
    if (this.rejectStaleAdminOp(ws, msg)) return;
    if (!Number.isSafeInteger(msg.fromRound)) return this.sendError(ws, "bad_request");
    const current = this.currentQuestion();
    if (msg.fromRound !== current.round || current.status !== "published") {
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    const nextRound = current.round + 1;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO questions (round, status, created_at) VALUES (?, 'open', ?)", nextRound, Date.now());
      this.setMeta("current_round", String(nextRound));
      // 最終順位の発表は次の問題を始めると消える（参加者の画面は回答に戻る）
      this.sql.exec("DELETE FROM meta WHERE key = 'ranking_announced'");
    });
    // 全管理者接続の表示中ラウンドを新しい問題に切り替える（FR-5）
    for (const s of this.authedSockets("admin")) {
      s.serializeAttachment({ ...getAttachment(s), viewRound: nextRound });
    }
    this.broadcast({ participants: true, admins: true });
  }

  private handleSetMark(ws: WebSocket, msg: Msg): void {
    if (this.rejectStaleAdminOp(ws, msg)) return;
    const { seq, mark } = msg;
    if (!Number.isSafeInteger(seq) || !(mark === "correct" || mark === "wrong" || mark === null)) {
      return this.sendError(ws, "bad_request");
    }
    const row = this.sql
      .exec<{ round: number; status: QuestionStatus }>(
        "SELECT a.round AS round, q.status AS status FROM answers a JOIN questions q ON q.round = a.round WHERE a.seq = ?",
        seq as number,
      )
      .toArray()[0];
    if (!row) return this.sendError(ws, "not_found");
    this.sql.exec("UPDATE answers SET mark = ? WHERE seq = ?", mark, seq as number);
    // 順位は公開済みの問題だけで数えるので、受付中の問題の判定では変わらない
    if (row.status === "published") this.rankingCache = null;
    const current = this.currentQuestion();
    // 受付中の問題の正誤は参加者に送らない（FR-21）。発表中は、公開済みの問題の判定なら順位が変わりうるので送る
    this.broadcast({
      participants:
        (current.status === "published" && row.round === current.round) ||
        (row.status === "published" && this.rankingAnnounced()),
      admins: true,
    });
  }

  private handleSetSettings(ws: WebSocket, msg: Msg): void {
    if (typeof msg.allowResubmit !== "boolean") return this.sendError(ws, "bad_request");
    this.setMeta("allow_resubmit", msg.allowResubmit ? "1" : "0");
    this.broadcast({ participants: true, admins: true });
  }

  /**
   * 問題のリセット: すべての問題の回答・正誤（answers）・受理済みの submitId・画像を消し、第1問（受付中）から始める。
   * 参加者・roomId・主催者トークン・送り直しの設定・有効期限（created_at・last_activity_at・alarm）は残す。
   * epoch を 1 増やし、リセット前の submit を受け付けないようにする。answers の seq は AUTOINCREMENT なので
   * 番号は戻らず、リセット前の画面からの set_mark が新しい回答に当たることはない
   */
  private handleResetRounds(): void {
    this.ensureImageTable();
    this.ctx.storage.transactionSync(() => {
      // 画像の rev はリセットのあとも戻さない（GET の ?v=rev は 1 年 immutable でキャッシュさせているため）
      const { maxRev } = this.sql
        .exec<{ maxRev: number }>("SELECT COALESCE(MAX(rev), 0) AS maxRev FROM round_images")
        .one();
      this.setMeta("image_rev_floor", String(Math.max(this.imageRevFloor(), maxRev)));
      this.rankingCache = null;
      this.sql.exec("DELETE FROM answers");
      this.sql.exec("DELETE FROM submit_ids");
      this.sql.exec("DELETE FROM round_images");
      this.sql.exec("DELETE FROM questions");
      this.sql.exec("INSERT INTO questions (round, status, created_at) VALUES (1, 'open', ?)", Date.now());
      this.setMeta("current_round", "1");
      this.setMeta("epoch", String(this.epoch() + 1));
      this.sql.exec("DELETE FROM meta WHERE key = 'ranking_announced'");
    });
    // 主催者の全接続の表示中の問題を第1問に戻す（次の問題へ進めたときと同じ）
    for (const s of this.authedSockets("admin")) {
      s.serializeAttachment({ ...getAttachment(s), viewRound: 1 });
    }
    this.broadcast({ participants: true, admins: true });
  }

  /**
   * 最終順位を参加者に発表する（epoch は publish などと同じ扱い）。集計は公開済みの問題だけ。
   * 発表できるのは、round が現在の問題と一致し、現在の問題が公開済みか、受付中で回答が 1 件もなく公開済みの問題が
   * 1 問以上あるとき。受付中の問題の発表中は、その問題への回答を断り、公開もしない（発表を終えるまで）。
   * 状態と合わない要求は何もせず最新の state を返す（next_question の fromRound と同じ）
   */
  private handleAnnounceRanking(ws: WebSocket, msg: Msg): void {
    if (this.rejectStaleAdminOp(ws, msg)) return;
    if (!Number.isSafeInteger(msg.round)) return this.sendError(ws, "bad_request");
    const current = this.currentQuestion();
    if (msg.round !== current.round || !(current.status === "published" || this.canAnnounceWhileOpen(current.round))) {
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    this.setMeta("ranking_announced", "1");
    this.broadcast({ participants: true, admins: true });
  }

  /** 受付中の問題（round）に回答が 1 件もなく、公開済みの問題が 1 問以上ある（その問題を数えずに発表できる） */
  private canAnnounceWhileOpen(round: number): boolean {
    const { answers, published } = this.sql
      .exec<{ answers: number; published: number }>(
        `SELECT (SELECT COUNT(*) FROM answers WHERE round = ?) AS answers,
                (SELECT COUNT(*) FROM questions WHERE status = 'published') AS published`,
        round,
      )
      .one();
    return answers === 0 && published > 0;
  }

  /**
   * 最終順位の発表を終える（epoch は publish などと同じ扱い）。参加者の画面は、受付中ならその問題の回答に、
   * 公開済みならその問題の結果に戻る。round（終える発表の、主催者の画面の現在の問題）が現在の問題と違う
   * （別の画面で終えて次の問題へ進み、発表し直したあとに届いた古い終了）か、発表していなければ、
   * 何もせず最新の state を返す
   */
  private handleEndRankingAnnouncement(ws: WebSocket, msg: Msg): void {
    if (this.rejectStaleAdminOp(ws, msg)) return;
    if (!Number.isSafeInteger(msg.round)) return this.sendError(ws, "bad_request");
    if (msg.round !== this.currentQuestion().round || !this.rankingAnnounced()) {
      this.send(ws, this.adminState(getAttachment(ws)));
      return;
    }
    this.sql.exec("DELETE FROM meta WHERE key = 'ranking_announced'");
    this.broadcast({ participants: true, admins: true });
  }

  /** 順位ページを開いた・閉じた（その接続の state にだけ問ごとの順位を含む ranking を入れる） */
  private handleWatchRanking(ws: WebSocket, att: Attachment, msg: Msg): void {
    if (typeof msg.watching !== "boolean") return this.sendError(ws, "bad_request");
    const next: Attachment = { ...att, watchRanking: msg.watching };
    ws.serializeAttachment(next);
    this.send(ws, this.adminState(next));
  }

  private handleGetRound(ws: WebSocket, att: Attachment, msg: Msg): void {
    // リセットと行き違った問題切替は、表示中の問題を変えずに今の state を返す（なくなった問題の not_found を出さない）
    if (this.rejectStaleAdminOp(ws, msg)) return;
    const round = msg.round;
    if (!Number.isSafeInteger(round)) return this.sendError(ws, "bad_request");
    const exists = this.sql.exec("SELECT 1 FROM questions WHERE round = ?", round as number).toArray().length;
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
    ranking: Ranking | null;
    epoch: number;
    allowResubmit: boolean;
    question: Question;
    image: RoundImage | null;
    results: AnswerRow[] | null;
  } {
    const question = this.currentQuestion();
    return {
      ranking: this.rankingAnnounced() ? this.roomRanking() : null,
      epoch: this.epoch(),
      allowResubmit: this.allowResubmit(),
      question,
      image: this.imageOf(question.round),
      results: question.status === "published" ? this.answersOf(question.round) : null,
    };
  }

  private participantState(att: Attachment, shared: ReturnType<Room["sharedParticipantView"]>): ParticipantState {
    const me =
      att.pid != null
        ? (this.sql
            .exec<{ pid: number; name: string }>("SELECT id AS pid, name FROM participants WHERE id = ?", att.pid)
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
    const state: ParticipantState = {
      type: "state",
      roomId: this.roomIdValue(),
      epoch: shared.epoch,
      allowResubmit: shared.allowResubmit,
      me: me ? { pid: me.pid, name: me.name } : null,
      question: shared.question,
      myAnswer: my ? { answer: my.answer, submitId: my.submit_id } : null,
      image: shared.image,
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
    // 発表中だけ。他人の問ごとの順位や内訳は入れない（順位・同率・名前・自分の行か）
    if (shared.ranking) {
      state.ranking = {
        rounds: shared.ranking.rounds,
        rows: shared.ranking.rows.map((r) => ({
          rank: r.rank,
          tied: r.tied,
          name: r.name,
          mine: att.pid != null && r.pid === att.pid,
        })),
      };
    }
    return state;
  }

  private adminState(att: Attachment): AdminState {
    const current = this.currentQuestion();
    const rounds = this.sql
      .exec<{ round: number; status: QuestionStatus; answerCount: number }>(
        `SELECT q.round AS round, q.status AS status, COUNT(a.seq) AS answerCount
           FROM questions q LEFT JOIN answers a ON a.round = q.round
          GROUP BY q.round ORDER BY q.round`,
      )
      .toArray();
    const viewRound =
      att.viewRound != null && att.viewRound >= 1 && att.viewRound <= current.round ? att.viewRound : current.round;
    return {
      type: "state",
      roomId: this.roomIdValue(),
      epoch: this.epoch(),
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
      image: this.imageOf(viewRound),
      rankingAnnounced: this.rankingAnnounced(),
      ...(att.watchRanking ? { ranking: this.roomRanking() } : {}),
    };
  }

  /** ルームの最終順位（公開済みの問題・全参加者・今の名前）。控えがあればそれを返す */
  private roomRanking(): Ranking {
    this.rankingCache ??= this.computeRoomRanking();
    return this.rankingCache;
  }

  private computeRoomRanking(): Ranking {
    const participants = this.sql
      .exec<{ pid: number; name: string }>("SELECT id AS pid, name FROM participants ORDER BY id")
      .toArray();
    const published = this.sql
      .exec<{ round: number }>("SELECT round FROM questions WHERE status = 'published' ORDER BY round")
      .toArray()
      .map((r) => r.round);
    const answers = this.sql
      .exec<{ round: number; pid: number; seq: number; mark: Mark }>(
        `SELECT a.round AS round, p.id AS pid, a.seq AS seq, a.mark AS mark
           FROM answers a
           JOIN participants p ON p.client_id = a.client_id
           JOIN questions q ON q.round = a.round AND q.status = 'published'
          WHERE a.mark = 'correct'`,
      )
      .toArray();
    return computeRanking(participants, answers, published);
  }

  private rankingAnnounced(): boolean {
    return this.getMeta("ranking_announced") === "1";
  }

  /** 問題の画像の情報（なければ null） */
  private imageOf(round: number): RoundImage | null {
    this.ensureImageTable();
    const row = this.sql
      .exec<{ rev: number }>("SELECT rev FROM round_images WHERE round = ? AND data IS NOT NULL", round)
      .toArray()[0];
    return row ? { rev: row.rev } : null;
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
      if (att.role === "admin" && (targets.admins === true || (targets.admins === "ranking" && att.watchRanking))) {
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
  private submitAck(submitId: string, round: number, clientId: string): AckMessage {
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

  /** エラーを送る。message を渡せば、その code の既定の文言の代わりに使う */
  private sendError(ws: WebSocket, code: ErrorCode, message = ERROR_MESSAGES[code]): void {
    const error: ErrorMessage = { type: "error", code, message };
    this.send(ws, error);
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

  /** round_images の表がなければ作る（ルームがあるときだけ呼ぶ） */
  private ensureImageTable(): void {
    if (this.imageTableReady) return;
    this.sql.exec(ROUND_IMAGES_SCHEMA);
    this.imageTableReady = true;
  }

  private roomExists(): boolean {
    return this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray().length > 0;
  }

  /** state に載せる roomId（state はルームがあるときだけ送るので、必ず値がある） */
  private roomIdValue(): string {
    return this.getMeta("room_id") ?? "";
  }

  private getMeta(key: string): string | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? row.value : null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }

  /** 送り直しの設定。値がない（保存されていない）ときは不許可として扱う */
  private allowResubmit(): boolean {
    return this.getMeta("allow_resubmit") === "1";
  }

  /** 問題のリセットの世代番号。meta になければ（リセットしていない・この機能より前のルーム）0 */
  private epoch(): number {
    return Number(this.getMeta("epoch") ?? "0");
  }

  /** 新しく置く画像の rev はこの次から（リセット前の最大の rev。meta になければ 0） */
  private imageRevFloor(): number {
    return Number(this.getMeta("image_rev_floor") ?? "0");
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
    return this.ctx.getWebSockets().filter((s) => s !== except && s.readyState === WebSocket.OPEN);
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
  return typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as { type?: unknown }).type === "string";
}

/** SHA-256 の 16 進文字列 */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
