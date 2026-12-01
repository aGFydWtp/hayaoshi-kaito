import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { CopyIcon, DownloadIcon } from "./icons";
import { CSS_SIZE, draw, EXPORT_MODULE_PX, encode, moduleCount, toPngBlob } from "./qr";

const FALLBACK_MESSAGE = "この端末では画像をコピーできませんでした。保存ボタンで画像を保存してください";

interface Props {
  /** 参加者 URL（フラグメントなし）。主催者トークンは絶対に渡さない */
  url: string;
  /** 保存ファイル名に使う */
  roomId: string;
  /** QR を描けなかったとき（何も表示しない） */
  onFailed?: () => void;
}

/** QR コードと「QRコードをコピー」「QRコードを保存」ボタン（トップ画面と主催者画面で共有する） */
export function QrBlock({ url, roomId, onFailed }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const exportCanvas = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState("");
  // QR が描けなくても URL のコピーは使えるので、ルーム作成の失敗としては扱わない（QR を出さないだけ）
  const [failed, setFailed] = useState(false);

  const qr = useMemo(() => {
    try {
      return encode(url);
    } catch {
      return null;
    }
  }, [url]);
  // 画面表示用: devicePixelRatio に合わせて 1 モジュールを整数の実ピクセルにする
  const dpr = window.devicePixelRatio || 1;
  const modules = qr ? moduleCount(qr) : 1;
  const modulePx = Math.max(1, Math.ceil((CSS_SIZE * dpr) / modules));
  const cssSize = `${(modules * modulePx) / dpr}px`;

  useLayoutEffect(() => {
    exportCanvas.current = null;
    if (!qr) {
      onFailed?.();
      return;
    }
    if (!canvasRef.current) return;
    try {
      draw(canvasRef.current, qr, modulePx);
    } catch {
      setFailed(true);
      onFailed?.();
    }
  }, [qr, modulePx]);

  if (!qr || failed) return null;
  const code = qr;

  /** コピー・保存用は端末によらず同じ大きさの画像にする */
  function exported(): HTMLCanvasElement {
    if (!exportCanvas.current) {
      exportCanvas.current = document.createElement("canvas");
      draw(exportCanvas.current, code, EXPORT_MODULE_PX);
    }
    return exportCanvas.current;
  }

  async function copyImage() {
    setStatus("");
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      setStatus(FALLBACK_MESSAGE);
      return;
    }
    try {
      // Safari でユーザー操作の扱いを保つため、Blob の Promise をそのまま渡す
      await navigator.clipboard.write([new ClipboardItem({ "image/png": toPngBlob(exported()) })]);
      setStatus("コピーしました");
    } catch {
      setStatus(FALLBACK_MESSAGE);
    }
  }

  async function saveImage() {
    setStatus("");
    try {
      const blob = await toPngBlob(exported());
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = `hayaoshi-room-${roomId}-qr.png`;
      a.hidden = true;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch {
      setStatus("QRコードを保存できませんでした");
    }
  }

  return (
    <div class="qr">
      {/* 大きさは CSSOM（style プロパティ）で指定する。style 属性ではないので CSP の対象外 */}
      <canvas
        ref={canvasRef}
        class="qr-canvas"
        role="img"
        aria-label="参加者用URLのQRコード"
        style={{ width: cssSize, height: cssSize }}
      />
      <div class="qr-actions">
        {/* アイコンだけのボタン。名前は aria-label と title で示す */}
        <button
          class="icon-button"
          type="button"
          aria-label="QRコードをコピー"
          title="QRコードをコピー"
          onClick={copyImage}
        >
          <CopyIcon />
        </button>
        <button
          class="icon-button"
          type="button"
          aria-label="QRコードを保存"
          title="QRコードを保存"
          onClick={saveImage}
        >
          <DownloadIcon />
        </button>
      </div>
      <p class="qr-status" role="status">
        {status}
      </p>
    </div>
  );
}
