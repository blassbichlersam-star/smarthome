import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import cookieParser from "cookie-parser";
import express, { Request, Response, NextFunction } from "express";
import { WebSocketServer, WebSocket } from "ws";
import { BLE_PLUGINS, DEMO_BLE_ADVERTS, matchPlugin } from "./ble.js";
import { FUNCTIONS, loadBoards, PinAssignment, validatePins } from "./boards.js";
import { BundleType, clean, CONTROL, NEED, toPins, validOptions } from "./bundles.js";
import { bus, FIRMWARE_VARIANTS, flashJobs, randomMac, usbDetected } from "./flasher.js";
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
const HOST = "0.0.0.0";

const boards = loadBoards();

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json());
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

  // Cloud Run / AI Studio reverse proxy may rewrite Host to 127.0.0.1/localhost without X-Forwarded-Host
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

// Same-Origin check on mutating HTTP requests (proxy-aware)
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

// Rate limiting helpers (from M1)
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
  return {
    id: b.id,
    name: b.name,
    type: b.type,
    group_id: b.group_id,
    device_id: b.device_id,
    state: b.state,
    options: b.options,
    online: dev ? dev.online : false,
    can_control: lv >= 2,
    assumed: Boolean(b.assumed || dev?.kind === "ble"),
    last_hex: b.last_hex || null,
  };
}

function deviceM2View(d: Device) {
  return {
    id: d.id,
    name: d.name,
    kind: d.kind,
    board_id: d.board_id,
    variant: d.variant,
    virtual: d.virtual,
    pins: d.pins,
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
      const lv = store.getLevel(user, b.group_id);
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
      const lv = store.getLevel(user, b.group_id);
      if (lv >= 1) {
        this.send(c, { type: "state", bundle: bundleView(b, lv) });
      }
    }
  }
}

const hub = new Hub();

function applyBundleToDevice(b: Bundle) {
  const dev = store.devices.get(b.device_id);
  if (dev?.kind === "ble" && dev.ble_plugin && BLE_PLUGINS[dev.ble_plugin]) {
    const encoded = BLE_PLUGINS[dev.ble_plugin].encode(b.state);
    b.assumed = true;
    b.last_hex = encoded.packetsHex.join(" | ");
    dev.ble_last_hex = b.last_hex;
    return;
  }

  const pins = toPins(b.type, b.pins, b.options, b.state);
  const current = store.simPins.get(b.device_id) || {};
  store.simPins.set(b.device_id, { ...current, ...pins });
  sendToDevice(b.device_id, {
    t: "set",
    bundle: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
    fade_ms: b.options.fade_ms ?? 0,
  });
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
  }
}

// --- M1 / M4 Auth Routes ---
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
  clearSessionCookie(req, res);
  hub.refresh(user.id);
  res.json({ ok: true });
});

// --- M4 Dashboards & Layouts ---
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
  const bundles = Array.from(store.bundles.values())
    .filter((b) => b.group_id === gid)
    .map((b) => bundleView(b, lv));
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
    if (!b || b.group_id !== gid) {
      res.status(400).json({ detail: "Bundle gehört nicht zu dieser Gruppe." });
      return;
    }
    seen.add(it.bundle_id);
    out.push(it);
  }
  store.layouts.set(gid, out);
  res.json({ ok: true });
});

// --- M1 & M4 Admin Overview & User/Group Management ---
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
    .map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      group_id: d.group_id,
      online: d.online,
      board_id: d.board_id,
      variant: d.variant,
      chip: d.chip || boards[d.board_id]?.chip || (d.kind === "ble" ? "BLE" : "ESP32"),
      mac: d.mac || d.ble_address || "",
      token_revoked: Boolean(d.token_revoked),
      has_token: Boolean(d.token_hash),
      ble_plugin: d.ble_plugin || null,
      ble_last_hex: d.ble_last_hex || null,
    }));
  const bundles = Array.from(store.bundles.values()).map((b) => ({
    id: b.id,
    name: b.name,
    type: b.type,
    pins: b.pins,
    options: b.options,
    group_id: b.group_id,
    device_id: b.device_id,
    state: b.state,
    assumed: Boolean(b.assumed),
    last_hex: b.last_hex || null,
  }));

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

