import { expect, test } from "@playwright/test";
import { expectNoPageErrors, watchPage } from "./helpers";

// トップ画面（ルーム作成）の振る舞いを固定する

const PARTICIPANT_URL = /^https?:\/\/[^/]+\/r\/[a-z2-7]{12}$/;
const ADMIN_URL = /^https?:\/\/[^/]+\/r\/[a-z2-7]{12}\/admin#[A-Za-z0-9_-]{43}$/;

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  expectNoPageErrors(page);
});

function isDesktop(viewportWidth: number | undefined): boolean {
  return (viewportWidth ?? 0) >= 960;
}

test("使い方の 2 つの節と作成ボタンを表示する", async ({ page, viewport }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("早押し回答");
  await expect(page.getByRole("heading", { level: 1, name: "早押し回答" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ルームを作成" })).toBeEnabled();

  const host = page.getByRole("region", { name: "主催者の使い方" });
  const join = page.getByRole("region", { name: "参加者の使い方" });
  await expect(host).toBeVisible();
  await expect(join).toBeVisible();
  // 参加者の使い方を先に、主催者の使い方をあとに置く
  await expect(page.locator("#howto > section > h2")).toHaveText(["参加者の使い方", "主催者の使い方"]);
  // 最初の節は作成ボタン（PC では 24 時間の注意）の 56px 下から始まる
  const gap = await page.evaluate(() => {
    const createRow = document.querySelector("#create-row")?.getBoundingClientRect();
    const first = document.querySelector("#howto > section > h2")?.getBoundingClientRect();
    return createRow && first ? Math.round(first.top - createRow.bottom) : null;
  });
  expect(gap).toBe(56);
  await expect(host.locator(".howto-title")).toHaveText([
    "ルームを作る",
    "URL か QR を参加者に共有",
    "回答が届いた順に並ぶ",
  ]);
  await expect(join.locator(".howto-title")).toHaveText([
    "QR を読み取るか URL を開く",
    "名前を入れて回答を送る",
    "公開されたら結果を見る",
  ]);
  // 画面の見本は読み上げない
  await expect(page.locator(".mini")).toHaveCount(3);
  for (const mini of await page.locator(".mini").all()) await expect(mini).toHaveAttribute("aria-hidden", "true");

  // 24 時間の注意は PC では作成ボタンの横、スマホでは主催者の使い方の下に出す
  const note = "ルームは最後の操作からおよそ 24 時間で自動的に消えます。";
  if (isDesktop(viewport?.width)) {
    await expect(page.locator("#create-row .top-note")).toHaveText(note);
    await expect(page.locator("#create-row .top-note")).toBeVisible();
    await expect(host.locator(".top-note.mob-only")).toBeHidden();
  } else {
    await expect(page.locator("#create-row .top-note")).toBeHidden();
    await expect(host.locator(".top-note.mob-only")).toHaveText(note);
    await expect(host.locator(".top-note.mob-only")).toBeVisible();
  }
  // 作成結果はまだ出さない
  await expect(page.locator("#result")).toBeHidden();
  await expect(page.locator("#error")).toBeHidden();
});

test("見本のアニメーションは全要素が 12 秒の同じループで同時に始まる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const info = await page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>(".mini-anim")];
    const styles = els.map((e) => getComputedStyle(e));
    const anims = document.getAnimations() as CSSAnimation[];
    return {
      elements: els.length,
      durations: [...new Set(styles.map((s) => s.animationDuration))],
      iterations: [...new Set(styles.map((s) => s.animationIterationCount))],
      named: styles.filter((s) => s.animationName !== "none").length,
      animations: anims.length,
      startTimes: [...new Set(anims.map((a) => a.startTime))].length,
    };
  });
  expect(info.elements).toBeGreaterThan(20);
  expect(info.named).toBe(info.elements);
  expect(info.durations).toEqual(["12s"]);
  expect(info.iterations).toEqual(["infinite"]);
  expect(info.animations).toBe(info.elements);
  // 同じ時刻に始まっている（同期している）
  expect(info.startTimes).toBe(1);
});

test("動きを減らす設定ではアニメーションせず、完成状態で止まる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const state = await page.evaluate(() => {
    const opacity = (sel: string) => getComputedStyle(document.querySelector(sel) as Element).opacity;
    return {
      animated: [...document.querySelectorAll(".mini-anim")].filter((e) => getComputedStyle(e).animationName !== "none")
        .length,
      animations: document.getAnimations().length,
      // 回答数は 3、3 行とも表示、参加者は「送信しました」、結果一覧を表示
      count: [...document.querySelectorAll<HTMLElement>(".mini-count-digits > span")]
        .filter((e) => getComputedStyle(e).opacity === "1")
        .map((e) => e.textContent),
      rows: [".mini-row1", ".mini-row2", ".mini-row3"].map(opacity),
      phoneDone: opacity(".mini-phone .mini-d"),
      resultsList: opacity(".mini-results .mini-r"),
      resultsWaiting: opacity(".mini-results .mini-w"),
    };
  });
  expect(state.animated).toBe(0);
  expect(state.animations).toBe(0);
  expect(state.count).toEqual(["3"]);
  expect(state.rows).toEqual(["1", "1", "1"]);
  expect(state.phoneDone).toBe("1");
  expect(state.resultsList).toBe("1");
  expect(state.resultsWaiting).toBe("0");
});

