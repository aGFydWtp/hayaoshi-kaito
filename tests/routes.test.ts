import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createRoom, TestClient } from "./helpers";

// ルーティングの振る舞いを固定するテスト（特性テスト）。
// ルーターの実装を差し替えても（例: Hono への移行）、ここに書いた URL・状態コード・ヘッダは変えない。

const BASE = "http://example.com";
const CSP = "default-src 'self'; connect-src 'self'";
const JSON_TYPE = "application/json; charset=utf-8";

function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(`${BASE}${path}`, init);
}

/** Worker が付けるセキュリティヘッダ */
function expectSecurityHeaders(res: Response): void {
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("Content-Security-Policy")).toBe(CSP);
}

/** API の JSON 応答（no-store） */
async function expectJson(res: Response, status: number, body?: unknown): Promise<unknown> {
  expect(res.status).toBe(status);
  expect(res.headers.get("Content-Type")).toBe(JSON_TYPE);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expectSecurityHeaders(res);
  const data = await res.json();
  if (body !== undefined) expect(data).toEqual(body);
  return data;
}

describe("POST /api/rooms", () => {
  it("201 と JSON（roomId・adminToken の 2 項目だけ）を返す", async () => {
    const data = (await expectJson(await fetchWorker("/api/rooms", { method: "POST" }), 201)) as Record<
      string,
      unknown
    >;
    expect(Object.keys(data).sort()).toEqual(["adminToken", "roomId"]);
  });

  it("作成のたびに別の roomId・adminToken になる", async () => {
    const a = await createRoom();
    const b = await createRoom();
    expect(a.roomId).not.toBe(b.roomId);
    expect(a.adminToken).not.toBe(b.adminToken);
  });

  it("Origin ヘッダは検査しない（別 Origin でも 201）", async () => {
    // 現状の振る舞い: ルーム作成は Origin を見ない（WebSocket だけが Origin を検査する）
    const res = await fetchWorker("/api/rooms", { method: "POST", headers: { Origin: "http://evil.example.net" } });
    await expectJson(res, 201);
  });

  it.each(["GET", "PUT", "DELETE", "PATCH"])("%s は 405 method_not_allowed", async (method) => {
    await expectJson(await fetchWorker("/api/rooms", { method }), 405, { error: "method_not_allowed" });
  });

  it("末尾スラッシュ付きは 404 not_found", async () => {
    await expectJson(await fetchWorker("/api/rooms/", { method: "POST" }), 404, { error: "not_found" });
  });
});

describe("/api/* のその他", () => {
  it.each([
    ["GET", "/api/unknown"],
    ["POST", "/api/unknown"],
    ["GET", "/api/rooms/abc"],
    ["GET", "/api/rooms/abcdefghijkl/ws/extra"],
  ])("%s %s は 404 not_found", async (method, path) => {
    await expectJson(await fetchWorker(path, { method }), 404, { error: "not_found" });
  });
});

