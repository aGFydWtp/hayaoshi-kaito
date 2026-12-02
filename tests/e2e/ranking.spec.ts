import { expect, type Page, test } from "@playwright/test";
import { adminPath, createRoom, expectNoPageErrors, join, newDevice, submitAnswer, watchPage } from "./helpers";
import { HostClient, ParticipantClient } from "./host";

// 最終順位: ヘッダの「順位」から開く順位ページ、ボードへの戻り方、参加者への発表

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
const rankingButton = (page: Page) => page.locator("#ranking-open");
const rankingHeading = (page: Page) => page.getByRole("heading", { level: 2, name: "最終順位" });

test("順位ページを開いて戻り、参加者に発表すると参加者に順位が出て、次の問題で回答の画面に戻る", async ({
  page,
  request,
  browser,
  baseURL,
}, testInfo) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  // 読み込んだだけではフォーカスを動かさない
  await expect(rankingButton(page)).not.toBeFocused();
  const p = await newDevice(browser, testInfo);
  try {
    // 第1問: B（Node のクライアント）が先、A（画面）があとに回答し、2 人とも正解
    await join(p.page, roomId, "参加者A");
    const b = await ParticipantClient.join(baseURL ?? "", roomId, "参加者B");
    clients.push(b);
    await b.submit("伊能忠敬");
    await submitAnswer(p.page, "伊能忠敬");
    await expect(page.locator(".count")).toHaveText("回答数: 2");
    await page.getByRole("button", { name: "○（正解） 参加者A" }).click();
    await page.getByRole("button", { name: "○（正解） 参加者B" }).click();
    await expect(page.getByRole("button", { name: "○（正解） 参加者A" })).toHaveAttribute("aria-pressed", "true");
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "回答を公開" }).click();
    await expect(page.getByRole("button", { name: "次の問題" })).toBeEnabled();

    // 1. ヘッダの「順位」（PC では「最終順位」）で順位ページを開く
    const button = rankingButton(page);
    await expect(button).toHaveAccessibleName(isWide(page) ? "最終順位" : "順位");
    await expect(button.locator(isWide(page) ? ".ranking-nav-short" : ".ranking-nav-long")).toBeHidden();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(rankingHeading(page)).toBeVisible();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".count")).toHaveCount(0);
    await expect(page.locator(".rk-summary")).toHaveText("第1問を集計・参加者 2人");
    if (isWide(page)) {
      const rows = page.locator(".rk-table tbody tr");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0).locator("th")).toHaveText("参加者B");
      await expect(rows.nth(0).locator(".rk-cell")).toHaveText(["1"]);
      await expect(rows.nth(1).locator(".rk-cell")).toHaveText(["2"]);
      await expect(page.locator(".rk-table thead th")).toHaveText(["順位", "名前", "第1問"]);
      await expect(page.getByText("内訳")).toHaveCount(0);
    } else {
      const rows = page.locator(".rk-list li");
      await expect(rows.locator(".rk-name")).toHaveText(["参加者B", "参加者A"]);
      await expect(rows.locator(".rk-breakdown")).toHaveText(["1位×1", "2位×1"]);
    }
    await expect(page.locator("#announce-hint")).toContainText("発表すると、参加者の画面にこの順位が出ます");

    // 2. 「ボードに戻る」とブラウザの「戻る」でボードに戻る
    await page.getByRole("button", { name: "ボードに戻る" }).click();
    await expect(page.locator(".count")).toHaveText("回答数: 2");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    // 消えた「ボードに戻る」の代わりに、ヘッダの「順位」にフォーカスを戻す
    await expect(button).toBeFocused();
    await button.click();
    await expect(rankingHeading(page)).toBeVisible();
    await page.goBack();
    await expect(page.locator(".count")).toHaveText("回答数: 2");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    // 主催者トークン（フラグメント）は残る
    expect(new URL(page.url()).hash).toBe(`#${adminToken}`);

    // 3. 発表する
    await button.click();
    const announce = page.locator("#announce-ranking");
    await expect(announce).toHaveText("参加者に発表");
    await announce.click();
    await expect(announce).toHaveText("発表中");
    await expect(announce).toBeDisabled();

    // 4. 参加者の画面に、自分の順位と一覧が出る（内訳は出ない）
    const pp = p.page;
    await expect(pp.getByRole("heading", { level: 2, name: "最終順位" })).toBeVisible();
    await expect(pp.locator(".rk-head p")).toHaveText("第1問の結果");
    await expect(pp.locator(".my-rank")).toContainText("あなたの順位");
    await expect(pp.locator(".my-rank-num")).toHaveText("2位");
    const items = pp.locator(".rk-list li");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("参加者B");
    await expect(items.nth(1)).toHaveClass(/mine/);
    await expect(items.nth(1)).toContainText("参加者A（あなた）");
    await expect(pp.locator("main")).not.toContainText("×");
    await expect(pp.getByLabel("回答", { exact: true })).toHaveCount(0);

    // 5. 次の問題で、参加者は回答の画面に戻る
    await page.getByRole("button", { name: "ボードに戻る" }).click();
    await page.getByRole("button", { name: "次の問題" }).click();
    await expect(page.locator(".round-picker-label")).toHaveText("第2問");
    await expect(pp.getByRole("heading", { level: 2 })).toHaveText("第2問");
    await expect(pp.getByLabel("回答", { exact: true })).toBeVisible();
    await expect(pp.locator(".my-rank")).toHaveCount(0);

    // 発表は消えている。受付中の第2問に回答がないうちは、第2問を数えずに発表できる
    await button.click();
    await expect(announce).toHaveText("参加者に発表");
    await expect(announce).toBeEnabled();
    await expect(page.locator("#announce-hint")).toHaveText(
      "回答のない第2問は数えずに発表します。発表中は第2問の回答を受け付けません",
    );
    await expect(page.locator(".hint-text", { hasText: "受付中の第2問は数えていません" })).toBeVisible();
    // 第2問に回答が届くと、第2問を公開するまで発表できない
    await b.submit("間宮林蔵");
    await expect(announce).toBeDisabled();
    await expect(page.locator("#announce-hint")).toHaveText("第2問に回答が届いています。第2問を公開すると発表できます");
    // 第2問を公開すれば発表できる（この画面からは操作を続けて送ったので、回数の制限にかからないよう別の主催者の接続で公開する）
    const host = await HostClient.connect(baseURL ?? "", roomId, adminToken);
    clients.push(host);
    await host.publish();
    await expect(announce).toBeEnabled();
    await expect(page.locator("#announce-hint")).toContainText("発表すると、参加者の画面にこの順位が出ます");
    expectNoPageErrors(pp);
  } finally {
    await p.context.close();
  }
});

