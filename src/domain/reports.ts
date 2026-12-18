/**
 * Clinical glucose statistics & AGP (Ambulatory Glucose Profile) report engine.
 *
 * Follows ATTD international consensus thresholds:
 * - Very Low:  < 54 mg/dL (< 3.0 mmol/L)
 * - Low:       54–69 mg/dL (3.0–3.9 mmol/L)
 * - In Range:  70–180 mg/dL (3.9–10.0 mmol/L)  [or user-configured target bounds]
 * - High:      181–250 mg/dL (10.1–13.9 mmol/L)
 * - Very High: > 250 mg/dL (> 13.9 mmol/L)
 * - GMI (%)  = 3.31 + 0.02392 * mean_mgdl
 * - CV (%)   = (SD / mean) * 100
 */

import type { EntryDoc, TreatmentDoc } from "../types";
import { toMmol } from "../utils/helpers";

export interface AgpHourBucket {
  hour: number;
  count: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface DailyReportRow {
  date: string;
  count: number;
  meanMgdl: number;
  meanMmol: number;
  minMgdl: number;
  maxMgdl: number;
  tirPct: number;
  lowPct: number;
  highPct: number;
  totalCarbs: number;
  totalInsulin: number;
}

export interface GlucoseReportSummary {
  fromMs: number;
  toMs: number;
  days: number;
  readingCount: number;
  activePct: number;
  meanMgdl: number | null;
  meanMmol: number | null;
  sdMgdl: number | null;
  cvPct: number | null;
  gmiPct: number | null;
  minMgdl: number | null;
  maxMgdl: number | null;
  thresholds: {
    veryLow: number;
    low: number;
    high: number;
    veryHigh: number;
  };
  tir: {
    veryLowCount: number;
    lowCount: number;
    inRangeCount: number;
    highCount: number;
    veryHighCount: number;
    veryLowPct: number;
    lowPct: number;
    inRangePct: number;
    highPct: number;
    veryHighPct: number;
  };
  agp: AgpHourBucket[];
  daily: DailyReportRow[];
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const weight = idx - lo;
  return round1(sorted[lo]! * (1 - weight) + sorted[hi]! * weight);
}

function formatLocalDay(ms: number, tzOffsetMin: number): { dayKey: string; hour: number } {
  const local = new Date(ms + tzOffsetMin * 60_000);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, "0");
  const d = String(local.getUTCDate()).padStart(2, "0");
  return { dayKey: `${y}-${m}-${d}`, hour: local.getUTCHours() };
}

