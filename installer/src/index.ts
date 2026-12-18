import { readJsonRequest } from "./bounded-body";
import { getCurrentUserEmail, listAccounts, validateAccountId } from "./cloudflare-api";
import {
  advanceDeploymentAssetsFromRelease,
  finishDeployment,
  parseDeployInput,
  parseJobTokenInput,
  parseUpgradeInput,
  startDeployment,
  startUpgrade,
} from "./deploy";
import { errorResponse, InstallerError, jsonResponse } from "./errors";
import {
  createAuthorizationUrl,
  exchangeAuthorizationCode,
  normalizeOAuthScopes,
  revokeAccessToken,
  validateOAuthConfig,
  type OAuthClientConfig,
} from "./oauth";
import { loadReleaseManifest } from "./release";
import {
  AUTH_SESSION_COOKIE,
  clearCookieHeader,
  createPkceChallenge,
  getCookie,
  OAUTH_STATE_COOKIE,
  openCookie,
  randomBase64Url,
  sealCookie,
  setCookieHeader,
  timingSafeStringEqual,
  type AuthSessionPayload,
  type OAuthStatePayload,
} from "./session";
import { discoverUpgrades } from "./upgrade";

const OAUTH_STATE_TTL_SECONDS = 10 * 60;
const DEFAULT_SESSION_TTL_SECONDS = 30 * 60;
const MAX_OAUTH_PARAMETER_LENGTH = 4_096;
const JOB_TOKEN_HEADER = "X-Deploy-Job-Token";
const ASSET_TRANSFER_HEADER = "X-YOYI-Asset-Transfer";

function configuredInstallerOrigin(env: Env, fallbackUrl?: string): string {
  const configured = env.INSTALLER_ORIGIN;
  if (typeof configured !== "string" || configured.length === 0) {
    if (fallbackUrl) {
      const url = new URL(fallbackUrl);
      if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
        return url.origin;
      }
    }
    throw new InstallerError("INSTALLER_ORIGIN_INVALID", "Installer origin is not configured.", 500);
  }
  let url: URL;
  try {
    url = new URL(configured);
  } catch (error) {
    throw new InstallerError("INSTALLER_ORIGIN_INVALID", "Installer origin URL is invalid.", 500, error);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    configured !== url.origin ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    (!local && url.port !== "")
  ) {
    throw new InstallerError("INSTALLER_ORIGIN_INVALID", "Installer origin URL is invalid.", 500);
  }
  return url.origin;
}

function isSecureOrigin(origin: string): boolean {
  return origin.startsWith("https://");
}

function oauthConfig(env: Env, installerOrigin: string): OAuthClientConfig {
  const scopes = normalizeOAuthScopes((env.OAUTH_SCOPES ?? "").split(/\s+/u).filter(Boolean));
  return {
    clientId: env.OAUTH_CLIENT_ID ?? "",
    clientSecret: env.OAUTH_CLIENT_SECRET ?? "",
    redirectUri: new URL("/oauth/callback", installerOrigin).href,
    scopes,
  };
}

function isOAuthReady(env: Env, installerOrigin: string): boolean {
  try {
    validateOAuthConfig(oauthConfig(env, installerOrigin));
    return (env.SESSION_SECRET ?? "").length >= 32;
  } catch {
    return false;
  }
}

function sessionTtlSeconds(env: Env): number {
  const configured = Number(env.SESSION_TTL_SECONDS);
  if (!Number.isFinite(configured)) return DEFAULT_SESSION_TTL_SECONDS;
  return Math.max(5 * 60, Math.min(60 * 60, Math.floor(configured)));
}

function redirectResponse(location: string, cookies: string[] = [], status = 302): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    Location: location,
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status, headers });
}

function requireMethod(request: Request, method: string): void {
  if (request.method !== method) {
    throw new InstallerError("METHOD_NOT_ALLOWED", "HTTP method not allowed.", 405);
  }
}

