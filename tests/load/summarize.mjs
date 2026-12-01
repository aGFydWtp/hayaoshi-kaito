// Summarize a participant load run written by tests/load/processor.cjs.
//
//   node tests/load/summarize.mjs <results.jsonl> [runId]     (default: the last runId in the file)
//
// Compares send order vs ack order vs revealed order and reports losses, duplicates,
// rejects (error codes / close codes) and latency stats. Exit code 1 when a check fails.
import fs from "node:fs";

const [file, wantRun] = process.argv.slice(2);
if (!file) {
  console.error("usage: node tests/load/summarize.mjs <results.jsonl> [runId]");
  process.exit(2);
}
const all = fs
  .readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const runId = wantRun || all.at(-1)?.runId;
const recs = all.filter((r) => r.runId === runId).sort((a, b) => a.index - b.index);
if (recs.length === 0) {
  console.error(`no records for run ${runId}`);
  process.exit(2);
}
const scenario = recs[0].scenario;
const problems = [];
const fail = (msg) => problems.push(msg);

const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const stats = (arr) =>
  arr.length
    ? `n=${arr.length} min=${Math.min(...arr)} p50=${pct(arr, 50)} p95=${pct(arr, 95)} max=${Math.max(...arr)} ms`
    : "n=0";
const tally = (arr) => {
  const m = {};
  for (const k of arr) m[k] = (m[k] || 0) + 1;
  return m;
};
/** number of pairs in a different relative order (0 = identical order) */
const inversions = (order, reference) => {
  const pos = new Map(reference.map((n, i) => [n, i]));
  const xs = order.filter((n) => pos.has(n)).map((n) => pos.get(n));
  let inv = 0;
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) if (xs[i] > xs[j]) inv++;
  return inv;
};
const fmt = (names) => names.map((n) => n.replace(/^\D+/, "")).join(" ");

console.log(`run ${runId}  scenario=${scenario}  target=${recs[0].target}  room=${recs[0].roomId}`);

// --- participants ---------------------------------------------------------
const procs = new Set(recs.map((r) => `${r.pid}/${r.threadId}`));
console.log(
  `participants: ${recs.length}  joined: ${JSON.stringify(tally(recs.map((r) => r.joined || "none")))}  workers: ${procs.size}`,
);
const names = recs.map((r) => r.name);
if (new Set(names).size !== names.length) fail("duplicate VU names (more than one Artillery worker?)");
const fatal = recs.filter((r) => r.fatal);
for (const r of fatal) fail(`${r.name}: ${r.fatal}`);
const late = recs.filter((r) => r.lateForSchedule);
if (late.length)
  fail(
    `${late.length} VU(s) were not ready at their scheduled send time (max ${Math.max(...late.map((r) => r.lateForSchedule))} ms late)`,
  );
if (recs.some((r) => r.waitedForOpen))
  console.log("note: question was not open at start; schedule re-based on 次の問題");
if (recs.some((r) => r.hadAnswerBefore))
  console.log("note: some participants already had an answer in this round before the run");
const rounds = new Set(recs.map((r) => r.round).filter((x) => x != null));
console.log(
  `round(s): ${[...rounds].join(",")}  allowResubmit: ${[...new Set(recs.map((r) => r.allowResubmit))].join(",")}`,
);
console.log(`join: ${stats(recs.map((r) => r.joinMs).filter(Number.isFinite))}`);

// --- submits --------------------------------------------------------------
const firsts = recs.map((r) => ({ r, s: r.submits.find((x) => x.label === "first") })).filter((x) => x.s);
console.log(`first submit results: ${JSON.stringify(tally(firsts.map((x) => x.s.result)))}`);
const others = recs.flatMap((r) => r.submits.filter((x) => x.label !== "first").map((s) => ({ r, s })));
if (others.length)
  console.log(`other submits: ${JSON.stringify(tally(others.map((x) => `${x.s.label}:${x.s.result}`)))}`);
const errs = recs.flatMap((r) => r.errors || r.log.filter((l) => l.ev === "error").map((l) => l.code));
console.log(`server errors: ${JSON.stringify(tally(errs))}`);
const closes = recs.flatMap((r) =>
  r.log.filter((l) => l.ev === "close" && l.code !== 1000).map((l) => `${l.code}${l.reason ? `:${l.reason}` : ""}`),
);
if (closes.length) console.log(`unexpected closes: ${JSON.stringify(tally(closes))}`);
for (const x of firsts) if (x.s.result !== "ack") fail(`${x.r.name}: first submit ${x.s.result}`);

const sendKey = (s) => s.sentAtHr ?? s.sentAt;
const acked = firsts.filter((x) => x.s.result === "ack");
console.log(`ack latency (first): ${stats(acked.map((x) => x.s.ackMs))}`);
const hr = firsts.map((x) => sendKey(x.s));
console.log(`send spread (first): ${(Math.max(...hr) - Math.min(...hr)).toFixed(2)} ms`);
const sched = firsts.map((x) => x.s.sentAt - x.r.scheduledAt);
console.log(`send - scheduled: ${stats(sched)}`);

