import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Request, Response } from "express";
import { loadBoards } from "../server/boards.js";
import {
  buildMacropadFirmwareFiles,
  checkProfileColorSafety,
  createStandard8KeyEncoderPreset,
  DEFAULT_ERROR_COLOR,
  deltaECiede2000,
  normalizeMacropadController,
  suggestAllowedProfileColor,
  validateMacropadConfig,
  wcagContrastRatio,
} from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";
import { writeFirmwareCompanionFiles } from "../macropad-app/firmware-helper.js";
import { createMacropadSecurityMiddleware } from "../macropad-app/server.js";

function invokeMiddleware(
  mw: ReturnType<typeof createMacropadSecurityMiddleware>,
  method: string,
  headers: Record<string, string>,
): { allowed: boolean; status: number; body: unknown } {
  let status = 200;
  let body: unknown = null;
  let allowed = false;
  const req = { method, headers } as unknown as Request;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  mw(req, res, () => {
    allowed = true;
  });
  return { allowed, status, body };
}

test("Stage 1: Host/Origin security middleware blocks foreign Host/Origin and allows loopback & missing Origin", () => {
  const mw = createMacropadSecurityMiddleware("");

  // Loopback GET without Origin allowed
  assert.equal(invokeMiddleware(mw, "GET", { host: "127.0.0.1:4010" }).allowed, true);
  // Loopback POST without Origin allowed (main.ts health/shutdown, CLI/tests)
  assert.equal(invokeMiddleware(mw, "POST", { host: "127.0.0.1:4010" }).allowed, true);
  // Matching Origin allowed
  assert.equal(
    invokeMiddleware(mw, "POST", { host: "127.0.0.1:4010", origin: "http://127.0.0.1:4010" }).allowed,
    true,
  );
  assert.equal(
    invokeMiddleware(mw, "PUT", { host: "localhost:4010", origin: "http://localhost:4010" }).allowed,
    true,
  );

  // Foreign Origin blocked on mutating methods
  const evilOrigin = invokeMiddleware(mw, "POST", { host: "127.0.0.1:4010", origin: "https://evil.example" });
  assert.equal(evilOrigin.allowed, false);
  assert.equal(evilOrigin.status, 403);

  // Mismatched port blocked
  const wrongPort = invokeMiddleware(mw, "DELETE", { host: "127.0.0.1:4010", origin: "http://127.0.0.1:9999" });
  assert.equal(wrongPort.allowed, false);
  assert.equal(wrongPort.status, 403);

  // Foreign Host blocked
  const evilHost = invokeMiddleware(mw, "GET", { host: "evil.example:4010" });
  assert.equal(evilHost.allowed, false);
  assert.equal(evilHost.status, 403);

  // Explicit MACROPAD_HOST honored
  const customMw = createMacropadSecurityMiddleware("192.168.1.50");
  assert.equal(
    invokeMiddleware(customMw, "POST", { host: "192.168.1.50:4010", origin: "http://192.168.1.50:4010" }).allowed,
    true,
  );
});

test("Stage 2: Standard 8-key + encoder 3x3 preset layout & legacy 3x2 migration", () => {
  const boards = loadBoards();
  const preset = createStandard8KeyEncoderPreset("esp32-devkit-30");
  assert.equal(preset.cols, 3);
  assert.equal(preset.rows, 3);
  assert.equal(preset.controls.length, 9);

  const byPos = new Map(preset.controls.map((c) => [`${c.row},${c.col}`, c]));
  assert.equal(byPos.get("0,0")?.label, "Key 1");
  assert.equal(byPos.get("0,1")?.label, "Key 2");
  assert.equal(byPos.get("0,2")?.kind, "encoder");
  assert.equal(byPos.get("1,0")?.label, "Key 3");
  assert.equal(byPos.get("1,1")?.label, "Key 4");
  assert.equal(byPos.get("1,2")?.label, "Key 5");
  assert.equal(byPos.get("2,0")?.label, "Key 6");
  assert.equal(byPos.get("2,1")?.label, "Key 7");
  assert.equal(byPos.get("2,2")?.label, "Key 8");

  const validation = validateMacropadConfig(boards["esp32-devkit-30"], preset.variant, preset);
  assert.equal(validation.valid, true, `Preset should validate cleanly: ${validation.errors.join("; ")}`);

  // Legacy 3x2 project migrates safely with defaults
  const legacy = normalizeMacropadController({
    id: "legacy_3x2",
    name: "Alt 3x2",
    board_id: "esp32-devkit-30",
    cols: 3,
    rows: 2,
    controls: [
      { id: "b1", label: "Alt 1", kind: "button", row: 0, col: 0, pin: 13 },
      { id: "b2", label: "Alt 2", kind: "button", row: 0, col: 1, pin: 14 },
      { id: "e1", label: "Alt Enc", kind: "encoder", row: 0, col: 2, pin_a: 25, pin_b: 26, pin_sw: 27 },
    ],
  });
  assert.equal(legacy.cols, 3);
  assert.equal(legacy.rows, 2);
  assert.equal(legacy.controls.length, 3);
  assert.equal(legacy.flow_restart_mode, "parallel");
  assert.equal(legacy.flow_variable_scope, "shared");
  assert.equal(legacy.status_leds.error_color, DEFAULT_ERROR_COLOR);
});

