import type { DeviceStatusDoc, ListQueryOptions, QueryFilter } from "../types";
import { normalizeId, parseTimestampMs, stableStringify, toIsoString } from "../utils/helpers";
import type { RawRecord, UpsertResult } from "./entries-repo";
import { type ColumnBindingSpec, compileSqlFilters, matchesResidualFilters } from "./query-compiler";
import { archiveRevision } from "./revisions";
import type { MonotonicClock } from "./schema";

interface DeviceStatusRow {
  [key: string]: SqlStorageValue;
  id: string;
  device: string | null;
  created_ms: number;
  created_at: string;
  uploader_battery: number | null;
  modified_ms: number;
  is_valid: number;
  payload_json: string;
}

const DS_COLUMN_MAP: Record<string, ColumnBindingSpec> = {
  _id: { column: "id", kind: "text" },
  identifier: { column: "id", kind: "text" },
  device: { column: "device", kind: "text" },
  created_at: { column: "created_ms", kind: "timestamp" },
  mills: { column: "created_ms", kind: "timestamp" },
  uploaderBattery: { column: "uploader_battery", kind: "number" },
  srvModified: { column: "modified_ms", kind: "timestamp" },
};

function rowToDoc(row: DeviceStatusRow, includeValidity = false): DeviceStatusDoc {
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  const doc: DeviceStatusDoc = {
    ...payload,
    _id: row.id,
    identifier: row.id,
    created_at: row.created_at,
    mills: row.created_ms,
    srvModified: row.modified_ms,
  };
  if (row.device !== null) doc.device = row.device;
  if (row.uploader_battery !== null) doc.uploaderBattery = row.uploader_battery;
  if (includeValidity) doc.isValid = row.is_valid === 1;
  return doc;
}

function normalizeBattery(rawVal: unknown): number | null {
  if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) return null;
  const n = Math.trunc(rawVal);
  // Ignore out-of-range sentinel readings such as iOS simulator UIDevice.batteryLevel = -1 (-100%)
  if (n < 0 || n > 100) return null;
  return n;
}

function extractBattery(raw: Record<string, unknown>): number | null {
  const direct = normalizeBattery(raw.uploaderBattery);
  if (direct !== null) return direct;
  const uploader = raw.uploader;
  if (uploader && typeof uploader === "object" && !Array.isArray(uploader)) {
    return normalizeBattery((uploader as Record<string, unknown>).battery);
  }
  return null;
}

function payloadIgnoringSrvCreated(json: string): string {
  if (!json.includes('"srvCreated"')) return json;
  try {
    const obj = JSON.parse(json) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(obj, "srvCreated")) return json;
    delete obj.srvCreated;
    return stableStringify(obj);
  } catch {
    return json;
  }
}

function payloadPreservingSrvCreated(existingJson: string, nextJson: string): string {
  if (!existingJson.includes('"srvCreated"') || !nextJson.includes('"srvCreated"')) return nextJson;
  try {
    const exObj = JSON.parse(existingJson) as Record<string, unknown>;
    if (typeof exObj.srvCreated !== "number" || !Number.isFinite(exObj.srvCreated) || exObj.srvCreated <= 0) {
      return nextJson;
    }
    const nextObj = JSON.parse(nextJson) as Record<string, unknown>;
    nextObj.srvCreated = exObj.srvCreated;
    return stableStringify(nextObj);
  } catch {
    return nextJson;
  }
}

export class DeviceStatusRepository {
  constructor(
    private readonly sql: SqlStorage,
    private readonly clock: MonotonicClock,
  ) {}

  upsertBatch(items: readonly Record<string, unknown>[], nowMs = Date.now()): DeviceStatusDoc[] {
    return items.map((item) => this.upsertOne(item, nowMs));
  }

  upsertOne(raw: Record<string, unknown>, nowMs = Date.now()): DeviceStatusDoc {
    return this.upsertOneWithMeta(raw, nowMs).doc;
  }

