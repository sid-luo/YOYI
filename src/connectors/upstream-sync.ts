/**
 * Built-in Cloud CGM Connectors:
 * 1. Dexcom Share (US / OUS / JP)
 * 2. LibreLinkUp (Global / EU / EU2 / US / AP / JP / AU / DE / FR with automatic region redirect)
 *
 * Runs directly inside LightscoutStore's unified DO alarm() scheduler:
 * - Zero extra Durable Object namespaces
 * - Zero writes on unchanged/duplicate readings
 * - Passwords stored only in private DO `meta` and NEVER returned in GET responses
 */

import type { EntriesRepository } from "../store/entries-repo";
import type { EntryDoc } from "../types";

export type ConnectorProvider = "none" | "dexcom" | "librelinkup";

export interface ConnectorConfig {
  provider: ConnectorProvider;
  enabled: boolean;
  /** Dexcom: us | ous | jp; LibreLinkUp: global | eu | eu2 | us | ap | jp | au | de | fr */
  region: string;
  username: string;
  password: string;
  intervalMins: number;
}

export interface ConnectorStatus {
  lastSyncAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  lastFetchedCount: number;
  lastInsertedCount: number;
  totalImported: number;
}

export interface ConnectorSyncResult {
  ok: boolean;
  fetched: number;
  inserted: number;
  saved: EntryDoc[];
  error?: string;
}

const META_CONN_CFG = "connector_config";
const META_CONN_STATUS = "connector_status";

const DEXCOM_APP_ID = "d89443d2-327c-4a6f-89e5-496bbb0317db";

const DEXCOM_HOSTS: Record<string, string> = {
  us: "https://share2.dexcom.com/ShareWebServices/Services",
  ous: "https://shareous1.dexcom.com/ShareWebServices/Services",
  jp: "https://share.dexcom.jp/ShareWebServices/Services",
};

const LIBRE_HOSTS: Record<string, string> = {
  global: "https://api.libreview.io",
  eu: "https://api-eu.libreview.io",
  eu2: "https://api-eu2.libreview.io",
  us: "https://api-us.libreview.io",
  ap: "https://api-ap.libreview.io",
  jp: "https://api-jp.libreview.io",
  au: "https://api-au.libreview.io",
  de: "https://api-de.libreview.io",
  fr: "https://api-fr.libreview.io",
};

const DEXCOM_TREND_MAP: Record<string, string> = {
  None: "NONE",
  DoubleUp: "DoubleUp",
  SingleUp: "SingleUp",
  FortyFiveUp: "FortyFiveUp",
  Flat: "Flat",
  FortyFiveDown: "FortyFiveDown",
  SingleDown: "SingleDown",
  DoubleDown: "DoubleDown",
  NotComputable: "NOT COMPUTABLE",
  RateOutOfRange: "RATE OUT OF RANGE",
  "1": "DoubleUp",
  "2": "SingleUp",
  "3": "FortyFiveUp",
  "4": "Flat",
  "5": "FortyFiveDown",
  "6": "SingleDown",
  "7": "DoubleDown",
};

const LIBRE_TREND_MAP: Record<number, string> = {
  1: "SingleDown",
  2: "FortyFiveDown",
  3: "Flat",
  4: "FortyFiveUp",
  5: "SingleUp",
};

function parseDexcomDate(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const m = raw.match(/Date\((\d+)/);
  if (m) return Number(m[1]);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function defaultConnectorConfig(): ConnectorConfig {
  return {
    provider: "none",
    enabled: false,
    region: "ous",
    username: "",
    password: "",
    intervalMins: 5,
  };
}

export function sanitizeConnectorConfig(cfg: ConnectorConfig) {
  return {
    provider: cfg.provider,
    enabled: cfg.enabled,
    region: cfg.region,
    username: cfg.username,
    hasPassword: cfg.password.length > 0,
    intervalMins: cfg.intervalMins,
  };
}

export async function fetchDexcomReadings(
  cfg: ConnectorConfig,
  fetchFn: typeof fetch = fetch,
  maxCount = 12,
): Promise<Array<Record<string, unknown>>> {
  const base = DEXCOM_HOSTS[cfg.region.toLowerCase()] ?? DEXCOM_HOSTS.ous!;
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": "Dexcom Share/3.0.2.11 CFNetwork/711.2.23 Darwin/14.0.0",
  };

  // Step 1: Authenticate publisher account -> accountId
  const authRes = await fetchFn(`${base}/General/AuthenticatePublisherAccount`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      accountName: cfg.username,
      password: cfg.password,
      applicationId: DEXCOM_APP_ID,
    }),
  });
  if (!authRes.ok) throw new Error(`Dexcom auth failed: HTTP ${authRes.status}`);
  const accountId = (await authRes.json()) as string;
  if (!accountId || accountId === "00000000-0000-0000-0000-000000000000") {
    throw new Error("Dexcom rejected username or password");
  }

  // Step 2: Login by accountId -> sessionId
  const loginRes = await fetchFn(`${base}/General/LoginPublisherAccountById`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      accountId,
      password: cfg.password,
      applicationId: DEXCOM_APP_ID,
    }),
  });
  if (!loginRes.ok) throw new Error(`Dexcom login failed: HTTP ${loginRes.status}`);
  const sessionId = (await loginRes.json()) as string;
  if (!sessionId || sessionId === "00000000-0000-0000-0000-000000000000") {
    throw new Error("Dexcom failed to issue sessionId");
  }

  // Step 3: Read latest glucose values
  const readUrl = `${base}/Publisher/ReadPublisherLatestGlucoseValues?sessionId=${encodeURIComponent(sessionId)}&minutes=1440&maxCount=${maxCount}`;
  const readRes = await fetchFn(readUrl, { method: "POST", headers });
  if (!readRes.ok) throw new Error(`Dexcom read failed: HTTP ${readRes.status}`);
  const rows = (await readRes.json()) as Array<Record<string, unknown>>;
  if (!Array.isArray(rows)) return [];

  const entries: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    const sgv = Number(r.Value);
    const ms = parseDexcomDate(r.WT ?? r.ST ?? r.DT);
    if (!Number.isFinite(sgv) || sgv <= 0 || ms === null) continue;
    const rawTrend = String(r.Trend ?? "Flat");
    entries.push({
      type: "sgv",
      sgv,
      date: ms,
      dateString: new Date(ms).toISOString(),
      direction: DEXCOM_TREND_MAP[rawTrend] ?? "Flat",
      device: "share2",
    });
  }
  return entries;
}

