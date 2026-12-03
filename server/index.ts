import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import cookieParser from "cookie-parser";
import express, { Request, Response, NextFunction } from "express";
import { WebSocketServer, WebSocket } from "ws";
import {
  connectServerBleDevice,
  probeTcpEndpoint,
  readServerBleGatt,
  scanLocalNetworkMcus,
  scanRealBluetooth,
  scanRealBluetoothActive,
  scanRealSerialPorts,
  writeServerBleGatt,
} from "./adapters.js";
import {
  BLE_PLUGINS,
  decodeBleValue,
  encodeBleValue,
  matchPlugin,
  STANDARD_GATT_PROFILES,
} from "./ble.js";
import { FUNCTIONS, HardwareProtocol, loadBoards, PinAssignment, validatePins } from "./boards.js";
import { BundleType, clean, CONTROL, NEED, toPins, validOptions } from "./bundles.js";
import {
  BleDataFormat,
  BleServiceConfig,
  connectionTypesForBoard,
  ConnectionType,
  DeviceType,
  inferAddressType,
} from "./devices.js";
import { generateMicrocontrollerFirmware, listFirmwareBins, resolveFirmwareBinPath } from "./firmware.js";
import { bus, FIRMWARE_VARIANTS, flashJobs } from "./flasher.js";
import {
  Bundle,
  Device,
  hashPassword,
  LEVELS,
  PermLevelName,
  PermLevelNum,
  SESSION_TTL_SECONDS,
  sha256,
  store,
  UNASSIGNED_GROUP_ID,
  User,
  verifyPassword,
} from "./store.js";

const PORT = Number(process.env.PORT || process.env.SMARTHOME_PORT || 3000);
const RAW_HTTPS_PORT = process.env.SMARTHOME_HTTPS_PORT;
const HTTPS_PORT =
  RAW_HTTPS_PORT === "0" || RAW_HTTPS_PORT === "false"
    ? 0
    : RAW_HTTPS_PORT !== undefined && RAW_HTTPS_PORT !== ""
      ? Number(RAW_HTTPS_PORT)
      : PORT === 3000
        ? 3443
        : 0;
const HOST = process.env.SMARTHOME_HOST || "0.0.0.0";
let activeHttpsPort: number | null = null;

const boards = loadBoards();

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

function isAllowedOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (req.headers["sec-fetch-site"] === "same-origin") return true;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }

  const xfHost = req.headers["x-forwarded-host"];
  const host = req.headers.host || "";
  const candidates = [
    ...(typeof xfHost === "string" ? xfHost.split(",") : []),
    ...(host ? [host] : []),
  ]
    .map((s) => s.trim())
    .filter(Boolean);

  if (candidates.includes(originHost)) return true;

  const referer = req.headers.referer;
  if (referer) {
    try {
      if (new URL(referer).host === originHost) return true;
    } catch {
      // ignore invalid referer
    }
  }

  if (/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) && originHost.endsWith(".run.app")) {
    return true;
  }
  return false;
}

function isHttpsRequest(req: Request): boolean {
  const xfProto = req.headers["x-forwarded-proto"];
  if (typeof xfProto === "string" && xfProto.split(",")[0].trim() === "https") return true;
  if (typeof req.headers.origin === "string" && req.headers.origin.startsWith("https://")) return true;
  return req.secure;
}

function setSessionCookie(req: Request, res: Response, rawToken: string) {
  if (isHttpsRequest(req)) {
    res.setHeader(
      "Set-Cookie",
      `sid=${encodeURIComponent(rawToken)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; SameSite=None; Secure; Partitioned`,
    );
  } else {
    res.cookie("sid", rawToken, {
      httpOnly: true,
      sameSite: "lax",
      maxAge: SESSION_TTL_SECONDS * 1000,
      path: "/",
    });
  }
}

function clearSessionCookie(req: Request, res: Response) {
  if (isHttpsRequest(req)) {
    res.setHeader(
      "Set-Cookie",
      "sid=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure; Partitioned",
    );
  } else {
    res.clearCookie("sid", { path: "/" });
  }
}

app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    if (!isAllowedOrigin(req)) {
      res.status(403).json({ detail: "Ungültiger Ursprung." });
      return;
    }
  }
  if (req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
});

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

function extractSessionToken(req: Request): string | undefined {
  if (req.cookies?.sid) return String(req.cookies.sid);
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  if (typeof req.query?.token === "string" && req.query.token) {
    return req.query.token;
  }
  return undefined;
}

function getAuthUser(req: Request): User | null {
  const found = store.userForSession(extractSessionToken(req));
  return found ? found.user : null;
}

function requireAuth(req: Request, res: Response): User | null {
  const user = getAuthUser(req);
  if (!user) {
    res.status(401).json({ detail: "Bitte anmelden." });
    return null;
  }
  return user;
}

function requireAdmin(req: Request, res: Response): User | null {
  const user = requireAuth(req, res);
  if (!user) return null;
  if (user.role !== "admin") {
    res.status(403).json({ detail: "Nur für Administratoren." });
    return null;
  }
  return user;
}

function checkRateLimit(ip: string, userKey: string): number {
  const now = Date.now() / 1000;
  const wIp = store.fails.get(`ip:${ip}`);
  const wUser = store.fails.get(`user:${userKey}`);
  const waitIp = wIp && wIp.lockedUntil > now ? Math.ceil(wIp.lockedUntil - now) : 0;
  const waitUser = wUser && wUser.lockedUntil > now ? Math.ceil(wUser.lockedUntil - now) : 0;
  return Math.max(waitIp, waitUser);
}

function recordFail(key: string, threshold: number) {
  if (store.fails.size > 10000) store.fails.clear();
  const now = Date.now() / 1000;
  const entry = store.fails.get(key) || { count: 0, lockedUntil: 0, lastAt: 0 };
  if (now - entry.lastAt > 3600) entry.count = 0;
  entry.count += 1;
  entry.lastAt = now;
  if (entry.count >= threshold) {
    entry.lockedUntil = now + Math.min(2 ** (entry.count - threshold + 1), 900);
  }
  store.fails.set(key, entry);
}

function bundleView(b: Bundle, lv: PermLevelNum) {
  const dev = store.devices.get(b.device_id);
  const online = dev ? dev.online : false;
  return {
    id: b.id,
    name: b.name,
    type: b.type,
    group_id: b.group_id,
    secondary_group_id: dev?.secondary_group_id ?? null,
    device_id: b.device_id,
    device_name: dev?.name || "",
    device_type: dev?.device_type || "microcontroller",
    state: b.state,
    options: b.options,
    online,
    offline_since: !online && dev?.offline_since ? dev.offline_since : null,
    can_control: lv >= 2,
    assumed: Boolean(b.assumed || dev?.kind === "ble"),
    last_hex: b.last_hex || null,
  };
}

function deviceEditorView(d: Device) {
  return {
    id: d.id,
    device_uid: d.device_uid,
    name: d.name,
    kind: d.kind,
    device_type: d.device_type,
    manufacturer: d.manufacturer,
    model: d.model,
    board_id: d.board_id,
    variant: d.variant,
    connection_type: d.connection_type,
    address: d.address,
    address_type: d.address_type,
    group_id: d.group_id,
    secondary_group_id: d.secondary_group_id,
    supported_protocols: d.supported_protocols,
    pins: d.pins,
  };
}

function deviceFullView(d: Device) {
  const grp = store.groups.get(d.group_id)?.name || "Unzugeordnet";
  const secGrp = d.secondary_group_id ? store.groups.get(d.secondary_group_id)?.name || null : null;
  return {
    id: d.id,
    device_uid: d.device_uid,
    name: d.name,
    kind: d.kind,
    device_type: d.device_type,
    manufacturer: d.manufacturer,
    model: d.model,
    connection_type: d.connection_type,
    status: d.status || (d.online ? "online" : "offline"),
    online: d.online,
    offline_since: !d.online && d.offline_since ? d.offline_since : null,
    error_message: d.error_message || null,
    group_id: d.group_id,
    group_name: grp,
    secondary_group_id: d.secondary_group_id,
    secondary_group_name: secGrp,
    address: d.address || d.mac || d.ble_address || "",
    address_type: d.address_type,
    capabilities: d.capabilities || [],
    supported_protocols: d.supported_protocols || [],
    connection: d.connection || {},
    ble: d.ble || null,
    mcu: d.mcu || null,
    board_id: d.board_id,
    variant: d.variant,
    chip: d.chip || boards[d.board_id]?.chip || (d.kind === "ble" ? "BLE" : "MCU"),
    mac: d.mac || d.ble_address || d.address || "",
    fw_version: d.fw_version || "1.0.0",
    token_revoked: Boolean(d.token_revoked),
    has_token: Boolean(d.token_hash),
    last_seen: d.last_seen || null,
    grp,
    pins: d.pins,
    ble_plugin: d.ble_plugin || null,
    ble_last_hex: d.ble_last_hex || null,
  };
}

// --- WebSocket UI Hub (/ws/ui) & Device Sockets (/ws/device) ---
const deviceSockets = new Map<number, WebSocket>();

