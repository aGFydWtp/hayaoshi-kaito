// 最終順位の計算（サーバーが使う）と、主催者の画面の内訳の文言。DO・画面に依らない純粋関数

import type { Mark } from "./protocol";

export interface RankingParticipant {
  pid: number;
  name: string;
}

/** 回答 1 件（集計に使う分だけ） */
export interface RankingAnswer {
  round: number;
  pid: number;
  seq: number;
  mark: Mark;
}

export interface RankingRow {
  pid: number;
  name: string;
  /** 最終順位（同率の次は人数分飛ばす: 1,2,2,4） */
  rank: number;
  /** ほかにも同じ順位の人がいる */
  tied: boolean;
  /** rounds の順に、その問の順位（正解しなければ null = 順位なし） */
  perRound: Array<number | null>;
}

export interface Ranking {
  /** 集計した問題（公開済みの問題。昇順） */
  rounds: number[];
  /** 最終順位の順（同率は参加した順） */
  rows: RankingRow[];
}

/**
 * 最終順位を計算する。
 * - 集計するのは publishedRounds（公開済みの問題）だけ
 * - 各問の順位: 正解（mark が correct）の回答を seq の昇順に 1 位、2 位…と数える（送り直した回答は新しい seq）
 * - 不正解・未回答・未判定はその問の順位なしで、どの順位よりも悪い
 * - 参加者ごとに各問の順位を良い順に並べ（順位なしは後ろ）、先頭から比べる。並びがまったく同じ人は同率
 */
export function computeRanking(
  participants: readonly RankingParticipant[],
  answers: readonly RankingAnswer[],
  publishedRounds: readonly number[],
): Ranking {
  const rounds = [...new Set(publishedRounds)].sort((a, b) => a - b);
  const known = new Set(participants.map((p) => p.pid));
  // 正解を問題ごとに 1 回で振り分けてから、問題ごとに seq の昇順に数える
  const correctByRound = new Map<number, RankingAnswer[]>(rounds.map((round) => [round, []]));
  for (const a of answers) {
    if (a.mark !== "correct" || !known.has(a.pid)) continue;
    correctByRound.get(a.round)?.push(a);
  }
  /** round → pid → その問の順位 */
  const rankOf = new Map<number, Map<number, number>>();
  for (const [round, correct] of correctByRound) {
    correct.sort((a, b) => a.seq - b.seq);
    rankOf.set(round, new Map(correct.map((a, i) => [a.pid, i + 1])));
  }

  const entries = participants.map((p, order) => {
    const perRound = rounds.map((round) => rankOf.get(round)?.get(p.pid) ?? null);
    // 比べるための並び: 良い順。順位なしは Infinity として後ろ（公開済みの問題の数だけ埋まる）
    const key = perRound.map((r) => r ?? Number.POSITIVE_INFINITY).sort((a, b) => a - b);
    return { p, order, perRound, key };
  });
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) {
      const x = a[i] ?? Number.POSITIVE_INFINITY;
      const y = b[i] ?? Number.POSITIVE_INFINITY;
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };
  entries.sort((a, b) => compare(a.key, b.key) || a.order - b.order);

  const rows: RankingRow[] = [];
  entries.forEach((e, i) => {
    const prev = entries[i - 1];
    const next = entries[i + 1];
    const sameAsPrev = prev !== undefined && compare(prev.key, e.key) === 0;
    const sameAsNext = next !== undefined && compare(next.key, e.key) === 0;
    const rank = sameAsPrev ? (rows[i - 1]?.rank ?? i + 1) : i + 1;
    rows.push({ pid: e.p.pid, name: e.p.name, rank, tied: sameAsPrev || sameAsNext, perRound: e.perRound });
  });
  return { rounds, rows };
}

/** 内訳（主催者のスマホの画面）: 良い順位から「1位×2・2位×1」。正解がなければ「正解なし」 */
export function rankingBreakdown(perRound: ReadonlyArray<number | null>): string {
  const counts = new Map<number, number>();
  for (const r of perRound) if (r !== null) counts.set(r, (counts.get(r) ?? 0) + 1);
  if (counts.size === 0) return "正解なし";
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rank, n]) => `${rank}位×${n}`)
    .join("・");
}
