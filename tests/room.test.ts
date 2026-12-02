// biome-ignore-all lint/style/noNonNullAssertion: 前の expect で存在を確かめた値を取り出す（なければテストが落ちる）
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRoom, type ServerMessage, TestClient } from "./helpers";

type AdminAnswer = { seq: number; rank: number; pid: number; name: string; answer: string; mark: string | null };
type Result = { rank: number; pid: number; name: string; answer: string; mark: string | null; mine: boolean };

function answersOf(state: ServerMessage): AdminAnswer[] {
  return state.answers as AdminAnswer[];
}

/** 回答を送信し、state と ack を受け取る */
async function submit(c: TestClient, round: number, answer: string, submitId: string) {
  c.send({ type: "submit", round, answer, submitId });
  const state = await c.expect("state");
  const ack = await c.expect("ack");
  expect(ack).toMatchObject({ for: "submit", submitId });
  return state;
}

describe("管理者認証", () => {
  it("トークン不一致は 4401 で切断する", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "admin", adminToken: "wrong-token" });
    expect((await c.waitClose()).code).toBe(4401);
  });

  it("トークン欠落も 4401 で切断する", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "admin" });
    expect((await c.waitClose()).code).toBe(4401);
  });

  it("正しいトークンで管理者 state を受け取る", async () => {
    const { roomId, adminToken } = await createRoom();
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "admin", adminToken });
    const state = await c.expect("state");
    expect(state).toMatchObject({
      roomId,
      allowResubmit: true,
      currentRound: 1,
      viewRound: 1,
      rounds: [{ round: 1, status: "open", answerCount: 0 }],
      answers: [],
    });
    c.close();
  });

  it("hello より先に他のメッセージを送ると切断する", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.connect(roomId);
    c.send({ type: "join", name: "早すぎ" });
    expect((await c.waitClose()).code).toBe(1008);
  });

  it("参加者は管理者操作を実行できない", async () => {
    const { roomId } = await createRoom();
    const p = await TestClient.joined(roomId, "p-unauth", "参加者");
    p.send({ type: "publish", round: 1 });
    await p.expectError("unauthorized");
    p.close();
  });
});

