import { expect, type Page, test } from "@playwright/test";
import { createRoom, expectNoPageErrors, join, newDevice, participantPath, submitAnswer, watchPage } from "./helpers";
import { HostClient } from "./host";
import { frameType, SocketProxy } from "./socket";

// 参加者画面の、移行で壊れやすい振る舞いを固定する（接続の管理・入力中の更新・送信の順序・名前の変更など）。
// WebSocket は Playwright で中継し（tests/e2e/socket.ts）、主催者の操作は Node の WebSocket で行う（tests/e2e/host.ts）

const RECONNECTING = "接続が切れました。再接続しています…";

let host: HostClient | null = null;

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  host?.close();
  host = null;
  expectNoPageErrors(page);
});

async function setup(page: Page, request: Parameters<typeof createRoom>[0], baseURL: string | undefined) {
  const room = await createRoom(request);
  host = await HostClient.connect(baseURL ?? "", room.roomId, room.adminToken);
  const proxy = await SocketProxy.attach(page);
  return { ...room, host, proxy };
}

const status = (page: Page) => page.locator("#status");
const answerInput = (page: Page) => page.getByLabel("回答", { exact: true });

test("接続が切れたら知らせを出して自動で再接続し、切れている間の変化も反映する", async ({ page, request, baseURL }) => {
  const { roomId, host, proxy } = await setup(page, request, baseURL);
  // 再接続の待ち時間を止めておき、知らせが出ている間に主催者が操作できるようにする
  await page.clock.install();
  await join(page, roomId, "参加者A", () => page.clock.runFor(100));
  await expect(status(page)).toBeHidden();
  await submitAnswer(page, "伊能忠敬");

  proxy.drop();
  await expect(status(page)).toHaveText(RECONNECTING);
  await expect(status(page)).toHaveAttribute("role", "status");
  expect(proxy.connections).toBe(1);
  // 切れている間に主催者が公開する
  await host.publish();
  // 自動で再接続し、知らせを消して、最新の状態（公開後の結果）を表示する
  await page.clock.runFor(1_000);
  await expect.poll(() => proxy.connections).toBe(2);
  await expect(status(page)).toBeHidden();
  await expect(page.locator(".answers li.mine .answer")).toHaveText("伊能忠敬");
  await expect(page.locator("#me-name")).toHaveText("参加者A");
});

test("再接続のときは hello で同じ clientId を送り、名前の登録をやり直さない", async ({ page, request, baseURL }) => {
  const { roomId, proxy } = await setup(page, request, baseURL);
  await join(page, roomId, "参加者A");
  proxy.drop();
  await expect(page.locator("#me-name")).toHaveText("参加者A");
  await expect.poll(() => proxy.connections, { timeout: 10_000 }).toBe(2);
  await expect(status(page)).toBeHidden({ timeout: 10_000 });
  const hellos = proxy.sent("hello");
  expect(hellos).toHaveLength(2);
  expect(hellos[0]?.role).toBe("participant");
  expect(hellos[1]?.clientId).toBe(hellos[0]?.clientId);
  expect(proxy.sent("join")).toHaveLength(1);
  await expect(answerInput(page)).toBeVisible();
});

test("送信が届かないまま切れたら、つながり直したあと同じ submitId で送り直し、回答は 1 件だけになる", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId, host, proxy } = await setup(page, request, baseURL);
  await join(page, roomId, "参加者A");

  // 最初の送信をサーバーに届けないまま切る
  proxy.dropUp = (data) => frameType(data) === "submit";
  await answerInput(page).fill("送信中に切れた回答");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".sending")).toHaveText("送信中…");
  await expect.poll(() => proxy.sent("submit").length).toBe(1);
  proxy.dropUp = null;
  proxy.drop();

  await expect(page.locator(".done")).toHaveText("送信しました", { timeout: 10_000 });
  await expect(page.locator(".my-answer")).toHaveText("送信中に切れた回答");
  const submits = proxy.sent("submit");
  expect(submits).toHaveLength(2);
  expect(submits[1]?.submitId).toBe(submits[0]?.submitId);
  // 送り直しの ack は 1 回だけ
  expect(proxy.received("ack").filter((m) => m.for === "submit")).toHaveLength(1);
  const s = await host.waitAnswers(1);
  expect((s.answers as Array<{ answer: string }>).map((a) => a.answer)).toEqual(["送信中に切れた回答"]);
  await expect(page.locator(".notice")).toBeHidden();
});

