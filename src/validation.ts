// 入力の整形・検証（FR-9 / FR-10 / FR-14）
import type { RoundImageType } from "./shared/constants";

export const NAME_MAX = 20;
export const ANSWER_MAX = 200;

/** Unicode コードポイント数 */
export function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

const CONTROL_CHARS = /\p{Cc}/gu;
const FORMAT_CHARS = /\p{Cf}/gu;

/** FR-9 の整形: 制御文字を空白に置換 → Cf 文字を除去 → 前後の空白を除去（画面の文字数の表示も同じ整形で数える） */
export function normalizeNameInput(input: string): string {
  return input.replace(CONTROL_CHARS, " ").replace(FORMAT_CHARS, "").trim();
}

/** FR-9: normalizeNameInput で整形し、空または 20 文字超なら null。 */
export function cleanName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = normalizeNameInput(input);
  const len = codePointLength(s);
  if (len < 1 || len > NAME_MAX) return null;
  return s;
}

/** FR-10: 一意性比較用の正規化名（NFKC → 連続空白を 1 つに → 小文字化） */
export function normalizeName(cleaned: string): string {
  return cleaned.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

/** 改行（LF）以外の制御文字 */
const CONTROL_CHARS_EXCEPT_LF = /[^\P{Cc}\n]/gu;

/** 改行とみなす並び（CRLF・CR・U+2028 LINE SEPARATOR・U+2029 PARAGRAPH SEPARATOR） */
const LINE_BREAKS = /\r\n?|[\u2028\u2029]/g;
/** 空行が 2 行以上続く並び（空白だけの行も空行とみなす） */
const BLANK_LINE_RUNS = /\n(?:[^\S\n]*\n){2,}/g;

/**
 * FR-14 の整形: 改行は残す（CRLF / CR / U+2028 / U+2029 は LF にそろえる）。改行以外の制御文字は空白に置換し、
 * 3 つ以上続く改行（間が空白だけのものを含む）は 2 つにまとめ、前後の空白・改行を除く。
 * 参加者画面の残り文字数（client/lib/limits.ts）も同じ整形で数える。
 */
export function normalizeAnswerInput(input: string): string {
  return input.replace(LINE_BREAKS, "\n").replace(CONTROL_CHARS_EXCEPT_LF, " ").replace(BLANK_LINE_RUNS, "\n\n").trim();
}

/** FR-14: normalizeAnswerInput で整形し、1〜200 文字（改行も 1 文字と数える）。範囲外なら null。 */
export function cleanAnswer(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = normalizeAnswerInput(input);
  const len = codePointLength(s);
  if (len < 1 || len > ANSWER_MAX) return null;
  return s;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** clientId / submitId の形式チェック */
export function isValidId(v: unknown): v is string {
  return typeof v === "string" && ID_PATTERN.test(v);
}

/** roomId: 12 文字の小文字 base32 */
export const ROOM_ID_PATTERN = /^[a-z2-7]{12}$/;

/** 問題番号の URL 表記（1 以上の 10 進数。先頭の 0 は不可） */
export const ROUND_PARAM_PATTERN = /^[1-9][0-9]{0,8}$/;

/** 画像の中身のシグネチャ（マジックバイト）から形式を判定する。JPEG・PNG・WebP 以外は null */
export function sniffImageType(b: Uint8Array): RoundImageType | null {
  const at = (i: number, ...sig: number[]) => sig.every((v, k) => b[i + k] === v);
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  // RIFF....WEBP
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}
