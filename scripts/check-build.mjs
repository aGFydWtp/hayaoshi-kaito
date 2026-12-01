// デプロイ前の確認: ビルド結果（dist/）があり、ソースより新しいこと。pnpm release が wrangler deploy の前に呼ぶ。
// 古いビルド結果のままデプロイすると、画面や Worker の変更が反映されない（wrangler deploy 単体はビルドしない）。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// vite build は、wrangler deploy に使わせる設定（dist/<Worker 名>/wrangler.json）の場所をここに書く
const REDIRECT = ".wrangler/deploy/config.json";
const SOURCES = ["src", "client", "public", "index.html", "vite.config.ts", "wrangler.jsonc", "package.json"];

function fail(message) {
  console.error(`check-build: ${message}`);
  console.error("check-build: デプロイは pnpm release（ビルドしてからデプロイ）で行ってください。");
  process.exit(1);
}

function mtime(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) fail(`${path} がありません。ビルドされていません。`);
  return st.mtimeMs;
}

function newestMtime(path) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return 0;
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const name of readdirSync(path)) max = Math.max(max, newestMtime(join(path, name)));
  return max;
}

let configPath;
try {
  configPath = resolve(dirname(REDIRECT), JSON.parse(readFileSync(REDIRECT, "utf8")).configPath);
} catch {
  fail(`${REDIRECT} がありません。ビルドされていません。`);
}
const config = JSON.parse(readFileSync(configPath, "utf8"));
const outputs = [
  configPath,
  resolve(dirname(configPath), config.main),
  join(resolve(dirname(configPath), config.assets.directory), "index.html"),
];
const oldestOutput = Math.min(...outputs.map(mtime));
const newestSource = Math.max(...SOURCES.map(newestMtime));
if (newestSource > oldestOutput) fail("ビルド結果（dist/）がソースより古いです。");
console.log("check-build: dist/ はソースより新しい");
