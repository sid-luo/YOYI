/**
 * Safe, zero-dependency Nightscout query parser & SQL predicate compiler.
 *
 * Parses Nightscout API v1 query syntax:
 *   - find[date][$gte]=1700000000000
 *   - find[dateString][$gte]=2026-01-01T00:00:00Z
 *   - find[type]=sgv
 *   - find[eventType][$in][0]=Meal+Bolus&find[eventType][$in][1]=Carb+Correction
 *   - find[notes][$re]=coffee
 *   - count=100, skip=0
 *
 * Translates indexed column filters into parameterized SQLite predicates
 * and keeps arbitrary/nested field filters as fast JS post-predicates.
 */

import type { ListQueryOptions, QueryFilter } from "../types";
import { parseTimestampMs } from "../utils/helpers";

const OP_MAP: Record<string, QueryFilter["op"]> = {
  $eq: "eq",
  $ne: "ne",
  $gt: "gt",
  $gte: "gte",
  $lt: "lt",
  $lte: "lte",
  $in: "in",
  $nin: "nin",
  $re: "re",
  $regex: "re",
  $exists: "exists",
};

function normalizeV1FieldValue(field: string, raw: string): unknown {
  // Swift URLComponents clients (e.g., Trio `find[eventType]=Temporary+Target`) encode literal `+`
  // expecting Express/qs-style space decoding on eventType filters.
  const cleaned = field === "eventType" && raw.includes("+") ? raw.replace(/\+/g, " ") : raw;
  return coerceQueryScalar(cleaned);
}

function parseSingleFindSegments(
  segments: readonly string[],
  value: string,
  inBuckets: Map<string, { field: string; op: "in" | "nin"; values: unknown[] }>,
): QueryFilter | null {
  if (segments.length === 0) return null;
  if (segments.length === 1) {
    const field = segments[0]!;
    return { field, op: "eq", value: normalizeV1FieldValue(field, value) };
  }

  const last = segments[segments.length - 1]!;
  const secondLast = segments[segments.length - 2]!;

  // Handle find[eventType][$in][0]=... or find[date][$in][]=...
  if ((secondLast === "$in" || secondLast === "$nin") && (last === "" || /^\d+$/.test(last))) {
    const field = segments.slice(0, -2).join(".");
    const op = secondLast === "$in" ? "in" : "nin";
    const bucketKey = `${field}\0${op}`;
    let bucket = inBuckets.get(bucketKey);
    if (!bucket) {
      bucket = { field, op, values: [] };
      inBuckets.set(bucketKey, bucket);
    }
    bucket.values.push(normalizeV1FieldValue(field, value));
    return null;
  }

  const mappedOp = OP_MAP[last];
  if (mappedOp) {
    const field = segments.slice(0, -1).join(".");
    if (mappedOp === "in" || mappedOp === "nin") {
      const values = value.split("|").map((v) => normalizeV1FieldValue(field, v));
      return { field, op: mappedOp, value: values };
    }
    if (mappedOp === "exists") {
      const low = value.trim().toLowerCase();
      return { field, op: "exists", value: low !== "false" && low !== "0" && low !== "" };
    }
    return { field, op: mappedOp, value: normalizeV1FieldValue(field, value) };
  }

  const field = segments.join(".");
  return { field, op: "eq", value: normalizeV1FieldValue(field, value) };
}

function coerceQueryScalar(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isSafeInteger(n) || (raw.includes(".") && Number.isFinite(n))) return n;
  }
  return raw;
}

