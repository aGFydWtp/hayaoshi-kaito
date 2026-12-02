import { expect, type Page, test } from "@playwright/test";
import { adminNames, adminPath, createRoom, expectNoPageErrors, participantPath, watchPage } from "./helpers";
import { HostClient, ParticipantClient } from "./host";
import { frameType, SocketProxy } from "./socket";

// 主催者画面の、移行で壊れやすい振る舞いを固定する（ルーム設定のダイアログ・ポップオーバー、判定ボタンのフォーカス、
// 問題切替、切断中の操作、公開の確認など）。参加者は Node の WebSocket で参加・送信する（tests/e2e/host.ts）

const WIDE = 960;
const RECONNECTING = "接続が切れました。再接続しています…";

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const clients: Array<{ close(): void }> = [];

test.beforeEach(async ({ page }) => {
  await watchPage(page);
});

test.afterEach(async ({ page }) => {
  for (const c of clients.splice(0)) c.close();
  expectNoPageErrors(page);
});

function isWide(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) >= WIDE;
}

async function openAdmin(page: Page, request: Parameters<typeof createRoom>[0], opts: { proxy?: boolean } = {}) {
  const room = await createRoom(request);
  const proxy = opts.proxy ? await SocketProxy.attach(page) : null;
  await page.goto(adminPath(room.roomId, room.adminToken));
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  return { ...room, proxy };
}

async function participant(baseURL: string | undefined, roomId: string, name: string): Promise<ParticipantClient> {
  const p = await ParticipantClient.join(baseURL ?? "", roomId, name);
  clients.push(p);
  return p;
}

const settingsButton = (page: Page) => page.getByRole("button", { name: "ルーム設定" });
const settings = (page: Page) => page.locator("#settings");
const picker = (page: Page) => page.getByLabel("表示する問題");

/** 設定が開いている形（modal: showModal のダイアログ、popover: ポップオーバー、closed） */
async function settingsMode(page: Page): Promise<"modal" | "popover" | "closed"> {
  return page.evaluate(() => {
    const d = document.getElementById("settings") as HTMLDialogElement;
    if (d.matches(":modal")) return "modal";
    if (d.matches(":popover-open")) return "popover";
    return d.open ? "modal" : "closed";
  });
}

async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeHidden();
}

test("ルーム設定は狭い画面では全画面のモーダル、960px 以上ではポップオーバーで開き、閉じるとフォーカスを戻す", async ({
  page,
  request,
}) => {
  const { roomId } = await openAdmin(page, request);
  const button = settingsButton(page);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toHaveAttribute("aria-haspopup", "dialog");
  await button.click();
  await expect(settings(page)).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const dialog = page.getByRole("dialog", { name: "ルーム設定" });
  await expect(dialog.getByLabel("参加者 URL")).toHaveValue(new RegExp(`/r/${roomId}$`));

  if (isWide(page)) {
    expect(await settingsMode(page)).toBe("popover");
    await expect(button).toHaveAttribute("popovertarget", "settings");
    await expect(dialog.getByLabel("参加者 URL")).toBeFocused();
    await expect(dialog.getByRole("button", { name: "閉じる" })).toBeHidden();
    // 外側を押しても閉じる
    await page.locator("h1").click();
    await expect(settings(page)).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    // 設定ボタンでもう一度開いて閉じる（閉じてすぐ開く、にならない）
    await button.click();
    expect(await settingsMode(page)).toBe("popover");
    await button.click();
    await expect(settings(page)).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
  } else {
    expect(await settingsMode(page)).toBe("modal");
    await expect(button).not.toHaveAttribute("popovertarget", /.*/);
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(settings(page)).toBeHidden();
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();
  }

  // Esc でも閉じ、フォーカスは設定ボタンに戻る
  await button.click();
  await expect(settings(page)).toBeVisible();
  await closeSettings(page);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(button).toBeFocused();
});

