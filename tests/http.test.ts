import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRoom, TestClient } from "./helpers";

describe("HTTP エンドポイント", () => {
  it("トップ画面を配信する", async () => {
    const res = await exports.default.fetch("http://example.com/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("ルームを作成");
  });

  it("POST /api/rooms は roomId と adminToken を返し、DO はハッシュだけを保存する", async () => {
    const res = await exports.default.fetch("http://example.com/api/rooms", { method: "POST" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { roomId: string; adminToken: string };
    expect(body.roomId).toMatch(/^[a-z2-7]{12}$/);
    // 32 バイトの base64url（パディングなし）は 43 文字
    expect(body.adminToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await runInDurableObject(env.ROOM.getByName(body.roomId), (_instance, state) => {
      const rows = state.storage.sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta").toArray();
      const values = rows.map((r) => r.value);
      expect(values).not.toContain(body.adminToken);
      const hash = rows.find((r) => r.key === "admin_token_hash")?.value;
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  it("参加者画面・管理者画面の HTML を配信する", async () => {
    const { roomId } = await createRoom();
    const p = await exports.default.fetch(`http://example.com/r/${roomId}`);
    expect(p.status).toBe(200);
    // 参加者画面は Vite でビルドした JS（ハッシュ付き）を読み込む
    expect(await p.text()).toMatch(/src="\/assets\/participant-[^"]+\.js"/);
    const a = await exports.default.fetch(`http://example.com/r/${roomId}/admin`);
    expect(a.status).toBe(200);
    // 主催者画面も Vite でビルドした JS（ハッシュ付き）を読み込む
    expect(await a.text()).toMatch(/src="\/assets\/admin-[^"]+\.js"/);
  });

  it("Worker の応答に Referrer-Policy と CSP を付ける", async () => {
    const { roomId } = await createRoom();
    for (const res of [
      await exports.default.fetch(`http://example.com/r/${roomId}/admin`),
      await exports.default.fetch("http://example.com/api/rooms", { method: "POST" }),
      await exports.default.fetch("http://example.com/api/unknown"),
    ]) {
      expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'self'; connect-src 'self'");
      await res.body?.cancel();
    }
  });

  it("Upgrade ヘッダがなければ 426", async () => {
    const { roomId } = await createRoom();
    const res = await exports.default.fetch(`http://example.com/api/rooms/${roomId}/ws`);
    expect(res.status).toBe(426);
  });

  it("Origin が自ホストと異なれば 403", async () => {
    const { roomId } = await createRoom();
    const res = await exports.default.fetch(`http://example.com/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://evil.example.net" },
    });
    expect(res.status).toBe(403);
  });

  it("同一 Origin なら Worker 経由で接続できる", async () => {
    const { roomId } = await createRoom();
    const res = await exports.default.fetch(`http://example.com/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://example.com" },
    });
    expect(res.status).toBe(101);
    const c = TestClient.fromResponse(res);
    c.send({ type: "hello", role: "participant", clientId: "c-origin" });
    const state = await c.expect("state");
    expect(state.roomId).toBe(roomId);
    c.close();
  });

  it("存在しないルームへの接続は受け付けた直後に 4404 で閉じる", async () => {
    const res = await exports.default.fetch("http://example.com/api/rooms/aaaaaaaaaaaa/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(res.status).toBe(101);
    const c = TestClient.fromResponse(res);
    expect((await c.waitClose()).code).toBe(4404);
  });

  it("不正な形式の roomId も 4404 で閉じる", async () => {
    const res = await exports.default.fetch("http://example.com/api/rooms/NOT-A-ROOM/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(res.status).toBe(101);
    const c = TestClient.fromResponse(res);
    expect((await c.waitClose()).code).toBe(4404);
  });
});
