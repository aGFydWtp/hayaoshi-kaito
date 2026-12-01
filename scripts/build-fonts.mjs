// 自前で配信するフォントを public/fonts/ に書き出す（生成物はコミットする）。
//
// - BIZ UDPGothic（400 / 700）: @fontsource/biz-udpgothic の unicode-range の分割（日本語は 120 個ほどの
//   小さな woff2）をそのまま使い、ブラウザには画面に出ている文字を含むファイルだけを取りにいかせる
//   （回答にどんな漢字が来ても表示できる）。@font-face は public/fonts/biz-udpgothic/biz-udpgothic.css。
// - IBM Plex Mono（500 / 600、latin）: 数字用。
// - IBM Plex Sans JP Bold: ロゴの文字（public/*.html の h1）だけのサブセット。
// Plex Mono とロゴの @font-face は style.css の生成ブロック（BEGIN fonts 〜 END fonts）に書き込む。
//
// woff2 はファイル名に内容のハッシュ（sha256 の先頭 8 桁）を入れる。内容が変われば URL も変わるので、
// public/_headers で /fonts/*.woff2 を 1 年キャッシュ（immutable）にしても古いフォントが残らない。
// 同じ入力なら同じ名前・同じ内容になる（何度実行しても差分が出ない）。
//
// 実行: pnpm fonts。ロゴのサブセット化に fontTools（pyftsubset）と brotli を使う:
//   python3 -m venv .venv && .venv/bin/pip install fonttools brotli && PYTHON=.venv/bin/python pnpm fonts
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicDir = path.join(root, "public");
const fontsDir = path.join(publicDir, "fonts");
const require = createRequire(import.meta.url);

function packageDir(name) {
  return path.dirname(require.resolve(`${name}/package.json`));
}

async function packageVersion(dir) {
  return JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")).version;
}

/** 出力先を空にして作り直す（不要になったファイルを残さない） */
async function freshDir(dir) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
}

/** woff2 を「元の名前.ハッシュ8桁.woff2」で書き出し、その名前を返す */
async function writeHashed(dir, sourceFile, baseName = path.basename(sourceFile, ".woff2")) {
  const bytes = await readFile(sourceFile);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  const name = `${baseName}.${hash}.woff2`;
  await writeFile(path.join(dir, name), bytes);
  return name;
}

function fontFace({ family, weight, url, range }) {
  return [
    "@font-face {",
    `  font-family: "${family}";`,
    "  font-style: normal;",
    `  font-weight: ${weight};`,
    "  font-display: swap;",
    `  src: url("${url}") format("woff2");`,
    ...(range ? [`  unicode-range: ${range};`] : []),
    "}",
  ].join("\n");
}

// ------------------------------------------------------------------
// BIZ UDPGothic（unicode-range の分割をそのまま使う）
// ------------------------------------------------------------------

const bizPkg = packageDir("@fontsource/biz-udpgothic");
const bizDir = path.join(fontsDir, "biz-udpgothic");
await freshDir(bizDir);

const FACE = /@font-face\s*\{([\s\S]*?)\}/g;
const bizFaces = [];
for (const weight of [400, 700]) {
  const css = await readFile(path.join(bizPkg, `${weight}.css`), "utf8");
  for (const [, body] of css.matchAll(FACE)) {
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(body)?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1];
    if (!file || !range) throw new Error(`unexpected @font-face in ${weight}.css: ${body}`);
    const name = await writeHashed(bizDir, path.join(bizPkg, "files", file));
    bizFaces.push(fontFace({ family: "BIZ UDPGothic", weight, url: `./${name}`, range: range.trim() }));
  }
}
await copyFile(path.join(bizPkg, "LICENSE"), path.join(bizDir, "OFL.txt"));
await writeFile(
  path.join(bizDir, "biz-udpgothic.css"),
  `/* BIZ UDPGothic 400 / 700（SIL OFL 1.1、OFL.txt）。@fontsource/biz-udpgothic ${await packageVersion(bizPkg)} から scripts/build-fonts.mjs で生成。手で編集しない */\n${bizFaces.join("\n")}\n`,
);
console.log(`BIZ UDPGothic: ${bizFaces.length} woff2 files in ${path.relative(root, bizDir)}`);

