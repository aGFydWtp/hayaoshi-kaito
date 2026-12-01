import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  type TestInfo,
} from "@playwright/test";

/** API でルームを作る（画面を通さずに参加者・主催者の画面を開くため） */
export async function createRoom(request: APIRequestContext): Promise<{ roomId: string; adminToken: string }> {
  const res = await request.post("/api/rooms");
  expect(res.status()).toBe(201);
  return (await res.json()) as { roomId: string; adminToken: string };
}

export function participantPath(roomId: string): string {
  return `/r/${roomId}`;
}

/** 主催者画面のパス。トークンはフラグメントに置く（サーバーには送られない） */
export function adminPath(roomId: string, adminToken: string): string {
  return `/r/${roomId}/admin#${adminToken}`;
}

/**
 * テストのプロジェクト設定（画面幅など）と同じ設定で、別の端末にあたる新しいコンテキストを作る。
 * browser.newContext() は設定の use を引き継がないため、明示的に渡す
 */
export async function newDevice(
  browser: Browser,
  testInfo: TestInfo,
): Promise<{ context: BrowserContext; page: Page }> {
  const use = testInfo.project.use;
  const context = await browser.newContext({
    baseURL: use.baseURL,
    viewport: use.viewport,
    deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    locale: use.locale,
    timezoneId: use.timezoneId,
  });
  const page = await context.newPage();
  await watchPage(page);
  return { context, page };
}

/**
 * CSP 違反・ページのエラーを集める。テストの最後に expectNoPageErrors で空であることを確かめる
 */
export async function watchPage(page: Page): Promise<void> {
  const errors: string[] = [];
  (page as Page & { __errors?: string[] }).__errors = errors;
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
}

export function expectNoPageErrors(page: Page): void {
  const errors = (page as Page & { __errors?: string[] }).__errors ?? [];
  expect(errors).toEqual([]);
}

/** 参加者として名前を登録し、回答欄が出るまで待つ */
export async function join(
  page: Page,
  roomId: string,
  name: string,
  /** 時計を止めているテストで、読み込みのあとに時間を進める（画面の初期化のタイマーを動かす） */
  afterLoad?: () => Promise<void>,
): Promise<void> {
  await page.goto(participantPath(roomId));
  await afterLoad?.();
  const input = page.getByLabel("名前", { exact: true });
  await input.fill(name);
  await page.getByRole("button", { name: "参加", exact: true }).click();
  await expect(page.locator("#me-name")).toHaveText(name);
  await expect(page.getByLabel("回答", { exact: true })).toBeVisible();
}

/** 回答を送り、「送信しました」まで待つ */
export async function submitAnswer(page: Page, answer: string): Promise<void> {
  await page.getByLabel("回答", { exact: true }).fill(answer);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".done")).toHaveText("送信しました");
}

/** 主催者画面の回答一覧の名前（到着順） */
export function adminNames(page: Page) {
  return page.locator("#app .answers li .name");
}
