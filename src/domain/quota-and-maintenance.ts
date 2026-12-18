/**
 * Cloudflare Free-tier Quota Self-Check (zero extra SQLite writes)
 * & Safe `devicestatus` Retention / Auto-Pruning Maintenance Engine.
 *
 * Hard invariants:
 * - Metering NEVER writes to SQLite; it wraps `sql.exec` in memory and drains
 *   Cloudflare's native `cursor.rowsRead` / `cursor.rowsWritten` at op end.
 * - Pruning ONLY touches `devicestatus` (and orphaned `revisions` for deleted
 *   `devicestatus` rows). It NEVER touches `entries`, `treatments`, `profiles`,
 *   `food`, `activity`, `settings`, or auth tables.
 * - Always keeps at least `keepMinimumRows` (>= 10) newest devicestatus records.
 * - Always caps deletions per run (`maxDeletePerRun`) so pruning itself can
 *   never blow through Cloudflare's 100k/day SQLite write limit.
 */

import type { DeviceStatusRepository } from "../store/devicestatus-repo";

export const CF_FREE_LIMITS = {
  dailyRequests: 100_000,
  dailyRowsRead: 5_000_000,
  dailyRowsWritten: 100_000,
  storageBytes: 5 * 1024 * 1024 * 1024, // 5 GB account free-tier DO SQLite storage
} as const;

export interface MaintenanceConfig {
  devicestatusAutoPrune: boolean;
  devicestatusRetentionDays: number;
  keepMinimumRows: number;
  maxDeletePerRun: number;
}

export interface MaintenanceStatus {
  lastPruneAt: number | null;
  lastDeletedCount: number;
  lastFreedBytesApprox: number;
  totalDeletedCount: number;
  lastMode: "auto" | "manual" | null;
}

export interface PruneResult {
  dryRun: boolean;
  retentionDays: number;
  cutoffMs: number;
  matchedExpired: number;
  deletedCount: number;
  remainingExpired: number;
  approxBytesFreed: number;
  dbBytesBefore: number;
  dbBytesAfter: number;
  estimatedRowsWritten: number;
}

export interface QuotaWindowSnapshot {
  utcDay: string;
  windowStartedAt: number;
  requests: number;
  wsMessages: number;
  alarms: number;
  sqlCalls: number;
  rowsRead: number;
  rowsWritten: number;
}

export interface SystemQuotaReport {
  generatedAt: number;
  limits: typeof CF_FREE_LIMITS;
  storage: {
    dbBytes: number;
    dbMib: number;
    pctOfFreeLimit: number;
    counts: {
      entries: number;
      treatments: number;
      devicestatus: number;
      profiles: number;
      revisions: number;
    };
    devicestatusAvgBytes: number;
    devicestatusEstimatedBytes: number;
    devicestatusExpiredCount: number;
    devicestatusExpiredEstimatedBytes: number;
  };
  last24h: {
    entries: number;
    treatments: number;
    devicestatus: number;
    estimatedDailyRowsWritten: number;
    estimatedDailyRowsWrittenPct: number;
    estimatedDailyRequests: number;
    estimatedDailyRequestsPct: number;
    projectedAnnualStorageMib: number;
  };
  liveWindow: QuotaWindowSnapshot & {
    requestsPct: number;
    rowsReadPct: number;
    rowsWrittenPct: number;
    avgReadsPerRequest: number;
    avgWritesPerRequest: number;
  };
  maintenance: {
    config: MaintenanceConfig;
    status: MaintenanceStatus;
    nextAutoPruneAt: number | null;
  };
}

export const DEFAULT_MAINTENANCE_CONFIG: MaintenanceConfig = {
  devicestatusAutoPrune: true,
  devicestatusRetentionDays: 90,
  keepMinimumRows: 20,
  maxDeletePerRun: 2000,
};

export const DEFAULT_MAINTENANCE_STATUS: MaintenanceStatus = {
  lastPruneAt: null,
  lastDeletedCount: 0,
  lastFreedBytesApprox: 0,
  totalDeletedCount: 0,
  lastMode: null,
};

