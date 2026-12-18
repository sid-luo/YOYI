import { InstallerError } from "./errors";

export const OAUTH_STATE_COOKIE = "__Host-yoyi_oauth_state";
export const AUTH_SESSION_COOKIE = "__Host-yoyi_installer_session";

const COOKIE_VERSION = "v1";
const MIN_SESSION_SECRET_LENGTH = 32;
const MAX_COOKIE_VALUE_LENGTH = 3_800;
const MAX_OPAQUE_TOKEN_LENGTH = 64 * 1024;
const MAX_OAUTH_SCOPES = 16;
const OAUTH_SCOPE = /^[a-z0-9][a-z0-9._:-]{0,199}$/u;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const LOWERCASE_ALPHANUMERIC = "abcdefghijklmnopqrstuvwxyz0123456789";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export interface OAuthStatePayload {
  kind: "oauth-state";
  returnTo?: "/" | "/upgrade/";
  state: string;
  verifier: string;
  redirectUri: string;
  scopes: string[];
  expiresAt: number;
}

export interface AuthSessionPayload {
  kind: "auth-session";
  accessToken: string;
  email: string;
  csrfToken: string;
  sessionId: string;
  scopes: string[];
  expiresAt: number;
}

type CookiePayload = OAuthStatePayload | AuthSessionPayload;

function oauthScopesValid(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OAUTH_SCOPES) return false;
  const seen = new Set<string>();
  for (const scope of value) {
    if (typeof scope !== "string" || !OAUTH_SCOPE.test(scope) || seen.has(scope)) return false;
    seen.add(scope);
  }
  return true;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return null;
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return encodeBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new InstallerError("SESSION_SECRET_INVALID", "Installer session secret is not properly configured.", 500);
  }
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function payloadValid(value: unknown): value is CookiePayload {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (!Number.isSafeInteger(rec.expiresAt)) return false;
  if (rec.kind === "oauth-state") {
    return (
      (rec.returnTo === undefined || rec.returnTo === "/" || rec.returnTo === "/upgrade/") &&
      typeof rec.state === "string" && rec.state.length >= 32 && rec.state.length <= 256 &&
      typeof rec.verifier === "string" && rec.verifier.length >= 43 && rec.verifier.length <= 128 &&
      typeof rec.redirectUri === "string" && rec.redirectUri.length <= 2_048 &&
      oauthScopesValid(rec.scopes)
    );
  }
  if (rec.kind === "auth-session") {
    return (
      typeof rec.accessToken === "string" && rec.accessToken.length > 0 && rec.accessToken.length <= 8_192 &&
      typeof rec.email === "string" && rec.email.length > 0 && rec.email.length <= MAX_EMAIL_LENGTH &&
      rec.email === rec.email.trim().toLowerCase() && EMAIL_PATTERN.test(rec.email) &&
      typeof rec.csrfToken === "string" && rec.csrfToken.length >= 32 && rec.csrfToken.length <= 256 &&
      typeof rec.sessionId === "string" && rec.sessionId.length >= 32 && rec.sessionId.length <= 256 &&
      oauthScopesValid(rec.scopes)
    );
  }
  return false;
}

async function sealValue(payload: unknown, secret: string, purpose: string, maxLen: number): Promise<string> {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: Uint8Array.from(iv), additionalData: encoder.encode(purpose) },
    key,
    encoder.encode(JSON.stringify(payload)),
  );
  const value = `${COOKIE_VERSION}.${encodeBase64Url(iv)}.${encodeBase64Url(new Uint8Array(encrypted))}`;
  if (value.length > maxLen) {
    throw new InstallerError("OPAQUE_TOKEN_TOO_LARGE", "Encrypted installer state exceeds size limit.", 500);
  }
  return value;
}

async function openValue(value: string | null, secret: string, purpose: string, maxLen: number): Promise<unknown | null> {
  if (value === null || value.length > maxLen) return null;
  const key = await deriveKey(secret);
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== COOKIE_VERSION) return null;
  const iv = decodeBase64Url(parts[1] ?? "");
  const ciphertext = decodeBase64Url(parts[2] ?? "");
  if (iv === null || iv.length !== 12 || ciphertext === null) return null;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Uint8Array.from(iv), additionalData: encoder.encode(purpose) },
      key,
      Uint8Array.from(ciphertext).buffer,
    );
    return JSON.parse(decoder.decode(plaintext)) as unknown;
  } catch {
    return null;
  }
}

export async function sealCookie(payload: CookiePayload, secret: string, purpose: string): Promise<string> {
  return sealValue(payload, secret, purpose, MAX_COOKIE_VALUE_LENGTH);
}

export async function openCookie(value: string | null, secret: string, purpose: string, now = Date.now()): Promise<CookiePayload | null> {
  const parsed = await openValue(value, secret, purpose, MAX_COOKIE_VALUE_LENGTH);
  if (!payloadValid(parsed) || parsed.expiresAt <= now) return null;
  return parsed;
}

export async function sealOpaqueToken(payload: unknown, secret: string, purpose: string): Promise<string> {
  return sealValue(payload, secret, purpose, MAX_OPAQUE_TOKEN_LENGTH);
}

export async function openOpaqueToken(value: string, secret: string, purpose: string): Promise<unknown | null> {
  return openValue(value, secret, purpose, MAX_OPAQUE_TOKEN_LENGTH);
}

export function getCookie(request: Request, name: string): string | null {
  const cookie = request.headers.get("Cookie");
  if (cookie === null) return null;
  for (const segment of cookie.split(";")) {
    const sep = segment.indexOf("=");
    if (sep >= 0 && segment.slice(0, sep).trim() === name) {
      return segment.slice(sep + 1).trim();
    }
  }
  return null;
}

export function setCookieHeader(name: string, value: string, maxAgeSeconds: number, secure = true): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${name}=${value}; Path=/; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; HttpOnly${secureFlag}; SameSite=Lax; Priority=High`;
}

export function clearCookieHeader(name: string, secure = true): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${name}=; Path=/; Max-Age=0; HttpOnly${secureFlag}; SameSite=Lax; Priority=High`;
}

export function randomBase64Url(byteLength = 32): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function randomLowercaseAlphanumeric(length = 8): string {
  let result = "";
  const limit = 256 - (256 % LOWERCASE_ALPHANUMERIC.length);
  while (result.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(Math.max(16, length * 2)));
    for (const byte of bytes) {
      if (byte < limit) {
        result += LOWERCASE_ALPHANUMERIC[byte % LOWERCASE_ALPHANUMERIC.length]!;
        if (result.length === length) break;
      }
    }
  }
  return result;
}

export async function createPkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
  return encodeBase64Url(new Uint8Array(digest));
}

export async function timingSafeStringEqual(left: string, right: string): Promise<boolean> {
  const leftDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(left)));
  const rightDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(right)));
  let diff = left.length ^ right.length;
  for (let i = 0; i < leftDigest.length; i += 1) {
    diff |= (leftDigest[i] ?? 0) ^ (rightDigest[i] ?? 0);
  }
  return diff === 0;
}
