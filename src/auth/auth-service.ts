/**
 * Zero-SQL-read steady-state Nightscout authorization engine.
 *
 * Supports:
 * 1. `api-secret` header (SHA-1 hex OR plaintext matching env.API_SECRET)
 * 2. `token` query param or `Authorization: Bearer <token>` (subject access token or JWT)
 * 3. `AUTH_DEFAULT_ROLES` fallback (e.g. `readable` or `denied`)
 * 4. Standard + custom Shiro roles & subjects stored in SQLite, cached in DO memory.
 */

import type { AuthContext, AuthRole, AuthSubject, StoreEnvSnapshot } from "../types";
import { generateObjectId, sha1Hex, timingSafeEqualAscii } from "../utils/helpers";
import { BUILTIN_ROLES, hasPermission } from "./shiro";

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface JwtPayload {
  sub: string;
  sid?: string;
  iat: number;
  exp: number;
  accessToken?: string;
  roles?: string[];
  permissions?: string[];
}

const WEAK_SECRET_WORDS = new Set([
  "123456789012",
  "1234567890123",
  "12345678901234",
  "1234567890123456",
  "password1234",
  "password12345",
  "password123456",
  "Password1234",
  "qwertyuiop12",
  "admin1234567",
  "Admin1234567",
  "nightscout12",
  "Nightscout12",
  "lightscout12",
  "Lightscout12",
  "yoyi12345678",
  "Yoyi12345678",
  "yoyicgm12345",
]);

/**
 * Enforces strong API_SECRET rules:
 * - `strict` (new deployments / generator): >= 12 chars with uppercase, lowercase, and digits.
 * - `runtime` (server check): rejects < 12 chars, single-class/repeated/common weak secrets,
 *   and requires upper+lower+digit for 12-15 char secrets; allows >= 16 char high-entropy legacy keys.
 */
export function validateApiSecretStrength(
  secret: string,
  mode: "strict" | "runtime" = "runtime",
): { ok: boolean; reason?: string } {
  const s = secret.trim();
  if (s.length < 12) {
    return { ok: false, reason: "API_SECRET must be at least 12 characters long" };
  }
  if (/^(.)\1+$/.test(s) || WEAK_SECRET_WORDS.has(s) || WEAK_SECRET_WORDS.has(s.toLowerCase())) {
    return { ok: false, reason: "API_SECRET is too weak or predictable" };
  }
  const hasLower = /[a-z]/.test(s);
  const hasUpper = /[A-Z]/.test(s);
  const hasDigit = /[0-9]/.test(s);
  const hasSymbol = /[^A-Za-z0-9]/.test(s);
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol);

  if (mode === "strict" || s.length < 16) {
    if (!hasLower || !hasUpper || !hasDigit) {
      return {
        ok: false,
        reason: "API_SECRET must be at least 12 characters and include uppercase letters, lowercase letters, and digits",
      };
    }
    return { ok: true };
  }

  // Legacy >= 16 char keys (e.g. existing Nightscout hex/alphanumeric keys) must still have >= 2 character classes
  // and at least 6 distinct characters to reject trivial low-entropy strings.
  const uniqueChars = new Set(s).size;
  if (classes < 2 || uniqueChars < 6) {
    return { ok: false, reason: "API_SECRET lacks sufficient character variety" };
  }
  return { ok: true };
}

interface AuthFailBucket {
  count: number;
  windowStart: number;
  blockedUntil: number;
}

const AUTH_FAIL_WINDOW_MS = 60_000;
const AUTH_FAIL_BLOCK_MS = 60_000;
const AUTH_FAIL_MAX_IP = 15;
const AUTH_FAIL_MAX_FALLBACK = 40;
const AUTH_FAIL_MAP_LIMIT = 500;

