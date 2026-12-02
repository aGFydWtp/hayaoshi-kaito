// Artillery processor: 1 virtual user = 1 participant.
// Drives the room WebSocket directly (Node 22+ global WebSocket) because the
// protocol needs stateful waits (hello → join → scheduled submit → reveal).
//
// Env:
//   TARGET            base URL, e.g. https://hayaoshi.hr20k.com or http://localhost:8799
//   ROOM_ID           12-char room id
//   SCENARIO          staggered | burst | resubmit | retry
//   START_AT          epoch ms when the first submit is sent (set by run.sh); all VUs share it
//   USERS             number of participants (default 20)
//   STAGGER_MS        gap between submits in "staggered"/"retry" (default 300)
//   NAME_PREFIX       participant name prefix (default 負荷 → 負荷01…)
//   RESULTS_FILE      JSON-lines output (one line per VU)
//   IDS_FILE          JSON file that persists clientIds per room so re-runs reuse the same participants
//   RUN_ID            label written to every result line
//   REVEAL_TIMEOUT_MS how long to wait for the host to publish (default 600000)
//   OPEN_TIMEOUT_MS   how long to wait for an open question before giving up (default 600000)
//   OPEN_GRACE_MS     if the question opens after START_AT, submits start this long after it opens (default 3000)
//   RESUBMIT_USERS    comma list of user numbers that resubmit in "resubmit" (default 2,5,11)
//   RESUBMIT_DELAY_MS delay after START_AT before the first resubmit (default 2000), then STAGGER_MS apart
//   RETRY_USERS       comma list of user numbers that re-send the same submitId in "retry" (default 3,8)

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const env = process.env;
const TARGET = (env.TARGET || "").replace(/\/+$/, "");
const ROOM_ID = env.ROOM_ID || "";
const SCENARIO = env.SCENARIO || "staggered";
const USERS = Number(env.USERS || 20);
const STAGGER_MS = Number(env.STAGGER_MS || 300);
const NAME_PREFIX = env.NAME_PREFIX || "負荷";
const RESULTS_FILE = env.RESULTS_FILE || path.join(require("node:os").tmpdir(), "hayaoshi-load.jsonl");
const IDS_FILE = env.IDS_FILE || path.join(path.dirname(RESULTS_FILE), `hayaoshi-load-ids-${ROOM_ID}.json`);
const RUN_ID = env.RUN_ID || `${SCENARIO}-${Date.now()}`;
const START_AT = Number(env.START_AT || 0);
const REVEAL_TIMEOUT_MS = Number(env.REVEAL_TIMEOUT_MS || 600000);
const OPEN_TIMEOUT_MS = Number(env.OPEN_TIMEOUT_MS || 600000);
const RESUBMIT_USERS = parseList(env.RESUBMIT_USERS || "2,5,11");
const RESUBMIT_DELAY_MS = Number(env.RESUBMIT_DELAY_MS || 2000);
const RETRY_USERS = parseList(env.RETRY_USERS || "3,8");
const PING_INTERVAL_MS = 25000; // same as client/lib/connection.ts
const OPEN_GRACE_MS = Number(env.OPEN_GRACE_MS || 3000);

if (!TARGET || !/^[a-z2-7]{12}$/.test(ROOM_ID)) {
  throw new Error("TARGET and ROOM_ID (12 chars, a-z2-7) are required");
}
if (!START_AT) throw new Error("START_AT (epoch ms) is required; use tests/load/run.sh");
if (!["staggered", "burst", "resubmit", "retry"].includes(SCENARIO)) {
  throw new Error(`unknown SCENARIO ${SCENARIO}`);
}

const WS_URL = `${TARGET.replace(/^http/, "ws")}/api/rooms/${ROOM_ID}/ws`;

