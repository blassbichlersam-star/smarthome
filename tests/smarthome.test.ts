import assert from "node:assert/strict";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import {
  expandUuid128,
  formatBluezError,
  parseBluetoothctlAttributes,
  parseBluetoothctlScanOutput,
  parseBluezReadOutput,
  parseBusctlDiscoveredDevices,
  parseBusctlManagedObjects,
  pickMatchingBluezCharacteristic,
  shouldRetryBleConnect,
} from "../server/adapters.js";
import { loadBoards, validatePins } from "../server/boards.js";
import { decodeBleValue, encodeBleValue, GoveeH617APlugin, matchPlugin } from "../server/ble.js";
import { clean, toPins, validOptions } from "../server/bundles.js";
import { InMemoryStore, resolveStartupAdminPassword, verifyPassword } from "../server/store.js";
import { TestBridgeClient } from "../test-suite/bridge-client.js";
import { PresetStore } from "../test-suite/presets.js";
import { BleSimulatorManager } from "../test-suite/simulators/ble-sim.js";
import { McuSimulatorManager } from "../test-suite/simulators/mcu-sim.js";

async function startEphemeralServer(envOverrides: Record<string, string>) {
  const port = 33000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      ...envOverrides,
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 30; i++) {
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
    port,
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

async function loginAs(baseUrl: string, username: string, password: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: username, password }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { csrf_token: string; user: { id: number; name: string; role: string } };
  const setCookie = res.headers.get("set-cookie") || "";
  const sidMatch = setCookie.match(/sid=([^;]+)/);
  assert.ok(sidMatch, "Missing sid cookie");
  return {
    cookie: `sid=${sidMatch[1]}`,
    csrf: data.csrf_token,
    user: data.user,
  };
}

test("production startup rejects short or default admin passwords and allows first-run setup when unset", () => {
  assert.equal(resolveStartupAdminPassword({ NODE_ENV: "production" }), null);
  assert.throws(
    () => resolveStartupAdminPassword({ NODE_ENV: "production", SMARTHOME_ADMIN_PASSWORD: "short" }),
    /SICHERHEITSFEHLER/,
  );
  assert.throws(
    () => resolveStartupAdminPassword({ NODE_ENV: "production", SMARTHOME_ADMIN_PASSWORD: "admin123456" }),
    /SICHERHEITSFEHLER/,
  );

  const custom = resolveStartupAdminPassword({
    NODE_ENV: "production",
    SMARTHOME_ADMIN_PASSWORD: "SicheresProduktionsPasswort!2026",
  });
  assert.equal(custom, "SicheresProduktionsPasswort!2026");

  const prodStore = new InMemoryStore({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "SicheresProduktionsPasswort!2026",
  });
  assert.ok(prodStore.findUserByName("admin"));
  assert.equal(prodStore.findUserByName("user1"), undefined);
  assert.equal(prodStore.devices.size, 0);
  assert.equal(prodStore.groups.size, 1);
  assert.equal(verifyPassword("SicheresProduktionsPasswort!2026", prodStore.findUserByName("admin")!.pwHash), true);
  assert.equal(verifyPassword("admin123456", prodStore.findUserByName("admin")!.pwHash), false);

  const setupStore = new InMemoryStore({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
  });
  assert.equal(setupStore.users.size, 0);
  assert.equal(setupStore.groups.size, 1);
});

