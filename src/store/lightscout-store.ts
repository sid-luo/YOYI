import { DurableObject } from "cloudflare:workers";
import { AuthError, AuthService } from "../auth/auth-service";
import { HttpError, corsHeaders, jsonResponse } from "../api/http-utils";
import { handlePebble } from "../api/pebble";
import {
  type PollingSessionStore,
  type SocketAttachment,
  acceptRealtimeWebSocket,
  broadcastAlertEvents,
  broadcastDataUpdate,
  closeDuplicateLampSockets,
  disconnectRevokedSockets,
  disconnectSugerRgbDevice,
  getOnlineSugerRgbDeviceIds,
  handleRealtimeClose,
  handleRealtimeMessage,
  sendFrameToSugerRgbDevice,
} from "../api/realtime";
import { handleApiV1 } from "../api/v1";
import { handleApiV2 } from "../api/v2";
import { handleApiV3 } from "../api/v3";
import { UpstreamConnectorService } from "../connectors/upstream-sync";
import {
  AlertEngine,
  type AlertGroup,
  evaluateGlucoseAlerts,
  evaluateStaleAlert,
} from "../domain/alerts";
import { computeProperties } from "../domain/pills";
import { MaintenanceService, QuotaMeter } from "../domain/quota-and-maintenance";
import {
  MAX_SUGER_RGB_DEVICES,
  SugerRgbRegistry,
  buildLampAckFrame,
  buildLampCmdFrame,
  buildLampConfigFrame,
  buildLampGlucoseFrame,
  isValidDeviceId,
  isValidVariant,
} from "../domain/suger-rgb";
import { type CollectionName, type EntryDoc, type Env, extractEnvSnapshot } from "../types";
import { DeviceStatusRepository } from "./devicestatus-repo";
import { EntriesRepository } from "./entries-repo";
import { GenericDocumentsRepository, ProfilesRepository } from "./generic-repo";
import { MonotonicClock, ensureSchemaAndLoadMeta } from "./schema";
import { TreatmentsRepository } from "./treatments-repo";

