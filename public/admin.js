import { answersList, copyText, createConnection, el, icons, replaceChildren, roomIdFromPath } from "/common.js";
import { qrBlock } from "/qr.js";

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const participantUrlInput = document.getElementById("participant-url");
const allowResubmitSelect = document.getElementById("allow-resubmit");
const qrSection = document.getElementById("qr-section");
const qrSlot = document.getElementById("qr-slot");
const settingsDialog = document.getElementById("settings");
const settingsOpenButton = document.getElementById("settings-open");

// ------------------------------------------------------------------
// ルーム設定: 同じ <dialog> を、狭い画面では全画面モーダル、PC ではポップオーバーとして開く
// ------------------------------------------------------------------

const wideScreen = window.matchMedia("(min-width: 960px)");
const popoverSupported = typeof settingsDialog.showPopover === "function";
const anchorSupported = Boolean(window.CSS?.supports?.("anchor-name: --settings"));

function usePopover() {
  return popoverSupported && wideScreen.matches;
}

function popoverOpen() {
  return popoverSupported && settingsDialog.matches(":popover-open");
}

function setExpanded(open) {
  settingsOpenButton.setAttribute("aria-expanded", String(open));
}

/** 閉じたあとの後始末。どの閉じ方でも呼ぶ（2 回呼ばれても安全） */
function afterSettingsClosed() {
  setExpanded(false);
  // フォールバック配置の位置を残さない（次に全画面で開いたときにずれないように）
  settingsDialog.style.removeProperty("top");
  settingsDialog.style.removeProperty("right");
  // 外側の別のボタンを押して閉じたときはそちらのフォーカスを奪わない
  const active = document.activeElement;
  if (!active || active === document.body || settingsDialog.contains(active)) settingsOpenButton.focus();
}

function closeSettings() {
  const wasOpen = settingsDialog.open || popoverOpen();
  if (settingsDialog.open) settingsDialog.close();
  if (popoverOpen()) settingsDialog.hidePopover();
  // toggle / close イベントは後から届くので、ここでも状態を戻しておく
  if (wasOpen) afterSettingsClosed();
}

/** 画面幅に合わせて開き方を決める。開いたまま境界をまたいだら閉じる */
function syncSettingsMode() {
  closeSettings();
  if (usePopover()) {
    // popovertarget なら設定ボタン自身のクリックで「閉じてすぐ開く」にならない
    settingsDialog.setAttribute("popover", "auto");
    settingsOpenButton.setAttribute("popovertarget", "settings");
  } else {
    settingsDialog.removeAttribute("popover");
    settingsOpenButton.removeAttribute("popovertarget");
  }
}

/** アンカー配置が使えないブラウザでは、設定ボタンの下・右寄せに置く */
function positionPopover() {
  if (anchorSupported || !popoverOpen()) return;
  const rect = settingsOpenButton.getBoundingClientRect();
  const right = document.documentElement.clientWidth - rect.right;
  settingsDialog.style.top = `${Math.round(rect.bottom + 12)}px`;
  settingsDialog.style.right = `${Math.max(16, Math.round(right))}px`;
}

settingsOpenButton.addEventListener("click", () => {
  if (usePopover()) return; // popovertarget が開閉する
  settingsDialog.showModal();
  setExpanded(true);
});
document.getElementById("settings-close").addEventListener("click", () => closeSettings());
// モーダルの終了（閉じるボタン・Esc）
settingsDialog.addEventListener("close", afterSettingsClosed);
// ポップオーバーの開閉（Esc・外側クリックでも閉じる）。モードが切り替わった後に届いても正しく動く
settingsDialog.addEventListener("toggle", (ev) => {
  if (ev.newState !== "open") {
    afterSettingsClosed();
    return;
  }
  setExpanded(true);
  if (popoverOpen()) {
    positionPopover();
    participantUrlInput.focus();
  }
});
wideScreen.addEventListener("change", syncSettingsMode);
window.addEventListener("resize", positionPopover);
window.addEventListener("scroll", positionPopover, { passive: true });
syncSettingsMode();

const roomId = roomIdFromPath();
// トークンは URL フラグメントにある（サーバーには届かない）。不正なエスケープは無効扱い
let adminToken = "";
try {
  adminToken = decodeURIComponent(location.hash.slice(1));
} catch {
  adminToken = "";
}
let connected = false; // 接続済みかつ state を受け取った

let state = null;
let fatal = null;
let notice = null;
let conn = null;

function send(data) {
  return conn ? conn.send(data) : false;
}