export function parseV1QueryParams(
  searchParams: URLSearchParams,
  defaultCount = 10,
  maxCount = 10_000,
): ListQueryOptions {
  const countRaw = searchParams.get("count");
  let count = defaultCount;
  if (countRaw !== null && countRaw !== "") {
    if (countRaw.toLowerCase() === "all") {
      count = maxCount;
    } else {
      const parsed = Number(countRaw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        count = Math.min(Math.trunc(parsed), maxCount);
      }
    }
  }

  const skipRaw = searchParams.get("skip");
  let skip = 0;
  if (skipRaw !== null && skipRaw !== "") {
    const parsed = Number(skipRaw);
    if (Number.isFinite(parsed) && parsed > 0) skip = Math.trunc(parsed);
  }

  const filters: QueryFilter[] = [];
  const inBuckets = new Map<string, { field: string; op: "in" | "nin"; values: unknown[] }>();
  const orBranches: QueryFilter[] = [];

  for (const [key, value] of searchParams.entries()) {
    if (!key.startsWith("find[")) continue;
    // Extract bracket segments: find[a][b][c] -> ["a", "b", "c"]
    const matches = [...key.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]!);
    if (matches.length === 0) continue;

    // Handle Mongo/Nightscout boolean combinators used by Trio/iAPS:
    // - find[$and][0][enteredBy][$ne]=Trio
    // - find[$or][0][id][$eq]=...&find[$or][1][dateString][$eq]=...
    if (matches[0] === "$and" && matches.length >= 3 && /^\d+$/.test(matches[1]!)) {
      const sub = parseSingleFindSegments(matches.slice(2), value, inBuckets);
      if (sub) filters.push(sub);
      continue;
    }
    if (matches[0] === "$or" && matches.length >= 3 && /^\d+$/.test(matches[1]!)) {
      const orInBuckets = new Map<string, { field: string; op: "in" | "nin"; values: unknown[] }>();
      const sub = parseSingleFindSegments(matches.slice(2), value, orInBuckets);
      if (sub) {
        orBranches.push(sub);
      } else {
        for (const b of orInBuckets.values()) {
          orBranches.push({ field: b.field, op: b.op, value: b.values });
        }
      }
      continue;
    }

    const parsed = parseSingleFindSegments(matches, value, inBuckets);
    if (parsed) filters.push(parsed);
  }

  for (const bucket of inBuckets.values()) {
    filters.push({ field: bucket.field, op: bucket.op, value: bucket.values });
  }
  if (orBranches.length > 0) {
    filters.push({ field: "$or", op: "or", value: orBranches });
  }

  return { filters, count, skip };
}

export interface Api3ParsedQuery extends ListQueryOptions {
  fields: string[] | null;
}

const API3_OP_MAP: Record<string, QueryFilter["op"]> = {
  eq: "eq",
  ne: "ne",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  in: "in",
  nin: "nin",
  re: "re",
};

function parseV3Scalar(raw: string): unknown {
  // Nightscout API v3 quotes string literals with single quotes (`'123'`) so numeric-looking names stay strings.
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1);
  }
  return coerceQueryScalar(raw);
}

function parseV3ListValues(raw: string): unknown[] {
  // AAPS 4.0.2 `findPumpRecordSubject` sends `subject$nin='master1|123'` where the outer single quotes
  // keep every `|`-separated item as a literal string.
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).split("|");
  }
  return raw.split("|").map(parseV3Scalar);
}

export function parseV3QueryParams(
  searchParams: URLSearchParams,
  defaultLimit = 100,
  maxLimit = 1000,
): Api3ParsedQuery {
  const limitRaw = searchParams.get("limit");
  let count = defaultLimit;
  if (limitRaw !== null && limitRaw !== "") {
    const parsed = Number(limitRaw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      count = Math.min(Math.trunc(parsed), maxLimit);
    }
  }

  const skipRaw = searchParams.get("skip");
  let skip = 0;
  if (skipRaw !== null && skipRaw !== "") {
    const parsed = Number(skipRaw);
    if (Number.isFinite(parsed) && parsed > 0) skip = Math.trunc(parsed);
  }

  let sortField: string | undefined;
  let sortDir: "asc" | "desc" | undefined;
  const sortAsc = searchParams.get("sort");
  const sortDesc = searchParams.get("sort$desc");
  if (sortDesc) {
    sortField = sortDesc;
    sortDir = "desc";
  } else if (sortAsc) {
    sortField = sortAsc;
    sortDir = "asc";
  }

  const fieldsRaw = searchParams.get("fields");
  let fields: string[] | null = null;
  if (fieldsRaw && fieldsRaw !== "_all") {
    fields = fieldsRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (fields.length === 0) fields = null;
  }

  const RESERVED = new Set(["limit", "skip", "sort", "sort$desc", "fields", "token", "tenant", "permanent"]);
  const filters: QueryFilter[] = [];

  for (const [key, value] of searchParams.entries()) {
    if (RESERVED.has(key)) continue;
    const dollarIdx = key.lastIndexOf("$");
    if (dollarIdx > 0) {
      const field = key.slice(0, dollarIdx);
      const rawOp = key.slice(dollarIdx + 1);
      const op = API3_OP_MAP[rawOp];
      if (!op) continue;
      if (op === "in" || op === "nin") {
        filters.push({ field, op, value: parseV3ListValues(value) });
      } else {
        filters.push({ field, op, value: parseV3Scalar(value) });
      }
    } else {
      filters.push({ field: key, op: "eq", value: parseV3Scalar(value) });
    }
  }

  const parsed: Api3ParsedQuery = { filters, count, skip, fields };
  if (sortField !== undefined) parsed.sortField = sortField;
  if (sortDir !== undefined) parsed.sortDir = sortDir;
  return parsed;
}

