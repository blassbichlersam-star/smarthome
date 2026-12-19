import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import {
  AutomationEngine,
  normalizeLegacyActions,
  validateActions,
  type AutomationAction,
} from "../server/automations.js";
import { SmarthomeDatabase } from "../server/db.js";
import { Store } from "../server/store.js";

interface GridItem {
  bundle_id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
}

interface SHGridLayoutApi {
  GRID_COLS: number;
  MAX_W: number;
  MAX_H: number;
  cloneItem: (it: GridItem) => GridItem;
  cloneItems: (items: GridItem[]) => GridItem[];
  hits: (a: GridItem, b: GridItem) => boolean;
  clampRect: (rect: GridItem, cols?: number) => GridItem;
  hasAnyOverlap: (items: GridItem[]) => boolean;
  sortWidgetsReadingOrder: (items: GridItem[]) => GridItem[];
  findFirstFreeSlot: (it: GridItem, others: GridItem[], cols?: number) => GridItem;
  compactVertical: (items: GridItem[], pinnedId?: number | null) => GridItem[];
  resolveGridPlacement: (
    origItems: GridItem[],
    movingId: number,
    targetX: number,
    targetY: number,
    opts?: { cols?: number; allowSwap?: boolean; compact?: boolean },
  ) => { items: GridItem[]; valid: boolean; swappedWith: number | null };
  packItemsIntoGrid: (items: GridItem[], cols?: number) => GridItem[];
  reorderMobileList: (
    origItems: GridItem[],
    movingId: number,
    targetIndex: number,
    cols?: number,
  ) => { items: GridItem[]; valid: boolean };
  isValidDropPoint: (
    clientX: number,
    clientY: number,
    gridRect: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null,
    margin?: number,
  ) => boolean;
  layoutsEqual: (a: GridItem[], b: GridItem[]) => boolean;
}

function loadGridLayoutModule(): SHGridLayoutApi {
  const code = fs.readFileSync(path.resolve(process.cwd(), "public/dashboard-layout.js"), "utf8");
  const sandbox: { globalThis?: Record<string, unknown>; window?: Record<string, unknown> } = {};
  sandbox.globalThis = sandbox as Record<string, unknown>;
  sandbox.window = sandbox as Record<string, unknown>;
  vm.runInNewContext(code, sandbox, { filename: "public/dashboard-layout.js" });
  return sandbox.globalThis.SHGridLayout as SHGridLayoutApi;
}

async function startServerWithDir(dataDir: string, envOverrides: Record<string, string> = {}) {
  const port = 36000 + Math.floor(Math.random() * 9000);
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      NODE_ENV: "production",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
      ...envOverrides,
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 40; i++) {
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
  assert.equal(ready, true, `Server failed to start on ${baseUrl}`);

  return {
    baseUrl,
    port,
    stop: async () => {
      try {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise<void>((resolve) => proc.once("exit", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    },
  };
}

async function loginAdmin(baseUrl: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "admin", password: "AdminSuperSafePassword!2026" }),
  });
  assert.equal(res.status, 200, `Login failed with status ${res.status}`);
  const data = (await res.json()) as { csrf_token: string };
  const setCookie = res.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";")[0];
  return {
    cookie,
    csrf: data.csrf_token,
    headers: { Cookie: cookie, "X-CSRF-Token": data.csrf_token, "Content-Type": "application/json" },
  };
}

function makeMemoryStoreWithBundles() {
  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  const gid = store.nextGroupId++;
  store.groups.set(gid, { id: gid, name: "Wohnzimmer" });

  const d1 = store.nextDeviceId++;
  const d2 = store.nextDeviceId++;
  store.devices.set(d1, {
    id: d1,
    name: "LED-Box-1",
    device_type: "esp32",
    online: true,
    group_id: gid,
  } as never);
  store.devices.set(d2, {
    id: d2,
    name: "IoT-Box-2",
    device_type: "esp32",
    online: true,
    group_id: gid,
  } as never);

  const b1 = store.nextBundleId++;
  const b2 = store.nextBundleId++;
  const b3 = store.nextBundleId++;
  store.bundles.set(b1, { id: b1, device_id: d1, group_id: gid, name: "LED Streifen A", type: "rgb", pins: [], value: {} } as never);
  store.bundles.set(b2, { id: b2, device_id: d1, group_id: gid, name: "LED Streifen B", type: "rgb", pins: [], value: {} } as never);
  store.bundles.set(b3, { id: b3, device_id: d2, group_id: gid, name: "Steckdose TV", type: "switch", pins: [], value: {} } as never);

  return { store, gid, d1, d2, b1, b2, b3 };
}