test("開いたまま画面幅が 960px をまたぐと閉じ、次は新しい幅に合った形で開く", async ({ page, request }) => {
  await openAdmin(page, request);
  const button = settingsButton(page);
  const start = page.viewportSize() ?? { width: 390, height: 844 };
  const other = isWide(page) ? { width: 390, height: 844 } : { width: 1440, height: 900 };

  await button.click();
  expect(await settingsMode(page)).toBe(isWide(page) ? "popover" : "modal");
  await page.setViewportSize(other);
  await expect(settings(page)).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // 位置の指定（フォールバックの top・right）を残さない
  await expect.poll(() => settings(page).evaluate((d) => [d.style.top, d.style.right])).toEqual(["", ""]);

  await button.click();
  expect(await settingsMode(page)).toBe(other.width >= WIDE ? "popover" : "modal");
  await closeSettings(page);
  await page.setViewportSize(start);
});

test("CSS のアンカー配置が使えないブラウザでは、ポップオーバーを設定ボタンの下・右寄せに置き、閉じたら位置を消す", async ({
  page,
  request,
}) => {
  test.skip(!isWide(page), "ポップオーバーは 960px 以上だけ");
  await page.addInitScript(() => {
    const original = CSS.supports.bind(CSS);
    const fake = (...args: [string, string?]) =>
      String(args[0]).includes("anchor") ? false : (original as (...a: unknown[]) => boolean)(...args);
    Object.defineProperty(CSS, "supports", { value: fake, configurable: true, writable: true });
  });
  await openAdmin(page, request);
  expect(await page.evaluate(() => CSS.supports("anchor-name: --settings"))).toBe(false);
  const button = settingsButton(page);
  await button.click();
  expect(await settingsMode(page)).toBe("popover");
  // 位置は開いたあとの toggle イベントで決める
  await expect.poll(() => settings(page).evaluate((d) => d.style.top)).not.toBe("");
  const pos = await page.evaluate(() => {
    const b = document.getElementById("settings-open")?.getBoundingClientRect();
    const d = document.getElementById("settings") as HTMLElement;
    return {
      top: d.style.top,
      right: d.style.right,
      expectedTop: `${Math.round((b?.bottom ?? 0) + 12)}px`,
      expectedRight: `${Math.max(16, Math.round(document.documentElement.clientWidth - (b?.right ?? 0)))}px`,
    };
  });
  expect(pos.top).toBe(pos.expectedTop);
  expect(pos.right).toBe(pos.expectedRight);
  await closeSettings(page);
  await expect.poll(() => settings(page).evaluate((d) => [d.style.top, d.style.right])).toEqual(["", ""]);
});

test("判定ボタンにフォーカスしたまま回答が届いても、同じ回答の同じボタンにフォーカスを保つ", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId } = await openAdmin(page, request);
  const a = await participant(baseURL, roomId, "参加者A");
  const b = await participant(baseURL, roomId, "参加者B");
  await a.submit("Aの回答");
  await expect(adminNames(page)).toHaveText(["参加者A"]);
  const maruA = page.getByRole("button", { name: "○（正解） 参加者A" });
  await maruA.focus();
  await b.submit("Bの回答");
  await expect(adminNames(page)).toHaveText(["参加者A", "参加者B"]);
  await expect(maruA).toBeFocused();
  const focused = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return { seq: el.dataset.seq, mark: el.dataset.mark };
  });
  expect(focused.mark).toBe("correct");
  // 判定してもフォーカスを保つ（押したボタンの一覧も作り直される）
  await page.keyboard.press("Enter");
  await expect(maruA).toHaveAttribute("aria-pressed", "true");
  await expect(maruA).toBeFocused();
});

test("○・×・クリアの判定は aria-pressed で示し、押し直しで切り替わる", async ({ page, request, baseURL }) => {
  const { roomId } = await openAdmin(page, request);
  const a = await participant(baseURL, roomId, "参加者A");
  await a.submit("伊能忠敬");
  const maru = page.getByRole("button", { name: "○（正解） 参加者A" });
  const batsu = page.getByRole("button", { name: "×（不正解） 参加者A" });
  const clear = page.getByRole("button", { name: "クリア 参加者A" });
  await expect(clear).toHaveAttribute("aria-pressed", "true");
  await expect(clear).toHaveClass(/active/);
  await expect(maru).toHaveAttribute("aria-pressed", "false");
  await maru.click();
  await expect(maru).toHaveAttribute("aria-pressed", "true");
  await expect(clear).toHaveAttribute("aria-pressed", "false");
  await expect(clear).not.toHaveClass(/active/);
  await batsu.click();
  await expect(batsu).toHaveAttribute("aria-pressed", "true");
  await expect(maru).toHaveAttribute("aria-pressed", "false");
  await clear.click();
  await expect(clear).toHaveAttribute("aria-pressed", "true");
  await expect(batsu).toHaveAttribute("aria-pressed", "false");
});