export function computeGlucoseReport(
  entries: readonly EntryDoc[],
  treatments: readonly TreatmentDoc[],
  options: {
    fromMs: number;
    toMs: number;
    tzOffsetMin?: number;
    veryLow?: number;
    low?: number;
    high?: number;
    veryHigh?: number;
  },
): GlucoseReportSummary {
  const tzOffsetMin = options.tzOffsetMin ?? 0;
  const veryLow = options.veryLow ?? 54;
  const low = options.low ?? 70;
  const high = options.high ?? 180;
  const veryHigh = options.veryHigh ?? 250;

  const spanMs = Math.max(3600_000, options.toMs - options.fromMs);
  const days = round1(spanMs / 86_400_000);

  const sgvs = entries.filter(
    (e) => e.type === "sgv" && typeof e.sgv === "number" && Number.isFinite(e.sgv) && e.sgv > 0,
  );

  const hourBuckets: number[][] = Array.from({ length: 24 }, () => []);
  const dailyMap = new Map<string, { values: number[]; carbs: number; insulin: number }>();

  let sum = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  let veryLowCount = 0;
  let lowCount = 0;
  let inRangeCount = 0;
  let highCount = 0;
  let veryHighCount = 0;

  for (const e of sgvs) {
    const v = e.sgv!;
    sum += v;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;

    if (v < veryLow) veryLowCount++;
    else if (v < low) lowCount++;
    else if (v <= high) inRangeCount++;
    else if (v <= veryHigh) highCount++;
    else veryHighCount++;

    const { dayKey, hour } = formatLocalDay(e.date, tzOffsetMin);
    hourBuckets[hour]!.push(v);
    let bucket = dailyMap.get(dayKey);
    if (!bucket) {
      bucket = { values: [], carbs: 0, insulin: 0 };
      dailyMap.set(dayKey, bucket);
    }
    bucket.values.push(v);
  }

  for (const t of treatments) {
    const { dayKey } = formatLocalDay(t.mills, tzOffsetMin);
    let bucket = dailyMap.get(dayKey);
    if (!bucket) {
      bucket = { values: [], carbs: 0, insulin: 0 };
      dailyMap.set(dayKey, bucket);
    }
    if (typeof t.carbs === "number" && t.carbs > 0) bucket.carbs += t.carbs;
    if (typeof t.insulin === "number" && t.insulin > 0) bucket.insulin += t.insulin;
  }

  const n = sgvs.length;
  const expectedReadings = Math.max(1, Math.round(spanMs / 300_000));
  const activePct = Math.min(100, round1((n / expectedReadings) * 100));

  let meanMgdl: number | null = null;
  let meanMmol: number | null = null;
  let sdMgdl: number | null = null;
  let cvPct: number | null = null;
  let gmiPct: number | null = null;

  if (n > 0) {
    const rawMean = sum / n;
    meanMgdl = round1(rawMean);
    meanMmol = toMmol(rawMean);
    let sqDiff = 0;
    for (const e of sgvs) {
      const diff = e.sgv! - rawMean;
      sqDiff += diff * diff;
    }
    const rawSd = Math.sqrt(sqDiff / n);
    sdMgdl = round1(rawSd);
    cvPct = rawMean > 0 ? round1((rawSd / rawMean) * 100) : 0;
    gmiPct = round2(3.31 + 0.02392 * rawMean);
  }

  const pct = (c: number) => (n > 0 ? round1((c / n) * 100) : 0);

  const agp: AgpHourBucket[] = hourBuckets.map((vals, hour) => {
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      hour,
      count: sorted.length,
      p5: percentile(sorted, 5),
      p25: percentile(sorted, 25),
      p50: percentile(sorted, 50),
      p75: percentile(sorted, 75),
      p95: percentile(sorted, 95),
    };
  });

  const daily: DailyReportRow[] = [...dailyMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, data]) => {
      const c = data.values.length;
      if (c === 0) {
        return {
          date,
          count: 0,
          meanMgdl: 0,
          meanMmol: 0,
          minMgdl: 0,
          maxMgdl: 0,
          tirPct: 0,
          lowPct: 0,
          highPct: 0,
          totalCarbs: round1(data.carbs),
          totalInsulin: round2(data.insulin),
        };
      }
      let dSum = 0;
      let dMin = Infinity;
      let dMax = -Infinity;
      let dIn = 0;
      let dLow = 0;
      let dHigh = 0;
      for (const v of data.values) {
        dSum += v;
        if (v < dMin) dMin = v;
        if (v > dMax) dMax = v;
        if (v < low) dLow++;
        else if (v <= high) dIn++;
        else dHigh++;
      }
      const dMean = dSum / c;
      return {
        date,
        count: c,
        meanMgdl: round1(dMean),
        meanMmol: toMmol(dMean),
        minMgdl: round1(dMin),
        maxMgdl: round1(dMax),
        tirPct: round1((dIn / c) * 100),
        lowPct: round1((dLow / c) * 100),
        highPct: round1((dHigh / c) * 100),
        totalCarbs: round1(data.carbs),
        totalInsulin: round2(data.insulin),
      };
    });

  return {
    fromMs: options.fromMs,
    toMs: options.toMs,
    days,
    readingCount: n,
    activePct,
    meanMgdl,
    meanMmol,
    sdMgdl,
    cvPct,
    gmiPct,
    minMgdl: n > 0 ? round1(minVal) : null,
    maxMgdl: n > 0 ? round1(maxVal) : null,
    thresholds: { veryLow, low, high, veryHigh },
    tir: {
      veryLowCount,
      lowCount,
      inRangeCount,
      highCount,
      veryHighCount,
      veryLowPct: pct(veryLowCount),
      lowPct: pct(lowCount),
      inRangePct: pct(inRangeCount),
      highPct: pct(highCount),
      veryHighPct: pct(veryHighCount),
    },
    agp,
    daily,
  };
}
