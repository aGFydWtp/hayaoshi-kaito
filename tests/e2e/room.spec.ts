import { expect, test } from "@playwright/test";
import {
  adminNames,
  adminPath,
  createRoom,
  expectNoPageErrors,
  join,
  newDevice,
  participantPath,
  submitAnswer,
  watchPage,
} from "./helpers";

// 参加者画面・主催者画面の中心の流れを固定する（参加・回答・公開・送り直し）

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  expectNoPageErrors(page);
});

test("名前が上限を超えたら注意を出し、参加を押せなくする", async ({ page, request }) => {
  const { roomId } = await createRoom(request);
  await page.goto(participantPath(roomId));
  const input = page.getByLabel("名前", { exact: true });
  await expect(input).toBeFocused();
  const joinButton = page.getByRole("button", { name: "参加", exact: true });
  const limit = page.locator("#name-limit");

  await input.fill("あ".repeat(20));
  await expect(joinButton).toBeEnabled();
  await expect(limit).toBeHidden();
  await expect(input).not.toHaveAttribute("aria-invalid", /.*/);

  await input.fill("あ".repeat(21));
  await expect(joinButton).toBeDisabled();
  await expect(limit).toBeVisible();
  await expect(limit).toHaveText("名前は 20 文字以内にしてください");
  await expect(limit).toHaveAttribute("role", "alert");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveAttribute("aria-describedby", "name-limit");

  // 前後の空白は数えない（サーバーと同じ数え方）
  await input.fill(`  ${"あ".repeat(20)}  `);
  await expect(joinButton).toBeEnabled();
  await expect(limit).toBeHidden();
  await expect(input).not.toHaveAttribute("aria-invalid", /.*/);
});

test("参加して複数行の回答を送る。残り文字数は 20 文字以下で出し、超えたら送れない", async ({ page, request }) => {
  const { roomId } = await createRoom(request);
  await join(page, roomId, "テスト太郎");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("第1問");

  const answer = page.getByLabel("回答", { exact: true });
  const send = page.getByRole("button", { name: "送信", exact: true });
  const remain = page.locator(".counter-remain");

  await answer.fill("あ".repeat(179));
  await expect(remain).toHaveText("");
  await answer.fill("あ".repeat(180));
  await expect(remain).toHaveText("残り 20");
  await answer.fill("あ".repeat(181));
  await expect(remain).toHaveText("残り 19");
  await expect(page.locator("#answer-counter")).toHaveText("あと 19 文字");
  await expect(send).toBeEnabled();

  await answer.fill("あ".repeat(201));
  await expect(remain).toHaveText("残り -1");
  await expect(page.locator("#answer-counter")).toHaveText("1 文字超えています");
  await expect(send).toBeDisabled();
  await expect(answer).toHaveAttribute("aria-invalid", "true");
  await expect(answer).toHaveAttribute("aria-describedby", "answer-counter");

  await submitAnswer(page, "一行目\n二行目");
  await expect(page.locator(".my-answer")).toHaveText("一行目\n二行目");
  await expect(page.locator(".my-answer")).toHaveClass(/long/);
  // 新しいルームは送り直しを許可して始まる
  await expect(page.getByRole("button", { name: "修正" })).toBeVisible();
});