function sendToDevice(deviceId: number, payload: unknown): boolean {
  const ws = deviceSockets.get(deviceId);
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function pushConfigToDevice(dev: Device) {
  const pins = dev.pins.map((p) => ({
    pin: p.gpio,
    mode:
      p.function === "pwm_out"
        ? "pwm"
        : p.function === "digital_out"
          ? "out"
          : p.function === "adc"
            ? "adc"
            : p.function === "button"
              ? "in_pullup"
              : "in",
  }));
  sendToDevice(dev.id, { t: "config", rev: Math.floor(Date.now() / 1000), pins });
}

interface UiClient {
  ws: WebSocket;
  uid: number;
}

class Hub {
  clients: UiClient[] = [];

  add(ws: WebSocket, uid: number): UiClient {
    const c = { ws, uid };
    this.clients.push(c);
    return c;
  }

  remove(c: UiClient) {
    this.clients = this.clients.filter((x) => x !== c);
  }

  send(c: UiClient, msg: unknown) {
    if (c.ws.readyState === WebSocket.OPEN) {
      try {
        c.ws.send(JSON.stringify(msg));
      } catch {
        this.remove(c);
      }
    }
  }

  snapshot(c: UiClient) {
    const user = store.users.get(c.uid);
    if (!user || !user.active) {
      this.remove(c);
      try {
        c.ws.close(4401);
      } catch {
        // ignore
      }
      return;
    }
    const items = [];
    for (const b of store.bundles.values()) {
      const lv = store.getLevelForBundle(user, b);
      if (lv >= 1) items.push(bundleView(b, lv));
    }
    this.send(c, { type: "snapshot", bundles: items });
  }

  refresh(uid?: number) {
    for (const c of [...this.clients]) {
      if (uid === undefined || c.uid === uid) {
        this.snapshot(c);
      }
    }
  }

  publish(bundleId: number) {
    const b = store.bundles.get(bundleId);
    if (!b) return;
    for (const c of [...this.clients]) {
      const user = store.users.get(c.uid);
      const lv = store.getLevelForBundle(user, b);
      if (lv >= 1) {
        this.send(c, { type: "state", bundle: bundleView(b, lv) });
      }
    }
  }
}

const hub = new Hub();

function applyBundleToDevice(b: Bundle) {
  const dev = store.devices.get(b.device_id);
  if (!dev) return;

  if (dev.kind === "ble") {
    const pluginId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
    const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
    const fmt = dev.ble?.data_format || "hex";
    const encoded = plugin.encode(b.state, fmt);
    const hexStr = encoded.packetsHex.join(" | ");
    b.assumed = !(dev.ble?.notifications_enabled);
    b.last_hex = hexStr;
    dev.ble_last_hex = hexStr;
    if (dev.ble) {
      dev.ble.last_packet_hex = hexStr;
      let targetCharUuid = "";
      for (const svc of dev.ble.services || []) {
        const writable = svc.characteristics.find(
          (c) => c.properties.includes("write") || c.properties.includes("writeWithoutResponse"),
        );
        if (writable && encoded.packetsHex[0]) {
          writable.value_hex = encoded.packetsHex[0];
          targetCharUuid = writable.uuid;
          break;
        }
      }
      if (targetCharUuid && encoded.packetsHex[0] && /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(dev.address)) {
        writeServerBleGatt(dev.address, targetCharUuid, encoded.packetsHex[0]).catch(() => {});
      }
    }
    store.save();
    return;
  }

  const pins = toPins(b.type, b.pins, b.options, b.state);
  const current = store.pinStates.get(b.device_id) || {};
  store.pinStates.set(b.device_id, { ...current, ...pins });
  sendToDevice(b.device_id, {
    t: "set",
    bundle: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
    fade_ms: b.options.fade_ms ?? 0,
  });
  store.save();
}

function setBundleState(b: Bundle, value: unknown) {
  const dev = store.devices.get(b.device_id);
  const online = dev ? dev.online : false;
  const nextState = clean(b.type, value, b.state);
  if (!online && store.settings.get("buffer_offline") !== "1") {
    throw new Error("Gerät ist offline.");
  }
  b.state = nextState;
  if (online) {
    applyBundleToDevice(b);
  } else {
    store.save();
  }
}

// --- Auth & Initial Setup Routes ---
app.get("/api/auth/config", (_req: Request, res: Response) => {
  res.json({
    setupRequired: store.users.size === 0,
    httpsEnabled: activeHttpsPort !== null,
    httpsPort: activeHttpsPort,
  });
});

app.post("/api/setup", (req: Request, res: Response) => {
  if (store.users.size > 0) {
    res.status(403).json({ detail: "Ersteinrichtung bereits abgeschlossen." });
    return;
  }
  const name = String(req.body?.name ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (name.length < 1 || name.length > 40 || password.length < 10 || password.length > 256) {
    res.status(400).json({ detail: "Benutzername (1–40 Zeichen) und Passwort (mindestens 10 Zeichen) erforderlich." });
    return;
  }
  const admin = store.createUser(name, password, "admin");
  const { rawToken, csrfToken } = store.createSession(admin.id);
  setSessionCookie(req, res, rawToken);
  res.status(201).json({
    ok: true,
    token: rawToken,
    user: { id: admin.id, name: admin.name, role: admin.role },
    csrf_token: csrfToken,
  });
});

app.post("/api/login", (req: Request, res: Response) => {
  const name = String(req.body?.name ?? "").trim();
  const password = String(req.body?.password ?? "");
  const ip = req.ip || "unknown";
  const userKey = name.toLowerCase();

  const wait = checkRateLimit(ip, userKey);
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ detail: `Zu viele Versuche. Bitte in ${wait} s erneut versuchen.` });
    return;
  }

  const user = store.findUserByName(name);
  if (!user || !user.active || !verifyPassword(password, user.pwHash)) {
    recordFail(`ip:${ip}`, 15);
    recordFail(`user:${userKey}`, 5);
    res.status(401).json({ detail: "Name oder Passwort falsch." });
    return;
  }

  store.fails.delete(`user:${userKey}`);
  const { rawToken, csrfToken } = store.createSession(user.id);
  setSessionCookie(req, res, rawToken);
  res.json({ ok: true, token: rawToken, user: { id: user.id, name: user.name, role: user.role }, csrf_token: csrfToken });
});

app.post("/api/logout", (req: Request, res: Response) => {
  const sid = extractSessionToken(req);
  if (sid) store.sessions.delete(sha256(sid));
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get("/api/me", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  res.json({
    id: user.id,
    name: user.name,
    role: user.role,
    groups: store.groupsForUser(user),
  });
});

app.post("/api/auth/password", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const cur = String(req.body?.current_password ?? "");
  const nextPw = String(req.body?.new_password ?? "");
  if (!verifyPassword(cur, user.pwHash)) {
    res.status(400).json({ detail: "Das aktuelle Passwort ist falsch." });
    return;
  }
  if (nextPw.length < 10 || nextPw.length > 256) {
    res.status(400).json({ detail: "Neues Passwort muss mindestens 10 Zeichen lang sein." });
    return;
  }
  user.pwHash = hashPassword(nextPw);
  store.endSessionsForUser(user.id);
  store.save();
  clearSessionCookie(req, res);
  hub.refresh(user.id);
  res.json({ ok: true });
});

// --- Dashboards & Shared Group Layouts ---
app.get("/api/groups/:gid/dashboard", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const gid = Number(req.params.gid);
  const g = store.groups.get(gid);
  const lv = store.getLevel(user, gid);
  if (!g || lv < 1) {
    res.status(403).json({ detail: "Kein Zugriff auf diese Gruppe." });
    return;
  }
  const bundles = store.bundlesForGroup(gid).map((b) => bundleView(b, store.getLevelForBundle(user, b)));
  const layout = store.layouts.get(gid) ?? [];
  res.json({
    group: { id: g.id, name: g.name, level: lv },
    bundles,
    layout,
  });
});

app.put("/api/groups/:gid/layout", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const gid = Number(req.params.gid);
  if (!store.groups.has(gid)) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  const widgets = Array.isArray(req.body?.widgets) ? req.body.widgets : [];
  const out = [];
  const seen = new Set<number>();

  for (const w of widgets) {
    const it = {
      bundle_id: Number(w?.bundle_id),
      x: Number(w?.x),
      y: Number(w?.y),
      w: Number(w?.w),
      h: Number(w?.h),
      label: String(w?.label ?? "").slice(0, 60),
    };
    if (
      !Number.isInteger(it.bundle_id) ||
      !Number.isInteger(it.x) ||
      !Number.isInteger(it.y) ||
      !Number.isInteger(it.w) ||
      !Number.isInteger(it.h)
    ) {
      res.status(400).json({ detail: "Ungültiges Layout." });
      return;
    }
    if (
      seen.has(it.bundle_id) ||
      it.w < 1 ||
      it.w > 12 ||
      it.h < 1 ||
      it.h > 6 ||
      it.x < 0 ||
      it.y < 0 ||
      it.x + it.w > 12
    ) {
      res.status(400).json({ detail: "Ungültige Position oder Größe." });
      return;
    }
    const b = store.bundles.get(it.bundle_id);
    if (!b || !store.getBundleGroupIds(b).includes(gid)) {
      res.status(400).json({ detail: "Bundle gehört nicht zu dieser Gruppe." });
      return;
    }
    seen.add(it.bundle_id);
    out.push(it);
  }
  store.layouts.set(gid, out);
  store.save();
  res.json({ ok: true });
});