export async function fetchLibreLinkUpReadings(
  cfg: ConnectorConfig,
  fetchFn: typeof fetch = fetch,
): Promise<Array<Record<string, unknown>>> {
  let host = LIBRE_HOSTS[cfg.region.toLowerCase()] ?? LIBRE_HOSTS.global!;
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    product: "llu.android",
    version: "4.12.0",
    "Accept-Encoding": "gzip",
  };

  // Step 1: Login (auto-follow region redirect if account lives in another LibreLinkUp cluster)
  const doLogin = async (targetHost: string) => {
    const res = await fetchFn(`${targetHost}/llu/auth/login`, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ email: cfg.username, password: cfg.password }),
    });
    if (!res.ok) throw new Error(`LibreLinkUp login failed: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };

  let loginBody = await doLogin(host);
  let data = (loginBody.data ?? {}) as Record<string, unknown>;
  if (data.redirect === true && typeof data.region === "string") {
    const redirectedHost = LIBRE_HOSTS[data.region.toLowerCase()];
    if (redirectedHost) {
      host = redirectedHost;
      loginBody = await doLogin(host);
      data = (loginBody.data ?? {}) as Record<string, unknown>;
    }
  }

  const authTicket = (data.authTicket ?? {}) as Record<string, unknown>;
  const userObj = (data.user ?? {}) as Record<string, unknown>;
  const jwt = typeof authTicket.token === "string" ? authTicket.token : "";
  if (!jwt) throw new Error("LibreLinkUp login returned no auth token");

  const accountIdHash = typeof userObj.id === "string" && userObj.id ? await sha256Hex(userObj.id) : "";
  const authedHeaders: Record<string, string> = {
    ...baseHeaders,
    Authorization: `Bearer ${jwt}`,
    ...(accountIdHash ? { "Account-Id": accountIdHash } : {}),
  };

  // Step 2: Discover connected patientId
  const connRes = await fetchFn(`${host}/llu/connections`, { headers: authedHeaders });
  if (!connRes.ok) throw new Error(`LibreLinkUp connections failed: HTTP ${connRes.status}`);
  const connBody = (await connRes.json()) as { data?: Array<Record<string, unknown>> };
  const firstPatient = Array.isArray(connBody.data) ? connBody.data[0] : undefined;
  const patientId = firstPatient && typeof firstPatient.patientId === "string" ? firstPatient.patientId : null;
  if (!patientId) throw new Error("No LibreLinkUp patient connection found");

  // Step 3: Fetch graph + latest measurement
  const graphRes = await fetchFn(`${host}/llu/connections/${encodeURIComponent(patientId)}/graph`, {
    headers: authedHeaders,
  });
  if (!graphRes.ok) throw new Error(`LibreLinkUp graph failed: HTTP ${graphRes.status}`);
  const graphBody = (await graphRes.json()) as {
    data?: {
      connection?: { glucoseMeasurement?: Record<string, unknown> };
      graphData?: Array<Record<string, unknown>>;
    };
  };

  const rawPoints: Array<Record<string, unknown>> = [];
  if (Array.isArray(graphBody.data?.graphData)) {
    rawPoints.push(...graphBody.data.graphData);
  }
  if (graphBody.data?.connection?.glucoseMeasurement) {
    rawPoints.push(graphBody.data.connection.glucoseMeasurement);
  }

  const entries: Array<Record<string, unknown>> = [];
  for (const pt of rawPoints) {
    const valMg = Number(pt.ValueInMgPerDl ?? pt.Value);
    const tsRaw = pt.FactoryTimestamp ?? pt.Timestamp;
    const ms = typeof tsRaw === "string" ? Date.parse(tsRaw.includes("Z") ? tsRaw : `${tsRaw} UTC`) : Number(tsRaw);
    if (!Number.isFinite(valMg) || valMg <= 0 || !Number.isFinite(ms)) continue;
    const trendNum = Number(pt.TrendArrow);
    entries.push({
      type: "sgv",
      sgv: Math.round(valMg),
      date: ms,
      dateString: new Date(ms).toISOString(),
      direction: LIBRE_TREND_MAP[trendNum] ?? "Flat",
      device: "librelinkup",
    });
  }
  return entries;
}

export class UpstreamConnectorService {
  private configCache: ConnectorConfig | null = null;
  private statusCache: ConnectorStatus | null = null;
  private readonly preloadedMeta: ReadonlyMap<string, string> | null;

  constructor(
    private readonly sql: SqlStorage,
    initialMeta?: ReadonlyMap<string, string>,
  ) {
    this.preloadedMeta = initialMeta ?? null;
  }

  getConfig(): ConnectorConfig {
    if (this.configCache !== null) return this.configCache;
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_CONN_CFG)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_CONN_CFG,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        this.configCache = { ...defaultConnectorConfig(), ...(JSON.parse(raw) as Partial<ConnectorConfig>) };
        return this.configCache;
      } catch {}
    }
    this.configCache = defaultConnectorConfig();
    return this.configCache;
  }

  saveConfig(patch: Partial<ConnectorConfig>): ConnectorConfig {
    const prev = this.getConfig();
    const next: ConnectorConfig = {
      provider: patch.provider ?? prev.provider,
      enabled: patch.enabled ?? prev.enabled,
      region: (patch.region ?? prev.region).trim() || "ous",
      username: (patch.username ?? prev.username).trim(),
      // Keep existing secret when UI omits password on update
      password: typeof patch.password === "string" && patch.password.length > 0 ? patch.password : prev.password,
      intervalMins: Math.max(1, Math.min(60, Math.trunc(Number(patch.intervalMins ?? prev.intervalMins) || 5))),
    };
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_CONN_CFG,
      JSON.stringify(next),
    );
    this.configCache = next;
    return next;
  }

  getStatus(): ConnectorStatus {
    if (this.statusCache !== null) return this.statusCache;
    const raw = this.preloadedMeta
      ? this.preloadedMeta.get(META_CONN_STATUS)
      : this.sql.exec<{ value: string }>(
          "SELECT value FROM meta WHERE key = ? LIMIT 1",
          META_CONN_STATUS,
        ).toArray()[0]?.value;
    if (raw) {
      try {
        this.statusCache = JSON.parse(raw) as ConnectorStatus;
        return this.statusCache;
      } catch {}
    }
    this.statusCache = {
      lastSyncAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastFetchedCount: 0,
      lastInsertedCount: 0,
      totalImported: 0,
    };
    return this.statusCache;
  }

  private saveStatus(st: ConnectorStatus): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      META_CONN_STATUS,
      JSON.stringify(st),
    );
    this.statusCache = st;
  }

  async runSync(
    entriesRepo: EntriesRepository,
    storage: DurableObjectStorage,
    fetchFn: typeof fetch = fetch,
  ): Promise<ConnectorSyncResult> {
    const cfg = this.getConfig();
    const prevStatus = this.getStatus();
    const now = Date.now();

    if (cfg.provider === "none" || !cfg.username || !cfg.password) {
      return { ok: false, fetched: 0, inserted: 0, saved: [], error: "Connector is not configured" };
    }

    try {
      const pulled = cfg.provider === "dexcom"
        ? await fetchDexcomReadings(cfg, fetchFn)
        : await fetchLibreLinkUpReadings(cfg, fetchFn);

      let inserted = 0;
      const newlySaved: EntryDoc[] = [];
      storage.transactionSync(() => {
        for (const item of pulled) {
          const res = entriesRepo.upsertOneWithMeta(item, now);
          if (res.created) {
            inserted++;
            newlySaved.push(res.doc);
          }
        }
      });

      this.saveStatus({
        lastSyncAt: now,
        lastSuccessAt: now,
        lastError: null,
        lastFetchedCount: pulled.length,
        lastInsertedCount: inserted,
        totalImported: prevStatus.totalImported + inserted,
      });

      return { ok: true, fetched: pulled.length, inserted, saved: newlySaved };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.saveStatus({
        ...prevStatus,
        lastSyncAt: now,
        lastError: message,
      });
      return { ok: false, fetched: 0, inserted: 0, saved: [], error: message };
    }
  }
}
