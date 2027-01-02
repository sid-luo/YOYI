/**
 * Full Nightscout API v2 implementation:
 * - GET  /api/v2/properties[/:csvList]
 * - GET  /api/v2/ddata[/:at]
 * - GET  /api/v2/authorization/request/:accessToken
 * - GET/POST/PUT/DELETE /api/v2/authorization/roles[/:name]
 * - GET/POST/PUT/DELETE /api/v2/authorization/subjects[/:id]
 * - GET  /api/v2/notifications
 */

import type { AuthService } from "../auth/auth-service";
import { hasPermission } from "../auth/shiro";
import {
  type ConnectorConfig,
  type UpstreamConnectorService,
  sanitizeConnectorConfig,
} from "../connectors/upstream-sync";
import { type AlertConfig, type AlertEngine, type AlertGroup, sanitizeAlertConfig } from "../domain/alerts";
import { computeProperties } from "../domain/pills";
import {
  type MaintenanceConfig,
  type MaintenanceService,
  type QuotaMeter,
  buildSystemQuotaReport,
} from "../domain/quota-and-maintenance";
import { computeGlucoseReport } from "../domain/reports";
import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository } from "../store/entries-repo";
import type { GenericDocumentsRepository, ProfilesRepository } from "../store/generic-repo";
import type { TreatmentsRepository } from "../store/treatments-repo";
import type { AuthContext, CollectionName, StoreEnvSnapshot } from "../types";
import { parseTimestampMs } from "../utils/helpers";
import { HttpError, detectFormat, jsonResponse, parseDocumentPayload, safeDecodeSegment } from "./http-utils";
import {
  type MigratableCollection,
  importBatchIntoRepos,
  probeRemoteNightscout,
  pullRemoteBatch,
} from "./migration";

export interface ApiV2Deps {
  auth: AuthService;
  entries: EntriesRepository;
  treatments: TreatmentsRepository;
  devicestatus: DeviceStatusRepository;
  profiles: ProfilesRepository;
  food: GenericDocumentsRepository;
  alerts: AlertEngine;
  connector: UpstreamConnectorService;
  quotaMeter: QuotaMeter;
  maintenance: MaintenanceService;
  storage: DurableObjectStorage;
  sql: SqlStorage;
  env: StoreEnvSnapshot;
  externalFetch?: typeof fetch;
  onMutation?: (collection: CollectionName, saved: readonly Record<string, unknown>[]) => void;
  onAck?: (group: AlertGroup | "all", silenceMs: number) => void;
  onScheduleAlarm?: () => void;
  onAuthRevoked?: (opts: { subjectId?: string; anonymousOnly?: boolean }) => void;
}

const DEFAULT_PROPERTIES = [
  "bgnow", "delta", "direction", "timeago",
  "iob", "cob", "cage", "sage", "iage", "bage",
  "upbat", "pump", "openaps", "loop", "dbsize", "profile",
];

