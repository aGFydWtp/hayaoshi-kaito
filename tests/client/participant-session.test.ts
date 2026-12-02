import { describe, expect, it } from "vitest";
import { ParticipantSession } from "../../client/participant/session";
import type { ClientMessage, ParticipantState } from "../../src/shared/protocol";

// 参加者画面の状態（client/participant/session.ts）の、問題のリセットまわりの単体テスト。
// 画面（DOM）を使わない部分なので、Workers のランタイムでそのまま動かす

function state(over: Partial<ParticipantState> = {}): ParticipantState {
  return {
    type: "state",
    roomId: "room",
    epoch: 0,
    allowResubmit: false,
    me: { pid: 1, name: "Alice" },
    question: { round: 1, status: "open" },
    myAnswer: null,
    image: null,
    ...over,
  };
}

function setup() {
  const sent: ClientMessage[] = [];
  const s = new ParticipantSession(() => {});
  const send = (m: ClientMessage) => {
    sent.push(m);
    return true;
  };
  s.attach(send);
  return { s, sent, send };
}

describe("参加者の状態: 問題のリセット", () => {
  it("送信には今の epoch を付ける", () => {
    const { s, sent } = setup();
    s.onMessage(state({ epoch: 3 }));
    s.submitAnswer("伊能忠敬");
    expect(sent.at(-1)).toMatchObject({ type: "submit", round: 1, answer: "伊能忠敬", epoch: 3 });
  });

  it("第1問のままリセットされたら、送信待ち・下書き・編集中・お知らせを片づけ、空の回答欄に戻る", () => {
    const { s } = setup();
    s.onMessage(state());
    s.submitAnswer("送信待ちの回答");
    expect(s.view).toBe("pending");

    s.onMessage(state({ epoch: 1 }));
    expect(s.pending).toBeNull();
    expect(s.draft).toBeNull();
    expect(s.notice).toBeNull();
    expect(s.view).toBe("answer");
  });

  it("送信に失敗して入力欄に戻した下書きとお知らせも、リセットで消す", () => {
    const { s } = setup();
    s.onMessage(state({ allowResubmit: true, myAnswer: { answer: "前の回答", submitId: "x" } }));
    s.startEdit();
    s.submitAnswer("直した回答");
    s.onMessage({ type: "error", code: "invalid_answer", message: "回答は 1〜200 文字で入力してください" });
    expect(s.draft).toBe("直した回答");
    expect(s.notice).not.toBeNull();
    expect(s.editing).toBe(true);

    s.onMessage(state({ epoch: 1, allowResubmit: true }));
    expect(s.draft).toBeNull();
    expect(s.notice).toBeNull();
    expect(s.editing).toBe(false);
    expect(s.view).toBe("answer");
  });

  it("epoch が同じで問題も同じ state では、下書き・送信待ちを消さない", () => {
    const { s } = setup();
    s.onMessage(state());
    s.submitAnswer("送信待ち");
    s.onMessage(state({ allowResubmit: true }));
    expect(s.pending).toMatchObject({ answer: "送信待ち", epoch: 0 });
  });

  it("再接続後の再送は、送ったときの epoch を使う", () => {
    const { s, sent, send } = setup();
    s.onMessage(state({ epoch: 2 }));
    s.submitAnswer("切れる前の回答");
    const first = sent.at(-1) as { submitId: string };
    s.onOpen("client", send);
    expect(sent.at(-1)).toMatchObject({ type: "hello" });
    s.onMessage(state({ epoch: 2 }));
    expect(sent.at(-1)).toEqual({
      type: "submit",
      round: 1,
      answer: "切れる前の回答",
      submitId: first.submitId,
      epoch: 2,
    });
  });

  it("切れている間にリセットされていたら、再送しない", () => {
    const { s, sent, send } = setup();
    s.onMessage(state());
    s.submitAnswer("切れる前の回答");
    s.onOpen("client", send);
    const count = sent.length;
    s.onMessage(state({ epoch: 1 }));
    expect(sent.length).toBe(count);
    expect(s.pending).toBeNull();
    expect(s.view).toBe("answer");
  });

  it("stale_epoch を受けても、送信待ちが今の epoch のものなら消さない", () => {
    const { s } = setup();
    s.onMessage(state({ epoch: 1 }));
    s.submitAnswer("今の epoch の回答");
    // 前に送った別の送信への応答が遅れて届いた
    s.onMessage({ type: "error", code: "stale_epoch", message: "問題がリセットされました" });
    expect(s.pending).toMatchObject({ answer: "今の epoch の回答", epoch: 1 });
    expect(s.notice).toBeNull();
    expect(s.view).toBe("pending");
  });

  it("古い epoch の送信を断られても（stale_epoch）、お知らせも下書きも出さない", () => {
    const { s } = setup();
    s.onMessage(state());
    s.submitAnswer("リセットと行き違った回答");
    s.onMessage(state({ epoch: 1 }));
    s.onMessage({ type: "error", code: "stale_epoch", message: "問題がリセットされました" });
    expect(s.notice).toBeNull();
    expect(s.draft).toBeNull();
    expect(s.pending).toBeNull();
    expect(s.view).toBe("answer");
  });

  it("最終順位は、発表中なら受付中の問題でも出し、発表が終わると回答・結果の画面に戻る", () => {
    const { s } = setup();
    const ranking = { rounds: [1], rows: [{ rank: 1, tied: false, name: "Alice", mine: true }] };
    s.onMessage(state({ question: { round: 1, status: "published" }, ranking }));
    expect(s.view).toBe("ranking");
    s.onMessage(state({ question: { round: 1, status: "published" } }));
    expect(s.view).toBe("results");
    s.onMessage(state({ question: { round: 2, status: "open" }, ranking }));
    expect(s.view).toBe("ranking");
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    expect(s.view).toBe("answer");
  });

  it("発表と行き違った送信が not_accepting で断られたら、送信待ちを解き、発表を終えたら回答を入力欄に戻す", () => {
    const { s } = setup();
    const ranking = { rounds: [1], rows: [{ rank: 1, tied: false, name: "Alice", mine: true }] };
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    s.submitAnswer("行き違った回答");
    // 発表の state が先に届く（送信待ちの表示のまま）
    s.onMessage(state({ question: { round: 2, status: "open" }, ranking }));
    expect(s.view).toBe("pending");
    s.onMessage({ type: "error", code: "not_accepting", message: "順位の発表中は回答を受け付けていません" });
    expect(s.pending).toBeNull();
    expect(s.view).toBe("ranking");
    expect(s.draft).toBe("行き違った回答");

    // 発表を終えると回答の画面に戻る。発表中のお知らせは古くなるので消し、回答は入力欄に戻す
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    expect(s.view).toBe("answer");
    expect(s.notice).toBeNull();
    expect(s.draft).toBe("行き違った回答");
  });

  it("入力欄に打ちかけた回答は、受付中の問題の発表を終えて同じ問題に戻ると入力欄に戻る", () => {
    const { s } = setup();
    const ranking = { rounds: [1], rows: [{ rank: 1, tied: false, name: "Alice", mine: true }] };
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    expect(s.initialAnswer()).toBe("");
    s.rememberTyping("打ちかけ");
    s.onMessage(state({ question: { round: 2, status: "open" }, ranking }));
    expect(s.view).toBe("ranking");
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    expect(s.view).toBe("answer");
    expect(s.initialAnswer()).toBe("打ちかけ");
  });

  it("打ちかけた回答は、問題が変わる・リセットされる・送信すると捨てる", () => {
    const { s } = setup();
    s.onMessage(state({ question: { round: 2, status: "open" } }));
    s.rememberTyping("第2問の打ちかけ");
    s.onMessage(state({ question: { round: 3, status: "open" } }));
    expect(s.initialAnswer()).toBe("");

    s.rememberTyping("第3問の打ちかけ");
    s.onMessage(state({ epoch: 1, question: { round: 3, status: "open" } }));
    expect(s.initialAnswer()).toBe("");

    s.rememberTyping("送る回答");
    s.submitAnswer("送る回答");
    s.onMessage({ type: "ack", for: "submit", submitId: s.pending?.submitId ?? "", myAnswer: null });
    expect(s.initialAnswer()).toBe("");
  });

  it("送信に失敗した回答（下書き）は、打ちかけた回答より優先して入力欄に戻す", () => {
    const { s } = setup();
    s.onMessage(state());
    s.rememberTyping("送る回答");
    s.submitAnswer("送る回答");
    s.onMessage({ type: "error", code: "invalid_answer", message: "回答は 1〜200 文字で入力してください" });
    expect(s.initialAnswer()).toBe("送る回答");
  });
});