test("Stage 4: Flow restart modes (ignore / cancel_restart / parallel), abortable delay, variable scope & cleanup", async () => {
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    id: "mp_flow_test",
    variables: [{ id: "v_cnt", name: "cnt", scope: "controller", type: "number", value: 0, default_value: 0 }],
    flow_restart_mode: "ignore",
    flow_variable_scope: "shared",
  });

  const engine = new MacroRuntimeCoordinator();
  const seenEvents: string[] = [];
  engine.subscribeEvents((ev) => seenEvents.push(ev.type));
  engine.registerController(ctrl);

  // 1) ignore mode discards concurrent second start
  const ignoreBinding = {
    id: "b_ignore",
    trigger: "click" as const,
    action: "flow" as const,
    flow_restart_mode: "ignore" as const,
    flow_blocks: [
      { id: "d1", kind: "delay" as const, delay_ms: 120 },
      { id: "s1", kind: "action" as const, variable_op: { name: "cnt", op: "add" as const, value: 1 } },
    ],
  };
  const p1 = engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: ignoreBinding });
  const p2 = engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: ignoreBinding });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, "completed");
  assert.equal(r2.status, "stopped");
  assert.equal(engine.getVariable(ctrl, "cnt")?.value, 1);
  assert.equal(engine.getRunningMacroCount(), 0);
  assert.ok(seenEvents.includes("run_start"));
  assert.ok(seenEvents.includes("run_end"));

  // 2) cancel_restart aborts previous run immediately & starts new run
  const restartBinding = {
    id: "b_restart",
    trigger: "click" as const,
    action: "flow" as const,
    flow_restart_mode: "cancel_restart" as const,
    flow_blocks: [
      { id: "d2", kind: "delay" as const, delay_ms: 250 },
      { id: "s2", kind: "action" as const, variable_op: { name: "cnt", op: "add" as const, value: 10 } },
    ],
  };
  const tStart = Date.now();
  const rp1 = engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: restartBinding });
  await new Promise((r) => setTimeout(r, 25));
  const rp2 = engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: restartBinding });
  const [rr1, rr2] = await Promise.all([rp1, rp2]);
  assert.equal(rr1.status, "stopped");
  assert.equal(rr2.status, "completed");
  assert.ok(Date.now() - tStart < 450, "cancel_restart should abort first delay promptly");
  assert.equal(engine.getVariable(ctrl, "cnt")?.value, 11);
  assert.equal(engine.getRunningMacroCount(), 0);

  // 3) parallel mode runs both concurrently
  const parBinding = {
    id: "b_par",
    trigger: "click" as const,
    action: "flow" as const,
    flow_restart_mode: "parallel" as const,
    flow_blocks: [
      { id: "d3", kind: "delay" as const, delay_ms: 60 },
      { id: "s3", kind: "action" as const, variable_op: { name: "cnt", op: "add" as const, value: 5 } },
    ],
  };
  const [pr1, pr2] = await Promise.all([
    engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: parBinding }),
    engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: parBinding }),
  ]);
  assert.equal(pr1.status, "completed");
  assert.equal(pr2.status, "completed");
  assert.equal(engine.getVariable(ctrl, "cnt")?.value, 21);
  assert.equal(engine.getRunningMacroCount(), 0);

  // 4) local variable scope isolates mutations even when dryRun=false
  ctrl.flow_variable_scope = "local";
  engine.registerController(ctrl);
  const localBinding = {
    id: "b_local",
    trigger: "click" as const,
    action: "flow" as const,
    flow_blocks: [{ id: "sl", kind: "action" as const, variable_op: { name: "cnt", op: "set" as const, value: 999 } }],
  };
  const lr = await engine.executeBindingRun({ controllerId: ctrl.id, controlId: "btn_1", binding: localBinding });
  assert.equal(lr.status, "completed");
  assert.equal(engine.getVariable(ctrl, "cnt")?.value, 21);
  assert.equal(engine.getRunningMacroCount(), 0);
});

