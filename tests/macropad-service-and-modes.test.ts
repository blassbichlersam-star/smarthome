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
  defaultProfiles,
  normalizeMacropadController,
} from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";
import {
  applyEncoderPresetToControl,
  buildWindowsSerialBridgeScript,
  buildWindowsTrayScript,
  detectEncoderPreset,
  ENCODER_PRESETS,
  needsServicePromptForProfile,
  requiresBackgroundServiceForAction,
  resolveEffectiveProfileExecutionMode,
  verifyServiceAuthKey,
} from "../macropad-app/service-policy.js";
import {
  formatStudioFlashError,
  resolveArduinoBuildCacheDir,
  shouldResetArduinoBuildCache,
} from "../macropad-app/firmware-helper.js";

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
  assert.ok(enhJs.includes('data-profile-exec-mode="1"'), "Inspector must expose per-profile execution mode");
  assert.ok(enhJs.includes('data-encoder-preset="1"'), "Inspector must expose encoder presets");
  assert.ok(enhJs.includes("promptEnableBackgroundService"), "Studio must prompt before enabling background service");

  const idxHtml = fs.readFileSync(path.join(process.cwd(), "macropad-app/public/index.html"), "utf8");
  assert.equal(idxHtml.includes("exitAppBtn"), false, "Studio header must not contain visible Beenden button");
  assert.equal(mpAppJs.includes("exitAppBtn"), false, "app.js must not reference removed exitAppBtn");

  const svcJsPath = path.join(process.cwd(), "macropad-app/public/service.js");
  execFileSync(process.execPath, ["--check", svcJsPath], { stdio: "pipe" });
  const svcJs = fs.readFileSync(svcJsPath, "utf8");
  assert.ok(svcJs.includes("/api/service/sync"), "Quick menu must sync changes directly to running service");
  assert.ok(svcJs.includes("askEnableService"), "Quick menu must prompt to enable background service when needed");
  assert.ok(svcJs.includes("server_direct"), "Quick menu must expose direct-to-server profile mode");
});

test("per-profile execution modes: Profile 1 hardcoded/MCU, Profile 2 background service, server_direct preserved", () => {
  const defs = defaultProfiles();
  assert.equal(defs[0].execution_mode, "mcu_local");
  assert.equal(defs[0].hardcoded, true);
  assert.equal(defs[1].execution_mode, "raw_events");
  assert.equal(defs[1].hardcoded, false);

  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    profiles: [
      { ...defs[0], execution_mode: "server_direct", hardcoded: false },
      { ...defs[1], execution_mode: "raw_events", hardcoded: false },
    ],
  });
  assert.equal(ctrl.profiles[0].execution_mode, "server_direct");
  assert.equal(ctrl.profiles[1].execution_mode, "raw_events");
  assert.equal(resolveEffectiveProfileExecutionMode(ctrl, 0), "server_direct");
  assert.equal(resolveEffectiveProfileExecutionMode(ctrl, 1), "raw_events");
});

test("service-policy: prompts only when action needs background service and profile/service isn't ready", () => {
  assert.equal(requiresBackgroundServiceForAction("hotkey").required, false);
  assert.equal(requiresBackgroundServiceForAction("toggle").required, false);
  assert.equal(requiresBackgroundServiceForAction("app_volume").required, true);
  assert.equal(requiresBackgroundServiceForAction("program").required, true);
  assert.equal(requiresBackgroundServiceForAction("encoder_function", "app_volume").required, true);

  const ctrl = normalizeMacropadController(createStandard8KeyEncoderPreset("esp32-devkit-30"));
  // Profile 1 is mcu_local -> hotkey does NOT prompt; app_volume DOES prompt
  assert.equal(needsServicePromptForProfile(ctrl, 0, "hotkey", null, false).showPrompt, false);
  const p0 = needsServicePromptForProfile(ctrl, 0, "app_volume", null, true);
  assert.equal(p0.showPrompt, true);
  assert.equal(p0.targetMode, "raw_events");

  // Profile 2 is raw_events -> app_volume does NOT prompt if running, DOES prompt if paused
  assert.equal(needsServicePromptForProfile(ctrl, 1, "app_volume", null, true).showPrompt, false);
  assert.equal(needsServicePromptForProfile(ctrl, 1, "app_volume", null, false).showPrompt, true);
});

