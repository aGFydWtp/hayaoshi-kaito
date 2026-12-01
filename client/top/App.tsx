import { useState } from "preact/hooks";
import type { CreateRoomResponse } from "../../src/shared/protocol";
import { type CreatedRoom, CreateResult } from "./CreateResult";
import { Howto, NOTE_EXPIRY } from "./Howto";

const CREATE_ERROR = "ルームを作成できませんでした。時間をおいて再度お試しください";

async function requestRoom(origin: string): Promise<CreatedRoom> {
  const res = await fetch("/api/rooms", { method: "POST" });
  if (res.status !== 201) throw new Error(`HTTP ${res.status}`);
  const { roomId, adminToken } = (await res.json()) as CreateRoomResponse;
  return {
    roomId,
    participantUrl: `${origin}/r/${roomId}`,
    // トークンはフラグメントに置き、サーバーには送らない
    adminUrl: `${origin}/r/${roomId}/admin#${adminToken}`,
  };
}

/** トップ画面。作成後は結果だけを見せる（作成ボタン・使い方は消す） */
export function App() {
  const [room, setRoom] = useState<CreatedRoom | null>(null);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);

  async function create() {
    setCreating(true);
    setFailed(false);
    try {
      setRoom(await requestRoom(location.origin));
    } catch {
      setFailed(true);
      setCreating(false);
    }
  }

  return (
    <>
      {!room && (
        <div id="create-row" class="top-create">
          <button id="create" class="primary block" type="button" disabled={creating} onClick={create}>
            ルームを作成
          </button>
          <p class="top-note desk-only">{NOTE_EXPIRY}</p>
        </div>
      )}
      <p id="error" class="error" role="alert" hidden={!failed}>
        {failed ? CREATE_ERROR : ""}
      </p>
      {room ? <CreateResult room={room} /> : <Howto />}
    </>
  );
}
