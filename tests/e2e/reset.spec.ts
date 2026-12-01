import { expect, type Page, test } from "@playwright/test";
import {
  adminNames,
  adminPath,
  createRoom,
  expectNoPageErrors,
  join,
  newDevice,
  submitAnswer,
  watchPage,
} from "./helpers";
import { ParticipantClient } from "./host";

// 問題のリセット（ルーム設定のいちばん下の「問題をリセット」と確認のダイアログ）。
// 参加者の画面にはお知らせを出さず、次の問題へ進んだときと同じく空の第1問に戻るだけ

const WIDE = 960;
const clients: Array<{ close(): void }> = [];

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  for (const c of clients.splice(0)) c.close();
  expectNoPageErrors(page);
});

const isWide = (page: Page) => (page.viewportSize()?.width ?? 0) >= WIDE;
const settingsButton = (page: Page) => page.getByRole("button", { name: "ルーム設定" });
const settings = (page: Page) => page.locator("#settings");
const resetButton = (page: Page) => page.getByRole("button", { name: "問題をリセット" });
const confirmDialog = (page: Page) => page.getByRole("alertdialog", { name: "問題をリセットしますか？" });
const roundLabel = (page: Page) => page.locator(".round-picker-label");
const count = (page: Page) => page.locator(".count");

async function openAdmin(page: Page, request: Parameters<typeof createRoom>[0]) {
  const room = await createRoom(request);
  await page.goto(adminPath(room.roomId, room.adminToken));
  await expect(count(page)).toHaveText("回答数: 0");
  return room;
}

/** 設定を開いて「問題をリセット」を押し、確認を開く */
async function openConfirm(page: Page) {
  await settingsButton(page).click();
  await expect(settings(page)).toBeVisible();
  await resetButton(page).click();
  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 公開して次の問題へ進める */
async function nextRound(page: Page) {
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "回答を公開" }).click();
  await page.getByRole("button", { name: "次の問題" }).click();
}

test("設定のいちばん下に「問題のリセット」があり、確認はキャンセル・Esc で閉じて何も変えない", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId } = await openAdmin(page, request);
  const a = await ParticipantClient.join(baseURL ?? "", roomId, "参加者A");
  clients.push(a);
  await a.submit("伊能忠敬");
  await expect(count(page)).toHaveText("回答数: 1");

  await settingsButton(page).click();
  const section = page.locator("#settings .settings-section").last();
  await expect(section.getByRole("heading", { name: "問題のリセット" })).toBeVisible();
  await expect(page.locator("#reset-hint")).toHaveText(
    "すべての問題の回答・正誤・画像を消して、第1問から始めます。参加者と参加者 URL はそのままです",
  );
  const button = resetButton(page);
  await expect(button).toHaveAttribute("aria-describedby", "reset-hint");
  await expect(button).toHaveAttribute("aria-haspopup", "dialog");
  await expect(button.locator("svg")).toHaveCount(1);
  await button.click();

  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  // 第1問だけのときは「第1問〜第1問」にしない
  await expect(dialog.locator("#reset-desc p")).toHaveText([
    "第1問の回答・正誤・問題の画像をすべて消して、第1問から始めます。",
    "消したものは元に戻せません。",
    "参加者と参加者 URL・QRコード、回答の送り直しの設定はそのままです。",
  ]);
  await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "リセット" })).toBeEnabled();
  // PC ではポップオーバーの設定は閉じ、狭い画面では全画面の設定の上に重なる
  if (isWide(page)) await expect(settings(page)).toBeHidden();
  else await expect(settings(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  if (isWide(page)) {
    await expect(settingsButton(page)).toBeFocused();
    await settingsButton(page).click();
  } else {
    await expect(settings(page)).toBeVisible();
    await expect(button).toBeFocused();
  }

  await button.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();
  if (isWide(page)) await expect(settingsButton(page)).toBeFocused();
  else await page.keyboard.press("Escape");
  await expect(settings(page)).toBeHidden();

  await page.waitForTimeout(300);
  await expect(count(page)).toHaveText("回答数: 1");
  await expect(adminNames(page)).toHaveText(["参加者A"]);
});

