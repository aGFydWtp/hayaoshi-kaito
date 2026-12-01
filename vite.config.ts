import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin, runnerImport } from "vite";

const JSX = { runtime: "automatic", importSource: "preact" } as const;
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Vite でビルドする画面と、ビルド時に HTML へ書き出す中身（mount の要素の中に入れる） */
const PAGES = {
  "index.html": { script: here("./client/top/prerender.tsx"), mount: '<main id="app" class="top-main"></main>' },
  "participant.html": { script: here("./client/participant/prerender.tsx"), mount: '<div id="root"></div>' },
  "admin.html": { script: here("./client/admin/prerender.tsx"), mount: '<div id="root"></div>' },
} as const;
type PageName = keyof typeof PAGES;

/** prerender.tsx を Node で読み込んで中身の HTML を作る。読み込んだファイルの一覧も返す */
async function renderPage(page: PageName): Promise<{ html: string; dependencies: Set<string> }> {
  const { script } = PAGES[page];
  const { module, dependencies } = await runnerImport<{ prerender: () => string }>(script, {
    configFile: false,
    logLevel: "error",
    oxc: { jsx: JSX },
  });
  return { html: module.prerender(), dependencies: new Set([script, ...dependencies]) };
}

/**
 * 画面の中身を HTML に書き出す（開発・ビルドとも）。JS が届く前でも内容が見え、トップ画面の見本のアニメーションは
 * 読み込み時から同時に始まる。書き出しは Node で prerender.tsx を読み込んで行うので、画面の JS には何も足さない。
 * 開発サーバーでは結果を覚えておき、読み込んだファイルのどれかが変わったときだけ作り直す
 */
function prerenderPages(): Plugin {
  const cache = new Map<PageName, Promise<{ html: string; dependencies: Set<string> }>>();
  return {
    name: "hayaoshi:prerender",
    configureServer(server) {
      const invalidate = async (file: string) => {
        for (const [page, entry] of cache) {
          const { dependencies } = await entry.catch(() => ({ dependencies: new Set<string>([file]) }));
          if (dependencies.has(file) && cache.get(page) === entry) cache.delete(page);
        }
      };
      server.watcher.on("change", invalidate);
      server.watcher.on("unlink", invalidate);
    },
    async transformIndexHtml(html, ctx) {
      const page = basename(ctx.filename) as PageName;
      if (!(page in PAGES)) return html;
      const { mount } = PAGES[page];
      if (!html.includes(mount)) throw new Error(`${page} に ${mount} がありません`);
      let rendered: string;
      if (ctx.server) {
        let entry = cache.get(page);
        if (!entry) {
          entry = renderPage(page);
          cache.set(page, entry);
        }
        const current = entry;
        // 失敗したときは覚えずに次の読み込みで作り直す
        rendered = (
          await current.catch((e) => {
            if (cache.get(page) === current) cache.delete(page);
            throw e;
          })
        ).html;
      } else {
        rendered = (await renderPage(page)).html;
      }
      const close = mount.lastIndexOf("</");
      return html.replace(mount, `${mount.slice(0, close)}${rendered}${mount.slice(close)}`);
    },
  };
}

// トップ画面（index.html → client/top/）・参加者画面（participant.html → client/participant/）・
// 主催者画面（admin.html → client/admin/）を Vite でビルドする。public/ は publicDir としてそのままコピーする。
// Worker（src/index.ts）は @cloudflare/vite-plugin がビルドし、dist/ に wrangler.json を書き出す。
export default defineConfig({
  oxc: { jsx: JSX },
  build: {
    // 共通のチャンク（Preact など）は <link rel="modulepreload"> で並行して読み込む。
    // ポリフィル（インラインのコード）は入れない。対象のブラウザは modulepreload に対応済み
    modulePreload: { polyfill: false },
  },
  environments: {
    // 画面（client 環境）の入口。Worker の環境には渡さない
    client: {
      build: {
        rollupOptions: {
          input: Object.fromEntries(Object.keys(PAGES).map((page) => [page.replace(/\.html$/, ""), here(`./${page}`)])),
        },
      },
    },
  },
  plugins: [prerenderPages(), cloudflare()],
});
