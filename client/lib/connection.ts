// WebSocket 接続の管理（参加者画面・主催者画面で共有する）
import { HEARTBEAT_PING, HEARTBEAT_PONG } from "../../src/shared/constants";
import type { ClientMessage, FatalCloseCode } from "../../src/shared/protocol";

/** 自動再接続しない切断コードと表示メッセージ（FR-24） */
export const FATAL_CLOSE_MESSAGES: Record<FatalCloseCode, string> = {
  4401: "主催者 URL が無効です",
  4404: "ルームが存在しないか期限切れです",
  4408: "別のタブまたは端末で開かれたため、この画面の接続を終了しました",
  4409: "満員のため接続できません",
  4410: "ルームが存在しないか期限切れです",
};

/** 接続中に ping を送る間隔 */
const PING_INTERVAL_MS = 25000;
/** ping を送ってから何も届かなければ切れたとみなすまでの時間 */
const LIVENESS_TIMEOUT_MS = 10000;
/** 接続を始めてから確立しなければ諦めて再接続するまでの時間 */
const CONNECT_TIMEOUT_MS = 15000;
/** 応答がなく切れたとみなしたときに自分で閉じる切断コード（再接続する） */
const DEAD_CLOSE_CODE = 4000;
/** offline イベントのあと、確かめの ping に応答がなければ切れたとみなすまでの時間 */
const OFFLINE_PROBE_TIMEOUT_MS = 3000;
/** 再接続の待ち時間の上限。端末がオフラインの間はこの間隔でだけ試す（online で待たずに再接続する） */
const MAX_RETRY_DELAY_MS = 30000;
/** 切れていることを知らせる表示 */
const RECONNECTING_TEXT = "接続が切れました。再接続しています…";

export type Send = (data: ClientMessage) => boolean;

export interface ConnectionHandlers<S> {
  /** 接続できた（または再接続できた）。hello はここで送る */
  onOpen(send: Send): void;
  onMessage(msg: S, send: Send): void;
  /** 接続状態の表示。null なら消す */
  onStatus?(text: string | null): void;
  /**
   * offline イベントで切れたと知らせたが、同じ接続が生きていた（誤報）。知らせを消して操作を戻す。
   * 渡さなければ onStatus(null) を呼ぶ
   */
  onRestored?(): void;
  /** 再接続しない切断 */
  onFatal(text: string): void;
}

export interface Connection {
  send: Send;
  /** 接続を閉じ、タイマーとイベントの登録を外す（再接続しない） */
  close(): void;
}

function isFatal(code: number): code is FatalCloseCode {
  return code in FATAL_CLOSE_MESSAGES;
}

/**
 * WebSocket 接続を管理する。切断時は指数バックオフで再接続する。
 * 接続中は定期的に ping を送り、応答がなければ（半開きの接続）切れたとみなして再接続する。
 * 画面の復帰（visibilitychange / pageshow）とネットワーク復帰（online）では接続を確かめ直す。
 * 端末がオフラインになったら（offline）すぐに切れたと知らせ、短い期限の ping で接続を確かめる。
 * 応答があれば誤報として知らせを消し、なければ切れたとみなして再接続の手順へ進む。
 */
