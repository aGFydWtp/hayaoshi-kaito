import { Hono } from "hono";
import { ADMIN_RELOAD_MESSAGE, CloseCode, type ImageWriteDenial, type RoundImageWriteResult, sha256Hex } from "./room";
import { ROUND_IMAGE_MAX_BYTES, ROUND_IMAGE_TYPES } from "./shared/constants";
import type { ApiErrorResponse, CreateRoomResponse, RoundImageResponse } from "./shared/protocol";
import { ROOM_ID_PATTERN, ROUND_PARAM_PATTERN } from "./validation";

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

/** API の JSON 応答（キャッシュさせない） */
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
    if (created) return json({ roomId, adminToken } satisfies CreateRoomResponse, 201);
  }
  return json({ error: "room_creation_failed" } satisfies ApiErrorResponse, 500);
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

/** 静的アセットの別のパス（/participant・/admin）を、元のリクエストのヘッダのまま GET で取り出す */
function serveAsset(request: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(path, request.url);
  return env.ASSETS.fetch(new Request(url, { method: "GET", headers: request.headers }));
}

/** /api/* のエラー応答 */
function apiError(
  error: ApiErrorResponse["error"],
  status: number,
  headers?: Record<string, string>,
  message?: string,
): Response {
  const res = json((message === undefined ? { error } : { error, message }) satisfies ApiErrorResponse, status);
  for (const [k, v] of Object.entries(headers ?? {})) res.headers.set(k, v);
  return res;
}

/** Authorization: Bearer {token} のトークン（形式が違えば null） */
function bearerToken(request: Request): string | null {
  const m = /^Bearer +(\S+) *$/i.exec(request.headers.get("Authorization") ?? "");
  return m?.[1] ?? null;
}

/**
 * 問題の画像（GET・HEAD・PUT・DELETE）。バイト列は WebSocket ではなくここで受け渡す。
 * 大きさ・Content-Type は本文を読む前にここで確かめ、認証・問題の判定・中身の形式・保存・配信は DO が行う
 */
async function handleRoundImage(request: Request, env: Env, roomId: string, roundParam: string): Promise<Response> {
  if (!ROOM_ID_PATTERN.test(roomId) || !ROUND_PARAM_PATTERN.test(roundParam)) return notFoundApi();
  const round = Number(roundParam);
  const room = env.ROOM.getByName(roomId);

  if (request.method === "GET" || request.method === "HEAD") {
    const image = await room.getRoundImage(round);
    if (!image) return notFoundApi();
    // URL の ?v= が今の rev のときだけ長くキャッシュさせる（画像を変えると rev が増え、画面は新しい URL を使う）
    const v = new URL(request.url).searchParams.get("v");
    return new Response(image.data, {
      headers: {
        "Content-Type": image.type,
        "Content-Length": String(image.data.byteLength),
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": v === String(image.rev) ? "private, max-age=31536000, immutable" : "no-store",
      },
    });
  }

  const token = bearerToken(request);
  // 画面の state の epoch（問題のリセットの世代番号）。リセットと行き違った送信・削除は DO が 409 で断る。
  // 省いた送信（この機能より前の画面）は、リセット後なら DO が 412 で断り、読み直しを促す
  const epochParam = new URL(request.url).searchParams.get("epoch");
  if (epochParam !== null && !/^[0-9]{1,15}$/.test(epochParam)) return apiError("bad_request", 400);
  const epoch = epochParam === null ? null : Number(epochParam);
  let result: RoundImageWriteResult;
  if (request.method === "PUT") {
    // 本文を読む前に断れるものはすべて断る（認証のない送信の本文を読まない）
    if (token === null) return writeFailure({ ok: false, status: 401, error: "unauthorized" });
    // 長さのわからない送信・上限を超える送信
    const length = request.headers.get("Content-Length");
    if (length === null) return apiError("length_required", 411);
    if (!/^[0-9]+$/.test(length)) return apiError("bad_request", 400);
    if (Number(length) > ROUND_IMAGE_MAX_BYTES) return apiError("too_large", 413);
    if (Number(length) === 0) return apiError("bad_request", 400);
    const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!(ROUND_IMAGE_TYPES as readonly string[]).includes(type)) return apiError("unsupported_type", 415);
    // トークン・問題・ルームの合計・回数の制限（本文は渡さない）
    const denied = await room.checkRoundImageUpload(round, token, Number(length), epoch);
    if (denied) return writeFailure(denied);
    const data = await request.arrayBuffer();
    if (data.byteLength > ROUND_IMAGE_MAX_BYTES) return apiError("too_large", 413);
    if (data.byteLength === 0) return apiError("bad_request", 400);
    result = await room.putRoundImage(round, token, data, epoch);
  } else {
    result = await room.deleteRoundImage(round, token, epoch);
  }
  if (!result.ok) return writeFailure(result);
  return json({ image: result.image } satisfies RoundImageResponse);
}