// --- Hardware Profiles Catalog ---
app.get("/api/hardware/profiles", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const boardProfiles = Object.values(boards).map((b) => ({
    id: b.id,
    name: b.name,
    chip: b.chip,
    manufacturer: b.manufacturer || "Generisch",
    architecture: b.architecture || b.chip,
    supported_protocols: b.supported_protocols || [],
    connection_types: connectionTypesForBoard(b),
    verified: b.verified,
    variants: b.variants,
  }));
  const blePlugins = Object.values(BLE_PLUGINS).map((p) => ({
    id: p.id,
    label: p.label,
    manufacturer: p.manufacturer,
    device_type: p.device_type,
    bundle: p.bundle,
    capabilities: p.capabilities(),
    default_services: p.default_services,
  }));
  res.json({
    boards: boardProfiles,
    ble_plugins: blePlugins,
    gatt_profiles: STANDARD_GATT_PROFILES,
    ble_data_formats: ["utf8", "hex", "uint8", "int16le", "uint16le", "float32le", "json"],
  });
});

// --- Admin Overview & User/Group Management ---
app.get("/api/admin/overview", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const users = Array.from(store.users.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => {
      const levels: Record<number, number> = {};
      for (const g of store.groups.values()) {
        const lv = store.perms.get(`${u.id}:${g.id}`);
        if (lv) levels[g.id] = lv;
      }
      return { id: u.id, name: u.name, role: u.role, active: u.active ? 1 : 0, levels };
    });

  const groups = Array.from(store.groups.values()).sort((a, b) => a.name.localeCompare(b.name));
  const devices = Array.from(store.devices.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(deviceFullView);
  const bundles = Array.from(store.bundles.values()).map((b) => {
    const dev = store.devices.get(b.device_id);
    return {
      id: b.id,
      name: b.name,
      type: b.type,
      pins: b.pins,
      options: b.options,
      group_id: b.group_id,
      secondary_group_id: dev?.secondary_group_id ?? null,
      device_id: b.device_id,
      state: b.state,
      assumed: Boolean(b.assumed),
      last_hex: b.last_hex || null,
    };
  });

  res.json({
    users,
    groups,
    devices,
    bundles,
    settings: { buffer_offline: store.settings.get("buffer_offline") === "1" },
  });
});

app.post("/api/admin/users", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.body?.name ?? "").trim();
  const pw = String(req.body?.password ?? "");
  const role = req.body?.role ?? "user";
  if (name.length < 1 || name.length > 40 || pw.length < 10 || (role !== "user" && role !== "admin")) {
    res.status(400).json({ detail: "Name 1–40 Zeichen, Passwort mindestens 10 Zeichen." });
    return;
  }
  if (store.findUserByName(name)) {
    res.status(409).json({ detail: "Name ist schon vergeben." });
    return;
  }
  const u = store.createUser(name, pw, role);
  res.json({ id: u.id });
});

app.patch("/api/admin/users/:uid", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const uid = Number(req.params.uid);
  const target = store.users.get(uid);
  if (!target) {
    res.status(404).json({ detail: "Benutzer nicht gefunden." });
    return;
  }
  const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
  const nextRole = req.body?.role !== undefined ? req.body.role : target.role;
  const nextActive = req.body?.active !== undefined ? Boolean(req.body.active) : target.active;

  if (nextName.length < 1 || nextName.length > 40) {
    res.status(400).json({ detail: "Name: 1–40 Zeichen." });
    return;
  }
  if (nextRole !== "admin" && nextRole !== "user") {
    res.status(400).json({ detail: "Ungültige Rolle." });
    return;
  }
  const existing = store.findUserByName(nextName);
  if (existing && existing.id !== uid) {
    res.status(409).json({ detail: "Name ist schon vergeben." });
    return;
  }
  if (target.role === "admin" && target.active && (nextRole !== "admin" || !nextActive)) {
    if (store.countActiveAdmins(uid) === 0) {
      res.status(400).json({ detail: "Der letzte aktive Administrator kann nicht deaktiviert oder herabgestuft werden." });
      return;
    }
  }

  target.name = nextName;
  target.role = nextRole;
  target.active = nextActive;
  store.save();

  if (!nextActive || nextRole !== "admin") {
    store.endSessionsForUser(uid);
    hub.refresh(uid);
  }
  res.json({ ok: true });
});

app.post("/api/admin/users/:uid/password", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const uid = Number(req.params.uid);
  const target = store.users.get(uid);
  if (!target) {
    res.status(404).json({ detail: "Benutzer nicht gefunden." });
    return;
  }
  const pw = String(req.body?.password ?? "");
  if (pw.length < 10 || pw.length > 256) {
    res.status(400).json({ detail: "Passwort muss mindestens 10 Zeichen lang sein." });
    return;
  }
  target.pwHash = hashPassword(pw);
  store.endSessionsForUser(uid);
  store.save();
  hub.refresh(uid);
  res.json({ ok: true });
});

app.delete("/api/admin/users/:uid", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const uid = Number(req.params.uid);
  const target = store.users.get(uid);
  if (!target) {
    res.status(404).json({ detail: "Benutzer nicht gefunden." });
    return;
  }
  if (target.role === "admin" && target.active && store.countActiveAdmins(uid) === 0) {
    res.status(400).json({ detail: "Der letzte aktive Administrator kann nicht gelöscht werden." });
    return;
  }
  store.endSessionsForUser(uid);
  store.users.delete(uid);
  for (const key of Array.from(store.perms.keys())) {
    if (key.startsWith(`${uid}:`)) store.perms.delete(key);
  }
  store.save();
  hub.refresh(uid);
  res.json({ ok: true });
});

app.put("/api/admin/users/:uid/permissions", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const uid = Number(req.params.uid);
  const target = store.users.get(uid);
  if (!target) {
    res.status(404).json({ detail: "Benutzer nicht gefunden." });
    return;
  }
  const levelsObj = req.body?.levels || {};
  for (const [gidStr, lvName] of Object.entries(levelsObj)) {
    const gid = Number(gidStr);
    const name = String(lvName) as PermLevelName;
    if (!(name in LEVELS) || !store.groups.has(gid) || gid === UNASSIGNED_GROUP_ID) {
      res.status(400).json({ detail: "Ungültige Gruppe oder Stufe." });
      return;
    }
    store.setPerm(uid, gid, LEVELS[name]);
  }
  hub.refresh(uid);
  res.json({ ok: true });
});

app.post("/api/admin/groups", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.body?.name ?? "").trim();
  if (name.length < 1 || name.length > 40) {
    res.status(400).json({ detail: "Gruppenname: 1–40 Zeichen." });
    return;
  }
  if (store.findGroupByName(name)) {
    res.status(409).json({ detail: "Gruppe gibt es schon." });
    return;
  }
  const g = store.createGroup(name);
  hub.refresh();
  res.json({ id: g.id });
});

app.patch("/api/admin/groups/:gid", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const gid = Number(req.params.gid);
  if (gid === UNASSIGNED_GROUP_ID) {
    res.status(400).json({ detail: "Die Gruppe „Unzugeordnet“ ist fest." });
    return;
  }
  const g = store.groups.get(gid);
  if (!g) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  const name = String(req.body?.name ?? "").trim();
  if (name.length < 1 || name.length > 40) {
    res.status(400).json({ detail: "Gruppenname: 1–40 Zeichen." });
    return;
  }
  const existing = store.findGroupByName(name);
  if (existing && existing.id !== gid) {
    res.status(409).json({ detail: "Gruppe gibt es schon." });
    return;
  }
  g.name = name;
  store.save();
  hub.refresh();
  res.json({ ok: true, id: gid, name });
});

app.delete("/api/admin/groups/:gid", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const gid = Number(req.params.gid);
  if (gid === UNASSIGNED_GROUP_ID) {
    res.status(400).json({ detail: "Die Gruppe „Unzugeordnet“ ist fest." });
    return;
  }
  if (!store.groups.has(gid)) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  for (const d of store.devices.values()) {
    if (d.group_id === gid) d.group_id = UNASSIGNED_GROUP_ID;
    if (d.secondary_group_id === gid) d.secondary_group_id = null;
  }
  for (const b of store.bundles.values()) {
    if (b.group_id === gid) b.group_id = UNASSIGNED_GROUP_ID;
  }
  store.groups.delete(gid);
  store.layouts.delete(gid);
  for (const key of Array.from(store.perms.keys())) {
    if (key.endsWith(`:${gid}`)) store.perms.delete(key);
  }
  store.pruneLayouts();
  hub.refresh();
  res.json({ ok: true });
});

