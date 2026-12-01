// BIZ UDPGothic（400 / 700）を @fontsource/biz-udpgothic から public/fonts/biz-udpgothic/ へ書き出す。
// Google Fonts と同じ unicode-range の分割（日本語は 120 個ほどの小さな woff2）をそのまま使うので、
// ブラウザは画面に出ている文字を含むファイルだけを取りにいく（回答にどんな漢字が来ても表示できる）。
// あわせて、ロゴの文字（ヘッダの h1）だけを IBM Plex Sans JP Bold からサブセット化して
// public/fonts/ibm-plex-sans-jp/ に書き出し、style.css の生成ブロックに @font-face を書き込む。
// 実行: pnpm fonts（生成物はコミットする）。サブセット化に fontTools（pyftsubset）と brotli を使う:
//   python3 -m venv .venv && .venv/bin/pip install fonttools brotli && PYTHON=.venv/bin/python pnpm fonts
import { execFileSync } from "node:child_process";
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

// ------------------------------------------------------------------
// ロゴの文字（IBM Plex Sans JP Bold のサブセット）
// ------------------------------------------------------------------

const publicDir = path.join(root, "public");
const htmlFiles = (await readdir(publicDir)).filter((f) => f.endsWith(".html")).sort();
const brandChars = new Set();
for (const f of htmlFiles) {
  const html = await readFile(path.join(publicDir, f), "utf8");
  for (const [, text] of html.matchAll(/<h1>([^<]*)<\/h1>/g)) for (const ch of text) if (ch.trim()) brandChars.add(ch);
}
if (brandChars.size === 0) throw new Error("no <h1> brand text found in public/*.html");
const chars = [...brandChars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
const unicodeRange = chars.map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase()}`).join(", ");

const plexDir = path.dirname(require.resolve("@fontsource/ibm-plex-sans-jp/package.json"));
const plexVersion = JSON.parse(await readFile(path.join(plexDir, "package.json"), "utf8")).version;
const wordmarkDir = path.join(publicDir, "fonts", "ibm-plex-sans-jp");
const wordmarkFile = "ibm-plex-sans-jp-wordmark-700.woff2";
await rm(wordmarkDir, { recursive: true, force: true });
await mkdir(wordmarkDir, { recursive: true });
execFileSync(process.env.PYTHON || "python3", [
  "-m", "fontTools.subset",
  path.join(plexDir, "files", "ibm-plex-sans-jp-japanese-700-normal.woff2"),
  `--text=${chars.join("")}`,
  "--flavor=woff2",
  `--output-file=${path.join(wordmarkDir, wordmarkFile)}`,
], { stdio: "inherit" });
await copyFile(path.join(plexDir, "LICENSE"), path.join(wordmarkDir, "OFL.txt"));

const wordmarkCss = [
  `/* BEGIN wordmark: scripts/build-fonts.mjs が生成（@fontsource/ibm-plex-sans-jp ${plexVersion}、SIL OFL 1.1）。手で編集しない */`,
  "/* ロゴの文字（ヘッダの h1）だけを含む IBM Plex Sans JP Bold のサブセット */",
  "@font-face {",
  '  font-family: "IBM Plex Sans JP Wordmark";',
  "  font-style: normal;",
  "  font-weight: 700;",
  "  font-display: swap;",
  `  src: url("/fonts/ibm-plex-sans-jp/${wordmarkFile}") format("woff2");`,
  `  unicode-range: ${unicodeRange};`,
  "}",
  "/* END wordmark */",
].join("\n");
const stylePath = path.join(publicDir, "style.css");
const style = await readFile(stylePath, "utf8");
const BLOCK = /\/\* BEGIN wordmark:[\s\S]*?\/\* END wordmark \*\//;
if (!BLOCK.test(style)) throw new Error("style.css has no BEGIN wordmark / END wordmark block");
await writeFile(stylePath, style.replace(BLOCK, wordmarkCss));
console.log(`wrote wordmark subset (${chars.join("")}) to ${path.relative(root, wordmarkDir)}`);