export async function handleApiV2(
  request: Request,
  url: URL,
  deps: ApiV2Deps,
  authCtx: AuthContext,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const { basePath } = detectFormat(url.pathname, request.headers.get("accept"));
  const rel = basePath.replace(/^\/api\/v2\/?/i, "").replace(/\/+$/, "");
  const segments = rel ? rel.split("/").map(safeDecodeSegment) : [];
  const head = (segments[0] ?? "").toLowerCase();

  // --- GET /api/v2/properties[/:keys] ---
  if (head === "properties") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    deps.auth.requirePermission(authCtx, "api:entries:read");
    const rawKeys = segments[1];
    const rawRequested = rawKeys
      ? rawKeys.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean)
      : DEFAULT_PROPERTIES;
    // Enforce per-collection read permissions so a narrow token cannot read treatments/profiles/devicestatus
    const canTr = hasPermission(authCtx.permissions, "api:treatments:read");
    const canDs = hasPermission(authCtx.permissions, "api:devicestatus:read");
    const canProf = hasPermission(authCtx.permissions, "api:profile:read");
    const requested = rawRequested.filter((k) => {
      if (k === "cage" || k === "sage" || k === "iage" || k === "bage") return canTr;
      if (k === "iob" || k === "cob") return canTr || canDs;
      if (k === "upbat" || k === "pump" || k === "openaps" || k === "loop") return canDs;
      if (k === "profile") return canProf;
      return true;
    });
    const props = computeProperties(
      {
        entries: deps.entries,
        treatments: deps.treatments,
        devicestatus: deps.devicestatus,
        profiles: deps.profiles,
        sql: deps.sql,
        env: deps.env,
      },
      requested,
    );
    return jsonResponse(props);
  }

  // --- GET /api/v2/ddata[/:at] ---
  if (head === "ddata") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    deps.auth.requirePermission(authCtx, "api:entries:read");
    const atMs = (segments[1] ? parseTimestampMs(segments[1]) : null) ?? Date.now();
    const since48h = atMs - 48 * 3600_000;

    const sgvs = deps.entries.list({
      filters: [
        { field: "type", op: "eq", value: "sgv" },
        { field: "date", op: "gte", value: since48h },
        { field: "date", op: "lte", value: atMs },
      ],
      count: 600,
      skip: 0,
    });
    const mbgs = deps.entries.latestNonSgv("mbg", 20);
    const cals = deps.entries.latestNonSgv("cal", 10);
    const treatments = hasPermission(authCtx.permissions, "api:treatments:read")
      ? deps.treatments.list({
          filters: [
            { field: "mills", op: "gte", value: since48h },
            { field: "mills", op: "lte", value: atMs },
          ],
          count: 500,
          skip: 0,
        })
      : [];
    const devicestatus = hasPermission(authCtx.permissions, "api:devicestatus:read")
      ? deps.devicestatus.list({
          filters: [
            { field: "mills", op: "gte", value: atMs - 24 * 3600_000 },
            { field: "mills", op: "lte", value: atMs },
          ],
          count: 100,
          skip: 0,
        })
      : [];
    const profiles = hasPermission(authCtx.permissions, "api:profile:read") ? deps.profiles.list(20, 0) : [];
    const food = hasPermission(authCtx.permissions, "api:food:read")
      ? deps.food.list({ filters: [], count: 100, skip: 0 })
      : [];

    return jsonResponse({
      sgvs,
      treatments,
      mbgs,
      cals,
      profiles,
      devicestatus,
      food,
      activity: [],
      dbstats: { size: deps.sql.databaseSize },
      lastUpdated: atMs,
    });
  }

  // --- /api/v2/authorization/* ---
  if (head === "authorization") {
    const resource = (segments[1] ?? "").toLowerCase();

    // GET /api/v2/authorization/request (header-based, keeps secrets out of URL logs!)
    // GET /api/v2/authorization/request/:accessToken (Nightscout v3 / AAPS compatibility)
    if (resource === "request") {
      if (method !== "GET" && method !== "HEAD" && method !== "POST") {
        throw new HttpError(405, "method_not_allowed", "Method not allowed");
      }
      if (segments[2]) {
        const issued = await deps.auth.issueJwt(segments[2], deps.env, 8 * 3600, request);
        return jsonResponse(issued);
      }
      const issued = await deps.auth.issueJwtFromContext(authCtx, deps.env);
      return jsonResponse(issued);
    }

    // GET /api/v2/authorization/debug/check/:permission -> 200 if current token has permission, 401 otherwise
    if (resource === "debug" && (segments[1 + 1] ?? "").toLowerCase() === "check" && segments[3]) {
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
      const permission = segments.slice(3).join("/");
      const granted = hasPermission(authCtx.permissions, permission);
      if (!granted) {
        return jsonResponse(
          { status: 401, permission, granted: false, message: `Missing permission: ${permission}` },
          401,
        );
      }
      return jsonResponse({ status: 200, permission, granted: true }, 200);
    }

    // Roles management (admin only):
    // - Built-in roles are immutable and returned without `_id` (matching Nightscout 15.0.9 & AAPS NSAuthRole).
    // - Custom roles (e.g. AAPS 4.0.2 `aaps-client`) are stored in SQLite and returned with a stable `_id`.
    if (resource === "roles") {
      deps.auth.requirePermission(authCtx, "admin:roles");
      if (method === "GET" || method === "HEAD") {
        return jsonResponse(
          deps.auth.listRoles().map((r) =>
            r.builtin
              ? { name: r.name, permissions: r.permissions, notes: r.notes }
              : {
                  _id: r._id,
                  name: r.name,
                  permissions: r.permissions,
                  notes: r.notes,
                  created: new Date(r.createdMs).toISOString(),
                },
          ),
        );
      }
      if (method === "POST" || method === "PUT") {
        const { items } = await parseDocumentPayload(request);
        const body = items[0];
        if (!body || typeof body.name !== "string") {
          throw new HttpError(400, "invalid_role", "Role name is required");
        }
        const permissions = Array.isArray(body.permissions)
          ? body.permissions.filter((p): p is string => typeof p === "string")
          : [];
        const notes = typeof body.notes === "string" ? body.notes : "";
        const targetId =
          typeof body._id === "string" && body._id.trim().length > 0
            ? body._id.trim()
            : segments[2];
        const saved = deps.auth.upsertRole(body.name, permissions, notes, targetId);
        return jsonResponse(
          {
            _id: saved._id,
            name: saved.name,
            permissions: saved.permissions,
            notes: saved.notes,
            created: new Date(saved.createdMs).toISOString(),
          },
          method === "POST" && saved.created ? 201 : 200,
        );
      }
      if (method === "DELETE" && segments[2]) {
        const removed = deps.auth.deleteRole(segments[2]);
        return jsonResponse({ ok: removed ? 1 : 0 }, removed ? 200 : 404);
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    // Subjects (Access Tokens) management (admin only)
    if (resource === "subjects") {
      deps.auth.requirePermission(authCtx, "admin:subjects");
      if (method === "GET" || method === "HEAD") {
        return jsonResponse(deps.auth.listSubjects().map((s) => ({
          _id: s.id,
          id: s.id,
          name: s.name,
          roles: s.roles,
          notes: s.notes,
          created: new Date(s.createdMs).toISOString(),
          accessToken: `${s.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "token"}-${s.accessSecret}`,
        })));
      }
      if (method === "POST") {
        const { items } = await parseDocumentPayload(request);
        const body = items[0];
        if (!body || typeof body.name !== "string") {
          throw new HttpError(400, "invalid_subject", "Subject name is required");
        }
        const roles = Array.isArray(body.roles)
          ? body.roles.filter((r): r is string => typeof r === "string")
          : ["readable"];
        const notes = typeof body.notes === "string" ? body.notes : "";
        const { subject, accessToken } = deps.auth.createSubject(body.name, roles, notes);
        return jsonResponse({
          _id: subject.id,
          id: subject.id,
          name: subject.name,
          roles: subject.roles,
          notes: subject.notes,
          accessToken,
        }, 201);
      }
      if (method === "DELETE" && segments[2]) {
        const removed = deps.auth.deleteSubject(segments[2]);
        if (removed) {
          deps.onAuthRevoked?.({ subjectId: segments[2] });
        }
        return jsonResponse({ ok: removed ? 1 : 0 }, removed ? 200 : 404);
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }
  }

  // --- /api/v2/notifications/* ---
  if (head === "notifications") {
    const action = (segments[1] ?? "").toLowerCase();

    if (action === "" && (method === "GET" || method === "HEAD")) {
      deps.auth.requirePermission(authCtx, "api:entries:read");
      const state = deps.alerts.getState();
      return jsonResponse({
        status: "ok",
        active: Object.values(state.active),
        snoozedUntil: state.snoozedUntil,
        history: state.history,
      });
    }

    if (action === "loop" && method === "POST") {
      deps.auth.requirePermission(authCtx, "api:treatments:create");
      return jsonResponse(
        {
          status: 501,
          code: "loop_apns_not_configured",
          message: "Loop remote APNs push notifications require Apple APNs credentials which are not configured on this server.",
        },
        501,
      );
    }

    if (action === "ack" && method === "POST") {
      deps.auth.requirePermission(authCtx, "api:treatments:create");
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const group = (typeof body.group === "string" && body.group ? body.group : "all") as AlertGroup | "all";
      const silenceMs = typeof body.silenceTime === "number" && body.silenceTime > 0
        ? body.silenceTime
        : typeof body.minutes === "number" && body.minutes > 0
          ? body.minutes * 60_000
          : 30 * 60_000;
      const state = deps.alerts.acknowledge(group, silenceMs);
      deps.onAck?.(group, silenceMs);
      return jsonResponse({ status: "ok", snoozedUntil: state.snoozedUntil });
    }

    if (action === "config") {
      deps.auth.requirePermission(authCtx, "admin:notifications");
      if (method === "GET" || method === "HEAD") {
        return jsonResponse(sanitizeAlertConfig(deps.alerts.getConfig(deps.env)));
      }
      if (method === "PUT" || method === "POST") {
        const { items } = await parseDocumentPayload(request);
        const body = (items[0] ?? {}) as Partial<AlertConfig>;
        const saved = deps.alerts.saveConfig(body, deps.env);
        if (!saved.enabled) {
          deps.onAck?.("all", 0);
        }
        deps.onScheduleAlarm?.();
        return jsonResponse(sanitizeAlertConfig(saved));
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    if (action === "test" && method === "POST") {
      deps.auth.requirePermission(authCtx, "admin:notifications");
      const config = deps.alerts.getConfig(deps.env);
      const testAlert = {
        id: `test:${Date.now()}`,
        group: "high" as const,
        level: 1 as const,
        title: "YOYI 测试通知",
        message: "恭喜！您的 YOYI 告警推送渠道已成功联通。",
        triggeredAt: Date.now(),
      };
      const results = await deps.alerts.dispatchAlert(testAlert, config, deps.env.CUSTOM_TITLE);
      return jsonResponse({ status: "ok", results });
    }

    throw new HttpError(404, "not_found", `Unknown notifications endpoint: ${url.pathname}`);
  }

  // --- GET /api/v2/reports/summary?days=14&tzOffset=480 ---
  if (head === "reports") {
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed", "Method not allowed");
    deps.auth.requirePermission(authCtx, "api:entries:read");

    const now = Date.now();
    const daysRaw = Number(url.searchParams.get("days") ?? "14");
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(daysRaw, 90) : 14;
    const toMs = parseTimestampMs(url.searchParams.get("to")) ?? now;
    const fromMs = parseTimestampMs(url.searchParams.get("from")) ?? (toMs - days * 86_400_000);
    const tzRaw = Number(url.searchParams.get("tzOffset") ?? "0");
    const tzOffsetMin = Number.isFinite(tzRaw) ? Math.max(-720, Math.min(840, Math.trunc(tzRaw))) : 0;

    // SQLite 5-min bucketed SGV query handles both 5-min & 1-min CGMs up to 90 days
    // without truncation, within CF Free 10 ms CPU budget, and with accurate activePct!
    const entries = deps.entries.listReportSgvsBucketed(fromMs, toMs);
    const treatments = hasPermission(authCtx.permissions, "api:treatments:read")
      ? deps.treatments.list({
          filters: [
            { field: "mills", op: "gte", value: fromMs },
            { field: "mills", op: "lte", value: toMs },
          ],
          count: 5_000,
          skip: 0,
        })
      : [];

    const summary = computeGlucoseReport(entries, treatments, {
      fromMs,
      toMs,
      tzOffsetMin,
      low: deps.env.BG_TARGET_BOTTOM,
      high: deps.env.BG_TARGET_TOP,
      veryLow: deps.env.BG_LOW,
      veryHigh: deps.env.BG_HIGH,
    });
    return jsonResponse(summary);
  }

  // --- /api/v2/connectors/* (Dexcom Share & LibreLinkUp cloud sync, admin only) ---
  if (head === "connectors") {
    deps.auth.requirePermission(authCtx, "admin:connectors");
    const action = (segments[1] ?? "").toLowerCase();

    if ((action === "" || action === "config") && (method === "GET" || method === "HEAD")) {
      return jsonResponse({
        config: sanitizeConnectorConfig(deps.connector.getConfig()),
        status: deps.connector.getStatus(),
      });
    }

    if (action === "config" && (method === "PUT" || method === "POST")) {
      const { items } = await parseDocumentPayload(request);
      const body = (items[0] ?? {}) as Partial<ConnectorConfig>;
      const saved = deps.connector.saveConfig(body);
      deps.onScheduleAlarm?.();
      return jsonResponse({
        config: sanitizeConnectorConfig(saved),
        status: deps.connector.getStatus(),
      });
    }

    if (action === "sync" && method === "POST") {
      const res = await deps.connector.runSync(deps.entries, deps.storage, deps.externalFetch ?? fetch);
      if (res.saved.length > 0) {
        deps.onMutation?.("entries", res.saved);
      }
      deps.onScheduleAlarm?.();
      return jsonResponse({
        ok: res.ok,
        fetched: res.fetched,
        inserted: res.inserted,
        ...(res.error ? { error: res.error } : {}),
        status: deps.connector.getStatus(),
      }, res.ok ? 200 : 502);
    }

    throw new HttpError(404, "not_found", `Unknown connectors endpoint: ${url.pathname}`);
  }

  // --- /api/v2/migration/* (Standalone legacy Nightscout / NSCF migration, admin only) ---
  if (head === "migration") {
    deps.auth.requirePermission(authCtx, "admin:migration");
    const action = (segments[1] ?? "").toLowerCase();
    const MIG_COLS = new Set<string>(["entries", "treatments", "devicestatus", "profile", "food"]);

    if (action === "probe" && method === "POST") {
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const result = await probeRemoteNightscout(
        {
          sourceUrl: String(body.sourceUrl ?? ""),
          ...(typeof body.sourceSecret === "string" ? { sourceSecret: body.sourceSecret } : {}),
          ...(typeof body.sourceToken === "string" ? { sourceToken: body.sourceToken } : {}),
        },
        deps.externalFetch ?? fetch,
      );
      return jsonResponse(result);
    }

    if (action === "pull-batch" && method === "POST") {
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const colRaw = String(body.collection ?? "entries").toLowerCase();
      if (!MIG_COLS.has(colRaw)) throw new HttpError(400, "invalid_collection", `Unsupported collection: ${colRaw}`);
      const beforeMs = typeof body.beforeMs === "number" && Number.isFinite(body.beforeMs) ? body.beforeMs : undefined;
      const batchSize = typeof body.batchSize === "number" && Number.isFinite(body.batchSize) ? body.batchSize : 500;
      const result = await pullRemoteBatch(
        {
          sourceUrl: String(body.sourceUrl ?? ""),
          ...(typeof body.sourceSecret === "string" ? { sourceSecret: body.sourceSecret } : {}),
          ...(typeof body.sourceToken === "string" ? { sourceToken: body.sourceToken } : {}),
          collection: colRaw as MigratableCollection,
          ...(beforeMs !== undefined ? { beforeMs } : {}),
          batchSize,
        },
        {
          entries: deps.entries,
          treatments: deps.treatments,
          devicestatus: deps.devicestatus,
          profiles: deps.profiles,
          food: deps.food,
          storage: deps.storage,
        },
        deps.externalFetch ?? fetch,
      );
      return jsonResponse(result);
    }

    if (action === "import-json" && method === "POST") {
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const colRaw = String(body.collection ?? "entries").toLowerCase();
      if (!MIG_COLS.has(colRaw)) throw new HttpError(400, "invalid_collection", `Unsupported collection: ${colRaw}`);
      const docs = Array.isArray(body.documents)
        ? body.documents.filter((x): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x))
        : [];
      const stats = importBatchIntoRepos(
        {
          entries: deps.entries,
          treatments: deps.treatments,
          devicestatus: deps.devicestatus,
          profiles: deps.profiles,
          food: deps.food,
          storage: deps.storage,
        },
        colRaw as MigratableCollection,
        docs,
      );
      return jsonResponse({ collection: colRaw, total: docs.length, ...stats });
    }

    throw new HttpError(404, "not_found", `Unknown migration endpoint: ${url.pathname}`);
  }

  // --- /api/v2/system/* (CF Free-tier Quota Self-Check & Safe devicestatus Pruning) ---
  if (head === "system") {
    const action = (segments[1] ?? "").toLowerCase();

    if (action === "privacy") {
      if (method === "GET" || method === "HEAD") {
        const mode = deps.auth.getPrivacyMode(deps.env);
        return jsonResponse({
          mode,
          authDefaultRoles: deps.auth.getDefaultRoles(deps.env),
        });
      }
      if (method === "PUT" || method === "POST") {
        deps.auth.requirePermission(authCtx, "admin");
        const { items } = await parseDocumentPayload(request);
        const body = (items[0] ?? {}) as { mode?: string };
        if (body.mode !== "public" && body.mode !== "private") {
          throw new HttpError(400, "invalid_privacy_mode", "mode must be 'public' or 'private'");
        }
        const saved = deps.auth.setPrivacyMode(body.mode);
        if (saved === "private") {
          deps.onAuthRevoked?.({ anonymousOnly: true });
        }
        return jsonResponse({
          mode: saved,
          authDefaultRoles: deps.auth.getDefaultRoles(deps.env),
        });
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    if (action === "quota" && (method === "GET" || method === "HEAD")) {
      deps.auth.requirePermission(authCtx, "admin:system");
      const report = buildSystemQuotaReport(
        deps.sql,
        deps.devicestatus,
        deps.quotaMeter,
        deps.maintenance,
      );
      return jsonResponse(report);
    }

    if (action === "maintenance") {
      deps.auth.requirePermission(authCtx, "admin:maintenance");
      if (method === "GET" || method === "HEAD") {
        return jsonResponse({
          config: deps.maintenance.getConfig(),
          status: deps.maintenance.getStatus(),
          nextAutoPruneAt: deps.maintenance.nextAutoPruneAt(),
        });
      }
      if (method === "PUT" || method === "POST") {
        const { items } = await parseDocumentPayload(request);
        const body = (items[0] ?? {}) as Partial<MaintenanceConfig>;
        const saved = deps.maintenance.saveConfig(body);
        deps.onScheduleAlarm?.();
        return jsonResponse({
          config: saved,
          status: deps.maintenance.getStatus(),
          nextAutoPruneAt: deps.maintenance.nextAutoPruneAt(),
        });
      }
      throw new HttpError(405, "method_not_allowed", "Method not allowed");
    }

    if (action === "prune-devicestatus" && method === "POST") {
      deps.auth.requirePermission(authCtx, "admin:maintenance");
      const { items } = await parseDocumentPayload(request);
      const body = items[0] ?? {};
      const dryRun = body.dryRun === true;
      const retentionDays = typeof body.retentionDays === "number" ? body.retentionDays : undefined;
      const maxDelete = typeof body.maxDelete === "number" ? body.maxDelete : undefined;
      const result = deps.maintenance.runDeviceStatusPrune(deps.devicestatus, {
        mode: "manual",
        dryRun,
        ...(retentionDays !== undefined ? { retentionDays } : {}),
        ...(maxDelete !== undefined ? { maxDelete } : {}),
      });
      return jsonResponse(result);
    }

    throw new HttpError(404, "not_found", `Unknown system endpoint: ${url.pathname}`);
  }

  throw new HttpError(404, "not_found", `Unknown API v2 endpoint: ${url.pathname}`);
}
