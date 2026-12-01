import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin, runnerImport } from "vite";

const JSX = { runtime: "automatic", importSource: "preact" } as const;
const PRERENDER_SCRIPT = fileURLToPath(new URL("./client/top/prerender.tsx", import.meta.url));
const MOUNT = '<main id="app" class="top-main"></main>';

/**
 * トップ画面の #app の中身を HTML に書き出す（開発・ビルドとも）。
 * 使い方の見本のアニメーションが読み込み時から同時に始まり、JS が届く前でも内容が見えるようにする。
 * 書き出しは Node で client/top/prerender.tsx を読み込んで行うので、画面の JS には何も足さない
 */
function prerenderTop(): Plugin {
  return {
    name: "hayaoshi:prerender-top",
    async transformIndexHtml(html) {
      if (!html.includes(MOUNT)) throw new Error(`index.html に ${MOUNT} がありません`);
      const { module } = await runnerImport<{ prerender: () => string }>(PRERENDER_SCRIPT, {
        configFile: false,
        logLevel: "error",
        oxc: { jsx: JSX },
      });
      return html.replace(MOUNT, MOUNT.replace("></main>", `>${module.prerender()}</main>`));
    },
  };
}

// トップ画面（index.html → client/top/）だけを Vite でビルドする。
// 参加者・主催者画面（public/ の HTML・JS）は publicDir としてそのままコピーし、書き換えない。
// Worker（src/index.ts）は @cloudflare/vite-plugin がビルドし、dist/ に wrangler.json を書き出す。
export default defineConfig({
  oxc: { jsx: JSX },
  build: {
    // modulepreload のポリフィル（とプリロードの補助コード）は入れない。対象のブラウザは対応済み
    modulePreload: false,
  },
  plugins: [prerenderTop(), cloudflare()],
});
