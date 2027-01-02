import { HttpError } from "../api/http-utils";
import type { EntryDoc, ListQueryOptions, QueryFilter } from "../types";
import {
  normalizeId,
  parseTimestampMs,
  stableStringify,
  toIsoString,
  trendToDirection,
} from "../utils/helpers";
import {
  type ColumnBindingSpec,
  compileSqlFilters,
  matchesResidualFilters,
} from "./query-compiler";
import { archiveRevision } from "./revisions";
import type { MonotonicClock } from "./schema";

interface EntryRow {
  [key: string]: SqlStorageValue;
  id: string;
  type: string;
  sgv: number | null;
  mbg: number | null;
  date_ms: number;
  date_str: string;
  direction: string | null;
  noise: number | null;
  filtered: number | null;
  unfiltered: number | null;
  rssi: number | null;
  device: string | null;
  utc_offset: number | null;
  sys_time: string | null;
  modified_ms: number;
  created_ms: number;
  is_valid: number;
  extra_json: string | null;
}

const KNOWN_ENTRY_KEYS = new Set([
  "_id", "identifier", "type", "sgv", "mbg", "date", "dateString",
  "direction", "noise", "filtered", "unfiltered", "rssi", "device",
  "utcOffset", "sysTime", "srvModified", "srvCreated", "isValid", "mills",
]);

const ENTRY_COLUMN_MAP: Record<string, ColumnBindingSpec> = {
  _id: { column: "id", kind: "text" },
  identifier: { column: "id", kind: "text" },
  type: { column: "type", kind: "text" },
  sgv: { column: "sgv", kind: "number" },
  mbg: { column: "mbg", kind: "number" },
  date: { column: "date_ms", kind: "timestamp" },
  mills: { column: "date_ms", kind: "timestamp" },
  dateString: { column: "date_ms", kind: "timestamp" },
  direction: { column: "direction", kind: "text" },
  device: { column: "device", kind: "text" },
  noise: { column: "noise", kind: "number" },
  srvModified: { column: "modified_ms", kind: "timestamp" },
  srvCreated: { column: "created_ms", kind: "timestamp" },
};

export interface UpsertResult<T> {
  doc: T;
  created: boolean;
  deduplicated: boolean;
  modifiedMs: number;
}

export interface RawRecord<T> {
  doc: T;
  isValid: boolean;
  modifiedMs: number;
}

function rowToDoc(row: EntryRow, includeValidity = false): EntryDoc {
  const extra: Record<string, unknown> = row.extra_json ? JSON.parse(row.extra_json) as Record<string, unknown> : {};
  const doc: EntryDoc = {
    ...extra,
    _id: row.id,
    identifier: row.id,
    type: row.type,
    date: row.date_ms,
    dateString: row.date_str,
  };
  if (row.sgv !== null) doc.sgv = row.sgv;
  if (row.mbg !== null) doc.mbg = row.mbg;
  if (row.direction !== null) doc.direction = row.direction;
  if (row.noise !== null) doc.noise = row.noise;
  if (row.filtered !== null) doc.filtered = row.filtered;
  if (row.unfiltered !== null) doc.unfiltered = row.unfiltered;
  if (row.rssi !== null) doc.rssi = row.rssi;
  if (row.device !== null) doc.device = row.device;
  if (row.utc_offset !== null) doc.utcOffset = row.utc_offset;
  if (row.sys_time !== null) doc.sysTime = row.sys_time;
  doc.srvModified = row.modified_ms;
  doc.srvCreated = row.created_ms;
  if (includeValidity) doc.isValid = row.is_valid === 1;
  return doc;
}

interface NormalizedEntryInput {
  explicitId: string | null;
  type: string;
  sgv: number | null;
  mbg: number | null;
  dateMs: number;
  dateStr: string;
  direction: string | null;
  noise: number | null;
  filtered: number | null;
  unfiltered: number | null;
  rssi: number | null;
  device: string | null;
  utcOffset: number | null;
  sysTime: string | null;
  extraJson: string | null;
}

function optNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function optInt(v: unknown): number | null {
  const n = optNumber(v);
  return n === null ? null : Math.trunc(n);
}

function optString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return v.length > 0 ? v : null;
}

export function normalizeEntryInput(raw: Record<string, unknown>, nowMs: number): NormalizedEntryInput {
  const dateMs =
    parseTimestampMs(raw.date) ??
    parseTimestampMs(raw.mills) ??
    parseTimestampMs(raw.dateString) ??
    parseTimestampMs(raw.sysTime) ??
    nowMs;
  const dateStr = optString(raw.dateString) ?? toIsoString(dateMs);

  const sgv = optNumber(raw.sgv);
  const mbg = optNumber(raw.mbg);
  let type = optString(raw.type);
  if (!type) {
    if (sgv !== null) type = "sgv";
    else if (mbg !== null) type = "mbg";
    else if (raw.slope !== undefined || raw.intercept !== undefined) type = "cal";
    else type = "sgv";
  }

  let direction = optString(raw.direction);
  if (!direction && typeof raw.trend === "number") {
    direction = trendToDirection(raw.trend) ?? null;
  }

  const extra: Record<string, unknown> = {};
  let hasExtra = false;
  for (const [k, v] of Object.entries(raw)) {
    if (KNOWN_ENTRY_KEYS.has(k) || v === undefined) continue;
    extra[k] = v;
    hasExtra = true;
  }

  const rawId = raw._id ?? raw.identifier;
  const explicitId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;

  return {
    explicitId,
    type,
    sgv,
    mbg,
    dateMs,
    dateStr,
    direction,
    noise: optInt(raw.noise),
    filtered: optNumber(raw.filtered),
    unfiltered: optNumber(raw.unfiltered),
    rssi: optNumber(raw.rssi),
    device: optString(raw.device),
    utcOffset: optInt(raw.utcOffset),
    sysTime: optString(raw.sysTime),
    extraJson: hasExtra ? stableStringify(extra) : null,
  };
}

function entryEquals(row: EntryRow, input: NormalizedEntryInput): boolean {
  return (
    row.is_valid === 1 &&
    row.type === input.type &&
    row.sgv === input.sgv &&
    row.mbg === input.mbg &&
    row.date_ms === input.dateMs &&
    row.date_str === input.dateStr &&
    row.direction === input.direction &&
    row.noise === input.noise &&
    row.filtered === input.filtered &&
    row.unfiltered === input.unfiltered &&
    row.rssi === input.rssi &&
    row.device === input.device &&
    row.utc_offset === input.utcOffset &&
    row.sys_time === input.sysTime &&
    row.extra_json === input.extraJson
  );
}

export class EntriesRepository {
  constructor(
    private readonly sql: SqlStorage,
    private readonly clock: MonotonicClock,
  ) {}

  upsertBatch(items: readonly Record<string, unknown>[], nowMs = Date.now()): EntryDoc[] {
    const results: EntryDoc[] = [];
    for (const raw of items) {
      results.push(this.upsertOne(raw, nowMs));
    }
    return results;
  }

  upsertOne(raw: Record<string, unknown>, nowMs = Date.now()): EntryDoc {
    return this.upsertOneWithMeta(raw, nowMs).doc;
  }