export interface ColumnBindingSpec {
  column: string;
  kind: "text" | "number" | "timestamp";
}

export interface CompiledSqlFilter {
  whereClauses: string[];
  params: SqlStorageValue[];
  residualFilters: QueryFilter[];
}

const FORBIDDEN_PATH_PARTS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_IN_VALUES = 100;
const MAX_REGEX_LEN = 120;

/**
 * Rejects catastrophic backtracking (ReDoS) regex patterns while permitting
 * normal Nightscout substring / prefix / alternation patterns.
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_REGEX_LEN) return false;
  // Reject backreferences
  if (/\\[1-9]/.test(pattern)) return false;
  // Reject nested quantifiers such as `(a+)+`, `(.*)+`, `([a-z]+)*`, `(a|aa)+`, `(a+){2,}`
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) return false;
  if (/\([^)]*\|[^)]*\)[+*{]/.test(pattern)) return false;
  if (/[+*]\s*[+*?]/.test(pattern)) return false;
  return true;
}

/**
 * Rejects unauthenticated regex queries (`$re` / `$regex`) to prevent anonymous
 * ReDoS and full-table scans while keeping public indexed dashboard reads intact.
 */
export function hasRegexFilter(filters: readonly QueryFilter[]): boolean {
  for (const f of filters) {
    if (f.op === "re") return true;
    if (f.op === "or" && Array.isArray(f.value)) {
      if (hasRegexFilter(f.value as QueryFilter[])) return true;
    }
  }
  return false;
}

export function compileSqlFilters(
  filters: readonly QueryFilter[],
  columnMap: Record<string, ColumnBindingSpec>,
): CompiledSqlFilter {
  const whereClauses: string[] = [];
  const params: SqlStorageValue[] = [];
  const residualFilters: QueryFilter[] = [];

  for (const f of filters) {
    if (f.op === "or") {
      residualFilters.push(f);
      continue;
    }
    const spec = Object.prototype.hasOwnProperty.call(columnMap, f.field) ? columnMap[f.field] : undefined;
    if (!spec) {
      residualFilters.push(f);
      continue;
    }

    if (f.op === "exists") {
      whereClauses.push(f.value ? `${spec.column} IS NOT NULL` : `${spec.column} IS NULL`);
      continue;
    }

    const convert = (val: unknown): SqlStorageValue | undefined => {
      if (val === null) return null;
      if (spec.kind === "timestamp") {
        const ms = parseTimestampMs(val);
        return ms === null ? undefined : ms;
      }
      if (spec.kind === "number") {
        const n = typeof val === "number" ? val : Number(val);
        return Number.isFinite(n) ? n : undefined;
      }
      return String(val);
    };

    if (f.op === "eq" || f.op === "ne" || f.op === "gt" || f.op === "gte" || f.op === "lt" || f.op === "lte") {
      const bound = convert(f.value);
      if (bound === undefined) {
        residualFilters.push(f);
        continue;
      }
      if (bound === null) {
        whereClauses.push(f.op === "eq" ? `${spec.column} IS NULL` : `${spec.column} IS NOT NULL`);
        continue;
      }
      const sqlOp =
        f.op === "eq" ? "=" :
        f.op === "ne" ? "!=" :
        f.op === "gt" ? ">" :
        f.op === "gte" ? ">=" :
        f.op === "lt" ? "<" : "<=";
      whereClauses.push(`${spec.column} ${sqlOp} ?`);
      params.push(bound);
      continue;
    }

    if ((f.op === "in" || f.op === "nin") && Array.isArray(f.value)) {
      const converted = f.value
        .slice(0, MAX_IN_VALUES)
        .map(convert)
        .filter((v): v is SqlStorageValue => v !== undefined && v !== null);
      if (converted.length === 0) {
        whereClauses.push(f.op === "in" ? "1 = 0" : "1 = 1");
        continue;
      }
      const placeholders = converted.map(() => "?").join(", ");
      whereClauses.push(`${spec.column} ${f.op === "in" ? "IN" : "NOT IN"} (${placeholders})`);
      params.push(...converted);
      continue;
    }

    residualFilters.push(f);
  }

  return { whereClauses, params, residualFilters };
}