describe("回答の順序と送信判定", () => {
  it("順位は到着順（seq 昇順）で 1 から振る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const b = await TestClient.joined(roomId, "c-b", "Bob");
    const c = await TestClient.joined(roomId, "c-c", "Carol");

    await submit(b, 1, "答えB", "s-b");
    await submit(c, 1, "答えC", "s-c");
    await submit(a, 1, "答えA", "s-a");

    const received = await admin.sync();
    const last = received.filter((m) => m.type === "state").at(-1)!;
    const answers = answersOf(last);
    expect(answers.map((x) => [x.rank, x.name, x.answer])).toEqual([
      [1, "Bob", "答えB"],
      [2, "Carol", "答えC"],
      [3, "Alice", "答えA"],
    ]);
    expect(answers[0]!.seq).toBeLessThan(answers[1]!.seq);
    expect(answers[1]!.seq).toBeLessThan(answers[2]!.seq);
    // 管理者には各送信ごとに state が届く
    expect(received.filter((m) => m.type === "state")).toHaveLength(3);
  });

  it("送り直し許可: 旧回答を消して最後尾に移り、正誤は引き継がない", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "set_settings", allowResubmit: true });
    await admin.expect("state");

    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const b = await TestClient.joined(roomId, "c-b", "Bob");
    await submit(a, 1, "最初の回答", "s-a1");
    await submit(b, 1, "Bの回答", "s-b1");

    let st = (await admin.sync()).at(-1)!;
    const aSeq = answersOf(st)[0]!.seq;
    admin.send({ type: "set_mark", seq: aSeq, mark: "correct" });
    st = await admin.expect("state");
    expect(answersOf(st)[0]!.mark).toBe("correct");

    const aState = await submit(a, 1, "修正した回答", "s-a2");
    expect(aState.myAnswer).toEqual({ answer: "修正した回答", submitId: "s-a2" });

    st = await admin.expect("state");
    const answers = answersOf(st);
    expect(answers.map((x) => [x.rank, x.name, x.answer, x.mark])).toEqual([
      [1, "Bob", "Bの回答", null],
      [2, "Alice", "修正した回答", null],
    ]);
    expect(answers[1]!.seq).toBeGreaterThan(aSeq);
    expect(st.rounds).toEqual([{ round: 1, status: "open", answerCount: 2 }]);
  });

  it("送り直し不許可: 回答済みの参加者の新しい送信は already_submitted", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "set_settings", allowResubmit: false });
    expect(await admin.expect("state")).toMatchObject({ allowResubmit: false });
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await submit(a, 1, "最初", "s-1");
    a.send({ type: "submit", round: 1, answer: "二回目", submitId: "s-2" });
    await a.expectError("already_submitted");
  });

  it("公開後の送信は not_accepting", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    await a.expect("state");
    a.send({ type: "submit", round: 1, answer: "遅い回答", submitId: "s-late" });
    await a.expectError("not_accepting");
  });

  it("冪等: 同じ submitId の再送は ack だけを返し seq を消費しない。公開後の再送も ack", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await submit(a, 1, "回答", "s-same");
    const before = answersOf(await admin.expect("state"));

    // 再送: ack のみ（state は来ない）
    a.send({ type: "submit", round: 1, answer: "回答", submitId: "s-same" });
    expect(await a.expect("ack")).toMatchObject({ for: "submit", submitId: "s-same" });
    expect(await a.sync()).toEqual([]);
    // 管理者にも配信されない
    expect(await admin.sync()).toEqual([]);

    // 公開後の再送も ack（FR-19）
    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    await a.expect("state");
    a.send({ type: "submit", round: 1, answer: "回答", submitId: "s-same" });
    expect(await a.expect("ack")).toMatchObject({ for: "submit", submitId: "s-same" });

    admin.send({ type: "get_round", round: 1 });
    const after = answersOf(await admin.expect("state"));
    expect(after).toEqual(before);
  });

  it("冪等: 送り直し後に古い submitId の再送が遅れて届いても上書きせず ack（現在の回答付き）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "set_settings", allowResubmit: true });
    await admin.expect("state");

    // A（id1）を送信 → ack 前に切断 → 再接続して B（id2）が受理される
    const first = await TestClient.joined(roomId, "c-stale", "Stale");
    first.send({ type: "submit", round: 1, answer: "A", submitId: "id1" });
    await first.expect("state");
    first.close();
    const second = await TestClient.participant(roomId, "c-stale");
    await submit(second, 1, "B", "id2");
    const before = answersOf((await admin.sync()).at(-1)!);
    expect(before.map((x) => x.answer)).toEqual(["B"]);

    // id1 の再送が遅れて届く: 上書きせず、現在の回答（B）を添えて ack
    second.send({ type: "submit", round: 1, answer: "A", submitId: "id1" });
    expect(await second.expect("ack")).toEqual({
      type: "ack",
      for: "submit",
      submitId: "id1",
      myAnswer: { answer: "B", submitId: "id2" },
    });
    expect(await second.sync()).toEqual([]);
    expect(await admin.sync()).toEqual([]);
    admin.send({ type: "get_round", round: 1 });
    expect(answersOf(await admin.expect("state"))).toEqual(before);
  });

  it("入力検証: 空・201 文字以上は invalid_answer、未登録は not_joined", async () => {
    const { roomId } = await createRoom();
    const guest = await TestClient.participant(roomId, "c-guest");
    guest.send({ type: "submit", round: 1, answer: "x", submitId: "s-g" });
    await guest.expectError("not_joined");

    const a = await TestClient.joined(roomId, "c-a", "Alice");
    a.send({ type: "submit", round: 1, answer: " \n\t ", submitId: "s-1" });
    await a.expectError("invalid_answer");
    a.send({ type: "submit", round: 1, answer: "あ".repeat(201), submitId: "s-2" });
    await a.expectError("invalid_answer");
    // 改行も 1 文字と数える: 改行込みで 201 文字は不可
    a.send({ type: "submit", round: 1, answer: `一\n${"あ".repeat(199)}`, submitId: "s-2b" });
    await a.expectError("invalid_answer");
    // 改行は残して受け付ける（前後の空白・改行は除く）。改行込みで 200 文字ちょうどは可
    const st = await submit(a, 1, `  \n一行目\n二行目${"い".repeat(192)}\n  `, "s-3");
    expect((st.myAnswer as { answer: string }).answer).toBe(`一行目\n二行目${"い".repeat(192)}`);
  });

  it("改行: CRLF / CR は LF にそろえ、改行以外の制御文字は空白に置換する", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-nl", "Alice");
    const st = await submit(a, 1, "一行目\r\n二行目\r三行目\t四\u0000五\n\n六", "s-nl");
    const expected = "一行目\n二行目\n三行目 四 五\n\n六";
    expect((st.myAnswer as { answer: string }).answer).toBe(expected);
    const adminState = (await admin.sync()).at(-1)!;
    expect(answersOf(adminState)[0]!.answer).toBe(expected);
  });

  it("改行: U+2028 / U+2029 は LF にそろえ、3 つ以上続く改行（空白だけの行を含む）は 2 つにまとめる", async () => {
    const { roomId } = await createRoom();
    const a = await TestClient.joined(roomId, "c-nl2", "Alice");
    const st1 = await submit(a, 1, "一\u2028二\u2029三", "s-ls");
    expect((st1.myAnswer as { answer: string }).answer).toBe("一\n二\n三");
    const b = await TestClient.joined(roomId, "c-nl2b", "Bob");
    const st2 = await submit(b, 1, "a\n\n\n\nb\n \n\u3000\n\nc\n\nd", "s-runs");
    expect((st2.myAnswer as { answer: string }).answer).toBe("a\n\nb\n\nc\n\nd");
  });

  it("改行: まとめた後の長さで数える（改行 100 個＋198 文字は 200 文字として受け付ける）", async () => {
    const { roomId } = await createRoom();
    const a = await TestClient.joined(roomId, "c-nl3", "Alice");
    const st = await submit(a, 1, `${"あ".repeat(99)}${"\n".repeat(100)}${"い".repeat(99)}`, "s-many");
    expect((st.myAnswer as { answer: string }).answer).toBe(`${"あ".repeat(99)}\n\n${"い".repeat(99)}`);
  });

  it("絵文字（サロゲートペア）はコードポイントで数え、200 個まで受け付ける", async () => {
    const { roomId } = await createRoom();
    const a = await TestClient.joined(roomId, "c-emoji", "Alice");
    a.send({ type: "submit", round: 1, answer: "😀".repeat(201), submitId: "s-e1" });
    await a.expectError("invalid_answer");
    const st = await submit(a, 1, "😀".repeat(200), "s-e2");
    expect((st.myAnswer as { answer: string }).answer).toBe("😀".repeat(200));
  });
});

