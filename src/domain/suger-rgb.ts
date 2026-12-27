/**
 * Suger RGB (ESP32-C3 8x8 Pixel & LED Strip) device registry, config sanitization,
 * minimal-frame builders (< 512 B), and dedicated readable-only token management.
 *
 * CF Free-tier invariants:
 * - Zero new SQLite tables (single JSON key `suger_rgb_devices_v1` inside `meta`, max 16 devices).
 * - Zero extra SQL reads on cold boot (hydrated from `preloadedMeta` in `ensureSchemaAndLoadMeta`).
 * - Online status is computed live from `ctx.getWebSockets()` (0 SQL reads / 0 SQL writes).
 * - `lastSeenMs` persistence is throttled to >= 15 min unless metadata/config actually changed.
 */

import type { AuthService } from "../auth/auth-service";
import type { AuthSubject, EntryDoc } from "../types";

export const META_SUGER_RGB_DEVICES = "suger_rgb_devices_v1";
export const MAX_SUGER_RGB_DEVICES = 16;
export const SUGER_RGB_SUBJECT_NAME = "Suger RGB";
export const SUGER_RGB_SUBJECT_NOTES = "suger-rgb-lamp";

const DEVICE_ID_RE = /^[0-9a-f]{12}$/;
const LAST_SEEN_PERSIST_INTERVAL_MS = 15 * 60_000;
const DAY_SNOOZE_OPTIONS = [10, 15, 30] as const;
const NIGHT_SNOOZE_OPTIONS = [15, 30, 45, 60] as const;

export type SugerRgbVariant = "matrix8x8" | "strip";
export type LampCommand = "identify" | "snooze" | "unsnooze";

export interface Matrix8x8Config {
  displayStyle: 0 | 1 | 2;
  unitMode: 0 | 1 | 2;
  sceneEnabled: boolean;
  dayAlertOnly: boolean;
  daySnoozeMin: 10 | 15 | 30;
  nightEnabled: boolean;
  nightStartMin: number;
  nightEndMin: number;
  nightBehavior: 0 | 1;
  nightSnoozeMin: 15 | 30 | 45 | 60;
  tzOffsetMin: number;
}

export interface StripConfig {
  ledCount: number;
  dynamicTrend: boolean;
}

export type SugerRgbConfig = Matrix8x8Config | StripConfig;

export interface SugerRgbDeviceRecord {
  deviceId: string;
  name: string;
  variant: SugerRgbVariant;
  fw: string;
  rev: number;
  cloudEdited?: boolean;
  reportedRev?: number;
  config: SugerRgbConfig;
  firstSeenMs: number;
  lastSeenMs: number;
}

export interface SugerRgbPublicDevice {
  deviceId: string;
  name: string;
  variant: SugerRgbVariant;
  fw: string;
  rev: number;
  config: SugerRgbConfig;
  firstSeenMs: number;
  lastSeenMs: number;
  online: boolean;
}

export interface SugerRgbTokenInfo {
  subjectId: string;
  name: string;
  roles: string[];
  token: string;
  connectUrl: string;
}

export const DEFAULT_MATRIX8X8_CONFIG: Matrix8x8Config = {
  displayStyle: 2,
  unitMode: 0,
  sceneEnabled: false,
  dayAlertOnly: true,
  daySnoozeMin: 15,
  nightEnabled: true,
  nightStartMin: 1350,
  nightEndMin: 450,
  nightBehavior: 1,
  nightSnoozeMin: 30,
  tzOffsetMin: 480,
};

export const DEFAULT_STRIP_CONFIG: StripConfig = {
  ledCount: 30,
  dynamicTrend: true,
};

export function isValidDeviceId(raw: unknown): raw is string {
  return typeof raw === "string" && DEVICE_ID_RE.test(raw);
}

export function isValidVariant(raw: unknown): raw is SugerRgbVariant {
  return raw === "matrix8x8" || raw === "strip";
}