export function requireSameOrigin(request: Request, installerOrigin: string): void {
  const origin = request.headers.get("Origin");
  const requestOrigin = new URL(request.url).origin;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (
    requestOrigin !== installerOrigin ||
    origin !== installerOrigin ||
    (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none")
  ) {
    throw new InstallerError("ORIGIN_REJECTED", "Cross-origin request rejected.", 403);
  }
}

export function requireSameOriginGet(request: Request, installerOrigin: string): void {
  const requestOrigin = new URL(request.url).origin;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (
    requestOrigin !== installerOrigin ||
    (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none")
  ) {
    throw new InstallerError("ORIGIN_REJECTED", "Cross-origin request rejected.", 403);
  }
}

async function requireEmptyServerTransferBody(request: Request): Promise<void> {
  const cl = request.headers.get("Content-Length");
  if (cl !== null && cl !== "0") {
    throw new InstallerError("DEPLOY_ASSET_TRANSFER_INVALID", "Server-side edge transfer must have an empty request body.", 400);
  }
  if (request.body === null) return;
  const reader = request.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value.byteLength > 0) {
        await reader.cancel().catch(() => undefined);
        throw new InstallerError("DEPLOY_ASSET_TRANSFER_INVALID", "Server-side edge transfer must not include browser upload bytes.", 400);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function readAuthSession(request: Request, env: Env): Promise<AuthSessionPayload | null> {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return null;
  const payload = await openCookie(getCookie(request, AUTH_SESSION_COOKIE), env.SESSION_SECRET, AUTH_SESSION_COOKIE);
  if (payload?.kind !== "auth-session") return null;
  const configuredScopes = normalizeOAuthScopes((env.OAUTH_SCOPES ?? "").split(/\s+/u).filter(Boolean));
  return payload.scopes.length === configuredScopes.length &&
    payload.scopes.every((s, idx) => s === configuredScopes[idx])
    ? payload
    : null;
}

async function requireAuthSession(request: Request, env: Env): Promise<AuthSessionPayload> {
  const session = await readAuthSession(request, env);
  if (!session) throw new InstallerError("AUTH_REQUIRED", "Cloudflare authorization expired. Please reconnect.", 401);
  return session;
}

async function requireCsrf(request: Request, session: AuthSessionPayload): Promise<void> {
  const provided = request.headers.get("X-CSRF-Token") ?? "";
  if (!provided || provided.length > 256 || !(await timingSafeStringEqual(provided, session.csrfToken))) {
    throw new InstallerError("CSRF_REJECTED", "Invalid CSRF token. Please refresh and retry.", 403);
  }
}

function jsonWithCookies(body: unknown, cookies: string[]): Response {
  const headers = new Headers();
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return jsonResponse(body, { headers });
}

export async function handleInstallerRequest(
  request: Request,
  env: Env,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/healthz") {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    let releaseVersion: string | null = null;
    try {
      const manifest = await loadReleaseManifest(env, request.url);
      releaseVersion = manifest.release.version;
    } catch {
      releaseVersion = null;
    }
    return jsonResponse(
      { ok: true, service: "yoyi-installer", releaseVersion },
      { headers: corsHeaders },
    );
  }

  let installerOrigin: string;
  try {
    installerOrigin = configuredInstallerOrigin(env, request.url);
  } catch (err) {
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/oauth/")) {
      return errorResponse(err);
    }
    return env.ASSETS.fetch(request);
  }

  if (url.origin !== installerOrigin && (request.method === "GET" || request.method === "HEAD")) {
    const canonical = new URL(`${url.pathname}${url.search}`, installerOrigin);
    return redirectResponse(canonical.href, [], 308);
  }

  const secure = isSecureOrigin(installerOrigin);

  try {
    // 1. Session & release status
    if (url.pathname === "/api/session") {
      requireMethod(request, "GET");
      requireSameOriginGet(request, installerOrigin);
      const manifest = await loadReleaseManifest(env, request.url).catch(() => null);
      const session = await readAuthSession(request, env);
      const oauthReady = isOAuthReady(env, installerOrigin);
      if (!session) {
        return jsonResponse({
          ok: true,
          authenticated: false,
          oauthReady,
          release: manifest ? { id: manifest.release.id, version: manifest.release.version, totalAssets: manifest.assets.totalFiles, workerBytes: manifest.worker.size } : null,
        });
      }
      const accounts = await listAccounts(session.accessToken, fetcher);
      return jsonResponse({
        ok: true,
        authenticated: true,
        oauthReady,
        email: session.email,
        csrfToken: session.csrfToken,
        accounts,
        expiresAt: session.expiresAt,
        release: manifest ? { id: manifest.release.id, version: manifest.release.version, totalAssets: manifest.assets.totalFiles, workerBytes: manifest.worker.size } : null,
      });
    }

    // 2. OAuth start
    if (url.pathname === "/oauth/start") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const rawReturnTo = url.searchParams.get("returnTo") ?? "/";
      const returnTo: "/" | "/upgrade/" = rawReturnTo === "/upgrade" || rawReturnTo === "/upgrade/" ? "/upgrade/" : "/";
      const config = oauthConfig(env, installerOrigin);
      const existing = await readAuthSession(request, env);
      if (existing) {
        await requireCsrf(request, existing);
        await revokeAccessToken(config, existing.accessToken, fetcher);
      }
      const state = randomBase64Url(32);
      const verifier = randomBase64Url(48);
      const challenge = await createPkceChallenge(verifier);
      const statePayload: OAuthStatePayload = {
        kind: "oauth-state",
        returnTo,
        state,
        verifier,
        redirectUri: config.redirectUri,
        scopes: [...config.scopes],
        expiresAt: Date.now() + OAUTH_STATE_TTL_SECONDS * 1_000,
      };
      const sealed = await sealCookie(statePayload, env.SESSION_SECRET, OAUTH_STATE_COOKIE);
      return jsonWithCookies(
        { ok: true, authorizationUrl: createAuthorizationUrl(config, state, challenge) },
        [
          setCookieHeader(OAUTH_STATE_COOKIE, sealed, OAUTH_STATE_TTL_SECONDS, secure),
          clearCookieHeader(AUTH_SESSION_COOKIE, secure),
        ],
      );
    }

    // 3. OAuth callback
    if (url.pathname === "/oauth/callback") {
      requireMethod(request, "GET");
      const clearState = clearCookieHeader(OAUTH_STATE_COOKIE, secure);
      const returnedState = url.searchParams.get("state") ?? "";
      const statePayload = await openCookie(getCookie(request, OAUTH_STATE_COOKIE), env.SESSION_SECRET, OAUTH_STATE_COOKIE);
      if (
        statePayload?.kind !== "oauth-state" ||
        !returnedState ||
        returnedState.length > 256 ||
        !(await timingSafeStringEqual(returnedState, statePayload.state))
      ) {
        return redirectResponse(`${installerOrigin}/?auth_error=state_invalid`, [clearState]);
      }
      const returnPath = statePayload.returnTo ?? "/";
      const errParam = url.searchParams.get("error");
      if (errParam) {
        return redirectResponse(`${installerOrigin}${returnPath}?auth_error=${encodeURIComponent(errParam.slice(0, 64))}`, [clearState]);
      }
      const code = url.searchParams.get("code") ?? "";
      if (!code || code.length > MAX_OAUTH_PARAMETER_LENGTH) {
        return redirectResponse(`${installerOrigin}${returnPath}?auth_error=code_missing`, [clearState]);
      }
      const config = oauthConfig(env, installerOrigin);
      const token = await exchangeAuthorizationCode(config, code, statePayload.verifier, fetcher);
      const email = await getCurrentUserEmail(token.accessToken, fetcher);
      const ttl = Math.min(sessionTtlSeconds(env), token.expiresInSeconds);
      const sessionPayload: AuthSessionPayload = {
        kind: "auth-session",
        accessToken: token.accessToken,
        email,
        csrfToken: randomBase64Url(32),
        sessionId: randomBase64Url(32),
        scopes: [...config.scopes],
        expiresAt: Date.now() + ttl * 1_000,
      };
      const sealedSession = await sealCookie(sessionPayload, env.SESSION_SECRET, AUTH_SESSION_COOKIE);
      return redirectResponse(`${installerOrigin}${returnPath}`, [
        clearState,
        setCookieHeader(AUTH_SESSION_COOKIE, sealedSession, ttl, secure),
      ]);
    }

    // 4. Logout & revoke OAuth token
    if (url.pathname === "/api/logout") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const existing = await readAuthSession(request, env);
      if (existing) {
        await requireCsrf(request, existing);
        try {
          await revokeAccessToken(oauthConfig(env, installerOrigin), existing.accessToken, fetcher);
        } catch {
          // Best-effort revoke
        }
      }
      return jsonWithCookies(
        { ok: true },
        [clearCookieHeader(AUTH_SESSION_COOKIE, secure), clearCookieHeader(OAUTH_STATE_COOKIE, secure)],
      );
    }

    // 5. Start new install
    if (url.pathname === "/api/deploy/start") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const session = await requireAuthSession(request, env);
      await requireCsrf(request, session);
      const input = parseDeployInput(await readJsonRequest(request));
      const step = await startDeployment({
        env,
        requestUrl: request.url,
        accessToken: session.accessToken,
        session,
        input,
        fetcher,
      });
      return jsonResponse(step);
    }

    // 6. Edge-to-edge server-side asset transfer (0 bytes via user network)
    if (url.pathname === "/api/deploy/assets") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const session = await requireAuthSession(request, env);
      await requireCsrf(request, session);
      if (request.headers.get(ASSET_TRANSFER_HEADER) !== "server") {
        throw new InstallerError("DEPLOY_ASSET_TRANSFER_INVALID", "Browser-side upload is disabled; server edge transfer is required.", 400);
      }
      await requireEmptyServerTransferBody(request);
      const jobToken = request.headers.get(JOB_TOKEN_HEADER) ?? "";
      if (jobToken.length < 32 || jobToken.length > 64 * 1024) {
        throw new InstallerError("DEPLOY_JOB_INVALID", "Missing deployment job token header.", 400);
      }
      const step = await advanceDeploymentAssetsFromRelease({
        env,
        requestUrl: request.url,
        session,
        jobToken,
        fetcher,
      });
      return jsonResponse(step);
    }

    // 7. Finish deployment or upgrade (immediately revoke OAuth token & clear session cookies server-side)
    if (url.pathname === "/api/deploy/finish") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const session = await requireAuthSession(request, env);
      await requireCsrf(request, session);
      const jobToken = parseJobTokenInput(await readJsonRequest(request));
      const result = await finishDeployment({
        env,
        requestUrl: request.url,
        accessToken: session.accessToken,
        session,
        jobToken,
        fetcher,
      });
      let tokenRevoked = false;
      try {
        tokenRevoked = await revokeAccessToken(oauthConfig(env, installerOrigin), session.accessToken, fetcher);
      } catch {
        // Best-effort server-side revocation
      }
      return jsonWithCookies(
        { ...result, tokenRevoked },
        [clearCookieHeader(AUTH_SESSION_COOKIE, secure), clearCookieHeader(OAUTH_STATE_COOKIE, secure)],
      );
    }

    // 8. Discover upgradeable YOYI instances
    if (url.pathname === "/api/upgrade/instances") {
      requireMethod(request, "GET");
      requireSameOriginGet(request, installerOrigin);
      const session = await requireAuthSession(request, env);
      const accountId = url.searchParams.get("accountId") ?? "";
      if (!validateAccountId(accountId)) {
        throw new InstallerError("ACCOUNT_ID_INVALID", "Invalid Cloudflare account ID.", 400);
      }
      const authorizedAccounts = await listAccounts(session.accessToken, fetcher);
      if (!authorizedAccounts.some((acc) => acc.id === accountId)) {
        throw new InstallerError("ACCOUNT_NOT_AUTHORIZED", "Selected Cloudflare account is not authorized in this session.", 403);
      }
      const manifest = await loadReleaseManifest(env, request.url);
      const instances = await discoverUpgrades({
        accountId,
        accessToken: session.accessToken,
        manifest,
        fetcher,
      });
      return jsonResponse({
        ok: true,
        latestVersion: manifest.release.version,
        latestReleaseId: manifest.release.id,
        instances,
      });
    }

    // 9. Start upgrade
    if (url.pathname === "/api/upgrade/start") {
      requireMethod(request, "POST");
      requireSameOrigin(request, installerOrigin);
      const session = await requireAuthSession(request, env);
      await requireCsrf(request, session);
      const input = parseUpgradeInput(await readJsonRequest(request));
      const step = await startUpgrade({
        env,
        requestUrl: request.url,
        accessToken: session.accessToken,
        session,
        input,
        fetcher,
      });
      return jsonResponse(step);
    }

    // 10. Reject unknown API / OAuth paths explicitly instead of falling through to static assets
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/oauth/")) {
      throw new InstallerError("NOT_FOUND", "Endpoint not found.", 404);
    }

    // 11. Static site assets
    return env.ASSETS.fetch(request);
  } catch (error) {
    return errorResponse(error);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleInstallerRequest(request, env);
  },
};