test("service-policy: encoder presets apply cleanly and round-trip detectEncoderPreset", () => {
  const starter = normalizeMacropadController(createStandard8KeyEncoderPreset("esp32-devkit-30"));
  const enc = starter.controls.find((c) => c.kind === "encoder")!;
  assert.ok(enc);

  for (const preset of ENCODER_PRESETS) {
    enc.bindings = applyEncoderPresetToControl(enc, 0, preset.id, { appName: "Discord", step: 8 });
    assert.equal(detectEncoderPreset(enc, 0), preset.id);
  }
  const appBinding = enc.bindings.find((b) => (b.profile_index ?? 0) === 0 && b.action === "encoder_function");
  assert.equal(appBinding?.encoder_config?.fn, "pc_scroll");
});

test("service-policy: buildWindowsTrayScript opens compact /service quick-menu on left-click", () => {
  const ps = buildWindowsTrayScript({
    tooltip: "Macropad 'Test'\nWrite-Host BAD",
    openServiceLabel: "Macropad Schnellmenue oeffnen",
    openStudioLabel: "Macropad Studio'App",
    exitLabel: "Beenden",
  });
  assert.ok(ps.includes("System.Windows.Forms.NotifyIcon"));
  assert.ok(ps.includes("OPEN_SERVICE"));
  assert.ok(ps.includes("OPEN_STUDIO"));
  assert.ok(ps.includes("TOGGLE_SERVICE"));
  assert.ok(ps.includes("EXIT_APP"));
  assert.ok(ps.includes("Macropad ''Test'' Write-Host BAD"));
  assert.equal(ps.includes("Macropad 'Test'\nWrite-Host"), false);
});

test("service-policy: buildWindowsSerialBridgeScript is PowerShell 5.1-safe and forwards clicks/duration", () => {
  const ps = buildWindowsSerialBridgeScript();
  assert.equal(ps.includes("??"), false, "Must not use PowerShell 7-only null-coalescing operator ??");
  assert.equal(ps.includes("?."), false, "Must not use PowerShell 7-only null-conditional operator ?.");
  assert.ok(ps.includes("click_count"));
  assert.ok(ps.includes("duration_ms"));
  assert.ok(ps.includes("RAW_EVENT:"));
  assert.ok(ps.includes("BRIDGE_READY:"));
});

test("Option 2 raw_events firmware always enables multi-click & duration tracking even without bindings", () => {
  const starter = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    execution_mode: "raw_events",
  });
  // Strip all double/triple/long bindings to verify raw mode still tracks click_count & duration_ms
  starter.controls = starter.controls.map((c) => ({ ...c, bindings: [] }));
  const fw = buildMacropadFirmwareFiles(starter);
  assert.ok(fw.sketchIno.includes("#define EXECUTION_MODE_RAW_EVENTS 1"));
  assert.ok(fw.sketchIno.includes("lastPressDurMs"));
  assert.ok(fw.sketchIno.includes("swLastPressDurMs"));
  assert.ok(
    /DirectBtn directBtns\[\] = \{[\s\S]*?true, true, true, false/.test(fw.sketchIno),
    "Direct buttons must force hasMultiClick/hasTripleClick/hasHoldOrLong=true in raw_events mode",
  );
  assert.ok(
    /EncoderCfg encoders\[\] = \{[\s\S]*?true, true, true,/.test(fw.sketchIno),
    "Encoder switches must force hasMultiClick/hasTripleClick/hasHoldOrLong=true in raw_events mode",
  );
});

