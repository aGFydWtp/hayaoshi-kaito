// 開発・ビルドのときだけ Node で使う（vite.config.ts の prerenderTop）。#app の中身を HTML として書き出す
import { renderToString } from "preact-render-to-string";
import { App } from "./App";

export function prerender(): string {
  return renderToString(<App />);
}
