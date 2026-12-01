import { copyText } from "/common.js";
import { qrBlock } from "/qr.js";

const createButton = document.getElementById("create");
const errorEl = document.getElementById("error");
const resultEl = document.getElementById("result");
const participantInput = document.getElementById("participant-url");
const adminInput = document.getElementById("admin-url");
const openAdmin = document.getElementById("open-admin");
const participantQr = document.getElementById("participant-qr");
const createRow = document.getElementById("create-row");
const howto = document.getElementById("howto");
const resultHeading = document.getElementById("result-heading");

createButton.addEventListener("click", async () => {
  createButton.disabled = true;
  errorEl.hidden = true;
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    if (res.status !== 201) throw new Error(`HTTP ${res.status}`);
    const { roomId, adminToken } = await res.json();
    const participantUrl = `${location.origin}/r/${roomId}`;
    // トークンはフラグメントに置き、サーバーには送らない
    const adminUrl = `${location.origin}/r/${roomId}/admin#${adminToken}`;
    participantInput.value = participantUrl;
    adminInput.value = adminUrl;
    openAdmin.href = adminUrl;
    // QR には参加者 URL だけを載せる（管理者トークンは入れない）
    try {
      participantQr.replaceChildren(qrBlock(participantUrl, roomId));
    } catch {
      // QR が描けなくても URL のコピーは使えるので、ルーム作成の失敗としては扱わない
      participantQr.replaceChildren();
    }
    // 作成後は結果だけを見せる（作成ボタン・使い方は隠す）。読み上げのため見出しへフォーカスを移す
    resultEl.hidden = false;
    createRow.hidden = true;
    howto.hidden = true;
    resultHeading.focus();
  } catch {
    errorEl.textContent = "ルームを作成できませんでした。時間をおいて再度お試しください";
    errorEl.hidden = false;
    createButton.disabled = false;
  }
});

document.getElementById("copy-participant").addEventListener("click", () => {
  copyText(participantInput.value, document.getElementById("copy-participant-status"));
});
document.getElementById("copy-admin").addEventListener("click", () => {
  copyText(adminInput.value, document.getElementById("copy-admin-status"));
});
