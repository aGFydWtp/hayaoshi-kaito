// 開発・ビルドのときだけ Node で使う（vite.config.ts）。接続中の画面（ヘッダ・接続状態・名前の変更・「接続中…」）を HTML に書き出す。
// 接続は画面を読み込んだあとに始まるので、ここでは roomId は表示に使わない仮の値でよい
import { renderToString } from "preact-render-to-string";
import { App } from "./App";

export function prerender(): string {
  return renderToString(<App roomId="prerender" />);
}
