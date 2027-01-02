import type { AuthService } from "../auth/auth-service";
import {
  MAX_SUGER_RGB_DEVICES,
  type LampCommand,
  type SugerRgbDeviceRecord,
  type SugerRgbRegistry,
  buildSugerRgbTokenInfo,
  ensureSugerRgbToken,
  findSugerRgbSubject,
  isValidDeviceId,
  isValidLampCommand,
  toPublicDevice,
} from "../domain/suger-rgb";
import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository } from "../store/entries-repo";
import type { GenericDocumentsRepository, ProfilesRepository } from "../store/generic-repo";
import type { TreatmentsRepository } from "../store/treatments-repo";
import type { AuthContext, CollectionName, EntryDoc, QueryFilter, StoreEnvSnapshot } from "../types";
import { hasRegexFilter, parseV1QueryParams } from "../store/query-compiler";
import {
  HttpError,
  type ResponseFormat,
  detectFormat,
  formatEntriesCsv,
  formatEntriesTsv,
  jsonResponse,
  parseDocumentPayload,
  safeDecodeSegment,
  textResponse,
} from "./http-utils";

const MAX_BATCH_WRITE_ITEMS = 5_000;

function assertQuerySecurity(filters: readonly QueryFilter[], authCtx: AuthContext): void {
  if (authCtx.method === "default" && hasRegexFilter(filters)) {
    throw new HttpError(403, "regex_requires_auth", "Regex queries require authentication");
  }
}

function assertBatchLimit(items: readonly unknown[]): void {
  if (items.length > MAX_BATCH_WRITE_ITEMS) {
    throw new HttpError(413, "batch_too_large", `Batch size exceeds maximum of ${MAX_BATCH_WRITE_ITEMS} documents`);
  }
}

export interface ApiV1Deps {
  auth: AuthService;
  entries: EntriesRepository;
  treatments: TreatmentsRepository;
  devicestatus: DeviceStatusRepository;
  profiles: ProfilesRepository;
  food: GenericDocumentsRepository;
  activity: GenericDocumentsRepository;
  settings: GenericDocumentsRepository;
  sugerRgb?: SugerRgbRegistry;
  sugerRgbRealtime?: {
    getOnlineIds: () => Set<string>;
    pushConfig: (device: Pick<SugerRgbDeviceRecord, "deviceId" | "rev" | "config">) => boolean;
    sendCmd: (deviceId: string, cmd: LampCommand, minutes?: number) => boolean;
    onDeviceDeleted: (deviceId: string) => void;
    onAuthRevoked: (opts: { subjectId?: string; anonymousOnly?: boolean }) => void;
  };
  storage: DurableObjectStorage;
  env: StoreEnvSnapshot;
  onMutation?: (collection: CollectionName, saved: readonly Record<string, unknown>[]) => void;
  onDelete?: (collection: CollectionName, ids: readonly string[]) => void;
}

function toV1Treatment<T extends { created_at: string; timestamp?: unknown }>(doc: T): T & { timestamp: unknown } {
  // NightscoutKit (Loop) uses API v1 and strictly requires an ISO `timestamp` string on fetched treatments,
  // whereas AAPS 4.0.2 (API v3 / Socket.IO) deserializes `timestamp` as `Long?`.
  if (doc.timestamp !== undefined) return doc as T & { timestamp: unknown };
  return { ...doc, timestamp: doc.created_at };
}

function sendEntries(entries: readonly EntryDoc[], format: ResponseFormat, status = 200): Response {
  if (format === "tsv") return textResponse(formatEntriesTsv(entries), "text/tab-separated-values", status);
  if (format === "csv") return textResponse(formatEntriesCsv(entries), "text/csv", status);
  return jsonResponse(entries, status);
}

