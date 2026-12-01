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

/** コピー結果を表示中の行 → 消すタイマー */
const copyStatusTimers = new WeakMap();
const COPY_STATUS_MS = 3000;

/**
 * クリップボードにコピーし、結果をボタンの下の行（role="status"）で知らせる。
 * ボタンの表示は変えない（幅が変わって URL 欄が動かないように）。行の高さは CSS で確保している
 */
export async function copyText(text, statusEl) {
  clearTimeout(copyStatusTimers.get(statusEl));
  // 続けて押したときも読み上げ直されるよう、いったん空にする
  statusEl.textContent = "";
  let ok = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    ok = false;
  }
  statusEl.textContent = ok ? "コピーしました" : "コピーできませんでした";
  statusEl.classList.toggle("is-error", !ok);
  copyStatusTimers.set(
    statusEl,
    setTimeout(() => {
      statusEl.textContent = "";
      statusEl.classList.remove("is-error");
    }, COPY_STATUS_MS),
  );
}

/** 自動再接続しない切断コードと表示メッセージ（FR-24） */
export const FATAL_CLOSE_MESSAGES = {
  4401: "主催者 URL が無効です",
  4404: "ルームが存在しないか期限切れです",
  4408: "別のタブまたは端末で開かれたため、この画面の接続を終了しました",
  4409: "満員のため接続できません",
  4410: "ルームが存在しないか期限切れです",
};

/** ハートビート（src/room.ts の setWebSocketAutoResponse と一致させる） */
const HEARTBEAT_PING = "ping";
const HEARTBEAT_PONG = "pong";
/** 接続中に ping を送る間隔 */
const PING_INTERVAL_MS = 25000;
/** ping を送ってから何も届かなければ切れたとみなすまでの時間 */
const LIVENESS_TIMEOUT_MS = 10000;
/** 接続を始めてから確立しなければ諦めて再接続するまでの時間 */
const CONNECT_TIMEOUT_MS = 15000;
/** 応答がなく切れたとみなしたときに自分で閉じる切断コード（再接続する） */
const DEAD_CLOSE_CODE = 4000;

/**
 * WebSocket 接続を管理する。切断時は指数バックオフで再接続する。
 * 接続中は定期的に ping を送り、応答がなければ（半開きの接続）切れたとみなして再接続する。
 * 画面の復帰（visibilitychange / pageshow）とネットワーク復帰（online）では接続を確かめ直す。
 * handlers: { onOpen(send), onMessage(msg), onStatus(text|null), onFatal(text) }
 */
export function createConnection(roomId, handlers) {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${scheme}//${location.host}/api/rooms/${encodeURIComponent(roomId)}/ws`;
  let ws = null; // 現在の接続（切断処理を済ませたら null。古い接続のイベントは無視する）
  let attempt = 0;
  let stopped = false;
  let retryTimer = null; // 再接続待ちのタイマー（待っていなければ null）
  let pingTimer = null; // ping を送る interval
  let livenessTimer = null; // 応答待ちの期限（待っていなければ null）

  function send(data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  /** 期限までに何も届かなければ切れたとみなす。既に待っていれば期限は延ばさない */
  function armLiveness(ms = LIVENESS_TIMEOUT_MS) {
    if (livenessTimer !== null) return;
    livenessTimer = setTimeout(() => {
      livenessTimer = null;
      abandon();
    }, ms);
  }

  function clearLiveness() {
    clearTimeout(livenessTimer);
    livenessTimer = null;
  }

  function ping() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(HEARTBEAT_PING);
    } catch {
      // 送れなければ期限切れで切断扱いになる
    }
    armLiveness();
  }

  function stopTimers() {
    clearInterval(pingTimer);
    pingTimer = null;
    clearLiveness();
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  function open() {
    stopTimers();
    handlers.onStatus?.("接続中…");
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
      if (ev.data === HEARTBEAT_PONG) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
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
  function handleClose(code) {
    ws = null;
    stopTimers();
    if (stopped) return;
    const fatal = FATAL_CLOSE_MESSAGES[code];
    if (fatal) {
      stopped = true;
      handlers.onFatal(fatal);
      return;
    }
    // 1008（送信過多など）で切られたときは数秒あけてから再接続する
    const base = code === 1008 ? 4000 : 500;
    const delay = Math.min(30000, base * 2 ** attempt) * (0.5 + Math.random() / 2);
    attempt++;
    handlers.onStatus?.("接続が切れました。再接続しています…");
    retryTimer = setTimeout(reconnectNow, delay);
  }

  /**
   * 応答のない接続を見限る。半開きの接続では close イベントがすぐには届かないため、
   * 古い接続は切り離して閉じ、close を待たずに再接続の手順へ進む。
   */
  function abandon() {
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

  function reconnectNow() {
    if (stopped) return;
    clearTimeout(retryTimer);
    retryTimer = null;
    open();
  }

  /** 画面やネットワークが戻ったとき、待たずに接続を確かめ直す */
  function onResume() {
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

  window.addEventListener("online", onResume);
  window.addEventListener("pageshow", onResume);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") onResume();
  });

  open();
  return { send };
}

/** パスから roomId を取り出す（/r/{roomId} または /r/{roomId}/admin） */
export function roomIdFromPath() {
  const m = /^\/r\/([a-z2-7]{12})(?:\/admin)?\/?$/.exec(location.pathname);
  return m ? m[1] : null;
}

// ------------------------------------------------------------------
// アイコン（インライン SVG。色は currentColor で CSS から決める）
// ------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

/** SVG 要素を作る（属性はすべて setAttribute。style 属性は使わない） */
export function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children) node.append(c);
  return node;
}

