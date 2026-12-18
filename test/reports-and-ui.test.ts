import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { computeGlucoseReport } from "../src/domain/reports";
import type { EntryDoc, TreatmentDoc } from "../src/types";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

describe("Lightscout M4 clinical reports (TIR / GMI / CV / AGP) & modern web UI", () => {
  it("computes exact ATTD 5-band TIR, GMI, SD, CV, 24h AGP percentiles, and daily summary", () => {
    const base = Date.UTC(2026, 11, 10, 0, 0, 0);
    // 5 known readings across all 5 ATTD bands: 50 (<54), 65 (54-69), 120 (in range), 200 (181-250), 265 (>250)
    // Mean = (50+65+120+200+265)/5 = 140.0 mg/dL
    // GMI = 3.31 + 0.02392 * 140 = 6.6588 -> 6.66%
    const vals = [50, 65, 120, 200, 265];
    const entries: EntryDoc[] = vals.map((sgv, idx) => ({
      _id: `e${idx}`,
      type: "sgv",
      sgv,
      date: base + idx * 300_000, // all at UTC hour 0 (UTC+8 hour 8)
      dateString: new Date(base + idx * 300_000).toISOString(),
    }));
    const treatments: TreatmentDoc[] = [
      { _id: "t1", eventType: "Meal Bolus", carbs: 45, insulin: 4.5, mills: base + 600_000, created_at: new Date(base + 600_000).toISOString() },
    ];

    const report = computeGlucoseReport(entries, treatments, {
      fromMs: base,
      toMs: base + 86_400_000,
      tzOffsetMin: 480, // Asia/Shanghai UTC+8
    });

    expect(report.readingCount).toBe(5);
    expect(report.meanMgdl).toBe(140);
    expect(report.gmiPct).toBe(6.66);
    expect(report.tir.veryLowPct).toBe(20);
    expect(report.tir.lowPct).toBe(20);
    expect(report.tir.inRangePct).toBe(20);
    expect(report.tir.highPct).toBe(20);
    expect(report.tir.veryHighPct).toBe(20);

    // Hour 8 bucket in UTC+8 must hold all 5 sorted readings -> median (p50) = 120
    expect(report.agp[8]!.count).toBe(5);
    expect(report.agp[8]!.p50).toBe(120);
    expect(report.agp[8]!.p5).toBeGreaterThanOrEqual(50);
    expect(report.agp[8]!.p95).toBeLessThanOrEqual(265);

    // Daily summary aggregates carbs & insulin accurately
    expect(report.daily).toHaveLength(1);
    expect(report.daily[0]).toMatchObject({
      date: "2026-12-10",
      count: 5,
      meanMgdl: 140,
      totalCarbs: 45,
      totalInsulin: 4.5,
    });
  });

  it("serves /api/v2/reports/summary over HTTP and delivers lightweight static frontend assets", async () => {
    const tenant = "rep-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Seed 10 in-range readings over the last hour
    const batch = Array.from({ length: 10 }, (_, i) => ({
      type: "sgv",
      sgv: 105 + i * 3,
      date: now - (10 - i) * 300_000,
      direction: "Flat",
      device: "dexcom-g7",
    }));
    const up = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(batch),
    });
    expect(up.status).toBe(200);

    const repRes = await SELF.fetch(`https://lightscout.test/api/v2/reports/summary?tenant=${tenant}&days=7&tzOffset=480`);
    expect(repRes.status).toBe(200);
    const rep = await repRes.json() as { readingCount: number; tir: { inRangePct: number }; gmiPct: number };
    expect(rep.readingCount).toBe(10);
    expect(rep.tir.inRangePct).toBe(100);
    expect(rep.gmiPct).toBeGreaterThan(5.5);

    // Verify modern web UI assets & YOYI brand icons are served cleanly
    const htmlRes = await SELF.fetch("https://lightscout.test/");
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("YOYI");
    expect(html).toContain("brand-mark");
    expect(html).toContain("/favicon.svg");
    expect(html).toContain("/app.js");

    const favRes = await SELF.fetch("https://lightscout.test/favicon.svg");
    expect(favRes.status).toBe(200);
    expect(await favRes.text()).toContain("<svg");

    const mfRes = await SELF.fetch("https://lightscout.test/manifest.webmanifest");
    expect(mfRes.status).toBe(200);
    expect(JSON.parse(await mfRes.text()).short_name).toBe("YOYI");

    const jsRes = await SELF.fetch("https://lightscout.test/app.js");
    expect(jsRes.status).toBe(200);
    expect(await jsRes.text()).toContain("connectWebSocket");
  });

  it("toggles runtime site privacy mode (public <-> private) so private sites block strangers while allowing family tokens and admin", async () => {
    const tenant = "priv-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Seed one SGV and one family read-only subject
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 112, date: now - 60_000, direction: "Flat" }]),
    });
    const subRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "Mom", roles: ["readable"] }),
    });
    expect(subRes.status).toBe(201);
    const { accessToken: familyToken } = await subRes.json() as { accessToken: string };

    // Default public: anonymous read succeeds
    const pubBefore = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?count=1&tenant=${tenant}`);
    expect(pubBefore.status).toBe(200);

    // Anonymous caller MUST NOT toggle privacy
    const anonPut = await SELF.fetch(`https://lightscout.test/api/v2/system/privacy?tenant=${tenant}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "private" }),
    });
    expect([401, 403]).toContain(anonPut.status);

    // Admin switches site to private
    const setPriv = await SELF.fetch(`https://lightscout.test/api/v2/system/privacy?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ mode: "private" }),
    });
    expect(setPriv.status).toBe(200);
    expect(await setPriv.json()).toMatchObject({ mode: "private", authDefaultRoles: "denied" });

    // Status exposes privacyMode="private" even anonymously so UI can render the lock gate cleanly
    const stRes = await SELF.fetch(`https://lightscout.test/api/v1/status.json?tenant=${tenant}`);
    expect(stRes.status).toBe(200);
    const stJson = await stRes.json() as { settings: { privacyMode: string; authDefaultRoles: string } };
    expect(stJson.settings.privacyMode).toBe("private");
    expect(stJson.settings.authDefaultRoles).toBe("denied");

    // Strangers are blocked on entries, properties, and /pebble
    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?count=1&tenant=${tenant}`)).status).toBe(401);
    expect((await SELF.fetch(`https://lightscout.test/api/v2/properties?tenant=${tenant}`)).status).toBe(401);
    expect((await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}`)).status).toBe(401);

    // Family read-only token works cleanly on entries, properties, and /pebble (still cannot write!)
    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?count=1&tenant=${tenant}&token=${encodeURIComponent(familyToken)}`)).status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&token=${encodeURIComponent(familyToken)}`)).status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}&token=${encodeURIComponent(familyToken)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventType: "Note", notes: "blocked" }),
    })).status).toBe(403);

    // Admin switches back to public -> anonymous access immediately restored
    const setPub = await SELF.fetch(`https://lightscout.test/api/v2/system/privacy?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ mode: "public" }),
    });
    expect(setPub.status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?count=1&tenant=${tenant}`)).status).toBe(200);
  });
});
