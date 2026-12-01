// biome-ignore-all lint/style/noNonNullAssertion: 前の expect で存在を確かめた値を取り出す（なければテストが落ちる）
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRoom, type ServerMessage, TestClient } from "./helpers";

// 最終順位: 主催者の順位ページ（watch_ranking）と、参加者への発表（announce_ranking）

type AdminRow = { pid: number; name: string; rank: number; tied: boolean; perRound: Array<number | null> };
type ParticipantRow = { rank: number; tied: boolean; name: string; mine: boolean };

/** 回答を送信し、state と ack を受け取る */
async function submit(c: TestClient, round: number, answer: string, submitId: string, epoch = 0) {
  c.send({ type: "submit", round, answer, submitId, epoch });
  const state = await c.expect("state");
  await c.expect("ack");
  return state;
}

function seqOf(state: ServerMessage, name: string): number {
  const row = (state.answers as Array<{ seq: number; name: string }>).find((r) => r.name === name);
  if (!row) throw new Error(`no answer of ${name}`);
  return row.seq;
}

/**
 * A・B・C の 3 人が参加し、第1問に B → A → C の順で回答。A・B を正解、C を不正解にして公開する。
 * 第1問の順位は B 1 位、A 2 位、C は順位なし
 */
async function setup() {
  const { roomId, adminToken } = await createRoom();
  const a = await TestClient.joined(roomId, "c-a", "A");
  const b = await TestClient.joined(roomId, "c-b", "B");
  const c = await TestClient.joined(roomId, "c-c", "C");
  // 参加は主催者に配るので、そろってからつなぐ
  const admin = await TestClient.admin(roomId, adminToken);
  await submit(b, 1, "答え", "s-b");
  await submit(a, 1, "答え", "s-a");
  await submit(c, 1, "ちがう", "s-c");
  let st = await admin.expect("state");
  st = await admin.expect("state");
  st = await admin.expect("state");
  for (const [name, mark] of [
    ["A", "correct"],
    ["B", "correct"],
    ["C", "wrong"],
  ] as const) {
    admin.send({ type: "set_mark", seq: seqOf(st, name), mark, epoch: 0 });
    await admin.expect("state");
  }
  admin.send({ type: "publish", round: 1, epoch: 0 });
  st = await admin.expect("state");
  for (const p of [a, b, c]) await p.expect("state");
  return { roomId, adminToken, admin, a, b, c, st };
}

