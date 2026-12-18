/**
 * Nightscout dashboard & widget pill calculators (bgnow, delta, direction, timeago,
 * iob, cob, cage, sage, iage, bage, upbat, pump, openaps, loop, dbsize).
 */

import type { DeviceStatusRepository } from "../store/devicestatus-repo";
import type { EntriesRepository } from "../store/entries-repo";
import type { ProfilesRepository } from "../store/generic-repo";
import type { TreatmentsRepository } from "../store/treatments-repo";
import type { DeviceStatusDoc, EntryDoc, StoreEnvSnapshot, TreatmentDoc } from "../types";
import { toMmol } from "../utils/helpers";
import { calculateCob, calculateIob } from "./iob-cob";
import { resolveActiveProfile } from "./profile";

export interface PillDeps {
  entries: EntriesRepository;
  treatments: TreatmentsRepository;
  devicestatus: DeviceStatusRepository;
  profiles: ProfilesRepository;
  sql: SqlStorage;
  env: StoreEnvSnapshot;
  preloadedSgvs?: EntryDoc[] | undefined;
}

const DIRECTION_GLYPHS: Record<string, { label: string; glyph: string }> = {
  DoubleUp: { label: "Double Up", glyph: "⇈" },
  SingleUp: { label: "Single Up", glyph: "↑" },
  FortyFiveUp: { label: "Forty Five Up", glyph: "↗" },
  Flat: { label: "Flat", glyph: "→" },
  FortyFiveDown: { label: "Forty Five Down", glyph: "↘" },
  SingleDown: { label: "Single Down", glyph: "↓" },
  DoubleDown: { label: "Double Down", glyph: "⇊" },
  "NOT COMPUTABLE": { label: "Not Computable", glyph: "-" },
  "RATE OUT OF RANGE": { label: "Rate Out of Range", glyph: "⇕" },
};

function formatAgePill(
  eventDoc: TreatmentDoc | null,
  label: string,
  warnHours: number,
  urgentHours: number,
  nowMs: number,
): Record<string, unknown> {
  if (!eventDoc) {
    return { found: false, age: 0, hours: 0, days: 0, display: "n/a", level: 0, label };
  }
  const ageSec = Math.max(0, Math.floor((nowMs - eventDoc.mills) / 1000));
  const totalHours = Math.floor(ageSec / 3600);
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  const display = days > 0 ? `${days}d${remHours}h` : `${totalHours}h`;
  const level = totalHours >= urgentHours ? 2 : totalHours >= warnHours ? 1 : 0;
  return {
    found: true,
    age: ageSec,
    hours: totalHours,
    days,
    display,
    level,
    label,
    treatmentDate: eventDoc.mills,
    notes: eventDoc.notes ?? "",
  };
}

function scaleBg(mgdl: number, isMmol: boolean): number {
  return isMmol ? toMmol(mgdl) : Math.round(mgdl);
}

