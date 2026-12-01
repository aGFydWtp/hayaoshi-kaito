// biome-ignore-all lint/style/noNonNullAssertion: 前の expect で存在を確かめた値を取り出す（なければテストが落ちる）
import { describe, expect, it } from "vitest";
import { computeRanking, type RankingAnswer, rankingBreakdown } from "../src/shared/ranking";

// 最終順位の計算（src/shared/ranking.ts。DO を使わない純粋関数）

const people = (...names: string[]) => names.map((name, i) => ({ pid: i + 1, name }));

/** round の正解を、届いた順（seq の昇順）に pid で並べて作る */
function correct(round: number, pids: number[], seqStart = round * 100): RankingAnswer[] {
  return pids.map((pid, i) => ({ round, pid, seq: seqStart + i, mark: "correct" }));
}

function summary(r: ReturnType<typeof computeRanking>) {
  return r.rows.map((row) => [row.name, row.rank, row.tied]);
}

describe("最終順位の計算", () => {
  it("各問の順位は正解を seq の昇順に数える。1,1,2 は 1,2,2 より上", () => {
    const answers = [...correct(1, [1, 2]), ...correct(2, [1, 2]), ...correct(3, [2, 1])];
    // A: 1,1,2  B: 2,2,1 → 並べ替えると A=1,1,2 / B=1,2,2
    const r = computeRanking(people("A", "B"), answers, [1, 2, 3]);
    expect(r.rounds).toEqual([1, 2, 3]);
    expect(summary(r)).toEqual([
      ["A", 1, false],
      ["B", 2, false],
    ]);
    expect(r.rows[0]?.perRound).toEqual([1, 1, 2]);
    expect(r.rows[1]?.perRound).toEqual([2, 2, 1]);
  });

  it("順位なし（不正解・未回答・未判定）はどの順位よりも悪い。1,2,なし は 1,2,3 より下", () => {
    const answers: RankingAnswer[] = [
      ...correct(1, [1, 2]),
      ...correct(2, [2, 1]),
      // 第3問: A は不正解、B は 1 位…ではなく、C が 1 位・D が 2 位・B が 3 位
      ...correct(3, [3, 4, 2]),
      { round: 3, pid: 1, seq: 299, mark: "wrong" },
    ];
    const r = computeRanking(people("A", "B", "C", "D"), answers, [1, 2, 3]);
    const a = r.rows.find((row) => row.name === "A");
    const b = r.rows.find((row) => row.name === "B");
    expect(a?.perRound).toEqual([1, 2, null]);
    expect(b?.perRound).toEqual([2, 1, 3]);
    expect(b!.rank).toBeLessThan(a!.rank);
    expect(summary(r)).toEqual([
      ["B", 1, false],
      ["A", 2, false],
      ["C", 3, false],
      ["D", 4, false],
    ]);
  });

  it("並びがまったく同じ人は同率にし、その次の順位は人数分飛ばす（1,2,2,4）", () => {
    // A: 1,1  B: 2,なし  C: なし,2  D: 3,なし
    const answers = [...correct(1, [1, 2, 4]), ...correct(2, [1, 3])];
    const r = computeRanking(people("A", "B", "C", "D"), answers, [1, 2]);
    expect(summary(r)).toEqual([
      ["A", 1, false],
      ["B", 2, true],
      ["C", 2, true],
      ["D", 4, false],
    ]);
  });

  it("一問も正解していない人は同率の最下位", () => {
    const answers: RankingAnswer[] = [
      ...correct(1, [2]),
      { round: 1, pid: 1, seq: 150, mark: "wrong" },
      { round: 1, pid: 3, seq: 151, mark: null },
    ];
    const r = computeRanking(people("A", "B", "C", "D"), answers, [1]);
    expect(summary(r)).toEqual([
      ["B", 1, false],
      ["A", 2, true],
      ["C", 2, true],
      ["D", 2, true],
    ]);
    expect(r.rows[1]?.perRound).toEqual([null]);
  });

  it("全員が一問も正解していなければ、全員が同率の 1 位", () => {
    const r = computeRanking(people("A", "B"), [], [1, 2]);
    expect(summary(r)).toEqual([
      ["A", 1, true],
      ["B", 1, true],
    ]);
  });

  it("未公開（受付中）の問題は数えない", () => {
    const answers = [...correct(1, [2, 1]), ...correct(2, [1, 2])];
    const r = computeRanking(people("A", "B"), answers, [1]);
    expect(r.rounds).toEqual([1]);
    expect(summary(r)).toEqual([
      ["B", 1, false],
      ["A", 2, false],
    ]);
    expect(r.rows[0]?.perRound).toEqual([1]);
  });

  it("送り直した回答は新しい seq（最後尾）で数える", () => {
    // B が先に送ったが送り直したので、B の回答は A より後に届いたことになる
    const answers: RankingAnswer[] = [
      { round: 1, pid: 1, seq: 5, mark: "correct" },
      { round: 1, pid: 2, seq: 9, mark: "correct" },
    ];
    const r = computeRanking(people("A", "B"), answers, [1]);
    expect(summary(r)).toEqual([
      ["A", 1, false],
      ["B", 2, false],
    ]);
  });

  it("答えの並び順に依らず seq で決める。参加者にいない pid・公開していない問題の回答は無視する", () => {
    const answers: RankingAnswer[] = [
      { round: 1, pid: 2, seq: 30, mark: "correct" },
      { round: 1, pid: 99, seq: 1, mark: "correct" },
      { round: 1, pid: 1, seq: 20, mark: "correct" },
      { round: 5, pid: 2, seq: 2, mark: "correct" },
    ];
    const r = computeRanking(people("A", "B"), answers, [1]);
    expect(r.rows.map((row) => [row.name, row.perRound])).toEqual([
      ["A", [1]],
      ["B", [2]],
    ]);
  });

  it("参加者が 0 人なら空。公開済みの問題が 0 問なら全員が同率の 1 位で、各問の順位は空", () => {
    expect(computeRanking([], correct(1, [1]), [1])).toEqual({ rounds: [1], rows: [] });
    const r = computeRanking(people("A", "B"), correct(1, [1]), []);
    expect(r.rounds).toEqual([]);
    expect(summary(r)).toEqual([
      ["A", 1, true],
      ["B", 1, true],
    ]);
    expect(r.rows[0]?.perRound).toEqual([]);
    expect(computeRanking(people("A"), [], [])).toEqual({
      rounds: [],
      rows: [{ pid: 1, name: "A", rank: 1, tied: false, perRound: [] }],
    });
  });

  it("問題の順は rounds の昇順にそろえる", () => {
    const r = computeRanking(people("A"), [...correct(2, [1]), ...correct(1, [1])], [2, 1]);
    expect(r.rounds).toEqual([1, 2]);
    expect(r.rows[0]?.perRound).toEqual([1, 1]);
  });
});

describe("内訳の文言（主催者の画面）", () => {
  it("良い順位から「N位×回数」を「・」でつなぐ。正解がなければ「正解なし」", () => {
    expect(rankingBreakdown([1, 3, 1, null, 2])).toBe("1位×2・2位×1・3位×1");
    expect(rankingBreakdown([4, null])).toBe("4位×1");
    expect(rankingBreakdown([null, null])).toBe("正解なし");
    expect(rankingBreakdown([])).toBe("正解なし");
  });
});