describe("最終順位の発表", () => {
  it("発表すると参加者の state に順位が入る（順位・同率・名前・自分の行だけで、問ごとの順位や内訳は入らない）", async () => {
    const { admin, a, b, c } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    const ast = await admin.expect("state");
    expect(ast.rankingAnnounced).toBe(true);

    const aState = await a.expect("state");
    expect(aState.ranking).toEqual({
      rounds: [1],
      rows: [
        { rank: 1, tied: false, name: "B", mine: false },
        { rank: 2, tied: false, name: "A", mine: true },
        { rank: 3, tied: false, name: "C", mine: false },
      ],
    });
    const raw = JSON.stringify(aState);
    expect(raw).not.toContain("perRound");
    for (const row of (aState.ranking as { rows: Array<Record<string, unknown>> }).rows) {
      expect(Object.keys(row).sort()).toEqual(["mine", "name", "rank", "tied"]);
    }
    expect(((await b.expect("state")).ranking as { rows: ParticipantRow[] }).rows[0]!.mine).toBe(true);
    expect(((await c.expect("state")).ranking as { rows: ParticipantRow[] }).rows[2]!.mine).toBe(true);

    admin.close();
    a.close();
    b.close();
    c.close();
  });

  it("発表していなければ参加者の state に順位は入らず、主催者の rankingAnnounced は false", async () => {
    const { admin, a } = await setup();
    a.send({ type: "rename", name: "A2" });
    const st = await a.expect("state");
    expect(st.ranking).toBeUndefined();
    await a.expect("ack");
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    admin.close();
    a.close();
  });

  it("「次の問題」で発表が消え、参加者は回答の画面（順位なしの state）に戻る", async () => {
    const { roomId, admin, a } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await admin.expect("state");
    expect((await a.expect("state")).ranking).toBeDefined();

    admin.send({ type: "next_question", fromRound: 1, epoch: 0 });
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    const st = await a.expect("state");
    expect(st.question).toEqual({ round: 2, status: "open" });
    expect(st.ranking).toBeUndefined();
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(s.storage.sql.exec("SELECT 1 FROM meta WHERE key = 'ranking_announced'").toArray()).toHaveLength(0);
    });
    admin.close();
    a.close();
  });

  it("問題のリセットで発表が消える", async () => {
    const { admin, a } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");

    admin.send({ type: "reset_rounds" });
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    const st = await a.expect("state");
    expect(st.ranking).toBeUndefined();
    expect(st.question).toEqual({ round: 1, status: "open" });
    admin.close();
    a.close();
  });

  it("主催者以外は発表できない（参加者は unauthorized、hello の前は切断）", async () => {
    const { roomId, admin, a } = await setup();
    a.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await a.expectError("unauthorized");
    a.send({ type: "watch_ranking", watching: true });
    await a.expectError("unauthorized");
    expect(await admin.sync()).toEqual([]);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(s.storage.sql.exec("SELECT 1 FROM meta WHERE key = 'ranking_announced'").toArray()).toHaveLength(0);
    });
    const anon = await TestClient.connect(roomId);
    anon.send({ type: "announce_ranking", round: 1, epoch: 0 });
    expect((await anon.waitClose()).code).toBe(1008);
    admin.close();
    a.close();
  });

  it("発表中に判定を変えると、順位を計算し直して参加者に配る", async () => {
    const { admin, a, st } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");

    // B を不正解に変える → A が 1 位、B・C は同率の 2 位
    admin.send({ type: "set_mark", seq: seqOf(st, "B"), mark: "wrong", epoch: 0 });
    await admin.expect("state");
    expect(((await a.expect("state")).ranking as { rows: ParticipantRow[] }).rows).toEqual([
      { rank: 1, tied: false, name: "A", mine: true },
      { rank: 2, tied: true, name: "B", mine: false },
      { rank: 2, tied: true, name: "C", mine: false },
    ]);
    admin.close();
    a.close();
  });

  it("発表中の名前の変更・参加も、順位に入れて参加者に配る", async () => {
    const { roomId, admin, a, b } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");

    b.send({ type: "rename", name: "Bさん" });
    await b.expect("state");
    await b.expect("ack");
    expect(((await a.expect("state")).ranking as { rows: ParticipantRow[] }).rows[0]!.name).toBe("Bさん");

    const d = await TestClient.joined(roomId, "c-d", "D");
    const rows = ((await a.expect("state")).ranking as { rows: ParticipantRow[] }).rows;
    expect(rows.map((r) => [r.name, r.rank, r.tied])).toEqual([
      ["Bさん", 1, false],
      ["A", 2, false],
      ["C", 3, true],
      ["D", 3, true],
    ]);
    admin.close();
    a.close();
    b.close();
    d.close();
  });

  it("公開済みの問題がなければ発表しない。古い epoch の発表も何もしない", async () => {
    const { adminToken, roomId } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-none", "P");
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    expect(await p.sync()).toEqual([]);

    admin.send({ type: "publish", round: 1, epoch: 0 });
    await admin.expect("state");
    await p.expect("state");
    admin.send({ type: "reset_rounds" });
    await admin.expect("state");
    await p.expect("state");
    admin.send({ type: "publish", round: 1, epoch: 1 });
    await admin.expect("state");
    await p.expect("state");
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    admin.send({ type: "announce_ranking", epoch: 1 });
    await admin.expectError("bad_request");
    admin.send({ type: "announce_ranking", round: 2, epoch: 1 });
    expect((await admin.expect("state")).rankingAnnounced).toBe(false);
    expect(await p.sync()).toEqual([]);
    admin.close();
    p.close();
  });

  it("受付中の問題があるときは発表しない（現在の問題が公開済みで round が一致するときだけ）", async () => {
    const { roomId, adminToken, admin, a, b } = await setup();
    // 第2問（受付中）に進む。公開済みの第1問はあるが、受付中なので発表しない
    admin.send({ type: "next_question", fromRound: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");
    for (const round of [1, 2]) {
      admin.send({ type: "announce_ranking", round, epoch: 0 });
      const st = await admin.expect("state");
      expect(st.rankingAnnounced).toBe(false);
      expect(st.currentRound).toBe(2);
    }
    expect(await a.sync()).toEqual([]);
    // 受付中の第2問に回答できる
    await submit(a, 2, "第2問", "s-a2");
    await admin.expect("state");

    // 第2問を公開すれば、round 2 で発表できる（古い round 1 では何もしない）。
    // 送信の回数の制限にかからないよう、別の主催者の接続から操作する
    const admin2 = await TestClient.admin(roomId, adminToken);
    admin2.send({ type: "publish", round: 2, epoch: 0 });
    await admin2.expect("state");
    await a.expect("state");
    admin2.send({ type: "announce_ranking", round: 1, epoch: 0 });
    expect((await admin2.expect("state")).rankingAnnounced).toBe(false);
    admin2.send({ type: "announce_ranking", round: 2, epoch: 0 });
    expect((await admin2.expect("state")).rankingAnnounced).toBe(true);
    expect(((await a.expect("state")).ranking as { rounds: number[] }).rounds).toEqual([1, 2]);
    admin.close();
    admin2.close();
    a.close();
    b.close();
  });

  it("発表中でも、未公開の問題への判定は参加者に配らない（公開済みの問題への判定だけ配る）", async () => {
    const { admin, a, b, st } = await setup();
    admin.send({ type: "announce_ranking", round: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");
    // 発表中に次の問題へ進むと発表は消えるので、ここでは公開済みの第1問の判定だけを確かめる。
    // 未公開の問題の判定は、次の問題で発表が消えたあとでしか起きないので、meta を戻して再現する
    admin.send({ type: "next_question", fromRound: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");
    await submit(b, 2, "第2問", "s-b2");
    const st2 = await admin.expect("state");
    await runInDurableObject(env.ROOM.getByName(st.roomId as string), (_i, s) => {
      s.storage.sql.exec("INSERT INTO meta (key, value) VALUES ('ranking_announced', '1')");
    });
    admin.send({ type: "set_mark", seq: seqOf(st2, "B"), mark: "correct", epoch: 0 });
    await admin.expect("state");
    expect(await a.sync()).toEqual([]);
    // 公開済みの第1問の判定は、発表中なので配る（順位が変わりうる）
    admin.send({ type: "set_mark", seq: seqOf(st, "C"), mark: "correct", epoch: 0 });
    await admin.expect("state");
    expect((await a.expect("state")).ranking).toBeDefined();
    admin.close();
    a.close();
    b.close();
  });
});

describe("主催者の順位ページ（watch_ranking）", () => {
  it("watch_ranking: false にすると、その接続の state から ranking が消える（ほかの接続は見たまま）", async () => {
    const { roomId, adminToken, admin } = await setup();
    const other = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "watch_ranking", watching: true });
    expect((await admin.expect("state")).ranking).toBeDefined();
    other.send({ type: "watch_ranking", watching: true });
    expect((await other.expect("state")).ranking).toBeDefined();
    admin.send({ type: "watch_ranking", watching: false });
    expect((await admin.expect("state")).ranking).toBeUndefined();
    // 以後の配信でも入らない（見ている接続には入る）
    admin.send({ type: "set_settings", allowResubmit: true });
    expect((await admin.expect("state")).ranking).toBeUndefined();
    expect((await other.expect("state")).ranking).toBeDefined();
    admin.close();
    other.close();
  });

  it("順位は、順位を変えうる操作（判定・公開・名前の変更・参加・リセット）のときだけ作り直す", async () => {
    const { roomId, admin, a, st } = await setup();
    const stub = env.ROOM.getByName(roomId);
    admin.send({ type: "watch_ranking", watching: true });
    await admin.expect("state");
    const mark = () =>
      runInDurableObject(stub, (instance) => {
        const r = (instance as unknown as { rankingCache: object | null }).rankingCache;
        if (r) (r as { marker?: boolean }).marker = true;
        return r !== null;
      });
    const marked = () =>
      runInDurableObject(
        stub,
        (instance) =>
          (instance as unknown as { rankingCache: { marker?: boolean } | null }).rankingCache?.marker === true,
      );
    expect(await mark()).toBe(true);
    // 順位を変えない操作（設定・受付中の問題への送信）では作り直さない
    admin.send({ type: "set_settings", allowResubmit: true });
    await admin.expect("state");
    await a.expect("state");
    admin.send({ type: "next_question", fromRound: 1, epoch: 0 });
    await admin.expect("state");
    await a.expect("state");
    await submit(a, 2, "第2問", "s-cache");
    await admin.expect("state");
    expect(await marked()).toBe(true);
    // 判定で作り直す
    admin.send({ type: "set_mark", seq: seqOf(st, "C"), mark: "correct", epoch: 0 });
    await admin.expect("state");
    expect(await marked()).toBe(false);
    admin.close();
    a.close();
  });
});

describe("主催者の順位ページ（watch_ranking）の配信", () => {
  it("見ている接続にだけ、問ごとの順位を含む順位を state で送り、判定・公開・名前の変更・参加・リセットのたびに送り直す", async () => {
    const { roomId, adminToken, admin, a, st } = await setup();
    const watcher = await TestClient.admin(roomId, adminToken);
    watcher.send({ type: "watch_ranking", watching: true });
    const w = await watcher.expect("state");
    expect(w.ranking).toEqual({
      rounds: [1],
      rows: [
        { pid: 2, name: "B", rank: 1, tied: false, perRound: [1] },
        { pid: 1, name: "A", rank: 2, tied: false, perRound: [2] },
        { pid: 3, name: "C", rank: 3, tied: false, perRound: [null] },
      ],
    });

    // 判定
    admin.send({ type: "set_mark", seq: seqOf(st, "C"), mark: "correct", epoch: 0 });
    expect((await admin.expect("state")).ranking).toBeUndefined();
    expect(((await watcher.expect("state")).ranking as { rows: AdminRow[] }).rows[2]).toMatchObject({
      name: "C",
      perRound: [3],
    });
    // 公開済みの問題の判定は参加者にも配られる
    await a.expect("state");
    // 名前の変更（受付中でなく公開済みなので、参加者にも配られる）
    a.send({ type: "rename", name: "A2" });
    await a.expect("state");
    await a.expect("ack");
    await admin.expect("state");
    expect(((await watcher.expect("state")).ranking as { rows: AdminRow[] }).rows[1]!.name).toBe("A2");
    // 参加
    const d = await TestClient.joined(roomId, "c-d2", "D");
    // 参加は順位ページを開いている接続にだけ配る
    const joined = (await watcher.expect("state")).ranking as { rows: AdminRow[] };
    expect(joined.rows.at(-1)).toMatchObject({ name: "D", perRound: [null] });
    // 次の問題・リセット
    admin.send({ type: "next_question", fromRound: 1, epoch: 0 });
    await admin.expect("state");
    expect(((await watcher.expect("state")).ranking as { rounds: number[] }).rounds).toEqual([1]);
    admin.send({ type: "reset_rounds" });
    await admin.expect("state");
    const reset = (await watcher.expect("state")).ranking as { rounds: number[]; rows: AdminRow[] };
    expect(reset.rounds).toEqual([]);
    expect(reset.rows.every((r) => r.rank === 1 && r.perRound.length === 0)).toBe(true);

    // 閉じたら入らない
    watcher.send({ type: "watch_ranking", watching: false });
    expect((await watcher.expect("state")).ranking).toBeUndefined();
    admin.close();
    watcher.close();
    a.close();
    d.close();
  });

  it("hello で watchRanking を送れば、最初の state から順位が入る（順位ページを開いたまま再接続したとき）", async () => {
    const { roomId, adminToken, admin } = await setup();
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "admin", adminToken, watchRanking: true });
    expect(((await c.expect("state")).ranking as { rounds: number[] }).rounds).toEqual([1]);
    c.send({ type: "watch_ranking", watching: "yes" });
    await c.expectError("bad_request");
    admin.close();
    c.close();
  });
});
