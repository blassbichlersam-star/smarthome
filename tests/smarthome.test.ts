import assert from "node:assert/strict";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { loadBoards, validatePins } from "../server/boards.js";
import { decodeBleValue, encodeBleValue, matchPlugin } from "../server/ble.js";
import { clean, toPins, validOptions } from "../server/bundles.js";
import { generateMicrocontrollerFirmware } from "../server/firmware.js";
import { InMemoryStore, resolveStartupAdminPassword, verifyPassword } from "../server/store.js";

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
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const res = spawnSync(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: "production", SMARTHOME_ADMIN_PASSWORD: "", PORT: "0" },
    encoding: "utf8",
    timeout: 8000,
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /SICHERHEITSFEHLER/);
});

test("workspace contains pure SmartHome app only without simulator apps or hardcoded passwords", () => {
  assert.equal(fs.existsSync(path.resolve(process.cwd(), "test-suite")), false, "test-suite must be completely removed");
  assert.equal(fs.existsSync(path.resolve(process.cwd(), "device-app")), false, "device-app must be completely removed");
  assert.equal(fs.existsSync(path.resolve(process.cwd(), "server", "virtual-hub.ts")), false, "virtual-hub.ts must be completely removed");

  const pkg = fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8");
  assert.equal(pkg.includes("test-suite"), false);
  assert.equal(pkg.includes("device-app"), false);
  assert.equal(pkg.includes("start:test-instance"), false);

  const publicDir = path.resolve(process.cwd(), "public");
  const files = ["index.html", "app.js", "board-editor.js", "webserial-mcu.js", "icons.js", "style.css"];
  for (const f of files) {
    const content = fs.readFileSync(path.join(publicDir, f), "utf8");
    assert.equal(content.includes("admin123456"), false, `${f} must not hardcode demo admin password`);
    assert.equal(content.includes("user12345678"), false, `${f} must not hardcode demo user password`);
    assert.equal(content.includes("/api/admin/sim"), false, `${f} must not reference sim routes`);
    assert.equal(content.includes("/api/test-bridge"), false, `${f} must not reference test-bridge routes`);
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

test("UI exposes Geräte tab, edge resize + push + FLIP animations, Web BLE, Web Serial USB flasher, and explicit editor draft save", () => {
  const publicDir = path.resolve(process.cwd(), "public");
  const editorJs = fs.readFileSync(path.join(publicDir, "board-editor.js"), "utf8");
  const webSerialJs = fs.readFileSync(path.join(publicDir, "webserial-mcu.js"), "utf8");
  const appJs = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

  // Board editor: no overlays + explicit device save draft workflow
  assert.equal(editorJs.includes("beNewDev"), false, "board-editor.js must not include device-add overlay");
  assert.equal(editorJs.includes("beDevices"), false, "board-editor.js must not include device-list overlay");
  assert.equal(editorJs.includes("beSaveDeviceBtn"), true);
  assert.equal(editorJs.includes("beDraftBar"), true);
  assert.equal(editorJs.includes("commitDraftPins"), true);
  assert.equal(editorJs.includes("isDirty"), true);

  // Web Serial client flasher & detection
  assert.equal(webSerialJs.includes("detectUsbMcu"), true);
  assert.equal(webSerialJs.includes("flashFirmwareBin"), true);
  assert.equal(webSerialJs.includes("provisionSerialConfig"), true);
  assert.equal(webSerialJs.includes("window.SHWebSerial"), true);
  assert.equal(fs.existsSync(path.join(publicDir, "vendor", "esptool.mjs")), true);

  // App: Geräte tab, real Web BLE, Web Serial UI, edge resize & push + FLIP
  assert.equal(appJs.includes('view.type === "devices"'), true);
  assert.equal(appJs.includes("openDeviceConfigModal"), true);
  assert.equal(appJs.includes("openMcuFlashModal"), true);
  assert.equal(appJs.includes("connectWebBluetoothDevice"), true);
  assert.equal(appJs.includes("WEB_BLE_OPTIONAL_SERVICES"), true);
  assert.equal(appJs.includes("buildSecureContextNotice"), true);
  assert.equal(appJs.includes("BLE-Geräte über Server scannen"), true);
  assert.equal(appJs.includes("Im WLAN & am Server suchen"), true);
  assert.equal(appJs.includes("resolveGridPush"), true);
  assert.equal(appJs.includes("animateGridLayout"), true);
  assert.equal(appJs.includes("startResize"), true);
  assert.equal(appJs.includes("data-resize"), true);

  assert.equal(css.includes(".resize-h"), true);
  assert.equal(css.includes(".grid-preview"), true);
  assert.equal(css.includes(".be-draft-bar"), true);
});

test("firmware generator creates valid C++ sketch matching /ws/device protocol", () => {
  const fw = generateMicrocontrollerFirmware({
    device: {
      id: 7,
      device_uid: "uid-7",
      name: "Flur ESP32",
      kind: "microcontroller",
      device_type: "microcontroller",
      manufacturer: "Espressif",
      model: "ESP32 DevKit",
      connection_type: "websocket",
      status: "offline",
      online: false,
      group_id: 2,
      secondary_group_id: null,
      address: "192.168.178.40",
      address_type: "ip",
      capabilities: ["gpio", "pwm"],
      supported_protocols: ["websocket", "wifi", "usb", "serial"],
      connection: {},
      board_id: "esp32-devkit-30",
      variant: "a",
      pins: [{ gpio: 4, function: "pwm_out", label: "LED" }],
    },
    token: "7.secretToken123",
    serverWsUrl: "ws://192.168.178.10:3000/ws/device",
    wifiSsid: "MeinWLAN",
    wifiPass: "SuperGeheimWLAN",
    boardName: "ESP32 DevKit",
    chip: "ESP32",
  });

  assert.equal(fw.filename, "smarthome-flur-esp32.ino");
  assert.ok(fw.code.includes('doc["proto"] = 1;'));
  assert.ok(fw.code.includes('item["mode"]'));
  assert.ok(fw.code.includes('String wifiSsid = "MeinWLAN";'));
  assert.ok(fw.code.includes('String devToken = "7.secretToken123";'));
  assert.ok(fw.code.includes("SMARTHOME_INFO"));
  assert.ok(fw.code.includes("SMARTHOME_CFG"));
  assert.ok(fw.serial_provisioning.startsWith("SMARTHOME_CFG "));
});

test("end-to-end production flow: setup, groups WS refresh, Web BLE browser sync, MCU pins + firmware + /ws/device live sync", async () => {
  const srv = await startEphemeralServer({
    SMARTHOME_ADMIN_PASSWORD: "",
  });

  let uiWs: WebSocket | null = null;
  let devWs: WebSocket | null = null;

  try {
    const cfgRes = await fetch(`${srv.baseUrl}/api/auth/config`);
    const cfg = (await cfgRes.json()) as { setupRequired: boolean; instanceMode?: string };
    assert.equal(cfg.setupRequired, true);
    assert.equal(cfg.instanceMode, undefined);

    // First-run setup creates admin and locks setup afterwards
    const setupRes = await fetch(`${srv.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "hausadmin", password: "SicheresHausPasswort!2026" }),
    });
    assert.equal(setupRes.status, 201);
    const setupAgain = await fetch(`${srv.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "hacker", password: "SicheresHausPasswort!2026" }),
    });
    assert.equal(setupAgain.status, 403);

    const admin = await loginAs(srv.baseUrl, "hausadmin", "SicheresHausPasswort!2026");
    const hdrs = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

    // Simulation and test-bridge routes do not exist (404)
    for (const p of ["/api/test-bridge/health", "/api/admin/usb/simulate", "/api/admin/sim/1/online"]) {
      const r = await fetch(`${srv.baseUrl}${p}`, {
        method: p.includes("health") ? "GET" : "POST",
        headers: { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf },
      });
      assert.equal(r.status, 404, `${p} must not exist`);
    }

    // Open UI WebSocket before creating groups to verify live refresh
    uiWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ui`, {
      headers: { Cookie: admin.cookie, Origin: srv.baseUrl },
    });
    const uiMessages: Array<Record<string, unknown>> = [];
    uiWs.on("message", (raw) => {
      try {
        uiMessages.push(JSON.parse(raw.toString()));
      } catch {
        // ignore
      }
    });
    await new Promise<void>((resolve) => uiWs!.once("open", resolve));
    await new Promise((r) => setTimeout(r, 100));
    const initialSnapshots = uiMessages.filter((m) => m.type === "snapshot").length;

    // Create two groups: Wohnzimmer & Flur -> must trigger hub.refresh() snapshot & appear in /api/me
    const g1Res = await fetch(`${srv.baseUrl}/api/admin/groups`, { method: "POST", headers: hdrs, body: JSON.stringify({ name: "Wohnzimmer" }) });
    const g2Res = await fetch(`${srv.baseUrl}/api/admin/groups`, { method: "POST", headers: hdrs, body: JSON.stringify({ name: "Flur" }) });
    const gidWohn = ((await g1Res.json()) as { id: number }).id;
    const gidFlur = ((await g2Res.json()) as { id: number }).id;

    await new Promise((r) => setTimeout(r, 150));
    const afterSnapshots = uiMessages.filter((m) => m.type === "snapshot").length;
    assert.ok(afterSnapshots > initialSnapshots, "POST /api/admin/groups must broadcast snapshot refresh");

    const meRes = (await (await fetch(`${srv.baseUrl}/api/me`, { headers: { Cookie: admin.cookie } })).json()) as {
      groups: Array<{ id: number; name: string }>;
    };
    assert.ok(meRes.groups.some((g) => g.id === gidWohn && g.name === "Wohnzimmer"));
    assert.ok(meRes.groups.some((g) => g.id === gidFlur && g.name === "Flur"));

    // Limited user with RBAC access only to Wohnzimmer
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

    // 1) Browser Web BLE onboarding + live browser-sync across dual groups
    const createBleRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Klima-Dual",
        address: "AA:BB:CC:11:22:33",
        plugin_id: "xiaomi_atc_env",
        group_id: gidWohn,
        secondary_group_id: gidFlur,
        browser_connected: true,
      }),
    });
    assert.equal(createBleRes.status, 201);
    const createdBle = (await createBleRes.json()) as { device: { id: number }; bundle_id: number };

    const bleSyncRes = await fetch(`${srv.baseUrl}/api/admin/devices/${createdBle.device.id}/ble/browser-sync`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ online: true, last_hex: "9209", state: { value: "24.5 °C" } }),
    });
    assert.equal(bleSyncRes.status, 200);

    const dFlurAfter = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; state: { value: unknown }; online: boolean }>;
    };
    const flurBle = dFlurAfter.bundles.find((b) => b.id === createdBle.bundle_id);
    assert.equal(flurBle?.online, true);
    assert.equal(flurBle?.state?.value, "24.5 °C");

    // 2) Microcontroller protocol check + creation + explicit pin save + firmware download + real /ws/device connection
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

    const goodMcuRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "ESP-Flur-Wohn",
        board_id: "esp32-devkit-30",
        connection_type: "websocket",
        address: "192.168.178.99",
        mac: "24:6F:28:11:22:33",
        group_id: gidWohn,
        secondary_group_id: gidFlur,
      }),
    });
    assert.equal(goodMcuRes.status, 201);
    const createdMcu = (await goodMcuRes.json()) as { device: { id: number }; token: string };
    assert.ok(createdMcu.token);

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

    // Firmware API + .ino download
    const fwJsonRes = await fetch(`${srv.baseUrl}/api/admin/devices/${createdMcu.device.id}/firmware`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ wifi_ssid: "TestWLAN", wifi_pass: "WLANPasswort123", issue_token: false }),
    });
    assert.equal(fwJsonRes.status, 200);
    const fwJson = (await fwJsonRes.json()) as { filename: string; code: string; serial_provisioning: string };
    assert.ok(fwJson.code.includes("TestWLAN"));
    assert.ok(fwJson.serial_provisioning.includes("SMARTHOME_CFG"));

    const fwDlRes = await fetch(`${srv.baseUrl}/api/admin/devices/${createdMcu.device.id}/firmware/download?wifi_ssid=TestWLAN`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(fwDlRes.status, 200);
    const fwText = await fwDlRes.text();
    assert.ok(fwText.includes('doc["proto"] = 1;'));

    // Refresh device token after firmware download issued a new one
    const tokRes = (await (
      await fetch(`${srv.baseUrl}/api/admin/devices/${createdMcu.device.id}/token`, { method: "POST", headers: hdrs })
    ).json()) as { token: string };

    // Connect real hardware WebSocket (/ws/device)
    const devMsgs: Array<Record<string, unknown>> = [];
    devWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/device`, {
      headers: { Authorization: `Bearer ${tokRes.token}` },
    });
    devWs.on("message", (raw) => {
      try {
        devMsgs.push(JSON.parse(raw.toString()));
      } catch {
        // ignore
      }
    });
    await new Promise<void>((resolve) => devWs!.once("open", resolve));
    devWs.send(JSON.stringify({ t: "hello", proto: 1, mac: "24:6F:28:11:22:33", chip: "ESP32", fw: "1.2.0" }));
    await new Promise((r) => setTimeout(r, 150));

    assert.ok(devMsgs.some((m) => m.t === "config"), "Device must receive initial config packet on hello");

    // RBAC + live control via limited user1
    const u1 = await loginAs(srv.baseUrl, "user1", "UserPasswort!2026");
    const u1Flur = await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: u1.cookie } });
    assert.equal(u1Flur.status, 403);

    const u1Wohn = (await (await fetch(`${srv.baseUrl}/api/groups/${gidWohn}/dashboard`, { headers: { Cookie: u1.cookie } })).json()) as {
      bundles: Array<{ id: number; type: string }>;
    };
    const mcuBundle = u1Wohn.bundles.find((b) => b.type === "switch");
    assert.ok(mcuBundle);

    const u1Ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ui`, {
      headers: { Cookie: u1.cookie, Origin: srv.baseUrl },
    });
    await new Promise<void>((resolve) => u1Ws.once("open", resolve));
    u1Ws.send(JSON.stringify({ type: "set", bundle_id: mcuBundle.id, value: { on: true }, req_id: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    u1Ws.close();

    assert.ok(
      devMsgs.some(
        (m) =>
          m.t === "set" &&
          Array.isArray(m.bundle) &&
          (m.bundle as Array<{ pin: number; v: number }>).some((p) => p.pin === 4 && p.v === 255),
      ),
      "Device must receive GPIO 4 = 255",
    );

    const flurCheck = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; state: { on?: boolean }; online: boolean }>;
    };
    const flurSwitch = flurCheck.bundles.find((b) => b.id === mcuBundle.id);
    assert.equal(flurSwitch?.state?.on, true);
    assert.equal(flurSwitch?.online, true);

    // Close device WebSocket -> both groups show offline immediately
    devWs.close();
    await new Promise((r) => setTimeout(r, 150));
    const flurOffline = (await (await fetch(`${srv.baseUrl}/api/groups/${gidFlur}/dashboard`, { headers: { Cookie: admin.cookie } })).json()) as {
      bundles: Array<{ id: number; online: boolean }>;
    };
    assert.equal(flurOffline.bundles.find((b) => b.id === mcuBundle.id)?.online, false);
  } finally {
    try {
      uiWs?.close();
    } catch {
      // ignore
    }
    try {
      devWs?.close();
    } catch {
      // ignore
    }
    await srv.stop();
  }
});

test("Linux curl installer endpoint and bundle archive serve valid SmartHome-only package without device-app or secrets", async () => {
  const srv = await startEphemeralServer({
    SMARTHOME_ADMIN_PASSWORD: "",
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-bundle-"));
  try {
    // Removed device-app routes must stay unavailable
    const removedRes = await fetch(`${srv.baseUrl}/api/device-app/state`);
    assert.equal(removedRes.status, 404);

    const syntax = spawnSync("bash", ["-n", path.resolve(process.cwd(), "install.sh")], { encoding: "utf8" });
    assert.equal(syntax.status, 0, `install.sh bash syntax check failed: ${syntax.stderr}`);

    const shRes = await fetch(`${srv.baseUrl}/install.sh`, {
      headers: { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "smarthome.example.org" },
    });
    assert.equal(shRes.status, 200);
    assert.match(shRes.headers.get("content-type") || "", /shellscript/);
    const shBody = await shRes.text();
    assert.match(shBody, /DEFAULT_BUNDLE_URL="https:\/\/smarthome\.example\.org\/api\/install\/bundle\.tar\.gz"/);
    assert.equal(shBody.includes("device-app"), false, "install.sh must not reference device-app");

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
    assert.ok(files.includes("install.sh"));
    assert.equal(
      files.some((f) => f.startsWith("device-app/") || f.includes("virtual-hub") || f === ".env" || f.startsWith("node_modules/") || f.startsWith("data/")),
      false,
      "bundle.tar.gz must exclude device-app, virtual-hub, secrets, node_modules, and data",
    );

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
    assert.equal(fs.existsSync(path.join(installDir, "device-app")), false, "device-app must not be installed");
    assert.equal(fs.existsSync(envFile), true);
    const envTxt = fs.readFileSync(envFile, "utf8");
    assert.match(envTxt, /PORT=3099/);
    assert.equal(envTxt.includes("SMARTHOME_INSTANCE"), false);
    const npmCalls = fs.readFileSync(npmLog, "utf8");
    assert.match(npmCalls, /install --omit=dev/);
    assert.match(npmCalls, /run build/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await srv.stop();
  }
});

test("HTTPS listener serves UI/API alongside HTTP and microcontroller WLAN/server discovery responds cleanly", async () => {
  const httpsPort = 43000 + Math.floor(Math.random() * 10000);
  const srv = await startEphemeralServer({
    SMARTHOME_ADMIN_PASSWORD: "",
    SMARTHOME_HTTPS_PORT: String(httpsPort),
  });

  try {
    // Wait briefly in case openssl cert generation finishes right after HTTP listen
    let cfg: { setupRequired: boolean; httpsEnabled?: boolean; httpsPort?: number | null } = { setupRequired: false };
    for (let i = 0; i < 15; i++) {
      cfg = (await (await fetch(`${srv.baseUrl}/api/auth/config`)).json()) as typeof cfg;
      if (cfg.httpsEnabled) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(cfg.httpsEnabled, true);
    assert.equal(cfg.httpsPort, httpsPort);

    const httpsBody = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = https.get(
        `https://127.0.0.1:${httpsPort}/api/auth/config`,
        { rejectUnauthorized: false },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode || 0, body: data }));
        },
      );
      req.on("error", reject);
    });
    assert.equal(httpsBody.status, 200);
    const httpsCfg = JSON.parse(httpsBody.body) as { httpsEnabled?: boolean; httpsPort?: number | null };
    assert.equal(httpsCfg.httpsEnabled, true);
    assert.equal(httpsCfg.httpsPort, httpsPort);

    const setupRes = await fetch(`${srv.baseUrl}/api/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "admin", password: "SicheresHausPasswort!2026" }),
    });
    assert.equal(setupRes.status, 201);
    const admin = await loginAs(srv.baseUrl, "admin", "SicheresHausPasswort!2026");

    const mcuDisc = await fetch(`${srv.baseUrl}/api/discovery/microcontrollers`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(mcuDisc.status, 200);
    const mcuJson = (await mcuDisc.json()) as { available: boolean; items: unknown[] };
    assert.equal(typeof mcuJson.available, "boolean");
    assert.equal(Array.isArray(mcuJson.items), true);
  } finally {
    await srv.stop();
  }
});


