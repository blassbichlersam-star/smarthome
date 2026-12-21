import type { Express, Request, Response } from "express";
import type { HardwareProtocol } from "../boards.js";
import { NEED, validOptions, type BundleType } from "../bundles.js";
import { inferAddressType, type ConnectionType } from "../devices.js";
import {
  listIntegrationCatalog,
  probeThirdPartyHttpDevice,
  scanZigbeeCoordinators,
  type ThirdPartyEcosystem,
} from "../integrations.js";
import type { Device, Store, User } from "../store.js";

export interface IntegrationRouteDeps {
  requireAdmin: (req: Request, res: Response) => User | null;
  unassignedGroupId: number;
  parseGroupPair: (
    primaryRaw: unknown,
    secondaryRaw: unknown,
  ) => { ok: true; groupId: number; secondaryGroupId: number | null } | { ok: false; detail: string };
  findDuplicateDevice: Store["findDuplicateDevice"];
  sendDuplicateError: (res: Response, dup: Device, connType: string, address: string) => void;
  createDevice: Store["createDevice"];
  createBundle: Store["createBundle"];
  checkDeviceConnection: (dev: Device) => Promise<unknown>;
  listMqttDiscovered: () => unknown[];
  deviceFullView: (dev: Device) => unknown;
  refreshHub: () => void;
  appendAudit: (entry: {
    user_id: number;
    username: string;
    action: string;
    target_type?: string;
    target_id?: string;
    details?: Record<string, unknown>;
  }) => void;
}

export function registerIntegrationRoutes(app: Express, deps: IntegrationRouteDeps): void {
  const {
    requireAdmin,
    unassignedGroupId,
    parseGroupPair,
    findDuplicateDevice,
    sendDuplicateError,
    createDevice,
    createBundle,
    checkDeviceConnection,
    listMqttDiscovered,
    deviceFullView,
    refreshHub,
    appendAudit,
  } = deps;

  app.get("/api/integrations/catalog", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({ catalog: listIntegrationCatalog() });
  });

  app.post("/api/admin/integrations/probe", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const ecosystem = String(req.body?.ecosystem || "") as ThirdPartyEcosystem;
    const target = String(req.body?.target || "").trim();
    if (!ecosystem || !target) {
      res.status(400).json({ detail: "Ökosystem und Host/URL erforderlich." });
      return;
    }
    const probe = await probeThirdPartyHttpDevice(ecosystem, target);
    res.status(probe.ok ? 200 : 502).json(probe);
  });

  app.post("/api/admin/integrations/zigbee/scan", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({
      ...scanZigbeeCoordinators(),
      mqtt_discovered: listMqttDiscovered(),
    });
  });

  app.post("/api/admin/integrations/import", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name || "").trim().slice(0, 60);
    const ecosystem = String(req.body?.ecosystem || "http");
    const connType = (
      req.body?.connection_type || (ecosystem === "zigbee2mqtt" || ecosystem === "sonoff" ? "mqtt" : "http")
    ) as ConnectionType;
    const address = String(req.body?.address || "").trim();
    const bundleType = (req.body?.bundle_type || "switch") as BundleType;
    const grpCheck = parseGroupPair(req.body?.group_id ?? unassignedGroupId, req.body?.secondary_group_id);
    if (!name || !address || !grpCheck.ok || !(bundleType in NEED)) {
      res.status(400).json({
        detail: !grpCheck.ok ? grpCheck.detail : "Name, Adresse und gültiger Gerätetyp sind erforderlich.",
      });
      return;
    }
    const dup = findDuplicateDevice({
      kind: "microcontroller",
      connection_type: connType,
      address,
      mac: req.body?.mac ? String(req.body.mac) : undefined,
      connection: {
        http_endpoint: connType === "http" ? address : undefined,
        mqtt_topic: connType === "mqtt" ? address : undefined,
      },
    });
    if (dup) {
      sendDuplicateError(res, dup, connType, address);
      return;
    }
    const dev = createDevice({
      name,
      kind: "microcontroller",
      device_type: "microcontroller",
      manufacturer: String(req.body?.manufacturer || ecosystem.toUpperCase()),
      model: String(req.body?.model || ecosystem),
      connection_type: connType,
      status: "unknown",
      connectivity_status: "unknown",
      online: false,
      group_id: grpCheck.groupId,
      secondary_group_id: grpCheck.secondaryGroupId,
      address,
      address_type: inferAddressType(connType),
      capabilities: [ecosystem, bundleType],
      supported_protocols: [connType as HardwareProtocol],
      connection: {
        http_endpoint: connType === "http" ? address : undefined,
        mqtt_topic: connType === "mqtt" ? address : undefined,
      },
      board_id: "esp32-devkit-30",
      variant: "a",
      pins: [],
      mac: req.body?.mac ? String(req.body.mac) : undefined,
    });
    const pins = Array.from({ length: NEED[bundleType] }, (_, i) => i + 1);
    const bundle = createBundle({
      device_id: dev.id,
      group_id: dev.group_id,
      name,
      type: bundleType,
      pins,
      options: validOptions(bundleType, req.body?.options || {}),
    });
    const health = await checkDeviceConnection(dev);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "integration.imported",
      target_type: "device",
      target_id: String(dev.id),
      details: { ecosystem },
    });
    refreshHub();
    res.status(201).json({ device: deviceFullView(dev), bundle_id: bundle.id, health_check: health });
  });
}