test("回答の公開は確認で「キャンセル」なら公開せず、了承すると公開して次の問題へ進める", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId } = await openAdmin(page, request);
  const a = await participant(baseURL, roomId, "参加者A");
  await a.submit("伊能忠敬");
  const publish = page.getByRole("button", { name: "回答を公開" });
  const next = page.getByRole("button", { name: "次の問題" });

  page.once("dialog", (d) => void d.dismiss());
  await publish.click();
  await page.waitForTimeout(300);
  await expect(publish).toBeEnabled();
  await expect(next).toBeDisabled();

  page.once("dialog", (d) => void d.accept());
  await publish.click();
  await expect(publish).toBeDisabled();
  await expect(next).toBeEnabled();

  await next.click();
  await expect(page.locator(".round-picker-label")).toHaveText("第2問");
  await expect(page.locator(".count")).toHaveText("回答数: 0");
  await expect(publish).toBeEnabled();
  await expect(next).toBeDisabled();
  await expect(picker(page).locator("option")).toHaveText(["第1問", "第2問（現在）"]);
});

test("問題切替: 選んだ問題の回答を出し、選択肢と（現在）は問題が増えると作り直す", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId, adminToken } = await openAdmin(page, request);
  const host = await HostClient.connect(baseURL ?? "", roomId, adminToken);
  clients.push(host);
  const a = await participant(baseURL, roomId, "参加者A");
  await a.submit("第1問の回答");
  await host.publish();
  host.send({ type: "next_question", fromRound: 1 });
  await expect(picker(page).locator("option")).toHaveText(["第1問", "第2問（現在）"]);
  await expect(picker(page)).toHaveValue("2");
  await host.publish();
  host.send({ type: "next_question", fromRound: 2 });
  await expect(picker(page).locator("option")).toHaveText(["第1問", "第2問", "第3問（現在）"]);

  await picker(page).selectOption("1");
  await expect(page.locator(".round-picker-label")).toHaveText("第1問");
  await expect(page.locator(".count")).toHaveText("回答数: 1");
  await expect(adminNames(page)).toHaveText(["参加者A"]);
  // 公開・次の問題は現在の問題（第3問）に対する操作のまま
  await expect(page.getByRole("button", { name: "回答を公開" })).toBeEnabled();
});

test("問題切替の応答を待つ間に別の state が届いても、選んだ問題に戻さない。応答がなければ 3 秒で元に戻す", async ({
  page,
  request,
  baseURL,
}) => {
  const room = await createRoom(request);
  const host = await HostClient.connect(baseURL ?? "", room.roomId, room.adminToken);
  clients.push(host);
  const a = await participant(baseURL, room.roomId, "参加者A");
  await a.submit("第1問の回答");
  await host.publish();
  host.send({ type: "next_question", fromRound: 1 });
  await host.nextState((s) => s.currentRound === 2);

  const proxy = await SocketProxy.attach(page);
  await page.goto(adminPath(room.roomId, room.adminToken));
  await expect(page.locator(".round-picker-label")).toHaveText("第2問");

  // get_round をサーバーに届けないまま、ほかの理由（回答の到着）の state を届ける
  proxy.holdUp = (data) => frameType(data) === "get_round";
  await picker(page).selectOption("1");
  await expect.poll(() => proxy.heldUp.length).toBe(1);
  await a.submit("第2問の回答");
  await expect(page.locator(".count")).toHaveText("回答数: 1");
  await expect(page.locator(".round-picker-label")).toHaveText("第2問");
  await expect(picker(page)).toHaveValue("1");
  // 応答が届けば選んだ問題を表示する
  proxy.releaseUp();
  await expect(page.locator(".round-picker-label")).toHaveText("第1問");
  await expect(picker(page)).toHaveValue("1");

  // 応答が届かなければ 3 秒で表示中の問題に戻す
  proxy.holdUp = (data) => frameType(data) === "get_round";
  await picker(page).selectOption("2");
  await expect(picker(page)).toHaveValue("2");
  await expect(picker(page)).toHaveValue("1", { timeout: 5_000 });
  await expect(page.locator(".round-picker-label")).toHaveText("第1問");
});