  upsertOneWithMeta(raw: Record<string, unknown>, nowMs = Date.now()): UpsertResult<EntryDoc> {
    const input = normalizeEntryInput(raw, nowMs);

    // Medical safety guards on SGV entries:
    // 1. Reject non-positive or impossible values (<= 0 or > 1000 mg/dL) that would trigger false urgent-low alarms.
    // 2. Reject far-future timestamps (> 15 min ahead of server clock) that would permanently pin stale data as "latest".
    if (input.type === "sgv") {
      if (input.sgv !== null && (input.sgv <= 0 || input.sgv > 1000)) {
        throw new HttpError(400, "invalid_sgv", `SGV value out of valid range (1-1000 mg/dL): ${input.sgv}`);
      }
      if (input.dateMs > Math.max(nowMs, Date.now()) + 15 * 60_000) {
        throw new HttpError(400, "future_timestamp", "SGV timestamp cannot be more than 15 minutes in the future");
      }
    }

    // 1. Lookup existing by explicit ID or natural key (date_ms + type)
    let existing: EntryRow | null = null;
    if (input.explicitId !== null) {
      const rows = this.sql.exec<EntryRow>(
        "SELECT * FROM entries WHERE id = ? LIMIT 1",
        input.explicitId,
      ).toArray();
      existing = rows[0] ?? null;
    } else {
      const candidates = this.sql.exec<EntryRow>(
        "SELECT * FROM entries WHERE date_ms = ? AND type = ? AND is_valid = 1 LIMIT 5",
        input.dateMs,
        input.type,
      ).toArray();
      if (candidates.length > 0) {
        existing =
          candidates.find((c) => entryEquals(c, input)) ??
          candidates.find((c) => c.device === input.device) ??
          candidates[0]!;
      }
    }

    // 2. Identical replay -> 0 SQLite writes!
    if (existing !== null && entryEquals(existing, input)) {
      return {
        doc: rowToDoc(existing),
        created: false,
        deduplicated: true,
        modifiedMs: existing.modified_ms,
      };
    }

    const modifiedMs = this.clock.next(this.sql, nowMs, "entries");

    // 3. Update existing (with deferred revision archive)
    if (existing !== null) {
      archiveRevision(this.sql, "entries", existing.id, existing.modified_ms, rowToDoc(existing));
      this.sql.exec(
        `UPDATE entries SET
          type = ?, sgv = ?, mbg = ?, date_ms = ?, date_str = ?, direction = ?,
          noise = ?, filtered = ?, unfiltered = ?, rssi = ?, device = ?,
          utc_offset = ?, sys_time = ?, modified_ms = ?, is_valid = 1, extra_json = ?
         WHERE id = ?`,
        input.type, input.sgv, input.mbg, input.dateMs, input.dateStr, input.direction,
        input.noise, input.filtered, input.unfiltered, input.rssi, input.device,
        input.utcOffset, input.sysTime, modifiedMs, input.extraJson,
        existing.id,
      );
      return {
        doc: rowToDoc({
          ...existing,
          type: input.type,
          sgv: input.sgv,
          mbg: input.mbg,
          date_ms: input.dateMs,
          date_str: input.dateStr,
          direction: input.direction,
          noise: input.noise,
          filtered: input.filtered,
          unfiltered: input.unfiltered,
          rssi: input.rssi,
          device: input.device,
          utc_offset: input.utcOffset,
          sys_time: input.sysTime,
          modified_ms: modifiedMs,
          is_valid: 1,
          extra_json: input.extraJson,
        }),
        created: false,
        deduplicated: input.explicitId === null,
        modifiedMs,
      };
    }

    // 4. Fresh insert -> exactly 3 rowsWritten for ordinary SGV (PK + date_idx + modified_idx)!
    const id = normalizeId(input.explicitId, input.dateMs);
    this.sql.exec(
      `INSERT INTO entries (
        id, type, sgv, mbg, date_ms, date_str, direction, noise, filtered,
        unfiltered, rssi, device, utc_offset, sys_time, modified_ms, created_ms, is_valid, extra_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      id, input.type, input.sgv, input.mbg, input.dateMs, input.dateStr, input.direction,
      input.noise, input.filtered, input.unfiltered, input.rssi, input.device,
      input.utcOffset, input.sysTime, modifiedMs, modifiedMs, input.extraJson,
    );
    return {
      doc: rowToDoc({
        id,
        type: input.type,
        sgv: input.sgv,
        mbg: input.mbg,
        date_ms: input.dateMs,
        date_str: input.dateStr,
        direction: input.direction,
        noise: input.noise,
        filtered: input.filtered,
        unfiltered: input.unfiltered,
        rssi: input.rssi,
        device: input.device,
        utc_offset: input.utcOffset,
        sys_time: input.sysTime,
        modified_ms: modifiedMs,
        created_ms: modifiedMs,
        is_valid: 1,
        extra_json: input.extraJson,
      }),
      created: true,
      deduplicated: false,
      modifiedMs,
    };
  }

  getRawById(id: string): RawRecord<EntryDoc> | null {
    const row = this.sql.exec<EntryRow>("SELECT * FROM entries WHERE id = ? LIMIT 1", id).toArray()[0];
    if (!row) return null;
    return { doc: rowToDoc(row, true), isValid: row.is_valid === 1, modifiedMs: row.modified_ms };
  }

  patchById(id: string, patch: Record<string, unknown>, nowMs = Date.now()): UpsertResult<EntryDoc> | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...existing, ...patch, _id: id, identifier: id };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
    }
    return this.upsertOneWithMeta(merged, nowMs);
  }

  listHistory(sinceMs: number, limit = 100): EntryDoc[] {
    if (limit <= 0) return [];
    const rows = this.sql.exec<EntryRow>(
      "SELECT * FROM entries WHERE modified_ms > ? ORDER BY modified_ms ASC, id ASC LIMIT ?",
      sinceMs,
      limit,
    ).toArray();
    return rows.map((r) => rowToDoc(r, true));
  }

  getById(id: string): EntryDoc | null {
    const rows = this.sql.exec<EntryRow>(
      "SELECT * FROM entries WHERE id = ? AND is_valid = 1 LIMIT 1",
      id,
    ).toArray();
    return rows[0] ? rowToDoc(rows[0]) : null;
  }

  list(options: ListQueryOptions): EntryDoc[] {
    if (options.count <= 0) return [];
    const compiled = compileSqlFilters(options.filters, ENTRY_COLUMN_MAP);
    const where: string[] = [];
    if (!options.includeInvalid) where.push("is_valid = 1");
    where.push(...compiled.whereClauses);

    const sortDir = options.sortDir === "asc" ? "ASC" : "DESC";
    const orderBy =
      options.sortField === "srvModified"
        ? `modified_ms ${sortDir}, id ASC`
        : `date_ms ${sortDir}, id ASC`;

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    // Fast indexed path when no residual JS filters exist
    if (compiled.residualFilters.length === 0) {
      const sqlStr = `SELECT * FROM entries ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
      const rows = this.sql.exec<EntryRow>(sqlStr, ...compiled.params, options.count, options.skip).toArray();
      return rows.map((r) => rowToDoc(r));
    }

    // Residual filter path: strictly bounded streaming scan (prevents full-table scan DoS)
    const maxScan = Math.max(options.count + options.skip, options.maxScanRows ?? 5_000);
    const sqlStr = `SELECT * FROM entries ${whereSql} ORDER BY ${orderBy} LIMIT ?`;
    const out: EntryDoc[] = [];
    let skipped = 0;
    for (const row of this.sql.exec<EntryRow>(sqlStr, ...compiled.params, maxScan)) {
      const doc = rowToDoc(row);
      if (!matchesResidualFilters(doc, compiled.residualFilters)) continue;
      if (skipped < options.skip) {
        skipped++;
        continue;
      }
      out.push(doc);
      if (out.length >= options.count) break;
    }
    return out;
  }

