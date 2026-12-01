import { hydrate } from "preact";
import { roomIdFromPath } from "../lib/roomId";
import { App } from "./App";

/** トークンは URL フラグメントにある（サーバーには届かない）。不正なエスケープは無効扱い */
function adminTokenFromHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

// ビルド時に書き出した HTML（接続中の画面。client/admin/prerender.tsx）を引き継いで動かす
const root = document.getElementById("root");
if (root) {
  hydrate(<App roomId={roomIdFromPath(location.pathname)} adminToken={adminTokenFromHash(location.hash)} />, root);
}
