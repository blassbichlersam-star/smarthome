import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { WebSocket } from "ws";
import type { AutomationEngine } from "../automations.js";
import type { BoardDef } from "../boards.js";
import { CONTROL } from "../bundles.js";
import { normalizeMac, type ConnectionType, type DeviceRole } from "../devices.js";
import { normalizeMacropadController, validateMacropadConfig } from "../macropad.js";
import type { Device, Store, User } from "../store.js";

export interface MacropadPluginRouteDeps {
  store: Store;
  boards: Record<string, BoardDef>;
  automations: AutomationEngine;
  hub: { refresh: () => void };
  instanceMode: string;
  unassignedGroupId: number;
  maxPendingPairings: number;
  pendingDisconnectGraceMs: number;
  pendingDevicePairings: Map<string, any>;
  resolvedStudioPairings: Map<string, any>;
  macropadLogs: unknown[];
  macropadCommands: unknown[];
  macropadGlobalVars: Map<string, string | number | boolean>;
  sha256: (value: string) => string;
  safeTimingEqual: (a: string, b: string) => boolean;
  serializePendingPairing: (pairing: any) => Record<string, unknown>;
  pruneResolvedStudioPairings: () => void;
  broadcastAdminEvent: (payload: Record<string, unknown>) => number;
  requireMacropadPlugin: (req: Request, res: Response) => boolean;
  controllerView: (ctrl: any) => unknown;
  deviceFullView: (dev: Device) => unknown;
  parseDeviceRoleAndUser: (
    rawRole: unknown,
    rawUserId: unknown,
    existing?: Device,
  ) =>
    | { ok: true; deviceRole: DeviceRole; macropadUserId: number | null }
    | { ok: false; status: number; detail: string; code: string };
  createMicrocontrollerRecord: (input: {
    name: string;
    board_id: string;
    variant: string;
    group_id: number;
    secondary_group_id: number | null;
    connection_type: ConnectionType;
    address: string;
    mac?: string;
    connection?: Record<string, unknown>;
    device_role: DeviceRole;
    macropad_user_id: number | null;
    studio_legacy_unscoped: boolean;
    capabilities: string[];
    online: boolean;
  }) => { device: Device; token?: string };
  resolveMacropadExecutionUser: (
    dev: Device,
    opts?: { allowLegacyUnscoped?: boolean },
  ) => { ok: true; user: User | null } | { ok: false; code: string; message: string };
  executeMacropadEvent: (params: Record<string, unknown>) => Promise<{ ok: boolean; code?: string; [k: string]: unknown }>;
}