test("Stage 5: wait_for_scene blocking, background start, abort on stop, and background error logging", async () => {
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    id: "mp_scene_test",
  });

  let sceneAborted = false;
  let sceneMode: "ok" | "slow_abort" | "fail" = "ok";

  const engine = new MacroRuntimeCoordinator({
    executeScene: async ({ sceneId, signal }) => {
      if (sceneMode === "fail") {
        await new Promise((r) => setTimeout(r, 15));
        return { ok: false, message: `Szene #${sceneId} fehlgeschlagen (Test)` };
      }
      if (sceneMode === "slow_abort") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 400);
          signal?.addEventListener("abort", () => {
            sceneAborted = true;
            clearTimeout(timer);
            resolve();
          }, { once: true });
        });
        return { ok: !signal?.aborted, message: signal?.aborted ? "Abgebrochen" : "Fertig" };
      }
      await new Promise((r) => setTimeout(r, 80));
      return { ok: true, message: `Szene #${sceneId} fertig` };
    },
  });
  engine.registerController(ctrl);

  // wait_for_scene: true blocks
  const t0 = Date.now();
  const waitRes = await engine.executeBindingRun({
    controllerId: ctrl.id,
    controlId: "btn_1",
    binding: { id: "b_sc_wait", trigger: "click", action: "scene", scene_id: 7, wait_for_scene: true },
  });
  assert.equal(waitRes.status, "completed");
  assert.ok(Date.now() - t0 >= 65, "wait_for_scene=true must await scene completion");

  // wait_for_scene: false returns immediately & aborts background scene if parent run is stopped
  sceneMode = "slow_abort";
  sceneAborted = false;
  const t1 = Date.now();
  const bgPromise = engine.executeBindingRun({
    controllerId: ctrl.id,
    controlId: "btn_1",
    binding: {
      id: "b_sc_bg",
      trigger: "click",
      action: "flow",
      flow_blocks: [
        { id: "sc", kind: "action", step: { action: "scene", scene_id: 9, wait_for_scene: false } },
        { id: "dw", kind: "delay", delay_ms: 300 },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  const active = engine.listMacroRuns();
  assert.equal(active.length, 1);
  assert.ok(Date.now() - t1 < 120, "wait_for_scene=false should proceed to delay without blocking");
  engine.controlMacroRun(active[0].run_id, "stop");
  const bgRes = await bgPromise;
  assert.equal(bgRes.status, "stopped");
  assert.equal(sceneAborted, true, "Stopping parent run must abort background scene");
  assert.equal(engine.getRunningMacroCount(), 0);

  // wait_for_scene: false logs background error
  sceneMode = "fail";
  const errRes = await engine.executeBindingRun({
    controllerId: ctrl.id,
    controlId: "btn_1",
    binding: { id: "b_sc_err", trigger: "click", action: "scene", scene_id: 12, wait_for_scene: false },
  });
  assert.equal(errRes.status, "completed");
  await new Promise((r) => setTimeout(r, 40));
  const errs = engine.getErrors(10);
  assert.ok(errs.some((e) => e.source === "scene_background" && e.message.includes("#12")));
});

test("Stage 6 & 8c: CIEDE2000 color lock, firmware error_color export, and validation issues", () => {
  assert.equal(DEFAULT_ERROR_COLOR, "#ef4444");
  const nearRed = checkProfileColorSafety("#dc2626", DEFAULT_ERROR_COLOR);
  assert.equal(nearRed.tooSimilar, true);
  assert.ok(deltaECiede2000("#dc2626", DEFAULT_ERROR_COLOR) < 18);
  assert.ok(wcagContrastRatio("#ffffff", "#0f172a") > 12);

  const suggested = suggestAllowedProfileColor(DEFAULT_ERROR_COLOR);
  assert.equal(checkProfileColorSafety(suggested, DEFAULT_ERROR_COLOR).tooSimilar, false);

  const boards = loadBoards();
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    id: "mp_color_test",
    status_leds: {
      mode: "triple_ws2812",
      ws2812_pin: 4,
      pins: [4, 22, 23],
      error_behavior: "all_red",
      error_color: "#ff00aa",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    },
    profiles: [
      { id: "p1", index: 0, name: "Pink Profil", mode: "led", color: "#e60099", led_slot: 0 },
      { id: "p2", index: 1, name: "Blau Profil", mode: "macro", color: "#0284c7", led_slot: 1 },
    ],
    variables: [{ id: "v1", name: "existing_var", scope: "controller", type: "number", value: 1, default_value: 1 }],
    controls: [
      {
        id: "btn_1",
        label: "Key 1",
        kind: "button",
        row: 0,
        col: 0,
        pin: 13,
        bindings: [
          { id: "d1", trigger: "click", action: "toggle", target_kind: "direct_led", direct_target_id: "d_led_desk" },
          { id: "d2", trigger: "click", action: "turn_off", target_kind: "direct_led", direct_target_id: "d_led_desk" },
          { id: "ef", trigger: "double", action: "flow", flow_blocks: [] },
          { id: "ms", trigger: "long", action: "scene", scene_id: 0 },
          { id: "iv", trigger: "hold", action: "variable_set", variable_op: { name: "missing_var", op: "set", value: 2 } },
        ],
      },
    ],
  });

  // Never silently overwrites existing profile color
  assert.equal(ctrl.profiles[0].color, "#e60099");

  const validation = validateMacropadConfig(boards["esp32-devkit-30"], ctrl.variant, ctrl);
  const issueCodes = new Set((validation.issues || []).map((i) => i.code));
  assert.ok(issueCodes.has("profile_color_similar_error"));
  assert.ok(issueCodes.has("duplicate_trigger"));
  assert.ok(issueCodes.has("empty_flow"));
  assert.ok(issueCodes.has("missing_scene"));
  assert.ok(issueCodes.has("invalid_variable"));
  // Warnings alone keep config flashable
  assert.equal(validation.valid, true);

  // Firmware emits custom error_color RGB (255, 0, 170)
  const fw = buildMacropadFirmwareFiles(ctrl, {
    board: boards["esp32-devkit-30"],
    serverHost: "127.0.0.1",
    serverPort: 3000,
  });
  assert.ok(fw.sketchIno.includes("255, 0, 170") || fw.sketchIno.includes("255,0,170"), "Firmware must emit custom error_color");
});