const META_MAINT_CFG = "maintenance_config";
const META_MAINT_STATUS = "maintenance_status";
const ONE_DAY_MS = 86_400_000;

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function pct(value: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.round((value / limit) * 10_000) / 100;
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(val)));
}

/**
 * In-memory, zero-write Cloudflare SQLite cursor & request meter.
 */
export class QuotaMeter {
  private utcDay: string;
  private windowStartedAt: number;
  private requests = 0;
  private wsMessages = 0;
  private alarms = 0;
  private sqlCalls = 0;
  private rowsRead = 0;
  private rowsWritten = 0;
  private pendingCursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = [];
  private installed = false;

  constructor(nowMs = Date.now()) {
    this.utcDay = utcDayKey(nowMs);
    this.windowStartedAt = nowMs;
  }

  /**
   * Wraps `sql.exec` once so every cursor executed inside this DO is harvested
   * cleanly at the end of each request/alarm/WS turn without altering cursor behavior.
   */
  attachToSql(sql: SqlStorage): void {
    if (this.installed) return;
    this.installed = true;
    const rawExec = sql.exec.bind(sql);
    sql.exec = (<T extends Record<string, SqlStorageValue>>(
      statement: string,
      ...bindings: SqlStorageValue[]
    ): SqlStorageCursor<T> => {
      const cursor = rawExec<T>(statement, ...bindings);
      this.pendingCursors.push(cursor);
      return cursor;
    }) as typeof sql.exec;
  }

  private rollDayIfNeeded(nowMs: number): void {
    const today = utcDayKey(nowMs);
    if (today !== this.utcDay) {
      this.utcDay = today;
      this.windowStartedAt = nowMs;
      this.requests = 0;
      this.wsMessages = 0;
      this.alarms = 0;
      this.sqlCalls = 0;
      this.rowsRead = 0;
      this.rowsWritten = 0;
    }
  }

  /**
   * Drains all cursors collected since the last flush (safe to call mid-request
   * before rendering `/api/v2/system/quota` and in `finally`).
   */
  flushCursors(nowMs = Date.now()): void {
    this.rollDayIfNeeded(nowMs);
    if (this.pendingCursors.length === 0) return;
    const drained = this.pendingCursors;
    this.pendingCursors = [];
    for (const c of drained) {
      this.sqlCalls += 1;
      this.rowsRead += c.rowsRead;
      this.rowsWritten += c.rowsWritten;
    }
  }

  recordOperation(kind: "http" | "ws" | "alarm", nowMs = Date.now()): void {
    this.rollDayIfNeeded(nowMs);
    if (kind === "http") this.requests += 1;
    else if (kind === "ws") this.wsMessages += 1;
    else this.alarms += 1;
    this.flushCursors(nowMs);
  }

  snapshot(nowMs = Date.now()): QuotaWindowSnapshot {
    this.flushCursors(nowMs);
    return {
      utcDay: this.utcDay,
      windowStartedAt: this.windowStartedAt,
      requests: this.requests,
      wsMessages: this.wsMessages,
      alarms: this.alarms,
      sqlCalls: this.sqlCalls,
      rowsRead: this.rowsRead,
      rowsWritten: this.rowsWritten,
    };
  }
}

interface CachedQuotaScan {
  atMs: number;
  storage: SystemQuotaReport["storage"];
  last24h: SystemQuotaReport["last24h"];
}

export class MaintenanceService {
  private cfgCache: MaintenanceConfig | null = null;
  private statusCache: MaintenanceStatus | null = null;
  private quotaScanCache: CachedQuotaScan | null = null;
  private readonly preloadedMeta: ReadonlyMap<string, string> | null;

  constructor(
    private readonly sql: SqlStorage,
    initialMeta?: ReadonlyMap<string, string>,
  ) {
    this.preloadedMeta = initialMeta ?? null;
  }

