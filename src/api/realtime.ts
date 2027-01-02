/**
 * Cloudflare Hibernation WebSocket + Nightscout Socket.IO v4/v3 Compatibility Layer.
 *
 * Key CF Free-tier breakthrough:
 * - Zero SQLite tables or writes for sessions, heartbeats, or outbound queues!
 * - `ctx.setWebSocketAutoResponse("ping", "pong")` answers `/ws` heartbeats directly
 *   at the Cloudflare edge without even waking the Durable Object (0 CPU, 0 DO requests, 0 SQL writes).
 * - Session metadata (including Socket.IO `/storage` & `/alarm` namespace subscriptions for AAPS NSClientV3)
 *   lives inside Cloudflare's built-in `ws.serializeAttachment(...)`, surviving DO hibernation transparently.
 * - Full Engine.IO v4 HTTP polling -> WebSocket upgrade handshake (with `sid` tracking in DO memory)
 *   so `io.socket:socket.io-client:2.1.2` (AndroidAPS 4.0.1) cleanly upgrades once and stays stably connected
 *   without reconnect storms.
 */

import type { AuthService } from "../auth/auth-service";
import { hasPermission } from "../auth/shiro";
import type { AlertGroup, ActiveAlert } from "../domain/alerts";
import { buildLampGlucoseFrame, type SugerRgbVariant } from "../domain/suger-rgb";
import type { AuthContext, CollectionName, EntryDoc, StoreEnvSnapshot } from "../types";
import { generateObjectId, parseTimestampMs } from "../utils/helpers";
import { corsHeaders, jsonResponse, readBodyText } from "./http-utils";

const ALL_READABLE_COLLECTIONS: readonly CollectionName[] = [
  "entries",
  "treatments",
  "devicestatus",
  "profile",
  "food",
  "activity",
  "settings",
];

function computeAllowedCollections(permissions: readonly string[]): CollectionName[] {
  return ALL_READABLE_COLLECTIONS.filter((col) => hasPermission(permissions, `api:${col}:read`));
}

export interface SocketAttachment {
  kind: "ws" | "sio";
  sid: string;
  eio: 3 | 4;
  authorized: boolean;
  canAck: boolean;
  connected: boolean;
  authMethod?: AuthContext["method"];
  subjectId?: string;
  allowedCollections?: CollectionName[];
  /** False during Engine.IO v4 polling->WS upgrade until client sends `"5"` upgrade confirmation */
  upgraded?: boolean;
  namespaces?: string[];
  storageCollections?: string[];
  lastPingAt?: number;
  /** Client role isolation for low-memory hardware lamps (`suger_rgb`) */
  clientRole?: "web" | "suger_rgb";
  lampDeviceId?: string;
  lampVariant?: SugerRgbVariant;
}

export interface RealtimeHooks {
  auth: AuthService;
  env: StoreEnvSnapshot;
  getInitialSnapshot: (allowedCollections?: readonly CollectionName[]) => Record<string, unknown>;
  onAck: (group: AlertGroup | "all", silenceMs: number) => void;
  onLampHello?: (
    ws: WebSocket,
    att: SocketAttachment,
    payload: Record<string, unknown>,
  ) => void;
}

export interface PollingSession {
  sid: string;
  eio: 3 | 4;
  createdAt: number;
  lastActiveAt: number;
  authorized: boolean;
  canAck: boolean;
  authMethod: AuthContext["method"];
  subjectId?: string;
  allowedCollections: CollectionName[];
  connected: boolean;
  probed: boolean;
  upgradeNoopSent: boolean;
  namespaces: string[];
  storageCollections: string[];
  queue: string[];
}

export type PollingSessionStore = Map<string, PollingSession>;

const EIO4_PING_INTERVAL_MS = 300_000; // 5 min (refreshed opportunistically on live uploads -> zero reconnect storms!)
const EIO4_PING_TIMEOUT_MS = 120_000;
const EIO3_PING_INTERVAL_MS = 60_000;
const EIO3_PING_TIMEOUT_MS = 30_000;
const POLLING_SESSION_TTL_MS = 180_000; // 3 min in-memory handshake window for authenticated sessions
const UNAUTH_POLLING_TTL_MS = 30_000; // 30s strict window for unauthenticated handshake probes
const MAX_POLLING_SESSIONS = 32;
const MAX_POLLING_POST_BYTES = 256 * 1024;
const EIO4_RECORD_SEP = "\x1e";

function pruneExpiredPollingSessions(sessions: PollingSessionStore, nowMs = Date.now()): void {
  if (sessions.size === 0) return;
  for (const [sid, sess] of sessions) {
    const ttl = sess.authorized ? POLLING_SESSION_TTL_MS : UNAUTH_POLLING_TTL_MS;
    if (nowMs - sess.lastActiveAt > ttl) {
      sessions.delete(sid);
    }
  }
}