function parseGroupPair(
  rawPrimary: unknown,
  rawSecondary: unknown,
): { ok: true; groupId: number; secondaryGroupId: number | null } | { ok: false; detail: string } {
  const groupId = Number(rawPrimary);
  if (!Number.isInteger(groupId) || !store.groups.has(groupId)) {
    return { ok: false, detail: "Primäre Gruppe ist ungültig oder nicht vorhanden." };
  }
  let secondaryGroupId: number | null = null;
  if (rawSecondary !== undefined && rawSecondary !== null && rawSecondary !== "" && rawSecondary !== "none") {
    const parsedSec = Number(rawSecondary);
    if (!Number.isInteger(parsedSec) || !store.groups.has(parsedSec)) {
      return { ok: false, detail: "Sekundäre Gruppe nicht gefunden." };
    }
    if (parsedSec === groupId) {
      return { ok: false, detail: "Sekundäre Gruppe darf nicht mit der primären Gruppe identisch sein." };
    }
    secondaryGroupId = parsedSec;
  }
  return { ok: true, groupId, secondaryGroupId };
}

app.put("/api/admin/devices/:did/group", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const secInput = req.body?.secondary_group_id !== undefined ? req.body.secondary_group_id : dev.secondary_group_id;
  const parsed = parseGroupPair(req.body?.group_id, secInput);
  if (!parsed.ok) {
    res.status(400).json({ detail: parsed.detail });
    return;
  }
  dev.group_id = parsed.groupId;
  dev.secondary_group_id = parsed.secondaryGroupId;
  for (const b of store.bundles.values()) {
    if (b.device_id === did) b.group_id = parsed.groupId;
  }
  store.pruneLayouts();
  hub.refresh();
  res.json({ ok: true });
});

app.put("/api/admin/bundles/:bid/group", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const bid = Number(req.params.bid);
  const gid = req.body?.group_id;
  if (!Number.isInteger(gid) || !store.groups.has(gid)) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  const b = store.bundles.get(bid);
  if (!b) {
    res.status(404).json({ detail: "Bundle nicht gefunden." });
    return;
  }
  b.group_id = gid;
  store.pruneLayouts();
  hub.refresh();
  res.json({ ok: true });
});

app.post("/api/admin/bundles", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const devId = Number(req.body?.device_id);
  const dev = store.devices.get(devId);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const t = req.body?.type as BundleType;
  if (!(t in NEED)) {
    res.status(400).json({ detail: "Unbekannter Bundle-Typ." });
    return;
  }
  const pins = req.body?.pins;
  if (
    !Array.isArray(pins) ||
    pins.length !== NEED[t] ||
    new Set(pins).size !== pins.length ||
    !pins.every((p: unknown) => typeof p === "number" && Number.isInteger(p) && p >= 0 && p <= 48)
  ) {
    res.status(400).json({ detail: `${t} braucht ${NEED[t]} verschiedene Pins.` });
    return;
  }
  const usedPins = new Set<number>();
  for (const b of store.bundles.values()) {
    if (b.device_id === dev.id && dev.kind !== "ble") {
      for (const p of b.pins) usedPins.add(p);
    }
  }
  if (dev.kind !== "ble" && pins.some((p: number) => usedPins.has(p))) {
    res.status(409).json({ detail: "Mindestens ein Pin ist schon belegt." });
    return;
  }
  let opts;
  try {
    opts = validOptions(t, req.body?.options || {});
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Ungültige Optionen." });
    return;
  }
  const name = String(req.body?.name ?? "").trim().slice(0, 60) || t;
  const bundle = store.createBundle({
    device_id: dev.id,
    group_id: dev.group_id,
    name,
    type: t,
    pins,
    options: opts,
  });
  hub.refresh();
  res.json({ id: bundle.id });
});

app.delete("/api/admin/bundles/:bid", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const bid = Number(req.params.bid);
  if (!store.bundles.has(bid)) {
    res.status(404).json({ detail: "Bundle nicht gefunden." });
    return;
  }
  store.bundles.delete(bid);
  store.pruneLayouts();
  hub.refresh();
  res.json({ ok: true });
});

app.put("/api/admin/settings", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  store.settings.set("buffer_offline", req.body?.buffer_offline ? "1" : "0");
  store.save();
  res.json({ ok: true });
});

// --- Board-Editor & Hardware API ---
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
  const out = Array.from(store.devices.values())
    .filter((d) => d.kind === "microcontroller")
    .map(deviceEditorView);
  res.json(out);
});

function createMicrocontrollerRecord(params: {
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
  online?: boolean;
  sensors?: Array<{ id: string; name: string; kind: string; pin: number; unit?: string }>;
  outputs?: Array<{ id: string; name: string; kind: string; pin: number }>;
}): { device: Device; token?: string } {
  const board = boards[params.board_id];
  const protos = (board.supported_protocols || ["usb", "serial"]) as HardwareProtocol[];
  const addressType = inferAddressType(params.connection_type);
  const needsToken = ["websocket", "wifi", "mqtt", "http"].includes(params.connection_type);

  const dev = store.createDevice({
    name: params.name,
    kind: "microcontroller",
    device_type: "microcontroller",
    manufacturer: board.manufacturer || "Generisch",
    model: board.name,
    connection_type: params.connection_type,
    status: params.online ? "online" : "offline",
    online: Boolean(params.online),
    offline_since: params.online ? undefined : new Date().toISOString(),
    group_id: params.group_id,
    secondary_group_id: params.secondary_group_id,
    address: params.address,
    address_type: addressType,
    capabilities: params.capabilities || ["gpio", "pwm", "adc", "digital_in", "digital_out"],
    supported_protocols: protos,
    connection: {
      host: params.connection?.host ? String(params.connection.host) : undefined,
      port: params.connection?.port ? Number(params.connection.port) : undefined,
      ws_url: params.connection?.ws_url ? String(params.connection.ws_url) : undefined,
      serial_port: params.connection?.serial_port ? String(params.connection.serial_port) : undefined,
      baud_rate: params.connection?.baud_rate ? Number(params.connection.baud_rate) : 115200,
      mqtt_broker: params.connection?.mqtt_broker ? String(params.connection.mqtt_broker) : undefined,
      mqtt_topic: params.connection?.mqtt_topic ? String(params.connection.mqtt_topic) : undefined,
      http_endpoint: params.connection?.http_endpoint ? String(params.connection.http_endpoint) : undefined,
    },
    mcu: {
      architecture: board.architecture || board.chip,
      supported_protocols: protos,
      sensors: (params.sensors || []) as NonNullable<Device["mcu"]>["sensors"],
      outputs: (params.outputs || []) as NonNullable<Device["mcu"]>["outputs"],
    },
    board_id: params.board_id,
    variant: params.variant,
    pins: [],
    mac: params.mac,
    chip: board.chip,
    fw_version: "1.0.0",
    last_seen: params.online ? new Date().toISOString() : undefined,
  });

  // Create bundles for configured sensors/outputs if supplied during onboarding
  for (const s of params.sensors || []) {
    const bType: BundleType = s.kind === "button" || s.kind === "contact" || s.kind === "motion" ? "button" : "sensor";
    store.createBundle({
      device_id: dev.id,
      group_id: dev.group_id,
      name: s.name || `Sensor Pin ${s.pin}`,
      type: bType,
      pins: [Number(s.pin) || 0],
      options: validOptions(bType, {}),
    });
  }
  for (const o of params.outputs || []) {
    const bType: BundleType = o.kind === "pwm" ? "dimmer" : "switch";
    store.createBundle({
      device_id: dev.id,
      group_id: dev.group_id,
      name: o.name || `Ausgang Pin ${o.pin}`,
      type: bType,
      pins: [Number(o.pin) || 0],
      options: validOptions(bType, {}),
    });
  }

  let token: string | undefined;
  if (needsToken) {
    token = store.issueDeviceToken(dev.id);
  }
  hub.refresh();
  return { device: dev, token };
}

