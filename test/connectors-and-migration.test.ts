import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

describe("Lightscout M5 Cloud CGM Connectors (Dexcom Share & LibreLinkUp) and Standalone Migration", () => {
  it("syncs Dexcom Share & LibreLinkUp (with region redirect), masks passwords on GET, and deduplicates replays", async () => {
    const tenant = "conn-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const now = Date.now();

    // 1. Configure Dexcom Share OUS
    const saveRes = await SELF.fetch(`https://lightscout.test/api/v2/connectors/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        provider: "dexcom",
        region: "ous",
        username: "demo-user",
        password: "super-secret-password",
        intervalMins: 5,
        enabled: true,
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedBody = await saveRes.json() as { config: { hasPassword: boolean; password?: string } };
    expect(savedBody.config.hasPassword).toBe(true);
    expect(savedBody.config.password).toBeUndefined(); // MUST never leak plaintext password!

    // Install mock fetch for Dexcom Share 3-step API
    await runInDurableObject(stub, async (instance) => {
      instance.alertFetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes("AuthenticatePublisherAccount")) {
          return new Response(JSON.stringify("acc-1111-2222"), { status: 200 });
        }
        if (u.includes("LoginPublisherAccountById")) {
          return new Response(JSON.stringify("sess-9999"), { status: 200 });
        }
        if (u.includes("ReadPublisherLatestGlucoseValues")) {
          return new Response(JSON.stringify([
            { Value: 122, Trend: "Flat", WT: `/Date(${now - 300_000})/` },
            { Value: 128, Trend: "FortyFiveUp", WT: `/Date(${now - 60_000})/` },
          ]), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;
    });

    // Sync #1 -> inserts 2 entries
    const sync1 = await SELF.fetch(`https://lightscout.test/api/v2/connectors/sync?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    });
    expect(sync1.status).toBe(200);
    expect(await sync1.json()).toMatchObject({ ok: true, fetched: 2, inserted: 2 });

    // Sync #2 with same readings -> 0 new inserts (idempotent!)
    const sync2 = await SELF.fetch(`https://lightscout.test/api/v2/connectors/sync?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    });
    expect(sync2.status).toBe(200);
    expect(await sync2.json()).toMatchObject({ ok: true, fetched: 2, inserted: 0 });

    // 2. Switch to LibreLinkUp Global -> mock EU redirect + Account-Id header + graph pull
    await SELF.fetch(`https://lightscout.test/api/v2/connectors/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        provider: "librelinkup",
        region: "global",
        username: "libre@example.test",
        password: "libre-pass",
        enabled: true,
      }),
    });

    let sawEuRedirect = false;
    let sawAccountIdHeader = false;
    await runInDurableObject(stub, async (instance) => {
      instance.alertFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const hdrs = new Headers(init?.headers);
        if (u === "https://api.libreview.io/llu/auth/login") {
          return new Response(JSON.stringify({ data: { redirect: true, region: "eu" } }), { status: 200 });
        }
        if (u === "https://api-eu.libreview.io/llu/auth/login") {
          sawEuRedirect = true;
          return new Response(JSON.stringify({
            data: { authTicket: { token: "llu-jwt-123" }, user: { id: "user-abc-123" } },
          }), { status: 200 });
        }
        if (u.endsWith("/llu/connections")) {
          sawAccountIdHeader = Boolean(hdrs.get("account-id") && hdrs.get("account-id")!.length === 64);
          return new Response(JSON.stringify({ data: [{ patientId: "pat-001" }] }), { status: 200 });
        }
        if (u.endsWith("/llu/connections/pat-001/graph")) {
          return new Response(JSON.stringify({
            data: {
              graphData: [{ ValueInMgPerDl: 134, TrendArrow: 3, FactoryTimestamp: new Date(now - 600_000).toISOString() }],
              connection: {
                glucoseMeasurement: { ValueInMgPerDl: 141, TrendArrow: 4, FactoryTimestamp: new Date(now - 120_000).toISOString() },
              },
            },
          }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;
    });

    const lluSync = await SELF.fetch(`https://lightscout.test/api/v2/connectors/sync?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
    });
    expect(lluSync.status).toBe(200);
    expect(await lluSync.json()).toMatchObject({ ok: true, fetched: 2, inserted: 2 });
    expect(sawEuRedirect).toBe(true);
    expect(sawAccountIdHeader).toBe(true);

    // Verify all 4 entries (2 Dexcom + 2 LibreLinkUp) live cleanly in Lightscout
    const entriesRes = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?tenant=${tenant}&count=10`);
    const entries = await entriesRes.json() as Array<{ sgv: number; device: string }>;
    expect(entries).toHaveLength(4);
    expect(entries.some((e) => e.device === "share2")).toBe(true);
    expect(entries.some((e) => e.device === "librelinkup")).toBe(true);
  });

  it("probes a legacy Nightscout site and performs resumable paginated migration with 0-write replay dedup", async () => {
    const tenant = "mig-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;

    // Synthetic legacy Nightscout dataset: 25 entries, 3 treatments, 1 profile
    const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);
    const remoteEntries = Array.from({ length: 25 }, (_, i) => ({
      _id: `legacy_entry_${String(i).padStart(3, "0")}`,
      type: "sgv",
      sgv: 95 + (i % 40),
      date: baseMs + i * 300_000,
      dateString: new Date(baseMs + i * 300_000).toISOString(),
      direction: "Flat",
      device: "old-nscf",
    })).sort((a, b) => b.date - a.date);

    const remoteTreatments = [
      { _id: "ltr1", eventType: "Meal Bolus", insulin: 3.5, carbs: 35, created_at: new Date(baseMs + 600_000).toISOString() },
      { _id: "ltr2", eventType: "Sensor Start", created_at: new Date(baseMs + 300_000).toISOString() },
      { _id: "ltr3", eventType: "Site Change", created_at: new Date(baseMs).toISOString() },
    ];

    const remoteProfiles = [
      { _id: "lprof1", defaultProfile: "LegacyDefault", startDate: new Date(baseMs).toISOString(), store: { LegacyDefault: { dia: 3 } } },
    ];

    await runInDurableObject(stub, async (instance) => {
      instance.alertFetch = (async (input: RequestInfo | URL) => {
        const u = new URL(String(input));
        if (u.pathname === "/api/v1/status.json") {
          return new Response(JSON.stringify({
            status: "ok",
            name: "old-nscf",
            version: "15.0.8",
            settings: { units: "mmol" },
            authorized: { sub: "admin" },
          }), { status: 200 });
        }
        if (u.pathname === "/api/v1/verifyauth") {
          return new Response(JSON.stringify({
            status: 200,
            message: { message: "OK", canRead: true, canWrite: true, isAdmin: true },
          }), { status: 200 });
        }
        if (u.pathname === "/api/v1/entries.json") {
          const count = Number(u.searchParams.get("count") ?? "10");
          const lt = u.searchParams.get("find[date][$lt]");
          const filtered = lt ? remoteEntries.filter((e) => e.date < Number(lt)) : remoteEntries;
          return new Response(JSON.stringify(filtered.slice(0, count)), { status: 200 });
        }
        if (u.pathname === "/api/v1/treatments.json") {
          return new Response(JSON.stringify(remoteTreatments), { status: 200 });
        }
        if (u.pathname === "/api/v1/profile.json") {
          return new Response(JSON.stringify(remoteProfiles), { status: 200 });
        }
        return new Response("[]", { status: 200 });
      }) as typeof fetch;
    });

    // 1. Unauthorized anonymous user is blocked (401)
    const anonProbe = await SELF.fetch(`https://lightscout.test/api/v2/migration/probe?tenant=${tenant}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceUrl: "https://old.nightscout.test" }),
    });
    expect(anonProbe.status).toBe(401);

    // 1b. Missing sourceSecret is rejected (400) even for admin
    const noSecretProbe = await SELF.fetch(`https://lightscout.test/api/v2/migration/probe?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ sourceUrl: "https://old.nightscout.test" }),
    });
    expect(noSecretProbe.status).toBe(400);

    // 2. Admin probes legacy site
    const probeRes = await SELF.fetch(`https://lightscout.test/api/v2/migration/probe?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ sourceUrl: "https://old.nightscout.test", sourceSecret: "old-secret" }),
    });
    expect(probeRes.status).toBe(200);
    expect(await probeRes.json()).toMatchObject({ ok: true, name: "old-nscf", version: "15.0.8", units: "mmol" });

    // 3. Resumable paginated pull of 25 entries in batches of 10 (10 + 10 + 5)
    let beforeMs: number | undefined;
    let pages = 0;
    let totalInserted = 0;
    while (true) {
      const pullRes = await SELF.fetch(`https://lightscout.test/api/v2/migration/pull-batch?tenant=${tenant}`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({
          sourceUrl: "https://old.nightscout.test",
          sourceSecret: "old-secret",
          collection: "entries",
          beforeMs,
          batchSize: 10,
        }),
      });
      expect(pullRes.status).toBe(200);
      const batch = await pullRes.json() as { fetched: number; inserted: number; nextBeforeMs: number | null; done: boolean };
      pages++;
      totalInserted += batch.inserted;
      if (batch.done) break;
      beforeMs = batch.nextBeforeMs ?? undefined;
    }
    expect(pages).toBe(3);
    expect(totalInserted).toBe(25);

    // 4. Re-pulling first page is 100% deduplicated (0 inserted!)
    const rePull = await SELF.fetch(`https://lightscout.test/api/v2/migration/pull-batch?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        sourceUrl: "https://old.nightscout.test",
        sourceSecret: "old-secret",
        collection: "entries",
        batchSize: 10,
      }),
    });
    expect(await rePull.json()).toMatchObject({ fetched: 10, inserted: 0, deduplicated: 10 });

    // 5. Pull treatments & profile too
    const trPull = await SELF.fetch(`https://lightscout.test/api/v2/migration/pull-batch?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ sourceUrl: "https://old.nightscout.test", sourceSecret: "old-secret", collection: "treatments", batchSize: 100 }),
    });
    expect(await trPull.json()).toMatchObject({ fetched: 3, inserted: 3, done: true });

    const profPull = await SELF.fetch(`https://lightscout.test/api/v2/migration/pull-batch?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ sourceUrl: "https://old.nightscout.test", sourceSecret: "old-secret", collection: "profile", batchSize: 100 }),
    });
    expect(await profPull.json()).toMatchObject({ fetched: 1, inserted: 1, done: true });

    // 6. Verify full migrated data integrity via standard API v1
    const countRes = await SELF.fetch(`https://lightscout.test/api/v1/count/entries/where?tenant=${tenant}`);
    expect(await countRes.json()).toEqual({ count: 25 });
    const curProf = await (await SELF.fetch(`https://lightscout.test/api/v1/profile/current?tenant=${tenant}`)).json() as { defaultProfile: string };
    expect(curProf.defaultProfile).toBe("LegacyDefault");
  });
});
