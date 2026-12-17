import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { loadBoards } from "../server/boards.js";
import { clean } from "../server/bundles.js";
import { buildMacropadFirmwareFiles, normalizeMacropadController } from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";

function buildFourProfileController(ids: { lamp?: number; thermostat?: number; speaker?: number } = {}) {
  return normalizeMacropadController({
    id: "mp_enc_test",
    name: "4-Profil Encoder Test",
    board_id: "esp32-s3-devkitc-1",
    variant: "a",
    cols: 2,
    rows: 1,
    plugin_connected: true,
    profiles: [
      { id: "p1", index: 0, name: "Profil 1 · PC", mode: "macro", color: "#0284c7", led_slot: 0 },
      { id: "p2", index: 1, name: "Profil 2 · Lampe", mode: "led", color: "#10b981", led_slot: 1 },
      { id: "p3", index: 2, name: "Profil 3 · Thermostat", mode: "led", color: "#f59e0b", led_slot: 2 },
      { id: "p4", index: 3, name: "Profil 4 · Audio", mode: "mixed", color: "#7c3aed", led_slot: 0 },
    ],
    controls: [
      {
        id: "enc_1",
        label: "Hauptregler",
        kind: "encoder",
        row: 0,
        col: 0,
        pin_a: 4,
        pin_b: 5,
        pin_sw: 6,
        layers: { "0": { macro: { kind: "none" } } },
        bindings: [
          {
            id: "enc_p0",
            trigger: "cw",
            action: "encoder_function",
            profile_index: 0,
            encoder_config: { fn: "pc_volume", press_action: "mute" },
          },
          {
            id: "enc_p1",
            trigger: "cw",
            action: "encoder_function",
            profile_index: 1,
            encoder_config: {
              fn: "smarthome_brightness",
              bundle_id: ids.lamp ?? 101,
              step: 10,
              min: 0,
              max: 100,
              press_action: "toggle",
            },
          },
          {
            id: "enc_p2",
            trigger: "cw",
            action: "encoder_function",
            profile_index: 2,
            encoder_config: {
              fn: "smarthome_temp",
              bundle_id: ids.thermostat ?? 102,
              step: 0.5,
              min: 15,
              max: 30,
              press_action: "reset",
              reset_value: 21,
            },
          },
          {
            id: "enc_p3",
            trigger: "cw",
            action: "encoder_function",
            profile_index: 3,
            encoder_config: {
              fn: "smarthome_volume",
              bundle_id: ids.speaker ?? 103,
              step: 5,
              min: 0,
              max: 100,
              press_action: "mute",
            },
          },
        ],
      },
      {
        id: "btn_prof",
        label: "Profilwechsel",
        kind: "button",
        row: 0,
        col: 1,
        pin: 7,
        layers: { "0": { macro: { kind: "none" } } },
        bindings: [
          {
            id: "b_prof",
            trigger: "click",
            action: "next_profile",
            target_kind: "profile",
          },
        ],
      },
    ],
  });
}

test("Bundle clean supports optional volume 0..100 without breaking defaults", () => {
  const updated = clean("dimmer", { volume: 42 }, { on: true, brightness: 80 });
  assert.equal(updated.volume, 42);
  const clamped = clean("switch", { volume: 150 }, { on: false });
  assert.equal(clamped.volume, 100);
});

test("normalizeMacropadController preserves per-profile encoder_config and syncs target_kind", () => {
  const ctrl = buildFourProfileController();
  const enc = ctrl.controls[0];
  assert.equal(enc.bindings.length, 4);
  assert.equal(enc.bindings[0].target_kind, "hid");
  assert.equal(enc.bindings[1].target_kind, "smarthome");
  assert.equal(enc.bindings[1].bundle_id, 101);
  assert.equal(enc.bindings[2].encoder_config?.step, 0.5);
  assert.equal(enc.bindings[3].encoder_config?.fn, "smarthome_volume");
});