test("主催者は到着順に回答を見て判定し、公開すると参加者に結果と自分の行が出る", async ({
  page,
  request,
  browser,
}, testInfo) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  await expect(page.locator(".answers .empty")).toHaveText("まだ回答はありません");
  await expect(page.getByRole("button", { name: "回答を公開" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "次の問題" })).toBeDisabled();

  const a = await newDevice(browser, testInfo);
  const b = await newDevice(browser, testInfo);
  try {
    await join(a.page, roomId, "参加者A");
    await join(b.page, roomId, "参加者B");
    await submitAnswer(a.page, "伊能忠敬");
    await expect(page.locator(".count")).toHaveText("回答数: 1");
    await submitAnswer(b.page, "間宮林蔵");
    await expect(page.locator(".count")).toHaveText("回答数: 2");

    await expect(adminNames(page)).toHaveText(["参加者A", "参加者B"]);
    await expect(page.locator("#app .answers li .answer")).toHaveText(["伊能忠敬", "間宮林蔵"]);
    await expect(page.locator("#app .answers li .rank")).toHaveText(["1位", "2位"]);

    // 判定
    await page.getByRole("button", { name: "○（正解） 参加者A" }).click();
    await expect(page.getByRole("button", { name: "○（正解） 参加者A" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "×（不正解） 参加者B" }).click();
    await expect(page.getByRole("button", { name: "×（不正解） 参加者B" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "クリア 参加者B" })).toHaveAttribute("aria-pressed", "false");

    // 公開（確認ダイアログで了承する）
    let dialogMessage = "";
    page.once("dialog", (d) => {
      dialogMessage = d.message();
      void d.accept();
    });
    await page.getByRole("button", { name: "回答を公開" }).click();
    await expect(page.getByRole("button", { name: "回答を公開" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "次の問題" })).toBeEnabled();
    expect(dialogMessage).toBe("第1問の回答を参加者に公開し、受付を終了します。よろしいですか？");

    // 参加者には全員の回答と ○×、自分の行が出る
    for (const [p, me] of [
      [a.page, "参加者A"],
      [b.page, "参加者B"],
    ] as const) {
      const list = p.locator(".answers");
      await expect(list.locator("li .answer")).toHaveText(["伊能忠敬", "間宮林蔵"]);
      await expect(list.getByRole("img", { name: "正解", exact: true })).toHaveCount(1);
      await expect(list.getByRole("img", { name: "不正解", exact: true })).toHaveCount(1);
      const mine = list.locator("li.mine");
      await expect(mine).toHaveCount(1);
      await expect(mine).toHaveAttribute("aria-current", "true");
      await expect(mine.locator(".name")).toHaveText(`${me}（あなた）`);
    }

    // 次の問題へ進み、問題切替で前の問題を見る
    await page.getByRole("button", { name: "次の問題" }).click();
    await expect(page.locator(".round-picker-label")).toHaveText("第2問");
    await expect(page.locator(".count")).toHaveText("回答数: 0");
    const picker = page.getByLabel("表示する問題");
    await expect(picker.locator("option")).toHaveText(["第1問", "第2問（現在）"]);
    await picker.selectOption("1");
    await expect(page.locator(".round-picker-label")).toHaveText("第1問");
    await expect(adminNames(page)).toHaveText(["参加者A", "参加者B"]);
    await expect(page.locator(".count")).toHaveText("回答数: 2");

    // 参加者は第2問の回答欄に戻る
    await expect(a.page.getByRole("heading", { level: 2 })).toHaveText("第2問");
    await expect(a.page.getByLabel("回答", { exact: true })).toBeVisible();
    expectNoPageErrors(a.page);
    expectNoPageErrors(b.page);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("送り直しは最初から許可され、修正した回答は最後尾に並ぶ", async ({ page, request, browser }, testInfo) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");

  // ルーム設定を開くと、送り直しは最初から「許可」になっている
  await page.getByRole("button", { name: "ルーム設定" }).click();
  const settings = page.getByRole("dialog", { name: "ルーム設定" });
  await expect(settings).toBeVisible();
  await expect(settings.getByLabel("参加者 URL")).toHaveValue(new RegExp(`/r/${roomId}$`));
  await expect(settings.getByRole("img", { name: "参加者用URLのQRコード" })).toBeVisible();
  await expect(settings.getByLabel("回答の送り直し")).toHaveValue("1");
  // スマホでは全画面のモーダル（閉じるボタンあり）、PC ではポップオーバー（閉じるボタンなし・Esc で閉じる）
  if ((testInfo.project.use.viewport?.width ?? 0) >= 960) {
    await expect(settings.getByRole("button", { name: "閉じる" })).toBeHidden();
    await page.keyboard.press("Escape");
  } else {
    await settings.getByRole("button", { name: "閉じる" }).click();
  }
  await expect(settings).toBeHidden();
  await expect(page.getByRole("button", { name: "ルーム設定" })).toHaveAttribute("aria-expanded", "false");

  const a = await newDevice(browser, testInfo);
  const b = await newDevice(browser, testInfo);
  try {
    await join(a.page, roomId, "参加者A");
    await join(b.page, roomId, "参加者B");
    await submitAnswer(a.page, "最初の回答");
    await submitAnswer(b.page, "Bの回答");
    await expect(adminNames(page)).toHaveText(["参加者A", "参加者B"]);

    await a.page.getByRole("button", { name: "修正" }).click();
    await expect(a.page.locator(".hint")).toHaveText("送り直すと到着順は最後になります");
    await expect(a.page.getByLabel("回答", { exact: true })).toHaveValue("最初の回答");
    await submitAnswer(a.page, "直した回答");
    await expect(a.page.locator(".my-answer")).toHaveText("直した回答");

    await expect(adminNames(page)).toHaveText(["参加者B", "参加者A"]);
    await expect(page.locator("#app .answers li .answer")).toHaveText(["Bの回答", "直した回答"]);
    expectNoPageErrors(a.page);
    expectNoPageErrors(b.page);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
