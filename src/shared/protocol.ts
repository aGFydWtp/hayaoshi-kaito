// サーバー（Worker・Durable Object）と画面で共有する通信の型。
// 実行時のコードは持たない（型だけ）ので、Worker・画面のどちらから import しても中身は増えない。
// src/room.ts は送るメッセージ（state・ack・error）をこの型で組み立てる。受け取るメッセージの検証は room.ts が実行時に行う。

// ------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------

/** POST /api/rooms → 201 */
export interface CreateRoomResponse {
  roomId: string;
  /** 主催者トークン。主催者 URL のフラグメントにだけ置き、サーバーへは WebSocket の hello と画像の送信・削除（Authorization ヘッダ）でだけ送る */
  adminToken: string;
}

/** /api/* のエラー応答 */
export interface ApiErrorResponse {
  error:
    | "method_not_allowed"
    | "not_found"
    | "room_creation_failed"
    // 問題の画像（下の RoundImageResponse）
    | "bad_request"
    | "unauthorized"
    | "forbidden"
    | "not_current_round"
    | "length_required"
    | "too_large"
    | "storage_full"
    | "unsupported_type"
    | "rate_limited"
    | "stale_epoch"
    | "reload_required";
  /** 画面にそのまま出せる文言（reload_required のときだけ） */
  message?: string;
}

/**
 * 問題の画像: /api/rooms/{roomId}/rounds/{round}/image
 * - PUT（本文は画像のバイト列そのまま。Content-Type は image/jpeg・image/png・image/webp。
 *   ?epoch= に画面の state の epoch を付ける。今の epoch と違えば 409 stale_epoch、整数でなければ 400。
 *   省いた送信は、リセットしていないルームでは受け付け、リセット後は 412 reload_required（message 付き））
 *   → 200 RoundImageResponse。主催者トークンを Authorization: Bearer で送る。
 *   変更できるのは現在の問題だけ（過去の問題は 409 not_current_round）。上限は ROUND_IMAGE_MAX_BYTES（413 too_large）。
 *   中身が JPEG・PNG・WebP でなければ 415 unsupported_type。1 ルームにつき 1 分間に 10 回まで（429 rate_limited）。
 *   ルームの画像の合計が ROOM_IMAGES_MAX_BYTES を超えるなら 507 storage_full。
 *   Authorization がなければ本文を読まずに 401、トークンなどの判定も本文を読む前に行う
 * - DELETE → 200 RoundImageResponse（image: null）。認証・現在の問題・?epoch= の条件は PUT と同じ
 * - GET → 画像のバイト列（中身から判定した Content-Type）。画像がなければ 404。
 *   ?v={rev} が今の rev と一致すれば 1 年 immutable でキャッシュさせる
 * 送信・削除のあとは、サーバーが全接続へ state を配る（state の image が変わる）
 */
export interface RoundImageResponse {
  image: RoundImage | null;
}

/**
 * 問題の画像の情報。rev は問題ごとに送信のたびに増える（削除しても戻らない。問題のリセットのあとも、
 * リセット前のどの rev よりも大きい番号から続ける）。画像の URL の ?v= に使う
 */
export interface RoundImage {
  rev: number;
}

// ------------------------------------------------------------------
// WebSocket: 共通
// ------------------------------------------------------------------

export type Role = "participant" | "admin";
export type Mark = "correct" | "wrong" | null;
export type QuestionStatus = "open" | "published";

export interface Question {
  round: number;
  status: QuestionStatus;
}

/** ハートビート（JSON ではない文字列のフレーム） */
export type HeartbeatPing = "ping";
export type HeartbeatPong = "pong";

/** 独自の切断コード（6.2 節）。値は src/room.ts の CloseCode と一致させる */
export type FatalCloseCode = 4401 | 4404 | 4408 | 4409 | 4410;

// ------------------------------------------------------------------
// WebSocket: 画面 → サーバー
// ------------------------------------------------------------------

export type HelloMessage =
  | { type: "hello"; role: "participant"; clientId: string }
  /** watchRanking: 順位ページを開いたまま（再）接続した（watch_ranking: true と同じ） */
  | { type: "hello"; role: "admin"; adminToken: string; watchRanking?: boolean };

export type ParticipantMessage =
  | { type: "join"; name: string }
  | { type: "rename"; name: string }
  /**
   * epoch は回答を書いたときの state の epoch。今の epoch と違えば受け付けない（error: stale_epoch）。
   * 省いた submit（この機能より前の画面）は、リセットしていないルームでは受け付け、リセット後は reload_required で断る
   */
  | { type: "submit"; round: number; answer: string; submitId: string; epoch: number };

/**
 * 主催者の操作。publish・next_question・set_mark・get_round・announce_ranking・end_ranking_announcement の epoch は
 * 画面の state の epoch（省くと 0）。
 * 今の epoch と違えば（問題のリセットと行き違った操作）何も変えず、エラーも出さずに最新の state を返す
 */
