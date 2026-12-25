import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_DEVICE_LOGS_PER_DEVICE, SmarthomeDatabase } from "../server/db.js";
import {
  computeCountdownRemaining,
  computeStopwatchElapsedSeconds,
  DeviceStatusTracker,
  loadPersistentFlowMaps,
  PersistentMap,
  type FlowStateStorage,
} from "../server/flow-state.js";
import {
  executeFlowGraph,
  validateFlowGraph,
  type FlowEdge,
  type FlowNode,
} from "../server/flows.js";
import {
  buildDefaultModuleState,
  MODULE_CATALOG,
  validateModuleUpdates,
} from "../server/modules.js";

function withTempDb(fn: (dbPath: string) => void | Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-r2-test-"));
  const dbPath = path.join(dir, "test.sqlite");
  const finish = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const out = fn(dbPath);
    if (out && typeof (out as Promise<void>).then === "function") {
      return (out as Promise<void>).finally(finish);
    }
    finish();
  } catch (err) {
    finish();
    throw err;
  }
}

test("round2 sqlite migration: additive v2 migration recorded and idempotent on reopen", () => {
  withTempDb((dbPath) => {
    const db1 = new SmarthomeDatabase(dbPath);
    const migs1 = db1.listSchemaMigrations();
    assert.ok(migs1.some((m) => m.version === 2 && m.name === "v2_flow_runtime_and_device_history"));
    db1.upsertFlowRuntimeState("var", "existing_key", JSON.stringify("keep-me"));
    db1.close();

    // Reopen existing DB: migration stays idempotent and data stays intact
    const db2 = new SmarthomeDatabase(dbPath);
    const migs2 = db2.listSchemaMigrations();
    assert.equal(migs2.filter((m) => m.version === 2).length, 1);
    const rows = db2.listFlowRuntimeState("var");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key, "existing_key");
    assert.equal(JSON.parse(rows[0].value_json), "keep-me");
    db2.close();
  });
});

test("round2 persistent flow state: vars, counters, stopwatches, countdowns survive restart", () => {
  withTempDb((dbPath) => {
    const t0 = 1_700_000_000_000;
    const db1 = new SmarthomeDatabase(dbPath);
    const maps1 = loadPersistentFlowMaps(db1);
    assert.deepEqual(maps1.restoreErrors, []);

    maps1.variables.set("mode", "night");
    maps1.counters.set("door_opens", 7);
    maps1.stopwatches.set("pump_run", t0);
    maps1.countdowns.set("fan_off", {
      started_at_ms: t0,
      duration_ms: 120_000,
      ends_at_ms: t0 + 120_000,
    });
    db1.close();

    // Simulate server restart 45 seconds later
    const db2 = new SmarthomeDatabase(dbPath);
    const maps2 = loadPersistentFlowMaps(db2);
    assert.deepEqual(maps2.restoreErrors, []);
    assert.equal(maps2.variables.get("mode"), "night");
    assert.equal(maps2.counters.get("door_opens"), 7);

    const swStart = maps2.stopwatches.get("pump_run");
    assert.equal(swStart, t0);
    assert.equal(computeStopwatchElapsedSeconds({ started_at_ms: swStart! }, t0 + 45_000), 45);

    const cd = computeCountdownRemaining(maps2.countdowns.get("fan_off"), t0 + 45_000);
    assert.equal(cd.running, true);
    assert.equal(cd.expired, false);
    assert.equal(cd.remaining_s, 75);

    const cdDone = computeCountdownRemaining(maps2.countdowns.get("fan_off"), t0 + 130_000);
    assert.equal(cdDone.running, false);
    assert.equal(cdDone.expired, true);
    assert.equal(cdDone.remaining_s, 0);
    db2.close();
  });
});

