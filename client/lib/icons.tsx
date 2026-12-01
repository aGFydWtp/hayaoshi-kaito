// アイコン（インライン SVG。色は currentColor で CSS から決める。public/common.js の icons と同じ形）

/** コピー（22px） */
export function CopyIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
      stroke-width="2"
    >
      <rect x="7" y="7" width="12" height="12" rx="1" />
      <path d="M15 7V3H3v12h4" />
    </svg>
  );
}

/** 保存（ダウンロード、22px） */
export function DownloadIcon() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
      stroke-width="2"
      stroke-linecap="square"
    >
      <path d="M11 3v10M6.5 8.5L11 13l4.5-4.5M3.5 15v3.5h15V15" />
    </svg>
  );
}

/** 右向きの矢印（「主催者画面を開く」） */
export function ArrowIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      stroke-width="2.25"
      stroke-linecap="square"
    >
      <path d="M3 9h11M10 4.5L14.5 9 10 13.5" />
    </svg>
  );
}
