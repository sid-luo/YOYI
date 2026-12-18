/**
 * Lightscout Alert & Multi-Channel Notification Engine.
 *
 * Features:
 * - Evaluates 6 medical alert conditions: urgent_low, low, high, urgent_high, rapid, stale
 * - Cooldown anti-spam & per-group Snooze / Ack management
 * - Zero SQLite writes during normal in-range glucose uploads
 * - 7 built-in zero-dependency push channels:
 *   Bark (iOS), Telegram, WeCom (企业微信), Feishu (飞书), DingTalk (钉钉), Pushover, Generic Webhook
 */

import { assertSafeExternalUrl } from "../api/http-utils";
import type { EntryDoc, StoreEnvSnapshot } from "../types";
import { toMmol } from "../utils/helpers";

export type AlertGroup = "urgent_low" | "low" | "high" | "urgent_high" | "rapid" | "stale";

export type NotificationChannelType =
  | "bark"
  | "telegram"
  | "wecom"
  | "feishu"
  | "dingtalk"
  | "pushover"
  | "webhook";

export interface NotificationChannelConfig {
  id: string;
  name: string;
  type: NotificationChannelType;
  enabled: boolean;
  /** Minimum alert level to push: 1 (warn) or 2 (urgent) */
  minLevel?: 1 | 2;
  /** Bark server URL e.g. https://api.day.app/<deviceKey> */
  url?: string;
  /** Telegram bot token / Pushover app token / Webhook bearer token */
  token?: string;
  /** Telegram chat_id / Pushover user key */
  chatId?: string;
  /** Optional custom Bark sound or Pushover sound */
  sound?: string;
  /** Optional extra headers for generic webhook */
  headers?: Record<string, string>;
  /** Sanitized response metadata (never persisted as secret) */
  hasToken?: boolean;
  hasUrl?: boolean;
}

const TELEGRAM_TOKEN_RE = /^[0-9]+:[A-Za-z0-9_-]{3,128}$/;

function maskSensitiveUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    // Mask query secret params (e.g. ?key=..., ?access_token=...)
    const maskedParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (/key|token|secret|auth|sign|pass/i.test(k) && v.length > 4) {
        maskedParams.set(k, `${v.slice(0, 2)}••••${v.slice(-2)}`);
      } else {
        maskedParams.set(k, v);
      }
    }
    const qs = maskedParams.toString();
    // Mask last path segment when it looks like a webhook/Bark device key
    const segs = u.pathname.split("/").filter(Boolean);
    if (segs.length >= 1) {
      const last = segs[segs.length - 1]!;
      if (last.length >= 6) {
        segs[segs.length - 1] = `${last.slice(0, 2)}••••${last.slice(-2)}`;
      }
    }
    const pathStr = segs.length > 0 ? `/${segs.join("/")}` : "";
    return `${u.origin}${pathStr}${qs ? `?${qs}` : ""}`;
  } catch {
    return "••••";
  }
}

/**
 * Strips raw push tokens & masks webhook secret keys before sending AlertConfig to browsers.
 */
export function sanitizeAlertConfig(cfg: AlertConfig): AlertConfig {
  return {
    ...cfg,
    channels: cfg.channels.map((ch) => {
      const sanitized: NotificationChannelConfig = {
        id: ch.id,
        name: ch.name,
        type: ch.type,
        enabled: ch.enabled,
        ...(ch.minLevel !== undefined ? { minLevel: ch.minLevel } : {}),
        ...(ch.chatId ? { chatId: ch.chatId } : {}),
        ...(ch.sound ? { sound: ch.sound } : {}),
        ...(ch.url ? { url: maskSensitiveUrl(ch.url), hasUrl: true } : {}),
        ...(ch.token ? { hasToken: true } : {}),
      };
      return sanitized;
    }),
  };
}

export interface AlertConfig {
  enabled: boolean;
  urgentLow: number;
  low: number;
  high: number;
  urgentHigh: number;
  rapidDeltaMgdl: number;
  rapidEnabled: boolean;
  staleEnabled: boolean;
  staleWarnMins: number;
  staleUrgentMins: number;
  cooldownMins: number;
  channels: NotificationChannelConfig[];
}

export interface ActiveAlert {
  id: string;
  group: AlertGroup;
  level: 1 | 2;
  title: string;
  message: string;
  sgv?: number;
  direction?: string;
  triggeredAt: number;
  clearedAt?: number;
}

