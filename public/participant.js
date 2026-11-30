import { answersList, createConnection, el, icons, replaceChildren, roomIdFromPath, roundLabel } from "/common.js";

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const meEl = document.getElementById("me");
const meNameEl = document.getElementById("me-name");
const renameForm = document.getElementById("rename-form");
const renameInput = document.getElementById("rename-input");
const renameError = document.getElementById("rename-error");

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** clientId はルームごとに localStorage に保存する（FR-7） */
function loadClientId(roomId) {
  const key = `hayaoshi:clientId:${roomId}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    const id = uuid();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return uuid();
  }
}

const roomId = roomIdFromPath();

// 画面の状態
let state = null; // サーバーから受け取った最新の state
let fatal = null; // 再接続しない切断時のメッセージ
let editing = false; // 「修正して送り直す」中
let pending = null; // 送信中の回答 { round, answer, submitId }
let resendOnState = false; // 再接続後、最初の state で送信中の回答を再送する
let notice = null; // 画面に出すエラーメッセージ
let draft = null; // 送信に失敗した回答（入力欄に戻す）
let renderedKey = null; // 入力欄を持つ画面を作り直さないためのキー
let focusedKey = null; // 入力欄にフォーカスした画面（問題ごとに最初の 1 回だけフォーカスする）
let conn = null;

function send(data) {
  return conn ? conn.send(data) : false;
}

function submitAnswer(answer) {
  if (!state) return;
  pending = { round: state.question.round, answer, submitId: uuid() };
  notice = null;
  send({ type: "submit", round: pending.round, answer, submitId: pending.submitId });
  render();
}

function onState(next) {
  const roundChanged = !state || state.question.round !== next.question.round;
  state = next;
  if (roundChanged) {
    editing = false;
    notice = null;
    draft = null;
  }
  if (pending && pending.round !== next.question.round) pending = null;
  // 送信中の回答が受理済みなら（ack より先に state が届いた場合も）送信完了として扱う
  if (pending && next.myAnswer && next.myAnswer.submitId === pending.submitId) finishSubmit();
  if (!next.allowResubmit) editing = false;
  if (resendOnState) {
    resendOnState = false;
    // 送信中に切れた回答は同じ submitId で再送する（FR-24）
    if (pending) {
      send({ type: "submit", round: pending.round, answer: pending.answer, submitId: pending.submitId });
    }
  }
  render();
}

/** 送信完了: state と ack のどちらが先に届いても「送信しました」に戻す */
function finishSubmit() {
  pending = null;
  editing = false;
  draft = null;
  notice = null;
}

function onAck(msg) {
  // 冪等: 先に届いた state で完了済み（pending が null）なら何もしない。
  // 完了後に「修正して送り直す」を押していても、遅れた ack で編集を閉じない
  if (msg.for === "submit" && pending && msg.submitId === pending.submitId) finishSubmit();
  if (msg.for === "rename") {
    renameForm.hidden = true;
  }
  render();
}

function onError(msg) {
  const text = msg.message || "エラーが発生しました";
  if (!renameForm.hidden && (msg.code === "name_taken" || msg.code === "invalid_name")) {
    renameError.textContent = text;
    renameError.hidden = false;
    return;
  }
  // 送信中の回答へのエラー（理由を問わない）は送信中を解除し、入力欄に回答を戻す
  if (pending) {
    draft = pending.answer;
    pending = null;
  }
  if (msg.code === "already_submitted") editing = false;
  notice = text;
  render();
}

// ------------------------------------------------------------------
// 描画
// ------------------------------------------------------------------

function render() {
  // 画面の種類を body に示し、CSS でレイアウトを切り替える（名前入力は大きな見出し など）
  document.body.dataset.view = viewName();
  if (fatal) {
    renderedKey = "fatal";
    meEl.hidden = true;
    renameForm.hidden = true;
    replaceChildren(app, el("p", { className: "error section", text: fatal }));
    return;
  }
  if (!state) {
    renderedKey = null;
    replaceChildren(app, el("p", { className: "section", text: "接続中…" }));
    return;
  }

  if (state.me) {
    meEl.hidden = false;
    meNameEl.textContent = state.me.name;
  } else {
    meEl.hidden = true;
    renameForm.hidden = true;
  }

  const q = state.question;
  if (pending) return renderView(null, renderPending);
  // 入力欄に戻らない画面では、送信に失敗した回答を捨てる
  if (!state.me || q.status === "published" || (state.myAnswer && !editing)) draft = null;
  if (!state.me) return renderView(`name`, renderNameForm);
  if (q.status === "published") return renderView(null, renderResults);
  if (state.myAnswer && !editing) return renderView(null, renderSubmitted);
  return renderView(`answer:${q.round}:${editing ? "edit" : "new"}`, renderAnswerForm);
}

/** render() と同じ条件で、いま表示する画面の名前を返す */
function viewName() {
  if (fatal) return "fatal";
  if (!state) return "connecting";
  if (pending) return "pending";
  if (!state.me) return "name";
  if (state.question.status === "published") return "results";
  if (state.myAnswer && !editing) return "submitted";
  return "answer";
}

/** 入力欄のある画面は、同じ画面のままなら作り直さない（入力中の文字とフォーカスを保つ） */
/** 同じ画面（key）では最初の 1 回だけ入力欄にフォーカスする */
function focusOnce(key, input) {
  if (focusedKey === key) return;
  focusedKey = key;
  setTimeout(() => input.focus(), 0);
}

function renderView(key, build) {
  if (key !== null && key === renderedKey) {
    updateNotice();
    return;
  }
  renderedKey = key;
  replaceChildren(app, ...build());
}

function noticeEl() {
  return el("p", {
    className: "error notice",
    text: notice ?? "",
    attrs: notice ? { role: "alert" } : { role: "alert", hidden: "" },
  });
}

function updateNotice() {
  const n = app.querySelector(".notice");
  if (!n) return;
  n.textContent = notice ?? "";
  n.hidden = !notice;
}

/** 「第N問」の見出し。compact は公開後の一覧用（右にバッジを置く） */
function roundTitle({ compact = false, badge = null } = {}) {
  return el("div", { className: compact ? "round-head compact" : "round-head" }, [
    el("h2", { className: "round-title" }, roundLabel(state.question.round)),
    badge,
  ]);
}

/** 自分の回答を大きく見せるカード */
function answerCard(answer) {
  return el("div", { className: "answer-card" }, [
    el("div", { className: "answer-card-head" }, [
      el("span", { text: "回答" }),
      el("span", {}, roundLabel(state.question.round)),
    ]),
    el("p", { className: answer.length > 12 ? "my-answer long" : "my-answer", text: answer }),
  ]);
}

function resubmitHint() {
  return el("p", { className: "hint" }, [icons.info(), "送り直すと到着順は最後になります"]);
}

function renderNameForm() {
  const input = el("input", {
    className: "input-lg",
    attrs: { type: "text", id: "name-input", maxlength: "40", autocomplete: "off", required: "" },
  });
  const form = el("form", { className: "stack entry-form" }, [
    el("label", { text: "名前（20 文字以内）", attrs: { for: "name-input" } }),
    input,
    el("button", { className: "primary block", text: "参加", attrs: { type: "submit" } }),
  ]);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    notice = null;
    updateNotice();
    send({ type: "join", name: input.value });
  });
  focusOnce("name", input);
  return [form, noticeEl()];
}

function renderAnswerForm() {
  const input = el("input", {
    className: "input-answer",
    attrs: { type: "text", id: "answer-input", maxlength: "400", autocomplete: "off", required: "" },
  });
  if (draft !== null) input.value = draft;
  else if (editing && state.myAnswer) input.value = state.myAnswer.answer;
  draft = null;
  const form = el("form", { className: "stack answer-form" }, [
    el("label", { text: "回答（200 文字以内）", attrs: { for: "answer-input" } }),
    input,
    el("button", { className: "primary block", text: "送信", attrs: { type: "submit" } }),
  ]);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    submitAnswer(input.value);
  });
  const children = [roundTitle(), form];
  if (editing) {
    children.push(
      el("div", { className: "section" }, [
        resubmitHint(),
        el("button", {
          className: "block secondary",
          text: "送り直さずに戻る",
          attrs: { type: "button" },
          onClick: () => {
            editing = false;
            render();
          },
        }),
      ]),
    );
  }
  children.push(noticeEl());
  focusOnce(`answer:${state.question.round}:${editing ? "edit" : "new"}`, input);
  return children;
}

function renderPending() {
  return [
    roundTitle(),
    el("div", { className: "section" }, [el("p", { className: "sending", text: "送信中…" }), answerCard(pending.answer)]),
    noticeEl(),
  ];
}

function renderSubmitted() {
  const section = el("div", { className: "section" }, [
    el("p", { className: "done" }, [el("span", { className: "done-icon" }, [icons.check()]), "送信しました"]),
    answerCard(state.myAnswer.answer),
  ]);
  if (state.allowResubmit) {
    section.append(
      el("button", {
        className: "block secondary",
        text: "修正して送り直す",
        attrs: { type: "button" },
        onClick: () => {
          editing = true;
          notice = null;
          render();
        },
      }),
      resubmitHint(),
    );
  }
  return [roundTitle(), section, noticeEl()];
}

function renderResults() {
  return [
    roundTitle({ compact: true, badge: el("p", { className: "badge published", text: "公開済み" }) }),
    el("div", { className: "list-head" }, [
      el("h3", { text: "全回答（サーバー到着順）" }),
      el("span", { className: "col desk-only", text: "順位", attrs: { "aria-hidden": "true" } }),
      el("span", { className: "col desk-only", text: "名前", attrs: { "aria-hidden": "true" } }),
      el("span", { className: "col desk-only", text: "回答", attrs: { "aria-hidden": "true" } }),
      el("span", { className: "col", text: "正誤", attrs: { "aria-hidden": "true" } }),
    ]),
    answersList(state.results ?? [], { highlight: (r) => r.mine }),
  ];
}

// ------------------------------------------------------------------
// 名前変更（ヘッダ）
// ------------------------------------------------------------------

document.getElementById("rename-open").addEventListener("click", () => {
  renameForm.hidden = false;
  renameError.hidden = true;
  renameInput.value = state?.me?.name ?? "";
  renameInput.focus();
});
document.getElementById("rename-cancel").addEventListener("click", () => {
  renameForm.hidden = true;
});
renameForm.addEventListener("submit", (ev) => {
  ev.preventDefault();
  renameError.hidden = true;
  send({ type: "rename", name: renameInput.value });
});

// ------------------------------------------------------------------
// 接続
// ------------------------------------------------------------------

if (!roomId) {
  fatal = "ルームが存在しないか期限切れです";
  render();
} else {
  const clientId = loadClientId(roomId);
  conn = createConnection(roomId, {
    onOpen(sendFn) {
      resendOnState = true;
      sendFn({ type: "hello", role: "participant", clientId });
    },
    onMessage(msg) {
      if (msg.type === "state") onState(msg);
      else if (msg.type === "ack") onAck(msg);
      else if (msg.type === "error") onError(msg);
    },
    onStatus(text) {
      statusEl.textContent = text ?? "";
      statusEl.hidden = !text;
    },
    onFatal(text) {
      fatal = text;
      statusEl.hidden = true;
      render();
    },
  });
}
