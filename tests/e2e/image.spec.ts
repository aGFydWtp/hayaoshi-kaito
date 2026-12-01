import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { adminPath, createRoom, expectNoPageErrors, join, newDevice, submitAnswer, watchPage } from "./helpers";

// 問題の画像: 主催者が画面から画像を送ると参加者の画面に出て、押すと拡大表示が開く。
// 拡大表示は Esc・背景のクリック（タップ）で閉じ、ドラッグでは閉じない。CSP に止められないことも確かめる

const FIXTURE = fileURLToPath(new URL("./fixtures/question.png", import.meta.url));
/** 390×844 の画面と同じ縦横比の画像 */
const TALL_FIXTURE = fileURLToPath(new URL("./fixtures/tall.png", import.meta.url));
const WIDE = 960;

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  expectNoPageErrors(page);
});

function isWide(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) >= WIDE;
}

const imageButton = (page: Page) => page.getByRole("button", { name: "画像を拡大" });
const viewer = (page: Page) => page.getByRole("dialog", { name: "問題画像" });

/** 画像が読み込めて表示されている（CSP などで止められていない） */
async function expectImageLoaded(page: Page): Promise<void> {
  const img = imageButton(page).getByRole("img", { name: "問題の画像" });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
}

/** 拡大表示の倍率の表示（PC は −・＋ の間、狭い画面は拡大中だけ出る） */
function zoomLabel(page: Page) {
  return isWide(page) ? viewer(page).locator(".viewer-controls output") : viewer(page).locator(".viewer-zoom");
}

/** 背景（画像の外）の点。狭い画面では後ろのページの画像のボタンに重なる位置を選ぶ */
function backdropPoint(page: Page): { x: number; y: number } {
  return isWide(page) ? { x: 100, y: 450 } : { x: 195, y: 200 };
}

async function tapBackdrop(page: Page): Promise<void> {
  const p = backdropPoint(page);
  if (isWide(page)) await page.mouse.click(p.x, p.y);
  else await page.touchscreen.tap(p.x, p.y);
}

test("主催者が画像を追加すると参加者に出て、拡大表示は Esc・背景で閉じる", async ({ page, request, browser }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  const add = page.getByRole("button", { name: "画像を追加" });
  await expect(add).toBeEnabled();

  const participant = await newDevice(browser, test.info());
  try {
    const p = participant.page;
    await join(p, roomId, "参加者A");
    await expect(imageButton(p)).toHaveCount(0);

    // 主催者: 選んだ画像は JPEG に変換して送る
    const sent = page.waitForRequest(
      (r) => r.method() === "PUT" && new URL(r.url()).pathname.endsWith(`/rounds/1/image`),
    );
    await page.locator('input[type="file"]').setInputFiles(FIXTURE);
    expect((await sent).headers()["content-type"]).toBe("image/jpeg");
    await expectImageLoaded(page);
    await expect(page.getByRole("button", { name: "差し替え" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "削除" })).toBeEnabled();
    await expect(add).toHaveCount(0);

    // 参加者: 「第N問」と回答欄の間に出る。画像があっても送信ボタンは 1 画面に収まる（390×844 でも）
    await expectImageLoaded(p);
    await expect(p.getByRole("button", { name: "送信", exact: true })).toBeInViewport({ ratio: 1 });
    const titleBox = await p.locator(".round-title").boundingBox();
    const imageBox = await imageButton(p).boundingBox();
    const labelBox = await p.locator('label[for="answer-input"]').boundingBox();
    expect(titleBox && imageBox && labelBox).toBeTruthy();
    if (titleBox && imageBox && labelBox) {
      // 狭い画面は見出しの下、PC は見出し（左の列）の右の列の一番上
      if (isWide(p)) expect(imageBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 1);
      else expect(imageBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1);
      expect(labelBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height - 1);
      expect(imageBox.height).toBe(isWide(p) ? 280 : 240);
    }

    // 拡大表示: Esc で閉じて、画像のボタンにフォーカスを戻す
    await imageButton(p).click();
    await expect(viewer(p)).toBeVisible();
    await expect(viewer(p).getByRole("img", { name: "問題の画像" })).toBeVisible();
    await expect(viewer(p).getByRole("button", { name: "閉じる" })).toHaveCount(0);
    expect(await p.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe("hidden");
    await p.keyboard.press("Escape");
    await expect(viewer(p)).toHaveCount(0);
    await expect(imageButton(p)).toBeFocused();
    await expect.poll(() => p.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe("hidden");

    // 背景のタップ・クリックで閉じる（後ろのページの画像のボタンを押したことにはならない）
    await imageButton(p).click();
    await expect(viewer(p)).toBeVisible();
    await tapBackdrop(p);
    await expect(viewer(p)).toHaveCount(0);
    await p.waitForTimeout(300);
    await expect(viewer(p)).toHaveCount(0);
    await expect(imageButton(p)).toBeFocused();

    // 送信済みの画面にも出る
    await submitAnswer(p, "伊能忠敬");
    await expectImageLoaded(p);

    // 主催者が削除すると参加者の画像も消える
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "削除" }).click();
    await expect(add).toBeVisible();
    await expect(imageButton(p)).toHaveCount(0);
    expectNoPageErrors(p);
  } finally {
    await participant.context.close();
  }
});

