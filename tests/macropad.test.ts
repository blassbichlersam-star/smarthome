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
  computeValueStep,
  createProfileVersionSnapshot,
  exportLogicalProfile,
  importLogicalProfileToController,
  normalizeMacropadController,
  restoreProfileVersionSnapshot,
  stepBrightness,
  stepHueHex,
  switchMacropadProfile,
  validateMacropadConfig,
} from "../server/macropad.js";
import {
  InputTriggerProcessor,
  LedStateEngine,
  MacroRuntimeCoordinator,
} from "../server/macropad-engine.js";
import { setPeWindowsGuiSubsystem } from "../macropad-app/build-exe.js";
import { createMacropadApp, resolveMacropadPaths } from "../macropad-app/server.js";
import {
  findIncompatibleEsp32DirNames,
  formatStudioFlashError,
  getMacropadBuildId,
  needsEsp32CoreSwitch,
  parseInstalledArduinoLibs,
  parseInstalledEsp32CoreVersion,
  pickCompatibleEsp32CoreVersion,
  prepareStudioFirmwareFiles,
  resolveEsp32Fqbn,
  stripAnsiCodes,
} from "../macropad-app/firmware-helper.js";
import {
  BleRssiClassification,
  classifyBleRssi,
  computeReconnectBackoffMs,
  markPairedDeviceOutOfRange,
  matchesBleAdvertisement,
  normalizeBleRssi,
  PairedBleDeviceRecord,
  planReconnectActions,
  reconcilePairedDevicesWithScan,
  recordConnectAttemptResult,
} from "../macropad-app/ble-reconnect.js";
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
  for (let i = 0; i < 60; i++) {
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
  const body = (await res.json()) as { csrf_token?: string };
  const setCookie = res.headers.get("set-cookie") || "";
  const sidMatch = setCookie.match(/sid=([^;]+)/);
  assert.ok(sidMatch);
  return {
    Cookie: `sid=${sidMatch[1]}`,
    ...(body.csrf_token ? { "X-CSRF-Token": body.csrf_token } : {}),
    "Content-Type": "application/json",
  };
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
      build_id?: string;
      projects: number;
    };
    assert.equal(health.ok, true);
    assert.equal(health.desktop, true);
    assert.equal(health.build_id, getMacropadBuildId());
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
    assert.ok(winItem && winItem.file === "Macropad-Studio-win.exe");
    assert.ok(linuxItem && linuxItem.file === "Macropad-Studio-linux");

    // Path traversal / unknown file must fail with 404
    const badDl = await fetch(`${srv.baseUrl}/api/admin/macropad-app/download/package.json`, { headers: hdrs });
    assert.equal(badDl.status, 404);

    // Always verify PE GUI subsystem patching directly on a valid PE32+ header
    const tmpExeDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp-pe-"));
    try {
      const tmpExe = path.join(tmpExeDir, "test-studio.exe");
      const peBuf = Buffer.alloc(512, 0);
      peBuf.writeUInt16LE(0x5a4d, 0); // 'MZ'
      peBuf.writeUInt32LE(0x80, 0x3c); // e_lfanew -> 0x80
      peBuf.write("PE\0\0", 0x80, "ascii");
      peBuf.writeUInt16LE(0x20b, 0x80 + 24); // PE32+ magic
      peBuf.writeUInt16LE(3, 0x80 + 24 + 68); // Console subsystem initially
      peBuf.writeUInt32LE(0x12345678, 0x80 + 24 + 64); // Non-zero checksum
      fs.writeFileSync(tmpExe, peBuf);

      setPeWindowsGuiSubsystem(tmpExe);
      const patched = fs.readFileSync(tmpExe);
      assert.equal(patched.readUInt16LE(0x80 + 24 + 68), 2, "setPeWindowsGuiSubsystem must patch subsystem 3 -> 2");
      assert.equal(patched.readUInt32LE(0x80 + 24 + 64), 0, "PE checksum should be cleared after subsystem patch");
    } finally {
      fs.rmSync(tmpExeDir, { recursive: true, force: true });
    }

    if (winItem.available && linuxItem.available) {
      // Downloading the .exe serves a real Windows PE GUI executable ("MZ", Subsystem = 2 -> no terminal window)
      const winRes = await fetch(`${srv.baseUrl}${winItem.url}`, { headers: hdrs });
      assert.equal(winRes.status, 200);
      const winBytes = new Uint8Array(await winRes.arrayBuffer());
      assert.equal(winBytes[0], 0x4d); // 'M'
      assert.equal(winBytes[1], 0x5a); // 'Z'
      assert.ok(winBytes.byteLength > 10_000_000);
      const winView = new DataView(winBytes.buffer, winBytes.byteOffset, winBytes.byteLength);
      const peOffset = winView.getUint32(0x3c, true);
      const subsystem = winView.getUint16(peOffset + 24 + 68, true);
      assert.equal(subsystem, 2, "Windows exe must use GUI subsystem (2) so no terminal opens in background");
    } else {
      const missingRes = await fetch(`${srv.baseUrl}${winItem.url}`, { headers: hdrs });
      assert.equal(missingRes.status, 404, "Unbuilt executable must return clean 404 before build:macropad-exe");
    }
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

test("InputTriggerProcessor handles short_press vs long_press disambiguation, double/triple clicks, hold_repeat, chords, and encoder acceleration/inversion", () => {
  const proc = new InputTriggerProcessor();
  const ctrl = normalizeMacropadController({
    id: "mp_trig_test",
    name: "Trigger Test Pad",
    board_id: "esp32-devkit-30",
    cols: 3,
    rows: 1,
    timing: {
      debounce_ms: 10,
      double_click_ms: 250,
      triple_click_ms: 380,
      long_press_ms: 500,
      hold_repeat_ms: 120,
      chord_window_ms: 120,
    },
    controls: [
      {
        id: "k1",
        label: "K1",
        kind: "button",
        row: 0,
        col: 0,
        pin: 13,
        layers: {},
        bindings: [
          { id: "b1", trigger: "click", action: "toggle_flag", flag_index: 0 },
          { id: "b2", trigger: "double_click", action: "toggle_flag", flag_index: 1 },
          { id: "b3", trigger: "triple_click", action: "toggle_flag", flag_index: 2 },
          { id: "b4", trigger: "long_press", action: "toggle_flag", flag_index: 3 },
          { id: "b5", trigger: "hold_repeat", action: "toggle_flag", flag_index: 4 },
          { id: "b6", trigger: "chord", combo_keys: ["k1", "k2"], action: "toggle_flag", flag_index: 5 },
        ],
      },
      {
        id: "k2",
        label: "K2",
        kind: "button",
        row: 0,
        col: 1,
        pin: 14,
        layers: {},
        bindings: [{ id: "b_k2", trigger: "short_press", action: "toggle_flag", flag_index: 6 }],
      },
      {
        id: "e1",
        label: "E1",
        kind: "encoder",
        row: 0,
        col: 2,
        pin_a: 25,
        pin_b: 26,
        pin_sw: 27,
        encoder_settings: { invert: true, accel_enabled: true, accel_fast_ms: 70, accel_multiplier: 5 },
        layers: {},
        bindings: [],
      },
    ],
  });

  // 1) Long press fires at >= 500ms, hold_repeat fires while held, release MUST NOT fire click or short_press
  const p0 = proc.feedKeyState(ctrl, "k1", true, 1000);
  assert.deepEqual(p0.map((x) => x.trigger), ["press"]);
  const tLong = proc.tick(ctrl, 1520);
  assert.deepEqual(tLong.map((x) => x.trigger), ["long_press"]);
  const tRep = proc.tick(ctrl, 1660);
  assert.deepEqual(tRep.map((x) => x.trigger), ["hold_repeat"]);
  const relAfterLong = proc.feedKeyState(ctrl, "k1", false, 1700);
  assert.deepEqual(relAfterLong.map((x) => x.trigger), ["release"]);
  assert.equal(proc.tick(ctrl, 2200).length, 0);

  // 2) Short press on k2 (no multi-click binding -> immediate click + short_press)
  proc.feedKeyState(ctrl, "k2", true, 3000);
  const k2Rel = proc.feedKeyState(ctrl, "k2", false, 3080);
  assert.equal(k2Rel.some((x) => x.trigger === "short_press"), true);
  assert.equal(k2Rel.some((x) => x.trigger === "click"), true);
  assert.equal(k2Rel.some((x) => x.trigger === "long_press"), false);

  // 3) Double click & Triple click disambiguation on k1
  proc.feedKeyState(ctrl, "k1", true, 4000);
  proc.feedKeyState(ctrl, "k1", false, 4050);
  proc.feedKeyState(ctrl, "k1", true, 4120);
  proc.feedKeyState(ctrl, "k1", false, 4170);
  const dbl = proc.tick(ctrl, 4600);
  assert.equal(dbl.some((x) => x.trigger === "double_click"), true);
  assert.equal(dbl.some((x) => x.trigger === "click"), false);

  proc.feedKeyState(ctrl, "k1", true, 5000);
  proc.feedKeyState(ctrl, "k1", false, 5040);
  proc.feedKeyState(ctrl, "k1", true, 5100);
  proc.feedKeyState(ctrl, "k1", false, 5140);
  proc.feedKeyState(ctrl, "k1", true, 5200);
  proc.feedKeyState(ctrl, "k1", false, 5240);
  const trp = proc.tick(ctrl, 5700);
  assert.equal(trp.some((x) => x.trigger === "triple_click"), true);

  // 4) Multi-key chord detection within chord_window_ms
  proc.feedKeyState(ctrl, "k1", true, 6000);
  const chordEvs = proc.feedKeyState(ctrl, "k2", true, 6040);
  assert.equal(chordEvs.some((x) => x.trigger === "chord" && x.control_id === "k1"), true);

  // 5) Encoder invert + speed acceleration
  const slowEnc = proc.feedEncoderDetent(ctrl, "e1", 1, 7000);
  assert.ok(slowEnc);
  assert.equal(slowEnc.trigger, "ccw"); // inverted +1 -> ccw
  assert.equal(slowEnc.steps, 1);
  assert.equal(slowEnc.accelerated, false);

  const fastEnc = proc.feedEncoderDetent(ctrl, "e1", 1, 7030);
  assert.ok(fastEnc);
  assert.equal(fastEnc.trigger, "ccw");
  assert.equal(fastEnc.steps, 5);
  assert.equal(fastEnc.accelerated, true);
});

