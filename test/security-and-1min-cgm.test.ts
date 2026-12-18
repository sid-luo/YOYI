import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { formatEntriesCsv } from "../src/api/http-utils";
import { validateApiSecretStrength } from "../src/auth/auth-service";
import worker from "../src/index";
import type { LightscoutStore } from "../src/store/lightscout-store";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(ip?: string): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
    ...(ip ? { "cf-connecting-ip": ip } : {}),
  };
}

describe("Lightscout M12 security hardening, medical safety guards & 1-min CGM support", () => {
  it("ignores ?tenant= in production mode (ALLOW_TEST_TENANT unset) so callers cannot spawn arbitrary DOs", async () => {
    const requestedNames: string[] = [];
    const fakeEnv = {
      ...env,
      ALLOW_TEST_TENANT: undefined,
      STORE: {
        idFromName(name: string) {
          requestedNames.push(name);
          return env.STORE.idFromName("prod-isolation-check");
        },
        get: (id: DurableObjectId) => env.STORE.get(id),
      },
    } as unknown as typeof env;

    const r1 = await worker.fetch(new Request("https://lightscout.test/api/v1/status.json?tenant=evil-1"), fakeEnv);
    const r2 = await worker.fetch(
      new Request("https://lightscout.test/api/v1/status.json", { headers: { "x-lightscout-tenant": "evil-2" } }),
      fakeEnv,
    );
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(requestedNames).toEqual(["default", "default"]);
  });

  it("enforces strong API_SECRET rules, per-IP brute-force rate limiting, and header-based JWT exchange", async () => {
    // Password strength rules
    expect(validateApiSecretStrength("short1A", "strict").ok).toBe(false);
    expect(validateApiSecretStrength("123456789012", "strict").ok).toBe(false);
    expect(validateApiSecretStrength("123456789012", "runtime").ok).toBe(false);
    expect(validateApiSecretStrength("abcdefgh1234", "strict").ok).toBe(false);
    expect(validateApiSecretStrength("abcdefgh1234", "runtime").ok).toBe(false);
    expect(validateApiSecretStrength("Abcdefgh1234", "strict").ok).toBe(true);
    expect(validateApiSecretStrength("ls-preview-2f0ba74b29bfed45", "runtime").ok).toBe(true);

    const tenant = "sec-auth-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders("198.51.100.10");

    // Header-based JWT exchange (no secret in URL path!)
    const jwtRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/request?tenant=${tenant}`, {
      headers: { "api-secret": admin["api-secret"]! },
    });
    expect(jwtRes.status).toBe(200);
    const jwtBody = (await jwtRes.json()) as { token: string; sub: string };
    expect(jwtBody.sub).toBe("admin");
    expect(jwtBody.token.split(".")).toHaveLength(3);

    // Per-IP brute-force rate limiting: 15 wrong guesses -> 429 on 16th attempt
    const attackerIp = "203.0.113.77";
    for (let i = 0; i < 15; i++) {
      const bad = await SELF.fetch(`https://lightscout.test/api/v1/verifyauth?tenant=${tenant}`, {
        headers: { "api-secret": `wrong-guess-${i}`, "cf-connecting-ip": attackerIp },
      });
      expect(bad.status).toBe(401);
    }
    const blocked = await SELF.fetch(`https://lightscout.test/api/v1/verifyauth?tenant=${tenant}`, {
      headers: { "api-secret": "wrong-guess-16", "cf-connecting-ip": attackerIp },
    });
    expect(blocked.status).toBe(429);

    // Other clean IPs remain unaffected
    const cleanOk = await SELF.fetch(`https://lightscout.test/api/v1/verifyauth?tenant=${tenant}`, {
      headers: admin,
    });
    expect(cleanOk.status).toBe(200);
  });

  it("blocks status-only privilege escalation on /ws, revokes subject JWTs immediately, and disconnects live sockets on revoke/privacy", async () => {
    const tenant = "sec-ws-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // Seed sample entry & treatment
    await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 112, date: now - 60_000, direction: "Flat" }]),
    });
    await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ eventType: "Meal Bolus", carbs: 35, insulin: 3, mills: now - 30_000 }]),
    });

    // 1. Open anonymous WebSocket while public
    const anonWsRes = await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(anonWsRes.status).toBe(101);
    const anonWs = anonWsRes.webSocket!;
    anonWs.accept();
    let anonClosed = false;
    anonWs.addEventListener("close", () => { anonClosed = true; });

    // 2. Switch to private mode -> anonymous WS must be disconnected immediately, new anonymous /ws rejected with 401
    const privRes = await SELF.fetch(`https://lightscout.test/api/v2/system/privacy?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ mode: "private" }),
    });
    expect(privRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(anonClosed).toBe(true);

    const anonDeniedWs = await SELF.fetch(`https://lightscout.test/ws?tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    expect(anonDeniedWs.status).toBe(401);

    // 3. Create a `status-only` token -> MUST NOT be able to upgrade /ws or read entries!
    const statusSubj = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "monitor-bot", roles: ["status-only"] }),
    })).json() as { id: string; accessToken: string };

    const statusWs = await SELF.fetch(
      `https://lightscout.test/ws?tenant=${tenant}&token=${encodeURIComponent(statusSubj.accessToken)}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(statusWs.status).toBe(401);

    // 4. Create a `readable` family token -> exchange JWT -> connect /ws -> revoke token -> JWT & WS die immediately!
    const famSubj = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "family-a", roles: ["readable"] }),
    })).json() as { id: string; accessToken: string };

    const famJwt = await (await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${encodeURIComponent(famSubj.accessToken)}?tenant=${tenant}`,
    )).json() as { token: string };

    // Before revoke: JWT works & WS connects
    expect(
      (await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?tenant=${tenant}`, {
        headers: { Authorization: `Bearer ${famJwt.token}` },
      })).status,
    ).toBe(200);

    const famWsRes = await SELF.fetch(
      `https://lightscout.test/ws?tenant=${tenant}&token=${encodeURIComponent(famJwt.token)}`,
      { headers: { Upgrade: "websocket" } },
    );
    expect(famWsRes.status).toBe(101);
    const famWs = famWsRes.webSocket!;
    famWs.accept();
    let famClosed = false;
    famWs.addEventListener("close", () => { famClosed = true; });

    // Revoke subject -> JWT immediately rejected with 401 AND live WS immediately closed!
    const delRes = await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/subjects/${famSubj.id}?tenant=${tenant}`,
      { method: "DELETE", headers: admin },
    );
    expect(delRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 30));
    expect(famClosed).toBe(true);

    const afterRevokeJwt = await SELF.fetch(`https://lightscout.test/api/v1/entries/sgv.json?tenant=${tenant}`, {
      headers: { Authorization: `Bearer ${famJwt.token}` },
    });
    expect(afterRevokeJwt.status).toBe(401);

    // 5. Built-in roles cannot be overwritten even internally
    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const overrideErr = await runInDurableObject(stub, (instance) => {
      try {
        instance.auth.upsertRole("denied", ["*"]);
        return "unexpected-success";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    });
    expect(overrideErr).toContain("cannot be modified");
  });

  it("blocks anonymous regex/ReDoS, malformed URI 500s, SSRF URLs, and masks notification secrets", async () => {
    const tenant = "sec-hard-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // Anonymous regex query blocked (403)
    const anonRe = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&find[device][$re]=dex`);
    expect(anonRe.status).toBe(403);

    // Malformed percent-encoding returns 400 (not 500)
    const badUri = await SELF.fetch(`https://lightscout.test/api/v1/entries/%E0%A4%A?tenant=${tenant}`);
    expect(badUri.status).toBe(400);

    // Prototype property field name does not crash SQLite with 500
    const protoQuery = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}&find[toString]=1`);
    expect(protoQuery.status).toBe(200);

    // Authenticated ReDoS catastrophic backtracking pattern is neutralized safely
    const redos = await SELF.fetch(
      `https://lightscout.test/api/v1/entries.json?tenant=${tenant}&find[device][$re]=${encodeURIComponent("(a+)+$")}`,
      { headers: admin },
    );
    expect(redos.status).toBe(200);

    // SSRF protection on migration & notifications
    for (const badUrl of [
      "http://127.0.0.1:8080",
      "http://169.254.169.254/latest/meta-data",
      "http://192.168.1.10",
      "http://localhost:3000",
      "https://user:pass@example.com",
    ]) {
      const mRes = await SELF.fetch(`https://lightscout.test/api/v2/migration/probe?tenant=${tenant}`, {
        method: "POST",
        headers: admin,
        body: JSON.stringify({ sourceUrl: badUrl }),
      });
      expect(mRes.status).toBe(400);
    }

    const badWebhook = await SELF.fetch(`https://lightscout.test/api/v2/notifications/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        channels: [{ id: "bad1", name: "Local", type: "webhook", enabled: true, url: "http://127.0.0.1/hook" }],
      }),
    });
    expect(badWebhook.status).toBe(400);

    // Notification secret masking on GET + secret preservation on subsequent threshold save
    const saveCfg = await SELF.fetch(`https://lightscout.test/api/v2/notifications/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        channels: [
          { id: "tg1", name: "MyTG", type: "telegram", enabled: true, token: "123456:SECRET_BOT_TOKEN_XYZ", chatId: "999" },
          { id: "bk1", name: "MyBark", type: "bark", enabled: true, url: "https://api.day.app/MySuperSecretDeviceKey" },
        ],
      }),
    });
    expect(saveCfg.status).toBe(200);
    const sanitized = (await saveCfg.json()) as {
      channels: Array<{ id: string; token?: string; hasToken?: boolean; url?: string }>;
    };
    const tg = sanitized.channels.find((c) => c.id === "tg1")!;
    const bk = sanitized.channels.find((c) => c.id === "bk1")!;
    expect(tg.token).toBeUndefined();
    expect(tg.hasToken).toBe(true);
    expect(bk.url).toContain("••••");
    expect(bk.url).not.toContain("MySuperSecretDeviceKey");

    // Re-saving sanitized channels preserves original stored secrets inside DO
    const resave = await SELF.fetch(`https://lightscout.test/api/v2/notifications/config?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ high: 190, channels: sanitized.channels }),
    });
    expect(resave.status).toBe(200);

    const stub = env.STORE.get(env.STORE.idFromName(tenant)) as DurableObjectStub<LightscoutStore>;
    const rawStored = await runInDurableObject(stub, (inst) =>
      inst.alerts.getConfig({
        API_SECRET: "", AUTH_DEFAULT_ROLES: "readable", DISPLAY_UNITS: "mmol", CUSTOM_TITLE: "Test",
        LANGUAGE: "zh", ENABLE: "", BG_HIGH: 260, BG_TARGET_TOP: 180, BG_TARGET_BOTTOM: 70, BG_LOW: 54, TIME_FORMAT: 24,
      }),
    );
    expect(rawStored.channels.find((c) => c.id === "tg1")?.token).toBe("123456:SECRET_BOT_TOKEN_XYZ");
    expect(rawStored.channels.find((c) => c.id === "bk1")?.url).toBe("https://api.day.app/MySuperSecretDeviceKey");

    // CSV formula injection neutralization
    const csv = formatEntriesCsv([
      { _id: "1", type: "sgv", sgv: 110, date: Date.now(), dateString: new Date().toISOString(), device: "=CMD|' /C calc'!A0" },
    ]);
    expect(csv).toContain("'=CMD");
  });

  it("enforces SGV medical safety bounds, snooze caps, and full 1-min CGM delta & bucketed report accuracy", async () => {
    const tenant = "sec-1min-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();
    const now = Date.now();

    // 1. Reject SGV <= 0 and far-future timestamps (> 15 min ahead)
    const badZero = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 0, date: now }]),
    });
    expect(badZero.status).toBe(400);

    const badFuture = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{ type: "sgv", sgv: 120, date: now + 3600_000 }]),
    });
    expect(badFuture.status).toBe(400);

    // 2. Snooze cap: absurd 10-year silenceTime for urgent_low is clamped to <= 2 hours
    const ackRes = await SELF.fetch(`https://lightscout.test/api/v2/notifications/ack?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ group: "urgent_low", silenceTime: 10 * 365 * 86_400_000 }),
    });
    expect(ackRes.status).toBe(200);
    const ackBody = (await ackRes.json()) as { snoozedUntil: { urgent_low: number } };
    expect(ackBody.snoozedUntil.urgent_low - Date.now()).toBeLessThanOrEqual(2 * 3600_000 + 5_000);

    // 3. 1-min CGM: upload 6 hours (360 readings @ 1-min) rising +3 mg/dL per min over last 5 min (100 -> 115)
    const readings: Array<Record<string, unknown>> = [];
    for (let m = 359; m >= 0; m--) {
      const sgv = m <= 5 ? 115 - m * 3 : 100;
      readings.push({
        type: "sgv",
        sgv,
        date: now - m * 60_000,
        direction: m <= 5 ? "SingleUp" : "Flat",
        device: "sibionics-1min",
      });
    }
    const up = await SELF.fetch(`https://lightscout.test/api/v1/entries.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify(readings),
    });
    expect(up.status).toBe(200);

    // Delta should compare against ~5 min ago (+15 mg/dL, NOT 1-min +3 mg/dL!)
    const props = (await (await SELF.fetch(`https://lightscout.test/api/v2/properties/bgnow,delta?tenant=${tenant}`)).json()) as {
      bgnow: { last: number };
      delta: { mgdl: number; elapsedMins: number };
    };
    expect(props.bgnow.last).toBe(115);
    expect(props.delta.mgdl).toBeGreaterThanOrEqual(12);
    expect(props.delta.elapsedMins).toBeGreaterThanOrEqual(4);

    // /pebble bgdelta also reflects 5-min baseline
    const pebble = (await (await SELF.fetch(`https://lightscout.test/pebble?tenant=${tenant}&units=mgdl`)).json()) as {
      bgs: Array<{ bgdelta: number }>;
    };
    expect(pebble.bgs[0]!.bgdelta).toBeGreaterThanOrEqual(12);

    // 24h report with only 6 hours of 1-min CGM worn MUST show ~25% activePct (NOT fake 100%!)
    const rep = (await (await SELF.fetch(`https://lightscout.test/api/v2/reports/summary?tenant=${tenant}&days=1`)).json()) as {
      readingCount: number;
      activePct: number;
    };
    expect(rep.readingCount).toBeGreaterThanOrEqual(70);
    expect(rep.readingCount).toBeLessThanOrEqual(75);
    expect(rep.activePct).toBeGreaterThanOrEqual(24);
    expect(rep.activePct).toBeLessThanOrEqual(27);

    // 4. Frontend HTML ships with unlocked-only nav hidden by default
    const html = await (await SELF.fetch("https://lightscout.test/index.html")).text();
    expect(html).toContain('id="lsTabs" class="tabs hidden"');
    expect(html).toContain('id="lsTopbarInner" class="topbar-inner tabs-hidden"');
  });
});
