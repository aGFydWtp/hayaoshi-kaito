// 最終順位の画面（主催者・参加者）で使う文言

/** 集計した問題の範囲（「第1問〜第5問」。1 問だけなら「第1問」）。問題がなければ空 */
export function roundRangeText(rounds: readonly number[]): string {
  if (rounds.length === 0) return "";
  const first = Math.min(...rounds);
  const last = Math.max(...rounds);
  return first === last ? `第${first}問` : `第${first}問〜第${last}問`;
}