test("見た目（動きを減らす設定・初期表示）", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("top.png", { fullPage: true });
});

test("ルームを作成すると、URL・QR・主催者画面へのリンクだけを表示する", async ({ page, context, baseURL }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "ルームを作成" }).click();

  const heading = page.getByRole("heading", { name: "ルームを作成しました" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  // 作成ボタン・使い方は隠す
  await expect(page.locator("#create-row")).toBeHidden();
  await expect(page.locator("#howto")).toBeHidden();

  const participantInput = page.getByLabel("参加者 URL");
  const adminInput = page.getByLabel("主催者 URL");
  await expect(participantInput).toHaveAttribute("readonly", "");
  await expect(adminInput).toHaveAttribute("readonly", "");
  const participantUrl = await participantInput.inputValue();
  const adminUrl = await adminInput.inputValue();
  // 主催者 URL（トークン入り）はログに出さないよう、一致するかどうかだけを確かめる
  expect(PARTICIPANT_URL.test(participantUrl)).toBe(true);
  expect(ADMIN_URL.test(adminUrl)).toBe(true);
  expect(participantUrl.startsWith(baseURL ?? "")).toBe(true);
  const roomId = participantUrl.split("/").pop() ?? "";
  expect(adminUrl.startsWith(`${participantUrl}/admin#`)).toBe(true);

  // QR（参加者 URL）とコピー・保存のボタン
  const qr = page.getByRole("img", { name: "参加者用URLのQRコード" });
  await expect(qr).toBeVisible();
  const box = await qr.boundingBox();
  expect(box?.width).toBeGreaterThan(200);
  expect(box?.width).toBeLessThanOrEqual(260);
  expect(box?.width).toBe(box?.height);

  // 参加者 URL のコピー
  await page.locator("#copy-participant").click();
  await expect(page.locator("#copy-participant-status")).toHaveText("コピーしました");
  await expect(page.locator("#copy-participant-status")).not.toHaveClass(/is-error/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(participantUrl);

  // 主催者 URL のコピー
  await page.locator("#copy-admin").click();
  await expect(page.locator("#copy-admin-status")).toHaveText("コピーしました");
  expect((await page.evaluate(() => navigator.clipboard.readText())) === adminUrl).toBe(true);

  // コピーの結果は 3 秒で消える
  await expect(page.locator("#copy-participant-status")).toHaveText("", { timeout: 5_000 });

  // QR の画像コピー
  await page.getByRole("button", { name: "QRコードをコピー" }).click();
  await expect(page.locator(".qr-status")).toHaveText("コピーしました");

  // QR の画像保存（ファイル名に roomId）
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "QRコードを保存" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`hayaoshi-room-${roomId}-qr.png`);

  // 主催者画面を開くリンク
  const openAdmin = page.getByRole("link", { name: "主催者画面を開く" });
  await expect(openAdmin).toBeVisible();
  expect((await openAdmin.getAttribute("href")) === adminUrl).toBe(true);
  await expect(openAdmin).not.toHaveAttribute("target", /.*/);
  await openAdmin.click();
  await expect(page).toHaveURL(new RegExp(`/r/${roomId}/admin#`));
  await expect(page.getByRole("heading", { level: 1, name: "早押し回答（主催者）" })).toBeVisible();
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  await context.clearPermissions();
});

test("見た目（作成結果）", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "ルームを作成" }).click();
  await expect(page.getByRole("heading", { name: "ルームを作成しました" })).toBeFocused();
  await page.evaluate(() => document.fonts.ready);
  // URL と QR は毎回変わるので隠して比べる
  await expect(page).toHaveScreenshot("result.png", {
    fullPage: true,
    mask: [page.locator("input.url-line"), page.locator("canvas.qr-canvas")],
  });
});

test("作成に失敗したらエラーを出し、ボタンを押せるように戻す", async ({ page }) => {
  await page.route("**/api/rooms", (route) => route.fulfill({ status: 500, body: "{}" }));
  await page.goto("/");
  const button = page.getByRole("button", { name: "ルームを作成" });
  await button.click();
  await expect(page.getByRole("alert")).toHaveText("ルームを作成できませんでした。時間をおいて再度お試しください");
  await expect(button).toBeEnabled();
  await expect(page.locator("#result")).toBeHidden();
  await expect(page.locator("#howto")).toBeVisible();
  // 失敗の応答（500）は console にも出るので、ここでは記録を消してから確かめる
  (page as typeof page & { __errors?: string[] }).__errors?.splice(0);
});