function parseList(s) {
  return s
    .split(",")
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

// VU numbering: one Artillery worker process runs all VUs (see run.sh), so a module counter is unique.
let nextIndex = 0;

function loadIds() {
  try {
    return JSON.parse(fs.readFileSync(IDS_FILE, "utf8"));
  } catch {
    return {};
  }
}
function clientIdFor(index) {
  // Reuse the same clientId per (room, index) across runs, so names stay owned by the same participant
  const ids = loadIds();
  const key = String(index);
  if (!ids[key]) {
    ids[key] = `load-${crypto.randomUUID()}`;
    fs.mkdirSync(path.dirname(IDS_FILE), { recursive: true });
    fs.writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  }
  return ids[key];
}

const pad = (n) => String(n).padStart(2, "0");
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** Wait until the wall clock reaches `at` (coarse sleep, then a short spin for ms precision). */
async function waitUntil(at) {
  const coarse = at - Date.now() - 15;
  if (coarse > 0) await sleep(coarse);
  while (Date.now() < at) await new Promise((r) => setImmediate(r));
}

/** Small WebSocket client with a message queue and predicate waits. */
class Conn {
  constructor(log) {
    this.log = log;
    this.msgs = [];
    this.waiters = [];
    this.closed = null;
  }
  open() {
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(WS_URL);
      this.ws = ws;
      ws.addEventListener("open", () => {
        this.log.push({ ev: "open", at: Date.now(), ms: Date.now() - t0 });
        this.pingTimer = setInterval(() => this.raw("ping"), PING_INTERVAL_MS);
        resolve();
      });
      ws.addEventListener("message", (e) => {
        if (e.data === "pong") return;
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        m.__at = Date.now();
        this.msgs.push(m);
        if (m.type === "error") this.log.push({ ev: "error", at: m.__at, code: m.code });
        this.wake();
      });
      ws.addEventListener("close", (e) => {
        clearInterval(this.pingTimer);
        this.closed = { code: e.code, reason: e.reason, at: Date.now() };
        this.log.push({ ev: "close", ...this.closed });
        this.wake();
        reject(new Error(`closed before open: ${e.code}`));
      });
      ws.addEventListener("error", () => {});
    });
  }
  raw(s) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
  }
  send(obj) {
    this.raw(JSON.stringify(obj));
  }
  wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }
  /** Resolve with the first queued message (from index `from`) matching pred; null on timeout/close. */
  async waitFor(pred, timeoutMs, from = 0) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = from; i < this.msgs.length; i++) if (pred(this.msgs[i])) return this.msgs[i];
      if (this.closed) return null;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await new Promise((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
  lastState() {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].type === "state") return this.msgs[i];
    return null;
  }
  close() {
    clearInterval(this.pingTimer);
    try {
      this.ws.close(1000, "done");
    } catch {}
  }
}

/** hello (+ join if this clientId has no name yet). Returns the latest state. */
async function connectAndJoin(conn, clientId, name, rec) {
  await conn.open();
  conn.send({ type: "hello", role: "participant", clientId });
  const st = await conn.waitFor((m) => m.type === "state" || m.type === "error", 15000);
  if (st?.type !== "state") throw new Error(`hello failed: ${st ? st.code : conn.closed?.code}`);
  if (!st.me) {
    const from = conn.msgs.length;
    conn.send({ type: "join", name });
    const r = await conn.waitFor((m) => (m.type === "ack" && m.for === "join") || m.type === "error", 15000, from);
    if (!r || r.type === "error") throw new Error(`join failed: ${r ? r.code : "timeout"}`);
    rec.joined = "new";
  } else {
    rec.joined = rec.joined || "existing";
    if (st.me.name !== name) rec.nameMismatch = st.me.name;
  }
  return conn.lastState();
}

/** Send one submit and wait for its ack or an error. */
async function submit(conn, round, answer, submitId, rec, label) {
  const from = conn.msgs.length;
  const sentAt = Date.now();
  const sentAtHr = performance.timeOrigin + performance.now(); // sub-ms, to order sends within the same ms
  // 問題のリセットの世代番号。リセットしたことのあるルームでは、付けないと断られる
  const epoch = conn.lastState()?.epoch ?? 0;
  conn.send({ type: "submit", round, answer, submitId, epoch });
  const r = await conn.waitFor(
    (m) => (m.type === "ack" && m.for === "submit" && m.submitId === submitId) || m.type === "error",
    15000,
    from,
  );
  const entry = { label, submitId, answer, sentAt, sentAtHr, round };
  if (!r) entry.result = conn.closed ? `closed:${conn.closed.code}` : "timeout";
  else if (r.type === "error") entry.result = `error:${r.code}`;
  else {
    entry.result = "ack";
    entry.ackAt = r.__at;
    entry.ackMs = r.__at - sentAt;
    entry.ackMyAnswer = r.myAnswer;
  }
  rec.submits.push(entry);
  return entry;
}

