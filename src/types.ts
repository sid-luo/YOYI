export interface Env {
  STORE: DurableObjectNamespace;
  ASSETS?: Fetcher;
  API_SECRET?: string;
  ALLOW_TEST_TENANT?: string;
  AUTH_DEFAULT_ROLES?: string;
  DISPLAY_UNITS?: string;
  CUSTOM_TITLE?: string;
  LANGUAGE?: string;
  ENABLE?: string;
  BG_HIGH?: string;
  BG_TARGET_TOP?: string;
  BG_TARGET_BOTTOM?: string;
  BG_LOW?: string;
  ALARM_HIGH?: string;
  ALARM_LOW?: string;
  ALARM_URGENT_HIGH?: string;
  ALARM_URGENT_LOW?: string;
  TIME_FORMAT?: string;
  NIGHT_MODE?: string;
  SHOW_PLUGINS?: string;
}

export interface StoreEnvSnapshot {
  API_SECRET: string;
  AUTH_DEFAULT_ROLES: string;
  DISPLAY_UNITS: string;
  CUSTOM_TITLE: string;
  LANGUAGE: string;
  ENABLE: string;
  BG_HIGH: number;
  BG_TARGET_TOP: number;
  BG_TARGET_BOTTOM: number;
  BG_LOW: number;
  TIME_FORMAT: number;
}

export type CollectionName =
  | "entries"
  | "treatments"
  | "devicestatus"
  | "profile"
  | "food"
  | "activity"
  | "settings";

export interface EntryDoc {
  _id: string;
  type: string;
  date: number;
  dateString: string;
  sgv?: number;
  mbg?: number;
  direction?: string;
  noise?: number;
  filtered?: number;
  unfiltered?: number;
  rssi?: number;
  device?: string;
  utcOffset?: number;
  sysTime?: string;
  slope?: number;
  intercept?: number;
  scale?: number;
  srvModified?: number;
  srvCreated?: number;
  [key: string]: unknown;
}

export interface TreatmentDoc {
  _id: string;
  eventType: string;
  created_at: string;
  mills: number;
  enteredBy?: string;
  insulin?: number;
  carbs?: number;
  duration?: number;
  rate?: number;
  absolute?: number;
  percent?: number;
  notes?: string;
  profile?: string;
  utcOffset?: number;
  srvModified?: number;
  [key: string]: unknown;
}

export interface DeviceStatusDoc {
  _id: string;
  device?: string;
  created_at: string;
  mills: number;
  uploaderBattery?: number;
  srvModified?: number;
  [key: string]: unknown;
}

export interface ProfileDoc {
  _id: string;
  defaultProfile: string;
  startDate: string;
  mills: number;
  units?: string;
  store: Record<string, unknown>;
  srvModified?: number;
  [key: string]: unknown;
}

export interface GenericDoc {
  _id: string;
  created_at?: string;
  mills?: number;
  srvModified?: number;
  [key: string]: unknown;
}

export interface AuthRole {
  name: string;
  permissions: string[];
  notes: string;
  createdMs: number;
}

export interface AuthSubject {
  id: string;
  name: string;
  accessSecret: string;
  roles: string[];
  notes: string;
  createdMs: number;
}

export interface AuthContext {
  subject: string;
  subjectId?: string;
  roles: string[];
  permissions: string[];
  method: "api-secret" | "token" | "jwt" | "default";
}

export interface QueryFilter {
  field: string;
  op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "nin" | "re" | "exists" | "or";
  value: unknown;
}

export interface ListQueryOptions {
  filters: QueryFilter[];
  count: number;
  skip: number;
  sortField?: string;
  sortDir?: "asc" | "desc";
  includeInvalid?: boolean;
  /** Maximum rows scanned when falling back to JS residual filters (prevents full-table scan DoS) */
  maxScanRows?: number;
}

export function extractEnvSnapshot(env: Env): StoreEnvSnapshot {
  const num = (v: string | undefined, fallback: number): number => {
    if (v === undefined || v === "") return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const units = (env.DISPLAY_UNITS ?? "mmol").toLowerCase().includes("mg") ? "mg/dl" : "mmol";
  return {
    API_SECRET: env.API_SECRET ?? "",
    AUTH_DEFAULT_ROLES: env.AUTH_DEFAULT_ROLES ?? "readable",
    DISPLAY_UNITS: units,
    CUSTOM_TITLE: env.CUSTOM_TITLE || "YOYI",
    LANGUAGE: env.LANGUAGE || "zh_cn",
    ENABLE: env.ENABLE ?? "careportal basal dbsize rawbg iob maker cob bwp cage iage sage bage override openaps pump loop",
    BG_HIGH: num(env.BG_HIGH, 270),
    BG_TARGET_TOP: num(env.BG_TARGET_TOP, 180),
    BG_TARGET_BOTTOM: num(env.BG_TARGET_BOTTOM, 80),
    BG_LOW: num(env.BG_LOW, 65),
    TIME_FORMAT: num(env.TIME_FORMAT, 24),
  };
}
