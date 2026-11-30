import { answersList, copyText, createConnection, el, icons, replaceChildren, roomIdFromPath, roundLabel } from "/common.js";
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

const STATUS_LABEL = { open: "受付中", published: "公開済み" };

/** 作り直す前にフォーカスしていた判定ボタン・問題ボタンを、作り直した後の同じボタンで探すためのセレクタ */
function focusedButtonSelector() {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement)) return null;
  if (a.dataset.round) return `#app [data-round="${CSS.escape(a.dataset.round)}"]`;
  if (a.dataset.seq && a.dataset.mark) {
    return `#app [data-seq="${CSS.escape(a.dataset.seq)}"][data-mark="${CSS.escape(a.dataset.mark)}"]`;
  }
  return null;
}

function render() {
  const refocus = focusedButtonSelector();
  if (fatal) {
    replaceChildren(app, el("p", { className: "error section", text: fatal }));
    return;
  }
  if (!state) {
    replaceChildren(app, el("p", { className: "section", text: "接続中…" }));
    return;
  }

  allowResubmitSelect.value = state.allowResubmit ? "1" : "0";
  allowResubmitSelect.disabled = !connected;

  const current = state.rounds.find((r) => r.round === state.currentRound);
  const viewing = state.rounds.find((r) => r.round === state.viewRound);

  // 問題切替
  const roundList = el("nav", { className: "round-list", attrs: { "aria-label": "問題切替" } });
  for (const r of state.rounds) {
    roundList.append(
      el("button", {
        className: r.round === state.viewRound ? "round selected" : "round",
        attrs: { type: "button", "aria-pressed": String(r.round === state.viewRound), "data-round": String(r.round) },
        onClick: () => send({ type: "get_round", round: r.round }),
      }, roundLabel(r.round)),
    );
  }

  // 公開 / 次の問題（現在の問題に対する操作）
  const publishButton = el("button", {
    className: "primary",
    attrs: { type: "button" },
    onClick: () => {
      const ok = confirm(
        `第${state.currentRound}問の全回答を参加者に公開し、受付を終了します。よろしいですか？`,
      );
      if (ok) send({ type: "publish", round: state.currentRound });
    },
  }, roundLabel(state.currentRound, "問を公開"));
  publishButton.disabled = current?.status !== "open";
  // 押せる方だけが主ボタンの見た目になる（無効時は灰色）
  const nextButton = el("button", {
    className: "primary",
    text: "次の問題",
    attrs: { type: "button" },
    onClick: () => send({ type: "next_question", fromRound: state.currentRound }),
  });
  nextButton.disabled = current?.status !== "published";

  const viewStatus = viewing?.status ?? "open";
  const list = answersList(state.answers, {
    className: "judge",
    actions: (row) =>
      el("div", { className: "mark-actions" }, [
        markButton(row, "correct"),
        markButton(row, "wrong"),
        markButton(row, null),
      ]),
  });

  replaceChildren(
    app,
    el("div", { className: "board-bar" }, [
      el("div", { className: "board-bar-main" }, [
        roundList,
        el("span", { className: "bar-divider", attrs: { "aria-hidden": "true" } }),
        el("span", { className: `badge ${viewStatus}`, text: STATUS_LABEL[viewStatus] }),
      ]),
      // 狭い画面では画面下に固定、PC ではボードの右上
      el("div", { className: "action-bar", attrs: { role: "group", "aria-label": "問題の操作" } }, [
        publishButton,
        nextButton,
      ]),
    ]),
    el("div", { className: "list-bar" }, [
      el("div", { className: "list-title" }, [
        el("h2", { className: "round-title desk-visible" }, roundLabel(state.viewRound)),
        el("h3", { text: "回答一覧（サーバー到着順）" }),
      ]),
      el("span", { className: "count" }, ["回答数: ", el("span", { className: "num", text: viewing?.answerCount ?? 0 })]),
    ]),
    el("div", { className: "list-head judge", attrs: { "aria-hidden": "true" } }, [
      el("span", { text: "順位" }),
      el("span", { className: "mob-only", text: "名前 / 回答" }),
      el("span", { className: "desk-only", text: "名前" }),
      el("span", { className: "desk-only", text: "回答" }),
      el("span", { text: "判定" }),
    ]),
    list,
    el("p", {
      className: "error notice",
      text: notice ?? "",
      attrs: notice ? { role: "alert" } : { role: "alert", hidden: "" },
    }),
  );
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

document.getElementById("copy-participant").addEventListener("click", (ev) => {
  copyText(participantUrlInput.value, ev.currentTarget);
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
      // 切断中・接続中は設定を変更させない
      if (text) {
        connected = false;
        allowResubmitSelect.disabled = true;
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