async function participant(_context, events) {
  const index = ++nextIndex;
  const name = `${NAME_PREFIX}${pad(index)}`;
  const clientId = clientIdFor(index);
  const rec = {
    runId: RUN_ID,
    scenario: SCENARIO,
    target: TARGET,
    roomId: ROOM_ID,
    index,
    pid: process.pid,
    threadId: require("node:worker_threads").threadId,
    name,
    clientId,
    startAt: START_AT,
    submits: [],
    log: [],
  };
  const conn = new Conn(rec.log);
  try {
    if (index > USERS) throw new Error(`extra VU #${index} (USERS=${USERS})`);
    const t0 = Date.now();
    let st = await connectAndJoin(conn, clientId, name, rec);
    rec.joinMs = Date.now() - t0;
    events.emit("counter", "hayaoshi.joined", 1);
    events.emit("histogram", "hayaoshi.join_ms", rec.joinMs);

    // Wait for an open question (host may need to press 次の問題 first)
    let base = START_AT;
    if (st.question.status !== "open") {
      rec.waitedForOpen = true;
      st = await conn.waitFor((m) => m.type === "state" && m.question.status === "open", OPEN_TIMEOUT_MS);
      if (!st) throw new Error("no open question");
      // The host pressed 次の問題 after START_AT: re-base the schedule on that broadcast (same for all VUs within a few ms)
      base = Math.max(START_AT, st.__at + OPEN_GRACE_MS);
    }
    rec.base = base;
    const round = st.question.round;
    rec.round = round;
    rec.allowResubmit = st.allowResubmit;
    rec.hadAnswerBefore = st.myAnswer != null;

    const answer = `回答-${name}`;
    const submitId = `s-${crypto.randomUUID()}`;

    // Schedule: staggered/retry = one by one in index order; burst/resubmit = all at START_AT
    const sendAt = SCENARIO === "staggered" || SCENARIO === "retry" ? base + (index - 1) * STAGGER_MS : base;
    rec.scheduledAt = sendAt;
    rec.readyAt = Date.now();
    if (rec.readyAt > sendAt) rec.lateForSchedule = rec.readyAt - sendAt;
    await waitUntil(sendAt);
    const first = await submit(conn, round, answer, submitId, rec, "first");
    if (first.result === "ack") {
      events.emit("counter", "hayaoshi.submit_ack", 1);
      events.emit("histogram", "hayaoshi.ack_ms", first.ackMs);
    } else events.emit("counter", `hayaoshi.submit_${first.result.replace(/[^a-z_]/gi, "_")}`, 1);

    if (SCENARIO === "resubmit" && RESUBMIT_USERS.includes(index)) {
      const k = RESUBMIT_USERS.indexOf(index);
      await waitUntil(base + RESUBMIT_DELAY_MS + k * STAGGER_MS);
      await submit(conn, round, `${answer}（修正）`, `s-${crypto.randomUUID()}`, rec, "resubmit");
    }

    if (SCENARIO === "retry" && RETRY_USERS.includes(index)) {
      // (1) duplicate send of the same submitId on the same socket
      await submit(conn, round, answer, submitId, rec, "dup-same-socket");
      // (2) simulated reconnect: drop the socket, reconnect with the same clientId, re-send the same submitId
      conn.close();
      await sleep(300);
      const conn2 = new Conn(rec.log);
      await connectAndJoin(conn2, clientId, name, rec);
      await submit(conn2, round, answer, submitId, rec, "resend-after-reconnect");
      // keep waiting for the reveal on the new socket
      return await finish(conn2, round, rec, events);
    }

    return await finish(conn, round, rec, events);
  } catch (e) {
    rec.fatal = String(e?.message ? e.message : e);
    events.emit("counter", "hayaoshi.fatal", 1);
    conn.close();
    write(rec);
  }
}

async function finish(conn, round, rec, events) {
  rec.waitingRevealSince = Date.now();
  const pub = await conn.waitFor(
    (m) =>
      m.type === "state" && m.question.round === round && m.question.status === "published" && Array.isArray(m.results),
    REVEAL_TIMEOUT_MS,
  );
  if (pub) {
    rec.revealAt = pub.__at;
    rec.revealed = pub.results.map((r) => ({ rank: r.rank, name: r.name, answer: r.answer, mine: r.mine }));
    events.emit("counter", "hayaoshi.revealed", 1);
  } else {
    rec.revealTimeout = !conn.closed;
  }
  rec.errors = conn.msgs.filter((m) => m.type === "error").map((m) => m.code);
  conn.close();
  write(rec);
}

function write(rec) {
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  fs.appendFileSync(RESULTS_FILE, `${JSON.stringify(rec)}\n`);
}

module.exports = {
  participant(context, events, done) {
    participant(context, events).then(
      () => done(),
      (e) => done(e),
    );
  },
};
