import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import WebSocket from "ws";
import { loadBoards } from "../server/boards.js";
import {
  autoAssignMacropadPins,
  buildMacropadFirmwareFiles,
  computeStatusLedPreview,
  normalizeMacropadController,
  stepBrightness,
  stepHueHex,
  switchMacropadProfile,
  validateMacropadConfig,
} from "../server/macropad.js";
import { createMacropadApp, resolveMacropadPaths } from "../macropad-app/server.js";
import { TestBridgeClient } from "../test-suite/bridge-client.js";
import { BleSimulatorManager } from "../test-suite/simulators/ble-sim.js";

async function startSmartHomeTestServer(envOverrides: Record<string, string> = {}) {
  const port = 34000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-mp-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "MacropadAdmin!2026",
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
  assert.equal(ready, true, `SmartHome test server failed to start on ${baseUrl}`);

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

async function loginAdmin(baseUrl: string, password = "MacropadAdmin!2026") {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "admin", password }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") || "";
  const sidMatch = setCookie.match(/sid=([^;]+)/);
  assert.ok(sidMatch);
  return { Cookie: `sid=${sidMatch[1]}`, "Content-Type": "application/json" };
}

test("macropad validation, stepping math, and standalone/plugin firmware generation", () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  assert.ok(esp32);

  // Valid direct wiring + rotary encoder
  const goodCtrl = normalizeMacropadController({
    id: "mp_test_1",
    name: "Testpad",
    board_id: "esp32-devkit-30",
    variant: "a",
    cols: 2,
    rows: 2,
    wiring_mode: "direct",
    status_led_pin: 2,
    controls: [
      { id: "k1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, layers: {}, bindings: [] },
      { id: "k2", label: "K2", kind: "button", row: 0, col: 1, pin: 14, layers: {}, bindings: [] },
      { id: "e1", label: "E1", kind: "encoder", row: 1, col: 0, pin_a: 25, pin_b: 26, pin_sw: 27, layers: {}, bindings: [] },
    ],
  });
  const okRes = validateMacropadConfig(esp32, "a", goodCtrl);
  assert.equal(okRes.valid, true, `Unexpected validation errors: ${okRes.errors.join("; ")}`);

  // Duplicate GPIO + input-only matrix row must fail
  const badMatrix = normalizeMacropadController({
    id: "mp_bad",
    name: "BadMatrix",
    board_id: "esp32-devkit-30",
    variant: "a",
    cols: 2,
    rows: 1,
    wiring_mode: "matrix",
    matrix_row_pins: [34], // GPIO 34 is input-only -> cannot drive matrix row output
    matrix_col_pins: [18, 18], // duplicate GPIO 18
    controls: [
      { id: "m1", label: "M1", kind: "button", row: 0, col: 0, matrix_row: 0, matrix_col: 0, layers: {}, bindings: [] },
    ],
  });
  const badRes = validateMacropadConfig(esp32, "a", badMatrix);
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some((e) => e.includes("34")));
  assert.ok(badRes.errors.some((e) => e.includes("18")));

  // Brightness & hue math
  assert.equal(stepBrightness(85, 30), 100);
  assert.equal(stepBrightness(10, -25), 0);
  const rotated = stepHueHex("#ff0000", 120);
  assert.equal(rotated, "#00ff00");
  const fromWhite = stepHueHex("#ffffff", 40);
  assert.notEqual(fromWhite, "#ffffff");

  // Stand-alone firmware excludes Wi-Fi / WebSocketsClient
  const standaloneFw = buildMacropadFirmwareFiles({ ...goodCtrl, plugin_connected: false }, { board: esp32 });
  assert.equal(standaloneFw.pluginEnabled, false);
  assert.equal(standaloneFw.sketchIno.includes("#define SMARTHOME_PLUGIN_ENABLED 0"), true);
  assert.equal(standaloneFw.sketchIno.includes("WebSocketsClient"), false);

  // Plugin-connected firmware enables /ws/device & macropad_event
  const pluginFw = buildMacropadFirmwareFiles(
    { ...goodCtrl, plugin_connected: true },
    { board: esp32, wifiSsid: "HomeNet", serverHost: "192.168.1.20", serverPort: 3000, deviceToken: "5.secret123" },
  );
  assert.equal(pluginFw.pluginEnabled, true);
  assert.equal(pluginFw.sketchIno.includes("#define SMARTHOME_PLUGIN_ENABLED 1"), true);
  assert.equal(pluginFw.sketchIno.includes("/ws/device"), true);
  assert.equal(pluginFw.sketchIno.includes("macropad_event"), true);
  assert.equal(pluginFw.configLine.startsWith("SMARTHOME_CFG:"), true);
});

test("profiles, 3-status LED states (incl. red error), pin conflicts, and direct ESP32 BLE LED firmware generation", () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  assert.ok(esp32);

  // 1) Multi-profile switching + 3 Status-LEDs
  const mp = normalizeMacropadController({
    id: "mp_prof_led",
    name: "Dual-Profile BLE Pad",
    board_id: "esp32-devkit-30",
    variant: "a",
    cols: 2,
    rows: 2,
    wiring_mode: "direct",
    status_leds: {
      mode: "triple_ws2812",
      ws2812_pin: 4,
      pins: [4, 22, 23],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    profiles: [
      { id: "p1", index: 0, name: "LED-Steuerung", mode: "led", color: "#0284c7", led_slot: 0 },
      { id: "p2", index: 1, name: "Makros", mode: "macro", color: "#10b981", led_slot: 1 },
    ],
    active_profile: 0,
    direct_targets: [
      {
        id: "dt_govee",
        name: "Govee Schreibtisch",
        transport: "ble_gatt",
        ble_mac: "A4:C1:38:AA:BB:CC",
        ble_protocol: "govee_h617a",
      },
      {
        id: "dt_pwm",
        name: "Lokaler Streifen",
        transport: "gpio_pwm",
        gpio_r: 19,
        gpio_g: 21,
        gpio_b: 22,
      },
    ],
    controls: [
      {
        id: "btn_led",
        label: "Licht",
        kind: "button",
        row: 0,
        col: 0,
        pin: 13,
        layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", "1"] } } },
        bindings: [
          {
            id: "b1",
            trigger: "click",
            action: "toggle",
            target_kind: "direct_led",
            direct_target_id: "dt_govee",
            profile_index: 0,
          },
        ],
      },
      {
        id: "btn_prof",
        label: "Profil 1/2",
        kind: "button",
        row: 0,
        col: 1,
        pin: 14,
        layers: { "0": { macro: { kind: "none" } } },
        bindings: [{ id: "bp", trigger: "click", action: "next_profile", target_kind: "profile" }],
      },
    ],
  });

  const valOk = validateMacropadConfig(esp32, "a", mp);
  assert.equal(valOk.valid, true, `Unexpected validation errors: ${valOk.errors.join("; ")}`);

  // Initial LED state: LED 1 active (Profil 1), LED 2 inactive, LED 3 ready
  const ledOk0 = computeStatusLedPreview(mp, "ok");
  assert.equal(ledOk0.length, 3);
  assert.equal(ledOk0[0].active, true);
  assert.equal(ledOk0[0].color, "#0284c7");
  assert.equal(ledOk0[1].active, false);

  // Switch profile -> Profile 1 (Makros): LED 2 active in green
  const pNext = switchMacropadProfile(mp);
  assert.equal(pNext, 1);
  assert.equal(mp.active_layer, 1);
  const ledOk1 = computeStatusLedPreview(mp, "ok");
  assert.equal(ledOk1[0].active, false);
  assert.equal(ledOk1[1].active, true);
  assert.equal(ledOk1[1].color, "#10b981");

  // Error signaling -> all_red lights all 3 red & blinking; led3_red_blink sets LED 3 red & preserves active profile LED
  const ledErrAll = computeStatusLedPreview(mp, "error", "BLE Timeout");
  assert.equal(ledErrAll.every((l) => l.active && l.color === "#ef4444" && l.blink), true);

  mp.status_leds.error_behavior = "led3_red_blink";
  const ledErr3 = computeStatusLedPreview(mp, "error", "BLE Timeout");
  assert.equal(ledErr3[1].active, true);
  assert.equal(ledErr3[2].active, true);
  assert.equal(ledErr3[2].color, "#ef4444");

  // 2) Pin collision on 3x GPIO Status LEDs & Direct PWM GPIO must be caught
  const clashCtrl = normalizeMacropadController({
    ...mp,
    status_leds: { ...mp.status_leds, mode: "triple_gpio", pins: [4, 22, 23] },
    // Direct target dt_pwm also uses GPIO 22 -> collision!
  });
  const valClash = validateMacropadConfig(esp32, "a", clashCtrl);
  assert.equal(valClash.valid, false);
  assert.ok(valClash.errors.some((e) => e.includes("22")));

  // 3) Direct BLE + WS2812 + Profile firmware code generation
  const fw = buildMacropadFirmwareFiles({ ...mp, plugin_connected: false }, { board: esp32 });
  assert.equal(fw.platformioIni.includes("Adafruit NeoPixel"), true);
  assert.equal(fw.sketchIno.includes("#include <BLEDevice.h>"), true);
  assert.equal(fw.sketchIno.includes("A4:C1:38:AA:BB:CC"), true);
  assert.equal(fw.sketchIno.includes("Adafruit_NeoPixel"), true);
  assert.equal(fw.sketchIno.includes("switchProfile"), true);
  assert.equal(fw.sketchIno.includes("LED_ERROR"), true);
  assert.equal(fw.sketchIno.includes("applyDirectTarget"), true);
  assert.equal(fw.sketchIno.includes("0x33, 0x01"), true);
});