export function isValidLampCommand(raw: unknown): raw is LampCommand {
  return raw === "identify" || raw === "snooze" || raw === "unsnooze";
}

export function defaultDeviceName(deviceId: string, variant: SugerRgbVariant): string {
  const tail = deviceId.slice(-6).toUpperCase();
  return variant === "strip" ? `LED Strip (${tail})` : `Suger RGB (${tail})`;
}

export function sanitizeDeviceName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 48);
  return cleaned || fallback;
}

export function sanitizeFirmware(raw: unknown, fallback = ""): string {
  if (typeof raw !== "string") return fallback;
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 32);
}

function pickEnumInt<T extends number>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  const n = typeof raw === "number" ? Math.round(raw) : typeof raw === "string" && raw.trim() ? Math.round(Number(raw)) : NaN;
  if (Number.isFinite(n) && (allowed as readonly number[]).includes(n)) {
    return n as T;
  }
  return fallback;
}

function pickClampedInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === "number" ? Math.round(raw) : typeof raw === "string" && raw.trim() ? Math.round(Number(raw)) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

export function sanitizeMatrixConfig(raw: unknown, base: Matrix8x8Config = DEFAULT_MATRIX8X8_CONFIG): Matrix8x8Config {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    displayStyle: pickEnumInt(obj.displayStyle, [0, 1, 2] as const, base.displayStyle),
    unitMode: pickEnumInt(obj.unitMode, [0, 1, 2] as const, base.unitMode),
    sceneEnabled: pickBool(obj.sceneEnabled, base.sceneEnabled),
    dayAlertOnly: pickBool(obj.dayAlertOnly, base.dayAlertOnly),
    daySnoozeMin: pickEnumInt(obj.daySnoozeMin, DAY_SNOOZE_OPTIONS, base.daySnoozeMin),
    nightEnabled: pickBool(obj.nightEnabled, base.nightEnabled),
    nightStartMin: pickClampedInt(obj.nightStartMin, 0, 1439, base.nightStartMin),
    nightEndMin: pickClampedInt(obj.nightEndMin, 0, 1439, base.nightEndMin),
    nightBehavior: pickEnumInt(obj.nightBehavior, [0, 1] as const, base.nightBehavior),
    nightSnoozeMin: pickEnumInt(obj.nightSnoozeMin, NIGHT_SNOOZE_OPTIONS, base.nightSnoozeMin),
    tzOffsetMin: pickClampedInt(obj.tzOffsetMin, -720, 840, base.tzOffsetMin),
  };
}

export function sanitizeStripConfig(raw: unknown, base: StripConfig = DEFAULT_STRIP_CONFIG): StripConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    ledCount: pickClampedInt(obj.ledCount, 1, 128, base.ledCount),
    dynamicTrend: pickBool(obj.dynamicTrend, base.dynamicTrend),
  };
}

export function sanitizeConfigForVariant(
  variant: SugerRgbVariant,
  raw: unknown,
  existing?: SugerRgbConfig,
): SugerRgbConfig {
  if (variant === "strip") {
    const base = existing && "ledCount" in existing ? existing : DEFAULT_STRIP_CONFIG;
    return sanitizeStripConfig(raw, base);
  }
  const base = existing && "displayStyle" in existing ? existing : DEFAULT_MATRIX8X8_CONFIG;
  return sanitizeMatrixConfig(raw, base);
}

export function configsEqual(a: SugerRgbConfig, b: SugerRgbConfig): boolean {
  const aKeys = Object.keys(a) as Array<keyof SugerRgbConfig>;
  const bKeys = Object.keys(b) as Array<keyof SugerRgbConfig>;
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if ((a as unknown as Record<string, unknown>)[key] !== (b as unknown as Record<string, unknown>)[key]) {
      return false;
    }
  }
  return true;
}