app.get("/api/discovery/microcontrollers", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const serialRes = scanRealSerialPorts();
  const includeLan = req.query?.network !== "0";
  const lanItems = includeLan ? await scanLocalNetworkMcus() : [];
  const items = [...serialRes.items, ...lanItems];

  res.json({
    available: items.length > 0,
    reason:
      items.length === 0
        ? "Kein Mikrocontroller per Server-USB oder lokalem WLAN-Scan gefunden. Du kannst ein WLAN-Gerät auch manuell über seine IP hinzufügen oder über HTTPS den USB-Port am PC nutzen."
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

  if (connType === "usb" || connType === "serial") {
    const exists = Boolean(serialPort) && fs.existsSync(serialPort);
    res.json({
      reachable: exists,
      error: exists ? undefined : `Serieller Host-Port '${serialPort || "unbekannt"}' nicht gefunden. Für USB am Besucher-PC bitte Web Serial nutzen.`,
    });
    return;
  }

  const probe = await probeTcpEndpoint(host, port);
  res.json(probe);
});

app.post("/api/devices/microcontroller", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.body?.name ?? "").trim().slice(0, 60);
  const boardId = String(req.body?.board_id ?? "");
  const variant = String(req.body?.variant ?? "a");
  const connectionType = String(req.body?.connection_type ?? "usb") as ConnectionType;
  const address = String(req.body?.address ?? "").trim().slice(0, 120);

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
    res.status(422).json({ detail: "Adresse (z. B. USB-Port, IP/Host, MQTT-Topic oder ID) ist erforderlich." });
    return;
  }

  const online =
    Boolean(req.body?.usb_verified) ||
    ((connectionType === "usb" || connectionType === "serial") && fs.existsSync(address));

  const created = createMicrocontrollerRecord({
    name,
    board_id: boardId,
    variant,
    group_id: grpCheck.groupId,
    secondary_group_id: grpCheck.secondaryGroupId,
    connection_type: connectionType,
    address,
    mac: req.body?.mac ? String(req.body.mac).trim() : undefined,
    connection: req.body?.connection || {},
    capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities : undefined,
    online,
    sensors: Array.isArray(req.body?.sensors) ? req.body.sensors : [],
    outputs: Array.isArray(req.body?.outputs) ? req.body.outputs : [],
  });

  res.status(201).json({
    device: deviceFullView(created.device),
    token: created.token || null,
  });
});

app.post("/api/devices", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.body?.name ?? "").trim().slice(0, 60);
  const boardId = String(req.body?.board_id ?? "");
  const variant = String(req.body?.variant ?? "a");
  const rawGid = req.body?.group_id ?? UNASSIGNED_GROUP_ID;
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
  const connType = (req.body?.connection_type || (connectionTypesForBoard(b).includes("websocket") ? "websocket" : "usb")) as ConnectionType;
  const address = String(req.body?.address || req.body?.mac || `/dev/ttyUSB0`).trim();
  const created = createMicrocontrollerRecord({
    name,
    board_id: boardId,
    variant,
    group_id: grpCheck.groupId,
    secondary_group_id: grpCheck.secondaryGroupId,
    connection_type: connType,
    address,
    mac: req.body?.mac,
  });
  res.status(201).json(deviceEditorView(created.device));
});

app.get("/api/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  res.json(deviceEditorView(dev));
});

app.delete("/api/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  if (!store.devices.has(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const sock = deviceSockets.get(did);
  if (sock) {
    try {
      sock.close(4001);
    } catch {
      // ignore
    }
    deviceSockets.delete(did);
  }
  store.devices.delete(did);
  for (const [bid, b] of store.bundles.entries()) {
    if (b.device_id === did) store.bundles.delete(bid);
  }
  store.pruneLayouts();
  hub.refresh();
  res.status(204).end();
});

app.put("/api/devices/:did/pins", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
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
  store.save();
  pushConfigToDevice(dev);
  res.json(deviceEditorView(dev));
});

// --- Unified Device Management & Configuration ---
function findDeviceByMac(mac: string): number | null {
  const lower = mac.toLowerCase();
  for (const d of store.devices.values()) {
    if (d.mac?.toLowerCase() === lower || d.address?.toLowerCase() === lower) return d.id;
  }
  return null;
}

app.get("/api/admin/stream", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  bus.add(res);
});

app.get("/api/admin/devices", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const list = Array.from(store.devices.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(deviceFullView);
  res.json(list);
});

app.get("/api/admin/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const bundles = Array.from(store.bundles.values())
    .filter((b) => b.device_id === did)
    .map((b) => bundleView(b, 2));
  res.json({ device: deviceFullView(dev), bundles });
});

app.patch("/api/admin/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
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
    for (const b of store.bundles.values()) {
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
    dev.address = nextAddr;
    if (dev.kind === "ble") dev.ble_address = nextAddr;
    else dev.mac = req.body?.mac ? String(req.body.mac).trim() : dev.mac;
  }

  if (req.body?.connection && typeof req.body.connection === "object") {
    dev.connection = { ...dev.connection, ...req.body.connection };
  }
  if (Array.isArray(req.body?.capabilities)) {
    dev.capabilities = req.body.capabilities.map((c: unknown) => String(c));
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

  store.pruneLayouts();
  store.save();
  if (dev.kind === "microcontroller") pushConfigToDevice(dev);
  hub.refresh();
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/admin/devices/:did/connect", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }

  if (dev.kind === "ble") {
    if (/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(dev.address)) {
      const conn = await connectServerBleDevice(dev.address);
      if (!conn.ok) {
        const bt = scanRealBluetooth(store.bleConfig.adapter);
        const found = bt.items.find((i) => i.address.toLowerCase() === dev.address.toLowerCase());
        if (!found) {
          res.status(bt.available ? 502 : 503).json({
            detail: conn.error || bt.reason || `BLE-Gerät ${dev.address} aktuell nicht per Server-Bluetooth erreichbar.`,
          });
          return;
        }
      }
    } else {
      res.status(400).json({ detail: "Dieses BLE-Gerät nutzt eine Browser-ID; bitte im Browser per Web Bluetooth verbinden oder eine echte BLE-MAC hinterlegen." });
      return;
    }
    dev.online = true;
    dev.status = "online";
    dev.offline_since = undefined;
    dev.last_seen = new Date().toISOString();
    store.save();
    hub.refresh();
    res.json({ ok: true, device: deviceFullView(dev) });
    return;
  }

  // Microcontroller connection check
  if (dev.connection_type === "usb" || dev.connection_type === "serial") {
    const port = dev.connection.serial_port || dev.address;
    const exists = Boolean(port) && fs.existsSync(port);
    if (!exists) {
      dev.online = false;
      dev.status = "offline";
      dev.error_message = `Serieller Port '${port}' ist nicht am Server angeschlossen (USB am Besucher-PC bitte per Web Serial verbinden).`;
      store.save();
      hub.refresh();
      res.status(404).json({ detail: dev.error_message });
      return;
    }
    dev.online = true;
    dev.status = "online";
    dev.error_message = undefined;
    dev.offline_since = undefined;
    dev.last_seen = new Date().toISOString();
    store.save();
    bus.publish("device.online", { id: dev.id });
    hub.refresh();
    res.json({ ok: true, device: deviceFullView(dev) });
    return;
  }

  const host = dev.connection.host || dev.address;
  const port = dev.connection.port || (dev.connection_type === "mqtt" ? 1883 : dev.connection_type === "http" ? 80 : 81);
  const probe = await probeTcpEndpoint(host, port);
  if (!probe.reachable && !deviceSockets.has(dev.id)) {
    res.status(502).json({
      detail: probe.error
        ? `Gerät nicht erreichbar (${probe.error}). Bei WebSocket-Geräten verbindet sich der Mikrocontroller direkt mit /ws/device.`
        : "Gerät hat keine aktive Verbindung.",
    });
    return;
  }
  dev.online = true;
  dev.status = "online";
  dev.offline_since = undefined;
  dev.last_seen = new Date().toISOString();
  store.save();
  hub.refresh();
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/admin/devices/:did/disconnect", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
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
  dev.online = false;
  dev.status = "offline";
  dev.offline_since = new Date().toISOString();
  store.save();
  bus.publish("device.offline", { id: did });
  for (const b of store.bundles.values()) {
    if (b.device_id === did) hub.publish(b.id);
  }
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/admin/devices/:did/ble/read", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "ble") {
    res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
    return;
  }
  const serviceUuid = String(req.body?.service_uuid || "");
  const charUuid = String(req.body?.characteristic_uuid || "");
  const fmt = (req.body?.data_format || dev.ble?.data_format || "hex") as BleDataFormat;
  const svc = dev.ble?.services?.find((s) => s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(dev.address) && charUuid) {
    const live = await readServerBleGatt(dev.address, charUuid);
    if (live.ok && live.hex) {
      if (ch) {
        ch.value_hex = live.hex;
        ch.value_decoded = decodeBleValue(live.hex, fmt);
      }
      dev.ble_last_hex = live.hex;
      store.save();
      res.json({ ok: true, hex: live.hex, decoded: decodeBleValue(live.hex, fmt), format: fmt });
      return;
    }
  }
  if (ch?.value_hex) {
    res.json({ ok: true, hex: ch.value_hex, decoded: decodeBleValue(ch.value_hex, fmt), format: fmt });
    return;
  }
  res.status(400).json({ detail: "Keine GATT-Daten vom Server-Adapter empfangen." });
});

app.post("/api/admin/devices/:did/ble/write", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "ble") {
    res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
    return;
  }
  const serviceUuid = String(req.body?.service_uuid || "");
  const charUuid = String(req.body?.characteristic_uuid || "");
  const fmt = (req.body?.data_format || dev.ble?.data_format || "hex") as BleDataFormat;
  const hex = encodeBleValue(req.body?.value ?? "", fmt);
  const svc = dev.ble?.services?.find((s) => s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (ch) {
    ch.value_hex = hex;
    ch.value_decoded = decodeBleValue(hex, ch.data_format || fmt);
  }
  dev.ble_last_hex = hex;
  if (dev.ble) dev.ble.last_packet_hex = hex;
  if (/^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(dev.address) && charUuid) {
    await writeServerBleGatt(dev.address, charUuid, hex).catch(() => {});
  }
  store.save();
  res.json({ ok: true, hex });
});

