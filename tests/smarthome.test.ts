import assert from "node:assert/strict";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { loadBoards, validatePins } from "../server/boards.js";
import { decodeBleValue, encodeBleValue, matchPlugin } from "../server/ble.js";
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

test("production startup rejects missing, short, or default admin passwords", () => {
  assert.throws(() => resolveStartupAdminPassword({ NODE_ENV: "production" }), /SICHERHEITSFEHLER/);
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
});

test("server process aborts cleanly in production without SMARTHOME_ADMIN_PASSWORD", () => {
  const res = spawnSync("npx", ["tsx", "server/index.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: "production", SMARTHOME_ADMIN_PASSWORD: "", PORT: "0" },
    encoding: "utf8",
    timeout: 8000,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /SICHERHEITSFEHLER/);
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

test("board definitions include ESP32, ESP8266, Arduino, Raspberry Pi Pico, and STM32 with honest protocols", () => {
  const boards = loadBoards();
  for (const id of [
    "esp32-devkit-30",
    "esp32-wroom-d1-mini",
    "esp32s3-devkitc-1",
    "esp32s3-xiao",
    "esp32c3-supermini",
    "esp32c3-xiao",
    "esp32c6-xiao",
    "esp32s2-mini",
    "esp8266-nodemcu",
    "esp8266-d1-mini",
    "m5stack-atom-lite",
    "arduino-uno",
    "arduino-uno-r4-wifi",
    "arduino-nano",
    "arduino-nano-esp32",
    "arduino-mega-2560",
    "rpi-pico",
    "rpi-pico-w",
    "rpi-pico-2",
    "rpi-pico-2-w",
    "stm32-blackpill-f411",
  ]) {
    assert.ok(boards[id], `Board ${id} must exist`);
  }

  assert.equal(boards["arduino-uno"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["arduino-uno"].supported_protocols?.includes("ble"), false);
  assert.equal(boards["arduino-uno-r4-wifi"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["arduino-uno-r4-wifi"].supported_protocols?.includes("ble"), true);
  assert.equal(boards["arduino-mega-2560"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["esp8266-nodemcu"].supported_protocols?.includes("ble"), false);
  assert.equal(boards["esp8266-nodemcu"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["esp8266-d1-mini"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["rpi-pico"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["rpi-pico-w"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["rpi-pico-2"].supported_protocols?.includes("wifi"), false);
  assert.equal(boards["rpi-pico-2-w"].supported_protocols?.includes("wifi"), true);
  assert.equal(boards["rpi-pico-2-w"].supported_protocols?.includes("ble"), true);
  assert.equal(boards["stm32-blackpill-f411"].supported_protocols?.includes("wifi"), false);

  // GPIO 34 is input_only on classic ESP32 -> pwm_out must fail
  const bad = validatePins(boards["esp32-devkit-30"], "a", [{ gpio: 34, function: "pwm_out" }]);
  assert.ok(bad.length > 0);
  const good = validatePins(boards["esp32-devkit-30"], "a", [{ gpio: 4, function: "pwm_out", label: "Licht" }]);
  assert.equal(good.length, 0);
  const megaPwm = validatePins(boards["arduino-mega-2560"], "a", [{ gpio: 44, function: "pwm_out", label: "LED" }]);
  assert.equal(megaPwm.length, 0);
});

test("BLE codecs and plugin matching support multiple formats, LED strips, and manufacturers", () => {
  assert.equal(decodeBleValue(encodeBleValue(2350, "int16le"), "int16le"), 2350);
  assert.equal(decodeBleValue(encodeBleValue(5120, "uint16le"), "uint16le"), 5120);
  assert.equal(decodeBleValue(encodeBleValue("HalloBLE", "utf8"), "utf8"), "HalloBLE");
  assert.equal(decodeBleValue(encodeBleValue(42, "uint8"), "uint8"), 42);
  assert.deepEqual(JSON.parse(String(decodeBleValue(encodeBleValue({ temp: 21 }, "json"), "json"))), { temp: 21 });

  assert.equal(matchPlugin({ address: "11:22:33:44:55:66", name: "Govee_H617A", rssi: -55 }).id, "govee_h617a");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:70", name: "Govee_H619A", rssi: -52 }).id, "govee_rgbw");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:71", name: "LEDnetWF_Zengge", rssi: -54 }).id, "magichome_zengge");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:72", name: "Tuya_Strip_01", rssi: -58 }).id, "tuya_ble_strip");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:73", name: "Yeelight_Strip_01", rssi: -56 }).id, "yeelight_ble");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:74", name: "BLE_Dimmer_01", rssi: -60 }).id, "ble_dimmer");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:75", name: "Smart_Lock_01", rssi: -62 }).id, "ble_smart_lock");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:76", name: "Curtain_Cover_01", rssi: -64 }).id, "ble_curtain_cover");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:67", name: "ATC_214490", rssi: -60 }).id, "xiaomi_atc_env");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:68", name: "SBBT-002C", rssi: -68 }).id, "shelly_blu");
  assert.equal(matchPlugin({ address: "11:22:33:44:55:69", name: "CustomUnknown", rssi: -70 }).id, "generic_gatt");

  const goveeRgbw = matchPlugin({ address: "11:22:33:44:55:70", name: "Govee_H619A", rssi: -50 });
  const encodedRgbw = goveeRgbw.encode({ on: true, color: "#22ff44", brightness: 80, white: 25 }, "hex");
  const decodedRgbw = goveeRgbw.decode?.(encodedRgbw.packetsHex[0], "hex");
  assert.equal(decodedRgbw?.on, true);
  assert.equal(decodedRgbw?.brightness, 80);
  assert.equal(decodedRgbw?.color, "#22ff44");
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

