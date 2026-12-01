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

async function putImage(roomId: string, round: number, token: string): Promise<{ image: { rev: number } }> {
  const res = await exports.default.fetch(`${BASE}${imagePath(roomId, round)}`, {
    method: "PUT",
    headers: { "Content-Type": "image/png", Authorization: `Bearer ${token}` },
    body: PNG(),
  });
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
async function advance(admin: TestClient, fromRound: number): Promise<void> {
  admin.send({ type: "publish", round: fromRound });
  await admin.expect("state");
  admin.send({ type: "next_question", fromRound });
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
    await advance(admin, 1);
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

  it("古い epoch の submit は受け付けず（stale_epoch）、新しい第1問に入らない。epoch のない submit は 0 とみなす", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const a = await TestClient.joined(roomId, "c-old", "Old");

    // epoch を送らない submit（この機能より前の画面）は epoch 0 として受け付ける
    a.send({ type: "submit", round: 1, answer: "旧画面", submitId: "s-noepoch" });
    await a.expect("state");
    await a.expect("ack");
    await admin.expect("state");

    await reset(admin);
    expect((await a.expect("state")).epoch).toBe(1);

    // リセット前に送った回答の再送（epoch 0）が遅れて届いても入らない
    a.send({ type: "submit", round: 1, answer: "遅れた再送", submitId: "s-late", epoch: 0 });
    await a.expectError("stale_epoch");
    a.send({ type: "submit", round: 1, answer: "旧画面", submitId: "s-noepoch" });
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
    const after = await putImage(roomId, 1, adminToken);
    expect(after.image.rev).toBeGreaterThan(3);
    // 画面に配る state の rev も同じ
    expect((await admin.expect("state")).image).toEqual({ rev: after.image.rev });
    const next = await putImage(roomId, 1, adminToken);
    expect(next.image.rev).toBe(after.image.rev + 1);

    // 画像を消してからリセットしても戻らない（rev は削除しても残る）
    const del = await exports.default.fetch(`${BASE}${imagePath(roomId, 1)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(del.status).toBe(200);
    await del.body?.cancel();
    await admin.sync();
    await reset(admin);
    expect((await putImage(roomId, 1, adminToken)).image.rev).toBeGreaterThan(next.image.rev);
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
    expect((await putImage(roomId, 1, adminToken)).image.rev).toBeGreaterThanOrEqual(1);
    admin.close();
    a.close();
  });
});
