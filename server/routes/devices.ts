import fs from "node:fs";
import type { Express, Request, Response } from "express";
import type { WebSocket } from "ws";
import {
  disconnectBleDevice,
  probeTcpEndpoint,
  readBleCharacteristic,
  scanRealSerialPorts,
  testBridge,
  writeBleCharacteristic,
} from "../adapters.js";
import { decodeBleValue, encodeBleValue } from "../ble.js";
import {
  FUNCTIONS,
  type BoardDef,
  type HardwareProtocol,
  type PinAssignment,
  validatePins,
} from "../boards.js";
import type { DeviceCommsManager } from "../comms.js";
import {
  computeCanonicalDeviceKey,
  connectionTypesForBoard,
  inferAddressType,
  type BleDataFormat,
  type ConnectionType,
  type DeviceRole,
} from "../devices.js";
import { bus } from "../flasher.js";
import type { Bundle, Device, Group, Store, User } from "../store.js";

export interface DeviceAuditEntry {
  user_id: number;
  username: string;
  action: string;
  target_type: string;
  target_id: string;
  details?: Record<string, unknown>;
  ip?: string | null;
}

export interface DeviceRouteDeps {
  boards: Record<string, BoardDef>;
  isTestInstance: boolean;
  unassignedGroupId: number;
  devices: Map<number, Device>;
  bundles: Map<number, Bundle>;
  users: Map<number, User>;
  groups: Map<number, Group>;
  deviceSockets: Map<number, WebSocket>;
  comms: Pick<
    DeviceCommsManager,
    "checkDeviceConnection" | "runReconnectSweep" | "logs" | "releaseBleConnection"
  >;
  getBleAdapter: () => string;
  requireAdmin: (req: Request, res: Response) => User | null;
  parseGroupPair: (
    primaryRaw: unknown,
    secondaryRaw: unknown,
  ) => { ok: true; groupId: number; secondaryGroupId: number | null } | { ok: false; detail: string };
  parseDeviceRoleAndUser: (
    rawRole: unknown,
    rawUserId: unknown,
    existing?: Device,
  ) =>
    | { ok: true; deviceRole: DeviceRole; macropadUserId: number | null }
    | { ok: false; status: number; detail: string; code: string };
  findDuplicateDevice: Store["findDuplicateDevice"];
  sendDuplicateError: (res: Response, dup: Device, connType: string, address: string) => void;
  createMicrocontrollerRecord: (params: {
    name: string;
    board_id: string;
    variant: string;
    group_id: number;
    secondary_group_id: number | null;
    connection_type: ConnectionType;
    address: string;
    mac?: string;
    connection?: Record<string, unknown>;
    capabilities?: string[];
    device_role?: DeviceRole;
    macropad_user_id?: number | null;
    studio_legacy_unscoped?: boolean;
    online?: boolean;
    sensors?: Array<{ id: string; name: string; kind: string; pin: number; unit?: string }>;
    outputs?: Array<{ id: string; name: string; kind: string; pin: number }>;
  }) => { device: Device; token?: string };
  deleteDeviceById: (did: number) => boolean;
  issueDeviceToken: (did: number) => string;
  deviceEditorView: (dev: Device) => unknown;
  deviceFullView: (dev: Device) => unknown;
  bundleView: (bundle: Bundle, level: number) => unknown;
  pushConfigToDevice: (dev: Device) => void;
  pruneLayouts: () => void;
  saveStore: () => void;
  refreshHub: () => void;
  publishBundle: (bundleId: number) => void;
  appendAudit: (entry: DeviceAuditEntry) => void;
  duplicateDeviceRecord?: (source: Device, name?: string) => Device;
  listDiscoveredDevices?: () => Array<Record<string, unknown>>;
  listDeviceLogs?: (deviceId: number, opts: { limit: number; offset: number }) => {
    logs: Array<{ id?: number; device_id: number; protocol: string; level: string; message: string; at: string }>;
    total: number;
    limit: number;
    offset: number;
    has_more: boolean;
  };
}

