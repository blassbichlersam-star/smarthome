import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { WebSocket } from "ws";
import { registerBlePlugin, unregisterBlePlugin, type BlePlugin } from "../server/ble.js";
import type { BoardDef } from "../server/boards.js";
import type { DeviceCommsLogEntry } from "../server/comms.js";
import type { AutomationRow } from "../server/db.js";
import { registerAutomationRoutes, type AutomationRepository } from "../server/routes/automations.js";
import { registerBleRoutes } from "../server/routes/ble.js";
import { registerDeviceRoutes, type DeviceAuditEntry } from "../server/routes/devices.js";
import type { Bundle, Device, Group, Store, User } from "../server/store.js";

async function withServer(setup: (app: express.Express) => void, run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  setup(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 1,
    name: "admin",
    role: "admin",
    active: true,
    must_change_password: false,
    pass_hash: "",
    pass_salt: "",
    created_at: new Date().toISOString(),
    ...overrides,
  } as User;
}

function makeDevice(id: number, overrides: Partial<Device> = {}): Device {
  return {
    id,
    name: `Device ${id}`,
    kind: "microcontroller",
    device_type: "microcontroller",
    device_role: "microcontroller",
    board_id: "esp32",
    variant: "devkit",
    group_id: 1,
    secondary_group_id: null,
    connection_type: "websocket",
    address: `192.168.1.${id}`,
    mac: `AA:BB:CC:00:00:0${id}`,
    capabilities: [],
    pins: [],
    online: false,
    status: "offline",
    ...overrides,
  } as Device;
}