describe("送り直しの設定（新しいルームは許可・既存のルームはそのまま）", () => {
  /** ルームの meta の allow_resubmit（なければ null） */
  async function storedAllowResubmit(roomId: string): Promise<string | null> {
    return runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      const row = s.storage.sql
        .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'allow_resubmit'")
        .toArray()[0];
      return row?.value ?? null;
    });
  }

  it("新しいルームは最初から送り直しを許可し、設定を送らなくても回答済みの参加者が送り直せる", async () => {
    const { roomId } = await createRoom();
    expect(await storedAllowResubmit(roomId)).toBe("1");
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const first = await submit(a, 1, "最初", "s-1");
    expect(first.allowResubmit).toBe(true);
    const second = await submit(a, 1, "直した", "s-2");
    expect(second.myAnswer).toEqual({ answer: "直した", submitId: "s-2" });
  });

  it("主催者は不許可にでき、許可に戻せる（保存した値を使う）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await admin.sync();
    admin.send({ type: "set_settings", allowResubmit: false });
    expect(await admin.expect("state")).toMatchObject({ allowResubmit: false });
    expect(await a.expect("state")).toMatchObject({ allowResubmit: false });
    expect(await storedAllowResubmit(roomId)).toBe("0");

    await submit(a, 1, "最初", "s-1");
    a.send({ type: "submit", round: 1, answer: "二回目", submitId: "s-2" });
    await a.expectError("already_submitted");

    admin.send({ type: "set_settings", allowResubmit: true });
    await admin.sync();
    await a.sync();
    expect(await storedAllowResubmit(roomId)).toBe("1");
    const st = await submit(a, 1, "三回目", "s-3");
    expect(st.myAnswer).toEqual({ answer: "三回目", submitId: "s-3" });
  });

  it("不許可で保存された既存のルームは、つなぎ直しても不許可のまま", async () => {
    const { roomId, adminToken } = await createRoom();
    // 初期値が不許可だったころに作られたルームを再現する
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      s.storage.sql.exec("UPDATE meta SET value = '0' WHERE key = 'allow_resubmit'");
    });
    const admin = await TestClient.connect(roomId);
    admin.send({ type: "hello", role: "admin", adminToken });
    expect(await admin.expect("state")).toMatchObject({ allowResubmit: false });
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await submit(a, 1, "最初", "s-1");
    a.send({ type: "submit", round: 1, answer: "二回目", submitId: "s-2" });
    await a.expectError("already_submitted");
    expect(await storedAllowResubmit(roomId)).toBe("0");
  });

  it("値が保存されていないルームは不許可として扱い、値を書き足さない", async () => {
    const { roomId, adminToken } = await createRoom();
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      s.storage.sql.exec("DELETE FROM meta WHERE key = 'allow_resubmit'");
    });
    const admin = await TestClient.connect(roomId);
    admin.send({ type: "hello", role: "admin", adminToken });
    expect(await admin.expect("state")).toMatchObject({ allowResubmit: false });
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await submit(a, 1, "最初", "s-1");
    a.send({ type: "submit", round: 1, answer: "二回目", submitId: "s-2" });
    await a.expectError("already_submitted");
    expect(await storedAllowResubmit(roomId)).toBeNull();
  });
});

