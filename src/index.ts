import { CloseCode, sha256Hex } from "./room";
import { ROOM_ID_PATTERN } from "./validation";

export { Room } from "./room";

/** すべての応答に付けるセキュリティヘッダ（静的アセットは public/_headers で付ける） */
const SECURITY_HEADERS: Record<string, string> = {
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; connect-src 'self'",
};

function withSecurityHeaders(res: Response): Response {
  // WebSocket の 101 応答は作り直さない
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** 12 文字のランダム英数字（小文字 base32） */
function generateRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let s = "";
  for (const b of bytes) s += BASE32_ALPHABET[b & 31];
  return s;
}

/** 32 バイトの乱数を base64url（パディングなし）で表す */
function generateAdminToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** ルームがない（または不正な roomId の）WebSocket を受け付けて直後に 4404 で閉じる */
function closedSocketResponse(): Response {
  const pair = new WebSocketPair();
  const server = pair[1];
  server.accept();
  server.close(CloseCode.roomNotFound, "room_not_found");
  return new Response(null, { status: 101, webSocket: pair[0] });
}

async function createRoom(env: Env): Promise<Response> {
  // roomId の衝突は極めてまれだが、念のため数回やり直す
  for (let i = 0; i < 3; i++) {
    const roomId = generateRoomId();
    const adminToken = generateAdminToken();
    const hash = await sha256Hex(adminToken);
    const created = await env.ROOM.getByName(roomId).init(roomId, hash);
    if (created) return json({ roomId, adminToken }, 201);
  }
  return json({ error: "room_creation_failed" }, 500);
}

function handleWebSocket(request: Request, env: Env, roomId: string): Promise<Response> | Response {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Upgrade Required", { status: 426 });
  }
  // Origin が自ホストと異なれば 403（ブラウザは常に Origin を送る）
  const origin = request.headers.get("Origin");
  if (origin !== null) {
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (originHost !== new URL(request.url).host) {
      return new Response("Forbidden", { status: 403 });
    }
  }
  if (!ROOM_ID_PATTERN.test(roomId)) return closedSocketResponse();
  return env.ROOM.getByName(roomId).fetch(request);
}

function serveAsset(request: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(path, request.url);
  return env.ASSETS.fetch(new Request(url, { method: "GET", headers: request.headers }));
}

export default {
  async fetch(request, env): Promise<Response> {
    return withSecurityHeaders(await route(request, env));
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/rooms") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    return createRoom(env);
  }

  const wsMatch = /^\/api\/rooms\/([^/]+)\/ws$/.exec(path);
  if (wsMatch) {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    return handleWebSocket(request, env, wsMatch[1] ?? "");
  }

  if (path.startsWith("/api/")) return json({ error: "not_found" }, 404);

  // 画面: /r/{roomId} → 参加者画面、/r/{roomId}/admin → 管理者画面
  const pageMatch = /^\/r\/([a-z2-7]{12})(\/admin)?\/?$/.exec(path);
  if (pageMatch && (request.method === "GET" || request.method === "HEAD")) {
    return serveAsset(request, env, pageMatch[2] ? "/admin" : "/participant");
  }
  if (path.startsWith("/r/")) return new Response("Not Found", { status: 404 });

  return env.ASSETS.fetch(request);
}
