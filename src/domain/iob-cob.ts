/**
 * IOB (Insulin On Board) and COB (Carbs On Board) calculators.
 *
 * Strategy (matching Nightscout 15.0.9 best practices):
 * 1. Prefer fresh (< 30 min) closed-loop devicestatus readings from Loop / OpenAPS / AAPS.
 * 2. Fall back to deterministic Walsh bilinear insulin decay & linear delayed carb absorption
 *    computed directly from recent treatments + active Profile.
 */

import type { DeviceStatusDoc, TreatmentDoc } from "../types";
import type { ActiveProfileState } from "./profile";

const LOOP_STALE_MS = 30 * 60_000;

export interface IobResult {
  iob: number;
  basaliob?: number;
  activity: number;
  source: string;
  time: number;
  display: string;
  displayLine: string;
}

export interface CobResult {
  cob: number;
  isDecaying: boolean;
  source: string;
  timestamp: number;
  display: string;
  displayLine: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Walsh bilinear insulin activity curve used by Nightscout careportal/iob.
 * Returns remaining fraction of insulin in [0, 1] and instantaneous decay activity (U/min).
 */
export function walshInsulinDecay(
  minutesAgo: number,
  diaHours: number,
): { remainingRatio: number; activityPerMin: number } {
  const diaMin = Math.max(120, diaHours * 60);
  if (minutesAgo < 0 || minutesAgo >= diaMin) {
    return { remainingRatio: 0, activityPerMin: 0 };
  }
  const peakMin = 75;
  const scaleFactor = 3 / diaHours;
  const scaledMin = minutesAgo * scaleFactor;
  const peak = peakMin;

  let remaining = 0;
  let activity = 0;
  if (scaledMin < peak) {
    const x = scaledMin / 5;
    remaining = 1 - 0.001852 * x * x + 0.001852 * x;
    activity = (scaleFactor * (2 * 0.001852 * x - 0.001852)) / 5;
  } else {
    const x = (scaledMin - peak) / 5;
    remaining = 0.001323 * x * x - 0.054233 * x + 0.55556;
    activity = (scaleFactor * (0.054233 - 2 * 0.001323 * x)) / 5;
  }
  return {
    remainingRatio: Math.max(0, Math.min(1, remaining)),
    activityPerMin: Math.max(0, activity),
  };
}

function parseSnapshotTimeMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.trunc(raw), fallbackMs);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(parsed, fallbackMs);
    }
  }
  return fallbackMs;
}

function parseDecisionTimeMs(decision: Record<string, unknown> | undefined): number {
  if (!decision) return 0;
  const raw = decision.timestamp ?? decision.deliverAt;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

/**
 * Pick the fresher OpenAPS/Trio determination between `enacted` and `suggested`.
 * Trio frequently emits a newer `suggested` right after manual meal/bolus/TempTarget updates
 * while keeping the previous `enacted` snapshot in the same devicestatus payload.
 */
export function pickLatestOpenApsDecision(
  openaps: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!openaps || typeof openaps !== "object") return undefined;
  const enacted =
    openaps.enacted && typeof openaps.enacted === "object"
      ? (openaps.enacted as Record<string, unknown>)
      : undefined;
  const suggested =
    openaps.suggested && typeof openaps.suggested === "object"
      ? (openaps.suggested as Record<string, unknown>)
      : undefined;
  if (enacted && suggested) {
    const enactedTs = parseDecisionTimeMs(enacted);
    const suggestedTs = parseDecisionTimeMs(suggested);
    return suggestedTs > enactedTs ? suggested : enacted;
  }
  return enacted ?? suggested;
}

