/**
 * Full Nightscout API v3 implementation (100% compatible with AndroidAPS / AAPS).
 *
 * Endpoints:
 * - GET  /api/v3/version
 * - GET  /api/v3/status
 * - GET  /api/v3/lastModified
 * - GET  /api/v3/:collection
 * - GET  /api/v3/:collection/history[/:lastModified]
 * - GET  /api/v3/:collection/:identifier
 * - POST /api/v3/:collection
 * - PUT  /api/v3/:collection/:identifier
 * - PATCH /api/v3/:collection/:identifier
 * - DELETE /api/v3/:collection/:identifier
 */

import { hasPermission } from "../auth/shiro";
import type { AuthService } from "../auth/auth-service";
import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository, RawRecord, UpsertResult } from "../store/entries-repo";
import type { GenericDocumentsRepository, ProfilesRepository } from "../store/generic-repo";
import { hasRegexFilter, parseV3QueryParams } from "../store/query-compiler";
import type { TreatmentsRepository } from "../store/treatments-repo";
import type { AuthContext, CollectionName, ListQueryOptions, StoreEnvSnapshot } from "../types";
import { parseTimestampMs } from "../utils/helpers";
import { HttpError, detectFormat, jsonResponse, parseDocumentPayload, safeDecodeSegment } from "./http-utils";

const MAX_V3_BATCH_ITEMS = 5_000;
const FORBIDDEN_PROJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const API3_COLLECTIONS: readonly CollectionName[] = [
  "entries",
  "treatments",
  "devicestatus",
  "profile",
  "food",
  "activity",
  "settings",
];

const API3_COLLECTION_SET = new Set<string>(API3_COLLECTIONS);

export interface ApiV3Deps {
  auth: AuthService;
  entries: EntriesRepository;
  treatments: TreatmentsRepository;
  devicestatus: DeviceStatusRepository;
  profiles: ProfilesRepository;
  food: GenericDocumentsRepository;
  activity: GenericDocumentsRepository;
  settings: GenericDocumentsRepository;
  storage: DurableObjectStorage;
  env: StoreEnvSnapshot;
  onMutation?: (
    collection: CollectionName,
    saved: readonly Record<string, unknown>[],
    eventType?: "create" | "update",
  ) => void;
  onDelete?: (collection: CollectionName, ids: readonly string[]) => void;
}

interface UniformCollectionRepo {
  list(opts: ListQueryOptions): Array<Record<string, unknown>>;
  listHistory(sinceMs: number, limit: number): Array<Record<string, unknown>>;
  getRawById(id: string): RawRecord<Record<string, unknown>> | null;
  upsertOneWithMeta(raw: Record<string, unknown>, nowMs?: number): UpsertResult<Record<string, unknown>>;
  patchById(id: string, patch: Record<string, unknown>, nowMs?: number): UpsertResult<Record<string, unknown>> | null;
  deleteById(id: string, nowMs?: number, permanent?: boolean): boolean;
  lastModifiedMs(): number | null;
}

function getRepo(deps: ApiV3Deps, col: CollectionName): UniformCollectionRepo {
  switch (col) {
    case "entries":
      return deps.entries as unknown as UniformCollectionRepo;
    case "treatments":
      return deps.treatments as unknown as UniformCollectionRepo;
    case "devicestatus":
      return deps.devicestatus as unknown as UniformCollectionRepo;
    case "profile":
      return {
        list: (opts) => deps.profiles.listFiltered(opts) as unknown as Array<Record<string, unknown>>,
        listHistory: (since, limit) => deps.profiles.listHistory(since, limit) as unknown as Array<Record<string, unknown>>,
        getRawById: (id) => deps.profiles.getRawById(id) as unknown as RawRecord<Record<string, unknown>> | null,
        upsertOneWithMeta: (raw, now) => deps.profiles.upsertOneWithMeta(raw, now) as unknown as UpsertResult<Record<string, unknown>>,
        patchById: (id, patch, now) => deps.profiles.patchById(id, patch, now) as unknown as UpsertResult<Record<string, unknown>> | null,
        deleteById: (id, now, perm) => deps.profiles.deleteById(id, now, perm),
        lastModifiedMs: () => deps.profiles.lastModifiedMs(),
      };
    case "food":
      return deps.food as unknown as UniformCollectionRepo;
    case "activity":
      return deps.activity as unknown as UniformCollectionRepo;
    case "settings":
      return deps.settings as unknown as UniformCollectionRepo;
  }
}