function getNestedValue(doc: Record<string, unknown>, path: string): unknown {
  if (FORBIDDEN_PATH_PARTS.has(path)) return undefined;
  if (Object.prototype.hasOwnProperty.call(doc, path)) return doc[path];
  if (!path.includes(".")) return undefined;
  let cur: unknown = doc;
  for (const part of path.split(".")) {
    if (FORBIDDEN_PATH_PARTS.has(part)) return undefined;
    if (cur === null || typeof cur !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const TIMESTAMP_LIKE_FIELDS = new Set([
  "date",
  "dateString",
  "created_at",
  "startDate",
  "mills",
  "timestamp",
  "srvModified",
  "srvCreated",
]);

function compareValues(field: string, a: unknown, b: unknown): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (TIMESTAMP_LIKE_FIELDS.has(field)) {
    const ma = parseTimestampMs(a);
    const mb = parseTimestampMs(b);
    if (ma !== null && mb !== null) return ma - mb;
  }
  if (a === undefined || a === null || b === undefined || b === null) return null;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matchesSingleResidual(doc: Record<string, unknown>, f: QueryFilter): boolean {
  if (f.op === "or") {
    const branches = Array.isArray(f.value) ? (f.value as QueryFilter[]) : [];
    return branches.some((branch) => matchesSingleResidual(doc, branch));
  }

  const val = getNestedValue(doc, f.field);
  switch (f.op) {
    case "exists": {
      const present = val !== undefined && val !== null;
      return Boolean(f.value) ? present : !present;
    }
    case "eq": {
      if (val === f.value) return true;
      if (TIMESTAMP_LIKE_FIELDS.has(f.field)) {
        const ma = parseTimestampMs(val);
        const mb = parseTimestampMs(f.value);
        if (ma !== null && mb !== null) return ma === mb;
      }
      return val !== undefined && val !== null && f.value !== undefined && f.value !== null && String(val) === String(f.value);
    }
    case "ne": {
      if (val === f.value) return false;
      if (val !== undefined && val !== null && f.value !== undefined && f.value !== null && String(val) === String(f.value)) {
        return false;
      }
      return true;
    }
    case "gt": {
      const cmp = compareValues(f.field, val, f.value);
      return cmp !== null && cmp > 0;
    }
    case "gte": {
      const cmp = compareValues(f.field, val, f.value);
      return cmp !== null && cmp >= 0;
    }
    case "lt": {
      const cmp = compareValues(f.field, val, f.value);
      return cmp !== null && cmp < 0;
    }
    case "lte": {
      const cmp = compareValues(f.field, val, f.value);
      return cmp !== null && cmp <= 0;
    }
    case "in":
      return Array.isArray(f.value) && f.value.some((x) => x === val || (val !== undefined && val !== null && String(x) === String(val)));
    case "nin":
      return !Array.isArray(f.value) || !f.value.some((x) => x === val || (val !== undefined && val !== null && String(x) === String(val)));
    case "re": {
      if (typeof val !== "string") return false;
      const pattern = String(f.value);
      if (!isSafeRegexPattern(pattern)) return false;
      try {
        return new RegExp(pattern, "i").test(val);
      } catch {
        return false;
      }
    }
  }
}

export function matchesResidualFilters(doc: Record<string, unknown>, filters: readonly QueryFilter[]): boolean {
  for (const f of filters) {
    if (!matchesSingleResidual(doc, f)) return false;
  }
  return true;
}
