import { useEffect, useRef, useState } from "preact/hooks";
import type { AdminServerMessage } from "../../src/shared/protocol";
import { CopyIcon, RankingIcon, ResetIcon } from "../lib/icons";
import { QrBlock } from "../lib/QrBlock";
import { useCopyStatus } from "../lib/useCopyStatus";
import { useRoomConnection } from "../lib/useRoomConnection";
import { Board, focusedMarkSelector } from "./Board";
import { RankingPage } from "./RankingPage";
import { ResetRoundsDialog } from "./ResetRoundsDialog";
import { AdminSession } from "./session";
import { useSettingsDialog } from "./useSettingsDialog";

const ROOM_NOT_FOUND = "ルームが存在しないか期限切れです";
const INVALID_ADMIN_URL = "主催者 URL が無効です";

interface Props {
  /** パスの roomId（読めなければ null） */
  roomId: string | null;
  /** URL のフラグメントの主催者トークン（サーバーには hello でだけ送る） */
  adminToken: string;
}

/**
 * 主催者画面。roomId が読めない・トークンがないときは知らせを出して接続しない。
 * 判定ボタンにフォーカスしたまま state が届いたら、描き直したあとで同じボタンにフォーカスを戻す
 */
export function App({ roomId, adminToken }: Props) {
  const [, rerender] = useState(0);
  const refocus = useRef<string | null>(null);
  const session = useRef<AdminSession | null>(null);
  session.current ??= new AdminSession(() => {
    // 覚えている判定ボタン（切断で押せなくなったもの）は、別の判定ボタンにフォーカスしていなければ残す
    refocus.current = focusedMarkSelector() ?? refocus.current;
    rerender((n) => n + 1);
  });
  const s = session.current;
  const usable = Boolean(roomId && adminToken);

  const send = useRoomConnection<AdminServerMessage>(usable ? roomId : null, {
    onOpen: (sendFn) => s.onOpen(adminToken, sendFn),
    onMessage: (msg) => s.onMessage(msg),
    onStatus: (text) => s.onStatus(text),
    onRestored: () => s.onRestored(),
    onFatal: (text) => s.onFatal(text),
  });
  s.attach(send);

  // 参加者 URL（QR とコピー用）。トークン・フラグメントは入れない
  const [participantUrl, setParticipantUrl] = useState("");
  const [qrFailed, setQrFailed] = useState(false);
  useEffect(() => {
    if (!roomId) s.setFatal(ROOM_NOT_FOUND);
    else if (!adminToken) s.setFatal(INVALID_ADMIN_URL);
    else setParticipantUrl(`${location.origin}/r/${roomId}`);
    return () => s.dispose();
  }, []);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const urlRef = useRef<HTMLTextAreaElement>(null);
  const settings = useSettingsDialog(dialogRef, buttonRef, urlRef);
  const [copyStatus, copy] = useCopyStatus();

  // 最終順位のページ。history.pushState で積み、「ボードに戻る」・ブラウザの「戻る」でボードに戻る
  // （URL は変えない。主催者トークンはフラグメントにあるので、今の URL のまま積む）
  const [rankingOpen, setRankingOpen] = useState(false);
  const rankingButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const sync = () => {
      const open = (history.state as { hayaoshiRanking?: boolean } | null)?.hayaoshiRanking === true;
      const wasOpen = s.rankingOpen;
      setRankingOpen(open);
      s.setRankingOpen(open);
      // 順位ページから戻ったとき、開いていたページの要素（「ボードに戻る」など）が消えてフォーカスが外れたら、
      // 順位のボタンに戻す（読み込んだ直後はフォーカスを動かさない）
      if (wasOpen && !open) {
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!active || active === document.body) rankingButtonRef.current?.focus();
        });
      }
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const openRanking = () => {
    history.pushState({ hayaoshiRanking: true }, "", location.href);
    setRankingOpen(true);
    s.setRankingOpen(true);
  };
  const backToBoard = () => {
    if ((history.state as { hayaoshiRanking?: boolean } | null)?.hayaoshiRanking === true) history.back();
  };
  /** 問題のリセットの確認を開いているか */
  const [confirmingReset, setConfirmingReset] = useState(false);

  const state = s.state;
  let content = null;
  if (s.fatal) content = <p class="error section">{s.fatal}</p>;
  else if (!state) content = <p class="section">接続中…</p>;
  else if (rankingOpen) content = <RankingPage state={state} session={s} onBack={backToBoard} />;
  else content = <Board state={state} session={s} adminToken={adminToken} refocus={refocus} />;

  return (
    <>
      <header class="site-header">
        <div class="brand">
          <img class="brand-mark" src="/logo-mark.svg" alt="" width="16" height="16" aria-hidden="true" />
          <h1>早押し回答（主催者）</h1>
        </div>
        <div class="header-actions">
          {/* 最終順位のページ。開いている間は押された状態（もう一度押すとボードに戻る） */}
          <button
            ref={rankingButtonRef}
            id="ranking-open"
            class="ranking-nav"
            type="button"
            aria-pressed={rankingOpen}
            onClick={rankingOpen ? backToBoard : openRanking}
          >
            <RankingIcon />
            <span class="ranking-nav-short">順位</span>
            <span class="ranking-nav-long">最終順位</span>
          </button>
          <button
            ref={buttonRef}
            id="settings-open"
            class="icon-button settings-button"
            type="button"
            aria-label="ルーム設定"
            title="ルーム設定"
            aria-haspopup="dialog"
            aria-expanded={settings.expanded}
            aria-controls="settings"
            onClick={settings.onOpenClick}
          >
            <svg
              aria-hidden="true"
              focusable="false"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
            >
              <path
                stroke-width="3.5"
                d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5M5.3 5.3l2.5 2.5M16.2 16.2l2.5 2.5M18.7 5.3l-2.5 2.5M7.8 16.2l-2.5 2.5"
              />
              <circle cx="12" cy="12" r="6" stroke-width="2" />
              <circle cx="12" cy="12" r="2.5" stroke-width="2" />
            </svg>
          </button>
        </div>
      </header>

      {/* ルーム設定: 狭い画面では全画面のモーダルダイアログ、PC ではポップオーバー（useSettingsDialog が切り替える） */}
      <dialog ref={dialogRef} id="settings" class="settings" aria-labelledby="settings-title">
        <div class="settings-top">
          <h2 id="settings-title">ルーム設定</h2>
          <button
            id="settings-close"
            class="icon-button settings-close"
            type="button"
            aria-label="閉じる"
            title="閉じる"
            onClick={settings.close}
          >
            <svg
              aria-hidden="true"
              focusable="false"
              width="20"
              height="20"
              viewBox="0 0 22 22"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="square"
            >
              <path d="M5 5l12 12M17 5L5 17" />
            </svg>
          </button>
        </div>
        <div class="settings-body">
          <section class="settings-section">
            <label for="participant-url">参加者 URL</label>
            <textarea
              ref={urlRef}
              id="participant-url"
              class="input-url"
              rows={2}
              readOnly
              spellcheck={false}
              value={participantUrl}
            />
            <button id="copy-participant" class="copy-url" type="button" onClick={() => copy(participantUrl)}>
              <CopyIcon />
              URL をコピー
            </button>
            <p
              id="copy-participant-status"
              class={copyStatus.error ? "copy-status is-error" : "copy-status"}
              role="status"
              aria-live="polite"
            >
              {copyStatus.text}
            </p>
          </section>
          <section
            id="qr-section"
            class="settings-section"
            aria-labelledby="qr-heading"
            hidden={!participantUrl || qrFailed}
          >
            <h3 id="qr-heading">QRコード</h3>
            <div id="qr-slot">
              {/* QR には参加者 URL だけを載せる（主催者トークン・フラグメントは入れない） */}
              {participantUrl && roomId && (
                <QrBlock url={participantUrl} roomId={roomId} onFailed={() => setQrFailed(true)} />
              )}
            </div>
          </section>
          <section class="settings-section">
            <div class="setting-row">
              <label for="allow-resubmit">回答の送り直し</label>
              <div class="select-wrap">
                <select
                  id="allow-resubmit"
                  aria-describedby="resubmit-hint"
                  disabled={!s.connected}
                  value={state?.allowResubmit ? "1" : "0"}
                  onChange={(ev) => s.setAllowResubmit(ev.currentTarget.value === "1")}
                >
                  <option value="0">不許可</option>
                  <option value="1">許可</option>
                </select>
                <svg
                  aria-hidden="true"
                  focusable="false"
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path d="M2 4l4 4 4-4" />
                </svg>
              </div>
            </div>
            <p id="resubmit-hint" class="hint-text">
              許可すると、送り直した回答は最後尾に並びます
            </p>
          </section>
          <section class="settings-section reset-section" aria-labelledby="reset-heading">
            <h3 id="reset-heading">問題のリセット</h3>
            <p id="reset-hint" class="hint-text">
              すべての問題の回答・正誤・画像を消して、第1問から始めます。参加者と参加者 URL はそのままです
            </p>
            <button
              id="reset-rounds"
              class="reset-rounds"
              type="button"
              aria-describedby="reset-hint"
              aria-haspopup="dialog"
              disabled={!s.connected}
              onClick={() => setConfirmingReset(true)}
            >
              <ResetIcon />
              問題をリセット
            </button>
          </section>
        </div>
      </dialog>

      {confirmingReset && state && (
        <ResetRoundsDialog
          currentRound={state.currentRound}
          connected={s.connected}
          onReset={() => {
            if (!s.resetRounds()) return false;
            // 狭い画面で開いたままの設定も閉じ、第1問に戻った一覧を見せる（PC のポップオーバーは確認を開いたときに閉じている）
            settings.close();
            return true;
          }}
          onClose={() => setConfirmingReset(false)}
          fallbackFocus={buttonRef}
        />
      )}

      <div id="status" class="status" role="status" hidden={!s.status}>
        {s.status ?? ""}
      </div>
      <main id="app" class="board">
        {content}
      </main>
    </>
  );
}