function extractClosedLoopIob(ds: DeviceStatusDoc | null, nowMs: number): IobResult | null {
  if (!ds || nowMs - ds.mills > LOOP_STALE_MS) return null;

  const openaps = ds.openaps as Record<string, unknown> | undefined;
  if (openaps && typeof openaps === "object") {
    const rawIob = openaps.iob;
    const iobEntry = Array.isArray(rawIob) ? rawIob[0] : rawIob;
    if (iobEntry && typeof iobEntry === "object") {
      const rec = iobEntry as Record<string, unknown>;
      if (typeof rec.iob === "number" && Number.isFinite(rec.iob)) {
        const val = round2(rec.iob);
        const snapTime = parseSnapshotTimeMs(rec.time ?? rec.timestamp, ds.mills);
        const result: IobResult = {
          iob: val,
          activity: typeof rec.activity === "number" ? round2(rec.activity) : 0,
          source: "OpenAPS",
          time: snapTime,
          display: val.toFixed(2),
          displayLine: `IOB: ${val.toFixed(2)}U`,
        };
        if (typeof rec.basaliob === "number") result.basaliob = round2(rec.basaliob);
        return result;
      }
    }
    // Trio may upload openaps.enacted / openaps.suggested with `IOB` before `openaps.iob` is populated.
    const latestDec = pickLatestOpenApsDecision(openaps);
    if (latestDec && typeof latestDec.IOB === "number" && Number.isFinite(latestDec.IOB)) {
      const val = round2(latestDec.IOB);
      const snapTime = parseSnapshotTimeMs(latestDec.timestamp ?? latestDec.deliverAt, ds.mills);
      return {
        iob: val,
        activity: 0,
        source: "OpenAPS",
        time: snapTime,
        display: val.toFixed(2),
        displayLine: `IOB: ${val.toFixed(2)}U`,
      };
    }
  }

  const loop = ds.loop as Record<string, unknown> | undefined;
  if (loop && typeof loop === "object") {
    const iobObj = loop.iob as Record<string, unknown> | undefined;
    if (iobObj && typeof iobObj.iob === "number" && Number.isFinite(iobObj.iob)) {
      const val = round2(iobObj.iob);
      const snapTime = parseSnapshotTimeMs(iobObj.timestamp, ds.mills);
      return {
        iob: val,
        activity: 0,
        source: "Loop",
        time: snapTime,
        display: val.toFixed(2),
        displayLine: `IOB: ${val.toFixed(2)}U`,
      };
    }
  }

  return null;
}

export function calculateIob(
  treatments: readonly TreatmentDoc[],
  latestDeviceStatus: DeviceStatusDoc | null,
  profile: ActiveProfileState,
  nowMs = Date.now(),
): IobResult {
  const fromLoop = extractClosedLoopIob(latestDeviceStatus, nowMs);
  const diaMs = profile.dia * 3600_000;

  if (fromLoop) {
    // Overlay any fresh manual/Careportal boluses recorded AFTER the last closed-loop devicestatus snapshot
    // so the dashboard reflects newly logged insulin immediately until the loop uploads its next calculation.
    let deltaIob = 0;
    let deltaActivity = 0;
    let added = false;
    for (const t of treatments) {
      if (typeof t.insulin !== "number" || t.insulin <= 0) continue;
      if (t.mills <= fromLoop.time) continue;
      const ageMs = nowMs - t.mills;
      if (ageMs < 0 || ageMs >= diaMs) continue;
      const { remainingRatio, activityPerMin } = walshInsulinDecay(ageMs / 60_000, profile.dia);
      deltaIob += t.insulin * remainingRatio;
      deltaActivity += t.insulin * activityPerMin;
      added = true;
    }
    if (!added) return fromLoop;
    const val = round2(fromLoop.iob + deltaIob);
    return {
      ...fromLoop,
      iob: val,
      activity: Math.round((fromLoop.activity + deltaActivity) * 10000) / 10000,
      source: `${fromLoop.source}+Careportal`,
      time: nowMs,
      display: val.toFixed(2),
      displayLine: `IOB: ${val.toFixed(2)}U`,
    };
  }

  let totalIob = 0;
  let totalActivity = 0;

  for (const t of treatments) {
    if (typeof t.insulin !== "number" || t.insulin <= 0) continue;
    const ageMs = nowMs - t.mills;
    if (ageMs < 0 || ageMs >= diaMs) continue;
    const { remainingRatio, activityPerMin } = walshInsulinDecay(ageMs / 60_000, profile.dia);
    totalIob += t.insulin * remainingRatio;
    totalActivity += t.insulin * activityPerMin;
  }

  const val = round2(totalIob);
  return {
    iob: val,
    activity: Math.round(totalActivity * 10000) / 10000,
    source: "Careportal",
    time: nowMs,
    display: val.toFixed(2),
    displayLine: `IOB: ${val.toFixed(2)}U`,
  };
}