export class LightscoutStore extends DurableObject<Env> {
  readonly clock: MonotonicClock;
  readonly auth: AuthService;
  readonly entries: EntriesRepository;
  readonly treatments: TreatmentsRepository;
  readonly devicestatus: DeviceStatusRepository;
  readonly profiles: ProfilesRepository;
  readonly food: GenericDocumentsRepository;
  readonly activity: GenericDocumentsRepository;
  readonly settings: GenericDocumentsRepository;
  readonly alerts: AlertEngine;
  readonly connector: UpstreamConnectorService;
  readonly quotaMeter: QuotaMeter;
  readonly maintenance: MaintenanceService;
  readonly sugerRgb: SugerRgbRegistry;
  private readonly pollingSessions: PollingSessionStore = new Map();
  private lastScheduledAlarmMs: number | null = null;
  /** Optional custom fetch override for unit tests inspecting outbound pushes, connectors & migrations */
  alertFetch: typeof fetch = (...args) => fetch(...args);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.quotaMeter = new QuotaMeter();
    this.quotaMeter.attachToSql(ctx.storage.sql);
    // Single-query cold-boot hydration: 0 DDL statements & 1 SELECT loads schema_version + all module configs!
    const preloadedMeta = ensureSchemaAndLoadMeta(ctx.storage.sql);
    this.quotaMeter.flushCursors();
    // Cloudflare Hibernation AutoResponse: answers `/ws` "ping" -> "pong" at the edge
    // with 0 DO wakeups, 0 CPU, and 0 SQLite writes!
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));

    this.clock = new MonotonicClock();
    this.auth = new AuthService(ctx.storage.sql, preloadedMeta);
    this.entries = new EntriesRepository(ctx.storage.sql, this.clock);
    this.treatments = new TreatmentsRepository(ctx.storage.sql, this.clock);
    this.devicestatus = new DeviceStatusRepository(ctx.storage.sql, this.clock);
    this.profiles = new ProfilesRepository(ctx.storage.sql, this.clock);
    this.food = new GenericDocumentsRepository(ctx.storage.sql, this.clock, "food");
    this.activity = new GenericDocumentsRepository(ctx.storage.sql, this.clock, "activity");
    this.settings = new GenericDocumentsRepository(ctx.storage.sql, this.clock, "settings");
    this.alerts = new AlertEngine(ctx.storage.sql, preloadedMeta);
    this.connector = new UpstreamConnectorService(ctx.storage.sql, preloadedMeta);
    this.maintenance = new MaintenanceService(ctx.storage.sql, preloadedMeta);
    this.sugerRgb = new SugerRgbRegistry(ctx.storage.sql, preloadedMeta);
  }

  private scheduleNextAlarm(nowMs = Date.now(), knownLatestSgvDateMs?: number): void {
    const envSnap = extractEnvSnapshot(this.env);
    const alertCfg = this.alerts.getConfig(envSnap);
    const connCfg = this.connector.getConfig();
    let nextAt: number | null = null;

    if (connCfg.enabled && connCfg.provider !== "none" && connCfg.username && connCfg.password) {
      const connNext = nowMs + Math.max(1, connCfg.intervalMins) * 60_000;
      nextAt = nextAt === null ? connNext : Math.min(nextAt, connNext);
    }

    if (alertCfg.enabled && alertCfg.staleEnabled && alertCfg.channels.some((c) => c.enabled)) {
      const latestDate = knownLatestSgvDateMs ?? this.entries.list({ filters: [{ field: "type", op: "eq", value: "sgv" }], count: 1, skip: 0 })[0]?.date;
      if (typeof latestDate === "number") {
        const warnAt = latestDate + Math.max(5, alertCfg.staleWarnMins) * 60_000;
        const urgentAt = latestDate + Math.max(alertCfg.staleWarnMins, alertCfg.staleUrgentMins) * 60_000;
        const staleNext = warnAt > nowMs ? warnAt : urgentAt > nowMs ? urgentAt : null;
        if (staleNext !== null) {
          nextAt = nextAt === null ? staleNext : Math.min(nextAt, staleNext);
        }
      }
    }

    const maintNext = this.maintenance.nextAutoPruneAt(nowMs);
    if (maintNext !== null) {
      const target = Math.max(nowMs + 60_000, maintNext);
      nextAt = nextAt === null ? target : Math.min(nextAt, target);
    }

    if (nextAt !== null && (this.lastScheduledAlarmMs === null || Math.abs(nextAt - this.lastScheduledAlarmMs) > 5_000 || this.lastScheduledAlarmMs <= nowMs)) {
      const desiredAt = nextAt;
      this.lastScheduledAlarmMs = desiredAt;
      // Avoid redundant setAlarm writes across 5-min cold wakeups when an identical alarm is already set,
      // while still pushing stale-data watchdogs forward whenever a fresh reading arrives!
      this.ctx.waitUntil((async () => {
        const existing = await this.ctx.storage.getAlarm();
        if (existing !== null && existing > nowMs && Math.abs(existing - desiredAt) <= 5_000) {
          this.lastScheduledAlarmMs = existing;
          return;
        }
        await this.ctx.storage.setAlarm(desiredAt);
      })());
    }
  }

  private buildRealtimeSnapshot(allowedCollections?: readonly CollectionName[]) {
    const envSnap = extractEnvSnapshot(this.env);
    const now = Date.now();
    const can = (c: CollectionName) => !allowedCollections || allowedCollections.includes(c);
    const propKeys: string[] = [];
    if (can("entries")) propKeys.push("bgnow", "delta", "direction", "timeago");
    if (can("treatments") || can("devicestatus")) propKeys.push("iob", "cob");
    if (can("treatments")) propKeys.push("cage", "sage");
    if (can("devicestatus")) propKeys.push("upbat");
    propKeys.push("dbsize");
    return {
      sgvs: can("entries") ? this.entries.list({ filters: [{ field: "type", op: "eq", value: "sgv" }], count: 288, skip: 0 }) : [],
      treatments: can("treatments") ? this.treatments.list({ filters: [{ field: "mills", op: "gte", value: now - 48 * 3600_000 }], count: 200, skip: 0 }) : [],
      devicestatus: can("devicestatus") ? this.devicestatus.list({ filters: [], count: 10, skip: 0 }) : [],
      profiles: can("profile") ? this.profiles.list(10, 0) : [],
      properties: computeProperties(
        {
          entries: this.entries,
          treatments: this.treatments,
          devicestatus: this.devicestatus,
          profiles: this.profiles,
          sql: this.ctx.storage.sql,
          env: envSnap,
        },
        propKeys,
        now,
      ),
      activeAlerts: can("entries") ? Object.values(this.alerts.getState().active) : [],
      lastUpdated: now,
    };
  }

  /**
   * Select the minimal set of dashboard properties actually affected by a mutation.
   * Keeps plain CGM screens ultra-light (<3 SQL reads on SGV push) while preserving
   * instant full-fidelity updates for closed-loop (AAPS / Loop / Trio) devices.
   */
  private selectMutationPropertyKeys(
    collection: CollectionName,
    docs: readonly Record<string, unknown>[],
    isDelete: boolean,
  ): string[] | null {
    if (collection === "entries") {
      return ["bgnow", "delta", "direction", "timeago"];
    }
    if (collection === "profile") {
      return ["profile", "iob", "cob"];
    }
    if (collection === "devicestatus") {
      if (isDelete) {
        return ["iob", "cob", "upbat", "pump", "openaps", "loop"];
      }
      let hasLoopOrPump = false;
      let hasBattery = false;
      for (const d of docs) {
        if (d.openaps || d.loop || d.pump) hasLoopOrPump = true;
        if (typeof d.uploaderBattery === "number" || d.uploader) hasBattery = true;
      }
      if (hasLoopOrPump) {
        return ["iob", "cob", "upbat", "pump", "openaps", "loop"];
      }
      return hasBattery ? ["upbat"] : null;
    }
    if (collection === "treatments") {
      if (isDelete) {
        return ["iob", "cob", "profile", "cage", "sage", "iage"];
      }
      const keys = new Set<string>();
      for (const t of docs) {
        const ev = typeof t.eventType === "string" ? t.eventType : "";
        if ((typeof t.insulin === "number" && t.insulin > 0) || (typeof t.carbs === "number" && t.carbs > 0)) {
          keys.add("iob");
          keys.add("cob");
        }
        if (ev === "Profile Switch" || ev === "Temp Basal" || ev === "Temporary Override") {
          keys.add("profile");
          keys.add("iob");
        } else if (ev === "Site Change") {
          keys.add("cage");
        } else if (ev === "Sensor Start" || ev === "Sensor Change" || ev === "Sensor Insert") {
          keys.add("sage");
        } else if (ev === "Insulin Change") {
          keys.add("iage");
        } else if (ev === "Pump Battery Change") {
          keys.add("bage");
        }
      }
      return keys.size > 0 ? [...keys] : null;
    }
    return null;
  }

  private handleDelete(collection: CollectionName, ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.maintenance.invalidateQuotaCache();
    if (this.ctx.getWebSockets().length === 0) return;
    const envSnap = extractEnvSnapshot(this.env);
    const now = Date.now();
    const deletedDocs = ids.map((id) => ({ _id: id, identifier: id }));
    const propKeys = this.selectMutationPropertyKeys(collection, deletedDocs, true);
    const lazyProps = propKeys
      ? () =>
          computeProperties(
            {
              entries: this.entries,
              treatments: this.treatments,
              devicestatus: this.devicestatus,
              profiles: this.profiles,
              sql: this.ctx.storage.sql,
              env: envSnap,
            },
            propKeys,
            now,
          )
      : undefined;
    broadcastDataUpdate(this.ctx, collection, deletedDocs, lazyProps, "delete");
  }

  private handleMutation(
    collection: CollectionName,
    saved: readonly Record<string, unknown>[],
    eventType: "create" | "update" = "create",
  ): void {
    if (saved.length === 0) return;
    this.maintenance.invalidateQuotaCache();
    const envSnap = extractEnvSnapshot(this.env);
    const now = Date.now();

    // Reuse a single `entries.list(2)` lookup across WS push, alert evaluation, and watchdog scheduling
    let latestTwoSgvs: EntryDoc[] | null = null;
    const getLatestTwoSgvs = (): EntryDoc[] => {
      if (latestTwoSgvs === null) {
        latestTwoSgvs = this.entries.list({
          filters: [{ field: "type", op: "eq", value: "sgv" }],
          count: 2,
          skip: 0,
        });
      }
      return latestTwoSgvs;
    };

    // 1. Live push to any connected WebSocket / Socket.IO screens (0 SQL writes!)
    //    Compute ONLY the minimal changed property keys lazily when a browser `/ws` client is attached,
    //    so plain SGV uploads never scan treatments/devicestatus/profiles while closed-loop stays instant.
    if (this.ctx.getWebSockets().length > 0) {
      const propKeys = this.selectMutationPropertyKeys(collection, saved, false);
      const lazyProps = propKeys
        ? () =>
            computeProperties(
              {
                entries: this.entries,
                treatments: this.treatments,
                devicestatus: this.devicestatus,
                profiles: this.profiles,
                sql: this.ctx.storage.sql,
                env: envSnap,
                preloadedSgvs: collection === "entries" ? getLatestTwoSgvs() : undefined,
              },
              propKeys,
              now,
            )
        : undefined;
      broadcastDataUpdate(this.ctx, collection, saved, lazyProps, eventType, {
        units: envSnap.DISPLAY_UNITS,
        ...(collection === "entries" ? { latestSgv: () => getLatestTwoSgvs()[0] ?? null } : {}),
      });
    }

    if (collection === "devicestatus") {
      // Ensure default-on daily devicestatus retention alarm is armed without extra SQL churn
      if (this.lastScheduledAlarmMs === null) {
        this.scheduleNextAlarm(now);
      }
      return;
    }

    // 2. Evaluate glucose alerts & schedule stale-data alarm ONLY for fresh live SGVs
    //    (skip historical backfills older than 30 min so imports never fire false alarms or extra SQL reads!)
    if (collection === "entries") {
      const freshSgvs = (saved as unknown as EntryDoc[])
        .filter((e) => e.type === "sgv" && typeof e.sgv === "number" && now - e.date <= 30 * 60_000 && e.date <= now + 5 * 60_000)
        .sort((a, b) => b.date - a.date);
      const newest = freshSgvs[0];
      if (!newest) return;

      const config = this.alerts.getConfig(envSnap);
      if (!config.enabled) return;

      const latestTwo = getLatestTwoSgvs();
      const current = latestTwo[0];
      if (!current || current._id !== newest._id) return;
      let previous = latestTwo[1] ?? null;
      // For high-frequency 1-min CGMs, compare rapid rise/drop against the ~5-min-ago reading
      if (previous && current.date - previous.date < 3.5 * 60_000) {
        const baseline = this.entries.findDeltaBaseline(current.date);
        if (baseline) previous = baseline;
      }

      const triggered = evaluateGlucoseAlerts(current, previous, config, envSnap.DISPLAY_UNITS, now);
      const triggeredGroups = new Set<AlertGroup>(triggered.map((a) => a.group));
      const allGlucoseGroups: AlertGroup[] = ["urgent_low", "low", "high", "urgent_high", "rapid", "stale"];
      const clearedGroups = allGlucoseGroups.filter((g) => !triggeredGroups.has(g));

      const { toDispatch, cleared } = this.alerts.applyEvaluatedAlerts(triggered, clearedGroups, config, now);
      if (toDispatch.length > 0 || cleared.length > 0) {
        broadcastAlertEvents(this.ctx, toDispatch, cleared);
      }
      for (const alert of toDispatch) {
        this.ctx.waitUntil(this.alerts.dispatchAlert(alert, config, envSnap.CUSTOM_TITLE, this.alertFetch));
      }

      // Schedule next stale-data / connector watchdog alarm; skipped for browser-only screens without external push channels!
      this.scheduleNextAlarm(now, current.date);
    }
  }

  private handleLampHello(
    ws: WebSocket,
    att: SocketAttachment,
    payload: Record<string, unknown>,
    envSnap: ReturnType<typeof extractEnvSnapshot>,
  ): void {
    if (!att.authorized || !att.authMethod || att.authMethod === "default") {
      ws.send(JSON.stringify({ type: "lamp_error", code: "token_required" }));
      return;
    }
    const deviceId = payload.deviceId;
    const variant = payload.variant;
    if (!isValidDeviceId(deviceId) || !isValidVariant(variant)) {
      ws.send(JSON.stringify({ type: "lamp_error", code: "invalid_hello" }));
      return;
    }

    const now = Date.now();
    const reg = this.sugerRgb.registerHello(
      {
        deviceId,
        variant,
        fw: payload.fw,
        remoteRev: payload.remoteRev,
        config: payload.config,
      },
      now,
    );

    if (!reg.ok) {
      ws.send(
        JSON.stringify({
          type: "lamp_error",
          code: reg.code,
          maxDevices: MAX_SUGER_RGB_DEVICES,
        }),
      );
      return;
    }

    att.clientRole = "suger_rgb";
    att.lampDeviceId = deviceId;
    att.lampVariant = variant;
    ws.serializeAttachment(att);

    // Gracefully retire any stale half-open duplicate sockets for the same physical lamp
    closeDuplicateLampSockets(this.ctx, deviceId, ws);

    // 1. Immediately push latest SGV (if any) + server clock & display units
    const latestSgv = this.entries.list({
      filters: [{ field: "type", op: "eq", value: "sgv" }],
      count: 1,
      skip: 0,
    })[0] ?? null;
    ws.send(buildLampGlucoseFrame(latestSgv, envSnap.DISPLAY_UNITS, now));

    // 2. Push cloud config ONLY when cloud rev > 0 and cloud rev > device's remoteRev
    if (reg.shouldPushConfig) {
      ws.send(buildLampConfigFrame(reg.device));
    } else {
      ws.send(buildLampAckFrame(deviceId, reg.device.rev, now));
    }
  }

  private buildRealtimeHooks(envSnap: ReturnType<typeof extractEnvSnapshot>) {
    return {
      auth: this.auth,
      env: envSnap,
      getInitialSnapshot: (allowed?: readonly CollectionName[]) => this.buildRealtimeSnapshot(allowed),
      onAck: (group: AlertGroup | "all", silenceMs: number) => {
        this.alerts.acknowledge(group, silenceMs);
        broadcastAlertEvents(
          this.ctx,
          [],
          group === "all" ? ["urgent_low", "low", "high", "urgent_high", "rapid", "stale"] : [group],
        );
      },
      onLampHello: (ws: WebSocket, att: SocketAttachment, payload: Record<string, unknown>) => {
        this.handleLampHello(ws, att, payload, envSnap);
      },
    };
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const envSnap = extractEnvSnapshot(this.env);
    try {
      await handleRealtimeMessage(ws, message, this.buildRealtimeHooks(envSnap), this.pollingSessions);
    } finally {
      this.quotaMeter.recordOperation("ws");
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    handleRealtimeClose(ws, this.pollingSessions);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
  }

  override async alarm(): Promise<void> {
    const envSnap = extractEnvSnapshot(this.env);
    const now = Date.now();
    try {
      // 1. Run cloud CGM connector sync if enabled and due
      const connCfg = this.connector.getConfig();
      if (connCfg.enabled && connCfg.provider !== "none" && connCfg.username && connCfg.password) {
        const connStatus = this.connector.getStatus();
        const dueAt = (connStatus.lastSyncAt ?? 0) + Math.max(1, connCfg.intervalMins) * 60_000 - 5_000;
        if (now >= dueAt) {
          const syncRes = await this.connector.runSync(this.entries, this.ctx.storage, this.alertFetch);
          if (syncRes.saved.length > 0) {
            this.handleMutation("entries", syncRes.saved);
          }
        }
      }

      // 2. Evaluate stale-data watchdog alert
      const config = this.alerts.getConfig(envSnap);
      if (config.enabled && config.staleEnabled) {
        const latest = this.entries.list({
          filters: [{ field: "type", op: "eq", value: "sgv" }],
          count: 1,
          skip: 0,
        })[0];
        if (latest) {
          const staleAlert = evaluateStaleAlert(latest.date, config, now);
          if (staleAlert) {
            const { toDispatch } = this.alerts.applyEvaluatedAlerts([staleAlert], [], config, now);
            if (toDispatch.length > 0) {
              broadcastAlertEvents(this.ctx, toDispatch, []);
              for (const alert of toDispatch) {
                await this.alerts.dispatchAlert(alert, config, envSnap.CUSTOM_TITLE, this.alertFetch);
              }
            }
          }
        }
      }

      // 3. Daily automatic `devicestatus` retention prune (0 SQLite writes if nothing expired!)
      const maintCfg = this.maintenance.getConfig();
      if (maintCfg.devicestatusAutoPrune) {
        const maintStatus = this.maintenance.getStatus();
        const dueAt = (maintStatus.lastPruneAt ?? 0) + 86_400_000 - 60_000;
        if (now >= dueAt) {
          this.maintenance.runDeviceStatusPrune(this.devicestatus, { mode: "auto", nowMs: now });
        }
      }

      // 4. Re-arm next unified alarm (earliest of connector / stale / maintenance)
      this.scheduleNextAlarm(now);
    } finally {
      this.quotaMeter.recordOperation("alarm", now);
    }
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const envSnap = extractEnvSnapshot(this.env);

    try {
      const authCtx = await this.auth.authenticate(request, url, envSnap);

      if (url.pathname === "/ws") {
        return await acceptRealtimeWebSocket(this.ctx, request, url, authCtx, "ws");
      }

      if (url.pathname === "/socket.io" || url.pathname === "/socket.io/") {
        return await acceptRealtimeWebSocket(
          this.ctx,
          request,
          url,
          authCtx,
          "sio",
          this.pollingSessions,
          this.buildRealtimeHooks(envSnap),
        );
      }

      if (url.pathname === "/pebble" || url.pathname === "/pebble/") {
        this.auth.requirePermission(authCtx, "api:entries:read");
        return handlePebble(url, this.entries, this.devicestatus, this.treatments, this.profiles, envSnap);
      }

      const commonDeps = {
        auth: this.auth,
        entries: this.entries,
        treatments: this.treatments,
        devicestatus: this.devicestatus,
        profiles: this.profiles,
        food: this.food,
        activity: this.activity,
        settings: this.settings,
        alerts: this.alerts,
        connector: this.connector,
        quotaMeter: this.quotaMeter,
        maintenance: this.maintenance,
        sugerRgb: this.sugerRgb,
        sugerRgbRealtime: {
          getOnlineIds: () => getOnlineSugerRgbDeviceIds(this.ctx),
          pushConfig: (device: Parameters<typeof buildLampConfigFrame>[0]) =>
            sendFrameToSugerRgbDevice(this.ctx, device.deviceId, buildLampConfigFrame(device)) > 0,
          sendCmd: (deviceId: string, cmd: Parameters<typeof buildLampCmdFrame>[1], minutes?: number) =>
            sendFrameToSugerRgbDevice(this.ctx, deviceId, buildLampCmdFrame(deviceId, cmd, minutes)) > 0,
          onDeviceDeleted: (deviceId: string) => {
            disconnectSugerRgbDevice(this.ctx, deviceId);
          },
          onAuthRevoked: (opts: { subjectId?: string; anonymousOnly?: boolean }) => {
            disconnectRevokedSockets(this.ctx, opts, this.pollingSessions);
          },
        },
        storage: this.ctx.storage,
        sql: this.ctx.storage.sql,
        env: envSnap,
        externalFetch: this.alertFetch,
        onMutation: (
          collection: CollectionName,
          saved: readonly Record<string, unknown>[],
          eventType: "create" | "update" = "create",
        ) => {
          this.handleMutation(collection, saved, eventType);
        },
        onDelete: (collection: CollectionName, ids: readonly string[]) => {
          this.handleDelete(collection, ids);
        },
        onAck: (group: AlertGroup | "all") => {
          broadcastAlertEvents(
            this.ctx,
            [],
            group === "all" ? ["urgent_low", "low", "high", "urgent_high", "rapid", "stale"] : [group],
          );
        },
        onScheduleAlarm: () => {
          this.scheduleNextAlarm();
        },
        onAuthRevoked: (opts: { subjectId?: string; anonymousOnly?: boolean }) => {
          disconnectRevokedSockets(this.ctx, opts, this.pollingSessions);
        },
      };

      if (/^\/api\/v1(?:\/|$)/i.test(url.pathname)) {
        const res = await handleApiV1(request, url, commonDeps, authCtx);
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }

      if (/^\/api\/v2(?:\/|$)/i.test(url.pathname)) {
        const res = await handleApiV2(request, url, commonDeps, authCtx);
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }

      if (/^\/api\/v3(?:\/|$)/i.test(url.pathname)) {
        const res = await handleApiV3(request, url, commonDeps, authCtx);
        return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }

      throw new HttpError(404, "not_found", `Unknown endpoint: ${url.pathname}`);
    } catch (error) {
      if (error instanceof AuthError) {
        return jsonResponse({ status: error.status, message: error.message, code: error.code }, error.status);
      }
      if (error instanceof HttpError) {
        return jsonResponse({ status: error.status, message: error.message, code: error.code }, error.status);
      }
      return jsonResponse(
        {
          status: 500,
          code: "internal_error",
          message: error instanceof Error ? error.message : "Internal server error",
        },
        500,
      );
    } finally {
      this.quotaMeter.recordOperation("http");
    }
  }
}