export function toPublicDevice(record: SugerRgbDeviceRecord, online: boolean): SugerRgbPublicDevice {
  return {
    deviceId: record.deviceId,
    name: record.name,
    variant: record.variant,
    fw: record.fw,
    rev: record.rev,
    config: { ...record.config },
    firstSeenMs: record.firstSeenMs,
    lastSeenMs: record.lastSeenMs,
    online,
  };
}

// --- Compact outbound WebSocket frames (strictly < 512 B) ---

export function buildLampGlucoseFrame(entry: EntryDoc | null, units: string, nowMs = Date.now()): string {
  const normalizedUnits = units === "mg/dl" ? "mg/dl" : "mmol";
  if (entry && typeof entry.sgv === "number" && Number.isFinite(entry.sgv)) {
    return JSON.stringify({
      type: "lamp_glucose",
      sgv: Math.round(entry.sgv),
      date: entry.date,
      direction: entry.direction || "NONE",
      serverTimeEpoch: nowMs,
      units: normalizedUnits,
    });
  }
  return JSON.stringify({
    type: "lamp_glucose",
    sgv: null,
    direction: "NONE",
    serverTimeEpoch: nowMs,
    units: normalizedUnits,
  });
}

export function buildLampConfigFrame(device: Pick<SugerRgbDeviceRecord, "deviceId" | "rev" | "config">): string {
  return JSON.stringify({
    type: "lamp_config",
    deviceId: device.deviceId,
    rev: device.rev,
    config: device.config,
  });
}

export function buildLampAckFrame(deviceId: string, rev: number, nowMs = Date.now()): string {
  return JSON.stringify({
    type: "lamp_ack",
    deviceId,
    rev,
    serverTimeEpoch: nowMs,
  });
}

export function buildLampCmdFrame(deviceId: string, cmd: LampCommand, minutes?: number): string {
  if (cmd === "snooze" && typeof minutes === "number" && Number.isFinite(minutes)) {
    const clamped = Math.max(1, Math.min(120, Math.round(minutes)));
    return JSON.stringify({
      type: "lamp_cmd",
      deviceId,
      cmd,
      minutes: clamped,
    });
  }
  return JSON.stringify({
    type: "lamp_cmd",
    deviceId,
    cmd,
  });
}

// --- Dedicated minimal readable-only Subject Token helpers ---

export function formatSubjectAccessToken(subject: Pick<AuthSubject, "name" | "accessSecret">): string {
  const slug = subject.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "token";
  return `${slug}-${subject.accessSecret}`;
}

function isReadableOnlySubject(subject: AuthSubject): boolean {
  return (
    Array.isArray(subject.roles) &&
    subject.roles.includes("readable") &&
    !subject.roles.includes("admin")
  );
}

export function findSugerRgbSubject(auth: AuthService): AuthSubject | null {
  const subjects = auth.listSubjects();
  const byNotes = subjects.find((s) => s.notes === SUGER_RGB_SUBJECT_NOTES && isReadableOnlySubject(s));
  if (byNotes) return byNotes;
  const byName = subjects.find(
    (s) => s.name.trim().toLowerCase() === SUGER_RGB_SUBJECT_NAME.toLowerCase() && isReadableOnlySubject(s),
  );
  return byName ?? null;
}

export function buildSugerRgbTokenInfo(subject: AuthSubject, origin: string): SugerRgbTokenInfo {
  const token = formatSubjectAccessToken(subject);
  const cleanOrigin = origin.replace(/\/+$/, "");
  return {
    subjectId: subject.id,
    name: subject.name,
    roles: [...subject.roles],
    token,
    connectUrl: `${cleanOrigin}/?token=${encodeURIComponent(token)}`,
  };
}

