import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin, runnerImport } from "vite";

const JSX = { runtime: "automatic", importSource: "preact" } as const;
const PRERENDER_SCRIPT = fileURLToPath(new URL("./client/top/prerender.tsx", import.meta.url));
const MOUNT = '<main id="app" class="top-main"></main>';

/** client/top/prerender.tsx を Node で読み込んで #app の中身の HTML を作る。読み込んだファイルの一覧も返す */
async function renderTop(): Promise<{ html: string; dependencies: string[] }> {
  const { module, dependencies } = await runnerImport<{ prerender: () => string }>(PRERENDER_SCRIPT, {
    configFile: false,
    logLevel: "error",
    oxc: { jsx: JSX },
  });
  return { html: module.prerender(), dependencies: [PRERENDER_SCRIPT, ...dependencies] };
}

/**
 * トップ画面の #app の中身を HTML に書き出す（開発・ビルドとも）。
 * 使い方の見本のアニメーションが読み込み時から同時に始まり、JS が届く前でも内容が見えるようにする。
 * 書き出しは Node で client/top/prerender.tsx を読み込んで行うので、画面の JS には何も足さない。
 * 開発サーバーでは結果を覚えておき、読み込んだファイルのどれかが変わったときだけ作り直す
 */
function prerenderTop(): Plugin {
  let cached: Promise<{ html: string; dependencies: Set<string> }> | null = null;
  const render = () => renderTop().then(({ html, dependencies }) => ({ html, dependencies: new Set(dependencies) }));
  return {
    name: "hayaoshi:prerender-top",
    configureServer(server) {
      const invalidate = async (file: string) => {
        if (!cached) return;
        const { dependencies } = await cached.catch(() => ({ dependencies: new Set<string>([file]) }));
        if (dependencies.has(file)) cached = null;
      };
      server.watcher.on("change", invalidate);
      server.watcher.on("unlink", invalidate);
    },
    async transformIndexHtml(html, ctx) {
      if (!html.includes(MOUNT)) throw new Error(`index.html に ${MOUNT} がありません`);
      let rendered: string;
      if (ctx.server) {
        cached ??= render();
        const current = cached;
        // 失敗したときは覚えずに次の読み込みで作り直す
        rendered = (
          await current.catch((e) => {
            if (cached === current) cached = null;
            throw e;
          })
        ).html;
      } else {
        rendered = (await renderTop()).html;
      }
      return html.replace(MOUNT, MOUNT.replace("></main>", `>${rendered}</main>`));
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
