// biome-ignore-all lint/style/noNonNullAssertion: 前の expect で存在を確かめた値を取り出す（なければテストが落ちる）
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRoom, type ServerMessage, TestClient } from "./helpers";

// 問題のリセット（主催者の reset_rounds）

const BASE = "http://example.com";
const PNG = () => {
  const out = new Uint8Array(64);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return out;
};

function imagePath(roomId: string, round: number): string {
  return `/api/rooms/${roomId}/rounds/${round}/image`;
}

/** 画像の送信・削除（epoch は ?epoch= で送る。null なら付けない） */
function writeImage(
  method: "PUT" | "DELETE",
  roomId: string,
  round: number,
  token: string,
  epoch: number | string | null,
): Promise<Response> {
  const query = epoch === null ? "" : `?epoch=${epoch}`;
  return exports.default.fetch(`${BASE}${imagePath(roomId, round)}${query}`, {
    method,
    headers:
      method === "PUT"
        ? { "Content-Type": "image/png", Authorization: `Bearer ${token}` }
        : { Authorization: `Bearer ${token}` },
    body: method === "PUT" ? PNG() : undefined,
  });
}

async function putImage(roomId: string, round: number, token: string, epoch = 0): Promise<{ image: { rev: number } }> {
  const res = await writeImage("PUT", roomId, round, token, epoch);
  expect(res.status).toBe(200);
  return (await res.json()) as { image: { rev: number } };
}

/** 回答を送信し、state と ack を受け取る */
async function submit(c: TestClient, round: number, answer: string, submitId: string, epoch = 0) {
  c.send({ type: "submit", round, answer, submitId, epoch });
  const state = await c.expect("state");
  const ack = await c.expect("ack");
  expect(ack).toMatchObject({ for: "submit", submitId });
  return state;
}

/** 公開 → 次の問題 */
async function advance(admin: TestClient, fromRound: number, epoch = 0): Promise<void> {
  admin.send({ type: "publish", round: fromRound, epoch });
  await admin.expect("state");
  admin.send({ type: "next_question", fromRound, epoch });
  await admin.expect("state");
}

/** 主催者がリセットし、その state を受け取る */
async function reset(admin: TestClient): Promise<ServerMessage> {
  admin.send({ type: "reset_rounds" });
  return admin.expect("state");
}

function tableCount(sql: SqlStorage, table: string): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n;
}

function metaOf(sql: SqlStorage, key: string): string | null {
  return sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null;
}