test("第2問以降からリセットすると、主催者は第1問に戻り、参加者は空の第1問になる", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { roomId } = await openAdmin(page, request);
  const p = await newDevice(browser, testInfo);
  try {
    await join(p.page, roomId, "参加者A");
    await submitAnswer(p.page, "第1問の回答");
    await expect(count(page)).toHaveText("回答数: 1");
    await nextRound(page);
    await expect(roundLabel(page)).toHaveText("第2問");
    await expect(p.page.getByRole("heading", { level: 2 })).toHaveText("第2問");
    await submitAnswer(p.page, "第2問の回答");
    await expect(count(page)).toHaveText("回答数: 1");

    // キャンセルでは何も変わらない
    let dialog = await openConfirm(page);
    await expect(dialog.locator("#reset-desc p").first()).toHaveText(
      "第1問〜第2問の回答・正誤・問題の画像をすべて消して、第1問から始めます。",
    );
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    if (!isWide(page)) await page.keyboard.press("Escape");
    await expect(settings(page)).toBeHidden();
    await expect(roundLabel(page)).toHaveText("第2問");
    await expect(count(page)).toHaveText("回答数: 1");
    await expect(p.page.locator(".done")).toHaveText("送信しました");

    // リセット
    dialog = await openConfirm(page);
    await dialog.getByRole("button", { name: "リセット" }).click();
    await expect(dialog).toBeHidden();
    await expect(settings(page)).toBeHidden();
    await expect(settingsButton(page)).toBeFocused();
    await expect(roundLabel(page)).toHaveText("第1問");
    await expect(count(page)).toHaveText("回答数: 0");
    await expect(page.getByLabel("表示する問題").locator("option")).toHaveText(["第1問（現在）"]);
    await expect(page.getByRole("button", { name: "回答を公開" })).toBeEnabled();

    // 参加者は名前はそのままで、空の第1問（お知らせなし）
    await expect(p.page.getByRole("heading", { level: 2 })).toHaveText("第1問");
    await expect(p.page.getByLabel("回答", { exact: true })).toHaveValue("");
    await expect(p.page.locator("#me-name")).toHaveText("参加者A");
    await expect(p.page.locator(".notice")).toBeHidden();

    // そのまま新しい第1問に回答できる
    await submitAnswer(p.page, "やり直しの回答");
    await expect(count(page)).toHaveText("回答数: 1");
    await expect(page.locator("#app .answers li .answer")).toHaveText(["やり直しの回答"]);
    expectNoPageErrors(p.page);
  } finally {
    await p.context.close();
  }
});

test("第1問の最中にリセットすると、送信済みの参加者も入力中の参加者も空の第1問に戻る", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { roomId } = await openAdmin(page, request);
  const sent = await newDevice(browser, testInfo);
  const typing = await newDevice(browser, testInfo);
  try {
    await join(sent.page, roomId, "送信済み");
    await join(typing.page, roomId, "入力中");
    await submitAnswer(sent.page, "送った回答");
    await expect(count(page)).toHaveText("回答数: 1");
    const typingInput = typing.page.getByLabel("回答", { exact: true });
    await typingInput.fill("書きかけの回答");

    const dialog = await openConfirm(page);
    await dialog.getByRole("button", { name: "リセット" }).click();
    await expect(dialog).toBeHidden();
    await expect(roundLabel(page)).toHaveText("第1問");
    await expect(count(page)).toHaveText("回答数: 0");
    await expect(adminNames(page)).toHaveCount(0);

    for (const device of [sent, typing]) {
      await expect(device.page.getByRole("heading", { level: 2 })).toHaveText("第1問");
      await expect(device.page.getByLabel("回答", { exact: true })).toHaveValue("");
      await expect(device.page.locator(".notice")).toBeHidden();
    }
    await expect(sent.page.locator(".done")).toHaveCount(0);

    await submitAnswer(typing.page, "リセット後の回答");
    await expect(adminNames(page)).toHaveText(["入力中"]);
    expectNoPageErrors(sent.page);
    expectNoPageErrors(typing.page);
  } finally {
    await sent.context.close();
    await typing.context.close();
  }
});