describe("参加者への配信（公開前に他人の情報を漏らさない）", () => {
  it("公開前は他人の回答・正誤・回答数を受け取らず、公開後に全回答と正誤を受け取る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-secret-a", "Alice");
    const b = await TestClient.joined(roomId, "c-secret-b", "Bob");

    const aState = await submit(a, 1, "Aの回答", "s-a");
    // 自分宛ての state にも順位・正誤・results は含まれない
    expect(aState.results).toBeUndefined();
    expect(JSON.stringify(aState)).not.toContain("rank");

    const adminState = (await admin.sync()).at(-1)!;
    const seq = answersOf(adminState)[0]!.seq;
    admin.send({ type: "set_mark", seq, mark: "correct" });
    await admin.expect("state");

    // B: 他人の送信・正誤マークを契機に何も届かない
    expect(await b.sync()).toEqual([]);
    // A: 自分の回答への正誤マークも届かない
    expect(await a.sync()).toEqual([]);

    // B が送信しても、B に届くのは自分の回答だけ
    const bState = await submit(b, 1, "Bの回答", "s-b");
    expect(bState.results).toBeUndefined();
    expect(JSON.stringify(bState)).not.toContain("Aの回答");
    expect(JSON.stringify(bState)).not.toContain("c-secret-a");
    expect(await a.sync()).toEqual([]);

    // 公開: 全員に全回答と正誤が届く
    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    const published = await b.expect("state");
    expect(published.question).toEqual({ round: 1, status: "published" });
    const results = published.results as Result[];
    expect(results.map((r) => [r.rank, r.name, r.answer, r.mark, r.mine])).toEqual([
      [1, "Alice", "Aの回答", "correct", false],
      [2, "Bob", "Bの回答", null, true],
    ]);
    // 他人の clientId は送らない
    const raw = JSON.stringify(published);
    expect(raw).not.toContain("c-secret-a");
    expect(raw).not.toContain("c-secret-b");
    await a.expect("state");

    // 公開後の正誤変更はリアルタイムに反映される
    admin.send({ type: "set_mark", seq, mark: "wrong" });
    await admin.expect("state");
    const marked = await b.expect("state");
    expect((marked.results as Result[])[0]!.mark).toBe("wrong");
    expect(((await a.expect("state")).results as Result[])[0]!.mark).toBe("wrong");
  });

  it("受付中の名前変更は他の参加者に配信しない。公開後は配信する", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const b = await TestClient.joined(roomId, "c-b", "Bob");

    a.send({ type: "rename", name: "Alicia" });
    await a.expect("state");
    await a.expect("ack");
    expect(await b.sync()).toEqual([]);
    expect((await admin.expect("state")).type).toBe("state");

    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");

    a.send({ type: "rename", name: "Ally" });
    await a.expect("state");
    await a.expect("ack");
    expect((await b.expect("state")).type).toBe("state");
  });
});

