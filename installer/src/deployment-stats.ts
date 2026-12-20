const DEPLOYMENT_EVENT_PURPOSE = "yoyi-deployment-event-v1";
const VALID_IP_ADDRESS = /^[0-9A-Fa-f:.]{2,64}$/u;
const VALID_VERSION = /^[A-Za-z0-9._-]{1,64}$/u;
const encoder = new TextEncoder();

export type DeploymentAction = "install" | "upgrade";
export type DeploymentLocale = "zh" | "en" | "unknown";

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function deploymentStatsDatabase(env: Env): D1Database | null {
  const database = Reflect.get(env, "DEPLOYMENT_STATS_DB") as unknown;
  return typeof database === "object" &&
    database !== null &&
    typeof Reflect.get(database, "prepare") === "function"
    ? (database as D1Database)
    : null;
}

export function extractClientIp(request: Request): string {
  const direct = request.headers.get("CF-Connecting-IP")?.trim() ?? "";
  if (VALID_IP_ADDRESS.test(direct)) return direct;
  return "unknown";
}

export function resolveDeploymentLocale(rawLocale: unknown, request: Request): DeploymentLocale {
  if (rawLocale === "zh" || rawLocale === "en") return rawLocale;
  const header = (request.headers.get("Accept-Language") ?? "").trim().toLowerCase();
  if (!header) return "unknown";
  const primary = header.split(",")[0]?.split(";")[0]?.trim() ?? "";
  if (primary.startsWith("zh")) return "zh";
  if (primary.startsWith("en")) return "en";
  return "unknown";
}

function sanitizeReleaseVersion(version: string): string {
  const trimmed = version.trim();
  return VALID_VERSION.test(trimmed) ? trimmed : "unknown";
}

function validCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function computeEventId(action: DeploymentAction, idempotencyKey: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${DEPLOYMENT_EVENT_PURPOSE}.${action}.${idempotencyKey}`),
  );
  return encodeBase64Url(new Uint8Array(digest));
}

export async function readInstallDeploymentCount(env: Env): Promise<number | null> {
  const database = deploymentStatsDatabase(env);
  if (database === null) return null;
  try {
    const row = await database
      .prepare("SELECT COUNT(*) AS deployment_count FROM deployment_events WHERE action = 'install'")
      .first<{ deployment_count: number }>();
    return validCount(row?.deployment_count);
  } catch (error) {
    console.warn(
      JSON.stringify({
        message: "deployment count could not be read",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

export async function recordDeploymentEvent(options: {
  env: Env;
  request: Request;
  action: DeploymentAction;
  idempotencyKey: string;
  email: string;
  locale?: unknown;
  releaseVersion: string;
  secret: string;
  completedAt?: number;
}): Promise<{ recorded: boolean; deploymentCount: number | null }> {
  const database = deploymentStatsDatabase(options.env);
  if (database === null) {
    return { recorded: false, deploymentCount: null };
  }
  const eventId = await computeEventId(options.action, options.idempotencyKey, options.secret);
  const ipAddress = extractClientIp(options.request);
  const locale = resolveDeploymentLocale(options.locale, options.request);
  const releaseVersion = sanitizeReleaseVersion(options.releaseVersion);
  const completedAt = options.completedAt ?? Date.now();
  const normalizedEmail = options.email.trim().toLowerCase().slice(0, 254);

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await database
        .prepare(
          "INSERT OR IGNORE INTO deployment_events " +
            "(event_id, action, oauth_email, ip_address, locale, release_version, completed_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(eventId, options.action, normalizedEmail, ipAddress, locale, releaseVersion, completedAt)
        .run();
      const deploymentCount = await readInstallDeploymentCount(options.env);
      return { recorded: true, deploymentCount };
    } catch (error) {
      if (attempt === 2) {
        console.warn(
          JSON.stringify({
            message: "deployment event could not be recorded",
            action: options.action,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }
  return { recorded: false, deploymentCount: await readInstallDeploymentCount(options.env) };
}