app.put("/api/admin/devices/:did/group", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const gid = req.body?.group_id;
  if (!Number.isInteger(gid) || !store.groups.has(gid)) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  dev.group_id = gid;
  for (const b of store.bundles.values()) {
    if (b.device_id === did) b.group_id = gid;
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
    if (b.device_id === dev.id) {
      for (const p of b.pins) usedPins.add(p);
    }
  }
  if (pins.some((p: number) => usedPins.has(p))) {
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
  res.json({ ok: true });
});

app.post("/api/admin/sim/devices/:did/online", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  dev.online = Boolean(req.body?.online);
  bus.publish(dev.online ? "device.online" : "device.offline", { id: dev.id });
  for (const b of store.bundles.values()) {
    if (b.device_id === did) {
      if (dev.online && CONTROL.has(b.type)) {
        applyBundleToDevice(b);
      }
      hub.publish(b.id);
    }
  }
  res.json({ ok: true });
});

app.post("/api/admin/sim/bundles/:bid/value", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const bid = Number(req.params.bid);
  const b = store.bundles.get(bid);
  if (!b || (b.type !== "sensor" && b.type !== "button")) {
    res.status(400).json({ detail: "Nur Sensoren und Taster." });
    return;
  }
  const key = b.type === "sensor" ? "value" : "pressed";
  b.state = { [key]: req.body?.value };
  hub.publish(b.id);
  res.json({ ok: true });
});

// --- M2 Board-Editor API ---
app.get("/api/pin-functions", (_req: Request, res: Response) => {
  const out = Object.entries(FUNCTIONS).map(([id, v]) => ({ id, ...v }));
  res.json(out);
});

app.get("/api/boards", (_req: Request, res: Response) => {
  const out = Object.values(boards).map((b) => ({
    id: b.id,
    name: b.name,
    chip: b.chip,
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
    .filter((d) => d.kind === "esp32")
    .map(deviceM2View);
  res.json(out);
});

app.post("/api/devices", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const name = String(req.body?.name ?? "").trim().slice(0, 60);
  const boardId = String(req.body?.board_id ?? "");
  const variant = String(req.body?.variant ?? "a");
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
  const dev = store.createDevice({
    name,
    kind: "esp32",
    board_id: boardId,
    variant,
    virtual: true,
    group_id: UNASSIGNED_GROUP_ID,
    online: true,
    pins: [],
    chip: b.chip,
    fw_version: "1.0.0",
  });
  hub.refresh();
  res.status(201).json(deviceM2View(dev));
});

app.get("/api/devices/:did", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  res.json(deviceM2View(dev));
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
  pushConfigToDevice(dev);
  res.json(deviceM2View(dev));
});

// --- M3 USB, Flasher, SSE Stream & Device Token Routes ---
function findDeviceByMac(mac: string): number | null {
  const lower = mac.toLowerCase();
  for (const d of store.devices.values()) {
    if (d.mac?.toLowerCase() === lower) return d.id;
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
  const list = Array.from(store.devices.values()).map((d) => ({
    id: d.id,
    mac: d.mac || d.ble_address || "",
    name: d.name,
    kind: d.kind,
    chip: d.chip || boards[d.board_id]?.chip || (d.kind === "ble" ? "BLE" : "ESP32"),
    board: d.board_id,
    fw_version: d.fw_version || "1.0.0",
    token_revoked: Boolean(d.token_revoked),
    has_token: Boolean(d.token_hash),
    last_seen: d.last_seen || null,
    grp: store.groups.get(d.group_id)?.name || "Unzugeordnet",
    online: d.online,
  }));
  res.json(list);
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

app.get("/api/admin/usb", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const enabled = store.settings.get("usb_detect") === "1";
  const detected = enabled
    ? Array.from(usbDetected.values()).map((i) => ({ ...i, device: findDeviceByMac(i.mac) }))
    : [];
  res.json({
    enabled,
    ports: detected.map((d) => d.port),
    detected,
  });
});

app.post("/api/admin/usb/simulate", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  if (store.settings.get("usb_detect") !== "1") {
    res.status(400).json({ detail: "USB-Erkennung ist deaktiviert." });
    return;
  }
  const chipReq = String(req.body?.chip || "ESP32-C3");
  const variant = FIRMWARE_VARIANTS.find((v) => v.chip === chipReq) || FIRMWARE_VARIANTS[3];
  const port = `/dev/ttyACM${usbDetected.size}`;
  const info = {
    port,
    chip: variant.chip,
    mac: randomMac(),
    board_id: variant.board_id,
    device: null as number | null,
  };
  usbDetected.set(port, info);
  bus.publish("usb.found", info);
  res.json(info);
});

app.put("/api/admin/settings/usb-detect", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const enabled = Boolean(req.body?.enabled);
  store.settings.set("usb_detect", enabled ? "1" : "0");
  if (!enabled) {
    for (const info of usbDetected.values()) {
      bus.publish("usb.lost", info);
    }
    usbDetected.clear();
  }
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
  res.json({ ok: true });
});