export interface AlertRuntimeState {
  active: Partial<Record<AlertGroup, ActiveAlert>>;
  snoozedUntil: Partial<Record<AlertGroup, number>>;
  lastNotifiedAt: Partial<Record<AlertGroup, number>>;
  history: ActiveAlert[];
}

export interface ChannelDispatchResult {
  channelId: string;
  name: string;
  type: NotificationChannelType;
  ok: boolean;
  status?: number;
  error?: string;
}

const META_CONFIG_KEY = "alert_config";
const META_STATE_KEY = "alert_state";

export function defaultAlertConfig(env: StoreEnvSnapshot): AlertConfig {
  return {
    enabled: true,
    urgentLow: env.BG_LOW,
    low: env.BG_TARGET_BOTTOM,
    high: env.BG_TARGET_TOP,
    urgentHigh: env.BG_HIGH,
    rapidDeltaMgdl: 27,
    rapidEnabled: true,
    staleEnabled: true,
    staleWarnMins: 15,
    staleUrgentMins: 30,
    cooldownMins: 15,
    channels: [],
  };
}

function formatGlucoseValue(mgdl: number, units: string): string {
  return units === "mmol" ? `${toMmol(mgdl).toFixed(1)} mmol/L` : `${Math.round(mgdl)} mg/dL`;
}

export function evaluateGlucoseAlerts(
  latest: EntryDoc,
  previous: EntryDoc | null,
  config: AlertConfig,
  units: string,
  nowMs = Date.now(),
): ActiveAlert[] {
  if (!config.enabled || typeof latest.sgv !== "number" || !Number.isFinite(latest.sgv)) {
    return [];
  }
  const sgv = latest.sgv;
  const valStr = formatGlucoseValue(sgv, units);
  const dir = latest.direction ?? "";
  const alerts: ActiveAlert[] = [];

  if (sgv <= config.urgentLow) {
    alerts.push({
      id: `urgent_low:${latest.date}`,
      group: "urgent_low",
      level: 2,
      title: `极低血糖 ${valStr}`,
      message: `当前血糖 ${valStr} ${dir}，已低于极低下限 ${formatGlucoseValue(config.urgentLow, units)}，请立即处理！`,
      sgv,
      direction: dir,
      triggeredAt: nowMs,
    });
  } else if (sgv <= config.low) {
    alerts.push({
      id: `low:${latest.date}`,
      group: "low",
      level: 1,
      title: `低血糖提醒 ${valStr}`,
      message: `当前血糖 ${valStr} ${dir}，低于目标下限 ${formatGlucoseValue(config.low, units)}。`,
      sgv,
      direction: dir,
      triggeredAt: nowMs,
    });
  } else if (sgv >= config.urgentHigh) {
    alerts.push({
      id: `urgent_high:${latest.date}`,
      group: "urgent_high",
      level: 2,
      title: `极高血糖 ${valStr}`,
      message: `当前血糖 ${valStr} ${dir}，已超过极高上限 ${formatGlucoseValue(config.urgentHigh, units)}！`,
      sgv,
      direction: dir,
      triggeredAt: nowMs,
    });
  } else if (sgv >= config.high) {
    alerts.push({
      id: `high:${latest.date}`,
      group: "high",
      level: 1,
      title: `高血糖提醒 ${valStr}`,
      message: `当前血糖 ${valStr} ${dir}，高于目标上限 ${formatGlucoseValue(config.high, units)}。`,
      sgv,
      direction: dir,
      triggeredAt: nowMs,
    });
  }

  // Rapid rise / drop check
  if (config.rapidEnabled) {
    let rapidReason = "";
    if (dir === "DoubleUp") rapidReason = "血糖正在快速上升 (⇈)";
    else if (dir === "DoubleDown") rapidReason = "血糖正在快速下降 (⇊)";
    else if (
      previous &&
      typeof previous.sgv === "number" &&
      latest.date > previous.date &&
      latest.date - previous.date <= 10 * 60_000
    ) {
      const diff = sgv - previous.sgv;
      if (Math.abs(diff) >= config.rapidDeltaMgdl) {
        rapidReason = diff > 0
          ? `血糖快速上升 (+${formatGlucoseValue(diff, units)})`
          : `血糖快速下降 (-${formatGlucoseValue(Math.abs(diff), units)})`;
      }
    }
    if (rapidReason) {
      alerts.push({
        id: `rapid:${latest.date}`,
        group: "rapid",
        level: 1,
        title: `血糖剧烈波动 ${valStr}`,
        message: `${rapidReason}，当前 ${valStr}。`,
        sgv,
        direction: dir,
        triggeredAt: nowMs,
      });
    }
  }

  return alerts;
}

