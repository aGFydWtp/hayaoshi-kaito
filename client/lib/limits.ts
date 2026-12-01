// 名前・回答の文字数（サーバーの検証 src/validation.ts と同じ整形で数える）
import { ANSWER_MAX, codePointLength, NAME_MAX, normalizeAnswerInput, normalizeNameInput } from "../../src/validation";

export { ANSWER_MAX, NAME_MAX };

/** cleanName（FR-9）と同じ整形後のコードポイント数 */
export function nameLength(value: string): number {
  return codePointLength(normalizeNameInput(value));
}

/** cleanAnswer（FR-14）と同じ整形後のコードポイント数 */
export function answerLength(value: string): number {
  return codePointLength(normalizeAnswerInput(value));
}

/** 入力欄の不正状態を読み上げ向けに示す属性（aria-invalid と、理由の要素への aria-describedby） */
export function invalidAttrs(invalid: boolean, describedById: string): Record<string, string | undefined> {
  return invalid
    ? { "aria-invalid": "true", "aria-describedby": describedById }
    : { "aria-invalid": undefined, "aria-describedby": undefined };
}
