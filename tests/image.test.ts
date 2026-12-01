// biome-ignore-all lint/style/noNonNullAssertion: 前の expect で存在を確かめた値を取り出す（なければテストが落ちる）
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ROOM_IMAGES_MAX_BYTES, ROUND_IMAGE_MAX_BYTES } from "../src/shared/constants";
import { createRoom, TestClient } from "./helpers";

// 問題ごとの画像（PUT・DELETE・GET /api/rooms/:roomId/rounds/:round/image）

const BASE = "http://example.com";
const HOUR = 60 * 60 * 1000;

/** 先頭が各形式のシグネチャで、残りは埋め草のバイト列 */
function bytes(head: number[], size = 64, fill = 0): Uint8Array {
  const out = new Uint8Array(size).fill(fill);
  out.set(head);
  return out;
}
const PNG = (size?: number, fill?: number) => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], size, fill);
const JPEG = (size?: number) => bytes([0xff, 0xd8, 0xff, 0xe0], size);
const WEBP = (size?: number) =>
  bytes([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], size);
const GIF = () => bytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

function imagePath(roomId: string, round: number | string): string {
  return `/api/rooms/${roomId}/rounds/${round}/image`;
}

function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(`${BASE}${path}`, init);
}

function put(
  roomId: string,
  round: number | string,
  body: Uint8Array,
  opts: { token?: string | null; type?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": opts.type ?? "image/png" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  return fetchWorker(imagePath(roomId, round), { method: "PUT", headers, body });
}

function del(roomId: string, round: number | string, token?: string | null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetchWorker(imagePath(roomId, round), { method: "DELETE", headers });
}

async function expectError(res: Response, status: number, error: string): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ error });
}

/** 公開 → 次の問題で第 2 問に進める */
async function advance(admin: TestClient, fromRound: number): Promise<void> {
  admin.send({ type: "publish", round: fromRound });
  await admin.expect("state");
  admin.send({ type: "next_question", fromRound });
  await admin.expect("state");
}

describe("画像の送信（PUT）の認証", () => {
  it("トークンがなければ 401", async () => {
    const { roomId } = await createRoom();
    const res = await put(roomId, 1, PNG(), { token: null });
    await expectError(res, 401, "unauthorized");
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
  });

  it("Bearer 以外の形式は 401", async () => {
    const { roomId, adminToken } = await createRoom();
    const res = await fetchWorker(imagePath(roomId, 1), {
      method: "PUT",
      headers: { "Content-Type": "image/png", Authorization: `Basic ${adminToken}` },
      body: PNG(),
    });
    await expectError(res, 401, "unauthorized");
  });

  it("トークンが違えば 403（画像は保存しない）", async () => {
    const { roomId } = await createRoom();
    await expectError(await put(roomId, 1, PNG(), { token: "wrong-token" }), 403, "forbidden");
    expect((await fetchWorker(imagePath(roomId, 1))).status).toBe(404);
  });

  it("別のルームのトークンは使えない", async () => {
    const a = await createRoom();
    const b = await createRoom();
    await expectError(await put(a.roomId, 1, PNG(), { token: b.adminToken }), 403, "forbidden");
  });

  it("削除（DELETE）もトークンが要る", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    await expectError(await del(roomId, 1, null), 401, "unauthorized");
    await expectError(await del(roomId, 1, "wrong-token"), 403, "forbidden");
    expect((await fetchWorker(imagePath(roomId, 1))).status).toBe(200);
  });
});