test("送信は届いたが応答の前に切れたら、つながり直したときの state で送信済みにし、送り直さない", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId, host, proxy } = await setup(page, request, baseURL);
  await join(page, roomId, "参加者A");

  // 送信の応答（state・ack）を画面に渡さないまま切る
  proxy.holdDown = () => true;
  await answerInput(page).fill("応答の前に切れた回答");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".sending")).toHaveText("送信中…");
  await host.waitAnswers(1);
  proxy.held.length = 0;
  proxy.holdDown = null;
  proxy.drop();

  await expect(page.locator(".done")).toHaveText("送信しました", { timeout: 10_000 });
  await expect(page.locator(".my-answer")).toHaveText("応答の前に切れた回答");
  expect(proxy.sent("submit")).toHaveLength(1);
  const s = await host.waitAnswers(1);
  expect((s.answers as Array<{ answer: string }>).map((a) => a.answer)).toEqual(["応答の前に切れた回答"]);
  await expect(page.locator(".notice")).toBeHidden();
});

for (const order of ["ack が先", "state が先"] as const) {
  test(`送信の応答は ${order}に届いても「送信しました」になる`, async ({ page, request, baseURL }) => {
    const { roomId, proxy } = await setup(page, request, baseURL);
    await join(page, roomId, "参加者A");

    proxy.holdDown = (data) => frameType(data) === "state" || frameType(data) === "ack";
    await answerInput(page).fill("順番の確認");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await expect.poll(() => proxy.held.map(frameType).sort()).toEqual(["ack", "state"]);
    await expect(page.locator(".sending")).toHaveText("送信中…");
    proxy.release((held) =>
      [...held].sort((a, b) => {
        const first = order === "ack が先" ? "ack" : "state";
        return (frameType(a) === first ? 0 : 1) - (frameType(b) === first ? 0 : 1);
      }),
    );
    await expect(page.locator(".done")).toHaveText("送信しました");
    await expect(page.locator(".my-answer")).toHaveText("順番の確認");
    await expect(page.locator(".notice")).toBeHidden();
    expect(proxy.sent("submit")).toHaveLength(1);
  });
}

test("入力中に state が届いても、入力した文字とフォーカスを保つ", async ({ page, request, baseURL, browser }) => {
  const { roomId, host } = await setup(page, request, baseURL);
  await page.goto(participantPath(roomId));

  // 名前の欄
  const name = page.getByLabel("名前", { exact: true });
  await expect(name).toBeFocused();
  await name.pressSequentially("参加者");
  await host.setAllowResubmit(true);
  await host.setAllowResubmit(false);
  await expect(name).toHaveValue("参加者");
  await expect(name).toBeFocused();
  await name.pressSequentially("A");
  await page.getByRole("button", { name: "参加", exact: true }).click();
  await expect(page.locator("#me-name")).toHaveText("参加者A");

  // 回答の欄（複数行・カーソル位置も保つ）
  const answer = answerInput(page);
  await expect(answer).toBeFocused();
  await answer.pressSequentially("一行目");
  await answer.press("Enter");
  await answer.pressSequentially("二行");
  await host.setAllowResubmit(true);
  // ほかの参加者の参加・送信（主催者向けの更新）も届く
  const other = await newDevice(browser, test.info());
  try {
    await join(other.page, roomId, "参加者B");
    await submitAnswer(other.page, "Bの回答");
  } finally {
    await other.context.close();
  }
  await host.setAllowResubmit(false);
  await expect(answer).toHaveValue("一行目\n二行");
  await expect(answer).toBeFocused();
  await answer.pressSequentially("目");
  await expect(answer).toHaveValue("一行目\n二行目");
  await expect(page.locator(".counter-remain")).toHaveText("");
});

