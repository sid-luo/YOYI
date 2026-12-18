/**
 * Standalone Migration Engine — Import full history from any legacy Nightscout or NSCF site.
 *
 * Keeps Lightscout's SQLite schema 100% clean (no legacy dual-track bloat in core!) while giving
 * existing Nightscout / NSCF 1.4.0 users a zero-CLI, resumable one-click migration workflow:
 * - POST /api/v2/migration/probe       -> Verify remote site reachability, version & auth
 * - POST /api/v2/migration/pull-batch  -> Pull one bounded page (e.g. 500 docs) with cursor `beforeMs`
 * - POST /api/v2/migration/import-json -> Offline JSON file import into any collection
 */

import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository } from "../store/entries-repo";
import type { GenericDocumentsRepository, ProfilesRepository } from "../store/generic-repo";
import type { TreatmentsRepository } from "../store/treatments-repo";
import { parseTimestampMs, sha1Hex } from "../utils/helpers";
import { HttpError, assertSafeExternalUrl } from "./http-utils";

export type MigratableCollection = "entries" | "treatments" | "devicestatus" | "profile" | "food";

export interface MigrationRepos {
  entries: EntriesRepository;
  treatments: TreatmentsRepository;
  devicestatus: DeviceStatusRepository;
  profiles: ProfilesRepository;
  food: GenericDocumentsRepository;
  storage: DurableObjectStorage;
}

export interface RemoteSourceSpec {
  sourceUrl: string;
  sourceSecret?: string;
  sourceToken?: string;
}

function normalizeRemoteBase(rawUrl: string): string {
  let cleaned = rawUrl.trim();
  if (!cleaned) throw new HttpError(400, "invalid_source_url", "sourceUrl is required");
  if (!/^https?:\/\//i.test(cleaned)) cleaned = `https://${cleaned}`;
  const parsed = assertSafeExternalUrl(cleaned, { allowHttp: true });
  parsed.pathname = parsed.pathname.replace(/\/+$/, "").replace(/\/api\/v[123]$/i, "");
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/+$/, "");
}