test("公開した問題がなければ、順位ページに知らせを出し、発表できない", async ({ page, request }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  await rankingButton(page).click();
  await expect(page.getByText("まだ公開した問題がありません")).toBeVisible();
  await expect(page.locator("#announce-ranking")).toBeDisabled();
  await expect(page.locator("#announce-hint")).toHaveText("受付中の第1問を公開すると発表できます");
  // もう一度押すとボードに戻る
  await rankingButton(page).click();
  await expect(page.locator(".count")).toHaveText("回答数: 0");
});

test("受付中で回答がなければその問題を数えずに発表でき、発表を終えると回答の画面に戻る", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  const p = await newDevice(browser, testInfo);
  try {
    // 第1問: A が正解して公開し、第2問（受付中・回答なし）に進む
    await join(p.page, roomId, "参加者A");
    await submitAnswer(p.page, "伊能忠敬");
    await expect(page.locator(".count")).toHaveText("回答数: 1");
    await page.getByRole("button", { name: "○（正解） 参加者A" }).click();
    await expect(page.getByRole("button", { name: "○（正解） 参加者A" })).toHaveAttribute("aria-pressed", "true");
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "回答を公開" }).click();
    await page.getByRole("button", { name: "次の問題" }).click();
    await expect(page.locator(".round-picker-label")).toHaveText("第2問");
    const pp = p.page;
    // 参加者は第2問の回答を書きかけている（まだ送っていない）
    await pp.getByLabel("回答", { exact: true }).fill("打ちかけの回答");

    // 1. 順位ページで、第2問を数えずに発表する
    await rankingButton(page).click();
    await expect(page.locator(".rk-summary")).toHaveText("第1問を集計・参加者 1人");
    const announce = page.locator("#announce-ranking");
    await expect(page.locator("#announce-hint")).toHaveText(
      "回答のない第2問は数えずに発表します。発表中は第2問の回答を受け付けません",
    );
    await announce.click();
    await expect(announce).toHaveText("発表中");
    await expect(announce).toBeDisabled();
    const end = page.getByRole("button", { name: "発表を終える" });
    await expect(end).toBeVisible();
    await expect(page.locator("#announce-hint")).toHaveText("発表を終えると、参加者の画面は第2問の回答に戻ります");

    // 2. 参加者の画面に順位が出る（集計は第1問だけ）。回答欄は出ない
    await expect(pp.getByRole("heading", { level: 2, name: "最終順位" })).toBeVisible();
    await expect(pp.locator(".rk-head p")).toHaveText("第1問の結果");
    await expect(pp.locator(".my-rank-num")).toHaveText("1位");
    await expect(pp.getByLabel("回答", { exact: true })).toHaveCount(0);

    // 3. 発表中はボードの「回答を公開」を押せない
    await page.getByRole("button", { name: "ボードに戻る" }).click();
    const publish = page.getByRole("button", { name: "回答を公開" });
    await expect(publish).toBeDisabled();
    await expect(publish).toHaveAccessibleDescription("順位の発表中は公開できません。順位ページで発表を終えてください");

    // 4. 発表を終えると、参加者は第2問の回答の画面に戻り、回答できる
    await rankingButton(page).click();
    await end.click();
    await expect(announce).toHaveText("参加者に発表");
    await expect(announce).toBeEnabled();
    // 消えた「発表を終える」の代わりに、「参加者に発表」にフォーカスを移す
    await expect(announce).toBeFocused();
    await expect(end).toHaveCount(0);
    await expect(pp.getByRole("heading", { level: 2 })).toHaveText("第2問");
    // 書きかけていた回答は入力欄に残っている
    await expect(pp.getByLabel("回答", { exact: true })).toHaveValue("打ちかけの回答");
    await submitAnswer(pp, "間宮林蔵");
    await expect(announce).toBeDisabled();
    await expect(page.locator("#announce-hint")).toHaveText("第2問に回答が届いています。第2問を公開すると発表できます");
    await page.getByRole("button", { name: "ボードに戻る" }).click();
    await expect(page.locator(".count")).toHaveText("回答数: 1");
    await expect(page.getByRole("button", { name: "回答を公開" })).toBeEnabled();
    expectNoPageErrors(pp);
  } finally {
    await p.context.close();
  }
});

test("公開済みの問題の発表を終えると、参加者はその問題の結果に戻る", async ({ page, request, browser }, testInfo) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  const p = await newDevice(browser, testInfo);
  try {
    await join(p.page, roomId, "参加者A");
    await submitAnswer(p.page, "伊能忠敬");
    await expect(page.locator(".count")).toHaveText("回答数: 1");
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "回答を公開" }).click();
    await expect(page.getByRole("button", { name: "次の問題" })).toBeEnabled();

    await rankingButton(page).click();
    await page.locator("#announce-ranking").click();
    await expect(page.locator("#announce-hint")).toHaveText("発表を終えると、参加者の画面は第1問の結果に戻ります");
    const pp = p.page;
    await expect(pp.getByRole("heading", { level: 2, name: "最終順位" })).toBeVisible();
    await page.getByRole("button", { name: "発表を終える" }).click();
    await expect(page.locator("#announce-ranking")).toHaveText("参加者に発表");
    await expect(pp.getByRole("heading", { level: 2 })).toHaveText("第1問");
    await expect(pp.locator(".my-rank")).toHaveCount(0);
    expectNoPageErrors(pp);
  } finally {
    await p.context.close();
  }
});
