import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { handleInstallerRequest } from "../src/index";
import { CloudflareApiError } from "../src/cloudflare-api";
import { parseDeployInput, validateApiSecretStrength } from "../src/deploy";
import { createAuthorizationUrl, exchangeAuthorizationCode, normalizeOAuthScopes } from "../src/oauth";
import { AUTH_SESSION_COOKIE, sealCookie } from "../src/session";
import { releaseAnnotation } from "../src/upgrade";

const PUBLIC_ROOT = path.resolve(__dirname, "../public");
const ORIGIN = "https://install.yoyi.example";
const SESSION_SECRET = "test-session-secret-with-at-least-32-characters-2026";
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

function createDiskAssetsBinding(): Fetcher {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const rel = url.pathname.replace(/^\/+/u, "");
      const full = path.join(PUBLIC_ROOT, rel);
      try {
        const bytes = await readFile(full);
        return new Response(bytes, {
          status: 200,
          headers: { "Content-Length": String(bytes.byteLength) },
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  } as unknown as Fetcher;
}

function makeEnv(): Env {
  return {
    ASSETS: createDiskAssetsBinding(),
    INSTALLER_ORIGIN: ORIGIN,
    OAUTH_CLIENT_ID: "test-client-id",
    OAUTH_CLIENT_SECRET: "test-client-secret",
    OAUTH_SCOPES: "user-details.read workers-scripts.admin page.write",
    SESSION_SECRET,
    SESSION_TTL_SECONDS: "1800",
  };
}

async function makeAuthCookie(csrfToken = "csrf-token-with-more-than-32-characters-value"): Promise<string> {
  const sealed = await sealCookie(
    {
      kind: "auth-session",
      accessToken: "cf-access-token-test",
      email: "tester@example.com",
      csrfToken,
      sessionId: "session-id-with-more-than-32-characters-value",
      scopes: ["user-details.read", "workers-scripts.admin", "page.write"],
      expiresAt: Date.now() + 600_000,
    },
    SESSION_SECRET,
    AUTH_SESSION_COOKIE,
  );
  return `${AUTH_SESSION_COOKIE}=${sealed}`;
}

function fakeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o))
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/u, "");
  return `${enc({ alg: "HS256" })}.${enc(payload)}.sig`;
}