test("server process aborts cleanly in production with unsafe SMARTHOME_ADMIN_PASSWORD and starts cleanly when unset", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-unsafe-pw-"));
  try {
    const res = spawnSync("npx", ["tsx", "server/index.ts"], {
      cwd: process.cwd(),
      env: { ...process.env, NODE_ENV: "production", SMARTHOME_DATA_DIR: tmpDir, SMARTHOME_ADMIN_PASSWORD: "admin123456", PORT: "0" },
      encoding: "utf8",
      timeout: 8000,
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /SICHERHEITSFEHLER/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const prod = await startEphemeralServer({
    NODE_ENV: "production",
    SMARTHOME_ADMIN_PASSWORD: "",
  });
  try {
    const cfgRes = await fetch(`${prod.baseUrl}/api/auth/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = (await cfgRes.json()) as { setupRequired: boolean; instanceMode: string };
    assert.equal(cfg.setupRequired, true);
    assert.equal(cfg.instanceMode, "production");

    const meRes = await fetch(`${prod.baseUrl}/api/me`);
    assert.equal(meRes.status, 401);
  } finally {
    await prod.stop();
  }
});

test("static productive frontend files contain no simulation controls or hardcoded demo passwords", () => {
  const publicDir = path.resolve(process.cwd(), "public");
  const files = ["index.html", "app.js", "board-editor.js", "icons.js", "style.css"];
  for (const f of files) {
    const content = fs.readFileSync(path.join(publicDir, f), "utf8");
    assert.equal(content.includes("admin123456"), false, `${f} must not hardcode demo admin password`);
    assert.equal(content.includes("user12345678"), false, `${f} must not hardcode demo user password`);
    assert.equal(content.includes("/api/admin/sim"), false, `${f} must not reference sim routes`);
    assert.equal(content.includes("/api/admin/usb/simulate"), false, `${f} must not reference usb simulate routes`);
    assert.equal(content.includes("Online (Simulation)"), false, `${f} must not expose simulation button`);
  }
});

test("board definitions include ESP32, ESP8266, Arduino, Raspberry Pi Pico with honest protocols", () => {
  const boards = loadBoards();
  for (const id of [
    "esp32-devkit-30",
    "esp32s3-devkitc-1",
    "esp32c3-supermini",
    "esp32s2-mini",
    "esp8266-nodemcu",
    "arduino-uno",
    "arduino-nano",
    "rpi-pico",
    "rpi-pico-w",
  ]) {
    assert.ok(boards[id], `Board ${id} must exist`);
  }

  assert.equal(boards["arduino-uno"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["arduino-uno"].supported_protocols?.includes("ble"), false);
  assert.equal(boards["esp8266-nodemcu"].supported_protocols?.includes("ble"), false);
  assert.equal(boards["esp8266-nodemcu"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["rpi-pico"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["rpi-pico-w"].supported_protocols?.includes("wifi"), true);

  // GPIO 34 is input_only on classic ESP32 -> pwm_out must fail
  const bad = validatePins(boards["esp32-devkit-30"], "a", [{ gpio: 34, function: "pwm_out" }]);
  assert.ok(bad.length > 0);
  const good = validatePins(boards["esp32-devkit-30"], "a", [{ gpio: 4, function: "pwm_out", label: "Licht" }]);
  assert.equal(good.length, 0);
});

test("BLE codecs and plugin matching support multiple formats and manufacturers", () => {
  assert.equal(decodeBleValue(encodeBleValue(2350, "int16le"), "int16le"), 2350);
  assert.equal(decodeBleValue(encodeBleValue(5120, "uint16le"), "uint16le"), 5120);
  assert.equal(decodeBleValue(encodeBleValue("HalloBLE", "utf8"), "utf8"), "HalloBLE");
  assert.equal(decodeBleValue(encodeBleValue(42, "uint8"), "uint8"), 42);
  assert.deepEqual(JSON.parse(String(decodeBleValue(encodeBleValue({ temp: 21 }, "json"), "json"))), { temp: 21 });

  assert.equal(matchPlugin({ address: "11:22:33:44:55:66", name: "Govee_H617A", rssi: -55 }).id, "govee_h617a");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:67", name: "ATC_214490", rssi: -60 }).id, "xiaomi_atc_env");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:68", name: "SBBT-002C", rssi: -68 }).id, "shelly_blu");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:69", name: "CustomUnknown", rssi: -70 }).id, "generic_gatt");
});

test("bundle state cleaning, options validation, and PWM pin calculation", () => {
  const opts = validOptions("rgb", { order: "GRB", invert: true });
  const state = clean("rgb", { on: true, color: "#ff0080", brightness: 50 }, {});
  const pins = toPins("rgb", [4, 5, 6], opts, state);
  assert.equal(pins[4], 255);
  assert.ok(pins[5] >= 127 && pins[5] <= 128);
  assert.ok(pins[6] >= 190 && pins[6] <= 192);
});

test("productive UI has new Geräte tab, 3-row device tiles, unified config modal, and no editor overlay", () => {
  const publicDir = path.resolve(process.cwd(), "public");
  const editorJs = fs.readFileSync(path.join(publicDir, "board-editor.js"), "utf8");
  const appJs = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

  assert.equal(editorJs.includes("beNewDev"), false, "board-editor.js must not include device-add overlay");
  assert.equal(editorJs.includes("beDevices"), false, "board-editor.js must not include device-list overlay");
  assert.equal(editorJs.includes("be-grid-clean"), true);
  assert.equal(editorJs.includes("initialDeviceId"), true);

  assert.equal(appJs.includes('view.type === "devices"'), true);
  assert.equal(appJs.includes("#/devices"), true);
  assert.equal(appJs.includes("devices-outer-box"), true);
  assert.equal(appJs.includes("device-tile"), true);
  assert.equal(appJs.includes("add-device-combo"), true);
  assert.equal(appJs.includes("BLE-Gerät hinzufügen"), true);
  assert.equal(appJs.includes("Angeschlossenen Microcontroller hinzufügen"), true);
  assert.equal(appJs.includes("openDeviceConfigModal"), true);
  assert.equal(appJs.includes('go({ type: "boards", deviceId: dev.id })'), true);
  assert.equal(css.includes(".devices-outer-box"), true);
  assert.equal(css.includes(".add-device-combo"), true);
});

test("productive instance isolates test endpoints and allows clean first-run admin setup", async () => {
  const prod = await startEphemeralServer({
    SMARTHOME_INSTANCE: "production",
    SMARTHOME_ADMIN_PASSWORD: "",
  });
  try {
    const cfgRes = await fetch(`${prod.baseUrl}/api/auth/config`);
    const cfg = (await cfgRes.json()) as { setupRequired: boolean; instanceMode: string };
    assert.equal(cfg.setupRequired, true);
    assert.equal(cfg.instanceMode, "production");

    // First-run setup creates admin and locks setup afterwards
    const setupRes = await fetch(`${prod.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "hausadmin", password: "SicheresHausPasswort!2026" }),
    });
    assert.equal(setupRes.status, 201);
    const setupAgain = await fetch(`${prod.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "hacker", password: "SicheresHausPasswort!2026" }),
    });
    assert.equal(setupAgain.status, 403);

    const session = await loginAs(prod.baseUrl, "hausadmin", "SicheresHausPasswort!2026");

    // Zero demo devices, only "Unzugeordnet" group
    const ovRes = await fetch(`${prod.baseUrl}/api/admin/overview`, { headers: { Cookie: session.cookie } });
    const ov = (await ovRes.json()) as { devices: unknown[]; groups: Array<{ name: string }>; users: unknown[] };
    assert.equal(ov.devices.length, 0);
    assert.equal(ov.groups.length, 1);
    assert.equal(ov.groups[0].name, "Unzugeordnet");
    assert.equal(ov.users.length, 1);

    // Simulation and test-bridge routes are completely absent (404)
    for (const p of ["/api/test-bridge/health", "/api/admin/usb/simulate", "/api/admin/sim/1/online"]) {
      const r = await fetch(`${prod.baseUrl}${p}`, {
        method: p.includes("health") ? "GET" : "POST",
        headers: { Cookie: session.cookie, "X-CSRF-Token": session.csrf },
      });
      assert.equal(r.status, 404, `${p} must not exist in production`);
    }

    // Standalone TestBridgeClient refuses to target productive instance
    const bridge = new TestBridgeClient(prod.baseUrl, "any-key");
    await assert.rejects(() => bridge.verifyTestTarget(), /Sicherheitsblockade|Produktiv/);
  } finally {
    await prod.stop();
  }
});

test("end-to-end test-suite simulation: BLE + MCU + dual-group sync + WS + RBAC + fault injection + presets", async () => {
  const testKey = "test-suite-e2e-key";
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });

  const presetTmp = fs.mkdtempSync(path.join(os.tmpdir(), "sh-presets-"));
  const bleSim = new BleSimulatorManager();
  const mcuSim = new McuSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    const health = await bridge.verifyTestTarget();
    assert.equal(health.mode, "test");

    const admin = await loginAs(srv.baseUrl, "admin", "TestAdminPass!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    // Create two groups: Wohnzimmer (gid 2) & Flur (gid 3) and a limited user (user1 -> only Wohnzimmer steuern)
    const g1Res = await fetch(`${srv.baseUrl}/api/admin/groups`, { method: "POST", headers: hdrs, body: JSON.stringify({ name: "Wohnzimmer" }) });
    const g2Res = await fetch(`${srv.baseUrl}/api/admin/groups`, { method: "POST", headers: hdrs, body: JSON.stringify({ name: "Flur" }) });
    const gidWohn = ((await g1Res.json()) as { id: number }).id;
    const gidFlur = ((await g2Res.json()) as { id: number }).id;

    const uRes = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "user1", password: "UserPasswort!2026", role: "user" }),
    });
    const uid = ((await uRes.json()) as { id: number }).id;
    const permRes = await fetch(`${srv.baseUrl}/api/admin/users/${uid}/permissions`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ levels: { [gidWohn]: "steuern" } }),
    });
    assert.equal(permRes.status, 200);

    // 1) BLE Simulator -> Register Xiaomi/ATC Sensor & Generic GATT Light -> Discovery -> Probe -> Pair with Dual-Group
    const bleSensor = bleSim.createFromInput({ template_id: "xiaomi_atc_env", name: "Klima-Dual", address: "AA:BB:CC:11:22:33" });
    await bleSim.syncToBridge(bridge, bleSensor.address);

    const discBle = (await (await fetch(`${srv.baseUrl}/api/discovery/ble`, { headers: { Cookie: admin.cookie } })).json()) as {
      discovered: Array<{ address: string }>;
    };
    assert.ok(discBle.discovered.some((d) => d.address === "AA:BB:CC:11:22:33"));

    const probeRes = await fetch(`${srv.baseUrl}/api/ble/probe`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ address: "AA:BB:CC:11:22:33" }),
    });
    assert.equal(probeRes.status, 200);

    // Pair BLE device with primary group Wohnzimmer and secondary group Flur
    const createBleRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Klima-Dual",
        address: "AA:BB:CC:11:22:33",
        plugin_id: "xiaomi_atc_env",
        group_id: gidWohn,
        secondary_group_id: gidFlur,
      }),
    });
    assert.equal(createBleRes.status, 201);
    const createdBle = (await createBleRes.json()) as { device: { id: number }; bundle_id: number };

    // Verify SAME bundle appears in BOTH groups without duplicating the device
    const dWohn1 = (await (await fetch(`${srv.baseUrl}/api/groups/${gidWohn}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; state: Record<string, unknown> }>;
    };
    const dFlur1 = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; state: Record<string, unknown> }>;
    };
    assert.equal(dWohn1.bundles.length, 1);
    assert.equal(dFlur1.bundles.length, 1);
    assert.equal(dWohn1.bundles[0].id, createdBle.bundle_id);
    assert.equal(dFlur1.bundles[0].id, createdBle.bundle_id);

    // Notify value via BLE Simulator -> synchronized across BOTH groups
    await bleSim.notifyValue(bridge, "AA:BB:CC:11:22:33", { data_format: "int16le", value: 2450 });
    const dFlurAfter = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ state: { value: unknown }; online: boolean }>;
    };
    assert.equal(dFlurAfter.bundles[0].online, true);
    assert.ok(String(dFlurAfter.bundles[0].state.value).includes("24.5"));

    // Fault injection: disconnect BLE -> both groups show offline/error
    bleSim.update("AA:BB:CC:11:22:33", { fault_mode: "disconnect" });
    await bleSim.syncToBridge(bridge, "AA:BB:CC:11:22:33");
    const devAfterFault = (await (await fetch(`${srv.baseUrl}/api/admin/devices/${createdBle.device.id}`, { headers: { Cookie: admin.cookie } })).json()) as {
      device: { online: boolean; status: string };
    };
    assert.equal(devAfterFault.device.online, false);
    assert.equal(devAfterFault.device.status, "error");

    // 2) Microcontroller Simulator -> Verify protocol validation (Arduino Uno rejects WiFi) + ESP32 WebSocket + Dual-Group Live Sync
    assert.throws(() => mcuSim.create({ board_id: "arduino-uno", connection_type: "wifi" }), /unterstützt das Protokoll/);
    const uno = mcuSim.create({ board_id: "arduino-uno", connection_type: "serial", name: "Uno-Test", address: "/dev/ttyACM9" });
    assert.equal(uno.connection_type, "serial");

    const esp = mcuSim.create({ board_id: "esp32-devkit-30", connection_type: "websocket", name: "ESP-Flur-Wohn", address: "192.168.178.99" });
    await mcuSim.syncToBridge(bridge, esp.id);

    // Server also rejects unsupported protocol for Arduino Uno
    const badMcuRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Uno-Invalid",
        board_id: "arduino-uno",
        connection_type: "wifi",
        address: "192.168.1.50",
        group_id: gidWohn,
      }),
    });
    assert.equal(badMcuRes.status, 422);

    // Create ESP32 in Primary=Wohnzimmer, Secondary=Flur
    const goodMcuRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "ESP-Flur-Wohn",
        board_id: "esp32-devkit-30",
        connection_type: "websocket",
        address: esp.address,
        mac: esp.mac,
        group_id: gidWohn,
        secondary_group_id: gidFlur,
      }),
    });
    assert.equal(goodMcuRes.status, 201);
    const createdMcu = (await goodMcuRes.json()) as { device: { id: number }; token: string };
    assert.ok(createdMcu.token);

    // Configure pin 4 as digital_out and create switch bundle
    const pinSaveRes = await fetch(`${srv.baseUrl}/api/devices/${createdMcu.device.id}/pins`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({
        pins: [{ gpio: 4, function: "digital_out", label: "Steckdose" }],
      }),
    });
    assert.equal(pinSaveRes.status, 200);

    const bundleCreateRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        device_id: createdMcu.device.id,
        name: "Flur-Lampe",
        type: "switch",
        pins: [4],
        group_id: gidWohn,
        options: {},
      }),
    });
    assert.equal(bundleCreateRes.status, 200);

    // Connect real simulated MCU WebSocket
    await mcuSim.bindAndConnectSocket(bridge, esp.id, createdMcu.device.id, createdMcu.token);
    assert.equal(mcuSim.get(esp.id)?.ws_connected, true);

    // RBAC check: user1 can access Wohnzimmer, denied on Flur; switching in Wohnzimmer updates Flur synchronously via /ws/ui
    const u1 = await loginAs(srv.baseUrl, "user1", "UserPasswort!2026");
    const u1Flur = await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: u1.cookie } });
    assert.equal(u1Flur.status, 403);

    const u1Wohn = (await (await fetch(`${srv.baseUrl}/api/groups/${gidWohn}/dashboard`, { headers: { Cookie: u1.cookie } })).json()) as {
      bundles: Array<{ id: number; type: string; state: Record<string, unknown> }>;
    };
    const mcuBundle = u1Wohn.bundles.find((b) => b.type === "switch");
    assert.ok(mcuBundle);

    const uiWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ui`, {
      headers: { Cookie: u1.cookie, Origin: srv.baseUrl },
    });
    await new Promise<void>((resolve) => uiWs.once("open", resolve));
    uiWs.send(JSON.stringify({ type: "set", bundle_id: mcuBundle.id, value: { on: true }, req_id: 1 }));
    await new Promise((r) => setTimeout(r, 200));
    uiWs.close();

    // Verify MCU received GPIO 4 = 255 AND Flur dashboard sees on: true on the exact same bundle!
    assert.equal(mcuSim.get(esp.id)?.pin_states[4], 255);
    const flurCheck = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; state: { on?: boolean }; online: boolean }>;
    };
    const flurSwitch = flurCheck.bundles.find((b) => b.id === mcuBundle.id);
    assert.equal(flurSwitch?.state?.on, true);
    assert.equal(flurSwitch?.online, true);

    // Fault injection on MCU -> offline across both groups -> reconnect -> online again
    await mcuSim.injectFault(bridge, esp.id, false, "Simulierter WLAN-Abbruch");
    const flurOffline = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; online: boolean }>;
    };
    assert.equal(flurOffline.bundles.find((b) => b.id === mcuBundle.id)?.online, false);

    await mcuSim.bindAndConnectSocket(bridge, esp.id);
    await new Promise((r) => setTimeout(r, 150));
    const flurOnline = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; online: boolean }>;
    };
    assert.equal(flurOnline.bundles.find((b) => b.id === mcuBundle.id)?.online, true);

    // 3) Preset save/load persistence
    const pStore = new PresetStore(presetTmp);
    const saved = pStore.saveCustom("Mein-Setup", "E2E Test", bleSim.exportState(), mcuSim.exportState());
    assert.ok(pStore.get(saved.id));
    await bleSim.importState(bridge, saved.bleDevices);
    await mcuSim.importState(bridge, saved.mcuDevices);
    assert.equal(bleSim.list().length, 1);
    assert.equal(mcuSim.list().length, 2);
  } finally {
    for (const m of mcuSim.list()) mcuSim.disconnectSocket(m.id);
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    fs.rmSync(presetTmp, { recursive: true, force: true });
    await srv.stop();
  }
});

test("UI contains modal error center and unobtrusive top-right warning button instead of inline status-missing banners", () => {
  const publicDir = path.resolve(process.cwd(), "public");
  const appJs = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

  assert.equal(appJs.includes("createModalMessageCenter"), true);
  assert.equal(appJs.includes("routeErrorToActiveSurface"), true);
  assert.equal(appJs.includes("makeWarnBangBtn"), true);
  assert.equal(appJs.includes("openWarningPopover"), true);
  assert.equal(appJs.includes("modal-tech-details"), true);
  assert.equal(appJs.includes("assumed-box"), false, "Inline .assumed-box warning must be replaced by top-right '!' popover");

  assert.equal(css.includes(".warn-bang-btn"), true);
  assert.equal(css.includes(".warn-popover-box"), true);
  assert.equal(css.includes(".modal-msg-center"), true);
  assert.equal(css.includes(".dt-status-pill"), true);
});

test("Govee H617A/H167 plugin matching and persisted devices initialize as unknown across restarts", () => {
  assert.equal(matchPlugin({ address: "A4:C1:38:00:11:22", name: "Govee_H167_Test", rssi: -60 }).id, "govee_h617a");
  assert.equal(matchPlugin({ address: "A4:C1:38:00:11:23", name: "ihomectrl_LED", rssi: -60 }).id, "govee_h617a");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-restart-"));
  try {
    const s1 = new InMemoryStore({ SMARTHOME_DATA_DIR: tmpDir, SMARTHOME_ADMIN_PASSWORD: "RestartPass!2026" });
    const dev = s1.createDevice({
      name: "ESP-Restart",
      kind: "microcontroller",
      device_type: "microcontroller",
      manufacturer: "Espressif",
      model: "ESP32 DevKit",
      board_id: "esp32-devkit-30",
      variant: "a",
      group_id: 1,
      secondary_group_id: null,
      connection_type: "websocket",
      address: "192.168.1.40",
      address_type: "ip",
      capabilities: ["switch"],
      supported_protocols: ["websocket", "usb", "serial", "wifi"],
      connection: { host: "192.168.1.40", port: 81 },
      pins: [],
      online: true,
      status: "online",
      connectivity_status: "online",
      missed_heartbeats: 0,
    });
    s1.save();
    s1.db.close();

    const s2 = new InMemoryStore({ SMARTHOME_DATA_DIR: tmpDir, SMARTHOME_ADMIN_PASSWORD: "RestartPass!2026" });
    try {
      const loaded = s2.devices.get(dev.id);
      assert.ok(loaded);
      assert.equal(loaded.online, false);
      assert.equal(loaded.status, "unknown");
      assert.equal(loaded.connectivity_status, "unknown");
    } finally {
      s2.db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("duplicate prevention, Govee persistent control with drop_after_write, ack/timeout/idempotency, health recovery, and warning acks", async () => {
  const testKey = "test-comms-suite-key";
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });
  const bleSim = new BleSimulatorManager();
  const mcuSim = new McuSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();

    const admin = await loginAs(srv.baseUrl, "admin", "TestAdminPass!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    // Configure short deterministic timeouts and thresholds for tests
    const settingsRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({
        health_check_interval_ms: 2500,
        heartbeat_timeout_ms: 800,
        unstable_threshold: 1,
        offline_threshold: 2,
        command_timeout_ms: 350,
        command_max_retries: 2,
      }),
    });
    assert.equal(settingsRes.status, 200);

    // 1) Duplicate Prevention (BLE + MCU)
    const govee = bleSim.createFromInput({
      template_id: "govee_h617a",
      name: "Govee_H617A_Wohn",
      address: "A4:C1:38:99:00:11",
      drop_after_write: true,
    });
    await bleSim.syncToBridge(bridge, govee.address);

    const addGovee1 = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Govee H617A Wohnzimmer",
        address: govee.address,
        plugin_id: "govee_h617a",
        group_id: 1,
      }),
    });
    assert.equal(addGovee1.status, 201);
    const createdGovee = (await addGovee1.json()) as { device: { id: number; status: string }; bundle_id: number };

    // Attempt to add duplicate BLE with lowercase dash notation
    const addGoveeDup = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Govee Duplikat",
        address: "a4-c1-38-99-00-11",
        plugin_id: "govee_h617a",
        group_id: 1,
      }),
    });
    assert.equal(addGoveeDup.status, 409);
    const dupBleJson = (await addGoveeDup.json()) as { code: string; error_details: { code: string }; existing_device: { id: number } };
    assert.equal(dupBleJson.code, "DUPLICATE_DEVICE");
    assert.equal(dupBleJson.existing_device.id, createdGovee.device.id);

    // MCU Duplicate prevention
    const mcu1 = mcuSim.create({
      board_id: "esp32-devkit-30",
      connection_type: "websocket",
      name: "ESP-Comms",
      address: "192.168.178.120",
      mac: "AA:11:BB:22:CC:33",
    });
    await mcuSim.syncToBridge(bridge, mcu1.id);

    const addMcu1 = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "ESP-Comms",
        board_id: "esp32-devkit-30",
        connection_type: "websocket",
        address: mcu1.address,
        mac: mcu1.mac,
        group_id: 1,
      }),
    });
    assert.equal(addMcu1.status, 201);
    const createdMcu = (await addMcu1.json()) as { device: { id: number; status: string }; token: string };
    // Initially added passive WS MCU without active socket must be unknown (not falsely online)
    assert.equal(createdMcu.device.status, "unknown");

    const addMcuDup = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "ESP-Comms-Clone",
        board_id: "esp32-devkit-30",
        connection_type: "websocket",
        address: "192.168.178.200",
        mac: "aa-11-bb-22-cc-33",
        group_id: 1,
      }),
    });
    assert.equal(addMcuDup.status, 409);
    const dupMcuJson = (await addMcuDup.json()) as { code: string };
    assert.equal(dupMcuJson.code, "DUPLICATE_DEVICE");

    // 2) Govee H617A Repeated Controllability Sequence (Add -> Connect -> ON -> Verify -> OFF -> Verify -> ON -> Change Color -> OFF)
    const connGoveeRes = await fetch(`${srv.baseUrl}/api/admin/devices/${createdGovee.device.id}/connect`, {
      method: "POST",
      headers: hdrs,
    });
    assert.equal(connGoveeRes.status, 200);

    const ctrl = async (value: Record<string, unknown>) => {
      const res = await fetch(`${srv.baseUrl}/api/bundles/${createdGovee.bundle_id}/control`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({ value }),
      });
      return { status: res.status, data: (await res.json()) as { ok: boolean; result: { stage: string; feedback_confirmed: boolean }; bundle: { state: Record<string, unknown> } } };
    };

    const stepOn1 = await ctrl({ on: true, brightness: 80, color: "#00ff88" });
    assert.equal(stepOn1.status, 200);
    assert.equal(stepOn1.data.ok, true);
    assert.equal(stepOn1.data.result.stage, "executed");
    assert.equal(stepOn1.data.result.feedback_confirmed, true);
    assert.equal(stepOn1.data.bundle.state.on, true);

    // Even with drop_after_write=true on bridge, turning OFF must transparently reconnect and write 33 01 00!
    const stepOff1 = await ctrl({ on: false });
    assert.equal(stepOff1.status, 200);
    assert.equal(stepOff1.data.ok, true);
    assert.equal(stepOff1.data.result.stage, "executed");
    assert.equal(stepOff1.data.bundle.state.on, false);

    // Re-turn ON, change color & brightness, then OFF again
    const stepOn2 = await ctrl({ on: true, brightness: 50, color: "#ff3300" });
    assert.equal(stepOn2.status, 200);
    assert.equal(stepOn2.data.bundle.state.on, true);
    assert.equal(stepOn2.data.bundle.state.color, "#ff3300");

    const stepColor = await ctrl({ on: true, brightness: 100, color: "#2244ff" });
    assert.equal(stepColor.status, 200);
    assert.equal(stepColor.data.bundle.state.color, "#2244ff");

    const stepOff2 = await ctrl({ on: false });
    assert.equal(stepOff2.status, 200);
    assert.equal(stepOff2.data.bundle.state.on, false);

    const writeLog = (await (await fetch(`${srv.baseUrl}/api/test-bridge/ble/writes`, { headers: { "X-Test-Api-Key": testKey } })).json()) as Array<{ hex: string }>;
    assert.ok(writeLog.some((w) => w.hex.startsWith("33 01 01")), "Power-ON Govee packet must be recorded");
    assert.ok(writeLog.some((w) => w.hex.startsWith("33 01 00")), "Power-OFF Govee packet must be recorded");
    assert.ok(writeLog.some((w) => w.hex.startsWith("33 05 15 01 22 44 ff 00 00 00 00 00 ff 7f")), "Govee H617 RGBIC color packet must be recorded");

    // 3) Health Check Status Transitions (online -> unstable -> offline -> recovered online)
    bleSim.update(govee.address, { fault_mode: "timeout" });
    await bleSim.syncToBridge(bridge, govee.address);

    // Trigger explicit health check endpoint -> offline on timeout fault
    const hcTimeout = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices/${createdGovee.device.id}/health-check`, { method: "POST", headers: hdrs })
    ).json()) as { ok: boolean; result: { reachable: boolean; connectivity_status: string }; device: { status: string } };
    assert.equal(hcTimeout.ok, false);
    assert.equal(hcTimeout.result.reachable, false);
    assert.equal(hcTimeout.result.connectivity_status, "offline");

    // Recover Govee back to healthy
    bleSim.update(govee.address, { fault_mode: "none" });
    await bleSim.syncToBridge(bridge, govee.address);
    const hcRecover = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices/${createdGovee.device.id}/health-check`, { method: "POST", headers: hdrs })
    ).json()) as { ok: boolean; result: { reachable: boolean; connectivity_status: string; reconnected?: boolean }; device: { online: boolean } };
    assert.equal(hcRecover.ok, true);
    assert.equal(hcRecover.result.reachable, true);
    assert.equal(hcRecover.result.connectivity_status, "online");
    assert.equal(hcRecover.device.online, true);

    // Ensure duplicate attempts did NOT add extra devices
    const allDevsRes = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: { Cookie: admin.cookie } })
    ).json()) as Array<{ id: number }>;
    assert.equal(allDevsRes.length, 2);

    // Verify logs captured for device
    const logsRes = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices/${createdGovee.device.id}/logs`, { headers: { Cookie: admin.cookie } })
    ).json()) as { logs: Array<{ protocol: string; level: string }> };
    assert.ok(logsRes.logs.length > 0);

    // 4) MCU Command ACK, Delayed ACK, Drop ACK (Timeout + Retry Deduplication), Fail Exec, and Warning System
    await fetch(`${srv.baseUrl}/api/devices/${createdMcu.device.id}/pins`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ pins: [{ gpio: 4, function: "digital_out", label: "Relais" }] }),
    });
    const mcuBundleRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        device_id: createdMcu.device.id,
        name: "Test-Relais",
        type: "switch",
        pins: [4],
        group_id: 1,
        options: {},
      }),
    });
    const mcuBundle = (await mcuBundleRes.json()) as { id: number };
    await mcuSim.bindAndConnectSocket(bridge, mcu1.id, createdMcu.device.id, createdMcu.token);

    // Delayed ACK (< 350ms timeout): succeeds honestly
    mcuSim.setFaultMode(mcu1.id, "delay_ack");
    const delayCtrl = await fetch(`${srv.baseUrl}/api/bundles/${mcuBundle.id}/control`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ value: { on: true } }),
    });
    assert.equal(delayCtrl.status, 200);
    const delayJson = (await delayCtrl.json()) as { ok: boolean; result: { stage: string } };
    assert.equal(delayJson.ok, true);
    assert.equal(delayJson.result.stage, "executed");
    const countAfterDelay = mcuSim.get(mcu1.id)?.processed_commands_count || 0;

    // fail_exec: MCU explicitly rejects -> fails immediately without flipping bundle state to false
    mcuSim.setFaultMode(mcu1.id, "fail_exec");
    const failCtrl = await fetch(`${srv.baseUrl}/api/bundles/${mcuBundle.id}/control`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ value: { on: false } }),
    });
    assert.equal(failCtrl.status, 502);
    const failJson = (await failCtrl.json()) as { ok: boolean; result: { stage: string }; bundle: { state: { on: boolean } }; error_details: { code: string } };
    assert.equal(failJson.ok, false);
    assert.equal(failJson.result.stage, "failed");
    assert.equal(failJson.error_details.code, "SIM_HW_FAIL");
    assert.equal(failJson.bundle.state.on, true, "State must NOT flip on failed command");

    // drop_ack: Retries happen with same cmd_id -> MCU deduplicates -> server reports no_response & activates '!' warning!
    mcuSim.setFaultMode(mcu1.id, "drop_ack");
    const dropCtrl = await fetch(`${srv.baseUrl}/api/bundles/${mcuBundle.id}/control`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ value: { on: false } }),
    });
    assert.equal(dropCtrl.status, 504);
    const dropJson = (await dropCtrl.json()) as {
      ok: boolean;
      result: { stage: string; attempts: number };
      error_details: { code: string };
    };
    assert.equal(dropJson.ok, false);
    assert.equal(dropJson.result.stage, "no_response");
    assert.equal(dropJson.result.attempts, 3);
    assert.equal(dropJson.error_details.code, "ACK_TIMEOUT");
    // Must only increment processed_commands_count by 1 despite 3 retry attempts (idempotency via cmd_id)
    assert.equal(mcuSim.get(mcu1.id)?.processed_commands_count, countAfterDelay + 1);

    // Check warning state & ack workflow
    const devWarnRes = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices/${createdMcu.device.id}`, { headers: { Cookie: admin.cookie } })
    ).json()) as { device: { no_status_feedback: boolean; warning_active: boolean; warning_acknowledged: boolean } };
    assert.equal(devWarnRes.device.no_status_feedback, true);
    assert.equal(devWarnRes.device.warning_active, true);
    assert.equal(devWarnRes.device.warning_acknowledged, false);

    // Acknowledge warning -> warning_acknowledged becomes true while monitoring & no_status_feedback stay true
    const ackWarnRes = (await (
      await fetch(`${srv.baseUrl}/api/devices/${createdMcu.device.id}/warning/ack`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { device: { warning_active: boolean; warning_acknowledged: boolean; no_status_feedback: boolean } };
    assert.equal(ackWarnRes.device.warning_active, true);
    assert.equal(ackWarnRes.device.warning_acknowledged, true);
    assert.equal(ackWarnRes.device.no_status_feedback, true);

    // Unacknowledge warning -> warning_acknowledged returns to false
    const unackWarnRes = (await (
      await fetch(`${srv.baseUrl}/api/devices/${createdMcu.device.id}/warning/unack`, { method: "POST", headers: hdrs })
    ).json()) as { device: { warning_acknowledged: boolean } };
    assert.equal(unackWarnRes.device.warning_acknowledged, false);

    // 5) Structured error details when probing unreachable microcontroller
    const badProbe = (await (
      await fetch(`${srv.baseUrl}/api/discovery/microcontrollers/probe`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({ connection_type: "websocket", host: "127.0.0.1", port: 59998 }),
      })
    ).json()) as { reachable: boolean; error_details: { cause: string; code: string; protocol: string; timestamp: string } };
    assert.equal(badProbe.reachable, false);
    assert.ok(badProbe.error_details.cause);
    assert.ok(badProbe.error_details.code);
    assert.equal(badProbe.error_details.protocol, "websocket");
    assert.ok(badProbe.error_details.timestamp);
  } finally {
    for (const m of mcuSim.list()) mcuSim.disconnectSocket(m.id);
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await srv.stop();
  }
});

test("BLE scan finds previously added (or ignored) BLE device again after removal and allows re-adding", async () => {
  const testKey = "test-ble-rescan-key";
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });
  const bleSim = new BleSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const admin = await loginAs(srv.baseUrl, "admin", "TestAdminPass!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    const govee = bleSim.createFromInput({
      template_id: "govee_h617a",
      name: "Govee_Rescan_Test",
      address: "A4:C1:38:77:88:99",
    });
    await bleSim.syncToBridge(bridge, govee.address);

    // 1) Initial scan finds the BLE device
    const scan1 = (await (
      await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { discovered: Array<{ address: string }>; message: string };
    assert.equal(scan1.discovered.length, 1);
    assert.equal(scan1.discovered[0].address, "A4:C1:38:77:88:99");

    // 2) Ignore then add manually (simulate edge case where address was ignored earlier)
    await fetch(`${srv.baseUrl}/api/ble/discovered/${encodeURIComponent(govee.address)}/ignore`, {
      method: "POST",
      headers: hdrs,
    });
    const addRes1 = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Govee Wohnzimmer",
        address: "a4-c1-38-77-88-99",
        plugin_id: "govee_h617a",
        group_id: 1,
      }),
    });
    assert.equal(addRes1.status, 201);
    const created1 = (await addRes1.json()) as { device: { id: number } };

    // 3) While added, scan acknowledges 1 already-added device and 0 new
    const scanWhileAdded = (await (
      await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { discovered: Array<{ address: string }>; already_added_count: number };
    assert.equal(scanWhileAdded.discovered.length, 0);
    assert.equal(scanWhileAdded.already_added_count, 1);

    // 4) Delete the BLE device via admin API -> next BLE scan MUST discover it again!
    const delRes1 = await fetch(`${srv.baseUrl}/api/admin/devices/${created1.device.id}`, {
      method: "DELETE",
      headers: hdrs,
    });
    assert.equal(delRes1.status, 200);

    const scanAfterDelete1 = (await (
      await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { discovered: Array<{ address: string }>; message: string };
    assert.equal(scanAfterDelete1.discovered.length, 1);
    assert.equal(scanAfterDelete1.discovered[0].address, "A4:C1:38:77:88:99");

    // 5) Re-add via discovered endpoint, then delete via /api/devices/:did, and scan a third time
    const reAddRes = await fetch(`${srv.baseUrl}/api/ble/discovered/${encodeURIComponent("A4:C1:38:77:88:99")}/add`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Govee Re-Added", group_id: 1 }),
    });
    assert.equal(reAddRes.status, 200);
    const reAdded = (await reAddRes.json()) as { id: number };

    const delRes2 = await fetch(`${srv.baseUrl}/api/devices/${reAdded.id}`, {
      method: "DELETE",
      headers: hdrs,
    });
    assert.equal(delRes2.status, 204);

    const scanAfterDelete2 = (await (
      await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { discovered: Array<{ address: string }>; already_added_count: number };
    assert.equal(scanAfterDelete2.discovered.length, 1);
    assert.equal(scanAfterDelete2.discovered[0].address, "A4:C1:38:77:88:99");
    assert.equal(scanAfterDelete2.already_added_count, 0);
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await srv.stop();
  }
});

test("BlueZ GATT attribute resolution, UUID expansion, and ReadValue parsing helpers", () => {
  assert.equal(expandUuid128("fff3"), "0000fff3-0000-1000-8000-00805f9b34fb");
  assert.equal(expandUuid128("0x2b11"), "00002b11-0000-1000-8000-00805f9b34fb");

  const sampleListAttributes = `