describe("WebSocket /api/rooms/:id/ws", () => {
  it("HEAD は 405（本文なし）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, { method: "HEAD" });
    expect(res.status).toBe(405);
    expect(res.headers.get("Content-Type")).toBe(JSON_TYPE);
    expectSecurityHeaders(res);
    expect(await res.text()).toBe("");
  });

  it.each(["POST", "PUT", "DELETE"])("%s は 405 method_not_allowed", async (method) => {
    const { roomId } = await createRoom();
    await expectJson(await fetchWorker(`/api/rooms/${roomId}/ws`, { method }), 405, { error: "method_not_allowed" });
  });

  it("Upgrade ヘッダがなければ 426（本文は Upgrade Required、セキュリティヘッダ付き）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`);
    expect(res.status).toBe(426);
    expect(await res.text()).toBe("Upgrade Required");
    expectSecurityHeaders(res);
  });

  it("Upgrade が websocket 以外なら 426", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, { headers: { Upgrade: "h2c" } });
    expect(res.status).toBe(426);
    await res.body?.cancel();
  });

  it("Upgrade の値は大文字小文字を区別しない", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "WebSocket", Origin: "http://example.com" },
    });
    expect(res.status).toBe(101);
    TestClient.fromResponse(res).close();
  });

  it("別ホストの Origin は 403（本文は Forbidden、セキュリティヘッダ付き）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://sub.example.com" },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
    expectSecurityHeaders(res);
  });

  it("ホストが同じならスキーム違いの Origin も通す（ホストだけを比べる）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "https://example.com" },
    });
    expect(res.status).toBe(101);
    TestClient.fromResponse(res).close();
  });

  it("ポート違いの Origin も 403", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://example.com:8080" },
    });
    expect(res.status).toBe(403);
    await res.body?.cancel();
  });

  it("URL として読めない Origin は 403", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "null" },
    });
    expect(res.status).toBe(403);
    await res.body?.cancel();
  });

  it("Origin が別でも、不正な roomId より先に 403 になる", async () => {
    const res = await fetchWorker("/api/rooms/NOT-A-ROOM/ws", {
      headers: { Upgrade: "websocket", Origin: "http://evil.example.net" },
    });
    expect(res.status).toBe(403);
    await res.body?.cancel();
  });

  it("Origin ヘッダがなければ（ブラウザ以外）接続できる", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(101);
    const c = TestClient.fromResponse(res);
    c.send({ type: "hello", role: "participant", clientId: "c-no-origin" });
    expect((await c.expect("state")).roomId).toBe(roomId);
    c.close();
  });

  it("101 応答にはセキュリティヘッダを付けない（作り直さない）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://example.com" },
    });
    expect(res.status).toBe(101);
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("Referrer-Policy")).toBeNull();
    TestClient.fromResponse(res).close();
  });

  it("形式は正しいが存在しない roomId は 101 のあと 4404（理由 room_not_found）で閉じる", async () => {
    const res = await fetchWorker("/api/rooms/zzzzzzzzzzzz/ws", { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(101);
    const closed = await TestClient.fromResponse(res).waitClose();
    expect(closed).toEqual({ code: 4404, reason: "room_not_found" });
  });

  it.each(["short", "ABCDEFGHIJKL", "abcdefghijk1", "abcdefghijklm"])(
    "形式が不正な roomId（%s）は 101 のあと 4404 で閉じる",
    async (id) => {
      const res = await fetchWorker(`/api/rooms/${id}/ws`, { headers: { Upgrade: "websocket" } });
      expect(res.status).toBe(101);
      expect((await TestClient.fromResponse(res).waitClose()).code).toBe(4404);
    },
  );
});

