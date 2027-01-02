import type { GenericDoc, ListQueryOptions, ProfileDoc, QueryFilter } from "../types";
import { normalizeId, parseTimestampMs, stableStringify, toIsoString } from "../utils/helpers";
import type { RawRecord, UpsertResult } from "./entries-repo";
import { type ColumnBindingSpec, compileSqlFilters, matchesResidualFilters } from "./query-compiler";
import { archiveRevision } from "./revisions";
import type { MonotonicClock } from "./schema";

interface ProfileRow {
  [key: string]: SqlStorageValue;
  id: string;
  start_ms: number;
  start_date: string;
  default_profile: string;
  modified_ms: number;
  is_valid: number;
  payload_json: string;
}

interface DocumentRow {
  [key: string]: SqlStorageValue;
  collection: string;
  id: string;
  sort_ms: number;
  modified_ms: number;
  is_valid: number;
  payload_json: string;
}

const DOC_COLUMN_MAP: Record<string, ColumnBindingSpec> = {
  _id: { column: "id", kind: "text" },
  identifier: { column: "id", kind: "text" },
  created_at: { column: "sort_ms", kind: "timestamp" },
  mills: { column: "sort_ms", kind: "timestamp" },
  srvModified: { column: "modified_ms", kind: "timestamp" },
};