function decodePollingPayload(rawBody: string, eio: 3 | 4): string[] {
  if (!rawBody) return [];
  if (eio === 4) {
    return rawBody.split(EIO4_RECORD_SEP).filter((p) => p.length > 0);
  }
  // Engine.IO v3 length-prefixed payload: `<len>:<packet>`
  const packets: string[] = [];
  let idx = 0;
  while (idx < rawBody.length) {
    const colon = rawBody.indexOf(":", idx);
    if (colon < 0) {
      packets.push(rawBody.slice(idx));
      break;
    }
    const len = Number(rawBody.slice(idx, colon));
    if (!Number.isFinite(len) || len <= 0) break;
    packets.push(rawBody.slice(colon + 1, colon + 1 + len));
    idx = colon + 1 + len;
  }
  return packets;
}

function encodePollingPackets(packets: readonly string[], eio: 3 | 4): string {
  if (eio === 4) return packets.join(EIO4_RECORD_SEP);
  return packets.map((p) => `${p.length}:${p}`).join("");
}

function parseSocketIoEventPacket(raw: string): {
  namespace: string;
  ackId: string;
  payload: unknown[];
} | null {
  if (!raw.startsWith("42")) return null;
  let rest = raw.slice(2);
  let namespace = "/";
  if (rest.startsWith("/")) {
    const comma = rest.indexOf(",");
    if (comma < 0) return null;
    namespace = rest.slice(0, comma);
    rest = rest.slice(comma + 1);
  }
  const bracketIdx = rest.indexOf("[");
  if (bracketIdx < 0) return null;
  const ackId = rest.slice(0, bracketIdx).trim();
  if (ackId && !/^\d+$/.test(ackId)) return null;
  try {
    const parsed = JSON.parse(rest.slice(bracketIdx));
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string") return null;
    return { namespace, ackId, payload: parsed };
  } catch {
    return null;
  }
}

function parseSocketIoConnectNamespace(raw: string): string | null {
  if (raw === "40" || raw.startsWith("40{")) return "/";
  if (!raw.startsWith("40/")) return null;
  const rest = raw.slice(2);
  const comma = rest.indexOf(",");
  return comma >= 0 ? rest.slice(0, comma) : rest;
}