test("computeValueStep bounds (clamp/wrap/bounce/toggle/reset), FlowBlocks, Dry-Run isolation, Automations, LED groups & Versioning/Portability", async () => {
  // 1) ValueChange math
  assert.equal(computeValueStep(95, { mode: "relative", min: 0, max: 100, step: 15, bounds: "clamp" }).value, 100);
  assert.equal(computeValueStep(95, { mode: "relative", min: 0, max: 100, step: 15, bounds: "wrap" }).value, 9);
  const bnc = computeValueStep(95, { mode: "relative", min: 0, max: 100, step: 15, direction: 1, bounds: "bounce" });
  assert.equal(bnc.value, 90);
  assert.equal(bnc.nextDirection, -1);
  assert.equal(computeValueStep(0, { mode: "toggle", min: 0, max: 100, step: 10 }).value, 100);
  assert.equal(computeValueStep(60, { mode: "reset", min: 0, max: 100, step: 10, reset_value: 25 }).value, 25);

  // 2) MacroRuntimeCoordinator: Dry-Run isolation + FlowBlocks (AND/OR, Loop, Parallel, ErrorHandler, Pause/Resume/Stop)
  let realSmartHomeCalls = 0;
  const runtime = new MacroRuntimeCoordinator({
    executeSmartHomeBundle: async () => {
      realSmartHomeCalls += 1;
      return { ok: true, message: "real updated" };
    },
    launchProgram: async () => ({ ok: false, message: "Blocked test launch" }),
  });

  const ctrlA = normalizeMacropadController({
    id: "mp_flow_a",
    name: "Flow Pad A",
    board_id: "esp32-devkit-30",
    cols: 2,
    rows: 2,
    direct_targets: [
      { id: "dt_desk", name: "Schreibtisch", transport: "ble_gatt", ble_mac: "A4:C1:38:AA:00:01", ble_protocol: "govee_h617a" },
    ],
    variables: [
      { id: "v_cnt", name: "zaehler", scope: "controller", type: "number", value: 2, default_value: 2, min: 0, max: 50 },
      { id: "v_err", name: "err_hits", scope: "controller", type: "number", value: 0, default_value: 0 },
    ],
    led_groups: [
      { id: "grp_row0", name: "Zeile 0", selector: "row", row: 0, color: "#00ffaa", brightness: 90 },
    ],
    led_effects: [
      { id: "fx_rain", name: "Rainbow", group_id: "grp_row0", kind: "rainbow", color: "#38bdf8", speed_ms: 1000, brightness: 100, active: true },
    ],
    automations: [
      {
        id: "auto_press",
        name: "On Key Press Inc",
        enabled: true,
        event: "key_press",
        actions: [{ id: "ab1", kind: "variable", variable_op: { name: "zaehler", op: "add", value: 1 } }],
      },
    ],
    controls: [
      {
        id: "btn_1",
        label: "Flow Key",
        kind: "button",
        row: 0,
        col: 0,
        pin: 13,
        layers: {},
        bindings: [
          {
            id: "b_flow",
            trigger: "click",
            action: "flow",
            flow_blocks: [
              {
                id: "cond_1",
                kind: "condition",
                condition: {
                  operator: "AND",
                  clauses: [{ kind: "variable_cmp", variable_name: "zaehler", op: ">=", compare_value: 2 }],
                },
                children: [
                  {
                    id: "loop_1",
                    kind: "loop",
                    repeat_count: 2,
                    interval_ms: 0,
                    children: [
                      { id: "vc_1", kind: "value_change", value_change: { target_type: "direct_led", target_id: "dt_desk", property: "brightness", mode: "relative", step: -15, min: 0, max: 100, bounds: "clamp" } },
                    ],
                  },
                ],
              },
              {
                id: "par_1",
                kind: "parallel",
                children: [
                  { id: "sh_dry", kind: "action", step: { action: "turn_on", target_kind: "smarthome", bundle_id: 99, brightness: 80 } },
                  { id: "var_ok", kind: "variable", variable_op: { name: "zaehler", op: "add", value: 3 } },
                ],
              },
              {
                id: "try_1",
                kind: "error_handler",
                children: [{ id: "fail_prog", kind: "action", step: { action: "open_program", target_kind: "system", program_preset: "forbidden_cmd" } }],
                on_error: [{ id: "rec_1", kind: "variable", variable_op: { name: "err_hits", op: "add", value: 1 } }],
              },
            ],
          },
        ],
      },
      { id: "btn_2", label: "K2", kind: "button", row: 1, col: 0, pin: 14, layers: {}, bindings: [] },
    ],
  });
  runtime.registerController(ctrlA);

  // Dry-run physical simulation MUST NOT invoke real executeSmartHomeBundle or mutate real controller variable
  const simOut = await runtime.simulatePhysicalInput({
    controllerId: ctrlA.id,
    controlId: "btn_1",
    kind: "click",
    dryRun: true,
  });
  assert.equal(realSmartHomeCalls, 0);
  assert.equal(simOut.results[0].simulated, true);
  const dryOverlay = runtime.snapshotDryRunState(ctrlA);
  assert.equal(dryOverlay["direct:dt_desk"]?.brightness, 50); // 80 default - 2*15 = 50
  assert.equal(dryOverlay["bundle:99"]?.on, true);
  // Real controller variable remains untouched at 2 during dry-run!
  assert.equal(ctrlA.variables?.find((v) => v.name === "zaehler")?.value, 2);

  // Pause & Stop control on a long-delay Flow run
  const slowBinding = {
    id: "b_slow",
    trigger: "click" as const,
    action: "flow" as const,
    flow_blocks: [
      { id: "d1", kind: "delay" as const, delay_ms: 1500 },
      { id: "v_after", kind: "variable" as const, variable_op: { name: "zaehler", op: "add" as const, value: 100 } },
    ],
  };
  const slowPromise = runtime.executeBindingRun({
    controllerId: ctrlA.id,
    controlId: "btn_1",
    binding: slowBinding,
    dryRun: true,
  });
  await new Promise((r) => setTimeout(r, 30));
  const runningRun = runtime.listMacroRuns().find((r) => r.binding_id === "b_slow");
  assert.ok(runningRun);
  const paused = runtime.controlMacroRun(runningRun.run_id, "pause");
  assert.equal(paused?.status, "paused");
  const stopped = runtime.controlMacroRun(runningRun.run_id, "stop");
  assert.equal(stopped?.status, "stopped");
  const finishedSlow = await slowPromise;
  assert.equal(finishedSlow.status, "stopped");

  // 3) LedStateEngine animated frame + truthful status LED on error
  const ledEngine = new LedStateEngine();
  const map = new Map([[ctrlA.id, ctrlA]]);
  const f1 = ledEngine.computeFrame(map, ctrlA, "error", "BLE Verbindungsfehler", 1000);
  const f2 = ledEngine.computeFrame(map, ctrlA, "error", "BLE Verbindungsfehler", 1350);
  assert.equal(f1.status_leds.every((s) => s.color === "#ef4444" && s.active), true);
  assert.notEqual(f1.pixels[0].color, f2.pixels[0].color); // animated rainbow progresses

  // 4) Versioning + Cross-Board Logical Portability (ESP32-DevKit-30 -> ESP32-S3-DevKitC-1)
  const snap1 = createProfileVersionSnapshot(ctrlA, "Vor Umbau");
  ctrlA.controls[0].label = "Umbenannt";
  ctrlA.controls[0].bindings = [];
  const restored = restoreProfileVersionSnapshot(ctrlA, snap1.id);
  assert.equal(restored, true);
  assert.equal(ctrlA.controls[0].bindings.length, 1);

  const logicalBundle = exportLogicalProfile(ctrlA);
  const destS3 = normalizeMacropadController({
    id: "mp_dest_s3",
    name: "Ziel S3",
    board_id: "esp32s3-devkitc-1",
    cols: 2,
    rows: 1,
    controls: [
      { id: "s3_b1", label: "Orig S3 K1", kind: "button", row: 0, col: 0, pin: 4, layers: {}, bindings: [] },
      { id: "s3_b2", label: "Orig S3 K2", kind: "button", row: 0, col: 1, pin: 5, layers: {}, bindings: [] },
    ],
  });
  const migrated = importLogicalProfileToController(destS3, logicalBundle);
  assert.equal(migrated.controls[0].pin, 4); // Destination board GPIO preserved!
  assert.equal(migrated.controls[1].pin, 5);
  assert.equal(migrated.controls[0].bindings.length, 1);
  assert.equal(migrated.automations?.length, 1);

  // 5) Firmware emits timing & acceleration settings
  const boards = loadBoards();
  const fw = buildMacropadFirmwareFiles(ctrlA, { board: boards["esp32-devkit-30"] });
  assert.equal(fw.sketchIno.includes("DOUBLE_CLICK_MS"), true);
  assert.equal(fw.sketchIno.includes("LONG_PRESS_MS"), true);
  assert.equal(fw.sketchIno.includes("short_press"), true);
  assert.equal(fw.sketchIno.includes("accelEnabled"), true);
});

test("Macropad Studio HTTP API: clone, versions, export/import-logical, simulation, security allowlist, and SmartHome capabilities/commands", async () => {
  // Desktop-disabled vs Desktop-enabled security check for /api/system/launch
  const nonDesktopApp = createMacropadApp({ desktop: false });
  const nonDesktopSrv = await new Promise<http.Server>((resolve) => {
    const s = nonDesktopApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const desktopApp = createMacropadApp({ desktop: true });
  const desktopSrv = await new Promise<http.Server>((resolve) => {
    const s = desktopApp.listen(0, "127.0.0.1", () => resolve(s));
  });

  const nonDesktopUrl = `http://127.0.0.1:${(nonDesktopSrv.address() as { port: number }).port}`;
  const desktopUrl = `http://127.0.0.1:${(desktopSrv.address() as { port: number }).port}`;

  try {
    const blockedNonDesktop = await fetch(`${nonDesktopUrl}/api/system/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "calculator" }),
    });
    assert.equal(blockedNonDesktop.status, 403);

    const blockedDisallowed = await fetch(`${desktopUrl}/api/system/launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "rm -rf /" }),
    });
    assert.equal(blockedDisallowed.status, 400);

    // Clone, Versions, Logical Export/Import & Simulation API
    const pads = (await (await fetch(`${desktopUrl}/api/macropads`)).json()) as Array<{ id: string }>;
    const firstId = pads[0].id;

    const cloneRes = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(firstId)}/clone`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Geklontes Studio Pad" }),
    });
    assert.equal(cloneRes.status, 201);
    const cloned = (await cloneRes.json()) as { id: string; name: string };
    assert.equal(cloned.name, "Geklontes Studio Pad");

    const verCreate = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(cloned.id)}/versions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "API Snapshot" }),
    });
    assert.equal(verCreate.status, 201);
    const verData = (await verCreate.json()) as { snapshot: { id: string } };

    const verRestore = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(cloned.id)}/versions/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version_id: verData.snapshot.id }),
    });
    assert.equal(verRestore.status, 200);

    const expRes = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(firstId)}/export-logical`);
    assert.equal(expRes.status, 200);
    const exported = await expRes.json();

    const impRes = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(cloned.id)}/import-logical`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(exported),
    });
    assert.equal(impRes.status, 200);

    const simRes = await fetch(`${desktopUrl}/api/macropads/${encodeURIComponent(cloned.id)}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "btn_1", kind: "click", dry_run: true }),
    });
    assert.equal(simRes.status, 200);
    const simJson = (await simRes.json()) as { dry_run: boolean; led_frame: { status_leds: unknown[] } };
    assert.equal(simJson.dry_run, true);
    assert.equal(simJson.led_frame.status_leds.length, 3);
  } finally {
    await new Promise<void>((resolve) => nonDesktopSrv.close(() => resolve()));
    await new Promise<void>((resolve) => desktopSrv.close(() => resolve()));
  }

  // SmartHome capability-aware targets + command lifecycle dedup over WS
  const testKey = "mp-cap-lifecycle-key";
  const srv = await startSmartHomeTestServer({
    SMARTHOME_INSTANCE: "test",
    SMARTHOME_TEST_API_KEY: testKey,
  });
  const bleSim = new BleSimulatorManager();

  try {
    const hdrs = await loginAdmin(srv.baseUrl);
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();

    // Add both an RGB strip and a SwitchBot switch
    const rgbStrip = bleSim.createFromInput({ template_id: "govee_h617a", name: "Cap_RGB", address: "A4:C1:38:99:00:01" });
    const relay = bleSim.createFromInput({ template_id: "switchbot_relay", name: "Cap_Relay", address: "A4:C1:38:99:00:02" });
    await bleSim.syncToBridge(bridge, rgbStrip.address);
    await bleSim.syncToBridge(bridge, relay.address);

    const rgbRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "RGB Strip", address: rgbStrip.address, plugin_id: "govee_h617a", group_id: 1 }),
    });
    const relRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "Schaltrelais", address: relay.address, plugin_id: "switchbot_relay", group_id: 1 }),
    });
    const rgbId = ((await rgbRes.json()) as { bundle_id: number }).bundle_id;
    const relId = ((await relRes.json()) as { bundle_id: number }).bundle_id;

    const enableRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    const { macropad_plugin_key: pluginKey } = (await enableRes.json()) as { macropad_plugin_key: string };

    const targetsRes = await fetch(`${srv.baseUrl}/api/plugins/macropad/targets`, {
      headers: { "X-Macropad-Plugin-Key": pluginKey },
    });
    assert.equal(targetsRes.status, 200);
    const targetsJson = (await targetsRes.json()) as {
      bundles: Array<{
        id: number;
        capabilities: { on: boolean; brightness: boolean; color: boolean; supported_properties: string[] };
      }>;
    };
    const tRgb = targetsJson.bundles.find((b) => b.id === rgbId)!;
    const tRel = targetsJson.bundles.find((b) => b.id === relId)!;
    assert.equal(tRgb.capabilities.color, true);
    assert.equal(tRgb.capabilities.brightness, true);
    assert.equal(tRel.capabilities.on, true);
    assert.equal(tRel.capabilities.color, false);
    assert.equal(tRel.capabilities.brightness, false);

    // Sync controller and verify WS command lifecycle & dedup
    const ctrl = normalizeMacropadController({
      id: "mp_cmd_life",
      name: "Lifecycle Pad",
      board_id: "esp32-devkit-30",
      cols: 1,
      rows: 1,
      wiring_mode: "direct",
      plugin_connected: true,
      controls: [
        {
          id: "b1",
          label: "Step",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {},
          bindings: [
            {
              id: "bind_vc",
              trigger: "click",
              action: "value_change",
              target_kind: "smarthome",
              bundle_id: rgbId,
              value_change: { target_type: "smarthome", bundle_id: rgbId, property: "brightness", mode: "relative", step: 25, min: 0, max: 100, bounds: "clamp" },
            },
          ],
        },
      ],
    });
    const syncR = await fetch(`${srv.baseUrl}/api/plugins/macropad/controllers/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Macropad-Plugin-Key": pluginKey },
      body: JSON.stringify({ controller: ctrl }),
    });
    assert.equal(syncR.status, 200);
    const { device_token: token } = (await syncR.json()) as { device_token: string };

    const ws = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: `Bearer ${token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", proto: 1, chip: "esp32", fw: "macropad-3.0.0" }));
    await new Promise((r) => setTimeout(r, 80));

    const ackPromise = new Promise<Record<string, unknown>>((resolve) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.t === "macropad_ack" && msg.cmd_id === "dedup_cmd_1") resolve(msg);
      });
    });
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "dedup_cmd_1", control_id: "b1", trigger: "click" }));
    const ack1 = await ackPromise;
    assert.equal(ack1.ok, true);

    // Send same cmd_id again -> should be deduplicated without incrementing brightness a second time
    const ack2Promise = new Promise<Record<string, unknown>>((resolve) => {
      const h = (raw: WebSocket.RawData) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.t === "macropad_ack" && msg.cmd_id === "dedup_cmd_1") {
          ws.off("message", h);
          resolve(msg);
        }
      };
      ws.on("message", h);
    });
    ws.send(JSON.stringify({ t: "macropad_event", cmd_id: "dedup_cmd_1", control_id: "b1", trigger: "click" }));
    const ack2 = await ack2Promise;
    assert.equal(ack2.deduplicated, true);

    const cmdsRes = await fetch(`${srv.baseUrl}/api/plugins/macropad/commands`, {
      headers: { "X-Macropad-Plugin-Key": pluginKey },
    });
    assert.equal(cmdsRes.status, 200);
    const cmdsData = (await cmdsRes.json()) as { commands: Array<{ cmd_id: string; stage: string }> };
    const foundCmd = cmdsData.commands.find((c) => c.cmd_id === "dedup_cmd_1");
    assert.ok(foundCmd);
    assert.equal(foundCmd.stage, "executed");

    ws.close();
  } finally {
    for (const b of bleSim.list()) bleSim.stopAutoStream(b.address);
    await srv.stop();
  }
});