/** 画像の送信・削除を断った応答 */
function writeFailure(denial: ImageWriteDenial): Response {
  const headers: Record<string, string> = {};
  if (denial.status === 401) headers["WWW-Authenticate"] = "Bearer";
  if (denial.retryAfter !== undefined) headers["Retry-After"] = String(denial.retryAfter);
  return apiError(
    denial.error,
    denial.status,
    headers,
    denial.error === "reload_required" ? ADMIN_RELOAD_MESSAGE : undefined,
  );
}

const methodNotAllowed = () => json({ error: "method_not_allowed" } satisfies ApiErrorResponse, 405);
const notFoundApi = () => json({ error: "not_found" } satisfies ApiErrorResponse, 404);
const notFoundPage = () => new Response("Not Found", { status: 404 });

/** WebSocket の URL（エンコードされたままのパスで判定する） */
const RAW_WS_PATH = /^\/api\/rooms\/([^/]+)\/ws$/;

/** 画面の roomId（12 文字の小文字 base32） */
const ROOM_PAGE_ID = ":roomId{[a-z2-7]{12}}";

// strict: true（既定）で、末尾スラッシュの有無を区別する（/api/rooms/ は 404 のまま）
const app = new Hono<{ Bindings: Env }>({ strict: true });

// Worker が返すすべての応答にセキュリティヘッダを付ける（101 は除く）
app.use(async (c, next) => {
  await next();
  c.res = withSecurityHeaders(c.res);
});

// 例外は Hono の 500 応答に変えず、従来どおりランタイムへ投げる
app.onError((err) => {
  throw err;
});

// パーセントエンコードを含む /api/*・/r/* は、デコードして別の経路（例: /api/%72ooms → /api/rooms）に
// 一致させない。Hono は経路の判定前にパスをデコードするため、ここでエンコードされたままのパスで先に処理する。
// roomId にも % は入らないので、WebSocket は不正な roomId として 4404 で閉じ、画面は 404 になる
app.use(async (c, next) => {
  const rawPath = new URL(c.req.url).pathname;
  if (!rawPath.includes("%")) return next();
  if (rawPath.startsWith("/api/")) {
    const ws = RAW_WS_PATH.exec(rawPath);
    if (!ws) return notFoundApi();
    if (c.req.method !== "GET") return methodNotAllowed();
    return handleWebSocket(c.req.raw, c.env, ws[1] ?? "");
  }
  if (rawPath.startsWith("/r/")) return notFoundPage();
  return next();
});

// ルーム作成
app.post("/api/rooms", (c) => createRoom(c.env));
app.all("/api/rooms", methodNotAllowed);

// WebSocket（GET のみ。Hono は HEAD を GET の経路で処理するため、HEAD はここで 405 にする）
app.get("/api/rooms/:roomId/ws", (c) =>
  c.req.raw.method === "HEAD" ? methodNotAllowed() : handleWebSocket(c.req.raw, c.env, c.req.param("roomId")),
);
app.all("/api/rooms/:roomId/ws", methodNotAllowed);

// 問題の画像（GET・HEAD・PUT・DELETE）
const ROUND_IMAGE_PATH = "/api/rooms/:roomId/rounds/:round/image";
app.on(["GET", "PUT", "DELETE"], ROUND_IMAGE_PATH, (c) =>
  handleRoundImage(c.req.raw, c.env, c.req.param("roomId"), c.req.param("round")),
);
app.all(ROUND_IMAGE_PATH, methodNotAllowed);

// その他の /api/ 以下（/api そのものは静的アセットへ）
app.all("/api/:rest{.*}", notFoundApi);

// 画面: /r/{roomId} → 参加者画面、/r/{roomId}/admin → 主催者画面（末尾スラッシュ可、GET・HEAD のみ）
for (const path of [`/r/${ROOM_PAGE_ID}`, `/r/${ROOM_PAGE_ID}/`]) {
  app.get(path, (c) => serveAsset(c.req.raw, c.env, "/participant"));
}
for (const path of [`/r/${ROOM_PAGE_ID}/admin`, `/r/${ROOM_PAGE_ID}/admin/`]) {
  app.get(path, (c) => serveAsset(c.req.raw, c.env, "/admin"));
}
// その他の /r/ 以下（/r そのものは静的アセットへ）
app.all("/r/:rest{.*}", notFoundPage);

// それ以外は静的アセット
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app satisfies ExportedHandler<Env>;