function parseObjectOrJsonString(arg: unknown): Record<string, unknown> {
  if (arg && typeof arg === "object" && !Array.isArray(arg)) {
    return arg as Record<string, unknown>;
  }
  if (typeof arg === "string" && arg.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(arg);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function formatAckFrame(namespace: string, ackId: string, body: unknown): string {
  const nspPrefix = namespace === "/" ? "" : `${namespace},`;
  return `43${nspPrefix}${ackId}${JSON.stringify([body])}`;
}

function canAckAlarms(permissions: readonly string[]): boolean {
  return (
    hasPermission(permissions, "api:treatments:create") ||
    hasPermission(permissions, "notifications:alarm:ack")
  );
}

function fromWireStorageCollection(wire: string): CollectionName | null {
  const low = wire.trim().toLowerCase();
  if (low === "foods" || low === "food") return "food";
  if (
    low === "entries" ||
    low === "treatments" ||
    low === "devicestatus" ||
    low === "profile" ||
    low === "activity" ||
    low === "settings"
  ) {
    return low;
  }
  return null;
}

function normalizeWireStorageName(wire: string, internalCol: CollectionName): string {
  // Preserve client's requested wire name for food (`"food"` in Nightscout 15.0.9 / AAPS 4.0.2+,
  // `"foods"` in legacy AAPS 4.0.1) so both versions receive matching `colName` frames.
  if (internalCol === "food") {
    return wire.trim().toLowerCase() === "foods" ? "foods" : "food";
  }
  return internalCol;
}

/**
 * Shared Socket.IO v3/v4 packet processor used by both WebSocket frames
 * AND Engine.IO HTTP polling POST requests during `polling -> websocket` upgrade.
 */
async function processSocketIoPacket(
  state: {
    sid: string;
    eio: 3 | 4;
    authorized: boolean;
    canAck: boolean;
    authMethod: AuthContext["method"];
    subjectId?: string;
    allowedCollections: CollectionName[];
    connected: boolean;
    namespaces: string[];
    storageCollections: string[];
    lastPingAt: number;
  },
  message: string,
  send: (frame: string) => void,
  hooks: RealtimeHooks,
): Promise<boolean> {
  if (message === "2") {
    send("3");
    return false;
  }
  if (message === "3") {
    state.lastPingAt = Date.now();
    return true;
  }
  if (message === "2probe") {
    send("3probe");
    return false;
  }
  if (message === "5" || message === "1") {
    // Upgrade complete ("5") or transport close ("1")
    return false;
  }

  // Handle Socket.IO namespace CONNECT packets: `40`, `40{}`, `40/storage,`, `40/alarm,`
  const connectNsp = parseSocketIoConnectNamespace(message);
  if (connectNsp !== null) {
    state.connected = true;
    const nsps = new Set(state.namespaces);
    nsps.add(connectNsp);
    state.namespaces = [...nsps];
    state.lastPingAt = Date.now();
    const prefix = connectNsp === "/" ? "40" : `40${connectNsp},`;
    send(`${prefix}${JSON.stringify({ sid: state.sid })}`);
    return true;
  }

  // Handle Socket.IO EVENT packets (root `/` AND namespaced `/storage`, `/alarm`, with optional ackId)
  const evt = parseSocketIoEventPacket(message);
  if (!evt) return false;

  const { namespace, ackId, payload } = evt;
  const [eventName, arg1, arg2, arg3] = payload;

  // --- AAPS NSClientV3 `/storage` & `/alarm` subscribe flow ---
  if (eventName === "subscribe" && (namespace === "/storage" || namespace === "/alarm")) {
    const reqObj = parseObjectOrJsonString(arg1);
    const token =
      typeof reqObj.accessToken === "string" && reqObj.accessToken.trim()
        ? reqObj.accessToken.trim()
        : typeof reqObj.token === "string" && reqObj.token.trim()
          ? reqObj.token.trim()
          : "";
    const secret = typeof reqObj.secret === "string" ? reqObj.secret.trim() : "";

    const headers = new Headers();
    const authUrl = new URL("https://lightscout.internal/socket.io/");
    if (secret) headers.set("api-secret", secret);
    if (token) authUrl.searchParams.set("token", token);

    let authCtx: AuthContext | null = null;
    try {
      authCtx = await hooks.auth.authenticate(new Request(authUrl, { headers }), authUrl, hooks.env);
    } catch {
      authCtx = null;
    }

    if (!authCtx) {
      if (ackId) {
        send(formatAckFrame(namespace, ackId, { success: false, message: "Unauthorized" }));
      }
      return false;
    }

    const allowedCols = computeAllowedCollections(authCtx.permissions);
    if (allowedCols.length === 0) {
      if (ackId) {
        send(formatAckFrame(namespace, ackId, { success: false, message: "Insufficient permissions" }));
      }
      return false;
    }

    state.authorized = true;
    state.authMethod = authCtx.method;
    if (authCtx.subjectId !== undefined) state.subjectId = authCtx.subjectId;
    state.allowedCollections = allowedCols;
    state.canAck = canAckAlarms(authCtx.permissions);
    const nsps = new Set(state.namespaces);
    nsps.add(namespace);
    state.namespaces = [...nsps];

    if (namespace === "/storage") {
      const requested = Array.isArray(reqObj.collections)
        ? reqObj.collections.filter((c): c is string => typeof c === "string")
        : ["devicestatus", "entries", "profile", "treatments", "food", "settings"];
      const granted: string[] = [];
      for (const wireCol of requested) {
        const internalCol = fromWireStorageCollection(wireCol);
        if (internalCol && hasPermission(authCtx.permissions, `api:${internalCol}:read`)) {
          const normalizedWire = normalizeWireStorageName(wireCol, internalCol);
          if (!granted.includes(normalizedWire)) granted.push(normalizedWire);
        }
      }
      state.storageCollections = granted;
      state.lastPingAt = Date.now();
      if (ackId) {
        send(formatAckFrame(namespace, ackId, { success: true, collections: granted }));
      }
      return true;
    }

    // `/alarm` namespace subscribe
    state.lastPingAt = Date.now();
    if (ackId) {
      send(formatAckFrame(namespace, ackId, { success: true, message: "Subscribed to alarms" }));
    }
    return true;
  }

  if (eventName === "authorize") {
    const reqObj = parseObjectOrJsonString(arg1);
    const headers = new Headers();
    const url = new URL("https://lightscout.internal/socket.io/");
    if (typeof reqObj.secret === "string" && reqObj.secret) {
      headers.set("api-secret", reqObj.secret);
    }
    if (typeof reqObj.token === "string" && reqObj.token) {
      url.searchParams.set("token", reqObj.token);
    }
    try {
      const ctx = await hooks.auth.authenticate(new Request(url, { headers }), url, hooks.env);
      const allowedCols = computeAllowedCollections(ctx.permissions);
      state.authorized = hasPermission(ctx.permissions, "api:entries:read");
      state.authMethod = ctx.method;
      if (ctx.subjectId !== undefined) state.subjectId = ctx.subjectId;
      state.allowedCollections = allowedCols;
      state.canAck = canAckAlarms(ctx.permissions);
      const nsps = new Set(state.namespaces);
      nsps.add("/");
      state.namespaces = [...nsps];
      if (state.authorized) {
        send(`42${JSON.stringify(["dataUpdate", hooks.getInitialSnapshot(allowedCols)])}`);
      }
    } catch {
      state.authorized = false;
      state.allowedCollections = [];
    }
    return true;
  }

  if (eventName === "ack" && state.canAck) {
    const group = (typeof arg2 === "string" && arg2 ? arg2 : "all") as AlertGroup | "all";
    const silenceMs = typeof arg3 === "number" && arg3 > 0 ? arg3 : 30 * 60_000;
    hooks.onAck(group, silenceMs);
    send(`42${JSON.stringify(["clear_alarm", { group }])}`);
    return false;
  }

  return false;
}

export async function acceptRealtimeWebSocket(
  ctx: DurableObjectState,
  request: Request,
  url: URL,
  authCtx: AuthContext,
  kind: "ws" | "sio",
  pollingSessions?: PollingSessionStore,
  hooks?: RealtimeHooks,
): Promise<Response> {
  const upgrade = (request.headers.get("upgrade") ?? "").toLowerCase();
  const eio: 3 | 4 = url.searchParams.get("EIO") === "3" ? 3 : 4;
  const pingInterval = eio === 4 ? EIO4_PING_INTERVAL_MS : EIO3_PING_INTERVAL_MS;
  const pingTimeout = eio === 4 ? EIO4_PING_TIMEOUT_MS : EIO3_PING_TIMEOUT_MS;
  const reqSid = url.searchParams.get("sid")?.trim() ?? "";
  const allowedCollections = computeAllowedCollections(authCtx.permissions);
  const canRead = hasPermission(authCtx.permissions, "api:entries:read");
  const canAck = canAckAlarms(authCtx.permissions);

  if (upgrade !== "websocket") {
    if (kind === "sio" && url.searchParams.get("transport") === "polling") {
      const now = Date.now();
      if (pollingSessions) pruneExpiredPollingSessions(pollingSessions, now);
      const headers = corsHeaders();
      headers.set("Content-Type", "text/plain; charset=utf-8");

      // Step 1: Initial polling handshake (no `sid`) -> bounded in-memory session & return `0{open}`
      if (!reqSid) {
        if (pollingSessions && pollingSessions.size >= MAX_POLLING_SESSIONS) {
          return jsonResponse({ status: 429, code: "too_many_sessions", message: "Too many concurrent Socket.IO handshakes" }, 429);
        }
        const sid = generateObjectId();
        if (pollingSessions) {
          pollingSessions.set(sid, {
            sid,
            eio,
            createdAt: now,
            lastActiveAt: now,
            authorized: canRead,
            canAck,
            authMethod: authCtx.method,
            ...(authCtx.subjectId !== undefined ? { subjectId: authCtx.subjectId } : {}),
            allowedCollections,
            connected: eio === 3,
            probed: false,
            upgradeNoopSent: false,
            namespaces: eio === 3 ? ["/"] : [],
            storageCollections: [],
            queue: [],
          });
        }
        const openJson = JSON.stringify({
          sid,
          upgrades: ["websocket"],
          pingInterval,
          pingTimeout,
          maxPayload: 1_000_000,
        });
        const payload = encodePollingPackets([`0${openJson}`], eio);
        return new Response(payload, { status: 200, headers });
      }

      // Subsequent polling requests WITH `sid` (POST packets or GET drain)
      const session = pollingSessions?.get(reqSid);
      const existingWs = ctx.getWebSockets(`sid:${reqSid}`)[0] ?? null;
      const existingWsAtt = existingWs ? (existingWs.deserializeAttachment() as SocketAttachment | null) : null;
      const wsReadyForTraffic = Boolean(existingWs && existingWsAtt?.upgraded !== false);

      if (!session && !existingWs) {
        return jsonResponse({ code: 1, message: "Session ID unknown" }, 400);
      }

      if (request.method.toUpperCase() === "POST") {
        const rawBody = await readBodyText(request, MAX_POLLING_POST_BYTES);
        const packets = decodePollingPayload(rawBody, session?.eio ?? eio);
        if (session) session.lastActiveAt = now;

        for (const pkt of packets) {
          if (pkt === "1") {
            pollingSessions?.delete(reqSid);
            continue;
          }
          // CRITICAL Engine.IO v4 rule: NEVER send business frames onto an upgrading WS before client sends `"5"`!
          // Route replies through `session.queue` (polling GET) until WS upgrade is complete.
          if (wsReadyForTraffic && existingWs && hooks) {
            await handleRealtimeMessage(existingWs, pkt, hooks, pollingSessions);
          } else if (session && hooks) {
            const state = {
              sid: session.sid,
              eio: session.eio,
              authorized: session.authorized,
              canAck: session.canAck,
              authMethod: session.authMethod,
              ...(session.subjectId !== undefined ? { subjectId: session.subjectId } : {}),
              allowedCollections: [...session.allowedCollections],
              connected: session.connected,
              namespaces: session.namespaces,
              storageCollections: session.storageCollections,
              lastPingAt: session.lastActiveAt,
            };
            await processSocketIoPacket(state, pkt, (frame) => session.queue.push(frame), hooks);
            session.authorized = state.authorized;
            session.canAck = state.canAck;
            session.authMethod = state.authMethod;
            if (state.subjectId !== undefined) session.subjectId = state.subjectId;
            session.allowedCollections = state.allowedCollections;
            session.connected = state.connected;
            session.namespaces = state.namespaces;
            session.storageCollections = state.storageCollections;
            session.lastActiveAt = now;
          }
        }
        return new Response("ok", { status: 200, headers });
      }

      // Polling GET with `sid`:
      // - If frames are queued -> flush immediately (never drop `40` connect or `43` subscribe ACK!).
      // - Exact Engine.IO v4 upgrade flush: ONLY after WS received `2probe` & sent `3probe` (`session.probed === true`),
      //   return a SINGLE immediate NOOP (`"6"`) so the client pauses polling and sends `"5"` on WS.
      // - Limit unauthenticated polling wait to 3s (vs 15s for authenticated sessions) to prevent idle-hold DoS.
      if (session) {
        session.lastActiveAt = now;
        const shouldFlushUpgradeNoop = (): boolean => session.probed && !session.upgradeNoopSent;
        const maxWaitSteps = session.authorized ? 150 : 30;
        if (session.queue.length === 0 && !shouldFlushUpgradeNoop()) {
          for (let step = 0; step < maxWaitSteps; step++) {
            await new Promise((r) => setTimeout(r, 100));
            if (
              session.queue.length > 0 ||
              shouldFlushUpgradeNoop() ||
              !pollingSessions?.has(reqSid)
            ) {
              break;
            }
          }
        }
        if (session.queue.length > 0) {
          const out = session.queue.splice(0, session.queue.length);
          return new Response(encodePollingPackets(out, session.eio), { status: 200, headers });
        }
        if (shouldFlushUpgradeNoop()) {
          session.upgradeNoopSent = true;
          return new Response(encodePollingPackets(["6"], session.eio), { status: 200, headers });
        }
      }
      return new Response(encodePollingPackets(["6"], session?.eio ?? eio), { status: 200, headers });
    }
    return jsonResponse({ status: 426, message: "WebSocket Upgrade required" }, 426);
  }

  // --- WebSocket Upgrade ---
  const isSugerRgb = kind === "ws" && url.searchParams.get("client")?.trim().toLowerCase() === "suger_rgb";
  // Reject unauthenticated `/ws` upgrades in private mode immediately (no idle sockets held open)
  if (kind === "ws" && !canRead) {
    return jsonResponse({ status: 401, code: "unauthorized", message: "Authentication required for WebSocket" }, 401);
  }
  // Security rule: Suger RGB hardware connections ALWAYS require non-anonymous token/secret auth,
  // even when the site is in public read-only mode (prevents unauthenticated device injection).
  if (isSugerRgb && authCtx.method === "default") {
    return jsonResponse(
      { status: 401, code: "token_required", message: "Suger RGB requires an authenticated token" },
      401,
    );
  }
  const now = Date.now();
  if (pollingSessions) pruneExpiredPollingSessions(pollingSessions, now);
  const upgradedSession = kind === "sio" && reqSid ? pollingSessions?.get(reqSid) ?? null : null;
  const isPollingUpgrade = kind === "sio" && reqSid.length > 0;
  const sid = isPollingUpgrade ? reqSid : generateObjectId();

  const pair = new WebSocketPair();
  const [client, server] = [pair[0], pair[1]];

  const tags = [kind, `sid:${sid}`];
  if (isSugerRgb) tags.push("suger_rgb");
  ctx.acceptWebSocket(server, tags);
  const effSubjectId = upgradedSession?.subjectId ?? authCtx.subjectId;
  const attachment: SocketAttachment = {
    kind,
    sid,
    eio: upgradedSession?.eio ?? eio,
    authorized: upgradedSession ? upgradedSession.authorized : canRead,
    canAck: upgradedSession ? upgradedSession.canAck : canAck,
    authMethod: upgradedSession ? upgradedSession.authMethod : authCtx.method,
    ...(effSubjectId !== undefined ? { subjectId: effSubjectId } : {}),
    allowedCollections: upgradedSession ? [...upgradedSession.allowedCollections] : allowedCollections,
    connected: upgradedSession ? upgradedSession.connected : (kind === "ws" || eio === 3),
    upgraded: !isPollingUpgrade,
    namespaces: upgradedSession ? [...upgradedSession.namespaces] : (kind === "sio" && eio === 3 ? ["/"] : []),
    storageCollections: upgradedSession ? [...upgradedSession.storageCollections] : [],
    lastPingAt: now,
    ...(kind === "ws" ? { clientRole: isSugerRgb ? "suger_rgb" : "web" } : {}),
  };
  server.serializeAttachment(attachment);

  if (kind === "sio") {
    // CRITICAL Engine.IO v4 rule:
    // - Direct WebSocket (no `sid`): immediately send `0{open}`
    // - Polling->WebSocket upgrade (has `sid`): DO NOT re-send `0{open}`! Wait for `2probe` -> `3probe` -> `5`.
    if (!isPollingUpgrade) {
      const openPacket = JSON.stringify({
        sid,
        upgrades: [],
        pingInterval,
        pingTimeout,
        maxPayload: 1_000_000,
      });
      server.send(`0${openPacket}`);
      if (eio === 3) {
        server.send("40");
      }
    }
  } else {
    server.send(JSON.stringify({ type: "hello", sid, authorized: canRead }));
  }

  return new Response(null, { status: 101, webSocket: client });
}

export async function handleRealtimeMessage(
  ws: WebSocket,
  message: string | ArrayBuffer,
  hooks: RealtimeHooks,
  pollingSessions?: PollingSessionStore,
): Promise<void> {
  if (typeof message !== "string") return;
  const att = ws.deserializeAttachment() as SocketAttachment | null;
  if (!att) return;

  // --- Modern `/ws` JSON protocol ---
  if (att.kind === "ws") {
    if (message === "ping") {
      ws.send("pong");
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.type === "lamp_hello") {
      // Strictly reject anonymous connections even if they connected without `?client=suger_rgb`
      if (!att.authorized || !att.authMethod || att.authMethod === "default") {
        ws.send(JSON.stringify({ type: "lamp_error", code: "token_required" }));
        return;
      }
      hooks.onLampHello?.(ws, att, parsed);
      return;
    }
    // Keep low-memory Suger RGB sockets isolated from browser-only snapshot/ack frames
    if (att.clientRole === "suger_rgb") {
      return;
    }
    if (parsed.type === "snapshot" && att.authorized) {
      ws.send(JSON.stringify({ type: "snapshot", ...hooks.getInitialSnapshot(att.allowedCollections) }));
      return;
    }
    if (parsed.type === "ack" && att.canAck) {
      const group = (typeof parsed.group === "string" ? parsed.group : "all") as AlertGroup | "all";
      const silenceMs = typeof parsed.silenceMs === "number" ? parsed.silenceMs : 30 * 60_000;
      hooks.onAck(group, silenceMs);
      ws.send(JSON.stringify({ type: "acked", group }));
    }
    return;
  }

  // Engine.IO upgrade probe (`"2probe"`): reply `"3probe"` and wake the single hanging polling GET with NOOP `"6"`
  if (message === "2probe") {
    ws.send("3probe");
    const sess = pollingSessions?.get(att.sid);
    if (sess) {
      sess.probed = true;
      sess.lastActiveAt = Date.now();
    }
    return;
  }

  // Engine.IO upgrade complete (`"5"`): mark WS upgraded, sync any late state & drain queued polling frames onto WS
  if (message === "5") {
    att.upgraded = true;
    const sess = pollingSessions?.get(att.sid);
    if (sess) {
      att.authorized = att.authorized || sess.authorized;
      att.canAck = att.canAck || sess.canAck;
      if (sess.authorized) {
        att.authMethod = sess.authMethod;
        if (sess.subjectId !== undefined) att.subjectId = sess.subjectId;
        att.allowedCollections = [...sess.allowedCollections];
      }
      att.connected = att.connected || sess.connected;
      att.namespaces = [...new Set([...(att.namespaces ?? []), ...sess.namespaces])];
      if (sess.storageCollections.length > 0) {
        att.storageCollections = [...new Set([...(att.storageCollections ?? []), ...sess.storageCollections])];
      }
      ws.serializeAttachment(att);
      for (const pending of sess.queue) {
        ws.send(pending);
      }
      pollingSessions!.delete(att.sid);
    } else {
      ws.serializeAttachment(att);
    }
    return;
  }

  const state = {
    sid: att.sid,
    eio: att.eio,
    authorized: att.authorized,
    canAck: att.canAck,
    authMethod: att.authMethod ?? "default",
    ...(att.subjectId !== undefined ? { subjectId: att.subjectId } : {}),
    allowedCollections: [...(att.allowedCollections ?? [])],
    connected: att.connected,
    namespaces: [...(att.namespaces ?? [])],
    storageCollections: [...(att.storageCollections ?? [])],
    lastPingAt: att.lastPingAt ?? Date.now(),
  };

  const mutated = await processSocketIoPacket(state, message, (frame) => ws.send(frame), hooks);
  if (mutated) {
    att.authorized = state.authorized;
    att.canAck = state.canAck;
    att.authMethod = state.authMethod;
    if (state.subjectId !== undefined) att.subjectId = state.subjectId;
    att.allowedCollections = state.allowedCollections;
    att.connected = state.connected;
    att.namespaces = state.namespaces;
    att.storageCollections = state.storageCollections;
    att.lastPingAt = state.lastPingAt;
    ws.serializeAttachment(att);
  }
}

export function handleRealtimeClose(ws: WebSocket, pollingSessions?: PollingSessionStore): void {
  if (!pollingSessions) return;
  try {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att && att.kind === "sio" && att.upgraded === false) {
      const sess = pollingSessions.get(att.sid);
      if (sess) {
        sess.probed = false;
        sess.upgradeNoopSent = false;
      }
    }
  } catch {
    // Ignore already-disposed attachment
  }
}

export function hasActivePropertiesSubscribers(ctx: DurableObjectState): boolean {
  for (const ws of ctx.getWebSockets()) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att && att.kind === "ws" && att.clientRole !== "suger_rgb" && att.authorized && att.upgraded !== false) {
      return true;
    }
  }
  return false;
}

