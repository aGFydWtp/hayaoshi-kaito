import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** この幅以上ではルーム設定をポップオーバーで開く（style.css と同じ境界） */
const WIDE_QUERY = "(min-width: 960px)";

export interface SettingsDialog {
  expanded: boolean;
  /** 設定ボタン。ポップオーバーのときは popovertarget が開閉するので何もしない */
  onOpenClick(): void;
  /** 閉じるボタン */
  close(): void;
}

/**
 * ルーム設定: 同じ <dialog> を、狭い画面では全画面モーダル、PC ではポップオーバーとして開く
 * （移行前の public/admin.js と同じ手順。popover・popovertarget の属性と位置の指定は DOM を直接操作する）
 */
export function useSettingsDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  buttonRef: RefObject<HTMLButtonElement | null>,
  focusOnPopover: RefObject<HTMLElement | null>,
): SettingsDialog {
  const [expanded, setExpanded] = useState(false);
  const api = useRef<{ open(): void; close(): void }>({ open() {}, close() {} });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const button = buttonRef.current;
    if (!dialog || !button) return;
    const wideScreen = window.matchMedia(WIDE_QUERY);
    const popoverSupported = typeof dialog.showPopover === "function";
    const anchorSupported = Boolean(window.CSS?.supports?.("anchor-name: --settings"));

    const usePopover = () => popoverSupported && wideScreen.matches;
    const popoverOpen = () => popoverSupported && dialog.matches(":popover-open");

    /** 閉じたあとの後始末。どの閉じ方でも呼ぶ（2 回呼ばれても安全） */
    function afterClosed(): void {
      setExpanded(false);
      // フォールバック配置の位置を残さない（次に全画面で開いたときにずれないように）
      dialog?.style.removeProperty("top");
      dialog?.style.removeProperty("right");
      // 外側の別のボタンを押して閉じたときはそちらのフォーカスを奪わない
      const active = document.activeElement;
      if (!active || active === document.body || dialog?.contains(active)) button?.focus();
    }

    function close(): void {
      if (!dialog) return;
      const wasOpen = dialog.open || popoverOpen();
      if (dialog.open) dialog.close();
      if (popoverOpen()) dialog.hidePopover();
      // toggle / close イベントは後から届くので、ここでも状態を戻しておく
      if (wasOpen) afterClosed();
    }

    /** 画面幅に合わせて開き方を決める。開いたまま境界をまたいだら閉じる */
    function syncMode(): void {
      close();
      if (usePopover()) {
        // popovertarget なら設定ボタン自身のクリックで「閉じてすぐ開く」にならない
        dialog?.setAttribute("popover", "auto");
        button?.setAttribute("popovertarget", "settings");
      } else {
        dialog?.removeAttribute("popover");
        button?.removeAttribute("popovertarget");
      }
    }

    /** アンカー配置が使えないブラウザでは、設定ボタンの下・右寄せに置く */
    function position(): void {
      if (anchorSupported || !popoverOpen() || !dialog || !button) return;
      const rect = button.getBoundingClientRect();
      const right = document.documentElement.clientWidth - rect.right;
      dialog.style.top = `${Math.round(rect.bottom + 12)}px`;
      dialog.style.right = `${Math.max(16, Math.round(right))}px`;
    }

    // ポップオーバーの開閉（Esc・外側クリックでも閉じる）。モードが切り替わった後に届いても正しく動く
    function onToggle(ev: Event): void {
      if ((ev as ToggleEvent).newState !== "open") {
        afterClosed();
        return;
      }
      setExpanded(true);
      if (popoverOpen()) {
        position();
        focusOnPopover.current?.focus();
      }
    }

    api.current = {
      open() {
        if (usePopover() || !dialog) return; // popovertarget が開閉する
        dialog.showModal();
        setExpanded(true);
      },
      close,
    };

    // モーダルの終了（閉じるボタン・Esc）
    dialog.addEventListener("close", afterClosed);
    dialog.addEventListener("toggle", onToggle);
    wideScreen.addEventListener("change", syncMode);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { passive: true });
    syncMode();
    return () => {
      dialog.removeEventListener("close", afterClosed);
      dialog.removeEventListener("toggle", onToggle);
      wideScreen.removeEventListener("change", syncMode);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, []);

  return { expanded, onOpenClick: () => api.current.open(), close: () => api.current.close() };
}
