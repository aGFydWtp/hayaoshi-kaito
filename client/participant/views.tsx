// 参加者画面の各画面
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ParticipantState } from "../../src/shared/protocol";
import { AnswersList, RoundLabel } from "../lib/AnswersList";
import { CharCounter } from "../lib/CharCounter";
import { CheckIcon, InfoIcon } from "../lib/icons";
import { ANSWER_MAX, answerLength, invalidAttrs, NAME_MAX, nameLength } from "../lib/limits";
import { NameLimit } from "../lib/NameLimit";
import { RoundImageButton, roundImageUrl } from "../lib/RoundImage";
import { roundRangeText } from "../lib/rankingText";
import type { ParticipantSession } from "./session";

/** 回答の残りがこの文字数以下になったら数値を出し、読み上げる */
const ANSWER_WARN = 20;

/** 「第N問」の見出し。compact は公開後の一覧用、withImage は問題の画像があるとき（画像の分だけ小さくする） */
export function RoundTitle({
  round,
  compact = false,
  withImage = false,
}: {
  round: number;
  compact?: boolean;
  withImage?: boolean;
}) {
  return (
    <div class={compact ? "round-head compact" : withImage ? "round-head with-image" : "round-head"}>
      <h2 class="round-title">
        <RoundLabel round={round} />
      </h2>
    </div>
  );
}

/** 問題の画像（「第N問」と回答の間。押すと拡大表示）。画像がなければ何も出さない */
function QuestionImage({ state }: { state: ParticipantState }) {
  const image = state.image;
  if (!image) return null;
  return (
    <div class="round-image">
      <RoundImageButton src={roundImageUrl(state.roomId, state.question.round, image.rev)} variant="question" />
    </div>
  );
}

/** 画像があるときに付ける class（「送信」まで 1 画面に収まるよう、見出し・回答欄を小さくする） */
const withImage = (state: ParticipantState, base: string) => (state.image ? `${base} with-image` : base);

/** 自分の回答を大きく見せるカード */
function AnswerCard({ answer, round }: { answer: string; round: number }) {
  // 長い回答・複数行の回答は小さめにして左寄せ
  const long = answer.length > 12 || answer.includes("\n");
  return (
    <div class="answer-card">
      <div class="answer-card-head">
        <span>回答</span>
        <span>
          <RoundLabel round={round} />
        </span>
      </div>
      <p class={long ? "my-answer long" : "my-answer"}>{answer}</p>
    </div>
  );
}

function ResubmitHint() {
  return (
    <p class="hint">
      <InfoIcon />
      送り直すと到着順は最後になります
    </p>
  );
}

/** 画面に出すエラー（role="alert"。ないときは隠す） */
export function Notice({ text }: { text: string | null }) {
  return (
    <p class="error notice" role="alert" hidden={!text}>
      {text ?? ""}
    </p>
  );
}

/** 表示したら入力欄にフォーカスする（画面ごとに最初の 1 回だけ。画面は key で区別する） */
function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => ref.current?.focus(), []);
  return ref;
}

export function NameForm({ session }: { session: ParticipantSession }) {
  const [value, setValue] = useState("");
  const input = useFocusOnMount<HTMLInputElement>();
  const over = nameLength(value) > NAME_MAX;
  return (
    <>
      <form
        class="stack entry-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (nameLength(value) > NAME_MAX) return;
          session.join(value);
        }}
      >
        <label for="name-input">名前</label>
        <input
          ref={input}
          class="input-lg"
          type="text"
          id="name-input"
          maxLength={40}
          autocomplete="off"
          required
          value={value}
          onInput={(ev) => setValue(ev.currentTarget.value)}
          {...invalidAttrs(over, "name-limit")}
        />
        <NameLimit id="name-limit" over={over} />
        <button class="primary block" type="submit" disabled={over}>
          参加
        </button>
      </form>
      <Notice text={session.notice} />
    </>
  );
}

export function AnswerForm({
  session,
  state,
  initial,
}: {
  session: ParticipantSession;
  state: ParticipantState;
  /** 表示したときの入力欄の中身（送信に失敗した回答・修正前の回答） */
  initial: string;
}) {
  const [value, setValue] = useState(initial);
  // 送信に失敗した回答は、入力欄に戻したら使い終わり
  useLayoutEffect(() => {
    session.consumeDraft();
  }, []);
  // 複数行の回答欄。Enter は改行になり、送信は「送信」ボタンだけで行う
  const input = useFocusOnMount<HTMLTextAreaElement>();
  const ok = answerLength(value) <= ANSWER_MAX;
  return (
    <>
      <RoundTitle round={state.question.round} withImage={Boolean(state.image)} />
      <QuestionImage state={state} />
      <form
        class={withImage(state, "stack answer-form")}
        onSubmit={(ev) => {
          ev.preventDefault();
          if (answerLength(value) > ANSWER_MAX) return;
          session.submitAnswer(value);
        }}
      >
        <label for="answer-input">回答</label>
        {/* maxlength は UTF-16 単位で数えるため、絵文字などのサロゲートペアを考えて上限の 2 倍にする（超過は下の表示で知らせる） */}
        <textarea
          ref={input}
          class="input-answer"
          id="answer-input"
          rows={4}
          maxLength={ANSWER_MAX * 2}
          autocomplete="off"
          required
          value={value}
          onInput={(ev) => {
            setValue(ev.currentTarget.value);
            session.rememberTyping(ev.currentTarget.value);
          }}
          {...invalidAttrs(!ok, "answer-counter")}
        />
        <CharCounter used={answerLength(value)} max={ANSWER_MAX} warn={ANSWER_WARN} liveId="answer-counter" />
        <button class="primary block" type="submit" disabled={!ok}>
          送信
        </button>
      </form>
      {session.editing && (
        <div class="section">
          <ResubmitHint />
          <button class="block secondary" type="button" onClick={() => session.cancelEdit()}>
            送り直さずに戻る
          </button>
        </div>
      )}
      <Notice text={session.notice} />
    </>
  );
}

