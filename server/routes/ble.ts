import type { Express, Request, Response } from "express";
import {
  findTestBlePeripheral,
  scanRealBluetooth,
  scanRealBluetoothAsync,
  testBridge,
} from "../adapters.js";
import {
  BLE_PLUGINS,
  detectBleProfile,
  isRandomMacPlugin,
  listBlePlugins,
} from "../ble.js";
import type { BundleType } from "../bundles.js";
import type { DeviceCommsManager } from "../comms.js";
import {
  normalizeMac,
  type BleDataFormat,
  type BleServiceConfig,
  type DeviceType,
} from "../devices.js";
import type { Device, Store, User } from "../store.js";

export interface BleRouteDeps {
  isTestInstance: boolean;
  unassignedGroupId: number;
  getBleConfig: () => Store["bleConfig"];
  setBleConfig: (next: Store["bleConfig"]) => void;
  getBleStatus: () => Store["bleStatus"];
  setBleStatus: (next: Store["bleStatus"]) => void;
  bleDiscovered: Store["bleDiscovered"];
  bleIgnored: Store["bleIgnored"];
  comms: Pick<
    DeviceCommsManager,
    "enforceBlePoolLimit" | "getHeldBleConnections" | "checkDeviceConnection"
  >;
  requireAdmin: (req: Request, res: Response) => User | null;
  parseGroupPair: (
    primaryRaw: unknown,
    secondaryRaw: unknown,
  ) => { ok: true; groupId: number; secondaryGroupId: number | null } | { ok: false; detail: string };
  findDuplicateDevice: Store["findDuplicateDevice"];
  sendDuplicateError: (res: Response, dup: Device, connType: string, address: string) => void;
  createDevice: Store["createDevice"];
  createBundle: Store["createBundle"];
  rebindBleAddress: Store["rebindBleAddress"];
  deleteDeviceById: (did: number) => boolean;
  clearBleDiscoveryAndIgnoreFor: (address?: string | null) => void;
  safeDecodeURIComponent: (raw: string) => string;
  deviceFullView: (dev: Device) => unknown;
  saveStore: () => void;
  refreshHub: () => void;
  appendAudit: (entry: {
    user_id: number;
    username: string;
    action: string;
    target_type?: string;
    target_id?: string;
    details?: Record<string, unknown>;
    ip?: string | null;
  }) => void;
}