describe("YOYI Quick Installer", () => {
  it("validates API_SECRET strength matching YOYI backend rules", () => {
    expect(validateApiSecretStrength("short1A").ok).toBe(false);
    expect(validateApiSecretStrength("alllowercase1234").ok).toBe(false);
    expect(validateApiSecretStrength("ALLUPPERCASE1234").ok).toBe(false);
    expect(validateApiSecretStrength("NoDigitsAtAllHere").ok).toBe(false);
    expect(validateApiSecretStrength("YoyiStrong2026Pass").ok).toBe(true);
  });

  it("completes edge-to-edge deployment with 0 bytes from browser and creates Pages bridge", async () => {
    const env = makeEnv();
    const csrf = "csrf-token-with-more-than-32-characters-value";
    const cookie = await makeAuthCookie(csrf);
    const manifestJson = JSON.parse(await readFile(path.join(PUBLIC_ROOT, "releases/current/manifest.json"), "utf8"));
    const allHashes = Object.keys(manifestJson.assets.raw);
    expect(allHashes.length).toBeGreaterThan(10);

    const captured: { meta: Record<string, unknown> | null } = { meta: null };
    let capturedBulkContentType = "";
    let capturedBulkBytes = 0;
    let createdPagesProject: Record<string, unknown> | null = null;
    let pagesProjectName = "";
    let pagesInstallId = "";
    let pagesWorkerName = "";
    let revokedOnFinish = false;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";

      if (method === "POST" && url === "https://dash.cloudflare.com/oauth2/revoke") {
        revokedOnFinish = true;
        return new Response(null, { status: 200 });
      }
      if (url.includes("/accounts?page=1")) {
        return Response.json({ success: true, result: [{ id: ACCOUNT_ID, name: "Personal" }], result_info: { page: 1, total_pages: 1 } });
      }
      if (method === "GET" && url.endsWith("/workers/scripts/yoyi-demo01")) {
        return new Response(null, { status: 404 });
      }
      if (method === "POST" && url.endsWith("/workers/scripts/yoyi-demo01/assets-upload-session")) {
        return Response.json({
          success: true,
          result: {
            jwt: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 300, single_asset_uploads: false }),
            buckets: [allHashes.slice(0, 5), allHashes.slice(5)],
          },
        });
      }
      if (method === "POST" && url.includes("/workers/assets/upload?base64=true")) {
        capturedBulkContentType = new Headers(init?.headers).get("Content-Type") ?? "";
        const bodyBytes = init?.body instanceof Uint8Array ? init.body.byteLength : 0;
        capturedBulkBytes += bodyBytes;
        return Response.json({ success: true, result: { jwt: "completion-jwt-token" } });
      }
      if (method === "GET" && url.endsWith("/workers/scripts/yoyi-demo01/settings")) {
        return new Response(JSON.stringify({ success: false, errors: [{ code: 10007 }] }), { status: 404 });
      }
      if (method === "PUT" && url.endsWith("/workers/scripts/yoyi-demo01")) {
        expect(new Headers(init?.headers).get("If-None-Match")).toBe("*");
        const form = init?.body as FormData;
        captured.meta = JSON.parse(String(form.get("metadata")));
        return Response.json({ success: true, result: { id: "yoyi-demo01" } });
      }
      if (method === "GET" && url.endsWith("/workers/subdomain")) {
        return Response.json({ success: true, result: { subdomain: "demoacct" } });
      }
      if (method === "POST" && url.endsWith("/workers/scripts/yoyi-demo01/subdomain")) {
        return Response.json({ success: true, result: { enabled: true, previews_enabled: false } });
      }
      if (method === "GET" && url.includes("/pages/projects/") && !url.includes("/deployments")) {
        if (!createdPagesProject) {
          return new Response(JSON.stringify({ success: false, errors: [{ code: 8000007 }] }), { status: 404 });
        }
        return Response.json({ success: true, result: createdPagesProject });
      }
      if (method === "POST" && url.endsWith("/pages/projects")) {
        const body = JSON.parse(String(init?.body));
        pagesProjectName = body.name;
        pagesInstallId = body.deployment_configs.production.env_vars.YOYI_INSTALL_ID.value;
        pagesWorkerName = body.deployment_configs.production.services.YOYI.service;
        createdPagesProject = {
          name: pagesProjectName,
          subdomain: `${pagesProjectName}.pages.dev`,
          production_branch: "main",
          deployment_configs: body.deployment_configs,
        };
        return Response.json({ success: true, result: createdPagesProject });
      }
      if (method === "GET" && url.includes("/pages/projects/") && url.includes("/deployments?")) {
        return Response.json({ success: true, result: [] });
      }
      if (method === "POST" && url.includes("/pages/projects/") && url.endsWith("/deployments")) {
        return Response.json({
          success: true,
          result: {
            project_name: pagesProjectName,
            environment: "production",
            uses_functions: true,
            deployment_trigger: { metadata: { commit_message: `YOYI bridge ${pagesInstallId}` } },
          },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    };

    // 1. Start deployment
    const startRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/start`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          "X-CSRF-Token": csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          accountId: ACCOUNT_ID,
          scriptName: "yoyi-demo01",
          apiSecret: "YoyiStrong2026Pass",
          settings: { displayUnits: "mmol", privacyMode: "private", customTitle: "YOYI" },
        }),
      }),
      env,
      mockFetch,
    );
    expect(startRes.status).toBe(200);
    let step = (await startRes.json()) as { jobToken: string; hasMore: boolean; totalBatches: number };
    expect(step.totalBatches).toBe(2);

    // 2. Reject any browser-uploaded bytes on /api/deploy/assets
    const badAssetRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/assets`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          "X-CSRF-Token": csrf,
          "X-YOYI-Asset-Transfer": "server",
          "X-Deploy-Job-Token": step.jobToken,
        },
        body: "should-be-rejected",
      }),
      env,
      mockFetch,
    );
    expect(badAssetRes.status).toBe(400);

    // 3. Edge-to-edge server transfer (empty request body)
    while (step.hasMore) {
      const assetRes = await handleInstallerRequest(
        new Request(`${ORIGIN}/api/deploy/assets`, {
          method: "POST",
          headers: {
            Origin: ORIGIN,
            Cookie: cookie,
            "X-CSRF-Token": csrf,
            "X-YOYI-Asset-Transfer": "server",
            "X-Deploy-Job-Token": step.jobToken,
          },
        }),
        env,
        mockFetch,
      );
      expect(assetRes.status).toBe(200);
      step = (await assetRes.json()) as { jobToken: string; hasMore: boolean; totalBatches: number };
    }
    expect(capturedBulkContentType).toContain("multipart/form-data; boundary=yoyi-");
    expect(capturedBulkBytes).toBeGreaterThan(10_000);

    // 4. Finish deployment
    const finishRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/finish`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          "X-CSRF-Token": csrf,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jobToken: step.jobToken }),
      }),
      env,
      mockFetch,
    );
    expect(finishRes.status).toBe(200);
    expect(revokedOnFinish).toBe(true);
    const finishSetCookies = finishRes.headers.getSetCookie?.() ?? [finishRes.headers.get("Set-Cookie") ?? ""];
    expect(finishSetCookies.some((c) => c.includes(`${AUTH_SESSION_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
    const done = (await finishRes.json()) as { pagesUrl: string; workerUrl: string; version: string; tokenRevoked: boolean };
    expect(done.tokenRevoked).toBe(true);
    expect(done.pagesUrl).toBe(`https://${pagesProjectName}.pages.dev`);
    expect(done.workerUrl).toBe("https://yoyi-demo01.demoacct.workers.dev");
    expect(pagesWorkerName).toBe("yoyi-demo01");

    // Verify YOYI bindings and privacy default
    const bindings = (captured.meta?.bindings as Array<Record<string, unknown>>) ?? [];
    expect(bindings.find((b) => b.name === "API_SECRET")?.text).toBe("YoyiStrong2026Pass");
    expect(bindings.find((b) => b.name === "AUTH_DEFAULT_ROLES")?.text).toBe("denied");
    expect(bindings.find((b) => b.name === "DISPLAY_UNITS")?.text).toBe("mmol");
    expect(bindings.find((b) => b.name === "CUSTOM_TITLE")?.text).toBe("YOYI");
    expect(bindings.find((b) => b.name === "STORE")?.class_name).toBe("LightscoutStore");
  });

  it("discovers and upgrades an existing YOYI instance while preserving Durable Object storage", async () => {
    const env = makeEnv();
    const csrf = "csrf-token-with-more-than-32-characters-value";
    const cookie = await makeAuthCookie(csrf);
    const manifestJson = JSON.parse(await readFile(path.join(PUBLIC_ROOT, "releases/current/manifest.json"), "utf8"));
    const installId = "yoyi-install-AbCdEfGhIjKlMnOpQrStUvWx";

    const existingSettings = {
      annotations: {
        "workers/tag": installId,
        "workers/message": JSON.stringify({ yoyiRelease: "yoyi-0.0.1-old", version: "0.0.1", workerSha256: "0".repeat(64) }),
      },
      bindings: [
        { name: "ASSETS", type: "assets" },
        { name: "STORE", type: "durable_object_namespace", class_name: "LightscoutStore", namespace_id: "ns-123" },
        { name: "API_SECRET", type: "plain_text", text: "ExistingSecret123" },
      ],
      assets: { config: { html_handling: "auto-trailing-slash" } },
    };

    const upgraded: { meta: Record<string, unknown> | null } = { meta: null };
    let upgradeTokenRevoked = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "https://dash.cloudflare.com/oauth2/revoke") {
        upgradeTokenRevoked = true;
        return new Response(null, { status: 200 });
      }
      if (url.includes("/accounts?page=1")) {
        return Response.json({ success: true, result: [{ id: ACCOUNT_ID, name: "Personal" }], result_info: { page: 1, total_pages: 1 } });
      }
      if (method === "GET" && url.includes("/pages/projects?page=1")) {
        return Response.json({
          success: true,
          result: [
            {
              name: "yoyi-ab12cd34",
              subdomain: "yoyi-ab12cd34.pages.dev",
              production_branch: "main",
              deployment_configs: {
                production: {
                  env_vars: { YOYI_INSTALL_ID: { type: "plain_text", value: installId } },
                  services: { YOYI: { service: "yoyi-w1", environment: "production" } },
                },
              },
            },
          ],
          result_info: { page: 1, total_pages: 1 },
        });
      }
      if (method === "GET" && url.endsWith("/pages/projects/yoyi-ab12cd34")) {
        return Response.json({
          success: true,
          result: {
            name: "yoyi-ab12cd34",
            subdomain: "yoyi-ab12cd34.pages.dev",
            production_branch: "main",
            deployment_configs: {
              production: {
                env_vars: { YOYI_INSTALL_ID: { type: "plain_text", value: installId } },
                services: { YOYI: { service: "yoyi-w1", environment: "production" } },
              },
            },
          },
        });
      }
      if (method === "GET" && url.endsWith("/workers/scripts")) {
        return Response.json({ success: true, result: [{ id: "yoyi-w1", migration_tag: "v1", etag: "etag-old" }] });
      }
      if (method === "GET" && url.endsWith("/workers/scripts/yoyi-w1/settings")) {
        return Response.json({ success: true, result: existingSettings });
      }
      if (method === "POST" && url.endsWith("/workers/scripts/yoyi-w1/assets-upload-session")) {
        return Response.json({
          success: true,
          result: { jwt: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 300 }), buckets: [] },
        });
      }
      if (method === "PUT" && url.endsWith("/workers/scripts/yoyi-w1")) {
        expect(new Headers(init?.headers).get("If-None-Match")).toBeNull();
        const form = init?.body as FormData;
        upgraded.meta = JSON.parse(String(form.get("metadata")));
        return Response.json({ success: true, result: { id: "yoyi-w1" } });
      }
      if (method === "GET" && url.endsWith("/workers/subdomain")) {
        return Response.json({ success: true, result: { subdomain: "demoacct" } });
      }
      throw new Error(`Unexpected upgrade fetch: ${method} ${url}`);
    };

    const listRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/upgrade/instances?accountId=${ACCOUNT_ID}`, {
        method: "GET",
        headers: { Cookie: cookie },
      }),
      env,
      mockFetch,
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { instances: Array<{ projectName: string; revision: string; upToDate: boolean; eligible: boolean }> };
    expect(listed.instances).toHaveLength(1);
    expect(listed.instances[0]!.eligible).toBe(true);
    expect(listed.instances[0]!.upToDate).toBe(false);

    const startRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/upgrade/start`, {
        method: "POST",
        headers: { Origin: ORIGIN, Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: ACCOUNT_ID,
          projectName: "yoyi-ab12cd34",
          revision: listed.instances[0]!.revision,
          confirmUpgrade: true,
        }),
      }),
      env,
      mockFetch,
    );
    expect(startRes.status).toBe(200);
    const step = (await startRes.json()) as { jobToken: string; hasMore: boolean };
    expect(step.hasMore).toBe(false);

    const finishRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/finish`, {
        method: "POST",
        headers: { Origin: ORIGIN, Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ jobToken: step.jobToken }),
      }),
      env,
      mockFetch,
    );
    expect(finishRes.status).toBe(200);
    expect(upgradeTokenRevoked).toBe(true);
    const done = (await finishRes.json()) as { upgraded: boolean; pagesUrl: string; tokenRevoked: boolean };
    expect(done.tokenRevoked).toBe(true);
    expect(done.upgraded).toBe(true);
    expect(done.pagesUrl).toBe("https://yoyi-ab12cd34.pages.dev");
    expect((upgraded.meta?.keep_bindings as string[]) ?? []).toContain("durable_object_namespace");
    expect((upgraded.meta?.migrations as { steps: unknown[] })?.steps).toEqual([]);
    expect((upgraded.meta?.annotations as Record<string, string>)?.["workers/message"]).toBe(releaseAnnotation(manifestJson));
  });

  it("supports workers-scripts.admin and legacy workers-scripts.write while rejecting insufficient or extra scopes", async () => {
    expect(normalizeOAuthScopes(["page.write", "workers-scripts.admin", "user-details.read"])).toEqual([
      "user-details.read",
      "workers-scripts.admin",
      "page.write",
    ]);
    expect(normalizeOAuthScopes(["user-details.read", "workers-scripts.write", "page.write"])).toEqual([
      "user-details.read",
      "workers-scripts.write",
      "page.write",
    ]);
    // workers-scripts.edit cannot create new Workers per Cloudflare docs
    expect(() => normalizeOAuthScopes(["user-details.read", "workers-scripts.edit", "page.write"])).toThrow();
    expect(() =>
      normalizeOAuthScopes(["user-details.read", "workers-scripts.admin", "workers-scripts.write", "page.write"]),
    ).toThrow();

    const cfg = {
      clientId: "cid-test",
      clientSecret: "csec-test",
      redirectUri: `${ORIGIN}/oauth/callback`,
      scopes: ["user-details.read", "workers-scripts.admin", "page.write"],
    };
    const authUrl = new URL(createAuthorizationUrl(cfg, "state-123", "challenge-123"));
    expect(authUrl.searchParams.get("scope")).toBe("user-details.read workers-scripts.admin page.write");

    const tokenRes = await exchangeAuthorizationCode(cfg, "code-123", "verifier-123", async () =>
      Response.json({
        access_token: "tok-123",
        expires_in: 900,
        token_type: "bearer",
        scope: "user-details.read workers-scripts.admin page.write",
      }),
    );
    expect(tokenRes.accessToken).toBe("tok-123");

    // Defaults to public read-only matching Nightscout ecosystem convention
    const parsedDefault = parseDeployInput({ accountId: ACCOUNT_ID, apiSecret: "YoyiStrong2026Pass" });
    expect(parsedDefault.settings.privacyMode).toBe("public");

    // Distinguishes 403 missing permissions from 401 expired authorization
    const err403 = new CloudflareApiError(403, 10000);
    expect(err403.code).toBe("CLOUDFLARE_PERMISSION_DENIED");
    expect(err403.status).toBe(403);
    const err401 = new CloudflareApiError(401, 10000);
    expect(err401.code).toBe("CLOUDFLARE_AUTH_EXPIRED");
    expect(err401.status).toBe(401);

    // Exposes read-only CORS releaseVersion on /healthz for in-app update checks
    const healthRes = await handleInstallerRequest(new Request(`${ORIGIN}/healthz`), makeEnv());
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const healthJson = (await healthRes.json()) as { ok: boolean; releaseVersion: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.releaseVersion).toMatch(/^\d{8}$/);
  });

  it("blocks cross-origin requests, invalid CSRF tokens, and existing Worker overwrites", async () => {
    const env = makeEnv();
    const csrf = "csrf-token-with-more-than-32-characters-value";
    const cookie = await makeAuthCookie(csrf);

    // Cross-origin rejected
    const badOrigin = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/start`, {
        method: "POST",
        headers: { Origin: "https://evil.example", Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: ACCOUNT_ID, apiSecret: "YoyiStrong2026Pass" }),
      }),
      env,
    );
    expect(badOrigin.status).toBe(403);

    // Wrong CSRF rejected
    const badCsrf = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/start`, {
        method: "POST",
        headers: { Origin: ORIGIN, Cookie: cookie, "X-CSRF-Token": "wrong-csrf", "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: ACCOUNT_ID, apiSecret: "YoyiStrong2026Pass" }),
      }),
      env,
    );
    expect(badCsrf.status).toBe(403);

    // Existing Worker returns 409 without overwriting
    const conflictFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/accounts?page=1")) {
        return Response.json({ success: true, result: [{ id: ACCOUNT_ID, name: "Personal" }], result_info: { page: 1, total_pages: 1 } });
      }
      if (url.endsWith("/workers/scripts/existing-worker")) {
        return new Response("ok", { status: 200 });
      }
      throw new Error(`Unexpected: ${url}`);
    };
    const conflictRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/deploy/start`, {
        method: "POST",
        headers: { Origin: ORIGIN, Cookie: cookie, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: ACCOUNT_ID, scriptName: "existing-worker", apiSecret: "YoyiStrong2026Pass" }),
      }),
      env,
      conflictFetch,
    );
    expect(conflictRes.status).toBe(409);
  });

  it("enforces defense-in-depth security controls (scope bloat, account authorization, Sec-Fetch-Site, 404 API, HSTS/XFO)", async () => {
    const env = makeEnv();
    const csrf = "csrf-token-with-more-than-32-characters-value";
    const cookie = await makeAuthCookie(csrf);

    // 1. OAuth scope bloat must be rejected and immediately revoked
    let revokedBloatToken = false;
    const cfg = {
      clientId: "cid-test",
      clientSecret: "csec-test",
      redirectUri: `${ORIGIN}/oauth/callback`,
      scopes: ["user-details.read", "workers-scripts.admin", "page.write"],
    };
    await expect(
      exchangeAuthorizationCode(cfg, "code-bloat", "verifier-bloat", async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/oauth2/revoke")) {
          revokedBloatToken = true;
          return new Response(null, { status: 200 });
        }
        return Response.json({
          access_token: "tok-bloat",
          expires_in: 900,
          token_type: "bearer",
          scope: "user-details.read workers-scripts.admin page.write zone.write",
        });
      }),
    ).rejects.toMatchObject({ code: "OAUTH_SCOPE_EXCESSIVE", status: 403 });
    expect(revokedBloatToken).toBe(true);

    // 2. GET /api/session and /api/upgrade/instances reject cross-site Sec-Fetch-Site probes
    const crossSiteSession = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/session`, {
        method: "GET",
        headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site" },
      }),
      env,
    );
    expect(crossSiteSession.status).toBe(403);
    expect(crossSiteSession.headers.get("X-Frame-Options")).toBe("DENY");
    expect(crossSiteSession.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");

    // 3. GET /api/upgrade/instances enforces session account authorization
    const otherAccountId = "fedcba9876543210fedcba9876543210";
    const unauthUpgradeRes = await handleInstallerRequest(
      new Request(`${ORIGIN}/api/upgrade/instances?accountId=${otherAccountId}`, {
        method: "GET",
        headers: { Cookie: cookie, "Sec-Fetch-Site": "same-origin" },
      }),
      env,
      async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/accounts?page=1")) {
          return Response.json({ success: true, result: [{ id: ACCOUNT_ID, name: "Personal" }], result_info: { page: 1, total_pages: 1 } });
        }
        throw new Error(`Should not query unauthorized account: ${url}`);
      },
    );
    expect(unauthUpgradeRes.status).toBe(403);
    const unauthBody = (await unauthUpgradeRes.json()) as { error: { code: string } };
    expect(unauthBody.error.code).toBe("ACCOUNT_NOT_AUTHORIZED");

    // 4. Unknown /api/* and /oauth/* routes explicitly return 404 JSON instead of asset fallthrough
    const unknownApi = await handleInstallerRequest(new Request(`${ORIGIN}/api/does-not-exist`), env);
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get("Content-Type")).toContain("application/json");
    const unknownOAuth = await handleInstallerRequest(new Request(`${ORIGIN}/oauth/does-not-exist`), env);
    expect(unknownOAuth.status).toBe(404);
  });
});