export function PendingView({ session, state }: { session: ParticipantSession; state: ParticipantState }) {
  const round = state.question.round;
  return (
    <>
      <RoundTitle round={round} withImage={Boolean(state.image)} />
      <QuestionImage state={state} />
      <div class={withImage(state, "section")}>
        <p class="sending">送信中…</p>
        <AnswerCard answer={session.pending?.answer ?? ""} round={round} />
      </div>
      <Notice text={session.notice} />
    </>
  );
}

export function SubmittedView({ session, state }: { session: ParticipantSession; state: ParticipantState }) {
  const round = state.question.round;
  return (
    <>
      <RoundTitle round={round} withImage={Boolean(state.image)} />
      <QuestionImage state={state} />
      <div class={withImage(state, "section")}>
        <p class="done">
          <CheckIcon />
          送信しました
        </p>
        <AnswerCard answer={state.myAnswer?.answer ?? ""} round={round} />
        {state.allowResubmit && (
          <>
            <button class="block secondary" type="button" onClick={() => session.startEdit()}>
              修正
            </button>
            <ResubmitHint />
          </>
        )}
      </div>
      <Notice text={session.notice} />
    </>
  );
}

export function ResultsView({ state }: { state: ParticipantState }) {
  return (
    <>
      <RoundTitle round={state.question.round} compact />
      <h3 class="visually-hidden">全回答</h3>
      <AnswersList rows={state.results ?? []} highlight={(r) => r.mine} rowKey={(r) => r.pid} />
    </>
  );
}

/**
 * 主催者が発表した最終順位。順位・同率・名前と、自分の行・自分の順位だけを出す
 * （他人の問ごとの順位や内訳はサーバーから届かない）
 */
export function RankingView({ state }: { state: ParticipantState }) {
  const ranking = state.ranking;
  if (!ranking) return null;
  const mine = ranking.rows.find((r) => r.mine);
  return (
    <>
      <div class="rk-top">
        <div class="rk-head">
          <h2>最終順位</h2>
          <p class="hint-text">{roundRangeText(ranking.rounds)}の結果</p>
        </div>
        {mine && (
          <div class="my-rank">
            <div class="my-rank-label">あなたの順位</div>
            <div class="my-rank-value">
              <span class="my-rank-num">
                <span class="num">{mine.rank}</span>位
              </span>
              {mine.tied && <span class="my-rank-tie">同率</span>}
            </div>
          </div>
        )}
      </div>
      <ol class="rk-list participant" aria-label="最終順位">
        {ranking.rows.map((r) => (
          <li
            key={`${r.rank}:${r.name}`}
            class={r.mine ? "mine" : undefined}
            aria-current={r.mine ? "true" : undefined}
          >
            <div class="rk-place">
              <span class={r.rank <= 3 ? "rk-rank top" : "rk-rank"}>
                <span class="num">{r.rank}</span>位
              </span>
              {r.tied && <span class="rk-tie">同率</span>}
            </div>
            <div class="rk-who">
              <div class="rk-name">
                {r.name}
                {r.mine && <span class="rk-you">（あなた）</span>}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <p class="hint-text rk-note">
        各問で正解した人を、回答が届いた順に 1位、2位…と数え、その成績で並べています。成績がまったく同じ人は同率です。
      </p>
    </>
  );
}

/** ヘッダの名前の変更（名前の欄と同じ上限の注意を付ける） */
export function RenameForm({ session, open, name }: { session: ParticipantSession; open: boolean; name: string }) {
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  // 開いたら今の名前を入れてフォーカスする
  useLayoutEffect(() => {
    if (!open) return;
    setValue(name);
    if (input.current) input.current.value = name;
    input.current?.focus();
  }, [open]);
  const over = nameLength(value) > NAME_MAX;
  return (
    <form
      id="rename-form"
      class="rename"
      hidden={!open}
      onSubmit={(ev) => {
        ev.preventDefault();
        if (nameLength(value) > NAME_MAX) return;
        session.rename(value);
      }}
    >
      <label for="rename-input">新しい名前</label>
      <input
        ref={input}
        id="rename-input"
        class="input-lg"
        type="text"
        maxLength={40}
        autocomplete="off"
        value={value}
        onInput={(ev) => setValue(ev.currentTarget.value)}
        {...invalidAttrs(over, "rename-limit")}
      />
      <NameLimit id="rename-limit" over={over} />
      <div class="button-row">
        <button type="submit" class="primary" disabled={over}>
          変更
        </button>
        <button type="button" id="rename-cancel" onClick={() => session.closeRename()}>
          やめる
        </button>
      </div>
      <p id="rename-error" class="error" role="alert" hidden={!session.renameError}>
        {session.renameError ?? ""}
      </p>
    </form>
  );
}