test("macropad plugin is disabled by default, gates endpoints, and enables end-to-end ESP32 WS + standalone app LED control", async () => {
  const testKey = "mp-test-bridge-key";
  const srv = await startSmartHomeTestServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
  });
  const mpApp = createMacropadApp();
  const mpServer = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const mpAddr = mpServer.address() as { port: number };
  const mpUrl = `http://127.0.0.1:${mpAddr.port}`;
  const bleSim = new BleSimulatorManager();

  try {
    // 1) Disabled by default
    const cfg0 = (await (await fetch(`${srv.baseUrl}/api/auth/config`)).json()) as {
      features: { macropad_plugin: boolean };
    };
    assert.equal(cfg0.features.macropad_plugin, false);

    const hdrs = await loginAdmin(srv.baseUrl);
    const blockedStatus = await fetch(`${srv.baseUrl}/api/plugins/macropad/status`, { headers: hdrs });
    assert.equal(blockedStatus.status, 403);

    // Standalone app proxy cleanly reports disabled gate
    const appBlocked = await fetch(`${mpUrl}/api/smarthome/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: srv.baseUrl, pluginKey: "" }),
    });
    assert.equal(appBlocked.status, 403);

    // 2) Add a real simulated BLE LED strip in SmartHome test instance
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const govee = bleSim.createFromInput({
      template_id: "govee_h617a",
      name: "Govee_Schreibtisch",
      address: "A4:C1:38:44:55:66",
    });
    await bleSim.syncToBridge(bridge, govee.address);
    const addLed = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Schreibtisch-LED",
        address: govee.address,
        plugin_id: "govee_h617a",
        group_id: 1,
      }),
    });
    assert.equal(addLed.status, 201);
    const ledJson = (await addLed.json()) as { bundle_id: number };

    // 3) Admin enables optional Macropad-Plugin feature
    const enableRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableJson = (await enableRes.json()) as {
      macropad_plugin_enabled: boolean;
      macropad_plugin_key: string;
    };
    assert.equal(enableJson.macropad_plugin_enabled, true);
    assert.ok(enableJson.macropad_plugin_key);

    // Wrong key rejected even when enabled
    const badKeyRes = await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, {
      headers: { "X-Macropad-Plugin-Key": "wrong-key" },
    });
    assert.equal(badKeyRes.status, 401);

    // 4) Standalone Macropad App connects via Plugin Key and reads target LED bundle
    const connectRes = await fetch(`${mpUrl}/api/smarthome/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: srv.baseUrl, pluginKey: enableJson.macropad_plugin_key }),
    });
    assert.equal(connectRes.status, 200);
    const connectJson = (await connectRes.json()) as {
      ok: boolean;
      targets: {
        bundles: Array<{
          id: number;
          name: string;
          address?: string;
          ble_plugin?: string | null;
          ble_service_uuid?: string | null;
          ble_char_uuid?: string | null;
        }>;
      };
    };
    assert.equal(connectJson.ok, true);
    const importedTarget = connectJson.targets.bundles.find((b) => b.id === ledJson.bundle_id);
    assert.ok(importedTarget);
    assert.equal(importedTarget.address, "A4:C1:38:44:55:66");
    assert.equal(importedTarget.ble_plugin, "govee_h617a");

    // 5) Configure Macropad controller with 2 Profiles, Profile-Switch button, Button toggle (Profile 0), + Encoder
    const controller = normalizeMacropadController({
      id: "mp_desk_e2e",
      name: "Studio Macropad",
      board_id: "esp32-devkit-30",
      variant: "a",
      cols: 3,
      rows: 1,
      wiring_mode: "direct",
      status_leds: {
        mode: "triple_ws2812",
        ws2812_pin: 4,
        pins: [4, 22, 23],
        error_behavior: "all_red",
        error_color: "#ef4444",
        connecting_color: "#f59e0b",
        ok_flash_color: "#22c55e",
      },
      profiles: [
        { id: "p_led", index: 0, name: "Profil 1 · LED-Steuerung", mode: "led", color: "#0284c7", led_slot: 0 },
        { id: "p_macro", index: 1, name: "Profil 2 · Makros", mode: "macro", color: "#10b981", led_slot: 1 },
      ],
      active_profile: 0,
      plugin_connected: true,
      controls: [
        {
          id: "btn_led",
          label: "LED An/Aus",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [{ id: "b1", trigger: "click", action: "toggle", bundle_id: ledJson.bundle_id, profile_index: 0 }],
        },
        {
          id: "enc_led",
          label: "Dimmer/Farbe",
          kind: "encoder",
          row: 0,
          col: 1,
          pin_a: 25,
          pin_b: 26,
          pin_sw: 27,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [
            { id: "b2", trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue"] },
            { id: "b3", trigger: "cw", action: "mode_step", bundle_id: ledJson.bundle_id, step: 20 },
          ],
        },
        {
          id: "btn_prof",
          label: "Profil 1 / 2",
          kind: "button",
          row: 0,
          col: 2,
          pin: 18,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [{ id: "b4", trigger: "click", action: "next_profile", target_kind: "profile" }],
        },
      ],
    });

    const syncRes = await fetch(`${mpUrl}/api/smarthome/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        pluginKey: enableJson.macropad_plugin_key,
        controller,
      }),
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as { ok: boolean; device_token: string };
    assert.equal(syncJson.ok, true);
    assert.ok(syncJson.device_token);

    // 6) Physical ESP32 Macropad connects over /ws/device and sends macropad_event directly!
    const ws = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: `Bearer ${syncJson.device_token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", proto: 1, chip: "esp32", fw: "macropad-1.0.0" }));
    await new Promise((r) => setTimeout(r, 100));

    const waitAck = (cmdId: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("macropad_ack timeout")), 4000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (msg.t === "macropad_ack" && msg.cmd_id === cmdId) {
            clearTimeout(timer);
            ws.off("message", handler);
            resolve(msg);
          }
        };
        ws.on("message", handler);
      });

    // Click button -> turns LED ON
    const ack1P = waitAck("c1");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c1", control_id: "btn_led", trigger: "click" }));
    const ack1 = await ack1P;
    assert.equal(ack1.ok, true);

    const targetsAfterClick = (await (
      await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, { headers: hdrs })
    ).json()) as { bundles: Array<{ id: number; state: { on: boolean; color: string } }> };
    const ledAfterClick = targetsAfterClick.bundles.find((b) => b.id === ledJson.bundle_id);
    assert.equal(ledAfterClick?.state.on, true);

    // Switch encoder mode from brightness -> hue, then rotate CW -> updates LED color!
    const ack2P = waitAck("c2");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c2", control_id: "enc_led", trigger: "enc_press" }));
    const ack2 = await ack2P;
    assert.equal(ack2.active_encoder_mode, "hue");

    const colorBefore = ledAfterClick?.state.color;
    const ack3P = waitAck("c3");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c3", control_id: "enc_led", trigger: "cw", steps: 2 }));
    const ack3 = await ack3P;
    assert.equal(ack3.ok, true);

    const targetsAfterRotate = (await (
      await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, { headers: hdrs })
    ).json()) as { bundles: Array<{ id: number; state: { on: boolean; color: string } }> };
    const colorAfter = targetsAfterRotate.bundles.find((b) => b.id === ledJson.bundle_id)?.state.color;
    assert.notEqual(colorAfter, colorBefore);

    // Trigger profile switch button -> cycles from Profile 0 (LED) to Profile 1 (Makros)
    const ackProf1P = waitAck("c_prof1");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c_prof1", control_id: "btn_prof", trigger: "click" }));
    const ackProf1 = await ackProf1P;
    assert.equal(ackProf1.ok, true);
    assert.equal(ackProf1.active_profile, 1);

    // In Profile 1, Profile-0-only SmartHome LED toggle does NOT toggle LED state
    const ackSkipP = waitAck("c_skip");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c_skip", control_id: "btn_led", trigger: "click" }));
    const ackSkip = await ackSkipP;
    assert.equal(ackSkip.active_profile, 1);
    const targetsStillOn = (await (
      await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, { headers: hdrs })
    ).json()) as { bundles: Array<{ id: number; state: { on: boolean } }> };
    assert.equal(targetsStillOn.bundles.find((b) => b.id === ledJson.bundle_id)?.state.on, true);

    // Switch back to Profile 0 -> active_profile wraps back to 0
    const ackProf2P = waitAck("c_prof2");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c_prof2", control_id: "btn_prof", trigger: "click" }));
    const ackProf2 = await ackProf2P;
    assert.equal(ackProf2.active_profile, 0);

    // 7) Turning off the SmartHome feature gate immediately rejects subsequent WS & HTTP macropad events
    await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: false }),
    });
    const ack4P = waitAck("c4");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "c4", control_id: "btn_led", trigger: "click" }));
    const ack4 = await ack4P;
    assert.equal(ack4.ok, false);
    assert.equal(ack4.code, "MACROPAD_PLUGIN_DISABLED");

    ws.close();
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});

