// 参加者画面の状態と、サーバーとのやり取りの手順（移行前の public/participant.js の状態管理をそのまま移したもの）。
// 画面（Preact）からは独立させ、変化したら onChange で知らせる
import type { AckMessage, ErrorMessage, ParticipantServerMessage, ParticipantState } from "../../src/shared/protocol";
import type { Send } from "../lib/connection";

export interface Pending {
  round: number;
  answer: string;
  submitId: string;
  /** 送ったときの state の epoch（問題のリセットの世代番号）。再送にも同じ値を使う */
  epoch: number;
}

export type ViewName = "fatal" | "connecting" | "pending" | "name" | "ranking" | "results" | "submitted" | "answer";

function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** clientId はルームごとに localStorage に保存する（FR-7） */
export function loadClientId(roomId: string): string {
  const key = `hayaoshi:clientId:${roomId}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    const id = uuid();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return uuid();
  }
}

export class ParticipantSession {
  /** サーバーから受け取った最新の state */
  state: ParticipantState | null = null;
  /** 再接続しない切断時のメッセージ */
  fatal: string | null = null;
  /** 「修正」中 */
  editing = false;
  /** 送信中の回答 */
  pending: Pending | null = null;
  /** 画面に出すエラーメッセージ */
  notice: string | null = null;
  /** 送信に失敗した回答（入力欄に戻す） */
  draft: string | null = null;
  /**
   * 入力欄に打ちかけている、まだ送っていない回答（どの問題のものか）。受付中の問題の最終順位の発表で入力欄が
   * 消えても、発表を終えて同じ問題の回答の画面に戻ったら入力欄に戻す。問題が変わる・リセット・送信で捨てる
   */
  typing: { round: number; epoch: number; text: string } | null = null;
  /** 名前の変更の欄を開いているか・その欄のエラー */
  renameOpen = false;
  renameError: string | null = null;
  /** 接続状態の表示（null なら出さない） */
  status: string | null = null;
  /** 再接続後、最初の state で送信中の回答を再送する */
  private resendOnState = false;
  private send: Send = () => false;

  constructor(private readonly onChange: () => void) {}

  /** 接続を使う関数を渡す（useRoomConnection の send） */
  attach(send: Send): void {
    this.send = send;
  }

  // ------------------------------------------------------------------
  // 接続から
  // ------------------------------------------------------------------

  onOpen(clientId: string, send: Send): void {
    this.resendOnState = true;
    send({ type: "hello", role: "participant", clientId });
  }

  onMessage(msg: ParticipantServerMessage): void {
    if (msg.type === "state") this.onState(msg);
    else if (msg.type === "ack") this.onAck(msg);
    else if (msg.type === "error") this.onError(msg);
  }

  onStatus(text: string | null): void {
    this.status = text;
    this.onChange();
  }

  onFatal(text: string): void {
    this.fatal = text;
    this.status = null;
    this.onChange();
  }

  /** roomId が読めないとき */
  setFatal(text: string): void {
    this.fatal = text;
    this.onChange();
  }

  private onState(next: ParticipantState): void {
    // 問題のリセットは、第1問のままでも次の問題へ進んだときと同じに扱う（epoch が変わる）
    const roundChanged =
      !this.state || this.state.question.round !== next.question.round || this.state.epoch !== next.epoch;
    // 最終順位の発表を終えた（同じ問題に戻る）。発表中に断られた送信のお知らせは古くなるので消す
    // （断られた回答は下書きとして残り、回答の画面に戻ると入力欄に入る）
    const rankingEnded = Boolean(this.state?.ranking) && !next.ranking;
    this.state = next;
    if (roundChanged) {
      this.editing = false;
      this.notice = null;
      this.draft = null;
      this.typing = null;
    } else if (rankingEnded) {
      this.notice = null;
    }
    if (this.pending && (this.pending.round !== next.question.round || this.pending.epoch !== next.epoch)) {
      this.pending = null;
    }
    // 送信中の回答が受理済みなら（ack より先に state が届いた場合も）送信完了として扱う
    if (this.pending && next.myAnswer && next.myAnswer.submitId === this.pending.submitId) this.finishSubmit();
    if (!next.allowResubmit) this.editing = false;
    if (this.resendOnState) {
      this.resendOnState = false;
      // 送信中に切れた回答は同じ submitId で再送する（FR-24）
      const p = this.pending;
      if (p) this.send({ type: "submit", round: p.round, answer: p.answer, submitId: p.submitId, epoch: p.epoch });
    }
    this.onChange();
  }

  /** 送信完了: state と ack のどちらが先に届いても「送信しました」に戻す */
  private finishSubmit(): void {
    this.pending = null;
    this.editing = false;
    this.draft = null;
    this.notice = null;
  }

  private onAck(msg: AckMessage): void {
    // 冪等: 先に届いた state で完了済み（pending が null）なら何もしない。
    // 完了後に「修正」を押していても、遅れた ack で編集を閉じない
    if (msg.for === "submit" && this.pending && msg.submitId === this.pending.submitId) this.finishSubmit();
    if (msg.for === "rename") this.renameOpen = false;
    this.onChange();
  }

  private onError(msg: ErrorMessage): void {
    const text = msg.message || "エラーが発生しました";
    if (this.renameOpen && (msg.code === "name_taken" || msg.code === "invalid_name")) {
      this.renameError = text;
      this.onChange();
      return;
    }
    // リセット前の問題への回答を断られた: リセットの state で片づけ済みなので、お知らせも下書きも出さない。
    // 送信待ちがリセット前のものなら消す（今の epoch の送信待ちは、別の古い送信への応答なので残す）
    if (msg.code === "stale_epoch") {
      if (this.pending && this.state && this.pending.epoch !== this.state.epoch) this.pending = null;
      this.onChange();
      return;
    }
    // 送信中の回答へのエラー（理由を問わない）は送信中を解除し、入力欄に回答を戻す
    if (this.pending) {
      this.draft = this.pending.answer;
      this.pending = null;
    }
    if (msg.code === "already_submitted") this.editing = false;
    this.notice = text;
    this.onChange();
  }

  // ------------------------------------------------------------------
  // 画面から
  // ------------------------------------------------------------------

  join(name: string): void {
    this.notice = null;
    this.onChange();
    this.send({ type: "join", name });
  }

  submitAnswer(answer: string): void {
    if (!this.state) return;
    const p: Pending = { round: this.state.question.round, answer, submitId: uuid(), epoch: this.state.epoch };
    this.pending = p;
    // 送った回答は打ちかけではなくなる（断られたら下書きとして入力欄に戻す）
    this.typing = null;
    this.notice = null;
    this.send({ type: "submit", round: p.round, answer, submitId: p.submitId, epoch: p.epoch });
    this.onChange();
  }

  startEdit(): void {
    this.editing = true;
    this.notice = null;
    this.onChange();
  }

  cancelEdit(): void {
    this.editing = false;
    this.onChange();
  }

  openRename(): void {
    this.renameOpen = true;
    this.renameError = null;
    this.onChange();
  }

  closeRename(): void {
    this.renameOpen = false;
    this.onChange();
  }

  rename(name: string): void {
    this.renameError = null;
    this.onChange();
    this.send({ type: "rename", name });
  }

  /** 入力欄の文字が変わった（打ちかけの回答として覚えておく。画面は描き直さない） */
  rememberTyping(text: string): void {
    if (!this.state) return;
    this.typing = { round: this.state.question.round, epoch: this.state.epoch, text };
  }

  /**
   * 回答の画面を出したときの入力欄の中身。送信に失敗した回答（下書き）、同じ問題で打ちかけていた回答、
   * 修正前の回答（修正中）の順に使う
   */
  initialAnswer(): string {
    if (this.draft !== null) return this.draft;
    const t = this.typing;
    if (t && this.state && t.round === this.state.question.round && t.epoch === this.state.epoch) return t.text;
    return this.editing && this.state?.myAnswer ? this.state.myAnswer.answer : "";
  }

  /** 入力欄に戻らない画面に移るとき、送信に失敗した回答を捨てる。入力欄に戻したら消す */
  consumeDraft(): string | null {
    const d = this.draft;
    this.draft = null;
    return d;
  }

  /** いま表示する画面 */
  get view(): ViewName {
    if (this.fatal) return "fatal";
    if (!this.state) return "connecting";
    if (this.pending) return "pending";
    if (!this.state.me) return "name";
    // 主催者が最終順位を発表している間は、現在の問題が受付中でも順位を出す（受付中の問題の発表は回答がないときだけで、
    // 発表中の回答はサーバーが断る）。発表を終えると、受付中なら回答の画面、公開済みなら結果の画面に戻る。
    // 次の問題・問題のリセットでも発表は消える
    if (this.state.ranking) return "ranking";
    if (this.state.question.status === "published") return "results";
    if (this.state.myAnswer && !this.editing) return "submitted";
    return "answer";
  }
}
