import { hydrate } from "preact";
import { App } from "./App";

// ビルド時に書き出した HTML（#app の中身。client/top/prerender.tsx）をそのまま引き継いで動かす
const root = document.getElementById("app");
if (root) hydrate(<App />, root);