\x1b[0;94mPrimary Service (Handle 0x0010)\x1b[0m
\t/org/bluez/hci0/dev_A4_C1_38_11_22_33/service0010
\t00010203-0405-0607-0809-0a0b0c0d1910
\tVendor specific
Characteristic (Handle 0x0011)
\t/org/bluez/hci0/dev_A4_C1_38_11_22_33/service0010/char0011
\t00010203-0405-0607-0809-0a0b0c0d2b11
\tVendor specific
Characteristic (Handle 0x0014)
\t/org/bluez/hci0/dev_A4_C1_38_11_22_33/service0010/char0014
\t00010203-0405-0607-0809-0a0b0c0d2b10
\tVendor specific
`;
  const btAttrs = parseBluetoothctlAttributes(sampleListAttributes);
  assert.equal(btAttrs.length, 3);
  const pickedGovee = pickMatchingBluezCharacteristic(
    btAttrs,
    "00010203-0405-0607-0809-0a0b0c0d1910",
    "00010203-0405-0607-0809-0a0b0c0d2b11",
  );
  assert.ok(pickedGovee);
  assert.equal(pickedGovee.path, "/org/bluez/hci0/dev_A4_C1_38_11_22_33/service0010/char0011");
  assert.equal(pickedGovee.handle, "0x0011");

  const sampleBusctlJson = JSON.stringify({
    type: "a{oa{sa{sv}}}",
    data: [
      {
        "/org/bluez/hci0/dev_BE_FF_10_20_30_40/service000c": {
          "org.bluez.GattService1": {
            UUID: { type: "s", data: "0000fff0-0000-1000-8000-00805f9b34fb" },
          },
        },
        "/org/bluez/hci0/dev_BE_FF_10_20_30_40/service000c/char000d": {
          "org.bluez.GattCharacteristic1": {
            UUID: { type: "s", data: "0000fff3-0000-1000-8000-00805f9b34fb" },
            Service: { type: "o", data: "/org/bluez/hci0/dev_BE_FF_10_20_30_40/service000c" },
            Flags: { type: "as", data: ["write-without-response"] },
          },
        },
      },
    ],
  });
  const managedAttrs = parseBusctlManagedObjects(sampleBusctlJson, "be-ff-10-20-30-40");
  const pickedElk = pickMatchingBluezCharacteristic(managedAttrs, "fff0", "fff3");
  assert.ok(pickedElk);
  assert.equal(pickedElk.path, "/org/bluez/hci0/dev_BE_FF_10_20_30_40/service000c/char000d");
  assert.deepEqual(pickedElk.flags, ["write-without-response"]);

  // ReadValue parsing across busctl json, busctl text, gdbus, and bluetoothctl
  assert.equal(parseBluezReadOutput('{"type":"ay","data":[51,1,1,0]}'), "33 01 01 00");
  assert.equal(parseBluezReadOutput("ay 4 51 1 0 50"), "33 01 00 32");
  assert.equal(parseBluezReadOutput("([byte 0x7e, 0x04, 0x01],)"), "7e 04 01");
  assert.equal(parseBluezReadOutput("Value:\n  33 01 01 00"), "33 01 01 00");
});

test("LED strip commands work reliably via both /ws/ui WebSocket and HTTP fallback", async () => {
  const testKey = "test-led-ws-http-key";
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });
  const bleSim = new BleSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const admin = await loginAs(srv.baseUrl, "admin", "TestAdminPass!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    const strip = bleSim.createFromInput({
      template_id: "duoco_strip",
      name: "ELK-BLEDOM",
      address: "BE:FF:12:34:56:78",
      drop_after_write: true,
    });
    await bleSim.syncToBridge(bridge, strip.address);

    const addRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "LED Streifen Schreibtisch",
        address: strip.address,
        plugin_id: "duoco_strip",
        group_id: 1,
      }),
    });
    assert.equal(addRes.status, 201);
    const created = (await addRes.json()) as { bundle_id: number };

    // Connect UI WebSocket just like public/app.js does
    const wsUrl = srv.baseUrl.replace("http://", "ws://") + "/ws/ui";
    const uiWs = new WebSocket(wsUrl, { headers: { Cookie: admin.cookie } });
    await new Promise<void>((resolve, reject) => {
      uiWs.once("open", () => resolve());
      uiWs.once("error", reject);
    });

    const waitForAckOrError = (reqId: number) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("UI WS ACK timeout")), 4000);
        const onMsg = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if ((msg.type === "ack" || msg.type === "error") && msg.req_id === reqId) {
            clearTimeout(timer);
            uiWs.off("message", onMsg);
            resolve(msg);
          }
        };
        uiWs.on("message", onMsg);
      });

    // Turn ON via UI WebSocket
    const ackOnPromise = waitForAckOrError(101);
    uiWs.send(JSON.stringify({ type: "set", bundle_id: created.bundle_id, value: { on: true }, req_id: 101, idempotency_key: "ws_on_1" }));
    const ackOn = await ackOnPromise;
    assert.equal(ackOn.type, "ack");
    assert.equal(ackOn.bundle_id, created.bundle_id);

    // Turn OFF via HTTP fallback endpoint
    const httpOffRes = await fetch(`${srv.baseUrl}/api/bundles/${created.bundle_id}/control`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ value: { on: false }, req_id: 102, idempotency_key: "http_off_1" }),
    });
    assert.equal(httpOffRes.status, 200);
    const httpOffJson = (await httpOffRes.json()) as { ok: boolean; bundle: { state: { on: boolean } } };
    assert.equal(httpOffJson.ok, true);
    assert.equal(httpOffJson.bundle.state.on, false);

    uiWs.close();

    const writeLog = (await (await fetch(`${srv.baseUrl}/api/test-bridge/ble/writes`, { headers: { "X-Test-Api-Key": testKey } })).json()) as Array<{ hex: string }>;
    assert.ok(writeLog.some((w) => w.hex === "7e 07 04 ff 00 01 02 01 ef"), "duoCo power-ON hex must be written");
    assert.ok(writeLog.some((w) => w.hex === "7e 07 04 00 00 00 02 01 ef"), "duoCo power-OFF hex must be written");
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await srv.stop();
  }
});

test("Govee H617/H617A plugin generates RGBIC color frames, 0-100 brightness frames, and single-packet deltas", () => {
  // Color-only change while ON produces 1 single 20-byte RGBIC packet with 0xFF 0x7F trailer and valid XOR checksum
  const colorOnly = GoveeH617APlugin.encode(
    { on: true, brightness: 80, color: "#12abef" },
    "hex",
    { color: true },
  );
  assert.equal(colorOnly.packetsHex.length, 1);
  const bytes = colorOnly.packetsHex[0].split(" ").map((h) => Number.parseInt(h, 16));
  assert.equal(bytes.length, 20);
  assert.deepEqual(bytes.slice(0, 14), [0x33, 0x05, 0x15, 0x01, 0x12, 0xab, 0xef, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x7f]);
  const xor = bytes.slice(0, 19).reduce((a, b) => a ^ b, 0);
  assert.equal(bytes[19], xor);
  assert.deepEqual(GoveeH617APlugin.decode?.(colorOnly.packetsHex[0]), { color: "#12abef" });

  // Brightness-only change while ON produces 1 single 0x04 packet using 1..100 scale
  const brOnly = GoveeH617APlugin.encode(
    { on: true, brightness: 50, color: "#12abef" },
    "hex",
    { brightness: true },
  );
  assert.equal(brOnly.packetsHex.length, 1);
  assert.ok(brOnly.packetsHex[0].startsWith("33 04 32 00"));
  assert.deepEqual(GoveeH617APlugin.decode?.(brOnly.packetsHex[0]), { brightness: 50 });

  // Turning ON produces 3 packets (PowerON + Brightness + Color)
  const turnOn = GoveeH617APlugin.encode(
    { on: true, brightness: 100, color: "#ff0044" },
    "hex",
    { on: true },
  );
  assert.equal(turnOn.packetsHex.length, 3);
  assert.ok(turnOn.packetsHex[0].startsWith("33 01 01"));
  assert.ok(turnOn.packetsHex[1].startsWith("33 04 64"));
  assert.ok(turnOn.packetsHex[2].startsWith("33 05 15 01 ff 00 44"));
});

test("BlueZ scan parsers extract live adverts, unnamed devices, RSSI, UUIDs, and D-Bus objects without truncation", () => {
  const sampleCtlOut = `
[NEW] Device AA:BB:CC:00:00:01 Govee_H617A_101
[CHG] Device AA:BB:CC:00:00:01 RSSI: -54
[CHG] Device AA:BB:CC:00:00:01 UUIDs: 00010203-0405-0607-0809-0a0b0c0d1910
[NEW] Device AA:BB:CC:00:00:02 AA-BB-CC-00-00-02
[CHG] Device AA:BB:CC:00:00:02 RSSI: 0xffffffba (-70)
[DEL] Device AA:BB:CC:00:00:99 OldGoneDevice
Device AA:BB:CC:00:00:03 ELK-BLEDOM
`;
  const parsedCtl = parseBluetoothctlScanOutput(sampleCtlOut);
  assert.equal(parsedCtl.length, 3);
  assert.equal(parsedCtl[0].name, "Govee_H617A_101");
  assert.equal(parsedCtl[0].rssi, -54);
  assert.deepEqual(parsedCtl[0].service_uuids, ["00010203-0405-0607-0809-0a0b0c0d1910"]);
  // Unnamed device still included with fallback address
  assert.equal(parsedCtl[1].address, "AA:BB:CC:00:00:02");
  assert.equal(parsedCtl[1].name, "AA:BB:CC:00:00:02");
  assert.equal(parsedCtl[1].rssi, -70);

  // D-Bus ObjectManager with 25 devices must return all 25
  const dataObj: Record<string, unknown> = {};
  for (let i = 1; i <= 25; i++) {
    const hex = i.toString(16).padStart(2, "0").toUpperCase();
    dataObj[`/org/bluez/hci0/dev_11_22_33_44_55_${hex}`] = {
      "org.bluez.Device1": {
        Address: { type: "s", data: `11:22:33:44:55:${hex}` },
        Name: { type: "s", data: i === 1 ? "ihomectrl_LED" : `BLE_Node_${i}` },
        RSSI: { type: "n", data: -40 - i },
        UUIDs: { type: "as", data: i === 1 ? ["00010203-0405-0607-0809-0a0b0c0d1910"] : [] },
      },
    };
  }
  const busctlItems = parseBusctlDiscoveredDevices(JSON.stringify({ type: "a{oa{sa{sv}}}", data: [dataObj] }));
  assert.equal(busctlItems.length, 25);
  assert.equal(busctlItems[0].rssi, -41);
  assert.equal(busctlItems[0].name, "ihomectrl_LED");
});

test("BLE connection pool holds devices longer, evicts longest-held FIFO device above max, and BLE scan returns many devices", async () => {
  const testKey = "test-ble-pool-and-scan-key";
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
    SMARTHOME_ADMIN_PASSWORD: "TestAdminPass!2026",
  });
  const bleSim = new BleSimulatorManager();

  try {
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const admin = await loginAs(srv.baseUrl, "admin", "TestAdminPass!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    // Configure pool limit = 2 and longer hold time = 30 min
    const cfgRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({
        ble_max_connections: 2,
        ble_hold_ms: 1_800_000,
        ble_scan_duration_s: 8,
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as { ble_max_connections: number; ble_hold_ms: number };
    assert.equal(cfgJson.ble_max_connections, 2);
    assert.equal(cfgJson.ble_hold_ms, 1_800_000);

    // Register 30 BLE devices to verify scan handles large device counts without truncation
    const manyAddrs: string[] = [];
    for (let i = 1; i <= 30; i++) {
      const hex = i.toString(16).padStart(2, "0").toUpperCase();
      const addr = `DE:AD:BE:EF:00:${hex}`;
      manyAddrs.push(addr);
      const p = bleSim.createFromInput({
        template_id: i <= 3 ? "govee_h617a" : "duoco_strip",
        name: i <= 3 ? `Govee_Pool_${i}` : `Strip_Scan_${i}`,
        address: addr,
      });
      await bleSim.syncToBridge(bridge, p.address);
    }

    const bigScan = (await (
      await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: JSON.stringify({}) })
    ).json()) as { discovered: Array<{ address: string }>; message: string };
    assert.equal(bigScan.discovered.length, 30, "BLE scan must return all 30 discovered BLE devices");

    // Add 3 BLE devices (D1, D2, D3)
    const added: Array<{ id: number; bundle_id: number; address: string }> = [];
    for (let i = 0; i < 3; i++) {
      const addRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({
          name: `Pool-LED-${i + 1}`,
          address: manyAddrs[i],
          plugin_id: "govee_h617a",
          group_id: 1,
        }),
      });
      assert.equal(addRes.status, 201);
      const j = (await addRes.json()) as { device: { id: number }; bundle_id: number };
      added.push({ id: j.device.id, bundle_id: j.bundle_id, address: manyAddrs[i] });
    }

    const ctrl = async (bundleId: number, value: Record<string, unknown>) => {
      const r = await fetch(`${srv.baseUrl}/api/bundles/${bundleId}/control`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({ value }),
      });
      assert.equal(r.status, 200);
    };

    const getBridgeState = async () =>
      (await (
        await fetch(`${srv.baseUrl}/api/test-bridge/ble/peripherals`, { headers: { "X-Test-Api-Key": testKey } })
      ).json()) as Array<{ address: string; connected: boolean }>;
    const isConnected = (list: Array<{ address: string; connected: boolean }>, addr: string) =>
      Boolean(list.find((p) => p.address === addr)?.connected);

    // 1) Control D1 then D2 -> both held connected
    await ctrl(added[0].bundle_id, { on: true });
    await ctrl(added[1].bundle_id, { on: true });
    // Re-controlling D1 extends its hold without resetting its FIFO entry order
    await ctrl(added[0].bundle_id, { on: true, color: "#ff00aa" });

    let st = await getBridgeState();
    assert.equal(isConnected(st, added[0].address), true);
    assert.equal(isConnected(st, added[1].address), true);
    assert.equal(isConnected(st, added[2].address), false);

    // 2) Control D3 -> exceeds max (2), evicts D1 (longest in pool!) & keeps D2 + D3 connected
    await ctrl(added[2].bundle_id, { on: true });
    st = await getBridgeState();
    assert.equal(isConnected(st, added[0].address), false, "Longest-held D1 must be evicted when max_connections=2 is exceeded");
    assert.equal(isConnected(st, added[1].address), true, "D2 must remain connected");
    assert.equal(isConnected(st, added[2].address), true, "D3 must be connected");

    const bleStat1 = (await (
      await fetch(`${srv.baseUrl}/api/ble/status`, { headers: { Cookie: admin.cookie } })
    ).json()) as { max_connections: number; held_connections: Array<{ device_id: number }> };
    assert.equal(bleStat1.max_connections, 2);
    assert.deepEqual(
      bleStat1.held_connections.map((h) => h.device_id),
      [added[1].id, added[2].id],
    );

    // 3) Re-controlling evicted D1 reconnects it seamlessly and evicts D2 (now longest in pool)
    await ctrl(added[0].bundle_id, { on: false });
    st = await getBridgeState();
    assert.equal(isConnected(st, added[0].address), true, "Evicted D1 must reconnect cleanly on next command");
    assert.equal(isConnected(st, added[1].address), false, "D2 (now oldest in pool) must be evicted");
    assert.equal(isConnected(st, added[2].address), true, "D3 must stay connected");
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await srv.stop();
  }
});

test("formatBluezError extracts stdout BlueZ connect causes and identifies retryable BLE connection errors", () => {
  // bluetoothctl puts real failure reasons on stdout while err.message only says 'Command failed: bluetoothctl connect ...'
  const leAbortErr = Object.assign(new Error("Command failed: bluetoothctl connect BE:16:A2:00:0F:6D"), {
    stdout: "Attempting to connect to BE:16:A2:00:0F:6D\nFailed to connect: org.bluez.Error.Failed le-connection-abort-by-local\n",
    stderr: "",
  });
  const parsedAbort = formatBluezError(leAbortErr, "Fallback");
  assert.equal(parsedAbort.code, "BLE_CONNECT_FAILED");
  assert.equal(parsedAbort.error.includes("le-connection-abort"), true);
  assert.equal(parsedAbort.error.includes("Command failed:"), false);
  assert.equal(shouldRetryBleConnect(parsedAbort.code), true);

  const pageTimeoutErr = Object.assign(new Error("Command failed: bluetoothctl connect BE:16:A2:00:0F:6D"), {
    stdout: "Failed to connect: org.bluez.Error.Failed br-connection-page-timeout\n",
    stderr: "",
  });
  const parsedTimeout = formatBluezError(pageTimeoutErr, "Fallback");
  assert.equal(parsedTimeout.code, "TIMEOUT");
  assert.equal(parsedTimeout.error.includes("Page-Timeout"), true);
  assert.equal(shouldRetryBleConnect(parsedTimeout.code), true);

  const alreadyConnErr = Object.assign(new Error("Command failed: busctl call ..."), {
    stdout: "",
    stderr: "Call failed: org.bluez.Error.AlreadyConnected Already Connected",
  });
  assert.equal(formatBluezError(alreadyConnErr, "Fallback").code, "ALREADY_CONNECTED");
  assert.equal(shouldRetryBleConnect("ALREADY_CONNECTED"), false);

  const busyErr = Object.assign(new Error("Command failed: bluetoothctl connect BE:16:A2:00:0F:6D"), {
    stdout: "Failed to connect: org.bluez.Error.InProgress Operation already in progress",
    stderr: "",
  });
  assert.equal(formatBluezError(busyErr, "Fallback").code, "BLE_BUSY");
  assert.equal(shouldRetryBleConnect("BLE_BUSY"), true);

  const notAvailErr = Object.assign(new Error("Command failed: bluetoothctl connect BE:16:A2:00:0F:6D"), {
    stdout: "Device BE:16:A2:00:0F:6D not available",
    stderr: "",
  });
  assert.equal(formatBluezError(notAvailErr, "Fallback").code, "NOT_IN_RANGE");

  const bareCmdFailed = Object.assign(new Error("Command failed: bluetoothctl connect BE:16:A2:00:0F:6D"), {
    stdout: "",
    stderr: "",
  });
  assert.equal(formatBluezError(bareCmdFailed, "BLE-Verbindung zu BE:16:A2:00:0F:6D fehlgeschlagen.").error, "BLE-Verbindung zu BE:16:A2:00:0F:6D fehlgeschlagen.");
});