export function registerDeviceRoutes(app: Express, deps: DeviceRouteDeps): void {
  const {
    boards,
    isTestInstance,
    unassignedGroupId,
    devices,
    bundles,
    users,
    groups,
    deviceSockets,
    comms,
    getBleAdapter,
    requireAdmin,
    parseGroupPair,
    parseDeviceRoleAndUser,
    findDuplicateDevice,
    sendDuplicateError,
    createMicrocontrollerRecord,
    deleteDeviceById,
    issueDeviceToken,
    deviceEditorView,
    deviceFullView,
    bundleView,
    pushConfigToDevice,
    pruneLayouts,
    saveStore,
    refreshHub,
    publishBundle,
    appendAudit,
  } = deps;

  app.get("/api/pin-functions", (_req: Request, res: Response) => {
    const out = Object.entries(FUNCTIONS).map(([id, v]) => ({ id, ...v }));
    res.json(out);
  });

  app.get("/api/boards", (_req: Request, res: Response) => {
    const out = Object.values(boards).map((b) => ({
      id: b.id,
      name: b.name,
      chip: b.chip,
      manufacturer: b.manufacturer || "Generisch",
      architecture: b.architecture || b.chip,
      supported_protocols: b.supported_protocols || [],
      verified: b.verified,
      variants: b.variants,
    }));
    res.json(out);
  });

  app.get("/api/boards/:bid", (req: Request, res: Response) => {
    const bid = String(req.params.bid);
    const b = boards[bid];
    if (!b) {
      res.status(404).json({ detail: "Board nicht gefunden." });
      return;
    }
    res.json(b);
  });

  app.get("/api/devices", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const out = Array.from(devices.values())
      .filter((d) => d.kind === "microcontroller")
      .map(deviceEditorView);
    res.json(out);
  });

  app.get("/api/discovery/microcontrollers", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const serialRes = scanRealSerialPorts();
    const items = [...serialRes.items];

    if (isTestInstance) {
      for (const m of testBridge.mcuDevices.values()) {
        items.push({
          id: m.id,
          name: m.name,
          board_id: m.board_id,
          chip: m.chip,
          manufacturer: m.manufacturer,
          architecture: m.architecture,
          connection_type: m.connection_type,
          address: m.address,
          mac: m.mac,
          source: "test_bridge",
          supported_protocols: m.supported_protocols,
        });
      }
    }

    res.json({
      available: items.length > 0,
      reason:
        items.length === 0
          ? serialRes.reason ||
            "Keine lokal angeschlossenen Mikrocontroller gefunden. Manuelle Einrichtung oder Netzwerksuche nutzen."
          : undefined,
      items,
    });
  });

  app.post("/api/discovery/microcontrollers/probe", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const connType = String(req.body?.connection_type || "websocket") as ConnectionType;
    const host = String(req.body?.host || "").trim();
    const port = Number(req.body?.port || (connType === "mqtt" ? 1883 : connType === "http" ? 80 : 81));
    const serialPort = String(req.body?.serial_port || req.body?.address || "").trim();
    const ts = new Date().toISOString();

    if (connType === "usb" || connType === "serial") {
      const exists = Boolean(serialPort) && fs.existsSync(serialPort);
      const inTest =
        isTestInstance &&
        Array.from(testBridge.mcuDevices.values()).some((m) => m.address === serialPort && m.online);
      const errMsg =
        exists || inTest
          ? undefined
          : `Serieller Port '${serialPort || "unbekannt"}' nicht gefunden oder nicht verbunden.`;
      res.json({
        reachable: exists || inTest,
        error: errMsg,
        error_details: errMsg
          ? {
              cause: errMsg,
              code: "SERIAL_UNAVAILABLE",
              timestamp: ts,
              protocol: connType,
              address: serialPort || "unbekannt",
            }
          : undefined,
      });
      return;
    }

    if (isTestInstance) {
      const testMatch = Array.from(testBridge.mcuDevices.values()).find(
        (m) => m.address === host || m.address === `${host}:${port}` || m.mac === host,
      );
      if (testMatch) {
        res.json({
          reachable: testMatch.online,
          detected: testMatch,
          error: testMatch.online
            ? undefined
            : `Simulierter Mikrocontroller '${testMatch.name}' ist aktuell offline.`,
          error_details: testMatch.online
            ? undefined
            : {
                cause: `Simulierter Mikrocontroller '${testMatch.name}' ist offline.`,
                code: "SIM_MCU_OFFLINE",
                timestamp: ts,
                protocol: connType,
                address: testMatch.address,
              },
        });
        return;
      }
    }

    const probe = await probeTcpEndpoint(host, port);
    res.json({
      ...probe,
      error_details: probe.reachable
        ? undefined
        : {
            cause: probe.error || `Endpunkt ${host}:${port} nicht erreichbar.`,
            code: probe.code || "TCP_PROBE_FAILED",
            timestamp: ts,
            protocol: connType,
            timeout_ms: 1500,
            address: host ? `${host}:${port}` : "unbekannt",
          },
    });
  });

  app.post("/api/devices/microcontroller", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name ?? "").trim().slice(0, 60);
    const boardId = String(req.body?.board_id ?? "");
    const variant = String(req.body?.variant ?? "a");
    const connectionType = String(req.body?.connection_type ?? "usb") as ConnectionType;
    const address = String(req.body?.address ?? "").trim().slice(0, 120);
    const mac = req.body?.mac ? String(req.body.mac).trim() : undefined;

    if (!name) {
      res.status(422).json({ detail: "Gerätename darf nicht leer sein." });
      return;
    }
    const board = boards[boardId];
    if (!board) {
      res.status(422).json({ detail: `Board '${boardId}' ist unbekannt.` });
      return;
    }
    if (!board.variants.some((v) => v.id === variant)) {
      res.status(422).json({ detail: `Variante '${variant}' gibt es bei ${board.name} nicht.` });
      return;
    }

    const supported = board.supported_protocols || ["usb", "serial"];
    if (!supported.includes(connectionType as HardwareProtocol)) {
      res.status(422).json({
        detail: `${board.name} (${board.architecture}) unterstützt das Protokoll „${connectionType}“ nicht.`,
      });
      return;
    }

    const grpCheck = parseGroupPair(req.body?.group_id, req.body?.secondary_group_id);
    if (!grpCheck.ok) {
      res.status(400).json({ detail: grpCheck.detail });
      return;
    }

    if (!address) {
      res.status(422).json({ detail: "Adresse (z. B. Port, IP/Host, MQTT-Topic oder ID) ist erforderlich." });
      return;
    }

    const connObj = (req.body?.connection || {}) as Record<string, unknown>;
    const dup = findDuplicateDevice({
      kind: "microcontroller",
      connection_type: connectionType,
      address,
      mac,
      connection: {
        host: connObj.host ? String(connObj.host) : undefined,
        port: connObj.port ? Number(connObj.port) : undefined,
        serial_port: connObj.serial_port ? String(connObj.serial_port) : undefined,
        mqtt_broker: connObj.mqtt_broker ? String(connObj.mqtt_broker) : undefined,
        mqtt_topic: connObj.mqtt_topic ? String(connObj.mqtt_topic) : undefined,
        http_endpoint: connObj.http_endpoint ? String(connObj.http_endpoint) : undefined,
      },
    });
    if (dup) {
      sendDuplicateError(res, dup, connectionType, address);
      return;
    }

    const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id);
    if (!roleCheck.ok) {
      res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
      return;
    }

    const created = createMicrocontrollerRecord({
      name,
      board_id: boardId,
      variant,
      group_id: grpCheck.groupId,
      secondary_group_id: grpCheck.secondaryGroupId,
      connection_type: connectionType,
      address,
      mac,
      connection: connObj,
      capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities : undefined,
      device_role: roleCheck.deviceRole,
      macropad_user_id: roleCheck.macropadUserId,
      studio_legacy_unscoped: false,
      online: false,
      sensors: Array.isArray(req.body?.sensors) ? req.body.sensors : [],
      outputs: Array.isArray(req.body?.outputs) ? req.body.outputs : [],
    });

    let healthCheck = null;
    if (
      connectionType === "usb" ||
      connectionType === "serial" ||
      connectionType === "http" ||
      connectionType === "mqtt" ||
      Boolean(connObj.host)
    ) {
      healthCheck = await comms.checkDeviceConnection(created.device);
    }

    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.created",
      target_type: "device",
      target_id: String(created.device.id),
      details: {
        kind: "microcontroller",
        board_id: boardId,
        connection_type: connectionType,
        device_role: created.device.device_role,
        macropad_user_id: created.device.macropad_user_id ?? null,
      },
      ip: req.ip || null,
    });
    res.status(201).json({
      device: deviceFullView(created.device),
      token: created.token || null,
      health_check: healthCheck,
    });
  });

  app.post("/api/devices", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name ?? "").trim().slice(0, 60);
    const boardId = String(req.body?.board_id ?? "");
    const variant = String(req.body?.variant ?? "a");
    const rawGid = req.body?.group_id ?? unassignedGroupId;
    const grpCheck = parseGroupPair(rawGid, req.body?.secondary_group_id);
    if (!grpCheck.ok) {
      res.status(400).json({ detail: grpCheck.detail });
      return;
    }
    if (!name) {
      res.status(422).json({ detail: { errors: ["Name darf nicht leer sein."] } });
      return;
    }
    const b = boards[boardId];
    if (!b) {
      res.status(422).json({ detail: { errors: [`Board '${boardId}' ist unbekannt.`] } });
      return;
    }
    if (!b.variants.some((v) => v.id === variant)) {
      res.status(422).json({ detail: { errors: [`Variante '${variant}' gibt es bei ${b.name} nicht.`] } });
      return;
    }
    const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id);
    if (!roleCheck.ok) {
      res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
      return;
    }
    const connType = (req.body?.connection_type ||
      (connectionTypesForBoard(b).includes("websocket") ? "websocket" : "usb")) as ConnectionType;
    const address = String(req.body?.address || req.body?.mac || "/dev/ttyUSB0").trim();
    const dup = findDuplicateDevice({
      kind: "microcontroller",
      connection_type: connType,
      address,
      mac: req.body?.mac,
    });
    if (dup) {
      sendDuplicateError(res, dup, connType, address);
      return;
    }
    const created = createMicrocontrollerRecord({
      name,
      board_id: boardId,
      variant,
      group_id: grpCheck.groupId,
      secondary_group_id: grpCheck.secondaryGroupId,
      connection_type: connType,
      address,
      mac: req.body?.mac,
      device_role: roleCheck.deviceRole,
      macropad_user_id: roleCheck.macropadUserId,
      studio_legacy_unscoped: false,
    });
    if (connType === "usb" || connType === "serial") {
      await comms.checkDeviceConnection(created.device);
    }
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.created",
      target_type: "device",
      target_id: String(created.device.id),
      details: {
        board_id: boardId,
        connection_type: connType,
        device_role: created.device.device_role,
        macropad_user_id: created.device.macropad_user_id ?? null,
      },
      ip: req.ip || null,
    });
    res.status(201).json(deviceEditorView(created.device));
  });

  app.get("/api/devices/:did", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    res.json(deviceEditorView(dev));
  });

  app.delete("/api/devices/:did", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    if (!deleteDeviceById(did)) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.deleted",
      target_type: "device",
      target_id: String(did),
      ip: req.ip || null,
    });
    res.status(204).end();
  });

  app.put("/api/devices/:did/pins", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const board = boards[dev.board_id];
    if (!board) {
      res.status(422).json({ detail: { errors: [`Board '${dev.board_id}' ist unbekannt.`] } });
      return;
    }
    const items: PinAssignment[] = Array.isArray(req.body?.pins) ? req.body.pins : [];
    const errs = validatePins(board, dev.variant, items);
    if (errs.length > 0) {
      res.status(422).json({ detail: { errors: errs } });
      return;
    }
    dev.pins = items.map((i) => {
      const cleaned: PinAssignment = { gpio: i.gpio, function: i.function };
      if (i.role) cleaned.role = i.role;
      if (i.label) cleaned.label = i.label;
      if (i.risky_ack) cleaned.risky_ack = true;
      return cleaned;
    });
    saveStore();
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.pins_updated",
      target_type: "device",
      target_id: String(did),
      details: { pin_count: dev.pins.length },
      ip: req.ip || null,
    });
    pushConfigToDevice(dev);
    res.json(deviceEditorView(dev));
  });

  app.get("/api/admin/devices", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const list = Array.from(devices.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(deviceFullView);
    res.json(list);
  });

  app.get("/api/admin/devices/discovered", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    try {
      const items = deps.listDiscoveredDevices ? deps.listDiscoveredDevices() : [];
      res.json({ discovered: items, total: items.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[Devices] Abruf erkannter Geräte fehlgeschlagen:", err);
      res.status(500).json({ detail: `Erkannte Geräte konnten nicht abgerufen werden: ${msg}`, discovered: [], total: 0 });
    }
  });

  app.post("/api/admin/devices/:did/duplicate", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    const src = devices.get(did);
    if (!src) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    if (!deps.duplicateDeviceRecord) {
      res.status(501).json({ detail: "Duplizieren wird aktuell nicht unterstützt." });
      return;
    }
    const rawName = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 60) : "";
    const copy = deps.duplicateDeviceRecord(src, rawName || `${src.name} (Kopie)`.slice(0, 60));
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.duplicated",
      target_type: "device",
      target_id: String(copy.id),
      details: { source_device_id: src.id, name: copy.name },
      ip: req.ip || null,
    });
    refreshHub();
    res.status(201).json({ ok: true, device: deviceFullView(copy) });
  });

  app.get("/api/admin/devices/:did", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const devBundles = Array.from(bundles.values())
      .filter((b) => b.device_id === did)
      .map((b) => bundleView(b, 2));
    res.json({ device: deviceFullView(dev), bundles: devBundles });
  });

  app.patch("/api/admin/devices/:did", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }

    if (req.body?.device_role !== undefined || req.body?.macropad_user_id !== undefined) {
      if (dev.kind !== "microcontroller") {
        res.status(422).json({
          detail: "Die Unterscheidung zwischen Macropad und Microcontroller gilt nur für Mikrocontroller-Geräte.",
          code: "INVALID_DEVICE_KIND",
        });
        return;
      }
      const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id, dev);
      if (!roleCheck.ok) {
        res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
        return;
      }
      dev.device_role = roleCheck.deviceRole;
      dev.device_type = roleCheck.deviceRole === "macropad" ? "macropad" : "microcontroller";
      dev.macropad_user_id = roleCheck.macropadUserId;
      dev.studio_legacy_unscoped = false;
      if (roleCheck.deviceRole === "macropad") {
        if (!dev.capabilities.includes("macropad")) dev.capabilities.push("macropad");
      } else {
        dev.capabilities = dev.capabilities.filter((c) => c !== "macropad");
      }
    }

    if (req.body?.name !== undefined) {
      const nextName = String(req.body.name).trim().slice(0, 60);
      if (!nextName) {
        res.status(400).json({ detail: "Gerätename darf nicht leer sein." });
        return;
      }
      dev.name = nextName;
    }

    if (req.body?.group_id !== undefined || req.body?.secondary_group_id !== undefined) {
      const nextPrimary = req.body?.group_id !== undefined ? req.body.group_id : dev.group_id;
      const nextSec = req.body?.secondary_group_id !== undefined ? req.body.secondary_group_id : dev.secondary_group_id;
      const parsed = parseGroupPair(nextPrimary, nextSec);
      if (!parsed.ok) {
        res.status(400).json({ detail: parsed.detail });
        return;
      }
      dev.group_id = parsed.groupId;
      dev.secondary_group_id = parsed.secondaryGroupId;
      for (const b of bundles.values()) {
        if (b.device_id === did) b.group_id = parsed.groupId;
      }
    }

    if (req.body?.connection_type !== undefined) {
      const nextConn = String(req.body.connection_type) as ConnectionType;
      if (dev.kind === "microcontroller" && !dev.supported_protocols.includes(nextConn as HardwareProtocol)) {
        res.status(422).json({ detail: `${dev.model} unterstützt das Protokoll „${nextConn}“ nicht.` });
        return;
      }
      dev.connection_type = nextConn;
      dev.address_type = inferAddressType(nextConn);
    }

    if (req.body?.address !== undefined) {
      const nextAddr = String(req.body.address).trim().slice(0, 120);
      if (!nextAddr) {
        res.status(400).json({ detail: "Adresse darf nicht leer sein." });
        return;
      }
      const candidateDup = findDuplicateDevice({
        kind: dev.kind,
        connection_type: dev.connection_type,
        address: nextAddr,
        mac: req.body?.mac ? String(req.body.mac).trim() : dev.mac,
        connection:
          typeof req.body?.connection === "object"
            ? { ...dev.connection, ...req.body.connection }
            : dev.connection,
      });
      if (candidateDup && candidateDup.id !== dev.id) {
        sendDuplicateError(res, candidateDup, dev.connection_type, nextAddr);
        return;
      }
      dev.address = nextAddr;
      if (dev.kind === "ble") dev.ble_address = nextAddr;
      else dev.mac = req.body?.mac ? String(req.body.mac).trim() : dev.mac;
    }

    if (req.body?.connection && typeof req.body.connection === "object") {
      dev.connection = { ...dev.connection, ...req.body.connection };
    }
    dev.canonical_key = computeCanonicalDeviceKey({
      kind: dev.kind,
      connection_type: dev.connection_type,
      address: dev.address || dev.ble_address,
      mac: dev.mac,
      connection: dev.connection,
    });
    if (Array.isArray(req.body?.capabilities)) {
      const nextCaps = req.body.capabilities.map((c: unknown) => String(c));
      if (dev.kind === "microcontroller" && dev.device_role === "macropad" && !nextCaps.includes("macropad")) {
        nextCaps.push("macropad");
      }
      dev.capabilities = nextCaps;
    }
    if (req.body?.ble && typeof req.body.ble === "object" && dev.kind === "ble") {
      dev.ble = {
        plugin_id: String(req.body.ble.plugin_id || dev.ble?.plugin_id || "generic_gatt"),
        rssi: dev.ble?.rssi,
        services: Array.isArray(req.body.ble.services) ? req.body.ble.services : dev.ble?.services || [],
        notifications_enabled:
          req.body.ble.notifications_enabled !== undefined
            ? Boolean(req.body.ble.notifications_enabled)
            : dev.ble?.notifications_enabled,
        data_format: (req.body.ble.data_format || dev.ble?.data_format || "hex") as BleDataFormat,
        last_packet_hex: dev.ble?.last_packet_hex,
      };
      dev.ble_plugin = dev.ble.plugin_id;
    }
    if (req.body?.mcu && typeof req.body.mcu === "object" && dev.kind === "microcontroller") {
      dev.mcu = {
        architecture: dev.mcu?.architecture || dev.chip || "MCU",
        supported_protocols: dev.supported_protocols,
        sensors: Array.isArray(req.body.mcu.sensors) ? req.body.mcu.sensors : dev.mcu?.sensors || [],
        outputs: Array.isArray(req.body.mcu.outputs) ? req.body.mcu.outputs : dev.mcu?.outputs || [],
      };
    }

    pruneLayouts();
    saveStore();
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.updated",
      target_type: "device",
      target_id: String(did),
      details: {
        name: dev.name,
        connection_type: dev.connection_type,
        device_role: dev.device_role ?? null,
        macropad_user_id: dev.macropad_user_id ?? null,
      },
      ip: req.ip || null,
    });
    if (dev.kind === "microcontroller") pushConfigToDevice(dev);
    refreshHub();
    res.json({ ok: true, device: deviceFullView(dev) });
  });

  app.post("/api/admin/devices/:did/connect", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }

    const result = await comms.checkDeviceConnection(dev);
    if (!result.reachable) {
      const code = result.error_details?.code || "UNREACHABLE";
      const httpStatus =
        code === "NO_BLE_ADAPTER" ? 503 : code === "NOT_FOUND" || code === "SERIAL_UNAVAILABLE" ? 404 : 502;
      res.status(httpStatus).json({
        detail: result.error_details?.cause || "Verbindung fehlgeschlagen.",
        error_details: result.error_details || null,
        device: deviceFullView(dev),
      });
      return;
    }
    res.json({ ok: true, result, device: deviceFullView(dev) });
  });

  app.post("/api/admin/devices/reconnect", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const summary = await comms.runReconnectSweep({ force: true });
    res.json({ ok: true, ...summary, devices: Array.from(devices.values()).map(deviceFullView) });
  });

  app.post("/api/admin/devices/refresh", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const list = Array.from(devices.values()).sort((a, b) => a.name.localeCompare(b.name));
    let okCount = 0;
    let skippedCount = 0;
    const failed: Array<{ id: number; name: string; protocol: string; reason: string; code: string | null }> = [];
    for (const dev of list) {
      const protoLabel = String(dev.connection_type || dev.kind || "mcu").toUpperCase();
      if (dev.connection_type === "websocket" && dev.online) {
        okCount += 1;
        continue;
      }
      if (dev.connection_type === "websocket" && !dev.online) {
        skippedCount += 1;
        failed.push({
          id: dev.id,
          name: dev.name,
          protocol: protoLabel,
          reason: "Wartet auf eingehende WebSocket-Verbindung vom Gerät.",
          code: "WS_OFFLINE",
        });
        continue;
      }
      try {
        const check = await comms.checkDeviceConnection(dev);
        if (check.reachable) {
          okCount += 1;
        } else {
          failed.push({
            id: dev.id,
            name: dev.name,
            protocol: protoLabel,
            reason: check.error_details?.cause || "Gerät ist momentan nicht erreichbar.",
            code: check.error_details?.code || "UNREACHABLE",
          });
        }
      } catch (err) {
        failed.push({
          id: dev.id,
          name: dev.name,
          protocol: protoLabel,
          reason: err instanceof Error ? err.message : "Prüfung fehlgeschlagen.",
          code: "CHECK_ERROR",
        });
      }
    }
    const views = Array.from(devices.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(deviceFullView);
    const ovUsers = Array.from(users.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((u) => ({ id: u.id, name: u.name, role: u.role, active: u.active ? 1 : 0 }));
    const ovGroups = Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name));
    res.json({
      ok: failed.length === 0,
      total: list.length,
      ok_count: okCount,
      failed_count: failed.length,
      skipped_count: skippedCount,
      failed,
      refreshed_at: new Date().toISOString(),
      devices: views,
      groups: ovGroups,
      users: ovUsers,
    });
  });

  app.post("/api/admin/devices/:did/health-check", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const result = await comms.checkDeviceConnection(dev);
    res.json({ ok: result.reachable, result, device: deviceFullView(dev) });
  });

  app.get("/api/admin/devices/:did/logs", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    if (!devices.has(did)) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 10));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    if (deps.listDeviceLogs) {
      const page = deps.listDeviceLogs(did, { limit, offset });
      res.json({ ...page, max_per_device: 100 });
      return;
    }
    const all = comms.logs.filter((l) => l.device_id === did).slice(0, 100);
    const sliced = all.slice(offset, offset + limit);
    res.json({
      logs: sliced,
      total: all.length,
      limit,
      offset,
      has_more: offset + sliced.length < all.length,
      max_per_device: 100,
    });
  });

  app.post("/api/admin/devices/:did/disconnect", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const sock = deviceSockets.get(did);
    if (sock) {
      try {
        sock.close(4000);
      } catch {
        // ignore
      }
      deviceSockets.delete(did);
    }
    if (dev.kind === "ble") {
      comms.releaseBleConnection(did);
      disconnectBleDevice(isTestInstance, dev.ble_address || dev.address);
    }
    dev.online = false;
    dev.status = "offline";
    dev.connectivity_status = "offline";
    dev.offline_since = new Date().toISOString();
    saveStore();
    bus.publish("device.offline", { id: did });
    for (const b of bundles.values()) {
      if (b.device_id === did) publishBundle(b.id);
    }
    res.json({ ok: true, device: deviceFullView(dev) });
  });

  app.post("/api/admin/devices/:did/ble/read", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev || dev.kind !== "ble") {
      res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
      return;
    }
    const serviceUuid = String(req.body?.service_uuid || "");
    const charUuid = String(req.body?.characteristic_uuid || "");
    const fmt = (req.body?.data_format || dev.ble?.data_format || "hex") as BleDataFormat;
    const r = await readBleCharacteristic(isTestInstance, dev.address, serviceUuid, charUuid, getBleAdapter());
    if (!r.ok) {
      res.status(502).json({ detail: r.error });
      return;
    }
    const decoded = decodeBleValue(r.hex || "00", fmt);
    res.json({ ok: true, hex: r.hex, decoded, format: fmt });
  });

  app.post("/api/admin/devices/:did/ble/write", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev || dev.kind !== "ble") {
      res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
      return;
    }
    const serviceUuid = String(req.body?.service_uuid || "");
    const charUuid = String(req.body?.characteristic_uuid || "");
    const fmt = (req.body?.data_format || dev.ble?.data_format || "hex") as BleDataFormat;
    const hex = encodeBleValue(req.body?.value ?? "", fmt);
    const r = await writeBleCharacteristic(isTestInstance, dev.address, serviceUuid, charUuid, hex, fmt, getBleAdapter());
    if (!r.ok) {
      res.status(502).json({ detail: r.error });
      return;
    }
    dev.ble_last_hex = hex;
    if (dev.ble) dev.ble.last_packet_hex = hex;
    saveStore();
    res.json({ ok: true, hex });
  });

  app.post("/api/admin/devices/:did/token", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    if (!devices.has(did)) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const token = issueDeviceToken(did);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.token_issued",
      target_type: "device",
      target_id: String(did),
      ip: req.ip || null,
    });
    res.json({ token });
  });

  app.post("/api/admin/devices/:did/revoke", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    const dev = devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    dev.token_revoked = true;
    dev.allow_tokenless = false;
    dev.online = false;
    dev.status = "offline";
    dev.offline_since = dev.offline_since || new Date().toISOString();
    saveStore();
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.token_revoked",
      target_type: "device",
      target_id: String(did),
      ip: req.ip || null,
    });
    const sock = deviceSockets.get(did);
    if (sock) {
      try {
        sock.close(4001);
      } catch {
        // ignore
      }
      deviceSockets.delete(did);
    }
    bus.publish("device.offline", { id: did });
    for (const b of bundles.values()) {
      if (b.device_id === did) publishBundle(b.id);
    }
    res.json({ ok: true });
  });

  app.delete("/api/admin/devices/:did", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const did = Number(req.params.did);
    if (!deleteDeviceById(did)) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.deleted",
      target_type: "device",
      target_id: String(did),
      ip: req.ip || null,
    });
    res.json({ ok: true });
  });
}