function base64UrlEncode(data: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < data.length; i++) bin += String.fromCharCode(data[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

const ISOLATE_SHA1_CACHE = new Map<string, string>();
const META_HAS_CUSTOM_ROLES = "has_custom_roles";
const META_PRIVACY_MODE = "site_privacy_mode";

export type PrivacyMode = "public" | "private";

export class AuthService {
  private rolesCache: Map<string, AuthRole> | null = null;
  private subjectsBySecret: Map<string, AuthSubject> | null = null;
  private subjectsById: Map<string, AuthSubject> | null = null;
  private hasCustomRoles: boolean | null;
  private privacyModeOverride: PrivacyMode | null;
  private readonly failedAuthBuckets = new Map<string, AuthFailBucket>();

  private getRateLimitKey(request: Request): { key: string; limit: number } {
    const cfIp = request.headers.get("cf-connecting-ip")?.trim();
    if (cfIp) return { key: `ip:${cfIp}`, limit: AUTH_FAIL_MAX_IP };
    const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (xff) return { key: `ip:${xff}`, limit: AUTH_FAIL_MAX_IP };
    return { key: "local", limit: AUTH_FAIL_MAX_FALLBACK };
  }

  private assertNotRateLimited(request: Request, nowMs = Date.now()): void {
    const { key } = this.getRateLimitKey(request);
    const bucket = this.failedAuthBuckets.get(key);
    if (bucket && bucket.blockedUntil > nowMs) {
      throw new AuthError(429, "rate_limited", "Too many failed authentication attempts; please try again shortly");
    }
  }

  private recordAuthFailure(request: Request, nowMs = Date.now()): void {
    const { key, limit } = this.getRateLimitKey(request);
    if (this.failedAuthBuckets.size >= AUTH_FAIL_MAP_LIMIT && !this.failedAuthBuckets.has(key)) {
      for (const [k, b] of this.failedAuthBuckets) {
        if (nowMs - b.windowStart > AUTH_FAIL_WINDOW_MS && b.blockedUntil <= nowMs) {
          this.failedAuthBuckets.delete(k);
        }
      }
      if (this.failedAuthBuckets.size >= AUTH_FAIL_MAP_LIMIT) {
        const oldest = this.failedAuthBuckets.keys().next().value;
        if (oldest) this.failedAuthBuckets.delete(oldest);
      }
    }
    const existing = this.failedAuthBuckets.get(key);
    if (!existing || nowMs - existing.windowStart > AUTH_FAIL_WINDOW_MS) {
      this.failedAuthBuckets.set(key, { count: 1, windowStart: nowMs, blockedUntil: 0 });
      return;
    }
    existing.count += 1;
    if (existing.count >= limit) {
      existing.blockedUntil = nowMs + AUTH_FAIL_BLOCK_MS;
    }
  }

  private clearAuthFailure(request: Request): void {
    const { key } = this.getRateLimitKey(request);
    this.failedAuthBuckets.delete(key);
  }

  constructor(
    private readonly sql: SqlStorage,
    initialMeta?: ReadonlyMap<string, string>,
  ) {
    // When meta was preloaded in one shot and has no custom roles flag,
    // anonymous default-role lookups can stay 100% in memory with 0 SQL reads!
    this.hasCustomRoles = initialMeta ? initialMeta.get(META_HAS_CUSTOM_ROLES) === "1" : null;
    const rawPrivacy = initialMeta?.get(META_PRIVACY_MODE);
    this.privacyModeOverride = rawPrivacy === "private" || rawPrivacy === "public" ? rawPrivacy : null;
  }

  getDefaultRoles(env: StoreEnvSnapshot): string {
    if (this.privacyModeOverride === "private") return "denied";
    if (this.privacyModeOverride === "public") return "readable";
    return env.AUTH_DEFAULT_ROLES;
  }

  getPrivacyMode(env: StoreEnvSnapshot): PrivacyMode {
    const roles = this.getDefaultRoles(env)
      .split(/[\s,]+/)
      .map((r) => r.trim().toLowerCase())
      .filter(Boolean);
    if (roles.length === 0 || (roles.length === 1 && roles[0] === "denied")) {
      return "private";
    }
    return "public";
  }

  setPrivacyMode(mode: PrivacyMode): PrivacyMode {
    const normalized: PrivacyMode = mode === "private" ? "private" : "public";
    this.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
      META_PRIVACY_MODE,
      normalized,
    );
    this.privacyModeOverride = normalized;
    return normalized;
  }

  invalidateCache(): void {
    this.rolesCache = null;
    this.subjectsBySecret = null;
    this.subjectsById = null;
  }

  private ensureLoaded(): void {
    if (this.rolesCache !== null && this.subjectsBySecret !== null && this.subjectsById !== null) return;
    const roles = new Map<string, AuthRole>();
    for (const [name, perms] of Object.entries(BUILTIN_ROLES)) {
      roles.set(name, { name, permissions: [...perms], notes: "built-in", createdMs: 0 });
    }
    for (const row of this.sql.exec<{ name: string; permissions_json: string; notes: string; created_ms: number }>(
      "SELECT name, permissions_json, notes, created_ms FROM auth_roles",
    )) {
      let permissions: string[] = [];
      try {
        const parsed = JSON.parse(row.permissions_json);
        if (Array.isArray(parsed)) permissions = parsed.filter((x): x is string => typeof x === "string");
      } catch {
        permissions = [];
      }
      roles.set(row.name, { name: row.name, permissions, notes: row.notes, createdMs: row.created_ms });
    }

    const bySecret = new Map<string, AuthSubject>();
    const byId = new Map<string, AuthSubject>();
    for (const row of this.sql.exec<{
      id: string; name: string; access_secret: string; roles_json: string; notes: string; created_ms: number;
    }>("SELECT id, name, access_secret, roles_json, notes, created_ms FROM auth_subjects")) {
      let subjectRoles: string[] = [];
      try {
        const parsed = JSON.parse(row.roles_json);
        if (Array.isArray(parsed)) subjectRoles = parsed.filter((x): x is string => typeof x === "string");
      } catch {
        subjectRoles = [];
      }
      const subject: AuthSubject = {
        id: row.id,
        name: row.name,
        accessSecret: row.access_secret,
        roles: subjectRoles,
        notes: row.notes,
        createdMs: row.created_ms,
      };
      bySecret.set(subject.accessSecret.toLowerCase(), subject);
      byId.set(subject.id, subject);
    }

    this.rolesCache = roles;
    this.subjectsBySecret = bySecret;
    this.subjectsById = byId;
  }

  private async getSecretSha1(apiSecret: string): Promise<string> {
    if (!apiSecret) return "";
    const cached = ISOLATE_SHA1_CACHE.get(apiSecret);
    if (cached !== undefined) return cached;
    const computed = await sha1Hex(apiSecret);
    if (ISOLATE_SHA1_CACHE.size > 32) ISOLATE_SHA1_CACHE.clear();
    ISOLATE_SHA1_CACHE.set(apiSecret, computed);
    return computed;
  }

  resolveRolePermissions(roleNames: readonly string[]): string[] {
    // Fast path: 0 SQL reads when no custom roles exist and all requested roles are built-in!
    if (
      this.rolesCache === null &&
      this.hasCustomRoles === false &&
      roleNames.every((r) => r.trim() in BUILTIN_ROLES)
    ) {
      const out = new Set<string>();
      for (const name of roleNames) {
        const perms = BUILTIN_ROLES[name.trim()];
        if (perms) {
          for (const perm of perms) out.add(perm);
        }
      }
      return [...out];
    }
    this.ensureLoaded();
    const out = new Set<string>();
    for (const name of roleNames) {
      const role = this.rolesCache!.get(name.trim());
      if (!role) continue;
      for (const perm of role.permissions) out.add(perm);
    }
    return [...out];
  }

  async authenticate(request: Request, url: URL, env: StoreEnvSnapshot): Promise<AuthContext> {
    const configuredSecret = env.API_SECRET.trim();

    // 1. Check `api-secret` header (xDrip+, Loop, AAPS v1, Careportal) -> 0 SQL reads on secret match!
    const rawHeaderSecret = request.headers.get("api-secret")?.trim() ?? "";
    if (rawHeaderSecret) {
      this.assertNotRateLimited(request);
      if (!configuredSecret) {
        throw new AuthError(401, "api_secret_not_configured", "API_SECRET is not configured on this server");
      }
      const strength = validateApiSecretStrength(configuredSecret, "runtime");
      if (!strength.ok) {
        throw new AuthError(503, "weak_api_secret", strength.reason ?? "Server API_SECRET does not meet security requirements");
      }
      if (timingSafeEqualAscii(rawHeaderSecret, configuredSecret)) {
        this.clearAuthFailure(request);
        return {
          subject: "admin",
          subjectId: "admin",
          roles: ["admin"],
          permissions: ["*"],
          method: "api-secret",
        };
      }
      const expectedSha1 = await this.getSecretSha1(configuredSecret);
      if (timingSafeEqualAscii(rawHeaderSecret.toLowerCase(), expectedSha1)) {
        this.clearAuthFailure(request);
        return {
          subject: "admin",
          subjectId: "admin",
          roles: ["admin"],
          permissions: ["*"],
          method: "api-secret",
        };
      }
      // Also allow access token passed via api-secret header (lazy-loads auth tables only when needed)
      const subject = this.findSubjectByToken(rawHeaderSecret);
      if (subject) {
        this.clearAuthFailure(request);
        return {
          subject: subject.name,
          subjectId: subject.id,
          roles: subject.roles,
          permissions: this.resolveRolePermissions(subject.roles),
          method: "token",
        };
      }
      this.recordAuthFailure(request);
      throw new AuthError(401, "unauthorized", "Invalid api-secret");
    }

    // 2. Check Authorization: Bearer <jwt|token> or ?token=<token>
    const rawAuthHeader = request.headers.get("authorization");
    const authHeader = rawAuthHeader?.trim() ?? "";
    let bearer = "";
    const hasBearerHeader = rawAuthHeader !== null && /^bearer(?:\s|$)/i.test(authHeader);
    if (hasBearerHeader) {
      bearer = authHeader.replace(/^bearer(?:\s+|$)/i, "").trim();
      // AAPS NSClientV3 intentionally sends an empty `Authorization: Bearer` header on cold start
      // and relies on HTTP 401 to trigger JWT exchange via `/api/v2/authorization/request/<token>`!
      if (!bearer) {
        throw new AuthError(401, "invalid_token", "Missing Bearer token");
      }
    }
    const queryToken = url.searchParams.get("token")?.trim() ?? "";
    const candidate = bearer || queryToken;

    if (candidate) {
      this.assertNotRateLimited(request);
      if (configuredSecret) {
        const strength = validateApiSecretStrength(configuredSecret, "runtime");
        if (!strength.ok) {
          throw new AuthError(503, "weak_api_secret", strength.reason ?? "Server API_SECRET does not meet security requirements");
        }
      }
      // JWT has 3 dot-separated base64url segments -> 0 SQL reads on valid admin signature!
      if (candidate.split(".").length === 3 && configuredSecret) {
        const verified = await this.verifyJwt(candidate, configuredSecret);
        if (verified) {
          this.clearAuthFailure(request);
          return verified;
        }
        this.recordAuthFailure(request);
        throw new AuthError(401, "invalid_jwt", "Invalid or expired JWT");
      }
      // Plain or hashed API_SECRET passed as ?token= -> 0 SQL reads
      if (configuredSecret) {
        if (timingSafeEqualAscii(candidate, configuredSecret)) {
          this.clearAuthFailure(request);
          return { subject: "admin", subjectId: "admin", roles: ["admin"], permissions: ["*"], method: "token" };
        }
        const expectedSha1 = await this.getSecretSha1(configuredSecret);
        if (timingSafeEqualAscii(candidate.toLowerCase(), expectedSha1)) {
          this.clearAuthFailure(request);
          return { subject: "admin", subjectId: "admin", roles: ["admin"], permissions: ["*"], method: "token" };
        }
      }
      // Access token (subject) -> lazy-loads auth_subjects only when needed
      const subject = this.findSubjectByToken(candidate);
      if (subject) {
        this.clearAuthFailure(request);
        return {
          subject: subject.name,
          subjectId: subject.id,
          roles: subject.roles,
          permissions: this.resolveRolePermissions(subject.roles),
          method: "token",
        };
      }
      this.recordAuthFailure(request);
      throw new AuthError(401, "invalid_token", "Invalid access token");
    }

    // 3. Default anonymous roles (0 SQL reads when using standard built-in roles!)
    const defaultRoles = this.getDefaultRoles(env)
      .split(/[\s,]+/)
      .map((r) => r.trim())
      .filter(Boolean);
    return {
      subject: "anonymous",
      roles: defaultRoles,
      permissions: this.resolveRolePermissions(defaultRoles),
      method: "default",
    };
  }

  requirePermission(ctx: AuthContext, permission: string): void {
    if (!hasPermission(ctx.permissions, permission)) {
      throw new AuthError(
        ctx.method === "default" ? 401 : 403,
        "forbidden",
        `Missing required permission: ${permission}`,
      );
    }
  }

  private async signJwtForIdentity(
    sub: string,
    sid: string,
    roles: string[],
    secret: string,
    ttlSeconds: number,
  ): Promise<{ token: string; sub: string; permissionGroups: string[][]; iat: number; exp: number }> {
    const permissions = this.resolveRolePermissions(roles);
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + ttlSeconds;
    const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
    const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ sub, sid, iat, exp, roles, permissions })));
    const sig = base64UrlEncode(await hmacSha256(secret, `${header}.${payload}`));
    return {
      token: `${header}.${payload}.${sig}`,
      sub,
      permissionGroups: [permissions],
      iat,
      exp,
    };
  }

  async issueJwtFromContext(
    ctx: AuthContext,
    env: StoreEnvSnapshot,
    ttlSeconds = 8 * 3600,
  ): Promise<{ token: string; sub: string; permissionGroups: string[][]; iat: number; exp: number }> {
    const secret = env.API_SECRET.trim();
    if (!secret) throw new AuthError(401, "api_secret_not_configured", "API_SECRET is not configured");
    const strength = validateApiSecretStrength(secret, "runtime");
    if (!strength.ok) throw new AuthError(503, "weak_api_secret", strength.reason ?? "Weak API_SECRET");
    if (ctx.method === "default") throw new AuthError(401, "unauthorized", "Authentication required to issue JWT");
    return this.signJwtForIdentity(ctx.subject, ctx.subjectId ?? ctx.subject, ctx.roles, secret, ttlSeconds);
  }

  async issueJwt(accessToken: string, env: StoreEnvSnapshot, ttlSeconds = 8 * 3600, request?: Request): Promise<{ token: string; sub: string; permissionGroups: string[][]; iat: number; exp: number }> {
    if (request) this.assertNotRateLimited(request);
    const secret = env.API_SECRET.trim();
    if (!secret) throw new AuthError(401, "api_secret_not_configured", "API_SECRET is not configured");
    const strength = validateApiSecretStrength(secret, "runtime");
    if (!strength.ok) throw new AuthError(503, "weak_api_secret", strength.reason ?? "Weak API_SECRET");

    let sub: string;
    let sid: string;
    let roles: string[];
    const expectedSha1 = await this.getSecretSha1(secret);
    if (
      timingSafeEqualAscii(accessToken.toLowerCase(), expectedSha1) ||
      timingSafeEqualAscii(accessToken, secret)
    ) {
      sub = "admin";
      sid = "admin";
      roles = ["admin"];
    } else {
      const subject = this.findSubjectByToken(accessToken);
      if (!subject) {
        if (request) this.recordAuthFailure(request);
        throw new AuthError(401, "invalid_token", "Unknown access token");
      }
      sub = subject.name;
      sid = subject.id;
      roles = subject.roles;
    }

    if (request) this.clearAuthFailure(request);
    return this.signJwtForIdentity(sub, sid, roles, secret, ttlSeconds);
  }

  private async verifyJwt(jwt: string, secret: string): Promise<AuthContext | null> {
    const parts = jwt.split(".");
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    // Validate header explicitly enforces HS256
    const rawHeader = base64UrlDecode(h);
    if (!rawHeader) return null;
    try {
      const hdr = JSON.parse(new TextDecoder().decode(rawHeader)) as { alg?: string };
      if (hdr.alg !== "HS256") return null;
    } catch {
      return null;
    }
    const expectedSig = base64UrlEncode(await hmacSha256(secret, `${h}.${p}`));
    if (!timingSafeEqualAscii(s, expectedSig)) return null;
    const rawPayload = base64UrlDecode(p);
    if (!rawPayload) return null;
    let parsed: JwtPayload;
    try {
      parsed = JSON.parse(new TextDecoder().decode(rawPayload)) as JwtPayload;
    } catch {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    // Require a valid finite expiration timestamp
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp) || parsed.exp < nowSec) return null;
    const sub = typeof parsed.sub === "string" ? parsed.sub : "jwt";
    const sid = typeof parsed.sid === "string" ? parsed.sid : sub;

    // Immediate revocation check for subject tokens: if a subject was deleted, its JWT is immediately rejected!
    if (sub !== "admin" && sid !== "admin") {
      this.ensureLoaded();
      const activeSubject = this.subjectsById!.get(sid) ??
        [...this.subjectsById!.values()].find((subj) => subj.name === sub);
      if (!activeSubject) return null;
      return {
        subject: activeSubject.name,
        subjectId: activeSubject.id,
        roles: activeSubject.roles,
        permissions: this.resolveRolePermissions(activeSubject.roles),
        method: "jwt",
      };
    }

    const roles = Array.isArray(parsed.roles) ? parsed.roles : [];
    const permissions = Array.isArray(parsed.permissions)
      ? parsed.permissions
      : this.resolveRolePermissions(roles);
    return {
      subject: sub,
      subjectId: sid,
      roles,
      permissions,
      method: "jwt",
    };
  }

  private findSubjectByToken(token: string): AuthSubject | undefined {
    this.ensureLoaded();
    const lower = token.toLowerCase();
    const exact = this.subjectsBySecret!.get(lower);
    if (exact) return exact;
    // Nightscout readable token format: `<name>-<16hex>` — match suffix too
    const dash = lower.lastIndexOf("-");
    if (dash > 0) {
      const secretPart = lower.slice(dash + 1);
      const bySuffix = this.subjectsBySecret!.get(secretPart);
      if (bySuffix) return bySuffix;
    }
    return undefined;
  }

  // --- Management CRUD (roles & subjects) ---

  isBuiltinRole(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(BUILTIN_ROLES, name.trim());
  }

  roleIdForName(name: string): string {
    return `role:${name}`;
  }

  listRoles(): Array<AuthRole & { builtin: boolean; _id?: string }> {
    this.ensureLoaded();
    return [...this.rolesCache!.values()].map((r) => {
      const builtin = this.isBuiltinRole(r.name);
      return builtin
        ? { ...r, builtin: true }
        : { ...r, builtin: false, _id: this.roleIdForName(r.name) };
    });
  }

  upsertRole(name: string, permissions: string[], notes = "", targetId?: string): AuthRole & { _id: string; created: boolean } {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 64) {
      throw new AuthError(400, "invalid_role", "Role name must be 1-64 characters");
    }
    if (this.isBuiltinRole(cleanName)) {
      throw new AuthError(403, "builtin_role_protected", `Built-in role '${cleanName}' cannot be modified`);
    }
    if (!Array.isArray(permissions) || permissions.length > 64) {
      throw new AuthError(400, "invalid_permissions", "Role permissions must be an array of at most 64 strings");
    }
    const cleanPerms = permissions
      .filter((p): p is string => typeof p === "string")
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p.length <= 128);
    const cleanNotes = typeof notes === "string" ? notes.slice(0, 512) : "";

    this.ensureLoaded();
    const existingById = targetId?.startsWith("role:") ? targetId.slice(5) : targetId?.trim();
    if (existingById && existingById !== cleanName) {
      if (this.isBuiltinRole(existingById)) {
        throw new AuthError(403, "builtin_role_protected", `Built-in role '${existingById}' cannot be modified`);
      }
      this.sql.exec("DELETE FROM auth_roles WHERE name = ?", existingById);
    }

    const alreadyExisted = this.rolesCache!.has(cleanName) && !this.isBuiltinRole(cleanName);
    const createdMs = alreadyExisted ? (this.rolesCache!.get(cleanName)?.createdMs ?? Date.now()) : Date.now();
    this.sql.exec(
      `INSERT INTO auth_roles (name, permissions_json, notes, created_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET permissions_json = excluded.permissions_json, notes = excluded.notes`,
      cleanName,
      JSON.stringify(cleanPerms),
      cleanNotes,
      createdMs,
    );
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
      META_HAS_CUSTOM_ROLES,
    );
    this.hasCustomRoles = true;
    this.invalidateCache();
    return {
      _id: this.roleIdForName(cleanName),
      name: cleanName,
      permissions: cleanPerms,
      notes: cleanNotes,
      createdMs,
      created: !alreadyExisted,
    };
  }

  deleteRole(nameOrId: string): boolean {
    const clean = nameOrId.startsWith("role:") ? nameOrId.slice(5).trim() : nameOrId.trim();
    if (!clean) return false;
    if (this.isBuiltinRole(clean)) {
      throw new AuthError(403, "builtin_role_protected", `Built-in role '${clean}' cannot be deleted`);
    }
    const cur = this.sql.exec("DELETE FROM auth_roles WHERE name = ?", clean);
    const remaining = this.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM auth_roles").one().c;
    if (remaining === 0) {
      this.sql.exec(
        "INSERT INTO meta (key, value) VALUES (?, '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
        META_HAS_CUSTOM_ROLES,
      );
      this.hasCustomRoles = false;
    }
    this.invalidateCache();
    return cur.rowsWritten > 0;
  }

  listSubjects(): AuthSubject[] {
    this.ensureLoaded();
    return [...this.subjectsById!.values()];
  }

  createSubject(name: string, roles: string[], notes = ""): { subject: AuthSubject; accessToken: string } {
    const cleanName = name.trim();
    if (!cleanName) throw new AuthError(400, "invalid_subject", "Subject name is required");
    const id = generateObjectId();
    const rawBytes = new Uint8Array(8);
    crypto.getRandomValues(rawBytes);
    const secretHex = Array.from(rawBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "token";
    const accessToken = `${slug}-${secretHex}`;
    const createdMs = Date.now();
    this.sql.exec(
      `INSERT INTO auth_subjects (id, name, access_secret, roles_json, notes, created_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      cleanName,
      secretHex,
      JSON.stringify(roles),
      notes,
      createdMs,
    );
    this.invalidateCache();
    return {
      subject: { id, name: cleanName, accessSecret: secretHex, roles, notes, createdMs },
      accessToken,
    };
  }

  deleteSubject(id: string): boolean {
    const cur = this.sql.exec("DELETE FROM auth_subjects WHERE id = ?", id);
    this.invalidateCache();
    return cur.rowsWritten > 0;
  }
}
