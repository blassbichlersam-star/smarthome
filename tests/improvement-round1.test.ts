import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  autoLayoutFlowGraph,
  executeFlowGraph,
  FLOW_NODE_CATALOG,
  FLOW_TEMPLATES,
  summarizeFlowNode,
  validateFlowGraph,
  type FlowEdge,
  type FlowNode,
} from "../server/flows.js";
import {
  buildDefaultModuleState,
  MODULE_CATALOG,
  validateModuleUpdates,
} from "../server/modules.js";

function makeBaseCtx(overrides: Record<string, any> = {}) {
  return {
    triggerType: "manual",
    event: {},
    dryRun: false,
    lastRunByNode: new Map<string, number>(),
    variables: new Map<string, unknown>(),
    counters: new Map<string, number>(),
    stopwatches: new Map<string, number>(),
    debounceByNode: new Map<string, number>(),
    readBundleValue: () => ({ on: false, value: 0 }),
    readDeviceOnline: () => true,
    readDeviceMeta: () => ({ online: true, rssi: -55, battery: 80 }),
    readPinValue: () => 0,
    executeBundle: async () => ({ ok: true, message: "OK" }),
    setPin: async () => ({ ok: true, message: "OK" }),
    activateScene: async () => ({ ok: true, message: "OK" }),
    triggerAutomation: async () => ({ ok: true, message: "OK" }),
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => ({ ok: true, message: "Gesendet" }),
    ...overrides,
  };
}

test("round1 modules: optional flags exist with expected defaults and dependencies", () => {
  const defaults = buildDefaultModuleState();
  const ids = new Set(MODULE_CATALOG.map((m) => m.id));

  for (const id of [
    "flow_advanced_tools",
    "flow_node_summaries",
    "flow_auto_layout",
    "dashboard_extended_widgets",
    "ui_compact_views",
    "ui_extra_animations",
    "ui_extra_status_badges",
    "device_discovery_notifications",
    "device_extended_history",
  ]) {
    assert.ok(ids.has(id), `missing module ${id}`);
  }

  assert.equal(defaults.ui_compact_views, false);
  assert.equal(defaults.flow_advanced_tools, true);
  assert.equal(defaults.flow_node_summaries, true);
  assert.equal(defaults.flow_auto_layout, true);
  assert.equal(defaults.dashboard_extended_widgets, true);
  assert.equal(defaults.ui_extra_animations, true);
  assert.equal(defaults.ui_extra_status_badges, true);
  assert.equal(defaults.device_discovery_notifications, true);
  assert.equal(defaults.device_extended_history, true);

  // Disabling visual_flow_editor cascades to flow_advanced_tools / summaries / auto_layout
  const flowCascade = validateModuleUpdates(defaults, { visual_flow_editor: false });
  assert.equal(flowCascade.ok, true);
  if (flowCascade.ok) {
    assert.equal(flowCascade.next.flow_advanced_tools, false);
    assert.equal(flowCascade.next.flow_node_summaries, false);
    assert.equal(flowCascade.next.flow_auto_layout, false);
  }
});

test("round1 flows: catalog expanded, metadata preserved, multi-port edges allowed", () => {
  assert.ok(FLOW_NODE_CATALOG.length >= 28, `expected >= 28 nodes, got ${FLOW_NODE_CATALOG.length}`);

  const nodes: FlowNode[] = [
    {
      id: "in1",
      type: "in_manual",
      x: 40,
      y: 80,
      label: "Start",
      comment: "Notiz",
      locked: true,
      collapsed: true,
      color: "blue",
      groupId: "g1",
      groupLabel: "Testgruppe",
      groupColor: "#3b82f6",
      config: {},
    },
    { id: "cond", type: "logic_if_else", x: 300, y: 80, config: {} },
    { id: "yes", type: "out_notify", x: 560, y: 20, config: { title: "Ja", message: "Zweig Ja" } },
    { id: "no", type: "out_notify", x: 560, y: 160, config: { title: "Nein", message: "Zweig Nein" } },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "in1", to: "cond" },
    { id: "e2", from: "cond", fromPort: "true", to: "yes" },
    { id: "e3", from: "cond", fromPort: "false", to: "no" },
  ];
  const val = validateFlowGraph(nodes, edges, {
    validDeviceIds: new Set(),
    validBundleIds: new Set(),
    validSceneIds: new Set(),
    validAutomationIds: new Set(),
  });
  assert.equal(val.ok, true, JSON.stringify(val.issues));
  assert.equal(val.nodes[0].comment, "Notiz");
  assert.equal(val.nodes[0].locked, true);
  assert.equal(val.nodes[0].collapsed, true);
  assert.equal(val.nodes[0].color, "blue");
  assert.equal(val.nodes[0].groupId, "g1");
  assert.equal(val.edges.length, 3);
  assert.equal(val.edges[1].fromPort, "true");
  assert.equal(val.edges[2].fromPort, "false");
});