  /**
   * Finds the closest SGV reading around 5 minutes prior to `latestDateMs`
   * (1 indexed row lookup, only invoked for high-frequency 1-min CGMs).
   */
  findDeltaBaseline(latestDateMs: number, minGapMs = 3.5 * 60_000, maxGapMs = 20 * 60_000): EntryDoc | null {
    const rows = this.sql.exec<EntryRow>(
      `SELECT * FROM entries
       WHERE type = 'sgv' AND is_valid = 1 AND date_ms <= ? AND date_ms >= ?
       ORDER BY date_ms DESC, id ASC LIMIT 1`,
      latestDateMs - minGapMs,
      latestDateMs - maxGapMs,
    ).toArray();
    return rows[0] ? rowToDoc(rows[0]) : null;
  }

  /**
   * 5-minute SQLite bucketed SGV fetch for clinical AGP / TIR reports:
   * - For 5-min CGMs: 1 reading per bucket (identical to raw points).
   * - For 1-min CGMs: collapses 90d (129,600 rows) into <= 25,920 5-min buckets inside SQLite,
   *   preventing truncation, keeping CPU under CF Free 10 ms limit, and making activePct accurate!
   */
  listReportSgvsBucketed(fromMs: number, toMs: number): EntryDoc[] {
    const rows = this.sql.exec<{ bucket: number; avg_sgv: number; min_date: number }>(
      `SELECT CAST(date_ms / 300000 AS INTEGER) AS bucket,
              AVG(sgv) AS avg_sgv,
              MIN(date_ms) AS min_date
       FROM entries
       WHERE is_valid = 1 AND type = 'sgv' AND sgv > 0 AND date_ms >= ? AND date_ms <= ?
       GROUP BY bucket
       ORDER BY bucket DESC
       LIMIT 30000`,
      fromMs,
      toMs,
    ).toArray();
    return rows.map((r) => ({
      _id: `b-${r.bucket}`,
      type: "sgv",
      sgv: r.avg_sgv,
      date: r.min_date,
      dateString: toIsoString(r.min_date),
    }));
  }

