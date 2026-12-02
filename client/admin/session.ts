// 主催者画面の状態と、サーバーとのやり取りの手順（移行前の public/admin.js の状態管理をそのまま移したもの）。
// 画面（Preact）からは独立させ、変化したら onChange で知らせる
import type { AdminServerMessage, AdminState, Mark } from "../../src/shared/protocol";
import type { Send } from "../lib/connection";

/** 問題切替で選んだ問題の応答を待つ時間。過ぎたら表示中の問題に戻す */
const PENDING_VIEW_TIMEOUT_MS = 3000;

export class AdminSession {
  state: AdminState | null = null;
  /** 再接続しない切断時・URL が使えないときのメッセージ */
  fatal: string | null = null;
  notice: string | null = null;
  /** 接続済みかつ state を受け取った（切断中・再接続中は操作させない） */
  connected = false;
  /** 接続状態の表示（null なら出さない） */
  status: string | null = null;
  /**
   * 問題切替で選んだがまだ state で確定していない問題。この間に別の理由（回答の到着など）で
   * 届いた state でセレクトを元の問題へ戻さない。確定・送信失敗・一定時間で解除する
   */
  pendingViewRound: number | null = null;
  /** 順位ページを開いている（サーバーに watch_ranking で知らせ、再接続の hello にも付ける） */
  rankingOpen = false;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private send: Send = () => false;

  constructor(private readonly onChange: () => void) {}

  attach(send: Send): void {
    this.send = send;
  }

  // ------------------------------------------------------------------
  // 接続から
  // ------------------------------------------------------------------

  onOpen(adminToken: string, send: Send): void {
    send({ type: "hello", role: "admin", adminToken, ...(this.rankingOpen ? { watchRanking: true } : {}) });
  }

  onMessage(msg: AdminServerMessage): void {
    if (msg.type === "state") {
      // 問題のリセットで問題がなくなったので、選んで応答を待っている問題は取り消す（表示は第1問に戻る）
      if (this.state && this.state.epoch !== msg.epoch) this.clearPendingViewRound();
      this.state = msg;
      this.connected = true;
      this.notice = null;
      if (this.pendingViewRound === msg.viewRound) this.clearPendingViewRound();
    } else if (msg.type === "error") {
      this.notice = msg.message || "エラーが発生しました";
    } else {
      return;
    }
    this.onChange();
  }

  onStatus(text: string | null): void {
    this.status = text;
    // 切断中・接続中は設定と問題の操作をさせない
    if (text) {
      this.connected = false;
      this.clearPendingViewRound();
    }
    this.onChange();
  }

  /** 切れたと知らせたが同じ接続が生きていた（offline の誤報）。認証済みの接続のままなので操作を戻す */
  onRestored(): void {
    this.status = null;
    this.connected = this.state !== null && this.fatal === null;
    this.onChange();
  }

  onFatal(text: string): void {
    this.fatal = text;
    this.connected = false;
    this.status = null;
    this.onChange();
  }

  setFatal(text: string): void {
    this.fatal = text;
    this.onChange();
  }

  // ------------------------------------------------------------------
  // 画面から
  // ------------------------------------------------------------------

  private clearPendingViewRound(): void {
    this.pendingViewRound = null;
    if (this.pendingTimer !== null) clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
  }

  /** 問題切替。送れなかったときは表示中の問題に戻す */
  selectRound(round: number): void {
    this.clearPendingViewRound();
    if (!this.send({ type: "get_round", round, epoch: this.epoch })) {
      this.onChange();
      return;
    }
    this.pendingViewRound = round;
    // 応答が届かないまま残らないよう、一定時間で解除して表示中の問題に合わせる
    this.pendingTimer = setTimeout(() => {
      this.clearPendingViewRound();
      this.onChange();
    }, PENDING_VIEW_TIMEOUT_MS);
    this.onChange();
  }

  /** いま選択している問題（応答待ちならその問題） */
  get selectedRound(): number | null {
    return this.pendingViewRound ?? this.state?.viewRound ?? null;
  }

  publish(): void {
    const state = this.state;
    if (!state) return;
    const ok = confirm(`第${state.currentRound}問の回答を参加者に公開し、受付を終了します。よろしいですか？`);
    // 確認の間にリセットされていたら、サーバーは epoch の違いで何もしない
    if (ok) this.send({ type: "publish", round: state.currentRound, epoch: state.epoch });
  }

  nextQuestion(): void {
    if (!this.state) return;
    this.send({ type: "next_question", fromRound: this.state.currentRound, epoch: this.state.epoch });
  }

  setMark(seq: number, mark: Mark): void {
    this.send({ type: "set_mark", seq, mark, epoch: this.epoch });
  }

  /**
   * 操作に付ける epoch（いま表示している state の、問題のリセットの世代番号）。
   * リセットと行き違った操作は、サーバーが何もせずに最新の state を返す
   */
  get epoch(): number {
    return this.state?.epoch ?? 0;
  }

  /** 問題のリセット（確認は画面の ResetRoundsDialog で済ませる）。送れたら true */
  resetRounds(): boolean {
    return this.send({ type: "reset_rounds" });
  }

  /** 順位ページを開いた・閉じた。送れなくても、再接続の hello で知らせる */
  setRankingOpen(open: boolean): void {
    if (this.rankingOpen === open) return;
    this.rankingOpen = open;
    this.send({ type: "watch_ranking", watching: open });
    this.onChange();
  }

  /** 最終順位を参加者に発表する */
  announceRanking(): void {
    if (!this.state) return;
    this.send({ type: "announce_ranking", round: this.state.currentRound, epoch: this.state.epoch });
  }

  /** 最終順位の発表を終える（参加者の画面は、受付中ならその問題の回答に、公開済みならその問題の結果に戻る） */
  endAnnouncement(): void {
    if (!this.state) return;
    // round は表示している発表の問題。別の画面で終えて次の問題で発表し直していたら、サーバーは何もしない
    this.send({ type: "end_ranking_announcement", round: this.state.currentRound, epoch: this.state.epoch });
  }

  /** 送り直しの設定。送れなかったときは表示をサーバーの値に戻す（state 受信で確定する） */
  setAllowResubmit(allow: boolean): void {
    if (!this.send({ type: "set_settings", allowResubmit: allow })) this.onChange();
  }

  dispose(): void {
    this.clearPendingViewRound();
  }
}