const sendOrder = [...firsts].sort((a, b) => sendKey(a.s) - sendKey(b.s) || a.r.index - b.r.index).map((x) => x.r.name);
const ackOrder = [...acked].sort((a, b) => a.s.ackAt - b.s.ackAt || a.r.index - b.r.index).map((x) => x.r.name);
console.log(`send order:     ${fmt(sendOrder)}`);
console.log(`ack order:      ${fmt(ackOrder)}`);

// --- reveal ---------------------------------------------------------------
const withReveal = recs.filter((r) => r.revealed);
console.log(
  `revealed received by ${withReveal.length}/${recs.length}  timeouts: ${recs.filter((r) => r.revealTimeout).length}`,
);
if (!withReveal.length) {
  fail("no participant received the published results (host did not publish within REVEAL_TIMEOUT_MS?)");
} else {
  const key = (lst) => JSON.stringify(lst.map((e) => [e.name, e.answer]));
  const variants = tally(withReveal.map((r) => key(r.revealed)));
  if (Object.keys(variants).length > 1)
    fail(`participants received ${Object.keys(variants).length} different result lists`);
  const canonical = withReveal.find(
    (r) => key(r.revealed) === Object.entries(variants).sort((a, b) => b[1] - a[1])[0][0],
  ).revealed;
  const ours = new Set(names);
  const revealedOurs = canonical.filter((e) => ours.has(e.name));
  const foreign = canonical.filter((e) => !ours.has(e.name));
  const revealedNames = revealedOurs.map((e) => e.name);
  console.log(
    `revealed order: ${fmt(revealedNames)}${foreign.length ? `   (+${foreign.length} other participants' answers in the list)` : ""}`,
  );
  console.log(
    `reveal spread across VUs: ${Math.max(...withReveal.map((r) => r.revealAt)) - Math.min(...withReveal.map((r) => r.revealAt))} ms`,
  );

  const dup = Object.entries(tally(revealedNames)).filter(([, n]) => n > 1);
  if (dup.length) fail(`duplicates in revealed list: ${dup.map(([n, c]) => `${n}×${c}`).join(", ")}`);
  const lost = acked.map((x) => x.r.name).filter((n) => !revealedNames.includes(n));
  if (lost.length) fail(`acked but missing from revealed list: ${lost.join(", ")}`);
  const unexpected = revealedNames.filter((n) => !acked.some((x) => x.r.name === n));
  if (unexpected.length) console.log(`note: in revealed list without an ack in this run: ${unexpected.join(", ")}`);

  // final answer each VU expects to see (last acked submit)
  for (const r of recs) {
    const last = [...r.submits].reverse().find((s) => s.result === "ack" && s.ackMyAnswer);
    const e = revealedOurs.find((x) => x.name === r.name);
    if (last && e && e.answer !== last.ackMyAnswer.answer)
      fail(`${r.name}: revealed answer ${e.answer} != acked ${last.ackMyAnswer.answer}`);
  }
  // mine flag
  for (const r of withReveal) {
    const mine = r.revealed.filter((e) => e.mine).map((e) => e.name);
    const shouldHave = r.revealed.some((e) => e.name === r.name);
    if (shouldHave ? mine.length !== 1 || mine[0] !== r.name : mine.length !== 0)
      fail(`${r.name}: wrong mine flag ${JSON.stringify(mine)}`);
  }

  console.log(
    `inversions vs send order: ${inversions(revealedNames, sendOrder)}   vs ack order: ${inversions(revealedNames, ackOrder)}`,
  );

  if (scenario === "staggered" || scenario === "retry") {
    const expected = recs.map((r) => r.name); // index order = send order
    const same = JSON.stringify(revealedNames) === JSON.stringify(expected);
    console.log(`expected (index/send order) ${same ? "MATCHES" : "DIFFERS"}`);
    if (!same) fail("revealed order differs from send order");
  }
  if (scenario === "retry") {
    for (const x of others) {
      if (x.s.result !== "ack") fail(`${x.r.name} ${x.s.label}: ${x.s.result}`);
      else if (x.s.ackMyAnswer?.submitId !== x.s.submitId)
        fail(`${x.r.name} ${x.s.label}: ack points to ${x.s.ackMyAnswer?.submitId}`);
    }
  }
  if (scenario === "resubmit") {
    const re = others.filter((x) => x.s.label === "resubmit");
    const reOk = re
      .filter((x) => x.s.result === "ack")
      .sort((a, b) => sendKey(a.s) - sendKey(b.s))
      .map((x) => x.r.name);
    if (re.some((x) => x.s.result !== "ack")) {
      console.log(
        `resubmits rejected: ${JSON.stringify(tally(re.map((x) => x.s.result)))} (is 回答の送り直し allowed?)`,
      );
    }
    const tail = revealedNames.slice(revealedNames.length - reOk.length);
    const ok = JSON.stringify(tail) === JSON.stringify(reOk);
    console.log(`resubmitters (${fmt(reOk)}) at the back in resubmit order: ${ok ? "YES" : "NO"} (tail: ${fmt(tail)})`);
    if (!ok) fail("resubmitted answers are not at the back in resubmit order");
    const firstPass = revealedNames.filter((n) => !reOk.includes(n));
    console.log(`others keep burst arrival order; inversions vs send order: ${inversions(firstPass, sendOrder)}`);
  }
}

console.log(problems.length ? `\nFAIL (${problems.length})\n- ${problems.join("\n- ")}` : "\nPASS");
process.exit(problems.length ? 1 : 0);
