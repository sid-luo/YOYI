import type { ListQueryOptions, QueryFilter, TreatmentDoc } from "../types";
import { normalizeId, parseTimestampMs, stableStringify, toIsoString } from "../utils/helpers";
import type { RawRecord, UpsertResult } from "./entries-repo";
import { type ColumnBindingSpec, compileSqlFilters, matchesResidualFilters } from "./query-compiler";
import { archiveRevision } from "./revisions";
import type { MonotonicClock } from "./schema";

interface TreatmentRow {
  [key: string]: SqlStorageValue;
  id: string;
  event_type: string;
  created_ms: number;
  created_at: string;
  entered_by: string | null;
  insulin: number | null;
  carbs: number | null;
  duration: number | null;
  rate: number | null;
  absolute: number | null;
  percent: number | null;
  notes: string | null;
  profile: string | null;
  utc_offset: number | null;
  modified_ms: number;
  is_valid: number;
  extra_json: string | null;
}

const KNOWN_TREATMENT_KEYS = new Set([
  "_id", "identifier", "eventType", "created_at", "mills",
  "enteredBy", "insulin", "carbs", "duration", "rate", "absolute", "percent",
  "notes", "profile", "utcOffset", "srvModified", "isValid",
]);

const TREATMENT_COLUMN_MAP: Record<string, ColumnBindingSpec> = {
  _id: { column: "id", kind: "text" },
  identifier: { column: "id", kind: "text" },
  eventType: { column: "event_type", kind: "text" },
  created_at: { column: "created_ms", kind: "timestamp" },
  mills: { column: "created_ms", kind: "timestamp" },
  timestamp: { column: "created_ms", kind: "timestamp" },
  enteredBy: { column: "entered_by", kind: "text" },
  insulin: { column: "insulin", kind: "number" },
  carbs: { column: "carbs", kind: "number" },
  duration: { column: "duration", kind: "number" },
  rate: { column: "rate", kind: "number" },
  profile: { column: "profile", kind: "text" },
  srvModified: { column: "modified_ms", kind: "timestamp" },
};

function rowToDoc(row: TreatmentRow, includeValidity = false): TreatmentDoc {
  const extra: Record<string, unknown> = row.extra_json ? JSON.parse(row.extra_json) as Record<string, unknown> : {};
  const doc: TreatmentDoc = {
    ...extra,
    _id: row.id,
    identifier: row.id,
    eventType: row.event_type,
    created_at: row.created_at,
    mills: row.created_ms,
  };
  if (row.entered_by !== null) doc.enteredBy = row.entered_by;
  if (row.insulin !== null) doc.insulin = row.insulin;
  if (row.carbs !== null) doc.carbs = row.carbs;
  if (row.duration !== null) doc.duration = row.duration;
  if (row.rate !== null) doc.rate = row.rate;
  if (row.absolute !== null) doc.absolute = row.absolute;
  if (row.percent !== null) doc.percent = row.percent;
  if (row.notes !== null) doc.notes = row.notes;
  if (row.profile !== null) doc.profile = row.profile;
  if (row.utc_offset !== null) doc.utcOffset = row.utc_offset;
  doc.srvModified = row.modified_ms;
  if (includeValidity) doc.isValid = row.is_valid === 1;
  return doc;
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
  return typeof v === "string" && v.length > 0 ? v : null;
}

interface NormalizedTreatmentInput {
  explicitId: string | null;
  eventType: string;
  createdMs: number;
  createdAt: string;
  enteredBy: string | null;
  insulin: number | null;
  carbs: number | null;
  duration: number | null;
  rate: number | null;
  absolute: number | null;
  percent: number | null;
  notes: string | null;
  profile: string | null;
  utcOffset: number | null;
  extraJson: string | null;
}