describe("画像の送信（PUT）の検証", () => {
  it("正しいトークンで送ると 200 と rev を返す", async () => {
    const { roomId, adminToken } = await createRoom();
    const res = await put(roomId, 1, PNG(), { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ image: { rev: 1 } });
  });

  it("上限ちょうどは受け付け、1 バイトでも超えれば 413", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(ROUND_IMAGE_MAX_BYTES), { token: adminToken })).status).toBe(200);
    await expectError(await put(roomId, 1, PNG(ROUND_IMAGE_MAX_BYTES + 1), { token: adminToken }), 413, "too_large");
  });

  it("上限は 1.5MB（DO の SQLite の値の上限 2MB より小さい）", () => {
    expect(ROUND_IMAGE_MAX_BYTES).toBe(1.5 * 1024 * 1024);
  });

  it("Content-Length のない送信（長さのわからない本文）は 411", async () => {
    const { roomId, adminToken } = await createRoom();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PNG());
        controller.close();
      },
    });
    const res = await fetchWorker(imagePath(roomId, 1), {
      method: "PUT",
      headers: { "Content-Type": "image/png", Authorization: `Bearer ${adminToken}` },
      body,
    });
    await expectError(res, 411, "length_required");
  });

  it("空の本文は 400", async () => {
    const { roomId, adminToken } = await createRoom();
    await expectError(await put(roomId, 1, new Uint8Array(0), { token: adminToken }), 400, "bad_request");
  });

  it.each([
    ["JPEG", JPEG(), "image/jpeg"],
    ["PNG", PNG(), "image/png"],
    ["WebP", WEBP(), "image/webp"],
  ])("%s のシグネチャなら受け付ける", async (_name, body, type) => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, body, { token: adminToken, type })).status).toBe(200);
    const got = await fetchWorker(imagePath(roomId, 1));
    expect(got.headers.get("Content-Type")).toBe(type);
    await got.body?.cancel();
  });

  it("中身が JPEG・PNG・WebP でなければ、Content-Type が画像でも 415", async () => {
    const { roomId, adminToken } = await createRoom();
    await expectError(await put(roomId, 1, GIF(), { token: adminToken, type: "image/png" }), 415, "unsupported_type");
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    await expectError(await put(roomId, 1, html, { token: adminToken, type: "image/jpeg" }), 415, "unsupported_type");
    expect((await fetchWorker(imagePath(roomId, 1))).status).toBe(404);
  });

  it("Content-Type が JPEG・PNG・WebP でなければ 415", async () => {
    const { roomId, adminToken } = await createRoom();
    await expectError(await put(roomId, 1, PNG(), { token: adminToken, type: "text/html" }), 415, "unsupported_type");
    await expectError(
      await put(roomId, 1, PNG(), { token: adminToken, type: "image/svg+xml" }),
      415,
      "unsupported_type",
    );
  });

  it("Content-Type と中身の形式が違えば、中身から判定した形式で配信する", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, JPEG(), { token: adminToken, type: "image/png" })).status).toBe(200);
    const got = await fetchWorker(imagePath(roomId, 1));
    expect(got.headers.get("Content-Type")).toBe("image/jpeg");
    await got.body?.cancel();
  });

  it("存在しない問題は 404", async () => {
    const { roomId, adminToken } = await createRoom();
    await expectError(await put(roomId, 2, PNG(), { token: adminToken }), 404, "not_found");
    await expectError(await del(roomId, 2, adminToken), 404, "not_found");
  });

  it("存在しないルームは 404", async () => {
    await expectError(await put("zzzzzzzzzzzz", 1, PNG(), { token: "x" }), 404, "not_found");
    await expectError(await del("zzzzzzzzzzzz", 1, "x"), 404, "not_found");
    await expectError(await fetchWorker(imagePath("zzzzzzzzzzzz", 1)), 404, "not_found");
  });

  it.each([["0"], ["-1"], ["01"], ["1.5"], ["abc"], ["9999999999"]])("問題番号 %s は 404", async (round) => {
    const { roomId, adminToken } = await createRoom();
    await expectError(await put(roomId, round, PNG(), { token: adminToken }), 404, "not_found");
    await expectError(await fetchWorker(imagePath(roomId, round)), 404, "not_found");
  });

  it("不正な roomId は 404", async () => {
    await expectError(await fetchWorker(imagePath("ABC", 1)), 404, "not_found");
    await expectError(await put("abc", 1, PNG(), { token: "x" }), 404, "not_found");
  });

  it("過去の問題の画像は変更・削除できない（409）。読むことはできる", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    expect((await put(roomId, 1, PNG(64, 1), { token: adminToken })).status).toBe(200);
    await admin.expect("state");
    await advance(admin, 1);
    await expectError(await put(roomId, 1, PNG(64, 2), { token: adminToken }), 409, "not_current_round");
    await expectError(await del(roomId, 1, adminToken), 409, "not_current_round");
    const got = await fetchWorker(imagePath(roomId, 1));
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG(64, 1));
    // 現在の問題（第 2 問）には送れる
    expect((await put(roomId, 2, PNG(), { token: adminToken })).status).toBe(200);
    admin.close();
  });

  it("公開済みでも現在の問題なら送れる", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    admin.close();
  });

  it("送信は 1 ルームにつき 1 分間に 10 回まで（超えると 429）", async () => {
    const { roomId, adminToken } = await createRoom();
    for (let i = 0; i < 10; i++) {
      expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    }
    const res = await put(roomId, 1, PNG(), { token: adminToken });
    await expectError(res, 429, "rate_limited");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    // 別のルームには影響しない
    const other = await createRoom();
    expect((await put(other.roomId, 1, PNG(), { token: other.adminToken })).status).toBe(200);
    // 拒否した送信では画像も rev も変わらない
    const st = await runInDurableObject(env.ROOM.getByName(roomId), (_i, state) =>
      state.storage.sql.exec<{ rev: number }>("SELECT rev FROM round_images WHERE round = 1").one(),
    );
    expect(st.rev).toBe(10);
  });

  it("1 分経てばまた送れる", async () => {
    const { roomId, adminToken } = await createRoom();
    for (let i = 0; i < 10; i++) {
      expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    }
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(429);
    // 記録した送信時刻を 1 分以上前にずらす
    await runInDurableObject(env.ROOM.getByName(roomId), (instance) => {
      const room = instance as unknown as { imageUploads: number[] };
      room.imageUploads = room.imageUploads.map((t) => t - 61_000);
    });
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
  });

  it.each(["POST", "PATCH"])("%s は 405", async (method) => {
    const { roomId } = await createRoom();
    await expectError(await fetchWorker(imagePath(roomId, 1), { method }), 405, "method_not_allowed");
  });

  it("パーセントエンコードを含むパスは 404（デコードして画像の経路に一致させない）", async () => {
    const { roomId, adminToken } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/rounds/%31/image`, {
      method: "PUT",
      headers: { "Content-Type": "image/png", Authorization: `Bearer ${adminToken}` },
      body: PNG(),
    });
    await expectError(res, 404, "not_found");
    await expectError(await fetchWorker(`/api/rooms/${roomId}/rounds/1/%69mage`), 404, "not_found");
  });
});

describe("画像の配信（GET）", () => {
  it("送ったバイト列を、判定した Content-Type・nosniff・1 年 immutable で返す", async () => {
    const { roomId, adminToken } = await createRoom();
    const body = PNG(256, 7);
    expect((await put(roomId, 1, body, { token: adminToken })).status).toBe(200);
    const res = await fetchWorker(`${imagePath(roomId, 1)}?v=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Disposition")).toBe("inline");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect(res.headers.get("Content-Length")).toBe("256");
    // 既存のセキュリティヘッダはそのまま
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'self'; connect-src 'self'");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(body);
  });

  it("v が今の rev と違う（または無い）ときはキャッシュさせない", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    for (const q of ["", "?v=2", "?v=abc"]) {
      const res = await fetchWorker(`${imagePath(roomId, 1)}${q}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      await res.body?.cancel();
    }
  });

  it("トークンなしで読める（参加者が表示する）", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    const res = await fetchWorker(imagePath(roomId, 1));
    expect(res.status).toBe(200);
    await res.body?.cancel();
  });

  it("画像がなければ 404", async () => {
    const { roomId } = await createRoom();
    await expectError(await fetchWorker(imagePath(roomId, 1)), 404, "not_found");
  });

  it("HEAD は本文なしで 200", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    const res = await fetchWorker(imagePath(roomId, 1), { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(await res.text()).toBe("");
  });
});

describe("画像の削除（DELETE）", () => {
  it("削除すると GET は 404、もう一度削除しても 200", async () => {
    const { roomId, adminToken } = await createRoom();
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    const res = await del(roomId, 1, adminToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ image: null });
    await expectError(await fetchWorker(imagePath(roomId, 1)), 404, "not_found");
    const again = await del(roomId, 1, adminToken);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ image: null });
  });

  it("削除してから送り直しても rev は戻らない（古い ?v= のキャッシュを使わせない）", async () => {
    const { roomId, adminToken } = await createRoom();
    expect(await (await put(roomId, 1, PNG(), { token: adminToken })).json()).toEqual({ image: { rev: 1 } });
    expect((await del(roomId, 1, adminToken)).status).toBe(200);
    expect(await (await put(roomId, 1, PNG(), { token: adminToken })).json()).toEqual({ image: { rev: 2 } });
  });
});

describe("state の画像の情報", () => {
  it("送信のたびに rev が増え、参加者・主催者の全接続へ state で届く", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-img", "Img");
    const watcher = await TestClient.participant(roomId, "c-watch");

    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    expect((await admin.expect("state")).image).toEqual({ rev: 1 });
    expect((await p.expect("state")).image).toEqual({ rev: 1 });
    expect((await watcher.expect("state")).image).toEqual({ rev: 1 });

    expect((await put(roomId, 1, JPEG(), { token: adminToken })).status).toBe(200);
    expect((await admin.expect("state")).image).toEqual({ rev: 2 });
    expect((await p.expect("state")).image).toEqual({ rev: 2 });
    expect((await watcher.expect("state")).image).toEqual({ rev: 2 });

    expect((await del(roomId, 1, adminToken)).status).toBe(200);
    expect((await admin.expect("state")).image).toBeNull();
    expect((await p.expect("state")).image).toBeNull();
    expect((await watcher.expect("state")).image).toBeNull();
    admin.close();
    p.close();
    watcher.close();
  });

  it("画像がなければ image は null。接続したときの state にも入る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.connect(roomId);
    admin.send({ type: "hello", role: "admin", adminToken });
    expect((await admin.expect("state")).image).toBeNull();
    const p = await TestClient.connect(roomId);
    p.send({ type: "hello", role: "participant", clientId: "c-null" });
    expect((await p.expect("state")).image).toBeNull();

    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    const late = await TestClient.connect(roomId);
    late.send({ type: "hello", role: "participant", clientId: "c-late" });
    expect((await late.expect("state")).image).toEqual({ rev: 1 });
    admin.close();
    p.close();
    late.close();
  });

  it("画像は問題ごと。次の問題では null に戻り、過去の問題を見ると（get_round）その問題の画像が入る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-per", "Per");

    expect((await put(roomId, 1, PNG(64, 1), { token: adminToken })).status).toBe(200);
    await admin.expect("state");
    expect((await p.expect("state")).image).toEqual({ rev: 1 });

    admin.send({ type: "publish", round: 1 });
    await admin.expect("state");
    await p.expect("state");
    admin.send({ type: "next_question", fromRound: 1 });
    expect((await admin.expect("state")).image).toBeNull();
    expect((await p.expect("state")).image).toBeNull();

    expect((await put(roomId, 2, JPEG(), { token: adminToken })).status).toBe(200);
    expect((await admin.expect("state")).image).toEqual({ rev: 1 });
    expect((await p.expect("state")).image).toEqual({ rev: 1 });

    admin.send({ type: "get_round", round: 1 });
    const past = await admin.expect("state");
    expect(past.viewRound).toBe(1);
    expect(past.image).toEqual({ rev: 1 });

    const r1 = await fetchWorker(imagePath(roomId, 1));
    expect(r1.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await r1.arrayBuffer())).toEqual(PNG(64, 1));
    const r2 = await fetchWorker(imagePath(roomId, 2));
    expect(r2.headers.get("Content-Type")).toBe("image/jpeg");
    await r2.body?.cancel();

    // 第 2 問の画像を消しても第 1 問の画像は残る
    expect((await del(roomId, 2, adminToken)).status).toBe(200);
    expect((await fetchWorker(imagePath(roomId, 1))).status).toBe(200);
    admin.close();
    p.close();
  });

  it("過去の問題を見ている主催者にも、配信の state はその問題の画像で届く", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    const viewer = await TestClient.admin(roomId, adminToken);
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    await admin.expect("state");
    await viewer.expect("state");
    await advance(admin, 1);
    await viewer.expect("state");
    await viewer.expect("state");
    viewer.send({ type: "get_round", round: 1 });
    expect((await viewer.expect("state")).image).toEqual({ rev: 1 });

    expect((await put(roomId, 2, JPEG(), { token: adminToken })).status).toBe(200);
    const st = await viewer.expect("state");
    expect(st.viewRound).toBe(1);
    expect(st.image).toEqual({ rev: 1 });
    expect((await admin.expect("state")).image).toEqual({ rev: 1 });
    admin.close();
    viewer.close();
  });
});

describe("有効期限で画像も消える", () => {
  it("失効（alarm）するとルームのデータと一緒に画像も消え、GET は 404", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec("SELECT round FROM round_images WHERE data IS NOT NULL").toArray()).toHaveLength(1);
      state.storage.sql.exec(
        "UPDATE meta SET value = ? WHERE key = 'last_activity_at'",
        String(Date.now() - 26 * HOUR),
      );
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, (_i, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'round_images'")
        .toArray();
      expect(tables).toHaveLength(0);
    });
    await expectError(await fetchWorker(imagePath(roomId, 1)), 404, "not_found");
    await expectError(await put(roomId, 1, PNG(), { token: adminToken }), 404, "not_found");
  });

  it("画像の送信は最終アクティビティを更新する", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const old = Date.now() - 2 * HOUR;
    await runInDurableObject(stub, (instance, state) => {
      state.storage.sql.exec("UPDATE meta SET value = ? WHERE key = 'last_activity_at'", String(old));
      (instance as unknown as { lastActivityCache: number | null }).lastActivityCache = null;
    });
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    await runInDurableObject(stub, (_i, state) => {
      const v = Number(
        state.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'last_activity_at'").one().value,
      );
      expect(v).toBeGreaterThan(old);
    });
  });
});

describe("画像の表が無いルーム（この機能より前に作られたルーム）", () => {
  it("表が無くても state を送れ、最初の送信で表を作る", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    await runInDurableObject(stub, (instance, state) => {
      state.storage.sql.exec("DROP TABLE IF EXISTS round_images");
      (instance as unknown as { imageTableReady: boolean }).imageTableReady = false;
    });
    const admin = await TestClient.admin(roomId, adminToken);
    await expectError(await fetchWorker(imagePath(roomId, 1)), 404, "not_found");
    expect((await put(roomId, 1, PNG(), { token: adminToken })).status).toBe(200);
    expect((await admin.expect("state")).image).toEqual({ rev: 1 });
    admin.close();
  });
});

describe("本文を読む前の認証", () => {
  const CHUNK = 64 * 1024;
  const CHUNKS = 20;

  /**
   * 64KB ずつ 20 回に分けて渡す本文（先頭は PNG のシグネチャ）。読まれた回数を数える。
   * ランタイムは最初の 1 回分だけ先に読むことがあるので、断った送信では 2 回以下であることを確かめる
   */
  function countedBody(): { body: ReadableStream<Uint8Array>; pulls: () => number } {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(pulls === 1 ? PNG(CHUNK) : new Uint8Array(CHUNK));
          if (pulls >= CHUNKS) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    return { body, pulls: () => pulls };
  }

  async function putCounted(roomId: string, round: number, token: string | null) {
    const { body, pulls } = countedBody();
    const headers: Record<string, string> = {
      "Content-Type": "image/png",
      "Content-Length": String(CHUNK * CHUNKS),
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchWorker(imagePath(roomId, round), { method: "PUT", headers, body });
    return { res, pulls };
  }

  it("Authorization がなければ本文を読まずに 401", async () => {
    const { roomId } = await createRoom();
    const { res, pulls } = await putCounted(roomId, 1, null);
    await expectError(res, 401, "unauthorized");
    expect(pulls()).toBeLessThanOrEqual(2);
  });

  it("トークンが違えば本文を読まずに 403", async () => {
    const { roomId } = await createRoom();
    const { res, pulls } = await putCounted(roomId, 1, "wrong-token");
    await expectError(res, 403, "forbidden");
    expect(pulls()).toBeLessThanOrEqual(2);
  });

  it("過去の問題・回数の制限も本文を読む前に断る", async () => {
    const { roomId, adminToken } = await createRoom();
    const admin = await TestClient.admin(roomId, adminToken);
    await advance(admin, 1);
    const past = await putCounted(roomId, 1, adminToken);
    await expectError(past.res, 409, "not_current_round");
    expect(past.pulls()).toBeLessThanOrEqual(2);
    for (let i = 0; i < 10; i++) {
      expect((await put(roomId, 2, PNG(), { token: adminToken })).status).toBe(200);
    }
    const limited = await putCounted(roomId, 2, adminToken);
    await expectError(limited.res, 429, "rate_limited");
    expect(limited.pulls()).toBeLessThanOrEqual(2);
    admin.close();
  });

  it("正しいトークンなら本文をすべて読んで保存する", async () => {
    const { roomId, adminToken } = await createRoom();
    const { res, pulls } = await putCounted(roomId, 1, adminToken);
    expect(res.status).toBe(200);
    expect(pulls()).toBe(CHUNKS);
    const got = await fetchWorker(imagePath(roomId, 1));
    expect(got.headers.get("Content-Length")).toBe(String(CHUNK * CHUNKS));
    await got.body?.cancel();
  });
});

describe("ルームの画像の合計の上限", () => {
  it("上限は 30MB", () => {
    expect(ROOM_IMAGES_MAX_BYTES).toBe(30 * 1024 * 1024);
  });

  /** 過去の問題（第 1〜n 問）の画像として、合計 total バイトを直接置き、第 n+1 問を現在の問題にする */
  async function fillPastRounds(roomId: string, total: number): Promise<number> {
    const per = ROUND_IMAGE_MAX_BYTES;
    const n = Math.ceil(total / per);
    await runInDurableObject(env.ROOM.getByName(roomId), (_i, state) => {
      const sql = state.storage.sql;
      sql.exec("UPDATE questions SET status = 'published' WHERE round = 1");
      for (let r = 1; r <= n; r++) {
        if (r > 1) sql.exec("INSERT INTO questions (round, status, created_at) VALUES (?, 'published', 0)", r);
        const size = r < n ? per : total - per * (n - 1);
        sql.exec(
          "INSERT INTO round_images (round, rev, type, data, updated_at) VALUES (?, 1, 'image/png', zeroblob(?), 0)",
          r,
          size,
        );
      }
      sql.exec("INSERT INTO questions (round, status, created_at) VALUES (?, 'open', 0)", n + 1);
      sql.exec("UPDATE meta SET value = ? WHERE key = 'current_round'", String(n + 1));
    });
    return n + 1;
  }

  it("合計が上限を超える送信は 507（本文を読む前にも、読んだあとにも判定する）", async () => {
    const { roomId, adminToken } = await createRoom();
    const current = await fillPastRounds(roomId, ROOM_IMAGES_MAX_BYTES - 1000);
    await expectError(await put(roomId, current, PNG(2000), { token: adminToken }), 507, "storage_full");
    expect((await fetchWorker(imagePath(roomId, current))).status).toBe(404);
    // 上限までなら送れる。現在の問題の画像の差し替えは、前の画像を数えない
    expect((await put(roomId, current, PNG(1000), { token: adminToken })).status).toBe(200);
    expect((await put(roomId, current, PNG(1000), { token: adminToken })).status).toBe(200);
    await expectError(await put(roomId, current, PNG(1001), { token: adminToken }), 507, "storage_full");
  });
});