function svgIcon(size, attrs, shapes) {
  const base = {
    width: size,
    height: size,
    viewBox: `0 0 ${size} ${size}`,
    fill: "none",
    stroke: "currentColor",
    "aria-hidden": "true",
    focusable: "false",
    ...attrs,
  };
  return svgEl(
    "svg",
    base,
    shapes.map(([tag, shapeAttrs]) => svgEl(tag, shapeAttrs)),
  );
}

export const icons = {
  /** 「送信しました」のチェック（大きさは CSS で決める） */
  check: () => svgIcon(18, { "stroke-width": 2.25, "stroke-linecap": "square" }, [["path", { d: "M3 9.5l4 4 8-9" }]]),
  info: () =>
    svgIcon(16, { "stroke-width": 1.5 }, [
      ["rect", { x: 1.75, y: 1.75, width: 12.5, height: 12.5, rx: 1 }],
      ["path", { d: "M8 7v4.5M8 4.5v.5" }],
    ]),
  /** 一覧の ○（28px） */
  maru: () => svgIcon(28, { "stroke-width": 3.5 }, [["circle", { cx: 14, cy: 14, r: 10 }]]),
  /** 一覧の ×（28px） */
  batsu: () =>
    svgIcon(28, { "stroke-width": 3.5, "stroke-linecap": "square" }, [["path", { d: "M7 7l14 14M21 7L7 21" }]]),
  /** 判定ボタンの ○（22px） */
  maruSmall: () => svgIcon(22, { "stroke-width": 3 }, [["circle", { cx: 11, cy: 11, r: 7.5 }]]),
  /** コピー（22px） */
  copy: () =>
    svgIcon(22, { "stroke-width": 2 }, [
      ["rect", { x: 7, y: 7, width: 12, height: 12, rx: 1 }],
      ["path", { d: "M15 7V3H3v12h4" }],
    ]),
  /** 保存（ダウンロード、22px） */
  download: () =>
    svgIcon(22, { "stroke-width": 2, "stroke-linecap": "square" }, [
      ["path", { d: "M11 3v10M6.5 8.5L11 13l4.5-4.5M3.5 15v3.5h15V15" }],
    ]),
  /** 問題切替の ▾（16px。PC では CSS で大きくする） */
  chevron: () =>
    svgIcon(16, { "stroke-width": 2.25, "stroke-linecap": "square" }, [["path", { d: "M3.5 6l4.5 4.5L12.5 6" }]]),
  /** 判定ボタンの ×（22px） */
  batsuSmall: () =>
    svgIcon(22, { "stroke-width": 3, "stroke-linecap": "square" }, [["path", { d: "M5 5l12 12M17 5L5 17" }]]),
};

/** 「第N問」の N を等幅数字で表示する子要素の並び */
export function roundLabel(round, suffix = "問") {
  return ["第", el("span", { className: "num", text: round }), suffix];
}

/** 正誤マークのセル（○ / × / 未判定）。読み上げ用に aria-label を付ける */
function markCell(mark) {
  if (mark === "correct") {
    return el("span", { className: "mark mark-correct", attrs: { role: "img", "aria-label": "正解" } }, [icons.maru()]);
  }
  if (mark === "wrong") {
    return el("span", { className: "mark mark-wrong", attrs: { role: "img", "aria-label": "不正解" } }, [
      icons.batsu(),
    ]);
  }
  return el("span", { className: "mark mark-none", attrs: { role: "img", "aria-label": "未判定" } });
}

/**
 * 回答一覧（順位・名前・回答・正誤）を ol で返す。
 * actions(row) を渡すと正誤マークの代わりにその要素（管理者の判定ボタン）を置く。
 */
