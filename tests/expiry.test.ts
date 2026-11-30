import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createRoom, TestClient } from "./helpers";

const HOUR = 60 * 60 * 1000;

describe("有効期限（alarm）", () => {
  it("作成時に created_at + 24h の alarm を設定する", async () => {
    const { roomId } = await createRoom();
    await runInDurableObject(env.ROOM.getByName(roomId), async (_i, state) => {
      const created = Number(
        state.storage.sql
          .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'created_at'")
          .one().value,
      );
      expect(await state.storage.getAlarm()).toBe(created + 24 * HOUR);
    });
  });

  it("最終アクティビティから 25h 未満なら alarm を再設定してルームを残す", async () => {
    const { roomId } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const last = Date.now() - 2 * HOUR;
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(
        "UPDATE meta SET value = ? WHERE key = 'last_activity_at'",
        String(last),
      );
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, async (_i, state) => {
      expect(await state.storage.getAlarm()).toBe(last + 25 * HOUR);
    });
    const c = await TestClient.participant(roomId, "c-alive");
    c.close();
  });

  it("失効したら全接続を 4410 で閉じ、データを消す。以後の接続は 4404", async () => {
    const { roomId, adminToken } = await createRoom();
    const stub = env.ROOM.getByName(roomId);
    const admin = await TestClient.admin(roomId, adminToken);
    const p = await TestClient.joined(roomId, "c-exp", "Exp");

    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(
        "UPDATE meta SET value = ? WHERE key = 'last_activity_at'",
        String(Date.now() - 26 * HOUR),
      );
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect((await admin.waitClose()).code).toBe(4410);
    expect((await p.waitClose()).code).toBe(4410);

    await runInDurableObject(stub, async (_i, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
        .toArray();
      expect(tables).toHaveLength(0);
      expect(await state.storage.getAlarm()).toBeNull();
    });

    const late = await TestClient.connect(roomId);
    expect((await late.waitClose()).code).toBe(4404);
  });
});