test("Macropad Studio frontend assets (index.html, style.css, app.js, studio-modules.js) satisfy syntax, offline & terminology invariants", () => {
  const pubDir = path.resolve(process.cwd(), "macropad-app", "public");
  const html = fs.readFileSync(path.join(pubDir, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(pubDir, "style.css"), "utf8");
  const appJs = fs.readFileSync(path.join(pubDir, "app.js"), "utf8");
  const studioJs = fs.readFileSync(path.join(pubDir, "studio-modules.js"), "utf8");

  // Offline guarantee: no remote URLs
  assert.equal(/https?:\/\//i.test(html), false);
  assert.equal(/https?:\/\//i.test(css), false);

  // Terminology & forbidden APIs
  for (const [name, src] of [
    ["index.html", html],
    ["app.js", appJs],
    ["studio-modules.js", studioJs],
  ] as const) {
    assert.equal(/\bTaster\b/.test(src), false, `${name} must use 'Taste' instead of 'Taster'`);
    assert.equal(/window\.(alert|open|prompt)\b/.test(src), false, `${name} must not use window.alert/open/prompt`);
  }

  // Key UI hooks present
  assert.equal(html.includes('id="controllerSwitchSelect"'), true);
  assert.equal(html.includes('id="studioNav"'), true);
  assert.equal(html.includes('id="layoutToolbar"'), true);
  assert.equal(html.includes('id="studioViewPane"'), true);
  assert.equal(html.includes('src="/studio-modules.js"'), true);
  assert.equal(appJs.includes('data-testid": "status-led-config-box"') || appJs.includes('"data-testid": "status-led-config-box"'), true);
  assert.equal(appJs.includes("Status-LED Pins ändern"), true);
  assert.equal(studioJs.includes("Status-LED Pins & Hardware-Modus"), true);
  assert.equal(studioJs.includes("GPIO Pin (optional für eigene Status-/Zusatz-LED)"), true);

  // Syntax check via vm.Script (parses without executing)
  new vm.Script(appJs, { filename: "macropad-app/public/app.js" });
  new vm.Script(studioJs, { filename: "macropad-app/public/studio-modules.js" });
});

test("Status-LED pin configuration preserves null, validates missing pins, auto-assigns S3 triple_gpio, and emits firmware error_behavior", () => {
  const boards = loadBoards();
  const esp32 = boards["esp32-devkit-30"];
  const esp32s3 = boards["esp32s3-devkitc-1"];
  assert.ok(esp32 && esp32s3);

  // 1) Explicit null on ws2812_pin or triple_gpio pins must stay null (not silently reset to GPIO 4 / 22 / 23)
  const missingWs = normalizeMacropadController({
    id: "mp_sled_null",
    name: "Null WS2812 Pin",
    board_id: "esp32-devkit-30",
    cols: 1,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "triple_ws2812",
      ws2812_pin: null,
      pins: [4, 22, 23],
      error_behavior: "all_red",
    },
    controls: [{ id: "b1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, layers: {}, bindings: [] }],
  });
  assert.equal(missingWs.status_leds.ws2812_pin, null);
  const valWs = validateMacropadConfig(esp32, "a", missingWs);
  assert.equal(valWs.valid, false);
  assert.equal(valWs.errors.some((e) => e.includes("WS2812") && e.includes("Kein gültiger GPIO-Pin")), true);

  // 2) single mode with explicit null pin must also fail validation instead of silently passing
  const missingSingle = normalizeMacropadController({
    id: "mp_sled_single",
    name: "Null Single Pin",
    board_id: "esp32-devkit-30",
    cols: 1,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "single",
      pins: [null],
      error_behavior: "led3_steady",
    },
    controls: [{ id: "b1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, layers: {}, bindings: [] }],
  });
  assert.equal(missingSingle.status_leds.pins[0], null);
  const valSingle = validateMacropadConfig(esp32, "a", missingSingle);
  assert.equal(valSingle.valid, false);
  assert.equal(valSingle.errors.some((e) => e.includes("Status-LED")), true);

  // 3) Switching to ESP32-S3 (which lacks GPIO 22/23) + triple_gpio auto-assigns 3 valid S3 GPIOs
  const s3Triple = normalizeMacropadController({
    id: "mp_s3_triple",
    name: "S3 Triple",
    board_id: "esp32s3-devkitc-1",
    cols: 2,
    rows: 1,
    wiring_mode: "direct",
    status_leds: {
      mode: "triple_gpio",
      pins: [4, 22, 23],
      error_behavior: "led3_red_blink",
    },
    extra_leds: [{ id: "xl1", label: "Alarm LED", led_index: 2, pin: 22, default_color: "#ef4444" }],
    controls: [
      { id: "b1", label: "K1", kind: "button", row: 0, col: 0, pin: 4, layers: {}, bindings: [] },
      { id: "b2", label: "K2", kind: "button", row: 0, col: 1, pin: 5, layers: {}, bindings: [] },
    ],
  });
  const s3Auto = autoAssignMacropadPins(esp32s3, "a", s3Triple);
  assert.equal(s3Auto.validation.valid, true, `S3 triple_gpio invalid: ${s3Auto.validation.errors.join("; ")}`);
  const s3GpioSet = new Set(esp32s3.pins.map((p) => p.gpio).filter((g): g is number => typeof g === "number"));
  for (const p of s3Auto.controller.status_leds.pins) {
    assert.equal(typeof p, "number");
    assert.equal(s3GpioSet.has(p!), true);
  }
  assert.equal(new Set(s3Auto.controller.status_leds.pins).size, 3);
  assert.notEqual(s3Auto.controller.extra_leds?.[0]?.pin, 22);
  assert.equal(s3GpioSet.has(s3Auto.controller.extra_leds?.[0]?.pin as number), true);

  // 4) Firmware generation emits STATUS_ERROR_BEHAVIOR_* and triple_gpio / WS2812 pin constants
  const fwTriple = buildMacropadFirmwareFiles({ ...s3Auto.controller, plugin_connected: false }, { board: esp32s3 });
  assert.equal(fwTriple.sketchIno.includes("#define STATUS_LED_MODE_TRIPLE_GPIO 1"), true);
  assert.equal(fwTriple.sketchIno.includes("#define STATUS_ERROR_BEHAVIOR_LED3_RED_BLINK 1"), true);
  assert.equal(
    fwTriple.sketchIno.includes(
      `STATUS_GPIO_PINS[3] = { ${s3Auto.controller.status_leds.pins[0]}, ${s3Auto.controller.status_leds.pins[1]}, ${s3Auto.controller.status_leds.pins[2]} }`,
    ),
    true,
  );

  const fwWsSteady = buildMacropadFirmwareFiles(
    normalizeMacropadController({
      ...s3Auto.controller,
      board_id: "esp32-devkit-30",
      status_leds: { mode: "triple_ws2812", ws2812_pin: 19, pins: [19, null, null], error_behavior: "led3_steady" },
      controls: [{ id: "b1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, layers: {}, bindings: [] }],
      extra_leds: [],
    }),
    { board: esp32 },
  );
  assert.equal(fwWsSteady.sketchIno.includes("#define STATUS_WS2812_PIN 19"), true);
  assert.equal(fwWsSteady.sketchIno.includes("#define STATUS_ERROR_BEHAVIOR_LED3_STEADY 1"), true);
});

test("Macropad Studio onboarding, capabilities, JSON import/export, non-ESP32 board & encoder without switch", async () => {
  const prevMem = process.env.MACROPAD_MEMORY_ONLY;
  process.env.MACROPAD_MEMORY_ONLY = "1";
  const mpApp = createMacropadApp({ desktop: false });
  const srv = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  try {
    // 1) Capabilities & onboarding lifecycle
    const capsRes = await fetch(`${baseUrl}/api/capabilities`);
    assert.equal(capsRes.status, 200);
    const caps = (await capsRes.json()) as {
      boards_count: number;
      virtual: { supported: boolean };
      manual: { supported: boolean };
      smarthome: { supported: boolean };
    };
    assert.ok(caps.boards_count >= 20);
    assert.equal(caps.virtual.supported, true);
    assert.equal(caps.manual.supported, true);
    assert.equal(caps.smarthome.supported, true);

    const obReset = await fetch(`${baseUrl}/api/onboarding/reset`, { method: "POST" });
    assert.equal(obReset.status, 200);
    const obBefore = (await (await fetch(`${baseUrl}/api/onboarding`)).json()) as {
      first_run: boolean;
      completed: boolean;
    };
    assert.equal(obBefore.first_run, true);
    assert.equal(obBefore.completed, false);

    const obDone = await fetch(`${baseUrl}/api/onboarding/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true, connection_mode: "virtual" }),
    });
    assert.equal(obDone.status, 200);
    const obAfter = (await (await fetch(`${baseUrl}/api/onboarding`)).json()) as {
      first_run: boolean;
      completed: boolean;
      last_connection_mode: string;
    };
    assert.equal(obAfter.first_run, false);
    assert.equal(obAfter.completed, true);
    assert.equal(obAfter.last_connection_mode, "virtual");

    // 2) Encoder with has_switch: false stays pin_sw: null on auto-pins & validates cleanly on Raspberry Pi Pico W
    const autoRes = await fetch(`${baseUrl}/api/macropads/mp_studio_1/auto-pins`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        controller: {
          id: "mp_pico_test",
          name: "Pico W Pad",
          board_id: "rpi-pico-w",
          cols: 2,
          rows: 1,
          layout_mode: "free",
          wiring_mode: "direct",
          controls: [
            { id: "btn_1", label: "Taste 1", kind: "button", row: 0, col: 0, x: 0, y: 0, w_units: 1.5, h_units: 1, layers: {}, bindings: [] },
            {
              id: "enc_no_sw",
              label: "Drehgeber ohne SW",
              kind: "encoder",
              row: 0,
              col: 1,
              x: 2,
              y: 0,
              w_units: 1,
              h_units: 1,
              pin_sw: null,
              encoder_settings: { has_switch: false, accel_enabled: true },
              layers: {},
              bindings: [],
            },
          ],
        },
      }),
    });
    assert.equal(autoRes.status, 200);
    const autoJson = (await autoRes.json()) as {
      controller: {
        board_id: string;
        controls: Array<{ id: string; pin?: number | null; pin_a?: number | null; pin_b?: number | null; pin_sw?: number | null }>;
      };
      validation: { valid: boolean; errors: string[] };
    };
    assert.equal(autoJson.validation.valid, true, `Pico W auto-pins failed: ${autoJson.validation.errors.join("; ")}`);
    const encCtrl = autoJson.controller.controls.find((c) => c.id === "enc_no_sw")!;
    assert.equal(typeof encCtrl.pin_a, "number");
    assert.equal(typeof encCtrl.pin_b, "number");
    assert.equal(encCtrl.pin_sw, null);

    // 3) Full JSON Import & Export (sanitized secrets)
    const importRes = await fetch(`${baseUrl}/api/macropads/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        replace_existing: false,
        controller: {
          ...autoJson.controller,
          id: "mp_imported_pico",
          device_token: "secret-should-be-stripped",
          smarthome_plugin_key: "secret-key",
        },
      }),
    });
    assert.equal(importRes.status, 201);
    const impJson = (await importRes.json()) as { ok: boolean; controller: { id: string; board_id: string; device_token: string | null } };
    assert.equal(impJson.ok, true);
    assert.equal(impJson.controller.board_id, "rpi-pico-w");
    assert.equal(impJson.controller.device_token, null);

    const exportRes = await fetch(`${baseUrl}/api/macropads/${encodeURIComponent(impJson.controller.id)}/export`);
    assert.equal(exportRes.status, 200);
    const expJson = (await exportRes.json()) as {
      id: string;
      board_id: string;
      device_token: string | null;
      smarthome_plugin_key: string;
      export_version: number;
    };
    assert.equal(expJson.export_version, 1);
    assert.equal(expJson.board_id, "rpi-pico-w");
    assert.equal(expJson.device_token, null);
    assert.equal(expJson.smarthome_plugin_key, "");

    // 4) Static UI hooks for onboarding & capability gating
    const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
    assert.equal(appJs.includes("hasWebSerial()"), true);
    assert.equal(appJs.includes("hasWebBluetooth()"), true);
    assert.equal(appJs.includes("Integrierte Drucktaste (SW-Pin)"), true);
    assert.equal(appJs.includes("Konfiguration importieren (.json)"), true);
    assert.equal(appJs.includes("autostart"), true);
  } finally {
    process.env.MACROPAD_MEMORY_ONLY = prevMem;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("ESP32 core version pinning, ANSI log stripping, Arduino library checks & firmware compile guards", async () => {
  // 1) Detect ESP32 Core 4.0.0 as incompatible with BLEDevice.h and select highest 3.x version
  assert.equal(
    parseInstalledEsp32CoreVersion(JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "4.0.0" }] })),
    "4.0.0",
  );
  assert.equal(
    parseInstalledEsp32CoreVersion(
      `Notice: New arduino-cli release available\n${JSON.stringify({ platforms: [{ id: "esp32:esp32", installed_version: "4.0.0" }] })}\nDone`,
    ),
    "4.0.0",
  );
  assert.equal(parseInstalledEsp32CoreVersion("ID          Installed Latest Name\nesp32:esp32 4.0.0     4.0.0  esp32"), "4.0.0");
  assert.equal(needsEsp32CoreSwitch("4.0.0"), true);
  assert.equal(needsEsp32CoreSwitch(null), true);
  assert.equal(needsEsp32CoreSwitch("3.3.7"), false);
  assert.deepEqual(findIncompatibleEsp32DirNames(["4.0.0", "3.3.13", "1.0.6", "tools"]), ["4.0.0", "1.0.6"]);

  const searchPayload = JSON.stringify({
    platforms: [
      {
        id: "esp32:esp32",
        releases: {
          "4.0.0": {},
          "3.3.13": {},
          "3.3.7": {},
          "3.0.7": {},
          "3.4.0-rc1": {},
          "2.0.17": {},
        },
      },
    ],
  });
  assert.equal(pickCompatibleEsp32CoreVersion(searchPayload), "3.3.13");

  // 2) Exact Arduino library parsing & ANSI escape stripping
  const libs = parseInstalledArduinoLibs(
    JSON.stringify({
      installed_libraries: [
        { library: { name: "ArduinoJson" } },
        { library: { name: "WebSockets" } },
      ],
    }),
  );
  assert.equal(libs.has("arduinojson"), true);
  assert.equal(libs.has("websockets"), true);
  assert.equal(libs.has("adafruit neopixel"), false);

  const rawAnsi = "\x1b[92mBenutzte Bibliothek\x1b[0m \x1b[93mWebSockets\x1b[0m 2.7.2\nfatal error: BLEDevice.h: No such file or directory";
  assert.equal(stripAnsiCodes(rawAnsi).includes("\x1b"), false);
  assert.equal(formatStudioFlashError(rawAnsi).includes("ESP32 Core 3.x"), true);
  assert.equal(
    formatStudioFlashError("fatal error: WebSocketsClient.h: No such file or directory").includes("WebSockets"),
    true,
  );
  assert.equal(formatStudioFlashError("FLASH_UPLOAD_TIMEOUT\nConnecting...").includes("BOOT-Taste"), true);
  assert.equal(formatStudioFlashError("FLASH_COMPILE_TIMEOUT").includes("Kompilieren"), true);
  assert.equal(
    formatStudioFlashError("Command failed: C:\\Users\\test\\arduino-cli.exe compile").includes("ohne Detailmeldung"),
    true,
  );

  // 3) FQBN mapping & BLE-less ESP32-S2 stripping
  assert.equal(resolveEsp32Fqbn("esp32s3").fqbn, "esp32:esp32:esp32s3:CDCOnBoot=cdc");
  assert.equal(resolveEsp32Fqbn("rpi-pico-w").supported, false);

  const boards = loadBoards(path.resolve(process.cwd(), "boards"));
  const ctrlWithBleAndSh = normalizeMacropadController(
    {
      id: "mp_fw_check",
      name: "FW Test",
      board_id: "esp32-devkit-30",
      plugin_connected: true,
      direct_targets: [{ id: "g1", name: "Govee", transport: "ble_gatt", ble_mac: "A4:C1:38:00:11:22", ble_protocol: "govee_h617a" }],
    },
    "mp_fw_check",
  );
  const rawEsp32 = buildMacropadFirmwareFiles(ctrlWithBleAndSh, { board: boards["esp32-devkit-30"] });
  const preppedEsp32 = prepareStudioFirmwareFiles(rawEsp32, "esp32");
  assert.equal(preppedEsp32.sketchIno.includes("#include <BLEDevice.h>"), true);
  assert.equal(preppedEsp32.sketchIno.includes("ESP_ARDUINO_VERSION_MAJOR >= 4"), true);
  assert.equal(preppedEsp32.sketchIno.includes("!__has_include(<WebSocketsClient.h>)"), true);
  assert.deepEqual(
    preppedEsp32.requiredLibraries.map((l) => l.name),
    ["Adafruit NeoPixel", "WebSockets", "ArduinoJson"],
  );

  const preppedS2 = prepareStudioFirmwareFiles(rawEsp32, "esp32s2");
  assert.equal(preppedS2.sketchIno.includes("#include <BLEDevice.h>"), false);
  assert.equal(preppedS2.sketchIno.includes("#define DIRECT_BLE_ENABLED 0"), true);

  // 4) Standalone firmware without plugin_connected must still omit WebSocketsClient
  const standaloneCtrl = normalizeMacropadController({ id: "mp_solo", board_id: "esp32-devkit-30", plugin_connected: false }, "mp_solo");
  const preppedSolo = prepareStudioFirmwareFiles(
    buildMacropadFirmwareFiles(standaloneCtrl, { board: boards["esp32-devkit-30"] }),
    "esp32",
  );
  assert.equal(preppedSolo.sketchIno.includes("WebSocketsClient"), false);
  assert.deepEqual(
    preppedSolo.requiredLibraries.map((l) => l.name),
    ["Adafruit NeoPixel"],
  );
});

test("ESP32-C3 injects BLE HID driver, robust BLE LED connect & write-with-response, and SmartHome LAN IP / Serial Bridge API", async () => {
  const boards = loadBoards(path.resolve(process.cwd(), "boards"));
  const c3Board = boards["esp32c3-supermini"] || boards["esp32-devkit-30"];
  const s3Board = boards["esp32s3-devkitc-1"];
  assert.ok(c3Board && s3Board);

  const c3Ctrl = normalizeMacropadController(
    {
      id: "mp_c3_ble_hid",
      name: "C3 BLE Pad",
      board_id: c3Board.id,
      plugin_connected: false,
      direct_targets: [
        { id: "govee1", name: "Govee Strip", transport: "ble_gatt", ble_mac: "A4:C1:38:AA:BB:CC", ble_protocol: "govee_h617a" },
        { id: "neo1", name: "Desk NeoPixel", transport: "neopixel", neo_pin: 5, neo_count: 8 },
      ],
      controls: [
        {
          id: "k1",
          label: "Hotkey",
          kind: "button",
          row: 0,
          col: 0,
          pin: 2,
          bindings: [
            { id: "bk1", trigger: "click", action: "hotkey", keys: ["Ctrl", "Shift", "M"], target_kind: "hid" },
            { id: "bk2", trigger: "double_click", action: "text", text: "Hallo!", target_kind: "hid" },
          ],
        },
        {
          id: "k2",
          label: "Media",
          kind: "button",
          row: 0,
          col: 1,
          pin: 3,
          bindings: [{ id: "bm1", trigger: "click", action: "media", media: "play_pause", target_kind: "hid" }],
        },
      ],
    },
    "mp_c3_ble_hid",
  );

  // Use esp32c3 chip explicitly to test non-USB-HID BLE HID injection + MAC-less Browser-Bluetooth LED target
  const c3WithBrowserBle = normalizeMacropadController(
    {
      ...c3Ctrl,
      direct_targets: [
        { id: "govee_web", name: "ihoment_H617A_9F12", transport: "ble_gatt", ble_mac: "", ble_protocol: "govee_h617a" },
        { id: "neo1", name: "Desk NeoPixel", transport: "neopixel", neo_pin: 5, neo_count: 8 },
      ],
    },
    "mp_c3_ble_hid",
  );
  const rawC3 = buildMacropadFirmwareFiles(c3WithBrowserBle, { board: { ...c3Board, chip: "esp32c3" } });
  const preppedC3 = prepareStudioFirmwareFiles(rawC3, "esp32c3");
  assert.equal(preppedC3.bleHidEnabled, true);
  assert.equal(preppedC3.sketchIno.includes("#include <BLEHIDDevice.h>"), true);
  assert.equal(preppedC3.sketchIno.includes("#define BLE_HID_ENABLED 1"), true);
  assert.equal(preppedC3.sketchIno.includes("startBleHidService();"), true);
  assert.equal(preppedC3.sketchIno.includes("triggerBleHidHotkey(st.payload);"), true);
  assert.equal(preppedC3.sketchIno.includes("triggerBleHidText(st.payload);"), true);
  assert.equal(preppedC3.sketchIno.includes("triggerBleHidMedia(st.payload);"), true);
  assert.equal(preppedC3.sketchIno.includes("connectBleTargetRobust(client, t.bleMac, t.name, t.bleSvc, targetIdx"), true);
  assert.equal(preppedC3.sketchIno.includes("ensureBleTargetCharacteristic(targetIdx)"), true);
  assert.equal(preppedC3.sketchIno.includes("bleNameMatchesTarget"), true);
  assert.equal(preppedC3.sketchIno.includes("discoveredBleMac"), true);
  assert.equal(preppedC3.sketchIno.includes("strlen(t.name) > 0"), true);
  assert.equal(preppedC3.sketchIno.includes("canWriteNoResponse()"), true);
  assert.equal(preppedC3.sketchIno.includes("if (!bleHidConnected) BLEDevice::startAdvertising();"), true);
  assert.equal(preppedC3.sketchIno.includes("strip.begin();"), true);
  // Single BLEDevice::init call
  assert.equal((preppedC3.sketchIno.match(/BLEDevice::init\(/g) || []).length, 1);

  // ESP32-S3 has native USB-HID -> must NOT inject BLE HID driver
  const s3Ctrl = normalizeMacropadController({ ...c3Ctrl, id: "mp_s3_usb_hid", board_id: s3Board.id }, "mp_s3_usb_hid");
  const rawS3 = buildMacropadFirmwareFiles(s3Ctrl, { board: s3Board });
  const preppedS3 = prepareStudioFirmwareFiles(rawS3, "esp32s3");
  assert.equal(preppedS3.bleHidEnabled, false);
  assert.equal(preppedS3.sketchIno.includes('#include "USBHIDKeyboard.h"'), true);
  assert.equal(preppedS3.sketchIno.includes("#define BLE_HID_ENABLED 1"), false);

  // Capabilities, Firmware LAN IP resolution & Serial Bridge endpoints
  const prevMem = process.env.MACROPAD_MEMORY_ONLY;
  process.env.MACROPAD_MEMORY_ONLY = "1";
  const mpApp = createMacropadApp({ desktop: false });
  const srv = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  try {
    const capsRes = await fetch(`${baseUrl}/api/capabilities`);
    assert.equal(capsRes.status, 200);
    const caps = (await capsRes.json()) as {
      smarthome: { lan_ipv4: string | null };
      wifi: { last_ssid: string };
      usb_serial: { bridge_supported: boolean; bridge_running: boolean };
    };
    assert.equal("lan_ipv4" in caps.smarthome, true);
    assert.equal(typeof caps.wifi.last_ssid, "string");
    assert.equal(typeof caps.usb_serial.bridge_supported, "boolean");
    assert.equal(caps.usb_serial.bridge_running, false);

    const fwRes = await fetch(`${baseUrl}/api/macropads/mp_c3/firmware`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        controller: { ...c3Ctrl, plugin_connected: true, smarthome_url: "http://127.0.0.1:3000" },
        wifi_ssid: "TestHomeWifi",
        wifi_pass: "SecretPass123",
      }),
    });
    assert.equal(fwRes.status, 200);
    const fwJson = (await fwRes.json()) as {
      sketchIno: string;
      resolvedServerHost: string;
      resolvedServerPort: number;
    };
    assert.notEqual(fwJson.resolvedServerHost, "127.0.0.1");
    assert.notEqual(fwJson.resolvedServerHost.toLowerCase(), "localhost");
    assert.equal(fwJson.resolvedServerPort, 3000);
    assert.equal(fwJson.sketchIno.includes('WIFI_SSID = "TestHomeWifi"'), true);
    assert.equal(fwJson.sketchIno.includes('WIFI_PASS = "SecretPass123"'), true);
    assert.equal(fwJson.sketchIno.includes(`SH_HOST = "${fwJson.resolvedServerHost}"`), true);

    const brRes = await fetch(`${baseUrl}/api/serial/bridge/status`);
    assert.equal(brRes.status, 200);
    const brJson = (await brRes.json()) as { running: boolean; events_count: number };
    assert.equal(brJson.running, false);
    assert.equal(brJson.events_count, 0);

    const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
    assert.equal(appJs.includes("Bluetooth-Tastatur (BLE HID) aktiv"), true);
    assert.equal(appJs.includes("USB-Live-Brücke"), true);
    assert.equal(appJs.includes("WLAN-Name (2,4 GHz SSID)"), true);
  } finally {
    process.env.MACROPAD_MEMORY_ONLY = prevMem;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("Automatic BLE reconnection logic for previously paired devices returning into range (pure state machine, firmware, API, UI)", async () => {
  // 1) Pure backoff schedule: 2s -> 4s -> 8s -> 16s -> 30s capped
  assert.equal(computeReconnectBackoffMs(0), 2000);
  assert.equal(computeReconnectBackoffMs(1), 4000);
  assert.equal(computeReconnectBackoffMs(2), 8000);
  assert.equal(computeReconnectBackoffMs(3), 16000);
  assert.equal(computeReconnectBackoffMs(4), 30000);
  assert.equal(computeReconnectBackoffMs(9), 30000);

  // 2) Advertisement matching: MAC match, MAC-less Browser-Bluetooth name match, Service UUID match, ignore generic placeholders
  const pairedBrowser: PairedBleDeviceRecord = {
    key: "target:led_web_1",
    targetId: "led_web_1",
    controllerId: "mp_1",
    name: "ihoment_H617A_9F12",
    bleMac: "",
    bleProtocol: "govee_h617a",
    bleServiceUuid: "00010203-0405-0607-0809-0a0b0c0d1910",
    bleCharUuid: "00010203-0405-0607-0809-0a0b0c0d2b11",
    webDeviceId: "wb-dev-9f12",
    autoReconnect: true,
    status: "connected",
    pairedAt: "2026-12-09T00:00:00.000Z",
    lastSeenAt: "2026-12-09T00:00:00.000Z",
    lastConnectedAt: "2026-12-09T00:00:00.000Z",
    lastDisconnectedAt: null,
    reconnectAttempts: 0,
    nextRetryAtMs: 0,
    lastRssi: -55,
    lastError: null,
  };
  const pairedManualDisabled: PairedBleDeviceRecord = {
    ...pairedBrowser,
    key: "mac:11:22:33:44:55:66",
    targetId: "led_manual_2",
    name: "ELK-BLEDOM",
    bleMac: "11:22:33:44:55:66",
    bleServiceUuid: "0000fff0-0000-1000-8000-00805f9b34fb",
    autoReconnect: false,
    status: "out_of_range",
  };

  assert.equal(
    matchesBleAdvertisement(pairedBrowser, { address: "A4:C1:38:9F:12:01", name: "ihoment_H617A_9F12" }),
    true,
  );
  assert.equal(
    matchesBleAdvertisement(pairedBrowser, {
      address: "A4:C1:38:9F:12:01",
      name: "Unknown",
      service_uuids: ["00010203-0405-0607-0809-0a0b0c0d1910"],
    }),
    true,
  );
  assert.equal(
    matchesBleAdvertisement({ ...pairedBrowser, name: "Neue BLE-LED", bleServiceUuid: "" }, { address: "AA:BB:CC:DD:EE:FF", name: "Neue BLE-LED" }),
    false,
  );

  // Simulate device leaving range then coming back into range
  const t0 = 1_700_000_000_000;
  const outRec = markPairedDeviceOutOfRange(pairedBrowser, t0, "Link lost");
  assert.equal(outRec.status, "out_of_range");
  assert.equal(outRec.nextRetryAtMs, t0 + 2000);
  assert.equal(planReconnectActions([outRec, pairedManualDisabled], t0 + 500).length, 0);
  assert.equal(planReconnectActions([outRec, pairedManualDisabled], t0 + 2000).length, 1);

  const failedOnce = recordConnectAttemptResult(outRec, false, t0 + 2000, "Timeout");
  assert.equal(failedOnce.reconnectAttempts, 1);
  assert.equal(failedOnce.nextRetryAtMs, t0 + 2000 + 2000);

  const scanRes = reconcilePairedDevicesWithScan(
    [failedOnce, pairedManualDisabled],
    [
      { address: "A4:C1:38:9F:12:01", name: "ihoment_H617A_9F12", rssi: -62, address_type: 0 },
      { address: "11:22:33:44:55:66", name: "ELK-BLEDOM", rssi: -70 },
    ],
    t0 + 10_000,
  );
  // autoReconnect=true target returned in range and resolved its missing MAC; autoReconnect=false did not queue reconnect
  assert.equal(scanRes.returnedInRange.length, 1);
  assert.equal(scanRes.returnedInRange[0].status, "reconnecting");
  assert.equal(scanRes.returnedInRange[0].bleMac, "A4:C1:38:9F:12:01");
  assert.deepEqual(scanRes.resolvedMacs, [{ key: "target:led_web_1", bleMac: "A4:C1:38:9F:12:01" }]);
  assert.equal(scanRes.records[1].status, "out_of_range");

  const reconnected = recordConnectAttemptResult(scanRes.records[0], true, t0 + 10_200);
  assert.equal(reconnected.status, "connected");
  assert.equal(reconnected.reconnectAttempts, 0);
  assert.equal(reconnected.lastError, null);

  // 3) ESP32 Firmware codegen: persistent BLE clients, NVS pairing, disconnect callback, advertising watchdog, loop reconnector
  const boards = loadBoards(path.resolve(process.cwd(), "boards"));
  const c3Board = boards["esp32c3-supermini"] || boards["esp32-devkit-30"];
  const ctrl = normalizeMacropadController(
    {
      id: "mp_ble_reconn",
      name: "Reconnect Pad",
      board_id: c3Board.id,
      plugin_connected: false,
      direct_targets: [
        { id: "t_auto", name: "ihoment_H617A_9F12", transport: "ble_gatt", ble_mac: "", ble_protocol: "govee_h617a" },
        { id: "t_manual", name: "ELK-Strip", transport: "ble_gatt", ble_mac: "11:22:33:44:55:66", ble_protocol: "duoco_strip" },
      ],
      controls: [
        {
          id: "b1",
          label: "LED",
          kind: "button",
          row: 0,
          col: 0,
          pin: 2,
          bindings: [
            { id: "bb1", trigger: "click", action: "toggle", target_kind: "direct_led", direct_target_id: "t_auto" },
            { id: "bb2", trigger: "double_click", action: "hotkey", keys: ["Ctrl", "Alt", "L"], target_kind: "hid" },
          ],
        },
      ],
    },
    "mp_ble_reconn",
  );
  const raw = buildMacropadFirmwareFiles(ctrl, { board: { ...c3Board, chip: "esp32c3" } });
  const prepped = prepareStudioFirmwareFiles(raw, "esp32c3", { autoReconnectByTarget: [true, false] });
  assert.equal(prepped.sketchIno.includes("#include <Preferences.h>"), true);
  assert.equal(prepped.sketchIno.includes("class MacropadBleTargetClientCallbacks : public BLEClientCallbacks"), true);
  assert.equal(prepped.sketchIno.includes("savePairedBleTargetToNvs("), true);
  assert.equal(prepped.sketchIno.includes("initPairedBleTargets();"), true);
  assert.equal(prepped.sketchIno.includes("maintainBleTargetReconnects(now);"), true);
  assert.equal(prepped.sketchIno.includes("maintainBleHidAdvertising(now);"), true);
  assert.equal(prepped.sketchIno.includes("maintainBleConnections(now);"), true);
  assert.equal(prepped.sketchIno.includes("static bool bleAutoReconnect[16] = { true, false,"), true);
  // Must NOT wrap void writeValue(...) in an if condition
  assert.equal(prepped.sketchIno.includes("if (!chr->writeValue("), false);
  // Must NOT disconnect/delete persistent client after a normal applyDirectTarget / writeRawBleHex write
  assert.equal(prepped.sketchIno.includes("client->disconnect();\n  delete client;\n  setLedHealth(LED_TX_OK)"), false);

  // 4) Backend REST API: /api/ble/paired + status transitions + /api/ble/reconnect/check MAC backfill + UI assertions
  const prevMem = process.env.MACROPAD_MEMORY_ONLY;
  process.env.MACROPAD_MEMORY_ONLY = "1";
  const mpApp = createMacropadApp({ desktop: false });
  const srv = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  try {
    const createRes = await fetch(`${baseUrl}/api/macropads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "mp_reconn_api",
        name: "BLE AutoReconnect Test",
        board_id: c3Board.id,
        direct_targets: [
          {
            id: "t_web_1",
            name: "ihoment_H617A_9F12",
            transport: "ble_gatt",
            ble_mac: "",
            ble_protocol: "govee_h617a",
            web_device_id: "web_9f12",
            auto_reconnect: true,
          },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      direct_targets: Array<{ id: string; auto_reconnect?: boolean; web_device_id?: string }>;
    };
    assert.equal(created.direct_targets[0].auto_reconnect, true);
    assert.equal(created.direct_targets[0].web_device_id, "web_9f12");

    const pairedRes = await fetch(`${baseUrl}/api/ble/paired`);
    assert.equal(pairedRes.status, 200);
    const pairedJson = (await pairedRes.json()) as { items: PairedBleDeviceRecord[]; due_count: number };
    const webEntry = pairedJson.items.find((i) => i.targetId === "t_web_1");
    assert.ok(webEntry);

    const outStatusRes = await fetch(`${baseUrl}/api/ble/paired/${encodeURIComponent(webEntry.key)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "out_of_range", error: "Out of range" }),
    });
    assert.equal(outStatusRes.status, 200);
    const outJson = (await outStatusRes.json()) as { device: PairedBleDeviceRecord };
    assert.equal(outJson.device.status, "out_of_range");

    const checkRes = await fetch(`${baseUrl}/api/ble/reconnect/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        advertisements: [{ address: "A4:C1:38:77:88:99", name: "ihoment_H617A_9F12", rssi: -58 }],
      }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = (await checkRes.json()) as {
      returned_in_range: PairedBleDeviceRecord[];
      resolved_macs: Array<{ key: string; bleMac: string }>;
    };
    assert.equal(checkJson.returned_in_range.some((d) => d.targetId === "t_web_1"), true);
    assert.equal(checkJson.resolved_macs.some((r) => r.bleMac === "A4:C1:38:77:88:99"), true);

    // Backfilled MAC must persist on controller direct_targets
    const listAfter = (await (await fetch(`${baseUrl}/api/macropads`)).json()) as Array<{
      id: string;
      direct_targets: Array<{ id: string; ble_mac?: string }>;
    }>;
    const updatedTgt = listAfter.find((c) => c.id === "mp_reconn_api")?.direct_targets.find((t) => t.id === "t_web_1");
    assert.equal(updatedTgt?.ble_mac, "A4:C1:38:77:88:99");

    // Firmware API honors auto_reconnect=false override
    const fwFalseRes = await fetch(`${baseUrl}/api/macropads/mp_reconn_api/firmware`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        controller: {
          ...created,
          direct_targets: [{ ...created.direct_targets[0], ble_mac: "A4:C1:38:77:88:99", auto_reconnect: false }],
        },
      }),
    });
    assert.equal(fwFalseRes.status, 200);
    const fwFalseJson = (await fwFalseRes.json()) as { sketchIno: string };
    assert.equal(fwFalseJson.sketchIno.includes("static bool bleAutoReconnect[16] = { false,"), true);

    const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
    assert.equal(appJs.includes("restorePreviouslyPairedWebBluetoothDevices"), true);
    assert.equal(appJs.includes("watchAdvertisements"), true);
    assert.equal(appJs.includes("gattserverdisconnected"), true);
    assert.equal(appJs.includes("Automatisch wiederverbinden (sobald wieder in Reichweite)"), true);
    assert.equal(appJs.includes("Reichweite prüfen"), true);
  } finally {
    process.env.MACROPAD_MEMORY_ONLY = prevMem;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("Paired BLE live RSSI signal strength classification, firmware telemetry, API, and dashboard panel", async () => {
  // 1) Pure RSSI normalization and tier/bar classification
  assert.equal(normalizeBleRssi(-58), -58);
  assert.equal(normalizeBleRssi(-58.4), -58);
  assert.equal(normalizeBleRssi(0), null);
  assert.equal(normalizeBleRssi(12), null);
  assert.equal(normalizeBleRssi(-140), null);
  assert.equal(normalizeBleRssi(null), null);

  assert.deepEqual(classifyBleRssi(-55, "connected"), {
    rssi: -55,
    bars: 4,
    tier: "excellent",
    label: "Sehr stark",
    dbmText: "-55 dBm",
    percent: 75,
  });
  assert.equal(classifyBleRssi(-68, "connected").bars, 3);
  assert.equal(classifyBleRssi(-68, "connected").tier, "good");
  assert.equal(classifyBleRssi(-79, "connected").bars, 2);
  assert.equal(classifyBleRssi(-79, "connected").tier, "fair");
  assert.equal(classifyBleRssi(-93, "connected").bars, 1);
  assert.equal(classifyBleRssi(-93, "connected").tier, "weak");
  assert.equal(classifyBleRssi(null, "paired_idle").bars, 0);
  assert.equal(classifyBleRssi(-55, "out_of_range").bars, 0);
  assert.equal(classifyBleRssi(-55, "out_of_range").label, "Außer Reichweite");

  // 2) Firmware emits live BLE RSSI sampling on ESP32 targets
  const c3Board = Object.values(loadBoards()).find((b) => String(b.chip || "").toLowerCase() === "esp32c3")!;
  assert.ok(c3Board);
  const ctrl = normalizeMacropadController(
    {
      name: "RSSI Test Pad",
      board_id: c3Board.id,
      direct_targets: [
        {
          id: "t_rssi_1",
          name: "Govee_H617A_1122",
          transport: "ble_gatt",
          ble_mac: "A4:C1:38:22:33:44",
          ble_protocol: "govee_h617a",
          auto_reconnect: true,
        },
      ],
      controls: [{ id: "btn1", label: "Licht", kind: "button", row: 0, col: 0, pin: 2, bindings: [] }],
    },
    "mp_rssi_fw",
  );
  const rawFw = buildMacropadFirmwareFiles(ctrl, { board: { ...c3Board, chip: "esp32c3" } });
  const preppedFw = prepareStudioFirmwareFiles(rawFw, "esp32c3");
  assert.equal(preppedFw.sketchIno.includes("sampleConnectedBleRssi(now);"), true);
  assert.equal(preppedFw.sketchIno.includes("->getRssi()"), true);
  assert.equal(preppedFw.sketchIno.includes('\\"rssi\\":%d'), true);

  // 3) Backend API accepts & serves live RSSI + signal classification
  const prevMem = process.env.MACROPAD_MEMORY_ONLY;
  process.env.MACROPAD_MEMORY_ONLY = "1";
  const mpApp = createMacropadApp({ desktop: false });
  const srv = await new Promise<http.Server>((resolve) => {
    const s = mpApp.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  try {
    const createRes = await fetch(`${baseUrl}/api/ble/paired`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "t_dash_rssi",
        name: "Wohnzimmer Strip",
        ble_mac: "AA:BB:CC:11:22:33",
        ble_protocol: "govee_h617a",
        status: "connected",
        rssi: -59,
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      device: PairedBleDeviceRecord & { signal: BleRssiClassification };
    };
    assert.equal(createdJson.device.lastRssi, -59);
    assert.equal(createdJson.device.signal.bars, 4);
    assert.equal(createdJson.device.signal.tier, "excellent");

    const updRes = await fetch(`${baseUrl}/api/ble/paired/${encodeURIComponent(createdJson.device.key)}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "connected", rssi: -81 }),
    });
    assert.equal(updRes.status, 200);
    const updJson = (await updRes.json()) as {
      device: PairedBleDeviceRecord & { signal: BleRssiClassification };
    };
    assert.equal(updJson.device.lastRssi, -81);
    assert.equal(updJson.device.signal.bars, 2);
    assert.equal(updJson.device.signal.label, "Mäßig");

    const listRes = await fetch(`${baseUrl}/api/ble/paired`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      items: Array<PairedBleDeviceRecord & { signal: BleRssiClassification }>;
    };
    const found = listJson.items.find((i) => i.targetId === "t_dash_rssi");
    assert.ok(found);
    assert.equal(found.signal.dbmText, "-81 dBm");
    assert.equal(found.signal.bars, 2);

    // Updating starter target d_led_desk with a real MAC must keep its mac: key across GET /api/ble/paired sync
    const deskPairRes = await fetch(`${baseUrl}/api/ble/paired`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_id: "d_led_desk",
        controller_id: "mp_studio_1",
        name: "Schreibtisch-LED (Direkt BLE)",
        ble_mac: "AA:BB:CC:00:11:22",
        ble_protocol: "govee_h617a",
        status: "connected",
        rssi: -56,
      }),
    });
    assert.equal(deskPairRes.status, 200);
    await fetch(`${baseUrl}/api/ble/paired`);
    const deskUpdRes = await fetch(`${baseUrl}/api/ble/paired/${encodeURIComponent("mac:AA:BB:CC:00:11:22")}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "connected", rssi: -52 }),
    });
    assert.equal(deskUpdRes.status, 200);
    const deskUpdJson = (await deskUpdRes.json()) as {
      device: PairedBleDeviceRecord & { signal: BleRssiClassification };
    };
    assert.equal(deskUpdJson.device.key, "mac:AA:BB:CC:00:11:22");
    assert.equal(deskUpdJson.device.signal.dbmText, "-52 dBm");

    // 4) Dashboard & frontend asset checks
    const studioModulesJs = fs.readFileSync(
      path.resolve(process.cwd(), "macropad-app", "public", "studio-modules.js"),
      "utf8",
    );
    const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
    const styleCss = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "style.css"), "utf8");
    assert.equal(studioModulesJs.includes("dashboard-ble-rssi-panel"), true);
    assert.equal(studioModulesJs.includes("bleRssiPollTimer"), true);
    assert.equal(appJs.includes("renderBleRssiMeter"), true);
    assert.equal(styleCss.includes(".ble-rssi-bars"), true);
  } finally {
    process.env.MACROPAD_MEMORY_ONLY = prevMem;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("ESP32-S3 GPIO 7 availability, configurable matrix scan direction, and modal scroll preservation", async () => {
  const boards = loadBoards(path.resolve(process.cwd(), "boards"));
  const esp32 = boards["esp32-devkit-30"];
  const esp32s3 = boards["esp32s3-devkitc-1"];
  assert.ok(esp32 && esp32s3);

  // 1) ESP32-S3 DevKitC-1 & companion S3 boards expose GPIO 7 without flash lock
  for (const id of ["esp32s3-devkitc-1", "esp32s3-xiao", "lolin-s3", "m5stack-atoms3", "arduino-nano-esp32"]) {
    const b = boards[id];
    assert.ok(b, `Board ${id} must exist`);
    const pin7 = b.pins.find((p) => p.gpio === 7);
    assert.ok(pin7, `Board ${id} must expose GPIO 7`);
    assert.equal(pin7.flags.includes("flash"), false);
  }
  const s3WithGpio7 = normalizeMacropadController(
    {
      name: "S3 GPIO 7 Pad",
      board_id: "esp32s3-devkitc-1",
      variant: "a",
      wiring_mode: "direct",
      status_leds: { mode: "none", pins: [] },
      controls: [{ id: "b1", label: "Key 1", kind: "button", row: 0, col: 0, pin: 7, bindings: [] }],
    },
    "mp_s3_gpio7",
  );
  const v7 = validateMacropadConfig(esp32s3, "a", s3WithGpio7);
  assert.equal(v7.valid, true, `Expected valid GPIO 7 on esp32s3-devkitc-1: ${v7.errors.join("; ")}`);
  assert.equal(v7.usedPins.includes(7), true);

  // 2) Configurable matrix_scan_direction: cols_out_rows_in swaps digital_in/digital_out requirements
  const colsOutInputOnlyCol = normalizeMacropadController(
    {
      name: "Matrix Reversed Invalid",
      board_id: "esp32-devkit-30",
      variant: "a",
      cols: 1,
      rows: 1,
      wiring_mode: "matrix",
      matrix_scan_direction: "cols_out_rows_in",
      matrix_row_pins: [34], // input_only allowed as row when rows are inputs!
      matrix_col_pins: [35], // input_only INVALID as col when cols are outputs!
      status_leds: { mode: "none", pins: [] },
      controls: [{ id: "b1", label: "K1", kind: "button", row: 0, col: 0, matrix_row: 0, matrix_col: 0, bindings: [] }],
    },
    "mp_mat_rev_bad",
  );
  assert.equal(colsOutInputOnlyCol.matrix_scan_direction, "cols_out_rows_in");
  const badRevVal = validateMacropadConfig(esp32, "a", colsOutInputOnlyCol);
  assert.equal(badRevVal.valid, false);
  assert.equal(badRevVal.errors.some((e) => e.includes("GPIO 35") && e.includes("Matrix-Spalte")), true);

  const colsOutValid = normalizeMacropadController(
    {
      ...colsOutInputOnlyCol,
      matrix_row_pins: [34], // input_only is valid row (Input) when cols_out_rows_in
      matrix_col_pins: [18], // digital_out col (Output)
    },
    "mp_mat_rev_ok",
  );
  const okRevVal = validateMacropadConfig(esp32, "a", colsOutValid);
  assert.equal(okRevVal.valid, true, `Expected valid cols_out_rows_in config: ${okRevVal.errors.join("; ")}`);

  const autoRev = autoAssignMacropadPins(esp32, "a", {
    ...colsOutInputOnlyCol,
    matrix_row_pins: [34],
    matrix_col_pins: [35],
  });
  assert.equal(autoRev.controller.matrix_scan_direction, "cols_out_rows_in");
  assert.equal(autoRev.validation.valid, true);
  assert.notEqual(autoRev.controller.matrix_col_pins[0], 35);

  const fwRev = buildMacropadFirmwareFiles(colsOutValid, { board: esp32 });
  assert.equal(fwRev.sketchIno.includes("static const bool MATRIX_COLS_OUT_ROWS_IN = true;"), true);
  assert.equal(fwRev.sketchIno.includes("pinMode(MATRIX_COL_PINS[c], OUTPUT);"), true);
  assert.equal(fwRev.sketchIno.includes("pinMode(MATRIX_ROW_PINS[r], INPUT_PULLUP);"), true);
  assert.equal(fwRev.sketchIno.includes("digitalRead(MATRIX_ROW_PINS[matrixBtns[i].row]) == LOW"), true);

  // 3) UI checks for matrix direction, scroll preservation, and board pin availability hints
  const appJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
  assert.equal(appJs.includes('aria-label": "Matrix Scan-Richtung"') || appJs.includes("Matrix Scan-Richtung"), true);
  assert.equal(appJs.includes("lastModalScrollKey"), true);
  assert.equal(appJs.includes("prevBodyScroll"), true);
  assert.equal(appJs.includes("buildBoardPinAvailabilityNote"), true);
});

test("Double-click exclusivity across InputTriggerProcessor, firmware builder, and simulator tick API", async () => {
  const proc = new InputTriggerProcessor();
  const ctrl = normalizeMacropadController(
    {
      id: "mp_dbl_excl",
      name: "Double Click Exclusivity Pad",
      board_id: "esp32-devkit-30",
      cols: 2,
      rows: 1,
      active_profile: 0,
      profiles: [{ id: "p0", index: 0, name: "P0", mode: "macro", color: "#0284c7", led_slot: 0 }],
      timing: {
        debounce_ms: 20,
        double_click_ms: 360,
        triple_click_ms: 440,
        long_press_ms: 650,
        hold_repeat_ms: 180,
        chord_window_ms: 90,
      },
      controls: [
        {
          id: "b_dbl",
          label: "DblKey",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {
            "0": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", "1"] } },
          },
          bindings: [
            { id: "r_click", trigger: "click", action: "toggle_flag", flag_index: 0 },
            { id: "r_short", trigger: "short_press", action: "toggle_flag", flag_index: 2 },
            { id: "r_dbl", trigger: "double_click", action: "toggle_flag", flag_index: 1 },
          ],
        },
        {
          id: "enc_sw",
          label: "EncDbl",
          kind: "encoder",
          row: 0,
          col: 1,
          pin_a: 25,
          pin_b: 26,
          pin_sw: 27,
          layers: {},
          bindings: [
            { id: "e_click", trigger: "enc_press", action: "toggle_flag", flag_index: 3 },
            { id: "e_dbl", trigger: "enc_double", action: "toggle_flag", flag_index: 4 },
          ],
        },
      ],
    },
    "mp_dbl_excl",
  );

  // 1) Double click on b_dbl (NO triple_click bound):
  // First tap must NOT emit click or short_press immediately
  const p1 = proc.feedKeyState(ctrl, "b_dbl", true, 1000);
  assert.deepEqual(p1.map((x) => x.trigger), ["press"]);
  const r1 = proc.feedKeyState(ctrl, "b_dbl", false, 1050);
  assert.deepEqual(r1.map((x) => x.trigger), ["release"]);
  // Mechanical bounce 8ms after release (< debounce_ms 20ms) is ignored
  const bounce = proc.feedKeyState(ctrl, "b_dbl", true, 1058);
  assert.deepEqual(bounce, []);
  // Second tap within 360ms resolves double_click IMMEDIATELY on 2nd release, never firing click/short_press
  const p2 = proc.feedKeyState(ctrl, "b_dbl", true, 1180);
  assert.deepEqual(p2.map((x) => x.trigger), ["press"]);
  const r2 = proc.feedKeyState(ctrl, "b_dbl", false, 1230);
  assert.deepEqual(r2.map((x) => x.trigger), ["release", "double_click"]);
  // Subsequent tick must NOT emit single click or extra double click
  assert.deepEqual(proc.tick(ctrl, 2000), []);

  // 2) Single click on b_dbl waits double_click_ms, then emits short_press + click ONCE
  proc.feedKeyState(ctrl, "b_dbl", true, 3000);
  const sRel = proc.feedKeyState(ctrl, "b_dbl", false, 3060);
  assert.deepEqual(sRel.map((x) => x.trigger), ["release"]);
  assert.deepEqual(proc.tick(ctrl, 3300), []);
  const sResolved = proc.tick(ctrl, 3450);
  assert.deepEqual(sResolved.map((x) => x.trigger), ["short_press", "click"]);

  // 3) Encoder switch double click resolves enc_double immediately without enc_press
  proc.feedKeyState(ctrl, "enc_sw", true, 4000);
  assert.deepEqual(proc.feedKeyState(ctrl, "enc_sw", false, 4040).map((x) => x.trigger), ["enc_release"]);
  proc.feedKeyState(ctrl, "enc_sw", true, 4150);
  assert.deepEqual(proc.feedKeyState(ctrl, "enc_sw", false, 4190).map((x) => x.trigger), ["enc_release", "enc_double"]);
  assert.deepEqual(proc.tick(ctrl, 4700), []);

  // 4) Firmware builder assertions: per-control multi-click timing, deferred short_press, no duplicate executeLocalMacro
  const esp32 = loadBoards(path.resolve(process.cwd(), "boards"))["esp32-devkit-30"];
  const fw = buildMacropadFirmwareFiles(ctrl, { board: esp32 });
  assert.equal(fw.sketchIno.includes("hasTripleClick"), true);
  assert.equal(fw.sketchIno.includes("b.doubleClickMs"), true);
  assert.equal(fw.sketchIno.includes("enc.debounceMs"), true);
  assert.equal(fw.sketchIno.includes("if (!b.hasTripleClick && b.clickCount == 2)"), true);
  assert.equal(fw.sketchIno.includes("if (!enc.hasTripleClick && enc.swClicks == 2)"), true);
  assert.equal(fw.sketchIno.includes("} else if (profiles[activeProfile].mode == PMODE_MACRO)"), false);

  // 5) Macropad App /simulate/input + /simulate/tick end-to-end double-click exclusivity
  const mpApp = createMacropadApp({ desktop: false });
  const mpServer = mpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const port = (mpServer.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const createRes = await fetch(`${baseUrl}/api/macropads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ctrl),
    });
    assert.equal(createRes.status, 201);

    // Double click via press/release sequence -> flag[1] becomes true, flag[0] & flag[2] stay false
    await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "b_dbl", kind: "press", now_ms: 10_000, dry_run: true }),
    });
    const rel1 = (await (
      await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ control_id: "b_dbl", kind: "release", now_ms: 10_050, dry_run: true }),
      })
    ).json()) as { detected: Array<{ trigger: string }> };
    assert.deepEqual(rel1.detected.map((d) => d.trigger), ["release"]);

    await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "b_dbl", kind: "press", now_ms: 10_180, dry_run: true }),
    });
    const rel2 = (await (
      await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ control_id: "b_dbl", kind: "release", now_ms: 10_230, dry_run: true }),
      })
    ).json()) as { detected: Array<{ trigger: string }>; results: Array<{ runs: Array<{ binding_id: string }> }> };
    assert.deepEqual(rel2.detected.map((d) => d.trigger), ["release", "double_click"]);
    const executedBindingsAfterDbl = rel2.results.flatMap((r) => r.runs.map((run) => run.binding_id));
    assert.deepEqual(executedBindingsAfterDbl, ["r_dbl"]);

    // Tick after double-click should emit nothing
    const tickAfterDbl = (await (
      await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ now_ms: 11_000, dry_run: true }),
      })
    ).json()) as { detected: Array<{ trigger: string }> };
    assert.deepEqual(tickAfterDbl.detected, []);

    // Single tap followed by /simulate/tick after 360ms resolves short_press + click
    await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "b_dbl", kind: "press", now_ms: 12_000, dry_run: true }),
    });
    await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "b_dbl", kind: "release", now_ms: 12_050, dry_run: true }),
    });
    const tickSingle = (await (
      await fetch(`${baseUrl}/api/macropads/${ctrl.id}/simulate/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ now_ms: 12_500, dry_run: true }),
      })
    ).json()) as { detected: Array<{ trigger: string }> };
    assert.deepEqual(tickSingle.detected.map((d) => d.trigger), ["short_press", "click"]);
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
  }
});

test("Macropad profile switching: forward/backward cycling, profile_is conditions, firmware snapshot, and Studio runtime preservation", async () => {
  const id = `mp_prof_${Date.now()}`;
  const ctrl = normalizeMacropadController(
    {
      id,
      name: "Profile Switch Test Pad",
      board_id: "esp32-devkit-30",
      active_profile: 0,
      profiles: [
        { id: "prof_0", name: "Licht", mode: "led", color: "#38bdf8", led_slot: 0 },
        { id: "prof_1", name: "Szenen", mode: "mixed", color: "#22c55e", led_slot: 1 },
        { id: "prof_2", name: "Makros", mode: "macro", color: "#f59e0b", led_slot: 2 },
        { id: "prof_3", name: "Audio", mode: "macro", color: "#a855f7", led_slot: 3 },
      ],
      layers_config: [
        { id: "layer_0", index: 0, name: "Licht", mode: "permanent", color: "#38bdf8", priority: 0, active: true },
        { id: "layer_1", index: 1, name: "Szenen", mode: "permanent", color: "#22c55e", priority: 0, active: false },
        { id: "layer_2", index: 2, name: "Makros", mode: "permanent", color: "#f59e0b", priority: 0, active: false },
        { id: "layer_3", index: 3, name: "Audio", mode: "permanent", color: "#a855f7", priority: 0, active: false },
      ],
      controls: [
        {
          id: "k_next",
          label: "NextProf",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {},
          bindings: [
            { id: "b_next", trigger: "click", action: "next_profile", step: 1, profile_index: 0 },
          ],
        },
        {
          id: "k_prev",
          label: "PrevProf",
          kind: "button",
          row: 0,
          col: 1,
          pin: 14,
          layers: {},
          bindings: [
            { id: "b_prev", trigger: "click", action: "next_profile", step: -1 },
          ],
        },
        {
          id: "k_chain",
          label: "ChainProf",
          kind: "button",
          row: 0,
          col: 2,
          pin: 15,
          layers: {},
          bindings: [
            { id: "b_c0", trigger: "click", action: "set_profile", target_profile_index: 2, profile_index: 0 },
            { id: "b_c2", trigger: "click", action: "set_profile", target_profile_index: 0, profile_index: 2 },
          ],
        },
        {
          id: "k_cond",
          label: "CondProf",
          kind: "button",
          row: 1,
          col: 0,
          pin: 16,
          layers: {},
          bindings: [
            {
              id: "b_cond",
              trigger: "click",
              action: "toggle_flag",
              flag_index: 2,
              condition: { kind: "profile_is", profile_index: 2 },
            },
          ],
        },
      ],
      automations: [
        {
          id: "auto_prof_change",
          name: "On Profile Change",
          enabled: true,
          event: "profile_change",
          actions: [
            {
              id: "fb_var",
              kind: "variable",
              variable_op: { name: "prof_changes", op: "add", value: 1 },
            },
          ],
        },
      ],
    },
    id,
  );

  // 1) switchMacropadProfile forward/backward wrap-around + layers_config active sync
  assert.equal(switchMacropadProfile(ctrl, undefined, 1), 1);
  assert.equal(ctrl.layers_config?.[0]?.active, false);
  assert.equal(ctrl.layers_config?.[1]?.active, true);
  assert.equal(switchMacropadProfile(ctrl, undefined, -1), 0);
  assert.equal(switchMacropadProfile(ctrl, undefined, -1), 3);
  assert.equal(ctrl.layers_config?.[3]?.active, true);
  assert.equal(switchMacropadProfile(ctrl, 0), 0);

  // 2) MacroRuntimeCoordinator: standalone next_profile stays global, set_profile honors profile_index, profile_change automation & profile_is condition work
  const runtime = new MacroRuntimeCoordinator();
  runtime.registerController(ctrl);

  // Trigger standalone next_profile on k_next from profile 0 -> 1, and again from profile 1 -> 2 (ignores stale profile_index: 0 because standalone)
  await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_next", trigger: "click", dryRun: false });
  assert.equal(runtime.getController(id)?.active_profile, 1);
  await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_next", trigger: "click", dryRun: false });
  assert.equal(runtime.getController(id)?.active_profile, 2);

  // profile_is == 2 condition on k_cond runs on profile 2 (toggles flag 2 -> true)
  const condPass = await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_cond", trigger: "click", dryRun: false });
  assert.equal(condPass.runs.length, 1);
  assert.equal(runtime.getController(id)?.runtime_flags?.[2], true);

  // Trigger backward step -1 on k_prev: 2 -> 1
  await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_prev", trigger: "click", dryRun: false });
  assert.equal(runtime.getController(id)?.active_profile, 1);

  // profile_is == 2 condition does NOT trigger on profile 1
  const condSkip = await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_cond", trigger: "click", dryRun: false });
  assert.equal(condSkip.runs.length, 0);
  assert.equal(runtime.getController(id)?.runtime_flags?.[2], true);

  // Trigger sibling profile-scoped set_profile on k_chain: first switch to 0, then click -> 2 (must NOT chain to 0 in same click!), next click -> 0
  switchMacropadProfile(runtime.getController(id)!, 0);
  await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_chain", trigger: "click", dryRun: false });
  assert.equal(runtime.getController(id)?.active_profile, 2);
  await runtime.dispatchControlTrigger({ controllerId: id, controlId: "k_chain", trigger: "click", dryRun: false });
  assert.equal(runtime.getController(id)?.active_profile, 0);

  // Verify profile_change automation ran for the profile transitions (>= 5 transitions)
  const profChangesVar = runtime.getController(id)?.variables?.find((v) => v.name === "prof_changes");
  assert.equal(Number(profChangesVar?.value ?? 0) >= 5, true);

  // 3) Firmware builder assertions: next_profile forward=-1 / back=-2 (never 15), COND_PROFILE_IS, profileBeforeTrigger, serial & WS set_profile
  const esp32 = loadBoards(path.resolve(process.cwd(), "boards"))["esp32-devkit-30"];
  const fw = buildMacropadFirmwareFiles(
    { ...ctrl, plugin_connected: true },
    { board: esp32, wifiSsid: "HomeNet", serverHost: "192.168.1.20", serverPort: 3000, deviceToken: "5.secret123" },
  );
  assert.equal(fw.sketchIno.includes("COND_PROFILE_IS"), true);
  assert.equal(fw.sketchIno.includes("uint8_t profileBeforeTrigger = activeProfile;"), true);
  assert.equal(fw.sketchIno.includes('doc["profile_index"] = profileBeforeTrigger;'), true);
  assert.equal(fw.sketchIno.includes("switchProfile(st.step)"), true);
  assert.equal(fw.sketchIno.includes("switchProfile(-2)"), true);
  assert.equal(fw.sketchIno.includes('strcmp(t, "set_profile") == 0'), true);
  assert.equal(fw.sketchIno.includes('mpSerialLine == "PREV_PROFILE"'), true);
  assert.equal(fw.sketchIno.includes("step: 15"), false);

  // Verify C++ declaration order: MAX_SCHED_TASKS & schedTasks must appear once and BEFORE switchProfile()
  const maxSchedDef = "#define MAX_SCHED_TASKS 24";
  const schedArrDef = "ScheduledActionTask schedTasks[MAX_SCHED_TASKS]";
  const switchFnPos = fw.sketchIno.indexOf("void switchProfile(");
  const maxSchedPos = fw.sketchIno.indexOf(maxSchedDef);
  const schedArrPos = fw.sketchIno.indexOf(schedArrDef);
  assert.equal(maxSchedPos > 0 && maxSchedPos < switchFnPos, true);
  assert.equal(schedArrPos > maxSchedPos && schedArrPos < switchFnPos, true);
  assert.equal(fw.sketchIno.split(maxSchedDef).length - 1, 1);
  assert.equal(fw.sketchIno.split(schedArrDef).length - 1, 1);

  // Check DACT_PROFILE rules in generated sketch: step must be -1 / -2, never 15
  const dactProfileLines = fw.sketchIno.split("\n").filter((line) => line.includes("DACT_PROFILE"));
  assert.equal(dactProfileLines.some((line) => line.includes(", -1,") || line.includes(", -1 }")), true);
  assert.equal(dactProfileLines.some((line) => line.includes(", -2,") || line.includes(", -2 }")), true);
  assert.equal(dactProfileLines.some((line) => line.includes(", 15,")), false);

  // 4) Macropad Studio server: preserve_runtime_state retains switched profile across repeated inputs/ticks, /active-profile switches & /simulate/reset restores baseline
  const mpApp = createMacropadApp({ desktop: false });
  const mpServer = mpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const port = (mpServer.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const createRes = await fetch(`${baseUrl}/api/macropads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ctrl),
    });
    assert.equal(createRes.status, 201);

    // Click k_next with stale controller active_profile:0 + preserve_runtime_state:true -> advances 0 -> 1
    const step1 = (await (
      await fetch(`${baseUrl}/api/macropads/${id}/simulate/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ control_id: "k_next", kind: "click", controller: ctrl, preserve_runtime_state: true, dry_run: true }),
      })
    ).json()) as { active_profile: number };
    assert.equal(step1.active_profile, 1);

    // Second click passing stale ctrl (still active_profile: 0) + preserve_runtime_state:true -> advances 1 -> 2!
    const step2 = (await (
      await fetch(`${baseUrl}/api/macropads/${id}/simulate/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ control_id: "k_next", kind: "click", controller: ctrl, preserve_runtime_state: true, dry_run: true }),
      })
    ).json()) as { active_profile: number };
    assert.equal(step2.active_profile, 2);

    // Tick passing stale ctrl + preserve_runtime_state:true -> keeps profile 2
    const tickKeep = (await (
      await fetch(`${baseUrl}/api/macropads/${id}/simulate/tick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ controller: ctrl, preserve_runtime_state: true, dry_run: true }),
      })
    ).json()) as { active_profile: number };
    assert.equal(tickKeep.active_profile, 2);

    // Direct /active-profile endpoint step -1 moves 2 -> 1
    const directStep = (await (
      await fetch(`${baseUrl}/api/macropads/${id}/active-profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: -1 }),
      })
    ).json()) as { ok: boolean; active_profile: number };
    assert.equal(directStep.ok, true);
    assert.equal(directStep.active_profile, 1);

    // Explicitly set back to 0 via /active-profile, advance via simulate, then reset back to 0
    await fetch(`${baseUrl}/api/macropads/${id}/active-profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile_index: 0 }),
    });
    await fetch(`${baseUrl}/api/macropads/${id}/simulate/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ control_id: "k_next", kind: "click", preserve_runtime_state: true, dry_run: true }),
    });
    const resetRes = (await (
      await fetch(`${baseUrl}/api/macropads/${id}/simulate/reset`, { method: "POST" })
    ).json()) as { ok: boolean; active_profile: number };
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.active_profile, 0);
  } finally {
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
  }
});