export function answersList(rows, { highlight, actions, className } = {}) {
  // 順位の列幅は最大桁数で決める（全行で列をそろえる）。1 桁なら細い列
  const digits = Math.min(3, Math.max(1, ...rows.map((r) => String(r.rank).length)));
  const list = el("ol", { className: ["answers", `rank-d${digits}`, className].filter(Boolean).join(" ") });
  for (const r of rows) {
    const mine = Boolean(highlight && highlight(r));
    const rank = String(r.rank);
    const rankClass = ["rank", Number(r.rank) <= 3 ? "top" : "", rank.length >= 3 ? "wide" : ""]
      .filter(Boolean)
      .join(" ");
    // 自分の行は色で示し、読み上げ向けに「（あなた）」（非表示）と aria-current も付ける
    const li = el("li", { className: mine ? "mine" : "", attrs: mine ? { "aria-current": "true" } : {} }, [
      el("span", { className: rankClass, text: rank }, [el("span", { className: "visually-hidden", text: "位" })]),
      el("div", { className: "who" }, [
        el(
          "div",
          { className: "name", text: r.name },
          mine ? [el("span", { className: "visually-hidden", text: "（あなた）" })] : [],
        ),
        el("div", { className: "answer", text: r.answer }),
      ]),
      actions ? actions(r) : markCell(r.mark),
    ]);
    list.append(li);
  }
  if (rows.length === 0) list.append(el("li", { className: "empty", text: "まだ回答はありません" }));
  return list;
}

// ------------------------------------------------------------------
// 文字数（サーバーの検証と同じ数え方）と残り文字数の表示
// ------------------------------------------------------------------

/** src/validation.ts の NAME_MAX / ANSWER_MAX と一致させる */
export const NAME_MAX = 20;
export const ANSWER_MAX = 200;

/** cleanName（FR-9）と同じ整形後のコードポイント数: 制御文字は空白に、Cf は除去、前後の空白を除く */
export function nameLength(value) {
  return [
    ...value
      .replace(/\p{Cc}/gu, " ")
      .replace(/\p{Cf}/gu, "")
      .trim(),
  ].length;
}

/** cleanAnswer（FR-14）と同じ整形後のコードポイント数 */
export function answerLength(value) {
  const cleaned = value
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/[^\P{Cc}\n]/gu, " ")
    .replace(/\n(?:[^\S\n]*\n){2,}/g, "\n\n")
    .trim();
  return [...cleaned].length;
}

/** 残量リングの円周（半径 10） */
const RING_LENGTH = 2 * Math.PI * 10;

/**
 * 入力欄の不正状態を読み上げ向けに示す: aria-invalid と、理由の要素への aria-describedby を付け外しする
 */
export function setInvalid(input, invalid, describedById) {
  if (invalid) {
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", describedById);
  } else {
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
  }
}

/**
 * 残り文字数の表示（X 風のリング。残り warn 文字以下で数値を出し、読み上げる）。
 * update(value) は上限以内なら true を返す（送信ボタンの有効・無効に使う）。
 * liveId は読み上げ用の文の要素の id（上限超過時に入力欄の aria-describedby から指す）
 */
export function charCounter({ max, warn, length, liveId }) {
  const bar = svgEl("circle", { cx: 12, cy: 12, r: 10, class: "ring-bar" });
  const ring = svgEl("svg", { class: "ring", viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, [
    svgEl("circle", { cx: 12, cy: 12, r: 10, class: "ring-track" }),
    bar,
  ]);
  const remainEl = el("span", { className: "counter-remain num", attrs: { "aria-hidden": "true" } });
  // 残りわずかのときだけ内容が変わる（それ以外は空のまま）ので、打鍵ごとには読み上げない
  const live = el("span", { className: "visually-hidden", attrs: { id: liveId, "aria-live": "polite" } });
  const root = el("div", { className: "counter" }, [remainEl, ring, live]);
  function update(value) {
    const used = length(value);
    const remain = max - used;
    const near = remain <= warn;
    const filled = (Math.min(used, max) / max) * RING_LENGTH;
    bar.setAttribute("stroke-dasharray", `${filled.toFixed(2)} ${RING_LENGTH.toFixed(2)}`);
    root.classList.toggle("warn", near);
    root.classList.toggle("over", remain < 0);
    remainEl.textContent = near ? `残り ${remain}` : "";
    const message = !near ? "" : remain < 0 ? `${-remain} 文字超えています` : `あと ${remain} 文字`;
    if (live.textContent !== message) live.textContent = message;
    return remain >= 0;
  }
  return { root, update };
}
