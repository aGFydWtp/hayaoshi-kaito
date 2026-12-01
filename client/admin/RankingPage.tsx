import { useLayoutEffect, useRef } from "preact/hooks";
import type { AdminState } from "../../src/shared/protocol";
import { rankingBreakdown } from "../../src/shared/ranking";
import { BackIcon } from "../lib/icons";
import { roundRangeText } from "../lib/rankingText";
import type { AdminSession } from "./session";

/** 順位の数字と「位」。3 位までは朱色 */
function RankLabel({ rank }: { rank: number }) {
  return (
    <span class={rank <= 3 ? "rk-rank top" : "rk-rank"}>
      <span class="num">{rank}</span>位
    </span>
  );
}

/**
 * 主催者の最終順位のページ（ヘッダの「順位」から開く。ボードの代わりに出す）。
 * 狭い画面は 1 人 1 行の一覧（内訳の 1 行付き）、PC は問ごとの順位の列を並べた表（内訳の列は出さない）。
 * 「参加者に発表」で参加者の画面に順位を出す（次の問題・問題のリセットで消える）
 */
export function RankingPage({
  state,
  session,
  onBack,
}: {
  state: AdminState;
  session: AdminSession;
  onBack: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // 開いたら見出しにフォーカスする（画面の切り替えを読み上げで伝える）
  useLayoutEffect(() => heading.current?.focus(), []);

  const ranking = state.ranking;
  const current = state.rounds.find((r) => r.round === state.currentRound);
  const hasRounds = Boolean(ranking && ranking.rounds.length > 0);
  const announced = state.rankingAnnounced;
  // 受付中の問題があるうちは発表できない（発表すると参加者がその問題に回答できなくなる）
  const openRound = current?.status === "open" ? current.round : null;

  let summary = null;
  if (!ranking) summary = <p>集計中…</p>;
  else if (!hasRounds) summary = <p>まだ公開した問題がありません</p>;
  else {
    summary = (
      <>
        <p class="rk-summary">
          {roundRangeText(ranking.rounds)}を集計・参加者 <span class="num">{ranking.rows.length}</span>人
        </p>
        {current?.status === "open" && <p class="hint-text">受付中の第{current.round}問は数えていません</p>}
      </>
    );
  }

  return (
    <section class="rk-page" aria-labelledby="ranking-title">
      <button class="rk-back" type="button" onClick={onBack}>
        <BackIcon />
        ボードに戻る
      </button>
      <div class="rk-head">
        <h2 id="ranking-title" ref={heading} tabIndex={-1}>
          最終順位
        </h2>
        {summary}
      </div>
      <div class="rk-announce">
        <button
          id="announce-ranking"
          class="primary"
          type="button"
          aria-describedby="announce-hint"
          disabled={!session.connected || !hasRounds || announced || openRound !== null}
          onClick={() => session.announceRanking()}
        >
          {announced ? "発表中" : "参加者に発表"}
        </button>
        {openRound !== null ? (
          <p id="announce-hint" class="hint-text">
            受付中の第{openRound}問を公開すると発表できます
          </p>
        ) : (
          <p id="announce-hint" class="hint-text">
            <span>発表すると、参加者の画面にこの順位が出ます</span>
            <span class="rk-sep">。</span>
            <span>次の問題を始めると、参加者の画面は回答に戻ります</span>
          </p>
        )}
      </div>
      {ranking && hasRounds && (
        <>
          <ol class="rk-list" aria-label="最終順位">
            {ranking.rows.map((r) => (
              <li key={r.pid}>
                <div class="rk-place">
                  <RankLabel rank={r.rank} />
                  {r.tied && <span class="rk-tie">同率</span>}
                </div>
                <div class="rk-who">
                  <div class="rk-name">{r.name}</div>
                  <div class="rk-breakdown">{rankingBreakdown(r.perRound)}</div>
                </div>
              </li>
            ))}
          </ol>
          <div class="rk-table-wrap">
            <table class="rk-table" style={{ minWidth: `${130 + 260 + 76 * ranking.rounds.length}px` }}>
              <thead>
                <tr>
                  <th scope="col" class="rk-col-rank">
                    順位
                  </th>
                  <th scope="col">名前</th>
                  {ranking.rounds.map((round) => (
                    <th key={round} scope="col" class="rk-col-round">
                      第<span class="num">{round}</span>問
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ranking.rows.map((r) => (
                  <tr key={r.pid}>
                    <td class="rk-place">
                      <RankLabel rank={r.rank} />
                      {r.tied && <span class="rk-tie">同率</span>}
                    </td>
                    <th scope="row" class="rk-name">
                      {r.name}
                    </th>
                    {r.perRound.map((rank, i) =>
                      rank === null ? (
                        <td key={ranking.rounds[i]} class="rk-cell none">
                          <span aria-hidden="true">－</span>
                          <span class="visually-hidden">順位なし</span>
                        </td>
                      ) : (
                        <td key={ranking.rounds[i]} class={rank === 1 ? "rk-cell num first" : "rk-cell num"}>
                          {rank}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p class="hint-text rk-note">
            並べ方: 各問で正解した人を、回答が届いた順に
            1位、2位…と数えます。その順位を良いものから並べて先頭から比べ、並びがまったく同じ人は同率です。不正解・未回答の問題は順位なしとして数えます。
            <span class="rk-pc-only">「－」はその問の順位なしです。</span>
          </p>
        </>
      )}
    </section>
  );
}