test("Firmware WebSocket setup order/SSL/tokenless pairing, Studio sync/preservation, and SmartHome /ws/device online flow", async () => {
  const boards = loadBoards(path.resolve(process.cwd(), "boards"));
  const esp32 = boards["esp32-devkit-30"];
  assert.ok(esp32);

  // 1) Firmware output: onEvent before begin/beginSSL, heartbeat, global wsAuthHeader, TLS for https, tokenless approval support, WiFi reconnect
  const ctrlHttps = normalizeMacropadController({
    id: "mp_ws_diag_1",
    name: "WS Diag Pad",
    board_id: esp32.id,
    variant: "a",
    wiring_mode: "direct",
    plugin_connected: true,
    smarthome_url: "https://smarthome.local:8443",
    device_token: "",
    controls: [{ id: "k1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, bindings: [] }],
  });

  const fwTls = buildMacropadFirmwareFiles(ctrlHttps, {
    board: esp32,
    wifiSsid: "HomeWifi",
    wifiPass: "HomePass",
    serverHost: "192.168.1.50",
    serverPort: 8443,
    deviceToken: "",
  });
  const ino = fwTls.sketchIno;
  const onEventPos = ino.indexOf("ws.onEvent(onWsEvent);");
  const beginSslPos = ino.indexOf("ws.beginSSL(SH_HOST, SH_PORT,");
  assert.equal(onEventPos > 0 && beginSslPos > onEventPos, true);
  assert.equal(ino.includes("const bool SH_USE_TLS = true;"), true);
  assert.equal(ino.includes("ws.enableHeartbeat(15000, 3000, 2);"), true);
  assert.equal(ino.includes("String wsAuthHeader = \"\";"), true);
  assert.equal(ino.includes("pending_approval"), true);
  assert.equal(ino.includes("saveSmartHomeToken"), true);
  assert.equal(ino.includes("wsTokenValid"), false, "Firmware must not block WebSocket when DEVICE_TOKEN is empty");
  assert.equal(ino.includes("maintainSmartHomeWs(now);"), true);
  assert.equal(ino.includes("WStype_ERROR"), true);
  assert.equal(ino.includes("wsEverConnected || wsDisconnectCount >= 2"), true);
  assert.equal(ino.includes("WiFi.reconnect();"), true);

  // 2) SmartHome + Macropad Studio end-to-end pairing approval, token preservation, and /ws/device online status
  const srv = await startSmartHomeTestServer();
  const prevMem = process.env.MACROPAD_MEMORY_ONLY;
  process.env.MACROPAD_MEMORY_ONLY = "1";
  const mpApp = createMacropadApp({ desktop: false });
  const mpServer = mpApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => mpServer.once("listening", () => resolve()));
  const mpUrl = `http://127.0.0.1:${(mpServer.address() as { port: number }).port}`;

  try {
    const hdrs = await loginAdmin(srv.baseUrl);
    const enableRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: hdrs,
      body: JSON.stringify({ macropad_plugin_enabled: true }),
    });
    const enableJson = (await enableRes.json()) as { macropad_plugin_key: string };

    // Firmware build without token notes website admin approval while returning HTTP 200
    const noTokFwRes = await fetch(`${mpUrl}/api/macropads/mp_ws_e2e/firmware`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        controller: {
          id: "mp_ws_e2e",
          name: "E2E Pad",
          board_id: esp32.id,
          variant: "a",
          plugin_connected: true,
          smarthome_url: "https://smarthome.local:443",
          controls: [{ id: "k1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, bindings: [] }],
        },
      }),
    });
    assert.equal(noTokFwRes.status, 200);
    const noTokFwJson = (await noTokFwRes.json()) as {
      missingDeviceToken: boolean;
      useTls: boolean;
      validation: { warnings: string[] };
    };
    assert.equal(noTokFwJson.missingDeviceToken, true);
    assert.equal(noTokFwJson.useTls, true);
    assert.equal(
      noTokFwJson.validation.warnings.some((w) => w.includes("Administrator")),
      true,
    );

    // Create project in Studio
    const createRes = await fetch(`${mpUrl}/api/macropads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "mp_ws_e2e",
        name: "E2E Pad",
        board_id: esp32.id,
        variant: "a",
        plugin_connected: true,
        smarthome_url: srv.baseUrl,
        controls: [{ id: "k1", label: "K1", kind: "button", row: 0, col: 0, pin: 13, bindings: [] }],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdCtrl = (await createRes.json()) as Record<string, unknown>;

    // First sync creates SmartHome device & issues token
    const sync1Res = await fetch(`${mpUrl}/api/smarthome/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        pluginKey: enableJson.macropad_plugin_key,
        controller: createdCtrl,
      }),
    });
    assert.equal(sync1Res.status, 200);
    const sync1Json = (await sync1Res.json()) as {
      device_token: string | null;
      local_controller: { device_token: string | null; smarthome_device_id: number };
    };
    assert.ok(sync1Json.device_token && sync1Json.device_token.includes("."));

    // Preserves stored token across stale null payload
    const sync2Res = await fetch(`${mpUrl}/api/smarthome/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: srv.baseUrl,
        pluginKey: enableJson.macropad_plugin_key,
        controller: { ...createdCtrl, device_token: null },
      }),
    });
    assert.equal(sync2Res.status, 200);
    const sync2Json = (await sync2Res.json()) as {
      local_controller: { device_token: string | null };
    };
    assert.ok(sync2Json.local_controller.device_token && sync2Json.local_controller.device_token.includes("."));

    // PUT /api/macropads/:id with stale device_token: null must not wipe existing valid token
    const putRes = await fetch(`${mpUrl}/api/macropads/mp_ws_e2e`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...createdCtrl, device_token: null, plugin_connected: true }),
    });
    assert.equal(putRes.status, 200);
    const putJson = (await putRes.json()) as { device_token: string | null };
    assert.equal(putJson.device_token, sync2Json.local_controller.device_token);

    // Placeholder / mismatched token on /ws/device enters pending_approval instead of 403
    const pendingWs = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: "Bearer DEVICE_ID.SECRET_HIER_EINSETZEN" },
    });
    const pendingMsg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      pendingWs.once("open", () => {
        pendingWs.send(
          JSON.stringify({
            t: "hello",
            proto: 2,
            chip: "esp32",
            controller_id: "mp_ws_e2e",
            fw: "macropad-3.1.0",
            mac: "11:22:33:44:55:66",
          }),
        );
      });
      pendingWs.on("message", (buf) => {
        const msg = JSON.parse(buf.toString()) as Record<string, unknown>;
        if (msg.t === "pending_approval") resolve(msg);
      });
      pendingWs.once("error", reject);
    });
    assert.equal(pendingMsg.t, "pending_approval");
    assert.ok(pendingMsg.request_id);

    // Admin sees pairing request suggested for E2E Pad and approves linking it
    const listPendingRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests`, { headers: hdrs });
    assert.equal(listPendingRes.status, 200);
    const listPendingJson = (await listPendingRes.json()) as {
      requests: Array<{ id: string; matched_device_id: number | null }>;
    };
    const foundReq = listPendingJson.requests.find((r) => r.id === pendingMsg.request_id);
    assert.ok(foundReq);
    assert.equal(foundReq.matched_device_id, sync1Json.local_controller.smarthome_device_id);

    const approvedPromise = new Promise<Record<string, unknown>>((resolve) => {
      pendingWs.on("message", (buf) => {
        const msg = JSON.parse(buf.toString()) as Record<string, unknown>;
        if (msg.t === "approved") resolve(msg);
      });
    });
    const approveRes = await fetch(`${srv.baseUrl}/api/admin/pairing-requests/${foundReq.id}/approve`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ action: "link", device_id: sync1Json.local_controller.smarthome_device_id }),
    });
    assert.equal(approveRes.status, 200);
    const approvedMsg = await approvedPromise;
    assert.equal(approvedMsg.t, "approved");
    assert.equal(approvedMsg.device_id, sync1Json.local_controller.smarthome_device_id);
    pendingWs.close();
    await new Promise((r) => setTimeout(r, 80));

    // Connect valid token (even with extra whitespace in Bearer header) and verify device goes online
    const ws = new WebSocket(srv.baseUrl.replace("http://", "ws://") + "/ws/device", {
      headers: { Authorization: `Bearer  ${putJson.device_token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", proto: 2, chip: "esp32", fw: "macropad-2.1.0", mac: "11:22:33:44:55:66" }));
    await new Promise((r) => setTimeout(r, 150));

    const devsRes = await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: hdrs });
    assert.equal(devsRes.status, 200);
    const devsJson = (await devsRes.json()) as Array<{ id: number; online: boolean }>;
    const myDev = devsJson.find((d) => d.id === sync1Json.local_controller.smarthome_device_id);
    assert.ok(myDev);
    assert.equal(myDev.online, true);
    ws.close();
  } finally {
    process.env.MACROPAD_MEMORY_ONLY = prevMem;
    await new Promise<void>((resolve) => mpServer.close(() => resolve()));
    await srv.stop();
  }
});