test("flash speed & reliability: isolated verbose compile args and cache-reset detection", () => {
  const dir = resolveArduinoBuildCacheDir("/tmp/mp-data", "esp32:esp32:esp32");
  assert.equal(dir, path.join("/tmp/mp-data", "arduino-build-cache", "esp32_esp32_esp32"));
  assert.equal(shouldResetArduinoBuildCache("file truncated reading foo.o"), true);
  assert.equal(shouldResetArduinoBuildCache("archive has no index"), true);
  assert.equal(shouldResetArduinoBuildCache("Failed to connect to ESP32: Timed out"), false);

  const serverTs = fs.readFileSync(path.join(process.cwd(), "macropad-app/server.ts"), "utf8");
  assert.ok(serverTs.includes("buildArduinoCompileArgs"), "arduino-cli compile must use buildArduinoCompileArgs (--verbose)");
  assert.ok(serverTs.includes("resolveSafeCompileJobs"), "arduino-cli compile must cap parallel jobs safely");
  assert.ok(serverTs.includes("resolveArduinoBuildCacheDir"), "arduino-cli compile must reuse persistent per-FQBN build cache");
  assert.ok(serverTs.includes("shouldResetArduinoBuildCache"), "arduino-cli compile must auto-reset corrupted cache and retry");
  assert.ok(serverTs.includes("verifiedToolchainCache"), "ensureArduinoCliAndEsp32 must cache verified toolchain checks");
});

test("Studio UI: Option 1 / Option 2 bar lives inline inside #mpModeBar without /service window link", () => {
  const enhJs = fs.readFileSync(path.join(process.cwd(), "macropad-app/public/studio-enhancements.js"), "utf8");
  execFileSync(process.execPath, ["--check", path.join(process.cwd(), "macropad-app/public/studio-enhancements.js")], { stdio: "pipe" });
  assert.ok(enhJs.includes("renderModeBar"));
  assert.ok(enhJs.includes('href="/service"') === false, "Studio must not push users to a separate /service window");
  assert.ok(enhJs.includes("data-svc-last-raw"));

  const mainTs = fs.readFileSync(path.join(process.cwd(), "macropad-app/main.ts"), "utf8");
  assert.equal(mainTs.includes("serviceUrl"), false, "main.ts must open Macropad Studio directly instead of a separate /service window");
});

test("packaged exe safety: /service and /tokens.css avoid bare sendFile and build-exe avoids dot-prefixed stage dir", () => {
  const serverTs = fs.readFileSync(path.join(process.cwd(), "macropad-app/server.ts"), "utf8");
  assert.equal(serverTs.includes('res.sendFile(path.join(APP_PATHS.publicDir, "service.html"))'), false);
  assert.equal(serverTs.includes("res.sendFile(tokensPath)"), false);
  assert.ok(serverTs.includes("sendPackagedAsset("));

  const buildExeTs = fs.readFileSync(path.join(process.cwd(), "macropad-app/build-exe.ts"), "utf8");
  assert.equal(buildExeTs.includes('".stage"'), false);
  assert.ok(buildExeTs.includes('"stage"'));
});

test("compile timeout diagnostics: preserves last non-secret build step and strips secret lines", () => {
  const errWithStep = formatStudioFlashError(
    "FLASH_COMPILE_TIMEOUT\nCompiling core...\n/tmp/build/BLEDevice.cpp.o",
  );
  assert.ok(errWithStep.includes("Letzter Schritt: /tmp/build/BLEDevice.cpp.o"));

  const errWithSecret = formatStudioFlashError(
    "FLASH_COMPILE_TIMEOUT\nCompiling sketch...\nconst char* SERVICE_AUTH_KEY = \"super-secret-value\";",
  );
  assert.equal(errWithSecret.includes("super-secret-value"), false);
  assert.ok(errWithSecret.includes("Letzter Schritt: Compiling sketch..."));
});