export function registerMacropadPluginRoutes(app: Express, deps: MacropadPluginRouteDeps): void {
  const {
    store,
    boards,
    automations,
    hub,
    instanceMode,
    unassignedGroupId,
    maxPendingPairings,
    pendingDisconnectGraceMs,
    pendingDevicePairings,
    resolvedStudioPairings,
    macropadLogs,
    macropadCommands,
    macropadGlobalVars,
    sha256,
    safeTimingEqual,
    serializePendingPairing,
    pruneResolvedStudioPairings,
    broadcastAdminEvent,
    requireMacropadPlugin,
    controllerView,
    deviceFullView,
    parseDeviceRoleAndUser,
    createMicrocontrollerRecord,
    resolveMacropadExecutionUser,
    executeMacropadEvent,
  } = deps;

  app.post("/api/plugins/macropad/pairing-request", (req: Request, res: Response) => {
    if (!store.isMacropadPluginEnabled()) {
      res.status(403).json({
        detail:
          "Das Macropad-Plugin ist auf diesem SmartHome-Server deaktiviert. Bitte aktiviere es zuerst unter Verwaltung → Einstellungen.",
        code: "MACROPAD_PLUGIN_DISABLED",
      });
      return;
    }
    if (!store.isMacropadDataTransferEnabled()) {
      res.status(403).json({
        detail:
          "Die Macropad-Datenübertragung zum Server ist deaktiviert. Bitte aktiviere sie zuerst unter Einstellungen → Macropad & Service.",
        code: "MACROPAD_DATA_TRANSFER_DISABLED",
      });
      return;
    }

    const remoteIp = String(req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
    const name = String(req.body?.name || "Macropad Studio").trim().slice(0, 60) || "Macropad Studio";
    const controllerId = String(req.body?.controller_id || "").trim().slice(0, 80);
    const boardId = String(req.body?.board_id || "").trim().slice(0, 60);
    const chip = String(req.body?.chip || boardId || "Macropad Studio").trim().slice(0, 40) || "Macropad Studio";

    if (pendingDevicePairings.size >= maxPendingPairings) {
      let evicted = false;
      for (const [k, p] of pendingDevicePairings.entries()) {
        if (p.kind === "macropad_studio" || !p.ws || p.ws.readyState !== WebSocket.OPEN) {
          if (p.disconnect_timer) clearTimeout(p.disconnect_timer);
          pendingDevicePairings.delete(k);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        res.status(429).json({ detail: "Zu viele offene Verbindungsanfragen. Bitte kurz warten." });
        return;
      }
    }

    let existingStudio: any;
    for (const p of pendingDevicePairings.values()) {
      if (p.kind === "macropad_studio" && p.remote_ip === remoteIp && p.controller_id === controllerId) {
        existingStudio = p;
        break;
      }
    }

    const pairingSecret = crypto.randomBytes(24).toString("hex");
    const secretHash = sha256(pairingSecret);
    const nowIso = new Date().toISOString();
    let pairing: any;

    if (existingStudio) {
      if (existingStudio.disconnect_timer) clearTimeout(existingStudio.disconnect_timer);
      existingStudio.name = name;
      existingStudio.chip = chip;
      existingStudio.suggested_board_id = boardId || existingStudio.suggested_board_id;
      existingStudio.last_attempt_at = nowIso;
      existingStudio.secret_hash = secretHash;
      pairing = existingStudio;
    } else {
      const reqId = `pair_${crypto.randomBytes(6).toString("hex")}`;
      pairing = {
        id: reqId,
        kind: "macropad_studio",
        ws: null,
        remote_ip: remoteIp,
        chip,
        mac: "",
        fw: "Studio",
        proto: 2,
        controller_id: controllerId,
        name,
        auth_hint_device_id: null,
        token_supplied: Boolean(req.body?.token_supplied),
        token_reason: req.body?.token_supplied ? "plugin_key_mismatch" : "missing_plugin_key",
        matched_device_id: null,
        matched_device_name: null,
        suggested_board_id: boardId || "esp32-devkit-30",
        received_at: nowIso,
        last_attempt_at: nowIso,
        disconnect_timer: null,
        secret_hash: secretHash,
      };
      pendingDevicePairings.set(reqId, pairing);
    }

    pairing.disconnect_timer = setTimeout(() => {
      const cur = pendingDevicePairings.get(pairing.id);
      if (cur) {
        pendingDevicePairings.delete(pairing.id);
        broadcastAdminEvent({
          type: "device_pairing_resolved",
          request_id: pairing.id,
          outcome: "expired",
        });
      }
    }, pendingDisconnectGraceMs);
    pairing.disconnect_timer.unref?.();

    const notified = broadcastAdminEvent({
      type: "device_pairing_request",
      request: serializePendingPairing(pairing),
    });
    console.info(
      `[Pairing] Neue Studio-Anfrage ${pairing.id} (${pairing.name}, ip=${remoteIp}) -> Admins per WS: ${notified}`,
    );

    res.status(202).json({
      ok: true,
      pending_approval: true,
      request_id: pairing.id,
      pairing_secret: pairingSecret,
      message: "Verbindungsanfrage gesendet. Bitte auf der SmartHome-Website als Administrator auf „Annehmen“ klicken.",
    });
  });

  app.get("/api/plugins/macropad/pairing-status/:reqId", (req: Request, res: Response) => {
    const reqId = String(req.params.reqId || "").trim();
    const secret = String(req.headers["x-pairing-secret"] || req.query?.secret || "").trim();
    if (!reqId || !secret) {
      res.status(401).json({ detail: "Pairing-Secret fehlt." });
      return;
    }
    const secretHash = sha256(secret);

    const pending = pendingDevicePairings.get(reqId);
    if (pending && pending.kind === "macropad_studio" && pending.secret_hash && safeTimingEqual(pending.secret_hash, secretHash)) {
      res.json({ status: "pending", request_id: reqId });
      return;
    }

    pruneResolvedStudioPairings();
    const resolved = resolvedStudioPairings.get(reqId);
    if (resolved && safeTimingEqual(resolved.secret_hash, secretHash)) {
      resolvedStudioPairings.delete(reqId);
      res.json({
        status: resolved.status,
        request_id: reqId,
        plugin_key: resolved.plugin_key || null,
        message: resolved.message || null,
      });
      return;
    }

    res.status(404).json({ status: "expired", detail: "Anfrage nicht gefunden oder abgelaufen." });
  });

  app.get("/api/plugins/macropad/status", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    res.json({
      ok: true,
      enabled: true,
      data_transfer_enabled: store.isMacropadDataTransferEnabled(),
      instanceMode,
      controllers_count: store.macropads.size,
    });
  });

  app.get("/api/plugins/macropad/targets", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    const groups = Array.from(store.groups.values()).map((g) => ({ id: g.id, name: g.name }));
    const bundles = Array.from(store.bundles.values())
      .filter((b) => CONTROL.has(b.type))
      .map((b) => {
        const dev = store.devices.get(b.device_id);
        const grp = store.groups.get(b.group_id);
        const writeSvc = dev?.ble?.services?.find((s) =>
          s.characteristics?.some((c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse")),
        );
        const writeChar = writeSvc?.characteristics?.find(
          (c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse"),
        );
        const capabilities = {
          on: true,
          brightness: b.type === "dimmer" || b.type === "rgb" || b.type === "rgbw" || b.type === "fan",
          color: b.type === "rgb" || b.type === "rgbw",
          white: b.type === "rgbw",
          color_temp: false,
          target_temp: b.type === "thermostat",
          position: b.type === "cover",
          locked: b.type === "lock",
          speed: b.type === "fan",
          armed: b.type === "alarm",
          volume: true,
          supported_properties: [
            "on",
            "volume",
            ...(b.type === "dimmer" || b.type === "rgb" || b.type === "rgbw" ? ["brightness"] : []),
            ...(b.type === "rgb" || b.type === "rgbw" ? ["color"] : []),
            ...(b.type === "rgbw" ? ["white"] : []),
            ...(b.type === "thermostat" ? ["target_temp", "mode"] : []),
            ...(b.type === "cover" ? ["position", "action"] : []),
            ...(b.type === "lock" ? ["locked"] : []),
            ...(b.type === "fan" ? ["speed"] : []),
            ...(b.type === "alarm" ? ["armed", "mode"] : []),
          ],
        };
        return {
          id: b.id,
          name: b.name,
          type: b.type,
          group_id: b.group_id,
          group_name: grp?.name || "Unzugeordnet",
          device_id: b.device_id,
          device_name: dev?.name || "",
          device_kind: dev?.kind || "microcontroller",
          device_connection_type: dev?.connection_type || null,
          device_status: dev?.status || "unknown",
          address: dev?.address || dev?.ble_address || "",
          ble_plugin: dev?.ble?.plugin_id || dev?.ble_plugin || null,
          ble_service_uuid: writeSvc?.uuid || null,
          ble_char_uuid: writeChar?.uuid || null,
          online: Boolean(dev?.online),
          state: b.state,
          options: b.options,
          capabilities,
        };
      });
    const scenes = automations.listScenes().map((s) => ({
      id: s.id,
      name: s.name,
      action_count: Array.isArray(s.actions) ? s.actions.length : 0,
    }));
    res.json({ groups, bundles, scenes });
  });

  app.get("/api/plugins/macropad/controllers", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    res.json({
      controllers: Array.from(store.macropads.values()).map(controllerView),
      logs: macropadLogs.slice(0, 40),
      commands: macropadCommands.slice(0, 40),
    });
  });

  app.get("/api/plugins/macropad/commands", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    res.json({ commands: macropadCommands.slice(0, 80) });
  });

  app.get("/api/plugins/macropad/variables", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    res.json({
      variables: Object.fromEntries(macropadGlobalVars.entries()),
    });
  });

  app.put("/api/plugins/macropad/variables", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    const incoming = req.body?.variables;
    if (incoming && typeof incoming === "object") {
      for (const [k, v] of Object.entries(incoming as Record<string, string | number | boolean>)) {
        macropadGlobalVars.set(String(k), v);
      }
    }
    res.json({ ok: true, variables: Object.fromEntries(macropadGlobalVars.entries()) });
  });

  app.post("/api/plugins/macropad/controllers/sync", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    if (!store.isMacropadDataTransferEnabled()) {
      res.status(403).json({
        detail:
          "Die Macropad-Datenübertragung zum Server ist deaktiviert. Bitte aktiviere sie zuerst unter Einstellungen → Macropad & Service.",
        code: "MACROPAD_DATA_TRANSFER_DISABLED",
      });
      return;
    }
    const rawCtrl = req.body?.controller ?? req.body;
    const existing = rawCtrl?.id ? store.macropads.get(String(rawCtrl.id)) : undefined;
    const normalized = normalizeMacropadController({
      ...existing,
      ...rawCtrl,
      plugin_connected: true,
      last_sync_at: new Date().toISOString(),
    });

    const board = boards[normalized.board_id] || boards["esp32-devkit-30"];
    if (board) {
      const val = validateMacropadConfig(board, normalized.variant, normalized);
      if (!val.valid && req.body?.skip_pin_validation !== true) {
        res.status(422).json({
          detail: val.errors[0] || "Ungültige Pin-Konfiguration für Macropad.",
          errors: val.errors,
          warnings: val.warnings,
        });
        return;
      }
    }

    let targetDev =
      (normalized.smarthome_device_id ? store.devices.get(normalized.smarthome_device_id) : undefined) ||
      (existing?.smarthome_device_id ? store.devices.get(existing.smarthome_device_id) : undefined);

    let roleOverride: { deviceRole: DeviceRole; macropadUserId: number | null } | null = null;
    if (req.body?.device_role !== undefined || req.body?.macropad_user_id !== undefined) {
      const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id, targetDev);
      if (!roleCheck.ok) {
        res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
        return;
      }
      roleOverride = { deviceRole: roleCheck.deviceRole, macropadUserId: roleCheck.macropadUserId };
    }

    const requestedGroupId = Number(req.body?.group_id);
    const groupId = Number.isInteger(requestedGroupId) && store.groups.has(requestedGroupId) ? requestedGroupId : unassignedGroupId;

    let issuedToken: string | undefined;
    if (!targetDev) {
      const macVal = normalized.smarthome_mac ? normalizeMac(normalized.smarthome_mac) || normalized.smarthome_mac : undefined;
      const addrVal = `macropad:${normalized.id}`;
      const dup = store.findDuplicateDevice({
        kind: "microcontroller",
        connection_type: "websocket",
        address: addrVal,
        mac: macVal,
      });
      if (dup) {
        targetDev = dup;
      } else if (board) {
        const createdRec = createMicrocontrollerRecord({
          name: normalized.name,
          board_id: board.id,
          variant: board.variants.some((v) => v.id === normalized.variant) ? normalized.variant : board.variants[0]?.id || "a",
          group_id: groupId,
          secondary_group_id: null,
          connection_type: "websocket",
          address: addrVal,
          mac: macVal,
          device_role: roleOverride ? roleOverride.deviceRole : "macropad",
          macropad_user_id: roleOverride ? roleOverride.macropadUserId : null,
          studio_legacy_unscoped: !(roleOverride && roleOverride.macropadUserId != null),
          capabilities: ["macropad", "button", "encoder", "gpio"],
          online: false,
        });
        targetDev = createdRec.device;
        issuedToken = createdRec.token;
      }
    }

    if (targetDev) {
      targetDev.name = normalized.name;
      if (roleOverride) {
        targetDev.device_role = roleOverride.deviceRole;
        targetDev.device_type = roleOverride.deviceRole === "macropad" ? "macropad" : "microcontroller";
        targetDev.macropad_user_id = roleOverride.macropadUserId;
        targetDev.studio_legacy_unscoped = false;
      }
      if ((targetDev.device_role || "macropad") === "macropad" && !targetDev.capabilities.includes("macropad")) {
        targetDev.capabilities.push("macropad");
      }
      normalized.smarthome_device_id = targetDev.id;
      if (!issuedToken && (req.body?.rotate_token || !targetDev.token_hash || targetDev.token_revoked)) {
        issuedToken = store.issueDeviceToken(targetDev.id);
      }
    }

    store.macropads.set(normalized.id, normalized);
    store.save();
    hub.refresh();

    res.json({
      ok: true,
      controller: controllerView(normalized),
      device: targetDev ? deviceFullView(targetDev) : null,
      device_token: issuedToken || null,
      ws_path: "/ws/device",
    });
  });

  app.delete("/api/plugins/macropad/controllers/:id", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    const id = String(req.params.id);
    const existing = store.macropads.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Controller nicht gefunden." });
      return;
    }
    store.macropads.delete(id);
    store.save();
    res.json({ ok: true });
  });

  app.post("/api/plugins/macropad/controllers/:id/trigger", async (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    if (!store.isMacropadDataTransferEnabled()) {
      res.status(403).json({
        ok: false,
        detail:
          "Die Macropad-Datenübertragung zum Server ist deaktiviert. Bitte aktiviere sie zuerst unter Einstellungen → Macropad & Service.",
        code: "MACROPAD_DATA_TRANSFER_DISABLED",
        executed: [],
      });
      return;
    }
    const id = String(req.params.id);
    const controlId = String(req.body?.control_id || "").trim();
    const trigger = String(req.body?.trigger || "click").trim();
    const steps = req.body?.steps !== undefined ? Number(req.body.steps) : 1;
    if (!controlId) {
      res.status(400).json({ detail: "control_id ist erforderlich." });
      return;
    }
    const ctrl = store.macropads.get(id);
    const linkedDev = ctrl?.smarthome_device_id ? store.devices.get(ctrl.smarthome_device_id) : undefined;
    let execUser: User | null = null;
    if (linkedDev) {
      const userRes = resolveMacropadExecutionUser(linkedDev, { allowLegacyUnscoped: true });
      if (!userRes.ok) {
        res.status(403).json({
          ok: false,
          code: userRes.code,
          detail: userRes.message,
          message: userRes.message,
          executed: [],
        });
        return;
      }
      execUser = userRes.user;
    }
    const profileIndex = req.body?.profile_index !== undefined ? Number(req.body.profile_index) : undefined;
    const result = await executeMacropadEvent({
      controllerId: id,
      execUser,
      controlId,
      trigger,
      steps,
      profileIndex,
      cmdId: req.body?.cmd_id ? String(req.body.cmd_id) : undefined,
      bundleIdOverride: req.body?.bundle_id ? Number(req.body.bundle_id) : undefined,
      valueOverride: req.body?.value && typeof req.body.value === "object" ? req.body.value : undefined,
      source: "http",
    });
    res.status(result.ok ? 200 : result.code === "PERMISSION_DENIED" ? 403 : 400).json(result);
  });

  app.get("/api/plugins/macropad/logs", (req: Request, res: Response) => {
    if (!requireMacropadPlugin(req, res)) return;
    res.json({ logs: macropadLogs.slice(0, 60) });
  });
}
