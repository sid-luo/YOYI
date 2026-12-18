/**
 * Active Nightscout Profile resolver.
 * Supports multi-profile stores, Profile Switch treatments (with duration expiry & percentage scaling),
 * and time-of-day schedule lookups for basal, ISF (sens), CR (carbratio), and targets.
 */

import type { ProfileDoc, TreatmentDoc } from "../types";

export interface TimeScheduleEntry {
  time: string;
  timeAsSeconds?: number;
  value: number | string;
}

export interface ProfileDefinition {
  dia: number;
  carbs_hr: number;
  delay: number;
  timezone?: string;
  units?: string;
  basal: TimeScheduleEntry[];
  sens: TimeScheduleEntry[];
  carbratio: TimeScheduleEntry[];
  target_low: TimeScheduleEntry[];
  target_high: TimeScheduleEntry[];
}

export interface ActiveProfileState {
  name: string;
  percentage: number;
  dia: number;
  carbsHr: number;
  delayMin: number;
  units: "mg/dl" | "mmol";
  basal: number;
  sens: number;
  carbRatio: number;
  targetLow: number;
  targetHigh: number;
  source: "default" | "switch" | "fallback";
}

function parseSecondsOfDay(entry: TimeScheduleEntry): number {
  if (typeof entry.timeAsSeconds === "number" && Number.isFinite(entry.timeAsSeconds)) {
    return entry.timeAsSeconds;
  }
  const parts = String(entry.time ?? "00:00").split(":");
  const h = Number(parts[0] ?? 0);
  const m = Number(parts[1] ?? 0);
  const s = Number(parts[2] ?? 0);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 3600 + m * 60 + (Number.isFinite(s) ? s : 0);
}

function lookupScheduleValue(
  entries: readonly TimeScheduleEntry[] | undefined,
  secondsOfDay: number,
  fallback: number,
): number {
  if (!Array.isArray(entries) || entries.length === 0) return fallback;
  const sorted = [...entries]
    .map((e) => ({ sec: parseSecondsOfDay(e), val: Number(e.value) }))
    .filter((e) => Number.isFinite(e.val))
    .sort((a, b) => a.sec - b.sec);
  if (sorted.length === 0) return fallback;
  let chosen = sorted[0]!.val;
  for (const item of sorted) {
    if (item.sec <= secondsOfDay) chosen = item.val;
    else break;
  }
  return chosen;
}

function secondsOfDayUtc(nowMs: number, utcOffsetMinutes = 0): number {
  const localMs = nowMs + utcOffsetMinutes * 60_000;
  const d = new Date(localMs);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

function extractDiaHours(
  rawDef: Record<string, unknown> | undefined,
  latestProfileSwitch: TreatmentDoc | null,
): number | null {
  const tryNumericHours = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 && n <= 24 ? Math.round(n * 10) / 10 : null;
  };
  const tryInsulinEndMs = (cfg: unknown): number | null => {
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return null;
    const ms = Number((cfg as Record<string, unknown>).insulinEndTime);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return tryNumericHours(ms / 3_600_000);
  };

  if (rawDef) {
    const direct = tryNumericHours(rawDef.dia);
    if (direct !== null) return direct;
    const fromDefCfg = tryInsulinEndMs(rawDef.iCfg) ?? tryInsulinEndMs(rawDef.icfg);
    if (fromDefCfg !== null) return fromDefCfg;
  }

  if (latestProfileSwitch) {
    const sw = latestProfileSwitch as unknown as Record<string, unknown>;
    const fromSwCfg = tryInsulinEndMs(sw.icfg) ?? tryInsulinEndMs(sw.iCfg);
    if (fromSwCfg !== null) return fromSwCfg;
    if (typeof sw.profileJson === "string" && sw.profileJson.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(sw.profileJson) as Record<string, unknown>;
        const fromJson = tryNumericHours(parsed.dia)
          ?? tryInsulinEndMs(parsed.iCfg)
          ?? tryInsulinEndMs(parsed.icfg);
        if (fromJson !== null) return fromJson;
      } catch {
        // Ignore malformed profileJson
      }
    }
  }
  return null;
}