export function ensureSugerRgbToken(
  auth: AuthService,
  origin: string,
  opts?: { rotate?: boolean; onRevoked?: (subjectId: string) => void },
): SugerRgbTokenInfo & { created: boolean; rotated: boolean } {
  const existing = findSugerRgbSubject(auth);
  if (existing && !opts?.rotate) {
    return {
      ...buildSugerRgbTokenInfo(existing, origin),
      created: false,
      rotated: false,
    };
  }

  let rotated = false;
  if (existing && opts?.rotate) {
    const removed = auth.deleteSubject(existing.id);
    if (removed) {
      rotated = true;
      opts.onRevoked?.(existing.id);
    }
  }

  const { subject } = auth.createSubject(SUGER_RGB_SUBJECT_NAME, ["readable"], SUGER_RGB_SUBJECT_NOTES);
  return {
    ...buildSugerRgbTokenInfo(subject, origin),
    created: true,
    rotated,
  };
}

// --- Single-key meta device registry ---

interface StoredRegistryPayload {
  v: 1;
  devices: SugerRgbDeviceRecord[];
}

export class SugerRgbRegistry {
  private readonly devices = new Map<string, SugerRgbDeviceRecord>();
  private readonly persistedLastSeen = new Map<string, number>();

  constructor(
    private readonly sql: SqlStorage,
    initialMeta?: ReadonlyMap<string, string>,
  ) {
    const raw = initialMeta !== undefined
      ? initialMeta.get(META_SUGER_RGB_DEVICES)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ?",
          META_SUGER_RGB_DEVICES,
        ).toArray()[0]?.value;

