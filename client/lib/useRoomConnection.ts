import { useCallback, useEffect, useRef } from "preact/hooks";
import type { ClientMessage } from "../../src/shared/protocol";
import { type Connection, type ConnectionHandlers, createConnection, type Send } from "./connection";

/**
 * ルームの WebSocket に接続する。接続は roomId ごとに 1 本だけで、再描画では作り直さない
 * （handlers は毎回新しくてよく、常に最新のものを呼ぶ）。画面から外れたら閉じる。
 * roomId が null なら接続しない。返す send は描画をまたいで同じ関数
 */
export function useRoomConnection<S>(roomId: string | null, handlers: ConnectionHandlers<S>): Send {
  const latest = useRef(handlers);
  latest.current = handlers;
  const connection = useRef<Connection | null>(null);

  useEffect(() => {
    if (!roomId) return;
    const conn = createConnection<S>(roomId, {
      onOpen: (send) => latest.current.onOpen(send),
      onMessage: (msg, send) => latest.current.onMessage(msg, send),
      onStatus: (text) => latest.current.onStatus?.(text),
      onRestored: () => {
        const h = latest.current;
        if (h.onRestored) h.onRestored();
        else h.onStatus?.(null);
      },
      onFatal: (text) => latest.current.onFatal(text),
    });
    connection.current = conn;
    return () => {
      conn.close();
      if (connection.current === conn) connection.current = null;
    };
  }, [roomId]);

  return useCallback((data: ClientMessage) => connection.current?.send(data) ?? false, []);
}
