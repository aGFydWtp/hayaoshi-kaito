// 参加者画面のテストで、主催者の操作を画面を通さずに行う WebSocket のクライアント（Node の WebSocket）。
// Origin を送らないので Worker の Origin 検査は通る（ブラウザ以外のクライアントと同じ扱い）

type Msg = { type: string; [key: string]: unknown };

export class HostClient {
  private readonly messages: Msg[] = [];
  private waiters: Array<() => void> = [];

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string" || !ev.data.startsWith("{")) return;
      this.messages.push(JSON.parse(ev.data) as Msg);
      for (const w of this.waiters.splice(0)) w();
    });
  }

  static async connect(baseURL: string, roomId: string, adminToken: string): Promise<HostClient> {
    const url = `${baseURL.replace(/^http/, "ws")}/api/rooms/${roomId}/ws`;
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("host websocket failed")), { once: true });
    });
    const host = new HostClient(ws);
    host.send({ type: "hello", role: "admin", adminToken });
    await host.nextState();
    return host;
  }

  /** 最新の state */
  get state(): Msg {
    const s = [...this.messages].reverse().find((m) => m.type === "state");
    if (!s) throw new Error("no state yet");
    return s;
  }

  send(data: Msg): void {
    this.ws.send(JSON.stringify(data));
  }

  /** これから届く state を待つ */
  async nextState(pred: (s: Msg) => boolean = () => true, timeoutMs = 5000): Promise<Msg> {
    const from = this.messages.length;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.slice(from).find((m) => m.type === "state" && pred(m));
      if (found) return found;
      const error = this.messages.slice(from).find((m) => m.type === "error");
      if (error) throw new Error(`host error: ${JSON.stringify(error)}`);
      if (Date.now() > deadline) throw new Error("timeout waiting for host state");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  async setAllowResubmit(allow: boolean): Promise<void> {
    this.send({ type: "set_settings", allowResubmit: allow });
    await this.nextState((s) => s.allowResubmit === allow);
  }

  async publish(): Promise<void> {
    const round = this.state.currentRound as number;
    this.send({ type: "publish", round });
    await this.nextState((s) =>
      (s.rounds as Array<{ round: number; status: string }>).some((r) => r.round === round && r.status === "published"),
    );
  }

  /** 現在の問題の回答数が n になるまで待つ */
  async waitAnswers(n: number): Promise<Msg> {
    const has = (s: Msg) => (s.answers as unknown[]).length === n && s.viewRound === s.currentRound;
    if (has(this.state)) return this.state;
    return this.nextState(has);
  }

  close(): void {
    try {
      this.ws.close(1000, "done");
    } catch {
      // 既に閉じている
    }
  }
}

/** 主催者画面のテストで、参加者の参加・送信を画面を通さずに行う WebSocket のクライアント */
export class ParticipantClient {
  private readonly messages: Msg[] = [];
  private waiters: Array<() => void> = [];

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string" || !ev.data.startsWith("{")) return;
      this.messages.push(JSON.parse(ev.data) as Msg);
      for (const w of this.waiters.splice(0)) w();
    });
  }

  /** 接続して名前を登録する */
  static async join(baseURL: string, roomId: string, name: string): Promise<ParticipantClient> {
    const ws = new WebSocket(`${baseURL.replace(/^http/, "ws")}/api/rooms/${roomId}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("participant websocket failed")), { once: true });
    });
    const p = new ParticipantClient(ws);
    p.send({ type: "hello", role: "participant", clientId: `e2e-${crypto.randomUUID()}` });
    await p.waitFor((m) => m.type === "state");
    p.send({ type: "join", name });
    await p.waitFor((m) => m.type === "ack" && m.for === "join");
    return p;
  }

  private get state(): Msg {
    const s = [...this.messages].reverse().find((m) => m.type === "state");
    if (!s) throw new Error("no state yet");
    return s;
  }

  send(data: Msg): void {
    this.ws.send(JSON.stringify(data));
  }

  private async waitFor(pred: (m: Msg) => boolean, timeoutMs = 5000): Promise<Msg> {
    const from = this.messages.length;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.slice(from).find(pred);
      if (found) return found;
      const error = this.messages.slice(from).find((m) => m.type === "error");
      if (error) throw new Error(`participant error: ${JSON.stringify(error)}`);
      if (Date.now() > deadline) throw new Error("timeout waiting for participant message");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  }

  /** 現在の問題に回答を送り、ack まで待つ */
  async submit(answer: string): Promise<void> {
    const round = (this.state.question as { round: number }).round;
    const epoch = (this.state.epoch as number | undefined) ?? 0;
    const submitId = crypto.randomUUID();
    this.send({ type: "submit", round, answer, submitId, epoch });
    await this.waitFor((m) => m.type === "ack" && m.submitId === submitId);
  }

  close(): void {
    try {
      this.ws.close(1000, "done");
    } catch {
      // 既に閉じている
    }
  }
}