test("macropad standalone desktop mode, PE binary check, and SmartHome download API", async () => {
  const paths = resolveMacropadPaths();
  assert.equal(paths.isPackaged, false);
  assert.equal(fs.existsSync(paths.boardsDir), true);
  assert.equal(fs.existsSync(paths.publicDir), true);

  let shutdownCalled = false;
  const desktopApp = createMacropadApp({
    desktop: true,
    onShutdown: () => {
      shutdownCalled = true;
    },
  });
  const mpServer = desktopApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const mpPort = (mpServer.address() as { port: number }).port;
  const mpBase = `http://127.0.0.1:${mpPort}`;

  const srv = await startSmartHomeTestServer();
  try {
    const health = (await (await fetch(`${mpBase}/api/health`)).json()) as {
      ok: boolean;
      desktop: boolean;
      projects: number;
    };
    assert.equal(health.ok, true);
    assert.equal(health.desktop, true);
    assert.ok(health.projects >= 1);

    const sdRes = await fetch(`${mpBase}/api/app/shutdown`, { method: "POST" });
    assert.equal(sdRes.status, 200);
    assert.equal(shutdownCalled, true);

    // Unauthenticated download request must be rejected
    const unauth = await fetch(`${srv.baseUrl}/api/admin/macropad-app/downloads`);
    assert.equal(unauth.status, 401);

    const hdrs = await loginAdmin(srv.baseUrl);
    const dlListRes = await fetch(`${srv.baseUrl}/api/admin/macropad-app/downloads`, { headers: hdrs });
    assert.equal(dlListRes.status, 200);
    const dlList = (await dlListRes.json()) as {
      downloads: Array<{ id: string; file: string; available: boolean; size_bytes: number | null; url: string }>;
    };
    const winItem = dlList.downloads.find((d) => d.id === "win");
    const linuxItem = dlList.downloads.find((d) => d.id === "linux");
    assert.ok(winItem?.available, "Macropad-Studio-win.exe should be built and available");
    assert.ok(linuxItem?.available, "Macropad-Studio-linux should be built and available");

    // Path traversal / unknown file must fail with 404
    const badDl = await fetch(`${srv.baseUrl}/api/admin/macropad-app/download/package.json`, { headers: hdrs });
    assert.equal(badDl.status, 404);

    // Downloading the .exe serves a real Windows PE GUI executable ("MZ", Subsystem = 2 -> no terminal window)
    const winRes = await fetch(`${srv.baseUrl}${winItem!.url}`, { headers: hdrs });
    assert.equal(winRes.status, 200);
    const winBytes = new Uint8Array(await winRes.arrayBuffer());
    assert.equal(winBytes[0], 0x4d); // 'M'
    assert.equal(winBytes[1], 0x5a); // 'Z'
    assert.ok(winBytes.byteLength > 10_000_000);
    const winView = new DataView(winBytes.buffer, winBytes.byteOffset, winBytes.byteLength);
    const peOffset = winView.getUint32(0x3c, true);
    const subsystem = winView.getUint16(peOffset + 24 + 68, true);
    assert.equal(subsystem, 2, "Windows exe must use GUI subsystem (2) so no terminal opens in background");
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});

test("autoAssignMacropadPins, protocol-selective BLE drivers, encoder trigger HID, and Macropad Studio setup APIs", async () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  const esp32s3 = boards["esp32s3-devkitc-1"];
  assert.ok(esp32);
  assert.ok(esp32s3);

  // 1) Auto-assign pins resolves missing & colliding pins into a conflict-free layout
  const unpinned = normalizeMacropadController({
    id: "mp_auto",
    name: "Auto Pad",
    board_id: "esp32-devkit-30",
    variant: "a",
    cols: 3,
    rows: 2,
    wiring_mode: "direct",
    status_leds: {
      mode: "triple_ws2812",
      ws2812_pin: null,
      pins: [null, null, null],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    controls: [
      { id: "b1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, layers: {}, bindings: [] },
      { id: "b2", label: "K2", kind: "button", row: 0, col: 1, pin: 13, layers: {}, bindings: [] }, // collision with b1
      { id: "b3", label: "K3", kind: "button", row: 0, col: 2, pin: null, layers: {}, bindings: [] },
      { id: "e1", label: "Drehgeber", kind: "encoder", row: 1, col: 0, pin_a: null, pin_b: null, pin_sw: null, layers: {}, bindings: [] },
    ],
  });
  const assigned = autoAssignMacropadPins(esp32, "a", unpinned);
  assert.equal(assigned.validation.valid, true, `Auto-assigned config invalid: ${assigned.validation.errors.join("; ")}`);
  assert.notEqual(assigned.controller.status_leds.ws2812_pin, null);
  const encAssigned = assigned.controller.controls.find((c) => c.id === "e1");
  assert.ok(encAssigned && encAssigned.pin_a !== null && encAssigned.pin_b !== null && encAssigned.pin_sw !== null);

  // 2) Protocol-selective BLE bundling: Govee-only vs duoCo-only
  const goveeOnly = normalizeMacropadController({
    ...assigned.controller,
    direct_targets: [
      { id: "t_gov", name: "Govee Desk", transport: "ble_gatt", ble_mac: "A4:C1:38:11:22:33", ble_protocol: "govee_h617a" },
    ],
  });
  const goveeFw = buildMacropadFirmwareFiles({ ...goveeOnly, plugin_connected: false }, { board: esp32 });
  assert.equal(goveeFw.sketchIno.includes("#define DIRECT_BLE_PROTO_GOVEE 1"), true);
  assert.equal(goveeFw.sketchIno.includes("#define DIRECT_BLE_PROTO_DUOCO 0"), true);
  assert.deepEqual(goveeFw.bleProtocols, ["govee_h617a"]);
  assert.equal(goveeFw.includedModules.some((m) => m.includes("Govee")), true);
  assert.equal(goveeFw.includedModules.some((m) => m.includes("duoCo")), false);

  const duocoOnly = normalizeMacropadController({
    ...assigned.controller,
    direct_targets: [
      { id: "t_duo", name: "ELK-BLEDOM", transport: "ble_gatt", ble_mac: "BE:FF:10:00:11:22", ble_protocol: "duoco_strip" },
    ],
  });
  const duocoFw = buildMacropadFirmwareFiles({ ...duocoOnly, plugin_connected: false }, { board: esp32 });
  assert.equal(duocoFw.sketchIno.includes("#define DIRECT_BLE_PROTO_DUOCO 1"), true);
  assert.equal(duocoFw.sketchIno.includes("#define DIRECT_BLE_PROTO_GOVEE 0"), true);
  assert.deepEqual(duocoFw.bleProtocols, ["duoco_strip"]);

  // 3) Per-trigger rotary encoder local macros compile into USBHIDConsumerControl on ESP32-S3
  const s3Auto = autoAssignMacropadPins(
    esp32s3,
    "a",
    normalizeMacropadController({
      id: "mp_s3_enc",
      name: "S3 Media Pad",
      board_id: "esp32s3-devkitc-1",
      variant: "a",
      cols: 2,
      rows: 1,
      wiring_mode: "direct",
      controls: [
        {
          id: "enc_media",
          label: "Medien-Rad",
          kind: "encoder",
          row: 0,
          col: 0,
          layers: {
            "1": {
              macro: { kind: "none" },
              triggers: {
                cw: { kind: "media", media: "vol_up" },
                ccw: { kind: "media", media: "vol_down" },
                enc_press: { kind: "media", media: "mute" },
              },
            },
          },
          bindings: [],
        },
      ],
    }),
  );
  assert.equal(s3Auto.validation.valid, true);
  const s3Fw = buildMacropadFirmwareFiles({ ...s3Auto.controller, plugin_connected: false }, { board: esp32s3 });
  assert.equal(s3Fw.sketchIno.includes('#include "USBHIDConsumerControl.h"'), true);
  assert.equal(s3Fw.sketchIno.includes("CONSUMER_CONTROL_VOLUME_INCREMENT"), true);
  assert.equal(s3Fw.sketchIno.includes("CONSUMER_CONTROL_VOLUME_DECREMENT"), true);
  assert.equal(s3Fw.sketchIno.includes("CONSUMER_CONTROL_MUTE"), true);
  assert.equal(s3Fw.sketchIno.includes('{ "enc_media", "cw", 1, "media", "vol_up" }'), true);
  assert.equal(s3Fw.sketchIno.includes('{ "enc_media", "ccw", 1, "media", "vol_down" }'), true);
  assert.equal(s3Fw.includedModules.some((m) => m.includes("Medien-Steuerung")), true);

  // 4) Macropad Studio HTTP routes: default 2 profiles, /auto-pins, /api/ble/scan, /api/serial/ports, /upload
  const mpApp = createMacropadApp();
  const mpServer = mpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const mpPort = (mpServer.address() as { port: number }).port;
  const mpBase = `http://127.0.0.1:${mpPort}`;

  try {
    const listRes = await fetch(`${mpBase}/api/macropads`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as Array<{ id: string; profiles: Array<{ name: string; mode: string }> }>;
    assert.ok(listJson.length >= 1);
    const starter = listJson[0];
    assert.equal(starter.profiles.length, 2);
    assert.equal(starter.profiles[0].mode, "led");
    assert.equal(starter.profiles[1].mode, "macro");

    const autoRes = await fetch(`${mpBase}/api/macropads/${starter.id}/auto-pins`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ controller: unpinned }),
    });
    assert.equal(autoRes.status, 200);
    const autoJson = (await autoRes.json()) as { validation: { valid: boolean } };
    assert.equal(autoJson.validation.valid, true);

    const bleRes = await fetch(`${mpBase}/api/ble/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ duration_s: 2 }),
    });
    assert.equal(bleRes.status, 200);
    const bleJson = (await bleRes.json()) as { available: boolean; items: unknown[] };
    assert.equal(typeof bleJson.available, "boolean");
    assert.equal(Array.isArray(bleJson.items), true);

    const portsRes = await fetch(`${mpBase}/api/serial/ports`);
    assert.equal(portsRes.status, 200);
    const portsJson = (await portsRes.json()) as {
      ports: unknown[];
      toolchain: { arduino_cli: boolean; platformio: boolean };
    };
    assert.equal(Array.isArray(portsJson.ports), true);
    assert.equal(typeof portsJson.toolchain.platformio, "boolean");

    // Upload rejects invalid pins with 400
    const badUpload = await fetch(`${mpBase}/api/macropads/${starter.id}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ controller: unpinned }),
    });
    assert.equal(badUpload.status, 400);

    // Upload with valid config either compiles (200) or honestly reports NO_FLASH_TOOLCHAIN (501) or missing port (400)
    const uploadRes = await fetch(`${mpBase}/api/macropads/${starter.id}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ controller: assigned.controller }),
    });
    if (!portsJson.toolchain.platformio && !portsJson.toolchain.arduino_cli) {
      assert.equal(uploadRes.status, 501);
      const uJson = (await uploadRes.json()) as { code: string; includedModules: string[]; sketchIno: string };
      assert.equal(uJson.code, "NO_FLASH_TOOLCHAIN");
      assert.equal(Array.isArray(uJson.includedModules), true);
      assert.ok(uJson.sketchIno.includes("#define DIRECT_BLE_PROTO_GOVEE"));
      // Verify Arduino prototype-hoisting-safe signatures and zero-length array guard
      assert.equal(uJson.sketchIno.includes("void setLedHealth(uint8_t"), true);
      assert.equal(uJson.sketchIno.includes("bool applyDirectTarget(size_t"), true);
      assert.equal(uJson.sketchIno.includes("= {\n  \n};"), false);
    } else {
      assert.equal(uploadRes.status, 400); // port missing when toolchain present
    }

    // 5) Encoder & separate-button cycle_mode/mode_step compiles into DACT_CYCLE_MODE & DACT_MODE_STEP
    const starterFwRes = await fetch(`${mpBase}/api/macropads/${starter.id}/firmware`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(starterFwRes.status, 200);
    const starterFw = (await starterFwRes.json()) as { sketchIno: string };
    assert.equal(starterFw.sketchIno.includes("DACT_CYCLE_MODE"), true);
    assert.equal(starterFw.sketchIno.includes("DACT_MODE_STEP"), true);
    assert.equal(starterFw.sketchIno.includes("directEncoderMode"), true);

    // 6) Single-Macropad /replace replaces old setup so only 1 active setup exists
    const replaceRes = await fetch(`${mpBase}/api/macropads/replace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "mp_replaced",
        name: "Ersetztes ESP32 Pad",
        board_id: "esp32-devkit-30",
        cols: 2,
        rows: 1,
        controls: assigned.controller.controls.slice(0, 2),
      }),
    });
    assert.equal(replaceRes.status, 200);
    const afterList = (await (await fetch(`${mpBase}/api/macropads`)).json()) as Array<{ id: string; name: string }>;
    assert.equal(afterList.length, 1);
    assert.equal(afterList[0].id, "mp_replaced");
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
  }
});

