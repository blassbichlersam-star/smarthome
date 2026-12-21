import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectBleProfile, matchPlugin, registerBlePlugin, unregisterBlePlugin, type BlePlugin } from "../server/ble.js";
import { DeviceCommsManager } from "../server/comms.js";
import { PluginRegistry } from "../server/core/plugin-registry.js";
import {
  listIntegrationAdapters,
  listIntegrationCatalog,
  registerIntegrationAdapter,
  unregisterIntegrationAdapter,
} from "../server/integrations.js";
import { createDefaultTransportRegistry } from "../server/protocols/builtin-adapters.js";
import { TransportRegistry } from "../server/protocols/registry.js";
import type { DeviceTransportAdapter } from "../server/protocols/types.js";
import { decodeSensorReading, registerSensorDriver } from "../server/sensors.js";
import { Store } from "../server/store.js";

test("PluginRegistry: isolates failing plugin init and disposes in reverse order", async () => {
  const order: string[] = [];
  const logs: string[] = [];
  const registry = new PluginRegistry({
    logger: {
      info: (m) => logs.push(`info:${m}`),
      warn: (m) => logs.push(`warn:${m}`),
      error: (m) => logs.push(`error:${m}`),
    },
  });

  assert.throws(() => registry.register({ id: "  ", name: "Bad", version: "1.0.0" }));

  registry.register({
    id: "alpha",
    name: "Alpha Plugin",
    version: "1.0.0",
    init: () => {
      order.push("init:alpha");
    },
    dispose: () => {
      order.push("dispose:alpha");
    },
  });
  assert.throws(() => registry.register({ id: "alpha", name: "Dup", version: "1.0.0" }));

  registry.register({
    id: "broken",
    name: "Broken Plugin",
    version: "1.0.0",
    init: () => {
      throw new Error("boom");
    },
    dispose: () => {
      order.push("dispose:broken");
    },
  });

  registry.register({
    id: "beta",
    name: "Beta Plugin",
    version: "2.0.0",
    init: () => {
      order.push("init:beta");
    },
    dispose: () => {
      order.push("dispose:beta");
    },
  });

  const initRes = await registry.initAll();
  assert.deepEqual(initRes.initialized, ["alpha", "beta"]);
  assert.equal(initRes.failed.length, 1);
  assert.equal(initRes.failed[0].id, "broken");
  assert.match(initRes.failed[0].error, /boom/);
  assert.ok(logs.some((l) => l.startsWith("error:") && l.includes("broken")));

  const statuses = registry.list();
  assert.equal(statuses.find((s) => s.id === "broken")?.state, "error");
  assert.equal(statuses.find((s) => s.id === "beta")?.state, "initialized");

  const disposeRes = await registry.disposeAll();
  assert.deepEqual(disposeRes.disposed, ["beta", "broken", "alpha"]);
  assert.deepEqual(order, ["init:alpha", "init:beta", "dispose:beta", "dispose:alpha"]);
  assert.equal(await registry.unregister("alpha"), true);
  assert.equal(await registry.unregister("alpha"), false);
});

test("TransportRegistry & DeviceCommsManager: custom protocol adapter works via DI without editing comms.ts", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "smarthome-ext-"));
  const prevDataDir = process.env.SMARTHOME_DATA_DIR;
  const prevMode = process.env.SMARTHOME_INSTANCE;
  process.env.SMARTHOME_DATA_DIR = tmpDir;
  process.env.SMARTHOME_INSTANCE = "test";

  const sentCommands: Array<{ commandId: string; deviceId?: number; state: Record<string, unknown> }> = [];
  const registry = createDefaultTransportRegistry({
    publish: async () => ({ ok: true }),
  });
  assert.ok(registry.get("mqtt"));
  assert.ok(registry.get("http"));
  assert.ok(registry.get("serial"));

  const customAdapter: DeviceTransportAdapter = {
    id: "matter_mock",
    protocols: ["matter"],
    priority: 150,
    supports: (d) => d.connection_type === "matter",
    async sendCommand(ctx) {
      sentCommands.push({
        commandId: ctx.commandId,
        deviceId: ctx.device.id,
        state: ctx.nextState,
      });
      return {
        ok: true,
        protocol: "matter",
        stage: "executed",
        assumed: false,
        feedbackConfirmed: true,
        noStatusFeedback: false,
        warningFingerprint: null,
        message: "Matter-Befehl bestätigt",
        logLevel: "ok",
        logMessage: "Matter custom adapter executed.",
      };
    },
  };
  registry.register(customAdapter);

  const store = new Store();
  const comms = new DeviceCommsManager(
    store,
    new Map(),
    true,
    {
      publishBundle: () => {},
      refreshUi: () => {},
      emitCommandStatus: () => {},
    },
    registry,
  );

  try {
    const dev = store.createDevice({
      name: "Matter Steckdose",
      kind: "microcontroller",
      device_type: "microcontroller",
      manufacturer: "TestMatter",
      model: "Plug-1",
      connection_type: "matter" as unknown as "http",
      status: "online",
      connectivity_status: "online",
      online: true,
      group_id: 1,
      secondary_group_id: null,
      address: "matter://node-42",
      address_type: "url",
      capabilities: ["switch"],
      supported_protocols: ["http"],
      connection: {},
      board_id: "esp32-devkit-30",
      variant: "a",
      pins: [],
    });
    const bundle = store.createBundle({
      device_id: dev.id,
      group_id: 1,
      name: "Steckdose",
      type: "switch",
      pins: [1],
      options: {},
    });

    const result = await comms.executeBundleCommand({
      bundle,
      value: { on: true },
    });

    assert.equal(result.ok, true);
    assert.equal(result.stage, "executed");
    assert.equal(result.feedback_confirmed, true);
    assert.equal(sentCommands.length, 1);
    assert.equal(sentCommands[0].deviceId, dev.id);
    assert.equal(sentCommands[0].state.on, true);
    assert.ok(comms.logs.some((l) => l.protocol === "matter" && l.message.includes("Matter custom adapter")));

    // Unregister restores clean absence
    assert.equal(registry.unregister("matter_mock"), true);
    assert.equal(registry.resolve(dev), null);
  } finally {
    comms.stopHealthMonitor();
    comms.mqtt.disconnect();
    store.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDataDir === undefined) delete process.env.SMARTHOME_DATA_DIR;
    else process.env.SMARTHOME_DATA_DIR = prevDataDir;
    if (prevMode === undefined) delete process.env.SMARTHOME_INSTANCE;
    else process.env.SMARTHOME_INSTANCE = prevMode;
  }
});