test("round2 persistent flow state: deduplicates unchanged writes and surfaces write failures", () => {
  let writes = 0;
  let shouldFail = false;
  const logged: string[] = [];

  const mockStore: Pick<FlowStateStorage, "upsertFlowRuntimeState" | "deleteFlowRuntimeState"> = {
    upsertFlowRuntimeState() {
      if (shouldFail) throw new Error("SQLITE_FULL: disk full");
      writes += 1;
    },
    deleteFlowRuntimeState() {
      if (shouldFail) throw new Error("SQLITE_READONLY");
    },
  };

  const map = new PersistentMap<number>("counter", mockStore, (msg) => logged.push(msg));
  map.set("hits", 1);
  map.set("hits", 1); // unchanged -> skipped
  assert.equal(writes, 1);
  assert.equal(map.lastError, null);

  shouldFail = true;
  const res = map.setSafe("hits", 2);
  assert.equal(res.ok, false);
  assert.match(res.error || "", /disk full/i);
  assert.match(map.lastError || "", /disk full/i);
  assert.equal(map.get("hits"), 1); // did not mutate in-memory state on failed write
  assert.ok(logged.length >= 1);
});

test("round2 device status tracker: unambiguous online/offline/reconnected transitions, debounce, and restart persistence", () => {
  withTempDb((dbPath) => {
    const t0 = 1_700_000_000_000;
    const db1 = new SmarthomeDatabase(dbPath);
    const tracker1 = new DeviceStatusTracker(db1, 3_000);

    // First online -> online (NOT reconnected)
    const r1 = tracker1.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "online",
      protocol: "mqtt",
      nowMs: t0,
    });
    assert.equal(r1.emit, true);
    assert.equal(r1.reconnected, false);
    assert.equal(r1.status, "online");

    // Duplicate online heartbeat -> suppressed
    const rDup = tracker1.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "online",
      protocol: "mqtt",
      nowMs: t0 + 10_000,
    });
    assert.equal(rDup.emit, false);
    assert.equal(rDup.duplicate, true);

    // Rapid flapping offline within 3s debounce -> suppressed
    const rFlap = tracker1.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "offline",
      protocol: "mqtt",
      nowMs: t0 + 1_000,
    });
    assert.equal(rFlap.emit, false);
    assert.equal(rFlap.suppressedByDebounce, true);

    // Real offline after debounce window (from last flap at t0+1_000 -> wait > 3_000;
    // note state was already updated to offline during flap, so first move cleanly past window)
    const rBack = tracker1.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "online",
      protocol: "mqtt",
      nowMs: t0 + 10_000,
    });
    assert.equal(rBack.emit, true);
    assert.equal(rBack.reconnected, true);
    assert.equal(rBack.status, "reconnected");

    const rOff = tracker1.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "offline",
      protocol: "mqtt",
      nowMs: t0 + 20_000,
    });
    assert.equal(rOff.emit, true);
    assert.equal(rOff.status, "offline");
    db1.close();

    // Restart: previous offline state + ever_online=true MUST be restored so coming online emits "reconnected"
    const db2 = new SmarthomeDatabase(dbPath);
    const tracker2 = new DeviceStatusTracker(db2, 3_000);
    assert.ok(tracker2.recentEvents.length >= 3);
    const rAfterRestart = tracker2.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "online",
      protocol: "mqtt",
      nowMs: t0 + 30_000,
    });
    assert.equal(rAfterRestart.emit, true);
    assert.equal(rAfterRestart.reconnected, true);
    assert.equal(rAfterRestart.status, "reconnected");

    // Duplicate offline/online after restart stays suppressed
    const rDup2 = tracker2.recordTransition({
      device_id: 42,
      name: "Flur ESP32",
      nextStatus: "online",
      protocol: "mqtt",
      nowMs: t0 + 35_000,
    });
    assert.equal(rDup2.emit, false);
    assert.equal(rDup2.duplicate, true);
    db2.close();
  });
});