app.get("/api/admin/firmware", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    version: "1.0.0",
    variants: FIRMWARE_VARIANTS.map(({ name, chip, label }) => ({ name, chip, label })),
  });
});

app.post("/api/admin/flash", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const port = String(req.body?.port ?? "");
  const variantName = String(req.body?.variant ?? "");
  const usbInfo = usbDetected.get(port);
  const fwVar = FIRMWARE_VARIANTS.find((v) => v.name === variantName);
  if (!usbInfo || !fwVar) {
    res.status(400).json({ detail: "Port oder Firmware-Variante ungültig." });
    return;
  }

  let ssid = store.settings.get("wifi_ssid") || "";
  if (req.body?.wifi_ssid) {
    ssid = String(req.body.wifi_ssid).trim();
    store.settings.set("wifi_ssid", ssid);
    store.settings.set("wifi_pass", String(req.body.wifi_pass ?? ""));
  }
  if (!ssid) {
    res.status(409).json({ detail: { need: "wifi", message: "WLAN-Daten fehlen." } });
    return;
  }

  const jobId = crypto.randomBytes(6).toString("hex");
  const job = {
    id: jobId,
    port,
    variant: variantName,
    state: "running" as "running" | "done" | "error",
    stage: "probe",
    pct: 5,
    msg: "Board wird geprüft (esptool probe)...",
    device: null as number | null,
  };
  flashJobs.set(jobId, job);
  bus.publish("flash", job);

  const steps: Array<{ delay: number; pct: number; stage: string; msg: string }> = [
    { delay: 400, pct: 25, stage: "write_flash", msg: `Flashe ${fwVar.label} (25 %)...` },
    { delay: 800, pct: 60, stage: "write_flash", msg: `Flashe ${fwVar.label} (60 %)...` },
    { delay: 1200, pct: 85, stage: "provision", msg: "Sende WLAN & Token per USB-Serial..." },
    { delay: 1600, pct: 100, stage: "hello", msg: "Gerät verbunden (hello empfangen) → Gruppe „Unzugeordnet“." },
  ];

  for (const st of steps) {
    setTimeout(() => {
      const cur = flashJobs.get(jobId);
      if (!cur) return;
      cur.pct = st.pct;
      cur.stage = st.stage;
      cur.msg = st.msg;
      if (st.pct === 100) {
        const existingId = findDeviceByMac(usbInfo.mac);
        let dev: Device;
        if (existingId && store.devices.has(existingId)) {
          dev = store.devices.get(existingId)!;
          dev.fw_version = "1.0.0";
          dev.online = true;
        } else {
          dev = store.createDevice({
            name: `${fwVar.chip} (${usbInfo.mac.slice(-5)})`,
            kind: "esp32",
            board_id: fwVar.board_id,
            variant: "a",
            virtual: false,
            group_id: UNASSIGNED_GROUP_ID,
            online: true,
            pins: [],
            mac: usbInfo.mac,
            chip: fwVar.chip,
            fw_version: "1.0.0",
            last_seen: new Date().toISOString(),
          });
        }
        cur.token = store.issueDeviceToken(dev.id);
        cur.device = dev.id;
        cur.state = "done";
        usbInfo.device = dev.id;
        bus.publish("device.online", { id: dev.id });
        hub.refresh();
      }
      bus.publish("flash", cur);
    }, st.delay);
  }

  res.json({ job: jobId });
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

// --- M5 BLE Autoscan & Plugins Routes ---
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
  res.json(store.bleConfig);
});

app.get("/api/ble/status", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    status: store.bleStatus,
    plugins: Object.values(BLE_PLUGINS).map((p) => ({
      id: p.id,
      label: p.label,
      bundle: p.bundle,
      capabilities: p.capabilities(),
    })),
    discovered_count: store.bleDiscovered.size,
  });
});