test("Automations: sequential multi-action execution with chained scenes, delay, group_bulk, notify, and mqtt", async () => {
  const { store, gid, b1, b2, b3 } = makeMemoryStoreWithBundles();
  const events: string[] = [];

  const engine = new AutomationEngine({
    store,
    executeBundle: async (bundleId, value) => {
      events.push(`bundle:${bundleId}:${JSON.stringify(value)}`);
      return { ok: true, message: "OK" };
    },
    publishMqtt: async (topic, payload) => {
      events.push(`mqtt:${topic}:${JSON.stringify(payload)}`);
      return { ok: true };
    },
    sendNotification: async (opts) => {
      events.push(`notify:${opts.title}`);
    },
  });

  const scene1 = store.db.createScene({
    name: "Filmstart",
    icon: "sparkles",
    description: "Warmes Licht",
    actions_json: JSON.stringify([{ type: "bundle_control", bundle_id: b1, value: { on: true, brightness: 40, color: "#ff9933" } }]),
  });
  const scene2 = store.db.createScene({
    name: "Kino-Dunkel",
    icon: "moon",
    description: "TV ein, LED dimmen",
    actions_json: JSON.stringify([
      { type: "bundle_control", bundle_id: b3, value: { on: true } },
      { type: "bundle_control", bundle_id: b1, value: { on: true, brightness: 15, effect: "solid" } },
    ]),
  });

  const auto = store.db.createAutomation({
    name: "Abendsequenz",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "20:00", days: [1, 2, 3, 4, 5] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "scene_activate", scene_id: scene1.id },
      { type: "delay", delay_ms: 80 },
      { type: "scene_activate", scene_id: scene2.id },
      { type: "group_bulk", group_id: gid, value: { brightness: 20 } },
      { type: "mqtt_publish", topic: "home/kino/state", payload: { active: true } },
      { type: "notify", title: "Kino aktiv", message: "Sequenz abgeschlossen", channel: "push" },
    ]),
    cooldown_s: 0,
  });

  const t0 = Date.now();
  const res = await engine.triggerAutomationNow(auto.id, "Testlauf");
  const elapsed = Date.now() - t0;

  assert.equal(res.ok, true);
  assert.equal(res.status, "ok");
  assert.ok(elapsed >= 70, `Expected delay >= 70ms, got ${elapsed}ms`);
  assert.equal(res.steps.length, 6);
  assert.ok(res.steps.every((s) => s.ok === true));
  assert.equal(res.steps[0].sub_steps?.length, 1);
  assert.equal(res.steps[2].sub_steps?.length, 2);
  assert.equal(res.steps[3].sub_steps?.length, 2);

  assert.equal(events[0], `bundle:${b1}:{"on":true,"brightness":40,"color":"#ff9933"}`);
  assert.equal(events[1], `bundle:${b3}:{"on":true}`);
  assert.equal(events[2], `bundle:${b1}:{"on":true,"brightness":15,"effect":"solid"}`);
  assert.equal(events[events.length - 2], `mqtt:home/kino/state:{"active":true}`);
  assert.equal(events[events.length - 1], `notify:Kino aktiv`);

  const runs = store.db.listAutomationRuns(5);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "ok");
  assert.ok(runs[0].steps_json);
  const parsedSteps = JSON.parse(runs[0].steps_json || "[]") as unknown[];
  assert.equal(parsedSteps.length, 6);

  // Confirm b2 was touched by group_bulk
  assert.ok(events.some((e) => e.startsWith(`bundle:${b2}:`)));

  engine.stop();
  store.db.close();
});

