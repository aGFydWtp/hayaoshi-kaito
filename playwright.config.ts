import { defineConfig } from "@playwright/test";

// 画面の E2E テスト（Chromium のみ）。既定ではビルドしてローカルの wrangler dev を起動し、その上で動かす。
// 既に起動しているサーバーに向けるときは E2E_BASE_URL を指定する（webServer は起動しない）。
const PORT = Number(process.env.E2E_PORT ?? 8799);
const externalBaseURL = process.env.E2E_BASE_URL;
const baseURL = externalBaseURL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [["list"]],
  // スクリーンショットの比較画像は OS ごとに分ける（フォントの描画が OS で異なる）
  snapshotPathTemplate: "{testDir}/__screenshots__/{platform}/{projectName}/{arg}{ext}",
  use: {
    baseURL,
    browserName: "chromium",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    // 主催者 URL（トークン入り）がトレースや動画に残らないよう、記録はしない
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    {
      name: "mobile-390",
      use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    },
    {
      name: "desktop-1440",
      use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
  ],
  webServer: externalBaseURL
    ? undefined
    : {
        // 既定は本番と同じビルド結果（dist/）を wrangler dev で動かす。開発サーバーで確かめるときは
        // E2E_SERVER=dev（vite dev）にする
        command:
          process.env.E2E_SERVER === "dev"
            ? `pnpm exec vite dev --port ${PORT} --strictPort --host localhost`
            : `pnpm exec vite build --logLevel warn && pnpm exec wrangler dev --port ${PORT} --ip localhost`,
        url: baseURL,
        reuseExistingServer: false,
        timeout: 120_000,
        stdout: "ignore",
        stderr: "pipe",
      },
});
