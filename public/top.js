import { copyText } from "/common.js";

const createButton = document.getElementById("create");
const errorEl = document.getElementById("error");
const resultEl = document.getElementById("result");
const participantInput = document.getElementById("participant-url");
const adminInput = document.getElementById("admin-url");
const openAdmin = document.getElementById("open-admin");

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
    resultEl.hidden = false;
    createButton.hidden = true;
  } catch {
    errorEl.textContent = "ルームを作成できませんでした。時間をおいて再度お試しください";
    errorEl.hidden = false;
    createButton.disabled = false;
  }
});

document.getElementById("copy-participant").addEventListener("click", (ev) => {
  copyText(participantInput.value, ev.currentTarget);
});
document.getElementById("copy-admin").addEventListener("click", (ev) => {
  copyText(adminInput.value, ev.currentTarget);
});
