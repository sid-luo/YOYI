import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { sha1Hex } from "../src/utils/helpers";

async function adminHeaders(): Promise<Record<string, string>> {
  return {
    "api-secret": await sha1Hex(env.API_SECRET ?? ""),
    "content-type": "application/json",
  };
}

function createMessageQueue(ws: WebSocket) {
  const queue: string[] = [];
  const waiters: Array<(msg: string) => void> = [];
  ws.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : "";
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else queue.push(text);
  });
  return {
    next(timeoutMs = 3000): Promise<string> {
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for WebSocket frame")), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
  };
}

/** Exact port of AAPS 4.0.2 `NsVersion.parse` (major * 10000 + minor * 100 + patch). */
function aapsParseNsVersion(version: string | null | undefined): number | null {
  if (!version) return null;
  const trimmed = version.trim();
  let leading = "";
  for (const ch of trimmed) {
    if ((ch >= "0" && ch <= "9") || ch === ".") leading += ch;
    else break;
  }
  const parts = leading.split(".").slice(0, 3);
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    nums.push(Number(p));
  }
  if (nums.slice(1).some((n) => n > 99)) return null;
  while (nums.length < 3) nums.push(0);
  return nums[0]! * 10000 + nums[1]! * 100 + nums[2]!;
}

const AAPS_CLIENT_ROLE = "aaps-client";
const AAPS_CLIENT_PERMISSIONS = [
  "*:*:read",
  "api:settings:admin",
  "api:settings:create",
  "api:settings:update",
  "notifications:*:ack",
];

