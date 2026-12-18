/**
 * Lightscout v1 native SQLite schema.
 *
 * Design invariants (CF Free-tier native):
 * - Single-writer Durable Object: zero external SQL trigger/schema probing.
 * - Minimal sufficient indexes:
 *   - entries: PK + (date_ms DESC, id) + (modified_ms, id) + sparse partial index for non-sgv
 *     => 3 rowsWritten per ordinary SGV insert!
 *   - devicestatus: PK + (created_ms DESC, id) + (modified_ms, id)
 *     => 3 rowsWritten per insert!
 *   - treatments: PK + (created_ms DESC, id) + (event_type, created_ms DESC, id) + (modified_ms, id)
 *     => 4 rowsWritten per insert!
 * - Deferred revision archival: `revisions` is written ONLY on update/soft-delete (0 writes on insert).
 * - In-memory monotonic modified clock: zero per-write `collection_clocks` table churn.
 */

export const SCHEMA_VERSION = 1;

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'sgv',
    sgv REAL,
    mbg REAL,
    date_ms INTEGER NOT NULL,
    date_str TEXT NOT NULL,
    direction TEXT,
    noise INTEGER,
    filtered REAL,
    unfiltered REAL,
    rssi REAL,
    device TEXT,
    utc_offset INTEGER,
    sys_time TEXT,
    modified_ms INTEGER NOT NULL,
    created_ms INTEGER NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1,
    extra_json TEXT
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS entries_date_idx ON entries(date_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS entries_modified_idx ON entries(modified_ms ASC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS entries_non_sgv_date_idx ON entries(type, date_ms DESC, id ASC) WHERE type != 'sgv'`,

  `CREATE TABLE IF NOT EXISTS treatments (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL DEFAULT '<none>',
    created_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    entered_by TEXT,
    insulin REAL,
    carbs REAL,
    duration REAL,
    rate REAL,
    absolute REAL,
    percent REAL,
    notes TEXT,
    profile TEXT,
    utc_offset INTEGER,
    modified_ms INTEGER NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1,
    extra_json TEXT
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS treatments_created_idx ON treatments(created_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS treatments_event_idx ON treatments(event_type, created_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS treatments_modified_idx ON treatments(modified_ms ASC, id ASC)`,

  `CREATE TABLE IF NOT EXISTS devicestatus (
    id TEXT PRIMARY KEY,
    device TEXT,
    created_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    uploader_battery INTEGER,
    modified_ms INTEGER NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1,
    payload_json TEXT NOT NULL
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS devicestatus_created_idx ON devicestatus(created_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS devicestatus_modified_idx ON devicestatus(modified_ms ASC, id ASC)`,

  `CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    start_ms INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    default_profile TEXT NOT NULL DEFAULT 'Default',
    modified_ms INTEGER NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1,
    payload_json TEXT NOT NULL
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS profiles_start_idx ON profiles(start_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS profiles_modified_idx ON profiles(modified_ms ASC, id ASC)`,

  `CREATE TABLE IF NOT EXISTS documents (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    sort_ms INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    is_valid INTEGER NOT NULL DEFAULT 1,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (collection, id)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS documents_sort_idx ON documents(collection, sort_ms DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS documents_modified_idx ON documents(collection, modified_ms ASC, id ASC)`,

  `CREATE TABLE IF NOT EXISTS revisions (
    collection TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    rev INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (collection, doc_id, rev)
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS auth_roles (
    name TEXT PRIMARY KEY,
    permissions_json TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_ms INTEGER NOT NULL
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS auth_subjects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    access_secret TEXT NOT NULL UNIQUE,
    roles_json TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_ms INTEGER NOT NULL
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID`,
];

export function ensureSchemaAndLoadMeta(sql: SqlStorage): Map<string, string> {
  const meta = new Map<string, string>();
  try {
    for (const row of sql.exec<{ key: string; value: string }>("SELECT key, value FROM meta")) {
      meta.set(row.key, row.value);
    }
    if (Number(meta.get("schema_version")) === SCHEMA_VERSION) {
      return meta;
    }
  } catch {
    // First cold boot before schema exists -> create all tables below
  }

  for (const stmt of SCHEMA_STATEMENTS) {
    sql.exec(stmt);
  }
  sql.exec(
    "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    String(SCHEMA_VERSION),
  );
  meta.set("schema_version", String(SCHEMA_VERSION));
  return meta;
}

export function ensureSchema(sql: SqlStorage): void {
  ensureSchemaAndLoadMeta(sql);
}

export type ClockTable = "entries" | "treatments" | "devicestatus" | "profiles" | "documents";

const TABLE_MAX_MODIFIED_SQL: Record<ClockTable, string> = {
  entries: "SELECT modified_ms AS m FROM entries ORDER BY modified_ms DESC LIMIT 1",
  treatments: "SELECT modified_ms AS m FROM treatments ORDER BY modified_ms DESC LIMIT 1",
  devicestatus: "SELECT modified_ms AS m FROM devicestatus ORDER BY modified_ms DESC LIMIT 1",
  profiles: "SELECT modified_ms AS m FROM profiles ORDER BY modified_ms DESC LIMIT 1",
  documents: "SELECT modified_ms AS m FROM documents ORDER BY modified_ms DESC LIMIT 1",
};

export class MonotonicClock {
  private lastMs = 0;
  private seededAll = false;
  private readonly seededTables = new Set<ClockTable>();

  next(sql: SqlStorage, nowMs = Date.now(), table?: ClockTable): number {
    if (table) {
      if (!this.seededAll && !this.seededTables.has(table)) {
        this.seedTable(sql, table);
      }
    } else if (!this.seededAll) {
      this.seedAll(sql);
    }
    const candidate = nowMs > this.lastMs ? nowMs : this.lastMs + 1;
    this.lastMs = candidate;
    return candidate;
  }

  private seedTable(sql: SqlStorage, table: ClockTable): void {
    this.seededTables.add(table);
    const row = sql.exec<{ m: number }>(TABLE_MAX_MODIFIED_SQL[table]).toArray()[0];
    if (row && row.m > this.lastMs) {
      this.lastMs = row.m;
    }
  }

  private seedAll(sql: SqlStorage): void {
    this.seededAll = true;
    const row = sql.exec<{ m: number | null }>(`
      SELECT MAX(m) AS m FROM (
        SELECT MAX(modified_ms) AS m FROM entries
        UNION ALL SELECT MAX(modified_ms) FROM treatments
        UNION ALL SELECT MAX(modified_ms) FROM devicestatus
        UNION ALL SELECT MAX(modified_ms) FROM profiles
        UNION ALL SELECT MAX(modified_ms) FROM documents
      )
    `).one();
    if (row.m && row.m > this.lastMs) {
      this.lastMs = row.m;
    }
  }

  current(): number {
    return this.lastMs;
  }
}