test("問題切替はアクセシビリティツリーに combobox として出て、キーボードで操作でき、フォーカスの枠を出す", async ({
  page,
  request,
  baseURL,
}) => {
  const { roomId, adminToken } = await openAdmin(page, request);
  const host = await HostClient.connect(baseURL ?? "", roomId, adminToken);
  clients.push(host);
  await host.publish();
  host.send({ type: "next_question", fromRound: 1 });
  await expect(page.locator(".round-picker-label")).toHaveText("第2問");

  // 見た目の箱に重ねた透明なネイティブの select。名前付きの combobox として読み上げ・操作の対象になる
  const combobox = page.getByRole("combobox", { name: "表示する問題" });
  await expect(combobox).toBeVisible();
  await expect(combobox).toBeEnabled();
  const hidden = await combobox.evaluate((el) => {
    const chain: Element[] = [];
    for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
    return chain.some(
      (e) =>
        e.getAttribute("aria-hidden") === "true" ||
        getComputedStyle(e).display === "none" ||
        getComputedStyle(e).visibility === "hidden",
    );
  });
  expect(hidden).toBe(false);
  const snapshot = await page.locator(".board-bar").ariaSnapshot();
  expect(snapshot).toContain('combobox "表示する問題"');

  // Tab でたどり着き、フォーカスの枠を出す
  await page.locator("h1").click();
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    if (await combobox.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(combobox).toBeFocused();
  const outline = await page.locator(".round-picker").evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).toBe("solid");

  // 矢印キーで問題を切り替える。macOS の PC 表示では矢印キーでブラウザの一覧が開き（テストからは操作できない）、
  // 値は変わらないので、その場合は一覧を閉じてから選択で確かめる（どちらもネイティブの select の振る舞い）
  await page.keyboard.press("ArrowUp");
  if ((await combobox.inputValue()) !== "1") {
    await page.keyboard.press("Escape");
    await combobox.selectOption("1");
  }
  await expect(combobox).toHaveValue("1");
  await expect(page.locator(".round-picker-label")).toHaveText("第1問");
  await expect(combobox).toBeFocused();
});

test("切断中は問題の操作・判定・設定を押せなくし、再接続したら戻す", async ({ page, request, baseURL }) => {
  const room = await createRoom(request);
  const a = await participant(baseURL, room.roomId, "参加者A");
  await a.submit("伊能忠敬");
  const proxy = await SocketProxy.attach(page);
  await page.clock.install();
  await page.goto(adminPath(room.roomId, room.adminToken));
  await page.clock.runFor(100);
  await expect(page.locator(".count")).toHaveText("回答数: 1");
  const publish = page.getByRole("button", { name: "回答を公開" });
  const resubmit = page.locator("#allow-resubmit");
  const reset = page.locator("#reset-rounds");
  const marks = page.locator("#app .mark-button");
  const maruA = page.getByRole("button", { name: "○（正解） 参加者A" });
  await expect(publish).toBeEnabled();
  await expect(picker(page)).toBeEnabled();
  await expect(resubmit).toBeEnabled();
  await expect(reset).toBeEnabled();
  await expect(marks).toHaveCount(3);
  for (const m of await marks.all()) await expect(m).toBeEnabled();
  // 判定ボタンにフォーカスしたまま切れる
  await maruA.focus();

  proxy.drop();
  await expect(page.locator("#status")).toHaveText(RECONNECTING);
  await expect(publish).toBeDisabled();
  await expect(page.getByRole("button", { name: "次の問題" })).toBeDisabled();
  await expect(picker(page)).toBeDisabled();
  await expect(resubmit).toBeDisabled();
  await expect(reset).toBeDisabled();
  for (const m of await marks.all()) await expect(m).toBeDisabled();
  // 一覧は切断前のまま見える
  await expect(adminNames(page)).toHaveText(["参加者A"]);

  await page.clock.runFor(1_000);
  await expect.poll(() => proxy.connections).toBe(2);
  await expect(page.locator("#status")).toBeHidden();
  await expect(publish).toBeEnabled();
  await expect(picker(page)).toBeEnabled();
  await expect(resubmit).toBeEnabled();
  await expect(reset).toBeEnabled();
  for (const m of await marks.all()) await expect(m).toBeEnabled();
  // 切断で外れたフォーカスは、押せるようになった同じ判定ボタンに戻す
  await expect(maruA).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(maruA).toHaveAttribute("aria-pressed", "true");
  await expect(maruA).toBeFocused();
});

