import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildAppVolumeCommand,
  LaptopBackgroundService,
  normalizeRawMacropadEvent,
  resolveRawTrigger,
  sanitizeAppName,
} from "../macropad-app/laptop-service.js";
import {
  buildMacropadFirmwareFiles,
  createStandard8KeyEncoderPreset,
  normalizeMacropadController,
} from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";

test("laptop-service: sanitizeAppName strips shell metacharacters and keeps safe names", () => {
  assert.equal(sanitizeAppName("Spotify"), "Spotify");
  assert.equal(sanitizeAppName("Discord; rm -rf /"), "Discord rm -rf");
  assert.equal(sanitizeAppName("$(whoami)Chrome`id`"), "whoamiChromeid");
  assert.equal(sanitizeAppName("   "), "");
});

test("laptop-service: resolveRawTrigger and normalizeRawMacropadEvent infer clicks/duration", () => {
  assert.equal(resolveRawTrigger("", 1, 120), "click");
  assert.equal(resolveRawTrigger("", 2, 100), "double_click");
  assert.equal(resolveRawTrigger("", 3, 100), "triple_click");
  assert.equal(resolveRawTrigger("", 1, 900), "long_press");
  assert.equal(resolveRawTrigger("double_click", 2, 90), "double_click");

  const evt = normalizeRawMacropadEvent({
    controller_id: "mp_1",
    control_id: "btn_1",
    mode: "raw",
    click_count: 2,
    duration_ms: 140,
    steps: 1,
    profile: 1,
  });
  assert.ok(evt);
  assert.equal(evt.controller_id, "mp_1");
  assert.equal(evt.control_id, "btn_1");
  assert.equal(evt.trigger, "double_click");
  assert.equal(evt.mode, "raw");
  assert.equal(evt.profile_index, 1);
  assert.equal(normalizeRawMacropadEvent({}), null);
});

test("laptop-service: buildAppVolumeCommand creates safe OS specs without injection", () => {
  const win = buildAppVolumeCommand({
    platform: "win32",
    appName: "Spotify;Write-Host HACK",
    delta: 5,
  });
  assert.equal(win.supported, true);
  assert.equal(win.command, "powershell.exe");
  assert.equal(win.env?.MP_TARGET_APP, "SpotifyWrite-Host HACK");
  assert.equal(win.env?.MP_VOL_MODE, "delta");
  assert.equal(win.env?.MP_VOL_VAL, "5");
  assert.equal(win.args.join(" ").includes("SpotifyWrite-Host"), false);

  const lin = buildAppVolumeCommand({
    platform: "linux",
    appName: "Discord",
    percent: 42,
  });
  assert.equal(lin.supported, true);
  assert.equal(lin.command, "sh");
  assert.equal(lin.env?.MP_TARGET_APP, "Discord");
  assert.equal(lin.env?.MP_VOL_MODE, "set");
  assert.equal(lin.env?.MP_VOL_VAL, "42%");

  const macOk = buildAppVolumeCommand({
    platform: "darwin",
    appName: "Spotify",
    mute: true,
  });
  assert.equal(macOk.supported, true);
  assert.equal(macOk.command, "osascript");

  const macUnsupported = buildAppVolumeCommand({
    platform: "darwin",
    appName: "CustomGame",
    delta: 10,
  });
  assert.equal(macUnsupported.supported, false);
});

test("laptop-service: LaptopBackgroundService processes events, respects pause/resume", async () => {
  const seen: string[] = [];
  const svc = new LaptopBackgroundService(async (evt) => {
    seen.push(`${evt.control_id}:${evt.trigger}:x${evt.click_count}:${evt.duration_ms}ms`);
    return { ok: true, summary: `Ausgeführt: ${evt.control_id}` };
  });

  const okRes = await svc.processRawEvent({
    controller_id: "mp_1",
    control_id: "k1",
    mode: "raw",
    click_count: 2,
    duration_ms: 110,
  });
  assert.equal(okRes.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], "k1:double_click:x2:110ms");
  assert.equal(svc.getStatus().events_processed, 1);

  svc.stop();
  const pausedRes = await svc.processRawEvent({ controller_id: "mp_1", control_id: "k2", trigger: "click" });
  assert.equal(pausedRes.ok, false);
  assert.equal(pausedRes.skipped, true);
  assert.equal(seen.length, 1);

  svc.start();
  const resumedRes = await svc.processRawEvent({ controller_id: "mp_1", control_id: "k2", trigger: "click" });
  assert.equal(resumedRes.ok, true);
  assert.equal(seen.length, 2);
});