test("Automations: parallel mode runs independent devices concurrently while serializing same-device commands", async () => {
  const { store, b1, b2, b3 } = makeMemoryStoreWithBundles();
  let inFlightD1 = 0;
  let maxInFlightD1 = 0;
  let inFlightGlobal = 0;
  let maxInFlightGlobal = 0;

  const engine = new AutomationEngine({
    store,
    executeBundle: async (bundleId) => {
      const isD1 = bundleId === b1 || bundleId === b2;
      inFlightGlobal += 1;
      maxInFlightGlobal = Math.max(maxInFlightGlobal, inFlightGlobal);
      if (isD1) {
        inFlightD1 += 1;
        maxInFlightD1 = Math.max(maxInFlightD1, inFlightD1);
      }
      await new Promise((r) => setTimeout(r, 60));
      if (isD1) inFlightD1 -= 1;
      inFlightGlobal -= 1;
      return { ok: true, message: "OK" };
    },
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => {},
  });

  const auto = store.db.createAutomation({
    name: "Parallel-Block",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "07:00", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      {
        type: "parallel",
        actions: [
          { type: "bundle_control", bundle_id: b1, value: { on: true } },
          { type: "bundle_control", bundle_id: b2, value: { on: true } },
          { type: "bundle_control", bundle_id: b3, value: { on: true } },
        ],
      },
    ]),
    cooldown_s: 0,
  });

  const res = await engine.triggerAutomationNow(auto.id);
  assert.equal(res.ok, true);
  assert.equal(res.status, "ok");
  assert.equal(maxInFlightD1, 1, "Commands on the same device must be serialized");
  assert.ok(maxInFlightGlobal >= 2, "Commands on independent devices should run concurrently");
  assert.equal(res.steps[0].sub_steps?.length, 3);

  // Also test top-level execution_mode: "parallel"
  inFlightD1 = 0;
  maxInFlightD1 = 0;
  inFlightGlobal = 0;
  maxInFlightGlobal = 0;
  const autoTopParallel = store.db.createAutomation({
    name: "Top-Level Parallel",
    enabled: true,
    execution_mode: "parallel",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "08:00", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "bundle_control", bundle_id: b1, value: { on: true } },
      { type: "bundle_control", bundle_id: b3, value: { on: true } },
    ]),
    cooldown_s: 0,
  });
  const res2 = await engine.triggerAutomationNow(autoTopParallel.id);
  assert.equal(res2.ok, true);
  assert.ok(maxInFlightGlobal >= 2, "Top-level parallel mode should run independent devices concurrently");

  engine.stop();
  store.db.close();
});

