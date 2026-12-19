import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { createMacropadApp } from "../macropad-app/server.js";
import { generateMicrocontrollerFirmware } from "../server/firmware.js";
import { Device } from "../server/store.js";

async function startServer() {
  const port = 35000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-pair-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "PairingAdminPassword!2026",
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
    port,
    stop: async () => {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // ignore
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
  assert.equal(r.status, 200);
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

test("Tokenless device connection emits admin WS prompt, respects RBAC, approves into live online device, allows tokenless MAC reconnect, and handles revoke/reject", async () => {
  const srv = await startServer();
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "PairingAdminPassword!2026");

    // Create a normal user without admin role
    const uRes = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "normaluser",
        password: "NormalUserPass!2026",
        role: "user",
        active: true,
      }),
    });
    assert.ok(uRes.status === 200 || uRes.status === 201, `Expected 200/201 creating user, got ${uRes.status}`);
    const regularUser = await loginAs(srv.baseUrl, "normaluser", "NormalUserPass!2026");

    // Open UI WebSockets for both admin and regular user
    const adminUiWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/ui", {
      headers: { Cookie: admin.cookie },
    });
    const userUiWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/ui", {
      headers: { Cookie: regularUser.cookie },
    });

    const adminEvents: Array<Record<string, unknown>> = [];
    const userEvents: Array<Record<string, unknown>> = [];
    adminUiWs.on("message", (d) => adminEvents.push(JSON.parse(d.toString())));
    userUiWs.on("message", (d) => userEvents.push(JSON.parse(d.toString())));

    await Promise.all([
      new Promise<void>((r) => adminUiWs.once("open", () => r())),
      new Promise<void>((r) => userUiWs.once("open", () => r())),
    ]);
    await new Promise((r) => setTimeout(r, 100));

    // Device #1 connects with NO Authorization header at all
    const devWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device");
    const devMsgs: Array<Record<string, unknown>> = [];
    devWs.on("message", (d) => devMsgs.push(JSON.parse(d.toString())));
    await new Promise<void>((resolve, reject) => {
      devWs.once("open", () => resolve());
      devWs.once("error", reject);
    });

    devWs.send(
      JSON.stringify({
        t: "hello",
        proto: 2,
        chip: "ESP32-S3",
        name: "Flur ESP32 Ohne Token",
        fw: "2.0.0",
        mac: "AA:11:22:33:44:55",
      }),
    );

    await new Promise((r) => setTimeout(r, 150));

    // Device received pending_approval
    const pendingAck = devMsgs.find((m) => m.t === "pending_approval");
    assert.ok(pendingAck, "Expected pending_approval response on /ws/device");
    const reqId = String(pendingAck.request_id || "");
    assert.ok(reqId.startsWith("pair_"));

    // Admin UI WS received device_pairing_request; regular user WS must NOT receive it
    const adminPairingEvt = adminEvents.find(
      (e) => e.type === "device_pairing_request" && (e.request as { id?: string })?.id === reqId,
    );
    assert.ok(adminPairingEvt, "Admin UI WS should receive device_pairing_request");
    assert.equal(
      userEvents.some((e) => e.type === "device_pairing_request" || "pending_pairings" in e),
      false,
      "Non-admin UI WS must never see pairing requests",
    );

    // Non-admin HTTP requests must fail with 403
    const userGet = await fetch(`${srv.baseUrl}/api/admin/pairing-requests`, { headers: regularUser.headers });
    assert.equal(userGet.status, 403);
    const userPost = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${reqId}/approve`, {
      method: "POST",
      headers: regularUser.headers,
      body: JSON.stringify({ action: "create" }),
    });
    assert.equal(userPost.status, 403);

    // Before approval, device tries to send telemetry -> must remain unapproved and not create devices
    devWs.send(JSON.stringify({ t: "telemetry", temp: 22.5 }));
    await new Promise((r) => setTimeout(r, 80));
    const devsBefore = (await (await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: admin.headers })).json()) as unknown[];
    assert.equal(devsBefore.length, 0);

    // Admin approves request on website
    const appRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${reqId}/approve`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ action: "create", name: "Flur Controller", group_id: 1 }),
    });
    assert.equal(appRes.status, 200);
    const appJson = (await appRes.json()) as {
      ok: boolean;
      connected: boolean;
      device: { id: number; name: string; online: boolean };
      token: string | null;
    };
    assert.equal(appJson.ok, true);
    assert.equal(appJson.connected, true);
    assert.equal(appJson.device.name, "Flur Controller");
    assert.ok(appJson.token && appJson.token.includes("."));

    await new Promise((r) => setTimeout(r, 150));

    // Device socket immediately received approved + config, and Admin WS received device_pairing_resolved
    assert.ok(devMsgs.some((m) => m.t === "approved" && m.device_id === appJson.device.id));
    assert.ok(devMsgs.some((m) => m.t === "config"));
    assert.ok(
      adminEvents.some(
        (e) => e.type === "device_pairing_resolved" && e.request_id === reqId && e.outcome === "approved",
      ),
    );

    const devsAfter = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: admin.headers })
    ).json()) as Array<{ id: number; online: boolean; allow_tokenless?: boolean }>;
    const createdDev = devsAfter.find((d) => d.id === appJson.device.id);
    assert.ok(createdDev);
    assert.equal(createdDev.online, true);
    assert.equal(createdDev.allow_tokenless, true);

    devWs.close();
    await new Promise((r) => setTimeout(r, 100));

    // Reconnect with the same MAC and NO token -> activates automatically without prompting admin again!
    const reconnWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: "Bearer garbage-ignored-token" },
    });
    const reconnMsgs: Array<Record<string, unknown>> = [];
    reconnWs.on("message", (d) => reconnMsgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => reconnWs.once("open", () => r()));
    reconnWs.send(
      JSON.stringify({ t: "hello", proto: 2, chip: "ESP32-S3", fw: "2.0.0", mac: "AA:11:22:33:44:55" }),
    );
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(reconnMsgs.some((m) => m.t === "approved" && m.device_id === appJson.device.id));
    assert.equal(reconnMsgs.some((m) => m.t === "pending_approval"), false);
    reconnWs.close();
    await new Promise((r) => setTimeout(r, 100));

    // Revoking device clears allow_tokenless -> reconnect prompts admin again & reject closes socket
    const revRes = await fetch(`${srv.baseUrl}/api/admin/devices/${appJson.device.id}/revoke`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({}),
    });
    assert.equal(revRes.status, 200);

    const rejWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device");
    const rejMsgs: Array<Record<string, unknown>> = [];
    rejWs.on("message", (d) => rejMsgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => rejWs.once("open", () => r()));
    rejWs.send(
      JSON.stringify({ t: "hello", proto: 2, chip: "ESP32-S3", fw: "2.0.0", mac: "AA:11:22:33:44:55" }),
    );
    await new Promise((r) => setTimeout(r, 120));
    const pending2 = rejMsgs.find((m) => m.t === "pending_approval");
    assert.ok(pending2, "Revoked device must require fresh admin approval");

    const closeCodePromise = new Promise<number>((resolve) => {
      rejWs.once("close", (code) => resolve(code));
    });
    const rejRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${pending2.request_id}/reject`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({}),
    });
    assert.equal(rejRes.status, 200);
    const closeCode = await closeCodePromise;
    assert.equal(closeCode, 4403);
    assert.ok(rejMsgs.some((m) => m.t === "rejected"));

    adminUiWs.close();
    userUiWs.close();
  } finally {
    await srv.stop();
  }
});

test("Generic microcontroller firmware supports empty token and pairing approval messages", () => {
  const fakeDev: Device = {
    id: 42,
    device_uid: "uid-42",
    name: "Keller Node",
    kind: "microcontroller",
    device_type: "microcontroller",
    manufacturer: "Espressif",
    model: "ESP32",
    connection_type: "websocket",
    status: "unknown",
    online: false,
    group_id: 1,
    secondary_group_id: null,
    address: "192.168.1.99",
    address_type: "ip",
    capabilities: ["gpio", "ota"],
    supported_protocols: ["websocket"],
    connection: {},
    board_id: "esp32-devkit-30",
    variant: "a",
    pins: [],
  };
  const bundle = generateMicrocontrollerFirmware({
    device: fakeDev,
    token: "",
    serverWsUrl: "ws://192.168.1.10:3000/ws/device",
    wifiSsid: "TestWifi",
    wifiPass: "TestPass",
    boardName: "ESP32 DevKit",
    chip: "ESP32",
  });
  assert.equal(bundle.code.includes("if (devToken.length() > 0"), true);
  assert.equal(bundle.code.includes('strcmp(msgType, "pending_approval") == 0'), true);
  assert.equal(bundle.code.includes('strcmp(msgType, "approved") == 0'), true);
  assert.equal(bundle.code.includes('strcmp(msgType, "rejected") == 0'), true);
  assert.equal(bundle.code.includes("#include <Preferences.h>"), true);
  assert.equal(bundle.code.includes("WiFiClientSecure"), true);
  assert.equal(bundle.code.includes("webSocket.enableHeartbeat("), true);
  const onEvtIdx = bundle.code.indexOf("webSocket.onEvent(onWsEvent);");
  const beginIdx = bundle.code.indexOf("webSocket.begin(");
  const beginSslIdx = bundle.code.indexOf("webSocket.beginSSL(");
  assert.ok(onEvtIdx > 0 && beginSslIdx > onEvtIdx && beginIdx > onEvtIdx, "onEvent must be registered before begin/beginSSL");
  assert.equal(bundle.code.includes("wsPendingApproval = true;"), true);
  assert.equal(bundle.code.includes("wsRejectedByAdmin = true;"), true);
  assert.equal(bundle.code.includes("webSocket.disconnect();"), true);
  assert.equal(bundle.platformio_board, "esp32dev");
  assert.equal(bundle.firmware_version, "2.0.0");
  assert.equal(bundle.ws_url, "ws://192.168.1.10:3000/ws/device");
});

test("Firmware endpoint generates wss:// port 443 behind HTTPS reverse proxy and views-extra reads fw.code", async () => {
  const srv = await startServer();
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "PairingAdminPassword!2026");
    const createRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "LED Monitor",
        board_id: "esp32c3-supermini",
        variant: "a",
        group_id: 1,
        connection_type: "websocket",
        address: "192.168.1.55",
      }),
    });
    assert.ok(createRes.status === 200 || createRes.status === 201, `Expected 200/201, got ${createRes.status}`);
    const created = (await createRes.json()) as { device: { id: number } };

    // Simulate HTTPS reverse proxy (even when SMARTHOME_TRUST_PROXY is unset)
    const fwRes = await fetch(`${srv.baseUrl}/api/admin/devices/${created.device.id}/firmware`, {
      headers: {
        ...admin.headers,
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "smarthome.example.win",
      },
    });
    assert.equal(fwRes.status, 200);
    const fw = (await fwRes.json()) as {
      code: string;
      ws_url: string;
      platformio_board: string;
      firmware_version: string;
      serial_provisioning: string;
    };
    assert.equal(fw.ws_url, "wss://smarthome.example.win/ws/device");
    assert.ok(fw.code.includes('String wsHost   = "smarthome.example.win";'));
    assert.ok(fw.code.includes("uint16_t wsPort = 443;"));
    assert.ok(fw.code.includes("bool wsSsl      = true;"));
    assert.ok(fw.serial_provisioning.includes('"ssl":true'));
    assert.ok(fw.platformio_board);
    assert.equal(fw.firmware_version, "2.0.0");

    // Verify invalid ws_url override (e.g. non-ws scheme or credentials) is safely ignored
    const badRes = await fetch(
      `${srv.baseUrl}/api/admin/devices/${created.device.id}/firmware?ws_url=${encodeURIComponent("https://user:pass@evil.example/x")}`,
      {
        headers: {
          ...admin.headers,
          "X-Forwarded-Proto": "https",
          "X-Forwarded-Host": "smarthome.example.win",
        },
      },
    );
    assert.equal(badRes.status, 200);
    const badFw = (await badRes.json()) as { ws_url: string };
    assert.equal(badFw.ws_url, "wss://smarthome.example.win/ws/device");

    // Verify valid explicit wss:// override works
    const customRes = await fetch(
      `${srv.baseUrl}/api/admin/devices/${created.device.id}/firmware?ws_url=${encodeURIComponent("wss://custom.example.win:8443/ws/device")}`,
      { headers: admin.headers },
    );
    assert.equal(customRes.status, 200);
    const customFw = (await customRes.json()) as { ws_url: string; code: string };
    assert.equal(customFw.ws_url, "wss://custom.example.win:8443/ws/device");
    assert.ok(customFw.code.includes("uint16_t wsPort = 8443;"));

    // Verify views-extra.js Firmware modal reads fw.code and displays fw.ws_url
    const viewsExtra = fs.readFileSync(path.resolve(process.cwd(), "public", "views-extra.js"), "utf8");
    assert.ok(viewsExtra.includes("fw.code || fw.ino"));
    assert.ok(viewsExtra.includes("fw.ws_url"));
  } finally {
    await srv.stop();
  }
});

test("Macropad Studio without plugin key triggers admin banner request, grants plugin_key on approve, and /ws/device accepts hello without proto", async () => {
  const srv = await startServer();
  const mpApp = createMacropadApp();
  const mpServer = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const mpAddr = mpServer.address() as { port: number };
  const mpUrl = `http://127.0.0.1:${mpAddr.port}`;
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "PairingAdminPassword!2026");

    // Enable Macropad Plugin on SmartHome
    const setRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    assert.equal(setRes.status, 200);

    // 1) Macropad Studio attempts connect WITHOUT plugin key -> receives pending_approval (202)
    const connRes = await fetch(`${mpUrl}/api/smarthome/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        pluginKey: "",
        name: "Mein Studio Macropad",
        controller_id: "mp_no_key",
        board_id: "esp32s3-devkitc-1",
      }),
    });
    assert.equal(connRes.status, 202);
    const connJson = (await connRes.json()) as {
      pending_approval: boolean;
      request_id: string;
      pairing_secret: string;
    };
    assert.equal(connJson.pending_approval, true);
    assert.ok(connJson.request_id.startsWith("pair_"));
    assert.ok(connJson.pairing_secret);

    // Admin sees request in /api/admin/pairing-requests
    const listRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests`, { headers: admin.headers });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { requests: Array<{ id: string; kind: string; name: string }> };
    const studioReq = listJson.requests.find((r) => r.id === connJson.request_id);
    assert.ok(studioReq);
    assert.equal(studioReq.kind, "macropad_studio");

    // Wrong pairing secret cannot read status
    const badPoll = await fetch(`${mpUrl}/api/smarthome/pairing-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        request_id: connJson.request_id,
        pairing_secret: "wrong-secret",
      }),
    });
    assert.equal(badPoll.status, 404);

    // Admin clicks "Annehmen"
    const appRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${connJson.request_id}/approve`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({}),
    });
    assert.equal(appRes.status, 200);

    // Studio polls pairing-status -> receives plugin_key and connects
    const pollRes = await fetch(`${mpUrl}/api/smarthome/pairing-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        request_id: connJson.request_id,
        pairing_secret: connJson.pairing_secret,
      }),
    });
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as { status: string; plugin_key?: string };
    assert.equal(pollJson.status, "approved");
    assert.ok(pollJson.plugin_key);

    const connAfter = await fetch(`${mpUrl}/api/smarthome/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: srv.baseUrl, pluginKey: pollJson.plugin_key }),
    });
    assert.equal(connAfter.status, 200);

    // 2) /ws/device also accepts minimal hello without proto and retains request after short disconnect
    const devWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device");
    const devMsgs: Array<Record<string, unknown>> = [];
    devWs.on("message", (d) => devMsgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => devWs.once("open", () => r()));
    devWs.send(JSON.stringify({ t: "hello", mac: "11:22:33:44:55:66", chip: "ESP32-C3" }));
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(devMsgs.some((m) => m.t === "pending_approval"));
    devWs.close();
    await new Promise((r) => setTimeout(r, 150));

    const listAfterClose = (await (
      await fetch(`${srv.baseUrl}/api/admin/pairing-requests`, { headers: admin.headers })
    ).json()) as { requests: Array<{ mac: string; connected: boolean }> };
    const keptReq = listAfterClose.requests.find((r) => r.mac === "11:22:33:44:55:66");
    assert.ok(keptReq, "Disconnected pairing request should stay visible for admin approval");
    assert.equal(keptReq.connected, false);
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});