test("companion device-app creates virtual BLE & MCU LED strips that pair with Smarthome and sync live ON/OFF state", async () => {
  const prod = await startEphemeralServer({
    SMARTHOME_INSTANCE: "production",
    SMARTHOME_ADMIN_PASSWORD: "",
  });

  try {
    // 1) Companion app static HTML and catalog work cleanly, initial state is empty
    const htmlRes = await fetch(`${prod.baseUrl}/device-app/`);
    assert.equal(htmlRes.status, 200);
    const htmlBody = await htmlRes.text();
    assert.match(htmlBody, /Virtuelle Hardware/);

    const catRes = await fetch(`${prod.baseUrl}/api/device-app/catalog`);
    assert.equal(catRes.status, 200);
    const catalog = (await catRes.json()) as { boards: Array<{ id: string }>; ble_plugins: Array<{ id: string }> };
    assert.ok(catalog.boards.some((b) => b.id === "esp32-wroom-d1-mini"));
    assert.ok(catalog.ble_plugins.some((p) => p.id === "govee_rgbw"));

    const initState = (await (await fetch(`${prod.baseUrl}/api/device-app/state`)).json()) as {
      ble: unknown[];
      mcu: unknown[];
    };
    assert.equal(initState.ble.length, 0);
    assert.equal(initState.mcu.length, 0);

    // 2) Setup Smarthome admin & create a group
    const setupRes = await fetch(`${prod.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "admin", password: "SicheresProduktionsPasswort!2026" }),
    });
    assert.equal(setupRes.status, 201);
    const admin = await loginAs(prod.baseUrl, "admin", "SicheresProduktionsPasswort!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    const gRes = await fetch(`${prod.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Wohnzimmer" }),
    });
    const gid = ((await gRes.json()) as { id: number }).id;

    // 3) Create BLE LED strip in the companion app
    const createBleApp = await fetch(`${prod.baseUrl}/api/device-app/ble`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plugin_id: "govee_rgbw", name: "Sofa-LED-Streifen" }),
    });
    assert.equal(createBleApp.status, 201);
    const bleCreated = (await createBleApp.json()) as {
      device: { id: string; address: string; is_on: boolean };
    };
    assert.equal(bleCreated.device.is_on, false);

    // 4) Scan & pair BLE LED strip inside Smarthome
    const scanRes = await fetch(`${prod.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs });
    assert.equal(scanRes.status, 200);
    const scanJson = (await scanRes.json()) as { discovered: Array<{ address: string }> };
    assert.ok(scanJson.discovered.some((x) => x.address === bleCreated.device.address));

    const probeRes = await fetch(`${prod.baseUrl}/api/ble/probe`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ address: bleCreated.device.address }),
    });
    assert.equal(probeRes.status, 200);

    const addBleRes = await fetch(`${prod.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Sofa-LED-Streifen",
        address: bleCreated.device.address,
        plugin_id: "govee_rgbw",
        group_id: gid,
      }),
    });
    assert.equal(addBleRes.status, 201);
    const pairedBle = (await addBleRes.json()) as { bundle_id: number };

    // 5) Create virtual MCU + RGB LED strip in the companion app, discover & pair in Smarthome
    const createMcuApp = await fetch(`${prod.baseUrl}/api/device-app/mcu`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        board_id: "esp32-wroom-d1-mini",
        connection_type: "websocket",
        attachment_kind: "led_strip_rgb",
        name: "Regal-ESP32",
      }),
    });
    assert.equal(createMcuApp.status, 201);
    const mcuCreated = (await createMcuApp.json()) as {
      device: { id: string; address: string; mac: string; is_on: boolean };
    };
    assert.equal(mcuCreated.device.is_on, false);

    const discMcuRes = await fetch(`${prod.baseUrl}/api/discovery/microcontrollers`, { headers: { Cookie: admin.cookie } });
    const discMcu = (await discMcuRes.json()) as { items: Array<{ id: string; address: string }> };
    assert.ok(discMcu.items.some((m) => m.id === mcuCreated.device.id));

    const addMcuRes = await fetch(`${prod.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Regal-ESP32",
        board_id: "esp32-wroom-d1-mini",
        connection_type: "websocket",
        address: mcuCreated.device.address,
        mac: mcuCreated.device.mac,
        group_id: gid,
      }),
    });
    assert.equal(addMcuRes.status, 201);

    const dash = (await (await fetch(`${prod.baseUrl}/api/groups/${gid}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; name: string; type: string }>;
    };
    const mcuRgbBundle = dash.bundles.find((b) => b.name.includes("Regal-ESP32"));
    assert.ok(mcuRgbBundle, "MCU auto-wired LED strip bundle should appear in dashboard");

    // 6) Connect both /ws/ui and /ws/device-app, switch both LED strips ON and OFF, verify live sync in companion app
    const appWs = new WebSocket(`ws://127.0.0.1:${prod.port}/ws/device-app`, {
      headers: { Origin: prod.baseUrl },
    });
    await new Promise<void>((resolve) => appWs.once("open", resolve));

    const uiWs = new WebSocket(`ws://127.0.0.1:${prod.port}/ws/ui`, {
      headers: { Cookie: admin.cookie, Origin: prod.baseUrl },
    });
    await new Promise<void>((resolve) => uiWs.once("open", resolve));

    uiWs.send(JSON.stringify({ type: "set", bundle_id: pairedBle.bundle_id, value: { on: true, color: "#00ff88", brightness: 75, white: 20 }, req_id: 1 }));
    uiWs.send(JSON.stringify({ type: "set", bundle_id: mcuRgbBundle.id, value: { on: true, color: "#3366ff", brightness: 80 }, req_id: 2 }));
    await new Promise((r) => setTimeout(r, 200));

    const stateOn = (await (await fetch(`${prod.baseUrl}/api/device-app/state`)).json()) as {
      ble: Array<{ address: string; is_on: boolean; color: string; brightness: number; paired: boolean }>;
      mcu: Array<{ id: string; is_on: boolean; color: string; brightness: number; pin_states: Record<number, number>; paired: boolean }>;
    };
    const bleOn = stateOn.ble.find((d) => d.address === bleCreated.device.address);
    const mcuOn = stateOn.mcu.find((d) => d.id === mcuCreated.device.id);
    assert.equal(bleOn?.paired, true);
    assert.equal(bleOn?.is_on, true);
    assert.equal(bleOn?.color, "#00ff88");
    assert.equal(bleOn?.brightness, 75);

    assert.equal(mcuOn?.paired, true);
    assert.equal(mcuOn?.is_on, true);
    assert.equal(mcuOn?.color, "#3366ff");
    assert.equal(mcuOn?.brightness, 80);
    assert.ok(Object.values(mcuOn?.pin_states || {}).some((v) => v > 0), "MCU PWM pins must be active");

    // Switch both OFF in Smarthome and verify companion app immediately shows AUS (is_on: false)
    uiWs.send(JSON.stringify({ type: "set", bundle_id: pairedBle.bundle_id, value: { on: false }, req_id: 3 }));
    uiWs.send(JSON.stringify({ type: "set", bundle_id: mcuRgbBundle.id, value: { on: false }, req_id: 4 }));
    await new Promise((r) => setTimeout(r, 200));

    const stateOff = (await (await fetch(`${prod.baseUrl}/api/device-app/state`)).json()) as {
      ble: Array<{ address: string; is_on: boolean }>;
      mcu: Array<{ id: string; is_on: boolean; pin_states: Record<number, number> }>;
    };
    assert.equal(stateOff.ble.find((d) => d.address === bleCreated.device.address)?.is_on, false);
    assert.equal(stateOff.mcu.find((d) => d.id === mcuCreated.device.id)?.is_on, false);

    uiWs.close();
    appWs.close();
  } finally {
    await prod.stop();
  }
});

