import { NAME_MAX } from "./limits";

/**
 * 名前の欄の上限の注意。上限（サーバーと同じ数え方）を超えたときだけ表示する（上限以内では何も出さない）。
 * 入力欄には invalidAttrs(over, id) を付け、送信ボタンは over のとき押せなくする
 */
export function NameLimit({ id, over }: { id: string; over: boolean }) {
  return (
    <p class="error name-limit" id={id} role="alert" hidden={!over}>
      {over ? `名前は ${NAME_MAX} 文字以内にしてください` : ""}
    </p>
  );
}
