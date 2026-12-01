// サーバー（Worker・Durable Object）と画面で共有する通信の型。
// 実行時のコードは持たない（型だけ）ので、Worker・画面のどちらから import しても中身は増えない。
// src/room.ts は送るメッセージ（state・ack・error）をこの型で組み立てる。受け取るメッセージの検証は room.ts が実行時に行う。

// ------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------

/** POST /api/rooms → 201 */
export interface CreateRoomResponse {
  roomId: string;
  /** 主催者トークン。主催者 URL のフラグメントにだけ置き、サーバーへは WebSocket の hello でだけ送る */
  adminToken: string;
}

/** /api/* のエラー応答 */
export interface ApiErrorResponse {
  error: "method_not_allowed" | "not_found" | "room_creation_failed";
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
  | { type: "hello"; role: "admin"; adminToken: string };

export type ParticipantMessage =
  | { type: "join"; name: string }
  | { type: "rename"; name: string }
  | { type: "submit"; round: number; answer: string; submitId: string };

export type AdminMessage =
  | { type: "publish"; round: number }
  | { type: "next_question"; fromRound: number }
  | { type: "set_mark"; seq: number; mark: Mark }
  | { type: "set_settings"; allowResubmit: boolean }
  | { type: "get_round"; round: number };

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
  allowResubmit: boolean;
  me: { pid: number; name: string } | null;
  question: Question;
  myAnswer: MyAnswer | null;
  /** 公開済みのときだけ */
  results?: ResultRow[];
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
  allowResubmit: boolean;
  currentRound: number;
  rounds: Array<{ round: number; status: QuestionStatus; answerCount: number }>;
  viewRound: number;
  answers: AdminAnswerRow[];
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