test("Automations: partial failure, stop_on_error, duplicate concurrent guard, abortable delay, and cycle protection", async () => {
  const { store, b1, b2, b3 } = makeMemoryStoreWithBundles();
  const executedBundles: number[] = [];

  const engine = new AutomationEngine({
    store,
    executeBundle: async (bundleId) => {
      executedBundles.push(bundleId);
      if (bundleId === b2) return { ok: false, message: "Gerät offline" };
      if (bundleId === b3) await new Promise((r) => setTimeout(r, 120));
      return { ok: true, message: "OK" };
    },
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => {},
  });

  // 1) stop_on_error = false -> all steps run, status = partial
  const autoContinue = store.db.createAutomation({
    name: "Weiter bei Fehler",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "09:00", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "bundle_control", bundle_id: b1, value: { on: true } },
      { type: "bundle_control", bundle_id: b2, value: { on: true } },
      { type: "bundle_control", bundle_id: b1, value: { on: false } },
    ]),
    cooldown_s: 0,
  });
  const r1 = await engine.triggerAutomationNow(autoContinue.id);
  assert.equal(r1.ok, false);
  assert.equal(r1.status, "partial");
  assert.equal(r1.steps.length, 3);
  assert.equal(r1.steps[0].ok, true);
  assert.equal(r1.steps[1].ok, false);
  assert.match(r1.steps[1].error || "", /offline/i);
  assert.equal(r1.steps[2].ok, true);

  // 2) stop_on_error = true -> subsequent steps marked skipped
  executedBundles.length = 0;
  const autoStop = store.db.createAutomation({
    name: "Stop bei Fehler",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: true,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "09:10", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "bundle_control", bundle_id: b2, value: { on: true } },
      { type: "bundle_control", bundle_id: b1, value: { on: true } },
    ]),
    cooldown_s: 0,
  });
  const r2 = await engine.triggerAutomationNow(autoStop.id);
  assert.equal(r2.ok, false);
  assert.equal(r2.steps[0].ok, false);
  assert.equal(r2.steps[1].skipped, true);
  assert.deepEqual(executedBundles, [b2]);

  // 3) Duplicate concurrent execution guard
  const autoSlow = store.db.createAutomation({
    name: "Langsame Regel",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "10:00", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([{ type: "bundle_control", bundle_id: b3, value: { on: true } }]),
    cooldown_s: 0,
  });
  const [runA, runB] = await Promise.all([
    engine.triggerAutomationNow(autoSlow.id),
    engine.triggerAutomationNow(autoSlow.id),
  ]);
  const skippedCount = [runA, runB].filter((r) => r.skipped).length;
  assert.equal(skippedCount, 1, "Concurrent duplicate trigger of same automation must be skipped");

  // 4) Scene cycle detection including inside parallel block
  const sA = store.db.createScene({ name: "S-A", icon: "star", description: "", actions_json: "[]" });
  const sB = store.db.createScene({
    name: "S-B",
    icon: "star",
    description: "",
    actions_json: JSON.stringify([
      { type: "parallel", actions: [{ type: "scene_activate", scene_id: sA.id }] },
    ]),
  });
  assert.equal(
    engine.wouldCreateSceneCycle(sA.id, [{ type: "scene_activate", scene_id: sB.id }]),
    true,
    "Cycle through parallel sub-action must be detected",
  );
  assert.equal(
    engine.wouldCreateSceneCycle(sA.id, [{ type: "delay", delay_ms: 100 }]),
    false,
  );

  // 5) Validation rules
  assert.equal(validateActions([{ type: "delay", delay_ms: 5000 }]).ok, true);
  assert.equal(validateActions([{ type: "delay", delay_ms: 999999 }]).ok, false);
  assert.equal(
    validateActions([{ type: "parallel", actions: [{ type: "parallel", actions: [{ type: "delay", delay_ms: 100 }] }] }]).ok,
    false,
    "Nested parallel blocks must be rejected",
  );

  // 6) Legacy single-object normalization
  const normalized = normalizeLegacyActions({ type: "notify", title: "Alt", message: "Legacy" });
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].type, "notify");

  // 7) Abortable delay stops promptly when engine.stop() is called
  const autoDelay = store.db.createAutomation({
    name: "Lange Pause",
    enabled: true,
    execution_mode: "sequential",
    stop_on_error: false,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "11:00", days: [1] }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([{ type: "delay", delay_ms: 10_000 } as AutomationAction]),
    cooldown_s: 0,
  });
  const tStart = Date.now();
  const delayPromise = engine.triggerAutomationNow(autoDelay.id);
  setTimeout(() => engine.stop(), 60);
  const delayRes = await delayPromise;
  const delayElapsed = Date.now() - tStart;
  assert.ok(delayElapsed < 1500, `engine.stop() must abort pending delay promptly, took ${delayElapsed}ms`);
  assert.equal(delayRes.ok, false);

  store.db.close();
});

