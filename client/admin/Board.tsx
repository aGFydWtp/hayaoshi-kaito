import { useLayoutEffect } from "preact/hooks";
import type { AdminAnswerRow, AdminState, Mark } from "../../src/shared/protocol";
import { AnswersList } from "../lib/AnswersList";
import { BatsuSmallIcon, ChevronIcon, MaruSmallIcon } from "../lib/icons";
import { RoundImagePanel } from "./RoundImagePanel";
import type { AdminSession } from "./session";

const MARK_BUTTONS = {
  correct: { label: "○（正解）", Icon: MaruSmallIcon },
  wrong: { label: "×（不正解）", Icon: BatsuSmallIcon },
} as const;

/** 判定ボタン。切断中・再接続中は押せない（ほかの問題の操作と同じ） */
function MarkButton({
  row,
  mark,
  session,
  disabled,
}: {
  row: AdminAnswerRow;
  mark: Mark;
  session: AdminSession;
  disabled: boolean;
}) {
  const onClick = () => session.setMark(row.seq, mark);
  if (mark === null) {
    return (
      <button
        class={row.mark === null ? "mark-button clear active" : "mark-button clear"}
        type="button"
        aria-label={`クリア ${row.name}`}
        aria-pressed={row.mark === null}
        data-seq={String(row.seq)}
        data-mark="clear"
        disabled={disabled}
        onClick={onClick}
      >
        クリア
      </button>
    );
  }
  const { label, Icon } = MARK_BUTTONS[mark];
  return (
    <button
      class={`mark-button ${mark}`}
      type="button"
      aria-label={`${label} ${row.name}`}
      aria-pressed={row.mark === mark}
      data-seq={String(row.seq)}
      data-mark={mark}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon />
    </button>
  );
}

/** 判定ボタンにフォーカスしていたら、その回答（data-seq）と判定（data-mark）のセレクタを返す */
export function focusedMarkSelector(): string | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement)) return null;
  if (a.dataset.seq && a.dataset.mark) {
    return `#app [data-seq="${CSS.escape(a.dataset.seq)}"][data-mark="${CSS.escape(a.dataset.mark)}"]`;
  }
  return null;
}

/**
 * 問題切替・回答数・公開 / 次の問題・問題の画像のバーと回答一覧。
 * 問題切替の選択肢は問題が増えたとき・現在の問題が変わったときだけ変わる（開いている一覧を閉じない）
 */
export function Board({
  state,
  session,
  adminToken,
  refocus,
}: {
  state: AdminState;
  session: AdminSession;
  /** 画像の送信・削除に使う主催者トークン */
  adminToken: string;
  /**
   * 描き直す前にフォーカスしていた判定ボタン。描き直したあとで同じボタンに戻す。
   * 切断でボタンが押せなくなってフォーカスが外れたときは覚えておき、押せるようになったら戻す
   */
  refocus: { current: string | null };
}) {
  const connected = session.connected;
  const current = state.rounds.find((r) => r.round === state.currentRound);
  // 受付中の問題の最終順位を発表している間は公開できない（サーバーも何もしない）。順位ページで発表を終えてから公開する
  const announcedOpen = state.rankingAnnounced && current?.status === "open";
  const viewing = state.rounds.find((r) => r.round === state.viewRound);
  const selected = String(session.selectedRound ?? state.viewRound);

  useLayoutEffect(() => {
    const selector = refocus.current;
    if (!selector) return;
    const active = document.activeElement;
    const el = document.querySelector<HTMLButtonElement>(selector);
    // フォーカスがほかの要素に移っていれば（利用者が動かした）戻さない。ボタンがなくなっていれば諦める
    const lost = !active || active === document.body;
    if (!el || (!lost && active !== el)) {
      refocus.current = null;
      return;
    }
    // 押せない間（切断中）はフォーカスできないので、押せるようになるまで覚えておく
    if (el.disabled) return;
    if (active !== el) el.focus();
    refocus.current = null;
  });

  return (
    <>
      <div class="board-bar">
        {/* 見た目は「第N問 ▾」の箱。透明なネイティブのセレクトを全面に重ねて操作を受ける */}
        <div class="round-picker">
          <span class="round-picker-label" aria-hidden="true">
            第<span class="num">{state.viewRound}</span>問
          </span>
          <span class="round-picker-chevron" aria-hidden="true">
            <ChevronIcon />
          </span>
          <select
            class="round-select"
            aria-label="表示する問題"
            disabled={!connected}
            value={selected}
            onChange={(ev) => session.selectRound(Number(ev.currentTarget.value))}
          >
            {state.rounds.map((r) => (
              <option key={r.round} value={String(r.round)}>
                {r.round === state.currentRound ? `第${r.round}問（現在）` : `第${r.round}問`}
              </option>
            ))}
          </select>
        </div>
        <span class="count">
          回答数: <span class="num">{viewing?.answerCount ?? 0}</span>
        </span>
        {/* 狭い画面では画面下に固定、PC ではボードの右上。押せる方だけが主ボタンの見た目になる（無効時は灰色） */}
        {/* biome-ignore lint/a11y/useSemanticElements: 移行前と同じ DOM（CSS は .action-bar の div を前提にしている）。fieldset の既定の枠や余白を持ち込まない */}
        <div class="action-bar" role="group" aria-label="問題の操作">
          <button
            class="primary"
            type="button"
            disabled={!connected || current?.status !== "open" || state.rankingAnnounced}
            aria-describedby={announcedOpen ? "publish-hint" : undefined}
            onClick={() => session.publish()}
          >
            回答を公開
          </button>
          <button
            class="primary"
            type="button"
            disabled={!connected || current?.status !== "published"}
            onClick={() => session.nextQuestion()}
          >
            次の問題
          </button>
          {announcedOpen && (
            <p id="publish-hint" class="hint-text action-hint">
              順位の発表中は公開できません。順位ページで発表を終えてください
            </p>
          )}
        </div>
        {/* 問題切替の行の下（PC では回答数と同じ行の左） */}
        <RoundImagePanel
          key={`${state.epoch}:${state.viewRound}`}
          state={state}
          adminToken={adminToken}
          connected={connected}
        />
      </div>
      <h2 class="visually-hidden">回答一覧</h2>
      <div class="list-slot">
        <AnswersList
          rows={state.answers}
          className="judge"
          rowKey={(r) => r.seq}
          actions={(row) => (
            <div class="mark-actions">
              <MarkButton row={row} mark="correct" session={session} disabled={!connected} />
              <MarkButton row={row} mark="wrong" session={session} disabled={!connected} />
              <MarkButton row={row} mark={null} session={session} disabled={!connected} />
            </div>
          )}
        />
      </div>
      <p class="error notice" role="alert" hidden={!session.notice}>
        {session.notice ?? ""}
      </p>
    </>
  );
}