export function hasActiveAlertSubscribers(ctx: DurableObjectState): boolean {
  for (const ws of ctx.getWebSockets()) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.authorized || att.upgraded === false) continue;
    if (att.kind === "ws") {
      if (att.clientRole === "suger_rgb") continue;
      return true;
    }
    const nsps = att.namespaces ?? ["/"];
    if (nsps.includes("/alarm") || nsps.includes("/")) return true;
  }
  return false;
}

export function getOnlineSugerRgbDeviceIds(ctx: DurableObjectState): Set<string> {
  const online = new Set<string>();
  for (const ws of ctx.getWebSockets()) {
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (
        att &&
        att.kind === "ws" &&
        att.clientRole === "suger_rgb" &&
        att.authorized &&
        att.authMethod !== "default" &&
        att.lampDeviceId
      ) {
        online.add(att.lampDeviceId);
      }
    } catch {
      // Ignore disposed socket
    }
  }
  return online;
}

export function closeDuplicateLampSockets(
  ctx: DurableObjectState,
  deviceId: string,
  keepWs: WebSocket,
): number {
  let closed = 0;
  for (const ws of ctx.getWebSockets()) {
    if (ws === keepWs) continue;
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.kind === "ws" && att.clientRole === "suger_rgb" && att.lampDeviceId === deviceId) {
        ws.close(4002, "Replaced by newer connection");
        closed++;
      }
    } catch {
      // Already closed
    }
  }
  return closed;
}