function versionInfo() {
  return {
    version: "15.0.9-yoyi",
    apiVersion: "3.0.5",
    srvDate: Date.now(),
    storage: {
      storage: "cloudflare-durable-object-sqlite",
      version: "yoyi-v1",
    },
  };
}

function lastModifiedHeader(ms: number | null, includeZeroEtag = false): Record<string, string> | undefined {
  const validMs = ms !== null && Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : null;
  if (validMs === null) {
    if (!includeZeroEtag) return undefined;
    return {
      ETag: 'W/"0"',
      "Access-Control-Expose-Headers": "ETag, Last-Modified, Location",
    };
  }
  return {
    "Last-Modified": new Date(validMs).toUTCString(),
    ETag: `W/"${validMs}"`,
    "Access-Control-Expose-Headers": "ETag, Last-Modified, Location",
  };
}

function notModifiedResponse(ms: number | null): Response {
  const hdrs = lastModifiedHeader(ms, true);
  return hdrs ? new Response(null, { status: 304, headers: hdrs }) : new Response(null, { status: 304 });
}

function isNotModified(request: Request, modifiedMs: number | null): boolean {
  if (modifiedMs === null) return false;
  const ims = request.headers.get("if-modified-since");
  if (!ims) return false;
  const imsMs = Date.parse(ims);
  if (!Number.isFinite(imsMs)) return false;
  // HTTP Last-Modified has 1-second resolution
  return Math.floor(modifiedMs / 1000) * 1000 <= imsMs;
}

function formatV3Doc(
  collection: CollectionName,
  doc: Record<string, unknown>,
  fields: string[] | null,
): Record<string, unknown> {
  // AAPS 4.0.2 kotlinx.serialization declares `RemoteTreatment.timestamp` as `Long?`.
  // Normalize any ISO string `timestamp` (e.g. from API v1 Loop writes) to epoch ms for API v3!
  let normalized = doc;
  if (collection === "treatments" && typeof doc.timestamp === "string") {
    const ms = parseTimestampMs(doc.timestamp);
    normalized = { ...doc };
    if (ms !== null) normalized.timestamp = ms;
    else delete normalized.timestamp;
  }
  return projectFields(normalized, fields);
}

function projectFields(doc: Record<string, unknown>, fields: string[] | null): Record<string, unknown> {
  if (!fields) return doc;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (FORBIDDEN_PROJECT_KEYS.has(f)) continue;
    if (Object.prototype.hasOwnProperty.call(doc, f)) out[f] = doc[f];
  }
  if (!Object.prototype.hasOwnProperty.call(out, "identifier") && typeof doc.identifier === "string") {
    out.identifier = doc.identifier;
  }
  return out;
}

function computeApiPermissions(authCtx: AuthContext): Record<string, string> {
  const perms: Record<string, string> = {};
  for (const col of API3_COLLECTIONS) {
    let flags = "";
    if (hasPermission(authCtx.permissions, `api:${col}:create`)) flags += "c";
    if (hasPermission(authCtx.permissions, `api:${col}:read`)) flags += "r";
    if (hasPermission(authCtx.permissions, `api:${col}:update`)) flags += "u";
    if (hasPermission(authCtx.permissions, `api:${col}:delete`)) flags += "d";
    // Always include every collection key (empty string when denied) so strict Kotlin serializers never fail!
    perms[col] = flags;
  }
  return perms;
}