export function createConnection<S>(roomId: string, handlers: ConnectionHandlers<S>): Connection {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${scheme}//${location.host}/api/rooms/${encodeURIComponent(roomId)}/ws`;
  let ws: WebSocket | null = null; // 現在の接続（切断処理を済ませたら null。古い接続のイベントは無視する）
  let attempt = 0;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null; // 再接続待ちのタイマー（待っていなければ null）
  let pingTimer: ReturnType<typeof setInterval> | null = null; // ping を送る interval
  let livenessTimer: ReturnType<typeof setTimeout> | null = null; // 応答待ちの期限（待っていなければ null）
  let probingOffline = false; // offline イベントのあと、確かめの ping の応答を待っている

  function send(data: ClientMessage): boolean {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  /** 期限までに何も届かなければ切れたとみなす。既に待っていれば期限は延ばさない */
  function armLiveness(ms = LIVENESS_TIMEOUT_MS): void {
    if (livenessTimer !== null) return;
    livenessTimer = setTimeout(() => {
      livenessTimer = null;
      abandon();
    }, ms);
  }

  function clearLiveness(): void {
    if (livenessTimer !== null) clearTimeout(livenessTimer);
    livenessTimer = null;
  }

  function isOffline(): boolean {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  }

  function ping(): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(HEARTBEAT_PING);
    } catch {
      // 送れなければ期限切れで切断扱いになる
    }
    armLiveness();
  }

  function stopTimers(): void {
    if (pingTimer !== null) clearInterval(pingTimer);
    pingTimer = null;
    clearLiveness();
    probingOffline = false;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function open(): void {
    stopTimers();
    // 端末がオフラインなら、つながるまで切れていると知らせる
    handlers.onStatus?.(isOffline() ? RECONNECTING_TEXT : "接続中…");
    const socket = new WebSocket(url);
    ws = socket;
    // 接続が確立しないまま止まった場合も、期限で諦めて再接続する
    armLiveness(CONNECT_TIMEOUT_MS);
    socket.addEventListener("open", () => {
      if (socket !== ws) return;
      attempt = 0;
      clearLiveness();
      pingTimer = setInterval(ping, PING_INTERVAL_MS);
      handlers.onStatus?.(null);
      handlers.onOpen(send);
    });
    socket.addEventListener("message", (ev) => {
      if (socket !== ws) return;
      // 何か届けば接続は生きている
      clearLiveness();
      if (probingOffline) {
        // offline イベントは誤報だった。同じ接続のまま知らせを消す
        probingOffline = false;
        if (handlers.onRestored) handlers.onRestored();
        else handlers.onStatus?.(null);
      }
      if (ev.data === HEARTBEAT_PONG) return;
      let msg: S;
      try {
        msg = JSON.parse(ev.data) as S;
      } catch {
        return;
      }
      handlers.onMessage(msg, send);
    });
    socket.addEventListener("close", (ev) => {
      if (socket !== ws) return;
      handleClose(ev.code);
    });
  }

  /** 切断の後始末。致命的なコードなら止め、それ以外はバックオフして再接続する */
  function handleClose(code: number): void {
    ws = null;
    stopTimers();
    if (stopped) return;
    if (isFatal(code)) {
      stopped = true;
      handlers.onFatal(FATAL_CLOSE_MESSAGES[code]);
      return;
    }
    // 1008（送信過多など）で切られたときは数秒あけてから再接続する
    const base = code === 1008 ? 4000 : 500;
    const backoff = Math.min(MAX_RETRY_DELAY_MS, base * 2 ** attempt) * (0.5 + Math.random() / 2);
    // オフラインの間は試しても失敗するので間隔をあける（online で待たずに再接続する）
    const delay = isOffline() ? MAX_RETRY_DELAY_MS : backoff;
    attempt++;
    handlers.onStatus?.(RECONNECTING_TEXT);
    retryTimer = setTimeout(reconnectNow, delay);
  }

  /**
   * 応答のない接続を見限る。半開きの接続では close イベントがすぐには届かないため、
   * 古い接続は切り離して閉じ、close を待たずに再接続の手順へ進む。
   */
  function abandon(): void {
    const socket = ws;
    if (!socket) return;
    ws = null;
    try {
      socket.close(DEAD_CLOSE_CODE, "heartbeat_timeout");
    } catch {
      // 既に閉じている
    }
    handleClose(DEAD_CLOSE_CODE);
  }

  function reconnectNow(): void {
    if (stopped) return;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    open();
  }

  /** 画面やネットワークが戻ったとき、待たずに接続を確かめ直す */
  function onResume(): void {
    if (stopped) return;
    if (retryTimer !== null) {
      // 長い切断でバックオフが伸びていても、戻ったらすぐ再接続する
      attempt = 0;
      reconnectNow();
      return;
    }
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      reconnectNow();
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      ping();
      return;
    }
    // CONNECTING / CLOSING: 二重に接続しないよう、open / close を待つ（届かなければ期限で見限る）
    armLiveness();
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === "visible") onResume();
  }

  /**
   * 端末がオフラインになった。ハートビートの期限を待たずにすぐ知らせ、短い期限の ping で接続を確かめる。
   * 再接続を待っている間・接続中は、知らせだけ出して今の手順を続ける
   */
  function onOffline(): void {
    if (stopped) return;
    handlers.onStatus?.(RECONNECTING_TEXT);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    probingOffline = true;
    // 既に待っている期限（25 秒ごとの ping の 10 秒）より短い期限で確かめ直す
    clearLiveness();
    try {
      ws.send(HEARTBEAT_PING);
    } catch {
      // 送れなければ期限切れで切断扱いになる
    }
    armLiveness(OFFLINE_PROBE_TIMEOUT_MS);
  }

  window.addEventListener("online", onResume);
  window.addEventListener("offline", onOffline);
  window.addEventListener("pageshow", onResume);
  document.addEventListener("visibilitychange", onVisibilityChange);

  open();

  return {
    send,
    close() {
      stopped = true;
      stopTimers();
      window.removeEventListener("online", onResume);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pageshow", onResume);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const socket = ws;
      ws = null;
      try {
        socket?.close(1000, "closed");
      } catch {
        // 既に閉じている
      }
    },
  };
}