test("service auth handshake: timing-safe verify, PS 5.1 bridge gating, and firmware retry loop", () => {
  assert.equal(verifyServiceAuthKey("abc1234567890abcdef", "abc1234567890abcdef"), true);
  assert.equal(verifyServiceAuthKey("abc1234567890abcdee", "abc1234567890abcdef"), false);
  assert.equal(verifyServiceAuthKey("short", "abc1234567890abcdef"), false);
  assert.equal(verifyServiceAuthKey("", "abc1234567890abcdef"), false);
  assert.equal(verifyServiceAuthKey("   ", ""), false);

  const ps = buildWindowsSerialBridgeScript();
  assert.equal(ps.includes("??"), false);
  assert.equal(ps.includes("?."), false);
  assert.ok(ps.includes("SERVICE_AUTH_REQ:"));
  assert.ok(ps.includes("SERVICE_AUTH_OK"));
  assert.ok(ps.includes("SERVICE_AUTH_FAIL"));
  assert.ok(ps.includes("SERVICE_AUTH_RESET"));
  assert.ok(ps.includes("-RequireAuth") || ps.includes("$RequireAuth"));

  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32s3-devkitc-1"),
    execution_mode: "mcu_local",
    profiles: [
      { id: "p0", index: 0, name: "Lokal", mode: "led", color: "#0284c7", led_slot: 0, execution_mode: "mcu_local" },
      { id: "p1", index: 1, name: "Service", mode: "macro", color: "#10b981", led_slot: 1, execution_mode: "raw_events" },
    ],
  });
  const testKey = "0123456789abcdef0123456789abcdef";
  const fw = buildMacropadFirmwareFiles(ctrl, { serviceAuthKey: testKey });
  assert.ok(fw.sketchIno.includes("#define SERVICE_AUTH_ENABLED 1"));
  assert.ok(fw.sketchIno.includes("void sendServiceAuthFrame(uint32_t now)"));
  assert.ok(fw.sketchIno.includes("void maintainServiceAuth(uint32_t now)"));
  assert.ok(
    fw.sketchIno.indexOf("const size_t PROFILE_COUNT") < fw.sketchIno.indexOf("void sendServiceAuthFrame"),
    "PROFILE_COUNT must be declared before sendServiceAuthFrame",
  );
  assert.ok(
    fw.sketchIno.indexOf("uint8_t activeProfile =") < fw.sketchIno.indexOf("void sendServiceAuthFrame"),
    "activeProfile must be declared before sendServiceAuthFrame",
  );
  assert.ok(fw.sketchIno.includes("SERVICE_AUTH_OK"));
  assert.ok(fw.sketchIno.includes("SERVICE_AUTH_FAIL"));
  assert.ok(fw.sketchIno.includes("bool isRawMode;"));
  assert.ok(fw.sketchIno.includes('profiles[profileBeforeTrigger].isRawMode'));
  assert.ok(fw.files["protocol_v2.h"].includes("svcAuth=%s"));
  assert.equal(fw.files["protocol_v2.h"].includes(testKey), false, "DEBUG_STATUS / protocol_v2 must never embed raw auth key");
});

test("global raw_events mode skips heavy unused BLE/HTTP/HID modules to speed up compilation", () => {
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32s3-devkitc-1"),
    execution_mode: "raw_events",
    plugin_connected: false,
    direct_targets: [
      { id: "t1", name: "Govee Strip", transport: "ble_gatt", ble_mac: "E6:55:85:86:1F:79", ble_protocol: "govee_h617a" },
      { id: "t2", name: "WLED", transport: "http_json", http_url: "http://192.168.1.50/json/state" },
    ],
  });
  const fw = buildMacropadFirmwareFiles(ctrl);
  assert.ok(fw.sketchIno.includes("#define EXECUTION_MODE_RAW_EVENTS 1"));
  assert.equal(fw.useDirectBle, false);
  assert.equal(fw.useDirectHttp, false);
  assert.equal(fw.sketchIno.includes("<BLEDevice.h>"), false);
  assert.equal(fw.sketchIno.includes("<HTTPClient.h>"), false);
  assert.equal(fw.sketchIno.includes("USBHIDKeyboard"), false);
});