export type AdminMessage =
  | { type: "publish"; round: number; epoch: number }
  | { type: "next_question"; fromRound: number; epoch: number }
  | { type: "set_mark"; seq: number; mark: Mark; epoch: number }
  | { type: "set_settings"; allowResubmit: boolean }
  | { type: "get_round"; round: number; epoch: number }
  /** 問題のリセット: すべての問題の回答・正誤・画像を消して第1問（受付中）から始める。参加者・ルーム・設定は残す */
  | { type: "reset_rounds" }
  /**
   * 最終順位を参加者に発表する。集計は公開済みの問題だけ。round が現在の問題と一致し、現在の問題が公開済みか、
   * 受付中で回答が 1 件もなく公開済みの問題が 1 問以上あるときだけ発表し、合わなければ何もせずに最新の state を返す。
   * 受付中の問題の発表中は、その問題への submit を not_accepting で断り、publish も何もしない。
   * 発表は end_ranking_announcement・「次の問題」・問題のリセットで消える。epoch は publish などと同じ扱い
   */
  | { type: "announce_ranking"; round: number; epoch: number }
  /**
   * 最終順位の発表を終える。参加者の画面は、受付中ならその問題の回答に、公開済みならその問題の結果に戻る。
   * round は終える発表の問題（主催者の画面の現在の問題）。現在の問題と違えば（別の画面で終えて次の問題で
   * 発表し直したあとに届いた古い終了）、または発表していなければ、何もせずに最新の state を返す。
   * epoch は publish などと同じ扱い
   */
  | { type: "end_ranking_announcement"; round: number; epoch: number }
  /** 順位ページを開いた・閉じた。開いている接続の state にだけ ranking（問ごとの順位を含む）を入れる */
  | { type: "watch_ranking"; watching: boolean };

export type ClientMessage = HelloMessage | ParticipantMessage | AdminMessage;

// ------------------------------------------------------------------
// WebSocket: サーバー → 画面
// ------------------------------------------------------------------

export interface MyAnswer {
  answer: string;
  submitId: string;
}

/** 公開後に参加者へ送る 1 行（clientId は含めない。FR-23） */
export interface ResultRow {
  rank: number;
  pid: number;
  name: string;
  answer: string;
  mark: Mark;
  mine: boolean;
}

export interface ParticipantState {
  type: "state";
  roomId: string;
  /** 問題のリセットの世代番号（リセットのたびに 1 増える。リセットしていないルームは 0） */
  epoch: number;
  allowResubmit: boolean;
  me: { pid: number; name: string } | null;
  question: Question;
  myAnswer: MyAnswer | null;
  /** 現在の問題の画像（なければ null） */
  image: RoundImage | null;
  /** 公開済みのときだけ */
  results?: ResultRow[];
  /** 最終順位を発表しているときだけ（問ごとの順位・内訳は入れない）。現在の問題が受付中でも入ることがある */
  ranking?: ParticipantRanking;
}

/** 参加者に発表する最終順位 */
export interface ParticipantRanking {
  /** 集計した問題（公開済みの問題。昇順） */
  rounds: number[];
  /** 最終順位の順 */
  rows: Array<{ rank: number; tied: boolean; name: string; mine: boolean }>;
}

/** 主催者の順位ページの最終順位（src/shared/ranking.ts の Ranking） */
export interface AdminRanking {
  rounds: number[];
  rows: Array<{ pid: number; name: string; rank: number; tied: boolean; perRound: Array<number | null> }>;
}

export interface AdminAnswerRow {
  seq: number;
  rank: number;
  pid: number;
  name: string;
  answer: string;
  mark: Mark;
}

export interface AdminState {
  type: "state";
  roomId: string;
  /** 問題のリセットの世代番号（ParticipantState の epoch と同じ） */
  epoch: number;
  allowResubmit: boolean;
  currentRound: number;
  rounds: Array<{ round: number; status: QuestionStatus; answerCount: number }>;
  viewRound: number;
  answers: AdminAnswerRow[];
  /** 表示中の問題（viewRound）の画像（なければ null） */
  image: RoundImage | null;
  /** 最終順位を参加者に発表しているか */
  rankingAnnounced: boolean;
  /** 順位ページを開いている（watch_ranking）接続にだけ入れる */
  ranking?: AdminRanking;
}

export type AckMessage =
  | { type: "ack"; for: "join" }
  | { type: "ack"; for: "rename" }
  | { type: "ack"; for: "submit"; submitId: string; myAnswer: MyAnswer | null };

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_joined"
  | "invalid_name"
  | "name_taken"
  | "invalid_answer"
  | "not_accepting"
  /** リセット前の問題への回答（submit の epoch が今の epoch と違う） */
  | "stale_epoch"
  /** epoch のない submit（この機能より前の画面）がリセット後に届いた。読み直しを促す */
  | "reload_required"
  | "already_submitted"
  | "not_found"
  | "rate_limited"
  | "room_full";

export interface ErrorMessage {
  type: "error";
  code: ErrorCode;
  message: string;
}

export type ParticipantServerMessage = ParticipantState | AckMessage | ErrorMessage;
export type AdminServerMessage = AdminState | ErrorMessage;
