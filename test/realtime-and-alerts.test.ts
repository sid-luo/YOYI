import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  buildChannelRequest,
  defaultAlertConfig,
  evaluateGlucoseAlerts,
  evaluateStaleAlert,
  type ActiveAlert,
  type NotificationChannelConfig,
} from "../src/domain/alerts";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { extractEnvSnapshot } from "../src/types";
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
  };
}

describe("Lightscout M3 Hibernation WebSocket, Socket.IO compat & Multi-channel Alerts", () => {
  it("evaluates all 6 alert rules accurately and formats all 7 push channel payloads", () => {
    const cfg = defaultAlertConfig(extractEnvSnapshot(env));
    const now = Date.now();

    // 1. In-range steady glucose -> 0 alerts
    const ok = evaluateGlucoseAlerts(
      { _id: "1", type: "sgv", sgv: 115, date: now, dateString: new Date(now).toISOString(), direction: "Flat" },
      { _id: "0", type: "sgv", sgv: 112, date: now - 300_000, dateString: new Date(now - 300_000).toISOString(), direction: "Flat" },
      cfg,
      "mmol",
      now,
    );
    expect(ok).toHaveLength(0);

    // 2. Urgent low + rapid drop -> 2 alerts (urgent_low level 2 + rapid level 1)
    const urgLow = evaluateGlucoseAlerts(
      { _id: "2", type: "sgv", sgv: 52, date: now, dateString: new Date(now).toISOString(), direction: "DoubleDown" },
      { _id: "1", type: "sgv", sgv: 78, date: now - 300_000, dateString: new Date(now - 300_000).toISOString(), direction: "SingleDown" },
      cfg,
      "mmol",
      now,
    );
    expect(urgLow.map((a) => [a.group, a.level])).toEqual([["urgent_low", 2], ["rapid", 1]]);

    // 3. Urgent high -> level 2
    const urgHigh = evaluateGlucoseAlerts(
      { _id: "3", type: "sgv", sgv: 285, date: now, dateString: new Date(now).toISOString(), direction: "SingleUp" },
      null,
      cfg,
      "mg/dl",
      now,
    );
    expect(urgHigh).toHaveLength(1);
    expect(urgHigh[0]).toMatchObject({ group: "urgent_high", level: 2 });

    // 4. Stale data evaluation (15m warn, 30m urgent)
    expect(evaluateStaleAlert(now - 10 * 60_000, cfg, now)).toBeNull();
    expect(evaluateStaleAlert(now - 16 * 60_000, cfg, now)).toMatchObject({ group: "stale", level: 1 });
    expect(evaluateStaleAlert(now - 35 * 60_000, cfg, now)).toMatchObject({ group: "stale", level: 2 });

    // 5. All 7 notification channel builders
    const sampleAlert: ActiveAlert = urgLow[0]!;
    const channels: NotificationChannelConfig[] = [
      { id: "c1", name: "MyBark", type: "bark", enabled: true, url: "https://api.day.app/testkey", sound: "alarm" },
      { id: "c2", name: "MyTG", type: "telegram", enabled: true, token: "123:abc", chatId: "999" },
      { id: "c3", name: "WeCom", type: "wecom", enabled: true, url: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k" },
      { id: "c4", name: "Feishu", type: "feishu", enabled: true, url: "https://open.feishu.cn/open-apis/bot/v2/hook/k" },
      { id: "c5", name: "DingTalk", type: "dingtalk", enabled: true, url: "https://oapi.dingtalk.com/robot/send?access_token=k" },
      { id: "c6", name: "Pushover", type: "pushover", enabled: true, token: "app1", chatId: "usr1" },
      { id: "c7", name: "Hook", type: "webhook", enabled: true, url: "https://hook.example.test/ns", token: "sec" },
    ];

    for (const ch of channels) {
      const built = buildChannelRequest(ch, sampleAlert, "Lightscout");
      expect(built).not.toBeNull();
      expect(built!.url).toContain("https://");
      const body = JSON.parse(String(built!.init.body)) as Record<string, unknown>;
      if (ch.type === "bark") {
        expect(body.level).toBe("timeSensitive");
        expect(body.sound).toBe("alarm");
      } else if (ch.type === "telegram") {
        expect(body.chat_id).toBe("999");
      } else if (ch.type === "wecom") {
        expect(body.msgtype).toBe("markdown");
      } else if (ch.type === "feishu") {
        expect(body.msg_type).toBe("text");
      } else if (ch.type === "dingtalk") {
        expect(body.msgtype).toBe("markdown");
      } else if (ch.type === "pushover") {
        expect(body.priority).toBe(1);
      } else if (ch.type === "webhook") {
        expect(body.source).toBe("yoyi");
      }
    }
  });

  it("streams live SGV & alert pushes over /ws and /socket.io with 0 SQLite heartbeat writes, plus snooze & stale alarm", async () => {
    const tenant = "rt-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;

    // 1. Configure a Bark channel via /api/v2/notifications/config & intercept outbound alertFetch
    const cfgRes = await SELF.fetch(`https://lightscout.test/api/v2/notifications/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        urgentLow: 55,
        low: 80,
        high: 180,
        urgentHigh: 260,
        cooldownMins: 15,
        channels: [
          { id: "bark1", name: "iPhone", type: "bark", enabled: true, url: "https://api.day.app/fakekey" },
        ],
      }),
    });
    expect(cfgRes.status).toBe(200);

    const pushedPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    await runInDurableObject(stub, async (instance) => {
      instance.alertFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        pushedPayloads.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ code: 200 }), { status: 200 });
      }) as typeof fetch;
    });

    // 2. Connect modern `/ws` client (verify hello + zero-write ping/pong)
    const wsRes = await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    const wsQ = createMessageQueue(ws);
    ws.accept();
    const hello = JSON.parse(await wsQ.next()) as { type: string; authorized: boolean };
    expect(hello.type).toBe("hello");
    expect(hello.authorized).toBe(true);

    // Connect Socket.IO v4 WebSocket client
    const sioRes = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=websocket&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(sioRes.status).toBe(101);
    const sio = sioRes.webSocket!;
    const sioQ = createMessageQueue(sio);
    sio.accept();
    const openFrame = await sioQ.next();
    expect(openFrame.startsWith("0{")).toBe(true);
    sio.send("40");
    expect((await sioQ.next()).startsWith("40{")).toBe(true);

    // Verify Socket.IO polling handshake hint still works for legacy clients
    const pollHint = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&tenant=${tenant}`);
    expect(pollHint.status).toBe(200);
    expect(await pollHint.text()).toContain('"upgrades":["websocket"]');

    // 3. Heartbeats ("ping" on /ws and "2" on /socket.io) MUST perform 0 SQLite writes!
    let hbWrites = 0;
    let restoreSql: (() => void) | null = null;
    await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      const orig = sql.exec.bind(sql);
      sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
        const cur = orig(s, ...b);
        hbWrites += cur.rowsWritten;
        return cur;
      }) as typeof sql.exec;
      restoreSql = () => {
        sql.exec = orig;
      };
    });
    try {
      ws.send("ping");
      expect(await wsQ.next()).toBe("pong");

      sio.send("2");
      expect(await sioQ.next()).toBe("3");
    } finally {
      await runInDurableObject(stub, async () => {
        restoreSql?.();
      });
    }
    expect(hbWrites).toBe(0);

    // 4. Upload a live urgent-low SGV -> BOTH /ws and /socket.io receive live data + alert, AND Bark push fires!
    const now = Date.now();
    const postRes = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{
        type: "sgv",
        sgv: 50,
        date: now,
        direction: "SingleDown",
        device: "dexcom-g7",
      }]),
    });
    expect(postRes.status).toBe(200);

    const wsMsg1 = JSON.parse(await wsQ.next()) as { type: string; collection: string };
    expect(wsMsg1.type).toBe("update");
    expect(wsMsg1.collection).toBe("entries");
    const wsMsg2 = JSON.parse(await wsQ.next()) as { type: string; alert: { group: string; level: number } };
    expect(wsMsg2.type).toBe("alert");
    expect(wsMsg2.alert).toMatchObject({ group: "urgent_low", level: 2 });

    const sioMsg1 = await sioQ.next();
    expect(sioMsg1.startsWith('42["dataUpdate",')).toBe(true);
    const sioMsg2 = await sioQ.next();
    expect(sioMsg2.startsWith('42["urgent_alarm",')).toBe(true);

    // Wait briefly for waitUntil dispatch
    await new Promise((r) => setTimeout(r, 20));
    expect(pushedPayloads.length).toBe(1);
    expect(pushedPayloads[0]!.url).toBe("https://api.day.app/fakekey");
    expect(String(pushedPayloads[0]!.body.title)).toContain("极低血糖");

    // 5. Snooze via /api/v2/notifications/ack clears active alert and suppresses repeat push
    const ackRes = await SELF.fetch(`https://lightscout.test/api/v2/notifications/ack?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ group: "urgent_low", minutes: 30 }),
    });
    expect(ackRes.status).toBe(200);

    const notifRes = await SELF.fetch(`https://lightscout.test/api/v2/notifications?tenant=${tenant}`);
    const notifBody = await notifRes.json() as { active: unknown[]; history: unknown[] };
    expect(notifBody.active).toHaveLength(0);
    expect(notifBody.history.length).toBeGreaterThanOrEqual(1);

    // 6. Test stale-data alarm() trigger when latest SGV is 20 minutes old
    await runInDurableObject(stub, async (instance, state) => {
      state.storage.sql.exec("UPDATE entries SET date_ms = ?", Date.now() - 20 * 60_000);
      await instance.alarm();
    });
    expect(pushedPayloads.length).toBe(2);
    expect(String(pushedPayloads[1]!.body.title)).toContain("数据延迟");

    ws.close(1000, "done");
    sio.close(1000, "done");
  });

  it("supports AAPS NSClientV3 Socket.IO /storage & /alarm namespaces, subscribe ack, and live storage create push", async () => {
    const tenant = "sio-aaps-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // Create an AAPS admin access token
    const { accessToken } = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "AAPS", roles: ["admin"] }),
    })).json() as { accessToken: string };

    // Connect Engine.IO v4 WebSocket for /storage namespace
    const sioRes = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=websocket&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(sioRes.status).toBe(101);
    const sio = sioRes.webSocket!;
    const q = createMessageQueue(sio);
    sio.accept();

    const openFrame = await q.next();
    expect(openFrame.startsWith("0{")).toBe(true);

    // 1. Connect to /storage and /alarm namespaces
    sio.send("40/storage,");
    const storageConn = await q.next();
    expect(storageConn.startsWith("40/storage,{")).toBe(true);

    sio.send("40/alarm,");
    const alarmConn = await q.next();
    expect(alarmConn.startsWith("40/alarm,{")).toBe(true);

    // 2. AAPS emits subscribe with JSON-string payload + ack id `0`
    const subPayload = JSON.stringify({
      accessToken,
      collections: ["devicestatus", "entries", "profile", "treatments", "foods", "settings"],
    });
    sio.send(`42/storage,0${JSON.stringify(["subscribe", subPayload])}`);
    const storageAck = await q.next();
    expect(storageAck.startsWith("43/storage,0[")).toBe(true);
    const ackJson = JSON.parse(storageAck.slice("43/storage,0".length)) as Array<{ success: boolean; collections: string[] }>;
    expect(ackJson[0]!.success).toBe(true);
    expect(ackJson[0]!.collections).toContain("entries");
    expect(ackJson[0]!.collections).toContain("foods");

    sio.send(`42/alarm,1${JSON.stringify(["subscribe", JSON.stringify({ accessToken })])}`);
    const alarmAck = await q.next();
    expect(alarmAck.startsWith("43/alarm,1[")).toBe(true);
    const alarmAckJson = JSON.parse(alarmAck.slice("43/alarm,1".length)) as Array<{ success: boolean }>;
    expect(alarmAckJson[0]!.success).toBe(true);

    // 3. Posting a new SGV pushes AAPS `/storage` create frame: 42/storage,["create",{"colName":"entries","doc":{...}}]
    const postRes = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 112, date: Date.now(), direction: "Flat", device: "xdrip" }]),
    });
    expect(postRes.status).toBe(200);

    const pushFrame = await q.next();
    expect(pushFrame.startsWith("42/storage,")).toBe(true);
    const [evtName, evtBody] = JSON.parse(pushFrame.slice("42/storage,".length)) as [
      string,
      { colName: string; doc: { sgv: number; srvModified: number } },
    ];
    expect(evtName).toBe("create");
    expect(evtBody.colName).toBe("entries");
    expect(evtBody.doc.sgv).toBe(112);
    expect(typeof evtBody.doc.srvModified).toBe("number");

    // 4. Creating & deleting a treatment pushes both `create` and AAPS-format `delete` frames to `/storage`
    const trPostRes = await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ eventType: "Temp Basal", duration: 30, percent: 50, created_at: new Date().toISOString() }]),
    });
    expect(trPostRes.status).toBe(200);
    const createdTr = (await trPostRes.json() as Array<{ _id: string }>)[0]!;
    const trCreateFrame = await q.next();
    expect(trCreateFrame.startsWith("42/storage,")).toBe(true);
    expect(trCreateFrame).toContain('"colName":"treatments"');
    expect(trCreateFrame).toContain('"percent":50');

    const trDelRes = await SELF.fetch(`https://lightscout.test/api/v1/treatments/${createdTr._id}?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    });
    expect(trDelRes.status).toBe(200);
    const trDelFrame = await q.next();
    expect(trDelFrame.startsWith("42/storage,")).toBe(true);
    const [delEvt, delBody] = JSON.parse(trDelFrame.slice("42/storage,".length)) as [
      string,
      { colName: string; identifier: string },
    ];
    expect(delEvt).toBe("delete");
    expect(delBody.colName).toBe("treatments");
    expect(delBody.identifier).toBe(createdTr._id);

    sio.close(1000, "done");
  });

  it("completes Engine.IO v4 HTTP polling -> WebSocket sid upgrade handshake without re-sending 0{open} (eliminates AAPS reconnect storm)", async () => {
    const tenant = "sio-upgrade-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    const { accessToken } = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "AAPS", roles: ["admin"] }),
    })).json() as { accessToken: string };

    // 1. Initial HTTP polling handshake (no sid)
    const p1 = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&tenant=${tenant}`);
    expect(p1.status).toBe(200);
    const p1Text = await p1.text();
    expect(p1Text.startsWith("0{")).toBe(true);
    const { sid } = JSON.parse(p1Text.slice(1)) as { sid: string };
    expect(sid).toBeTruthy();

    // 2. Polling POST connects `/storage` namespace
    const p2 = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&sid=${sid}&tenant=${tenant}`, {
      method: "POST",
      body: "40/storage,",
    });
    expect(p2.status).toBe(200);
    expect(await p2.text()).toBe("ok");

    // 3. Polling GET drains `40/storage,{"sid":"..."}`
    const p3 = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&sid=${sid}&tenant=${tenant}`);
    expect(p3.status).toBe(200);
    expect(await p3.text()).toBe(`40/storage,${JSON.stringify({ sid })}`);

    // 4. WebSocket upgrade WITH `sid` MUST NOT re-send `0{open}` — answers `2probe` directly with `3probe`!
    const wsUp = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=websocket&sid=${sid}&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(wsUp.status).toBe(101);
    const ws = wsUp.webSocket!;
    const q = createMessageQueue(ws);
    ws.accept();

    // Even while WS is open (pre-`"5"`), a polling POST subscribe MUST still route its ack via polling GET (never prematurely onto upgrading WS!)
    const pSub = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&sid=${sid}&tenant=${tenant}`, {
      method: "POST",
      body: `42/storage,0${JSON.stringify(["subscribe", JSON.stringify({ accessToken, collections: ["entries"] })])}`,
    });
    expect(pSub.status).toBe(200);
    const pSubAck = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&sid=${sid}&tenant=${tenant}`);
    expect(pSubAck.status).toBe(200);
    const pSubAckText = await pSubAck.text();
    expect(pSubAckText.startsWith("43/storage,0[")).toBe(true);
    const parsedAck = JSON.parse(pSubAckText.slice("43/storage,0".length)) as Array<{ success: boolean; collections: string[] }>;
    expect(parsedAck[0]!.success).toBe(true);
    expect(parsedAck[0]!.collections).toEqual(["entries"]);

    // Next polling GET MUST wait while WS is unprobed (no 0ms `"6"` spin-loop!) and flush `"6"` as soon as `2probe` arrives
    let noopResolvedEarly = false;
    const pNoopPromise = SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=polling&sid=${sid}&tenant=${tenant}`)
      .then(async (res) => {
        noopResolvedEarly = true;
        return await res.text();
      });
    await new Promise((r) => setTimeout(r, 200));
    expect(noopResolvedEarly).toBe(false);

    ws.send("2probe");
    const firstFrame = await q.next();
    expect(firstFrame).toBe("3probe"); // Proves neither `0{open}` nor polling ack leaked onto pre-upgraded WS!
    expect(await pNoopPromise).toBe("6");

    // 5. Complete upgrade (`5`) — upgraded WS inherits subscribed `/storage` collections cleanly
    ws.send("5");

    // 6. Live push arrives on upgraded `/storage` socket WITHOUT computing browser-only 11-pill properties!
    const stub = env.STORE.get(env.STORE.idFromName(tenant));
    // Warm up devicestatus lazy clock once, then assert steady-state AAPS-only upload does 0 SQL reads & <= 2 SQL calls
    expect((await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ device: "openaps://Pixel7", uploaderBattery: 85, created_at: new Date(Date.now() - 60_000).toISOString() }]),
    })).status).toBe(200);
    const snapBeforeDs = await runInDurableObject(stub, (inst) => (inst as unknown as LightscoutStore).quotaMeter.snapshot());
    expect((await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ device: "openaps://Pixel7", uploaderBattery: 84, created_at: new Date().toISOString() }]),
    })).status).toBe(200);
    const snapAfterDs = await runInDurableObject(stub, (inst) => (inst as unknown as LightscoutStore).quotaMeter.snapshot());
    expect(snapAfterDs.rowsRead - snapBeforeDs.rowsRead).toBe(0);
    expect(snapAfterDs.sqlCalls - snapBeforeDs.sqlCalls).toBeLessThanOrEqual(2);

    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 125, date: Date.now(), direction: "Flat", device: "xdrip" }]),
    })).status).toBe(200);
    const livePush = await q.next();
    expect(livePush.startsWith("42/storage,")).toBe(true);
    expect(livePush).toContain('"sgv":125');

    ws.close(1000, "done");
  });

  it("pushes minimal changed properties on SGV/battery while preserving instant full closed-loop updates and caches quota scans", async () => {
    const tenant = "ws-delta-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const now = Date.now();

    // Seed baseline data (10 devicestatus + 5 treatments) so any accidental full-recompute would show up in rowsRead
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(
        Array.from({ length: 10 }, (_, i) => ({
          device: "xDrip-seed",
          created_at: new Date(now - (12 - i) * 60_000).toISOString(),
          uploaderBattery: 70 + i,
        })),
      ),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(
        Array.from({ length: 5 }, (_, i) => ({
          eventType: "Meal Bolus",
          insulin: 1.0,
          carbs: 10,
          created_at: new Date(now - (60 - i * 5) * 60_000).toISOString(),
        })),
      ),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/entries?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 118, date: now - 300_000, direction: "Flat" }]),
    });

    // Attach always-on browser `/ws` screen (simulating phone left on desk 24/7)
    const wsRes = await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(wsRes.status).toBe(101);
    const ws = wsRes.webSocket!;
    ws.accept();
    const inbox: Array<Record<string, unknown>> = [];
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data === "string" && ev.data.startsWith("{")) {
        inbox.push(JSON.parse(ev.data) as Record<string, unknown>);
      }
    });

    // 1. Plain SGV upload with browser connected: MUST push ONLY bgnow/delta/direction/timeago with <= 3 SQL reads!
    const snapBeforeSgv = await runInDurableObject(stub, (inst) => inst.quotaMeter.snapshot());
    const sgvRes = await SELF.fetch(`https://lightscout.test/api/v1/entries?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 124, date: now - 5_000, direction: "Flat", device: "xDrip" }]),
    });
    expect(sgvRes.status).toBe(200);
    const snapAfterSgv = await runInDurableObject(stub, (inst) => inst.quotaMeter.snapshot());
    expect(snapAfterSgv.rowsRead - snapBeforeSgv.rowsRead).toBeLessThanOrEqual(3);

    await new Promise((r) => setTimeout(r, 30));
    const sgvUpdate = inbox.find((m) => m.type === "update" && m.collection === "entries") as { properties?: Record<string, unknown> } | undefined;
    expect(sgvUpdate?.properties).toBeDefined();
    expect(Object.keys(sgvUpdate!.properties!).sort()).toEqual(["bgnow", "delta", "direction", "timeago"]);

    // 2. Plain xDrip battery-only devicestatus: MUST push ONLY `upbat` (never scans treatments/profiles!)
    const batRes = await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ device: "xDrip-Pixel7", created_at: new Date(now - 3_000).toISOString(), uploaderBattery: 84 }]),
    });
    expect(batRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    const batUpdate = inbox.filter((m) => m.type === "update" && m.collection === "devicestatus").at(-1) as { properties?: Record<string, unknown> } | undefined;
    expect(Object.keys(batUpdate!.properties!)).toEqual(["upbat"]);

    // 3. Closed-loop (AAPS/Loop) devicestatus: MUST STILL push full instant closed-loop pills!
    const loopRes = await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{
        device: "openaps://Pixel7",
        created_at: new Date(now - 1_000).toISOString(),
        pump: { reservoir: 142.5 },
        openaps: { iob: { iob: 2.35 }, enacted: { COB: 18, predBGs: { IOB: [124, 120, 115] } } },
      }]),
    });
    expect(loopRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    const loopUpdate = inbox.filter((m) => m.type === "update" && m.collection === "devicestatus").at(-1) as { properties?: Record<string, unknown> } | undefined;
    expect(Object.keys(loopUpdate!.properties!).sort()).toEqual(["cob", "iob", "loop", "openaps", "pump", "upbat"]);

    // 4. Quota report 60s memory cache: second consecutive GET /api/v2/system/quota MUST incur 0 SQL reads!
    const q1 = await SELF.fetch(`https://lightscout.test/api/v2/system/quota?tenant=${tenant}`, { headers: admin });
    expect(q1.status).toBe(200);
    const snapBeforeQ2 = await runInDurableObject(stub, (inst) => inst.quotaMeter.snapshot());
    const q2 = await SELF.fetch(`https://lightscout.test/api/v2/system/quota?tenant=${tenant}`, { headers: admin });
    expect(q2.status).toBe(200);
    const snapAfterQ2 = await runInDurableObject(stub, (inst) => inst.quotaMeter.snapshot());
    expect(snapAfterQ2.rowsRead - snapBeforeQ2.rowsRead).toBe(0);

    ws.close(1000, "done");
  });
});