export function registerBleRoutes(app: Express, deps: BleRouteDeps): void {
  const {
    isTestInstance,
    unassignedGroupId,
    getBleConfig,
    setBleConfig,
    getBleStatus,
    setBleStatus,
    bleDiscovered,
    bleIgnored,
    comms,
    requireAdmin,
    parseGroupPair,
    findDuplicateDevice,
    sendDuplicateError,
    createDevice,
    createBundle,
    rebindBleAddress,
    deleteDeviceById,
    clearBleDiscoveryAndIgnoreFor,
    safeDecodeURIComponent,
    deviceFullView,
    saveStore,
    refreshHub,
    appendAudit,
  } = deps;

  function findBleDiscovered(address: string) {
    const norm = normalizeMac(address);
    const low = address.trim().toLowerCase();
    for (const [key, item] of bleDiscovered.entries()) {
      if (key.toLowerCase() === low || (norm && normalizeMac(key) === norm)) return item;
    }
    return undefined;
  }

  function createBleDeviceRecord(input: {
    name: string;
    address: string;
    ble_name?: string;
    plugin_id: string;
    group_id: number;
    secondary_group_id: number | null;
    device_type?: DeviceType;
    manufacturer?: string;
    model?: string;
    rssi?: number;
    services?: BleServiceConfig[];
    data_format?: BleDataFormat;
    notifications_enabled?: boolean;
    bundle_type?: BundleType;
    capabilities?: string[];
    online?: boolean;
  }) {
    const plugin = BLE_PLUGINS[input.plugin_id] || BLE_PLUGINS.generic_gatt;
    const services = input.services?.length ? input.services : plugin.default_services;
    const deviceType = input.device_type || plugin.device_type;
    const bundleType: BundleType =
      input.bundle_type ||
      (deviceType === "ble_light"
        ? "rgb"
        : deviceType === "ble_temp_humidity" || deviceType === "ble_thermometer" || deviceType === "ble_sensor"
          ? "sensor"
          : deviceType === "ble_motion" || deviceType === "ble_contact" || deviceType === "ble_button"
            ? "button"
            : plugin.bundle);

    const notificationsEnabled = input.notifications_enabled ?? true;
    const advertisedName = (input.ble_name || "").trim() || undefined;
    const dev = createDevice({
      name: input.name,
      kind: "ble",
      device_type: deviceType,
      manufacturer: input.manufacturer || plugin.manufacturer,
      model: input.model || plugin.label,
      connection_type: "ble",
      status: input.online ? "online" : "unknown",
      connectivity_status: input.online ? "online" : "unknown",
      online: Boolean(input.online),
      offline_since: undefined,
      no_status_feedback: !notificationsEnabled,
      warning_fingerprint: !notificationsEnabled
        ? `no_status_feedback:ble:${plugin.id}:notifications_disabled`
        : null,
      group_id: input.group_id,
      secondary_group_id: input.secondary_group_id,
      address: input.address,
      address_type: "ble_mac",
      capabilities: input.capabilities?.length ? input.capabilities : plugin.capabilities(),
      supported_protocols: ["ble"],
      connection: {},
      ble: {
        plugin_id: plugin.id,
        advertised_name: advertisedName,
        rssi: input.rssi,
        services,
        notifications_enabled: notificationsEnabled,
        data_format: input.data_format || services[0]?.characteristics[0]?.data_format || "hex",
      },
      board_id: "ble-device",
      variant: "a",
      pins: [],
      chip: plugin.label,
      mac: input.address,
      ble_address: input.address,
      ble_plugin: plugin.id,
      ble_name: advertisedName,
      last_seen: input.online ? new Date().toISOString() : undefined,
    });

    const bundle = createBundle({
      device_id: dev.id,
      group_id: input.group_id,
      name: input.name,
      type: bundleType,
      pins: bundleType === "rgb" ? [1, 2, 3] : bundleType === "rgbw" ? [1, 2, 3, 4] : [1],
      options: bundleType === "rgb" || bundleType === "rgbw" ? { order: "RGB" } : {},
      assumed: !notificationsEnabled,
    });
    clearBleDiscoveryAndIgnoreFor(input.address);
    saveStore();
    refreshHub();
    return { dev, bundle };
  }

  async function runBleDiscoveryScan(activeScan = true, durationOverride?: number) {
    const cfg = getBleConfig();
    const scanDuration =
      durationOverride && Number.isFinite(durationOverride)
        ? Math.max(2, Math.min(30, Math.round(durationOverride)))
        : cfg.duration_s || 6;
    const hw = activeScan
      ? await scanRealBluetoothAsync(cfg.adapter, scanDuration)
      : scanRealBluetooth(cfg.adapter);
    const adverts = [...hw.items];

    if (isTestInstance) {
      for (const p of testBridge.blePeripherals.values()) {
        if (p.fault_mode !== "disconnect") {
          adverts.push(p);
        }
      }
    }

    const heldDeviceIds = new Set(comms.getHeldBleConnections().map((h) => h.device_id));
    const ignoredSet = new Set<string>();
    for (const ign of bleIgnored.values()) {
      ignoredSet.add(ign.toLowerCase());
      const nm = normalizeMac(ign);
      if (nm) ignoredSet.add(nm);
    }

    bleDiscovered.clear();
    let alreadyAddedCount = 0;

    type ScannedBleItem = {
      address: string;
      name: string;
      rssi: number;
      plugin: string;
      plugin_label: string;
      device_type: DeviceType;
      manufacturer: string;
      confidence: "high" | "medium" | "low";
      ambiguous: boolean;
      reason: string;
      candidates: Array<{ id: string; label: string; device_type: DeviceType }>;
      already_added: boolean;
      existing_device_id: number | null;
      connected: boolean;
      ignored: boolean;
      service_uuids: string[];
      services: BleServiceConfig[];
    };
    const allDevices: ScannedBleItem[] = [];
    const seenKeys = new Set<string>();

    for (const adv of adverts) {
      const normAddr = normalizeMac(adv.address);
      const key = normAddr || adv.address;
      if (seenKeys.has(key.toLowerCase())) continue;
      seenKeys.add(key.toLowerCase());

      const detection = detectBleProfile(adv);
      const plugin = detection.plugin;
      const bridgeItem = isTestInstance ? findTestBlePeripheral(adv.address) : undefined;
      const advName = String(adv.name || "").trim();

      let existingDev = findDuplicateDevice({
        kind: "ble",
        connection_type: "ble",
        address: key,
        mac: key,
        plugin_id: plugin.id,
        ble_name: advName && advName.toUpperCase() !== key.toUpperCase() ? advName : undefined,
      });

      if (existingDev && isRandomMacPlugin(existingDev.ble?.plugin_id || existingDev.ble_plugin)) {
        if (normAddr && normalizeMac(existingDev.address) !== normAddr) {
          existingDev = rebindBleAddress(existingDev.id, normAddr, advName || existingDev.ble_name) || existingDev;
        }
      }

      const isAdded = Boolean(existingDev);
      const isIgnored =
        ignoredSet.has(adv.address.toLowerCase()) || (Boolean(normAddr) && ignoredSet.has(normAddr));
      const isConnected = existingDev
        ? existingDev.online || heldDeviceIds.has(existingDev.id) || Boolean(bridgeItem?.connected)
        : Boolean(bridgeItem?.connected);

      const item: ScannedBleItem = {
        address: key,
        name: adv.name || key,
        rssi: adv.rssi,
        plugin: plugin.id,
        plugin_label: plugin.label,
        device_type: bridgeItem?.device_type || plugin.device_type,
        manufacturer: bridgeItem?.manufacturer || plugin.manufacturer,
        confidence: detection.confidence,
        ambiguous: detection.ambiguous,
        reason: detection.reason,
        candidates: detection.candidates,
        already_added: isAdded,
        existing_device_id: existingDev?.id ?? null,
        connected: isConnected,
        ignored: isIgnored,
        service_uuids: adv.service_uuids || [],
        services: bridgeItem?.services?.length ? bridgeItem.services : plugin.default_services,
      };
      allDevices.push(item);

      if (isAdded) {
        alreadyAddedCount++;
        continue;
      }
      if (isIgnored) continue;

      bleDiscovered.set(key, {
        address: key,
        name: item.name,
        rssi: item.rssi,
        plugin: item.plugin,
        plugin_label: item.plugin_label,
        device_type: item.device_type,
        manufacturer: item.manufacturer,
        confidence: item.confidence,
        ambiguous: item.ambiguous,
        reason: item.reason,
        candidates: item.candidates,
        service_uuids: item.service_uuids,
        services: item.services,
      });
    }

    const sortScanned = <T extends { plugin: string; name: string; address: string; rssi: number }>(
      list: T[],
    ): T[] =>
      list.sort((a, b) => {
        const aKnown = a.plugin !== "generic_gatt" ? 1 : 0;
        const bKnown = b.plugin !== "generic_gatt" ? 1 : 0;
        if (aKnown !== bKnown) return bKnown - aKnown;
        const aNamed = a.name && a.name !== a.address ? 1 : 0;
        const bNamed = b.name && b.name !== b.address ? 1 : 0;
        if (aNamed !== bNamed) return bNamed - aNamed;
        return (b.rssi ?? -99) - (a.rssi ?? -99);
      });

    const discovered = sortScanned(Array.from(bleDiscovered.values()));
    sortScanned(allDevices);

    const status = hw.available || isTestInstance ? "idle" : "no_bluetooth";
    setBleStatus(status);
    return {
      available: hw.available || (isTestInstance && testBridge.blePeripherals.size > 0),
      status,
      reason: !hw.available && !isTestInstance ? hw.reason : undefined,
      already_added_count: alreadyAddedCount,
      discovered,
      all_devices: allDevices,
      plugins: listBlePlugins().map((p) => ({
        id: p.id,
        label: p.label,
        manufacturer: p.manufacturer,
        device_type: p.device_type,
        bundle: p.bundle,
      })),
    };
  }

  app.get("/api/ble/config", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json(getBleConfig());
  });

  app.put("/api/ble/config", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const current = getBleConfig();
    const maxConn = Number(req.body?.max_connections ?? current.max_connections ?? 5);
    const holdMs = Number(req.body?.hold_ms ?? current.hold_ms ?? 3_600_000);
    const durSec = Number(req.body?.duration_s ?? current.duration_s ?? 6);
    const next: Store["bleConfig"] = {
      enabled: Boolean(req.body?.enabled ?? current.enabled),
      interval_s: Math.max(5, Number(req.body?.interval_s ?? current.interval_s)),
      duration_s: Math.max(2, Math.min(30, Number.isFinite(durSec) ? Math.round(durSec) : 6)),
      adapter: String(req.body?.adapter ?? current.adapter),
      max_connections: Math.max(1, Math.min(20, Number.isFinite(maxConn) ? Math.round(maxConn) : 5)),
      hold_ms: Math.max(0, Math.min(86_400_000, Number.isFinite(holdMs) ? Math.round(holdMs) : 3_600_000)),
      test_keepalive: Boolean(req.body?.test_keepalive ?? current.test_keepalive),
    };
    setBleConfig(next);
    saveStore();
    comms.enforceBlePoolLimit();
    res.json(next);
  });

  app.get("/api/ble/status", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const cfg = getBleConfig();
    const hw = scanRealBluetooth(cfg.adapter);
    setBleStatus(hw.available || isTestInstance ? "idle" : "no_bluetooth");
    res.json({
      status: getBleStatus(),
      adapter_available: hw.available,
      reason: hw.reason || null,
      plugins: listBlePlugins().map((p) => ({
        id: p.id,
        label: p.label,
        manufacturer: p.manufacturer,
        device_type: p.device_type,
        bundle: p.bundle,
        capabilities: p.capabilities(),
      })),
      discovered_count: bleDiscovered.size,
      max_connections: cfg.max_connections,
      hold_ms: cfg.hold_ms,
      duration_s: cfg.duration_s,
      held_connections: comms.getHeldBleConnections(),
    });
  });

  app.get("/api/discovery/ble", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const dur = req.query?.duration_s !== undefined ? Number(req.query.duration_s) : undefined;
    res.json(await runBleDiscoveryScan(true, dur));
  });

  app.post("/api/ble/scan", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const dur = req.body?.duration_s !== undefined ? Number(req.body.duration_s) : undefined;
    const result = await runBleDiscoveryScan(true, dur);
    res.json({
      ...result,
      message:
        result.discovered.length > 0
          ? `${result.discovered.length} neue(s) BLE-Gerät(e) gefunden (${result.all_devices.length} kompatible Geräte insgesamt).`
          : result.reason
            ? result.reason
            : result.already_added_count > 0
              ? `Keine neuen BLE-Geräte gefunden (${result.already_added_count} bereits hinzugefügte(s) Gerät(e) erkannt).`
              : "Keine neuen BLE-Geräte gefunden.",
    });
  });

  app.get("/api/ble/discovered", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json(Array.from(bleDiscovered.values()));
  });

  app.post("/api/ble/probe", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const address = String(req.body?.address || "").trim();
    const pluginId = String(req.body?.plugin_id || "");
    const disc = findBleDiscovered(address);
    const bridgeItem = isTestInstance ? findTestBlePeripheral(address) : undefined;
    const detection = detectBleProfile({
      address,
      name: disc?.name || req.body?.name || null,
      rssi: disc?.rssi ?? -65,
      service_uuids: disc?.service_uuids,
    });
    const plugin =
      (pluginId && BLE_PLUGINS[pluginId]) || (disc && BLE_PLUGINS[disc.plugin]) || detection.plugin;

    if (bridgeItem?.fault_mode === "disconnect" || bridgeItem?.fault_mode === "timeout") {
      res.status(502).json({ detail: "BLE-Verbindung beim Abfragen der GATT-Dienste fehlgeschlagen." });
      return;
    }

    const services: BleServiceConfig[] = bridgeItem?.services?.length
      ? bridgeItem.services
      : disc?.services?.length
        ? disc.services
        : plugin.default_services;

    res.json({
      address,
      plugin_id: plugin.id,
      plugin_label: plugin.label,
      device_type: bridgeItem?.device_type || disc?.device_type || plugin.device_type,
      manufacturer: bridgeItem?.manufacturer || disc?.manufacturer || plugin.manufacturer,
      confidence: disc?.confidence || detection.confidence,
      ambiguous: disc?.ambiguous ?? detection.ambiguous,
      candidates: disc?.candidates || detection.candidates,
      capabilities: plugin.capabilities(),
      services,
    });
  });

  app.post("/api/devices/ble", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const rawAddr = String(req.body?.address ?? "").trim().slice(0, 60);
    const address = normalizeMac(rawAddr) || rawAddr;
    const name = String(req.body?.name ?? "").trim().slice(0, 60);
    if (!address || !name) {
      res.status(422).json({ detail: "Gerätename und BLE-Adresse (MAC/UUID) sind erforderlich." });
      return;
    }
    const grpCheck = parseGroupPair(req.body?.group_id, req.body?.secondary_group_id);
    if (!grpCheck.ok) {
      res.status(400).json({ detail: grpCheck.detail });
      return;
    }

    const disc = findBleDiscovered(address);
    const bridgeItem = isTestInstance ? findTestBlePeripheral(address) : undefined;
    const pluginId = String(req.body?.plugin_id || disc?.plugin || "generic_gatt");
    const advName = String(
      req.body?.ble_name || disc?.name || bridgeItem?.name || (isRandomMacPlugin(pluginId) ? name : ""),
    ).trim();
    const bleName = advName && advName.toUpperCase() !== address.toUpperCase() ? advName : undefined;

    const dup = findDuplicateDevice({
      kind: "ble",
      connection_type: "ble",
      address,
      mac: address,
      plugin_id: pluginId,
      ble_name: bleName,
    });
    if (dup) {
      sendDuplicateError(res, dup, "ble", address);
      return;
    }

    const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
    const usePluginServices = Boolean(req.body?.plugin_id && disc && req.body.plugin_id !== disc.plugin);
    const { dev, bundle } = createBleDeviceRecord({
      name,
      address,
      ble_name: bleName,
      plugin_id: plugin.id,
      group_id: grpCheck.groupId,
      secondary_group_id: grpCheck.secondaryGroupId,
      device_type: req.body?.device_type || (usePluginServices ? plugin.device_type : undefined),
      manufacturer: req.body?.manufacturer || (usePluginServices ? plugin.manufacturer : disc?.manufacturer),
      model: req.body?.model,
      rssi: disc?.rssi ?? bridgeItem?.rssi,
      services: Array.isArray(req.body?.services)
        ? req.body.services
        : usePluginServices
          ? plugin.default_services
          : disc?.services,
      data_format: req.body?.data_format,
      notifications_enabled: req.body?.notifications_enabled,
      bundle_type: req.body?.bundle_type,
      capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities : undefined,
      online: false,
    });

    const healthCheck = await comms.checkDeviceConnection(dev);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.created",
      target_type: "device",
      target_id: String(dev.id),
      details: { kind: "ble", plugin_id: plugin.id },
      ip: req.ip || null,
    });
    res.status(201).json({ device: deviceFullView(dev), bundle_id: bundle.id, health_check: healthCheck });
  });

  app.post("/api/devices/ble/batch", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const rawItems = Array.isArray(req.body?.items)
      ? req.body.items
      : Array.isArray(req.body?.devices)
        ? req.body.devices
        : [];
    if (rawItems.length === 0) {
      res.status(422).json({ detail: "Mindestens ein BLE-Gerät zur Auswahl angeben." });
      return;
    }
    const defaultGroupId = req.body?.default_group_id ?? req.body?.group_id ?? unassignedGroupId;

    const created: Array<{ device: unknown; bundle_id: number; health_check: unknown }> = [];
    const skipped: Array<{ address: string; name?: string; existing_device_id?: number; reason: string }> = [];
    const errors: Array<{ address: string; reason: string }> = [];

    for (const raw of rawItems as Array<Record<string, unknown>>) {
      const rawAddr = String(raw?.address ?? "").trim().slice(0, 60);
      const address = normalizeMac(rawAddr) || rawAddr;
      const disc = address ? findBleDiscovered(address) : undefined;
      const bridgeItem = isTestInstance && address ? findTestBlePeripheral(address) : undefined;
      const name = String(raw?.name ?? disc?.name ?? bridgeItem?.name ?? address).trim().slice(0, 60);
      if (!address || !name) {
        errors.push({ address: rawAddr || "unbekannt", reason: "Gerätename und BLE-Adresse erforderlich." });
        continue;
      }

      const grpCheck = parseGroupPair(raw?.group_id ?? defaultGroupId, raw?.secondary_group_id);
      if (!grpCheck.ok) {
        errors.push({ address, reason: grpCheck.detail });
        continue;
      }

      const requestedPluginId = String(raw?.plugin_id || disc?.plugin || "generic_gatt");
      const plugin = BLE_PLUGINS[requestedPluginId] || BLE_PLUGINS.generic_gatt;
      const advName = String(
        raw?.ble_name || disc?.name || bridgeItem?.name || (isRandomMacPlugin(plugin.id) ? name : ""),
      ).trim();
      const bleName = advName && advName.toUpperCase() !== address.toUpperCase() ? advName : undefined;

      const dup = findDuplicateDevice({
        kind: "ble",
        connection_type: "ble",
        address,
        mac: address,
        plugin_id: plugin.id,
        ble_name: bleName,
      });
      if (dup) {
        skipped.push({
          address,
          name,
          existing_device_id: dup.id,
          reason: `Bereits als „${dup.name}“ (#${dup.id}) vorhanden.`,
        });
        continue;
      }

      let createdId: number | null = null;
      try {
        const usePluginServices = Boolean(raw?.plugin_id && disc && raw.plugin_id !== disc.plugin);
        const { dev, bundle } = createBleDeviceRecord({
          name,
          address,
          ble_name: bleName,
          plugin_id: plugin.id,
          group_id: grpCheck.groupId,
          secondary_group_id: grpCheck.secondaryGroupId,
          device_type:
            (raw?.device_type as DeviceType | undefined) || (usePluginServices ? plugin.device_type : undefined),
          manufacturer:
            (raw?.manufacturer as string | undefined) ||
            (usePluginServices ? plugin.manufacturer : disc?.manufacturer),
          rssi: disc?.rssi ?? bridgeItem?.rssi,
          services: Array.isArray(raw?.services)
            ? (raw.services as BleServiceConfig[])
            : usePluginServices
              ? plugin.default_services
              : disc?.services,
          notifications_enabled: raw?.notifications_enabled as boolean | undefined,
          online: false,
        });
        createdId = dev.id;
        const healthCheck = await comms.checkDeviceConnection(dev);
        appendAudit({
          user_id: admin.id,
          username: admin.name,
          action: "device.created",
          target_type: "device",
          target_id: String(dev.id),
          details: { kind: "ble", plugin_id: plugin.id, batch: true },
          ip: req.ip || null,
        });
        created.push({ device: deviceFullView(dev), bundle_id: bundle.id, health_check: healthCheck });
      } catch (err) {
        if (createdId !== null) {
          deleteDeviceById(createdId);
        }
        errors.push({
          address,
          reason: err instanceof Error ? err.message : "BLE-Gerät konnte nicht hinzugefügt werden.",
        });
      }
    }

    const statusCode = created.length > 0 ? 201 : skipped.length > 0 && errors.length === 0 ? 409 : 422;
    res.status(statusCode).json({
      ok: created.length > 0,
      created,
      added: created.map((c) => c.device),
      skipped,
      errors,
      message: `${created.length} BLE-Gerät(e) hinzugefügt${skipped.length ? `, ${skipped.length} übersprungen` : ""}${errors.length ? `, ${errors.length} fehlgeschlagen` : ""}.`,
    });
  });

  app.post("/api/ble/discovered/:address/add", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const address = safeDecodeURIComponent(String(req.params.address));
    const found = findBleDiscovered(address);
    if (!found) {
      res.status(404).json({ detail: "Gerät nicht (mehr) entdeckt." });
      return;
    }
    const grpCheck = parseGroupPair(req.body?.group_id ?? unassignedGroupId, req.body?.secondary_group_id);
    if (!grpCheck.ok) {
      res.status(400).json({ detail: grpCheck.detail });
      return;
    }
    const pluginId = String(req.body?.plugin_id || found.plugin || "generic_gatt");
    const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
    const advName = found.name && found.name.toUpperCase() !== found.address.toUpperCase() ? found.name : undefined;
    const dup = findDuplicateDevice({
      kind: "ble",
      connection_type: "ble",
      address: found.address,
      mac: found.address,
      plugin_id: plugin.id,
      ble_name: advName,
    });
    if (dup) {
      sendDuplicateError(res, dup, "ble", found.address);
      return;
    }
    const name = String(req.body?.name ?? found.name).trim().slice(0, 60) || found.name;
    const overrideServices = plugin.id !== found.plugin;
    const { dev, bundle } = createBleDeviceRecord({
      name,
      address: found.address,
      ble_name: advName,
      plugin_id: plugin.id,
      group_id: grpCheck.groupId,
      secondary_group_id: grpCheck.secondaryGroupId,
      device_type: overrideServices ? plugin.device_type : found.device_type,
      manufacturer: overrideServices ? plugin.manufacturer : found.manufacturer,
      rssi: found.rssi,
      services: overrideServices ? plugin.default_services : found.services,
      online: false,
    });
    await comms.checkDeviceConnection(dev);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "device.created",
      target_type: "device",
      target_id: String(dev.id),
      details: { kind: "ble", plugin_id: plugin.id },
      ip: req.ip || null,
    });
    res.json({ id: dev.id, bundle_id: bundle.id, device: deviceFullView(dev) });
  });

  app.post("/api/ble/discovered/:address/ignore", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const address = safeDecodeURIComponent(String(req.params.address));
    const norm = normalizeMac(address) || address;
    clearBleDiscoveryAndIgnoreFor(address);
    bleIgnored.add(norm);
    saveStore();
    res.json({ ok: true });
  });
}