function buildStatusPayload(env: StoreEnvSnapshot, auth: AuthContext, authService: AuthService) {
  const now = Date.now();
  const enableList = env.ENABLE.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return {
    status: "ok",
    name: "yoyi",
    version: "15.0.9-yoyi",
    serverTime: new Date(now).toISOString(),
    serverTimeEpoch: now,
    apiEnabled: true,
    careportalEnabled: true,
    boluscalcEnabled: false,
    settings: {
      units: env.DISPLAY_UNITS,
      timeFormat: env.TIME_FORMAT,
      nightMode: true,
      editMode: true,
      showRawbg: "never",
      customTitle: env.CUSTOM_TITLE,
      theme: "colors",
      alarmUrgentHigh: true,
      alarmHigh: true,
      alarmLow: true,
      alarmUrgentLow: true,
      alarmTimeagoWarn: true,
      alarmTimeagoUrgent: true,
      language: env.LANGUAGE,
      scaleY: "log",
      showPlugins: enableList.join(" "),
      showForecast: "ar2",
      focusHours: 3,
      heartbeat: 60,
      baseURL: "",
      authDefaultRoles: authService.getDefaultRoles(env),
      privacyMode: authService.getPrivacyMode(env),
      thresholds: {
        bgHigh: env.BG_HIGH,
        bgTargetTop: env.BG_TARGET_TOP,
        bgTargetBottom: env.BG_TARGET_BOTTOM,
        bgLow: env.BG_LOW,
      },
      enable: enableList,
    },
    extendedSettings: {
      devicestatus: { advanced: true },
    },
    authorized: auth.method !== "default" ? {
      subject: auth.subject,
      roles: auth.roles,
      permissions: auth.permissions,
    } : null,
  };
}