  count(filters: readonly QueryFilter[], maxScanRows = 5_000): number {
    const compiled = compileSqlFilters(filters, ENTRY_COLUMN_MAP);
    const where = ["is_valid = 1", ...compiled.whereClauses];
    const whereSql = `WHERE ${where.join(" AND ")}`;
    if (compiled.residualFilters.length === 0) {
      return this.sql.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM entries ${whereSql}`, ...compiled.params).one().c;
    }
    let total = 0;
    for (const row of this.sql.exec<EntryRow>(`SELECT * FROM entries ${whereSql} LIMIT ?`, ...compiled.params, maxScanRows)) {
      if (matchesResidualFilters(rowToDoc(row), compiled.residualFilters)) total++;
    }
    return total;
  }

  deleteById(id: string, nowMs = Date.now(), permanent = false): boolean {
    const rows = this.sql.exec<EntryRow>("SELECT * FROM entries WHERE id = ? LIMIT 1", id).toArray();
    const existing = rows[0];
    if (!existing) return false;
    if (permanent) {
      this.sql.exec("DELETE FROM entries WHERE id = ?", existing.id);
      return true;
    }
    if (existing.is_valid === 0) return false;
    const modifiedMs = this.clock.next(this.sql, nowMs, "entries");
    archiveRevision(this.sql, "entries", existing.id, existing.modified_ms, rowToDoc(existing));
    this.sql.exec("UPDATE entries SET is_valid = 0, modified_ms = ? WHERE id = ?", modifiedMs, existing.id);
    return true;
  }

  deleteByQuery(filters: readonly QueryFilter[], limit = 10_000, nowMs = Date.now()): string[] {
    const targets = this.list({ filters: [...filters], count: limit, skip: 0 });
    const deletedIds: string[] = [];
    for (const doc of targets) {
      if (this.deleteById(doc._id, nowMs)) deletedIds.push(doc._id);
    }
    return deletedIds;
  }

  latestNonSgv(type: "cal" | "mbg", count = 1): EntryDoc[] {
    // Hits the sparse partial index `entries_non_sgv_date_idx` -> 0..1 rowsRead even with 100k SGVs!
    const rows = this.sql.exec<EntryRow>(
      "SELECT * FROM entries WHERE type = ? AND type != 'sgv' AND is_valid = 1 ORDER BY date_ms DESC, id ASC LIMIT ?",
      type,
      count,
    ).toArray();
    return rows.map((r) => rowToDoc(r));
  }

  lastModifiedMs(): number | null {
    return this.sql.exec<{ m: number | null }>("SELECT MAX(modified_ms) AS m FROM entries").one().m;
  }
}