async function buildRemoteHeaders(spec: RemoteSourceSpec): Promise<{ headers: Record<string, string>; tokenParam: string }> {
  const rawSecret = spec.sourceSecret?.trim() ?? "";
  const tokenParam = spec.sourceToken?.trim() ?? "";
  if (!rawSecret && !tokenParam) {
    throw new HttpError(400, "missing_source_secret", "Source API_SECRET is required");
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (rawSecret) {
    const isAlreadySha1 = /^[a-f0-9]{40}$/i.test(rawSecret);
    headers["api-secret"] = isAlreadySha1 ? rawSecret.toLowerCase() : await sha1Hex(rawSecret);
  }
  return { headers, tokenParam };
}

export async function probeRemoteNightscout(
  spec: RemoteSourceSpec,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  sourceUrl: string;
  name: string;
  version: string;
  units: string;
  authorized: boolean;
}> {
  const base = normalizeRemoteBase(spec.sourceUrl);
  const { headers, tokenParam } = await buildRemoteHeaders(spec);
  const statusUrl = new URL(`${base}/api/v1/status.json`);
  if (tokenParam) statusUrl.searchParams.set("token", tokenParam);

  const res = await fetchFn(statusUrl.toString(), { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new HttpError(502, "remote_unreachable", `Source returned HTTP ${res.status}`);
  }
  const body = (await res.json()) as Record<string, unknown>;
  const settings = (body.settings && typeof body.settings === "object" ? body.settings : {}) as Record<string, unknown>;

  // Verify source API_SECRET against legacy Nightscout / YOYI /api/v1/verifyauth
  const verifyUrl = new URL(`${base}/api/v1/verifyauth`);
  if (tokenParam) verifyUrl.searchParams.set("token", tokenParam);
  const verifyRes = await fetchFn(verifyUrl.toString(), { headers, signal: AbortSignal.timeout(10_000) });
  if (verifyRes.status === 401 || verifyRes.status === 403) {
    throw new HttpError(401, "invalid_source_secret", "Invalid source API_SECRET");
  }
  if (verifyRes.ok) {
    const vBody = (await verifyRes.json().catch(() => null)) as Record<string, unknown> | null;
    if (vBody) {
      if (typeof vBody.status === "number" && vBody.status >= 400) {
        throw new HttpError(401, "invalid_source_secret", "Invalid source API_SECRET");
      }
      const msg = vBody.message && typeof vBody.message === "object" ? (vBody.message as Record<string, unknown>) : null;
      if (msg && msg.isAdmin === false && msg.canWrite === false && !tokenParam) {
        throw new HttpError(401, "invalid_source_secret", "Invalid source API_SECRET");
      }
    }
  }

  return {
    ok: body.status === "ok" || typeof body.version === "string",
    sourceUrl: base,
    name: typeof body.name === "string" ? body.name : "Nightscout",
    version: typeof body.version === "string" ? body.version : "unknown",
    units: typeof settings.units === "string" ? settings.units : "mg/dl",
    authorized: true,
  };
}

function docTimestampMs(collection: MigratableCollection, doc: Record<string, unknown>): number | null {
  if (collection === "entries") {
    return parseTimestampMs(doc.date) ?? parseTimestampMs(doc.dateString) ?? parseTimestampMs(doc.mills);
  }
  if (collection === "profile") {
    return parseTimestampMs(doc.mills) ?? parseTimestampMs(doc.startDate) ?? parseTimestampMs(doc.created_at);
  }
  return parseTimestampMs(doc.mills) ?? parseTimestampMs(doc.created_at) ?? parseTimestampMs(doc.date);
}

export function importBatchIntoRepos(
  repos: MigrationRepos,
  collection: MigratableCollection,
  items: readonly Record<string, unknown>[],
): { inserted: number; updated: number; deduplicated: number } {
  let inserted = 0;
  let updated = 0;
  let deduplicated = 0;

  repos.storage.transactionSync(() => {
    for (const item of items) {
      try {
        const res =
          collection === "entries" ? repos.entries.upsertOneWithMeta(item) :
          collection === "treatments" ? repos.treatments.upsertOneWithMeta(item) :
          collection === "devicestatus" ? repos.devicestatus.upsertOneWithMeta(item) :
          collection === "profile" ? repos.profiles.upsertOneWithMeta(item) :
          repos.food.upsertOneWithMeta(item);

        if (res.created) inserted++;
        else if (res.deduplicated) deduplicated++;
        else updated++;
      } catch (err) {
        // Skip single corrupt/out-of-range legacy entries during bulk migration instead of aborting batch
        if (err instanceof HttpError && (err.code === "invalid_sgv" || err.code === "future_timestamp")) {
          deduplicated++;
          continue;
        }
        throw err;
      }
    }
  });

  return { inserted, updated, deduplicated };
}

export async function pullRemoteBatch(
  spec: RemoteSourceSpec & {
    collection: MigratableCollection;
    beforeMs?: number;
    batchSize?: number;
  },
  repos: MigrationRepos,
  fetchFn: typeof fetch = fetch,
): Promise<{
  collection: MigratableCollection;
  fetched: number;
  inserted: number;
  updated: number;
  deduplicated: number;
  nextBeforeMs: number | null;
  done: boolean;
}> {
  const base = normalizeRemoteBase(spec.sourceUrl);
  const { headers, tokenParam } = await buildRemoteHeaders(spec);
  const batchSize = Math.max(10, Math.min(1000, Math.trunc(spec.batchSize ?? 500)));

  const endpoint =
    spec.collection === "entries" ? "/api/v1/entries.json" :
    spec.collection === "treatments" ? "/api/v1/treatments.json" :
    spec.collection === "devicestatus" ? "/api/v1/devicestatus.json" :
    spec.collection === "profile" ? "/api/v1/profile.json" :
    "/api/v1/food.json";

  const reqUrl = new URL(`${base}${endpoint}`);
  reqUrl.searchParams.set("count", String(batchSize));
  if (tokenParam) reqUrl.searchParams.set("token", tokenParam);

  if (typeof spec.beforeMs === "number" && Number.isFinite(spec.beforeMs)) {
    if (spec.collection === "entries") {
      reqUrl.searchParams.set("find[date][$lt]", String(spec.beforeMs));
    } else if (spec.collection === "treatments" || spec.collection === "devicestatus") {
      reqUrl.searchParams.set("find[created_at][$lt]", new Date(spec.beforeMs).toISOString());
    }
  }

  const res = await fetchFn(reqUrl.toString(), { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new HttpError(502, "remote_fetch_failed", `Source ${endpoint} returned HTTP ${res.status}`);
  }
  const raw = await res.json();
  if (!Array.isArray(raw)) {
    throw new HttpError(502, "invalid_remote_response", `Expected JSON array from ${endpoint}`);
  }

  const items = raw.filter((x): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x));
  const stats = importBatchIntoRepos(repos, spec.collection, items);

  let oldestMs: number | null = null;
  for (const item of items) {
    const ms = docTimestampMs(spec.collection, item);
    if (ms !== null && (oldestMs === null || ms < oldestMs)) oldestMs = ms;
  }

  // Profiles & food are tiny collections fetched in a single shot
  const singleShot = spec.collection === "profile" || spec.collection === "food";
  const cursorStalled = oldestMs !== null && typeof spec.beforeMs === "number" && oldestMs >= spec.beforeMs;
  const done = singleShot || items.length < batchSize || oldestMs === null || cursorStalled;

  return {
    collection: spec.collection,
    fetched: items.length,
    ...stats,
    nextBeforeMs: done ? null : oldestMs,
    done,
  };
}
