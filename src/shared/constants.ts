// サーバー（Durable Object）と画面で値をそろえる定数

/** ハートビートの文字列。"ping" は JSON として不正なので、JSON プロトコルのメッセージと衝突しない */
export const HEARTBEAT_PING = "ping";
export const HEARTBEAT_PONG = "pong";

/**
 * 問題の画像の上限（バイト）。画像は Durable Object の SQLite に 1 つの値として置くため、
 * 値の上限（約 2MB）より小さくする。画面も送る前にこの大きさまで縮める
 */
export const ROUND_IMAGE_MAX_BYTES = 1.5 * 1024 * 1024;

/** 問題の画像として受け付ける形式（中身のシグネチャで判定する。src/validation.ts の sniffImageType） */
export const ROUND_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type RoundImageType = (typeof ROUND_IMAGE_TYPES)[number];
