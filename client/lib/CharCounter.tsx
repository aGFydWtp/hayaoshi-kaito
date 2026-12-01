/** 残量リングの円周（半径 10） */
const RING_LENGTH = 2 * Math.PI * 10;

interface Props {
  used: number;
  max: number;
  /** 残りがこの文字数以下で数値を出し、読み上げる */
  warn: number;
  /** 読み上げ用の文の要素の id（上限超過時に入力欄の aria-describedby から指す） */
  liveId: string;
}

/**
 * 残り文字数の表示（X 風のリング）。public/common.js の charCounter と同じ DOM。
 * 読み上げの文は残りわずかのときだけ内容が変わる（それ以外は空のまま）ので、打鍵ごとには読み上げない
 */
export function CharCounter({ used, max, warn, liveId }: Props) {
  const remain = max - used;
  const near = remain <= warn;
  const filled = (Math.min(used, max) / max) * RING_LENGTH;
  const message = !near ? "" : remain < 0 ? `${-remain} 文字超えています` : `あと ${remain} 文字`;
  const classes = ["counter", near ? "warn" : "", remain < 0 ? "over" : ""].filter(Boolean).join(" ");
  return (
    <div class={classes}>
      <span class="counter-remain num" aria-hidden="true">
        {near ? `残り ${remain}` : ""}
      </span>
      <svg class="ring" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="10" class="ring-track" />
        <circle
          cx="12"
          cy="12"
          r="10"
          class="ring-bar"
          stroke-dasharray={`${filled.toFixed(2)} ${RING_LENGTH.toFixed(2)}`}
        />
      </svg>
      <span class="visually-hidden" id={liveId} aria-live="polite">
        {message}
      </span>
    </div>
  );
}
