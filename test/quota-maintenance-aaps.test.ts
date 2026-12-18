import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth-service";
import { UpstreamConnectorService } from "../src/connectors/upstream-sync";
import { AlertEngine } from "../src/domain/alerts";
import { MaintenanceService } from "../src/domain/quota-and-maintenance";
import { EntriesRepository } from "../src/store/entries-repo";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { MonotonicClock, ensureSchemaAndLoadMeta } from "../src/store/schema";
import { extractEnvSnapshot } from "../src/types";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

describe("CF Free-tier Quota Self-Check, Safe devicestatus Pruning & AAPS Virtual Pump Coexistence", () => {
  it("meters live SQLite reads/writes with 0 extra writes on /api/v2/system/quota and strictly preserves entries/treatments + keepMinimumRows during pruning", async () => {
    const tenant = "quota-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();
    const oldMs = now - 120 * 86_400_000; // 120 days ago

    // 1. Seed old entries & treatments (200 days ago) — MUST NEVER be pruned!
    const veryOldMs = now - 200 * 86_400_000;
    const oldEntries = Array.from({ length: 6 }, (_, i) => ({
      type: "sgv",
      sgv: 110 + i,
      date: veryOldMs + i * 300_000,
      direction: "Flat",
      device: "xdrip",
    }));
    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(oldEntries),
    })).status).toBe(200);

    const oldTreatments = Array.from({ length: 4 }, (_, i) => ({
      eventType: "Meal Bolus",
      insulin: 2.5,
      carbs: 30,
      created_at: new Date(veryOldMs + i * 600_000).toISOString(),
      enteredBy: "AAPS",
    }));
    expect((await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(oldTreatments),
    })).status).toBe(200);

    // 2. Seed 15 old heavy AAPS devicestatus snapshots (120 days ago) + 5 recent ones (today)
    const heavyPred = Array.from({ length: 48 }, (_, j) => 115 + (j % 12));
    const oldDs = Array.from({ length: 15 }, (_, i) => ({
      device: "openaps://aaps-virtual",
      created_at: new Date(oldMs + i * 300_000).toISOString(),
      openaps: {
        iob: { iob: 1.2, activity: 0.02 },
        enacted: { COB: 15, predBGs: { IOB: heavyPred, COB: heavyPred, UAM: heavyPred } },
      },
      pump: { reservoir: 120 },
    }));
    const recentDs = Array.from({ length: 5 }, (_, i) => ({
      device: "openaps://aaps-virtual",
      created_at: new Date(now - (5 - i) * 300_000).toISOString(),
      openaps: {
        iob: { iob: 1.5, activity: 0.03 },
        enacted: { COB: 20, predBGs: { IOB: heavyPred } },
      },
      pump: { reservoir: 118 },
    }));

    expect((await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([...oldDs, ...recentDs]),
    })).status).toBe(200);

    // 3. Unauthorized mutations and unauthenticated quota reads must be rejected
    const unauthQuota = await SELF.fetch(`https://lightscout.test/api/v2/system/quota?tenant=${tenant}`);
    expect(unauthQuota.status).toBe(401);
    const unauthMaint = await SELF.fetch(`https://lightscout.test/api/v2/system/maintenance?tenant=${tenant}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ devicestatusAutoPrune: true }),
    });
    expect(unauthMaint.status).toBe(401);

    const unauthPrune = await SELF.fetch(`https://lightscout.test/api/v2/system/prune-devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    expect(unauthPrune.status).toBe(401);

    // 4. Verify GET /api/v2/system/quota performs 0 SQLite writes & reports accurate liveWindow + storage
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const quotaCheck = await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      const beforeWritten = instance.quotaMeter.snapshot().rowsWritten;
      const orig = sql.exec.bind(sql);
      const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
      sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
        const c = orig(s, ...b);
        cursors.push(c);
        return c;
      }) as typeof sql.exec;

      let report: Record<string, unknown>;
      try {
        const res = await instance.fetch(new Request(`https://lightscout.test/api/v2/system/quota?tenant=${tenant}`, {
          headers: admin,
        }));
        expect(res.status).toBe(200);
        report = await res.json() as Record<string, unknown>;
      } finally {
        sql.exec = orig;
      }

      const writesDuringQuota = cursors.reduce((acc, c) => acc + c.rowsWritten, 0);
      return { report, writesDuringQuota, beforeWritten };
    });

    expect(quotaCheck.writesDuringQuota).toBe(0);
    expect(quotaCheck.beforeWritten).toBeGreaterThan(0);
    const report = quotaCheck.report as {
      storage: { counts: { entries: number; treatments: number; devicestatus: number }; devicestatusExpiredCount: number; devicestatusAvgBytes: number };
      last24h: { devicestatus: number; estimatedDailyRowsWritten: number };
      liveWindow: { requests: number; rowsWritten: number; rowsRead: number };
      maintenance: { config: { devicestatusAutoPrune: boolean; devicestatusRetentionDays: number } };
    };
    expect(report.maintenance.config.devicestatusAutoPrune).toBe(true);
    expect(report.maintenance.config.devicestatusRetentionDays).toBe(90);
    expect(report.storage.counts.entries).toBe(6);
    expect(report.storage.counts.treatments).toBe(4);
    expect(report.storage.counts.devicestatus).toBe(20);
    // Default keepMinimumRows is 20 -> all 20 rows protected so 0 expired initially!
    expect(report.storage.devicestatusExpiredCount).toBe(0);
    expect(report.storage.devicestatusAvgBytes).toBeGreaterThan(200);
    expect(report.last24h.devicestatus).toBe(5);
    expect(report.liveWindow.requests).toBeGreaterThanOrEqual(3);
    expect(report.liveWindow.rowsWritten).toBeGreaterThan(50);

    // 5. Configure auto-prune: retentionDays = 90, keepMinimumRows = 10 -> 10 oldest of the 15 expired become eligible
    const saveRes = await SELF.fetch(`https://lightscout.test/api/v2/system/maintenance?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        devicestatusAutoPrune: true,
        devicestatusRetentionDays: 90,
        keepMinimumRows: 10,
        maxDeletePerRun: 500,
      }),
    });
    expect(saveRes.status).toBe(200);

    // 6. Dry-run preview must report 10 eligible and write 0 rows
    const dryRes = await SELF.fetch(`https://lightscout.test/api/v2/system/prune-devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRes.status).toBe(200);
    const dryBody = await dryRes.json() as { dryRun: boolean; matchedExpired: number; deletedCount: number; approxBytesFreed: number };
    expect(dryBody.dryRun).toBe(true);
    expect(dryBody.matchedExpired).toBe(10);
    expect(dryBody.deletedCount).toBe(0);
    expect(dryBody.approxBytesFreed).toBeGreaterThan(2000);

    // 7. Execute real prune -> deletes exactly 10 oldest devicestatus, keeps 10 newest, 0 impact on entries/treatments!
    const pruneRes = await SELF.fetch(`https://lightscout.test/api/v2/system/prune-devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ dryRun: false }),
    });
    expect(pruneRes.status).toBe(200);
    const pruneBody = await pruneRes.json() as { deletedCount: number; remainingExpired: number; approxBytesFreed: number };
    expect(pruneBody.deletedCount).toBe(10);
    expect(pruneBody.remainingExpired).toBe(0);
    expect(pruneBody.approxBytesFreed).toBeGreaterThan(2000);

    const afterQuota = await (await SELF.fetch(`https://lightscout.test/api/v2/system/quota?tenant=${tenant}`, {
      headers: admin,
    })).json() as {
      storage: { counts: { entries: number; treatments: number; devicestatus: number }; devicestatusExpiredCount: number };
      maintenance: { status: { totalDeletedCount: number; lastMode: string } };
    };
    expect(afterQuota.storage.counts.entries).toBe(6); // 200-day-old entries untouched!
    expect(afterQuota.storage.counts.treatments).toBe(4); // 200-day-old treatments untouched!
    expect(afterQuota.storage.counts.devicestatus).toBe(10); // Strictly kept keepMinimumRows = 10!
    expect(afterQuota.storage.devicestatusExpiredCount).toBe(0);
    expect(afterQuota.maintenance.status.totalDeletedCount).toBe(10);
    expect(afterQuota.maintenance.status.lastMode).toBe("manual");

    // 8. Auto-prune run when nothing expired -> MUST perform 0 SQLite writes!
    const autoZeroWrites = await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      const orig = sql.exec.bind(sql);
      const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
      sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
        const c = orig(s, ...b);
        cursors.push(c);
        return c;
      }) as typeof sql.exec;
      try {
        const r = instance.maintenance.runDeviceStatusPrune(instance.devicestatus, { mode: "auto" });
        expect(r.deletedCount).toBe(0);
      } finally {
        sql.exec = orig;
      }
      return cursors.reduce((acc, c) => acc + c.rowsWritten, 0);
    });
    expect(autoZeroWrites).toBe(0);
  });

  it("preserves AAPS virtual pump openaps/pump/IOB/COB pills even when xDrip uploads a battery-only devicestatus right after", async () => {
    const tenant = "aaps-coexist-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // 0. AAPS NSClientV3 can exchange plain API_SECRET directly for JWT (no manual Subject/Token setup!)
    const jwtRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/request/${encodeURIComponent(env.API_SECRET ?? "")}?tenant=${tenant}`);
    expect(jwtRes.status).toBe(200);
    const { token: aapsJwt } = await jwtRes.json() as { token: string };
    const aapsHeaders = { Authorization: `Bearer ${aapsJwt}`, "content-type": "application/json" };

    // 1. AAPS virtual pump uploads OpenAPS + Pump status using JWT from API_SECRET
    expect((await SELF.fetch(`https://lightscout.test/api/v3/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: aapsHeaders,
      body: JSON.stringify({
        device: "openaps://AndroidAPS",
        created_at: new Date(now - 30_000).toISOString(),
        openaps: {
          iob: { iob: 1.45, basaliob: 0.35, activity: 0.02 },
          enacted: { COB: 22, rate: 0.9, duration: 30 },
        },
        pump: {
          reservoir: 142.5,
          battery: { percent: 95 },
        },
      }),
    })).status).toBe(201);

    // 2. 20 seconds later, xDrip uploads a phone-battery-only devicestatus
    expect((await SELF.fetch(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        device: "Google Pixel 7",
        created_at: new Date(now - 10_000).toISOString(),
        uploader: { battery: 79, type: "PHONE" },
      }),
    })).status).toBe(200);

    // 3. /api/v2/properties must merge both without flickering or wiping either one!
    const res = await SELF.fetch(`https://lightscout.test/api/v2/properties?tenant=${tenant}`);
    expect(res.status).toBe(200);
    const props = await res.json() as {
      upbat: { min: number; display: string };
      iob: { iob: number; source: string };
      cob: { cob: number; source: string };
      pump: { reservoir: number; display: string };
      openaps: { status: string; display: string };
    };
    expect(props.upbat.min).toBe(79);
    expect(props.upbat.display).toBe("79%");
    expect(props.iob.source).toBe("OpenAPS");
    expect(props.iob.iob).toBe(1.45);
    expect(props.cob.source).toBe("OpenAPS");
    expect(props.cob.cob).toBe(22);
    expect(props.pump.reservoir).toBe(142.5);
    expect(props.pump.display).toBe("142.5U");
    expect(props.openaps.status).toBe("Enacted");
    expect(props.openaps.display).toContain("Enacted");
  });

  it("keeps DO cold-wakeup SGV upload under strict Free-tier SQL budget (0 DDL, 0 auth scan, 0 UNION ALL, <= 4 SQL total)", async () => {
    const tenant = "cold-wakeup-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Prime an already-initialized tenant DB (simulating an existing user site)
    expect((await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 105, date: now - 300_000, direction: "Flat", device: "xdrip" }]),
    })).status).toBe(200);

    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const coldProfile = await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      const executed: string[] = [];
      const orig = sql.exec.bind(sql);
      sql.exec = ((stmt: string, ...b: SqlStorageValue[]) => {
        executed.push(stmt.trim());
        return orig(stmt, ...b);
      }) as typeof sql.exec;

      try {
        // Simulate a brand-new DO instance waking up from hibernation after 5 minutes
        const meta = ensureSchemaAndLoadMeta(sql);
        const clock = new MonotonicClock();
        const auth = new AuthService(sql, meta);
        const entries = new EntriesRepository(sql, clock);
        const alerts = new AlertEngine(sql, meta);
        const connector = new UpstreamConnectorService(sql, meta);
        const maintenance = new MaintenanceService(sql, meta);
        const envSnap = extractEnvSnapshot(env);

        const req = new Request(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
          method: "POST",
          headers: admin,
        });
        const authCtx = await auth.authenticate(req, new URL(req.url), envSnap);
        expect(authCtx.method).toBe("api-secret");

        const saved = entries.upsertOne({ type: "sgv", sgv: 102, date: now, direction: "Flat", device: "xdrip" }, now);
        expect(saved.sgv).toBe(102);

        // Touch all module configs/states during cold wakeup -> MUST hit preloaded meta cache with 0 extra SQL!
        alerts.getConfig(envSnap);
        alerts.getState();
        connector.getConfig();
        connector.getStatus();
        maintenance.getConfig();
        maintenance.getStatus();
      } finally {
        sql.exec = orig;
      }

      return executed;
    });

    // Strictly verify:
    // 1. ZERO DDL statements (`CREATE TABLE`) on cold wakeup
    expect(coldProfile.some((s) => /CREATE\s+TABLE/i.test(s))).toBe(false);
    // 2. ZERO auth_roles / auth_subjects scans on api-secret auth
    expect(coldProfile.some((s) => /FROM\s+auth_/i.test(s))).toBe(false);
    // 3. ZERO 5-table UNION ALL clock seed
    expect(coldProfile.some((s) => /UNION\s+ALL/i.test(s))).toBe(false);
    // 4. Exactly ONE meta read total across schema + alerts + connector + maintenance
    expect(coldProfile.filter((s) => /FROM\s+meta/i.test(s))).toHaveLength(1);
    // 5. Total SQL statements for full cold-wakeup + auth + SGV upsert + all config reads <= 4!
    expect(coldProfile.length).toBeLessThanOrEqual(4);
  });
});
