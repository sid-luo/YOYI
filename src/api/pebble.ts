import { calculateCob, calculateIob, pickLatestOpenApsDecision } from "../domain/iob-cob";
import { resolveActiveProfile } from "../domain/profile";
import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository } from "../store/entries-repo";
import type { ProfilesRepository } from "../store/generic-repo";
import type { TreatmentsRepository } from "../store/treatments-repo";
import type { StoreEnvSnapshot } from "../types";
import { directionToTrend, toMmol } from "../utils/helpers";
import { jsonResponse } from "./http-utils";

export function handlePebble(
  url: URL,
  entries: EntriesRepository,
  devicestatus: DeviceStatusRepository,
  treatments: TreatmentsRepository,
  profiles: ProfilesRepository,
  env: StoreEnvSnapshot,
): Response {
  const unitsParam = url.searchParams.get("units")?.toLowerCase();
  const useMmol = unitsParam
    ? unitsParam.includes("mmol")
    : env.DISPLAY_UNITS === "mmol";
  const countRaw = Number(url.searchParams.get("count") ?? "1");
  const count = Number.isFinite(countRaw) && countRaw >= 1 ? Math.min(Math.trunc(countRaw), 50) : 1;

  // Fetch count + 1 SGV entries to compute accurate bgdelta
  const sgvs = entries.list({
    filters: [{ field: "type", op: "eq", value: "sgv" }],
    count: count + 1,
    skip: 0,
  });

  // Uses sparse partial index `entries_non_sgv_date_idx` -> 0..1 rowsRead!
  const cals = entries.latestNonSgv("cal", 1);
  // Read at most 2 newest devicestatus rows in a single SQL call (<= 2 rowsRead):
  // keeps /pebble within the 5-row CF Free budget while preventing dual-device setups
  // (xDrip+ battery snapshot + AAPS/Loop status) from masking each other!
  const recentDs = devicestatus.list({ filters: [], count: 2, skip: 0 });
  const latestLoopDs = recentDs.find((d) => Boolean(d.openaps || d.loop)) ?? recentDs[0] ?? null;
  const latestBatDs =
    recentDs.find(
      (d) => typeof d.uploaderBattery === "number" && d.uploaderBattery >= 0 && d.uploaderBattery <= 100,
    ) ?? null;
  const nowMs = Date.now();

  // Compute live IOB/COB: fast-path from Loop/OpenAPS devicestatus (0 treatment queries)
  // or fall back to Careportal calculation when no closed-loop report exists.
  let iobDisplay: string | undefined;
  let cobValue: number | undefined;
  const openaps = latestLoopDs?.openaps as Record<string, unknown> | undefined;
  const loop = latestLoopDs?.loop as Record<string, unknown> | undefined;
  const rawOpenapsIob = openaps?.iob;
  const openapsIobObj = (Array.isArray(rawOpenapsIob) ? rawOpenapsIob[0] : rawOpenapsIob) as Record<string, unknown> | undefined;
  const dsIob = (openapsIobObj ?? loop?.iob) as Record<string, unknown> | undefined;
  const loopCob = loop?.cob as Record<string, unknown> | undefined;
  const openapsDecision = pickLatestOpenApsDecision(openaps);
  if (dsIob && typeof dsIob.iob === "number" && Number.isFinite(dsIob.iob)) {
    iobDisplay = String(Math.round(dsIob.iob * 100) / 100);
  } else if (openapsDecision && typeof openapsDecision.IOB === "number" && Number.isFinite(openapsDecision.IOB)) {
    iobDisplay = String(Math.round(openapsDecision.IOB * 100) / 100);
  }
  if (loopCob && typeof loopCob.cob === "number" && Number.isFinite(loopCob.cob)) {
    cobValue = Math.round(loopCob.cob * 10) / 10;
  } else if (openapsDecision && typeof openapsDecision.COB === "number" && Number.isFinite(openapsDecision.COB)) {
    cobValue = Math.round(openapsDecision.COB * 10) / 10;
  }
  if (iobDisplay === undefined && cobValue === undefined && sgvs.length > 0) {
    const recentTr = treatments.list({
      filters: [{ field: "mills", op: "gte", value: nowMs - 6 * 3600_000 }],
      count: 50,
      skip: 0,
    });
    if (recentTr.length > 0) {
      const profile = resolveActiveProfile(profiles.current(), null, nowMs, useMmol ? "mmol" : "mg/dl");
      const calcIob = calculateIob(recentTr, latestLoopDs, profile, nowMs);
      const calcCob = calculateCob(recentTr, latestLoopDs, profile, nowMs);
      if (calcIob.iob > 0) iobDisplay = String(calcIob.iob);
      if (calcCob.cob > 0) cobValue = calcCob.cob;
    }
  }

  const bgs = sgvs.slice(0, count).map((entry, idx) => {
    let prev = sgvs[idx + 1];
    if (idx === 0 && prev && entry.date - prev.date < 3.5 * 60_000) {
      const fiveMinBaseline = entries.findDeltaBaseline(entry.date);
      if (fiveMinBaseline) prev = fiveMinBaseline;
    }
    const sgvMg = entry.sgv ?? 0;
    const sgvDisplay = useMmol ? String(toMmol(sgvMg)) : String(Math.round(sgvMg));

    let bgdelta = 0;
    if (prev && typeof prev.sgv === "number" && entry.date - prev.date <= 20 * 60_000) {
      const diffMg = sgvMg - prev.sgv;
      bgdelta = useMmol ? Math.round((diffMg / 18.0182) * 10) / 10 : Math.round(diffMg);
    }

    const item: Record<string, unknown> = {
      sgv: sgvDisplay,
      trend: directionToTrend(entry.direction),
      direction: entry.direction ?? "NONE",
      datetime: entry.date,
      bgdelta,
    };
    if (entry.filtered !== undefined) item.filtered = entry.filtered;
    if (entry.unfiltered !== undefined) item.unfiltered = entry.unfiltered;
    if (entry.noise !== undefined) item.noise = entry.noise;
    if (entry.rssi !== undefined) item.rssi = entry.rssi;
    if (idx === 0) {
      if (latestBatDs?.uploaderBattery !== undefined) {
        item.battery = String(latestBatDs.uploaderBattery);
      }
      if (iobDisplay !== undefined) item.iob = iobDisplay;
      if (cobValue !== undefined) item.cob = cobValue;
    }
    return item;
  });

  return jsonResponse({
    status: [{ now: nowMs }],
    bgs,
    cals: cals.map((c) => ({
      slope: c.slope,
      intercept: c.intercept,
      scale: c.scale ?? 1,
    })),
  });
}