test("TransportRegistry: orders adapters by priority descending", () => {
  const reg = new TransportRegistry();
  reg.register({
    id: "low",
    protocols: ["custom"],
    priority: 10,
    supports: (d) => d.connection_type === "custom",
    sendCommand: async () => ({ ok: true, protocol: "low", stage: "sent", assumed: true, feedbackConfirmed: false, message: "low" }),
  });
  reg.register({
    id: "high",
    protocols: ["custom"],
    priority: 50,
    supports: (d) => d.connection_type === "custom",
    sendCommand: async () => ({ ok: true, protocol: "high", stage: "executed", assumed: false, feedbackConfirmed: true, message: "high" }),
  });
  assert.equal(reg.resolve({ connection_type: "custom" })?.id, "high");
  assert.equal(reg.resolve({ connection_type: "unknown" }), null);
});

test("BLE plugins: custom plugin registers dynamically with declarative matchNameHints", () => {
  const plugin: BlePlugin = {
    id: "acme_test_lamp",
    label: "ACME Test Lamp",
    manufacturer: "ACME",
    device_type: "ble_led_strip",
    bundle: "rgb",
    default_services: [],
    matchNameHints: ["ACME-LAMP-"],
    match: (adv) => (adv.name || "").toUpperCase().includes("ACME-LAMP-"),
    capabilities: () => ["on", "color"],
    encode: () => ({ packetsHex: ["AA55"] }),
  };

  registerBlePlugin(plugin);
  try {
    const adv = { address: "AA:BB:CC:DD:EE:FF", name: "ACME-LAMP-01", rssi: -55 };
    assert.equal(matchPlugin(adv).id, "acme_test_lamp");
    const detected = detectBleProfile(adv);
    assert.equal(detected.plugin.id, "acme_test_lamp");
    assert.equal(detected.confidence, "high");
    assert.equal(detected.ambiguous, false);
    assert.equal(unregisterBlePlugin("generic_gatt"), false);
  } finally {
    assert.equal(unregisterBlePlugin("acme_test_lamp"), true);
  }
});

test("Third-party integrations: custom ecosystem adapter integrates into catalog dynamically", () => {
  const initialCount = listIntegrationAdapters().length;
  registerIntegrationAdapter({
    ecosystem: "acme_bridge_ext",
    probePaths: ["/api/status"],
    catalog: [
      {
        id: "acme_bridge_plug",
        ecosystem: "acme_bridge_ext",
        name: "ACME Bridge Plug",
        manufacturer: "ACME",
        model: "AB-1",
        connection_type: "http",
        bundle_type: "switch",
        default_port: 8080,
        description: "Test-Adapter für erweiterbares Integrationssystem.",
      },
    ],
  });
  try {
    assert.equal(listIntegrationAdapters().length, initialCount + 1);
    assert.ok(listIntegrationCatalog().some((entry) => entry.id === "acme_bridge_plug"));
  } finally {
    assert.equal(unregisterIntegrationAdapter("acme_bridge_ext"), true);
  }
  assert.equal(listIntegrationAdapters().length, initialCount);
});

test("Sensors: custom sensor driver registers and decodes cleanly", () => {
  registerSensorDriver({
    id: "acme_lux_test",
    name: "ACME Lux Test",
    category: "light",
    primary_bus: "i2c",
    supported_buses: ["i2c"],
    metrics: [{ key: "lux", label: "Helligkeit", unit: "lx" }],
    arduino_libs: [],
    cpp_include: "",
    cpp_read_snippet: "",
    decode(raw) {
      const n = Number((raw as { lux?: number })?.lux);
      return Number.isFinite(n) ? { lux: n * 2 } : {};
    },
  });
  assert.deepEqual(decodeSensorReading("acme_lux_test", { lux: 25 }), { lux: 50 });
});