export function computeProperties(
  deps: PillDeps,
  requestedKeys: readonly string[] | null,
  nowMs = Date.now(),
): Record<string, unknown> {
  const want = (key: string): boolean => requestedKeys === null || requestedKeys.includes(key);
  const isMmol = deps.env.DISPLAY_UNITS === "mmol";
  const result: Record<string, unknown> = {};

  // Lazy loaders so asking only for `bgnow,delta` touches ONLY entries!
  let sgvsCache: EntryDoc[] | null = deps.preloadedSgvs ?? null;
  const getSgvs = (): EntryDoc[] => {
    if (sgvsCache === null) {
      sgvsCache = deps.entries.list({
        filters: [{ field: "type", op: "eq", value: "sgv" }],
        count: 2,
        skip: 0,
      });
    }
    return sgvsCache;
  };

  let recentDsCache: DeviceStatusDoc[] | null = null;
  const getRecentDs = (): DeviceStatusDoc[] => {
    if (recentDsCache === null) {
      // Read up to 10 newest devicestatus records so concurrent uploaders
      // (e.g. xDrip phone battery + AAPS virtual/real pump OpenAPS status)
      // never overwrite each other's pills!
      recentDsCache = deps.devicestatus.list({ filters: [], count: 10, skip: 0 });
    }
    return recentDsCache;
  };
  const findLatestDs = (pred: (d: DeviceStatusDoc) => boolean): DeviceStatusDoc | null =>
    getRecentDs().find(pred) ?? null;
  const getLatestLoopDs = (): DeviceStatusDoc | null =>
    findLatestDs((d) => Boolean(d.openaps || d.loop)) ?? getRecentDs()[0] ?? null;

  let recentTreatmentsCache: TreatmentDoc[] | null = null;
  const getRecentTreatments = (): TreatmentDoc[] => {
    if (recentTreatmentsCache === null) {
      recentTreatmentsCache = deps.treatments.list({
        filters: [{ field: "mills", op: "gte", value: nowMs - 12 * 3600_000 }],
        count: 200,
        skip: 0,
      });
    }
    return recentTreatmentsCache;
  };

  const getActiveProfile = () => {
    const profileSwitch = deps.treatments.latestByEventType("Profile Switch");
    return resolveActiveProfile(
      deps.profiles.current(),
      profileSwitch,
      nowMs,
      isMmol ? "mmol" : "mg/dl",
    );
  };

  if (want("bgnow") || want("delta") || want("direction") || want("timeago")) {
    const sgvs = getSgvs();
    const cur = sgvs[0];
    const prev = sgvs[1];

    if (want("bgnow")) {
      if (cur && typeof cur.sgv === "number") {
        result.bgnow = {
          mean: cur.sgv,
          last: cur.sgv,
          mills: cur.date,
          scaled: scaleBg(cur.sgv, isMmol),
          sgvs: [cur],
        };
      } else {
        result.bgnow = { mean: null, last: null, mills: null, scaled: null, sgvs: [] };
      }
    }

    if (want("delta")) {
      // High-frequency 1-min CGM adaptation: if the two newest readings are < 3.5 min apart,
      // perform 1 indexed point lookup for the ~5-min-ago reading (0 extra reads for 5-min CGMs!).
      let basePrev = prev;
      if (cur && prev && cur.date - prev.date < 3.5 * 60_000) {
        const fiveMinBaseline = deps.entries.findDeltaBaseline(cur.date);
        if (fiveMinBaseline) basePrev = fiveMinBaseline;
      }
      if (cur && basePrev && typeof cur.sgv === "number" && typeof basePrev.sgv === "number" && cur.date - basePrev.date <= 20 * 60_000) {
        const diffMg = cur.sgv - basePrev.sgv;
        const scaled = isMmol ? Math.round((diffMg / 18.0182) * 10) / 10 : Math.round(diffMg);
        const sign = scaled > 0 ? "+" : "";
        result.delta = {
          absolute: diffMg,
          elapsedMins: Math.round((cur.date - basePrev.date) / 60_000),
          interpolated: false,
          mean5MinsAgo: basePrev.sgv,
          times: { recent: cur.date, previous: basePrev.date },
          mgdl: Math.round(diffMg),
          scaled,
          display: `${sign}${scaled}`,
        };
      } else {
        result.delta = { absolute: 0, scaled: 0, display: "0" };
      }
    }

    if (want("direction")) {
      const dir = cur?.direction ?? "NONE";
      const info = DIRECTION_GLYPHS[dir] ?? { label: dir, glyph: "" };
      result.direction = {
        value: dir,
        label: info.label,
        entity: info.glyph,
      };
    }

    if (want("timeago")) {
      if (cur) {
        const mins = Math.max(0, Math.floor((nowMs - cur.date) / 60_000));
        result.timeago = {
          mins,
          display: mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60}m`,
          level: mins >= 30 ? 2 : mins >= 15 ? 1 : 0,
        };
      } else {
        result.timeago = { mins: null, display: "---", level: 0 };
      }
    }
  }

  if (want("iob") || want("cob") || want("profile")) {
    const activeProfile = getActiveProfile();
    if (want("profile")) {
      result.profile = activeProfile;
    }
    if (want("iob")) {
      result.iob = calculateIob(getRecentTreatments(), getLatestLoopDs(), activeProfile, nowMs);
    }
    if (want("cob")) {
      result.cob = calculateCob(getRecentTreatments(), getLatestLoopDs(), activeProfile, nowMs);
    }
  }

  // Each age pill hits `treatments_event_idx` directly -> 0..1 SQLite rowsRead!
  if (want("cage")) {
    result.cage = formatAgePill(deps.treatments.latestByEventType("Site Change"), "CAGE", 48, 72, nowMs);
  }
  if (want("sage")) {
    const start = deps.treatments.latestByEventType("Sensor Start");
    const change = deps.treatments.latestByEventType("Sensor Change");
    const insert = deps.treatments.latestByEventType("Sensor Insert");
    const latest = [start, change, insert]
      .filter((x): x is TreatmentDoc => x !== null)
      .sort((a, b) => b.mills - a.mills)[0] ?? null;
    result.sage = formatAgePill(latest, "SAGE", 166, 240, nowMs);
  }
  if (want("iage")) {
    result.iage = formatAgePill(deps.treatments.latestByEventType("Insulin Change"), "IAGE", 48, 72, nowMs);
  }
  if (want("bage")) {
    result.bage = formatAgePill(deps.treatments.latestByEventType("Pump Battery Change"), "BAGE", 336, 504, nowMs);
  }

  if (want("upbat") || want("pump") || want("openaps") || want("loop")) {
    if (want("upbat")) {
      const batDs = findLatestDs(
        (d) => typeof d.uploaderBattery === "number" && d.uploaderBattery >= 0 && d.uploaderBattery <= 100,
      );
      const bat = batDs?.uploaderBattery ?? null;
      result.upbat = {
        status: bat !== null ? "ok" : "unknown",
        display: bat !== null ? `${bat}%` : "---",
        min: bat,
        level: bat !== null && bat <= 20 ? 2 : bat !== null && bat <= 30 ? 1 : 0,
      };
    }
    if (want("pump")) {
      const pumpDs = findLatestDs((d) => Boolean(d.pump));
      const pumpObj = pumpDs?.pump as Record<string, unknown> | undefined;
      const reservoir = typeof pumpObj?.reservoir === "number" ? Math.round(pumpObj.reservoir * 10) / 10 : null;
      const pumpBat = (pumpObj?.battery as Record<string, unknown> | undefined)?.percent;
      const fallbackDisplay =
        pumpObj?.suspended === true
          ? "Suspended"
          : pumpObj?.bolusing === true
            ? "Bolusing"
            : typeof pumpBat === "number"
              ? `${Math.round(pumpBat)}%`
              : null;
      result.pump = {
        data: pumpDs?.pump ?? null,
        mills: pumpDs?.mills ?? null,
        reservoir,
        display: reservoir !== null ? `${reservoir}U` : fallbackDisplay,
      };
    }
    if (want("openaps")) {
      const apsDs = findLatestDs((d) => Boolean(d.openaps));
      const apsObj = apsDs?.openaps as Record<string, unknown> | undefined;
      const enacted = apsObj?.enacted as Record<string, unknown> | undefined;
      const suggested = apsObj?.suggested as Record<string, unknown> | undefined;
      const statusLabel = enacted ? "Enacted" : suggested ? "Suggested" : apsObj ? "Looping" : null;
      const ageMin = apsDs ? Math.max(0, Math.floor((nowMs - apsDs.mills) / 60_000)) : null;
      result.openaps = {
        data: apsDs?.openaps ?? null,
        mills: apsDs?.mills ?? null,
        status: statusLabel,
        display: statusLabel && ageMin !== null ? `${statusLabel} ${ageMin}m` : null,
        level: ageMin !== null && ageMin >= 30 ? 2 : ageMin !== null && ageMin >= 15 ? 1 : 0,
      };
    }
    if (want("loop")) {
      const loopDs = findLatestDs((d) => Boolean(d.loop));
      const loopObj = loopDs?.loop as Record<string, unknown> | undefined;
      const failure = typeof loopObj?.failureReason === "string" && loopObj.failureReason.trim().length > 0;
      const enacted = Boolean(loopObj?.enacted);
      const recommended = Boolean(loopObj?.automaticDoseRecommendation || loopObj?.recommendedBolus !== undefined);
      const statusLabel = failure ? "Failure" : enacted ? "Enacted" : recommended ? "Recommended" : loopObj ? "Looping" : null;
      const ageMin = loopDs ? Math.max(0, Math.floor((nowMs - loopDs.mills) / 60_000)) : null;
      result.loop = {
        data: loopDs?.loop ?? null,
        mills: loopDs?.mills ?? null,
        status: statusLabel,
        display: statusLabel && ageMin !== null ? `${statusLabel} ${ageMin}m` : null,
        level: failure ? 2 : ageMin !== null && ageMin >= 30 ? 2 : ageMin !== null && ageMin >= 15 ? 1 : 0,
      };
    }
  }

  if (want("dbsize")) {
    const bytes = deps.sql.databaseSize;
    const mib = Math.round((bytes / (1024 * 1024)) * 100) / 100;
    const limitMib = 1024; // Cloudflare DO SQLite 1 GB free/standard per-object limit
    const pct = Math.round((mib / limitMib) * 10000) / 100;
    result.dbsize = {
      bytes,
      mib,
      percentage: pct,
      display: `${mib.toFixed(2)} MiB (${pct}%)`,
      level: pct >= 85 ? 2 : pct >= 70 ? 1 : 0,
    };
  }

  return result;
}
