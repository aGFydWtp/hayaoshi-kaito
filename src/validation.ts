// 入力の整形・検証（FR-9 / FR-10 / FR-14）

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

/**
 * FR-9: 制御文字を空白に置換 → Cf 文字を除去 → 前後の空白を除去。
 * 空または 20 文字超なら null。
 */
export function cleanName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.replace(CONTROL_CHARS, " ").replace(FORMAT_CHARS, "").trim();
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

/**
 * FR-14: 改行は残す（CRLF / CR は LF にそろえる）。改行以外の制御文字は空白に置換し、
 * 前後の空白・改行を除いて 1〜200 文字（改行も 1 文字と数える）。範囲外なら null。
 */
export function cleanAnswer(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS_EXCEPT_LF, " ").trim();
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
