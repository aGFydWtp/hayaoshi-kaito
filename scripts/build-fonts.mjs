// BIZ UDPGothic（400 / 700）を @fontsource/biz-udpgothic から public/fonts/biz-udpgothic/ へ書き出す。
// Google Fonts と同じ unicode-range の分割（日本語は 120 個ほどの小さな woff2）をそのまま使うので、
// ブラウザは画面に出ている文字を含むファイルだけを取りにいく（回答にどんな漢字が来ても表示できる）。
// 実行: pnpm fonts（生成物はコミットする）
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const pkgDir = path.dirname(require.resolve("@fontsource/biz-udpgothic/package.json"));
const { version } = JSON.parse(await readFile(path.join(pkgDir, "package.json"), "utf8"));
const outDir = path.join(root, "public", "fonts", "biz-udpgothic");
const WEIGHTS = [400, 700];

// 前回の生成物を消してから書き出す（不要になったファイルを残さない）
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const FACE = /@font-face\s*\{([\s\S]*?)\}/g;
const faces = [];
const files = new Set();
for (const weight of WEIGHTS) {
  const css = await readFile(path.join(pkgDir, `${weight}.css`), "utf8");
  for (const [, body] of css.matchAll(FACE)) {
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(body)?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1];
    if (!file || !range) throw new Error(`unexpected @font-face in ${weight}.css: ${body}`);
    files.add(file);
    faces.push(
      [
        "@font-face {",
        '  font-family: "BIZ UDPGothic";',
        "  font-style: normal;",
        `  font-weight: ${weight};`,
        "  font-display: swap;",
        `  src: url("./${file}") format("woff2");`,
        `  unicode-range: ${range.trim()};`,
        "}",
      ].join("\n"),
    );
  }
}

for (const file of files) await copyFile(path.join(pkgDir, "files", file), path.join(outDir, file));
await copyFile(path.join(pkgDir, "LICENSE"), path.join(outDir, "OFL.txt"));

const header = `/* BIZ UDPGothic 400 / 700（SIL OFL 1.1、OFL.txt）。@fontsource/biz-udpgothic ${version} から scripts/build-fonts.mjs で生成。手で編集しない */\n`;
await writeFile(path.join(outDir, "biz-udpgothic.css"), `${header}${faces.join("\n")}\n`);

const written = await readdir(outDir);
console.log(`wrote ${faces.length} @font-face rules, ${files.size} woff2 files (${written.length} files in ${path.relative(root, outDir)})`);