test("名前を変更できる。使われている名前・上限超えは理由を出し、やめるで閉じる", async ({
  page,
  request,
  baseURL,
  browser,
}) => {
  const { roomId } = await setup(page, request, baseURL);
  const other = await newDevice(browser, test.info());
  try {
    await join(other.page, roomId, "参加者B");
    await join(page, roomId, "参加者A");

    const open = page.getByRole("button", { name: "名前を変更" });
    const form = page.locator("#rename-form");
    const input = page.getByLabel("新しい名前");
    const submit = form.getByRole("button", { name: "変更" });
    await expect(form).toBeHidden();

    // やめる
    await open.click();
    await expect(form).toBeVisible();
    await expect(input).toHaveValue("参加者A");
    await expect(input).toBeFocused();
    await form.getByRole("button", { name: "やめる" }).click();
    await expect(form).toBeHidden();

    // 上限超え
    await open.click();
    await input.fill("あ".repeat(21));
    await expect(submit).toBeDisabled();
    await expect(page.locator("#rename-limit")).toHaveText("名前は 20 文字以内にしてください");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAttribute("aria-describedby", "rename-limit");

    // 使われている名前
    await input.fill("参加者B");
    await expect(submit).toBeEnabled();
    await expect(page.locator("#rename-limit")).toBeHidden();
    await submit.click();
    await expect(page.locator("#rename-error")).toHaveText("その名前は使われています。別の名前を入力してください");
    await expect(page.locator("#rename-error")).toHaveAttribute("role", "alert");
    await expect(form).toBeVisible();

    // 変更できる
    await input.fill("参加者C");
    await submit.click();
    await expect(form).toBeHidden();
    await expect(page.locator("#me-name")).toHaveText("参加者C");
    // もう一度開くと前のエラーは消えている
    await open.click();
    await expect(page.locator("#rename-error")).toBeHidden();
    await expect(input).toHaveValue("参加者C");
  } finally {
    await other.context.close();
  }
});

test("送り直しの許可・不許可の切り替えで、修正のボタンと編集中の画面が変わる", async ({ page, request, baseURL }) => {
  const { roomId, host } = await setup(page, request, baseURL);
  await join(page, roomId, "参加者A");
  await submitAnswer(page, "最初の回答");
  const edit = page.getByRole("button", { name: "修正" });
  // 新しいルームは許可で始まる。不許可にするとボタンが消える
  await expect(edit).toBeVisible();
  await host.setAllowResubmit(false);
  await expect(edit).toHaveCount(0);

  await host.setAllowResubmit(true);
  await expect(edit).toBeVisible();
  await expect(page.locator(".hint")).toHaveText("送り直すと到着順は最後になります");

  // 修正を開き、送り直さずに戻る
  await edit.click();
  await expect(answerInput(page)).toHaveValue("最初の回答");
  await expect(answerInput(page)).toBeFocused();
  await page.getByRole("button", { name: "送り直さずに戻る" }).click();
  await expect(page.locator(".my-answer")).toHaveText("最初の回答");

  // 編集中に不許可になると、編集をやめて送信済みの画面に戻る
  await edit.click();
  await answerInput(page).fill("途中まで直した");
  await host.setAllowResubmit(false);
  await expect(answerInput(page)).toHaveCount(0);
  await expect(page.locator(".done")).toHaveText("送信しました");
  await expect(page.locator(".my-answer")).toHaveText("最初の回答");
  await expect(edit).toHaveCount(0);
});

/**
 * vite dev（E2E_SERVER=dev）では、接続を受け付けた直後に閉じた WebSocket の切断（4404）が画面に届かない
 * （@cloudflare/vite-plugin の開発サーバーの中継による。移行前の参加者画面でも同じ。本番相当の wrangler dev では届く）
 */
const DEV_DROPS_IMMEDIATE_CLOSE = process.env.E2E_SERVER === "dev";

test("存在しないルームは期限切れの知らせを出し、再接続しない（4404）", async ({ page }) => {
  test.skip(DEV_DROPS_IMMEDIATE_CLOSE, "vite dev は直後の切断（4404）を中継しない");
  let connections = 0;
  // 開発サーバーの HMR の WebSocket は数えない
  page.on("websocket", (ws) => {
    if (ws.url().includes("/api/rooms/")) connections++;
  });
  await page.goto(participantPath("zzzzzzzzzzzz"));
  await expect(page.locator("#app .error")).toHaveText("ルームが存在しないか期限切れです");
  await expect(status(page)).toBeHidden();
  await page.waitForTimeout(1500);
  expect(connections).toBe(1);
  await expect(page.getByLabel("名前", { exact: true })).toHaveCount(0);
});