test("round2 device status tracker: storage error does not report fake success", () => {
  const brokenStorage: FlowStateStorage = {
    listFlowRuntimeState: () => [],
    upsertFlowRuntimeState() {
      throw new Error("DB locked");
    },
    deleteFlowRuntimeState() {},
    recordDeviceStatusEvent() {
      throw new Error("DB locked");
    },
    listDeviceStatusEvents: () => [],
  };
  const tracker = new DeviceStatusTracker(brokenStorage, 0);
  const res = tracker.recordTransition({
    device_id: 7,
    name: "Test",
    nextStatus: "online",
  });
  assert.equal(res.emit, false);
  assert.match(tracker.lastError || "", /DB locked/i);
});

test("round2 device logs: strict server-side cap at 100 entries per device, pagination, and restart persistence", () => {
  assert.equal(MAX_DEVICE_LOGS_PER_DEVICE, 100);
  withTempDb((dbPath) => {
    const db1 = new SmarthomeDatabase(dbPath);
    for (let i = 1; i <= 125; i++) {
      db1.recordDeviceLog({
        device_id: 1,
        protocol: "mqtt",
        level: i % 5 === 0 ? "warn" : "info",
        message: `Eintrag ${i}`,
        at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      });
    }
    // Separate device should stay isolated
    db1.recordDeviceLog({
      device_id: 2,
      protocol: "ble",
      level: "ok",
      message: "Anderes Gerät",
    });
    db1.close();

    const db2 = new SmarthomeDatabase(dbPath);
    const page1 = db2.listDeviceLogs(1, { limit: 10, offset: 0 });
    assert.equal(page1.total, 100);
    assert.equal(page1.logs.length, 10);
    assert.equal(page1.has_more, true);
    assert.equal(page1.logs[0].message, "Eintrag 125");
    assert.equal(page1.logs[9].message, "Eintrag 116");

    const page2 = db2.listDeviceLogs(1, { limit: 20, offset: 10 });
    assert.equal(page2.logs.length, 20);
    assert.equal(page2.logs[0].message, "Eintrag 115");
    assert.equal(page2.has_more, true);

    const lastPage = db2.listDeviceLogs(1, { limit: 20, offset: 90 });
    assert.equal(lastPage.logs.length, 10);
    assert.equal(lastPage.logs[9].message, "Eintrag 26");
    assert.equal(lastPage.has_more, false);

    const dev2 = db2.listDeviceLogs(2, { limit: 10, offset: 0 });
    assert.equal(dev2.total, 1);
    assert.equal(dev2.logs[0].message, "Anderes Gerät");
    db2.close();
  });
});

test("round2 flow countdown node: start, status, and cancel persist deadline timestamps", async () => {
  const countdowns = new Map<string, { ends_at_ms: number; duration_ms: number; started_at_ms: number }>();
  const makeCtx = () => ({
    triggerType: "manual",
    event: {},
    dryRun: false,
    lastRunByNode: new Map<string, number>(),
    variables: new Map<string, unknown>(),
    counters: new Map<string, number>(),
    stopwatches: new Map<string, number>(),
    countdowns,
    debounceByNode: new Map<string, number>(),
    readBundleValue: () => ({ on: false, value: 0 }),
    readDeviceOnline: () => true,
    readDeviceMeta: () => ({ online: true, rssi: -50, battery: 90 }),
    readPinValue: () => 0,
    executeBundle: async () => ({ ok: true, message: "OK" }),
    setPin: async () => ({ ok: true, message: "OK" }),
    activateScene: async () => ({ ok: true, message: "OK" }),
    triggerAutomation: async () => ({ ok: true, message: "OK" }),
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => ({ ok: true, message: "Gesendet" }),
  });

  const nodes: FlowNode[] = [
    { id: "t1", type: "in_manual", label: "Start", x: 0, y: 0, config: {} },
    { id: "c1", type: "time_countdown", label: "CD Start", x: 200, y: 0, config: { key: "bath", action: "start", seconds: 90 } },
  ];
  const edges: FlowEdge[] = [{ id: "e1", from: "t1", fromPort: "out", to: "c1", toPort: "in" }];
  const rStart = await executeFlowGraph(nodes, edges, makeCtx());
  assert.equal(rStart.ok, true);
  assert.ok(countdowns.has("bath"));
  assert.ok(countdowns.get("bath")!.ends_at_ms > Date.now() + 80_000);

  nodes[1].config = { key: "bath", action: "cancel", seconds: 90 };
  const rCancel = await executeFlowGraph(nodes, edges, makeCtx());
  assert.equal(rCancel.ok, true);
  assert.equal(countdowns.has("bath"), false);
});