test("Flashing helper: writeFirmwareCompanionFiles writes valid companion files and blocks path traversal", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mp-comp-test-"));
  try {
    const written = writeFirmwareCompanionFiles(tmp, {
      "config.h": "#pragma once\n#define TEST 1\n",
      "modules/led_fx.h": "#pragma once\n",
      "../escape.h": "BAD",
      "/abs/evil.h": "BAD",
      "macropad_fw.ino": "SHOULD_SKIP",
      "macropad.ino": "SHOULD_SKIP",
      "duplicate.ino": "SHOULD_SKIP",
      "main.cpp": "SHOULD_SKIP",
    });
    assert.deepEqual(written.sort(), ["config.h", "modules/led_fx.h"]);
    assert.equal(fs.existsSync(path.join(tmp, "config.h")), true);
    assert.equal(fs.existsSync(path.join(tmp, "modules/led_fx.h")), true);
    assert.equal(fs.existsSync(path.join(tmp, "macropad_fw.ino")), false);
    assert.equal(fs.existsSync(path.join(tmp, "macropad.ino")), false);
    assert.equal(fs.existsSync(path.join(tmp, "duplicate.ino")), false);
    assert.equal(fs.existsSync(path.join(tmp, "..", "escape.h")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Firmware build: wsPendingApproval is declared once and before emitMacropadTrigger references it", () => {
  const boards = loadBoards();
  const ctrl = normalizeMacropadController({
    ...createStandard8KeyEncoderPreset("esp32-devkit-30"),
    id: "mp_fw_order_test",
    plugin_connected: true,
    smarthome_host: "127.0.0.1",
    smarthome_port: 3000,
  });
  const fw = buildMacropadFirmwareFiles(ctrl, {
    board: boards["esp32-devkit-30"],
    serverHost: "127.0.0.1",
    serverPort: 3000,
  });
  const declMatches = fw.sketchIno.match(/bool\s+wsPendingApproval\s*=/g) || [];
  assert.equal(declMatches.length, 1, "wsPendingApproval must be declared exactly once");
  const declPos = fw.sketchIno.indexOf("bool wsPendingApproval =");
  const usePos = fw.sketchIno.indexOf("wsPendingApproval ? ");
  assert.ok(declPos >= 0 && usePos >= 0, "wsPendingApproval declaration and usage must exist");
  assert.ok(declPos < usePos, "wsPendingApproval must be declared before its usage in emitMacropadTrigger");
});