test("round1 flows: all built-in templates validate cleanly without errors", () => {
  assert.ok(FLOW_TEMPLATES.length >= 5);
  for (const tpl of FLOW_TEMPLATES) {
    const val = validateFlowGraph(tpl.nodes, tpl.edges, {
      validDeviceIds: new Set(),
      validBundleIds: new Set(),
      validSceneIds: new Set(),
      validAutomationIds: new Set(),
    });
    const errors = val.issues.filter((i) => i.level === "error");
    assert.equal(errors.length, 0, `Template ${tpl.id} has errors: ${JSON.stringify(errors)}`);
  }
});

test("round1 flows: logic_if_else branches correctly and only fires active branch", async () => {
  const sent: string[] = [];
  const nodes: FlowNode[] = [
    { id: "in1", type: "in_sensor_change", x: 0, y: 0, config: { bundle_id: 1, metric: "temperature" } },
    { id: "s1", type: "logic_between", x: 200, y: 0, config: { min: 18, max: 24 } },
    { id: "br", type: "logic_if_else", x: 420, y: 0, config: {} },
    { id: "ok", type: "out_notify", x: 660, y: 0, config: { title: "JA", message: "Im Bereich" } },
    { id: "fail", type: "out_notify", x: 660, y: 120, config: { title: "NEIN", message: "Außerhalb" } },
  ];
  const edges: FlowEdge[] = [
    { id: "e0", from: "in1", to: "s1" },
    { id: "e1", from: "s1", to: "br" },
    { id: "e2", from: "br", fromPort: "true", to: "ok" },
    { id: "e3", from: "br", fromPort: "false", to: "fail" },
  ];

  // Temperature = 21 (inside 18..24 -> true branch)
  await executeFlowGraph(nodes, edges, makeBaseCtx({
    triggerType: "sensor",
    event: { bundle_id: 1, metric: "temperature", value: 21, prev_value: 20 },
    readBundleValue: () => ({ temperature: 21 }),
    sendNotification: async (opts: { title: string }) => {
      sent.push(opts.title);
      return { ok: true };
    },
  }));
  assert.deepEqual(sent, ["JA"]);

  // Temperature = 30 (outside 18..24 -> false branch)
  sent.length = 0;
  await executeFlowGraph(nodes, edges, makeBaseCtx({
    triggerType: "sensor",
    event: { bundle_id: 1, metric: "temperature", value: 30, prev_value: 21 },
    readBundleValue: () => ({ temperature: 30 }),
    sendNotification: async (opts: { title: string }) => {
      sent.push(opts.title);
      return { ok: true };
    },
  }));
  assert.deepEqual(sent, ["NEIN"]);
});

