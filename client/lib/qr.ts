// 参加者 URL の QR コードを canvas に描く（public/qr.js の描画部分を TypeScript にしたもの）。
// 主催者トークンや URL フラグメントは絶対に渡さないこと（参加者 URL だけを載せる）。
import qrcode from "qrcode-generator";

export const QUIET_ZONE = 4; // 余白（モジュール数）
export const CSS_SIZE = 240; // 画面上の表示サイズ（CSS px の目安）
export const EXPORT_MODULE_PX = 12; // コピー・保存する画像の 1 モジュールの大きさ
const INK = "#1A1A1A";
const PAPER = "#FFFFFF";

export type QrCode = ReturnType<typeof qrcode>;

export function encode(text: string): QrCode {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr;
}

/** 余白を含む 1 辺のモジュール数 */
export function moduleCount(qr: QrCode): number {
  return qr.getModuleCount() + QUIET_ZONE * 2;
}

/** モジュールを整数ピクセルで描く（ぼやけないように） */
export function draw(canvas: HTMLCanvasElement, qr: QrCode, modulePx: number): void {
  const count = qr.getModuleCount();
  const size = (count + QUIET_ZONE * 2) * modulePx;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d context is not available");
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = INK;
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) {
        ctx.fillRect((col + QUIET_ZONE) * modulePx, (row + QUIET_ZONE) * modulePx, modulePx, modulePx);
      }
    }
  }
}

export function toPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png");
  });
}
