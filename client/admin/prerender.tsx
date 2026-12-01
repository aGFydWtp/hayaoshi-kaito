// 開発・ビルドのときだけ Node で使う（vite.config.ts）。接続中の画面（ヘッダ・ルーム設定・接続状態・「接続中…」）を HTML に書き出す。
// 接続と参加者 URL は画面を読み込んだあとに決まるので、ここでは表示に使わない仮の値でよい
import { renderToString } from "preact-render-to-string";
import { App } from "./App";

export function prerender(): string {
  return renderToString(<App roomId="prerender" adminToken="prerender" />);
}