export function sendFrameToSugerRgbDevice(
  ctx: DurableObjectState,
  deviceId: string,
  frame: string,
): number {
  let sent = 0;
  for (const ws of ctx.getWebSockets()) {
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (
        att &&
        att.kind === "ws" &&
        att.clientRole === "suger_rgb" &&
        att.authorized &&
        att.authMethod !== "default" &&
        att.lampDeviceId === deviceId
      ) {
        ws.send(frame);
        sent++;
      }
    } catch {
      // Closed socket will be reaped by runtime
    }
  }
  return sent;
}

export function disconnectSugerRgbDevice(ctx: DurableObjectState, deviceId: string): number {
  let closed = 0;
  for (const ws of ctx.getWebSockets()) {
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.kind === "ws" && att.clientRole === "suger_rgb" && att.lampDeviceId === deviceId) {
        ws.close(4003, "Device removed");
        closed++;
      }
    } catch {
      // Already closed
    }
  }
  return closed;
}

export function disconnectRevokedSockets(
  ctx: DurableObjectState,
  opts: { subjectId?: string; anonymousOnly?: boolean },
  pollingSessions?: PollingSessionStore,
): number {
  let closed = 0;
  for (const ws of ctx.getWebSockets()) {
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att) continue;
      const matchAnon = opts.anonymousOnly === true && (att.authMethod === "default" || !att.authMethod);
      const matchSubj = typeof opts.subjectId === "string" && att.subjectId === opts.subjectId;
      if (matchAnon || matchSubj) {
        ws.close(4001, matchSubj ? "Token revoked" : "Privacy mode enabled");
        closed++;
      }
    } catch {
      // Already closed
    }
  }
  if (pollingSessions) {
    for (const [sid, sess] of pollingSessions) {
      const matchAnon = opts.anonymousOnly === true && sess.authMethod === "default";
      const matchSubj = typeof opts.subjectId === "string" && sess.subjectId === opts.subjectId;
      if (matchAnon || matchSubj) {
        pollingSessions.delete(sid);
      }
    }
  }
  return closed;
}