test("Linux curl installer endpoint and bundle archive serve valid installable package without secrets", async () => {
  const srv = await startEphemeralServer({
    SMARTHOME_INSTANCE: "production",
    SMARTHOME_ADMIN_PASSWORD: "",
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-bundle-"));
  try {
    const syntax = spawnSync("bash", ["-n", path.resolve(process.cwd(), "install.sh")], { encoding: "utf8" });
    assert.equal(syntax.status, 0, `install.sh bash syntax check failed: ${syntax.stderr}`);

    const shRes = await fetch(`${srv.baseUrl}/install.sh`, {
      headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "smarthome.example.org" },
    });
    assert.equal(shRes.status, 200);
    assert.match(shRes.headers.get("content-type") || "", /shellscript/);
    const shBody = await shRes.text();
    assert.match(shBody, /DEFAULT_BUNDLE_URL="https:\/\/smarthome\.example\.org\/api\/install\/bundle\.tar\.gz"/);

    // Unsafe Host headers must be rejected and replaced with empty string
    const badHostRes = await fetch(`${srv.baseUrl}/install.sh`, {
      headers: { "X-Forwarded-Host": 'evil.org"; rm -rf /' },
    });
    assert.equal(badHostRes.status, 200);
    const badHostBody = await badHostRes.text();
    assert.match(badHostBody, /DEFAULT_BUNDLE_URL=""/);

    const bundleRes = await fetch(`${srv.baseUrl}/api/install/bundle.tar.gz`);
    assert.equal(bundleRes.status, 200);
    assert.match(bundleRes.headers.get("content-type") || "", /gzip/);
    const tarBuf = Buffer.from(await bundleRes.arrayBuffer());
    const tarFile = path.join(tmpDir, "bundle.tar.gz");
    fs.writeFileSync(tarFile, tarBuf);

    const listProc = spawnSync("tar", ["-tzf", tarFile], { encoding: "utf8" });
    assert.equal(listProc.status, 0, listProc.stderr);
    const files = listProc.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
    assert.ok(files.includes("package.json"));
    assert.ok(files.includes("server/index.ts"));
    assert.ok(files.includes("public/index.html"));
    assert.ok(files.includes("device-app/public/index.html"));
    assert.ok(files.includes("install.sh"));
    assert.equal(files.some((f) => f === ".env" || f.startsWith("node_modules/") || f.startsWith("data/")), false);

    // Execute install.sh against ephemeral bundle URL with a stubbed npm binary to verify end-to-end file extraction & copy
    const fakeBinDir = path.join(tmpDir, "bin");
    const installDir = path.join(tmpDir, "opt-smarthome");
    const dataDir = path.join(tmpDir, "var-smarthome");
    const envFile = path.join(tmpDir, "etc-smarthome", "smarthome.env");
    fs.mkdirSync(fakeBinDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeBinDir, "npm"),
      "#!/usr/bin/env bash\nset -e\necho \"stub-npm $*\" >> \"$STUB_NPM_LOG\"\nexit 0\n",
      { mode: 0o755 },
    );
    const npmLog = path.join(tmpDir, "npm.log");
    const runInstall = spawnSync(
      "bash",
      [
        path.resolve(process.cwd(), "install.sh"),
        "--bundle-url",
        `${srv.baseUrl}/api/install/bundle.tar.gz`,
        "--dir",
        installDir,
        "--data-dir",
        dataDir,
        "--port",
        "3099",
        "--no-service",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${fakeBinDir}:${process.env.PATH || ""}`,
          SMARTHOME_ENV_FILE: envFile,
          STUB_NPM_LOG: npmLog,
        },
      },
    );
    assert.equal(runInstall.status, 0, `install.sh failed:\n${runInstall.stdout}\n${runInstall.stderr}`);
    assert.equal(fs.existsSync(path.join(installDir, "package.json")), true);
    assert.equal(fs.existsSync(path.join(installDir, "server", "index.ts")), true);
    assert.equal(fs.existsSync(path.join(installDir, "device-app", "public", "index.html")), true);
    assert.equal(fs.existsSync(envFile), true);
    const envTxt = fs.readFileSync(envFile, "utf8");
    assert.match(envTxt, /PORT=3099/);
    assert.match(envTxt, /SMARTHOME_INSTANCE=production/);
    const npmCalls = fs.readFileSync(npmLog, "utf8");
    assert.match(npmCalls, /install --omit=dev/);
    assert.match(npmCalls, /run build/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await srv.stop();
  }
});

