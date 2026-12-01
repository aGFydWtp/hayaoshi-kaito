import { useCallback, useEffect, useRef, useState } from "preact/hooks";

/** コピー結果を表示しておく時間 */
const COPY_STATUS_MS = 3000;

export interface CopyStatus {
  text: string;
  error: boolean;
}

/**
 * クリップボードにコピーし、結果をボタンの下の行（role="status"）で知らせる（public/common.js の copyText と同じ振る舞い）。
 * ボタンの表示は変えない（幅が変わって URL 欄が動かないように）。結果は 3 秒で消す
 */
export function useCopyStatus(): [CopyStatus, (text: string) => Promise<void>] {
  const [status, setStatus] = useState<CopyStatus>({ text: "", error: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback(async (text: string) => {
    clearTimeout(timer.current);
    // 続けて押したときも読み上げ直されるよう、いったん空にする
    setStatus((s) => ({ ...s, text: "" }));
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    setStatus({ text: ok ? "コピーしました" : "コピーできませんでした", error: !ok });
    timer.current = setTimeout(() => setStatus({ text: "", error: false }), COPY_STATUS_MS);
  }, []);

  return [status, copy];
}