describe("名前", () => {
  it("正規化名が衝突する名前は name_taken。自分の大文字小文字違いは許可。過去の回答は新しい名前で表示する", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const b = await TestClient.joined(roomId, "c-b", "Bob");

    // 全角・大文字・ゼロ幅文字を含んでも同じ名前とみなす
    b.send({ type: "rename", name: "ＡＬＩ​ＣＥ" });
    await b.expectError("name_taken");
    const c = await TestClient.participant(roomId, "c-c");
    c.send({ type: "join", name: "alice" });
    await c.expectError("name_taken");

    // 自分の名前の大文字小文字違いは許可
    a.send({ type: "rename", name: "ALICE" });
    expect(((await a.expect("state")).me as { name: string }).name).toBe("ALICE");
    await a.expect("ack");

    // 第1問に回答 → 公開 → 第2問へ
    await submit(a, 1, "第1問の回答", "s-a1");
    admin.send({ type: "publish", round: 1 });
    admin.send({ type: "next_question", fromRound: 1 });
    await admin.sync();

    // 名前変更後、過去の回答も新しい名前で表示する
    await a.sync();
    a.send({ type: "rename", name: "Alicia" });
    await a.expect("state");
    await a.expect("ack");
    admin.send({ type: "get_round", round: 1 });
    let st = await admin.expect("state");
    while (st.viewRound !== 1) st = await admin.expect("state");
    expect(answersOf(st).map((x) => x.name)).toEqual(["Alicia"]);
  });

  it("名前の整形: 制御文字は空白、Cf 文字は除去、前後の空白を除去。空・21 文字以上は invalid_name", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.participant(roomId, "c-n");
    c.send({ type: "join", name: " ​‍ " });
    await c.expectError("invalid_name");
    c.send({ type: "join", name: "あ".repeat(21) });
    await c.expectError("invalid_name");
    c.send({ type: "join", name: "  山田\t太​郎  " });
    const st = await c.expect("state");
    expect(st.me).toMatchObject({ name: "山田 太郎" });
    await c.expect("ack");
    // 登録済みの接続からの join は bad_request
    c.send({ type: "join", name: "別名" });
    await c.expectError("bad_request");
  });

  it("登録済みの clientId で再接続すると名前と回答を復元する", async () => {
    const { roomId } = await createRoom();
    const a = await TestClient.joined(roomId, "c-restore", "Alice");
    await submit(a, 1, "回答", "s-r");
    a.close();
    const again = await TestClient.connect(roomId);
    again.send({ type: "hello", role: "participant", clientId: "c-restore" });
    const st = await again.expect("state");
    expect(st.me).toMatchObject({ name: "Alice" });
    expect(st.myAnswer).toEqual({ answer: "回答", submitId: "s-r" });
  });
});