  upsertOneWithMeta(raw: Record<string, unknown>, nowMs = Date.now()): UpsertResult<DeviceStatusDoc> {
    const createdMs =
      parseTimestampMs(raw.mills) ??
      parseTimestampMs(raw.created_at) ??
      parseTimestampMs(raw.date) ??
      nowMs;
    const createdAt = typeof raw.created_at === "string" && raw.created_at.length > 0
      ? raw.created_at
      : toIsoString(createdMs);
    const device = typeof raw.device === "string" && raw.device.length > 0 ? raw.device : null;
    const battery = extractBattery(raw);
    const rawId = raw._id ?? raw.identifier;
    const explicitId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;

    const cleanPayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === "_id" || k === "identifier" || k === "srvModified" || k === "isValid" || v === undefined) continue;
      cleanPayload[k] = v;
    }
    cleanPayload.created_at = createdAt;
    cleanPayload.mills = createdMs;
    if (device !== null) cleanPayload.device = device;
    const payloadJson = stableStringify(cleanPayload);

    let existing: DeviceStatusRow | null = null;
    if (explicitId !== null) {
      existing = this.sql.exec<DeviceStatusRow>(
        "SELECT * FROM devicestatus WHERE id = ? LIMIT 1",
        explicitId,
      ).toArray()[0] ?? null;
    } else {
      const candidates = this.sql.exec<DeviceStatusRow>(
        "SELECT * FROM devicestatus WHERE created_ms = ? AND is_valid = 1 LIMIT 5",
        createdMs,
      ).toArray();
      existing =
        candidates.find(
          (c) =>
            c.payload_json === payloadJson ||
            payloadIgnoringSrvCreated(c.payload_json) === payloadIgnoringSrvCreated(payloadJson),
        ) ??
        candidates.find((c) => c.device === device) ??
        null;
    }

    if (
      existing !== null &&
      existing.is_valid === 1 &&
      (existing.payload_json === payloadJson ||
        payloadIgnoringSrvCreated(existing.payload_json) === payloadIgnoringSrvCreated(payloadJson))
    ) {
      return { doc: rowToDoc(existing), created: false, deduplicated: true, modifiedMs: existing.modified_ms };
    }

    const modifiedMs = this.clock.next(this.sql, nowMs, "devicestatus");

    if (existing !== null) {
      const nextPayloadJson = payloadPreservingSrvCreated(existing.payload_json, payloadJson);
      archiveRevision(this.sql, "devicestatus", existing.id, existing.modified_ms, rowToDoc(existing));
      this.sql.exec(
        `UPDATE devicestatus SET
          device = ?, created_ms = ?, created_at = ?, uploader_battery = ?,
          modified_ms = ?, is_valid = 1, payload_json = ?
         WHERE id = ?`,
        device, createdMs, createdAt, battery, modifiedMs, nextPayloadJson, existing.id,
      );
      return {
        doc: rowToDoc({
          id: existing.id,
          device,
          created_ms: createdMs,
          created_at: createdAt,
          uploader_battery: battery,
          modified_ms: modifiedMs,
          is_valid: 1,
          payload_json: nextPayloadJson,
        }),
        created: false,
        deduplicated: explicitId === null,
        modifiedMs,
      };
    }

    // Fresh insert -> exactly 3 rowsWritten (PK + created_idx + modified_idx)!
    const id = normalizeId(explicitId, createdMs);
    this.sql.exec(
      `INSERT INTO devicestatus (
        id, device, created_ms, created_at, uploader_battery, modified_ms, is_valid, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      id, device, createdMs, createdAt, battery, modifiedMs, payloadJson,
    );
    return {
      doc: rowToDoc({
        id,
        device,
        created_ms: createdMs,
        created_at: createdAt,
        uploader_battery: battery,
        modified_ms: modifiedMs,
        is_valid: 1,
        payload_json: payloadJson,
      }),
      created: true,
      deduplicated: false,
      modifiedMs,
    };
  }

  getRawById(id: string): RawRecord<DeviceStatusDoc> | null {
    const row = this.sql.exec<DeviceStatusRow>("SELECT * FROM devicestatus WHERE id = ? LIMIT 1", id).toArray()[0];
    if (!row) return null;
    return { doc: rowToDoc(row, true), isValid: row.is_valid === 1, modifiedMs: row.modified_ms };
  }

  patchById(id: string, patch: Record<string, unknown>, nowMs = Date.now()): UpsertResult<DeviceStatusDoc> | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...existing, ...patch, _id: id, identifier: id };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
    }
    return this.upsertOneWithMeta(merged, nowMs);
  }

  listHistory(sinceMs: number, limit = 100): DeviceStatusDoc[] {
    if (limit <= 0) return [];
    const rows = this.sql.exec<DeviceStatusRow>(
      "SELECT * FROM devicestatus WHERE modified_ms > ? ORDER BY modified_ms ASC, id ASC LIMIT ?",
      sinceMs,
      limit,
    ).toArray();
    return rows.map((r) => rowToDoc(r, true));
  }

  getById(id: string): DeviceStatusDoc | null {
    const row = this.sql.exec<DeviceStatusRow>(
      "SELECT * FROM devicestatus WHERE id = ? AND is_valid = 1 LIMIT 1",
      id,
    ).toArray()[0];
    return row ? rowToDoc(row) : null;
  }

  list(options: ListQueryOptions): DeviceStatusDoc[] {
    if (options.count <= 0) return [];
    const compiled = compileSqlFilters(options.filters, DS_COLUMN_MAP);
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
      return this.sql.exec<DeviceStatusRow>(
        `SELECT * FROM devicestatus ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        ...compiled.params,
        options.count,
        options.skip,
      ).toArray().map((r) => rowToDoc(r));
    }

    const maxScan = Math.max(options.count + options.skip, options.maxScanRows ?? 5_000);
    const out: DeviceStatusDoc[] = [];
    let skipped = 0;
    for (const row of this.sql.exec<DeviceStatusRow>(
      `SELECT * FROM devicestatus ${whereSql} ORDER BY ${orderBy} LIMIT ?`,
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

  deleteById(id: string, nowMs = Date.now(), permanent = false): boolean {
    const existing = this.sql.exec<DeviceStatusRow>(
      "SELECT * FROM devicestatus WHERE id = ? LIMIT 1",
      id,
    ).toArray()[0];
    if (!existing) return false;
    if (permanent) {
      this.sql.exec("DELETE FROM devicestatus WHERE id = ?", existing.id);
      return true;
    }
    if (existing.is_valid === 0) return false;
    const modifiedMs = this.clock.next(this.sql, nowMs, "devicestatus");
    archiveRevision(this.sql, "devicestatus", existing.id, existing.modified_ms, rowToDoc(existing));
    this.sql.exec("UPDATE devicestatus SET is_valid = 0, modified_ms = ? WHERE id = ?", modifiedMs, existing.id);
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

  lastModifiedMs(): number | null {
    return this.sql.exec<{ m: number | null }>("SELECT MAX(modified_ms) AS m FROM devicestatus").one().m;
  }

  sampleAvgPayloadBytes(sampleSize = 20): number {
    const row = this.sql.exec<{ avg_bytes: number | null }>(
      `SELECT AVG(LENGTH(payload_json)) AS avg_bytes FROM (
        SELECT payload_json FROM devicestatus ORDER BY created_ms DESC, id ASC LIMIT ?
      )`,
      Math.max(1, Math.min(100, sampleSize)),
    ).one();
    return row.avg_bytes ? Math.round(row.avg_bytes) : 0;
  }

  private findProtectedBoundary(keepMinimumRows: number): { created_ms: number; id: string } | null {
    const keep = Math.max(0, Math.trunc(keepMinimumRows));
    if (keep === 0) return null;
    const row = this.sql.exec<{ created_ms: number; id: string }>(
      "SELECT created_ms, id FROM devicestatus ORDER BY created_ms DESC, id ASC LIMIT 1 OFFSET ?",
      keep - 1,
    ).toArray()[0];
    return row ?? null;
  }

  countExpired(cutoffMs: number, keepMinimumRows = 20): number {
    if (keepMinimumRows > 0) {
      const boundary = this.findProtectedBoundary(keepMinimumRows);
      if (!boundary) return 0; // Total rows <= keepMinimumRows -> nothing eligible to prune
      if (cutoffMs <= boundary.created_ms) {
        return this.sql.exec<{ c: number }>(
          "SELECT COUNT(*) AS c FROM devicestatus WHERE created_ms < ?",
          cutoffMs,
        ).one().c;
      }
      return this.sql.exec<{ c: number }>(
        "SELECT COUNT(*) AS c FROM devicestatus WHERE created_ms < ? OR (created_ms = ? AND id > ?)",
        boundary.created_ms,
        boundary.created_ms,
        boundary.id,
      ).one().c;
    }
    return this.sql.exec<{ c: number }>(
      "SELECT COUNT(*) AS c FROM devicestatus WHERE created_ms < ?",
      cutoffMs,
    ).one().c;
  }

  /**
   * Physically deletes expired `devicestatus` rows older than `cutoffMs`,
   * strictly preserving at least `keepMinimumRows` newest rows and capping
   * deletions at `maxDelete` to protect Cloudflare's daily SQLite write budget.
   */
  pruneOlderThan(
    cutoffMs: number,
    keepMinimumRows = 20,
    maxDelete = 2000,
  ): { deletedCount: number; remainingExpired: number; approxPayloadBytes: number } {
    const cap = Math.max(1, Math.min(5000, Math.trunc(maxDelete)));
    let candidates: Array<{ id: string; bytes: number }> = [];

    if (keepMinimumRows > 0) {
      const boundary = this.findProtectedBoundary(keepMinimumRows);
      if (!boundary) {
        return { deletedCount: 0, remainingExpired: 0, approxPayloadBytes: 0 };
      }
      if (cutoffMs <= boundary.created_ms) {
        candidates = this.sql.exec<{ id: string; bytes: number }>(
          "SELECT id, LENGTH(payload_json) AS bytes FROM devicestatus WHERE created_ms < ? ORDER BY created_ms ASC, id ASC LIMIT ?",
          cutoffMs,
          cap,
        ).toArray();
      } else {
        candidates = this.sql.exec<{ id: string; bytes: number }>(
          "SELECT id, LENGTH(payload_json) AS bytes FROM devicestatus WHERE created_ms < ? OR (created_ms = ? AND id > ?) ORDER BY created_ms ASC, id ASC LIMIT ?",
          boundary.created_ms,
          boundary.created_ms,
          boundary.id,
          cap,
        ).toArray();
      }
    } else {
      candidates = this.sql.exec<{ id: string; bytes: number }>(
        "SELECT id, LENGTH(payload_json) AS bytes FROM devicestatus WHERE created_ms < ? ORDER BY created_ms ASC, id ASC LIMIT ?",
        cutoffMs,
        cap,
      ).toArray();
    }

    if (candidates.length === 0) {
      return { deletedCount: 0, remainingExpired: 0, approxPayloadBytes: 0 };
    }

    let approxPayloadBytes = 0;
    const chunkSize = 50;
    for (let i = 0; i < candidates.length; i += chunkSize) {
      const chunk = candidates.slice(i, i + chunkSize);
      const ids = chunk.map((c) => c.id);
      for (const c of chunk) approxPayloadBytes += c.bytes;
      const placeholders = ids.map(() => "?").join(",");
      this.sql.exec(`DELETE FROM devicestatus WHERE id IN (${placeholders})`, ...ids);
      this.sql.exec(
        `DELETE FROM revisions WHERE collection = 'devicestatus' AND doc_id IN (${placeholders})`,
        ...ids,
      );
    }

    const remainingExpired = candidates.length < cap ? 0 : this.countExpired(cutoffMs, keepMinimumRows);
    return {
      deletedCount: candidates.length,
      remainingExpired,
      approxPayloadBytes,
    };
  }
}
