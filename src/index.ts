import { corsHeaders, jsonResponse } from "./api/http-utils";
import { LightscoutStore } from "./store/lightscout-store";
import type { Env } from "./types";

export { LightscoutStore };

function resolveTenant(request: Request, url: URL, env: Env): string {
  // Production deployments ALWAYS route to the single "default" Durable Object.
  // Isolated test tenants are ONLY honored when explicitly enabled in the Vitest test runner,
  // preventing unauthenticated callers from spawning arbitrary SQLite DOs via `?tenant=...`.
  if (env.ALLOW_TEST_TENANT === "1") {
    const fromQuery = url.searchParams.get("tenant")?.trim();
    if (fromQuery && /^[a-z0-9._-]{1,64}$/i.test(fromQuery)) return fromQuery.toLowerCase();
    const fromHeader = request.headers.get("x-lightscout-tenant")?.trim();
    if (fromHeader && /^[a-z0-9._-]{1,64}$/i.test(fromHeader)) return fromHeader.toLowerCase();
  }
  return "default";
}

function shouldForwardToStore(pathname: string): boolean {
  return (
    pathname === "/pebble" ||
    pathname === "/pebble/" ||
    pathname.startsWith("/api/") ||
    pathname === "/socket.io" ||
    pathname.startsWith("/socket.io/") ||
    pathname === "/ws"
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      return jsonResponse({
        status: "ok",
        engine: "yoyi",
        version: "20261217",
        storage: "cloudflare-durable-object-sqlite",
      });
    }

    if (request.method === "OPTIONS" && shouldForwardToStore(url.pathname)) {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (shouldForwardToStore(url.pathname)) {
      const tenant = resolveTenant(request, url, env);
      const id = env.STORE.idFromName(tenant);
      const stub = env.STORE.get(id);
      // Single DO RPC/fetch handles auth + SQLite read/write + response serialization!
      return await stub.fetch(request);
    }

    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return jsonResponse({ status: 404, message: "Not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
