import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** 確認の本文の範囲（第1問だけなら「第1問」） */
export function resetRangeText(currentRound: number): string {
  return currentRound > 1 ? `第1問〜第${currentRound}問` : "第1問";
}

/**
 * 問題のリセットの確認。モーダルの <dialog>（拡大表示の ImageViewer と同じく、開くときだけ描いて showModal する）。
 * 初期フォーカスは「キャンセル」。Esc・キャンセルで閉じる。切断中は「リセット」を押せず、送れなかったときは
 * 閉じずに理由を出す。開いている間は後ろのページをスクロールさせない。
 * ルーム設定の外に置くので、PC ではポップオーバーの設定は開くと同時に閉じ、狭い画面では全画面の設定の上に重なる
 */
export function ResetRoundsDialog({
  currentRound,
  connected,
  onReset,
  onClose,
  fallbackFocus,
}: {
  currentRound: number;
  connected: boolean;
  /** 「リセット」を押した（閉じる前に呼ぶ）。送れなければ false（閉じずに理由を出す） */
  onReset: () => boolean;
  /** 閉じた（どの閉じ方でも呼ぶ） */
  onClose: () => void;
  /** 閉じたあと、開く前のボタン（ポップオーバーとともに隠れたもの）に戻せないときにフォーカスする所 */
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    const onClosed = () => {
      // 開いたボタンが見えなくなっていて（PC のポップオーバー）フォーカスが戻らなければ、設定ボタンに戻す
      // （戻せなかったときは、閉じたダイアログの中のボタンにフォーカスが残っていることがある）
      const active = document.activeElement;
      if (!active || active === document.body || d.contains(active)) fallbackFocus.current?.focus();
      closeHandler.current();
    };
    d.addEventListener("close", onClosed);
    d.showModal();
    // 後ろのページをスクロールさせない（拡大表示と同じ）
    document.documentElement.classList.add("confirm-open");
    cancel.current?.focus();
    return () => {
      d.removeEventListener("close", onClosed);
      document.documentElement.classList.remove("confirm-open");
      if (d.open) d.close();
    };
  }, []);

  const close = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      id="reset-dialog"
      class="confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="reset-title"
      aria-describedby="reset-desc"
    >
      <h2 id="reset-title">問題をリセットしますか？</h2>
      <div id="reset-desc" class="confirm-desc">
        <p>{resetRangeText(currentRound)}の回答・正誤・問題の画像をすべて消して、第1問から始めます。</p>
        <p class="confirm-strong">消したものは元に戻せません。</p>
        <p class="hint-text">参加者と参加者 URL・QRコード、回答の送り直しの設定はそのままです。</p>
      </div>
      <p class="error confirm-error" role="alert" hidden={!failed}>
        {failed ? "リセットを送れませんでした。接続が戻ってから、もう一度お試しください" : ""}
      </p>
      <div class="confirm-actions">
        <button ref={cancel} type="button" onClick={close}>
          キャンセル
        </button>
        <button
          class="primary"
          type="button"
          disabled={!connected}
          onClick={() => {
            if (!onReset()) {
              setFailed(true);
              return;
            }
            close();
          }}
        >
          リセット
        </button>
      </div>
    </dialog>
  );
}