    if (raw) {
      this.hydrateFromJson(raw);
    }
  }

  private hydrateFromJson(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredRegistryPayload>;
      if (!parsed || !Array.isArray(parsed.devices)) return;
      for (const item of parsed.devices) {
        if (this.devices.size >= MAX_SUGER_RGB_DEVICES) break;
        if (!item || typeof item !== "object") continue;
        if (!isValidDeviceId(item.deviceId) || !isValidVariant(item.variant)) continue;
        const rev = typeof item.rev === "number" && Number.isInteger(item.rev) && item.rev >= 0 ? item.rev : 0;
        const reportedRev =
          typeof item.reportedRev === "number" && Number.isInteger(item.reportedRev) && item.reportedRev >= 0
            ? item.reportedRev
            : undefined;
        const firstSeenMs = typeof item.firstSeenMs === "number" && Number.isFinite(item.firstSeenMs) ? item.firstSeenMs : 0;
        const lastSeenMs = typeof item.lastSeenMs === "number" && Number.isFinite(item.lastSeenMs) ? item.lastSeenMs : firstSeenMs;
        const rec: SugerRgbDeviceRecord = {
          deviceId: item.deviceId,
          name: sanitizeDeviceName(item.name, defaultDeviceName(item.deviceId, item.variant)),
          variant: item.variant,
          fw: sanitizeFirmware(item.fw),
          rev,
          ...(item.cloudEdited === true || rev > 0 ? { cloudEdited: true } : {}),
          ...(reportedRev !== undefined ? { reportedRev } : {}),
          config: sanitizeConfigForVariant(item.variant, item.config),
          firstSeenMs,
          lastSeenMs,
        };
        this.devices.set(rec.deviceId, rec);
        this.persistedLastSeen.set(rec.deviceId, lastSeenMs);
      }
    } catch {
      // Ignore corrupt meta blob
    }
  }

  private persist(): void {
    const payload: StoredRegistryPayload = {
      v: 1,
      devices: [...this.devices.values()],
    };
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
      META_SUGER_RGB_DEVICES,
      JSON.stringify(payload),
    );
  }

  listDevices(): SugerRgbDeviceRecord[] {
    return [...this.devices.values()].sort((a, b) => (a.firstSeenMs - b.firstSeenMs) || a.deviceId.localeCompare(b.deviceId));
  }

  getDevice(deviceId: string): SugerRgbDeviceRecord | null {
    return this.devices.get(deviceId) ?? null;
  }

  registerHello(
    input: {
      deviceId: string;
      variant: SugerRgbVariant;
      fw?: unknown;
      remoteRev?: unknown;
      config?: unknown;
    },
    nowMs = Date.now(),
  ):
    | { ok: true; device: SugerRgbDeviceRecord; shouldPushConfig: boolean; isNew: boolean }
    | { ok: false; code: "device_limit_reached" } {
    const fw = sanitizeFirmware(input.fw);
    const remoteRev =
      typeof input.remoteRev === "number" && Number.isInteger(input.remoteRev) && input.remoteRev >= 0
        ? input.remoteRev
        : 0;

    const existing = this.devices.get(input.deviceId);
    if (existing) {
      let dirty = false;

      if (existing.variant !== input.variant) {
        existing.variant = input.variant;
        existing.config = sanitizeConfigForVariant(input.variant, input.config);
        dirty = true;
      } else if (!existing.cloudEdited && existing.rev === 0 && input.config && typeof input.config === "object") {
        const syncedCfg = sanitizeConfigForVariant(input.variant, input.config, existing.config);
        if (!configsEqual(existing.config, syncedCfg)) {
          existing.config = syncedCfg;
          dirty = true;
        }
      }

      if (fw && fw !== existing.fw) {
        existing.fw = fw;
        dirty = true;
      }

      if (remoteRev > (existing.reportedRev ?? 0)) {
        existing.reportedRev = remoteRev;
        dirty = true;
      }

      existing.lastSeenMs = nowMs;
      const lastPersisted = this.persistedLastSeen.get(existing.deviceId) ?? 0;
      if (nowMs - lastPersisted >= LAST_SEEN_PERSIST_INTERVAL_MS) {
        dirty = true;
      }

      if (dirty) {
        this.persist();
        this.persistedLastSeen.set(existing.deviceId, nowMs);
      }

      const shouldPushConfig = existing.rev > 0 && existing.rev > remoteRev;
      return { ok: true, device: existing, shouldPushConfig, isNew: false };
    }

    if (this.devices.size >= MAX_SUGER_RGB_DEVICES) {
      return { ok: false, code: "device_limit_reached" };
    }

    const record: SugerRgbDeviceRecord = {
      deviceId: input.deviceId,
      name: defaultDeviceName(input.deviceId, input.variant),
      variant: input.variant,
      fw,
      rev: 0,
      ...(remoteRev > 0 ? { reportedRev: remoteRev } : {}),
      config: sanitizeConfigForVariant(input.variant, input.config),
      firstSeenMs: nowMs,
      lastSeenMs: nowMs,
    };
    this.devices.set(record.deviceId, record);
    this.persist();
    this.persistedLastSeen.set(record.deviceId, nowMs);
    return { ok: true, device: record, shouldPushConfig: false, isNew: true };
  }

  updateDevice(
    deviceId: string,
    patch: { name?: unknown; config?: unknown },
  ): { device: SugerRgbDeviceRecord; configChanged: boolean } | null {
    const existing = this.devices.get(deviceId);
    if (!existing) return null;

    let dirty = false;
    let configChanged = false;

    if (patch.name !== undefined) {
      const nextName = sanitizeDeviceName(patch.name, existing.name);
      if (nextName !== existing.name) {
        existing.name = nextName;
        dirty = true;
      }
    }

    if (patch.config !== undefined) {
      const nextConfig = sanitizeConfigForVariant(existing.variant, patch.config, existing.config);
      if (!configsEqual(existing.config, nextConfig)) {
        existing.config = nextConfig;
        existing.rev = Math.max(existing.rev, existing.reportedRev ?? 0) + 1;
        existing.cloudEdited = true;
        configChanged = true;
        dirty = true;
      }
    }

    if (dirty) {
      this.persist();
    }

    return { device: existing, configChanged };
  }

  deleteDevice(deviceId: string): boolean {
    const existed = this.devices.delete(deviceId);
    this.persistedLastSeen.delete(deviceId);
    if (existed) {
      this.persist();
    }
    return existed;
  }
}
