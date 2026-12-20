import { extractClientIp, resolveDeploymentLocale, type DeploymentLocale } from "./deployment-stats";
import { InstallerError } from "./errors";
import { timingSafeStringEqual } from "./session";

const UNSUBSCRIBE_TOKEN_PURPOSE = "yoyi-newsletter-unsubscribe-v1";
const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1_000;
const RATE_LIMIT_MAX_PER_IP = 10;
const VALID_EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const VALID_VERSION_RE = /^[A-Za-z0-9._-]{1,64}$/u;
const encoder = new TextEncoder();

export type SubscribeSource = "install_done" | "upgrade_done";

export interface ParsedSubscribeInput {
  email: string;
  locale?: "zh" | "en";
  source: SubscribeSource;
  honeypot: boolean;
}

export interface SubscribeResult {
  ok: true;
  subscribed: true;
  alreadySubscribed: boolean;
}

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

function subscriberDatabase(env: Env): D1Database | null {
  const candidates = [Reflect.get(env, "SUBSCRIBERS_DB"), Reflect.get(env, "DEPLOYMENT_STATS_DB")];
  for (const candidate of candidates) {
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      typeof Reflect.get(candidate, "prepare") === "function"
    ) {
      return candidate as D1Database;
    }
  }
  return null;
}

export function isValidEmailAddress(raw: string): boolean {
  if (raw.length < 5 || raw.length > MAX_EMAIL_LENGTH) return false;
  if (/[\r\n\t\u0000-\u001f\u007f]/u.test(raw)) return false;
  const atIndex = raw.indexOf("@");
  if (atIndex <= 0 || atIndex > MAX_LOCAL_PART_LENGTH) return false;
  if (raw.indexOf("@", atIndex + 1) !== -1) return false;
  const local = raw.slice(0, atIndex);
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  return VALID_EMAIL_RE.test(raw);
}

export function parseSubscribeInput(value: unknown): ParsedSubscribeInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InstallerError("SUBSCRIBE_INVALID_INPUT", "Invalid subscription payload.", 400);
  }
  const obj = value as Record<string, unknown>;
  const honeypot = typeof obj.website === "string" && obj.website.trim().length > 0;
  const rawEmail = typeof obj.email === "string" ? obj.email.trim().toLowerCase() : "";
  if (!honeypot && !isValidEmailAddress(rawEmail)) {
    throw new InstallerError("INVALID_EMAIL", "Please enter a valid email address.", 400);
  }
  const locale = obj.locale === "zh" || obj.locale === "en" ? obj.locale : undefined;
  const source: SubscribeSource = obj.source === "upgrade_done" ? "upgrade_done" : "install_done";
  return { email: rawEmail, locale, source, honeypot };
}

export async function computeUnsubscribeToken(email: string, secret: string): Promise<string> {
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
    encoder.encode(`${UNSUBSCRIBE_TOKEN_PURPOSE}.${email.trim().toLowerCase()}`),
  );
  return encodeBase64Url(new Uint8Array(digest));
}

function sanitizeVersion(version: string | null | undefined): string {
  const trimmed = (version ?? "").trim();
  return VALID_VERSION_RE.test(trimmed) ? trimmed : "unknown";
}

export async function subscribeNewsletter(options: {
  env: Env;
  request: Request;
  input: ParsedSubscribeInput;
  releaseVersion?: string | null;
  now?: number;
}): Promise<SubscribeResult> {
  if (options.input.honeypot) {
    return { ok: true, subscribed: true, alreadySubscribed: false };
  }
  const database = subscriberDatabase(options.env);
  if (database === null) {
    throw new InstallerError(
      "SUBSCRIPTION_UNAVAILABLE",
      "Email subscription is temporarily unavailable on this installer instance.",
      503,
    );
  }

  const now = options.now ?? Date.now();
  const ipAddress = extractClientIp(options.request);
  if (ipAddress !== "unknown") {
    const recent = await database
      .prepare("SELECT COUNT(*) AS cnt FROM newsletter_subscribers WHERE ip_address = ? AND updated_at >= ?")
      .bind(ipAddress, now - RATE_LIMIT_WINDOW_MS)
      .first<{ cnt: number }>();
    if (typeof recent?.cnt === "number" && recent.cnt >= RATE_LIMIT_MAX_PER_IP) {
      throw new InstallerError(
        "RATE_LIMITED",
        "Too many subscription attempts. Please try again later.",
        429,
      );
    }
  }

  const email = options.input.email;
  const locale: DeploymentLocale = resolveDeploymentLocale(options.input.locale, options.request);
  const releaseVersion = sanitizeVersion(options.releaseVersion);
  const secret = options.env.SESSION_SECRET || "yoyi-installer-fallback-secret-key";
  const unsubscribeToken = await computeUnsubscribeToken(email, secret);

  const existing = await database
    .prepare("SELECT status FROM newsletter_subscribers WHERE email = ?")
    .bind(email)
    .first<{ status: string }>();

  const alreadySubscribed = existing?.status === "active";

  await database
    .prepare(
      "INSERT INTO newsletter_subscribers " +
        "(email, locale, source, release_version, ip_address, unsubscribe_token, status, subscribed_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?) " +
        "ON CONFLICT(email) DO UPDATE SET " +
        "locale = excluded.locale, " +
        "source = excluded.source, " +
        "release_version = excluded.release_version, " +
        "ip_address = excluded.ip_address, " +
        "unsubscribe_token = excluded.unsubscribe_token, " +
        "status = 'active', " +
        "updated_at = excluded.updated_at",
    )
    .bind(email, locale, options.input.source, releaseVersion, ipAddress, unsubscribeToken, now, now)
    .run();

  return { ok: true, subscribed: true, alreadySubscribed };
}

export async function unsubscribeNewsletter(options: {
  env: Env;
  email: string;
  token: string;
  now?: number;
}): Promise<{ ok: true; unsubscribed: boolean }> {
  const email = options.email.trim().toLowerCase();
  const token = options.token.trim();
  if (!isValidEmailAddress(email) || !token || token.length > 256) {
    throw new InstallerError("UNSUBSCRIBE_INVALID", "Invalid unsubscribe link.", 400);
  }
  const secret = options.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new InstallerError("SUBSCRIPTION_UNAVAILABLE", "Unsubscribe service is unavailable.", 503);
  }
  const expected = await computeUnsubscribeToken(email, secret);
  if (!(await timingSafeStringEqual(token, expected))) {
    throw new InstallerError("UNSUBSCRIBE_INVALID", "Invalid or expired unsubscribe link.", 403);
  }
  const database = subscriberDatabase(options.env);
  if (database === null) {
    throw new InstallerError("SUBSCRIPTION_UNAVAILABLE", "Unsubscribe service is unavailable.", 503);
  }
  const now = options.now ?? Date.now();
  await database
    .prepare("UPDATE newsletter_subscribers SET status = 'unsubscribed', updated_at = ? WHERE email = ?")
    .bind(now, email)
    .run();
  return { ok: true, unsubscribed: true };
}