  getConfig(): MaintenanceConfig {
    if (this.cfgCache) return { ...this.cfgCache };
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_MAINT_CFG)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_MAINT_CFG,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<MaintenanceConfig>;
        this.cfgCache = {
          devicestatusAutoPrune: Boolean(parsed.devicestatusAutoPrune),
          devicestatusRetentionDays: clampInt(parsed.devicestatusRetentionDays, 90, 1, 365),
          keepMinimumRows: clampInt(parsed.keepMinimumRows, 20, 10, 500),
          maxDeletePerRun: clampInt(parsed.maxDeletePerRun, 2000, 100, 5000),
        };
        return { ...this.cfgCache };
      } catch {
        // Fall through to defaults
      }
    }
    this.cfgCache = { ...DEFAULT_MAINTENANCE_CONFIG };
    return { ...this.cfgCache };
  }

  saveConfig(patch: Partial<MaintenanceConfig>): MaintenanceConfig {
    const cur = this.getConfig();
    const next: MaintenanceConfig = {
      devicestatusAutoPrune:
        typeof patch.devicestatusAutoPrune === "boolean"
          ? patch.devicestatusAutoPrune
          : cur.devicestatusAutoPrune,
      devicestatusRetentionDays: clampInt(
        patch.devicestatusRetentionDays,
        cur.devicestatusRetentionDays,
        1,
        365,
      ),
      keepMinimumRows: clampInt(patch.keepMinimumRows, cur.keepMinimumRows, 10, 500),
      maxDeletePerRun: clampInt(patch.maxDeletePerRun, cur.maxDeletePerRun, 100, 5000),
    };
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_MAINT_CFG,
      JSON.stringify(next),
    );
    this.cfgCache = next;
    this.quotaScanCache = null;
    return { ...next };
  }

  invalidateQuotaCache(): void {
    this.quotaScanCache = null;
  }

  getCachedQuotaScan(nowMs: number, ttlMs = 60_000): CachedQuotaScan | null {
    if (this.quotaScanCache && nowMs - this.quotaScanCache.atMs <= ttlMs) {
      return this.quotaScanCache;
    }
    return null;
  }

  setCachedQuotaScan(scan: CachedQuotaScan): void {
    this.quotaScanCache = scan;
  }

  getStatus(): MaintenanceStatus {
    if (this.statusCache) return { ...this.statusCache };
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_MAINT_STATUS)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_MAINT_STATUS,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<MaintenanceStatus>;
        this.statusCache = {
          lastPruneAt: typeof parsed.lastPruneAt === "number" ? parsed.lastPruneAt : null,
          lastDeletedCount: typeof parsed.lastDeletedCount === "number" ? parsed.lastDeletedCount : 0,
          lastFreedBytesApprox: typeof parsed.lastFreedBytesApprox === "number" ? parsed.lastFreedBytesApprox : 0,
          totalDeletedCount: typeof parsed.totalDeletedCount === "number" ? parsed.totalDeletedCount : 0,
          lastMode: parsed.lastMode === "auto" || parsed.lastMode === "manual" ? parsed.lastMode : null,
        };
        return { ...this.statusCache };
      } catch {
        // Fall through
      }
    }
    this.statusCache = { ...DEFAULT_MAINTENANCE_STATUS };
    return { ...this.statusCache };
  }

  private saveStatus(next: MaintenanceStatus): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_MAINT_STATUS,
      JSON.stringify(next),
    );
    this.statusCache = next;
  }

  nextAutoPruneAt(nowMs = Date.now()): number | null {
    const cfg = this.getConfig();
    if (!cfg.devicestatusAutoPrune) return null;
    const st = this.getStatus();
    if (st.lastPruneAt === null) {
      // Deterministic daily anchor (next UTC 04:00) so 5-min cold wakeups never push the alarm forward!
      const d = new Date(nowMs);
      let anchor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 4, 0, 0);
      if (anchor <= nowMs + 60_000) anchor += ONE_DAY_MS;
      return anchor;
    }
    return st.lastPruneAt + ONE_DAY_MS;
  }

  /**
   * Executes or previews expired `devicestatus` cleanup.
   * When `mode === "auto"` and nothing expired exists, performs 0 SQLite writes.
   */
  runDeviceStatusPrune(
    repo: DeviceStatusRepository,
    opts: {
      mode: "auto" | "manual";
      dryRun?: boolean;
      retentionDays?: number;
      maxDelete?: number;
      nowMs?: number;
    },
  ): PruneResult {
    const nowMs = opts.nowMs ?? Date.now();
    const cfg = this.getConfig();
    const retentionDays = clampInt(opts.retentionDays, cfg.devicestatusRetentionDays, 1, 365);
    const maxDelete = clampInt(
      opts.maxDelete,
      opts.mode === "manual" ? Math.max(cfg.maxDeletePerRun, 5000) : cfg.maxDeletePerRun,
      100,
      5000,
    );
    const keepMin = cfg.keepMinimumRows;
    const cutoffMs = nowMs - retentionDays * ONE_DAY_MS;
    const dbBytesBefore = this.sql.databaseSize;

    if (opts.dryRun) {
      const matchedExpired = repo.countExpired(cutoffMs, keepMin);
      const avgBytes = repo.sampleAvgPayloadBytes(20);
      const plannedDelete = Math.min(matchedExpired, maxDelete);
      return {
        dryRun: true,
        retentionDays,
        cutoffMs,
        matchedExpired,
        deletedCount: 0,
        remainingExpired: matchedExpired,
        approxBytesFreed: Math.round(plannedDelete * (avgBytes + 140)),
        dbBytesBefore,
        dbBytesAfter: dbBytesBefore,
        estimatedRowsWritten: plannedDelete * 3,
      };
    }

    const res = repo.pruneOlderThan(cutoffMs, keepMin, maxDelete);
    const dbBytesAfter = this.sql.databaseSize;
    const approxBytesFreed = res.approxPayloadBytes + res.deletedCount * 140;

    // Zero-write guarantee when auto-prune finds nothing to delete!
    if (res.deletedCount > 0 || opts.mode === "manual") {
      const prev = this.getStatus();
      if (res.deletedCount > 0) {
        this.quotaScanCache = null;
        this.saveStatus({
          lastPruneAt: nowMs,
          lastDeletedCount: res.deletedCount,
          lastFreedBytesApprox: approxBytesFreed,
          totalDeletedCount: prev.totalDeletedCount + res.deletedCount,
          lastMode: opts.mode,
        });
      }
    }

    return {
      dryRun: false,
      retentionDays,
      cutoffMs,
      matchedExpired: res.deletedCount + res.remainingExpired,
      deletedCount: res.deletedCount,
      remainingExpired: res.remainingExpired,
      approxBytesFreed,
      dbBytesBefore,
      dbBytesAfter,
      estimatedRowsWritten: res.deletedCount * 3,
    };
  }
}