export function evaluateStaleAlert(
  latestEntryMs: number | null,
  config: AlertConfig,
  nowMs = Date.now(),
): ActiveAlert | null {
  if (!config.enabled || !config.staleEnabled || latestEntryMs === null) return null;
  const ageMins = Math.floor((nowMs - latestEntryMs) / 60_000);
  if (ageMins >= config.staleUrgentMins) {
    return {
      id: `stale:${latestEntryMs}:2`,
      group: "stale",
      level: 2,
      title: `血糖数据断连 (${ageMins} 分钟)`,
      message: `已连续 ${ageMins} 分钟未收到新血糖读数，请检查 CGM 传感器或上传手机。`,
      triggeredAt: nowMs,
    };
  }
  if (ageMins >= config.staleWarnMins) {
    return {
      id: `stale:${latestEntryMs}:1`,
      group: "stale",
      level: 1,
      title: `血糖数据延迟 (${ageMins} 分钟)`,
      message: `距离上次血糖读数已过去 ${ageMins} 分钟，请注意检查设备连接。`,
      triggeredAt: nowMs,
    };
  }
  return null;
}

export function buildChannelRequest(
  channel: NotificationChannelConfig,
  alert: ActiveAlert,
  siteTitle: string,
): { url: string; init: RequestInit } | null {
  const fullTitle = `[${siteTitle}] ${alert.title}`;
  const isUrgent = alert.level >= 2;

  switch (channel.type) {
    case "bark": {
      const baseUrl = (channel.url ?? "").replace(/\/+$/, "");
      if (!baseUrl) return null;
      try {
        assertSafeExternalUrl(baseUrl, { allowHttp: false });
      } catch {
        return null;
      }
      const body: Record<string, unknown> = {
        title: fullTitle,
        body: alert.message,
        group: "YOYI",
        level: isUrgent ? "timeSensitive" : "active",
      };
      if (channel.sound) body.sound = channel.sound;
      return {
        url: baseUrl,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify(body),
        },
      };
    }

    case "telegram": {
      if (!channel.token || !channel.chatId) return null;
      if (!TELEGRAM_TOKEN_RE.test(channel.token.trim())) return null;
      const prefix = isUrgent ? "🚨" : "⚠️";
      return {
        url: `https://api.telegram.org/bot${channel.token.trim()}/sendMessage`,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: channel.chatId,
            text: `${prefix} *${fullTitle}*\n${alert.message}`,
            parse_mode: "Markdown",
          }),
        },
      };
    }

    case "wecom": {
      if (!channel.url) return null;
      try {
        assertSafeExternalUrl(channel.url, { allowHttp: false });
      } catch {
        return null;
      }
      return {
        url: channel.url,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            msgtype: "markdown",
            markdown: {
              content: `### ${isUrgent ? "🚨" : "⚠️"} ${fullTitle}\n> ${alert.message}`,
            },
          }),
        },
      };
    }

    case "feishu": {
      if (!channel.url) return null;
      try {
        assertSafeExternalUrl(channel.url, { allowHttp: false });
      } catch {
        return null;
      }
      return {
        url: channel.url,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            msg_type: "text",
            content: { text: `${fullTitle}\n${alert.message}` },
          }),
        },
      };
    }

    case "dingtalk": {
      if (!channel.url) return null;
      try {
        assertSafeExternalUrl(channel.url, { allowHttp: false });
      } catch {
        return null;
      }
      return {
        url: channel.url,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            msgtype: "markdown",
            markdown: {
              title: fullTitle,
              text: `### ${fullTitle}\n\n${alert.message}`,
            },
          }),
        },
      };
    }

    case "pushover": {
      if (!channel.token || !channel.chatId) return null;
      const payload: Record<string, unknown> = {
        token: channel.token,
        user: channel.chatId,
        title: fullTitle,
        message: alert.message,
        priority: isUrgent ? 1 : 0,
      };
      if (channel.sound) payload.sound = channel.sound;
      return {
        url: "https://api.pushover.net/1/messages.json",
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      };
    }

    case "webhook": {
      if (!channel.url) return null;
      try {
        assertSafeExternalUrl(channel.url, { allowHttp: false });
      } catch {
        return null;
      }
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(channel.headers ?? {}),
      };
      if (channel.token) headers.Authorization = `Bearer ${channel.token}`;
      return {
        url: channel.url,
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            source: "yoyi",
            site: siteTitle,
            alert,
          }),
        },
      };
    }
  }
}

