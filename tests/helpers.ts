import { env, exports } from "cloudflare:workers";

// テスト用の WebSocket クライアントとルーム作成ヘルパー

export type ServerMessage = { type: string; [key: string]: unknown };

export async function createRoom(): Promise<{ roomId: string; adminToken: string }> {
  const res = await exports.default.fetch("http://example.com/api/rooms", { method: "POST" });
  if (res.status !== 201) throw new Error(`room creation failed: ${res.status}`);
  return (await res.json()) as { roomId: string; adminToken: string };
}

export class TestClient {
  private queue: ServerMessage[] = [];
  private waiters: Array<() => void> = [];
  closeInfo: { code: number; reason: string } | null = null;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      const data = ev.data as string;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(data) as ServerMessage;
      } catch {
        // ハートビートの "pong" など JSON でないフレームは type: "__raw__" で積む
        msg = { type: "__raw__", data };
      }
      this.queue.push(msg);
      this.wake();
    });
    ws.addEventListener("close", (ev) => {
      this.closeInfo = { code: ev.code, reason: ev.reason };
      this.wake();
    });
  }

  /** DO に直接 WebSocket 接続する */
  static async connect(roomId: string): Promise<TestClient> {
    const stub = env.ROOM.getByName(roomId);
    const res = await stub.fetch(`http://example.com/api/rooms/${roomId}/ws`, {
      headers: { Upgrade: "websocket" },
    });
    return TestClient.fromResponse(res);
  }

  static fromResponse(res: Response): TestClient {
    const ws = res.webSocket;
    if (!ws) throw new Error(`expected websocket, got status ${res.status}`);
    ws.accept();
    return new TestClient(ws);
  }

  /** 参加者として接続し、hello → state まで済ませる */
  static async participant(roomId: string, clientId: string): Promise<TestClient> {
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "participant", clientId });
    await c.expect("state");
    return c;
  }

  /** 参加者として接続し、名前を登録する */
  static async joined(roomId: string, clientId: string, name: string): Promise<TestClient> {
    const c = await TestClient.participant(roomId, clientId);
    c.send({ type: "join", name });
    await c.expect("state");
    await c.expect("ack");
    return c;
  }

  static async admin(roomId: string, adminToken: string): Promise<TestClient> {
    const c = await TestClient.connect(roomId);
    c.send({ type: "hello", role: "admin", adminToken });
    await c.expect("state");
    return c;
  }

  send(data: unknown): void {
    this.ws.send(JSON.stringify(data));
  }

  /** JSON 化せずにそのまま送る（ハートビート用） */
  sendRaw(text: string): void {
    this.ws.send(text);
  }

  private wake(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  private async waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!cond()) {
      if (Date.now() > deadline) throw new Error("timeout waiting for websocket event");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  /** 次のメッセージ（到着順）を取り出す。type を指定すると一致を検証する */
  async next(): Promise<ServerMessage> {
    await this.waitFor(() => this.queue.length > 0 || this.closeInfo !== null);
    const msg = this.queue.shift();
    if (!msg) throw new Error(`socket closed: ${JSON.stringify(this.closeInfo)}`);
    return msg;
  }

  async expect(type: string): Promise<ServerMessage> {
    const msg = await this.next();
    if (msg.type !== type) {
      throw new Error(`expected ${type}, got ${JSON.stringify(msg)}`);
    }
    return msg;
  }

  async expectError(code: string): Promise<ServerMessage> {
    const msg = await this.expect("error");
    if (msg.code !== code) throw new Error(`expected error ${code}, got ${JSON.stringify(msg)}`);
    return msg;
  }

  /**
   * 同期点: 未知の type を送り、それに対する bad_request が届くまでに受け取った
   * メッセージを返す。DO は 1 接続のメッセージを順に処理するため、これより前に
   * 発生した配信はすべてこの時点までに届いている。
   */
  async sync(): Promise<ServerMessage[]> {
    this.send({ type: "__sync__" });
    const received: ServerMessage[] = [];
    for (;;) {
      const msg = await this.next();
      if (msg.type === "error" && msg.code === "bad_request") return received;
      received.push(msg);
    }
  }

  async waitClose(): Promise<{ code: number; reason: string }> {
    await this.waitFor(() => this.closeInfo !== null);
    // biome-ignore lint/style/noNonNullAssertion: 直前の waitFor で null でないことを確かめている
    return this.closeInfo!;
  }

  close(): void {
    try {
      this.ws.close(1000, "done");
    } catch {
      // 既に閉じている
    }
  }
}