function normalizeTreatmentInput(raw: Record<string, unknown>, nowMs: number): NormalizedTreatmentInput {
  const createdMs =
    parseTimestampMs(raw.mills) ??
    parseTimestampMs(raw.created_at) ??
    parseTimestampMs(raw.timestamp) ??
    parseTimestampMs(raw.date) ??
    nowMs;
  const createdAt = optString(raw.created_at) ?? toIsoString(createdMs);
  const eventType = optString(raw.eventType) ?? "<none>";

  const extra: Record<string, unknown> = {};
  let hasExtra = false;
  for (const [k, v] of Object.entries(raw)) {
    if (KNOWN_TREATMENT_KEYS.has(k) || v === undefined) continue;
    extra[k] = v;
    hasExtra = true;
  }
  const rawId = raw._id ?? raw.identifier;
  const explicitId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;

  return {
    explicitId,
    eventType,
    createdMs,
    createdAt,
    enteredBy: optString(raw.enteredBy),
    insulin: optNumber(raw.insulin),
    carbs: optNumber(raw.carbs),
    duration: optNumber(raw.duration),
    rate: optNumber(raw.rate),
    absolute: optNumber(raw.absolute),
    percent: optNumber(raw.percent),
    notes: optString(raw.notes),
    profile: optString(raw.profile),
    utcOffset: optInt(raw.utcOffset),
    extraJson: hasExtra ? stableStringify(extra) : null,
  };
}

function extraJsonIgnoringSrvCreated(json: string | null): string | null {
  if (!json || !json.includes('"srvCreated"')) return json;
  try {
    const obj = JSON.parse(json) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(obj, "srvCreated")) return json;
    delete obj.srvCreated;
    return Object.keys(obj).length > 0 ? stableStringify(obj) : null;
  } catch {
    return json;
  }
}

function preserveExistingSrvCreated(existingJson: string | null, inputJson: string | null): string | null {
  if (!existingJson || !existingJson.includes('"srvCreated"') || !inputJson || !inputJson.includes('"srvCreated"')) {
    return inputJson;
  }
  try {
    const exObj = JSON.parse(existingJson) as Record<string, unknown>;
    if (typeof exObj.srvCreated !== "number" || !Number.isFinite(exObj.srvCreated) || exObj.srvCreated <= 0) {
      return inputJson;
    }
    const inObj = JSON.parse(inputJson) as Record<string, unknown>;
    inObj.srvCreated = exObj.srvCreated;
    return stableStringify(inObj);
  } catch {
    return inputJson;
  }
}

function treatmentEquals(row: TreatmentRow, input: NormalizedTreatmentInput): boolean {
  return (
    row.is_valid === 1 &&
    row.event_type === input.eventType &&
    row.created_ms === input.createdMs &&
    row.created_at === input.createdAt &&
    row.entered_by === input.enteredBy &&
    row.insulin === input.insulin &&
    row.carbs === input.carbs &&
    row.duration === input.duration &&
    row.rate === input.rate &&
    row.absolute === input.absolute &&
    row.percent === input.percent &&
    row.notes === input.notes &&
    row.profile === input.profile &&
    row.utc_offset === input.utcOffset &&
    (row.extra_json === input.extraJson ||
      extraJsonIgnoringSrvCreated(row.extra_json) === extraJsonIgnoringSrvCreated(input.extraJson))
  );
}

export class TreatmentsRepository {
  constructor(
    private readonly sql: SqlStorage,
    private readonly clock: MonotonicClock,
  ) {}

  upsertBatch(items: readonly Record<string, unknown>[], nowMs = Date.now()): TreatmentDoc[] {
    return items.map((item) => this.upsertOne(item, nowMs));
  }

  upsertOne(raw: Record<string, unknown>, nowMs = Date.now()): TreatmentDoc {
    return this.upsertOneWithMeta(raw, nowMs).doc;
  }

