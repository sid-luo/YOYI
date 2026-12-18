import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

describe("Lightscout M2 API v3 full AAPS sync protocol", () => {
  it("runs complete AAPS sync workflow: subject -> JWT -> status -> create -> dedup -> patch -> put -> soft-delete -> history tombstone -> 304", async () => {
    const tenant = "aaps-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // 1. Admin creates an AAPS subject token via API v2
    const subjRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "MyAAPS", roles: ["admin"], notes: "AAPS phone" }),
    });
    expect(subjRes.status).toBe(201);
    const { accessToken } = await subjRes.json() as { accessToken: string };
    expect(accessToken).toContain("myaaps-");

    // 2. AAPS exchanges accessToken for HS256 JWT
    const jwtRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/request/${accessToken}?tenant=${tenant}`);
    expect(jwtRes.status).toBe(200);
    const { token: jwt } = await jwtRes.json() as { token: string };
    const auth = { Authorization: `Bearer ${jwt}`, "content-type": "application/json" };

    // 3. Version & status
    const verRes = await SELF.fetch(`https://lightscout.test/api/v3/version?tenant=${tenant}`);
    expect(verRes.status).toBe(200);
    expect(await verRes.json()).toMatchObject({ status: 200, result: { apiVersion: "3.0.5" } });

    const stRes = await SELF.fetch(`https://lightscout.test/api/v3/status?tenant=${tenant}`, { headers: auth });
    expect(stRes.status).toBe(200);
    const stBody = await stRes.json() as { result: { apiPermissions: Record<string, string> } };
    expect(stBody.result.apiPermissions.entries).toBe("crud");
    expect(stBody.result.apiPermissions.treatments).toBe("crud");

    // 4. Create a treatment -> 201
    const t0 = Date.UTC(2026, 11, 11, 10, 0, 0);
    const trPayload = {
      eventType: "Meal Bolus",
      created_at: new Date(t0).toISOString(),
      insulin: 4.5,
      carbs: 45,
      enteredBy: "AAPS",
      notes: "lunch",
    };
    const cRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify(trPayload),
    });
    expect(cRes.status).toBe(201);
    const created = await cRes.json() as { status: number; identifier: string; lastModified: number };
    expect(created.identifier).toBeTruthy();
    expect(cRes.headers.get("location")).toBe(`/api/v3/treatments/${created.identifier}`);

    // 5. Identical replay -> 200 with isDeduplication: true AND 0 SQLite writes!
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const dedupWrites = await runInDurableObject(stub, async (_inst, state) => {
      const sql = state.storage.sql;
      const orig = sql.exec.bind(sql);
      let writes = 0;
      sql.exec = ((s: string, ...b: SqlStorageValue[]) => {
        const cur = orig(s, ...b);
        writes += cur.rowsWritten;
        return cur;
      }) as typeof sql.exec;
      try {
        const dupRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
          method: "POST",
          headers: auth,
          body: JSON.stringify(trPayload),
        });
        expect(dupRes.status).toBe(200);
        const dupBody = await dupRes.json() as { isDeduplication: boolean; deduplicatedIdentifier: string };
        expect(dupBody.isDeduplication).toBe(true);
        expect(dupBody.deduplicatedIdentifier).toBe(created.identifier);
      } finally {
        sql.exec = orig;
      }
      return writes;
    });
    expect(dedupWrites).toBe(0);

    // 6. PATCH partial update & GET with If-Modified-Since -> 304
    const patchRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      method: "PATCH",
      headers: auth,
      body: JSON.stringify({ notes: "lunch updated" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json() as { lastModified: number };
    expect(patched.lastModified).toBeGreaterThan(created.lastModified);

    const getRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      headers: auth,
    });
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json() as { result: { notes: string; insulin: number } };
    expect(getBody.result.notes).toBe("lunch updated");
    expect(getBody.result.insulin).toBe(4.5);

    const lmHeader = getRes.headers.get("last-modified")!;
    expect(lmHeader).toBeTruthy();
    const notMod = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      headers: { ...auth, "If-Modified-Since": lmHeader },
    });
    expect(notMod.status).toBe(304);

    // 7. PUT replace
    const putRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      method: "PUT",
      headers: auth,
      body: JSON.stringify({ ...trPayload, insulin: 5.0, notes: "replaced" }),
    });
    expect(putRes.status).toBe(200);

    // 8. Soft DELETE -> normal GET returns 404, but history/:since returns tombstone with isValid: false!
    const delRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      method: "DELETE",
      headers: auth,
    });
    expect(delRes.status).toBe(200);

    const gone = await SELF.fetch(`https://lightscout.test/api/v3/treatments/${created.identifier}?tenant=${tenant}`, {
      headers: auth,
    });
    expect(gone.status).toBe(404);

    const histRes = await SELF.fetch(
      `https://lightscout.test/api/v3/treatments/history/${created.lastModified}?tenant=${tenant}`,
      { headers: auth },
    );
    expect(histRes.status).toBe(200);
    const histBody = await histRes.json() as { result: Array<{ identifier: string; isValid: boolean; notes: string }> };
    expect(histBody.result).toHaveLength(1);
    expect(histBody.result[0]).toMatchObject({
      identifier: created.identifier,
      isValid: false,
      notes: "replaced",
    });

    // 9. lastModified endpoint reports treatments timestamp
    const lmRes = await SELF.fetch(`https://lightscout.test/api/v3/lastModified?tenant=${tenant}`, { headers: auth });
    expect(lmRes.status).toBe(200);
    const lmBody = await lmRes.json() as { result: { collections: Record<string, number | null> } };
    expect(lmBody.result.collections.treatments).toBeGreaterThan(created.lastModified);
  });

  it("supports API v3 filtering ($gte/$lte/$in/$re), sort, fields projection, and RBAC 403 enforcement", async () => {
    const tenant = "v3q-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const base = Date.UTC(2026, 11, 11, 6, 0, 0);

    // Seed 5 entries in batch
    const batchRes = await SELF.fetch(`https://lightscout.test/api/v3/entries?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([
        { type: "sgv", sgv: 85, date: base, direction: "Flat" },
        { type: "sgv", sgv: 110, date: base + 300_000, direction: "FortyFiveUp" },
        { type: "sgv", sgv: 145, date: base + 600_000, direction: "SingleUp" },
        { type: "sgv", sgv: 190, date: base + 900_000, direction: "Flat" },
        { type: "mbg", mbg: 150, date: base + 1_200_000 },
      ]),
    });
    expect(batchRes.status).toBe(201);

    // Filter sgv$gte=100 & sgv$lte=160 & fields=sgv,direction
    const qRes = await SELF.fetch(
      `https://lightscout.test/api/v3/entries?tenant=${tenant}&type$eq=sgv&sgv$gte=100&sgv$lte=160&sort$desc=date&fields=sgv,direction`,
    );
    expect(qRes.status).toBe(200);
    const qBody = await qRes.json() as { result: Array<Record<string, unknown>> };
    expect(qBody.result).toHaveLength(2);
    expect(qBody.result[0]!.sgv).toBe(145);
    expect(qBody.result[1]!.sgv).toBe(110);
    expect(qBody.result[0]!.date).toBeUndefined(); // projected out!

    // Read-only subject gets 403 on POST
    const roRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "Viewer", roles: ["readable"] }),
    });
    const { accessToken: roToken } = await roRes.json() as { accessToken: string };
    const { token: roJwt } = await (await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${roToken}?tenant=${tenant}`,
    )).json() as { token: string };

    const denied = await SELF.fetch(`https://lightscout.test/api/v3/entries?tenant=${tenant}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${roJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "sgv", sgv: 120, date: base + 1_500_000 }),
    });
    expect(denied.status).toBe(403);
  });

  it("satisfies AAPS 4.0.1 nssdk wire contracts: empty Bearer -> 401, debug/check/:perm, weak ETag W/\"<ms>\", non-null lastModified & foods", async () => {
    const tenant = "aaps401-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // BUG 1: Empty `Authorization: Bearer` MUST return 401 so AAPS triggers JWT exchange
    const emptyBearer1 = await SELF.fetch(`https://lightscout.test/api/v3/status?tenant=${tenant}`, {
      headers: { Authorization: "Bearer" },
    });
    expect(emptyBearer1.status).toBe(401);
    const emptyBearer2 = await SELF.fetch(`https://lightscout.test/api/v3/status?tenant=${tenant}`, {
      headers: { Authorization: "Bearer   " },
    });
    expect(emptyBearer2.status).toBe(401);

    // Exchange admin token for JWT (just like AAPS NsAuth.kt)
    const { accessToken } = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "AAPS401", roles: ["admin"] }),
    })).json() as { accessToken: string };
    const { token: jwt } = await (await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${accessToken}?tenant=${tenant}`,
    )).json() as { token: string };
    const jwtHeaders = { Authorization: `Bearer ${jwt}`, "content-type": "application/json" };

    // BUG 2: GET /api/v2/authorization/debug/check/:permission -> 200 when granted, 401 when denied
    const checkDenied = await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/debug/check/api:settings:create?tenant=${tenant}`,
    );
    expect(checkDenied.status).toBe(401);
    const checkAllowed = await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/debug/check/api:settings:create?tenant=${tenant}`,
      { headers: jwtHeaders },
    );
    expect(checkAllowed.status).toBe(200);
    expect(await checkAllowed.json()).toMatchObject({ status: 200, granted: true });

    // BUG 4: /api/v3/lastModified returns non-null 0 for empty collections + plural `foods`
    const lmEmptyRes = await SELF.fetch(`https://lightscout.test/api/v3/lastModified?tenant=${tenant}`, {
      headers: jwtHeaders,
    });
    expect(lmEmptyRes.status).toBe(200);
    expect(lmEmptyRes.headers.get("etag")).toBe('W/"0"');
    const lmEmpty = await lmEmptyRes.json() as { result: { collections: Record<string, unknown> } };
    expect(lmEmpty.result.collections.entries).toBe(0);
    expect(lmEmpty.result.collections.treatments).toBe(0);
    expect(lmEmpty.result.collections.devicestatus).toBe(0);
    expect(lmEmpty.result.collections.profile).toBe(0);
    expect(lmEmpty.result.collections.foods).toBe(0);
    expect(lmEmpty.result.collections.settings).toBe(0);

    // BUG 3: /api/v3/:col/history/:since returns weak ETag W/"<millis>" parseable via substring(3, len - 1)
    const now = Date.now();
    const createRes = await SELF.fetch(`https://lightscout.test/api/v3/devicestatus?tenant=${tenant}`, {
      method: "POST",
      headers: jwtHeaders,
      body: JSON.stringify({
        device: "openaps://Google Pixel 7",
        created_at: new Date(now).toISOString(),
        pump: { reservoir: 50, battery: { percent: 50 } },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json() as { lastModified: number };

    const histRes = await SELF.fetch(`https://lightscout.test/api/v3/devicestatus/history/0?limit=100&tenant=${tenant}`, {
      headers: jwtHeaders,
    });
    expect(histRes.status).toBe(200);
    const etag = histRes.headers.get("etag") ?? "";
    expect(etag).toMatch(/^W\/"\d+"$/);
    // Exact Kotlin NsHttpResponse.eTagAsLong() formula: substring(3, len - 1)
    const parsedMillis = Number(etag.slice(3, etag.length - 1));
    expect(parsedMillis).toBe(created.lastModified);

    // Plural `/api/v3/foods` alias also works cleanly
    const foodsRes = await SELF.fetch(`https://lightscout.test/api/v3/foods?limit=10&tenant=${tenant}`, {
      headers: jwtHeaders,
    });
    expect(foodsRes.status).toBe(200);
    expect(foodsRes.headers.get("etag")).toBe('W/"0"');
  });
});