test("MacroRuntimeCoordinator switches encoder behavior automatically across 4 profiles", async () => {
  const ctrl = buildFourProfileController();
  const smartHomeCalls: Array<{ bundleId: number; value: Record<string, unknown> }> = [];
  const runtime = new MacroRuntimeCoordinator({
    listSmartHomeBundleIds: () => [101, 102, 103],
    executeSmartHomeBundle: async ({ bundleId, value }) => {
      smartHomeCalls.push({ bundleId, value });
      return { ok: true, message: `Bundle #${bundleId} aktualisiert` };
    },
  });
  runtime.syncControllers([ctrl]);

  // Profile 0: PC Volume (cw + enc_press mute)
  const p0Cw = await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "cw", steps: 2 });
  assert.equal(p0Cw.ok, true);
  assert.match(p0Cw.message, /pc_volume/i);
  assert.equal(smartHomeCalls.length, 0);

  const p0Press = await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "enc_press" });
  assert.equal(p0Press.ok, true);
  assert.match(p0Press.message, /mute/i);

  // Switch to Profile 1 via button -> SmartHome Lamp Brightness
  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "btn_prof", trigger: "click" });
  assert.equal(ctrl.active_profile, 1);

  const p1Cw = await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "cw", steps: 1 });
  assert.equal(p1Cw.ok, true);
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 101);
  assert.equal(smartHomeCalls.at(-1)?.value.brightness, 90);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "ccw", steps: 2 });
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 101);
  assert.equal(smartHomeCalls.at(-1)?.value.brightness, 70);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "enc_press" });
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 101);
  assert.equal(smartHomeCalls.at(-1)?.value.on, false);

  // Switch to Profile 2 -> SmartHome Thermostat Temperature
  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "btn_prof", trigger: "click" });
  assert.equal(ctrl.active_profile, 2);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "cw", steps: 3 });
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 102);
  assert.equal(smartHomeCalls.at(-1)?.value.target_temp, 22.5);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "ccw", steps: 1 });
  assert.equal(smartHomeCalls.at(-1)?.value.target_temp, 22);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "enc_press" });
  assert.equal(smartHomeCalls.at(-1)?.value.target_temp, 21);

  // Switch to Profile 3 -> SmartHome Device Volume
  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "btn_prof", trigger: "click" });
  assert.equal(ctrl.active_profile, 3);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "cw", steps: 2 });
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 103);
  assert.equal(smartHomeCalls.at(-1)?.value.volume, 60);

  await runtime.dispatchControlTrigger({ controllerId: ctrl.id, controlId: "enc_1", trigger: "enc_press" });
  assert.equal(smartHomeCalls.at(-1)?.bundleId, 103);
  assert.equal(smartHomeCalls.at(-1)?.value.volume, 0);
});

test("Firmware builder emits per-profile encoder rules for PC HID and SmartHome", () => {
  const ctrl = buildFourProfileController();
  const boards = loadBoards();
  const board = boards["esp32-s3-devkitc-1"];
  const fw = buildMacropadFirmwareFiles(ctrl, { board });
  const ino = fw.sketchIno;

  assert.match(ino, /"enc_1", "cw", 0, URULE_SINGLE/);
  assert.match(ino, /"enc_1", "ccw", 0, URULE_SINGLE/);
  assert.match(ino, /"enc_1", "enc_press", 0, URULE_SINGLE/);
  assert.match(ino, /DACT_HID_MEDIA.*"vol_up"/);
  assert.match(ino, /DACT_HID_MEDIA.*"vol_down"/);
  assert.match(ino, /"enc_1", "cw", 1, URULE_SINGLE/);
  assert.match(ino, /"enc_1", "cw", 2, URULE_SINGLE/);
  assert.match(ino, /"enc_1", "cw", 3, URULE_SINGLE/);
  assert.match(ino, /DACT_SMARTHOME/);
});