test("execution_mode normalization & firmware output (Option 1 mcu_local vs Option 2 raw_events)", () => {
  const starter = createStandard8KeyEncoderPreset({ id: "mp_test", name: "Test Pad" });
  assert.equal(starter.execution_mode, "mcu_local");

  const legacyNorm = normalizeMacropadController({ ...starter, execution_mode: undefined });
  assert.equal(legacyNorm.execution_mode, "mcu_local");

  const rawNorm = normalizeMacropadController({ ...starter, execution_mode: "raw_events" });
  assert.equal(rawNorm.execution_mode, "raw_events");

  const fwLocal = buildMacropadFirmwareFiles(legacyNorm);
  assert.ok(fwLocal.sketchIno.includes("#define EXECUTION_MODE_RAW_EVENTS 0"));
  assert.ok(fwLocal.sketchIno.includes("click_count"));
  assert.ok(fwLocal.sketchIno.includes("duration_ms"));

  const fwRaw = buildMacropadFirmwareFiles(rawNorm);
  assert.ok(fwRaw.sketchIno.includes("#define EXECUTION_MODE_RAW_EVENTS 1"));
  assert.ok(fwRaw.sketchIno.includes("Option 2: Microcontroller forwards only raw input info"));
});

test("MacroRuntimeCoordinator dispatches app_volume for button & encoder via hook", async () => {
  const calls: Array<{ appName: string; delta?: number; percent?: number; mute?: boolean }> = [];
  const runtime = new MacroRuntimeCoordinator({
    executeAppVolume: async ({ appName, delta, percent, mute }) => {
      calls.push({ appName, delta, percent, mute });
      return { ok: true, message: `Volume ${appName}` };
    },
  });

  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset({ id: "mp_test", name: "Test Pad" }),
    controls: [
      {
        id: "btn_sp",
        label: "Spotify Leiser",
        kind: "button",
        row: 0,
        col: 0,
        bindings: [
          {
            id: "b_av",
            trigger: "click",
            action: "app_volume",
            target_kind: "hid",
            app_name: "Spotify",
            volume_delta: -10,
            profile_index: 0,
          },
        ],
      },
      {
        id: "enc_dc",
        label: "Discord Regler",
        kind: "encoder",
        row: 0,
        col: 1,
        bindings: [
          {
            id: "b_enc",
            trigger: "cw",
            action: "encoder_function",
            target_kind: "hid",
            profile_index: 0,
            encoder_config: {
              fn: "app_volume",
              app_name: "Discord",
              step: 6,
              press_action: "mute",
            },
          },
        ],
      },
    ],
  });

  runtime.syncControllers([ctrl]);

  const btnRes = await runtime.dispatchControlTrigger({
    controllerId: ctrl.id,
    controlId: "btn_sp",
    trigger: "click",
  });
  assert.equal(btnRes.ok, true);
  assert.deepEqual(calls[0], { appName: "Spotify", delta: -10, percent: undefined, mute: undefined });

  const encTurn = await runtime.dispatchControlTrigger({
    controllerId: ctrl.id,
    controlId: "enc_dc",
    trigger: "cw",
    steps: 2,
  });
  assert.equal(encTurn.ok, true);
  assert.deepEqual(calls[1], { appName: "Discord", delta: 12, percent: undefined, mute: undefined });

  const encPress = await runtime.dispatchControlTrigger({
    controllerId: ctrl.id,
    controlId: "enc_dc",
    trigger: "enc_press",
  });
  assert.equal(encPress.ok, true);
  assert.deepEqual(calls[2], { appName: "Discord", delta: undefined, percent: undefined, mute: true });
});

test("UI checks: Flow Delete key, server scene selector, Funktion hinzufügen & compatible checkbox", () => {
  const flowJsPath = path.join(process.cwd(), "public/flow-editor.js");
  execFileSync(process.execPath, ["--check", flowJsPath], { stdio: "pipe" });
  const flowJs = fs.readFileSync(flowJsPath, "utf8");
  assert.ok(flowJs.includes('e.key !== "Delete"'), "Flow editor must support Delete key");
  assert.ok(flowJs.includes("deleteSelectedNode()"), "Flow editor must reuse deleteSelectedNode()");

  const mpAppJs = fs.readFileSync(path.join(process.cwd(), "macropad-app/public/app.js"), "utf8");
  assert.ok(mpAppJs.includes('"+ Funktion hinzufügen"'), "Macropad Studio must show + Funktion hinzufügen button");
  assert.ok(mpAppJs.includes('"+ Weitere Aktion"'), "Macropad Studio must show + Weitere Aktion button");
  assert.ok(mpAppJs.includes("SmartHome-Server-Szene"), "Scenes must select server scenes");
  assert.ok(mpAppJs.includes("app_volume"), "app_volume action must be present in Macropad Studio UI");

  const enhJs = fs.readFileSync(path.join(process.cwd(), "macropad-app/public/studio-enhancements.js"), "utf8");
  assert.ok(enhJs.includes("Nur kompatible Funktionen anzeigen"), "Picker must include compatible-only checkbox");
  assert.ok(enhJs.includes('data-exec-mode="1"'), "Inspector must expose Option 1 / Option 2 execution mode");
  assert.ok(enhJs.includes("/api/service/status"), "Inspector must display laptop background service status");
});