describe("画面 /r/:id と /r/:id/admin", () => {
  it.each([
    // 参加者画面・主催者画面とも Vite でビルドした JS（ハッシュ付き）
    ["", /<script type="module" crossorigin src="\/assets\/participant-[^"]+\.js"><\/script>/, "早押し回答 - 参加者"],
    ["/", /<script type="module" crossorigin src="\/assets\/participant-[^"]+\.js"><\/script>/, "早押し回答 - 参加者"],
    ["/admin", /<script type="module" crossorigin src="\/assets\/admin-[^"]+\.js"><\/script>/, "早押し回答（主催者）"],
    ["/admin/", /<script type="module" crossorigin src="\/assets\/admin-[^"]+\.js"><\/script>/, "早押し回答（主催者）"],
  ])("/r/{roomId}%s は HTML を 200 で返す", async (suffix, script, text) => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${roomId}${suffix}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expectSecurityHeaders(res);
    const html = await res.text();
    expect(html).toMatch(script);
    expect(html).toContain(text);
  });

  it("ルームの有無は確かめない（形式が正しければ存在しない roomId でも 200）", async () => {
    const res = await fetchWorker("/r/zzzzzzzzzzzz/admin");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("早押し回答（主催者）");
  });

  it("クエリ文字列があっても配信する", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${roomId}?utm=x`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("早押し回答 - 参加者");
  });

  it("HEAD は 200 で本文なし", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${roomId}`, { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expectSecurityHeaders(res);
    expect(await res.text()).toBe("");
  });

  it.each(["POST", "PUT", "DELETE"])("%s は 404（本文 Not Found）", async (method) => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${roomId}`, { method });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
    expectSecurityHeaders(res);
  });

  it.each([
    "/r/",
    "/r/short",
    "/r/ABCDEFGHIJKL",
    "/r/abcdefghijk1",
    "/r/abcdefghijklm",
    "/r/abcdefghijkl/other",
    "/r/abcdefghijkl/admin/x",
    "/r/abcdefghijkl//",
  ])("%s は 404（本文 Not Found）", async (path) => {
    const res = await fetchWorker(path);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
    expectSecurityHeaders(res);
  });
});

describe("パーセントエンコードを含むパス（/api/*・/r/*）", () => {
  // 経路はエンコードされたままのパスで判定する（デコードして別の経路に一致させない）。
  // 移行前のルーター（url.pathname を正規表現で判定）と同じ結果になる

  /** roomId の 1 文字目をパーセントエンコードする（例: abc… → %61bc…） */
  function encodeFirst(roomId: string): string {
    return `%${roomId.charCodeAt(0).toString(16)}${roomId.slice(1)}`;
  }

  it("POST /api/%72ooms は 404 not_found（ルームは作らない）", async () => {
    await expectJson(await fetchWorker("/api/%72ooms", { method: "POST" }), 404, { error: "not_found" });
  });

  it("GET /api/%72ooms/{roomId}/ws は 404 not_found", async () => {
    const { roomId } = await createRoom();
    await expectJson(await fetchWorker(`/api/%72ooms/${roomId}/ws`), 404, { error: "not_found" });
  });

  it("roomId をエンコードした WebSocket は、ルームがあっても 101 のあと 4404 で閉じる", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/api/rooms/${encodeFirst(roomId)}/ws`, {
      headers: { Upgrade: "websocket", Origin: "http://example.com" },
    });
    expect(res.status).toBe(101);
    expect((await TestClient.fromResponse(res).waitClose()).code).toBe(4404);
  });

  it("roomId をエンコードした WebSocket も、Upgrade がなければ 426・別 Origin なら 403・GET 以外は 405", async () => {
    const { roomId } = await createRoom();
    const path = `/api/rooms/${encodeFirst(roomId)}/ws`;
    const noUpgrade = await fetchWorker(path);
    expect(noUpgrade.status).toBe(426);
    expectSecurityHeaders(noUpgrade);
    await noUpgrade.body?.cancel();
    const evil = await fetchWorker(path, { headers: { Upgrade: "websocket", Origin: "http://evil.example.net" } });
    expect(evil.status).toBe(403);
    await evil.body?.cancel();
    await expectJson(await fetchWorker(path, { method: "POST" }), 405, { error: "method_not_allowed" });
  });

  it.each(["", "/admin"])("/r/{エンコードした roomId}%s は 404（本文 Not Found）", async (suffix) => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${encodeFirst(roomId)}${suffix}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
    expectSecurityHeaders(res);
  });

  it("/r/{roomId}/%61dmin は 404（本文 Not Found）", async () => {
    const { roomId } = await createRoom();
    const res = await fetchWorker(`/r/${roomId}/%61dmin`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
  });
});