app.post("/api/admin/devices/:did/ble/browser-sync", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "ble") {
    res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
    return;
  }
  const online = req.body?.online !== false;
  dev.online = online;
  dev.status = online ? "online" : "offline";
  dev.error_message = undefined;
  dev.offline_since = online ? undefined : new Date().toISOString();
  if (online) dev.last_seen = new Date().toISOString();

  if (Array.isArray(req.body?.services) && dev.ble) {
    dev.ble.services = req.body.services;
  }
  if (typeof req.body?.rssi === "number" && dev.ble) {
    dev.ble.rssi = req.body.rssi;
  }
  if (typeof req.body?.last_hex === "string") {
    dev.ble_last_hex = req.body.last_hex;
    if (dev.ble) dev.ble.last_packet_hex = req.body.last_hex;
  }

  for (const b of store.bundles.values()) {
    if (b.device_id === dev.id) {
      if (typeof req.body?.last_hex === "string") {
        b.last_hex = req.body.last_hex;
        const plugin = BLE_PLUGINS[dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt"] || BLE_PLUGINS.generic_gatt;
        if (b.type === "sensor" && !req.body?.state && plugin.decode) {
          const decoded = plugin.decode(req.body.last_hex, dev.ble?.data_format || "hex");
          const rawVal = decoded?.value !== undefined ? decoded.value : decoded?.temperature;
          if (rawVal !== undefined) {
            const safeVal =
              typeof rawVal === "number" || typeof rawVal === "string" || typeof rawVal === "boolean" || rawVal === null
                ? rawVal
                : String(rawVal);
            b.state = { ...b.state, value: safeVal };
          }
        }
      }
      if (req.body?.state && typeof req.body.state === "object") {
        if (CONTROL.has(b.type)) {
          try {
            b.state = clean(b.type, req.body.state, b.state);
          } catch {
            // ignore partial state mismatch
          }
        } else if (b.type === "sensor" && "value" in req.body.state) {
          const v = (req.body.state as { value?: unknown }).value;
          b.state = { ...b.state, value: typeof v === "number" || typeof v === "string" || typeof v === "boolean" || v === null ? v : String(v) };
        } else if (b.type === "button" && "pressed" in req.body.state) {
          b.state = { ...b.state, pressed: Boolean((req.body.state as { pressed?: unknown }).pressed) };
        }
      }
      hub.publish(b.id);
    }
  }
  store.save();
  hub.refresh();
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/admin/devices/:did/usb-sync", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Mikrocontroller nicht gefunden." });
    return;
  }
  const online = req.body?.online !== false;
  dev.online = online;
  dev.status = online ? "online" : "offline";
  dev.error_message = undefined;
  dev.offline_since = online ? undefined : new Date().toISOString();
  if (online) dev.last_seen = new Date().toISOString();
  if (typeof req.body?.chip === "string" && req.body.chip.trim()) dev.chip = req.body.chip.trim();
  if (typeof req.body?.mac === "string" && req.body.mac.trim()) dev.mac = req.body.mac.trim();
  if (typeof req.body?.fw_version === "string" && req.body.fw_version.trim()) dev.fw_version = req.body.fw_version.trim();
  store.save();
  bus.publish(online ? "device.online" : "device.offline", { id: dev.id });
  hub.refresh();
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/admin/devices/:did/token", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  if (!store.devices.has(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const token = store.issueDeviceToken(did);
  res.json({ token });
});

app.post("/api/admin/devices/:did/revoke", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  dev.token_revoked = true;
  dev.online = false;
  dev.status = "offline";
  dev.offline_since = dev.offline_since || new Date().toISOString();
  store.save();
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
  for (const b of store.bundles.values()) {
    if (b.device_id === did) hub.publish(b.id);
  }
  res.json({ ok: true });
});

app.delete("/api/admin/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  if (!store.devices.has(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const sock = deviceSockets.get(did);
  if (sock) {
    try {
      sock.close(4001);
    } catch {
      // ignore
    }
    deviceSockets.delete(did);
  }
  store.devices.delete(did);
  for (const [bid, b] of store.bundles.entries()) {
    if (b.device_id === did) store.bundles.delete(bid);
  }
  store.pruneLayouts();
  hub.refresh();
  res.json({ ok: true });
});

// --- USB, Serial & Firmware Flasher Routes (Zero fake simulation in productive core) ---
app.get("/api/admin/usb", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const enabled = store.settings.get("usb_detect") === "1";
  const serial = enabled ? scanRealSerialPorts() : { available: false, reason: "USB-Erkennung deaktiviert.", items: [] };
  const detected = serial.items.map((i) => ({
    port: i.address,
    chip: i.chip,
    mac: i.mac || "",
    board_id: i.board_id,
    device: i.mac ? findDeviceByMac(i.mac) : null,
  }));
  res.json({
    enabled,
    ports: detected.map((d) => d.port),
    detected,
  });
});

app.put("/api/admin/settings/usb-detect", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const enabled = Boolean(req.body?.enabled);
  store.settings.set("usb_detect", enabled ? "1" : "0");
  store.save();
  res.json({ enabled });
});

app.get("/api/admin/settings/wifi", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const ssid = store.settings.get("wifi_ssid") || "";
  res.json({ configured: Boolean(ssid), ssid: ssid || null });
});

app.put("/api/admin/settings/wifi", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  store.settings.set("wifi_ssid", String(req.body?.ssid ?? ""));
  store.settings.set("wifi_pass", String(req.body?.password ?? ""));
  store.save();
  res.json({ ok: true });
});

app.get("/api/admin/firmware", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    version: "1.0.0",
    variants: FIRMWARE_VARIANTS.map(({ name, chip, label, board_id }) => ({ name, chip, label, board_id })),
  });
});

app.post("/api/admin/flash", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.status(400).json({
    detail: "Das USB-Flashen erfolgt direkt im Browser per Web Serial (esptool-js) auf dem angeschlossenen Gerät des Besuchers.",
  });
});

app.get("/api/admin/flash/:job", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const j = flashJobs.get(String(req.params.job));
  if (!j) {
    res.status(404).json({ detail: "Job nicht gefunden." });
    return;
  }
  res.json(j);
});

app.get("/api/admin/firmware/bins", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ bins: listFirmwareBins() });
});

app.get("/api/admin/firmware/bins/:name", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const full = resolveFirmwareBinPath(String(req.params.name || ""));
  if (!full) {
    res.status(404).json({ detail: "Firmware-Image (.bin) nicht gefunden." });
    return;
  }
  res.setHeader("Content-Type", "application/octet-stream");
  res.sendFile(full);
});

app.post("/api/admin/devices/:did/firmware", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Mikrocontroller nicht gefunden." });
    return;
  }
  const board = boards[dev.board_id];
  const wifiSsid = String(req.body?.wifi_ssid ?? store.settings.get("wifi_ssid") ?? "").trim();
  const wifiPass = String(req.body?.wifi_pass ?? store.settings.get("wifi_pass") ?? "");
  if (wifiSsid && req.body?.save_wifi !== false) {
    store.settings.set("wifi_ssid", wifiSsid);
    if (req.body?.wifi_pass !== undefined) store.settings.set("wifi_pass", wifiPass);
    store.save();
  }
  const issueToken = req.body?.issue_token !== false;
  const token = issueToken || !dev.token_hash ? store.issueDeviceToken(dev.id) : String(req.body?.token || "<GERÄTE-TOKEN>");
  const proto = isHttpsRequest(req) ? "wss" : "ws";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `127.0.0.1:${PORT}`).split(",")[0].trim();
  const wsUrl = String(req.body?.ws_url || `${proto}://${host}/ws/device`).trim();

  const fw = generateMicrocontrollerFirmware({
    device: dev,
    token,
    serverWsUrl: wsUrl,
    wifiSsid,
    wifiPass,
    boardName: board?.name || dev.model || dev.board_id,
    chip: dev.chip || board?.chip || "ESP32",
  });
  res.json({
    ...fw,
    token,
    ws_url: wsUrl,
    bins: listFirmwareBins(),
  });
});