test("拡大表示はダブルクリックで 2 倍と元の大きさを切り替え、ドラッグでは閉じない", async ({ page, request }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expectImageLoaded(page);

  await imageButton(page).click();
  const img = viewer(page).getByRole("img", { name: "問題の画像" });
  await expect(img).toBeVisible();
  if (isWide(page)) await expect(zoomLabel(page)).toHaveText("100%");
  else await expect(zoomLabel(page)).toBeHidden();

  const box = await img.boundingBox();
  if (!box) throw new Error("no image box");
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.dblclick(center.x, center.y);
  await expect(zoomLabel(page)).toHaveText("200%");
  // 拡大した画像の幅は 2 倍
  await expect.poll(async () => Math.round((await img.boundingBox())?.width ?? 0)).toBe(Math.round(box.width * 2));

  // 背景から始めたドラッグ（移動）の終わりでは閉じない
  const from = backdropPoint(page);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 80, { steps: 6 });
  await page.mouse.up();
  await expect(viewer(page)).toBeVisible();

  await page.mouse.dblclick(center.x, center.y);
  if (isWide(page)) await expect(zoomLabel(page)).toHaveText("100%");
  else await expect(zoomLabel(page)).toBeHidden();

  if (isWide(page)) {
    // PC: ホイールで拡大し、−・＋ で倍率を変える。上限は 500%
    await page.mouse.move(center.x, center.y);
    await page.mouse.wheel(0, -300);
    await expect
      .poll(async () => Number.parseInt((await zoomLabel(page).textContent()) ?? "0", 10))
      .toBeGreaterThan(100);
    await viewer(page).getByRole("button", { name: "縮小" }).click();
    for (let i = 0; i < 12; i++) await viewer(page).getByRole("button", { name: "縮小" }).click({ force: true });
    await expect(zoomLabel(page)).toHaveText("100%");
    await expect(viewer(page).getByRole("button", { name: "縮小" })).toBeDisabled();
    const plus = viewer(page).getByRole("button", { name: "拡大" });
    for (let i = 0; i < 10 && (await plus.isEnabled()); i++) await plus.click();
    await expect(zoomLabel(page)).toHaveText("500%");
    await expect(plus).toBeDisabled();
  }

  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
});

test("過去の問題の画像は見るだけで、差し替え・削除はできない", async ({ page, request }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expectImageLoaded(page);

  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "回答を公開" }).click();
  await page.getByRole("button", { name: "次の問題" }).click();
  await expect(page.getByLabel("表示する問題")).toHaveValue("2");
  await expect(page.getByRole("button", { name: "画像を追加" })).toBeVisible();
  await expect(imageButton(page)).toHaveCount(0);

  await page.getByLabel("表示する問題").selectOption("1");
  await expectImageLoaded(page);
  await expect(page.getByRole("button", { name: "差し替え" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "削除" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "画像を追加" })).toHaveCount(0);
  await imageButton(page).click();
  await expect(viewer(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(imageButton(page)).toBeFocused();
});

test("画像の送信に失敗したら、主催者画面に理由を出す", async ({ page, request }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.route(
    (url) => url.pathname === `/api/rooms/${roomId}/rounds/1/image`,
    (route) => route.fulfill({ status: 429, contentType: "application/json", body: '{"error":"rate_limited"}' }),
  );
  await page.goto(adminPath(roomId, adminToken));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".image-error")).toHaveText("画像の送信が多すぎます。少し待ってから再度お試しください");
  await expect(page.getByRole("button", { name: "画像を追加" })).toBeEnabled();
  // 失敗の応答（429）は console にも出るので、その記録だけを消してから確かめる
  const errors = (page as typeof page & { __errors?: string[] }).__errors ?? [];
  const rest = errors.filter((e) => !e.includes("status of 429"));
  errors.splice(0, errors.length, ...rest);
});

test("画面と同じ縦横比の画像でも、元の大きさでは周りに背景が残り、そこをクリックすると閉じる", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { roomId, adminToken } = await createRoom(request);
  await page.goto(adminPath(roomId, adminToken));
  await page.locator('input[type="file"]').setInputFiles(TALL_FIXTURE);
  await expectImageLoaded(page);

  await imageButton(page).click();
  const img = viewer(page).getByRole("img", { name: "問題の画像" });
  await expect(img).toBeVisible();
  await expect.poll(async () => Math.round((await img.boundingBox())?.height ?? 0)).toBeGreaterThan(700);
  const box = await img.boundingBox();
  if (!box) throw new Error("no image box");
  // 四辺とも 24px 以上の背景が残る
  expect(box.x).toBeGreaterThanOrEqual(24 - 0.5);
  expect(box.y).toBeGreaterThanOrEqual(24 - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(390 - 24 + 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(844 - 24 + 0.5);
  // 元の大きさではドラッグしても動かない（背景が隠れない）
  await page.mouse.move(195, 422);
  await page.mouse.down();
  await page.mouse.move(195, 120, { steps: 6 });
  await page.mouse.up();
  await expect(viewer(page)).toBeVisible();
  expect((await img.boundingBox())?.y).toBeCloseTo(box.y, 0);

  // 背景の余白（上の 24px）をクリックすると閉じる
  await page.mouse.click(195, 12);
  await expect(viewer(page)).toHaveCount(0);
  await expect(imageButton(page)).toBeFocused();
});

test("ルームの画像の合計が上限に達したら、主催者画面に理由を出す", async ({ page, request }) => {
  const { roomId, adminToken } = await createRoom(request);
  await page.route(
    (url) => url.pathname === `/api/rooms/${roomId}/rounds/1/image`,
    (route) => route.fulfill({ status: 507, contentType: "application/json", body: '{"error":"storage_full"}' }),
  );
  await page.goto(adminPath(roomId, adminToken));
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".image-error")).toHaveText(
    "このルームの画像の合計が上限（30MB）に達したため、これ以上画像を追加できません",
  );
  const errors = (page as typeof page & { __errors?: string[] }).__errors ?? [];
  const rest = errors.filter((e) => !e.includes("status of 507"));
  errors.splice(0, errors.length, ...rest);
});
