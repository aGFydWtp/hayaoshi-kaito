// サーバー（Durable Object）と画面で値をそろえる定数

/** ハートビートの文字列。"ping" は JSON として不正なので、JSON プロトコルのメッセージと衝突しない */
export const HEARTBEAT_PING = "ping";
export const HEARTBEAT_PONG = "pong";