function stampV3CreateOrReplace(
  raw: Record<string, unknown>,
  authCtx: AuthContext,
  nowMs: number,
  existingSrvCreated?: unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  // Nightscout 15.0.9 API v3 invariant:
  // - `subject` is ALWAYS set by the server from the authenticated token/subject (cannot be spoofed by clients).
  // - `srvCreated` marks API v3 records (used by AAPS 4.0.2 Full Sync `srvCreated$gt=0`) and is immutable once set.
  out.subject = authCtx.subject;
  out.srvCreated =
    typeof existingSrvCreated === "number" && Number.isFinite(existingSrvCreated) && existingSrvCreated > 0
      ? existingSrvCreated
      : nowMs;
  delete out.modifiedBy;
  return out;
}

function sanitizeV3Patch(
  rawPatch: Record<string, unknown>,
  authCtx: AuthContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...rawPatch };
  // Clients cannot forge or clear server-owned provenance fields via PATCH;
  // Nightscout keeps original `subject` & `srvCreated` and records `modifiedBy`.
  delete out.subject;
  delete out.srvCreated;
  delete out.srvModified;
  delete out.isValid;
  out.modifiedBy = authCtx.subject;
  return out;
}

export async function handleApiV3(
  request: Request,
  url: URL,
  deps: ApiV3Deps,
  authCtx: AuthContext,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const { basePath } = detectFormat(url.pathname, request.headers.get("accept"));
  const rel = basePath.replace(/^\/api\/v3\/?/i, "").replace(/\/+$/, "");
  const segments = rel ? rel.split("/").map(safeDecodeSegment) : [];
  const head = segments[0] ?? "";
  const headLower = head.toLowerCase();

  // --- GET /api/v3/version (public) ---
  if (headLower === "version" || headLower === "") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    return jsonResponse({ status: 200, result: versionInfo() });
  }

  // --- GET /api/v3/status ---
  if (headLower === "status") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    return jsonResponse({
      status: 200,
      result: {
        ...versionInfo(),
        apiPermissions: computeApiPermissions(authCtx),
      },
    });
  }

  // --- GET /api/v3/lastModified ---
  if (headLower === "lastmodified") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    const collections: Record<string, number> = {};
    let maxMs: number | null = null;
    for (const col of API3_COLLECTIONS) {
      if (!hasPermission(authCtx.permissions, `api:${col}:read`)) continue;
      const lm = getRepo(deps, col).lastModifiedMs() ?? 0;
      collections[col] = lm;
      if (col === "food") {
        // AAPS 4.0.1 LastModified.kt deserializes non-null Long under plural `"foods"`
        collections.foods = lm;
      }
      if (lm > 0 && (maxMs === null || lm > maxMs)) maxMs = lm;
    }
    if (Object.keys(collections).length === 0) {
      deps.auth.requirePermission(authCtx, "api:entries:read");
    }
    if (isNotModified(request, maxMs)) {
      return notModifiedResponse(maxMs);
    }
    return jsonResponse(
      { status: 200, result: { srvDate: Date.now(), collections } },
      200,
      lastModifiedHeader(maxMs, true),
    );
  }

  // --- Collection endpoints: /api/v3/:collection[...] (accept both `food` and `foods`) ---
  const normalizedCol = headLower === "foods" ? "food" : headLower;
  if (!API3_COLLECTION_SET.has(normalizedCol)) {
    throw new HttpError(404, "unknown_collection", `Unknown API v3 collection: ${head}`);
  }
  const collection = normalizedCol as CollectionName;
  const repo = getRepo(deps, collection);
  const sub = segments[1];

  // --- GET /api/v3/:collection/history[/:lastModified] ---
  if (sub !== undefined && sub.toLowerCase() === "history") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    deps.auth.requirePermission(authCtx, `api:${collection}:read`);

    const sinceRaw = segments[2] ?? request.headers.get("if-modified-since") ?? "0";
    const sinceMs = parseTimestampMs(sinceRaw) ?? 0;
    const parsed = parseV3QueryParams(url.searchParams, 100, 1000);
    const docs = repo.listHistory(sinceMs, parsed.count);

    const lastDoc = docs[docs.length - 1];
    const lastMs = lastDoc && typeof lastDoc.srvModified === "number"
      ? lastDoc.srvModified
      : (repo.lastModifiedMs() ?? 0);
    if (docs.length === 0 && isNotModified(request, repo.lastModifiedMs())) {
      return notModifiedResponse(repo.lastModifiedMs());
    }
    return jsonResponse(
      {
        status: 200,
        result: docs.map((d) => formatV3Doc(collection, d, parsed.fields)),
      },
      200,
      lastModifiedHeader(lastMs, true),
    );
  }

  // --- Collection-level GET / POST ---
  if (sub === undefined) {
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, `api:${collection}:read`);
      const parsed = parseV3QueryParams(url.searchParams, 100, 1000);
      if (authCtx.method === "default" && hasRegexFilter(parsed.filters)) {
        throw new HttpError(403, "regex_requires_auth", "Regex queries require authentication");
      }
      parsed.maxScanRows = authCtx.method === "default" ? 2_000 : 5_000;
      const docs = repo.list(parsed);
      let maxMs: number | null = null;
      for (const d of docs) {
        if (typeof d.srvModified === "number" && (maxMs === null || d.srvModified > maxMs)) {
          maxMs = d.srvModified;
        }
      }
      if (isNotModified(request, maxMs)) {
        return notModifiedResponse(maxMs);
      }
      return jsonResponse(
        {
          status: 200,
          result: docs.map((d) => formatV3Doc(collection, d, parsed.fields)),
        },
        200,
        lastModifiedHeader(maxMs ?? repo.lastModifiedMs(), true),
      );
    }

    if (method === "POST") {
      deps.auth.requirePermission(authCtx, `api:${collection}:create`);
      const { items, wasArray } = await parseDocumentPayload(request);
      if (items.length === 0) {
        throw new HttpError(400, "empty_body", "Document body is required");
      }
      if (items.length > MAX_V3_BATCH_ITEMS) {
        throw new HttpError(413, "batch_too_large", `Batch size exceeds maximum of ${MAX_V3_BATCH_ITEMS} documents`);
      }

      const nowMs = Date.now();
      if (!wasArray && items.length === 1) {
        const single = items[0]!;
        const explicitId = single._id ?? single.identifier;
        if (typeof explicitId === "string" && explicitId.trim().length > 0) {
          const existingRaw = repo.getRawById(explicitId.trim());
          if (existingRaw && !existingRaw.isValid) {
            throw new HttpError(410, "gone", `Document ${explicitId.trim()} in ${collection} has been deleted`);
          }
        }
        const stamped = stampV3CreateOrReplace(single, authCtx, nowMs);
        const res = deps.storage.transactionSync(() => repo.upsertOneWithMeta(stamped, nowMs));
        if (!res.deduplicated) deps.onMutation?.(collection, [res.doc], res.created ? "create" : "update");
        const identifier = String(res.doc._id ?? res.doc.identifier);
        const headers: Record<string, string> = {
          ...(lastModifiedHeader(res.modifiedMs) ?? {}),
          Location: `/api/v3/${collection}/${identifier}`,
        };
        if (res.created) {
          return jsonResponse(
            { status: 201, identifier, lastModified: res.modifiedMs },
            201,
            headers,
          );
        }
        return jsonResponse(
          {
            status: 200,
            identifier,
            lastModified: res.modifiedMs,
            isDeduplication: true,
            deduplicatedIdentifier: identifier,
          },
          200,
          headers,
        );
      }

      // Batch create (accepted by bulk importers & sync tools)
      const results = deps.storage.transactionSync(() =>
        items.map((item) => repo.upsertOneWithMeta(stampV3CreateOrReplace(item, authCtx, nowMs), nowMs)),
      );
      deps.onMutation?.(collection, results.map((r) => r.doc), "create");
      const lastMs = results[results.length - 1]?.modifiedMs ?? null;
      return jsonResponse(
        {
          status: 201,
          result: results.map((r) => ({
            identifier: String(r.doc._id ?? r.doc.identifier),
            lastModified: r.modifiedMs,
            isDeduplication: r.deduplicated,
          })),
        },
        201,
        lastModifiedHeader(lastMs),
      );
    }

    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- Item-level GET / PUT / PATCH / DELETE: /api/v3/:collection/:identifier ---
  const identifier = sub;

  if (method === "GET" || method === "HEAD") {
    deps.auth.requirePermission(authCtx, `api:${collection}:read`);
    const raw = repo.getRawById(identifier);
    if (!raw || !raw.isValid) {
      throw new HttpError(404, "not_found", `Document ${identifier} not found in ${collection}`);
    }
    if (isNotModified(request, raw.modifiedMs)) {
      return notModifiedResponse(raw.modifiedMs);
    }
    const parsed = parseV3QueryParams(url.searchParams, 1, 1);
    return jsonResponse(
      { status: 200, result: formatV3Doc(collection, raw.doc, parsed.fields) },
      200,
      lastModifiedHeader(raw.modifiedMs),
    );
  }

  if (method === "PUT") {
    deps.auth.requirePermission(authCtx, `api:${collection}:update`);
    const { items } = await parseDocumentPayload(request);
    if (items.length !== 1) throw new HttpError(400, "invalid_body", "PUT expects a single JSON document");
    const existingRaw = repo.getRawById(identifier);
    if (existingRaw && !existingRaw.isValid) {
      throw new HttpError(410, "gone", `Document ${identifier} in ${collection} has been deleted`);
    }
    const nowMs = Date.now();
    const docInput = stampV3CreateOrReplace(
      { ...items[0]!, _id: identifier, identifier },
      authCtx,
      nowMs,
      existingRaw?.doc.srvCreated,
    );
    const res = deps.storage.transactionSync(() => repo.upsertOneWithMeta(docInput, nowMs));
    deps.onMutation?.(collection, [res.doc], res.created ? "create" : "update");
    const status = res.created ? 201 : 200;
    const body = { status, identifier, lastModified: res.modifiedMs };
    return jsonResponse(body, status, lastModifiedHeader(res.modifiedMs));
  }

  if (method === "PATCH") {
    deps.auth.requirePermission(authCtx, `api:${collection}:update`);
    const { items } = await parseDocumentPayload(request);
    if (items.length !== 1) throw new HttpError(400, "invalid_body", "PATCH expects a single JSON object");
    const existingRaw = repo.getRawById(identifier);
    if (!existingRaw) throw new HttpError(404, "not_found", `Document ${identifier} not found in ${collection}`);
    if (!existingRaw.isValid) {
      throw new HttpError(410, "gone", `Document ${identifier} in ${collection} has been deleted`);
    }
    const patchInput = sanitizeV3Patch(items[0]!, authCtx);
    const res = deps.storage.transactionSync(() => repo.patchById(identifier, patchInput));
    if (!res) throw new HttpError(404, "not_found", `Document ${identifier} not found in ${collection}`);
    deps.onMutation?.(collection, [res.doc], "update");
    return jsonResponse({ status: 200, identifier, lastModified: res.modifiedMs }, 200, lastModifiedHeader(res.modifiedMs));
  }

  if (method === "DELETE") {
    deps.auth.requirePermission(authCtx, `api:${collection}:delete`);
    const permanent = url.searchParams.get("permanent") === "true";
    const deleted = deps.storage.transactionSync(() => repo.deleteById(identifier, Date.now(), permanent));
    if (!deleted) {
      throw new HttpError(404, "not_found", `Document ${identifier} not found in ${collection}`);
    }
    deps.onDelete?.(collection, [identifier]);
    return jsonResponse({ status: 200 }, 200, lastModifiedHeader(repo.lastModifiedMs()));
  }

  throw new HttpError(405, "method_not_allowed", "Method not allowed");
}