test("送り直しの設定はサーバーの値を表示し、変えると参加者に届く", async ({ page, request, baseURL }) => {
  const { roomId, adminToken } = await openAdmin(page, request);
  const host = await HostClient.connect(baseURL ?? "", roomId, adminToken);
  clients.push(host);
  await settingsButton(page).click();
  const select = page.getByLabel("回答の送り直し");
  // 新しいルームは「許可」で始まる
  await expect(select).toHaveValue("1");
  await expect(select).toHaveAttribute("aria-describedby", "resubmit-hint");
  await expect(page.locator("#resubmit-hint")).toHaveText("許可すると、送り直した回答は最後尾に並びます");
  await select.selectOption("0");
  await host.nextState((s) => s.allowResubmit === false);
  // ほかの主催者画面での変更も反映する
  await host.setAllowResubmit(true);
  await expect(select).toHaveValue("1");
  await closeSettings(page);
});

test("ルーム設定で参加者 URL をコピーし、QR コードをコピー・保存できる", async ({ page, request, baseURL }) => {
  const { roomId } = await openAdmin(page, request);
  await settingsButton(page).click();
  const dialog = page.getByRole("dialog", { name: "ルーム設定" });
  await dialog.getByRole("button", { name: "URL をコピー" }).click();
  await expect(page.locator("#copy-participant-status")).toHaveText("コピーしました");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${baseURL}${participantPath(roomId)}`);

  await expect(dialog.getByRole("heading", { name: "QRコード" })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "参加者用URLのQRコード" })).toBeVisible();
  await dialog.getByRole("button", { name: "QRコードをコピー" }).click();
  await expect(dialog.locator(".qr-status")).toHaveText("コピーしました");
  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "QRコードを保存" }).click();
  expect((await downloadPromise).suggestedFilename()).toBe(`hayaoshi-room-${roomId}-qr.png`);
  await closeSettings(page);
});

test("主催者 URL のトークンが違えば知らせを出し、再接続しない（4401）", async ({ page, request }) => {
  const { roomId } = await createRoom(request);
  let connections = 0;
  // 開発サーバーの HMR の WebSocket は数えない
  page.on("websocket", (ws) => {
    if (ws.url().includes("/api/rooms/")) connections++;
  });
  await page.goto(adminPath(roomId, "x".repeat(43)));
  await expect(page.locator("#app .error")).toHaveText("主催者 URL が無効です");
  await page.waitForTimeout(1500);
  expect(connections).toBe(1);
  await expect(page.locator(".board-bar")).toHaveCount(0);
});

test("主催者 URL にトークンがなければ接続せずに知らせを出す", async ({ page, request }) => {
  const { roomId } = await createRoom(request);
  let connections = 0;
  // 開発サーバーの HMR の WebSocket は数えない
  page.on("websocket", (ws) => {
    if (ws.url().includes("/api/rooms/")) connections++;
  });
  await page.goto(`/r/${roomId}/admin`);
  await expect(page.locator("#app .error")).toHaveText("主催者 URL が無効です");
  await page.waitForTimeout(500);
  expect(connections).toBe(0);
});

test("見た目（回答の一覧・ルーム設定）", async ({ page, request, baseURL }) => {
  const { roomId } = await openAdmin(page, request);
  const a = await participant(baseURL, roomId, "高橋 健太");
  const b = await participant(baseURL, roomId, "佐藤 美咲");
  await a.submit("伊能忠敬");
  await b.submit("間宮林蔵\n（2 行目）");
  await page.getByRole("button", { name: "○（正解） 高橋 健太" }).click();
  await expect(page.getByRole("button", { name: "○（正解） 高橋 健太" })).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("admin-board.png", { fullPage: true });

  await settingsButton(page).click();
  await expect(settings(page)).toBeVisible();
  // URL と QR は毎回変わるので隠して比べる
  const mask = [page.locator("#participant-url"), page.locator("#settings canvas")];
  await expect(page).toHaveScreenshot(isWide(page) ? "admin-settings-popover.png" : "admin-settings-dialog.png", {
    mask,
  });
  await closeSettings(page);
});