test("Automations DB migration: legacy schema without execution_mode/stop_on_error/steps_json migrates cleanly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-mig-test-"));
  const dbPath = path.join(dir, "smarthome-production.sqlite");
  try {
    // Create old-style SQLite database manually
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE automations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        trigger_json TEXT NOT NULL,
        conditions_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        cooldown_s INTEGER NOT NULL DEFAULT 30,
        last_triggered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE automation_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        automation_id INTEGER NOT NULL,
        ts TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT
      );
    `);
    legacy
      .prepare(
        "INSERT INTO automations (name, enabled, trigger_json, conditions_json, actions_json, cooldown_s, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "Legacy-Regel",
        1,
        JSON.stringify({ type: "schedule", time_hhmm: "18:00", days: [1, 2] }),
        JSON.stringify([]),
        JSON.stringify({ type: "notify", title: "Alt", message: "Einzelaktion" }),
        0,
        new Date().toISOString(),
        new Date().toISOString(),
      );
    legacy.close();

    // Reopen via SmarthomeDatabase (must run idempotent ALTER TABLE migrations)
    const migratedDb = new SmarthomeDatabase(dbPath);
    const rows = migratedDb.listAutomations();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "Legacy-Regel");
    assert.equal(rows[0].execution_mode, "sequential");
    assert.equal(rows[0].stop_on_error, 0);
    migratedDb.close();

    // Idempotent second open + execute through Store/AutomationEngine
    const store = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dir,
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });
    const received: string[] = [];
    const engine = new AutomationEngine({
      store,
      executeBundle: async () => ({ ok: true, message: "OK" }),
      publishMqtt: async () => ({ ok: true }),
      sendNotification: async (opts) => {
        received.push(opts.title);
      },
    });
    const parsed = engine.listAutomations();
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].actions.length, 1);
    assert.equal(parsed[0].actions[0].type, "notify");

    const runRes = await engine.triggerAutomationNow(parsed[0].id);
    assert.equal(runRes.ok, true);
    assert.deepEqual(received, ["Alt"]);

    const runs = store.db.listAutomationRuns(5);
    assert.equal(runs.length, 1);
    assert.ok(runs[0].steps_json);

    engine.stop();
    store.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Dashboard Grid Layout (public/dashboard-layout.js): swap, push-down collision, compaction, mobile reorder, and drop bounds", () => {
  const G = loadGridLayoutModule();
  assert.equal(G.GRID_COLS, 12);

  // hits & clampRect
  assert.equal(G.hits({ bundle_id: 1, x: 0, y: 0, w: 4, h: 2 }, { bundle_id: 2, x: 3, y: 1, w: 4, h: 2 }), true);
  assert.equal(G.hits({ bundle_id: 1, x: 0, y: 0, w: 4, h: 2 }, { bundle_id: 2, x: 4, y: 0, w: 4, h: 2 }), false);
  const clamped = G.clampRect({ bundle_id: 1, x: 10, y: -3, w: 4, h: 99 });
  assert.equal(clamped.x, 8);
  assert.equal(clamped.y, 0);
  assert.equal(clamped.w, 4);
  assert.equal(clamped.h, G.MAX_H);

  // Same-size swap
  const base: GridItem[] = [
    { bundle_id: 1, x: 0, y: 0, w: 4, h: 2 },
    { bundle_id: 2, x: 4, y: 0, w: 4, h: 2 },
    { bundle_id: 3, x: 8, y: 0, w: 4, h: 2 },
  ];
  const swapped = G.resolveGridPlacement(base, 1, 4, 0);
  assert.equal(swapped.valid, true);
  assert.equal(swapped.swappedWith, 2);
  assert.equal(G.hasAnyOverlap(swapped.items), false);
  const s1 = swapped.items.find((i) => i.bundle_id === 1)!;
  const s2 = swapped.items.find((i) => i.bundle_id === 2)!;
  assert.equal(s1.x, 4);
  assert.equal(s2.x, 0);

  // Push-down collision cascade (different sizes)
  const mixed: GridItem[] = [
    { bundle_id: 10, x: 0, y: 0, w: 6, h: 2 },
    { bundle_id: 11, x: 0, y: 2, w: 4, h: 2 },
    { bundle_id: 12, x: 4, y: 2, w: 4, h: 2 },
  ];
  const pushed = G.resolveGridPlacement(mixed, 10, 0, 2);
  assert.equal(pushed.valid, true);
  assert.equal(G.hasAnyOverlap(pushed.items), false);
  const p10 = pushed.items.find((i) => i.bundle_id === 10)!;
  assert.equal(p10.x, 0);

  // Invalid ID fails safely
  const invalid = G.resolveGridPlacement(base, 999, 0, 0);
  assert.equal(invalid.valid, false);
  assert.equal(G.layoutsEqual(invalid.items, base), true);

  // Mobile vertical reorder + clean 12-col packing
  const mob = G.reorderMobileList(base, 3, 0);
  assert.equal(mob.valid, true);
  assert.equal(G.hasAnyOverlap(mob.items), false);
  assert.equal(mob.items[0].bundle_id, 3);

  // isValidDropPoint
  const rect = { left: 100, right: 900, top: 200, bottom: 700, width: 800, height: 500 };
  assert.equal(G.isValidDropPoint(500, 400, rect), true);
  assert.equal(G.isValidDropPoint(60, 400, rect, 72), true);
  assert.equal(G.isValidDropPoint(10, 400, rect, 72), false);
  assert.equal(G.isValidDropPoint(500, 900, rect, 72), false);
  assert.equal(G.isValidDropPoint(500, 400, null), false);

  // layoutsEqual
  assert.equal(G.layoutsEqual(base, G.cloneItems(base)), true);
  assert.equal(G.layoutsEqual(base, swapped.items), false);
});

test("HTTP persistence & restart: multi-step automations, duplicate, runs steps, and dashboard layout round-trip", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-http-persist-"));
  // Seed one group with two bundles in SMARTHOME_DATA_DIR before starting server
  const seedStore = new Store({
    NODE_ENV: "production",
    SMARTHOME_DATA_DIR: dir,
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  const gid = seedStore.nextGroupId++;
  seedStore.groups.set(gid, { id: gid, name: "Studio" });
  const did = seedStore.nextDeviceId++;
  seedStore.devices.set(did, { id: did, name: "Box-A", device_type: "esp32", online: true, group_id: gid } as never);
  const b1 = seedStore.nextBundleId++;
  const b2 = seedStore.nextBundleId++;
  seedStore.bundles.set(b1, { id: b1, device_id: did, group_id: gid, name: "LED Oben", type: "rgb", pins: [], value: {} } as never);
  seedStore.bundles.set(b2, { id: b2, device_id: did, group_id: gid, name: "LED Unten", type: "rgb", pins: [], value: {} } as never);
  seedStore.save();
  seedStore.db.close();

  let srv = await startServerWithDir(dir);
  let autoId = 0;
  let dupId = 0;

  try {
    const admin = await loginAdmin(srv.baseUrl);

    // Save dashboard layout
    const layoutPayload = {
      widgets: [
        { bundle_id: b2, x: 0, y: 0, w: 6, h: 2, label: "Unten zuerst" },
        { bundle_id: b1, x: 6, y: 0, w: 6, h: 2, label: "Oben rechts" },
      ],
    };
    const layRes = await fetch(`${srv.baseUrl}/api/groups/${gid}/layout`, {
      method: "PUT",
      headers: admin.headers,
      body: JSON.stringify(layoutPayload),
    });
    assert.equal(layRes.status, 200);

    // Create 2 scenes & 1 multi-step automation
    const s1Res = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Szene Eins",
        icon: "sparkles",
        actions: [{ type: "notify", title: "S1", message: "Hallo 1", channel: "push" }],
      }),
    });
    assert.ok(s1Res.status === 200 || s1Res.status === 201);
    const s1 = ((await s1Res.json()) as { scene: { id: number } }).scene;

    const autoRes = await fetch(`${srv.baseUrl}/api/automations`, {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({
        name: "Persistente Multi-Regel",
        enabled: true,
        execution_mode: "sequential",
        stop_on_error: true,
        cooldown_s: 5,
        trigger: { type: "schedule", time_hhmm: "21:30", days: [1, 2, 3] },
        conditions: [],
        actions: [
          { type: "scene_activate", scene_id: s1.id },
          { type: "delay", delay_ms: 50 },
          { type: "notify", title: "Ende", message: "Fertig", channel: "push" },
        ],
      }),
    });
    assert.ok(autoRes.status === 200 || autoRes.status === 201);
    const createdAuto = ((await autoRes.json()) as { automation: { id: number; execution_mode: string; stop_on_error: boolean } }).automation;
    autoId = createdAuto.id;
    assert.equal(createdAuto.execution_mode, "sequential");
    assert.equal(createdAuto.stop_on_error, true);

    // Run manually and inspect /api/automations/runs
    const runRes = await fetch(`${srv.baseUrl}/api/automations/${autoId}/run`, {
      method: "POST",
      headers: admin.headers,
    });
    assert.equal(runRes.status, 200);
    const runBody = (await runRes.json()) as { ok: boolean; steps: unknown[] };
    assert.equal(runBody.ok, true);
    assert.equal(runBody.steps.length, 3);

    const runsRes = await fetch(`${srv.baseUrl}/api/automations/runs`, { headers: { Cookie: admin.cookie } });
    assert.equal(runsRes.status, 200);
    const runsBody = (await runsRes.json()) as { runs: Array<{ automation_id: number; ran_at: string; ts: string; steps: unknown[] }> };
    const hit = runsBody.runs.find((r) => r.automation_id === autoId);
    assert.ok(hit);
    assert.equal(hit.ran_at, hit.ts);
    assert.equal(hit.steps.length, 3);

    // Duplicate automation
    const dupRes = await fetch(`${srv.baseUrl}/api/automations/${autoId}/duplicate`, {
      method: "POST",
      headers: admin.headers,
    });
    assert.equal(dupRes.status, 201);
    const dupBody = (await dupRes.json()) as { automation: { id: number; enabled: boolean; name: string; actions: unknown[] } };
    dupId = dupBody.automation.id;
    assert.equal(dupBody.automation.enabled, false);
    assert.match(dupBody.automation.name, /Kopie/);
    assert.equal(dupBody.automation.actions.length, 3);

    // Restart server using the same SMARTHOME_DATA_DIR
    await srv.stop();
    srv = await startServerWithDir(dir);
    const admin2 = await loginAdmin(srv.baseUrl);

    // Verify automations & runs persisted across restart
    const listAfter = (await (await fetch(`${srv.baseUrl}/api/automations`, { headers: { Cookie: admin2.cookie } })).json()) as {
      automations: Array<{ id: number; execution_mode: string; stop_on_error: boolean; actions: unknown[] }>;
    };
    const persistedAuto = listAfter.automations.find((a) => a.id === autoId);
    assert.ok(persistedAuto);
    assert.equal(persistedAuto.execution_mode, "sequential");
    assert.equal(persistedAuto.stop_on_error, true);
    assert.equal(persistedAuto.actions.length, 3);
    assert.ok(listAfter.automations.some((a) => a.id === dupId));

    const runsAfter = (await (await fetch(`${srv.baseUrl}/api/automations/runs`, { headers: { Cookie: admin2.cookie } })).json()) as {
      runs: Array<{ automation_id: number; steps: unknown[] }>;
    };
    assert.ok(runsAfter.runs.some((r) => r.automation_id === autoId && r.steps.length === 3));

    // Verify dashboard layout persisted across restart
    const dashAfter = (await (await fetch(`${srv.baseUrl}/api/groups/${gid}/dashboard`, { headers: { Cookie: admin2.cookie } })).json()) as {
      layout: GridItem[];
    };
    assert.equal(dashAfter.layout.length, 2);
    const lb2 = dashAfter.layout.find((x) => x.bundle_id === b2)!;
    const lb1 = dashAfter.layout.find((x) => x.bundle_id === b1)!;
    assert.equal(lb2.x, 0);
    assert.equal(lb1.x, 6);
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Static wiring contracts for dashboard drag-and-drop and step-based automation editor", () => {
  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), "public/index.html"), "utf8");
  const swJs = fs.readFileSync(path.resolve(process.cwd(), "public/sw.js"), "utf8");
  const appJs = fs.readFileSync(path.resolve(process.cwd(), "public/app.js"), "utf8");
  const styleCss = fs.readFileSync(path.resolve(process.cwd(), "public/style.css"), "utf8");
  const viewsExtraJs = fs.readFileSync(path.resolve(process.cwd(), "public/views-extra.js"), "utf8");

  // Script order: dashboard-layout.js loaded before app.js
  const idxLayout = indexHtml.indexOf("/dashboard-layout.js");
  const idxApp = indexHtml.indexOf("/app.js");
  assert.ok(idxLayout !== -1 && idxApp !== -1 && idxLayout < idxApp, "dashboard-layout.js must load before app.js");
  assert.ok(swJs.includes('"/dashboard-layout.js"'), "sw.js must cache /dashboard-layout.js");

  // Homarr-style drag hooks & visuals
  for (const token of ["grid-origin-ghost", "grid-drop-preview", "Escape", "pointercancel", "is-subtle", "SHGridLayout"]) {
    assert.ok(appJs.includes(token), `public/app.js must reference ${token}`);
  }
  for (const cls of [".grid-origin-ghost", ".grid-drop-preview", ".w.is-dragging", ".grip.is-subtle", "prefers-reduced-motion"]) {
    assert.ok(styleCss.includes(cls), `public/style.css must style ${cls}`);
  }

  // Step-based automation editor without raw JSON textareas
  for (const token of ["openAutomationEditor", "auto-step-card", "auto-run-item", "buildActionStepEditor", "execution_mode", "stop_on_error"]) {
    assert.ok(viewsExtraJs.includes(token), `public/views-extra.js must include ${token}`);
  }
});