function extractClosedLoopCob(ds: DeviceStatusDoc | null, nowMs: number): CobResult | null {
  if (!ds || nowMs - ds.mills > LOOP_STALE_MS) return null;

  const loop = ds.loop as Record<string, unknown> | undefined;
  if (loop && typeof loop === "object") {
    const cobObj = loop.cob as Record<string, unknown> | undefined;
    if (cobObj && typeof cobObj.cob === "number" && Number.isFinite(cobObj.cob)) {
      const val = round1(cobObj.cob);
      const snapTime = parseSnapshotTimeMs(cobObj.timestamp, ds.mills);
      return {
        cob: val,
        isDecaying: val > 0,
        source: "Loop",
        timestamp: snapTime,
        display: String(val),
        displayLine: `COB: ${val}g`,
      };
    }
  }

  const openaps = ds.openaps as Record<string, unknown> | undefined;
  if (openaps && typeof openaps === "object") {
    const latestDec = pickLatestOpenApsDecision(openaps);
    if (latestDec && typeof latestDec.COB === "number" && Number.isFinite(latestDec.COB)) {
      const val = round1(latestDec.COB);
      const snapTime = parseSnapshotTimeMs(latestDec.timestamp ?? latestDec.deliverAt, ds.mills);
      return {
        cob: val,
        isDecaying: val > 0,
        source: "OpenAPS",
        timestamp: snapTime,
        display: String(val),
        displayLine: `COB: ${val}g`,
      };
    }
  }

  return null;
}

export function calculateCob(
  treatments: readonly TreatmentDoc[],
  latestDeviceStatus: DeviceStatusDoc | null,
  profile: ActiveProfileState,
  nowMs = Date.now(),
): CobResult {
  const fromLoop = extractClosedLoopCob(latestDeviceStatus, nowMs);
  const carbsPerMin = profile.carbsHr / 60;

  if (fromLoop) {
    let deltaCob = 0;
    let deltaDecaying = false;
    let added = false;
    for (const t of treatments) {
      if (typeof t.carbs !== "number" || t.carbs <= 0) continue;
      if (t.mills <= fromLoop.timestamp || t.mills > nowMs || nowMs - t.mills > 12 * 3600_000) continue;
      const elapsedMin = (nowMs - t.mills) / 60_000;
      const effectiveMin = Math.max(0, elapsedMin - profile.delayMin);
      const absorbed = effectiveMin * carbsPerMin;
      const left = Math.max(0, t.carbs - absorbed);
      if (left > 0) {
        deltaCob += left;
        if (effectiveMin > 0) deltaDecaying = true;
        added = true;
      }
    }
    if (!added) return fromLoop;
    const val = round1(fromLoop.cob + deltaCob);
    return {
      ...fromLoop,
      cob: val,
      isDecaying: fromLoop.isDecaying || deltaDecaying,
      source: `${fromLoop.source}+Careportal`,
      timestamp: nowMs,
      display: String(val),
      displayLine: `COB: ${val}g`,
    };
  }

  // Linear delayed carb absorption: carbs absorb after `delayMin` at `carbsHr` g/hour
  let remaining = 0;
  let decaying = false;

  const carbTreatments = treatments
    .filter((t) => typeof t.carbs === "number" && t.carbs > 0 && t.mills <= nowMs && nowMs - t.mills <= 12 * 3600_000)
    .sort((a, b) => a.mills - b.mills);

  for (const t of carbTreatments) {
    const elapsedMin = (nowMs - t.mills) / 60_000;
    const effectiveMin = Math.max(0, elapsedMin - profile.delayMin);
    const absorbed = effectiveMin * carbsPerMin;
    const left = Math.max(0, t.carbs! - absorbed);
    if (left > 0) {
      remaining += left;
      if (effectiveMin > 0) decaying = true;
    }
  }

  const val = round1(remaining);
  return {
    cob: val,
    isDecaying: decaying,
    source: "Careportal",
    timestamp: nowMs,
    display: String(val),
    displayLine: `COB: ${val}g`,
  };
}