test("extended action engine firmware (triple-click, hold_repeat, release, sequences, multi_toggle, conditions, BLE raw), flash-pin rejection, and UI invariants", async () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  const esp32s3 = boards["esp32s3-devkitc-1"];
  assert.ok(esp32 && esp32s3);

  // 1) "flash"-flagged pin rejection & pinIssues population
  const flashBlockedS3 = normalizeMacropadController({
    id: "mp_flash_err",
    name: "Flash Pin Check",
    board_id: "esp32s3-devkitc-1",
    variant: "c", // Octal-PSRAM: GPIO 35/36/37 are flagged "flash"
    cols: 2,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "none",
      ws2812_pin: null,
      pins: [null, null, null],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    controls: [
      { id: "k_ok", label: "Taste 1", kind: "button", row: 0, col: 0, pin: 4, layers: {}, bindings: [] },
      { id: "k_flash", label: "Taste 2", kind: "button", row: 0, col: 1, pin: 35, layers: {}, bindings: [] },
    ],
  });
  const s3FlashVal = validateMacropadConfig(esp32s3, "c", flashBlockedS3);
  assert.equal(s3FlashVal.valid, false);
  assert.ok(s3FlashVal.pinIssues?.[35]?.some((i) => i.level === "error"));

  const wroverFlash = normalizeMacropadController({
    id: "mp_wrover_err",
    name: "WROVER Check",
    board_id: "esp32-devkit-30",
    variant: "c", // WROVER: GPIO 16/17 are flagged "flash"
    cols: 1,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "none",
      ws2812_pin: null,
      pins: [null, null, null],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    controls: [{ id: "k1", label: "Taste 1", kind: "button", row: 0, col: 0, pin: 16, layers: {}, bindings: [] }],
  });
  const wroverVal = validateMacropadConfig(esp32, "c", wroverFlash);
  assert.equal(wroverVal.valid, false);
  assert.ok(wroverVal.pinIssues?.[16]?.some((i) => i.level === "error"));

  // 2) Full extended firmware codegen: multi-trigger + zero-lag + sequences + multi_toggle + BLE hex + conditions + scheduled tasks
  const advCtrl = normalizeMacropadController({
    id: "mp_adv_fw",
    name: "Pro Action Pad",
    board_id: "esp32s3-devkitc-1",
    variant: "a",
    cols: 3,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "triple_ws2812",
      ws2812_pin: 48,
      pins: [48, null, null],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    direct_targets: [
      { id: "dt_gov", name: "Govee Desk", transport: "ble_gatt", ble_mac: "A4:C1:38:01:02:03", ble_protocol: "govee_h617a" },
    ],
    controls: [
      {
        // Zero-lag button: only click binding -> hasMultiClick=false && hasHoldOrLong=false
        id: "k_fast",
        label: "Schnelltaste",
        kind: "button",
        row: 0,
        col: 0,
        pin: 4,
        layers: {},
        bindings: [
          {
            id: "b_fast_mt",
            trigger: "click",
            action: "multi_toggle",
            target_kind: "direct_led",
            direct_target_id: "dt_gov",
            profile_index: 0,
            condition: { kind: "flag_off", flag_index: 0 },
            sequence_steps: [
              { action: "turn_on", target_kind: "direct_led", direct_target_id: "dt_gov", brightness: 90 },
              { action: "set_color", target_kind: "direct_led", direct_target_id: "dt_gov", color: "#38bdf8" },
              { action: "turn_off", target_kind: "direct_led", direct_target_id: "dt_gov" },
            ],
          },
        ],
      },
      {
        // Full multi-trigger button: click + double_click + triple_click + hold_repeat + release
        id: "k_multi",
        label: "Multi-Taste",
        kind: "button",
        row: 0,
        col: 1,
        pin: 5,
        layers: {},
        bindings: [
          {
            id: "b_c",
            trigger: "click",
            action: "ble_command",
            target_kind: "ble",
            direct_target_id: "dt_gov",
            ble_hex: "33 01 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 33",
          },
          {
            id: "b_dc",
            trigger: "double_click",
            action: "sequence",
            target_kind: "hid",
            sequence_steps: [
              { action: "hotkey", keys: ["Ctrl", "Shift", "M"], delay_ms: 0 },
              { action: "toggle_flag", flag_index: 2, delay_ms: 150 },
              { action: "led_feedback", delay_ms: 250 },
            ],
          },
          {
            id: "b_tc",
            trigger: "triple_click",
            action: "text",
            target_kind: "hid",
            text: "Hallo Macropad",
            delay_ms: 80,
          },
          {
            id: "b_hr",
            trigger: "hold_repeat",
            action: "step_brightness",
            target_kind: "direct_led",
            direct_target_id: "dt_gov",
            step: 8,
            hold_ms: 450,
            repeat_ms: 180,
          },
          {
            id: "b_rel",
            trigger: "release",
            action: "stop_repeat",
            target_kind: "system",
          },
        ],
      },
      {
        id: "enc_1",
        label: "Regler",
        kind: "encoder",
        row: 0,
        col: 2,
        pin_a: 6,
        pin_b: 7,
        pin_sw: 8,
        layers: {},
        bindings: [
          { id: "e_cw", trigger: "cw", action: "mode_step", target_kind: "direct_led", direct_target_id: "dt_gov", step: 10 },
          { id: "e_p", trigger: "enc_press", action: "cycle_mode", target_kind: "direct_led", modes: ["brightness", "hue"] },
          { id: "e_3", trigger: "enc_triple", action: "esp_restart", target_kind: "system" },
        ],
      },
    ],
  });

  const advVal = validateMacropadConfig(esp32s3, "a", advCtrl);
  assert.equal(advVal.valid, true, `Unexpected errors: ${advVal.errors.join("; ")}`);

  const advFw = buildMacropadFirmwareFiles({ ...advCtrl, plugin_connected: false }, { board: esp32s3 });
  assert.equal(advFw.sketchIno.includes("URULE_MULTI_TOGGLE"), true);
  assert.equal(advFw.sketchIno.includes("URULE_SEQUENCE"), true);
  assert.equal(advFw.sketchIno.includes("DACT_STOP_REPEAT"), true);
  assert.equal(advFw.sketchIno.includes("DACT_LED_FEEDBACK"), true);
  assert.equal(advFw.sketchIno.includes("DACT_ESP_RESTART"), true);
  assert.equal(advFw.sketchIno.includes("ScheduledActionTask"), true);
  assert.equal(advFw.sketchIno.includes("processScheduledTasks(now)"), true);
  assert.equal(advFw.sketchIno.includes("evalRuleCondition("), true);
  assert.equal(advFw.sketchIno.includes("writeRawBleHex("), true);
  assert.equal(advFw.sketchIno.includes('"triple_click"'), true);
  assert.equal(advFw.sketchIno.includes('"hold_repeat"'), true);
  assert.equal(advFw.sketchIno.includes('"release"'), true);
  assert.equal(advFw.sketchIno.includes('"enc_triple"'), true);
  // Zero-lag check present in control handlers
  assert.equal(advFw.sketchIno.includes("!b.hasMultiClick && !b.hasHoldOrLong"), true);
  assert.equal(advFw.sketchIno.includes("!enc.hasMultiClick && !enc.hasHoldOrLong"), true);

  // 3) Check /api/boards capabilities_summary & offline UI invariants
  const mpApp = createMacropadApp();
  const mpServer = mpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const mpPort = (mpServer.address() as { port: number }).port;
  try {
    const boardsRes = await fetch(`http://127.0.0.1:${mpPort}/api/boards`);
    assert.equal(boardsRes.status, 200);
    const boardsList = (await boardsRes.json()) as Array<{
      id: string;
      capabilities_summary?: { supports_usb_hid: boolean; supports_ble: boolean; supports_wifi: boolean };
    }>;
    const s3Meta = boardsList.find((b) => b.id === "esp32s3-devkitc-1");
    const espMeta = boardsList.find((b) => b.id === "esp32-devkit-30");
    assert.equal(s3Meta?.capabilities_summary?.supports_usb_hid, true);
    assert.equal(espMeta?.capabilities_summary?.supports_usb_hid, false);
    assert.equal(espMeta?.capabilities_summary?.supports_ble, true);
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
  }

  // Offline / Terminology / Layout invariants in static assets
  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "index.html"), "utf8");
  const styleCss = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "style.css"), "utf8");
  const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");

  assert.equal(/fonts\.googleapis|fonts\.gstatic|https?:\/\//i.test(indexHtml), false, "index.html must be 100% offline-safe");
  assert.equal(/fonts\.googleapis|fonts\.gstatic/i.test(styleCss), false, "style.css must not import remote fonts");
  assert.equal(/\bTaster\b/.test(indexHtml), false, "Unified terminology uses Taste, not Taster");
  assert.equal(/\bTaster\b/.test(appJs), false, "Unified terminology uses Taste, not Taster");
  assert.ok(/id="flashBtn"[\s\S]{0,80}class="primary cta-flash"/.test(indexHtml), "#flashBtn must be primary CTA");
  const saveIdx = indexHtml.indexOf('id="saveProjectBtn"');
  const exitIdx = indexHtml.indexOf('id="exitAppBtn"');
  assert.ok(saveIdx > 0 && exitIdx > saveIdx, "#exitAppBtn must be placed after #saveProjectBtn");
  assert.ok(indexHtml.slice(saveIdx, exitIdx).includes('id="flashBtn"'), "#exitAppBtn must be separated from Save by Flash & separator");

  // Interactive hotkey recorder invariants & normalization helper
  assert.equal(appJs.includes('data-hotkey-recorder": "1"'), true);
  assert.equal(appJs.includes('e.target.dataset.hotkeyRecorder === "1"'), true);
  const startFn = appJs.indexOf("const HOTKEY_MODIFIER_KEYS");
  const endFn = appJs.indexOf("// --- Inline Crisp SVG Symbols ---");
  assert.ok(startFn > 0 && endFn > startFn);
  const ctx: Record<string, unknown> = {};
  vm.runInNewContext(`${appJs.slice(startFn, endFn)}; this.normalizeHotkey = normalizeHotkeyFromKeyboardEvent;`, ctx);
  const rawNormalize = ctx.normalizeHotkey as (ev: Record<string, unknown>) => string[] | null;
  const normalizeHotkey = (ev: Record<string, unknown>) => {
    const r = rawNormalize(ev);
    return r ? Array.from(r) : null;
  };

  assert.equal(normalizeHotkey({ key: "Control", code: "ControlLeft", ctrlKey: true }), null);
  assert.equal(normalizeHotkey({ key: "Shift", code: "ShiftLeft", shiftKey: true }), null);
  assert.deepEqual(normalizeHotkey({ key: "m", code: "KeyM", ctrlKey: true, shiftKey: true }), ["Ctrl", "Shift", "M"]);
  assert.deepEqual(normalizeHotkey({ key: "s", code: "KeyS", ctrlKey: true }), ["Ctrl", "S"]);
  assert.deepEqual(normalizeHotkey({ key: "F4", code: "F4", altKey: true }), ["Alt", "F4"]);
  assert.deepEqual(normalizeHotkey({ key: "Tab", code: "Tab", metaKey: true }), ["Win", "Tab"]);
  assert.deepEqual(normalizeHotkey({ key: "!", code: "Digit1", shiftKey: true }), ["Shift", "1"]);
  assert.deepEqual(normalizeHotkey({ key: "Home", code: "Home", ctrlKey: true }), ["Ctrl", "Home"]);
  assert.deepEqual(normalizeHotkey({ key: " ", code: "Space", ctrlKey: true }), ["Ctrl", "Space"]);
  assert.equal(advFw.sketchIno.includes("KEY_HOME"), true);
  assert.equal(advFw.sketchIno.includes("KEY_PAGE_DOWN"), true);
});

