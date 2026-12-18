import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { listRevisions } from "../src/store/revisions";
import { sha1Hex } from "../src/utils/helpers";

interface SqlStats {
  reads: number;
  writes: number;
  calls: number;
}

async function measureSql(sql: SqlStorage, fn: () => Promise<void> | void): Promise<SqlStats> {
  const orig = sql.exec.bind(sql);
  const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
  sql.exec = ((statement: string, ...bindings: SqlStorageValue[]) => {
    const c = orig(statement, ...bindings);
    cursors.push(c);
    return c;
  }) as typeof sql.exec;
  try {
    await fn();
  } finally {
    sql.exec = orig;
  }
  let reads = 0;
  let writes = 0;
  for (const c of cursors) {
    reads += c.rowsRead;
    writes += c.rowsWritten;
  }
  return { reads, writes, calls: cursors.length };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Lightscout state-machine oracle & Cloudflare Free-tier hard quota guarantees", () => {
  it("matches reference oracle across 60 randomized operations (out-of-order, replays, updates, soft-deletes, revisions)", async () => {
    const tenant = "oracle-" + crypto.randomUUID().slice(0, 8);
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;

    await runInDurableObject(stub, async (instance, state) => {
      const rand = mulberry32(20261211);
      const base = Date.UTC(2026, 11, 1, 0, 0, 0);

      // Reference in-memory oracle map: id -> live entry
      const live = new Map<string, { id: string; type: string; sgv: number; date: number; device: string; revCount: number }>();

      for (let step = 0; step < 60; step++) {
        const roll = rand();
        const ids = [...live.keys()];

        if (roll < 0.45 || ids.length === 0) {
          // Insert out-of-order entry
          const date = base + Math.floor(rand() * 200) * 60_000;
          const sgv = 70 + Math.floor(rand() * 180);
          const device = rand() < 0.5 ? "dexcom-g7" : "libre-3";
          const saved = instance.entries.upsertOne({ type: "sgv", sgv, date, device }, base + step * 1000);
          const existing = live.get(saved._id);
          if (!existing) {
            live.set(saved._id, { id: saved._id, type: "sgv", sgv, date, device, revCount: 0 });
          } else {
            const changed = existing.sgv !== sgv || existing.device !== device || existing.date !== date;
            live.set(saved._id, { ...existing, sgv, date, device, revCount: existing.revCount + (changed ? 1 : 0) });
          }
        } else if (roll < 0.65) {
          // Identical replay -> MUST perform 0 SQLite writes!
          const pick = live.get(ids[Math.floor(rand() * ids.length)]!)!;
          const stats = await measureSql(state.storage.sql, () => {
            const replayed = instance.entries.upsertOne(
              { _id: pick.id, type: pick.type, sgv: pick.sgv, date: pick.date, device: pick.device },
              base + step * 1000,
            );
            expect(replayed._id).toBe(pick.id);
          });
          expect(stats.writes).toBe(0);
        } else if (roll < 0.85) {
          // Mutate existing entry -> MUST archive previous version in revisions
          const pick = live.get(ids[Math.floor(rand() * ids.length)]!)!;
          const nextSgv = pick.sgv + 5;
          const updated = instance.entries.upsertOne(
            { _id: pick.id, type: pick.type, sgv: nextSgv, date: pick.date, device: pick.device },
            base + step * 1000,
          );
          expect(updated.sgv).toBe(nextSgv);
          pick.sgv = nextSgv;
          pick.revCount += 1;
          expect(listRevisions(state.storage.sql, "entries", pick.id)).toHaveLength(pick.revCount);
        } else {
          // Soft-delete existing entry -> MUST disappear from queries and archive revision
          const pick = live.get(ids[Math.floor(rand() * ids.length)]!)!;
          const removed = instance.entries.deleteById(pick.id, base + step * 1000);
          expect(removed).toBe(true);
          live.delete(pick.id);
          expect(instance.entries.getById(pick.id)).toBeNull();
          expect(listRevisions(state.storage.sql, "entries", pick.id)).toHaveLength(pick.revCount + 1);
        }

        // Verify exact ordering & count against oracle every step
        const expected = [...live.values()].sort((a, b) => (b.date - a.date) || a.id.localeCompare(b.id));
        const actual = instance.entries.list({ filters: [], count: 500, skip: 0 });
        expect(actual.map((e) => [e._id, e.sgv, e.date])).toEqual(expected.map((e) => [e.id, e.sgv, e.date]));
        expect(instance.entries.count([])).toBe(expected.length);
      }
    });
  });

  it("enforces ultra-low SQLite writes/reads/RPCs and projects 24h Cloudflare Free-tier headroom", async () => {
    const tenant = "bench-" + crypto.randomUUID().slice(0, 8);
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const secretHash = await sha1Hex(env.API_SECRET ?? "");
    const headers = { "api-secret": secretHash, "content-type": "application/json" };

    // Warm up DO schema & auth cache once
    await runInDurableObject(stub, async () => {});

    const metrics = await runInDurableObject(stub, async (instance, state) => {
      const sql = state.storage.sql;
      let doRpcCount = 0;
      const countedStub = {
        fetch: (req: Request) => {
          doRpcCount += 1;
          return instance.fetch(req);
        },
      };
      const testEnv = {
        ...env,
        STORE: {
          idFromName: () => ({ toString: () => tenant }),
          get: () => countedStub,
        },
      } as unknown as Parameters<typeof worker.fetch>[1];

      const base = Date.UTC(2026, 11, 11, 0, 0, 0);

      // Prime auth cache with 1 request
      const prime = await worker.fetch(new Request(`https://lightscout.test/api/v1/status.json?tenant=${tenant}`, { headers }), testEnv);
      expect(prime.status).toBe(200);

      // 1. 20 single SGV uploads via HTTP POST /api/v1/entries.json
      doRpcCount = 0;
      const sgv20 = await measureSql(sql, async () => {
        for (let i = 0; i < 20; i++) {
          const d = base + i * 300_000;
          const res = await worker.fetch(new Request(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
            method: "POST",
            headers,
            body: JSON.stringify([{ type: "sgv", sgv: 110 + (i % 30), date: d, direction: "Flat", device: "dexcom-g7" }]),
          }), testEnv);
          expect(res.status).toBe(200);
        }
      });
      const sgvRpcs = doRpcCount;

      // 2. Identical replay of 20 SGVs -> MUST be 0 SQLite writes!
      const replay20 = await measureSql(sql, async () => {
        for (let i = 0; i < 20; i++) {
          const d = base + i * 300_000;
          const res = await worker.fetch(new Request(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
            method: "POST",
            headers,
            body: JSON.stringify([{ type: "sgv", sgv: 110 + (i % 30), date: d, direction: "Flat", device: "dexcom-g7" }]),
          }), testEnv);
          expect(res.status).toBe(200);
        }
      });

      // 3. 20 DeviceStatus uploads via HTTP POST /api/v1/devicestatus.json
      doRpcCount = 0;
      const ds20 = await measureSql(sql, async () => {
        for (let i = 0; i < 20; i++) {
          const d = base + i * 300_000 + 5_000;
          const res = await worker.fetch(new Request(`https://lightscout.test/api/v1/devicestatus.json?tenant=${tenant}`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              device: "openaps://iphone",
              created_at: new Date(d).toISOString(),
              uploaderBattery: 85,
              pump: { reservoir: 110, battery: { percent: 90 } },
            }),
          }), testEnv);
          expect(res.status).toBe(200);
        }
      });
      const dsRpcs = doRpcCount;

      // 4. 10 Treatment uploads via HTTP POST /api/v1/treatments.json
      doRpcCount = 0;
      const tr10 = await measureSql(sql, async () => {
        for (let i = 0; i < 10; i++) {
          const d = base + i * 600_000 + 10_000;
          const res = await worker.fetch(new Request(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
            method: "POST",
            headers,
            body: JSON.stringify([{
              eventType: i === 0 ? "Sensor Start" : "Temp Basal",
              created_at: new Date(d).toISOString(),
              duration: 30,
              rate: 0.85,
              enteredBy: "AAPS",
            }]),
          }), testEnv);
          expect(res.status).toBe(200);
        }
      });
      const trRpcs = doRpcCount;

      // 5. 200-entry historical backfill batch via HTTP POST
      const bfBase = base - 40 * 86_400_000;
      const bfBody = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({
        type: "sgv",
        sgv: 100 + (i % 50),
        date: bfBase + i * 300_000,
        direction: "Flat",
        device: "backfill",
      })));
      doRpcCount = 0;
      const bf200 = await measureSql(sql, async () => {
        const res = await worker.fetch(new Request(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
          method: "POST",
          headers,
          body: bfBody,
        }), testEnv);
        expect(res.status).toBe(200);
      });
      const bfRpcs = doRpcCount;

      // 6. 20 /pebble reads (verify sparse partial index keeps cal lookup at 0 reads!)
      doRpcCount = 0;
      const pebble20 = await measureSql(sql, async () => {
        for (let i = 0; i < 20; i++) {
          const res = await worker.fetch(new Request(`https://lightscout.test/pebble?tenant=${tenant}`), testEnv);
          expect(res.status).toBe(200);
        }
      });
      const pebbleRpcs = doRpcCount;

      return {
        perOp: {
          sgv: { writes: sgv20.writes / 20, reads: sgv20.reads / 20, calls: sgv20.calls / 20, rpcs: sgvRpcs / 20 },
          replayWrites: replay20.writes,
          devicestatus: { writes: ds20.writes / 20, reads: ds20.reads / 20, calls: ds20.calls / 20, rpcs: dsRpcs / 20 },
          treatment: { writes: tr10.writes / 10, reads: tr10.reads / 10, calls: tr10.calls / 10, rpcs: trRpcs / 10 },
          pebble: { writes: pebble20.writes / 20, reads: pebble20.reads / 20, calls: pebble20.calls / 20, rpcs: pebbleRpcs / 20 },
          backfill200: { ...bf200, rpcs: bfRpcs },
        },
        dbBytes: sql.databaseSize,
      };
    });

    const p = metrics.perOp;
    const project = (sgv: number, ds: number, tr: number, reads: number, bfChunks200: number) => {
      const sqlWrites = Math.round(sgv * p.sgv.writes + ds * p.devicestatus.writes + tr * p.treatment.writes + bfChunks200 * p.backfill200.writes);
      const sqlReads = Math.round(sgv * p.sgv.reads + ds * p.devicestatus.reads + tr * p.treatment.reads + reads * p.pebble.reads + bfChunks200 * p.backfill200.reads);
      const doRpcs = sgv + ds + tr + reads + bfChunks200;
      return {
        doRpcs,
        doRpcPctOf100k: Number(((doRpcs / 100_000) * 100).toFixed(2)),
        sqlReads,
        sqlReadsPctOf5M: Number(((sqlReads / 5_000_000) * 100).toFixed(3)),
        sqlWrites,
        sqlWritesPctOf100k: Number(((sqlWrites / 100_000) * 100).toFixed(2)),
      };
    };

    const standardDay = project(288, 288, 48, 288, 0);
    const extremeDayWith10kBackfill = project(1440, 1440, 288, 576, 50);

    console.log("LIGHTSCOUT_M1_BENCHMARK=" + JSON.stringify({
      perOp: p,
      dbBytes: metrics.dbBytes,
      standardDay,
      extremeDayWith10kBackfill,
    }));

    // Hard Lightscout Free-tier engineering assertions!
    expect(p.sgv.writes).toBeLessThanOrEqual(3);
    expect(p.sgv.rpcs).toBe(1);
    expect(p.replayWrites).toBe(0);
    expect(p.devicestatus.writes).toBeLessThanOrEqual(3);
    expect(p.devicestatus.rpcs).toBe(1);
    expect(p.treatment.writes).toBeLessThanOrEqual(4);
    expect(p.treatment.rpcs).toBe(1);
    expect(p.pebble.writes).toBe(0);
    expect(p.pebble.reads).toBeLessThanOrEqual(5);
    expect(p.pebble.rpcs).toBe(1);
    expect(p.backfill200.writes).toBeLessThanOrEqual(600);
    expect(standardDay.sqlWrites).toBeLessThan(3_000);
    expect(extremeDayWith10kBackfill.sqlWrites).toBeLessThan(45_000);
  });
});