app.post("/api/ble/scan", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const simulate = Boolean(req.body?.simulate);
  if (!simulate) {
    store.bleStatus = "no_bluetooth";
    res.json({
      status: store.bleStatus,
      discovered: Array.from(store.bleDiscovered.values()),
      message: "Kein Bluetooth-Adapter im Container verfügbar. Nutze den Demo-BLE-Scan zum Testen der Plugins.",
    });
    return;
  }

  store.bleStatus = "idle";
  const alreadyAdded = new Set(
    Array.from(store.devices.values())
      .map((d) => d.ble_address)
      .filter(Boolean),
  );
  for (const adv of DEMO_BLE_ADVERTS) {
    if (alreadyAdded.has(adv.address) || store.bleIgnored.has(adv.address)) continue;
    const plugin = matchPlugin(adv);
    if (!plugin) continue;
    store.bleDiscovered.set(adv.address, {
      address: adv.address,
      name: adv.name || adv.address,
      rssi: adv.rssi,
      plugin: plugin.id,
      plugin_label: plugin.label,
    });
  }
  res.json({
    status: store.bleStatus,
    discovered: Array.from(store.bleDiscovered.values()),
  });
});

app.get("/api/ble/discovered", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(Array.from(store.bleDiscovered.values()));
});

app.post("/api/ble/discovered/:address/add", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = decodeURIComponent(String(req.params.address));
  const found = store.bleDiscovered.get(address);
  if (!found) {
    res.status(404).json({ detail: "Gerät nicht (mehr) entdeckt." });
    return;
  }
  const plugin = BLE_PLUGINS[found.plugin];
  if (!plugin) {
    res.status(400).json({ detail: "Unbekanntes Plugin." });
    return;
  }
  const name = String(req.body?.name ?? found.name).trim().slice(0, 60) || found.name;
  const groupId = Number(req.body?.group_id ?? UNASSIGNED_GROUP_ID);
  if (!store.groups.has(groupId)) {
    res.status(404).json({ detail: "Gruppe nicht gefunden." });
    return;
  }
  const dev = store.createDevice({
    name,
    kind: "ble",
    board_id: "ble-virtual",
    variant: "a",
    virtual: true,
    group_id: groupId,
    online: true,
    pins: [],
    chip: plugin.label,
    mac: address,
    ble_address: address,
    ble_plugin: plugin.id,
  });
  const bundle = store.createBundle({
    device_id: dev.id,
    group_id: groupId,
    name,
    type: plugin.bundle,
    pins: [1, 2, 3],
    options: { order: "RGB" },
    assumed: true,
  });
  applyBundleToDevice(bundle);
  store.bleDiscovered.delete(address);
  hub.refresh();
  res.json({ id: dev.id, bundle_id: bundle.id });
});

app.post("/api/ble/discovered/:address/ignore", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = decodeURIComponent(String(req.params.address));
  store.bleIgnored.add(address);
  store.bleDiscovered.delete(address);
  res.json({ ok: true });
});

// --- Static Web UIs ---
const publicDir = path.resolve(process.cwd(), "public");
app.use("/boards", express.static(path.join(publicDir, "boards")));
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
    const curUser = store.users.get(client.uid);
    const b = store.bundles.get(Number(msg.bundle_id));
    if (!b || store.getLevel(curUser, b.group_id) < 2) {
      hub.send(client, { type: "error", message: "Keine Berechtigung für dieses Gerät." });
      return;
    }
    try {
      setBundleState(b, msg.value);
    } catch (err) {
      hub.send(client, { type: "error", message: err instanceof Error ? err.message : "Fehler" });
      return;
    }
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
        if (dev.mac && String(msg.mac || "").toLowerCase() !== dev.mac.toLowerCase()) {
          ws.close(4002);
          return;
        }
        welcomed = true;
        clearTimeout(helloTimeout);
        dev.online = true;
        dev.chip = msg.chip || dev.chip;
        dev.fw_version = msg.fw || dev.fw_version;
        dev.last_seen = new Date().toISOString();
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
        for (const b of store.bundles.values()) {
          if (b.device_id === deviceId && b.pins[0] === msg.pin && (b.type === "sensor" || b.type === "button")) {
            b.state = b.type === "sensor" ? { value: msg.v } : { pressed: Boolean(msg.v) };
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
      bus.publish("device.offline", { id: deviceId });
      for (const b of store.bundles.values()) {
        if (b.device_id === deviceId) hub.publish(b.id);
      }
    }
  });
});

server.on("upgrade", (req, socket, head) => {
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

server.listen(PORT, HOST, () => {
  console.log(`Smarthome server running on http://${HOST}:${PORT}`);
});