/** 作り直す前にフォーカスしていた判定ボタンを、作り直した後の同じボタンで探すためのセレクタ */
function focusedButtonSelector() {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement)) return null;
  if (a.dataset.seq && a.dataset.mark) {
    return `#app [data-seq="${CSS.escape(a.dataset.seq)}"][data-mark="${CSS.escape(a.dataset.mark)}"]`;
  }
  return null;
}

/**
 * 問題切替・回答数・公開 / 次の問題のバー。state が届くたびに作り直すと、
 * 開いている問題切替のセレクトが閉じてフォーカスも失われるため、一度だけ作って中身を更新する
 */
let board = null;

/**
 * 問題切替で選んだがまだ state で確定していない問題。この間に別の理由（回答の到着など）で
 * 届いた state でセレクトを元の問題へ戻さない。確定・送信失敗・一定時間で解除する
 */
let pendingViewRound = null;
let pendingTimer = null;
const PENDING_VIEW_TIMEOUT_MS = 3000;

function clearPendingViewRound() {
  pendingViewRound = null;
  clearTimeout(pendingTimer);
  pendingTimer = null;
}

function buildBoard() {
  const roundNum = el("span", { className: "num" });
  const roundSelect = el("select", { className: "round-select", attrs: { "aria-label": "表示する問題" } });
  roundSelect.addEventListener("change", () => {
    const round = Number(roundSelect.value);
    clearPendingViewRound();
    if (!send({ type: "get_round", round })) {
      // 送れなかったときは表示中の問題に戻す
      if (state) roundSelect.value = String(state.viewRound);
      return;
    }
    pendingViewRound = round;
    // 応答が届かないまま残らないよう、一定時間で解除して表示中の問題に合わせる
    pendingTimer = setTimeout(() => {
      clearPendingViewRound();
      if (state) render();
    }, PENDING_VIEW_TIMEOUT_MS);
  });
  // 見た目は「第N問 ▾」の箱。透明なネイティブのセレクトを全面に重ねて操作を受ける
  const picker = el("div", { className: "round-picker" }, [
    el("span", { className: "round-picker-label", attrs: { "aria-hidden": "true" } }, ["第", roundNum, "問"]),
    el("span", { className: "round-picker-chevron", attrs: { "aria-hidden": "true" } }, [icons.chevron()]),
    roundSelect,
  ]);
  const countNum = el("span", { className: "num" });

  const publishButton = el("button", {
    className: "primary",
    text: "回答を公開",
    attrs: { type: "button" },
    onClick: () => {
      const ok = confirm(`第${state.currentRound}問の回答を参加者に公開し、受付を終了します。よろしいですか？`);
      if (ok) send({ type: "publish", round: state.currentRound });
    },
  });
  // 押せる方だけが主ボタンの見た目になる（無効時は灰色）
  const nextButton = el("button", {
    className: "primary",
    text: "次の問題",
    attrs: { type: "button" },
    onClick: () => send({ type: "next_question", fromRound: state.currentRound }),
  });

  const listSlot = el("div", { className: "list-slot" });
  const noticeEl = el("p", { className: "error notice", attrs: { role: "alert" } });
  const nodes = [
    el("div", { className: "board-bar" }, [
      picker,
      el("span", { className: "count" }, ["回答数: ", countNum]),
      // 狭い画面では画面下に固定、PC ではボードの右上
      el("div", { className: "action-bar", attrs: { role: "group", "aria-label": "問題の操作" } }, [
        publishButton,
        nextButton,
      ]),
    ]),
    el("h2", { className: "visually-hidden", text: "回答一覧" }),
    listSlot,
    noticeEl,
  ];
  return { nodes, roundNum, roundSelect, optionsKey: "", countNum, publishButton, nextButton, listSlot, noticeEl };
}