  upsertOneWithMeta(raw: Record<string, unknown>, nowMs = Date.now()): UpsertResult<TreatmentDoc> {
    const input = normalizeTreatmentInput(raw, nowMs);

    let existing: TreatmentRow | null = null;
    if (input.explicitId !== null) {
      existing = this.sql.exec<TreatmentRow>(
        "SELECT * FROM treatments WHERE id = ? LIMIT 1",
        input.explicitId,
      ).toArray()[0] ?? null;
    } else {
      const candidates = this.sql.exec<TreatmentRow>(
        "SELECT * FROM treatments WHERE event_type = ? AND created_ms = ? AND is_valid = 1 LIMIT 5",
        input.eventType,
        input.createdMs,
      ).toArray();
      existing = candidates.find((c) => treatmentEquals(c, input)) ?? candidates[0] ?? null;

      // Safety dedup for Loop (`syncIdentifier`) and Trio (`id`) retries even if timestamp shifted slightly:
      // prevents double-logged insulin boluses or carbs on mobile network retries!
      if (existing === null) {
        const clientKey =
          typeof raw.syncIdentifier === "string" && raw.syncIdentifier.trim().length > 0
            ? { field: "syncIdentifier", value: raw.syncIdentifier.trim() }
            : typeof raw.id === "string" && raw.id.trim().length > 0
              ? { field: "id", value: raw.id.trim() }
              : null;
        if (clientKey) {
          const nearby = this.sql.exec<TreatmentRow>(
            `SELECT * FROM treatments
             WHERE is_valid = 1 AND created_ms >= ? AND created_ms <= ? AND extra_json IS NOT NULL
             ORDER BY created_ms DESC LIMIT 200`,
            input.createdMs - 24 * 3600_000,
            input.createdMs + 24 * 3600_000,
          ).toArray();
          for (const row of nearby) {
            if (!row.extra_json || !row.extra_json.includes(clientKey.value)) continue;
            try {
              const ex = JSON.parse(row.extra_json) as Record<string, unknown>;
              if (ex[clientKey.field] === clientKey.value) {
                existing = row;
                break;
              }
            } catch {
              // Ignore malformed extra_json
            }
          }
        }
      }
    }

    if (existing !== null && treatmentEquals(existing, input)) {
      return { doc: rowToDoc(existing), created: false, deduplicated: true, modifiedMs: existing.modified_ms };
    }

    const modifiedMs = this.clock.next(this.sql, nowMs, "treatments");

    if (existing !== null) {
      const nextExtraJson = preserveExistingSrvCreated(existing.extra_json, input.extraJson);
      archiveRevision(this.sql, "treatments", existing.id, existing.modified_ms, rowToDoc(existing));
      this.sql.exec(
        `UPDATE treatments SET
          event_type = ?, created_ms = ?, created_at = ?, entered_by = ?,
          insulin = ?, carbs = ?, duration = ?, rate = ?, absolute = ?, percent = ?,
          notes = ?, profile = ?, utc_offset = ?, modified_ms = ?, is_valid = 1, extra_json = ?
         WHERE id = ?`,
        input.eventType, input.createdMs, input.createdAt, input.enteredBy,
        input.insulin, input.carbs, input.duration, input.rate, input.absolute, input.percent,
        input.notes, input.profile, input.utcOffset, modifiedMs, nextExtraJson,
        existing.id,
      );
      return {
        doc: rowToDoc({
          ...existing,
          event_type: input.eventType,
          created_ms: input.createdMs,
          created_at: input.createdAt,
          entered_by: input.enteredBy,
          insulin: input.insulin,
          carbs: input.carbs,
          duration: input.duration,
          rate: input.rate,
          absolute: input.absolute,
          percent: input.percent,
          notes: input.notes,
          profile: input.profile,
          utc_offset: input.utcOffset,
          modified_ms: modifiedMs,
          is_valid: 1,
          extra_json: nextExtraJson,
        }),
        created: false,
        deduplicated: input.explicitId === null,
        modifiedMs,
      };
    }

    // Fresh insert -> exactly 4 rowsWritten (PK + created_idx + event_idx + modified_idx)!
    const id = normalizeId(input.explicitId, input.createdMs);
    this.sql.exec(
      `INSERT INTO treatments (
        id, event_type, created_ms, created_at, entered_by, insulin, carbs,
        duration, rate, absolute, percent, notes, profile, utc_offset,
        modified_ms, is_valid, extra_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      id, input.eventType, input.createdMs, input.createdAt, input.enteredBy, input.insulin, input.carbs,
      input.duration, input.rate, input.absolute, input.percent, input.notes, input.profile, input.utcOffset,
      modifiedMs, input.extraJson,
    );
    return {
      doc: rowToDoc({
        id,
        event_type: input.eventType,
        created_ms: input.createdMs,
        created_at: input.createdAt,
        entered_by: input.enteredBy,
        insulin: input.insulin,
        carbs: input.carbs,
        duration: input.duration,
        rate: input.rate,
        absolute: input.absolute,
        percent: input.percent,
        notes: input.notes,
        profile: input.profile,
        utc_offset: input.utcOffset,
        modified_ms: modifiedMs,
        is_valid: 1,
        extra_json: input.extraJson,
      }),
      created: true,
      deduplicated: false,
      modifiedMs,
    };
  }

  getRawById(id: string): RawRecord<TreatmentDoc> | null {
    const row = this.sql.exec<TreatmentRow>("SELECT * FROM treatments WHERE id = ? LIMIT 1", id).toArray()[0];
    if (!row) return null;
    return { doc: rowToDoc(row, true), isValid: row.is_valid === 1, modifiedMs: row.modified_ms };
  }

  patchById(id: string, patch: Record<string, unknown>, nowMs = Date.now()): UpsertResult<TreatmentDoc> | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...existing, ...patch, _id: id, identifier: id };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
    }
    return this.upsertOneWithMeta(merged, nowMs);
  }

  listHistory(sinceMs: number, limit = 100): TreatmentDoc[] {
    if (limit <= 0) return [];
    const rows = this.sql.exec<TreatmentRow>(
      "SELECT * FROM treatments WHERE modified_ms > ? ORDER BY modified_ms ASC, id ASC LIMIT ?",
      sinceMs,
      limit,
    ).toArray();
    return rows.map((r) => rowToDoc(r, true));
  }

  getById(id: string): TreatmentDoc | null {
    const row = this.sql.exec<TreatmentRow>(
      "SELECT * FROM treatments WHERE id = ? AND is_valid = 1 LIMIT 1",
      id,
    ).toArray()[0];
    return row ? rowToDoc(row) : null;
  }

  list(options: ListQueryOptions): TreatmentDoc[] {
    if (options.count <= 0) return [];
    const compiled = compileSqlFilters(options.filters, TREATMENT_COLUMN_MAP);
    const where: string[] = [];
    if (!options.includeInvalid) where.push("is_valid = 1");
    where.push(...compiled.whereClauses);

    const sortDir = options.sortDir === "asc" ? "ASC" : "DESC";
    const orderBy =
      options.sortField === "srvModified"
        ? `modified_ms ${sortDir}, id ASC`
        : `created_ms ${sortDir}, id ASC`;
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    if (compiled.residualFilters.length === 0) {
      return this.sql.exec<TreatmentRow>(
        `SELECT * FROM treatments ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        ...compiled.params,
        options.count,
        options.skip,
      ).toArray().map((r) => rowToDoc(r));
    }