test("routes/devices: boards, auth guards, PATCH role, token, logs, and DELETE", async () => {
  const admin = makeUser();
  let currentAdmin: User | null = admin;
  const boards: Record<string, BoardDef> = {
    esp32: {
      id: "esp32",
      name: "ESP32 DevKit",
      chip: "ESP32",
      verified: true,
      variants: [{ id: "devkit", name: "DevKit V1", flash_bytes: 4194304, pins: [] }],
    } as BoardDef,
  };
  const devices = new Map<number, Device>([
    [1, makeDevice(1, { name: "Kitchen MCU", kind: "microcontroller" })],
    [2, makeDevice(2, { name: "Desk LED", kind: "ble", connection_type: "ble" })],
  ]);
  const bundles = new Map<number, Bundle>();
  const users = new Map<number, User>([[1, admin]]);
  const groups = new Map<number, Group>([[1, { id: 1, name: "Home" } as Group]]);
  const deviceSockets = new Map<number, WebSocket>();
  const audit: DeviceAuditEntry[] = [];
  let saved = 0;

  const logs: DeviceCommsLogEntry[] = [
    { ts: "2026-01-01T00:00:00Z", device_id: 1, direction: "in", summary: "ping", ok: true } as DeviceCommsLogEntry,
    { ts: "2026-01-01T00:00:01Z", device_id: 2, direction: "out", summary: "other", ok: true } as DeviceCommsLogEntry,
  ];

  await withServer(
    (app) => {
      registerDeviceRoutes(app, {
        boards,
        isTestInstance: true,
        unassignedGroupId: 99,
        devices,
        bundles,
        users,
        groups,
        deviceSockets,
        comms: {
          checkDeviceConnection: async (dev) => ({
            reachable: true,
            status: "online",
            checked_at: new Date().toISOString(),
            latency_ms: 1,
            error_details: null,
            device_id: dev.id,
          }),
          runReconnectSweep: async () => ({ attempted: 0, reconnected: 0, failed: 0 }),
          logs,
          releaseBleConnection: () => {},
        } as Parameters<typeof registerDeviceRoutes>[1]["comms"],
        getBleAdapter: () => "hci0",
        requireAdmin: (_req, res) => {
          if (!currentAdmin) {
            res.status(401).json({ detail: "Nicht angemeldet." });
            return null;
          }
          return currentAdmin;
        },
        parseGroupPair: (p, s) => ({ ok: true, groupId: Number(p ?? 1), secondaryGroupId: s ? Number(s) : null }),
        parseDeviceRoleAndUser: (role, uid) => ({
          ok: true,
          deviceRole: role === "macropad" ? "macropad" : "microcontroller",
          macropadUserId: uid ? Number(uid) : null,
        }),
        findDuplicateDevice: () => undefined,
        sendDuplicateError: (res) => {
          res.status(409).json({ detail: "duplicate" });
        },
        createMicrocontrollerRecord: (params) => {
          const dev = makeDevice(10, { ...params, kind: "microcontroller" } as Partial<Device>);
          devices.set(dev.id, dev);
          return { device: dev, token: "tok-10" };
        },
        deleteDeviceById: (did) => devices.delete(did),
        issueDeviceToken: (did) => `tok-${did}`,
        deviceEditorView: (dev) => ({ id: dev.id, name: dev.name, kind: dev.kind }),
        deviceFullView: (dev) => ({
          id: dev.id,
          name: dev.name,
          kind: dev.kind,
          device_role: dev.device_role,
          capabilities: dev.capabilities,
        }),
        bundleView: (b) => b,
        pushConfigToDevice: () => {},
        pruneLayouts: () => {},
        saveStore: () => {
          saved += 1;
        },
        refreshHub: () => {},
        publishBundle: () => {},
        appendAudit: (entry) => audit.push(entry),
      });
    },
    async (base) => {
      const boardsRes = await fetch(`${base}/api/boards`);
      assert.equal(boardsRes.status, 200);
      const boardsJson = (await boardsRes.json()) as Array<{ id: string }>;
      assert.equal(boardsJson[0].id, "esp32");

      assert.equal((await fetch(`${base}/api/boards/missing`)).status, 404);
      assert.equal((await fetch(`${base}/api/boards/esp32`)).status, 200);

      currentAdmin = null;
      assert.equal((await fetch(`${base}/api/devices`)).status, 401);
      currentAdmin = admin;

      const listRes = await fetch(`${base}/api/devices`);
      assert.equal(listRes.status, 200);
      const list = (await listRes.json()) as Array<{ id: number }>;
      assert.deepEqual(list.map((d) => d.id), [1]);

      const patchRes = await fetch(`${base}/api/admin/devices/1`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Office Pad", device_role: "macropad", macropad_user_id: 1 }),
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { device: { name: string; device_role: string; capabilities: string[] } };
      assert.equal(patched.device.name, "Office Pad");
      assert.equal(patched.device.device_role, "macropad");
      assert.ok(patched.device.capabilities.includes("macropad"));
      assert.ok(saved >= 1);

      assert.equal((await fetch(`${base}/api/admin/devices/999`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "X" }) })).status, 404);

      const tokRes = await fetch(`${base}/api/admin/devices/1/token`, { method: "POST" });
      assert.equal(tokRes.status, 200);
      assert.equal(((await tokRes.json()) as { token: string }).token, "tok-1");

      const logsRes = await fetch(`${base}/api/admin/devices/1/logs`);
      assert.equal(logsRes.status, 200);
      const logsJson = (await logsRes.json()) as { logs: Array<{ device_id: number }> };
      assert.equal(logsJson.logs.length, 1);
      assert.equal(logsJson.logs[0].device_id, 1);

      assert.equal((await fetch(`${base}/api/devices/1`, { method: "DELETE" })).status, 204);
      assert.equal((await fetch(`${base}/api/devices/1`, { method: "DELETE" })).status, 404);
      assert.ok(audit.some((a) => a.action === "device.token_issued"));
      assert.ok(audit.some((a) => a.action === "device.deleted"));
    },
  );
});

