import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hasActiveAlertSubscribers, hasActivePropertiesSubscribers } from "../src/api/realtime";
import { MAX_SUGER_RGB_DEVICES } from "../src/domain/suger-rgb";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

function createMessageQueue(ws: WebSocket) {
  const buffered: string[] = [];
  const waiters: Array<(msg: string) => void> = [];
  ws.addEventListener("message", (ev: MessageEvent) => {
    const data = String(ev.data);
    const waiter = waiters.shift();
    if (waiter) waiter(data);
    else buffered.push(data);
  });
  return {
    next(timeoutMs = 3000): Promise<string> {
      const queued = buffered.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WebSocket message timed out")), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
    pendingCount(): number {
      return buffered.length;
    },
  };
}

describe("Suger RGB × YOYI real-time protocol, strict auth isolation & CF Free-tier budget", () => {
  it("enforces mandatory non-anonymous token auth in BOTH public and private modes and blocks privilege escalation", async () => {
    const tenant = "srgb-auth-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // 1. Public mode default: anonymous `/ws?client=suger_rgb` MUST be rejected with 401
    const anonLampWs = await SELF.fetch(`https://lightscout.test/ws?client=suger_rgb&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(anonLampWs.status).toBe(401);

    // 2. Even if an anonymous client connects to plain `/ws` in public mode and sends `lamp_hello`,
    //    it MUST be rejected and NEVER registered in the device list!
    const anonPlainRes = await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(anonPlainRes.status).toBe(101);
    const anonPlainWs = anonPlainRes.webSocket!;
    const anonQ = createMessageQueue(anonPlainWs);
    anonPlainWs.accept();
    expect(JSON.parse(await anonQ.next())).toMatchObject({ type: "hello", authorized: true });

    anonPlainWs.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "3c0f02bbd274",
      variant: "matrix8x8",
      fw: "2.0.0",
      remoteRev: 0,
      config: { displayStyle: 2 },
    }));
    const errFrame = JSON.parse(await anonQ.next()) as { type: string; code: string };
    expect(errFrame).toEqual({ type: "lamp_error", code: "token_required" });
    anonPlainWs.close(1000, "done");

    // 3. Management HTTP APIs reject anonymous (401) and readable-only tokens (403)
    expect((await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices?tenant=${tenant}`)).status).toBe(401);
    expect((await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, { method: "POST" })).status).toBe(401);

    // Admin creates dedicated minimal `readable` Suger RGB token (idempotent)
    const tokRes1 = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    });
    expect(tokRes1.status).toBe(200);
    const tok1 = (await tokRes1.json()) as {
      token: string;
      connectUrl: string;
      subjectId: string;
      roles: string[];
      created: boolean;
    };
    expect(tok1.created).toBe(true);
    expect(tok1.roles).toEqual(["readable"]);
    expect(tok1.connectUrl).toBe(`https://lightscout.test/?token=${encodeURIComponent(tok1.token)}`);

    // Second POST without rotate=true reuses existing dedicated token idempotently
    const tokRes2 = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    });
    const tok2 = (await tokRes2.json()) as { token: string; created: boolean };
    expect(tok2.created).toBe(false);
    expect(tok2.token).toBe(tok1.token);

    // Readable lamp token MUST NOT access admin Suger RGB endpoints (403)
    expect(
      (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices?tenant=${tenant}&token=${encodeURIComponent(tok1.token)}`)).status,
    ).toBe(403);

    // Device list is still empty (anonymous injection failed)
    const listRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices?tenant=${tenant}`, {
      headers: admin,
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { hasToken: boolean; devices: unknown[] };
    expect(listBody.hasToken).toBe(true);
    expect(listBody.devices).toEqual([]);

    // 4. `status-only` token MUST be rejected from `/ws?client=suger_rgb`
    const statusSubj = (await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "status-bot", roles: ["status-only"] }),
    })).json()) as { accessToken: string };
    const statusLampWs = await SELF.fetch(
      `https://lightscout.test/ws?client=suger_rgb&token=${encodeURIComponent(statusSubj.accessToken)}&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(statusLampWs.status).toBe(401);

    // 5. Token rotation immediately kicks connected lamps offline!
    const liveRes = await SELF.fetch(
      `https://lightscout.test/ws?client=suger_rgb&token=${encodeURIComponent(tok1.token)}&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(liveRes.status).toBe(101);
    const liveWs = liveRes.webSocket!;
    liveWs.accept();
    let liveClosed = false;
    liveWs.addEventListener("close", () => { liveClosed = true; });

    const rotRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ rotate: true }),
    });
    expect(rotRes.status).toBe(200);
    const rotBody = (await rotRes.json()) as { token: string; rotated: boolean };
    expect(rotBody.rotated).toBe(true);
    expect(rotBody.token).not.toBe(tok1.token);
    await new Promise((r) => setTimeout(r, 30));
    expect(liveClosed).toBe(true);
  });

  it("handles full matrix8x8 & strip lifecycle: auto-discovery, <512B minimal frames, rev sync, commands, isolation & 0-SQL-write online checks", async () => {
    const tenant = "srgb-flow-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const now = Date.now();

    // Seed initial SGV & verify `/api/v1/status.json` identifies YOYI
    const statusBody = (await (await SELF.fetch(`https://lightscout.test/api/v1/status.json?tenant=${tenant}`)).json()) as { name: string };
    expect(statusBody.name).toBe("yoyi");

    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 146, date: now - 60_000, direction: "FortyFiveUp", device: "xdrip" }]),
    });

    // Issue dedicated readable token
    const { token } = (await (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    })).json()) as { token: string };

    // 1. Connect 8x8 Pixel lamp -> hello -> ping/pong -> lamp_hello -> lamp_glucose + lamp_ack
    const lamp1Res = await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(lamp1Res.status).toBe(101);
    const lamp1 = lamp1Res.webSocket!;
    const q1 = createMessageQueue(lamp1);
    lamp1.accept();
    expect(JSON.parse(await q1.next())).toMatchObject({ type: "hello", authorized: true });

    // Zero-write heartbeat via AutoResponse / ping-pong
    lamp1.send("ping");
    expect(await q1.next()).toBe("pong");

    lamp1.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "3c0f02bbd274",
      variant: "matrix8x8",
      fw: "2.0.0",
      remoteRev: 0,
      config: {
        displayStyle: 2,
        unitMode: 0,
        sceneEnabled: false,
        dayAlertOnly: true,
        daySnoozeMin: 15,
        nightEnabled: true,
        nightStartMin: 1350,
        nightEndMin: 450,
        nightBehavior: 1,
        nightSnoozeMin: 30,
        tzOffsetMin: 480,
      },
    }));

    const initGlucoseRaw = await q1.next();
    expect(initGlucoseRaw.length).toBeLessThan(180);
    expect(JSON.parse(initGlucoseRaw)).toMatchObject({
      type: "lamp_glucose",
      sgv: 146,
      direction: "FortyFiveUp",
      units: "mmol",
    });

    const initAckRaw = await q1.next();
    expect(initAckRaw.length).toBeLessThan(200);
    expect(JSON.parse(initAckRaw)).toMatchObject({
      type: "lamp_ack",
      deviceId: "3c0f02bbd274",
      rev: 0,
    });

    // 2. Connect second LED Strip lamp
    const lamp2Res = await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(lamp2Res.status).toBe(101);
    const lamp2 = lamp2Res.webSocket!;
    const q2 = createMessageQueue(lamp2);
    lamp2.accept();
    await q2.next(); // hello
    lamp2.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "a1b2c3a19f02",
      variant: "strip",
      fw: "1.4.2",
      remoteRev: 0,
      config: { ledCount: 60, dynamicTrend: true },
    }));
    expect(JSON.parse(await q2.next())).toMatchObject({ type: "lamp_glucose", sgv: 146 });
    expect(JSON.parse(await q2.next())).toMatchObject({ type: "lamp_ack", deviceId: "a1b2c3a19f02", rev: 0 });

    // 3. Verify isolation: ONLY Suger RGB sockets connected -> hasActivePropertiesSubscribers & hasActiveAlertSubscribers MUST be false!
    const isolation = await runInDurableObject(stub, (_inst, state) => ({
      propsSubs: hasActivePropertiesSubscribers(state),
      alertSubs: hasActiveAlertSubscribers(state),
    }));
    expect(isolation.propsSubs).toBe(false);
    expect(isolation.alertSubs).toBe(false);

    // 4. Upload non-SGV data (treatments + devicestatus) AND historical backfill SGV -> lamps receive ZERO frames!
    await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ eventType: "Meal Bolus", carbs: 40, insulin: 4, mills: now - 30_000 }]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ device: "openaps://Pixel7", uploaderBattery: 92, created_at: new Date(now - 20_000).toISOString() }]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 110, date: now - 40 * 86_400_000, direction: "Flat" }]),
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(q1.pendingCount()).toBe(0);
    expect(q2.pendingCount()).toBe(0);

    // 5. Upload fresh urgent-low live SGV -> lamps receive ONLY compact `lamp_glucose` (<180B), NEVER browser `update` or `alert`!
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 52, date: now, direction: "DoubleDown", device: "xdrip" }]),
    });
    const live1Raw = await q1.next();
    const live2Raw = await q2.next();
    expect(live1Raw.length).toBeLessThan(180);
    expect(JSON.parse(live1Raw)).toMatchObject({ type: "lamp_glucose", sgv: 52, direction: "DoubleDown", units: "mmol" });
    expect(JSON.parse(live2Raw)).toMatchObject({ type: "lamp_glucose", sgv: 52, direction: "DoubleDown", units: "mmol" });
    await new Promise((r) => setTimeout(r, 30));
    expect(q1.pendingCount()).toBe(0); // No browser `alert` / `update` leaked!

    // 6. GET /api/v1/yoyi/suger-rgb/devices MUST perform 0 SQLite writes and report both devices online
    const listCheck = await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      const orig = sql.exec.bind(sql);
      let writes = 0;
      sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
        const cur = orig(s, ...b);
        writes += cur.rowsWritten;
        return cur;
      }) as typeof sql.exec;
      try {
        const res = await instance.fetch(new Request(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices?tenant=${tenant}`, {
          headers: admin,
        }));
        return { status: res.status, body: await res.json(), writes };
      } finally {
        sql.exec = orig;
      }
    });
    expect(listCheck.status).toBe(200);
    expect(listCheck.writes).toBe(0);
    const listPayload = listCheck.body as { devices: Array<{ deviceId: string; name: string; variant: string; online: boolean; rev: number }> };
    expect(listPayload.devices).toHaveLength(2);
    expect(listPayload.devices[0]).toMatchObject({
      deviceId: "3c0f02bbd274",
      name: "Suger RGB (BBD274)",
      variant: "matrix8x8",
      online: true,
      rev: 0,
    });
    expect(listPayload.devices[1]).toMatchObject({
      deviceId: "a1b2c3a19f02",
      name: "LED Strip (A19F02)",
      variant: "strip",
      online: true,
      rev: 0,
    });

    // 7. PUT device config (aligned with simplified DND UI: dayAlertOnly=true, nightBehavior=1) -> increments rev to 1 and pushes compact `lamp_config` (<512B) immediately
    const putRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        name: "卧室床头灯",
        config: {
          displayStyle: 1,
          sceneEnabled: true,
          dayAlertOnly: true,
          nightStartMin: 1380,
          nightEndMin: 420,
          nightBehavior: 1,
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { pushed: boolean; configChanged: boolean; device: { name: string; rev: number } };
    expect(putBody.configChanged).toBe(true);
    expect(putBody.pushed).toBe(true);
    expect(putBody.device.name).toBe("卧室床头灯");
    expect(putBody.device.rev).toBe(1);

    const cfgFrameRaw = await q1.next();
    expect(cfgFrameRaw.length).toBeLessThan(512);
    expect(JSON.parse(cfgFrameRaw)).toMatchObject({
      type: "lamp_config",
      deviceId: "3c0f02bbd274",
      rev: 1,
      config: {
        displayStyle: 1,
        sceneEnabled: true,
        dayAlertOnly: true,
        nightStartMin: 1380,
        nightEndMin: 420,
        nightBehavior: 1,
      },
    });
    expect(q2.pendingCount()).toBe(0); // Only targeted lamp received config!

    // Renaming only without changing config does NOT increment rev or push lamp_config
    const renameRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ name: "主卧床头" }),
    });
    const renameBody = (await renameRes.json()) as { pushed: boolean; configChanged: boolean; device: { rev: number; name: string } };
    expect(renameBody.configChanged).toBe(false);
    expect(renameBody.pushed).toBe(false);
    expect(renameBody.device.rev).toBe(1);

    // 8. Instant remote commands: identify / snooze / unsnooze
    for (const payload of [
      { cmd: "identify" },
      { cmd: "snooze", minutes: 20 },
      { cmd: "unsnooze" },
    ]) {
      const cmdRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274/cmd?tenant=${tenant}`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify(payload),
      });
      expect(cmdRes.status).toBe(200);
      expect(await cmdRes.json()).toMatchObject({ ok: true, offline: false, ...payload });
      const cmdFrameRaw = await q1.next();
      expect(cmdFrameRaw.length).toBeLessThan(200);
      expect(JSON.parse(cmdFrameRaw)).toMatchObject({
        type: "lamp_cmd",
        deviceId: "3c0f02bbd274",
        ...payload,
      });
    }

    // 9. Reconnect with outdated remoteRev=0 -> immediately receives cloud `lamp_config` (rev=1);
    //    Reconnect with up-to-date remoteRev=1 -> receives `lamp_ack` (does not overwrite local key toggles!)
    lamp1.close(1000, "reconnect-test");
    await new Promise((r) => setTimeout(r, 30));

    // While offline, cmd returns `{ ok: false, offline: true }`
    const offCmdRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274/cmd?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ cmd: "identify" }),
    });
    expect(offCmdRes.status).toBe(200);
    expect(await offCmdRes.json()).toMatchObject({ ok: false, offline: true });

    const reconn1 = (await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    )).webSocket!;
    const rq1 = createMessageQueue(reconn1);
    reconn1.accept();
    await rq1.next(); // hello
    reconn1.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "3c0f02bbd274",
      variant: "matrix8x8",
      fw: "2.0.0",
      remoteRev: 0,
      config: { displayStyle: 0 },
    }));
    expect(JSON.parse(await rq1.next())).toMatchObject({ type: "lamp_glucose", sgv: 52 });
    expect(JSON.parse(await rq1.next())).toMatchObject({ type: "lamp_config", rev: 1, config: { displayStyle: 1 } });

    // Reconnect again now reporting remoteRev=1 -> receives lamp_ack (NOT lamp_config) AND closes old duplicate socket
    let reconn1Closed = false;
    reconn1.addEventListener("close", () => { reconn1Closed = true; });
    const reconn2 = (await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    )).webSocket!;
    const rq2 = createMessageQueue(reconn2);
    reconn2.accept();
    await rq2.next(); // hello
    reconn2.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "3c0f02bbd274",
      variant: "matrix8x8",
      fw: "2.0.0",
      remoteRev: 1,
      config: { displayStyle: 0 },
    }));
    expect(JSON.parse(await rq2.next())).toMatchObject({ type: "lamp_glucose", sgv: 52 });
    expect(JSON.parse(await rq2.next())).toMatchObject({ type: "lamp_ack", deviceId: "3c0f02bbd274", rev: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(reconn1Closed).toBe(true);

    // 10. DELETE device removes registry record without deleting SGV entries; re-adding a lamp with old remoteRev=5 bumps next cloud rev to 6
    const delRes = await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    });
    expect(delRes.status).toBe(200);
    const sgvsAfterDel = (await (await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?count=2&tenant=${tenant}`, {
      headers: admin,
    })).json()) as Array<{ sgv: number }>;
    expect(sgvsAfterDel[0]?.sgv).toBe(52);

    const reconnAfterDel = (await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    )).webSocket!;
    const rq3 = createMessageQueue(reconnAfterDel);
    reconnAfterDel.accept();
    await rq3.next(); // hello
    reconnAfterDel.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "3c0f02bbd274",
      variant: "matrix8x8",
      fw: "2.0.0",
      remoteRev: 5,
      config: { displayStyle: 2 },
    }));
    await rq3.next(); // lamp_glucose
    await rq3.next(); // lamp_ack
    const nextEdit = (await (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices/3c0f02bbd274?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ config: { displayStyle: 0 } }),
    })).json()) as { device: { rev: number } };
    expect(nextEdit.device.rev).toBe(6);

    reconnAfterDel.close(1000, "done");
    lamp2.close(1000, "done");
  });

  it("enforces the 16-device registry cap cleanly without overwriting existing devices", async () => {
    const tenant = "srgb-cap-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const { token } = (await (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    })).json()) as { token: string };

    const sockets: WebSocket[] = [];
    try {
      for (let i = 0; i < MAX_SUGER_RGB_DEVICES; i++) {
        const devId = `aa00000000${i.toString(16).padStart(2, "0")}`;
        const ws = (await SELF.fetch(
          `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
          { headers: { Upgrade: "websocket" } },
        )).webSocket!;
        const q = createMessageQueue(ws);
        ws.accept();
        sockets.push(ws);
        await q.next(); // hello
        ws.send(JSON.stringify({
          type: "lamp_hello",
          deviceId: devId,
          variant: i % 2 === 0 ? "matrix8x8" : "strip",
          fw: "2.0.0",
          remoteRev: 0,
          config: {},
        }));
        await q.next(); // lamp_glucose
        await q.next(); // lamp_ack
      }

      // 17th device MUST be rejected with device_limit_reached
      const ws17 = (await SELF.fetch(
        `https://lightscout.test/ws?token=${encodeURIComponent(token)}&client=suger_rgb&tenant=${tenant}`,
        { headers: { Upgrade: "websocket" } },
      )).webSocket!;
      const q17 = createMessageQueue(ws17);
      ws17.accept();
      sockets.push(ws17);
      await q17.next(); // hello
      ws17.send(JSON.stringify({
        type: "lamp_hello",
        deviceId: "ff0000000099",
        variant: "strip",
        fw: "2.0.0",
        remoteRev: 0,
        config: {},
      }));
      expect(JSON.parse(await q17.next())).toEqual({
        type: "lamp_error",
        code: "device_limit_reached",
        maxDevices: MAX_SUGER_RGB_DEVICES,
      });

      const listBody = (await (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/devices?tenant=${tenant}`, {
        headers: admin,
      })).json()) as { devices: unknown[] };
      expect(listBody.devices).toHaveLength(MAX_SUGER_RGB_DEVICES);
    } finally {
      for (const s of sockets) {
        try { s.close(1000, "cleanup"); } catch {}
      }
    }
  });

  it("isolates browser vs lamp frames on concurrent connections, handles empty DB hello, revokes via subjects DELETE, and serves UI pane", async () => {
    const tenant = "srgb-coexist-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Verify UI assets expose unified single-form Suger RGB DND pane (no 8x8 Pixel / LED Strip / removed selectors)
    const html = await (await SELF.fetch("https://lightscout.test/")).text();
    const appJs = await (await SELF.fetch("https://lightscout.test/app.js")).text();
    expect(html).toContain('id="st-pane-sugerrgb"');
    expect(html).toContain('id="btnSrgbOneClickLink"');
    expect(html).toContain('id="srgbDeviceList"');
    expect(html).not.toContain("8×8 Pixel");
    expect(html).not.toContain("LED Strip");
    expect(appJs).not.toContain("srgb_variant_matrix");
    expect(appJs).not.toContain("srgb_field_led_count");
    expect(appJs).not.toContain("srgb_field_day_alert_only");
    expect(appJs).not.toContain("srgb_field_night_behavior");
    expect(appJs).not.toContain("srgb-cmd-bar");
    expect(appJs).not.toContain("srgb_btn_identify");
    expect(appJs).not.toContain("srgb_btn_snooze");
    expect(appJs).not.toContain("srgb_btn_unsnooze");
    expect(appJs).toContain("dayAlertOnly: true");
    expect(appJs).toContain("nightBehavior: 1");

    // Create dedicated token
    const tok = (await (await SELF.fetch(`https://lightscout.test/api/v1/yoyi/suger-rgb/token?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    })).json()) as { subjectId: string; token: string };

    // Connect lamp to empty DB -> receives lamp_glucose with sgv: null + lamp_ack
    const lampWs = (await SELF.fetch(
      `https://lightscout.test/ws?token=${encodeURIComponent(tok.token)}&client=suger_rgb&tenant=${tenant}`,
      { headers: { Upgrade: "websocket" } },
    )).webSocket!;
    const lampQ = createMessageQueue(lampWs);
    lampWs.accept();
    let lampClosed = false;
    lampWs.addEventListener("close", () => { lampClosed = true; });
    await lampQ.next(); // hello
    lampWs.send(JSON.stringify({
      type: "lamp_hello",
      deviceId: "112233445566",
      variant: "strip",
      fw: "2.0.0",
      remoteRev: 0,
      config: { ledCount: 24, dynamicTrend: false },
    }));
    expect(JSON.parse(await lampQ.next())).toMatchObject({ type: "lamp_glucose", sgv: null, direction: "NONE", units: "mmol" });
    expect(JSON.parse(await lampQ.next())).toMatchObject({ type: "lamp_ack", deviceId: "112233445566", rev: 0 });

    // Connect concurrent browser `/ws` client
    const webWs = (await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    })).webSocket!;
    const webQ = createMessageQueue(webWs);
    webWs.accept();
    await webQ.next(); // hello

    // Upload urgent-high SGV: browser gets `update` + `alert`, lamp gets ONLY compact `lamp_glucose`
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 295, date: now, direction: "DoubleUp", device: "xdrip" }]),
    });

    const webMsg1 = JSON.parse(await webQ.next()) as { type: string; collection: string };
    const webMsg2 = JSON.parse(await webQ.next()) as { type: string; alert: { group: string } };
    expect(webMsg1).toMatchObject({ type: "update", collection: "entries" });
    expect(webMsg2).toMatchObject({ type: "alert", alert: { group: "urgent_high" } });

    const lampRaw = await lampQ.next();
    expect(lampRaw.length).toBeLessThan(180);
    expect(JSON.parse(lampRaw)).toMatchObject({ type: "lamp_glucose", sgv: 295, direction: "DoubleUp" });
    await new Promise((r) => setTimeout(r, 30));
    expect(lampQ.pendingCount()).toBe(0);

    // Revoking subject directly via `/api/v2/authorization/subjects/:id` disconnects live lamp immediately!
    const delSubj = await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects/${tok.subjectId}?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    });
    expect(delSubj.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(lampClosed).toBe(true);

    webWs.close(1000, "done");
  });
});