app.get("/api/admin/devices/:did/firmware/download", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Mikrocontroller nicht gefunden." });
    return;
  }
  const board = boards[dev.board_id];
  const wifiSsid = String(req.query?.wifi_ssid ?? store.settings.get("wifi_ssid") ?? "").trim();
  const wifiPass = String(req.query?.wifi_pass ?? store.settings.get("wifi_pass") ?? "");
  const token = store.issueDeviceToken(dev.id);
  const proto = isHttpsRequest(req) ? "wss" : "ws";
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || `127.0.0.1:${PORT}`).split(",")[0].trim();
  const wsUrl = `${proto}://${host}/ws/device`;
  const fw = generateMicrocontrollerFirmware({
    device: dev,
    token,
    serverWsUrl: wsUrl,
    wifiSsid,
    wifiPass,
    boardName: board?.name || dev.model || dev.board_id,
    chip: dev.chip || board?.chip || "ESP32",
  });
  res.setHeader("Content-Type", "text/x-c++src; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${fw.filename}"`);
  res.send(fw.code);
});

// --- BLE Discovery, GATT Profiles & Unified Creation ---
app.get("/api/ble/config", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(store.bleConfig);
});

app.put("/api/ble/config", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  store.bleConfig = {
    enabled: Boolean(req.body?.enabled ?? store.bleConfig.enabled),
    interval_s: Math.max(5, Number(req.body?.interval_s ?? store.bleConfig.interval_s)),
    duration_s: Math.max(1, Number(req.body?.duration_s ?? store.bleConfig.duration_s)),
    adapter: String(req.body?.adapter ?? store.bleConfig.adapter),
  };
  store.save();
  res.json(store.bleConfig);
});

app.get("/api/ble/status", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const hw = scanRealBluetooth(store.bleConfig.adapter);
  store.bleStatus = hw.available ? "idle" : "no_bluetooth";
  res.json({
    status: store.bleStatus,
    adapter_available: hw.available,
    reason: hw.reason || null,
    plugins: Object.values(BLE_PLUGINS).map((p) => ({
      id: p.id,
      label: p.label,
      manufacturer: p.manufacturer,
      device_type: p.device_type,
      bundle: p.bundle,
      capabilities: p.capabilities(),
    })),
    discovered_count: store.bleDiscovered.size,
  });
});

async function runBleDiscoveryScan() {
  store.bleStatus = "scanning";
  const hw = await scanRealBluetoothActive(store.bleConfig.adapter, Math.max(2, Math.min(8, store.bleConfig.duration_s || 4)));
  const adverts = [...hw.items];

  const alreadyAdded = new Set(
    Array.from(store.devices.values())
      .map((d) => (d.ble_address || d.address || "").toLowerCase())
      .filter(Boolean),
  );

  for (const adv of adverts) {
    if (alreadyAdded.has(adv.address.toLowerCase()) || store.bleIgnored.has(adv.address)) continue;
    const plugin = matchPlugin(adv);
    store.bleDiscovered.set(adv.address, {
      address: adv.address,
      name: adv.name || adv.address,
      rssi: adv.rssi,
      plugin: plugin.id,
      plugin_label: plugin.label,
      device_type: plugin.device_type,
      manufacturer: plugin.manufacturer,
      service_uuids: adv.service_uuids || [],
      services: plugin.default_services,
    });
  }

  store.bleStatus = hw.available ? "idle" : "no_bluetooth";
  return {
    available: hw.available,
    status: store.bleStatus,
    reason: !hw.available ? hw.reason : undefined,
    discovered: Array.from(store.bleDiscovered.values()),
  };
}

app.get("/api/discovery/ble", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(await runBleDiscoveryScan());
});

app.post("/api/ble/scan", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const result = await runBleDiscoveryScan();
  res.json({
    ...result,
    message:
      result.reason ||
      (result.discovered.length ? `${result.discovered.length} BLE-Gerät(e) vom Server gefunden.` : "Keine neuen BLE-Geräte in Server-Reichweite gefunden."),
  });
});

app.get("/api/ble/discovered", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(Array.from(store.bleDiscovered.values()));
});

app.post("/api/ble/probe", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = String(req.body?.address || "").trim();
  const pluginId = String(req.body?.plugin_id || "");
  const disc = store.bleDiscovered.get(address);
  const serviceUuids = Array.isArray(req.body?.service_uuids)
    ? req.body.service_uuids.map((u: unknown) => String(u))
    : disc?.service_uuids;
  const plugin =
    (pluginId && BLE_PLUGINS[pluginId]) ||
    (disc && BLE_PLUGINS[disc.plugin]) ||
    matchPlugin({ address, name: disc?.name || req.body?.name || null, rssi: disc?.rssi ?? -65, service_uuids: serviceUuids });

  const services: BleServiceConfig[] = disc?.services?.length ? disc.services : plugin.default_services;

  res.json({
    address,
    plugin_id: plugin.id,
    plugin_label: plugin.label,
    device_type: disc?.device_type || plugin.device_type,
    manufacturer: disc?.manufacturer || plugin.manufacturer,
    capabilities: plugin.capabilities(),
    services,
  });
});

function createBleDeviceRecord(input: {
  name: string;
  address: string;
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

  const dev = store.createDevice({
    name: input.name,
    kind: "ble",
    device_type: deviceType,
    manufacturer: input.manufacturer || plugin.manufacturer,
    model: input.model || plugin.label,
    connection_type: "ble",
    status: input.online ? "online" : "offline",
    online: Boolean(input.online),
    offline_since: input.online ? undefined : new Date().toISOString(),
    group_id: input.group_id,
    secondary_group_id: input.secondary_group_id,
    address: input.address,
    address_type: "ble_mac",
    capabilities: input.capabilities?.length ? input.capabilities : plugin.capabilities(),
    supported_protocols: ["ble"],
    connection: {},
    ble: {
      plugin_id: plugin.id,
      rssi: input.rssi,
      services,
      notifications_enabled: input.notifications_enabled ?? true,
      data_format: input.data_format || services[0]?.characteristics[0]?.data_format || "hex",
    },
    board_id: "ble-device",
    variant: "a",
    pins: [],
    chip: plugin.label,
    mac: input.address,
    ble_address: input.address,
    ble_plugin: plugin.id,
    last_seen: input.online ? new Date().toISOString() : undefined,
  });

  const bundle = store.createBundle({
    device_id: dev.id,
    group_id: input.group_id,
    name: input.name,
    type: bundleType,
    pins: bundleType === "rgb" ? [1, 2, 3] : bundleType === "rgbw" ? [1, 2, 3, 4] : [1],
    options: bundleType === "rgb" || bundleType === "rgbw" ? { order: "RGB" } : {},
    assumed: !(input.notifications_enabled ?? true),
  });
  if (dev.online && CONTROL.has(bundle.type)) {
    applyBundleToDevice(bundle);
  }
  store.bleDiscovered.delete(input.address);
  hub.refresh();
  return { dev, bundle };
}

app.post("/api/devices/ble", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = String(req.body?.address ?? "").trim().slice(0, 60);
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

  const pluginId = String(req.body?.plugin_id || "generic_gatt");
  const disc = store.bleDiscovered.get(address);
  const hw = scanRealBluetooth(store.bleConfig.adapter);
  const hwOnline = hw.items.some((x) => x.address.toLowerCase() === address.toLowerCase());
  const browserVerified = Boolean(req.body?.browser_connected);

  const { dev, bundle } = createBleDeviceRecord({
    name,
    address,
    plugin_id: pluginId,
    group_id: grpCheck.groupId,
    secondary_group_id: grpCheck.secondaryGroupId,
    device_type: req.body?.device_type,
    manufacturer: req.body?.manufacturer || disc?.manufacturer,
    model: req.body?.model,
    rssi: disc?.rssi,
    services: Array.isArray(req.body?.services) ? req.body.services : disc?.services,
    data_format: req.body?.data_format,
    notifications_enabled: req.body?.notifications_enabled,
    bundle_type: req.body?.bundle_type,
    capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities : undefined,
    online: hwOnline || browserVerified,
  });

  res.status(201).json({ device: deviceFullView(dev), bundle_id: bundle.id });
});

app.post("/api/ble/discovered/:address/add", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = decodeURIComponent(String(req.params.address));
  const found = store.bleDiscovered.get(address);
  if (!found) {
    res.status(404).json({ detail: "Gerät nicht (mehr) entdeckt." });
    return;
  }
  const grpCheck = parseGroupPair(req.body?.group_id ?? UNASSIGNED_GROUP_ID, req.body?.secondary_group_id);
  if (!grpCheck.ok) {
    res.status(400).json({ detail: grpCheck.detail });
    return;
  }
  const name = String(req.body?.name ?? found.name).trim().slice(0, 60) || found.name;
  const { dev, bundle } = createBleDeviceRecord({
    name,
    address,
    plugin_id: found.plugin,
    group_id: grpCheck.groupId,
    secondary_group_id: grpCheck.secondaryGroupId,
    device_type: found.device_type,
    manufacturer: found.manufacturer,
    rssi: found.rssi,
    services: found.services,
    online: true,
  });
  res.json({ id: dev.id, bundle_id: bundle.id });
});

app.post("/api/ble/discovered/:address/ignore", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = decodeURIComponent(String(req.params.address));
  store.bleIgnored.add(address);
  store.bleDiscovered.delete(address);
  store.save();
  res.json({ ok: true });
});



// --- Linux Installer & Bundle Archive (SmartHome-only, no simulator/device-app) ---
app.get("/install.sh", (req: Request, res: Response) => {
  const scriptPath = path.resolve(process.cwd(), "install.sh");
  if (!fs.existsSync(scriptPath)) {
    res.status(404).send("Installer not found");
    return;
  }
  const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  const safeHost = /^[a-zA-Z0-9.-]+(:\d+)?$/.test(rawHost) ? rawHost : "";
  const proto = isHttpsRequest(req) ? "https" : "http";
  const defaultBundleUrl = safeHost ? `${proto}://${safeHost}/api/install/bundle.tar.gz` : "";
  const script = fs
    .readFileSync(scriptPath, "utf-8")
    .replace("__SMARTHOME_DEFAULT_BUNDLE_URL__", defaultBundleUrl);
  res.setHeader("Content-Type", "text/x-shellscript; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(script);
});

