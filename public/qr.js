// 参加者 URL の QR コード（表示・画像コピー・保存）。
// 管理者トークンや URL フラグメントは絶対に渡さないこと（参加者 URL だけを載せる）。

import { el, icons } from "/common.js";
import qrcode from "/vendor/qrcode-generator.js";

const QUIET_ZONE = 4; // 余白（モジュール数）
const CSS_SIZE = 240; // 画面上の表示サイズ（CSS px の目安）
const EXPORT_MODULE_PX = 12; // コピー・保存する画像の 1 モジュールの大きさ
const INK = "#1A1A1A";
const PAPER = "#FFFFFF";
const FALLBACK_MESSAGE = "この端末では画像をコピーできませんでした。保存ボタンで画像を保存してください";

function encode(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr;
}

/** モジュールを整数ピクセルで描く（ぼやけないように） */
function draw(canvas, qr, modulePx) {
  const count = qr.getModuleCount();
  const size = (count + QUIET_ZONE * 2) * modulePx;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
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

function toPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png");
  });
}

/**
 * QR コードと「QRコードをコピー」「QRコードを保存」ボタンを返す。
 * url は参加者 URL（フラグメントなし）、roomId は保存ファイル名に使う。
 */
export function qrBlock(url, roomId) {
  const qr = encode(url);
  const modules = qr.getModuleCount() + QUIET_ZONE * 2;

  // 画面表示用: devicePixelRatio に合わせて 1 モジュールを整数の実ピクセルにする
  const dpr = window.devicePixelRatio || 1;
  const modulePx = Math.max(1, Math.ceil((CSS_SIZE * dpr) / modules));
  const canvas = el("canvas", {
    className: "qr-canvas",
    attrs: { role: "img", "aria-label": "参加者用URLのQRコード" },
  });
  draw(canvas, qr, modulePx);
  const cssSize = `${(modules * modulePx) / dpr}px`;
  canvas.style.width = cssSize;
  canvas.style.height = cssSize;

  // コピー・保存用は端末によらず同じ大きさの画像にする
  let exportCanvas = null;
  function exported() {
    if (!exportCanvas) {
      exportCanvas = document.createElement("canvas");
      draw(exportCanvas, qr, EXPORT_MODULE_PX);
    }
    return exportCanvas;
  }

  const status = el("p", { className: "qr-status", attrs: { role: "status" } });
  function say(text) {
    status.textContent = text;
  }

  // アイコンだけのボタン。名前は aria-label と title で示す
  const copyButton = el(
    "button",
    {
      className: "icon-button",
      attrs: { type: "button", "aria-label": "QRコードをコピー", title: "QRコードをコピー" },
      onClick: async () => {
        say("");
        if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
          say(FALLBACK_MESSAGE);
          return;
        }
        try {
          // Safari でユーザー操作の扱いを保つため、Blob の Promise をそのまま渡す
          await navigator.clipboard.write([new ClipboardItem({ "image/png": toPngBlob(exported()) })]);
          say("コピーしました");
        } catch {
          say(FALLBACK_MESSAGE);
        }
      },
    },
    [icons.copy()],
  );

  const saveButton = el(
    "button",
    {
      className: "icon-button",
      attrs: { type: "button", "aria-label": "QRコードを保存", title: "QRコードを保存" },
      onClick: async () => {
        say("");
        try {
          const blob = await toPngBlob(exported());
          const href = URL.createObjectURL(blob);
          const a = el("a", { attrs: { href, download: `hayaoshi-room-${roomId}-qr.png`, hidden: "" } });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(href), 1000);
        } catch {
          say("QRコードを保存できませんでした");
        }
      },
    },
    [icons.download()],
  );

  return el("div", { className: "qr" }, [
    canvas,
    el("div", { className: "qr-actions" }, [copyButton, saveButton]),
    status,
  ]);
}