test("routes/automations: solar validation, narrow repository CRUD, partial run status, duplicate & run", async () => {
  const admin = makeUser();
  const viewer = makeUser({ id: 2, name: "viewer", role: "user" });
  let currentUser: User = admin;
  let nextId = 1;
  const rows = new Map<number, AutomationRow>();
  const settings = new Map<string, string>();
  const audit: Array<{ action: string }> = [];
  let ranId: number | null = null;

  const repository: AutomationRepository = {
    listAutomationRuns: () => [
      {
        id: 1,
        automation_id: 1,
        ts: "2026-01-01T10:00:00Z",
        status: "error",
        message: "partial failure",
        steps_json: JSON.stringify([{ ok: true }, { ok: false }]),
      } as unknown as ReturnType<AutomationRepository["listAutomationRuns"]>[number],
    ],
    createAutomation: (data) => {
      const id = nextId++;
      const row: AutomationRow = {
        id,
        name: data.name,
        enabled: data.enabled ? 1 : 0,
        trigger_json: data.trigger_json,
        conditions_json: data.conditions_json,
        actions_json: data.actions_json,
        execution_mode: data.execution_mode || "sequential",
        stop_on_error: data.stop_on_error ? 1 : 0,
        cooldown_s: data.cooldown_s ?? 60,
        last_triggered: null,
        last_error: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as AutomationRow;
      rows.set(id, row);
      return row;
    },
    getAutomation: (id) => rows.get(id) ?? undefined,
    updateAutomation: (id, patch) => {
      const cur = rows.get(id);
      if (!cur) return undefined;
      const updated = {
        ...cur,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled ? 1 : 0 } : {}),
        ...(patch.trigger_json !== undefined ? { trigger_json: patch.trigger_json } : {}),
        ...(patch.conditions_json !== undefined ? { conditions_json: patch.conditions_json } : {}),
        ...(patch.actions_json !== undefined ? { actions_json: patch.actions_json } : {}),
        ...(patch.execution_mode !== undefined ? { execution_mode: patch.execution_mode } : {}),
        ...(patch.stop_on_error !== undefined ? { stop_on_error: patch.stop_on_error ? 1 : 0 } : {}),
        ...(patch.cooldown_s !== undefined ? { cooldown_s: patch.cooldown_s } : {}),
      } as AutomationRow;
      rows.set(id, updated);
      return updated;
    },
    deleteAutomation: (id) => {
      rows.delete(id);
    },
  };

  const parseRow = (row: AutomationRow) => ({
    id: row.id,
    name: row.name,
    enabled: Boolean(row.enabled),
    trigger: JSON.parse(row.trigger_json),
    conditions: JSON.parse(row.conditions_json),
    actions: JSON.parse(row.actions_json),
    execution_mode: row.execution_mode,
    stop_on_error: Boolean(row.stop_on_error),
    cooldown_s: row.cooldown_s,
  });

  await withServer(
    (app) => {
      registerAutomationRoutes(app, {
        requireAuth: () => currentUser,
        requireAdmin: (_req, res) => {
          if (currentUser.role !== "admin") {
            res.status(403).json({ detail: "Admin erforderlich." });
            return null;
          }
          return currentUser;
        },
        automations: {
          getSolarInfo: () => ({
            lat: Number(settings.get("location_lat") ?? 52.52),
            lon: Number(settings.get("location_lon") ?? 13.405),
            timezone: settings.get("location_timezone") ?? "Europe/Berlin",
            sunrise: "07:00",
            sunset: "18:00",
          }),
          getConfiguredTimeZone: () => settings.get("location_timezone") ?? "Europe/Berlin",
          listAutomations: () => Array.from(rows.values()).map(parseRow),
          canUserViewAutomation: (user, auto) => user.role === "admin" || !auto.name.startsWith("Admin:"),
          parseAutomationRow: parseRow,
          triggerAutomationNow: async (id) => {
            ranId = id;
            return { ok: true, id };
          },
        } as Parameters<typeof registerAutomationRoutes>[1]["automations"],
        repository,
        settings,
        saveStore: () => {},
        appendAudit: (entry) => audit.push({ action: entry.action }),
      });
    },
    async (base) => {
      assert.equal((await fetch(`${base}/api/admin/solar`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: 999, lon: 13 }),
      })).status, 400);

      assert.equal((await fetch(`${base}/api/admin/solar`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: 48.1, lon: 11.5, timezone: "Not/A_Zone" }),
      })).status, 400);

      const solarOk = await fetch(`${base}/api/admin/solar`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: 48.1, lon: 11.5, timezone: "Europe/Vienna" }),
      });
      assert.equal(solarOk.status, 200);
      assert.equal(((await solarOk.json()) as { timezone: string }).timezone, "Europe/Vienna");

      assert.equal((await fetch(`${base}/api/automations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Bad", trigger: { type: "invalid_trigger" }, actions: [] }),
      })).status, 400);

      const create1 = await fetch(`${base}/api/automations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Admin: Secret",
          trigger: { type: "schedule", time_hhmm: "08:00" },
          conditions: [],
          actions: [],
        }),
      });
      assert.equal(create1.status, 201);
      const id1 = ((await create1.json()) as { automation: { id: number } }).automation.id;

      const create2 = await fetch(`${base}/api/automations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Public Morning",
          trigger: { type: "schedule", time_hhmm: "09:00" },
          conditions: [],
          actions: [],
        }),
      });
      assert.equal(create2.status, 201);

      currentUser = viewer;
      const viewerList = (await (await fetch(`${base}/api/automations`)).json()) as { automations: Array<{ name: string }> };
      assert.deepEqual(viewerList.automations.map((a) => a.name), ["Public Morning"]);
      currentUser = admin;

      const runsJson = (await (await fetch(`${base}/api/automations/runs`)).json()) as { runs: Array<{ status: string }> };
      assert.equal(runsJson.runs[0].status, "partial");

      const patchRes = await fetch(`${base}/api/automations/${id1}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Admin: Updated" }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(((await patchRes.json()) as { automation: { name: string } }).automation.name, "Admin: Updated");

      const dupRes = await fetch(`${base}/api/automations/${id1}/duplicate`, { method: "POST" });
      assert.equal(dupRes.status, 201);
      const dup = ((await dupRes.json()) as { automation: { id: number; enabled: boolean } }).automation;
      assert.equal(dup.enabled, false);

      const runRes = await fetch(`${base}/api/automations/${id1}/run`, { method: "POST" });
      assert.equal(runRes.status, 200);
      assert.equal(ranId, id1);

      assert.equal((await fetch(`${base}/api/automations/${dup.id}`, { method: "DELETE" })).status, 200);
      assert.ok(audit.some((a) => a.action === "automation.manual_run"));
    },
  );
});