describe("問題のリセット", () => {
  it("回答・正誤・画像・問題を消して第1問（受付中）から始め、参加者・ルーム・トークン・送り直しの設定は残す", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    const b = await TestClient.joined(roomId, "c-b", "Bob");

    admin.send({ type: "set_settings", allowResubmit: true });
    await admin.expect("state");
    await a.expect("state");
    await b.expect("state");

    await submit(a, 1, "第1問A", "s-a1");
    const marked = await admin.expect("state");
    admin.send({ type: "set_mark", seq: (marked.answers as Array<{ seq: number }>)[0]!.seq, mark: "correct" });
    await admin.expect("state");
    await putImage(roomId, 1, adminToken);
    await admin.expect("state");
    await advance(admin, 1);
    await b.sync();
    await submit(b, 2, "第2問B", "s-b2");
    await admin.expect("state");
    await putImage(roomId, 2, adminToken);
    await admin.expect("state");
    await a.sync();
    await b.sync();

    const stateBefore = await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => ({
      tokenHash: metaOf(s.storage.sql, "admin_token_hash"),
      createdAt: metaOf(s.storage.sql, "created_at"),
    }));

    const st = await reset(admin);
    expect(st).toMatchObject({
      roomId,
      allowResubmit: true,
      currentRound: 1,
      viewRound: 1,
      rounds: [{ round: 1, status: "open", answerCount: 0 }],
      answers: [],
      image: null,
    });

    // 参加者には空の第1問が届く。名前はそのまま
    for (const [c, name] of [
      [a, "Alice"],
      [b, "Bob"],
    ] as const) {
      const ps = await c.expect("state");
      expect(ps).toMatchObject({
        allowResubmit: true,
        me: { name },
        question: { round: 1, status: "open" },
        myAnswer: null,
        image: null,
      });
      expect(ps.results).toBeUndefined();
    }

    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      const sql = s.storage.sql;
      expect(tableCount(sql, "answers")).toBe(0);
      expect(tableCount(sql, "submit_ids")).toBe(0);
      expect(tableCount(sql, "round_images")).toBe(0);
      expect(sql.exec("SELECT round, status FROM questions").toArray()).toEqual([{ round: 1, status: "open" }]);
      expect(tableCount(sql, "participants")).toBe(2);
      expect(metaOf(sql, "current_round")).toBe("1");
      expect(metaOf(sql, "room_id")).toBe(roomId);
      expect(metaOf(sql, "allow_resubmit")).toBe("1");
      expect(metaOf(sql, "admin_token_hash")).toBe(stateBefore.tokenHash);
      expect(metaOf(sql, "created_at")).toBe(stateBefore.createdAt);
    });

    // 画像は消え、GET は 404
    const img = await exports.default.fetch(`${BASE}${imagePath(roomId, 1)}`);
    expect(img.status).toBe(404);
    await img.body?.cancel();

    // 同じ参加者・同じ主催者トークンでそのまま続けられる
    await submit(a, 1, "やり直しA", "s-a1-new", st.epoch as number);
    expect((await admin.expect("state")).answers).toMatchObject([{ rank: 1, name: "Alice", answer: "やり直しA" }]);
    const again = await TestClient.admin(roomId, adminToken);
    again.close();
    admin.close();
    a.close();
    b.close();
  });

  it("送り直しを不許可にしたルームは、リセットしても不許可のまま（初期値の許可に戻さない）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "set_settings", allowResubmit: false });
    expect(await admin.expect("state")).toMatchObject({ allowResubmit: false });

    expect(await reset(admin)).toMatchObject({ allowResubmit: false, currentRound: 1 });
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(metaOf(s.storage.sql, "allow_resubmit")).toBe("0");
    });
    const a = await TestClient.joined(roomId, "c-a", "Alice");
    await submit(a, 1, "最初", "s-1", 1);
    a.send({ type: "submit", round: 1, answer: "二回目", submitId: "s-2", epoch: 1 });
    await a.expectError("already_submitted");
    admin.close();
    a.close();
  });

  it("過去の問題を見ている主催者も含め、主催者の全接続の表示中の問題を第1問に戻す", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const other = await TestClient.admin(roomId, adminToken);
    await advance(admin, 1);
    await other.sync();
    await advance(admin, 2);
    await other.sync();
    other.send({ type: "get_round", round: 2 });
    expect((await other.expect("state")).viewRound).toBe(2);

    await reset(admin);
    const st = await other.expect("state");
    expect(st).toMatchObject({ currentRound: 1, viewRound: 1, rounds: [{ round: 1, status: "open", answerCount: 0 }] });

    // 戻したあとも問題は普通に進められる
    await advance(admin, 1, 1);
    expect((await other.expect("state")).currentRound).toBe(1);
    expect(await other.expect("state")).toMatchObject({ currentRound: 2, viewRound: 2 });
    admin.close();
    other.close();
  });

  it("リセットのたびに epoch が 1 ずつ増え、参加者・主催者の state に入る（作成直後は 0）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.connect(roomId);
    admin.send({ type: "hello", role: "admin", adminToken });
    expect((await admin.expect("state")).epoch).toBe(0);
    const p = await TestClient.connect(roomId);
    p.send({ type: "hello", role: "participant", clientId: "c-ep" });
    expect((await p.expect("state")).epoch).toBe(0);

    expect((await reset(admin)).epoch).toBe(1);
    expect((await p.expect("state")).epoch).toBe(1);
    expect((await reset(admin)).epoch).toBe(2);
    expect((await p.expect("state")).epoch).toBe(2);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(metaOf(s.storage.sql, "epoch")).toBe("2");
    });
    admin.close();
    p.close();
  });

  it("主催者以外はリセットできない（参加者は unauthorized、hello の前は切断）", async () => {
    const { roomId } = await createRoom();
    const p = await TestClient.joined(roomId, "c-x", "参加者");
    await submit(p, 1, "回答", "s-x");
    p.send({ type: "reset_rounds" });
    await p.expectError("unauthorized");
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(tableCount(s.storage.sql, "answers")).toBe(1);
      expect(metaOf(s.storage.sql, "epoch")).toBeNull();
    });

    const anon = await TestClient.connect(roomId);
    anon.send({ type: "reset_rounds" });
    expect((await anon.waitClose()).code).toBe(1008);
    p.close();
  });

  it("古い epoch の submit は受け付けず（stale_epoch）、新しい第1問に入らない", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-old", "Old");

    await submit(a, 1, "リセット前の回答", "s-before");
    await admin.expect("state");

    await reset(admin);
    expect((await a.expect("state")).epoch).toBe(1);

    // リセット前に送った回答の再送（epoch 0）が遅れて届いても入らない
    a.send({ type: "submit", round: 1, answer: "遅れた再送", submitId: "s-late", epoch: 0 });
    await a.expectError("stale_epoch");
    a.send({ type: "submit", round: 1, answer: "先の epoch", submitId: "s-future", epoch: 5 });
    await a.expectError("stale_epoch");
    a.send({ type: "submit", round: 1, answer: "不正", submitId: "s-bad", epoch: "1" });
    await a.expectError("bad_request");
    expect(await admin.sync()).toEqual([]);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(tableCount(s.storage.sql, "answers")).toBe(0);
      expect(tableCount(s.storage.sql, "submit_ids")).toBe(0);
    });

    // 今の epoch なら受け付ける
    const st = await submit(a, 1, "新しい回答", "s-new", 1);
    expect(st.myAnswer).toEqual({ answer: "新しい回答", submitId: "s-new" });
    admin.close();
    a.close();
  });

  it("リセット後に上げた画像の rev は、リセット前のどの rev よりも大きい（古い ?v= のキャッシュを使わせない）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    await putImage(roomId, 1, adminToken);
    await putImage(roomId, 1, adminToken);
    const r1 = await putImage(roomId, 1, adminToken);
    expect(r1.image.rev).toBe(3);
    await admin.sync();
    await advance(admin, 1);
    expect((await putImage(roomId, 2, adminToken)).image.rev).toBe(1);

    await admin.sync();
    await reset(admin);
    const after = await putImage(roomId, 1, adminToken, 1);
    expect(after.image.rev).toBeGreaterThan(3);
    // 画面に配る state の rev も同じ
    expect((await admin.expect("state")).image).toEqual({ rev: after.image.rev });
    const next = await putImage(roomId, 1, adminToken, 1);
    expect(next.image.rev).toBe(after.image.rev + 1);

    // 画像を消してからリセットしても戻らない（rev は削除しても残る）
    const del = await writeImage("DELETE", roomId, 1, adminToken, 1);
    expect(del.status).toBe(200);
    await del.body?.cancel();
    await admin.sync();
    await reset(admin);
    expect((await putImage(roomId, 1, adminToken, 2)).image.rev).toBeGreaterThan(next.image.rev);
    admin.close();
  });

  it("この機能より前に作られたルーム（meta に epoch がなく、画像の表もない）でもリセットできる", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const a = await TestClient.joined(roomId, "c-legacy", "Legacy");
    await submit(a, 1, "回答", "s-legacy");
    await runInDurableObject(stub, (instance, state) => {
      const sql = state.storage.sql;
      sql.exec("DELETE FROM meta WHERE key IN ('epoch', 'image_rev_floor')");
      sql.exec("DROP TABLE IF EXISTS round_images");
      (instance as unknown as { imageTableReady: boolean }).imageTableReady = false;
    });
    const admin = await TestClient.admin(roomId, adminToken);
    expect((await admin.sync()).length).toBe(0);

    const st = await reset(admin);
    expect(st).toMatchObject({ epoch: 1, currentRound: 1, answers: [], image: null });
    expect(await a.expect("state")).toMatchObject({ epoch: 1, myAnswer: null });
    expect((await putImage(roomId, 1, adminToken, 1)).image.rev).toBeGreaterThanOrEqual(1);
    admin.close();
    a.close();
  });

  it("epoch のない submit（この機能より前の画面）は、リセット前は受け付け、リセット後は読み直しを促す文言で断る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-noepoch", "NoEpoch");

    a.send({ type: "submit", round: 1, answer: "旧画面", submitId: "s-noepoch" });
    expect((await a.expect("state")).myAnswer).toEqual({ answer: "旧画面", submitId: "s-noepoch" });
    await a.expect("ack");
    await admin.expect("state");

    await reset(admin);
    await a.expect("state");
    a.send({ type: "submit", round: 1, answer: "旧画面2", submitId: "s-noepoch2" });
    const err = await a.expectError("reload_required");
    expect(err.message).toBe("問題がリセットされました。ページを読み込み直してから回答してください");
    expect(await admin.sync()).toEqual([]);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(tableCount(s.storage.sql, "answers")).toBe(0);
    });
    admin.close();
    a.close();
  });

  it("リセット後に古い epoch で届いた publish・next_question・set_mark・get_round は、何も変えずに最新の state を返す", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const stale = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-stale-admin", "P");
    await submit(p, 1, "第1問", "s-p1");
    const before = await admin.expect("state");
    const oldSeq = (before.answers as Array<{ seq: number }>)[0]!.seq;
    await advance(admin, 1);
    // 回答・公開・次の問題の配信（sync は送信の回数の制限に数えるので使わない）
    for (let i = 0; i < 3; i++) await stale.expect("state");
    await p.sync();

    await reset(admin);
    await stale.expect("state");
    await p.expect("state");
    await submit(p, 1, "リセット後", "s-p2", 1);
    const fresh = await admin.expect("state");
    const newSeq = (fresh.answers as Array<{ seq: number }>)[0]!.seq;
    expect(newSeq).toBeGreaterThan(oldSeq);
    await stale.expect("state");

    const expected = {
      epoch: 1,
      currentRound: 1,
      viewRound: 1,
      rounds: [{ round: 1, status: "open", answerCount: 1 }],
      answers: [{ seq: newSeq, answer: "リセット後", mark: null }],
    };
    for (const msg of [
      { type: "publish", round: 1, epoch: 0 },
      { type: "next_question", fromRound: 1, epoch: 0 },
      { type: "set_mark", seq: newSeq, mark: "correct", epoch: 0 },
      { type: "set_mark", seq: oldSeq, mark: "correct", epoch: 0 },
      { type: "get_round", round: 2, epoch: 0 },
      { type: "get_round", round: 1, epoch: 0 },
    ]) {
      stale.send(msg);
      expect(await stale.expect("state")).toMatchObject(expected);
    }
    // ほかの接続には何も配らない
    expect(await admin.sync()).toEqual([]);
    expect(await p.sync()).toEqual([]);
    stale.send({ type: "publish", round: 1, epoch: "0" });
    await stale.expectError("bad_request");

    // 今の epoch なら通る
    stale.send({ type: "set_mark", seq: newSeq, mark: "wrong", epoch: 1 });
    expect(((await stale.expect("state")).answers as Array<{ mark: string }>)[0]!.mark).toBe("wrong");
    admin.close();
    stale.close();
    p.close();
  });

  it("リセット後に古い seq へ今の epoch で set_mark を送ると not_found（seq の番号は戻らない）", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-seq", "Seq");
    await submit(p, 1, "前", "s-seq1");
    const oldSeq = ((await admin.expect("state")).answers as Array<{ seq: number }>)[0]!.seq;
    await reset(admin);
    await p.expect("state");
    await submit(p, 1, "後", "s-seq2", 1);
    const newSeq = ((await admin.expect("state")).answers as Array<{ seq: number }>)[0]!.seq;
    expect(newSeq).not.toBe(oldSeq);

    admin.send({ type: "set_mark", seq: oldSeq, mark: "correct", epoch: 1 });
    await admin.expectError("not_found");
    admin.close();
    p.close();
  });

  it("画像の送信・削除は epoch が今と違えば 409 stale_epoch（受付の判定のあとにリセットされた送信も断る）", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const admin = await TestClient.admin(roomId, adminToken);
    await putImage(roomId, 1, adminToken, 0);
    await admin.expect("state");

    // 本文を読む前の判定は通り、その間にリセットされる
    expect(await stub.checkRoundImageUpload(1, adminToken, 64, 0)).toBeNull();
    await reset(admin);
    const late = await stub.putRoundImage(1, adminToken, PNG().buffer as ArrayBuffer, 0);
    expect(late).toEqual({ ok: false, status: 409, error: "stale_epoch" });
    await runInDurableObject(stub, (_i, s) => {
      expect(tableCount(s.storage.sql, "round_images")).toBe(0);
    });

    // HTTP でも同じ（本文を読む前に断る）。削除も同じ
    const put = await writeImage("PUT", roomId, 1, adminToken, 0);
    expect(put.status).toBe(409);
    expect(await put.json()).toEqual({ error: "stale_epoch" });
    const del = await writeImage("DELETE", roomId, 1, adminToken, 0);
    expect(del.status).toBe(409);
    expect(await del.json()).toEqual({ error: "stale_epoch" });
    const bad = await writeImage("PUT", roomId, 1, adminToken, "x");
    expect(bad.status).toBe(400);
    await bad.body?.cancel();
    expect(await admin.sync()).toEqual([]);

    // 今の epoch なら送れる
    await putImage(roomId, 1, adminToken, 1);
    expect((await writeImage("DELETE", roomId, 1, adminToken, 1)).status).toBe(200);
    admin.close();
  });

  it("epoch のない主催者の操作・画像の送信（この機能より前の画面）は、リセット前は通り、リセット後は読み直しを促す", async () => {
    const RELOAD = "問題がリセットされました。ページを読み込み直してください";
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const legacy = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-legacy-admin", "P");

    // リセット前（epoch 0）は今までどおり通る
    await submit(p, 1, "回答", "s-legacy-admin");
    await admin.expect("state");
    const seq = ((await legacy.expect("state")).answers as Array<{ seq: number }>)[0]!.seq;
    legacy.send({ type: "set_mark", seq, mark: "correct" });
    expect(((await legacy.expect("state")).answers as Array<{ mark: string }>)[0]!.mark).toBe("correct");
    await admin.expect("state");
    const before = await writeImage("PUT", roomId, 1, adminToken, null);
    expect(before.status).toBe(200);
    await before.body?.cancel();
    await legacy.expect("state");
    await admin.expect("state");
    await p.sync();

    await reset(admin);
    await legacy.expect("state");
    await p.expect("state");

    for (const msg of [
      { type: "publish", round: 1 },
      { type: "next_question", fromRound: 1 },
      { type: "set_mark", seq, mark: "wrong" },
      { type: "get_round", round: 1 },
    ]) {
      legacy.send(msg);
      const err = await legacy.expectError("reload_required");
      expect(err.message).toBe(RELOAD);
    }
    expect(await admin.sync()).toEqual([]);
    expect(await p.sync()).toEqual([]);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, s) => {
      expect(s.storage.sql.exec("SELECT round, status FROM questions").toArray()).toEqual([
        { round: 1, status: "open" },
      ]);
    });

    // 画像の送信・削除も、?epoch= がなければ同じ文言で断る（古い画面の 409 の「現在の問題だけ」とは違う理由で出す）
    for (const method of ["PUT", "DELETE"] as const) {
      const res = await writeImage(method, roomId, 1, adminToken, null);
      expect(res.status).toBe(412);
      expect(await res.json()).toEqual({ error: "reload_required", message: RELOAD });
    }
    expect(await admin.sync()).toEqual([]);
    admin.close();
    legacy.close();
    p.close();
  });
});
