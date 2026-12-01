// アイコン（インライン SVG。色は currentColor で CSS から決める）
import type { ComponentChildren } from "preact";

/** アイコンの SVG（size × size、線は currentColor） */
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

/** 画像の拡大（右下の角の印。大きさは CSS で決める） */
export function ExpandIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2" square>
      <path d="M12 3h5v5M17 3l-5.5 5.5M8 17H3v-5M3 17l5.5-5.5" />
    </SvgIcon>
  );
}

/** 画像を追加（22px） */
export function ImageIcon() {
  return (
    <SvgIcon size={22} strokeWidth="2">
      <rect x="2.5" y="4" width="17" height="14" rx="1" />
      <circle cx="8" cy="9" r="1.75" />
      <path d="M3 16.5l5-5 4 4 2.5-2.5 4.5 4.5" />
    </SvgIcon>
  );
}

/** 画像の差し替え（20px） */
export function SwapIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2" square>
      <path d="M3 7h13M12.5 3.5L16 7l-3.5 3.5M17 13H4M7.5 9.5L4 13l3.5 3.5" />
    </SvgIcon>
  );
}

/** 画像の削除（20px） */
export function TrashIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2" square>
      <path d="M3 5.5h14M8 5.5V3h4v2.5M5 5.5l1 11.5h8l1-11.5" />
    </SvgIcon>
  );
}

/** 縮小の −（20px） */
export function MinusIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2.5" square>
      <path d="M4 10h12" />
    </SvgIcon>
  );
}

/** 拡大の ＋（20px） */
export function PlusIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2.5" square>
      <path d="M4 10h12M10 4v12" />
    </SvgIcon>
  );
}

/** 問題のリセット（反時計回りの矢印、20px） */
export function ResetIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
      stroke-width="2.5"
      stroke-linecap="square"
    >
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
      <path d="M3.5 3.5V8.5h5" />
    </svg>
  );
}

/** 最終順位（表彰台、20px。PC では CSS で 22px にする） */
export function RankingIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
      stroke-width="2"
      stroke-linejoin="miter"
    >
      <path d="M2 17.5h16M3 17.5V11h4.5v6.5M7.5 17.5V4h5v13.5M12.5 17.5V13H17v4.5" />
    </svg>
  );
}

/** 戻る（左向きの矢印、20px） */
export function BackIcon() {
  return (
    <SvgIcon size={20} strokeWidth="2.5" square>
      <path d="M16.5 10H4.5M9 5l-5 5 5 5" />
    </SvgIcon>
  );
}
