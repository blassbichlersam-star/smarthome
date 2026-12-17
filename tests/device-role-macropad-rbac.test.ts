import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";

interface RunningServer {
  baseUrl: string;
  dataDir: string;
  port: number;
  stop: (keepData?: boolean) => Promise<void>;
}

async function startServer(existingDataDir?: string): Promise<RunningServer> {
  const port = 36000 + Math.floor(Math.random() * 10000);
  const dataDir = existingDataDir || fs.mkdtempSync(path.join(os.tmpdir(), "sh-dev-role-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "RoleTestAdminPass!2026",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // retry
    }
  }
  assert.equal(ready, true, "Test server did not start in time");

  return {
    baseUrl,
    dataDir,
    port,
    stop: async (keepData = false) => {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 250));
      if (!keepData) {
        try {
          fs.rmSync(dataDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    },
  };
}

async function loginAs(baseUrl: string, name: string, password: string) {
  const r = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  assert.equal(r.status, 200, `Login as ${name} failed with ${r.status}`);
  const setCookie = r.headers.get("set-cookie") || "";
  const sid = setCookie.split(";")[0];
  const j = (await r.json()) as { csrf_token?: string };
  return {
    cookie: sid,
    headers: {
      "Content-Type": "application/json",
      Cookie: sid,
      "X-CSRF-Token": j.csrf_token || "",
    },
  };
}

async function connectDeviceWs(baseUrl: string, token: string, mac: string) {
  const wsUrl = baseUrl.replace("http://", "ws://") + "/ws/device";
  const ws = new WebSocket(wsUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const messages: Array<Record<string, unknown>> = [];
  ws.on("message", (d) => {
    try {
      const parsed = JSON.parse(d.toString()) as Record<string, unknown>;
      messages.push(parsed);
      if (parsed?.t === "set" && parsed.cmd_id && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: "ack", cmd_id: parsed.cmd_id, stage: "executed" }));
      }
    } catch {
      // ignore
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ t: "hello", proto: 2, chip: "ESP32-S3", fw: "2.1.0", mac }));
  for (let i = 0; i < 30; i++) {
    if (messages.some((m) => m.t === "config")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { ws, messages };
}

async function sendAndAwaitWsAck(
  ws: WebSocket,
  messages: Array<Record<string, unknown>>,
  payload: Record<string, unknown>,
  expectedType: "command_ack" | "macropad_ack",
) {
  const startIdx = messages.length;
  const cmdId = String(payload.cmd_id || `cmd_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`);
  ws.send(JSON.stringify({ ...payload, cmd_id: cmdId }));
  for (let i = 0; i < 50; i++) {
    const hit = messages
      .slice(startIdx)
      .find((m) => m.t === expectedType && (m.cmd_id === cmdId || !m.cmd_id));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${expectedType} for cmd_id=${cmdId}`);
}

test("Device role separation: validation, pairing, permission-scoped Macropad execution, revocation, and restart persistence", async () => {
  let srv = await startServer();
  let keepDirOnError = false;
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "RoleTestAdminPass!2026");

    // 1. Create two groups ("Wohnzimmer", "Keller") and two standard users ("alice", "bob") + one inactive user ("charlie")
    const grpWohnRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Wohnzimmer" }),
    });
    assert.equal(grpWohnRes.status, 200);
    const { id: wohnGid } = (await grpWohnRes.json()) as { id: number };

    const grpKellerRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ name: "Keller" }),
    });
    assert.equal(grpKellerRes.status, 200);
    const { id: kellerGid } = (await grpKellerRes.json()) as { id: number };

    const createUser = async (name: string, active = true) => {
      const r = await fetch(`${srv.baseUrl}/api/admin/users`, {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({ name, password: "UserPass!2026", role: "user" }),
      });
      assert.equal(r.status, 200);
      const { id } = (await r.json()) as { id: number };
      if (!active) {
        const pr = await fetch(`${srv.baseUrl}/api/admin/users/${id}`, {
          method: "PATCH",
          headers: admin.headers,
          body: JSON.stringify({ active: false }),
        });
        assert.equal(pr.status, 200);
      }
      return id;
    };

    const aliceId = await createUser("alice", true);
    const bobId = await createUser("bob", true);
    const charlieId = await createUser("charlie", false);

    // Permissions:
    // alice -> Wohnzimmer: steuern, Keller: ansehen
    // bob   -> Wohnzimmer: keine,   Keller: steuern
    await fetch(`${srv.baseUrl}/api/admin/users/${aliceId}/permissions`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ levels: { [wohnGid]: "steuern", [kellerGid]: "ansehen" } }),
    });
    await fetch(`${srv.baseUrl}/api/admin/users/${bobId}/permissions`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ levels: { [wohnGid]: "keine", [kellerGid]: "steuern" } }),
    });

    // 2. Create two normal microcontrollers (one per group) with controllable switch bundles
    const createMcu = async (body: Record<string, unknown>) => {
      return fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify(body),
      });
    };

    const mcuWohnRes = await createMcu({
      name: "Aktor Wohnzimmer",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: wohnGid,
      connection_type: "websocket",
      address: "ws-wohn-aktor",
      mac: "AA:11:22:33:44:01",
      device_role: "microcontroller",
    });
    assert.equal(mcuWohnRes.status, 201);
    const mcuWohn = (await mcuWohnRes.json()) as { device: { id: number; device_role: string; macropad_user_id: number | null }; token: string };
    assert.equal(mcuWohn.device.device_role, "microcontroller");
    assert.equal(mcuWohn.device.macropad_user_id, null);

    const mcuKellerRes = await createMcu({
      name: "Aktor Keller",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: kellerGid,
      connection_type: "websocket",
      address: "ws-keller-aktor",
      mac: "AA:11:22:33:44:02",
      device_role: "microcontroller",
    });
    assert.equal(mcuKellerRes.status, 201);
    const mcuKeller = (await mcuKellerRes.json()) as { device: { id: number }; token: string };

    // Create bundles via admin API
    const createBundle = async (device_id: number, name: string, pins: number[]) => {
      const r = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
        method: "POST",
        headers: admin.headers,
        body: JSON.stringify({ device_id, name, type: "switch", pins }),
      });
      assert.equal(r.status, 200);
      return ((await r.json()) as { id: number }).id;
    };
    const bWohnId = await createBundle(mcuWohn.device.id, "Deckenlampe Wohnzimmer", [2]);
    const bKellerId = await createBundle(mcuKeller.device.id, "Werkbank Keller", [4]);

    // 3. Validation checks when creating a Macropad
    // Missing user -> 422
    const mpMissingUser = await createMcu({
      name: "Bad MP 1",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: wohnGid,
      connection_type: "websocket",
      address: "mp-bad-1",
      device_role: "macropad",
    });
    assert.equal(mpMissingUser.status, 422);

    // Admin user (id=1) -> 422 FORBIDDEN
    const mpAdminUser = await createMcu({
      name: "Bad MP Admin",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: wohnGid,
      connection_type: "websocket",
      address: "mp-bad-admin",
      device_role: "macropad",
      macropad_user_id: 1,
    });
    assert.equal(mpAdminUser.status, 422);
    const mpAdminErr = (await mpAdminUser.json()) as { code: string };
    assert.equal(mpAdminErr.code, "MACROPAD_ADMIN_FORBIDDEN");

    // Inactive user -> 422
    const mpInactiveUser = await createMcu({
      name: "Bad MP Inactive",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: wohnGid,
      connection_type: "websocket",
      address: "mp-bad-inactive",
      device_role: "macropad",
      macropad_user_id: charlieId,
    });
    assert.equal(mpInactiveUser.status, 422);
    const mpInactiveErr = (await mpInactiveUser.json()) as { code: string };
    assert.equal(mpInactiveErr.code, "MACROPAD_USER_INACTIVE");

    // 4. Pairing flow: unauthenticated device requests pairing -> admin cannot approve as Macropad without valid user (stays pending!), then approves with alice
    const pairingWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device");
    const pairingMsgs: Array<Record<string, unknown>> = [];
    pairingWs.on("message", (d) => pairingMsgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => pairingWs.once("open", () => r()));
    pairingWs.send(
      JSON.stringify({
        t: "hello",
        proto: 2,
        chip: "ESP32-S3",
        fw: "2.1.0",
        mac: "AA:11:22:33:44:99",
        name: "Schreibtisch Macropad",
      }),
    );
    for (let i = 0; i < 30; i++) {
      if (pairingMsgs.some((m) => m.t === "pending_approval")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const pendingEvt = pairingMsgs.find((m) => m.t === "pending_approval") as { request_id: string } | undefined;
    assert.ok(pendingEvt?.request_id, "Expected pending_approval request_id");

    const badApprove = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${encodeURIComponent(pendingEvt.request_id)}/approve`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        action: "create",
        name: "Schreibtisch Macropad",
        group_id: wohnGid,
        device_role: "macropad",
        macropad_user_id: 1, // admin forbidden!
      }),
    });
    assert.equal(badApprove.status, 422);

    // Ensure pairing request is still open after validation failure
    const stillOpen = await (await fetch(`${srv.baseUrl}/api/admin/pairing-requests`, { headers: admin.headers })).json() as {
      requests: Array<{ id: string }>;
    };
    assert.ok(stillOpen.requests.some((r) => r.id === pendingEvt.request_id));

    const goodApprove = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${encodeURIComponent(pendingEvt.request_id)}/approve`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        action: "create",
        name: "Schreibtisch Macropad",
        group_id: wohnGid,
        device_role: "macropad",
        macropad_user_id: aliceId,
      }),
    });
    assert.equal(goodApprove.status, 200);
    const approvedJson = (await goodApprove.json()) as {
      ok: boolean;
      device: { id: number; device_role: string; macropad_user_id: number; macropad_user_name: string };
      token: string;
    };
    assert.equal(approvedJson.ok, true);
    assert.equal(approvedJson.device.device_role, "macropad");
    assert.equal(approvedJson.device.macropad_user_id, aliceId);
    assert.equal(approvedJson.device.macropad_user_name, "alice");
    const mpId = approvedJson.device.id;
    const mpToken = approvedJson.token;

    // Wait for WS approval message on pairingWs (and verify config includes device_role: "macropad")
    for (let i = 0; i < 30; i++) {
      if (pairingMsgs.some((m) => m.t === "approved") && pairingMsgs.some((m) => m.t === "config")) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const cfgMsg = pairingMsgs.find((m) => m.t === "config") as { device_role?: string } | undefined;
    assert.equal(cfgMsg?.device_role, "macropad");

    // 5. Connect normal microcontrollers via WS and verify they CANNOT send Macropad commands
    const normalConn = await connectDeviceWs(srv.baseUrl, mcuWohn.token, "AA:11:22:33:44:01");
    const kellerConn = await connectDeviceWs(srv.baseUrl, mcuKeller.token, "AA:11:22:33:44:02");
    const normalDeniedWs = await sendAndAwaitWsAck(
      normalConn.ws,
      normalConn.messages,
      { t: "command", action: "toggle", bundle_id: bWohnId },
      "command_ack",
    );
    assert.equal(normalDeniedWs.ok, false);
    assert.equal(normalDeniedWs.code, "NOT_A_MACROPAD");

    const normalDeniedHttp = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mcuWohn.token}`,
      },
      body: JSON.stringify({ action: "toggle", bundle_id: bWohnId }),
    });
    assert.equal(normalDeniedHttp.status, 403);
    assert.equal(((await normalDeniedHttp.json()) as { code: string }).code, "NOT_A_MACROPAD");

    // Verify normal microcontroller cannot send macropad_event either
    const normalMpEvtAck = await sendAndAwaitWsAck(
      normalConn.ws,
      normalConn.messages,
      { t: "macropad_event", control_id: "key_1", trigger: "click" },
      "macropad_ack",
    );
    assert.equal(normalMpEvtAck.ok, false);
    assert.equal(normalMpEvtAck.code, "NOT_A_MACROPAD");

    // 6. Connect Macropad and test permission-scoped execution as alice
    // Allowed: bWohnId (Wohnzimmer = steuern)
    const ackAllow = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_on", bundle_id: bWohnId },
      "command_ack",
    );
    assert.equal(ackAllow.ok, true);
    assert.equal(ackAllow.executed_as_user_id, aliceId);
    assert.equal(ackAllow.executed_as_user_name, "alice");

    // Verify bundle state changed
    const getBundleState = async (bid: number) => {
      const ov = (await (await fetch(`${srv.baseUrl}/api/admin/overview`, { headers: admin.headers })).json()) as {
        bundles: Array<{ id: number; state: { on?: boolean } }>;
      };
      return ov.bundles.find((b) => b.id === bid)?.state;
    };
    assert.equal((await getBundleState(bWohnId))?.on, true);

    // Denied: bKellerId (Keller = ansehen only), EVEN when payload spoofs user_id=1 / role="admin"
    const ackDenySpoof = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_on", bundle_id: bKellerId, user_id: 1, role: "admin" },
      "command_ack",
    );
    assert.equal(ackDenySpoof.ok, false);
    assert.equal(ackDenySpoof.code, "PERMISSION_DENIED");
    assert.equal(ackDenySpoof.executed_as_user_id, aliceId);
    assert.equal(Boolean((await getBundleState(bKellerId))?.on), false);

    // Group toggle via HTTP: Wohnzimmer succeeds, Keller denied
    const grpAllow = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
      body: JSON.stringify({ action: "group_toggle", group_id: wohnGid }),
    });
    assert.equal(grpAllow.status, 200);
    assert.equal((await getBundleState(bWohnId))?.on, false);

    const grpDeny = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
      body: JSON.stringify({ action: "group_toggle", group_id: kellerGid }),
    });
    assert.equal(grpDeny.status, 403);
    assert.equal(((await grpDeny.json()) as { code: string }).code, "PERMISSION_DENIED");

    // Forbidden arbitrary action check
    const forbidAct = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
      body: JSON.stringify({ action: "exec_shell", cmd: "whoami" }),
    });
    assert.equal(forbidAct.status, 403);
    assert.equal(((await forbidAct.json()) as { code: string }).code, "FORBIDDEN_ACTION");

    // Scene scoping: scene touching Wohnzimmer allowed, scene touching Keller denied
    const scAllowRes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Wohnzimmer An",
        actions: [{ type: "bundle_control", bundle_id: bWohnId, value: { on: true } }],
      }),
    });
    assert.equal(scAllowRes.status, 201);
    const scAllowId = ((await scAllowRes.json()) as { scene: { id: number } }).scene.id;

    const scDenyRes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Keller An",
        actions: [{ type: "bundle_control", bundle_id: bKellerId, value: { on: true } }],
      }),
    });
    assert.equal(scDenyRes.status, 201);
    const scDenyId = ((await scDenyRes.json()) as { scene: { id: number } }).scene.id;

    const mpScAllow = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
      body: JSON.stringify({ action: "scene", scene_id: scAllowId }),
    });
    assert.equal(mpScAllow.status, 200);
    assert.equal((await getBundleState(bWohnId))?.on, true);

    const mpScDeny = await fetch(`${srv.baseUrl}/api/devices/macropad/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mpToken}` },
      body: JSON.stringify({ action: "scene", scene_id: scDenyId }),
    });
    assert.equal(mpScDeny.status, 403);
    assert.equal(((await mpScDeny.json()) as { code: string }).code, "PERMISSION_DENIED");
    assert.equal(Boolean((await getBundleState(bKellerId))?.on), false);

    // 7. Live permission revocation and user deactivation fail-closed checks
    await fetch(`${srv.baseUrl}/api/admin/users/${aliceId}/permissions`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ levels: { [wohnGid]: "ansehen", [kellerGid]: "ansehen" } }),
    });
    const revPermAck = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_off", bundle_id: bWohnId },
      "command_ack",
    );
    assert.equal(revPermAck.ok, false);
    assert.equal(revPermAck.code, "PERMISSION_DENIED");

    // Deactivate alice -> MACROPAD_USER_INVALID
    await fetch(`${srv.baseUrl}/api/admin/users/${aliceId}`, {
      method: "PATCH",
      headers: admin.headers,
      body: JSON.stringify({ active: false }),
    });
    const revActiveAck = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_off", bundle_id: bWohnId },
      "command_ack",
    );
    assert.equal(revActiveAck.ok, false);
    assert.equal(revActiveAck.code, "MACROPAD_USER_INVALID");

    // 8. Reconfigure Macropad to bob (steuern on Keller, keine on Wohnzimmer) and verify role switching + restart persistence
    const patchBob = await fetch(`${srv.baseUrl}/api/admin/devices/${mpId}`, {
      method: "PATCH",
      headers: admin.headers,
      body: JSON.stringify({
        device_role: "macropad",
        macropad_user_id: bobId,
      }),
    });
    assert.equal(patchBob.status, 200);

    const bobKellerOk = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_on", bundle_id: bKellerId },
      "command_ack",
    );
    assert.equal(bobKellerOk.ok, true);
    assert.equal(bobKellerOk.executed_as_user_id, bobId);
    assert.equal((await getBundleState(bKellerId))?.on, true);

    const bobWohnDeny = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_off", bundle_id: bWohnId },
      "command_ack",
    );
    assert.equal(bobWohnDeny.ok, false);
    assert.equal(bobWohnDeny.code, "PERMISSION_DENIED");

    // Switch role to microcontroller and verify commands stop working
    const patchToMcu = await fetch(`${srv.baseUrl}/api/admin/devices/${mpId}`, {
      method: "PATCH",
      headers: admin.headers,
      body: JSON.stringify({ device_role: "microcontroller" }),
    });
    assert.equal(patchToMcu.status, 200);
    const mcuJson = (await patchToMcu.json()) as { device: { device_role: string; macropad_user_id: number | null } };
    assert.equal(mcuJson.device.device_role, "microcontroller");
    assert.equal(mcuJson.device.macropad_user_id, null);

    const afterSwitchToMcu = await sendAndAwaitWsAck(
      pairingWs,
      pairingMsgs,
      { t: "command", action: "turn_off", bundle_id: bKellerId },
      "command_ack",
    );
    assert.equal(afterSwitchToMcu.ok, false);
    assert.equal(afterSwitchToMcu.code, "NOT_A_MACROPAD");

    // Switch back to macropad (bob) and RESTART server to prove disk persistence
    const patchBackMp = await fetch(`${srv.baseUrl}/api/admin/devices/${mpId}`, {
      method: "PATCH",
      headers: admin.headers,
      body: JSON.stringify({ device_role: "macropad", macropad_user_id: bobId }),
    });
    assert.equal(patchBackMp.status, 200);

    normalConn.ws.close();
    kellerConn.ws.close();
    pairingWs.close();
    const persistedDataDir = srv.dataDir;
    await srv.stop(true);

    // Restart server on the same data directory
    srv = await startServer(persistedDataDir);
    const admin2 = await loginAs(srv.baseUrl, "admin", "RoleTestAdminPass!2026");
    const devListAfter = (await (await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: admin2.headers })).json()) as Array<{
      id: number;
      device_role: string;
      macropad_user_id: number | null;
      macropad_user_name: string | null;
    }>;
    const mpAfter = devListAfter.find((d) => d.id === mpId);
    assert.ok(mpAfter);
    assert.equal(mpAfter.device_role, "macropad");
    assert.equal(mpAfter.macropad_user_id, bobId);
    assert.equal(mpAfter.macropad_user_name, "bob");

    const normalAfter = devListAfter.find((d) => d.id === mcuWohn.device.id);
    assert.ok(normalAfter);
    assert.equal(normalAfter.device_role, "microcontroller");
    assert.equal(normalAfter.macropad_user_id, null);

    // Execute command after restart using persisted Macropad config
    const kellerConn2 = await connectDeviceWs(srv.baseUrl, mcuKeller.token, "AA:11:22:33:44:02");
    const mpConn2 = await connectDeviceWs(srv.baseUrl, mpToken, "AA:11:22:33:44:99");
    const postRestartAck = await sendAndAwaitWsAck(
      mpConn2.ws,
      mpConn2.messages,
      { t: "command", action: "turn_off", bundle_id: bKellerId },
      "command_ack",
    );
    assert.equal(postRestartAck.ok, true);
    assert.equal(postRestartAck.executed_as_user_id, bobId);
    kellerConn2.ws.close();
    mpConn2.ws.close();
  } catch (err) {
    keepDirOnError = false;
    throw err;
  } finally {
    await srv.stop(keepDirOnError);
  }
});