app.get("/api/install/bundle.tar.gz", (_req: Request, res: Response) => {
  const root = process.cwd();
  const entries = ["boards", "public", "server", "package.json", "tsconfig.json", ".env.example", "metadata.json", "install.sh", "firmware"]
    .filter((entry) => fs.existsSync(path.join(root, entry)));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-pkg-"));
  const tarPath = path.join(tmpDir, "bundle.tar.gz");
  try {
    const proc = spawnSync("tar", ["-czf", tarPath, "-C", root, ...entries], { encoding: "utf-8" });
    if (proc.status !== 0 || !fs.existsSync(tarPath)) {
      res.status(500).json({ detail: proc.stderr || "Archiv konnte nicht erstellt werden." });
      return;
    }
    const archive = fs.readFileSync(tarPath);
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", 'attachment; filename="smarthome-bundle.tar.gz"');
    res.setHeader("Cache-Control", "no-store");
    res.send(archive);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// --- Static Web UI ---
const publicDir = path.resolve(process.cwd(), "public");
app.get(["/boards", "/boards/"], (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, "index.html"));
});
app.use("/", express.static(publicDir));

// --- HTTP + WebSocket Server ---
const server = http.createServer(app);
const wssUi = new WebSocketServer({ noServer: true });
const wssDev = new WebSocketServer({ noServer: true });

wssUi.on("connection", (ws: WebSocket, uid: number) => {
  const client = hub.add(ws, uid);
  hub.snapshot(client);

  ws.on("message", (data) => {
    const raw = data.toString();
    if (raw.length >= 2000) {
      hub.send(client, { type: "error", message: "Ungültige Nachricht." });
      return;
    }
    let msg: Record<string, unknown> | null = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      msg = null;
    }
    if (!msg || typeof msg !== "object" || msg.type !== "set") {
      hub.send(client, { type: "error", message: "Ungültige Nachricht." });
      return;
    }
    const reqId = typeof msg.req_id === "string" || typeof msg.req_id === "number" ? msg.req_id : null;
    const curUser = store.users.get(client.uid);
    const b = store.bundles.get(Number(msg.bundle_id));
    if (!b || store.getLevelForBundle(curUser, b) < 2) {
      hub.send(client, { type: "error", bundle_id: Number(msg.bundle_id) || null, req_id: reqId, message: "Keine Berechtigung für dieses Gerät." });
      return;
    }
    try {
      setBundleState(b, msg.value);
    } catch (err) {
      hub.send(client, { type: "error", bundle_id: b.id, req_id: reqId, message: err instanceof Error ? err.message : "Fehler" });
      return;
    }
    hub.send(client, { type: "ack", bundle_id: b.id, req_id: reqId });
    hub.publish(b.id);
  });

  ws.on("close", () => {
    hub.remove(client);
  });
});

wssDev.on("connection", (ws: WebSocket, deviceId: number) => {
  const prev = deviceSockets.get(deviceId);
  if (prev && prev !== ws) {
    try {
      prev.close(4000);
    } catch {
      // ignore
    }
  }
  deviceSockets.set(deviceId, ws);

  const dev = store.devices.get(deviceId);
  let welcomed = false;

  const helloTimeout = setTimeout(() => {
    if (!welcomed) ws.close(4002);
  }, 10000);

  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (!welcomed) {
        if (msg?.t !== "hello" || msg?.proto !== 1 || !dev) {
          ws.close(4002);
          return;
        }
        if (dev.mac && msg.mac && String(msg.mac).toLowerCase() !== dev.mac.toLowerCase()) {
          ws.close(4002);
          return;
        }
        welcomed = true;
        clearTimeout(helloTimeout);
        dev.online = true;
        dev.status = "online";
        dev.error_message = undefined;
        dev.offline_since = undefined;
        dev.chip = msg.chip || dev.chip;
        dev.fw_version = msg.fw || dev.fw_version;
        dev.last_seen = new Date().toISOString();
        store.save();
        pushConfigToDevice(dev);
        bus.publish("device.online", { id: deviceId });
        for (const b of store.bundles.values()) {
          if (b.device_id === deviceId) {
            if (CONTROL.has(b.type)) applyBundleToDevice(b);
            hub.publish(b.id);
          }
        }
        return;
      }

      if (msg?.t === "ping") ws.send(JSON.stringify({ t: "pong" }));
      if (msg?.t === "event" && dev) {
        dev.last_seen = new Date().toISOString();
        for (const b of store.bundles.values()) {
          if (b.device_id === deviceId && b.pins[0] === msg.pin && (b.type === "sensor" || b.type === "button")) {
            b.state = b.type === "sensor" ? { value: msg.v } : { pressed: Boolean(msg.v) };
            store.save();
            hub.publish(b.id);
          }
        }
      }
    } catch {
      // ignore invalid device packet
    }
  });

  ws.on("close", () => {
    clearTimeout(helloTimeout);
    if (deviceSockets.get(deviceId) === ws) {
      deviceSockets.delete(deviceId);
    }
    if (dev) {
      dev.online = false;
      dev.status = "offline";
      dev.offline_since = dev.offline_since || new Date().toISOString();
      store.save();
      bus.publish("device.offline", { id: deviceId });
      for (const b of store.bundles.values()) {
        if (b.device_id === deviceId) hub.publish(b.id);
      }
    }
  });
});

function attachUpgradeHandlers(targetServer: http.Server | https.Server) {
  targetServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/ws/ui") {
      if (!isAllowedOrigin(req)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const cookies = parseCookieHeader(req.headers.cookie);
      const token = cookies.sid || url.searchParams.get("token") || undefined;
      const found = store.userForSession(token);
      if (!found) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wssUi.handleUpgrade(req, socket, head, (ws) => {
        wssUi.emit("connection", ws, found.user.id);
      });
      return;
    }

    if (url.pathname === "/ws/device") {
      const auth = req.headers.authorization || "";
      const [scheme, token] = auth.split(" ");
      const [devIdStr, secret] = (token || "").split(".");
      const dev = devIdStr ? store.devices.get(Number(devIdStr)) : undefined;
      if (
        scheme?.toLowerCase() !== "bearer" ||
        !dev ||
        !secret ||
        dev.token_revoked ||
        !dev.token_hash ||
        dev.token_hash !== sha256(secret)
      ) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      wssDev.handleUpgrade(req, socket, head, (ws) => {
        wssDev.emit("connection", ws, dev.id);
      });
      return;
    }

    socket.destroy();
  });
}

attachUpgradeHandlers(server);

function ensureTlsCredentials(): { key: Buffer; cert: Buffer } | null {
  const isTempDir = !store.dbPath;
  const baseDir = store.dbPath ? path.join(path.dirname(store.dbPath), "tls") : fs.mkdtempSync(path.join(os.tmpdir(), "sh-tls-"));
  const keyPath = path.join(baseDir, "key.pem");
  const certPath = path.join(baseDir, "cert.pem");
  try {
    if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
      fs.mkdirSync(baseDir, { recursive: true });
      const sanEntries = ["DNS:localhost", "IP:127.0.0.1"];
      const ifaces = os.networkInterfaces();
      for (const list of Object.values(ifaces)) {
        for (const iface of list || []) {
          if (iface.family === "IPv4" && !iface.internal) {
            sanEntries.push(`IP:${iface.address}`);
          }
        }
      }
      const san = Array.from(new Set(sanEntries)).join(",");
      const gen = spawnSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-sha256",
          "-days",
          "3650",
          "-nodes",
          "-keyout",
          keyPath,
          "-out",
          certPath,
          "-subj",
          "/CN=SmartHome Local",
          "-addext",
          `subjectAltName=${san}`,
        ],
        { encoding: "utf8", timeout: 10000 },
      );
      if (gen.status !== 0) return null;
    }
    return {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    };
  } catch {
    return null;
  } finally {
    if (isTempDir) {
      try {
        fs.rmSync(baseDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

server.listen(PORT, HOST, () => {
  console.log(`Smarthome running on http://${HOST}:${PORT}`);
});

if (HTTPS_PORT > 0 && Number.isInteger(HTTPS_PORT)) {
  const creds = ensureTlsCredentials();
  if (creds) {
    const httpsServer = https.createServer(creds, app);
    attachUpgradeHandlers(httpsServer);
    httpsServer.on("error", () => {
      activeHttpsPort = null;
    });
    httpsServer.listen(HTTPS_PORT, HOST, () => {
      activeHttpsPort = HTTPS_PORT;
      console.log(`Smarthome HTTPS running on https://${HOST}:${HTTPS_PORT}`);
    });
  }
}