export async function handleApiV1(
  request: Request,
  url: URL,
  deps: ApiV1Deps,
  authCtx: AuthContext,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const { basePath, format } = detectFormat(url.pathname, request.headers.get("accept"));
  // Strip `/api/v1` prefix
  const rel = basePath.replace(/^\/api\/v1\/?/i, "").replace(/\/+$/, "");
  const segments = rel ? rel.split("/").map(safeDecodeSegment) : [];
  const head = (segments[0] ?? "").toLowerCase();

  // --- /api/v1/status ---
  if (head === "status" || head === "") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    return jsonResponse(buildStatusPayload(deps.env, authCtx, deps.auth));
  }

  // --- /api/v1/verifyauth ---
  if (head === "verifyauth") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    const canRead = authCtx.permissions.some((p) => p === "*" || p.includes(":read") || p === "readable");
    const canWrite = authCtx.permissions.some((p) => p === "*" || p.includes(":create") || p.includes(":update"));
    return jsonResponse({
      status: 200,
      message: {
        message: authCtx.method === "default" ? "UNAUTHORIZED" : "OK",
        rolefound: authCtx.roles[0] ?? "denied",
        roles: authCtx.roles,
        permissionGroups: [authCtx.permissions],
        canRead,
        canWrite,
      },
    });
  }

  // --- /api/v1/experiments/test ---
  // Loop (`NightscoutKit.checkAuth`) and xDrip4iOS/Shuggah validate `API_SECRET` via this endpoint:
  // it MUST require authenticated write permission and return 401 when unauthenticated or invalid!
  if (head === "experiments" && segments[1] === "test") {
    deps.auth.requirePermission(authCtx, "api:entries:create");
    return jsonResponse({ status: "ok" });
  }

  // --- /api/v1/times/:prefix ---
  if (head === "times") {
    deps.auth.requirePermission(authCtx, "api:entries:read");
    const prefix = segments[1] ?? "";
    const q = parseV1QueryParams(url.searchParams, 10);
    assertQuerySecurity(q.filters, authCtx);
    if (prefix) {
      if (authCtx.method === "default") {
        throw new HttpError(403, "regex_requires_auth", "Prefix regex lookup requires authentication");
      }
      q.filters.push({ field: "dateString", op: "re", value: prefix });
    }
    const items = deps.entries.list({ ...q, maxScanRows: authCtx.method === "default" ? 2_000 : 5_000 });
    return sendEntries(items, format);
  }

  // --- /api/v1/slice/entries/:field/:type/:prefix ---
  if (head === "slice" && (segments[1] ?? "").toLowerCase() === "entries") {
    deps.auth.requirePermission(authCtx, "api:entries:read");
    const typeFilter = segments[3];
    const prefix = segments[4];
    const q = parseV1QueryParams(url.searchParams, 10);
    assertQuerySecurity(q.filters, authCtx);
    if (typeFilter && typeFilter !== "*") {
      q.filters.push({ field: "type", op: "eq", value: typeFilter });
    }
    if (prefix && prefix !== "*") {
      const startMs = Date.parse(prefix);
      if (Number.isFinite(startMs)) {
        q.filters.push({ field: "date", op: "gte", value: startMs });
      }
    }
    return sendEntries(deps.entries.list({ ...q, maxScanRows: authCtx.method === "default" ? 2_000 : 5_000 }), format);
  }

  // --- /api/v1/count/entries/where ---
  if (head === "count" && (segments[1] ?? "").toLowerCase() === "entries") {
    deps.auth.requirePermission(authCtx, "api:entries:read");
    const q = parseV1QueryParams(url.searchParams, 10_000);
    assertQuerySecurity(q.filters, authCtx);
    return jsonResponse({ count: deps.entries.count(q.filters, authCtx.method === "default" ? 2_000 : 5_000) });
  }

  // --- /api/v1/entries ---
  if (head === "entries") {
    const sub = segments[1];
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, "api:entries:read");
      // Allow up to 50,000 entries for 90-day clinical reporters (Nightscout Reporter / Tidepool)
      const q = parseV1QueryParams(url.searchParams, 10, 50_000);
      assertQuerySecurity(q.filters, authCtx);
      q.maxScanRows = authCtx.method === "default" ? 2_000 : 5_000;
      if (!sub) {
        return sendEntries(deps.entries.list(q), format);
      }
      const subLower = sub.toLowerCase();
      if (subLower === "current") {
        q.count = 1;
        return sendEntries(deps.entries.list(q), format);
      }
      if (subLower === "sgv" || subLower === "mbg" || subLower === "cal") {
        const filters: QueryFilter[] = [...q.filters, { field: "type", op: "eq", value: subLower }];
        return sendEntries(deps.entries.list({ ...q, filters }), format);
      }
      // Lookup by specific entry ID
      const found = deps.entries.getById(sub);
      if (!found) return jsonResponse([], 200);
      return sendEntries([found], format);
    }

    if (method === "POST" || method === "PUT") {
      deps.auth.requirePermission(authCtx, method === "POST" ? "api:entries:create" : "api:entries:update");
      const { items } = await parseDocumentPayload(request);
      assertBatchLimit(items);
      if (items.length === 0) return jsonResponse([], 200);
      const saved = deps.storage.transactionSync(() => deps.entries.upsertBatch(items));
      deps.onMutation?.("entries", saved);
      return sendEntries(saved, format, 200);
    }

    if (method === "DELETE") {
      deps.auth.requirePermission(authCtx, "api:entries:delete");
      if (sub) {
        const removed = deps.storage.transactionSync(() => deps.entries.deleteById(sub));
        if (removed) deps.onDelete?.("entries", [sub]);
        return jsonResponse({ ok: 1, n: removed ? 1 : 0 });
      }
      const q = parseV1QueryParams(url.searchParams, 10_000);
      if (q.filters.length === 0) {
        throw new HttpError(400, "missing_filter", "Bulk DELETE requires at least one find[...] filter");
      }
      const removedIds = deps.storage.transactionSync(() => deps.entries.deleteByQuery(q.filters, q.count));
      if (removedIds.length > 0) deps.onDelete?.("entries", removedIds);
      return jsonResponse({ ok: 1, n: removedIds.length });
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- /api/v1/treatments ---
  if (head === "treatments") {
    const sub = segments[1];
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, "api:treatments:read");
      if (sub) {
        const doc = deps.treatments.getById(sub);
        return jsonResponse(doc ? [toV1Treatment(doc)] : []);
      }
      const q = parseV1QueryParams(url.searchParams, 100);
      assertQuerySecurity(q.filters, authCtx);
      q.maxScanRows = authCtx.method === "default" ? 2_000 : 5_000;
      return jsonResponse(deps.treatments.list(q).map(toV1Treatment));
    }
    if (method === "POST" || method === "PUT") {
      deps.auth.requirePermission(authCtx, method === "POST" ? "api:treatments:create" : "api:treatments:update");
      const { items, wasArray } = await parseDocumentPayload(request);
      assertBatchLimit(items);
      if (items.length === 0) return jsonResponse(wasArray ? [] : {});
      if (sub && items.length === 1 && !items[0]!._id) items[0]!._id = sub;
      const saved = deps.storage.transactionSync(() => deps.treatments.upsertBatch(items));
      deps.onMutation?.("treatments", saved);
      const out = saved.map(toV1Treatment);
      // Upstream v1 POST returns array for array input or array/object; returning array is accepted by AAPS/Loop/xDrip+
      return jsonResponse(method === "PUT" && !wasArray ? out[0] : out);
    }
    if (method === "DELETE") {
      deps.auth.requirePermission(authCtx, "api:treatments:delete");
      if (sub) {
        const removed = deps.storage.transactionSync(() => deps.treatments.deleteById(sub));
        if (removed) deps.onDelete?.("treatments", [sub]);
        return jsonResponse({ ok: 1, n: removed ? 1 : 0 });
      }
      const q = parseV1QueryParams(url.searchParams, 10_000);
      if (q.filters.length === 0) {
        throw new HttpError(400, "missing_filter", "Bulk DELETE requires at least one find[...] filter");
      }
      const removedIds = deps.storage.transactionSync(() => deps.treatments.deleteByQuery(q.filters, q.count));
      if (removedIds.length > 0) deps.onDelete?.("treatments", removedIds);
      return jsonResponse({ ok: 1, n: removedIds.length });
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- /api/v1/devicestatus ---
  if (head === "devicestatus") {
    const sub = segments[1];
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, "api:devicestatus:read");
      if (sub) {
        const doc = deps.devicestatus.getById(sub);
        return jsonResponse(doc ? [doc] : []);
      }
      const q = parseV1QueryParams(url.searchParams, 10);
      assertQuerySecurity(q.filters, authCtx);
      q.maxScanRows = authCtx.method === "default" ? 2_000 : 5_000;
      return jsonResponse(deps.devicestatus.list(q));
    }
    if (method === "POST" || method === "PUT") {
      deps.auth.requirePermission(authCtx, method === "POST" ? "api:devicestatus:create" : "api:devicestatus:update");
      const { items, wasArray } = await parseDocumentPayload(request);
      assertBatchLimit(items);
      if (items.length === 0) return jsonResponse(wasArray ? [] : {});
      const saved = deps.storage.transactionSync(() => deps.devicestatus.upsertBatch(items));
      deps.onMutation?.("devicestatus", saved);
      return jsonResponse(wasArray ? saved : saved[0]);
    }
    if (method === "DELETE") {
      deps.auth.requirePermission(authCtx, "api:devicestatus:delete");
      if (sub) {
        const removed = deps.storage.transactionSync(() => deps.devicestatus.deleteById(sub));
        if (removed) deps.onDelete?.("devicestatus", [sub]);
        return jsonResponse({ ok: 1, n: removed ? 1 : 0 });
      }
      const q = parseV1QueryParams(url.searchParams, 10_000);
      if (q.filters.length === 0) {
        throw new HttpError(400, "missing_filter", "Bulk DELETE requires at least one find[...] filter");
      }
      const removedIds = deps.storage.transactionSync(() => deps.devicestatus.deleteByQuery(q.filters, q.count));
      if (removedIds.length > 0) deps.onDelete?.("devicestatus", removedIds);
      return jsonResponse({ ok: 1, n: removedIds.length });
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- /api/v1/profile & /api/v1/profiles (plural used by Loop NightscoutKit.fetchProfiles) ---
  if (head === "profile" || head === "profiles") {
    const sub = segments[1];
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, "api:profile:read");
      if (sub === "current") {
        const cur = deps.profiles.current();
        return jsonResponse(cur ?? {});
      }
      if (sub) {
        const doc = deps.profiles.getById(sub);
        return jsonResponse(doc ? [doc] : []);
      }
      const q = parseV1QueryParams(url.searchParams, 100);
      assertQuerySecurity(q.filters, authCtx);
      return jsonResponse(q.filters.length > 0 ? deps.profiles.listFiltered(q) : deps.profiles.list(q.count, q.skip));
    }
    if (method === "POST" || method === "PUT") {
      deps.auth.requirePermission(authCtx, method === "POST" ? "api:profile:create" : "api:profile:update");
      const { items, wasArray } = await parseDocumentPayload(request);
      assertBatchLimit(items);
      if (items.length === 0) return jsonResponse([]);
      const saved = deps.storage.transactionSync(() => deps.profiles.upsertBatch(items));
      deps.onMutation?.("profile", saved);
      return jsonResponse(wasArray ? saved : saved[0]);
    }
    if (method === "DELETE") {
      deps.auth.requirePermission(authCtx, "api:profile:delete");
      if (sub) {
        const removed = deps.storage.transactionSync(() => deps.profiles.deleteById(sub));
        if (removed) deps.onDelete?.("profile", [sub]);
        return jsonResponse({ ok: 1, n: removed ? 1 : 0 });
      }
      throw new HttpError(400, "missing_id", "Profile delete requires an ID");
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- /api/v1/food, /api/v1/activity, /api/v1/settings ---
  if (head === "food" || head === "activity" || head === "settings") {
    const repo = head === "food" ? deps.food : head === "activity" ? deps.activity : deps.settings;
    const sub = segments[1];
    if (method === "GET" || method === "HEAD") {
      deps.auth.requirePermission(authCtx, `api:${head}:read`);
      if (sub) {
        const doc = repo.getById(sub);
        return jsonResponse(doc ? [doc] : []);
      }
      const q = parseV1QueryParams(url.searchParams, 100);
      assertQuerySecurity(q.filters, authCtx);
      q.maxScanRows = authCtx.method === "default" ? 2_000 : 5_000;
      return jsonResponse(repo.list(q));
    }
    if (method === "POST" || method === "PUT") {
      deps.auth.requirePermission(authCtx, `api:${head}:${method === "POST" ? "create" : "update"}`);
      const { items, wasArray } = await parseDocumentPayload(request);
      assertBatchLimit(items);
      if (items.length === 0) return jsonResponse([]);
      const saved = deps.storage.transactionSync(() => repo.upsertBatch(items));
      deps.onMutation?.(head, saved);
      return jsonResponse(wasArray ? saved : saved[0]);
    }
    if (method === "DELETE") {
      deps.auth.requirePermission(authCtx, `api:${head}:delete`);
      if (sub) {
        const removed = deps.storage.transactionSync(() => repo.deleteById(sub));
        if (removed) deps.onDelete?.(head, [sub]);
        return jsonResponse({ ok: 1, n: removed ? 1 : 0 });
      }
      const q = parseV1QueryParams(url.searchParams, 10_000);
      if (q.filters.length === 0) {
        throw new HttpError(400, "missing_filter", "Bulk DELETE requires at least one find[...] filter");
      }
      const removedIds = deps.storage.transactionSync(() => repo.deleteByQuery(q.filters, q.count));
      if (removedIds.length > 0) deps.onDelete?.(head, removedIds);
      return jsonResponse({ ok: 1, n: removedIds.length });
    }
    throw new HttpError(405, "method_not_allowed", "Method not allowed");
  }

  // --- /api/v1/yoyi/suger-rgb/* (Admin-only Suger RGB hardware lamp management) ---
  if (head === "yoyi" && (segments[1] ?? "").toLowerCase() === "suger-rgb") {
    deps.auth.requirePermission(authCtx, "admin");
    if (!deps.sugerRgb || !deps.sugerRgbRealtime) {
      throw new HttpError(501, "suger_rgb_unavailable", "Suger RGB manager is not configured");
    }
    const resource = (segments[2] ?? "").toLowerCase();

    // GET /api/v1/yoyi/suger-rgb/devices
    if (resource === "devices" && !segments[3]) {
      if (method !== "GET" && method !== "HEAD") {
        throw new HttpError(405, "method_not_allowed", "Method not allowed");
      }
      const onlineIds = deps.sugerRgbRealtime.getOnlineIds();
      const existingSubj = findSugerRgbSubject(deps.auth);
      const tokenInfo = existingSubj ? buildSugerRgbTokenInfo(existingSubj, url.origin) : null;
      const devices = deps.sugerRgb.listDevices().map((d) => toPublicDevice(d, onlineIds.has(d.deviceId)));
      return jsonResponse({
        status: "ok",
        maxDevices: MAX_SUGER_RGB_DEVICES,
        hasToken: tokenInfo !== null,
        tokenInfo,
        devices,
      });
    }

    // POST /api/v1/yoyi/suger-rgb/token
    if (resource === "token" && !segments[3]) {
      if (method !== "POST") {
        throw new HttpError(405, "method_not_allowed", "Method not allowed");
      }
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const rotate = body.rotate === true;
      const issued = ensureSugerRgbToken(deps.auth, url.origin, {
        rotate,
        onRevoked: (subjectId) => deps.sugerRgbRealtime?.onAuthRevoked({ subjectId }),
      });
      return jsonResponse({
        status: "ok",
        ...issued,
      });
    }

    // /api/v1/yoyi/suger-rgb/devices/:deviceId[/cmd]
    if (resource === "devices" && segments[3]) {
      const deviceId = segments[3].trim();
      if (!isValidDeviceId(deviceId)) {
        throw new HttpError(400, "invalid_device_id", "deviceId must be a 12-character lowercase hex string");
      }
      const action = (segments[4] ?? "").toLowerCase();

      // POST /api/v1/yoyi/suger-rgb/devices/:deviceId/cmd
      if (action === "cmd") {
        if (method !== "POST") {
          throw new HttpError(405, "method_not_allowed", "Method not allowed");
        }
        const existing = deps.sugerRgb.getDevice(deviceId);
        if (!existing) {
          throw new HttpError(404, "device_not_found", `Suger RGB device not found: ${deviceId}`);
        }
        const { items } = await parseDocumentPayload(request);
        const body = items[0] ?? {};
        if (!isValidLampCommand(body.cmd)) {
          throw new HttpError(400, "invalid_cmd", "cmd must be one of: identify, snooze, unsnooze");
        }
        let minutes: number | undefined;
        if (body.cmd === "snooze" && body.minutes !== undefined && body.minutes !== null && body.minutes !== "") {
          const parsedMin = Number(body.minutes);
          if (!Number.isFinite(parsedMin) || parsedMin < 1 || parsedMin > 120) {
            throw new HttpError(400, "invalid_minutes", "minutes must be between 1 and 120");
          }
          minutes = Math.round(parsedMin);
        }
        const sent = deps.sugerRgbRealtime.sendCmd(deviceId, body.cmd, minutes);
        if (!sent) {
          return jsonResponse({ ok: false, offline: true, deviceId, cmd: body.cmd });
        }
        return jsonResponse({
          ok: true,
          offline: false,
          deviceId,
          cmd: body.cmd,
          ...(minutes !== undefined ? { minutes } : {}),
        });
      }

      if (action) {
        throw new HttpError(404, "not_found", `Unknown Suger RGB device action: ${action}`);
      }

      // PUT /api/v1/yoyi/suger-rgb/devices/:deviceId
      if (method === "PUT") {
        const { items } = await parseDocumentPayload(request);
        const body = items[0] ?? {};
        const updated = deps.sugerRgb.updateDevice(deviceId, {
          ...(Object.prototype.hasOwnProperty.call(body, "name") ? { name: body.name } : {}),
          ...(Object.prototype.hasOwnProperty.call(body, "config") ? { config: body.config } : {}),
        });
        if (!updated) {
          throw new HttpError(404, "device_not_found", `Suger RGB device not found: ${deviceId}`);
        }
        const pushed = updated.configChanged
          ? deps.sugerRgbRealtime.pushConfig(updated.device)
          : false;
        const online = deps.sugerRgbRealtime.getOnlineIds().has(deviceId);
        return jsonResponse({
          status: "ok",
          device: toPublicDevice(updated.device, online),
          configChanged: updated.configChanged,
          pushed,
        });
      }

      // DELETE /api/v1/yoyi/suger-rgb/devices/:deviceId
      if (method === "DELETE") {
        const removed = deps.sugerRgb.deleteDevice(deviceId);
        if (!removed) {
          throw new HttpError(404, "device_not_found", `Suger RGB device not found: ${deviceId}`);
        }
        deps.sugerRgbRealtime.onDeviceDeleted(deviceId);
        return jsonResponse({ ok: true, removed: 1, deviceId });
      }

      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    throw new HttpError(404, "not_found", `Unknown Suger RGB endpoint: ${url.pathname}`);
  }

  throw new HttpError(404, "not_found", `Unknown API v1 endpoint: ${url.pathname}`);
}