function render() {
  const refocus = focusedButtonSelector();
  if (fatal) {
    board = null;
    replaceChildren(app, el("p", { className: "error section", text: fatal }));
    return;
  }
  if (!state) {
    board = null;
    replaceChildren(app, el("p", { className: "section", text: "接続中…" }));
    return;
  }

  allowResubmitSelect.value = state.allowResubmit ? "1" : "0";
  allowResubmitSelect.disabled = !connected;

  if (!board) {
    board = buildBoard();
    replaceChildren(app, ...board.nodes);
  }

  const current = state.rounds.find((r) => r.round === state.currentRound);
  const viewing = state.rounds.find((r) => r.round === state.viewRound);

  // 問題切替: 選択肢は問題が増えたとき・現在の問題が変わったときだけ作り直す（開いている一覧を閉じない）
  const optionsKey = `${state.rounds.map((r) => r.round).join(",")}|${state.currentRound}`;
  if (board.optionsKey !== optionsKey) {
    board.optionsKey = optionsKey;
    board.roundSelect.replaceChildren(
      ...state.rounds.map((r) =>
        el("option", {
          text: r.round === state.currentRound ? `第${r.round}問（現在）` : `第${r.round}問`,
          attrs: { value: String(r.round) },
        }),
      ),
    );
  }
  if (pendingViewRound === state.viewRound) clearPendingViewRound();
  const selected = String(pendingViewRound ?? state.viewRound);
  if (board.roundSelect.value !== selected) board.roundSelect.value = selected;
  board.roundNum.textContent = String(state.viewRound);
  board.countNum.textContent = String(viewing?.answerCount ?? 0);

  // 公開 / 次の問題（現在の問題に対する操作）。公開済みかどうかは「回答を公開」が押せないことで示す
  // 切断中・再接続中は問題の操作をさせない（次の state 受信で戻す）
  board.roundSelect.disabled = !connected;
  board.publishButton.disabled = !connected || current?.status !== "open";
  board.nextButton.disabled = !connected || current?.status !== "published";

  board.listSlot.replaceChildren(
    answersList(state.answers, {
      className: "judge",
      actions: (row) =>
        el("div", { className: "mark-actions" }, [
          markButton(row, "correct"),
          markButton(row, "wrong"),
          markButton(row, null),
        ]),
    }),
  );
  board.noticeEl.textContent = notice ?? "";
  board.noticeEl.hidden = !notice;
  // 作り直しでフォーカスが失われないよう、同じボタンに戻す
  if (refocus) document.querySelector(refocus)?.focus();
}

const MARK_BUTTONS = {
  correct: { label: "○（正解）", icon: icons.maruSmall },
  wrong: { label: "×（不正解）", icon: icons.batsuSmall },
};

function markButton(row, mark) {
  const onClick = () => send({ type: "set_mark", seq: row.seq, mark });
  if (mark === null) {
    return el("button", {
      className: row.mark === null ? "mark-button clear active" : "mark-button clear",
      text: "クリア",
      attrs: {
        type: "button",
        "aria-label": `クリア ${row.name}`,
        "aria-pressed": String(row.mark === null),
        "data-seq": String(row.seq),
        "data-mark": "clear",
      },
      onClick,
    });
  }
  const { label, icon } = MARK_BUTTONS[mark];
  return el(
    "button",
    {
      className: `mark-button ${mark}`,
      attrs: {
        type: "button",
        "aria-label": `${label} ${row.name}`,
        "aria-pressed": String(row.mark === mark),
        "data-seq": String(row.seq),
        "data-mark": mark,
      },
      onClick,
    },
    [icon()],
  );
}

allowResubmitSelect.disabled = true;
allowResubmitSelect.addEventListener("change", () => {
  const sent = send({ type: "set_settings", allowResubmit: allowResubmitSelect.value === "1" });
  // 送れなかったときは表示をサーバーの値に戻す（state 受信で確定する）
  if (!sent && state) allowResubmitSelect.value = state.allowResubmit ? "1" : "0";
});

document.getElementById("copy-participant").addEventListener("click", () => {
  copyText(participantUrlInput.value, document.getElementById("copy-participant-status"));
});

if (!roomId) {
  fatal = "ルームが存在しないか期限切れです";
  render();
} else if (!adminToken) {
  fatal = "管理者 URL が無効です";
  render();
} else {
  const participantUrl = `${location.origin}/r/${roomId}`;
  participantUrlInput.value = participantUrl;
  // QR には参加者 URL だけを載せる（管理者トークン・フラグメントは入れない）
  try {
    qrSlot.replaceChildren(qrBlock(participantUrl, roomId));
    qrSection.hidden = false;
  } catch {
    qrSection.hidden = true;
  }
  conn = createConnection(roomId, {
    onOpen(sendFn) {
      sendFn({ type: "hello", role: "admin", adminToken });
    },
    onMessage(msg) {
      if (msg.type === "state") {
        state = msg;
        connected = true;
        notice = null;
        render();
      } else if (msg.type === "error") {
        notice = msg.message || "エラーが発生しました";
        render();
      }
    },
    onStatus(text) {
      statusEl.textContent = text ?? "";
      statusEl.hidden = !text;
      // 切断中・接続中は設定と問題の操作をさせない
      if (text) {
        connected = false;
        allowResubmitSelect.disabled = true;
        clearPendingViewRound();
        if (state && !fatal) render();
      }
    },
    onFatal(text) {
      fatal = text;
      connected = false;
      allowResubmitSelect.disabled = true;
      statusEl.hidden = true;
      render();
    },
  });
}
