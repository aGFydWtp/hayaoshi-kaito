// 共通処理。ユーザー入力は必ず textContent で描画し、innerHTML は使わない。

/** 要素を作る。text は textContent で設定する */
export function el(tag, opts = {}, children = []) {
  const node = document.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.text !== undefined) node.textContent = String(opts.text);
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, v);
  }
  if (opts.onClick) node.addEventListener("click", opts.onClick);
  for (const c of children) if (c) node.append(c);
  return node;
}

/** 子要素をすべて置き換える */
export function replaceChildren(parent, ...children) {
  parent.replaceChildren(...children.filter(Boolean));
}

/** クリップボードにコピーし、ボタンの表示で結果を知らせる */
export async function copyText(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "コピーしました";
  } catch {
    button.textContent = "コピーできませんでした";
  }
  setTimeout(() => {
    button.textContent = label;
  }, 1500);
}

/** 自動再接続しない切断コードと表示メッセージ（FR-24） */
export const FATAL_CLOSE_MESSAGES = {
  4401: "管理者 URL が無効です",
  4404: "ルームが存在しないか期限切れです",
  4408: "別のタブまたは端末で開かれたため、この画面の接続を終了しました",
  4409: "満員のため接続できません",
  4410: "ルームが存在しないか期限切れです",
};

/**
 * WebSocket 接続を管理する。切断時は指数バックオフで再接続する。
 * handlers: { onOpen(send), onMessage(msg), onStatus(text|null), onFatal(text) }
 */
export function createConnection(roomId, handlers) {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${scheme}//${location.host}/api/rooms/${encodeURIComponent(roomId)}/ws`;
  let ws = null;
  let attempt = 0;
  let stopped = false;
  let retryTimer = null; // 再接続待ちのタイマー（待っていなければ null）

  function send(data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  function open() {
    handlers.onStatus?.("接続中…");
    ws = new WebSocket(url);
    ws.addEventListener("open", () => {
      attempt = 0;
      handlers.onStatus?.(null);
      handlers.onOpen(send);
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      handlers.onMessage(msg, send);
    });
    ws.addEventListener("close", (ev) => {
      if (stopped) return;
      const fatal = FATAL_CLOSE_MESSAGES[ev.code];
      if (fatal) {
        stopped = true;
        handlers.onFatal(fatal);
        return;
      }
      // 1008（送信過多など）で切られたときは数秒あけてから再接続する
      const base = ev.code === 1008 ? 4000 : 500;
      const delay = Math.min(30000, base * 2 ** attempt) * (0.5 + Math.random() / 2);
      attempt++;
      handlers.onStatus?.("接続が切れました。再接続しています…");
      retryTimer = setTimeout(reconnectNow, delay);
    });
  }

  function reconnectNow() {
    clearTimeout(retryTimer);
    retryTimer = null;
    open();
  }

  // ネットワークが復帰したら待たずに再接続する
  window.addEventListener("online", () => {
    if (stopped || retryTimer === null) return;
    reconnectNow();
  });

  open();
  return { send };
}

/** パスから roomId を取り出す（/r/{roomId} または /r/{roomId}/admin） */
export function roomIdFromPath() {
  const m = /^\/r\/([a-z2-7]{12})(?:\/admin)?\/?$/.exec(location.pathname);
  return m ? m[1] : null;
}

/** 正誤マークの表示 */
export function markLabel(mark) {
  if (mark === "correct") return "○";
  if (mark === "wrong") return "×";
  return "";
}

/** 回答一覧の表（順位・名前・回答・正誤）。extraCell(row) で列を追加できる */
export function answersTable(rows, { highlight, extraHeader, extraCell } = {}) {
  const thead = el("thead", {}, [
    el("tr", {}, [
      el("th", { text: "順位" }),
      el("th", { text: "名前" }),
      el("th", { text: "回答" }),
      el("th", { text: "正誤" }),
      extraHeader ? el("th", { text: extraHeader }) : null,
    ]),
  ]);
  const tbody = el("tbody");
  for (const r of rows) {
    const mine = Boolean(highlight && highlight(r));
    // 自分の行は色だけでなく「（あなた）」と aria-current でも示す
    const tr = el("tr", { className: mine ? "mine" : "", attrs: mine ? { "aria-current": "true" } : {} }, [
      el("td", { className: "rank", text: r.rank }),
      el("td", { className: "name", text: mine ? `${r.name}（あなた）` : r.name }),
      el("td", { className: "answer", text: r.answer }),
      el("td", { className: `mark mark-${r.mark ?? "none"}`, text: markLabel(r.mark) }),
      extraCell ? extraCell(r) : null,
    ]);
    tbody.append(tr);
  }
  if (rows.length === 0) {
    tbody.append(
      el("tr", {}, [el("td", { text: "まだ回答はありません", attrs: { colspan: extraCell ? "5" : "4" } })]),
    );
  }
  // 狭い画面では表だけを横スクロールさせる
  return el("div", { className: "table-scroll" }, [el("table", { className: "answers" }, [thead, tbody])]);
}