function profileRowToDoc(row: ProfileRow, includeValidity = false): ProfileDoc {
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  const createdAt =
    typeof payload.created_at === "string" && payload.created_at.length > 0
      ? payload.created_at
      : row.start_date;
  const enteredBy = typeof payload.enteredBy === "string" ? payload.enteredBy : "";
  const doc: ProfileDoc = {
    ...payload,
    _id: row.id,
    identifier: row.id,
    defaultProfile: row.default_profile,
    startDate: row.start_date,
    created_at: createdAt,
    enteredBy,
    mills: row.start_ms,
    store: (payload.store && typeof payload.store === "object" ? payload.store : {}) as Record<string, unknown>,
    srvModified: row.modified_ms,
  };
  if (includeValidity) doc.isValid = row.is_valid === 1;
  return doc;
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

export class ProfilesRepository {
  private cache: ProfileDoc[] | null = null;

  constructor(
    private readonly sql: SqlStorage,
    private readonly clock: MonotonicClock,
  ) {}

  invalidateCache(): void {
    this.cache = null;
  }

  private ensureCache(): ProfileDoc[] {
    if (this.cache === null) {
      const rows = this.sql.exec<ProfileRow>(
        "SELECT * FROM profiles WHERE is_valid = 1 ORDER BY start_ms DESC, id ASC",
      ).toArray();
      this.cache = rows.map((r) => profileRowToDoc(r));
    }
    return this.cache;
  }

  list(count = 100, skip = 0): ProfileDoc[] {
    return this.ensureCache().slice(skip, skip + count);
  }

  listFiltered(options: ListQueryOptions): ProfileDoc[] {
    if (options.count <= 0) return [];
    const all = options.includeInvalid
      ? this.sql.exec<ProfileRow>("SELECT * FROM profiles ORDER BY start_ms DESC, id ASC").toArray().map((r) => profileRowToDoc(r, true))
      : this.ensureCache();
    let filtered = options.filters.length === 0 ? [...all] : all.filter((d) => matchesResidualFilters(d, options.filters));
    if (options.sortField === "srvModified") {
      const mul = options.sortDir === "asc" ? 1 : -1;
      filtered.sort((a, b) => mul * ((a.srvModified ?? 0) - (b.srvModified ?? 0)) || a._id.localeCompare(b._id));
    } else if (options.sortDir === "asc") {
      filtered.sort((a, b) => a.mills - b.mills || a._id.localeCompare(b._id));
    }
    return filtered.slice(options.skip, options.skip + options.count);
  }

  getRawById(id: string): RawRecord<ProfileDoc> | null {
    const row = this.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE id = ? LIMIT 1", id).toArray()[0];
    if (!row) return null;
    return { doc: profileRowToDoc(row, true), isValid: row.is_valid === 1, modifiedMs: row.modified_ms };
  }

  listHistory(sinceMs: number, limit = 100): ProfileDoc[] {
    if (limit <= 0) return [];
    return this.sql.exec<ProfileRow>(
      "SELECT * FROM profiles WHERE modified_ms > ? ORDER BY modified_ms ASC, id ASC LIMIT ?",
      sinceMs,
      limit,
    ).toArray().map((r) => profileRowToDoc(r, true));
  }

  current(): ProfileDoc | null {
    return this.ensureCache()[0] ?? null;
  }

  getById(id: string): ProfileDoc | null {
    return this.ensureCache().find((p) => p._id === id) ?? null;
  }

  upsertBatch(items: readonly Record<string, unknown>[], nowMs = Date.now()): ProfileDoc[] {
    return items.map((item) => this.upsertOne(item, nowMs));
  }

  upsertOne(raw: Record<string, unknown>, nowMs = Date.now()): ProfileDoc {
    return this.upsertOneWithMeta(raw, nowMs).doc;
  }

  upsertOneWithMeta(raw: Record<string, unknown>, nowMs = Date.now()): UpsertResult<ProfileDoc> {
    const startMs =
      parseTimestampMs(raw.mills) ??
      parseTimestampMs(raw.startDate) ??
      parseTimestampMs(raw.created_at) ??
      nowMs;
    const startDate = typeof raw.startDate === "string" && raw.startDate.length > 0
      ? raw.startDate
      : toIsoString(startMs);
    const defaultProfile = typeof raw.defaultProfile === "string" && raw.defaultProfile.length > 0
      ? raw.defaultProfile
      : "Default";
    const rawId = raw._id ?? raw.identifier;
    const explicitId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;

    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === "_id" || k === "identifier" || k === "srvModified" || k === "isValid" || v === undefined) continue;
      clean[k] = v;
    }
    clean.defaultProfile = defaultProfile;
    clean.startDate = startDate;
    clean.mills = startMs;
    if (!clean.store || typeof clean.store !== "object") clean.store = {};
    const payloadJson = stableStringify(clean);

    let existing: ProfileRow | null = null;
    if (explicitId !== null) {
      existing = this.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE id = ? LIMIT 1", explicitId).toArray()[0] ?? null;
    } else {
      const candidates = this.sql.exec<ProfileRow>(
        "SELECT * FROM profiles WHERE start_ms = ? AND is_valid = 1 LIMIT 5",
        startMs,
      ).toArray();
      existing =
        candidates.find(
          (c) =>
            c.payload_json === payloadJson ||
            payloadIgnoringSrvCreated(c.payload_json) === payloadIgnoringSrvCreated(payloadJson),
        ) ?? null;
    }

    if (
      existing !== null &&
      existing.is_valid === 1 &&
      (existing.payload_json === payloadJson ||
        payloadIgnoringSrvCreated(existing.payload_json) === payloadIgnoringSrvCreated(payloadJson))
    ) {
      return { doc: profileRowToDoc(existing), created: false, deduplicated: true, modifiedMs: existing.modified_ms };
    }

    const modifiedMs = this.clock.next(this.sql, nowMs, "profiles");
    if (existing !== null) {
      const nextPayloadJson = payloadPreservingSrvCreated(existing.payload_json, payloadJson);
      archiveRevision(this.sql, "profile", existing.id, existing.modified_ms, profileRowToDoc(existing));
      this.sql.exec(
        `UPDATE profiles SET start_ms = ?, start_date = ?, default_profile = ?, modified_ms = ?, is_valid = 1, payload_json = ? WHERE id = ?`,
        startMs, startDate, defaultProfile, modifiedMs, nextPayloadJson, existing.id,
      );
      this.invalidateCache();
      return {
        doc: profileRowToDoc({
          id: existing.id, start_ms: startMs, start_date: startDate,
          default_profile: defaultProfile, modified_ms: modifiedMs, is_valid: 1, payload_json: nextPayloadJson,
        }),
        created: false,
        deduplicated: explicitId === null,
        modifiedMs,
      };
    }

    const id = normalizeId(explicitId, startMs);
    this.sql.exec(
      `INSERT INTO profiles (id, start_ms, start_date, default_profile, modified_ms, is_valid, payload_json)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      id, startMs, startDate, defaultProfile, modifiedMs, payloadJson,
    );
    this.invalidateCache();
    return {
      doc: profileRowToDoc({
        id, start_ms: startMs, start_date: startDate,
        default_profile: defaultProfile, modified_ms: modifiedMs, is_valid: 1, payload_json: payloadJson,
      }),
      created: true,
      deduplicated: false,
      modifiedMs,
    };
  }

  patchById(id: string, patch: Record<string, unknown>, nowMs = Date.now()): UpsertResult<ProfileDoc> | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...existing, ...patch, _id: id, identifier: id };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
    }
    return this.upsertOneWithMeta(merged, nowMs);
  }

  deleteById(id: string, nowMs = Date.now(), permanent = false): boolean {
    const existing = this.sql.exec<ProfileRow>(
      "SELECT * FROM profiles WHERE id = ? LIMIT 1",
      id,
    ).toArray()[0];
    if (!existing) return false;
    if (permanent) {
      this.sql.exec("DELETE FROM profiles WHERE id = ?", existing.id);
      this.invalidateCache();
      return true;
    }
    if (existing.is_valid === 0) return false;
    const modifiedMs = this.clock.next(this.sql, nowMs, "profiles");
    archiveRevision(this.sql, "profile", existing.id, existing.modified_ms, profileRowToDoc(existing));
    this.sql.exec("UPDATE profiles SET is_valid = 0, modified_ms = ? WHERE id = ?", modifiedMs, existing.id);
    this.invalidateCache();
    return true;
  }

  lastModifiedMs(): number | null {
    return this.sql.exec<{ m: number | null }>("SELECT MAX(modified_ms) AS m FROM profiles").one().m;
  }
}

export class GenericDocumentsRepository {
  constructor(
    private readonly sql: SqlStorage,
    private readonly clock: MonotonicClock,
    private readonly collection: "food" | "activity" | "settings",
  ) {}

  private rowToDoc(row: DocumentRow, includeValidity = false): GenericDoc {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const doc: GenericDoc = {
      ...payload,
      _id: row.id,
      identifier: row.id,
      mills: row.sort_ms,
      srvModified: row.modified_ms,
    };
    if (includeValidity) doc.isValid = row.is_valid === 1;
    return doc;
  }

  upsertBatch(items: readonly Record<string, unknown>[], nowMs = Date.now()): GenericDoc[] {
    return items.map((item) => this.upsertOne(item, nowMs));
  }

  upsertOne(raw: Record<string, unknown>, nowMs = Date.now()): GenericDoc {
    return this.upsertOneWithMeta(raw, nowMs).doc;
  }

  upsertOneWithMeta(raw: Record<string, unknown>, nowMs = Date.now()): UpsertResult<GenericDoc> {
    const sortMs =
      parseTimestampMs(raw.mills) ??
      parseTimestampMs(raw.created_at) ??
      parseTimestampMs(raw.date) ??
      nowMs;
    const rawId = raw._id ?? raw.identifier;
    const explicitId = typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : null;

    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === "_id" || k === "identifier" || k === "srvModified" || k === "isValid" || v === undefined) continue;
      clean[k] = v;
    }
    if (!clean.created_at) clean.created_at = toIsoString(sortMs);
    clean.mills = sortMs;
    const payloadJson = stableStringify(clean);

    let existing: DocumentRow | null = null;
    if (explicitId !== null) {
      existing = this.sql.exec<DocumentRow>(
        "SELECT * FROM documents WHERE collection = ? AND id = ? LIMIT 1",
        this.collection,
        explicitId,
      ).toArray()[0] ?? null;
    } else {
      const candidates = this.sql.exec<DocumentRow>(
        "SELECT * FROM documents WHERE collection = ? AND sort_ms = ? AND is_valid = 1 LIMIT 5",
        this.collection,
        sortMs,
      ).toArray();
      existing =
        candidates.find(
          (c) =>
            c.payload_json === payloadJson ||
            payloadIgnoringSrvCreated(c.payload_json) === payloadIgnoringSrvCreated(payloadJson),
        ) ?? null;
    }

    if (
      existing !== null &&
      existing.is_valid === 1 &&
      (existing.payload_json === payloadJson ||
        payloadIgnoringSrvCreated(existing.payload_json) === payloadIgnoringSrvCreated(payloadJson))
    ) {
      return { doc: this.rowToDoc(existing), created: false, deduplicated: true, modifiedMs: existing.modified_ms };
    }

    const modifiedMs = this.clock.next(this.sql, nowMs, "documents");
    if (existing !== null) {
      const nextPayloadJson = payloadPreservingSrvCreated(existing.payload_json, payloadJson);
      archiveRevision(this.sql, this.collection, existing.id, existing.modified_ms, this.rowToDoc(existing));
      this.sql.exec(
        "UPDATE documents SET sort_ms = ?, modified_ms = ?, is_valid = 1, payload_json = ? WHERE collection = ? AND id = ?",
        sortMs, modifiedMs, nextPayloadJson, this.collection, existing.id,
      );
      return {
        doc: this.rowToDoc({
          collection: this.collection, id: existing.id, sort_ms: sortMs,
          modified_ms: modifiedMs, is_valid: 1, payload_json: nextPayloadJson,
        }),
        created: false,
        deduplicated: explicitId === null,
        modifiedMs,
      };
    }

    const id = normalizeId(explicitId, sortMs);
    this.sql.exec(
      "INSERT INTO documents (collection, id, sort_ms, modified_ms, is_valid, payload_json) VALUES (?, ?, ?, ?, 1, ?)",
      this.collection, id, sortMs, modifiedMs, payloadJson,
    );
    return {
      doc: this.rowToDoc({
        collection: this.collection, id, sort_ms: sortMs,
        modified_ms: modifiedMs, is_valid: 1, payload_json: payloadJson,
      }),
      created: true,
      deduplicated: false,
      modifiedMs,
    };
  }

  getRawById(id: string): RawRecord<GenericDoc> | null {
    const row = this.sql.exec<DocumentRow>(
      "SELECT * FROM documents WHERE collection = ? AND id = ? LIMIT 1",
      this.collection,
      id,
    ).toArray()[0];
    if (!row) return null;
    return { doc: this.rowToDoc(row, true), isValid: row.is_valid === 1, modifiedMs: row.modified_ms };
  }

  patchById(id: string, patch: Record<string, unknown>, nowMs = Date.now()): UpsertResult<GenericDoc> | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const merged: Record<string, unknown> = { ...existing, ...patch, _id: id, identifier: id };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete merged[k];
    }
    return this.upsertOneWithMeta(merged, nowMs);
  }

  listHistory(sinceMs: number, limit = 100): GenericDoc[] {
    if (limit <= 0) return [];
    return this.sql.exec<DocumentRow>(
      "SELECT * FROM documents WHERE collection = ? AND modified_ms > ? ORDER BY modified_ms ASC, id ASC LIMIT ?",
      this.collection,
      sinceMs,
      limit,
    ).toArray().map((r) => this.rowToDoc(r, true));
  }

  getById(id: string): GenericDoc | null {
    const row = this.sql.exec<DocumentRow>(
      "SELECT * FROM documents WHERE collection = ? AND id = ? AND is_valid = 1 LIMIT 1",
      this.collection,
      id,
    ).toArray()[0];
    return row ? this.rowToDoc(row) : null;
  }

  list(options: ListQueryOptions): GenericDoc[] {
    if (options.count <= 0) return [];
    const compiled = compileSqlFilters(options.filters, DOC_COLUMN_MAP);
    const where = ["collection = ?"];
    const params: SqlStorageValue[] = [this.collection];
    if (!options.includeInvalid) where.push("is_valid = 1");
    where.push(...compiled.whereClauses);
    params.push(...compiled.params);

    const sortDir = options.sortDir === "asc" ? "ASC" : "DESC";
    const orderBy =
      options.sortField === "srvModified"
        ? `modified_ms ${sortDir}, id ASC`
        : `sort_ms ${sortDir}, id ASC`;
    const whereSql = `WHERE ${where.join(" AND ")}`;

    if (compiled.residualFilters.length === 0) {
      return this.sql.exec<DocumentRow>(
        `SELECT * FROM documents ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        ...params,
        options.count,
        options.skip,
      ).toArray().map((r) => this.rowToDoc(r));
    }

    const maxScan = Math.max(options.count + options.skip, options.maxScanRows ?? 5_000);
    const out: GenericDoc[] = [];
    let skipped = 0;
    for (const row of this.sql.exec<DocumentRow>(`SELECT * FROM documents ${whereSql} ORDER BY ${orderBy} LIMIT ?`, ...params, maxScan)) {
      const doc = this.rowToDoc(row);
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
    const existing = this.sql.exec<DocumentRow>(
      "SELECT * FROM documents WHERE collection = ? AND id = ? LIMIT 1",
      this.collection,
      id,
    ).toArray()[0];
    if (!existing) return false;
    if (permanent) {
      this.sql.exec("DELETE FROM documents WHERE collection = ? AND id = ?", this.collection, existing.id);
      return true;
    }
    if (existing.is_valid === 0) return false;
    const modifiedMs = this.clock.next(this.sql, nowMs, "documents");
    archiveRevision(this.sql, this.collection, existing.id, existing.modified_ms, this.rowToDoc(existing));
    this.sql.exec(
      "UPDATE documents SET is_valid = 0, modified_ms = ? WHERE collection = ? AND id = ?",
      modifiedMs, this.collection, existing.id,
    );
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
    return this.sql.exec<{ m: number | null }>(
      "SELECT MAX(modified_ms) AS m FROM documents WHERE collection = ?",
      this.collection,
    ).one().m;
  }
}
