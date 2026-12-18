import { readJsonResponse } from "./bounded-body";
import { InstallerError } from "./errors";

export const OAUTH_AUTHORIZE_ENDPOINT = "https://dash.cloudflare.com/oauth2/auth";
export const OAUTH_TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
export const OAUTH_REVOKE_ENDPOINT = "https://dash.cloudflare.com/oauth2/revoke";
export const WORKERS_DEPLOY_SCOPES = Object.freeze([
  "workers-scripts.admin",
  "workers-scripts.write",
] as const);

export const REQUIRED_OAUTH_SCOPES = Object.freeze([
  "user-details.read",
  "workers-scripts.admin",
  "page.write",
] as const);

const encoder = new TextEncoder();

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
}

export interface OAuthToken {
  accessToken: string;
  expiresInSeconds: number;
}

export function normalizeOAuthScopes(scopes: readonly string[]): string[] {
  const unique = new Set(scopes);
  const workersScope = WORKERS_DEPLOY_SCOPES.find((s) => unique.has(s));
  if (
    scopes.length !== 3 ||
    unique.size !== 3 ||
    !unique.has("user-details.read") ||
    !unique.has("page.write") ||
    !workersScope
  ) {
    throw new InstallerError("OAUTH_SCOPES_INVALID", "Cloudflare OAuth scopes are misconfigured.", 500);
  }
  return ["user-details.read", workersScope, "page.write"];
}

function basicAuthorization(clientId: string, clientSecret: string): string {
  const bytes = encoder.encode(`${clientId}:${clientSecret}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

export function validateOAuthConfig(config: OAuthClientConfig): void {
  if (!config.clientId || config.clientId.length > 512 || !config.clientSecret || config.clientSecret.length > 2_048) {
    throw new InstallerError("OAUTH_NOT_CONFIGURED", "Cloudflare OAuth client is not configured yet.", 500);
  }
  let redirect: URL;
  try {
    redirect = new URL(config.redirectUri);
  } catch (error) {
    throw new InstallerError("OAUTH_REDIRECT_INVALID", "Invalid OAuth redirect URI.", 500, error);
  }
  if (redirect.pathname !== "/oauth/callback" || (redirect.protocol !== "https:" && redirect.hostname !== "localhost")) {
    throw new InstallerError("OAUTH_REDIRECT_INVALID", "Invalid OAuth redirect URI.", 500);
  }
  normalizeOAuthScopes(config.scopes);
}

export function createAuthorizationUrl(config: OAuthClientConfig, state: string, pkceChallenge: string): string {
  validateOAuthConfig(config);
  const url = new URL(OAUTH_AUTHORIZE_ENDPOINT);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", normalizeOAuthScopes(config.scopes).join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", pkceChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.href;
}

function isTokenResponse(value: unknown): value is {
  access_token: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
} {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.access_token === "string" && rec.access_token.length > 0 && rec.access_token.length <= 8_192 &&
    (rec.expires_in === undefined || (typeof rec.expires_in === "number" && Number.isFinite(rec.expires_in) && rec.expires_in > 0)) &&
    (rec.token_type === undefined || (typeof rec.token_type === "string" && rec.token_type.toLowerCase() === "bearer")) &&
    (rec.scope === undefined || typeof rec.scope === "string")
  );
}

export async function exchangeAuthorizationCode(
  config: OAuthClientConfig,
  code: string,
  verifier: string,
  fetcher: typeof fetch = fetch,
): Promise<OAuthToken> {
  validateOAuthConfig(config);
  const response = await fetcher(OAUTH_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: basicAuthorization(config.clientId, config.clientSecret),
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
    }),
  });
  const parsed = await readJsonResponse(response, 64 * 1024);
  if (!response.ok || !isTokenResponse(parsed)) {
    throw new InstallerError("OAUTH_EXCHANGE_FAILED", "Cloudflare authorization failed. Please reconnect.", 502);
  }
  if (parsed.scope !== undefined) {
    const granted = new Set(parsed.scope.split(/\s+/u).filter(Boolean));
    const expected = new Set(normalizeOAuthScopes(config.scopes));
    const hasRequiredPermissions =
      granted.has("user-details.read") &&
      granted.has("page.write") &&
      WORKERS_DEPLOY_SCOPES.some((s) => granted.has(s));
    if (!hasRequiredPermissions) {
      await revokeAccessToken(config, parsed.access_token, fetcher);
      throw new InstallerError("OAUTH_SCOPE_MISSING", "Required Cloudflare permissions were not granted.", 403);
    }
    const allowedScopes = new Set<string>([...expected, ...WORKERS_DEPLOY_SCOPES]);
    const hasUnexpectedScope = [...granted].some((scope) => !allowedScopes.has(scope));
    if (hasUnexpectedScope) {
      await revokeAccessToken(config, parsed.access_token, fetcher);
      throw new InstallerError("OAUTH_SCOPE_EXCESSIVE", "Cloudflare granted unexpected extra permissions; token has been revoked.", 403);
    }
  }
  return {
    accessToken: parsed.access_token,
    expiresInSeconds: Math.min(Math.floor(parsed.expires_in ?? 900), 24 * 60 * 60),
  };
}

export async function revokeAccessToken(
  config: OAuthClientConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  validateOAuthConfig(config);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetcher(OAUTH_REVOKE_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: basicAuthorization(config.clientId, config.clientSecret),
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: new URLSearchParams({ token: accessToken, token_type_hint: "access_token" }),
      });
      if (response.body !== null) await response.body.cancel();
      if (response.ok) return true;
      if (response.status !== 429 && response.status < 500) return false;
    } catch {
      // Retry idempotent revocation
    }
  }
  return false;
}