test("SmartHome WS executes multi_toggle, sequence, toggle_flag, and flag conditions", async () => {
  const testKey = "mp-adv-ws-key";
  const srv = await startSmartHomeTestServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
  });
  const mpApp = createMacropadApp();
  const mpServer = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const mpPort = (mpServer.address() as { port: number }).port;
  const mpUrl = `http://127.0.0.1:${mpPort}`;
  const bleSim = new BleSimulatorManager();

  try {
    const hdrs = await loginAdmin(srv.baseUrl);
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    const govee = bleSim.createFromInput({
      template_id: "govee_h617a",
      name: "Govee_Seq_Test",
      address: "A4:C1:38:77:88:99",
    });
    await bleSim.syncToBridge(bridge, govee.address);
    const addLed = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Seq-LED", address: govee.address, plugin_id: "govee_h617a", group_id: 1 }),
    });
    assert.equal(addLed.status, 201);
    const ledJson = (await addLed.json()) as { bundle_id: number };

    const enableRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    const enableJson = (await enableRes.json()) as { macropad_plugin_key: string };

    const controller = normalizeMacropadController({
      id: "mp_ws_adv",
      name: "WS Adv Pad",
      board_id: "esp32-devkit-30",
      variant: "a",
      cols: 2,
      rows: 1,
      wiring_mode: "direct",
      plugin_connected: true,
      controls: [
        {
          id: "btn_mt",
          label: "Multi",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {},
          bindings: [
            {
              id: "b_mt",
              trigger: "click",
              action: "multi_toggle",
              bundle_id: ledJson.bundle_id,
              sequence_steps: [
                { action: "turn_on", bundle_id: ledJson.bundle_id, brightness: 60 },
                { action: "set_color", bundle_id: ledJson.bundle_id, color: "#00ff88" },
                { action: "turn_off", bundle_id: ledJson.bundle_id },
              ],
            },
            {
              id: "b_seq",
              trigger: "double_click",
              action: "sequence",
              sequence_steps: [
                { action: "toggle_flag", flag_index: 0, flag_value: true },
                { action: "turn_on", bundle_id: ledJson.bundle_id, brightness: 42 },
              ],
            },
            {
              id: "b_cond",
              trigger: "triple_click",
              action: "turn_off",
              bundle_id: ledJson.bundle_id,
              condition: { kind: "flag_on", flag_index: 0 },
            },
          ],
        },
      ],
    });

    const syncRes = await fetch(`${mpUrl}/api/smarthome/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: srv.baseUrl, pluginKey: enableJson.macropad_plugin_key, controller }),
    });
    const syncJson = (await syncRes.json()) as { device_token: string };

    const ws = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: `Bearer ${syncJson.device_token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", proto: 1, chip: "esp32", fw: "macropad-2.0.0" }));
    await new Promise((r) => setTimeout(r, 100));

    const waitAck = (cmdId: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("macropad_ack timeout")), 4000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (msg.t === "macropad_ack" && msg.cmd_id === cmdId) {
            clearTimeout(timer);
            ws.off("message", handler);
            resolve(msg);
          }
        };
        ws.on("message", handler);
      });

    const getLedState = async () => {
      const t = (await (await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, { headers: hdrs })).json()) as {
        bundles: Array<{ id: number; state: { on: boolean; brightness?: number; color?: string } }>;
      };
      return t.bundles.find((b) => b.id === ledJson.bundle_id)!.state;
    };

    // multi_toggle step 0 -> turn_on 60%
    const a1 = waitAck("m1");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "m1", control_id: "btn_mt", trigger: "click" }));
    assert.equal((await a1).ok, true);
    let st = await getLedState();
    assert.equal(st.on, true);
    assert.equal(st.brightness, 60);

    // multi_toggle step 1 -> set_color #00ff88
    const a2 = waitAck("m2");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "m2", control_id: "btn_mt", trigger: "click" }));
    assert.equal((await a2).ok, true);
    st = await getLedState();
    assert.equal(st.color?.toLowerCase(), "#00ff88");

    // triple_click while flag[0] is OFF -> condition prevents turn_off
    const aSkip = waitAck("m_skip");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "m_skip", control_id: "btn_mt", trigger: "triple_click" }));
    await aSkip;
    st = await getLedState();
    assert.equal(st.on, true);

    // double_click -> sequence sets flag[0]=true & brightness=42
    const aSeq = waitAck("m_seq");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "m_seq", control_id: "btn_mt", trigger: "double_click" }));
    assert.equal((await aSeq).ok, true);
    st = await getLedState();
    assert.equal(st.brightness, 42);

    // triple_click now that flag[0] is ON -> turns LED OFF
    const aCond = waitAck("m_cond");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "m_cond", control_id: "btn_mt", trigger: "triple_click" }));
    assert.equal((await aCond).ok, true);
    st = await getLedState();
    assert.equal(st.on, false);

    ws.close();
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});