test("同じ参加者を別のタブで開くと、前のタブは知らせを出して再接続しない（4408）", async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const { roomId } = await setup(page, request, baseURL);
  const proxy = await SocketProxy.attach(page);
  await join(page, roomId, "参加者A");
  // 同じコンテキスト（同じ localStorage の clientId）で開く
  const second = await context.newPage();
  await second.goto(participantPath(roomId));
  await expect(second.locator("#me-name")).toHaveText("参加者A");

  await expect(page.locator("#app .error")).toHaveText(
    "別のタブまたは端末で開かれたため、この画面の接続を終了しました",
  );
  await expect(page.locator("#me")).toBeHidden();
  const connections = proxy.connections;
  await page.waitForTimeout(1500);
  expect(proxy.connections).toBe(connections);
  await second.close();
});

test("接続中は 25 秒ごとに ping を送り、応答がなければ切れたとみなして再接続する", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId, proxy } = await setup(page, request, baseURL);
  await page.clock.install();
  await page.goto(participantPath(roomId));
  await page.clock.runFor(100);
  await expect(page.getByLabel("名前", { exact: true })).toBeVisible();

  const pings = () => proxy.raw("up").filter((f) => f === "ping").length;
  const pongs = () => proxy.raw("down").filter((f) => f === "pong").length;
  const before = pings();
  await page.clock.runFor(25_000);
  await expect.poll(pings).toBe(before + 1);
  await expect.poll(pongs).toBe(pings());
  await expect(status(page)).toBeHidden();

  // pong が届かなければ、10 秒で切れたとみなして再接続する
  proxy.dropDown = (data) => data === "pong";
  const sent = pings();
  await page.clock.runFor(25_000);
  await expect.poll(pings).toBe(sent + 1);
  await page.clock.runFor(10_000);
  await expect(status(page)).toHaveText(RECONNECTING);
  proxy.dropDown = null;
  await page.clock.runFor(1_000);
  await expect.poll(() => proxy.connections).toBe(2);
  await expect(status(page)).toBeHidden();
  await expect(page.getByLabel("名前", { exact: true })).toBeVisible();
});

test("見た目（名前・回答・送信済み・名前の変更・結果・期限切れ）", async ({ page, request, baseURL, browser }) => {
  const { roomId, host } = await setup(page, request, baseURL);
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(name, { fullPage: true });
  };
  await page.goto(participantPath(roomId));
  const nameInput = page.getByLabel("名前", { exact: true });
  await expect(nameInput).toBeFocused();
  await shot("participant-name.png");
  await nameInput.fill("あ".repeat(21));
  await expect(page.locator("#name-limit")).toBeVisible();
  await shot("participant-name-over.png");
  await nameInput.fill("佐藤 美咲");
  await page.getByRole("button", { name: "参加", exact: true }).click();
  await expect(answerInput(page)).toBeFocused();
  await answerInput(page).fill("あ".repeat(185));
  await expect(page.locator(".counter-remain")).toHaveText("残り 15");
  await shot("participant-answer-warn.png");
  await host.setAllowResubmit(true);
  await submitAnswer(page, "伊能忠敬");
  await expect(page.getByRole("button", { name: "修正" })).toBeVisible();
  await shot("participant-submitted.png");
  await page.getByRole("button", { name: "名前を変更" }).click();
  await expect(page.getByLabel("新しい名前")).toBeFocused();
  await shot("participant-rename.png");
  await page.getByRole("button", { name: "やめる" }).click();
  const other = await newDevice(browser, test.info());
  try {
    await join(other.page, roomId, "高橋 健太");
    await submitAnswer(other.page, "間宮林蔵");
  } finally {
    await other.context.close();
  }
  await host.publish();
  await expect(page.locator(".answers li")).toHaveCount(2);
  await shot("participant-results.png");

  // 期限切れ（4404）は中継しない画面で見る（中継すると、すぐ閉じた接続への送信が Playwright 側の警告になる）
  if (DEV_DROPS_IMMEDIATE_CLOSE) return;
  const expired = await newDevice(browser, test.info());
  try {
    await expired.page.goto(participantPath("zzzzzzzzzzzz"));
    await expect(expired.page.locator("#app .error")).toBeVisible();
    await expired.page.evaluate(() => document.fonts.ready);
    await expect(expired.page).toHaveScreenshot("participant-expired.png", { fullPage: true });
    expectNoPageErrors(expired.page);
  } finally {
    await expired.context.close();
  }
});
