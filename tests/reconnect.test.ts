import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { testBridge } from "../server/adapters.js";
import { DeviceCommsManager } from "../server/comms.js";
import { Store } from "../server/store.js";
import { TestBridgeClient } from "../test-suite/bridge-client.js";
import { BleSimulatorManager } from "../test-suite/simulators/ble-sim.js";

async function getFreePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

function startMockMqttBrokerOnPort(targetPort: number) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let rx = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 2) {
        const header = rx[0];
        let mult = 1;
        let len = 0;
        let idx = 1;
        let incomplete = false;
        while (idx < rx.length) {
          const b = rx[idx++];
          len += (b & 127) * mult;
          if ((b & 128) === 0) break;
          mult *= 128;
          if (idx >= rx.length) {
            incomplete = true;
            break;
          }
        }
        if (incomplete || rx.length < idx + len) break;
        const body = rx.subarray(idx, idx + len);
        rx = rx.subarray(idx + len);
        const type = header >> 4;
        if (type === 1) {
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK
        } else if (type === 8) {
          const pid = body.readUInt16BE(0);
          sock.write(Buffer.from([0x90, 0x03, (pid >> 8) & 0xff, pid & 0xff, 0x01]));
        } else if (type === 12) {
          sock.write(Buffer.from([0xd0, 0x00])); // PINGRESP
        }
      }
    });
  });
  return {
    listen: () =>
      new Promise<void>((resolve) => {
        server.listen(targetPort, "127.0.0.1", () => resolve());
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

async function startTestServer(testKey: string) {
  const port = 37000 + Math.floor(Math.random() * 8000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-reconn-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_INSTANCE: "test",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
      SMARTHOME_TEST_API_KEY: testKey,
      SMARTHOME_MEMORY_ONLY: "1",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await fetch(`${baseUrl}/api/auth/config`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // retry
    }
  }
  assert.equal(ready, true, `Server failed to start on ${baseUrl}`);

  return {
    baseUrl,
    stop: async () => {
      try {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise<void>((resolve) => proc.once("exit", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 1000)),
        ]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function loginAdmin(baseUrl: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "admin", password: "TestAdminPass!2026" }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as { csrf_token: string };
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  return { cookie, csrf: json.csrf_token };
}

test("Store defaults reconnect_interval_ms to 30000 and DeviceCommsManager reconnects disconnected BLE, HTTP, TCP, and MQTT devices without evicting active BLE pool", async () => {
  const httpPort = await getFreePort();
  const tcpPort = await getFreePort();
  const mqttPort = await getFreePort();

  const store = new Store({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });

  const defaults = store.getHealthSettings();
  assert.equal(defaults.reconnect_interval_ms, 30000);
  assert.equal(defaults.auto_reconnect_enabled, true);

  store.settings.set("mqtt_enabled", "1");
  store.settings.set("mqtt_broker", `mqtt://127.0.0.1:${mqttPort}`);
  store.bleConfig.max_connections = 1;

  const comms = new DeviceCommsManager(store, new Map(), true, {
    publishBundle: () => undefined,
    refreshUi: () => undefined,
    emitCommandStatus: () => undefined,
  });

  const bleOnlineAddr = "AA:BB:CC:11:22:01";
  const bleOfflineAddr = "AA:BB:CC:11:22:02";

  testBridge.blePeripherals.set(bleOnlineAddr, {
    address: bleOnlineAddr,
    name: "Govee_Active",
    rssi: -50,
    connected: false,
    fault_mode: "none",
    services: [
      {
        uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
        characteristics: [{ uuid: "00010203-0405-0607-0809-0a0b0c0d2b11", properties: ["writeWithoutResponse"] }],
      },
    ],
  });
  testBridge.blePeripherals.set(bleOfflineAddr, {
    address: bleOfflineAddr,
    name: "Govee_Disconnected",
    rssi: -60,
    connected: false,
    fault_mode: "disconnect",
    services: [
      {
        uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
        characteristics: [{ uuid: "00010203-0405-0607-0809-0a0b0c0d2b11", properties: ["writeWithoutResponse"] }],
      },
    ],
  });

  const bleActive = store.createDevice({
    name: "BLE Aktiv",
    kind: "ble",
    device_type: "led_strip",
    manufacturer: "Govee",
    model: "H617A",
    group_id: 1,
    connection_type: "ble",
    address: bleOnlineAddr,
    ble_address: bleOnlineAddr,
    ble_plugin: "govee_h617a",
    ble: { plugin_id: "govee_h617a", data_format: "hex", services: [] },
    online: false,
  });
  const bleOffline = store.createDevice({
    name: "BLE Getrennt",
    kind: "ble",
    device_type: "led_strip",
    manufacturer: "Govee",
    model: "H617A",
    group_id: 1,
    connection_type: "ble",
    address: bleOfflineAddr,
    ble_address: bleOfflineAddr,
    ble_plugin: "govee_h617a",
    ble: { plugin_id: "govee_h617a", data_format: "hex", services: [] },
    online: false,
    status: "offline",
    connectivity_status: "offline",
  });
  const httpDev = store.createDevice({
    name: "HTTP Relais",
    kind: "microcontroller",
    board_id: "esp32-devkit-30",
    group_id: 1,
    connection_type: "http",
    address: "127.0.0.1",
    connection: { host: "127.0.0.1", port: httpPort, http_endpoint: "/health" },
    online: false,
    status: "offline",
    connectivity_status: "offline",
  });
  const tcpDev = store.createDevice({
    name: "WiFi TCP MCU",
    kind: "microcontroller",
    board_id: "esp32-devkit-30",
    group_id: 1,
    connection_type: "wifi",
    address: "127.0.0.1",
    connection: { host: "127.0.0.1", port: tcpPort },
    online: false,
    status: "offline",
    connectivity_status: "offline",
  });
  const mqttDev = store.createDevice({
    name: "MQTT Sensor",
    kind: "microcontroller",
    board_id: "esp32-devkit-30",
    group_id: 1,
    connection_type: "mqtt",
    address: `mqtt://127.0.0.1:${mqttPort}`,
    connection: { mqtt_broker: `mqtt://127.0.0.1:${mqttPort}`, mqtt_topic: "smarthome/mqtt1" },
    online: false,
    status: "offline",
    connectivity_status: "offline",
  });

  // Hold bleActive in pool (fills max_connections=1)
  const activeRes = await comms.checkDeviceConnection(bleActive);
  assert.equal(activeRes.reachable, true);
  assert.equal(comms.getHeldBleConnections().length, 1);

  // While endpoints are still down, reconnect sweep returns 0 reconnected without crashing
  const downSweep = await comms.runReconnectSweep();
  assert.equal(downSweep.checked, 4);
  assert.equal(downSweep.reconnected, 0);
  assert.equal(bleOffline.online, false);

  // Bring BLE #2, HTTP, TCP, and MQTT back online
  const p2 = testBridge.blePeripherals.get(bleOfflineAddr)!;
  p2.fault_mode = "none";

  const httpSrv = http.createServer((_req, res) => {
    res.statusCode = 200;
    res.end("ok");
  });
  await new Promise<void>((resolve) => httpSrv.listen(httpPort, "127.0.0.1", resolve));

  const tcpSrv = net.createServer((s) => s.destroy());
  await new Promise<void>((resolve) => tcpSrv.listen(tcpPort, "127.0.0.1", resolve));

  const mqttBroker = startMockMqttBrokerOnPort(mqttPort);
  await mqttBroker.listen();

  try {
    const upSweep = await comms.runReconnectSweep();
    assert.equal(upSweep.checked, 4);
    assert.equal(upSweep.reconnected, 4);
    assert.equal(bleOffline.online, true);
    assert.equal(bleOffline.status, "online");
    assert.equal(httpDev.online, true);
    assert.equal(tcpDev.online, true);
    assert.equal(mqttDev.online, true);
    assert.equal(comms.mqtt.connected, true);

    // Active held BLE connection #1 must NOT be evicted by background auto-reconnect when pool limit=1
    assert.deepEqual(
      comms.getHeldBleConnections().map((h) => h.device_id),
      [bleActive.id],
    );
  } finally {
    comms.stopHealthMonitor();
    comms.mqtt.disconnect();
    testBridge.blePeripherals.delete(bleOnlineAddr);
    testBridge.blePeripherals.delete(bleOfflineAddr);
    await mqttBroker.close();
    await new Promise<void>((resolve) => httpSrv.close(() => resolve()));
    await new Promise<void>((resolve) => tcpSrv.close(() => resolve()));
    store.db.close();
  }
});

test("Server periodic reconnect timer automatically recovers disconnected devices and exposes settings + manual reconnect endpoint", async () => {
  const testKey = "reconnect-timer-e2e-key";
  const srv = await startTestServer(testKey);
  const bleSim = new BleSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const auth = await loginAdmin(srv.baseUrl);
    const hdrs = { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" };

    // Verify default 30s reconnect interval in GET /api/admin/settings
    const initialSettings = (await (
      await fetch(`${srv.baseUrl}/api/admin/settings`, { headers: { Cookie: auth.cookie } })
    ).json()) as { reconnect_interval_ms: number; auto_reconnect_enabled: boolean };
    assert.equal(initialSettings.reconnect_interval_ms, 30000);
    assert.equal(initialSettings.auto_reconnect_enabled, true);

    // Configure short 1s reconnect interval for deterministic periodic timer test
    const putRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({
        auto_reconnect_enabled: true,
        reconnect_interval_ms: 1000,
        health_check_interval_ms: 60000,
      }),
    });
    assert.equal(putRes.status, 200);
    const putJson = (await putRes.json()) as { reconnect_interval_ms: number; auto_reconnect_enabled: boolean };
    assert.equal(putJson.reconnect_interval_ms, 1000);
    assert.equal(putJson.auto_reconnect_enabled, true);

    // Create BLE peripheral initially in disconnect fault mode -> added as offline
    const simDev = bleSim.createFromInput({
      template_id: "govee_h617a",
      name: "Govee_AutoReconn",
      address: "A4:C1:38:44:55:66",
      fault_mode: "disconnect",
    });
    await bleSim.syncToBridge(bridge, simDev.address);

    const addRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Govee AutoReconnect",
        address: simDev.address,
        plugin_id: "govee_h617a",
        group_id: 1,
      }),
    });
    assert.equal(addRes.status, 201);
    const created = (await addRes.json()) as { device: { id: number; online: boolean } };
    assert.equal(created.device.online, false);

    // Recover peripheral on test bridge WITHOUT calling any connect API manually
    bleSim.update(simDev.address, { fault_mode: "none" });
    await bleSim.syncToBridge(bridge, simDev.address);

    // Wait up to 3.5s for the automatic reconnect timer to pick it up
    let becameOnline = false;
    for (let i = 0; i < 18; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const listJson = (await (
        await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: { Cookie: auth.cookie } })
      ).json()) as Array<{ id: number; online: boolean; status: string }>;
      const devJson = listJson.find((d) => d.id === created.device.id);
      if (devJson?.online && devJson?.status === "online") {
        becameOnline = true;
        break;
      }
    }
    assert.equal(becameOnline, true, "Periodic reconnect timer must automatically reconnect offline device");

    // Also test manual POST /api/admin/devices/reconnect endpoint
    const discRes = await fetch(`${srv.baseUrl}/api/admin/devices/${created.device.id}/disconnect`, {
      method: "POST",
      headers: hdrs,
    });
    assert.equal(discRes.status, 200);

    const manualRes = await fetch(`${srv.baseUrl}/api/admin/devices/reconnect`, {
      method: "POST",
      headers: hdrs,
    });
    assert.equal(manualRes.status, 200);
    const manualJson = (await manualRes.json()) as { ok: boolean; checked: number; reconnected: number };
    assert.equal(manualJson.ok, true);
    assert.ok(manualJson.checked >= 1);
    assert.ok(manualJson.reconnected >= 1);
  } finally {
    await srv.stop();
  }
});
