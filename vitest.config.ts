import { existsSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// 静的アセットは wrangler.jsonc の assets.directory（Vite のビルド結果 dist/client）から配信する。
// ビルドしないまま vitest を直接動かすと、画面の配信のテストがわかりにくい形で落ちるので、先に止める
if (!existsSync("dist/client/index.html")) {
  throw new Error(
    "dist/client がありません（未ビルド）。テストは pnpm test で実行してください（vite build してから vitest を動かします）。",
  );
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