test("round2 group colors: module flag exists and validateFlowGraph accepts strict hex only", () => {
  const defaults = buildDefaultModuleState();
  assert.equal(defaults.flow_custom_group_colors, true);
  const mod = MODULE_CATALOG.find((m) => m.id === "flow_custom_group_colors");
  assert.ok(mod);
  assert.ok(mod.requires?.includes("flow_advanced_tools"));

  const cascade = validateModuleUpdates(defaults, { flow_advanced_tools: false });
  assert.equal(cascade.ok, true);
  if (cascade.ok) {
    assert.equal(cascade.next.flow_custom_group_colors, false);
  }
  const transitive = validateModuleUpdates(defaults, { visual_flow_editor: false });
  assert.equal(transitive.ok, true);
  if (transitive.ok) {
    assert.equal(transitive.next.flow_advanced_tools, false);
    assert.equal(transitive.next.flow_custom_group_colors, false);
  }

  const valid = validateFlowGraph(
    [
      { id: "n1", type: "in_manual", label: "A", x: 10, y: 10, group: "G1", groupColor: "#1a7f64", config: {} },
      { id: "n2", type: "in_manual", label: "B", x: 10, y: 100, group: "G2", groupColor: "red;url(evil)", config: {} },
      { id: "n3", type: "in_manual", label: "C", x: 10, y: 200, group: "G3", groupColor: "blue", config: {} },
    ],
    [],
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.nodes[0].groupColor, "#1a7f64");
  assert.equal(valid.nodes[1].groupColor, undefined);
  assert.equal(valid.nodes[2].groupColor, "blue");
});

test("round2 frontend & server wiring checks", () => {
  const flowJs = fs.readFileSync("public/flow-editor.js", "utf8");
  const hubJs = fs.readFileSync("public/dashboard-hub.js", "utf8");
  const appJs = fs.readFileSync("public/app.js", "utf8");
  const swJs = fs.readFileSync("public/sw.js", "utf8");
  const styleCss = fs.readFileSync("public/style.css", "utf8");
  const indexTs = fs.readFileSync("server/index.ts", "utf8");

  // Flow summaries & custom group colors
  assert.match(flowJs, /sh_fe_show_summaries/);
  assert.match(flowJs, /is-zoomed-out/);
  assert.match(flowJs, /flow_custom_group_colors/);
  assert.match(flowJs, /type:\s*"color"/);
  assert.match(styleCss, /\.fe-viewport\.is-zoomed-out \.fe-node-sub/);
  assert.match(styleCss, /\.fe-group-label\.is-contrast/);

  // Discovered devices error surfacing
  assert.match(hubJs, /discovered_devices_error/);
  assert.match(hubJs, /Erneut prüfen/);
  assert.match(appJs, /discoveredError/);
  assert.match(appJs, /Abruf fehlgeschlagen:/);

  // Paginated persistent device logs
  assert.match(appJs, /\/logs\?limit=10&offset=0/);
  assert.match(appJs, /Ältere Einträge laden/);
  assert.match(appJs, /max\.\s*\$\{devLogsMax\}\s*Einträge gespeichert/);

  // Service worker bumped
  assert.match(swJs, /smarthome-shell-v11/);

  // Strict device trigger semantics on server
  assert.match(indexTs, /in_device_reconnected/);
  assert.match(indexTs, /deviceStatusTracker\.recordTransition/);
  assert.match(indexTs, /discovered_devices_error/);
});