export function broadcastDataUpdate(
  ctx: DurableObjectState,
  collection: CollectionName,
  items: readonly Record<string, unknown>[],
  properties?: Record<string, unknown> | (() => Record<string, unknown> | undefined),
  eventType: "create" | "update" | "delete" = "create",
  lampOptions?: {
    units: string;
    latestSgv?: () => EntryDoc | null;
  },
): number {
  const sockets = ctx.getWebSockets();
  if (sockets.length === 0) return 0;

  const now = Date.now();

  // Lazy serialization & property computation: skip 100% of browser-only work
  // when only AAPS `/storage` or Suger RGB hardware sockets are connected!
  let wsFrame: string | null = null;
  let lampGlucoseFrame: string | null | undefined = undefined;
  let sioRootFrame: string | null = null;
  const storageFramesByWire = new Map<string, string[]>();
  const getStorageFrames = (wireName: string): string[] => {
    let frames = storageFramesByWire.get(wireName);
    if (!frames) {
      if (eventType === "delete") {
        frames = items
          .map((doc) => String(doc.identifier ?? doc._id ?? ""))
          .filter(Boolean)
          .map((identifier) => `42/storage,${JSON.stringify(["delete", { colName: wireName, identifier }])}`);
      } else {
        frames = items.map((rawDoc) => {
          let doc = rawDoc;
          // AAPS 4.0.2 kotlinx.serialization requires `RemoteTreatment.timestamp` to be `Long?`, never an ISO string.
          if (collection === "treatments" && typeof rawDoc.timestamp === "string") {
            const ms = parseTimestampMs(rawDoc.timestamp);
            doc = { ...rawDoc };
            if (ms !== null) doc.timestamp = ms;
            else delete doc.timestamp;
          }
          return `42/storage,${JSON.stringify([eventType, { colName: wireName, doc }])}`;
        });
      }
      storageFramesByWire.set(wireName, frames);
    }
    return frames;
  };

  let delivered = 0;
  for (const ws of sockets) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.authorized || att.upgraded === false) continue;
    const allowedCols = att.allowedCollections;
    const canSeeCol = !allowedCols || allowedCols.includes(collection);
    try {
      if (att.kind === "ws") {
        // Low-memory Suger RGB hardware path: NEVER send browser full `update`/`properties` frames!
        // Only push minimal `lamp_glucose` (< 180 B) on fresh live SGV entries.
        if (att.clientRole === "suger_rgb") {
          if (collection !== "entries" || eventType === "delete" || !canSeeCol) continue;
          if (att.authMethod === "default") continue;
          if (lampGlucoseFrame === undefined) {
            lampGlucoseFrame = null;
            let newest: EntryDoc | null = null;
            for (const raw of items) {
              const doc = raw as unknown as EntryDoc;
              if (
                doc.type === "sgv" &&
                typeof doc.sgv === "number" &&
                Number.isFinite(doc.sgv) &&
                typeof doc.date === "number" &&
                now - doc.date <= 30 * 60_000 &&
                doc.date <= now + 5 * 60_000
              ) {
                if (!newest || doc.date > newest.date) {
                  newest = doc;
                }
              }
            }
            if (newest) {
              const latestInDb = lampOptions?.latestSgv ? lampOptions.latestSgv() : newest;
              if (latestInDb && latestInDb._id === newest._id) {
                lampGlucoseFrame = buildLampGlucoseFrame(latestInDb, lampOptions?.units ?? "mmol", now);
              }
            }
          }
          if (lampGlucoseFrame) {
            ws.send(lampGlucoseFrame);
            delivered++;
          }
          continue;
        }

        if (!canSeeCol) continue;
        if (wsFrame === null) {
          const resolvedProps = typeof properties === "function" ? properties() : properties;
          if (eventType === "delete") {
            const ids = items
              .map((doc) => String(doc.identifier ?? doc._id ?? ""))
              .filter(Boolean);
            wsFrame = JSON.stringify({
              type: "delete",
              collection,
              ids,
              ...(resolvedProps ? { properties: resolvedProps } : {}),
              ts: now,
            });
          } else {
            wsFrame = JSON.stringify({
              type: "update",
              collection,
              items,
              ...(resolvedProps ? { properties: resolvedProps } : {}),
              ts: now,
            });
          }
        }
        ws.send(wsFrame);
        delivered++;
        continue;
      }

      const nsps = att.namespaces ?? ["/"];
      let sentAny = false;

      if (nsps.includes("/") && eventType !== "delete" && canSeeCol) {
        if (sioRootFrame === null) {
          const sioDelta: Record<string, unknown> = { lastUpdated: now };
          if (collection === "entries") {
            sioDelta.sgvs = items.filter((i) => i.type === "sgv" || i.sgv !== undefined);
            sioDelta.mbgs = items.filter((i) => i.type === "mbg");
            sioDelta.cals = items.filter((i) => i.type === "cal");
          } else if (collection === "treatments") {
            sioDelta.treatments = items;
          } else if (collection === "devicestatus") {
            sioDelta.devicestatus = items;
          } else if (collection === "profile") {
            sioDelta.profiles = items;
          }
          sioRootFrame = `42${JSON.stringify(["dataUpdate", sioDelta])}`;
        }
        ws.send(sioRootFrame);
        sentAny = true;
      }

      if (nsps.includes("/storage")) {
        const subscribed = att.storageCollections ?? [];
        const targetWireNames =
          collection === "food"
            ? subscribed.filter((w) => w === "food" || w === "foods")
            : subscribed.includes(collection)
              ? [collection]
              : [];
        for (const wireName of targetWireNames) {
          for (const frame of getStorageFrames(wireName)) {
            ws.send(frame);
          }
          sentAny = true;
        }
      }

      // Opportunistically refresh Engine.IO v4 client heartbeat timer during real traffic
      // so AAPS stays stably connected across DO hibernation with zero extra timers!
      if (att.eio === 4 && now - (att.lastPingAt ?? 0) >= 180_000) {
        ws.send("2");
        att.lastPingAt = now;
        ws.serializeAttachment(att);
      }

      if (sentAny) delivered++;
    } catch {
      // Closed socket will be reaped by runtime
    }
  }
  return delivered;
}