describe("静的アセット（Worker を経由した場合）", () => {
  it("トップ画面は HTML を 200 で返し、セキュリティヘッダを付ける", async () => {
    const res = await fetchWorker("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/html/);
    expectSecurityHeaders(res);
    const html = await res.text();
    expect(html).toContain("主催者の使い方");
    expect(html).toContain("参加者の使い方");
    // 参加者の使い方を先に置く
    expect(html.indexOf("参加者の使い方")).toBeLessThan(html.indexOf("主催者の使い方"));
  });

  it("移行前の画面のスクリプト（ビルドしない JS）はもう配信しない", async () => {
    for (const path of [
      "/top.js",
      "/participant.js",
      "/admin.js",
      "/common.js",
      "/qr.js",
      "/vendor/qrcode-generator.js",
    ]) {
      const res = await fetchWorker(path);
      expect(res.status, path).toBe(404);
      await res.body?.cancel();
    }
  });

  it("style.css を配信する", async () => {
    const res = await fetchWorker("/style.css");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/css/);
    expectSecurityHeaders(res);
    expect(await res.text()).toContain(".mini-row1");
  });

  it("フォント（ファイル名にハッシュあり）は 1 年 immutable でキャッシュさせる（public/_headers）", async () => {
    const res = await fetchWorker("/fonts/biz-udpgothic/biz-udpgothic-0-400-normal.54596e0e.woff2");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("font/woff2");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    await res.body?.cancel();
  });

  it("HTML・CSS・ハッシュなしの JS は毎回再検証させる", async () => {
    const { roomId } = await createRoom();
    for (const path of ["/", "/style.css", `/r/${roomId}`, `/r/${roomId}/admin`]) {
      const res = await fetchWorker(path);
      expect(res.headers.get("Cache-Control"), path).toBe("public, max-age=0, must-revalidate");
      expect(res.headers.get("ETag"), path).toBeTruthy();
      await res.body?.cancel();
    }
  });

  it("トップ画面の JS（Vite が書き出すハッシュ付きのファイル）は 1 年 immutable でキャッシュさせる", async () => {
    const html = await (await fetchWorker("/")).text();
    const src = /<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"><\/script>/.exec(html)?.[1];
    expect(src).toBeTruthy();
    const res = await fetchWorker(src ?? "");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/javascript/);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    await res.body?.cancel();
  });

  it("トップ画面の HTML にインラインのスクリプト・スタイルを入れない（CSP: default-src 'self'）", async () => {
    const html = await (await fetchWorker("/")).text();
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag).toMatch(/\ssrc="/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
  });

  it.each([
    ["参加者画面", ""],
    ["主催者画面", "/admin"],
  ])(
    "%sの JS と共通のチャンク（modulepreload）はハッシュ付きで 1 年 immutable でキャッシュさせる",
    async (_, suffix) => {
      const { roomId } = await createRoom();
      const html = await (await fetchWorker(`/r/${roomId}${suffix}`)).text();
      const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1] ?? "");
      expect(urls.length).toBeGreaterThanOrEqual(1);
      for (const url of urls) {
        const res = await fetchWorker(url);
        expect(res.status, url).toBe(200);
        expect(res.headers.get("Cache-Control"), url).toBe("public, max-age=31536000, immutable");
        await res.body?.cancel();
      }
    },
  );

  it.each([
    ["参加者画面", "", '<main id="app"><p class="section">接続中…</p></main>'],
    ["主催者画面", "/admin", '<main id="app" class="board"><p class="section">接続中…</p></main>'],
  ])("%sの HTML にインラインのスクリプト・スタイルを入れない（CSP: default-src 'self'）", async (_, suffix, shell) => {
    const { roomId } = await createRoom();
    const html = await (await fetchWorker(`/r/${roomId}${suffix}`)).text();
    for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag).toMatch(/\ssrc="/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
    // 接続中の画面をビルド時に書き出してある
    expect(html).toContain(shell);
  });

  it("存在しないパスは 404", async () => {
    const res = await fetchWorker("/no-such-file.txt");
    expect(res.status).toBe(404);
    expectSecurityHeaders(res);
    await res.body?.cancel();
  });

  it("/r（末尾スラッシュなし）は画面ではなく静的アセット扱い（404、本文は Not Found ではない）", async () => {
    const res = await fetchWorker("/r");
    expect(res.status).toBe(404);
    expect(await res.text()).not.toBe("Not Found");
  });

  it("/api（末尾スラッシュなし）は API ではなく静的アセット扱い（404）", async () => {
    const res = await fetchWorker("/api");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).not.toBe(JSON_TYPE);
    await res.body?.cancel();
  });
});
