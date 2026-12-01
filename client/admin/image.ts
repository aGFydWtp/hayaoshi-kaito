// 主催者画面: 問題の画像を縮めて送る・消す（バイト列は WebSocket ではなく HTTP で送る。src/index.ts）
import { ROOM_IMAGES_MAX_BYTES, ROUND_IMAGE_MAX_BYTES } from "../../src/shared/constants";

/** 送る画像の長い辺の上限（px） */
const MAX_EDGE = 1600;
/** JPEG の画質。上限を超えたら順に下げる */
const QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45];

/** 画面に出すメッセージを持つエラー */
export class ImageError extends Error {}

/** 問題のリセットと行き違った送信・削除（409 stale_epoch）。表示はリセットで第1問に戻るので、お知らせは出さない */
export class StaleEpochError extends Error {}

/**
 * 画像を読み込む。写真の向き（EXIF の Orientation）に合わせて回す。
 * imageOrientation: "from-image" を知らない古いブラウザは例外を投げるので、そのときは指定せずに読み直す
 */
async function decode(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await createImageBitmap(file);
  }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/**
 * 選んだ画像を長い辺 1600px 以下に縮め、JPEG にして返す（WebP は Safari の toBlob が書き出せないので使わない）。
 * 写真の位置情報などのメタデータもここで落ちる。上限（ROUND_IMAGE_MAX_BYTES）を超えたら画質を下げる
 */
export async function prepareImage(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    throw new ImageError("画像を読み込めませんでした。JPEG・PNG・WebP の画像を選んでください");
  }
  try {
    const k = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImageError("画像を変換できませんでした");
    // 透明な部分は白にする（JPEG は透明を持てない）
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const q of QUALITIES) {
      const blob = await toJpeg(canvas, q);
      // 書き出せなかった（大きすぎるキャンバスなど）ときは、画質を下げても変わらない
      if (!blob) throw new ImageError("画像を変換できませんでした。別の画像を選んでください");
      if (blob.size <= ROUND_IMAGE_MAX_BYTES) return blob;
    }
    throw new ImageError("画像が大きすぎます。別の画像を選んでください");
  } finally {
    bitmap.close();
  }
}

/** サーバーの応答の状態コードから、画面に出すメッセージを決める */
function failureMessage(status: number): string {
  switch (status) {
    case 401:
    case 403:
      return "主催者 URL が無効です";
    case 404:
      return "ルームが存在しないか期限切れです";
    case 409:
      return "画像を変えられるのは現在の問題だけです";
    case 412:
      // ?epoch= を付けない送信（この画面は必ず付けるので、通常は起きない）
      return "問題がリセットされました。ページを読み込み直してください";
    case 413:
      return "画像が大きすぎます。別の画像を選んでください";
    case 415:
      return "JPEG・PNG・WebP の画像を選んでください";
    case 507:
      return `このルームの画像の合計が上限（${ROOM_IMAGES_MAX_BYTES / 1024 / 1024}MB）に達したため、これ以上画像を追加できません`;
    case 429:
      return "画像の送信が多すぎます。少し待ってから再度お試しください";
    default:
      return "画像を送れませんでした。もう一度お試しください";
  }
}

async function request(
  roomId: string,
  round: number,
  epoch: number,
  adminToken: string,
  init: RequestInit,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${roomId}/rounds/${round}/image?epoch=${epoch}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${adminToken}` },
      cache: "no-store",
    });
  } catch {
    throw new ImageError("画像を送れませんでした。接続を確かめてください");
  }
  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    if (body?.error === "stale_epoch") throw new StaleEpochError();
    throw new ImageError(failureMessage(res.status));
  }
  await res.body?.cancel();
  if (!res.ok) throw new ImageError(failureMessage(res.status));
}

/** 問題の画像を送る（置き換える）。epoch は表示中の state の epoch。成功するとサーバーが全接続へ state を配る */
export function uploadRoundImage(
  roomId: string,
  round: number,
  epoch: number,
  adminToken: string,
  image: Blob,
): Promise<void> {
  return request(roomId, round, epoch, adminToken, {
    method: "PUT",
    headers: { "Content-Type": image.type || "image/jpeg" },
    body: image,
  });
}

/** 問題の画像を消す */
export function deleteRoundImage(roomId: string, round: number, epoch: number, adminToken: string): Promise<void> {
  return request(roomId, round, epoch, adminToken, { method: "DELETE" });
}