test("SmartHome server executes per-profile encoder_function events with live bundle updates", async () => {
  const port = 37000 + Math.floor(Math.random() * 9000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-enc-prof-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "EncTestAdminPass!2026",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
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
    assert.equal(ready, true, "Server failed to start");

    const loginRes = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "admin", password: "EncTestAdminPass!2026" }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];
    const loginJson = (await loginRes.json()) as { csrf_token?: string };

    const authed = (p: string, method = "GET", body?: unknown) =>
      fetch(`${baseUrl}${p}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          "X-CSRF-Token": loginJson.csrf_token || "",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    // Enable macropad plugin & create test microcontroller + 3 bundles (dimmer, thermostat, switch/speaker)
    const setRes = await authed("/api/admin/settings", "PUT", { macropad_plugin_enabled: true });
    assert.equal(setRes.status, 200);

    const devRes = await authed("/api/devices", "POST", {
      name: "Wohnzimmer Node",
      kind: "microcontroller",
      board_id: "esp32-devkit-30",
      variant: "a",
      connection_type: "websocket",
      address: "AA:BB:CC:DD:EE:11",
    });
    assert.equal(devRes.status, 201);
    const devData = (await devRes.json()) as { id: number };
    const devId = devData.id;

    const tokRes = await authed(`/api/admin/devices/${devId}/token`, "POST");
    assert.equal(tokRes.status, 200);
    const tokData = (await tokRes.json()) as { token: string };

    // Connect mock WS for the target microcontroller so executeBundleCommand succeeds cleanly
    const ws = new WebSocket(`${baseUrl.replace("http://", "ws://")}/ws/device`, {
      headers: { Authorization: `Bearer ${tokData.token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.t === "set" && msg.cmd_id && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ t: "ack", cmd_id: msg.cmd_id, stage: "executed" }));
        }
      } catch {
        // ignore
      }
    });
    ws.send(JSON.stringify({ t: "hello", proto: 2, chip: "ESP32", fw: "2.1.0", mac: "AA:BB:CC:DD:EE:11" }));
    await new Promise((r) => setTimeout(r, 150));

    const lampRes = await authed("/api/admin/bundles", "POST", { device_id: devId, name: "Deckenlampe", type: "dimmer", pins: [12] });
    assert.equal(lampRes.status, 200);
    const lampId = ((await lampRes.json()) as { id: number }).id;

    const thermoRes = await authed("/api/admin/bundles", "POST", { device_id: devId, name: "Heizung", type: "thermostat", pins: [13] });
    assert.equal(thermoRes.status, 200);
    const thermoId = ((await thermoRes.json()) as { id: number }).id;

    const spkRes = await authed("/api/admin/bundles", "POST", { device_id: devId, name: "Lautsprecher", type: "switch", pins: [14] });
    assert.equal(spkRes.status, 200);
    const spkId = ((await spkRes.json()) as { id: number }).id;

    const ctrl = buildFourProfileController({ lamp: lampId, thermostat: thermoId, speaker: spkId });
    const syncRes = await authed("/api/plugins/macropad/controllers/sync", "POST", {
      controller: ctrl,
      skip_pin_validation: true,
    });
    assert.equal(syncRes.status, 200);

    // Profile 0: PC Volume (should ack ok without altering SmartHome bundles)
    const r0 = await authed(`/api/plugins/macropad/controllers/${ctrl.id}/trigger`, "POST", {
      control_id: "enc_1",
      trigger: "cw",
      profile_index: 0,
      steps: 1,
    });
    assert.equal(r0.status, 200);

    // Profile 1: SmartHome Lamp Brightness (default 100 -> -20 = 80)
    const r1 = await authed(`/api/plugins/macropad/controllers/${ctrl.id}/trigger`, "POST", {
      control_id: "enc_1",
      trigger: "ccw",
      profile_index: 1,
      steps: 2,
    });
    assert.equal(r1.status, 200);

    // Profile 2: SmartHome Thermostat (+1.5 °C from 21 -> 22.5 °C)
    const r2 = await authed(`/api/plugins/macropad/controllers/${ctrl.id}/trigger`, "POST", {
      control_id: "enc_1",
      trigger: "cw",
      profile_index: 2,
      steps: 3,
    });
    assert.equal(r2.status, 200);

    // Profile 3: SmartHome Volume (default 50 -> +10 = 60)
    const r3 = await authed(`/api/plugins/macropad/controllers/${ctrl.id}/trigger`, "POST", {
      control_id: "enc_1",
      trigger: "cw",
      profile_index: 3,
      steps: 2,
    });
    assert.equal(r3.status, 200);

    ws.close();

    const targetsRes = await authed("/api/plugins/macropad/targets");
    assert.equal(targetsRes.status, 200);
    const targetsData = (await targetsRes.json()) as { bundles: Array<{ id: number; state: Record<string, unknown> }> };
    const lampState = targetsData.bundles.find((b) => b.id === lampId)?.state;
    const thermoState = targetsData.bundles.find((b) => b.id === thermoId)?.state;
    const spkState = targetsData.bundles.find((b) => b.id === spkId)?.state;

    assert.equal(lampState?.brightness, 80);
    assert.equal(thermoState?.target_temp, 22.5);
    assert.equal(spkState?.volume, 60);
  } finally {
    proc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
