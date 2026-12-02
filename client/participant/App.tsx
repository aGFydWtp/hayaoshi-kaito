import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ParticipantServerMessage } from "../../src/shared/protocol";
import { useRoomConnection } from "../lib/useRoomConnection";
import { loadClientId, ParticipantSession } from "./session";
import { AnswerForm, NameForm, PendingView, RankingView, RenameForm, ResultsView, SubmittedView } from "./views";

const ROOM_NOT_FOUND = "ルームが存在しないか期限切れです";

/**
 * 参加者画面。roomId が null（パスが読めない）なら期限切れの知らせを出して接続しない。
 * 入力欄のある画面（名前・回答）は key で区別し、同じ画面のまま state が届いても作り直さない（入力中の文字とフォーカスを保つ）
 */
export function App({ roomId }: { roomId: string | null }) {
  const [, rerender] = useState(0);
  const session = useRef<ParticipantSession | null>(null);
  session.current ??= new ParticipantSession(() => rerender((n) => n + 1));
  const s = session.current;
  const clientId = useRef<string | null>(null);

  const send = useRoomConnection<ParticipantServerMessage>(roomId, {
    onOpen: (sendFn) => {
      if (!roomId) return;
      clientId.current ??= loadClientId(roomId);
      s.onOpen(clientId.current, sendFn);
    },
    onMessage: (msg) => s.onMessage(msg),
    onStatus: (text) => s.onStatus(text),
    onFatal: (text) => s.onFatal(text),
  });
  s.attach(send);

  useEffect(() => {
    if (!roomId) s.setFatal(ROOM_NOT_FOUND);
  }, [roomId]);

  const view = s.view;
  const state = s.state;
  const me = !s.fatal && state?.me ? state.me : null;

  useLayoutEffect(() => {
    // 画面の種類を body に示し、CSS でレイアウトを切り替える（名前入力は大きな見出し など）
    document.body.dataset.view = view;
    // 入力欄に戻らない画面では、送信に失敗した回答と打ちかけの回答を捨てる。名前がなければ名前の変更は閉じる。
    // 受付中の問題の最終順位の発表中は、発表を終えると入力欄に戻るので捨てない（発表と行き違って断られた回答・
    // 発表が始まったときに打ちかけていた回答）
    const backToAnswer = view === "ranking" && state?.question.status === "open";
    if (view === "name" || (view === "ranking" && !backToAnswer) || view === "results" || view === "submitted") {
      s.draft = null;
      s.typing = null;
    }
    if (!me) s.renameOpen = false;
  });

  let content = null;
  if (view === "fatal") content = <p class="error section">{s.fatal}</p>;
  else if (view === "connecting" || !state) content = <p class="section">接続中…</p>;
  else if (view === "pending") content = <PendingView session={s} state={state} />;
  else if (view === "name") content = <NameForm key="name" session={s} />;
  else if (view === "ranking") content = <RankingView state={state} />;
  else if (view === "results") content = <ResultsView state={state} />;
  else if (view === "submitted") content = <SubmittedView session={s} state={state} />;
  else {
    const mode = s.editing ? "edit" : "new";
    const initial = s.initialAnswer();
    // 問題のリセット（epoch が変わる）でも、次の問題へ進んだときと同じく入力欄を空にして作り直す
    content = (
      <AnswerForm
        key={`answer:${state.epoch}:${state.question.round}:${mode}`}
        session={s}
        state={state}
        initial={initial}
      />
    );
  }

  return (
    <>
      <header class="site-header">
        <div class="brand">
          <img class="brand-mark" src="/logo-mark.svg" alt="" width="16" height="16" aria-hidden="true" />
          <h1>早押し回答</h1>
        </div>
        <div id="me" class="me" hidden={!me}>
          <span id="me-name">{me?.name ?? ""}</span>
          <button
            id="rename-open"
            class="icon-button rename-button"
            type="button"
            aria-label="名前を変更"
            title="名前を変更"
            onClick={() => s.openRename()}
          >
            <svg
              aria-hidden="true"
              focusable="false"
              width="22"
              height="22"
              viewBox="0 0 22 22"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="miter"
            >
              <path d="M14.5 3.5l4 4L8 18H4v-4L14.5 3.5z" />
              <path d="M12 6l4 4" />
            </svg>
          </button>
        </div>
      </header>
      <div id="status" class="status" role="status" hidden={!s.status}>
        {s.status ?? ""}
      </div>
      <RenameForm session={s} open={s.renameOpen && Boolean(me)} name={me?.name ?? ""} />
      <main id="app">{content}</main>
    </>
  );
}