export function broadcastAlertEvents(
  ctx: DurableObjectState,
  alerts: readonly ActiveAlert[],
  clearedGroups: readonly AlertGroup[],
): void {
  const sockets = ctx.getWebSockets();
  if (sockets.length === 0) return;

  for (const ws of sockets) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.authorized || att.upgraded === false) continue;
    try {
      const nsps = att.namespaces ?? ["/"];
      for (const alert of alerts) {
        if (att.kind === "ws") {
          if (att.clientRole === "suger_rgb") continue;
          ws.send(JSON.stringify({ type: "alert", alert }));
        } else if (nsps.includes("/alarm")) {
          ws.send(
            `42/alarm,${JSON.stringify([
              "alarm",
              {
                level: alert.level,
                group: alert.group,
                title: alert.title,
                message: alert.message,
                key: alert.id,
              },
            ])}`,
          );
        } else if (nsps.includes("/")) {
          ws.send(
            `42${JSON.stringify([
              alert.level >= 2 ? "urgent_alarm" : "alarm",
              {
                level: alert.level,
                group: alert.group,
                title: alert.title,
                message: alert.message,
                key: alert.id,
              },
            ])}`,
          );
        }
      }
      for (const group of clearedGroups) {
        if (att.kind === "ws") {
          if (att.clientRole === "suger_rgb") continue;
          ws.send(JSON.stringify({ type: "alert_cleared", group }));
        } else if (nsps.includes("/alarm")) {
          ws.send(`42/alarm,${JSON.stringify(["clear_alarm", { group }])}`);
        } else if (nsps.includes("/")) {
          ws.send(`42${JSON.stringify(["clear_alarm", { group }])}`);
        }
      }
    } catch {
      // Ignore closed socket
    }
  }
}
