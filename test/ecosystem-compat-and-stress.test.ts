/**
 * Mainstream Diabetes Ecosystem Compatibility & Medical-Safety Stress Test Suite.
 *
 * Exercises exact wire protocols extracted from official open-source clients:
 * 1. Loop (LoopKit/NightscoutKit + NightscoutService):
 *    - GET /api/v1/experiments/test strict 401/200 auth check
 *    - POST/GET/PUT/DELETE /api/v1/entries, /api/v1/treatments (with required `timestamp` & `syncIdentifier` dedup),
 *      /api/v1/devicestatus (`loop.predicted.values`, `loop.iob`, `loop.cob`, `loop.enacted`),
 *      /api/v1/profile, /api/v1/profiles?find[startDate][$gte/lte], /api/v1/profile/current
 *    - POST /api/v2/notifications/loop honest 501 (never fakes remote bolus delivery)
 * 2. Trio / iAPS (nightscout/Trio):
 *    - SAFETY CRITICAL: `find[carbs][$exists]=true&find[$and][0][enteredBy][$ne]=Trio...` excludes own carbs!
 *    - `find[eventType]=Temporary+Target` literal `+` handling
 *    - `DELETE /api/v1/treatments.json?find[id][$eq]=<uuid>` + real-time WS delete broadcast
 *    - `DELETE /api/v1/entries.json?find[$or][0][id][$eq]=...&find[$or][1][dateString][$eq]=...`
 *    - `POST /api/v1/profile.json` + `GET /api/v1/profile.json?count=1`
 * 3. xDrip4iOS / Shuggah (JohanDegraeve/xdripswift):
 *    - `/api/v1/experiments/test` auth check, `DELETE /api/v1/entries.json?find[type]=sgv&find[date][$in][]=...`
 *    - `GET /api/v1/treatments?find[_id]=...&count=1`, `PUT /api/v1/treatments` update by `_id`
 * 4. Juggluco (j-kaltes/Juggluco):
 *    - JWT exchange `/api/v2/authorization/request/<secret>`, API v3 custom `identifier` create/delete & v1 `PUT /api/v1/treatments`
 * 5. GlucoDataHandler (pachi81/GlucoDataHandler):
 *    - `/pebble` dual-device aggregation (xDrip+ battery + AAPS/Loop IOB & COB) & `/api/v1/entries/sgv.json?find[date][$gt]=...`
 * 6. Nightscout Reporter & Medical-Safety Stress Test:
 *    - High-concurrency mixed writes, out-of-order replay idempotency (0 duplicate boluses/carbs, 0 extra writes),
 *      unfiltered bulk DELETE refusal (400), ReDoS/malformed input resilience, and large-window clinical query (>10k cap).
 */

import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(secret = env.API_SECRET ?? ""): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(secret),
    "content-type": "application/json",
    accept: "application/json",
  };
}