export function buildSystemQuotaReport(
  sql: SqlStorage,
  devicestatusRepo: DeviceStatusRepository,
  meter: QuotaMeter,
  maintenance: MaintenanceService,
  nowMs = Date.now(),
): SystemQuotaReport {
  const maintCfg = maintenance.getConfig();
  const maintStatus = maintenance.getStatus();
  const cached = maintenance.getCachedQuotaScan(nowMs);

  let storage: SystemQuotaReport["storage"];
  let last24h: SystemQuotaReport["last24h"];

  if (cached) {
    storage = cached.storage;
    last24h = cached.last24h;
  } else {
    const since24h = nowMs - ONE_DAY_MS;
    const dbBytes = sql.databaseSize;
    const dbMib = Math.round((dbBytes / (1024 * 1024)) * 100) / 100;

    // Lightweight index-covered counts cached in DO memory for 60s (invalidated on any write/prune)
    const entriesTotal = sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM entries WHERE is_valid = 1").one().c;
    const treatmentsTotal = sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM treatments WHERE is_valid = 1").one().c;
    const dsTotal = sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM devicestatus WHERE is_valid = 1").one().c;
    const profilesTotal = sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM profiles WHERE is_valid = 1").one().c;
    const revisionsTotal = sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM revisions").one().c;

    const entries24h = sql.exec<{ c: number }>(
      "SELECT COUNT(*) AS c FROM entries WHERE is_valid = 1 AND date_ms >= ?",
      since24h,
    ).one().c;
    const treatments24h = sql.exec<{ c: number }>(
      "SELECT COUNT(*) AS c FROM treatments WHERE is_valid = 1 AND created_ms >= ?",
      since24h,
    ).one().c;
    const ds24h = sql.exec<{ c: number }>(
      "SELECT COUNT(*) AS c FROM devicestatus WHERE is_valid = 1 AND created_ms >= ?",
      since24h,
    ).one().c;

    const dsAvgBytes = devicestatusRepo.sampleAvgPayloadBytes(20);
    const dsEstBytes = Math.round(dsTotal * (dsAvgBytes + 140));
    const dsCutoffMs = nowMs - maintCfg.devicestatusRetentionDays * ONE_DAY_MS;
    const dsExpiredCount = devicestatusRepo.countExpired(dsCutoffMs, maintCfg.keepMinimumRows);
    const dsExpiredEstBytes = Math.round(dsExpiredCount * (dsAvgBytes + 140));

    // Persistent 24h pace projection based on Lightscout's exact per-insert SQLite write cost:
    // SGV = 3 writes, DeviceStatus = 3 writes, Treatment = 4 writes.
    const estDailyWrites = entries24h * 3 + ds24h * 3 + treatments24h * 4;
    const writeRequests24h = entries24h + ds24h + treatments24h;
    const estDailyRequests = Math.round(writeRequests24h * 1.5);
    const dailyBytesGrowth = entries24h * 260 + treatments24h * 320 + ds24h * (dsAvgBytes + 140);
    const projectedAnnualStorageMib = Math.round(((dailyBytesGrowth * 365) / (1024 * 1024)) * 10) / 10;

    storage = {
      dbBytes,
      dbMib,
      pctOfFreeLimit: pct(dbBytes, CF_FREE_LIMITS.storageBytes),
      counts: {
        entries: entriesTotal,
        treatments: treatmentsTotal,
        devicestatus: dsTotal,
        profiles: profilesTotal,
        revisions: revisionsTotal,
      },
      devicestatusAvgBytes: dsAvgBytes,
      devicestatusEstimatedBytes: dsEstBytes,
      devicestatusExpiredCount: dsExpiredCount,
      devicestatusExpiredEstimatedBytes: dsExpiredEstBytes,
    };
    last24h = {
      entries: entries24h,
      treatments: treatments24h,
      devicestatus: ds24h,
      estimatedDailyRowsWritten: estDailyWrites,
      estimatedDailyRowsWrittenPct: pct(estDailyWrites, CF_FREE_LIMITS.dailyRowsWritten),
      estimatedDailyRequests: estDailyRequests,
      estimatedDailyRequestsPct: pct(estDailyRequests, CF_FREE_LIMITS.dailyRequests),
      projectedAnnualStorageMib,
    };
    maintenance.setCachedQuotaScan({ atMs: nowMs, storage, last24h });
  }

  const live = meter.snapshot(nowMs);
  const totalOps = Math.max(1, live.requests + live.wsMessages + live.alarms);

  return {
    generatedAt: nowMs,
    limits: CF_FREE_LIMITS,
    storage,
    last24h,
    liveWindow: {
      ...live,
      requestsPct: pct(live.requests, CF_FREE_LIMITS.dailyRequests),
      rowsReadPct: pct(live.rowsRead, CF_FREE_LIMITS.dailyRowsRead),
      rowsWrittenPct: pct(live.rowsWritten, CF_FREE_LIMITS.dailyRowsWritten),
      avgReadsPerRequest: Math.round((live.rowsRead / totalOps) * 100) / 100,
      avgWritesPerRequest: Math.round((live.rowsWritten / totalOps) * 100) / 100,
    },
    maintenance: {
      config: maintCfg,
      status: maintStatus,
      nextAutoPruneAt: maintenance.nextAutoPruneAt(nowMs),
    },
  };
}