export function resolveActiveProfile(
  profileDoc: ProfileDoc | null,
  latestProfileSwitch: TreatmentDoc | null,
  nowMs = Date.now(),
  defaultUnits: "mg/dl" | "mmol" = "mmol",
): ActiveProfileState {
  const fallback: ActiveProfileState = {
    name: "Default",
    percentage: 100,
    dia: 3,
    carbsHr: 20,
    delayMin: 20,
    units: defaultUnits,
    basal: 0.8,
    sens: defaultUnits === "mmol" ? 2.8 : 50,
    carbRatio: 10,
    targetLow: defaultUnits === "mmol" ? 4.4 : 80,
    targetHigh: defaultUnits === "mmol" ? 10.0 : 180,
    source: "fallback",
  };

  if (!profileDoc || !profileDoc.store || typeof profileDoc.store !== "object") {
    return fallback;
  }

  let activeName = profileDoc.defaultProfile || Object.keys(profileDoc.store)[0] || "Default";
  let percentage = 100;
  let source: ActiveProfileState["source"] = "default";
  let utcOffset = 0;

  // Check if latest Profile Switch treatment is still active
  if (latestProfileSwitch && latestProfileSwitch.mills <= nowMs) {
    const durationMin = typeof latestProfileSwitch.duration === "number" ? latestProfileSwitch.duration : 0;
    const isPermanent = durationMin <= 0;
    const expiresAt = latestProfileSwitch.mills + durationMin * 60_000;
    if (isPermanent || nowMs < expiresAt) {
      if (typeof latestProfileSwitch.profile === "string" && latestProfileSwitch.profile in profileDoc.store) {
        activeName = latestProfileSwitch.profile;
        source = "switch";
      }
      if (typeof latestProfileSwitch.percentage === "number" && latestProfileSwitch.percentage > 0) {
        percentage = latestProfileSwitch.percentage;
        source = "switch";
      }
      if (typeof latestProfileSwitch.utcOffset === "number") {
        utcOffset = latestProfileSwitch.utcOffset;
      }
    }
  }

  const rawDef = (profileDoc.store[activeName] ?? Object.values(profileDoc.store)[0]) as Partial<ProfileDefinition> | undefined;
  if (!rawDef) return fallback;

  const scale = percentage / 100;
  const secOfDay = secondsOfDayUtc(nowMs, utcOffset);
  const rawUnits = String(rawDef.units ?? profileDoc.units ?? defaultUnits).toLowerCase();
  const units: "mg/dl" | "mmol" = rawUnits.includes("mg") ? "mg/dl" : "mmol";

  const dia = extractDiaHours(rawDef as Record<string, unknown>, latestProfileSwitch);
  const carbsHr = Number(rawDef.carbs_hr);
  const delayMin = Number(rawDef.delay);

  const rawBasal = lookupScheduleValue(rawDef.basal, secOfDay, fallback.basal);
  const rawSens = lookupScheduleValue(rawDef.sens, secOfDay, fallback.sens);
  const rawCr = lookupScheduleValue(rawDef.carbratio, secOfDay, fallback.carbRatio);
  const targetLow = lookupScheduleValue(rawDef.target_low, secOfDay, fallback.targetLow);
  const targetHigh = lookupScheduleValue(rawDef.target_high, secOfDay, fallback.targetHigh);

  return {
    name: activeName,
    percentage,
    dia: dia ?? fallback.dia,
    carbsHr: Number.isFinite(carbsHr) && carbsHr > 0 ? carbsHr : fallback.carbsHr,
    delayMin: Number.isFinite(delayMin) && delayMin >= 0 ? delayMin : fallback.delayMin,
    units,
    basal: Math.round(rawBasal * scale * 1000) / 1000,
    sens: Math.round((rawSens / scale) * 100) / 100,
    carbRatio: Math.round((rawCr / scale) * 100) / 100,
    targetLow,
    targetHigh,
    source,
  };
}
