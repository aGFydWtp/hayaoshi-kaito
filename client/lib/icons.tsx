// アイコン（インライン SVG。色は currentColor で CSS から決める。public/common.js の icons と同じ形）
import type { ComponentChildren } from "preact";

/** public/common.js の svgIcon と同じ属性の SVG（size × size、線は currentColor） */
function SvgIcon(props: { size: number; strokeWidth: string; square?: boolean; children: ComponentChildren }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox={`0 0 ${props.size} ${props.size}`}
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
      stroke-width={props.strokeWidth}
      stroke-linecap={props.square ? "square" : undefined}
    >
      {props.children}
    </svg>
  );
}

/** 「送信しました」のチェック（大きさは CSS で決める） */
export function CheckIcon() {
  return (
    <SvgIcon size={18} strokeWidth="2.25" square>
      <path d="M3 9.5l4 4 8-9" />
    </SvgIcon>
  );
}

/** 補足の i（16px） */
export function InfoIcon() {
  return (
    <SvgIcon size={16} strokeWidth="1.5">
      <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="1" />
      <path d="M8 7v4.5M8 4.5v.5" />
    </SvgIcon>
  );
}

/** 一覧の ○（28px） */
export function MaruIcon() {
  return (
    <SvgIcon size={28} strokeWidth="3.5">
      <circle cx="14" cy="14" r="10" />
    </SvgIcon>
  );
}

/** 判定ボタンの ○（22px） */
export function MaruSmallIcon() {
  return (
    <SvgIcon size={22} strokeWidth="3">
      <circle cx="11" cy="11" r="7.5" />
    </SvgIcon>
  );
}

/** 判定ボタンの ×（22px） */
export function BatsuSmallIcon() {
  return (
    <SvgIcon size={22} strokeWidth="3" square>
      <path d="M5 5l12 12M17 5L5 17" />
    </SvgIcon>
  );
}

/** 問題切替の ▾（16px。PC では CSS で大きくする） */
export function ChevronIcon() {
  return (
    <SvgIcon size={16} strokeWidth="2.25" square>
      <path d="M3.5 6l4.5 4.5L12.5 6" />
    </SvgIcon>
  );
}

/** 一覧の ×（28px） */
export function BatsuIcon() {
  return (
    <SvgIcon size={28} strokeWidth="3.5" square>
      <path d="M7 7l14 14M21 7L7 21" />
    </SvgIcon>
  );
}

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