test("round1 flows: variables, counter, debounce, stopwatch, and new triggers execute", async () => {
  const vars = new Map<string, unknown>();
  const counters = new Map<string, number>();
  const stopwatches = new Map<string, number>();
  const debounceByNode = new Map<string, number>();
  const executedBundles: number[] = [];

  const nodes: FlowNode[] = [
    { id: "m", type: "in_device_reconnected", x: 0, y: 0, config: { device_id: 7 } },
    { id: "sv", type: "logic_store_var", x: 200, y: 0, config: { name: "mode", use_input: false, value: "eco" } },
    { id: "rv", type: "logic_read_var", x: 400, y: 0, config: { name: "mode" } },
    { id: "cnt", type: "logic_counter", x: 600, y: 0, config: { key: "hits", action: "inc" } },
    { id: "sw", type: "time_stopwatch", x: 800, y: 0, config: { key: "sw1", action: "start" } },
    { id: "ma", type: "out_multi_action", x: 1000, y: 0, config: { actions: [{ type: "bundle_on", bundle_id: 11 }, { type: "bundle_on", bundle_id: 12 }] } },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "m", to: "sv" },
    { id: "e2", from: "sv", to: "rv" },
    { id: "e3", from: "rv", to: "cnt" },
    { id: "e4", from: "cnt", to: "sw" },
    { id: "e5", from: "sw", to: "ma" },
  ];

  const res = await executeFlowGraph(nodes, edges, makeBaseCtx({
    triggerType: "device",
    variables: vars,
    counters,
    stopwatches,
    debounceByNode,
    event: { device_id: 7, event_name: "device.online", reconnected: true },
    executeBundle: async (bid: number) => {
      executedBundles.push(bid);
      return { ok: true, message: "OK" };
    },
  }));
  assert.equal(res.ok, true);
  assert.equal(vars.get("mode"), "eco");
  assert.equal(counters.get("hits"), 1);
  assert.ok(stopwatches.has("sw1"));
  assert.deepEqual(executedBundles, [11, 12]);

  // Debounce blocks immediate second run
  const dbNodes: FlowNode[] = [
    { id: "a", type: "in_battery_low", x: 0, y: 0, config: { device_id: 5, threshold: 20 } },
    { id: "d", type: "logic_debounce", x: 200, y: 0, config: { window_ms: 5000 } },
  ];
  const dbEdges: FlowEdge[] = [{ id: "e1", from: "a", to: "d" }];
  const r1 = await executeFlowGraph(dbNodes, dbEdges, makeBaseCtx({
    debounceByNode,
    readDeviceMeta: () => ({ online: true, battery: 12 }),
    event: { device_id: 5, metric: "battery", value: 12 },
  }));
  const r2 = await executeFlowGraph(dbNodes, dbEdges, makeBaseCtx({
    debounceByNode,
    readDeviceMeta: () => ({ online: true, battery: 12 }),
    event: { device_id: 5, metric: "battery", value: 12 },
  }));
  assert.equal(r1.trace.find((t) => t.node_id === "d")?.active, true);
  assert.equal(r2.trace.find((t) => t.node_id === "d")?.active, false);
});

test("round1 flows: summarizeFlowNode and autoLayoutFlowGraph respect locked nodes", () => {
  const nodes: FlowNode[] = [
    { id: "n1", type: "in_sensor_change", x: 100, y: 100, locked: true, config: { bundle_id: 5, metric: "temperature", min_delta: 0.5 } },
    { id: "n2", type: "logic_and", x: 100, y: 100, config: {} },
    { id: "n3", type: "out_notify", x: 100, y: 100, config: { title: "Warm" } },
  ];
  const edges: FlowEdge[] = [
    { id: "e1", from: "n1", to: "n2" },
    { id: "e2", from: "n2", to: "n3" },
  ];

  const sum = summarizeFlowNode(nodes[0], {
    bundles: [{ id: 5, name: "Wohnzimmer Sensor" }],
    devices: [{ id: 1, name: "ESP32" }],
    scenes: [],
    automations: [],
  });
  assert.match(sum, /Wohnzimmer Sensor/);
  assert.match(sum, /temperature/);

  const laid = autoLayoutFlowGraph(nodes, edges);
  assert.equal(laid[0].x, 100, "locked node x must not change");
  assert.equal(laid[0].y, 100, "locked node y must not change");
  assert.ok(laid[1].x > laid[0].x, "downstream node placed to the right");
  assert.ok(laid[2].x > laid[1].x, "output node placed further right");
});

test("round1 frontend wiring: flow-editor handles bare device array, dashboard hub includes new widgets", () => {
  const feJs = fs.readFileSync("public/flow-editor.js", "utf8");
  const dhJs = fs.readFileSync("public/dashboard-hub.js", "utf8");
  const appJs = fs.readFileSync("public/app.js", "utf8");

  assert.match(feJs, /Array\.isArray\(devRes\)/);
  assert.match(feJs, /clientAutoLayout/);
  assert.match(feJs, /templates/);

  for (const wType of [
    "sensor_history",
    "notifications_center",
    "online_offline_changes",
    "failed_automations",
    "discovered_devices",
    "energy_overview",
  ]) {
    assert.ok(dhJs.includes(`type: "${wType}"`), `missing widget ${wType}`);
  }

  assert.match(appJs, /applyUiModuleFlags/);
  assert.match(appJs, /api\/admin\/devices\/discovered/);
  assert.match(appJs, /\/duplicate/);
});
