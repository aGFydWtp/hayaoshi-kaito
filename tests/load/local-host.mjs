// Host-side driver for LOCAL dry runs of tests/load (plays the 主催者 screen).
// Not for production: there the real host presses the buttons.
//
//   node tests/load/local-host.mjs <target-base-url> [--room <id> --token <adminToken> | --creds <file>]
//        [--allow-resubmit true|false] [--next] [--expect 20] [--quiet-ms 3000] [--timeout-ms 600000]
//
// Without --room it creates a room (saved to --creds <file> for later runs) and prints `ROOM <roomId>` first.
// --next   : if the current question is already published, press 次の問題 first.
// Then waits until the current question has >= --expect answers and no new answer for --quiet-ms,
// publishes it (回答を公開), prints the host's view of the order and exits.
import fs from "node:fs";

const args = process.argv.slice(2);
const target = (args.shift() || "").replace(/\/+$/, "");
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? (args[i + 1] ?? true) : d;
};
if (!target) {
  console.error("usage: node tests/load/local-host.mjs <target-base-url> [options]");
  process.exit(2);
}
let roomId = opt("room");
let token = opt("token");
const expect = Number(opt("expect", 20));
const quietMs = Number(opt("quiet-ms", 3000));
const timeoutMs = Number(opt("timeout-ms", 600000));
const allowResubmit = opt("allow-resubmit");
const pressNext = args.includes("--next");

// --creds <file>: read {roomId, adminToken} from the file, or create a room and save it there
const credsFile = opt("creds");
if (!roomId && credsFile) {
  try {
    ({ roomId, adminToken: token } = JSON.parse(fs.readFileSync(credsFile, "utf8")));
  } catch {
    // no saved room yet
  }
}
if (!roomId) {
  const r = await fetch(`${target}/api/rooms`, { method: "POST" });
  ({ roomId, adminToken: token } = await r.json());
  if (credsFile) fs.writeFileSync(credsFile, JSON.stringify({ roomId, adminToken: token }));
}
console.log(`ROOM ${roomId}`);

const ws = new WebSocket(`${target.replace(/^http/, "ws")}/api/rooms/${roomId}/ws`);
let state = null;
let lastCount = -1;
let lastChange = Date.now();
const waiters = [];
ws.addEventListener("message", (e) => {
  if (e.data === "pong") return;
  const m = JSON.parse(e.data);
  if (m.type === "error") console.log(`host error: ${m.code}`);
  if (m.type !== "state") return;
  state = m;
  const cur = m.rounds.find((r) => r.round === m.currentRound);
  if (cur && cur.answerCount !== lastCount) {
    lastCount = cur.answerCount;
    lastChange = Date.now();
  }
  for (const f of waiters.splice(0)) f();
});
ws.addEventListener("close", (e) => {
  console.log(`host socket closed ${e.code} ${e.reason}`);
  process.exit(e.code === 1000 ? 0 : 1);
});
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const ping = setInterval(() => ws.send("ping"), 25000);
const send = (o) => ws.send(JSON.stringify(o));
const next = () => new Promise((r) => waiters.push(r));

send({ type: "hello", role: "admin", adminToken: token });
while (!state) await next();
if (allowResubmit !== undefined) {
  send({ type: "set_settings", allowResubmit: allowResubmit === "true" || allowResubmit === true });
  await next();
}
const cur = () => state.rounds.find((r) => r.round === state.currentRound);
if (pressNext && cur().status === "published") {
  send({ type: "next_question", fromRound: state.currentRound });
  while (cur().status !== "open") await next();
  lastCount = 0;
  lastChange = Date.now();
}
console.log(`host ready: round ${state.currentRound} (${cur().status}), allowResubmit=${state.allowResubmit}`);

const deadline = Date.now() + timeoutMs;
while (!(cur().answerCount >= expect && Date.now() - lastChange >= quietMs)) {
  if (Date.now() > deadline) {
    console.log(`timeout: ${cur().answerCount} answers`);
    break;
  }
  await Promise.race([next(), new Promise((r) => setTimeout(r, 250))]);
}
const round = state.currentRound;
send({ type: "publish", round });
while (cur().status !== "published") await next();
console.log(`published round ${round}: ${state.answers.length} answers`);
console.log(`host order: ${state.answers.map((a) => `${a.rank}:${a.name}`).join(" ")}`);
clearInterval(ping);
ws.close(1000, "done");