    const maxScan = Math.max(options.count + options.skip, options.maxScanRows ?? 5_000);
    const out: TreatmentDoc[] = [];
    let skipped = 0;
    for (const row of this.sql.exec<TreatmentRow>(
      `SELECT * FROM treatments ${whereSql} ORDER BY ${orderBy} LIMIT ?`,
      ...compiled.params,
      maxScan,
    )) {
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

  count(filters: readonly QueryFilter[], maxScanRows = 5_000): number {
    const compiled = compileSqlFilters(filters, TREATMENT_COLUMN_MAP);
    const where = ["is_valid = 1", ...compiled.whereClauses];
    const whereSql = `WHERE ${where.join(" AND ")}`;
    if (compiled.residualFilters.length === 0) {
      return this.sql.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM treatments ${whereSql}`, ...compiled.params).one().c;
    }
    let total = 0;
    for (const row of this.sql.exec<TreatmentRow>(`SELECT * FROM treatments ${whereSql} LIMIT ?`, ...compiled.params, maxScanRows)) {
      if (matchesResidualFilters(rowToDoc(row), compiled.residualFilters)) total++;
    }
    return total;
  }

  deleteById(id: string, nowMs = Date.now(), permanent = false): boolean {
    const existing = this.sql.exec<TreatmentRow>(
      "SELECT * FROM treatments WHERE id = ? LIMIT 1",
      id,
    ).toArray()[0];
    if (!existing) return false;
    if (permanent) {
      this.sql.exec("DELETE FROM treatments WHERE id = ?", existing.id);
      return true;
    }
    if (existing.is_valid === 0) return false;
    const modifiedMs = this.clock.next(this.sql, nowMs, "treatments");
    archiveRevision(this.sql, "treatments", existing.id, existing.modified_ms, rowToDoc(existing));
    this.sql.exec("UPDATE treatments SET is_valid = 0, modified_ms = ? WHERE id = ?", modifiedMs, existing.id);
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

  latestByEventType(eventType: string): TreatmentDoc | null {
    const row = this.sql.exec<TreatmentRow>(
      "SELECT * FROM treatments WHERE event_type = ? AND is_valid = 1 ORDER BY created_ms DESC, id ASC LIMIT 1",
      eventType,
    ).toArray()[0];
    return row ? rowToDoc(row) : null;
  }

  lastModifiedMs(): number | null {
    return this.sql.exec<{ m: number | null }>("SELECT MAX(modified_ms) AS m FROM treatments").one().m;
  }
}