export class AlertEngine {
  private configCache: AlertConfig | null = null;
  private stateCache: AlertRuntimeState | null = null;
  private readonly preloadedMeta: ReadonlyMap<string, string> | null;

  constructor(
    private readonly sql: SqlStorage,
    initialMeta?: ReadonlyMap<string, string>,
  ) {
    this.preloadedMeta = initialMeta ?? null;
  }

  getConfig(env: StoreEnvSnapshot): AlertConfig {
    if (this.configCache !== null) return this.configCache;
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_CONFIG_KEY)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_CONFIG_KEY,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        this.configCache = { ...defaultAlertConfig(env), ...(JSON.parse(raw) as Partial<AlertConfig>) };
        return this.configCache;
      } catch {
        // Fall through to defaults
      }
    }
    this.configCache = defaultAlertConfig(env);
    return this.configCache;
  }

  saveConfig(next: Partial<AlertConfig>, env: StoreEnvSnapshot): AlertConfig {
    const prev = this.getConfig(env);
    const prevById = new Map(prev.channels.map((c) => [c.id, c]));
    let nextChannels = prev.channels;
    if (Array.isArray(next.channels)) {
      nextChannels = next.channels.slice(0, 20).map((incoming) => {
        const existing = incoming.id ? prevById.get(incoming.id) : undefined;
        // Preserve stored token/url when sanitized UI echoes back masked values
        const resolvedUrl =
          incoming.url && !incoming.url.includes("••••")
            ? incoming.url.trim()
            : existing?.url;
        const resolvedToken =
          typeof incoming.token === "string" && incoming.token.trim().length > 0
            ? incoming.token.trim()
            : existing?.token;
        const resolvedHeaders = incoming.headers ?? existing?.headers;
        // Validate outbound URL immediately on save for URL-based channels
        if (resolvedUrl && (incoming.type === "bark" || incoming.type === "wecom" || incoming.type === "feishu" || incoming.type === "dingtalk" || incoming.type === "webhook")) {
          assertSafeExternalUrl(resolvedUrl, { allowHttp: false });
        }
        const cleaned: NotificationChannelConfig = {
          id: incoming.id || `ch-${Date.now()}`,
          name: String(incoming.name || incoming.type).slice(0, 64),
          type: incoming.type,
          enabled: Boolean(incoming.enabled),
          ...(incoming.minLevel !== undefined ? { minLevel: incoming.minLevel } : {}),
          ...(resolvedUrl ? { url: resolvedUrl } : {}),
          ...(resolvedToken ? { token: resolvedToken } : {}),
          ...(incoming.chatId ? { chatId: String(incoming.chatId).trim() } : {}),
          ...(incoming.sound ? { sound: String(incoming.sound).trim() } : {}),
          ...(resolvedHeaders ? { headers: resolvedHeaders } : {}),
        };
        return cleaned;
      });
    }
    const nextStaleWarn =
      typeof next.staleWarnMins === "number" && Number.isFinite(next.staleWarnMins) && next.staleWarnMins >= 5
        ? Math.round(next.staleWarnMins)
        : prev.staleWarnMins;
    const nextStaleUrgent =
      typeof next.staleUrgentMins === "number" && Number.isFinite(next.staleUrgentMins) && next.staleUrgentMins >= nextStaleWarn
        ? Math.round(next.staleUrgentMins)
        : next.staleWarnMins !== undefined
          ? Math.max(nextStaleWarn * 2, 30)
          : prev.staleUrgentMins;
    const nextRapidDelta =
      typeof next.rapidDeltaMgdl === "number" && Number.isFinite(next.rapidDeltaMgdl) && next.rapidDeltaMgdl >= 5
        ? Math.round(next.rapidDeltaMgdl)
        : prev.rapidDeltaMgdl;
    const merged: AlertConfig = {
      ...prev,
      ...next,
      staleWarnMins: nextStaleWarn,
      staleUrgentMins: nextStaleUrgent,
      rapidDeltaMgdl: nextRapidDelta,
      channels: nextChannels,
    };
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_CONFIG_KEY,
      JSON.stringify(merged),
    );
    this.configCache = merged;
    if (!merged.enabled) {
      this.clearAllActive();
    }
    return merged;
  }

  clearAllActive(): void {
    const state = this.getState();
    if (Object.keys(state.active).length === 0) return;
    state.active = {};
    this.persistState(state);
  }

  getState(): AlertRuntimeState {
    if (this.stateCache !== null) return this.stateCache;
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_STATE_KEY)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_STATE_KEY,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        this.stateCache = JSON.parse(raw) as AlertRuntimeState;
        return this.stateCache;
      } catch {
        // Reset corrupt state
      }
    }
    this.stateCache = { active: {}, snoozedUntil: {}, lastNotifiedAt: {}, history: [] };
    return this.stateCache;
  }

  private persistState(state: AlertRuntimeState): void {
    this.stateCache = state;
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_STATE_KEY,
      JSON.stringify(state),
    );
  }

  acknowledge(group: AlertGroup | "all", silenceMs = 30 * 60_000, nowMs = Date.now()): AlertRuntimeState {
    const state = this.getState();
    const safeMs = Number.isFinite(silenceMs) ? silenceMs : 30 * 60_000;
    const groups: AlertGroup[] =
      group === "all"
        ? ["urgent_low", "low", "high", "urgent_high", "rapid", "stale"]
        : [group];
    for (const g of groups) {
      // Medical safety cap: urgent_low snooze capped at 2h, others capped at 12h so an invalid
      // huge silenceTime can never silence life-critical alarms permanently.
      const maxForGroup = g === "urgent_low" ? 2 * 3600_000 : 12 * 3600_000;
      const clamped = Math.max(60_000, Math.min(maxForGroup, safeMs));
      state.snoozedUntil[g] = nowMs + clamped;
      delete state.active[g];
    }
    this.persistState(state);
    return state;
  }

  /**
   * Process newly evaluated alerts against active state, snoozes, and cooldowns.
   * Performs 0 SQLite writes when no alert state changes (steady-state in-range glucose!).
   */
  applyEvaluatedAlerts(
    evaluated: readonly ActiveAlert[],
    clearedGroups: readonly AlertGroup[],
    config: AlertConfig,
    nowMs = Date.now(),
  ): { toDispatch: ActiveAlert[]; cleared: AlertGroup[] } {
    const state = this.getState();
    const cooldownMs = Math.max(1, config.cooldownMins) * 60_000;
    const toDispatch: ActiveAlert[] = [];
    const cleared: AlertGroup[] = [];
    let dirty = false;

    for (const g of clearedGroups) {
      if (state.active[g]) {
        delete state.active[g];
        cleared.push(g);
        dirty = true;
      }
    }

    for (const alert of evaluated) {
      const snoozeUntil = state.snoozedUntil[alert.group] ?? 0;
      if (nowMs < snoozeUntil) continue;

      const prevActive = state.active[alert.group];
      if (!prevActive || prevActive.id !== alert.id || prevActive.level < alert.level) {
        state.active[alert.group] = alert;
        dirty = true;
      }

      const lastSent = state.lastNotifiedAt[alert.group] ?? 0;
      if (nowMs - lastSent >= cooldownMs) {
        state.lastNotifiedAt[alert.group] = nowMs;
        state.history = [alert, ...state.history].slice(0, 50);
        toDispatch.push(alert);
        dirty = true;
      }
    }

    if (dirty) {
      this.persistState(state);
    }
    return { toDispatch, cleared };
  }

  async dispatchAlert(
    alert: ActiveAlert,
    config: AlertConfig,
    siteTitle: string,
    fetchFn: typeof fetch = fetch,
  ): Promise<ChannelDispatchResult[]> {
    const targets = config.channels.filter(
      (ch) => ch.enabled && alert.level >= (ch.minLevel ?? 1),
    );
    if (targets.length === 0) return [];

    return await Promise.all(
      targets.map(async (channel): Promise<ChannelDispatchResult> => {
        const req = buildChannelRequest(channel, alert, siteTitle);
        if (!req) {
          return {
            channelId: channel.id,
            name: channel.name,
            type: channel.type,
            ok: false,
            error: "Incomplete channel configuration",
          };
        }
        try {
          const res = await fetchFn(req.url, {
            ...req.init,
            signal: AbortSignal.timeout(8_000),
          });
          return {
            channelId: channel.id,
            name: channel.name,
            type: channel.type,
            ok: res.ok,
            status: res.status,
            ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
          };
        } catch (err) {
          return {
            channelId: channel.id,
            name: channel.name,
            type: channel.type,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
  }
}