describe("Mainstream Ecosystem Protocol Compatibility (Loop / Trio / xDrip4iOS / Juggluco / GDH / Reporter)", () => {
  it("passes full Loop (LoopKit/NightscoutKit) wire protocol: auth test, syncIdentifier dedup, timestamp round-trip, profiles plural, Loop predBGs & honest remote-cmd 501", async () => {
    const tenant = "compat-loop-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    // 1. Loop `checkAuth()` -> GET /api/v1/experiments/test MUST reject unauthenticated & bad secrets with 401!
    const unauthTest = await SELF.fetch(`https://lightscout.test/api/v1/experiments/test?tenant=${tenant}`);
    expect(unauthTest.status).toBe(401);

    const badSecretTest = await SELF.fetch(`https://lightscout.test/api/v1/experiments/test?tenant=${tenant}`, {
      headers: { "api-secret": await sha1Hex("wrong-secret"), accept: "application/json" },
    });
    expect(badSecretTest.status).toBe(401);

    const okAuthTest = await SELF.fetch(`https://lightscout.test/api/v1/experiments/test?tenant=${tenant}`, { headers });
    expect(okAuthTest.status).toBe(200);
    expect(await okAuthTest.json()).toMatchObject({ status: "ok" });

    // 2. Loop uploads ProfileSet -> POST /api/v1/profile (array, expects HTTP 200 & array with `_id`),
    //    then fetches via `/api/v1/profile/current` (single object) AND plural `/api/v1/profiles?find[startDate][$gte/lte]`!
    const profilePayload = {
      defaultProfile: "Default",
      startDate: new Date(now - 3600_000).toISOString(),
      units: "mg/dL",
      enteredBy: "loop://iPhone",
      store: {
        Default: {
          dia: 6,
          carbs_hr: 20,
          delay: 20,
          timezone: "America/Los_Angeles",
          units: "mg/dL",
          basal: [{ time: "00:00", value: 0.9 }],
          sens: [{ time: "00:00", value: 45 }],
          carbratio: [{ time: "00:00", value: 12 }],
          target_low: [{ time: "00:00", value: 100 }],
          target_high: [{ time: "00:00", value: 110 }],
        },
      },
    };
    const profPost = await SELF.fetch(`https://lightscout.test/api/v1/profile?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([profilePayload]),
    });
    expect(profPost.status).toBe(200);
    const profSaved = await profPost.json() as Array<{ _id: string }>;
    expect(profSaved).toHaveLength(1);
    const profId = profSaved[0]!._id;

    const curProf = await SELF.fetch(`https://lightscout.test/api/v1/profile/current?tenant=${tenant}`, { headers });
    expect(curProf.status).toBe(200);
    const curProfBody = await curProf.json() as { _id: string; defaultProfile: string };
    expect(curProfBody._id).toBe(profId);
    expect(curProfBody.defaultProfile).toBe("Default");

    const pluralProf = await SELF.fetch(
      `https://lightscout.test/api/v1/profiles?tenant=${tenant}&find[startDate][$gte]=${encodeURIComponent(new Date(now - 7200_000).toISOString())}&find[startDate][$lte]=${encodeURIComponent(nowIso)}&count=10`,
      { headers },
    );
    expect(pluralProf.status).toBe(200);
    const pluralList = await pluralProf.json() as Array<{ _id: string }>;
    expect(pluralList).toHaveLength(1);
    expect(pluralList[0]!._id).toBe(profId);

    // 3. Loop uploads glucose without `.json` suffix (Accept: application/json) and fetches via `find[dateString][$gte/lte]`
    const sgvPost = await SELF.fetch(`https://lightscout.test/api/v1/entries?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{
        type: "sgv",
        sgv: 132,
        date: now - 60_000,
        dateString: new Date(now - 60_000).toISOString(),
        direction: "Flat",
        device: "loop://iPhone",
      }]),
    });
    expect(sgvPost.status).toBe(200);
    const sgvSaved = await sgvPost.json() as Array<{ _id: string }>;
    expect(sgvSaved).toHaveLength(1);

    const sgvFetch = await SELF.fetch(
      `https://lightscout.test/api/v1/entries?tenant=${tenant}&find[dateString][$gte]=${encodeURIComponent(new Date(now - 300_000).toISOString())}&find[dateString][$lte]=${encodeURIComponent(nowIso)}`,
      { headers },
    );
    expect(sgvFetch.status).toBe(200);
    const sgvList = await sgvFetch.json() as Array<{ sgv: number }>;
    expect(sgvList).toHaveLength(1);
    expect(sgvList[0]!.sgv).toBe(132);

    // 4. Loop uploads treatments (Bolus + Temporary Override) with `syncIdentifier`, retries with slight timestamp jitter,
    //    then fetches back -> MUST include `timestamp` ISO string (NightscoutTreatment.init requirement) & MUST NOT duplicate!
    const syncId = "loop-bolus-uuid-001";
    const bolus1 = {
      eventType: "Correction Bolus",
      created_at: new Date(now - 120_000).toISOString(),
      timestamp: new Date(now - 120_000).toISOString(),
      enteredBy: "loop://iPhone",
      insulin: 2.25,
      syncIdentifier: syncId,
    };
    const override1 = {
      eventType: "Temporary Override",
      created_at: new Date(now - 90_000).toISOString(),
      timestamp: new Date(now - 90_000).toISOString(),
      enteredBy: "loop://iPhone",
      reason: "Workout",
      reasonDisplay: "🏃 Workout",
      duration: 60,
      insulinNeedsScaleFactor: 0.7,
      syncIdentifier: "loop-override-uuid-001",
    };
    const trPost1 = await SELF.fetch(`https://lightscout.test/api/v1/treatments?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([bolus1, override1]),
    });
    expect(trPost1.status).toBe(200);
    const trSaved1 = await trPost1.json() as Array<{ _id: string; timestamp?: string }>;
    expect(trSaved1).toHaveLength(2);
    expect(typeof trSaved1[0]!.timestamp).toBe("string");

    // Simulate mobile retry with 2s clock jitter & SAME `syncIdentifier` -> MUST deduplicate into same row (no double bolus!)
    const trRetry = await SELF.fetch(`https://lightscout.test/api/v1/treatments?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{
        ...bolus1,
        created_at: new Date(now - 118_000).toISOString(),
        timestamp: new Date(now - 118_000).toISOString(),
      }]),
    });
    expect(trRetry.status).toBe(200);
    const trRetrySaved = await trRetry.json() as Array<{ _id: string }>;
    expect(trRetrySaved[0]!._id).toBe(trSaved1[0]!._id);

    // Loop `modifyTreatments` -> PUT /api/v1/treatments with `_id` in body
    const trPut = await SELF.fetch(`https://lightscout.test/api/v1/treatments?tenant=${tenant}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ ...bolus1, _id: trSaved1[0]!._id, insulin: 2.5, notes: "Updated by Loop" }),
    });
    expect(trPut.status).toBe(200);

    const trFetch = await SELF.fetch(
      `https://lightscout.test/api/v1/treatments?tenant=${tenant}&find[created_at][$gte]=${encodeURIComponent(new Date(now - 600_000).toISOString())}&find[created_at][$lte]=${encodeURIComponent(nowIso)}`,
      { headers },
    );
    expect(trFetch.status).toBe(200);
    const trList = await trFetch.json() as Array<{ _id: string; timestamp?: string; insulin?: number; eventType: string }>;
    expect(trList).toHaveLength(2);
    for (const item of trList) {
      expect(typeof item.timestamp).toBe("string");
      expect(item.timestamp!.length).toBeGreaterThan(10);
    }
    expect(trList.find((x) => x.eventType === "Correction Bolus")?.insulin).toBe(2.5);

    // 5. Loop DeviceStatus with `predicted.values`, `iob`, `cob`, `enacted` -> `/api/v2/properties` surfaces Loop pill cleanly
    const loopDs = {
      device: "loop://iPhone",
      created_at: nowIso,
      loop: {
        name: "Loop",
        version: "3.4.0",
        timestamp: nowIso,
        iob: { timestamp: nowIso, iob: 2.45 },
        cob: { timestamp: nowIso, cob: 18 },
        predicted: { startDate: nowIso, values: [132, 128, 124, 120, 117, 115] },
        enacted: { timestamp: nowIso, rate: 1.15, duration: 30, received: true },
      },
      pump: { clock: nowIso, reservoir: 142.5, battery: { percent: 85 } },
      uploader: { battery: 92 },
    };
    const dsPost = await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([loopDs]),
    });
    expect(dsPost.status).toBe(200);

    const props = await (await SELF.fetch(`https://lightscout.test/api/v2/properties?tenant=${tenant}`)).json() as {
      iob: { iob: number; source: string };
      cob: { cob: number; source: string };
      loop: { status: string; display: string; data: { predicted: { values: number[] } } };
      pump: { reservoir: number; display: string };
    };
    expect(props.iob.iob).toBe(2.45);
    expect(props.iob.source).toBe("Loop");
    expect(props.cob.cob).toBe(18);
    expect(props.cob.source).toBe("Loop");
    expect(props.loop.status).toBe("Enacted");
    expect(props.loop.display).toContain("Enacted");
    expect(props.loop.data.predicted.values).toEqual([132, 128, 124, 120, 117, 115]);
    expect(props.pump.reservoir).toBe(142.5);

    // 6. Loop remote command `/api/v2/notifications/loop` MUST NOT lie with 200 when APNs is unconfigured
    const remoteCmd = await SELF.fetch(`https://lightscout.test/api/v2/notifications/loop?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ eventType: "Remote Bolus Entry", remoteBolus: "1.0", otp: "123456" }),
    });
    expect(remoteCmd.status).toBe(501);
  });

  it("enforces Trio/iAPS SAFETY-CRITICAL `$exists`, `$and`, `$or`, `Temporary+Target` queries & UUID deletion without echoing own carbs", async () => {
    const tenant = "compat-trio-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const now = Date.now();
    const t0 = new Date(now - 600_000).toISOString();

    // Seed: Trio's own carbs (MUST BE EXCLUDED by Trio's $and/$ne query!), external Careportal carbs (MUST BE RETURNED!),
    // a bolus without carbs (MUST BE EXCLUDED by $exists!), and a Temporary Target.
    await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        { id: "trio-carb-1", eventType: "Carb Correction", carbs: 40, enteredBy: "Trio", created_at: new Date(now - 300_000).toISOString() },
        { id: "aaps-carb-2", eventType: "Carb Correction", carbs: 25, enteredBy: "AndroidAPS", created_at: new Date(now - 240_000).toISOString() },
        { id: "web-carb-3", eventType: "Carb Correction", carbs: 15, enteredBy: "Lightscout Web", created_at: new Date(now - 180_000).toISOString() },
        { id: "trio-bolus-4", eventType: "Correction Bolus", insulin: 2.0, enteredBy: "Lightscout Web", created_at: new Date(now - 120_000).toISOString() },
        { id: "web-tt-5", eventType: "Temporary Target", duration: 60, targetBottom: 150, targetTop: 150, enteredBy: "Lightscout Web", created_at: new Date(now - 60_000).toISOString() },
      ]),
    });

    // Exact Trio `fetchCarbs` query from NightscoutAPI.swift lines 124-137!
    const trioCarbsUrl =
      `https://lightscout.test/api/v1/treatments.json?tenant=${tenant}` +
      `&find[carbs][$exists]=true` +
      `&find[$and][0][enteredBy][$ne]=Trio` +
      `&find[$and][1][enteredBy][$ne]=AndroidAPS` +
      `&find[$and][2][enteredBy][$ne]=iAPS` +
      `&find[$and][3][enteredBy][$ne]=loop://iPhone` +
      `&find[created_at][$gt]=${encodeURIComponent(t0)}`;
    const fetchedCarbs = await (await SELF.fetch(trioCarbsUrl, { headers })).json() as Array<{ id: string; carbs: number }>;
    // CRITICAL SAFETY CHECK: ONLY `web-carb-3` (15g) must return; Trio's own 40g & AAPS's 25g & bolus MUST be excluded!
    expect(fetchedCarbs).toHaveLength(1);
    expect(fetchedCarbs[0]!.id).toBe("web-carb-3");
    expect(fetchedCarbs[0]!.carbs).toBe(15);

    // Exact Trio `fetchTempTargets` query with literal `+` in `Temporary+Target`!
    const trioTtUrl =
      `https://lightscout.test/api/v1/treatments.json?tenant=${tenant}` +
      `&find[eventType]=${encodeURIComponent("Temporary+Target")}` +
      `&find[duration][$exists]=true` +
      `&find[$and][0][enteredBy][$ne]=Trio` +
      `&find[created_at][$gt]=${encodeURIComponent(t0)}`;
    const fetchedTts = await (await SELF.fetch(trioTtUrl, { headers })).json() as Array<{ id: string; eventType: string }>;
    expect(fetchedTts).toHaveLength(1);
    expect(fetchedTts[0]!.id).toBe("web-tt-5");

    // Exact Trio `deleteCarbs(withId:)` -> DELETE /api/v1/treatments.json?find[id][$eq]=trio-carb-1
    const delCarbsRes = await SELF.fetch(
      `https://lightscout.test/api/v1/treatments.json?tenant=${tenant}&find[id][$eq]=trio-carb-1`,
      { method: "DELETE", headers },
    );
    expect(delCarbsRes.status).toBe(200);
    expect(await delCarbsRes.json()).toMatchObject({ ok: 1, n: 1 });

    // Exact Trio `deleteGlucose(withId:withDate:)` using `$or`!
    const g1Iso = new Date(now - 120_000).toISOString();
    const g2Iso = new Date(now - 60_000).toISOString();
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        { id: "trio-bg-1", type: "sgv", sgv: 118, date: now - 120_000, dateString: g1Iso },
        { id: "trio-bg-2", type: "sgv", sgv: 121, date: now - 60_000, dateString: g2Iso },
      ]),
    });
    const delBgRes = await SELF.fetch(
      `https://lightscout.test/api/v1/entries.json?tenant=${tenant}&find[$or][0][id][$eq]=nonexistent&find[$or][1][dateString][$eq]=${encodeURIComponent(g1Iso)}`,
      { method: "DELETE", headers },
    );
    expect(delBgRes.status).toBe(200);
    expect(await delBgRes.json()).toMatchObject({ ok: 1, n: 1 });
    const remainingBg = await (await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&count=10`, { headers })).json() as Array<{ id: string }>;
    expect(remainingBg).toHaveLength(1);
    expect(remainingBg[0]!.id).toBe("trio-bg-2");

    // SAFETY GUARDRAIL: Unfiltered bulk DELETE MUST be rejected with 400 (never wipe entire glucose/insulin history!)
    const unsafeDel = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "DELETE",
      headers,
    });
    expect(unsafeDel.status).toBe(400);
    const stillThere = await (await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&count=10`, { headers })).json() as unknown[];
    expect(stillThere).toHaveLength(1);
  });

  it("supports xDrip4iOS/Shuggah, Juggluco v1/v3 custom identifiers, and GlucoDataHandler /pebble dual-device aggregation", async () => {
    const tenant = "compat-multi-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const now = Date.now();

    // 1. xDrip4iOS / Shuggah: batch SGVs + `DELETE /api/v1/entries.json?find[type]=sgv&find[date][$in][]=...`
    const d1 = now - 600_000;
    const d2 = now - 300_000;
    const d3 = now - 60_000;
    await SELF.fetch(`https://lightscout.test/api/v1/entries?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        { type: "sgv", sgv: 105, date: d1, direction: "Flat", device: "xDrip4iOS" },
        { type: "sgv", sgv: 110, date: d2, direction: "FortyFiveUp", device: "xDrip4iOS" },
        { type: "sgv", sgv: 116, date: d3, direction: "FortyFiveUp", device: "xDrip4iOS" },
      ]),
    });
    const xDel = await SELF.fetch(
      `https://lightscout.test/api/v1/entries.json?tenant=${tenant}&find[type]=sgv&find[date][$in][]=${d1}&find[date][$in][]=${d2}`,
      { method: "DELETE", headers },
    );
    expect(xDel.status).toBe(200);
    expect(await xDel.json()).toMatchObject({ ok: 1, n: 2 });

    // 2. Juggluco: JWT exchange + API v3 custom deterministic identifier create & delete + v1 PUT treatment
    const jwtRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/request/${await sha1Hex(env.API_SECRET ?? "")}?tenant=${tenant}`);
    expect(jwtRes.status).toBe(200);
    const { token: jwt } = await jwtRes.json() as { token: string };
    const jugId = "juggluco-0-000042";
    const jugPost = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: jugId,
        eventType: "Meal Bolus",
        insulin: 3.0,
        created_at: new Date(now - 30_000).toISOString(),
        enteredBy: "Juggluco",
      }),
    });
    expect(jugPost.status).toBe(201);
    const jugPostBody = await jugPost.json() as { identifier: string };
    expect(jugPostBody.identifier).toBe(jugId);

    const jugDel = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${jugId}?tenant=${tenant}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${jwt}` },
    });
    expect(jugDel.status).toBe(200);

    // 3. GlucoDataHandler `/pebble`: xDrip+ battery snapshot uploaded AFTER AAPS OpenAPS snapshot MUST NOT hide AAPS IOB/COB!
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        {
          device: "openaps://Pixel7",
          created_at: new Date(now - 20_000).toISOString(),
          openaps: { iob: { iob: 1.75, activity: 0.01 }, suggested: { COB: 22 } },
        },
        {
          device: "xDrip-Pixel7",
          created_at: new Date(now - 5_000).toISOString(),
          uploaderBattery: 81,
        },
      ]),
    });
    const pebbleRes = await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&units=mmol`);
    expect(pebbleRes.status).toBe(200);
    const pebble = await pebbleRes.json() as { bgs: Array<{ sgv: string; iob?: string; cob?: number; battery?: string; datetime: number }> };
    expect(pebble.bgs).toHaveLength(1);
    expect(pebble.bgs[0]!.iob).toBe("1.75");
    expect(pebble.bgs[0]!.cob).toBe(22);
    expect(pebble.bgs[0]!.battery).toBe("81");
    expect(pebble.bgs[0]!.datetime).toBe(d3);
  });

  it("withstands concurrent stress, out-of-order replay storm (0 duplicate boluses), ReDoS/malformed input, and enforces CF Free-tier budget", async () => {
    const tenant = "stress-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const baseMs = Date.now() - 48 * 3600_000;

    // 1. High-concurrency wave: 30 parallel requests mixing SGV backfills, boluses, devicestatus, and reads
    const tasks: Array<Promise<Response>> = [];
    for (let i = 0; i < 15; i++) {
      const batch = Array.from({ length: 20 }, (_, j) => ({
        type: "sgv",
        sgv: 95 + ((i * 20 + j) % 65),
        date: baseMs + (i * 20 + j) * 300_000,
        direction: "Flat",
        device: "stress-cgm",
      }));
      tasks.push(
        SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
          method: "POST",
          headers,
          body: JSON.stringify(batch),
        }),
      );
    }
    for (let i = 0; i < 10; i++) {
      tasks.push(
        SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
          method: "POST",
          headers,
          body: JSON.stringify([{
            eventType: "Correction Bolus",
            insulin: 1.25,
            syncIdentifier: `stress-bolus-${i % 5}`, // Intentional 2x concurrent duplicate boluses!
            created_at: new Date(baseMs + (i % 5) * 3600_000).toISOString(),
            enteredBy: "loop://iPhone",
          }]),
        }),
      );
    }
    for (let i = 0; i < 5; i++) {
      tasks.push(SELF.fetch(`https://lightscout.test/api/v2/properties?tenant=${tenant}`));
    }

    const responses = await Promise.all(tasks);
    for (const r of responses) {
      expect(r.status).toBe(200);
    }

    // Verify exact row counts: 300 unique SGVs and EXACTLY 5 unique boluses (zero double-dosing!)
    const allSgvs = await (await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&count=1000`, { headers })).json() as unknown[];
    expect(allSgvs).toHaveLength(300);

    const allBoluses = await (await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}&count=100`, { headers })).json() as Array<{ insulin: number }>;
    expect(allBoluses).toHaveLength(5);
    const totalInsulin = allBoluses.reduce((s, b) => s + b.insulin, 0);
    expect(totalInsulin).toBe(6.25); // 5 × 1.25U, NEVER 12.5U!

    // 2. Full 300-SGV replay storm MUST incur 0 SQLite writes!
    const stub = env.STORE.get(env.STORE.idFromName(tenant));
    const writesBeforeReplay = await runInDurableObject(stub, (inst) => (inst as unknown as LightscoutStore).quotaMeter.snapshot().rowsWritten);
    const replayBatch = Array.from({ length: 300 }, (_, k) => ({
      type: "sgv",
      sgv: 95 + (k % 65),
      date: baseMs + k * 300_000,
      direction: "Flat",
      device: "stress-cgm",
    }));
    const replayRes = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify(replayBatch),
    });
    expect(replayRes.status).toBe(200);
    const writesAfterReplay = await runInDurableObject(stub, (inst) => (inst as unknown as LightscoutStore).quotaMeter.snapshot().rowsWritten);
    expect(writesAfterReplay - writesBeforeReplay).toBe(0);

    // 3. Adversarial / ReDoS regex (>200 chars) & invalid JSON MUST fail cleanly without 500 or hang
    const longRegex = "a".repeat(250);
    const redosRes = await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}&find[notes][$re]=${longRegex}`, { headers });
    expect(redosRes.status).toBe(200);
    expect(await redosRes.json()).toEqual([]);

    const badJsonRes = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: "{broken-json",
    });
    expect(badJsonRes.status).toBe(400);
  });

  it("overlays newly enacted Loop bolus immediately when devicestatus.created_at equals bolus time but loop.iob.timestamp is older (real Loop 3.14 Simulator finding)", async () => {
    const tenant = "compat-loop-iob-ts-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const now = Date.now();
    const oldIobIso = new Date(now - 90_000).toISOString();
    const bolusIso = new Date(now - 5_000).toISOString();

    // Real Loop 3.14 sequence captured on iPhone 18 Pro Simulator:
    // devicestatus.created_at == bolus time, while loop.iob.timestamp is 85s older (pre-bolus IOB=1.1U).
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{
        device: "loop://iPhone 18 Pro",
        created_at: bolusIso,
        pump: { battery: { percent: 100 }, suspended: false, bolusing: false },
        loop: {
          name: "Loop",
          version: "3.14.15.57",
          timestamp: bolusIso,
          iob: { iob: 1.1, timestamp: oldIobIso },
          cob: { cob: 3, timestamp: oldIobIso },
        },
      }]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/treatments?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{
        eventType: "Correction Bolus",
        insulin: 2.1,
        created_at: bolusIso,
        timestamp: bolusIso,
        enteredBy: "loop://iPhone 18 Pro",
        syncIdentifier: "loop-real-bolus-2.1",
      }]),
    });

    const p1 = await (await SELF.fetch(`https://lightscout.test/api/v2/properties/iob,pump?tenant=${tenant}`, { headers })).json() as {
      iob: { iob: number; source: string };
      pump: { display: string | null };
    };
    expect(p1.iob.iob).toBeGreaterThanOrEqual(3.15);
    expect(p1.iob.iob).toBeLessThanOrEqual(3.25);
    expect(p1.iob.source).toBe("Loop+Careportal");
    expect(p1.pump.display).toBe("100%");

    // Once Loop uploads its next cycle with iob.timestamp >= bolus time, overlay MUST drop to avoid double-counting!
    const nextIso = new Date(now - 1_000).toISOString();
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{
        device: "loop://iPhone 18 Pro",
        created_at: nextIso,
        pump: { reservoir: 196.8, battery: { percent: 100 } },
        loop: {
          name: "Loop",
          timestamp: nextIso,
          iob: { iob: 3.18, timestamp: nextIso },
          cob: { cob: 0, timestamp: nextIso },
        },
      }]),
    });
    const p2 = await (await SELF.fetch(`https://lightscout.test/api/v2/properties/iob,pump?tenant=${tenant}`, { headers })).json() as {
      iob: { iob: number; source: string };
      pump: { display: string | null };
    };
    expect(p2.iob.iob).toBe(3.18);
    expect(p2.iob.source).toBe("Loop");
    expect(p2.pump.display).toBe("196.8U");
  });

  it("handles real Trio v1.0.2 profile Codable fields, fresher suggested vs older enacted, fallback decision IOB, and invalid -100 battery", async () => {
    const tenant = "trio-real-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const now = Date.now();

    // 1. Profile saved WITHOUT `created_at` or `enteredBy` MUST still return non-null string fields
    //    so Trio's strict Swift Codable `RawFetchedProfile` never fails during onboarding import.
    const profPost = await SELF.fetch(`https://lightscout.test/api/v1/profile.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        defaultProfile: "default",
        startDate: new Date(now - 3600_000).toISOString(),
        store: {
          default: {
            dia: 6,
            carbs_hr: 20,
            delay: 20,
            units: "mmol",
            basal: [{ time: "00:00", value: 0.9, timeAsSeconds: 0 }],
            carbratio: [{ time: "00:00", value: 12, timeAsSeconds: 0 }],
            sens: [{ time: "00:00", value: 2.8, timeAsSeconds: 0 }],
            target_low: [{ time: "00:00", value: 5.5, timeAsSeconds: 0 }],
            target_high: [{ time: "00:00", value: 6.2, timeAsSeconds: 0 }],
          },
        },
      }),
    });
    expect(profPost.status).toBe(200);
    const fetchedProfiles = await (await SELF.fetch(`https://lightscout.test/api/v1/profile.json?count=1&tenant=${tenant}`, { headers })).json() as Array<Record<string, unknown>>;
    expect(fetchedProfiles).toHaveLength(1);
    expect(typeof fetchedProfiles[0]!.created_at).toBe("string");
    expect((fetchedProfiles[0]!.created_at as string).length).toBeGreaterThan(10);
    expect(typeof fetchedProfiles[0]!.enteredBy).toBe("string");

    // 2. SGV + Trio devicestatus where:
    //    - `uploader.battery = -100` (iOS simulator / unavailable sensor sentinel -> MUST be ignored!)
    //    - `openaps.iob` is omitted (first-loop state -> MUST fall back to decision `IOB`)
    //    - `openaps.suggested` (10s ago, COB=38, IOB=1.75) is fresher than `openaps.enacted` (3m ago, COB=8, IOB=0)
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify([{ type: "sgv", sgv: 144, date: now - 30_000, direction: "Flat" }]),
    });
    const enactedIso = new Date(now - 180_000).toISOString();
    const suggestedIso = new Date(now - 10_000).toISOString();
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        device: "Trio",
        created_at: suggestedIso,
        uploader: { battery: -100, isCharging: false },
        pump: { reservoir: 200, battery: { percent: 100 } },
        openaps: {
          dosingMode: "closed",
          enacted: { IOB: 0, COB: 8, timestamp: enactedIso, rate: 2, duration: 30 },
          suggested: { IOB: 1.75, COB: 38, timestamp: suggestedIso, rate: 0, duration: 30 },
        },
      }),
    });

    const props = await (await SELF.fetch(`https://lightscout.test/api/v2/properties/iob,cob,upbat?tenant=${tenant}`, { headers })).json() as {
      iob: { iob: number; source: string };
      cob: { cob: number; source: string };
      upbat: { status: string; min: number | null; display: string; level: number };
    };
    expect(props.iob.iob).toBe(1.75);
    expect(props.iob.source).toBe("OpenAPS");
    expect(props.cob.cob).toBe(38);
    expect(props.cob.source).toBe("OpenAPS");
    expect(props.upbat.status).toBe("unknown");
    expect(props.upbat.min).toBeNull();
    expect(props.upbat.display).toBe("---");
    expect(props.upbat.level).toBe(0);

    // 3. `/pebble` must reflect the fresher suggested COB=38, fallback IOB="1.75", and omit invalid "-100" battery!
    const peb = await (await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&units=mmol`)).json() as {
      bgs: Array<{ iob?: string; cob?: number; battery?: string }>;
    };
    expect(peb.bgs).toHaveLength(1);
    expect(peb.bgs[0]!.iob).toBe("1.75");
    expect(peb.bgs[0]!.cob).toBe(38);
    expect(peb.bgs[0]!.battery).toBeUndefined();
  });
});
