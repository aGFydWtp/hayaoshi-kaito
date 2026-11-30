import { answersTable, copyText, createConnection, el, replaceChildren, roomIdFromPath } from "/common.js";

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const participantUrlInput = document.getElementById("participant-url");
const allowResubmitSelect = document.getElementById("allow-resubmit");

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

function render() {
  if (fatal) {
    replaceChildren(app, el("p", { className: "error", text: fatal }));
    return;
  }
  if (!state) {
    replaceChildren(app, el("p", { text: "接続中…" }));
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
        text: `第${r.round}問`,
        attrs: { type: "button", "aria-pressed": String(r.round === state.viewRound) },
        onClick: () => send({ type: "get_round", round: r.round }),
      }),
    );
  }

  // 公開 / 次の問題（現在の問題に対する操作）
  const publishButton = el("button", {
    className: "primary",
    text: `第${state.currentRound}問を公開`,
    attrs: { type: "button" },
    onClick: () => {
      const ok = confirm(
        `第${state.currentRound}問の全回答を参加者に公開し、受付を終了します。よろしいですか？`,
      );
      if (ok) send({ type: "publish", round: state.currentRound });
    },
  });
  publishButton.disabled = current?.status !== "open";
  const nextButton = el("button", {
    text: "次の問題",
    attrs: { type: "button" },
    onClick: () => send({ type: "next_question", fromRound: state.currentRound }),
  });
  nextButton.disabled = current?.status !== "published";

  const viewStatus = viewing?.status ?? "open";
  const table = answersTable(state.answers, {
    extraHeader: "判定",
    extraCell: (row) =>
      el("td", { className: "mark-actions" }, [
        markButton(row, "correct", "○"),
        markButton(row, "wrong", "×"),
        markButton(row, null, "クリア"),
      ]),
  });

  replaceChildren(
    app,
    roundList,
    el("div", { className: "controls" }, [publishButton, nextButton]),
    el("section", { className: "panel" }, [
      el("div", { className: "view-header" }, [
        el("h2", { text: `第${state.viewRound}問` }),
        el("span", { className: `badge ${viewStatus}`, text: STATUS_LABEL[viewStatus] }),
        el("span", { className: "count", text: `回答数: ${viewing?.answerCount ?? 0}` }),
      ]),
      el("h3", { text: "回答一覧（サーバー到着順）" }),
      table,
    ]),
    el("p", {
      className: "error notice",
      text: notice ?? "",
      attrs: notice ? { role: "alert" } : { role: "alert", hidden: "" },
    }),
  );
}

function markButton(row, mark, label) {
  return el("button", {
    className: row.mark === mark ? "mark-button active" : "mark-button",
    text: label,
    attrs: { type: "button" },
    onClick: () => send({ type: "set_mark", seq: row.seq, mark }),
  });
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
  participantUrlInput.value = `${location.origin}/r/${roomId}`;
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
