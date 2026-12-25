import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SmarthomeDatabase } from "../server/db.js";
import {
  executeFlowGraph,
  FLOW_NODE_CATALOG,
  summarizeFlowNode,
  validateFlowGraph,
  type FlowEdge,
  type FlowExecutionContext,
  type FlowNode,
} from "../server/flows.js";
import { loadPersistentFlowMaps } from "../server/flow-state.js";
import {
  buildDefaultModuleState,
  MODULE_CATALOG,
  MODULE_CATEGORIES,
  resolveModuleState,
  validateModuleUpdates,
} from "../server/modules.js";

async function startServerWithDir(dataDir: string) {
  const port = 37000 + Math.floor(Math.random() * 8000);
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      SMARTHOME_DATA_DIR: dataDir,
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  proc.stdout?.on("data", (d) => (logs += String(d)));
  proc.stderr?.on("data", (d) => (logs += String(d)));
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/auth/config`);
      if (r.ok) return { proc, baseUrl, getLogs: () => logs };
    } catch {
      // wait
    }
    await new Promise((res) => setTimeout(res, 150));
  }
  proc.kill("SIGTERM");
  throw new Error(`Server did not start on ${baseUrl}: ${logs}`);
}

class ApiClient {
  private cookie = "";
  private csrf = "";
  constructor(private baseUrl: string) {}
  async req(method: string, urlPath: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && method !== "GET" && method !== "HEAD") headers["x-csrf-token"] = this.csrf;
    if (body !== undefined) headers["content-type"] = "application/json";
    const resp = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = resp.headers.get("set-cookie");
    if (setCookie) {
      const kv = setCookie.split(";")[0];
      if (kv) this.cookie = kv;
    }
    const text = await resp.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json
    }
    if (json?.csrf_token) this.csrf = json.csrf_token;
    return { status: resp.status, ok: resp.ok, json, text, headers: resp.headers };
  }
}

test("modules catalog: defaults, energy disabled, dependencies auto-enable and cascade disable", () => {
  assert.ok(MODULE_CATEGORIES.length >= 5);
  assert.ok(MODULE_CATALOG.length >= 25);

  const defaults = buildDefaultModuleState();
  assert.equal(defaults.energy_management, false, "energy_management must default to false");
  assert.equal(defaults.custom_dashboard, true);
  assert.equal(defaults.visual_flow_editor, true);

  // Disabling parent `mcu_management` cascades to `bundle_management`
  const cascade = validateModuleUpdates(defaults, { mcu_management: false });
  assert.equal(cascade.ok, true);
  if (cascade.ok) {
    assert.equal(cascade.next.mcu_management, false);
    assert.equal(cascade.next.bundle_management, false);
    assert.ok(cascade.autoDisabled.includes("bundle_management"));

    // Enabling dependent `bundle_management` auto-enables parent `mcu_management`
    const autoUp = validateModuleUpdates(cascade.next, { bundle_management: true });
    assert.equal(autoUp.ok, true);
    if (autoUp.ok) {
      assert.equal(autoUp.next.bundle_management, true);
      assert.equal(autoUp.next.mcu_management, true);
      assert.ok(autoUp.autoEnabled.includes("mcu_management"));
    }
  }

  const bad = validateModuleUpdates(defaults, { nonexistent_module: true });
  assert.equal(bad.ok, false);

  const resolved = resolveModuleState({ energy_management: false });
  assert.equal(resolved.energy_management, false);
});

test("flows engine: validation rejects cycles/unknown types and executes logic DAG in dry-run", async () => {
  assert.ok(FLOW_NODE_CATALOG.length >= 20);

  const badNodes = [
    { id: "n1", type: "unknown_block", x: 0, y: 0, config: {} },
    { id: "n2", type: "logic_and", x: 200, y: 0, config: {} },
    { id: "n3", type: "logic_not", x: 400, y: 0, config: {} },
  ];
  const badEdges = [
    { id: "e1", from: "n2", to: "n2" }, // self-loop
    { id: "e2", from: "n2", to: "n3" },
    { id: "e3", from: "n3", to: "n2" }, // cycle
  ];
  const invalid = validateFlowGraph(badNodes, badEdges, {
    validDeviceIds: new Set(),
    validBundleIds: new Set(),
    validSceneIds: new Set(),
    validAutomationIds: new Set(),
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.issues.some((i) => i.message.includes("Unbekannter Blocktyp")));
  assert.ok(invalid.issues.some((i) => i.message.includes("mit sich selbst")));
  assert.ok(invalid.issues.some((i) => i.message.includes("Schleife")));

  const nodes: FlowNode[] = [
    { id: "in1", type: "in_pin", label: "Pin 4", x: 0, y: 0, config: { device_id: 1, pin: 4, mode: "high" } },
    { id: "in2", type: "in_manual", label: "Manuell", x: 0, y: 120, config: {} },
    { id: "xor1", type: "logic_xor", label: "XOR", x: 240, y: 60, config: {} },
    { id: "not1", type: "logic_not", label: "NOT", x: 480, y: 60, config: {} },
    { id: "out1", type: "out_device_on", label: "Licht Ein", x: 720, y: 60, config: { bundle_id: 10 } },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "in1", to: "xor1" },
    { id: "e2", from: "in2", to: "xor1" },
    { id: "e3", from: "xor1", to: "not1" },
    { id: "e4", from: "not1", to: "out1" },
  ];
  const valid = validateFlowGraph(nodes, edges, {
    validDeviceIds: new Set([1]),
    validBundleIds: new Set([10]),
    validSceneIds: new Set(),
    validAutomationIds: new Set(),
  });
  assert.equal(valid.ok, true);

  let executed = 0;
  const res = await executeFlowGraph(nodes, edges, {
    triggerType: "manual",
    event: { device_id: 1, pin: 4, value: 1 },
    dryRun: true,
    lastRunByNode: new Map(),
    readBundleValue: () => ({ on: false }),
    readDeviceOnline: () => true,
    readPinValue: () => 1,
    executeBundle: async () => {
      executed++;
      return { ok: true, message: "OK" };
    },
    setPin: async () => ({ ok: true, message: "OK" }),
    activateScene: async () => ({ ok: true, message: "OK" }),
    triggerAutomation: async () => ({ ok: true, message: "OK" }),
    publishMqtt: async () => ({ ok: true }),
  });
  // in1=true, in2=true -> xor=false -> not=true -> out1 evaluated in dry-run (not executed physically)
  assert.equal(res.ok, true);
  assert.equal(executed, 0, "dryRun must not execute physical bundle command");
  const outTrace = res.trace.find((t) => t.node_id === "out1");
  assert.ok(outTrace, "output node trace must exist");
  assert.equal(outTrace?.ok, true);
  assert.match(outTrace?.message || "", /Simulation/i);
});

test("sqlite persistence: module_settings, dashboard_layouts, flow_graphs, mcu_bundles, pin_events", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-newtables-"));
  const dbPath = path.join(dir, "smarthome.sqlite");
  try {
    let db = new SmarthomeDatabase(dbPath);
    db.setModuleSettings({ energy_management: true, custom_dashboard: true });
    const layout = db.createDashboardLayout({
      user_id: 1,
      name: "Test-Layout",
      is_default: true,
      widgets_json: JSON.stringify([{ id: "w1", type: "clock_greeting", x: 0, y: 0, w: 6, h: 2, visible: true, config: {} }]),
    });
    const flow = db.createFlowGraph({
      name: "Licht-Flow",
      kind: "automation",
      description: "Test",
      enabled: 1,
      nodes_json: "[]",
      edges_json: "[]",
    });
    db.recordPinEvent({
      device_id: 99,
      pin: 12,
      prev_value: "0",
      new_value: "1",
      edge: "rising",
    });
    db.close();

    // Reopen and verify persistence
    db = new SmarthomeDatabase(dbPath);
    assert.equal(db.getModuleSettingsMap().energy_management, true);
    assert.equal(db.listDashboardLayouts(1).find((l) => l.id === layout.id)?.name, "Test-Layout");
    assert.equal(db.getFlowGraph(flow.id)?.name, "Licht-Flow");
    assert.equal(db.listPinEvents({ device_id: 99 }).length, 1);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("http e2e: modules, dashboard, local-info, pin triggers, mcu bundles ownership, flows API", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-e2e-hub-"));
  let srv = await startServerWithDir(dir);
  try {
    const api = new ApiClient(srv.baseUrl);
    // Setup admin
    const setup = await api.req("POST", "/api/setup", { name: "admin", password: "StrongPassword123!" });
    assert.equal(setup.status, 201);

    // 1. /api/me includes modules with energy_management === false
    const me = await api.req("GET", "/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.json.modules.energy_management, false);
    assert.equal(me.json.modules.custom_dashboard, true);

    // 2. Local network info (no public domain needed)
    const localInfo = await api.req("GET", "/api/network/local-info");
    assert.equal(localInfo.status, 200);
    assert.ok(Array.isArray(localInfo.json.suggested_urls));
    assert.equal(localInfo.json.cloud_required, false);
    assert.equal(localInfo.json.local_only, true);

    // 3. Create scene, disable advanced_scenes module, confirm scene is NOT deleted
    const devA = await api.req("POST", "/api/devices/microcontroller", {
      name: "ESP32-Flur",
      group_id: 1,
      board_id: "esp32s3-devkitc-1",
      connection_type: "websocket",
      address: "ws://192.168.178.40",
    });
    assert.equal(devA.status, 201);
    const devIdA = (devA.json.device?.id ?? devA.json.id) as number;

    const devB = await api.req("POST", "/api/devices/microcontroller", {
      name: "ESP32-Küche",
      group_id: 1,
      board_id: "esp32s3-devkitc-1",
      connection_type: "websocket",
      address: "ws://192.168.178.41",
    });
    assert.equal(devB.status, 201);
    const devIdB = (devB.json.device?.id ?? devB.json.id) as number;

    const scene = await api.req("POST", "/api/scenes", {
      name: "Abendtest",
      description: "Bleibt erhalten",
      actions: [],
    });
    assert.equal(scene.status, 201);

    const sceneId = scene.json.scene.id as number;
    const modUpdate = await api.req("PUT", "/api/admin/modules", { modules: { advanced_scenes: false } });
    assert.equal(modUpdate.status, 200);
    assert.equal(modUpdate.json.state.advanced_scenes, false);

    const scenesAfter = await api.req("GET", "/api/scenes");
    assert.equal(scenesAfter.status, 200);
    const sceneList = Array.isArray(scenesAfter.json) ? scenesAfter.json : scenesAfter.json.scenes || [];
    assert.ok(sceneList.some((s: any) => s.id === sceneId), "disabling module must not delete data");

    // 4. Dashboard layouts CRUD & summary
    const createdLayout = await api.req("POST", "/api/dashboard/layouts", {
      name: "Wohnzimmer-Ansicht",
      is_default: true,
      widgets: [{ id: "w_clock", type: "clock_greeting", x: 0, y: 0, w: 6, h: 2, visible: true, config: {} }],
    });
    assert.equal(createdLayout.status, 201);
    const layoutId = createdLayout.json.layout.id as number;

    const sum = await api.req("GET", "/api/dashboard/summary");
    assert.equal(sum.status, 200);
    assert.ok(sum.json.devices.total >= 2);
    assert.ok(Array.isArray(sum.json.microcontrollers));
    assert.ok(Array.isArray(sum.json.thermostats));

    // 5. Eligible pins & pin state edge detection + deduplication + pin_trigger automation
    const pinsRes = await api.req("GET", `/api/devices/${devIdA}/eligible-pins`);
    assert.equal(pinsRes.status, 200);
    assert.ok(Array.isArray(pinsRes.json.pins));
    assert.ok(pinsRes.json.pins.length > 0);
    assert.ok(pinsRes.json.pins.some((p: any) => p.pin === 4));
    assert.ok(!pinsRes.json.pins.some((p: any) => /flash/i.test(String(p.label || ""))));

    const autoPin = await api.req("POST", "/api/automations", {
      name: "Pin-Test",
      enabled: true,
      cooldown_s: 0,
      trigger: { type: "pin_trigger", device_id: devIdA, pin: 4, mode: "rising" },
      conditions: [],
      actions: [{ type: "notify", title: "Pin 4 HIGH", message: "Flanke erkannt" }],
    });
    assert.equal(autoPin.status, 201);

    // First low -> high transition triggers rising edge
    const pLow = await api.req("POST", `/api/admin/devices/${devIdA}/pin-state`, { pin: 4, value: 0 });
    assert.equal(pLow.status, 200);
    const pHigh = await api.req("POST", `/api/admin/devices/${devIdA}/pin-state`, { pin: 4, value: 1 });
    assert.equal(pHigh.status, 200);
    assert.equal(pHigh.json.changed, true);
    assert.equal(pHigh.json.edge, "rising");

    // Same value again must deduplicate (changed: false)
    const pDup = await api.req("POST", `/api/admin/devices/${devIdA}/pin-state`, { pin: 4, value: 1 });
    assert.equal(pDup.status, 200);
    assert.equal(pDup.json.changed, false);

    // 6. MCU Bundles CRUD + strict device ownership
    const createdBundle = await api.req("POST", `/api/admin/devices/${devIdA}/bundles`, {
      format: "ino",
      version: "1.2.3",
      name: "Flur Firmware",
    });
    assert.equal(createdBundle.status, 201);
    const bid = createdBundle.json.bundle.id as number;

    const dlOk = await api.req("GET", `/api/admin/devices/${devIdA}/bundles/${bid}/download`);
    assert.equal(dlOk.status, 200);
    assert.ok(dlOk.text.length > 50);

    // Strict ownership: wrong device_id must return 404
    const dlWrong = await api.req("GET", `/api/admin/devices/${devIdB}/bundles/${bid}/download`);
    assert.equal(dlWrong.status, 404);

    // 7. Flows API CRUD, cycle rejection, dry-run
    const badFlow = await api.req("POST", "/api/flows", {
      name: "Zyklus",
      kind: "automation",
      nodes: [
        { id: "a", type: "logic_and", x: 0, y: 0, config: {} },
        { id: "b", type: "logic_or", x: 200, y: 0, config: {} },
      ],
      edges: [
        { id: "e1", from: "a", to: "b" },
        { id: "e2", from: "b", to: "a" },
      ],
    });
    assert.equal(badFlow.status, 201);
    assert.equal(badFlow.json.validation.ok, false);
    assert.ok(badFlow.json.validation.issues.some((i: any) => /Schleife|Zyklus/i.test(String(i.message))));

    const goodFlow = await api.req("POST", "/api/flows", {
      name: "Test-Flow",
      kind: "scene",
      nodes: [
        { id: "m1", type: "in_manual", x: 0, y: 0, config: {} },
        { id: "n1", type: "logic_not", x: 220, y: 0, config: {} },
      ],
      edges: [{ id: "e1", from: "m1", to: "n1" }],
    });
    assert.equal(goodFlow.status, 201);
    const flowId = goodFlow.json.flow.id as number;

    const runRes = await api.req("POST", `/api/flows/${flowId}/run`, { dry_run: true });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.json.dry_run, true);
    assert.equal(runRes.json.ok, true);

    // Restart server and verify persistence
    srv.proc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    srv = await startServerWithDir(dir);
    const api2 = new ApiClient(srv.baseUrl);
    await api2.req("POST", "/api/login", { name: "admin", password: "StrongPassword123!" });

    const layoutsAfter = await api2.req("GET", "/api/dashboard/layouts");
    assert.ok(layoutsAfter.json.layouts.some((l: any) => l.id === layoutId && l.name === "Wohnzimmer-Ansicht"));
    const flowsAfter = await api2.req("GET", "/api/flows");
    assert.ok(flowsAfter.json.flows.some((f: any) => f.id === flowId && f.name === "Test-Flow"));
    const modsAfter = await api2.req("GET", "/api/modules");
    assert.equal(modsAfter.json.state.advanced_scenes, false);
    const bundlesAfter = await api2.req("GET", `/api/admin/devices/${devIdA}/bundles`);
    assert.ok(bundlesAfter.json.bundles.some((b: any) => b.id === bid && b.version === "1.2.3"));
  } finally {
    srv.proc.kill("SIGTERM");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("static frontend checks: macropad tab removed, energy hidden by default, new assets wired", () => {
  const indexHtml = fs.readFileSync("public/index.html", "utf8");
  const swJs = fs.readFileSync("public/sw.js", "utf8");
  const appJs = fs.readFileSync("public/app.js", "utf8");
  const viewsExtra = fs.readFileSync("public/views-extra.js", "utf8");

  assert.match(indexHtml, /\/dashboard-hub\.js/);
  assert.match(indexHtml, /\/modules-settings\.js/);
  assert.match(indexHtml, /\/flow-editor\.js/);

  assert.match(swJs, /smarthome-shell-v11/);
  assert.match(swJs, /\/dashboard-hub\.js/);
  assert.match(swJs, /\/modules-settings\.js/);
  assert.match(swJs, /\/flow-editor\.js/);

  assert.doesNotMatch(appJs, /nav_macropad/);
  assert.doesNotMatch(appJs, /#\/macropad/);
  assert.doesNotMatch(appJs, /loadMacropadPluginView/);
  assert.doesNotMatch(appJs, /macropadPluginToggle/);
  assert.match(appJs, /energy_management === true/);

  assert.match(viewsExtra, /pin_trigger/);
  assert.match(viewsExtra, /eligible-pins/);
});

function makeDryRunCtx(overrides: Partial<FlowExecutionContext> = {}): FlowExecutionContext {
  return {
    triggerType: "manual",
    event: { device_id: 1, pin: 4, value: 1 },
    dryRun: true,
    lastRunByNode: new Map(),
    readBundleValue: () => ({ on: false }),
    readDeviceOnline: () => true,
    readPinValue: () => 1,
    executeBundle: async () => ({ ok: true, message: "OK" }),
    setPin: async () => ({ ok: true, message: "OK" }),
    activateScene: async () => ({ ok: true, message: "OK" }),
    triggerAutomation: async () => ({ ok: true, message: "OK" }),
    publishMqtt: async () => ({ ok: true }),
    ...overrides,
  };
}

test("flows negation: NAND, NOR, XNOR truth tables and no per-block negation metadata", async () => {
  for (const gateType of ["logic_nand", "logic_nor", "logic_xnor"] as const) {
    assert.ok(
      FLOW_NODE_CATALOG.some((d) => d.type === gateType),
      `${gateType} must be in FLOW_NODE_CATALOG`,
    );
  }
  assert.ok(
    FLOW_NODE_CATALOG.every((d) => !(d as any).negatable),
    "no block should be marked negatable (only wires are negated)",
  );

  const combos: Array<[boolean, boolean]> = [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ];
  for (const [a, b] of combos) {
    const nodes: FlowNode[] = [
      { id: "a", type: "in_device_online", label: "A", x: 0, y: 0, config: { device_id: 1 } },
      { id: "b", type: "in_device_online", label: "B", x: 0, y: 120, config: { device_id: 2 } },
      { id: "nand", type: "logic_nand", x: 240, y: 0, config: {} },
      { id: "nor", type: "logic_nor", x: 240, y: 120, config: {} },
      { id: "xnor", type: "logic_xnor", x: 240, y: 240, config: {} },
    ];
    const edges: FlowEdge[] = [
      { id: "e1", from: "a", to: "nand" },
      { id: "e2", from: "b", to: "nand" },
      { id: "e3", from: "a", to: "nor" },
      { id: "e4", from: "b", to: "nor" },
      { id: "e5", from: "a", to: "xnor" },
      { id: "e6", from: "b", to: "xnor" },
    ];
    const res = await executeFlowGraph(
      nodes,
      edges,
      makeDryRunCtx({ readDeviceOnline: (id) => (id === 1 ? a : b) }),
    );
    assert.equal(res.ok, true);
    const getActive = (id: string) => res.trace.find((t) => t.node_id === id)?.active;
    assert.equal(getActive("nand"), !(a && b), `NAND(${a},${b})`);
    assert.equal(getActive("nor"), !(a || b), `NOR(${a},${b})`);
    assert.equal(getActive("xnor"), a === b, `XNOR(${a},${b})`);
  }
});

test("flows negation: edge.negated validation, signal inversion, and block config.negated ignored", async () => {
  const nodes: FlowNode[] = [
    { id: "in1", type: "in_device_online", x: 0, y: 0, config: { device_id: 1, negated: true } },
    { id: "if1", type: "logic_if_else", x: 220, y: 0, config: { op: "eq", value: true } },
    { id: "outTrueNeg", type: "out_device_on", x: 480, y: -60, config: { bundle_id: 1 } },
    { id: "outFalseNeg", type: "out_device_on", x: 480, y: 60, config: { bundle_id: 2 } },
    { id: "outPlain", type: "out_device_on", x: 480, y: 180, config: { bundle_id: 3 } },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "in1", to: "if1" },
    { id: "e2", from: "if1", fromPort: "true", to: "outTrueNeg", negated: true },
    { id: "e3", from: "if1", fromPort: "false", to: "outFalseNeg", negated: true },
    { id: "e4", from: "in1", to: "outPlain", negated: true },
  ];

  // Block summary must not have NICHT prefix even if legacy config.negated is present
  assert.doesNotMatch(summarizeFlowNode(nodes[0]), /^NICHT:/);

  const valid = validateFlowGraph(nodes, edges, {
    validDeviceIds: new Set([1]),
    validBundleIds: new Set([1, 2, 3]),
    validSceneIds: new Set(),
    validAutomationIds: new Set(),
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.edges.find((e) => e.id === "e2")?.negated, true);
  assert.equal(valid.edges.find((e) => e.id === "e4")?.negated, true);

  // in1 ignores config.negated and stays true -> if1 cond is true -> true-branch active, false-branch inactive
  // Negating true-branch yields false; negating false-branch yields true; negating in1 yields false
  const res = await executeFlowGraph(
    nodes,
    edges,
    makeDryRunCtx({ readDeviceOnline: () => true }),
  );
  assert.equal(res.ok, true);
  assert.equal(res.trace.find((t) => t.node_id === "in1")?.active, true, "block config.negated must be ignored");
  assert.equal(res.trace.find((t) => t.node_id === "outTrueNeg")?.active, false);
  assert.equal(res.trace.find((t) => t.node_id === "outFalseNeg")?.active, true);
  assert.equal(res.trace.find((t) => t.node_id === "outPlain")?.active, false);
});

test("flows Beckhoff triggers: R_TRIG, F_TRIG, negated wire combo, flow isolation, and SQLite persistence", async () => {
  assert.ok(FLOW_NODE_CATALOG.some((d) => d.type === "logic_r_trig"));
  assert.ok(FLOW_NODE_CATALOG.some((d) => d.type === "logic_f_trig"));
  assert.match(summarizeFlowNode({ id: "r1", type: "logic_r_trig", label: "R_TRIG", x: 0, y: 0, config: {} }), /0→1/);
  assert.match(summarizeFlowNode({ id: "f1", type: "logic_f_trig", label: "F_TRIG", x: 0, y: 0, config: {} }), /1→0/);

  const edgeMem = new Map<string, boolean>();
  const nodes: FlowNode[] = [
    { id: "clk", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
    { id: "rtrig", type: "logic_r_trig", x: 220, y: 0, config: {} },
    { id: "ftrig", type: "logic_f_trig", x: 220, y: 120, config: {} },
    { id: "rtrigNeg", type: "logic_r_trig", x: 220, y: 240, config: {} },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "clk", to: "rtrig" },
    { id: "e2", from: "clk", to: "ftrig" },
    { id: "e3", from: "clk", to: "rtrigNeg", negated: true },
  ];

  // Sequence: 0, 0, 1, 1, 0, 0, 1, 0
  const seq = [false, false, true, true, false, false, true, false];
  const rOut: boolean[] = [];
  const fOut: boolean[] = [];
  const rNegOut: boolean[] = [];
  for (const clkVal of seq) {
    const res = await executeFlowGraph(
      nodes,
      edges,
      makeDryRunCtx({
        edgeStateByNode: edgeMem,
        stateKeyPrefix: "flowA:",
        readDeviceOnline: () => clkVal,
      }),
    );
    rOut.push(Boolean(res.trace.find((t) => t.node_id === "rtrig")?.active));
    fOut.push(Boolean(res.trace.find((t) => t.node_id === "ftrig")?.active));
    rNegOut.push(Boolean(res.trace.find((t) => t.node_id === "rtrigNeg")?.active));
  }

  // R_TRIG fires on 0->1 transitions (indices 2 and 6)
  assert.deepEqual(rOut, [false, false, true, false, false, false, true, false]);
  // F_TRIG fires on 1->0 transitions (indices 4 and 7)
  assert.deepEqual(fOut, [false, false, false, false, true, false, false, true]);
  // R_TRIG with negated wire: inverted input is [1, 1, 0, 0, 1, 1, 0, 1] -> rises at 0 (from default M=0), 4, 7
  assert.deepEqual(rNegOut, [true, false, false, false, true, false, false, true]);

  // Different flow with same node ID must be isolated by stateKeyPrefix
  const flowBRes = await executeFlowGraph(
    nodes.slice(0, 2),
    edges.slice(0, 1),
    makeDryRunCtx({
      edgeStateByNode: edgeMem,
      stateKeyPrefix: "flowB:",
      readDeviceOnline: () => true,
    }),
  );
  assert.equal(flowBRes.trace.find((t) => t.node_id === "rtrig")?.active, true, "flowB must start with fresh M=0");

  // SQLite persistence check for edge_trig kind
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-edgetrig-"));
  const dbPath = path.join(dir, "smarthome.sqlite");
  try {
    let db = new SmarthomeDatabase(dbPath);
    const maps1 = loadPersistentFlowMaps(db);
    maps1.edgeStates.set("42:r1", true);
    db.close();

    db = new SmarthomeDatabase(dbPath);
    const maps2 = loadPersistentFlowMaps(db);
    assert.equal(maps2.edgeStates.get("42:r1"), true);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("flows negation & triggers: frontend editor and stylesheet wiring", () => {
  const editorJs = fs.readFileSync("public/flow-editor.js", "utf8");
  const styleCss = fs.readFileSync("public/style.css", "utf8");

  assert.match(editorJs, /const NODE_W = 196;/);
  assert.match(editorJs, /getPortCoords/);
  assert.match(editorJs, /fe-wire-overlay/);
  assert.match(editorJs, /fe-wire-hit/);
  assert.match(editorJs, /fe-wire-chip/);
  assert.match(editorJs, /fe-wire-neg-bubble/);
  assert.match(editorJs, /Verbindung negieren \(NICHT\)/);
  assert.match(editorJs, /toggleEdgeNegation/);
  assert.match(editorJs, /contextmenu/);
  assert.match(editorJs, /logic_r_trig/);
  assert.match(editorJs, /logic_f_trig/);

  // Block negation UI must be removed
  assert.doesNotMatch(editorJs, /Ergebnis negieren \(NICHT\)/);
  assert.doesNotMatch(editorJs, /Bedingung negieren/);
  assert.doesNotMatch(editorJs, /fe-mini-badge is-negated/);

  assert.match(styleCss, /\.fe-wire-overlay/);
  assert.match(styleCss, /\.fe-wire-hit/);
  assert.match(styleCss, /\.fe-wire\.is-negated/);
  assert.match(styleCss, /\.fe-wire-neg-bubble/);
  assert.match(styleCss, /\.fe-wire-chip/);
  assert.match(styleCss, /\.fe-wire-label\.is-negated/);
  assert.doesNotMatch(styleCss, /\.fe-mini-badge\.is-negated/);
});

test("flows Beckhoff standard blocks: SR, RS, CTU, CTD, CTUD, TON, TOF, TP and SQLite persistence", async () => {
  for (const t of [
    "logic_sr",
    "logic_rs",
    "logic_ctu",
    "logic_ctd",
    "logic_ctud",
    "time_ton",
    "time_tof",
    "time_tp",
  ]) {
    assert.ok(FLOW_NODE_CATALOG.some((d) => d.type === t), `${t} must exist in catalog`);
  }

  // SR (set-dominant) vs RS (reset-dominant)
  const bistables = new Map<string, boolean>();
  const runBistable = async (type: "logic_sr" | "logic_rs", p1: boolean, p2: boolean) => {
    const names = type === "logic_sr" ? ["set1", "reset"] : ["set", "reset1"];
    const res = await executeFlowGraph(
      [
        { id: "a", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
        { id: "b", type: "in_device_online", x: 0, y: 100, config: { device_id: 2 } },
        { id: "ff", type, x: 220, y: 50, config: {} },
      ],
      [
        { id: "e1", from: "a", to: "ff", toPort: names[0] },
        { id: "e2", from: "b", to: "ff", toPort: names[1] },
      ],
      makeDryRunCtx({
        iecBistables: bistables,
        stateKeyPrefix: `${type}:`,
        readDeviceOnline: (id) => (id === 1 ? p1 : p2),
      }),
    );
    return Boolean(res.trace.find((t) => t.node_id === "ff")?.active);
  };
  assert.equal(await runBistable("logic_sr", true, false), true);
  assert.equal(await runBistable("logic_sr", false, false), true, "SR holds Q1");
  assert.equal(await runBistable("logic_sr", true, true), true, "SR is set-dominant");
  assert.equal(await runBistable("logic_sr", false, true), false);

  assert.equal(await runBistable("logic_rs", true, false), true);
  assert.equal(await runBistable("logic_rs", false, false), true, "RS holds Q1");
  assert.equal(await runBistable("logic_rs", true, true), false, "RS is reset-dominant");

  // CTU & CTD & CTUD
  const iecCounters = new Map<string, { cv: number; prev_cu: boolean; prev_cd: boolean }>();
  const runCtu = async (cu: boolean, rst: boolean) => {
    const res = await executeFlowGraph(
      [
        { id: "cu", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
        { id: "rst", type: "in_device_online", x: 0, y: 100, config: { device_id: 2 } },
        { id: "c", type: "logic_ctu", x: 220, y: 50, config: { pv: 2 } },
      ],
      [
        { id: "e1", from: "cu", to: "c", toPort: "cu" },
        { id: "e2", from: "rst", to: "c", toPort: "reset" },
      ],
      makeDryRunCtx({ iecCounters, readDeviceOnline: (id) => (id === 1 ? cu : rst) }),
    );
    return res.trace.find((t) => t.node_id === "c")!;
  };
  assert.equal((await runCtu(true, false)).value, 1);
  assert.equal((await runCtu(true, false)).value, 1, "CTU counts rising edges only");
  assert.equal((await runCtu(false, false)).value, 1);
  const ctuHit = await runCtu(true, false);
  assert.equal(ctuHit.value, 2);
  assert.equal(ctuHit.active, true, "CTU Q=true when CV >= PV");
  assert.equal((await runCtu(false, true)).value, 0, "CTU resets on RESET");

  const runCtud = async (cu: boolean, cd: boolean, rst: boolean, load: boolean) => {
    const res = await executeFlowGraph(
      [
        { id: "cu", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
        { id: "cd", type: "in_device_online", x: 0, y: 60, config: { device_id: 2 } },
        { id: "rst", type: "in_device_online", x: 0, y: 120, config: { device_id: 3 } },
        { id: "ld", type: "in_device_online", x: 0, y: 180, config: { device_id: 4 } },
        { id: "ud", type: "logic_ctud", x: 220, y: 80, config: { pv: 3 } },
        { id: "oQu", type: "out_device_on", x: 440, y: 40, config: { bundle_id: 1 } },
        { id: "oQd", type: "out_device_on", x: 440, y: 120, config: { bundle_id: 2 } },
      ],
      [
        { id: "e1", from: "cu", to: "ud", toPort: "cu" },
        { id: "e2", from: "cd", to: "ud", toPort: "cd" },
        { id: "e3", from: "rst", to: "ud", toPort: "reset" },
        { id: "e4", from: "ld", to: "ud", toPort: "load" },
        { id: "e5", from: "ud", fromPort: "qu", to: "oQu" },
        { id: "e6", from: "ud", fromPort: "qd", to: "oQd" },
      ],
      makeDryRunCtx({
        iecCounters,
        stateKeyPrefix: "ud:",
        readDeviceOnline: (id) => (id === 1 ? cu : id === 2 ? cd : id === 3 ? rst : load),
      }),
    );
    return {
      cv: res.trace.find((t) => t.node_id === "ud")?.value,
      qu: res.trace.find((t) => t.node_id === "oQu")?.active,
      qd: res.trace.find((t) => t.node_id === "oQd")?.active,
    };
  };
  assert.deepEqual(await runCtud(false, false, false, true), { cv: 3, qu: true, qd: false });
  assert.deepEqual(await runCtud(false, true, false, false), { cv: 2, qu: false, qd: false });
  assert.deepEqual(await runCtud(false, false, true, false), { cv: 0, qu: false, qd: true });

  // CTD
  const runCtd = async (cd: boolean, load: boolean) => {
    const res = await executeFlowGraph(
      [
        { id: "cd", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
        { id: "ld", type: "in_device_online", x: 0, y: 60, config: { device_id: 2 } },
        { id: "d", type: "logic_ctd", x: 220, y: 30, config: { pv: 1 } },
      ],
      [
        { id: "e1", from: "cd", to: "d", toPort: "cd" },
        { id: "e2", from: "ld", to: "d", toPort: "load" },
      ],
      makeDryRunCtx({ iecCounters, stateKeyPrefix: "ctd:", readDeviceOnline: (id) => (id === 1 ? cd : load) }),
    );
    return res.trace.find((t) => t.node_id === "d")!;
  };
  assert.equal((await runCtd(false, true)).value, 1);
  const ctdZero = await runCtd(true, false);
  assert.equal(ctdZero.value, 0);
  assert.equal(ctdZero.active, true, "CTD Q=true when CV <= 0");

  // TON, TOF, TP
  const iecTimers = new Map<string, { started_at_ms: number | null; prev_in: boolean; q: boolean; et_ms: number; active_pulse?: boolean }>();
  const runTimer = async (type: "time_ton" | "time_tof" | "time_tp", inVal: boolean, nowMs: number) => {
    const res = await executeFlowGraph(
      [
        { id: "in", type: "in_device_online", x: 0, y: 0, config: { device_id: 1 } },
        { id: "tm", type, x: 220, y: 0, config: { pt_ms: 1000 } },
      ],
      [{ id: "e1", from: "in", to: "tm" }],
      makeDryRunCtx({ iecTimers, stateKeyPrefix: `${type}:`, now: new Date(nowMs), readDeviceOnline: () => inVal }),
    );
    return { q: res.trace.find((t) => t.node_id === "tm")?.active, pending: res.pending_timers || [] };
  };

  // TON: off -> on (still false, pending scheduled) -> +1000ms (true!) -> off (false)
  assert.equal((await runTimer("time_ton", true, 1000)).q, false);
  assert.equal((await runTimer("time_ton", true, 1500)).pending.length, 1);
  assert.equal((await runTimer("time_ton", true, 2000)).q, true);
  assert.equal((await runTimer("time_ton", false, 2100)).q, false);

  // TOF: on (true) -> off (still true, pending!) -> +1000ms (false!)
  assert.equal((await runTimer("time_tof", true, 1000)).q, true);
  const tofStart = await runTimer("time_tof", false, 2000);
  assert.equal(tofStart.q, true);
  assert.equal(tofStart.pending.length, 1);
  assert.equal((await runTimer("time_tof", false, 2500)).q, true);
  assert.equal((await runTimer("time_tof", false, 3000)).q, false);

  // TP: rising edge starts pulse -> holds even when IN drops -> ends at PT
  assert.equal((await runTimer("time_tp", true, 1000)).q, true);
  assert.equal((await runTimer("time_tp", false, 1500)).q, true);
  assert.equal((await runTimer("time_tp", false, 2000)).q, false);

  // SQLite persistence check for iec_bistable, iec_counter, iec_timer
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-iec-"));
  const dbPath = path.join(dir, "smarthome.sqlite");
  try {
    let db = new SmarthomeDatabase(dbPath);
    const m1 = loadPersistentFlowMaps(db);
    m1.iecBistables.set("1:sr", true);
    m1.iecCounters.set("1:ctu", { cv: 3, prev_cu: true, prev_cd: false });
    m1.iecTimers.set("1:ton", { started_at_ms: 1000, prev_in: true, q: false, et_ms: 200 });
    db.close();

    db = new SmarthomeDatabase(dbPath);
    const m2 = loadPersistentFlowMaps(db);
    assert.equal(m2.iecBistables.get("1:sr"), true);
    assert.deepEqual(m2.iecCounters.get("1:ctu"), { cv: 3, prev_cu: true, prev_cd: false });
    assert.deepEqual(m2.iecTimers.get("1:ton"), { started_at_ms: 1000, prev_in: true, q: false, et_ms: 200, active_pulse: false });
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Frontend filter active box & multi-port checks
  const editorJs = fs.readFileSync("public/flow-editor.js", "utf8");
  const styleCss = fs.readFileSync("public/style.css", "utf8");
  assert.match(editorJs, /\.fe-cat-filters button\[data-cat\]/);
  assert.match(editorJs, /classList\.toggle\("is-active"/);
  assert.match(editorJs, /fe-port-lbl/);
  assert.match(editorJs, /logic_sr/);
  assert.match(editorJs, /time_ton/);
  assert.match(styleCss, /\.fe-port-lbl/);
  assert.match(styleCss, /\.fe-cat-filters button\.is-active/);

  // Drag-and-drop from side menu and block explanation box checks
  assert.match(editorJs, /draggable:\s*"true"/);
  assert.match(editorJs, /application\/x-sh-flow-node/);
  assert.match(editorJs, /addNodeFromCatalog/);
  assert.match(editorJs, /is-drop-target/);
  assert.match(editorJs, /fe-block-help/);
  assert.match(editorJs, /So funktioniert dieser Block/);
  assert.match(editorJs, /BLOCK_PIN_HELP/);
  assert.match(styleCss, /\.fe-block-help/);
  assert.match(styleCss, /\.fe-viewport\.is-drop-target/);
  assert.match(styleCss, /\.fe-pal-item/);
});
