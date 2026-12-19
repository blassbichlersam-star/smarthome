import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validateActions } from "../server/automations.js";
import {
  clean,
  computeGroupCapabilities,
  filterPayloadForBundle,
  getBundleCapabilities,
  normalizeColorHex,
} from "../server/bundles.js";
import { SmarthomeDatabase } from "../server/db.js";
import { buildModularMacropadFirmware } from "../server/firmware-modules/builder.js";
import { normalizeMacropadController } from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";

async function startServer() {
  const port = 36000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-enh-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "EnhanceAdminPassword!2026",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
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
  assert.equal(ready, true, "Test server did not start in time");

  return {
    baseUrl,
    dataDir,
    stop: async () => {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

async function loginAs(baseUrl: string, name: string, password: string) {
  const r = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get("set-cookie") || "";
  const sid = setCookie.split(";")[0];
  const j = (await r.json()) as { csrf_token?: string };
  return {
    headers: {
      "Content-Type": "application/json",
      Cookie: sid,
      "X-CSRF-Token": j.csrf_token || "",
    },
  };
}

test("Bundle capabilities, color normalization, effect/transition cleaning, and group payload filtering", () => {
  assert.equal(normalizeColorHex("#ff00aa"), "#ff00aa");
  assert.equal(normalizeColorHex("#0af"), "#00aaff");
  assert.equal(normalizeColorHex({ r: 255, g: 128, b: 0 }), "#ff8000");
  assert.equal(normalizeColorHex("not-a-color"), null);
  assert.equal(normalizeColorHex({ r: 300, g: 0, b: 0 }), null);

  const cleanedRgbw = clean(
    "rgbw",
    {
      on: true,
      brightness: 80,
      color: { r: 16, g: 32, b: 255 },
      white: 40,
      effect: "rainbow",
      transition_ms: 1200,
    },
    { on: false, brightness: 100, color: "#ffffff", white: 0 },
  );
  assert.equal(cleanedRgbw.color, "#1020ff");
  assert.equal(cleanedRgbw.effect, "rainbow");
  assert.equal(cleanedRgbw.transition_ms, 1200);

  assert.throws(() => clean("rgb", { effect: "invalid effect!!" }, { on: false, brightness: 100, color: "#ffffff" }));

  const capsSwitch = getBundleCapabilities("switch");
  assert.equal(capsSwitch.power, true);
  assert.equal(capsSwitch.brightness, false);
  assert.equal(capsSwitch.color, false);
  assert.equal(capsSwitch.white, false);
  assert.equal(capsSwitch.effect, false);

  const capsMixed = computeGroupCapabilities([
    { type: "switch" },
    { type: "dimmer" },
  ]);
  assert.equal(capsMixed.power, true);
  assert.equal(capsMixed.brightness, true);
  assert.equal(capsMixed.color, false);
  assert.equal(capsMixed.white, false);
  assert.equal(capsMixed.effect, false);

  const capsWithRgbw = computeGroupCapabilities([
    { type: "switch" },
    { type: "rgbw" },
  ]);
  assert.equal(capsWithRgbw.color, true);
  assert.equal(capsWithRgbw.white, true);
  assert.equal(capsWithRgbw.effect, true);
  assert.equal(capsWithRgbw.transition, true);

  // Switch only receives `on` (never color, brightness, white, effect, transition_ms)
  const swFiltered = filterPayloadForBundle("switch", {
    on: true,
    brightness: 55,
    color: "#ff0000",
    white: 20,
    effect: "pulse",
    transition_ms: 500,
  });
  assert.deepEqual(swFiltered, { on: true });

  // Switch with only color/brightness payload gets empty object (skip!)
  const swOnlyColor = filterPayloadForBundle("switch", { color: "#00ff00", brightness: 70 });
  assert.deepEqual(swOnlyColor, {});

  // RGB receives power, brightness, color, effect, transition_ms (not white)
  const rgbFiltered = filterPayloadForBundle("rgb", {
    on: true,
    brightness: 70,
    color: "#00ff00",
    white: 50,
    effect: "fade",
    transition_ms: 300,
  });
  assert.deepEqual(rgbFiltered, {
    on: true,
    brightness: 70,
    color: "#00ff00",
    effect: "fade",
    transition_ms: 300,
  });
});

test("Automation validateActions normalizes RGB color, validates effect and transition_ms for bundle_control and group_bulk", () => {
  const valid = validateActions([
    {
      type: "bundle_control",
      bundle_id: 1,
      value: { on: true, color: { r: 255, g: 64, b: 0 }, effect: "Rainbow", transition_ms: 450.7 },
    },
    {
      type: "group_bulk",
      group_id: 2,
      on: true,
      value: { brightness: 65, color: "#0a8", effect: "Candle", transition_ms: 900 },
    },
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    const a0 = valid.actions[0] as { type: "bundle_control"; value: Record<string, unknown> };
    assert.equal(a0.value.color, "#ff4000");
    assert.equal(a0.value.effect, "rainbow");
    assert.equal(a0.value.transition_ms, 451);

    const a1 = valid.actions[1] as { type: "group_bulk"; on?: boolean; value?: Record<string, unknown> };
    assert.equal(a1.on, true);
    assert.equal(a1.value?.color, "#00aa88");
    assert.equal(a1.value?.effect, "candle");
    assert.equal(a1.value?.transition_ms, 900);
  }

  const badGrpEffect = validateActions([
    { type: "group_bulk", group_id: 1, value: { effect: "bad effect!" } },
  ]);
  assert.equal(badGrpEffect.ok, false);

  const badGrpTransition = validateActions([
    { type: "group_bulk", group_id: 1, value: { transition_ms: 99999 } },
  ]);
  assert.equal(badGrpTransition.ok, false);
});

test("Command history SQLite storage supports filtering, RBAC restriction, retention pruning, clear, and export/import", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-cmdhist-"));
  try {
    const db = new SmarthomeDatabase(path.join(tmpDir, "test.db"));
    const oldTs = new Date(Date.now() - 40 * 86_400_000).toISOString();
    db.appendCommandHistory({
      ts: oldTs,
      device_id: 1,
      device_name: "Alt",
      bundle_id: 10,
      group_id: 1,
      source: "api",
      command_summary: "on=true",
      status: "ok",
      ok: true,
      duration_ms: 12,
    });
    // Old row should already be pruned by 30-day retention
    assert.equal(db.queryCommandHistory().total, 0);

    db.appendCommandHistory({
      device_id: 1,
      device_name: "Lampe A",
      bundle_id: 10,
      group_id: 1,
      source: "ui",
      command_summary: "on=true, brightness=80%",
      payload: { on: true, brightness: 80 },
      status: "ok",
      ok: true,
      duration_ms: 24,
      username: "admin",
    });
    db.appendCommandHistory({
      device_id: 2,
      device_name: "Stecker B",
      bundle_id: 20,
      group_id: 2,
      source: "group_bulk",
      command_summary: "on=false",
      status: "offline",
      ok: false,
      error_message: "Gerät offline",
      duration_ms: 5,
      username: "alice",
    });

    assert.equal(db.queryCommandHistory().total, 2);
    assert.equal(db.queryCommandHistory({ ok: false }).total, 1);
    assert.equal(db.queryCommandHistory({ source: "group_bulk" }).total, 1);

    // RBAC restriction sees only permitted bundle/device/group
    const restricted = db.queryCommandHistory({
      restrict_to_allowed: true,
      allowed_bundle_ids: [10],
    });
    assert.equal(restricted.total, 1);
    assert.equal(restricted.rows[0].bundle_id, 10);

    const exported = db.exportSqliteTables();
    assert.equal(exported.command_history.length, 2);

    db.clearCommandHistory();
    assert.equal(db.queryCommandHistory().total, 0);

    db.importSqliteTables(exported);
    assert.equal(db.queryCommandHistory().total, 2);
    db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Macropad engine respects all_targets_mode, tracks monotonic selection revisions, and builds firmware flag", () => {
  const ctrl = normalizeMacropadController({
    id: "mp_test_1",
    name: "Test Pad",
    all_targets_mode: "connected",
    direct_targets: [
      { id: "led_online", name: "Online LED", transport: "ble", connected: true } as never,
      { id: "led_offline", name: "Offline LED", transport: "ble", connected: false } as never,
    ],
    controls: [],
  });
  assert.equal(ctrl.all_targets_mode, "connected");

  const coord = new MacroRuntimeCoordinator();
  coord.setHooks({
    listSmartHomeBundleIds: () => [1, 2, 3],
    listSmartHomeConnectedBundleIds: () => [1, 3],
  });

  // Option A: connected only
  assert.deepEqual(coord.resolveAllDirectTargetIds(ctrl), ["led_online"]);
  assert.deepEqual(coord.resolveAllSmartHomeBundleIds(ctrl), [1, 3]);

  // Option B: all configured (even offline)
  ctrl.all_targets_mode = "all";
  assert.deepEqual(coord.resolveAllDirectTargetIds(ctrl), ["led_online", "led_offline"]);
  assert.deepEqual(coord.resolveAllSmartHomeBundleIds(ctrl), [1, 2, 3]);

  // Fast target switching increments revision monotonically
  const r0 = coord.getSelectionRevision(ctrl.id);
  const s1 = coord.selectActiveTarget(ctrl, { kind: "direct", directId: "led_online" }, true);
  const s2 = coord.selectActiveTarget(ctrl, { kind: "smarthome", bundleId: 2 }, true);
  assert.ok(s1.revision > r0 && s2.revision > s1.revision);
  assert.equal(coord.getSelectionRevision(ctrl.id), s2.revision);

  // Firmware emits ALL_TARGETS_ONLY_CONNECTED macro & connected struct field
  const fwConnected = buildModularMacropadFirmware({ ...ctrl, all_targets_mode: "connected" });
  assert.ok(fwConnected.sketchIno.includes("#define ALL_TARGETS_ONLY_CONNECTED 1"));
  assert.ok(fwConnected.sketchIno.includes("bool connected;"));

  const fwAll = buildModularMacropadFirmware({ ...ctrl, all_targets_mode: "all" });
  assert.ok(fwAll.sketchIno.includes("#define ALL_TARGETS_ONLY_CONNECTED 0"));
});

test("HTTP integration: group capability bulk filtering, command history API/RBAC, scene duplicate/preview/macropad bind", async () => {
  const srv = await startServer();
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "EnhanceAdminPassword!2026");

    // Create a non-admin user with restricted access to group 1
    const uRes = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "viewer",
        password: "ViewerPassword!2026",
        role: "user",
        active: true,
        permissions: { groups: [1], bundles: [], devices: [] },
      }),
    });
    assert.ok(uRes.status === 200 || uRes.status === 201);
    const viewer = await loginAs(srv.baseUrl, "viewer", "ViewerPassword!2026");

    // Create microcontroller with RGBW bundle and Switch bundle in group 1
    const devRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Test Mixed Node",
        board_id: "esp32c3-supermini",
        variant: "a",
        group_id: 1,
        connection_type: "websocket",
        address: "192.168.1.77",
      }),
    });
    assert.ok(devRes.status === 200 || devRes.status === 201);
    const dev = ((await devRes.json()) as { device: { id: number } }).device;

    const swRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        device_id: dev.id,
        name: "Steckdose",
        type: "switch",
        group_id: 1,
        pins: [2],
      }),
    });
    assert.ok(swRes.status === 200 || swRes.status === 201);
    const swBundle = ((await swRes.json()) as { id: number }).id;

    const rgbRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        device_id: dev.id,
        name: "LED Band",
        type: "rgbw",
        group_id: 1,
        pins: [3, 4, 5, 6],
      }),
    });
    assert.ok(rgbRes.status === 200 || rgbRes.status === 201);
    const rgbBundle = ((await rgbRes.json()) as { id: number }).id;

    // 1. Group dashboard exposes dynamic capabilities
    const dashRes = await fetch(`${srv.baseUrl}/api/groups/1/dashboard`, { headers: admin.headers });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()) as {
      capabilities: { power: boolean; brightness: boolean; color: boolean; white: boolean; effect: boolean };
      available_effects: string[];
      online_count: number;
      total_count: number;
    };
    assert.equal(dash.capabilities.power, true);
    assert.equal(dash.capabilities.color, true);
    assert.equal(dash.capabilities.white, true);
    assert.equal(dash.capabilities.effect, true);
    assert.ok(dash.available_effects.includes("rainbow"));
    assert.ok(dash.total_count >= 2);

    // 2. Group bulk with color/effect skips the switch bundle cleanly
    const bulkColorRes = await fetch(`${srv.baseUrl}/api/groups/1/bulk`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ color: "#ff5500", effect: "pulse", brightness: 75 }),
    });
    assert.equal(bulkColorRes.status, 200);
    const bulkColor = (await bulkColorRes.json()) as {
      skipped_count: number;
      results: Array<{ bundle_id: number; ok: boolean }>;
    };
    assert.ok(bulkColor.skipped_count >= 1, "Switch bundle must be skipped for color/effect payload");
    assert.equal(bulkColor.results.some((r) => r.bundle_id === swBundle), false);

    // 3. Command history records executed/offline commands & respects RBAC
    const histRes = await fetch(`${srv.baseUrl}/api/command-history?limit=20`, { headers: admin.headers });
    assert.equal(histRes.status, 200);
    const hist = (await histRes.json()) as { rows: Array<{ bundle_id: number | null; source: string }>; total: number };
    assert.ok(hist.total >= 1);
    assert.ok(hist.rows.some((r) => r.bundle_id === rgbBundle && r.source === "group_bulk"));

    // Non-admin cannot clear history
    const forbiddenClear = await fetch(`${srv.baseUrl}/api/admin/command-history`, {
      method: "DELETE",
      headers: viewer.headers,
    });
    assert.equal(forbiddenClear.status, 403);

    // Admin can read, viewer can read scoped history
    const viewerHist = await fetch(`${srv.baseUrl}/api/command-history`, { headers: viewer.headers });
    assert.equal(viewerHist.status, 200);

    // 4. Scene create (with RGB object + effect + transition_ms + group_bulk), preview, duplicate
    const scRes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Filmabend",
        actions: [
          {
            type: "bundle_control",
            bundle_id: rgbBundle,
            value: { on: true, brightness: 45, color: { r: 255, g: 120, b: 20 }, white: 15, effect: "candle", transition_ms: 800 },
          },
          {
            type: "group_bulk",
            group_id: 1,
            on: true,
            value: { brightness: 40, color: "#ff7814" },
          },
        ],
      }),
    });
    assert.ok(scRes.status === 200 || scRes.status === 201, `Expected scene create ok, got ${scRes.status}`);
    const sceneWrap = (await scRes.json()) as { scene: { id: number; actions: Array<{ value?: Record<string, unknown> }> } };
    const scene = sceneWrap.scene;
    assert.equal(scene.actions[0].value?.color, "#ff7814");
    assert.equal(scene.actions[0].value?.effect, "candle");
    assert.equal(scene.actions[0].value?.transition_ms, 800);

    // Preview before saving
    const prevRes = await fetch(`${srv.baseUrl}/api/scenes/preview`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ actions: scene.actions }),
    });
    assert.equal(prevRes.status, 200);

    // Duplicate scene
    const dupRes = await fetch(`${srv.baseUrl}/api/scenes/${scene.id}/duplicate`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({}),
    });
    assert.ok(dupRes.status === 200 || dupRes.status === 201);
    const dupWrap = (await dupRes.json()) as { scene: { id: number; name: string } };
    const dupScene = dupWrap.scene;
    assert.notEqual(dupScene.id, scene.id);
    assert.ok(dupScene.name.includes("Kopie"));

    // List macropad controllers endpoint works
    const mpListRes = await fetch(`${srv.baseUrl}/api/macropad-controllers`, { headers: viewer.headers });
    assert.equal(mpListRes.status, 200);

    // Clear command history as admin
    const clrRes = await fetch(`${srv.baseUrl}/api/admin/command-history`, {
      method: "DELETE",
      headers: admin.headers,
    });
    assert.equal(clrRes.status, 200);
    const histAfterClear = (await (await fetch(`${srv.baseUrl}/api/command-history`, { headers: admin.headers })).json()) as { total: number };
    assert.equal(histAfterClear.total, 0);
  } finally {
    await srv.stop();
  }
});