test("routes/ble: config clamping, dynamic plugin registry exposure, probe, ignore, and device creation", async () => {
  const admin = makeUser();
  let bleConfig: Store["bleConfig"] = {
    enabled: true,
    interval_s: 30,
    duration_s: 6,
    adapter: "hci0",
    max_connections: 5,
    hold_ms: 60_000,
    test_keepalive: false,
  };
  let bleStatus: Store["bleStatus"] = "idle";
  const bleDiscovered = new Map<string, { address: string; name: string; rssi: number; plugin: string; plugin_label: string; device_type: Device["device_type"]; manufacturer: string; confidence: "high" | "medium" | "low"; ambiguous: boolean; reason: string; candidates: Array<{ id: string; label: string; device_type: Device["device_type"] }>; service_uuids: string[]; services: [] }>();
  const bleIgnored = new Set<string>();
  let enforceCalls = 0;
  let nextDevId = 100;
  let nextBundleId = 200;

  const customPlugin: BlePlugin = {
    id: "phase2_test_ble",
    label: "Phase2 Test BLE Sensor",
    manufacturer: "TestLab",
    device_type: "ble_temp_humidity",
    bundle: "temp_humidity",
    matchNameHints: ["phase2lab"],
    default_services: [],
    match: (adv) => (adv.name || "").toLowerCase().includes("phase2lab"),
    capabilities: () => ["temperature"],
    encode: () => ({ packetsHex: [] }),
  };
  registerBlePlugin(customPlugin);

  try {
    await withServer(
      (app) => {
        registerBleRoutes(app, {
          isTestInstance: true,
          unassignedGroupId: 99,
          getBleConfig: () => bleConfig,
          setBleConfig: (next) => {
            bleConfig = next;
          },
          getBleStatus: () => bleStatus,
          setBleStatus: (next) => {
            bleStatus = next;
          },
          bleDiscovered: bleDiscovered as Store["bleDiscovered"],
          bleIgnored,
          comms: {
            enforceBlePoolLimit: () => {
              enforceCalls += 1;
            },
            getHeldBleConnections: () => [],
            checkDeviceConnection: async (dev) => ({
              reachable: true,
              status: "online",
              checked_at: new Date().toISOString(),
              latency_ms: 2,
              error_details: null,
              device_id: dev.id,
            }),
          } as Parameters<typeof registerBleRoutes>[1]["comms"],
          requireAdmin: () => admin,
          parseGroupPair: (p, s) => ({ ok: true, groupId: Number(p ?? 1), secondaryGroupId: s ? Number(s) : null }),
          findDuplicateDevice: () => undefined,
          sendDuplicateError: (res) => res.status(409).json({ detail: "duplicate" }),
          createDevice: (input) => makeDevice(nextDevId++, input as Partial<Device>),
          createBundle: (input) => ({ id: nextBundleId++, ...input }) as unknown as Bundle,
          rebindBleAddress: () => undefined,
          deleteDeviceById: () => true,
          clearBleDiscoveryAndIgnoreFor: (addr) => {
            if (addr) bleDiscovered.delete(addr);
          },
          safeDecodeURIComponent: decodeURIComponent,
          deviceFullView: (dev) => ({ id: dev.id, name: dev.name, address: dev.address }),
          saveStore: () => {},
          refreshHub: () => {},
          appendAudit: () => {},
        });
      },
      async (base) => {
        const cfgPut = await fetch(`${base}/api/ble/config`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ max_connections: 99, duration_s: 1, hold_ms: -5 }),
        });
        assert.equal(cfgPut.status, 200);
        const cfg = (await cfgPut.json()) as Store["bleConfig"];
        assert.equal(cfg.max_connections, 20);
        assert.equal(cfg.duration_s, 2);
        assert.equal(cfg.hold_ms, 0);
        assert.equal(enforceCalls, 1);

        const statusRes = await fetch(`${base}/api/ble/status`);
        assert.equal(statusRes.status, 200);
        const statusJson = (await statusRes.json()) as { plugins: Array<{ id: string }> };
        assert.ok(statusJson.plugins.some((p) => p.id === "phase2_test_ble"));

        const probeRes = await fetch(`${base}/api/ble/probe`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address: "11:22:33:44:55:66", name: "Phase2Lab Node" }),
        });
        assert.equal(probeRes.status, 200);
        assert.equal(((await probeRes.json()) as { plugin_id: string }).plugin_id, "phase2_test_ble");

        bleDiscovered.set("11:22:33:44:55:66", {
          address: "11:22:33:44:55:66",
          name: "Phase2Lab Node",
          rssi: -55,
          plugin: "phase2_test_ble",
          plugin_label: customPlugin.label,
          device_type: "sensor",
          manufacturer: "TestLab",
          confidence: "high",
          ambiguous: false,
          reason: "hint",
          candidates: [],
          service_uuids: [],
          services: [],
        });
        const ignRes = await fetch(`${base}/api/ble/discovered/11%3A22%3A33%3A44%3A55%3A66/ignore`, { method: "POST" });
        assert.equal(ignRes.status, 200);
        assert.equal(bleDiscovered.size, 0);
        assert.equal(bleIgnored.size, 1);

        assert.equal((await fetch(`${base}/api/devices/ble`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Only Name" }),
        })).status, 422);

        const createdRes = await fetch(`${base}/api/devices/ble`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Lab Sensor",
            address: "AA:BB:CC:11:22:33",
            plugin_id: "phase2_test_ble",
            group_id: 1,
          }),
        });
        assert.equal(createdRes.status, 201);
        const created = (await createdRes.json()) as { device: { address: string }; bundle_id: number };
        assert.equal(created.bundle_id, 200);
        assert.equal(created.device.address.toUpperCase(), "AA:BB:CC:11:22:33");
      },
    );
  } finally {
    unregisterBlePlugin("phase2_test_ble");
  }
});