describe("AndroidAPS 4.0.2 + Nightscout 15.0.9 Full Compatibility & Master-Client Control", () => {
  it("passes AAPS 4.0.2 NsVersion check (>= 15.0.9) and completes ClientTokens role/subject provisioning + RBAC isolation", async () => {
    const tenant = "aaps402-tok-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // 1. Version check matches AAPS 4.0.2 Config.SUPPORTED_NS_VERSION (150009)
    const v3StatusRes = await SELF.fetch(`https://lightscout.test/api/v3/status?tenant=${tenant}`, { headers: admin });
    expect(v3StatusRes.status).toBe(200);
    const v3Status = await v3StatusRes.json() as { result: { version: string; apiPermissions: Record<string, string> } };
    expect(aapsParseNsVersion(v3Status.result.version)).toBeGreaterThanOrEqual(150009);

    const v1Status = await (await SELF.fetch(`https://lightscout.test/api/v1/status.json?tenant=${tenant}`)).json() as { version: string };
    expect(aapsParseNsVersion(v1Status.version)).toBeGreaterThanOrEqual(150009);

    // 2. Built-in roles are listed WITHOUT `_id` and strictly protected from overwrite/delete
    const initialRoles = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      headers: admin,
    })).json() as Array<{ _id?: string; name: string; permissions: string[] }>;
    expect(initialRoles.find((r) => r.name === "admin")?._id).toBeUndefined();
    expect(initialRoles.find((r) => r.name === "readable")?._id).toBeUndefined();
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ name: "admin", permissions: ["api:entries:read"] }),
    })).status).toBe(403);
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles/admin?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(403);

    // 3. AAPS ClientTokens.ensureRole: POST /api/v2/authorization/roles creates `aaps-client` with `_id`
    const createRoleRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        name: AAPS_CLIENT_ROLE,
        permissions: ["*:*:read"],
        notes: "Made by AAPS for its client phones.",
      }),
    });
    expect(createRoleRes.status).toBe(201);
    const createdRole = await createRoleRes.json() as { _id: string; name: string; permissions: string[] };
    expect(createdRole._id).toBeTruthy();
    expect(createdRole.name).toBe(AAPS_CLIENT_ROLE);

    // AAPS ClientTokens.ensureRole repairs tampered permissions via PUT /api/v2/authorization/roles
    const updateRoleRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({
        _id: createdRole._id,
        name: AAPS_CLIENT_ROLE,
        permissions: AAPS_CLIENT_PERMISSIONS,
        notes: "Made by AAPS for its client phones. AAPS sets it back if it is changed.",
      }),
    });
    expect(updateRoleRes.status).toBe(200);
    const updatedRole = await updateRoleRes.json() as { _id: string; permissions: string[] };
    expect(updatedRole._id).toBe(createdRole._id);
    expect(updatedRole.permissions).toEqual(AAPS_CLIENT_PERMISSIONS);

    // 4. AAPS ClientTokens.makeToken: POST subject -> GET subjects -> immediately finds id & accessToken
    const createSubjRes = await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        name: "aaps-Caregiver",
        roles: [AAPS_CLIENT_ROLE],
        notes: "Made by AAPS for a client phone.",
      }),
    });
    expect(createSubjRes.status).toBe(201);
    const createdSubj = await createSubjRes.json() as { _id: string; name: string };
    expect(createdSubj._id).toBeTruthy();

    const subjectsList = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      headers: admin,
    })).json() as Array<{ _id: string; name: string; roles: string[]; accessToken?: string }>;
    const foundClient = subjectsList.find((s) => s._id === createdSubj._id);
    expect(foundClient).toBeTruthy();
    expect(foundClient!.roles).toEqual([AAPS_CLIENT_ROLE]);
    expect(foundClient!.accessToken).toBeTruthy();

    // 5. Client exchanges its own accessToken for JWT and passes AAPS 4.0.2 permission checks
    const jwtRes = await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${encodeURIComponent(foundClient!.accessToken!)}?tenant=${tenant}`,
    );
    expect(jwtRes.status).toBe(200);
    const { token: clientJwt } = await jwtRes.json() as { token: string };
    const clientAuth = { Authorization: `Bearer ${clientJwt}`, "content-type": "application/json" };

    // AAPS `getStatus().withSettingsRights()` verifies permissions
    const clientStatus = await (await SELF.fetch(`https://lightscout.test/api/v3/status?tenant=${tenant}`, {
      headers: clientAuth,
    })).json() as { result: { apiPermissions: Record<string, string> } };
    expect(clientStatus.result.apiPermissions.entries).toBe("r");
    expect(clientStatus.result.apiPermissions.treatments).toBe("r");
    expect(clientStatus.result.apiPermissions.settings).toBe("cru");

    expect((await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/debug/check/api:settings:create?tenant=${tenant}`,
      { headers: clientAuth },
    )).status).toBe(200);
    expect((await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/debug/check/api:settings:update?tenant=${tenant}`,
      { headers: clientAuth },
    )).status).toBe(200);

    // 6. Client writes signed Hello to `settings` (spoofing `subject: "admin"` must be overridden by server!)
    const helloId = "aaps_clientcontrol_hello_c1";
    const putHelloRes = await SELF.fetch(`https://lightscout.test/api/v3/settings/${helloId}?tenant=${tenant}`, {
      method: "PUT",
      headers: clientAuth,
      body: JSON.stringify({
        identifier: helloId,
        subject: "admin",
        signed: "{\"type\":\"Hello\"}",
        signature: "deadbeef",
      }),
    });
    expect(putHelloRes.status).toBe(201);

    // Master reads Hello doc and verifies authentic server-stamped `subject` + `srvCreated`
    const readHello = await (await SELF.fetch(`https://lightscout.test/api/v3/settings/${helloId}?tenant=${tenant}`, {
      headers: admin,
    })).json() as { result: { subject: string; srvCreated: number; signed: string } };
    expect(readHello.result.subject).toBe("aaps-Caregiver");
    expect(readHello.result.srvCreated).toBeGreaterThan(0);

    // PATCH preserves original `subject` & `srvCreated` and sets server-stamped `modifiedBy`
    const patchHelloRes = await SELF.fetch(`https://lightscout.test/api/v3/settings/${helloId}?tenant=${tenant}`, {
      method: "PATCH",
      headers: admin,
      body: JSON.stringify({ subject: "spoofed", srvCreated: 1, acked: true }),
    });
    expect(patchHelloRes.status).toBe(200);
    const patchedHello = await (await SELF.fetch(`https://lightscout.test/api/v3/settings/${helloId}?tenant=${tenant}`, {
      headers: admin,
    })).json() as { result: { subject: string; srvCreated: number; modifiedBy: string; acked: boolean } };
    expect(patchedHello.result.subject).toBe("aaps-Caregiver");
    expect(patchedHello.result.srvCreated).toBe(readHello.result.srvCreated);
    expect(patchedHello.result.modifiedBy).toBe("admin");
    expect(patchedHello.result.acked).toBe(true);

    // 7. Strict client RBAC isolation (mirrors AAPS CLIENT_CONTROL.md §2.11 live measurements)
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings?tenant=${tenant}`, { headers: clientAuth })).status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings/${helloId}?tenant=${tenant}`, {
      method: "DELETE",
      headers: clientAuth,
    })).status).toBe(403);
    expect((await SELF.fetch(`https://lightscout.test/api/v3/treatments/nonexistent?tenant=${tenant}`, {
      method: "DELETE",
      headers: clientAuth,
    })).status).toBe(403);
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      headers: clientAuth,
    })).status).toBe(403);

    // 8. Removing client revokes its subject immediately (JWT rejected with 401)
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects/${createdSubj._id}?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings?tenant=${tenant}`, { headers: clientAuth })).status).toBe(401);
  });

  it("enforces HTTP 410 Gone on soft-deleted API v3 updates, allows re-create after ?permanent=true, and supports Full Sync findPumpRecordSubject with quoted $nin", async () => {
    const tenant = "aaps402-sync-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // Create two master subjects (including a numeric-looking name "123" that AAPS quotes in $nin!)
    const s1 = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "master-phone", roles: ["admin"] }),
    })).json() as { accessToken: string };
    const s2 = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "123", roles: ["admin"] }),
    })).json() as { accessToken: string };

    const jwt1 = ((await (await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${encodeURIComponent(s1.accessToken)}?tenant=${tenant}`,
    )).json()) as { token: string }).token;
    const jwt2 = ((await (await SELF.fetch(
      `https://lightscout.test/api/v2/authorization/request/${encodeURIComponent(s2.accessToken)}?tenant=${tenant}`,
    )).json()) as { token: string }).token;

    // 1. Seed a legacy API v1 treatment (no srvCreated / no subject) -> must NOT be returned as a v3 master
    expect((await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{
        eventType: "Meal Bolus",
        insulin: 1.5,
        pumpSerial: "LEGACY-V1",
        created_at: new Date(Date.now() - 120_000).toISOString(),
      }]),
    })).status).toBe(200);

    // 2. Seed API v3 pump treatments from both masters
    const tr1Payload = {
      eventType: "Meal Bolus",
      insulin: 2.0,
      pumpSerial: "PUMP-A",
      created_at: new Date(Date.now() - 60_000).toISOString(),
    };
    const tr1Res = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt1}`, "content-type": "application/json" },
      body: JSON.stringify(tr1Payload),
    });
    expect(tr1Res.status).toBe(201);
    const tr1 = await tr1Res.json() as { identifier: string };

    // Exact replay of API v3 POST must still deduplicate (preserving original srvCreated!)
    const dupRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt1}`, "content-type": "application/json" },
      body: JSON.stringify(tr1Payload),
    });
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json() as { isDeduplication: boolean }).isDeduplication).toBe(true);

    const tr2Res = await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt2}`, "content-type": "application/json" },
      body: JSON.stringify({
        eventType: "Meal Bolus",
        insulin: 3.0,
        pumpSerial: "PUMP-B",
        created_at: new Date(Date.now() - 30_000).toISOString(),
      }),
    });
    expect(tr2Res.status).toBe(201);

    // 3. Replicate exact AAPS 4.0.2 `NightscoutApi.findPumpRecordSubject` discovery loop!
    const foundMasters: string[] = [];
    for (let i = 0; i < 5; i++) {
      const params = new URLSearchParams();
      params.set("pumpSerial$re", ".");
      params.set("srvCreated$gt", "0");
      if (foundMasters.length > 0) {
        params.set("subject$nin", `'${foundMasters.join("|")}'`);
      }
      params.set("fields", "subject");
      params.set("limit", "1");
      params.set("tenant", tenant);
      const qRes = await SELF.fetch(`https://lightscout.test/api/v3/treatments?${params.toString()}`, {
        headers: { Authorization: `Bearer ${jwt1}` },
      });
      expect(qRes.status).toBe(200);
      const qBody = await qRes.json() as { result: Array<{ subject?: string }> };
      const subj = qBody.result[0]?.subject;
      if (!subj) break;
      foundMasters.push(subj);
    }
    expect(foundMasters.sort()).toEqual(["123", "master-phone"]);

    // 4. Soft-deleted treatment returns HTTP 410 Gone on PATCH and PUT (AAPS 4.0.2 c55936af)
    expect((await SELF.fetch(`https://lightscout.test/api/v3/treatments/${tr1.identifier}?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(200);

    expect((await SELF.fetch(`https://lightscout.test/api/v3/treatments/${tr1.identifier}?tenant=${tenant}`, {
      method: "PATCH",
      headers: admin,
      body: JSON.stringify({ notes: "late update" }),
    })).status).toBe(410);

    expect((await SELF.fetch(`https://lightscout.test/api/v3/treatments/${tr1.identifier}?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ ...tr1Payload, notes: "revive attempt" }),
    })).status).toBe(410);

    // 5. Hard-deleted (?permanent=true) client-control offer/key doc CAN be re-created under the same identifier
    const offerId = "aaps_clientcontrol_offer_test";
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings/${offerId}?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ identifier: offerId, payload: "v1" }),
    })).status).toBe(201);
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings/${offerId}?permanent=true&tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(200);
    expect((await SELF.fetch(`https://lightscout.test/api/v3/settings/${offerId}?tenant=${tenant}`, {
      method: "PUT",
      headers: admin,
      body: JSON.stringify({ identifier: offerId, payload: "v2" }),
    })).status).toBe(201);
  });

  it("delivers Socket.IO /storage food events as 'food' for AAPS 4.0.2 and 'foods' for legacy 4.0.1, plus allows notifications:*:ack", async () => {
    const tenant = "aaps402-ws-" + crypto.randomUUID().slice(0, 8);
    const admin = await adminHeaders();

    // Provision AAPS 4.0.2 `aaps-client` role & subject
    expect((await SELF.fetch(`https://lightscout.test/api/v2/authorization/roles?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: AAPS_CLIENT_ROLE, permissions: AAPS_CLIENT_PERMISSIONS }),
    })).status).toBe(201);
    const subj = await (await SELF.fetch(`https://lightscout.test/api/v2/authorization/subjects?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ name: "aaps-ClientWS", roles: [AAPS_CLIENT_ROLE] }),
    })).json() as { accessToken: string };

    // Socket 1: AAPS 4.0.2 subscribes using singular `"food"`
    const res402 = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=websocket&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    const ws402 = res402.webSocket!;
    const q402 = createMessageQueue(ws402);
    ws402.accept();
    await q402.next(); // 0{open}
    ws402.send("40/storage,");
    await q402.next();
    ws402.send(`42/storage,0${JSON.stringify(["subscribe", JSON.stringify({
      accessToken: subj.accessToken,
      collections: ["devicestatus", "entries", "profile", "treatments", "food", "settings"],
    })])}`);
    const ack402 = await q402.next();
    const ack402Body = JSON.parse(ack402.slice("43/storage,0".length)) as Array<{ success: boolean; collections: string[] }>;
    expect(ack402Body[0]!.success).toBe(true);
    expect(ack402Body[0]!.collections).toContain("food");
    expect(ack402Body[0]!.collections).not.toContain("foods");

    // Socket 2: Legacy AAPS 4.0.1 subscribes using plural `"foods"`
    const res401 = await SELF.fetch(`https://lightscout.test/socket.io/?EIO=4&transport=websocket&tenant=${tenant}`, {
      headers: { Upgrade: "websocket" },
    });
    const ws401 = res401.webSocket!;
    const q401 = createMessageQueue(ws401);
    ws401.accept();
    await q401.next(); // 0{open}
    ws401.send("40/storage,");
    await q401.next();
    ws401.send(`42/storage,0${JSON.stringify(["subscribe", JSON.stringify({
      accessToken: subj.accessToken,
      collections: ["devicestatus", "entries", "profile", "treatments", "foods", "settings"],
    })])}`);
    const ack401 = await q401.next();
    const ack401Body = JSON.parse(ack401.slice("43/storage,0".length)) as Array<{ success: boolean; collections: string[] }>;
    expect(ack401Body[0]!.success).toBe(true);
    expect(ack401Body[0]!.collections).toContain("foods");

    // Master creates & deletes a food item via API v3 -> each client gets its expected wire colName!
    const foodPost = await SELF.fetch(`https://lightscout.test/api/v3/food?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ type: "food", name: "Apple", carbs: 15, portion: 1, unit: "pcs" }),
    });
    expect(foodPost.status).toBe(201);
    const { identifier: foodId } = await foodPost.json() as { identifier: string };

    const push402 = await q402.next();
    const push401 = await q401.next();
    expect(push402).toContain('"colName":"food"');
    expect(push402).toContain('"name":"Apple"');
    expect(push401).toContain('"colName":"foods"');
    expect(push401).toContain('"name":"Apple"');

    // Regression from live Pixel 7 AAPS 4.0.2 test:
    // Treatments pushed over Socket.IO `/storage` or returned by API v3 MUST NOT contain an ISO string `timestamp`
    // (AAPS 4.0.2 kotlinx.serialization declares `RemoteTreatment.timestamp: Long?` and drops frames with `-` in timestamp!).
    const v1LoopTrRes = await SELF.fetch(`https://lightscout.test/api/v1/treatments.json?tenant=${tenant}`, {
      method: "POST",
      headers: admin,
      body: JSON.stringify([{
        eventType: "Meal Bolus",
        insulin: 1.2,
        carbs: 18,
        created_at: "2027-01-02T18:12:12.490Z",
        timestamp: "2027-01-02T18:12:12.490Z",
      }]),
    });
    expect(v1LoopTrRes.status).toBe(200);
    const v1LoopSaved = await v1LoopTrRes.json() as Array<{ timestamp?: unknown }>;
    // API v1 preserves ISO string `timestamp` for Loop NightscoutKit
    expect(typeof v1LoopSaved[0]!.timestamp).toBe("string");

    const trPush402 = await q402.next();
    await q401.next();
    const [, trEvtBody] = JSON.parse(trPush402.slice("42/storage,".length)) as [
      string,
      { colName: string; doc: { timestamp?: unknown } },
    ];
    expect(trEvtBody.colName).toBe("treatments");
    expect(typeof trEvtBody.doc.timestamp === "undefined" || typeof trEvtBody.doc.timestamp === "number").toBe(true);

    const v3TrList = await (await SELF.fetch(`https://lightscout.test/api/v3/treatments?tenant=${tenant}`, {
      headers: admin,
    })).json() as { result: Array<{ timestamp?: unknown }> };
    expect(v3TrList.result.length).toBeGreaterThan(0);
    for (const tr of v3TrList.result) {
      expect(typeof tr.timestamp === "undefined" || typeof tr.timestamp === "number").toBe(true);
    }

    // Delete food -> both receive delete with their respective colName
    expect((await SELF.fetch(`https://lightscout.test/api/v3/food/${foodId}?tenant=${tenant}`, {
      method: "DELETE",
      headers: admin,
    })).status).toBe(200);
    const del402 = await q402.next();
    const del401 = await q401.next();
    expect(del402).toContain('"colName":"food"');
    expect(del402).toContain(foodId);
    expect(del401).toContain('"colName":"foods"');

    // `aaps-client` token with `notifications:*:ack` can acknowledge alarms over Socket.IO
    ws402.send(`42${JSON.stringify(["ack", 1, "low", 900_000])}`);
    const clearFrame = await q402.next();
    expect(clearFrame).toContain("clear_alarm");

    ws402.close();
    ws401.close();
  });
});