test("Windows USB-CDC bridge handles native ESP32-S3 DTR, boot prefixes, and auth failure states", () => {
  const ps = buildWindowsSerialBridgeScript();
  assert.equal(ps.includes("??"), false, "PowerShell 5.1 script must not contain ??");
  assert.equal(ps.includes("?."), false, "PowerShell 5.1 script must not contain ?.");
  assert.ok(ps.includes("VID_303A"), "Bridge must detect native Espressif USB-CDC ports");
  assert.ok(ps.includes("DtrEnable = $enableDtr"), "Bridge must enable DTR for native USB-CDC ports");
  assert.ok(ps.includes("BRIDGE_DIAG:"), "Bridge must emit non-secret diagnostic counts");
  assert.ok(ps.includes("IndexOf('{\"t\":')"), "Bridge must extract JSON frames after any boot prefix");
  assert.ok(ps.includes("BRIDGE_READY:\" + $PortName + \"|dtr="), "Bridge must report effective DTR state");

  const enhJs = fs.readFileSync(path.join(process.cwd(), "macropad-app/public/studio-enhancements.js"), "utf8");
  assert.ok(enhJs.includes("USB Auth abgelehnt"), "UI must distinguish rejected auth from waiting");
  assert.ok(enhJs.includes("USB ohne Auth-Handshake"), "UI must distinguish old firmware from silence");
  assert.ok(enhJs.includes("svcBridgePollTimer"), "UI must poll bridge status while waiting for auth");

  const serverTs = fs.readFileSync(path.join(process.cwd(), "macropad-app/server.ts"), "utf8");
  assert.ok(serverTs.includes("lastBridgeSmartHomeUrl"), "Auth-key rotate must preserve bridge SmartHome URL");
  assert.ok(serverTs.includes("BRIDGE_DIAG:"), "Server must parse safe bridge diagnostics");
});

test("SmartHome token mismatch loop fixes: NVS flashed_tok, rejection stop, and admin forceIssue", () => {
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32s3-devkitc-1"),
    plugin_connected: true,
    smarthome_url: "http://192.168.1.10:3000",
  });
  const fw = buildMacropadFirmwareFiles(ctrl, {
    serviceAuthKey: "0123456789abcdef0123456789abcdef",
    deviceToken: "7.newvalidtoken1234567890",
  });
  assert.ok(fw.sketchIno.includes('shPrefs.getString("flashed_tok", "")'), "Firmware must track last flashed DEVICE_TOKEN");
  assert.ok(fw.sketchIno.includes('prefs.remove("flashed_tok")'), "CLEAR_TOKEN must clear both token and flashed_tok");
  assert.ok(fw.sketchIno.includes('Serial.printf("\\n{\\"t\\":\\"service_auth\\"'), "service_auth frame must start on a fresh line");
  assert.ok(fw.sketchIno.includes("wsRejectedByServer = true;"), "Rejected WS must pause tight reconnects");
  assert.ok(fw.sketchIno.includes("if (WiFi.status() == WL_CONNECTED && !wsRejectedByServer)"), "loop() must respect wsRejectedByServer");

  const indexTs = fs.readFileSync(path.join(process.cwd(), "server/index.ts"), "utf8");
  assert.ok(indexTs.includes("forceIssue: needsFreshToken"), "Approving a mismatched token must issue a fresh device token");
  assert.ok(indexTs.includes("last_notified_at"), "Duplicate pairing reconnects must throttle admin notifications");

  const storeTs = fs.readFileSync(path.join(process.cwd(), "server/store.ts"), "utf8");
  assert.ok(storeTs.includes("forceIssue?: boolean"), "approveDeviceConnection must support forceIssue");
});
