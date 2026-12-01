// デプロイ前の確認: ビルド結果（dist/）があり、ソースより新しいこと。pnpm release が wrangler deploy の前に呼ぶ。
// 古いビルド結果のままデプロイすると、画面や Worker の変更が反映されない（wrangler deploy 単体はビルドしない）。
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const OUTPUTS = ["dist/client/index.html", "dist/hayaoshi_kaito/index.js", "dist/hayaoshi_kaito/wrangler.json"];
const SOURCES = ["src", "client", "public", "index.html", "vite.config.ts", "wrangler.jsonc", "package.json"];

function newestMtime(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const name of readdirSync(path)) max = Math.max(max, newestMtime(join(path, name)));
  return max;
}

function fail(message) {
  console.error(`check-build: ${message}`);
  console.error("check-build: デプロイは pnpm release（ビルドしてからデプロイ）で行ってください。");
  process.exit(1);
}

let oldestOutput = Infinity;
for (const out of OUTPUTS) {
  const st = statSync(out, { throwIfNoEntry: false });
  if (!st) fail(`${out} がありません。ビルドされていません。`);
  oldestOutput = Math.min(oldestOutput, st.mtimeMs);
}
const newestSource = Math.max(...SOURCES.map(newestMtime));
if (newestSource > oldestOutput) fail("ビルド結果（dist/）がソースより古いです。");
console.log("check-build: dist/ はソースより新しい");
