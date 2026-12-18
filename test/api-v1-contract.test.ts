import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const hash = await sha1Hex(env.API_SECRET ?? "");
  return {
    "api-secret": hash,
    "content-type": "application/json",
    ...extra,
  };
}

async function gzipBytes(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}

describe("Lightscout M1 API v1 & Pebble protocol contracts", () => {
  it("supports healthz, status, verifyauth, RBAC tokens, and JWT exchange", async () => {
    const tenant = "auth-" + crypto.randomUUID().slice(0, 8);

    // Healthz
    const health = await SELF.fetch("https://lightscout.test/healthz");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", engine: "yoyi" });

    // Status (anonymous readable)
    const status = await SELF.fetch(`https://lightscout.test/api/v1/status.json?tenant=${tenant}`);
    expect(status.status).toBe(200);
    const statusBody = await status.json() as Record<string, unknown>;
    expect(statusBody.status).toBe("ok");
    expect(statusBody.apiEnabled).toBe(true);

    // Anonymous cannot write entries
    const anonPost = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ type: "sgv", sgv: 120, date: Date.now() }]),
    });
    expect(anonPost.status).toBe(401);

    // Wrong api-secret rejected with 401
    const badAuth = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: { "api-secret": "deadbeef", "content-type": "application/json" },
      body: JSON.stringify([{ type: "sgv", sgv: 120, date: Date.now() }]),
    });
    expect(badAuth.status).toBe(401);

    // verifyauth with admin SHA-1 secret
    const verify = await SELF.fetch(`https://lightscout.test/api/v1/verifyauth?tenant=${tenant}`, {
      headers: await adminHeaders(),
    });
    expect(verify.status).toBe(200);
    const verifyBody = await verify.json() as { message: { message: string; canRead: boolean; canWrite: boolean } };
    expect(verifyBody.message.message).toBe("OK");
    expect(verifyBody.message.canRead).toBe(true);
    expect(verifyBody.message.canWrite).toBe(true);

    // Create a careportal-only access token in DO & verify granular Shiro enforcement
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const { accessToken } = await runInDurableObject(stub, async (instance) => {
      return instance.auth.createSubject("AAPS-Careportal", ["careportal"], "treatments only");
    });

    // Token can create treatments...
    const trOk = await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}&token=${accessToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ eventType: "Carb Correction", carbs: 15, created_at: "2026-12-11T12:00:00.000Z" }]),
    });
    expect(trOk.status).toBe(200);

    // ...but is forbidden (403) from creating entries!
    const entryDenied = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&token=${accessToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ type: "sgv", sgv: 120, date: Date.now() }]),
    });
    expect(entryDenied.status).toBe(403);

    // Exchange access token for HS256 JWT (API v3 / AAPS auth flow) and use Bearer JWT
    const jwtRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/request/${accessToken}?tenant=${tenant}`);
    expect(jwtRes.status).toBe(200);
    const jwtData = await jwtRes.json() as { token: string; sub: string };
    expect(jwtData.sub).toBe("AAPS-Careportal");

    const jwtRead = await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      headers: { Authorization: `Bearer ${jwtData.token}` },
    });
    expect(jwtRead.status).toBe(200);
    const trList = await jwtRead.json() as Array<{ carbs: number }>;
    expect(trList).toHaveLength(1);
    expect(trList[0]!.carbs).toBe(15);
  });

  it("handles xDrip+ gzip uploads, entries slices, TSV/CSV, count, treatments, devicestatus, profile, and /pebble", async () => {
    const tenant = "eco-" + crypto.randomUUID().slice(0, 8);
    const headers = await adminHeaders();
    const baseMs = Date.UTC(2026, 11, 11, 8, 0, 0);

    // 1. Gzip-compressed batch upload (xDrip+ / AAPS style)
    const batch = [
      { type: "sgv", sgv: 118, date: baseMs, direction: "Flat", device: "xDrip-DexcomG7", filtered: 118000, unfiltered: 118500, noise: 1, rssi: 100 },
      { type: "sgv", sgv: 126, date: baseMs + 300_000, direction: "FortyFiveUp", device: "xDrip-DexcomG7", filtered: 126000, unfiltered: 126200, noise: 1, rssi: 100 },
      { type: "mbg", mbg: 124, date: baseMs + 120_000, device: "ContourNext" },
      { type: "cal", slope: 1000, intercept: 12000, scale: 1, date: baseMs - 60_000, device: "xDrip" },
    ];
    const gz = await gzipBytes(JSON.stringify(batch));
    const upRes = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: { ...headers, "content-encoding": "gzip" },
      body: gz,
    });
    expect(upRes.status).toBe(200);
    const uploaded = await upRes.json() as Array<{ _id: string; type: string }>;
    expect(uploaded).toHaveLength(4);

    // 2. Slice /entries/sgv.json, /entries/mbg.json, /entries/current.json, TSV & CSV
    const sgvRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?tenant=${tenant}&count=10`);
    const sgvs = await sgvRes.json() as Array<{ sgv: number; date: number }>;
    expect(sgvs.map((e) => e.sgv)).toEqual([126, 118]);

    const curRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/current.json?tenant=${tenant}`);
    const cur = await curRes.json() as Array<{ sgv: number }>;
    expect(cur).toHaveLength(1);
    expect(cur[0]!.sgv).toBe(126);

    const tsvRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.tsv?tenant=${tenant}&count=2`);
    expect(tsvRes.headers.get("content-type")).toContain("text/tab-separated-values");
    const tsvLines = (await tsvRes.text()).split("\n");
    expect(tsvLines).toHaveLength(2);
    expect(tsvLines[0]).toContain("\t126\tFortyFiveUp\t");

    const csvRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.csv?tenant=${tenant}&count=2`);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    expect(await csvRes.text()).toContain("dateString,date,sgv,direction,type,device");

    // 3. Filter & count
    const countRes = await SELF.fetch(
      `https://lightscout.test/api/v1/count/entries/where?tenant=${tenant}&find[type]=sgv&find[date][$gte]=${baseMs + 1}`,
    );
    expect(await countRes.json()).toEqual({ count: 1 });

    // 4. DeviceStatus (Loop / OpenAPS format) + Profile + Treatments
    const dsRes = await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        device: "loop://iPhone",
        created_at: new Date(baseMs + 300_000).toISOString(),
        uploaderBattery: 87,
        loop: { iob: { iob: 1.45 }, cob: { cob: 18 } },
      }),
    });
    expect(dsRes.status).toBe(200);

    const profRes = await SELF.fetch(`https://lightscout.test/api/v1/profile.json?tenant=${tenant}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        defaultProfile: "Default",
        startDate: new Date(baseMs).toISOString(),
        units: "mmol",
        store: { Default: { dia: 4, sens: [{ time: "00:00", value: 2.5 }] } },
      }),
    });
    expect(profRes.status).toBe(200);

    const curProf = await SELF.fetch(`https://lightscout.test/api/v1/profile/current?tenant=${tenant}`);
    expect((await curProf.json() as { defaultProfile: string }).defaultProfile).toBe("Default");

    // 5. /pebble watch endpoint (both mg/dL and mmol/L)
    const pebbleMg = await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&units=mgdl&count=2`);
    expect(pebbleMg.status).toBe(200);
    const pMg = await pebbleMg.json() as { bgs: Array<Record<string, unknown>>; cals: Array<Record<string, unknown>> };
    expect(pMg.bgs).toHaveLength(2);
    expect(pMg.bgs[0]).toMatchObject({
      sgv: "126",
      trend: 3,
      direction: "FortyFiveUp",
      bgdelta: 8,
      battery: "87",
      iob: "1.45",
      cob: 18,
    });
    expect(pMg.cals).toHaveLength(1);
    expect(pMg.cals[0]!.slope).toBe(1000);

    const pebbleMmol = await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&units=mmol`);
    const pMm = await pebbleMmol.json() as { bgs: Array<{ sgv: string; bgdelta: number }> };
    expect(pMm.bgs[0]!.sgv).toBe("7");
    expect(pMm.bgs[0]!.bgdelta).toBe(0.4);

    // 6. Delete single entry by ID and verify disappearance
    const firstId = uploaded[0]!._id;
    const delRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/${firstId}?tenant=${tenant}`, {
      method: "DELETE",
      headers,
    });
    expect(await delRes.json()).toEqual({ ok: 1, n: 1 });
    const afterDel = await (await SELF.fetch(`https://lightscout.test/api/v1/entries/${firstId}?tenant=${tenant}`)).json();
    expect(afterDel).toEqual([]);
  });
});
