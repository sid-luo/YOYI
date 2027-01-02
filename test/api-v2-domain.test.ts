import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { calculateCob, calculateIob } from "../src/domain/iob-cob";
import { resolveActiveProfile } from "../src/domain/profile";
import type { LightscoutStore } from "../src/store/lightscout-store";
import type { ProfileDoc, TreatmentDoc } from "../src/types";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

describe("Lightscout M2 domain calculators (Profile / IOB / COB) & API v2", () => {
  it("resolves active Profile Switch with percentage scaling & duration expiry, plus Walsh IOB & delayed COB", () => {
    const now = Date.UTC(2026, 11, 11, 14, 0, 0); // 14:00 UTC
    const profileDoc: ProfileDoc = {
      _id: "p1",
      defaultProfile: "Default",
      startDate: new Date(now - 86_400_000).toISOString(),
      mills: now - 86_400_000,
      units: "mmol",
      store: {
        Default: {
          dia: 4,
          carbs_hr: 20,
          delay: 20,
          basal: [
            { time: "00:00", value: 0.7 },
            { time: "12:00", value: 1.0 },
          ],
          sens: [{ time: "00:00", value: 3.0 }],
          carbratio: [{ time: "00:00", value: 10 }],
          target_low: [{ time: "00:00", value: 4.5 }],
          target_high: [{ time: "00:00", value: 8.5 }],
        },
        Exercise: {
          dia: 4,
          carbs_hr: 30,
          delay: 15,
          basal: [{ time: "00:00", value: 0.5 }],
          sens: [{ time: "00:00", value: 4.0 }],
          carbratio: [{ time: "00:00", value: 15 }],
          target_low: [{ time: "00:00", value: 6.0 }],
          target_high: [{ time: "00:00", value: 10.0 }],
        },
      },
    };

    // Active temporary 120% switch to Exercise for 60 min (started 20 min ago)
    const activeSwitch: TreatmentDoc = {
      _id: "sw1",
      eventType: "Profile Switch",
      profile: "Exercise",
      percentage: 120,
      duration: 60,
      mills: now - 20 * 60_000,
      created_at: new Date(now - 20 * 60_000).toISOString(),
    };
    const active = resolveActiveProfile(profileDoc, activeSwitch, now, "mmol");
    expect(active.name).toBe("Exercise");
    expect(active.source).toBe("switch");
    expect(active.basal).toBe(0.6); // 0.5 * 1.2
    expect(active.carbsHr).toBe(30);

    // Expired switch falls back to Default at 14:00 schedule (basal = 1.0)
    const expiredSwitch: TreatmentDoc = {
      ...activeSwitch,
      mills: now - 90 * 60_000,
    };
    const fallback = resolveActiveProfile(profileDoc, expiredSwitch, now, "mmol");
    expect(fallback.name).toBe("Default");
    expect(fallback.basal).toBe(1.0);

    // Careportal IOB & COB: 4U bolus 60 min ago + 40g carbs 50 min ago (delay=20m, carbsHr=20g/h -> 10g absorbed, 30g left)
    const treatments: TreatmentDoc[] = [
      { _id: "b1", eventType: "Meal Bolus", insulin: 4, carbs: 40, mills: now - 50 * 60_000, created_at: new Date(now - 50 * 60_000).toISOString() },
    ];
    const iob = calculateIob(treatments, null, fallback, now);
    expect(iob.source).toBe("Careportal");
    expect(iob.iob).toBeGreaterThan(2.5);
    expect(iob.iob).toBeLessThan(3.8);

    const cob = calculateCob(treatments, null, fallback, now);
    expect(cob.source).toBe("Careportal");
    expect(cob.cob).toBe(30);
    expect(cob.isDecaying).toBe(true);

    // AAPS 4.0.1 Profile Switch carries DIA inside `icfg.insulinEndTime` / `profileJson.iCfg.insulinEndTime` (ms)
    const aapsProfile: ProfileDoc = {
      _id: "p-aaps",
      defaultProfile: "LocalProfile1",
      startDate: new Date(now - 3600_000).toISOString(),
      mills: now - 3600_000,
      units: "mmol",
      store: {
        LocalProfile1: {
          basal: [{ time: "00:00", value: 0.8 }],
          sens: [{ time: "00:00", value: 2.8 }],
          carbratio: [{ time: "00:00", value: 10 }],
          target_low: [{ time: "00:00", value: 4.9 }],
          target_high: [{ time: "00:00", value: 5.5 }],
        },
      },
    };
    const aapsSwitch: TreatmentDoc = {
      _id: "sw-aaps",
      eventType: "Profile Switch",
      profile: "LocalProfile1",
      duration: 0,
      mills: now - 1800_000,
      created_at: new Date(now - 1800_000).toISOString(),
      icfg: { insulinEndTime: 28_800_000, insulinPeakTime: 4_500_000 },
    } as TreatmentDoc;
    const resolvedAaps = resolveActiveProfile(aapsProfile, aapsSwitch, now, "mmol");
    expect(resolvedAaps.dia).toBe(8);
  });

  it("serves /api/v2/properties (full & selective), /api/v2/ddata, roles CRUD, and enforces low SQLite read budget", async () => {
    const tenant = "v2-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Seed SGVs, treatments (bolus + site change + sensor start), devicestatus, profile
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([
        { type: "sgv", sgv: 108, date: now - 5 * 60_000, direction: "Flat", device: "dexcom-g7" },
        { type: "sgv", sgv: 117, date: now - 60_000, direction: "FortyFiveUp", device: "dexcom-g7" },
      ]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([
        { eventType: "Site Change", created_at: new Date(now - 50 * 3600_000).toISOString(), notes: "left arm" },
        { eventType: "Sensor Start", created_at: new Date(now - 36 * 3600_000).toISOString() },
        { eventType: "Meal Bolus", insulin: 3, carbs: 30, created_at: new Date(now - 40 * 60_000).toISOString() },
      ]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        device: "aaps://pixel",
        created_at: new Date(now - 60_000).toISOString(),
        uploaderBattery: 74,
      }),
    });

    // Full /api/v2/properties
    const propsRes = await SELF.fetch(`https://lightscout.test/api/v2/properties?tenant=${tenant}`);
    expect(propsRes.status).toBe(200);
    const props = await propsRes.json() as Record<string, Record<string, unknown>>;
    expect(props.bgnow!.last).toBe(117);
    expect(props.delta!.mgdl).toBe(9);
    expect(props.direction!.entity).toBe("↗");
    expect(props.cage!.found).toBe(true);
    expect(props.cage!.level).toBe(1); // 50h >= 48h warning
    expect(props.sage!.found).toBe(true);
    expect(props.sage!.display).toBe("1d12h");
    expect(props.upbat!.min).toBe(74);
    expect((props.iob!.iob as number)).toBeGreaterThan(1.5);
    expect((props.cob!.cob as number)).toBeGreaterThan(15);
    expect((props.dbsize!.bytes as number)).toBeGreaterThan(0);

    // /pebble should now automatically include Careportal IOB/COB when no closed-loop devicestatus IOB exists!
    const pebbleRes = await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}`);
    const pebble = await pebbleRes.json() as { bgs: Array<{ iob?: string; cob?: number }> };
    expect(Number(pebble.bgs[0]!.iob)).toBeGreaterThan(1.5);
    expect(pebble.bgs[0]!.cob).toBeGreaterThan(15);

    // /api/v2/ddata snapshot
    const ddataRes = await SELF.fetch(`https://lightscout.test/api/v2/ddata?tenant=${tenant}`);
    expect(ddataRes.status).toBe(200);
    const ddata = await ddataRes.json() as { sgvs: unknown[]; treatments: unknown[]; devicestatus: unknown[] };
    expect(ddata.sgvs).toHaveLength(2);
    expect(ddata.treatments).toHaveLength(2); // 36h Sensor Start + 40m Bolus (50h Site Change outside 48h window)
    expect(ddata.devicestatus).toHaveLength(1);

    // Roles endpoint allows admin custom role CRUD (required by AAPS 4.0.2 ClientTokens)
    // while strictly protecting built-in roles from mutation and keeping built-in roles without `_id`.
    const builtinOverwriteRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "readable", permissions: ["*"], notes: "escalate" }),
    });
    expect(builtinOverwriteRes.status).toBe(403);
    const roleWriteRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "watch-only", permissions: ["api:entries:read", "api:status:read"], notes: "watch" }),
    });
    expect(roleWriteRes.status).toBe(201);
    const createdRole = await roleWriteRes.json() as { _id: string; name: string; permissions: string[] };
    expect(createdRole._id).toBe("role:watch-only");
    const roles = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      headers: admin,
    })).json() as Array<{ _id?: string; name: string }>;
    expect(roles.find((r) => r.name === "admin")?._id).toBeUndefined();
    expect(roles.find((r) => r.name === "readable")?._id).toBeUndefined();
    expect(roles.find((r) => r.name === "denied")?._id).toBeUndefined();
    expect(roles.find((r) => r.name === "watch-only")?._id).toBe("role:watch-only");
    // Clean up custom role so the SQLite read budget test below runs in the zero-custom-roles fast path
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles/watch-only?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(200);

    // Measure exact SQLite reads for selective & full /api/v2/properties
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const budget = await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      const orig = sql.exec.bind(sql);
      const countSql = async (path: string) => {
        let reads = 0;
        let writes = 0;
        sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
          const cur = orig(s, ...b);
          reads += cur.rowsRead;
          writes += cur.rowsWritten;
          return cur;
        }) as typeof sql.exec;
        try {
          const r = await instance.fetch(new Request(`https://lightscout.test${path}`));
          expect(r.status).toBe(200);
        } finally {
          sql.exec = orig;
        }
        return { reads, writes };
      };
      const selective = await countSql(`/api/v2/properties/bgnow,delta`);
      const full = await countSql(`/api/v2/properties`);
      return { selective, full };
    });

    console.log("LIGHTSCOUT_M2_PROPERTIES_BUDGET=" + JSON.stringify(budget));
    expect(budget.selective.writes).toBe(0);
    expect(budget.selective.reads).toBeLessThanOrEqual(3);
    expect(budget.full.writes).toBe(0);
    expect(budget.full.reads).toBeLessThanOrEqual(20);
  });

  it("overlays freshly logged manual bolus/carbs on top of older OpenAPS devicestatus without double counting once AAPS catches up", () => {
    const now = Date.now();
    const profile = resolveActiveProfile(null, null, now);
    const olderDs = {
      _id: "ds-1",
      identifier: "ds-1",
      mills: now - 3 * 60_000,
      created_at: new Date(now - 3 * 60_000).toISOString(),
      openaps: {
        iob: { iob: 0.5, activity: 0.01, time: new Date(now - 3 * 60_000).toISOString() },
        suggested: { COB: 10 },
      },
    };
    const newerBolusAndCarbs = [
      {
        _id: "tr-1",
        identifier: "tr-1",
        eventType: "Correction Bolus",
        mills: now - 30_000,
        created_at: new Date(now - 30_000).toISOString(),
        insulin: 2.0,
      },
      {
        _id: "tr-2",
        identifier: "tr-2",
        eventType: "Carb Correction",
        mills: now - 30_000,
        created_at: new Date(now - 30_000).toISOString(),
        carbs: 30,
      },
    ];

    const iobPending = calculateIob(newerBolusAndCarbs, olderDs, profile, now);
    const cobPending = calculateCob(newerBolusAndCarbs, olderDs, profile, now);
    expect(iobPending.source).toBe("OpenAPS+Careportal");
    expect(iobPending.iob).toBeGreaterThan(2.3);
    expect(cobPending.source).toBe("OpenAPS+Careportal");
    expect(cobPending.cob).toBe(40);

    // Once AAPS uploads a fresher devicestatus AFTER those treatments, hand back authority with zero double counting
    const fresherDs = {
      ...olderDs,
      _id: "ds-2",
      identifier: "ds-2",
      mills: now - 5_000,
      openaps: {
        iob: { iob: 2.45, activity: 0.02, time: new Date(now - 5_000).toISOString() },
        suggested: { COB: 38 },
      },
    };
    const iobCaughtUp = calculateIob(newerBolusAndCarbs, fresherDs, profile, now);
    const cobCaughtUp = calculateCob(newerBolusAndCarbs, fresherDs, profile, now);
    expect(iobCaughtUp.source).toBe("OpenAPS");
    expect(iobCaughtUp.iob).toBe(2.45);
    expect(cobCaughtUp.source).toBe("OpenAPS");
    expect(cobCaughtUp.cob).toBe(38);
  });
});
