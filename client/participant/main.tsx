import { hydrate } from "preact";
import { roomIdFromPath } from "../lib/roomId";
import { App } from "./App";

// ビルド時に書き出した HTML（接続中の画面。client/participant/prerender.tsx）を引き継いで動かす
const root = document.getElementById("root");
if (root) hydrate(<App roomId={roomIdFromPath(location.pathname)} />, root);
