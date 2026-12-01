import type { ComponentChildren } from "preact";
import type { Mark } from "../../src/shared/protocol";
import { BatsuIcon, MaruIcon } from "./icons";

/** 「第N問」の N を等幅数字で表示する（public/common.js の roundLabel と同じ形） */
export function RoundLabel({ round, suffix = "問" }: { round: number; suffix?: string }) {
  return (
    <>
      第<span class="num">{round}</span>
      {suffix}
    </>
  );
}

/** 正誤マークのセル（○ / × / 未判定）。読み上げ用に aria-label を付ける */
function MarkCell({ mark }: { mark: Mark }) {
  if (mark === "correct") {
    return (
      <span class="mark mark-correct" role="img" aria-label="正解">
        <MaruIcon />
      </span>
    );
  }
  if (mark === "wrong") {
    return (
      <span class="mark mark-wrong" role="img" aria-label="不正解">
        <BatsuIcon />
      </span>
    );
  }
  return <span class="mark mark-none" role="img" aria-label="未判定" />;
}

export interface AnswerRowView {
  rank: number;
  name: string;
  answer: string;
  mark: Mark;
}

interface Props<R extends AnswerRowView> {
  rows: R[];
  /** 自分の行（色で示し、読み上げ向けに「（あなた）」と aria-current を付ける） */
  highlight?: (row: R) => boolean;
  /** 正誤マークの代わりに置く要素（主催者の判定ボタン） */
  actions?: (row: R) => ComponentChildren;
  className?: string;
  /** 行の key */
  rowKey?: (row: R, index: number) => string | number;
}

/** 回答一覧（順位・名前・回答・正誤）。public/common.js の answersList と同じ DOM */
export function AnswersList<R extends AnswerRowView>({ rows, highlight, actions, className, rowKey }: Props<R>) {
  // 順位の列幅は最大桁数で決める（全行で列をそろえる）。1 桁なら細い列
  const digits = Math.min(3, Math.max(1, ...rows.map((r) => String(r.rank).length)));
  const listClass = ["answers", `rank-d${digits}`, className].filter(Boolean).join(" ");
  return (
    <ol class={listClass}>
      {rows.map((r, i) => {
        const mine = Boolean(highlight?.(r));
        const rank = String(r.rank);
        const rankClass = ["rank", Number(r.rank) <= 3 ? "top" : "", rank.length >= 3 ? "wide" : ""]
          .filter(Boolean)
          .join(" ");
        return (
          <li
            key={rowKey ? rowKey(r, i) : i}
            class={mine ? "mine" : undefined}
            aria-current={mine ? "true" : undefined}
          >
            <span class={rankClass}>
              {rank}
              <span class="visually-hidden">位</span>
            </span>
            <div class="who">
              <div class="name">
                {r.name}
                {mine && <span class="visually-hidden">（あなた）</span>}
              </div>
              <div class="answer">{r.answer}</div>
            </div>
            {actions ? actions(r) : <MarkCell mark={r.mark} />}
          </li>
        );
      })}
      {rows.length === 0 && <li class="empty">まだ回答はありません</li>}
    </ol>
  );
}