describe("接続", () => {
  it("同じ clientId の新しい接続は古い接続を 4408 で置き換える", async () => {
    const { roomId } = await createRoom();
    const first = await TestClient.joined(roomId, "c-dup", "Dup");
    const second = await TestClient.participant(roomId, "c-dup");
    expect((await first.waitClose()).code).toBe(4408);
    second.send({ type: "submit", round: 1, answer: "ok", submitId: "s-d" });
    await second.expect("state");
  });

  it("管理者は 5 接続まで。6 接続目は 4409", async () => {
    const { roomId, adminToken } = await createRoom();
    for (let i = 0; i < 5; i++) await TestClient.admin(roomId, adminToken);
    const sixth = await TestClient.connect(roomId);
    sixth.send({ type: "hello", role: "admin", adminToken });
    expect((await sixth.waitClose()).code).toBe(4409);
  });

  it("同時に届いた管理者 hello でも 5 接続までしか認証しない", async () => {
    const { roomId, adminToken } = await createRoom();
    const clients = await Promise.all(Array.from({ length: 7 }, () => TestClient.connect(roomId)));
    // hello をまとめて送り、トークン検証の await が並行する状況を作る
    for (const c of clients) c.send({ type: "hello", role: "admin", adminToken });
    const outcomes = await Promise.all(
      clients.map(async (c) => {
        const msg = await c.next().catch(() => null);
        if (msg?.type === "state") return "state";
        return (await c.waitClose()).code;
      }),
    );
    expect(outcomes.filter((o) => o === "state")).toHaveLength(5);
    expect(outcomes.filter((o) => o === 4409)).toHaveLength(2);
  });

  it("レート制限: バースト超過は rate_limited", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.participant(roomId, "c-rate");
    for (let i = 0; i < 12; i++) c.send({ type: "__noop__" });
    const msgs: ServerMessage[] = [];
    for (let i = 0; i < 12; i++) msgs.push(await c.next());
    expect(msgs.some((m) => m.code === "rate_limited")).toBe(true);
  });

  it('ハートビート: "ping" には "pong" が返り、レート制限にもメッセージ処理にも届かない', async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.participant(roomId, "c-ping");
    // バースト（10）と連続違反の上限（10）を超える数を送っても切断されない
    const count = 30;
    for (let i = 0; i < count; i++) c.sendRaw("ping");
    const received = await c.sync();
    expect(received).toHaveLength(count);
    expect(received.every((m) => m.type === "__raw__" && m.data === "pong")).toBe(true);
    expect(c.closeInfo).toBeNull();
  });

  it('ハートビート: hello より前の "ping" でも切断されない', async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.connect(roomId);
    c.sendRaw("ping");
    expect(await c.next()).toEqual({ type: "__raw__", data: "pong" });
    c.send({ type: "hello", role: "participant", clientId: "c-ping-first" });
    await c.expect("state");
    expect(c.closeInfo).toBeNull();
  });

  it("クライアントが閉じると、サーバーも同じコードで閉じ返す（1006 にならない）", async () => {
    const { roomId } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const res = await stub.fetch(`http://example.com/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket" },
    });
    const ws = res.webSocket!;
    ws.accept();
    const closed = new Promise<CloseEvent>((resolve) => ws.addEventListener("close", resolve));
    const firstMessage = new Promise((resolve) => ws.addEventListener("message", resolve, { once: true }));
    ws.send(JSON.stringify({ type: "hello", role: "participant", clientId: "c-close" }));
    await firstMessage;
    ws.close(1000, "bye");
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000));
    const ev = await Promise.race([closed, timeout]);
    expect(ev).not.toBeNull();
    expect(ev!.code).toBe(1000);
    expect(ev!.wasClean).toBe(true);
  });

  it("4 KB を超えるメッセージは bad_request", async () => {
    const { roomId } = await createRoom();
    const c = await TestClient.participant(roomId, "c-big");
    c.send({ type: "join", name: "x".repeat(5000) });
    await c.expectError("bad_request");
  });
});

describe("問題の進行", () => {
  it("公開と次の問題は二重押ししても 1 回だけ進む", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin1 = await TestClient.admin(roomId, adminToken);
    const admin2 = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-p", "P");

    // 受付中のままの次の問題は何もせず最新状態を返す
    admin1.send({ type: "next_question", fromRound: 1 });
    expect(await admin1.expect("state")).toMatchObject({ currentRound: 1 });

    admin1.send({ type: "publish", round: 1 });
    admin2.send({ type: "publish", round: 1 });
    admin1.send({ type: "next_question", fromRound: 1 });
    admin2.send({ type: "next_question", fromRound: 1 });
    await admin1.sync();
    const last = (await admin2.sync()).at(-1)!;
    expect(last.currentRound).toBe(2);
    expect(last.viewRound).toBe(2);
    expect(last.rounds).toEqual([
      { round: 1, status: "published", answerCount: 0 },
      { round: 2, status: "open", answerCount: 0 },
    ]);

    // 参加者は新しい問題の回答入力に戻る
    const states = (await p.sync()).filter((m) => m.type === "state");
    expect(states.at(-1)).toMatchObject({ question: { round: 2, status: "open" }, myAnswer: null });
    expect(states.at(-1)!.results).toBeUndefined();

    // 過去の問題の回答は受け付けない
    p.send({ type: "submit", round: 1, answer: "古い", submitId: "s-old" });
    await p.expectError("not_accepting");

    // 存在しないラウンドは not_found
    admin1.send({ type: "get_round", round: 99 });
    await admin1.expectError("not_found");
  });
});
