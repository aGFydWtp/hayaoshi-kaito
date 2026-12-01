import type { Page, WebSocketRoute } from "@playwright/test";

/** WebSocket の 1 フレーム。up: 画面 → サーバー、down: サーバー → 画面 */
export interface Frame {
  dir: "up" | "down";
  /** 何本目の接続か（1 から） */
  conn: number;
  data: string;
}

type Json = { type?: string; [key: string]: unknown };

function text(message: string | Buffer): string {
  return typeof message === "string" ? message : message.toString("utf8");
}

/**
 * 画面とサーバーの間の WebSocket を Playwright で中継し、フレームの記録・保留・破棄・切断をできるようにする。
 * page.goto の前に attach する
 */
export class SocketProxy {
  readonly frames: Frame[] = [];
  connections = 0;
  /** true を返した下りのフレームは画面に渡さず held にためる */
  holdDown: ((data: string) => boolean) | null = null;
  /** true を返した下りのフレームは捨てる */
  dropDown: ((data: string) => boolean) | null = null;
  /** true を返した上りのフレームはサーバーに送らない */
  dropUp: ((data: string) => boolean) | null = null;
  /** true を返した上りのフレームはサーバーに送らず heldUp にためる */
  holdUp: ((data: string) => boolean) | null = null;
  readonly held: string[] = [];
  readonly heldUp: string[] = [];
  private current: { page: WebSocketRoute; server: WebSocketRoute } | null = null;

  static async attach(page: Page): Promise<SocketProxy> {
    const proxy = new SocketProxy();
    await page.routeWebSocket(/\/api\/rooms\/[^/]+\/ws$/, (ws) => proxy.onConnect(ws));
    return proxy;
  }

  private onConnect(ws: WebSocketRoute): void {
    const conn = ++this.connections;
    const server = ws.connectToServer();
    this.current = { page: ws, server };
    // 片方が閉じたらもう片方も閉じる。閉じたあとのフレームは送らない
    let pageClosed = false;
    let serverClosed = false;
    ws.onClose((code, reason) => {
      pageClosed = true;
      if (!serverClosed) server.close({ code: code === 1005 || code === undefined ? 1000 : code, reason });
    });
    server.onClose((code, reason) => {
      serverClosed = true;
      if (!pageClosed) ws.close({ code, reason });
    });
    ws.onMessage((m) => {
      const data = text(m);
      this.frames.push({ dir: "up", conn, data });
      if (serverClosed || this.dropUp?.(data)) return;
      if (this.holdUp?.(data)) {
        this.heldUp.push(data);
        return;
      }
      server.send(data);
    });
    server.onMessage((m) => {
      const data = text(m);
      this.frames.push({ dir: "down", conn, data });
      if (pageClosed || this.dropDown?.(data)) return;
      if (this.holdDown?.(data)) {
        this.held.push(data);
        return;
      }
      ws.send(data);
    });
  }

  /** 保留したフレームを画面に渡す（order で並べ替えられる） */
  release(order?: (held: string[]) => string[]): void {
    const frames = order ? order([...this.held]) : [...this.held];
    this.held.length = 0;
    this.holdDown = null;
    for (const f of frames) this.current?.page.send(f);
  }

  /** 保留した上りのフレームをサーバーに送る */
  releaseUp(): void {
    const frames = [...this.heldUp];
    this.heldUp.length = 0;
    this.holdUp = null;
    for (const f of frames) this.current?.server.send(f);
  }

  /** 接続を切る（サーバーの再起動・ネットワーク断にあたる）。画面には 1001 の切断が届き、サーバー側も閉じる */
  drop(): void {
    this.closePage(1001, "going_away");
  }

  /** 画面側に code の切断を届ける（サーバーには通常の切断を送る） */
  closePage(code: number, reason = "test"): void {
    this.current?.page.close({ code, reason });
  }

  /** 画面が送った JSON のうち type が一致するもの */
  sent(type: string): Json[] {
    return this.json("up").filter((m) => m.type === type);
  }

  /** サーバーが送った JSON のうち type が一致するもの */
  received(type: string): Json[] {
    return this.json("down").filter((m) => m.type === type);
  }

  /** JSON でないフレーム（ハートビート） */
  raw(dir: "up" | "down"): string[] {
    return this.frames.filter((f) => f.dir === dir && !f.data.startsWith("{")).map((f) => f.data);
  }

  private json(dir: "up" | "down"): Json[] {
    return this.frames.filter((f) => f.dir === dir && f.data.startsWith("{")).map((f) => JSON.parse(f.data) as Json);
  }
}

/** JSON のフレームの type（JSON でなければ null） */
export function frameType(data: string): string | null {
  if (!data.startsWith("{")) return null;
  return (JSON.parse(data) as Json).type ?? null;
}