// ------------------------------------------------------------------
// IBM Plex Mono（数字用。latin の 500 / 600）
// ------------------------------------------------------------------

const monoPkg = packageDir("@fontsource/ibm-plex-mono");
const monoDir = path.join(fontsDir, "ibm-plex-mono");
await freshDir(monoDir);
const monoFaces = [];
for (const weight of [500, 600]) {
  const name = await writeHashed(monoDir, path.join(monoPkg, "files", `ibm-plex-mono-latin-${weight}-normal.woff2`));
  monoFaces.push(fontFace({ family: "IBM Plex Mono", weight, url: `/fonts/ibm-plex-mono/${name}` }));
}
await copyFile(path.join(monoPkg, "LICENSE"), path.join(monoDir, "OFL.txt"));
console.log(`IBM Plex Mono: ${monoFaces.length} woff2 files in ${path.relative(root, monoDir)}`);

// ------------------------------------------------------------------
// ロゴの文字（IBM Plex Sans JP Bold のサブセット）
// ------------------------------------------------------------------

const htmlFiles = (await readdir(publicDir)).filter((f) => f.endsWith(".html")).sort();
const brandChars = new Set();
for (const f of htmlFiles) {
  const html = await readFile(path.join(publicDir, f), "utf8");
  for (const [, text] of html.matchAll(/<h1>([^<]*)<\/h1>/g)) for (const ch of text) if (ch.trim()) brandChars.add(ch);
}
if (brandChars.size === 0) throw new Error("no <h1> brand text found in public/*.html");
const chars = [...brandChars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));

const plexPkg = packageDir("@fontsource/ibm-plex-sans-jp");
const wordmarkDir = path.join(fontsDir, "ibm-plex-sans-jp");
await freshDir(wordmarkDir);
const tmp = await mkdtemp(path.join(os.tmpdir(), "wordmark-"));
const subsetFile = path.join(tmp, "ibm-plex-sans-jp-wordmark-700.woff2");
execFileSync(
  process.env.PYTHON || "python3",
  [
    "-m",
    "fontTools.subset",
    path.join(plexPkg, "files", "ibm-plex-sans-jp-japanese-700-normal.woff2"),
    `--text=${chars.join("")}`,
    "--flavor=woff2",
    `--output-file=${subsetFile}`,
  ],
  { stdio: "inherit" },
);
const wordmarkName = await writeHashed(wordmarkDir, subsetFile);
await rm(tmp, { recursive: true, force: true });
await copyFile(path.join(plexPkg, "LICENSE"), path.join(wordmarkDir, "OFL.txt"));
console.log(`wordmark: subset of ${chars.join("")} in ${path.relative(root, wordmarkDir)}`);

// ------------------------------------------------------------------
// style.css の生成ブロック
// ------------------------------------------------------------------

const block = [
  "/* BEGIN fonts: scripts/build-fonts.mjs が生成（pnpm fonts）。手で編集しない */",
  `/* IBM Plex Mono（@fontsource/ibm-plex-mono ${await packageVersion(monoPkg)}、SIL OFL 1.1）: 数字用 */`,
  ...monoFaces,
  `/* IBM Plex Sans JP Bold（@fontsource/ibm-plex-sans-jp ${await packageVersion(plexPkg)}、SIL OFL 1.1）: ロゴの文字（ヘッダの h1）だけのサブセット */`,
  fontFace({
    family: "IBM Plex Sans JP Wordmark",
    weight: 700,
    url: `/fonts/ibm-plex-sans-jp/${wordmarkName}`,
    range: chars.map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase()}`).join(", "),
  }),
  "/* END fonts */",
].join("\n");
const stylePath = path.join(publicDir, "style.css");
const style = await readFile(stylePath, "utf8");
const BLOCK = /\/\* BEGIN fonts:[\s\S]*?\/\* END fonts \*\//;
if (!BLOCK.test(style)) throw new Error("style.css has no BEGIN fonts / END fonts block");
await writeFile(stylePath, style.replace(BLOCK, block));
console.log("style.css: updated the generated font block");
