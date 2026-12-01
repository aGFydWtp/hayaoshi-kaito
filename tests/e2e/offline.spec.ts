import { expect, type Page, test } from "@playwright/test";
import { adminPath, createRoom, expectNoPageErrors, join, submitAnswer, watchPage } from "./helpers";
import { HostClient, ParticipantClient } from "./host";
import { SocketProxy } from "./socket";

// 端末がオフラインになったとき（ブラウザの offline イベント）に、ハートビートの期限（最大 35 秒）を待たずに
// 「接続が切れました」を出し、オンラインに戻ったらすぐ再接続することを確かめる。
// オフラインは Playwright の context.setOffline で作る（WebSocket は中継しない。実際の接続が切れる）

const RECONNECTING = "接続が切れました。再接続しています…";
/** offline イベントから知らせが出るまでに許す時間 */
const BANNER_WITHIN_MS = 1_500;

const clients: Array<{ close(): void }> = [];

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  for (const c of clients.splice(0)) c.close();
  // オフラインの間に読み込めなかったリソース（フォントなど）のエラーは、このテストでは想定どおり
  const errors = (page as Page & { __errors?: string[] }).__errors;
  if (errors) {
    const rest = errors.filter((e) => !e.includes("net::ERR_INTERNET_DISCONNECTED"));
    errors.splice(0, errors.length, ...rest);
  }
  expectNoPageErrors(page);
});

const status = (page: Page) => page.locator("#status");

test("参加者: オフラインになったらすぐ知らせを出し、オンラインに戻ったら再接続して間の変化も反映する", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const room = await createRoom(request);
  const host = await HostClient.connect(baseURL ?? "", room.roomId, room.adminToken);
  clients.push(host);
  await join(page, room.roomId, "参加者A");
  await submitAnswer(page, "伊能忠敬");
  await expect(status(page)).toBeHidden();

  await context.setOffline(true);
  await expect(status(page)).toHaveText(RECONNECTING, { timeout: BANNER_WITHIN_MS });
  // オフラインの間に主催者が公開する
  await host.publish();
  // オフラインの間は知らせを出したまま（誤報として消さない）
  await page.waitForTimeout(4_000);
  await expect(status(page)).toHaveText(RECONNECTING);

  await context.setOffline(false);
  await expect(status(page)).toBeHidden({ timeout: 5_000 });
  await expect(page.locator(".answers li.mine .answer")).toHaveText("伊能忠敬");
});

test("主催者: オフラインになったらすぐ知らせを出して操作を止め、オンラインに戻ったら再接続して間の回答も反映する", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const room = await createRoom(request);
  const a = await ParticipantClient.join(baseURL ?? "", room.roomId, "参加者A");
  clients.push(a);
  await page.goto(adminPath(room.roomId, room.adminToken));
  const publish = page.getByRole("button", { name: "回答を公開" });
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  await expect(publish).toBeEnabled();

  await context.setOffline(true);
  await expect(status(page)).toHaveText(RECONNECTING, { timeout: BANNER_WITHIN_MS });
  await expect(publish).toBeDisabled();
  await expect(page.getByLabel("表示する問題")).toBeDisabled();
  // オフラインの間に参加者が回答する
  await a.submit("伊能忠敬");

  await context.setOffline(false);
  await expect(status(page)).toBeHidden({ timeout: 5_000 });
  await expect(page.locator(".count")).toHaveText("回答数: 1");
  await expect(publish).toBeEnabled();
});

test("参加者: offline イベントが来ても接続が生きていれば、知らせを消して接続し直さない", async ({ page, request }) => {
  const room = await createRoom(request);
  const proxy = await SocketProxy.attach(page);
  await join(page, room.roomId, "参加者A");
  await expect(status(page)).toBeHidden();

  // 確かめの ping への pong を止めておき、知らせが出ていることを確かめてから渡す
  proxy.holdDown = (data) => data === "pong";
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(status(page)).toHaveText(RECONNECTING, { timeout: BANNER_WITHIN_MS });
  await expect.poll(() => proxy.held.length).toBeGreaterThan(0);
  proxy.release();
  // pong が届いたので誤報として知らせを消し、同じ接続を使い続ける
  await expect(status(page)).toBeHidden();
  await page.waitForTimeout(4_000);
  expect(proxy.connections).toBe(1);
  await expect(status(page)).toBeHidden();
  // そのまま回答を送れる
  await submitAnswer(page, "伊能忠敬");
});

test("主催者: offline イベントが来ても接続が生きていれば、知らせを消して操作を戻し、接続し直さない", async ({
  page,
  request,
}) => {
  const room = await createRoom(request);
  const proxy = await SocketProxy.attach(page);
  await page.goto(adminPath(room.roomId, room.adminToken));
  const publish = page.getByRole("button", { name: "回答を公開" });
  await expect(publish).toBeEnabled();

  proxy.holdDown = (data) => data === "pong";
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(status(page)).toHaveText(RECONNECTING, { timeout: BANNER_WITHIN_MS });
  await expect(publish).toBeDisabled();
  await expect(page.getByLabel("表示する問題")).toBeDisabled();
  await expect.poll(() => proxy.held.length).toBeGreaterThan(0);
  proxy.release();
  await expect(status(page)).toBeHidden();
  await expect(publish).toBeEnabled();
  await expect(page.getByLabel("表示する問題")).toBeEnabled();
  await page.waitForTimeout(4_000);
  expect(proxy.connections).toBe(1);
  await expect(publish).toBeEnabled();
});

test("参加者: offline イベントのあと確かめの ping に 3 秒応答がなければ、切れたとみなして接続し直す", async ({
  page,
  request,
}) => {
  const room = await createRoom(request);
  const proxy = await SocketProxy.attach(page);
  await join(page, room.roomId, "参加者A");
  await expect(status(page)).toBeHidden();

  const pongs = () => proxy.raw("down").filter((f) => f === "pong").length;
  const before = pongs();
  proxy.dropDown = (data) => data === "pong";
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(status(page)).toHaveText(RECONNECTING, { timeout: BANNER_WITHIN_MS });
  // 確かめの ping への pong を捨てたあと、3 秒で見限って再接続する（ハートビートの 10 秒は待たない）
  await expect.poll(pongs).toBe(before + 1);
  proxy.dropDown = null;
  await expect.poll(() => proxy.connections, { timeout: 6_000 }).toBe(2);
  await expect(status(page)).toBeHidden();
  await expect(page.locator("#me-name")).toHaveText("参加者A");
});