test("LED target selection (cycle_target, select_target, __selected__, __all__) works in firmware and SmartHome WS across multiple LEDs", async () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  assert.ok(esp32);

  // 1) Firmware codegen with 2 direct LEDs + cycle_target + select_target + __selected__ + __all__
  const directCtrl = normalizeMacropadController({
    id: "mp_tgt_fw",
    name: "Multi-LED Pad",
    board_id: "esp32-devkit-30",
    variant: "a",
    cols: 3,
    rows: 1,
    wiring_mode: "direct",
    active_direct_target_id: "dt_1",
    direct_targets: [
      { id: "dt_1", name: "Schreibtisch", transport: "ble_gatt", ble_mac: "A4:C1:38:10:00:01", ble_protocol: "govee_h617a" },
      { id: "dt_2", name: "Regal", transport: "ble_gatt", ble_mac: "A4:C1:38:10:00:02", ble_protocol: "govee_h617a" },
    ],
    controls: [
      {
        id: "btn_cyc",
        label: "LED wählen",
        kind: "button",
        row: 0,
        col: 0,
        pin: 13,
        layers: {},
        bindings: [
          { id: "b_cyc", trigger: "click", action: "cycle_target", target_kind: "direct_led", include_all_target: true, step: 1 },
          { id: "b_all", trigger: "double_click", action: "select_target", target_kind: "direct_led", direct_target_id: "__all__" },
        ],
      },
      {
        id: "btn_all_tog",
        label: "Alle An/Aus",
        kind: "button",
        row: 0,
        col: 1,
        pin: 14,
        layers: {},
        bindings: [
          {
            id: "b_all_t",
            trigger: "click",
            action: "toggle",
            target_kind: "direct_led",
            direct_target_id: "__all__",
            condition: { kind: "target_off", target_id: "__selected__" },
          },
        ],
      },
      {
        id: "enc_sel",
        label: "Regler",
        kind: "encoder",
        row: 0,
        col: 2,
        pin_a: 25,
        pin_b: 26,
        pin_sw: 27,
        layers: {},
        bindings: [
          { id: "e_cw", trigger: "cw", action: "mode_step", target_kind: "direct_led", direct_target_id: "__selected__", step: 15 },
          { id: "e_pr", trigger: "enc_press", action: "cycle_mode", target_kind: "direct_led", modes: ["brightness", "hue"] },
        ],
      },
    ],
  });
  const fw = buildMacropadFirmwareFiles({ ...directCtrl, plugin_connected: false }, { board: esp32 });
  assert.equal(fw.sketchIno.includes("DACT_CYCLE_TARGET"), true);
  assert.equal(fw.sketchIno.includes("DACT_SELECT_TARGET"), true);
  assert.equal(fw.sketchIno.includes("int8_t activeDirectTargetIdx = 0;"), true);
  assert.equal(fw.sketchIno.includes("void applyDirectStepToIndex("), true);
  assert.equal(fw.sketchIno.includes("int8_t resolved = (st.targetIdx == -3) ? activeDirectTargetIdx : st.targetIdx;"), true);
  assert.equal(fw.sketchIno.includes("if (resolved == -2)"), true);
  assert.equal(fw.sketchIno.includes("target_selected"), true);
  assert.equal(fw.sketchIno.includes("-3"), true);
  assert.equal(fw.sketchIno.includes("-2"), true);

  // 2) SmartHome WS end-to-end across 2 BLE strips
  const testKey = "mp-target-sel-ws-key";
  const srv = await startSmartHomeTestServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
  });
  const mpApp = createMacropadApp();
  const mpServer = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const mpPort = (mpServer.address() as { port: number }).port;
  const mpUrl = `http://127.0.0.1:${mpPort}`;
  const bleSim = new BleSimulatorManager();

  try {
    const hdrs = await loginAdmin(srv.baseUrl);
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();

    const strip1 = bleSim.createFromInput({ template_id: "govee_h617a", name: "LED_1", address: "A4:C1:38:20:00:01" });
    const strip2 = bleSim.createFromInput({ template_id: "govee_h617a", name: "LED_2", address: "A4:C1:38:20:00:02" });
    await bleSim.syncToBridge(bridge, strip1.address);
    await bleSim.syncToBridge(bridge, strip2.address);

    const r1 = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Strip 1", address: strip1.address, plugin_id: "govee_h617a", group_id: 1 }),
    });
    const r2 = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Strip 2", address: strip2.address, plugin_id: "govee_h617a", group_id: 1 }),
    });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    const b1 = ((await r1.json()) as { bundle_id: number }).bundle_id;
    const b2 = ((await r2.json()) as { bundle_id: number }).bundle_id;

    const enableRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    const enableJson = (await enableRes.json()) as { macropad_plugin_key: string };

    const wsCtrl = normalizeMacropadController({
      id: "mp_ws_targets",
      name: "Target Sel Pad",
      board_id: "esp32-devkit-30",
      variant: "a",
      cols: 3,
      rows: 1,
      wiring_mode: "direct",
      plugin_connected: true,
      active_smarthome_bundle_id: b1,
      controls: [
        {
          id: "btn_sel",
          label: "LED Wechsel",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {},
          bindings: [
            { id: "c_cyc", trigger: "click", action: "cycle_target", target_kind: "smarthome", include_all_target: true, step: 1 },
            { id: "c_pick_all", trigger: "double_click", action: "select_target", target_kind: "smarthome", bundle_id: -1 },
          ],
        },
        {
          id: "btn_tog_all",
          label: "Alle Toggle",
          kind: "button",
          row: 0,
          col: 1,
          pin: 14,
          layers: {},
          bindings: [{ id: "c_all_tog", trigger: "click", action: "toggle", target_kind: "smarthome", bundle_id: -1 }],
        },
        {
          id: "enc_act",
          label: "Encoder",
          kind: "encoder",
          row: 0,
          col: 2,
          pin_a: 25,
          pin_b: 26,
          pin_sw: 27,
          layers: {},
          bindings: [
            { id: "e_p", trigger: "enc_press", action: "cycle_mode", target_kind: "smarthome", modes: ["brightness", "hue"] },
            { id: "e_cw", trigger: "cw", action: "mode_step", target_kind: "smarthome", bundle_id: -2, step: 30 },
          ],
        },
      ],
    });

    const syncRes = await fetch(`${mpUrl}/api/smarthome/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: srv.baseUrl, pluginKey: enableJson.macropad_plugin_key, controller: wsCtrl }),
    });
    const syncJson = (await syncRes.json()) as { device_token: string };

    const ws = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: `Bearer ${syncJson.device_token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", proto: 1, chip: "esp32", fw: "macropad-2.1.0" }));
    await new Promise((r) => setTimeout(r, 100));

    const waitAck = (cmdId: string) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`macropad_ack timeout: ${cmdId}`)), 4000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (msg.t === "macropad_ack" && msg.cmd_id === cmdId) {
            clearTimeout(timer);
            ws.off("message", handler);
            resolve(msg);
          }
        };
        ws.on("message", handler);
      });

    const getBundleStates = async () => {
      const t = (await (await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, { headers: hdrs })).json()) as {
        bundles: Array<{ id: number; state: { on: boolean; brightness?: number; color?: string } }>;
      };
      return {
        s1: t.bundles.find((x) => x.id === b1)!.state,
        s2: t.bundles.find((x) => x.id === b2)!.state,
      };
    };

    // Encoder switches to hue mode, then CW changes ONLY Strip 1 (currently selected)
    const pMode = waitAck("t1");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t1", control_id: "enc_act", trigger: "enc_press" }));
    assert.equal((await pMode).active_encoder_mode, "hue");

    const color2Before = (await getBundleStates()).s2.color;
    const pRot1 = waitAck("t2");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t2", control_id: "enc_act", trigger: "cw", steps: 1 }));
    assert.equal((await pRot1).ok, true);
    let states = await getBundleStates();
    assert.equal(states.s1.on, true);
    assert.equal(states.s2.on, false);
    assert.equal(states.s2.color, color2Before);

    // Cycle active LED -> switches from Strip 1 (b1) to Strip 2 (b2)
    const pCyc1 = waitAck("t3");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t3", control_id: "btn_sel", trigger: "click" }));
    const cyc1Ack = await pCyc1;
    assert.equal(cyc1Ack.active_smarthome_bundle_id, b2);

    // Now CW on encoder controls Strip 2!
    const pRot2 = waitAck("t4");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t4", control_id: "enc_act", trigger: "cw", steps: 2 }));
    assert.equal((await pRot2).ok, true);
    states = await getBundleStates();
    assert.equal(states.s2.on, true);
    assert.notEqual(states.s2.color, color2Before);

    // Cycle active LED once more -> selects "Alle Lichter" (-1)
    const pCyc2 = waitAck("t5");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t5", control_id: "btn_sel", trigger: "click" }));
    assert.equal((await pCyc2).active_smarthome_bundle_id, -1);

    // Turning encoder back to brightness and rotating updates BOTH Strip 1 & Strip 2 simultaneously!
    const pMode2 = waitAck("t6");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t6", control_id: "enc_act", trigger: "enc_press" }));
    assert.equal((await pMode2).active_encoder_mode, "brightness");

    // First toggle all off (synchronized -> since at least one is on, turns both OFF)
    const pTogOff = waitAck("t7");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t7", control_id: "btn_tog_all", trigger: "click" }));
    assert.equal((await pTogOff).ok, true);
    states = await getBundleStates();
    assert.equal(states.s1.on, false);
    assert.equal(states.s2.on, false);

    // Toggle all on -> both turn ON together
    const pTogOn = waitAck("t8");
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "t8", control_id: "btn_tog_all", trigger: "click" }));
    assert.equal((await pTogOn).ok, true);
    states = await getBundleStates();
    assert.equal(states.s1.on, true);
    assert.equal(states.s2.on, true);

    ws.close();
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});




