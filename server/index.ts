import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import cookieParser from "cookie-parser";

const execFileAsync = promisify(execFile);
import express, { Request, Response, NextFunction } from "express";
import { WebSocketServer, WebSocket } from "ws";
import { clearMacropadBuildCaches } from "../macropad-app/firmware-helper.js";
import {
  disconnectBleDevice,
  findTestBlePeripheral,
  probeTcpEndpoint,
  readBleCharacteristic,
  scanRealBluetooth,
  scanRealBluetoothAsync,
  scanRealSerialPorts,
  testBridge,
  writeBleCharacteristic,
} from "./adapters.js";
import {
  AutomationAction,
  AutomationCondition,
  AutomationEngine,
  isValidIanaTimeZone,
  TriggerType,
  validateActions,
  validateConditions,
  validateTrigger,
} from "./automations.js";
import {
  BLE_PLUGINS,
  decodeBleValue,
  detectBleProfile,
  encodeBleValue,
  isRandomMacPlugin,
  matchPlugin,
  STANDARD_GATT_PROFILES,
} from "./ble.js";
import { FUNCTIONS, HardwareProtocol, loadBoards, PinAssignment, validatePins } from "./boards.js";
import {
  AVAILABLE_EFFECTS,
  BundleType,
  clean,
  computeGroupCapabilities,
  CONTROL,
  filterPayloadForBundle,
  NEED,
  toPins,
  validOptions,
} from "./bundles.js";
import { DeviceCommsManager, DomainEvent } from "./comms.js";
import {
  executeFlowGraph,
  FLOW_NODE_CATALOG,
  type FlowEdge,
  type FlowNode,
  validateFlowGraph,
} from "./flows.js";
import {
  getModuleDependenciesInfo,
  MODULE_CATEGORIES,
  resolveModuleState,
  validateModuleUpdates,
} from "./modules.js";
import {
  BleDataFormat,
  BleServiceConfig,
  computeCanonicalDeviceKey,
  connectionTypesForBoard,
  ConnectionType,
  DeviceRole,
  DeviceType,
  inferAddressType,
  normalizeMac,
  TechnicalErrorDetails,
} from "./devices.js";
import { generateMicrocontrollerFirmware, listFirmwareBins, resolveFirmwareBinPath } from "./firmware.js";
import { inferControllerFamily } from "./firmware-modules/hal.js";
import { activeFlashControls, activePortJobs, bus, FIRMWARE_VARIANTS, flashJobs, normalizePortKey, pruneCompletedFlashJobs } from "./flasher.js";
import {
  detectFlashToolchainsAsync,
  discoverSerialPorts,
  executeRealToolchainFlash,
  formatStructuredPortError,
  probeSerialController,
} from "./ports.js";
import {
  probeThirdPartyHttpDevice,
  scanZigbeeCoordinators,
  THIRD_PARTY_CATALOG,
  ThirdPartyEcosystem,
} from "./integrations.js";
import {
  computeValueStep,
  FlowBlock,
  hexToHsl,
  hslToHex,
  MacropadBinding,
  MacropadCondition,
  MacropadController,
  MacropadEncoderMode,
  MacropadSequenceStep,
  normalizeEncoderConfig,
  normalizeMacropadController,
  resolveEncoderConfigDefaults,
  stepBrightness,
  stepHueHex,
  switchMacropadProfile,
  validateMacropadConfig,
} from "./macropad.js";
import {
  CommandLifecycleRecord,
  CommandLifecycleStage,
  evaluateCompoundCondition,
} from "./macropad-engine.js";
import { NotificationManager } from "./notifications.js";
import { compareVersions, OtaManager } from "./ota.js";
import { resolveAndValidateOutboundUrl } from "./protocols/net-guard.js";
import { getSensorDriver, listSensorDrivers } from "./sensors.js";
import {
  Bundle,
  Device,
  getInstanceMode,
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

const rawEnvPort = process.env.SMARTHOME_PORT || process.env.PORT;
const resolvedPortStr =
  !process.env.SMARTHOME_PORT && process.env.NGINX_PORT && rawEnvPort === process.env.NGINX_PORT
    ? process.env.DEFAULT_APP_PORT || "3000"
    : rawEnvPort;
const PORT = Number(resolvedPortStr || process.env.DEFAULT_APP_PORT || 3000);
const HOST = (process.env.SMARTHOME_HOST || process.env.HOST || "").trim() || "0.0.0.0";
const INSTANCE_MODE = getInstanceMode();
const IS_TEST_INSTANCE = INSTANCE_MODE === "test";
const TEST_API_KEY = process.env.SMARTHOME_TEST_API_KEY || (IS_TEST_INSTANCE ? "smarthome-local-test-key" : "");

const boards = loadBoards();

function resolveTrustProxySetting(): boolean | number {
  const raw = (process.env.SMARTHOME_TRUST_PROXY || "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false" || raw === "0") return false;
  if (/^\d+$/.test(raw)) return Math.min(10, Number(raw));
  return process.env.K_SERVICE ? 1 : false;
}

const TRUST_PROXY_SETTING = resolveTrustProxySetting();

const app = express();
app.set("trust proxy", TRUST_PROXY_SETTING);
app.disable("x-powered-by");
const jsonDefault = express.json({ limit: "8mb" });
const jsonRestore = express.json({ limit: "25mb" });
const jsonOtaUpload = express.json({ limit: "32mb" });
app.use((req, res, next) => {
  if (req.path === "/api/admin/restore") return jsonRestore(req, res, next);
  if (req.path === "/api/ota/releases" && req.method === "POST") return jsonOtaUpload(req, res, next);
  return jsonDefault(req, res, next);
});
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

  const xfHost = TRUST_PROXY_SETTING ? req.headers["x-forwarded-host"] : undefined;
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
  if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted) return true;
  if (req.secure) return true;
  if (TRUST_PROXY_SETTING) {
    const xfProto = req.headers["x-forwarded-proto"];
    if (typeof xfProto === "string" && xfProto.split(",")[0].trim().toLowerCase() === "https") {
      return true;
    }
  }
  return false;
}

function resolveFirmwareWsUrl(req: Request): string {
  const overrideRaw = typeof req.query?.ws_url === "string" ? req.query.ws_url.trim() : "";
  if (overrideRaw) {
    try {
      const parsed = new URL(overrideRaw);
      if ((parsed.protocol === "ws:" || parsed.protocol === "wss:") && parsed.hostname && !parsed.username && !parsed.password) {
        const cleanPath = `${parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "/ws/device"}${parsed.search || ""}`;
        const portPart = parsed.port ? `:${parsed.port}` : "";
        return `${parsed.protocol}//${parsed.hostname}${portPart}${cleanPath}`;
      }
    } catch {
      // ignore invalid override and fall back to request-derived URL
    }
  }

  let isTls = isHttpsRequest(req);
  if (!isTls) {
    const xfProto = req.headers["x-forwarded-proto"];
    if (typeof xfProto === "string" && xfProto.split(",")[0].trim().toLowerCase() === "https") {
      isTls = true;
    }
  }
  if (!isTls) {
    const cfVisitor = req.headers["cf-visitor"];
    if (typeof cfVisitor === "string" && /"scheme"\s*:\s*"https"/i.test(cfVisitor)) {
      isTls = true;
    }
  }
  if (!isTls) {
    for (const hdr of [req.headers.origin, req.headers.referer]) {
      if (typeof hdr === "string" && hdr.toLowerCase().startsWith("https://")) {
        try {
          const u = new URL(hdr);
          const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
          if (reqHost && u.host.toLowerCase() === reqHost) {
            isTls = true;
            break;
          }
        } catch {
          // ignore invalid header
        }
      }
    }
  }

  const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || `127.0.0.1:${PORT}`).split(",")[0].trim();
  let hostHeader = rawHost || `127.0.0.1:${PORT}`;
  if (isTls && /:80$/i.test(hostHeader)) {
    hostHeader = hostHeader.replace(/:80$/i, "");
  }
  try {
    const proto = isTls ? "wss" : "ws";
    const u = new URL(`${proto}://${hostHeader}/ws/device`);
    const portPart = u.port ? `:${u.port}` : "";
    return `${proto}://${u.hostname}${portPart}/ws/device`;
  } catch {
    return `${isTls ? "wss" : "ws"}://127.0.0.1:${PORT}/ws/device`;
  }
}

function isValidHstsDomain(req: Request): boolean {
  const rawHost =
    (TRUST_PROXY_SETTING && typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"].split(",")[0]
      : req.headers.host) || "";
  const cleanHost = rawHost
    .trim()
    .replace(/^\[([^\]]+)\](:\d+)?$/, "$1")
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (!cleanHost) return false;
  if (cleanHost === "localhost" || cleanHost.endsWith(".localhost") || cleanHost.endsWith(".local")) return false;
  if (net.isIP(cleanHost) !== 0) return false;
  return cleanHost.includes(".");
}

function shouldSendHsts(req: Request): boolean {
  return process.env.SMARTHOME_HSTS_ENABLED === "1" && isHttpsRequest(req) && isValidHstsDomain(req);
}

function isCrossSitePreviewHttpsRequest(req: Request): boolean {
  if (isHttpsRequest(req)) return true;
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  const referer = typeof req.headers.referer === "string" ? req.headers.referer : "";
  const candidates = [origin, referer].filter(Boolean);
  for (const raw of candidates) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:") {
        const host = u.hostname.toLowerCase();
        if (host.endsWith(".run.app")) return true;
        if (req.headers["sec-fetch-site"] === "cross-site") return true;
      }
    } catch {
      // ignore invalid URL headers
    }
  }
  return false;
}

function setSessionCookie(req: Request, res: Response, rawToken: string) {
  if (isCrossSitePreviewHttpsRequest(req)) {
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
  if (isCrossSitePreviewHttpsRequest(req)) {
    res.setHeader(
      "Set-Cookie",
      "sid=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure; Partitioned",
    );
  } else {
    res.clearCookie("sid", { path: "/" });
  }
}

function safeTimingEqual(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, "utf8");
  const b = Buffer.from(bStr, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (shouldSendHsts(req)) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }

  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    const isTestBridgeRoute = IS_TEST_INSTANCE && req.path.startsWith("/api/test-bridge/");
    const hasPluginKeyHeader = req.path.startsWith("/api/plugins/macropad/") && Boolean(req.headers["x-macropad-plugin-key"]);
    const isStudioPairingInit = req.path === "/api/plugins/macropad/pairing-request" && !req.cookies?.sid;
    if (!isTestBridgeRoute && !hasPluginKeyHeader && !isStudioPairingInit && !isAllowedOrigin(req)) {
      res.status(403).json({ detail: "Ungültiger Ursprung." });
      return;
    }

    const csrfExemptPaths = new Set(["/api/login", "/api/setup", "/api/logout"]);
    const isDeviceTokenRoute =
      req.path.startsWith("/api/ota/") ||
      /^\/api\/devices\/\d+\/telemetry$/.test(req.path) ||
      req.path === "/api/devices/macropad/command";
    const hasBearer =
      typeof req.headers.authorization === "string" &&
      req.headers.authorization.toLowerCase().startsWith("bearer ");

    if (
      !csrfExemptPaths.has(req.path) &&
      !isTestBridgeRoute &&
      !hasPluginKeyHeader &&
      !isDeviceTokenRoute &&
      !hasBearer &&
      req.cookies?.sid
    ) {
      const sessionLookup = store.userForSession(String(req.cookies.sid));
      if (sessionLookup) {
        const headerToken = String(req.headers["x-csrf-token"] || "");
        if (!safeTimingEqual(headerToken, sessionLookup.session.csrfToken)) {
          res.status(403).json({ detail: "Ungültiges oder fehlendes CSRF-Token." });
          return;
        }
      }
    }
  }
  if (req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
});

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (!k) continue;
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(rawVal);
    } catch {
      // Malformed percent-encoding in cookie: reject value safely instead of throwing URIError
      out[k] = "";
    }
  }
  return out;
}

function extractSessionToken(req: Request): string | undefined {
  if (req.cookies?.sid) return String(req.cookies.sid);
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return undefined;
}

function getAuthSession(req: Request) {
  return store.userForSession(extractSessionToken(req));
}

function getAuthUser(req: Request): User | null {
  const found = getAuthSession(req);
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

function authenticateDeviceBearer(req: Request, expectedDeviceId?: number): Device | null {
  const auth = req.headers.authorization || "";
  const [scheme, token] = auth.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  const [devIdStr, secret] = token.split(".");
  const did = Number(devIdStr);
  if (!Number.isInteger(did) || !secret) return null;
  if (expectedDeviceId !== undefined && did !== expectedDeviceId) return null;
  const dev = store.devices.get(did);
  if (!dev || dev.token_revoked || !dev.token_hash) return null;
  if (!safeTimingEqual(dev.token_hash, sha256(secret))) return null;
  return dev;
}

const MAX_RATE_LIMIT_ENTRIES = 10_000;

function pruneRateLimitEntries(nowSec: number) {
  for (const [k, entry] of store.fails.entries()) {
    if (entry.lockedUntil <= nowSec && nowSec - entry.lastAt > 3600) {
      store.fails.delete(k);
    }
  }
  while (store.fails.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = store.fails.keys().next().value;
    if (oldestKey === undefined) break;
    store.fails.delete(oldestKey);
  }
}

function checkRateLimit(ip: string, userKey: string): number {
  const now = Date.now() / 1000;
  const wIp = store.fails.get(`ip:${ip}`);
  const wUserIp = store.fails.get(`user_ip:${userKey}:${ip}`);
  const waitIp = wIp && wIp.lockedUntil > now ? Math.ceil(wIp.lockedUntil - now) : 0;
  const waitUserIp = wUserIp && wUserIp.lockedUntil > now ? Math.ceil(wUserIp.lockedUntil - now) : 0;
  return Math.max(waitIp, waitUserIp);
}

function recordFail(key: string, threshold: number) {
  const now = Date.now() / 1000;
  if (store.fails.size >= MAX_RATE_LIMIT_ENTRIES) {
    pruneRateLimitEntries(now);
  }
  const existing = store.fails.get(key);
  const entry = existing || { count: 0, lockedUntil: 0, lastAt: 0 };
  if (now - entry.lastAt > 3600) entry.count = 0;
  entry.count += 1;
  entry.lastAt = now;
  if (entry.count >= threshold) {
    entry.lockedUntil = now + Math.min(2 ** (entry.count - threshold + 1), 900);
  }
  // Re-insert so Map retains LRU insertion order
  if (existing) store.fails.delete(key);
  store.fails.set(key, entry);
}

function bundleView(b: Bundle, lv: PermLevelNum) {
  const dev = store.devices.get(b.device_id);
  const online = dev ? dev.online : false;
  const status = dev ? dev.status || (online ? "online" : "unknown") : "offline";
  const connectivityStatus = dev
    ? dev.connectivity_status || (online ? "online" : status === "error" ? "offline" : status)
    : "offline";
  const warn = dev ? store.evaluateDeviceWarning(dev) : { active: false, acknowledged: false, info: null };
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
    status,
    connectivity_status: connectivityStatus,
    missed_heartbeats: dev?.missed_heartbeats || 0,
    last_health_check_at: dev?.last_health_check_at || null,
    error_message: dev?.error_message || null,
    last_error_details: dev?.last_error_details || null,
    offline_since: !online && dev?.offline_since ? dev.offline_since : null,
    can_control: lv >= 2,
    assumed: Boolean(b.assumed),
    no_status_feedback: Boolean(dev?.no_status_feedback || b.assumed),
    warning_active: warn.active,
    warning_acknowledged: warn.acknowledged,
    warning_info: warn.info,
    last_hex: b.last_hex || null,
  };
}

function parseDeviceRoleAndUser(
  rawRole: unknown,
  rawUserId: unknown,
  existing?: Device,
):
  | { ok: true; deviceRole: DeviceRole; macropadUserId: number | null }
  | { ok: false; status: number; code: string; detail: string } {
  let deviceRole: DeviceRole;
  if (rawRole !== undefined && rawRole !== null && rawRole !== "") {
    const normalized = String(rawRole).trim().toLowerCase();
    if (normalized !== "microcontroller" && normalized !== "macropad") {
      return {
        ok: false,
        status: 422,
        code: "INVALID_DEVICE_ROLE",
        detail: "Ungültiger Gerätetyp. Erlaubt sind „microcontroller“ oder „macropad“.",
      };
    }
    deviceRole = normalized;
  } else {
    deviceRole = existing?.device_role || (existing?.device_type === "macropad" ? "macropad" : "microcontroller");
  }

  if (deviceRole === "microcontroller") {
    return { ok: true, deviceRole: "microcontroller", macropadUserId: null };
  }

  const candidateRaw =
    rawUserId !== undefined
      ? rawUserId
      : existing && existing.device_role === "macropad"
        ? existing.macropad_user_id
        : undefined;

  if (candidateRaw === undefined || candidateRaw === null || candidateRaw === "") {
    return {
      ok: false,
      status: 422,
      code: "MACROPAD_USER_REQUIRED",
      detail: "Für ein Macropad muss ein vorhandener Server-Benutzer ausgewählt werden.",
    };
  }
  const uid = Number(candidateRaw);
  if (!Number.isInteger(uid) || uid <= 0) {
    return {
      ok: false,
      status: 422,
      code: "MACROPAD_USER_REQUIRED",
      detail: "Ungültige Benutzer-ID für die Macropad-Ausführung.",
    };
  }
  const u = store.users.get(uid);
  if (!u) {
    return {
      ok: false,
      status: 422,
      code: "MACROPAD_USER_NOT_FOUND",
      detail: "Der ausgewählte Server-Benutzer wurde nicht gefunden.",
    };
  }
  if (u.role === "admin") {
    return {
      ok: false,
      status: 422,
      code: "MACROPAD_ADMIN_FORBIDDEN",
      detail:
        "Ein Macropad darf aus Sicherheitsgründen nicht mit Administratorrechten verknüpft werden. Bitte einen normalen Benutzer auswählen.",
    };
  }
  if (!u.active) {
    return {
      ok: false,
      status: 422,
      code: "MACROPAD_USER_INACTIVE",
      detail: `Benutzer „${u.name}“ ist deaktiviert und kann nicht für ein Macropad verwendet werden.`,
    };
  }
  return { ok: true, deviceRole: "macropad", macropadUserId: u.id };
}

function resolveMacropadExecutionUser(
  dev: Device,
  opts?: { allowLegacyUnscoped?: boolean },
):
  | { ok: true; user: User | null; scoped: boolean }
  | { ok: false; code: string; message: string } {
  const effectiveRole: DeviceRole =
    dev.device_role || (dev.device_type === "macropad" ? "macropad" : "microcontroller");
  if (dev.kind !== "microcontroller" || effectiveRole !== "macropad") {
    return {
      ok: false,
      code: "NOT_A_MACROPAD",
      message: "Gerät ist als normaler Microcontroller konfiguriert und darf keine Macropad-Befehle ausführen.",
    };
  }
  if (dev.macropad_user_id !== null && dev.macropad_user_id !== undefined) {
    const u = store.users.get(dev.macropad_user_id);
    if (!u) {
      return {
        ok: false,
        code: "MACROPAD_USER_INVALID",
        message: "Der diesem Macropad zugewiesene Server-Benutzer existiert nicht mehr.",
      };
    }
    if (u.role !== "user") {
      return {
        ok: false,
        code: "MACROPAD_ADMIN_FORBIDDEN",
        message: "Aus Sicherheitsgründen dürfen Macropad-Befehle nicht mit Administratorrechten ausgeführt werden.",
      };
    }
    if (!u.active) {
      return {
        ok: false,
        code: "MACROPAD_USER_INVALID",
        message: `Der zugewiesene Server-Benutzer „${u.name}“ ist deaktiviert.`,
      };
    }
    return { ok: true, user: u, scoped: true };
  }
  if (opts?.allowLegacyUnscoped && dev.studio_legacy_unscoped) {
    return { ok: true, user: null, scoped: false };
  }
  return {
    ok: false,
    code: "MACROPAD_USER_INVALID",
    message: "Diesem Macropad ist kein gültiger Server-Benutzer zugewiesen.",
  };
}

function deviceEditorView(d: Device) {
  const isMcu = d.kind === "microcontroller";
  const role: DeviceRole | undefined = isMcu
    ? d.device_role || (d.device_type === "macropad" ? "macropad" : "microcontroller")
    : undefined;
  return {
    id: d.id,
    device_uid: d.device_uid,
    name: d.name,
    kind: d.kind,
    device_type: d.device_type,
    device_role: role,
    macropad_user_id: isMcu && role === "macropad" ? d.macropad_user_id ?? null : null,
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
  const warn = store.evaluateDeviceWarning(d);
  const isMcu = d.kind === "microcontroller";
  const role: DeviceRole | undefined = isMcu
    ? d.device_role || (d.device_type === "macropad" ? "macropad" : "microcontroller")
    : undefined;
  const mpUser =
    isMcu && role === "macropad" && typeof d.macropad_user_id === "number"
      ? store.users.get(d.macropad_user_id)
      : undefined;
  return {
    id: d.id,
    device_uid: d.device_uid,
    canonical_key: d.canonical_key || null,
    name: d.name,
    kind: d.kind,
    device_type: d.device_type,
    device_role: role,
    macropad_user_id: isMcu && role === "macropad" ? d.macropad_user_id ?? null : null,
    macropad_user_name: isMcu && role === "macropad" ? mpUser?.name || null : null,
    macropad_user_active: isMcu && role === "macropad" ? Boolean(mpUser && mpUser.active && mpUser.role === "user") : false,
    manufacturer: d.manufacturer,
    model: d.model,
    connection_type: d.connection_type,
    status: d.status || (d.online ? "online" : "unknown"),
    connectivity_status: d.connectivity_status || (d.online ? "online" : d.status === "error" ? "offline" : d.status || "unknown"),
    online: d.online,
    offline_since: !d.online && d.offline_since ? d.offline_since : null,
    error_message: d.error_message || null,
    last_error_details: d.last_error_details || null,
    missed_heartbeats: d.missed_heartbeats || 0,
    last_health_check_at: d.last_health_check_at || null,
    no_status_feedback: Boolean(d.no_status_feedback),
    warning_active: warn.active,
    warning_acknowledged: warn.acknowledged,
    warning_info: warn.info,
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
    allow_tokenless: Boolean(d.allow_tokenless),
    last_seen: d.last_seen || null,
    grp,
    pins: d.pins,
    ble_plugin: d.ble_plugin || null,
    ble_last_hex: d.ble_last_hex || null,
    protocol_version: d.protocol_version ?? null,
  };
}

// --- WebSocket UI Hub (/ws/ui) & Device Sockets (/ws/device) ---
const deviceSockets = new Map<number, WebSocket>();

interface PendingDevicePairing {
  id: string;
  kind: "device" | "macropad_studio";
  ws: WebSocket | null;
  remote_ip: string;
  chip: string;
  mac: string;
  fw: string;
  proto: number;
  controller_id: string;
  name: string;
  auth_hint_device_id: number | null;
  token_supplied: boolean;
  token_reason: string;
  matched_device_id: number | null;
  matched_device_name: string | null;
  suggested_board_id: string;
  received_at: string;
  last_attempt_at: string;
  disconnect_timer: ReturnType<typeof setTimeout> | null;
  secret_hash?: string;
  activateOnApprove?: (dev: Device, issuedToken?: string) => void;
}

interface ResolvedStudioPairing {
  status: "approved" | "rejected";
  secret_hash: string;
  plugin_key?: string;
  message?: string;
  expires_at: number;
}

interface DeviceWsConnectionCtx {
  deviceId: number | null;
  remoteIp: string;
  authHintId: number | null;
  tokenSupplied: boolean;
  tokenReason: string;
}

const MAX_PENDING_PAIRINGS = 30;
const PENDING_DISCONNECT_GRACE_MS = 10 * 60 * 1000;
const pendingDevicePairings = new Map<string, PendingDevicePairing>();
const resolvedStudioPairings = new Map<string, ResolvedStudioPairing>();

function pruneResolvedStudioPairings() {
  const now = Date.now();
  for (const [k, v] of resolvedStudioPairings.entries()) {
    if (v.expires_at <= now) resolvedStudioPairings.delete(k);
  }
  while (resolvedStudioPairings.size > 50) {
    const oldest = resolvedStudioPairings.keys().next().value;
    if (!oldest) break;
    resolvedStudioPairings.delete(oldest);
  }
}

function serializePendingPairing(p: PendingDevicePairing) {
  return {
    id: p.id,
    kind: p.kind,
    remote_ip: p.remote_ip,
    chip: p.chip,
    mac: p.mac,
    fw: p.fw,
    proto: p.proto,
    controller_id: p.controller_id,
    name: p.name,
    auth_hint_device_id: p.auth_hint_device_id,
    token_supplied: p.token_supplied,
    token_reason: p.token_reason,
    matched_device_id: p.matched_device_id,
    matched_device_name: p.matched_device_name,
    suggested_board_id: p.suggested_board_id,
    received_at: p.received_at,
    last_attempt_at: p.last_attempt_at,
    connected: p.kind === "macropad_studio" ? true : Boolean(p.ws && p.ws.readyState === WebSocket.OPEN),
  };
}

function broadcastAdminEvent(payload: unknown): number {
  let count = 0;
  for (const c of [...hub.clients]) {
    const user = store.users.get(c.uid);
    if (user && user.active && user.role === "admin") {
      hub.send(c, payload);
      count++;
    }
  }
  return count;
}

function suggestBoardIdFromChip(chipRaw: string): string {
  const c = chipRaw.toLowerCase().replace(/[^a-z0-9]/g, "");
  const candidates =
    c.includes("s3")
      ? ["esp32s3-devkitc-1", "esp32s3-xiao"]
      : c.includes("c6")
        ? ["esp32c6-devkitc-1", "esp32c6-xiao"]
        : c.includes("c3")
          ? ["esp32c3-devkitm", "esp32c3-supermini"]
          : c.includes("s2")
            ? ["esp32s2-mini"]
            : c.includes("8266")
              ? ["esp8266-nodemcu", "esp8266-d1-mini"]
              : c.includes("rp2040") || c.includes("pico")
                ? ["rpi-pico-w", "rpi-pico-2-w"]
                : ["esp32-devkit-30", "esp32-devkit-38"];
  for (const id of candidates) {
    if (boards[id]) return id;
  }
  return Object.keys(boards)[0] || "esp32-devkit-30";
}

function findTokenlessApprovedDevice(mac: string): Device | undefined {
  const norm = (normalizeMac(mac) || "").toLowerCase();
  if (!norm) return undefined;
  for (const d of store.devices.values()) {
    if (d.kind !== "microcontroller" || d.token_revoked || !d.allow_tokenless) continue;
    const devMac = (normalizeMac(d.mac) || "").toLowerCase();
    if (devMac && devMac === norm) {
      return d;
    }
  }
  return undefined;
}

function findSuggestedDeviceForPairing(params: {
  mac: string;
  controllerId: string;
  authHintId: number | null;
}): Device | undefined {
  if (params.controllerId) {
    const mp = store.macropads.get(params.controllerId);
    if (mp?.smarthome_device_id) {
      const linked = store.devices.get(mp.smarthome_device_id);
      if (linked && linked.kind === "microcontroller") return linked;
    }
  }
  if (params.authHintId !== null) {
    const hinted = store.devices.get(params.authHintId);
    if (hinted && hinted.kind === "microcontroller") return hinted;
  }
  const norm = (normalizeMac(params.mac) || "").toLowerCase();
  if (norm) {
    for (const d of store.devices.values()) {
      if (d.kind !== "microcontroller") continue;
      const dm = (normalizeMac(d.mac) || "").toLowerCase();
      if (dm && dm === norm) return d;
    }
  }
  return undefined;
}

function activateConnectedDeviceSession(
  ws: WebSocket,
  deviceId: number,
  dev: Device,
  meta: { chip?: string; fw?: string; proto?: number; mac?: string },
) {
  const prev = deviceSockets.get(deviceId);
  if (prev && prev !== ws) {
    try {
      prev.close(4000);
    } catch {
      // ignore
    }
  }
  deviceSockets.set(deviceId, ws);
  if (meta.chip) dev.chip = meta.chip;
  if (meta.fw) dev.fw_version = meta.fw;
  if (meta.proto) dev.protocol_version = Number(meta.proto) || 1;
  if (meta.mac && !dev.mac) dev.mac = normalizeMac(meta.mac) || meta.mac;
  comms.recordDeviceHeartbeat(deviceId);
  pushConfigToDevice(dev);
  for (const b of store.bundles.values()) {
    if (b.device_id === deviceId) {
      if (CONTROL.has(b.type)) {
        const pins = toPins(b.type, b.pins, b.options, b.state);
        const syncCmdId = `sync_${Date.now()}_${b.id}`;
        sendToDevice(deviceId, {
          t: "set",
          cmd_id: syncCmdId,
          bundle: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
          fade_ms: b.options.fade_ms ?? 0,
        });
      }
      hub.publish(b.id);
    }
  }
}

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
  sendToDevice(dev.id, {
    t: "config",
    rev: Math.floor(Date.now() / 1000),
    device_role: dev.device_role || (dev.device_type === "macropad" ? "macropad" : "microcontroller"),
    pins,
  });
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
    const payload: Record<string, unknown> = { type: "snapshot", bundles: items };
    if (user.role === "admin") {
      payload.pending_pairings = Array.from(pendingDevicePairings.values()).map(serializePendingPairing);
    }
    this.send(c, payload);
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

const notifications = new NotificationManager(store);
const ota = new OtaManager(store);

let automations: AutomationEngine;

const comms = new DeviceCommsManager(store, deviceSockets, IS_TEST_INSTANCE, {
  publishBundle: (bundleId) => hub.publish(bundleId),
  refreshUi: (uid) => hub.refresh(uid),
  onDomainEvent: (ev) => {
    automations.handleDomainEvent(ev).catch((err) => {
      console.error("[Automation] Fehler bei Ereignisverarbeitung:", err);
    });
    evaluateFlowsForEvent(ev).catch((err) => {
      console.error("[Flows] Fehler bei Ereignisverarbeitung:", err);
    });
    if (
      ev.type === "device.offline" ||
      ev.type === "device.online" ||
      ev.type === "water_leak" ||
      ev.type === "alarm" ||
      ev.type === "ota.error"
    ) {
      const titleMap: Record<string, string> = {
        "device.offline": "Gerät offline",
        "device.online": "Gerät wieder online",
        water_leak: "Wasserleck erkannt!",
        alarm: "Sicherheitsalarm ausgelöst!",
        "ota.error": "OTA-Update fehlgeschlagen",
      };
      notifications
        .dispatch({
          eventType: ev.type,
          title: titleMap[ev.type] || "Smarthome-Ereignis",
          message: ev.message || `Ereignis ${ev.type} bei Gerät #${ev.device_id ?? "-"}`,
        })
        .catch((err) => {
          console.error("[Notifications] Fehler beim Versand:", err);
        });
    }
  },
  emitCommandStatus: (payload) => {
    const b = store.bundles.get(payload.bundle_id);
    if (!b) return;
    for (const c of [...hub.clients]) {
      const user = store.users.get(c.uid);
      if (store.getLevelForBundle(user, b) >= 1) {
        hub.send(c, { type: "command_status", ...payload });
      }
    }
  },
});

automations = new AutomationEngine({
  store,
  executeBundle: async (bundleId, value) => {
    const b = store.bundles.get(bundleId);
    if (!b) return { ok: false, message: "Bundle nicht gefunden." };
    const r = await comms.executeBundleCommand({ bundle: b, value, userId: 0 });
    return { ok: r.ok, message: r.message };
  },
  publishMqtt: async (topic, payload) =>
    comms.mqtt.publish(
      topic,
      typeof payload === "string" || (payload && typeof payload === "object")
        ? (payload as string | Record<string, unknown>)
        : String(payload ?? ""),
      { qos: 1 },
    ),
  sendNotification: async (opts) => {
    await notifications.dispatch(opts);
  },
});

if (process.env.SMARTHOME_NO_LISTEN !== "1") {
  comms.startHealthMonitor();
  automations.start();
}

function sendDuplicateError(res: Response, dup: Device, protocol: string, address: string) {
  const errDetails: TechnicalErrorDetails = {
    cause: `Gerät „${dup.name}“ (${address}) ist bereits registriert (ID #${dup.id}). Doppelte Registrierung verhindert.`,
    code: "DUPLICATE_DEVICE",
    timestamp: new Date().toISOString(),
    protocol,
    device_id: dup.id,
    address,
  };
  res.status(409).json({
    detail: errDetails.cause,
    code: "DUPLICATE_DEVICE",
    existing_device: deviceFullView(dup),
    error_details: errDetails,
  });
}

// --- Auth & Initial Setup Routes ---
app.get("/api/auth/config", (_req: Request, res: Response) => {
  res.json({
    setupRequired: store.users.size === 0,
    instanceMode: INSTANCE_MODE,
    features: {
      macropad_plugin: store.isMacropadPluginEnabled(),
    },
  });
});

app.post("/api/setup", (req: Request, res: Response) => {
  const ip = req.ip || "unknown";
  const wait = checkRateLimit(ip, "__setup__");
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ detail: `Zu viele Versuche. Bitte in ${wait} s erneut versuchen.` });
    return;
  }
  if (store.users.size > 0) {
    recordFail(`ip:${ip}`, 15);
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
  const { rawToken, csrfToken } = store.createSession(admin.id, {
    userAgent: String(req.headers["user-agent"] || ""),
    ip,
  });
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "setup.admin_created",
    target_type: "user",
    target_id: String(admin.id),
    ip,
  });
  setSessionCookie(req, res, rawToken);
  const body: Record<string, unknown> = {
    ok: true,
    user: { id: admin.id, name: admin.name, role: admin.role },
    csrf_token: csrfToken,
  };
  if (isCrossSitePreviewHttpsRequest(req)) {
    body.session_token = rawToken;
  }
  res.status(201).json(body);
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
    recordFail(`user_ip:${userKey}:${ip}`, 5);
    store.db.appendAudit({
      username: name || "unknown",
      action: "auth.login_failed",
      ip,
    });
    res.status(401).json({ detail: "Name oder Passwort falsch." });
    return;
  }

  store.fails.delete(`user_ip:${userKey}:${ip}`);
  const { rawToken, csrfToken } = store.createSession(user.id, {
    userAgent: String(req.headers["user-agent"] || ""),
    ip,
  });
  store.db.appendAudit({
    user_id: user.id,
    username: user.name,
    action: "auth.login",
    ip,
  });
  setSessionCookie(req, res, rawToken);
  const body: Record<string, unknown> = {
    ok: true,
    user: { id: user.id, name: user.name, role: user.role },
    csrf_token: csrfToken,
  };
  if (isCrossSitePreviewHttpsRequest(req)) {
    body.session_token = rawToken;
  }
  res.json(body);
});

app.post("/api/logout", (req: Request, res: Response) => {
  const sid = extractSessionToken(req);
  const sess = store.userForSession(sid);
  if (sess) {
    store.db.appendAudit({
      user_id: sess.user.id,
      username: sess.user.name,
      action: "auth.logout",
      ip: req.ip || null,
    });
  }
  store.deleteSessionByRawToken(sid);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get("/api/me", (req: Request, res: Response) => {
  const sess = getAuthSession(req);
  if (!sess) {
    res.status(401).json({ detail: "Bitte anmelden." });
    return;
  }
  const { user, session } = sess;
  res.json({
    id: user.id,
    name: user.name,
    role: user.role,
    csrf_token: session.csrfToken,
    groups: store.groupsForUser(user),
    instanceMode: INSTANCE_MODE,
    features: {
      macropad_plugin: store.isMacropadPluginEnabled(),
    },
    modules: resolveModuleState(store.db.getModuleSettingsMap()),
  });
});

app.post("/api/auth/password", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const ip = req.ip || "unknown";
  const wait = checkRateLimit(ip, `pw:${user.id}`);
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ detail: `Zu viele Versuche. Bitte in ${wait} s erneut versuchen.` });
    return;
  }
  const cur = String(req.body?.current_password ?? "");
  const nextPw = String(req.body?.new_password ?? "");
  if (!verifyPassword(cur, user.pwHash)) {
    recordFail(`user_ip:pw:${user.id}:${ip}`, 5);
    res.status(400).json({ detail: "Das aktuelle Passwort ist falsch." });
    return;
  }
  store.fails.delete(`user_ip:pw:${user.id}:${ip}`);
  if (nextPw.length < 10 || nextPw.length > 256) {
    res.status(400).json({ detail: "Neues Passwort muss mindestens 10 Zeichen lang sein." });
    return;
  }
  user.pwHash = hashPassword(nextPw);
  store.endSessionsForUser(user.id);
  store.save();
  store.db.appendAudit({
    user_id: user.id,
    username: user.name,
    action: "auth.password_changed",
    ip,
  });
  clearSessionCookie(req, res);
  hub.refresh(user.id);
  res.json({ ok: true });
});

// --- Active Sessions Management (strictly scoped to caller) ---
app.get("/api/auth/sessions", (req: Request, res: Response) => {
  const sess = getAuthSession(req);
  if (!sess) {
    res.status(401).json({ detail: "Bitte anmelden." });
    return;
  }
  const rawTok = extractSessionToken(req);
  const currentHash = rawTok ? sha256(rawTok) : "";
  const nowSec = Math.floor(Date.now() / 1000);
  store.db.pruneExpiredSessions(nowSec);
  const rows = store.db
    .listSessions()
    .filter((r) => r.user_id === sess.user.id && r.expires_at >= nowSec)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((r) => ({
      id: sha256(`disp:${r.token_hash}`).slice(0, 12),
      created_at: r.created_at,
      expires_at: new Date(r.expires_at * 1000).toISOString(),
      ip: r.ip || null,
      user_agent: r.user_agent ? String(r.user_agent).slice(0, 160) : null,
      current: r.token_hash === currentHash,
    }));
  res.json({ sessions: rows });
});

app.post("/api/auth/sessions/revoke-others", (req: Request, res: Response) => {
  const sess = getAuthSession(req);
  if (!sess) {
    res.status(401).json({ detail: "Bitte anmelden." });
    return;
  }
  const rawTok = extractSessionToken(req);
  if (!rawTok) {
    res.status(401).json({ detail: "Sitzung ungültig." });
    return;
  }
  const currentHash = sha256(rawTok);
  const removed = store.endOtherSessionsForUser(sess.user.id, currentHash);
  store.db.appendAudit({
    user_id: sess.user.id,
    username: sess.user.name,
    action: "auth.sessions_revoked_others",
    details: { removed },
    ip: req.ip || null,
  });
  res.json({ ok: true, removed });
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
  const rawBundles = store.bundlesForGroup(gid);
  const bundles = rawBundles.map((b) => bundleView(b, store.getLevelForBundle(user, b)));
  const capabilities = computeGroupCapabilities(rawBundles);
  const onlineCount = rawBundles.filter((b) => store.devices.get(b.device_id)?.online).length;
  const layout = store.layouts.get(gid) ?? [];
  res.json({
    group: { id: g.id, name: g.name, level: lv },
    bundles,
    capabilities,
    available_effects: AVAILABLE_EFFECTS,
    online_count: onlineCount,
    total_count: rawBundles.length,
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
    server_dir: process.cwd(),
    macropad_app_downloads: getMacropadAppDownloads(),
    settings: {
      buffer_offline: store.settings.get("buffer_offline") === "1",
      macropad_plugin_enabled: store.isMacropadPluginEnabled(),
      macropad_plugin_key: store.isMacropadPluginEnabled() ? store.ensureMacropadPluginKey() : null,
      ...store.getHealthSettings(),
      ble_max_connections: store.bleConfig.max_connections,
      ble_hold_ms: store.bleConfig.hold_ms,
      ble_scan_duration_s: store.bleConfig.duration_s,
    },
  });
});

app.post("/api/admin/users", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "user.created", target_type: "user", target_id: String(u.id), details: { name: u.name, role: u.role }, ip: req.ip || null });
  res.json({ id: u.id });
});

app.patch("/api/admin/users/:uid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "user.updated", target_type: "user", target_id: String(uid), details: { name: nextName, role: nextRole, active: nextActive }, ip: req.ip || null });
  res.json({ ok: true });
});

app.post("/api/admin/users/:uid/password", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "user.password_reset", target_type: "user", target_id: String(uid), ip: req.ip || null });
  hub.refresh(uid);
  res.json({ ok: true });
});

app.delete("/api/admin/users/:uid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  const deletedName = target.name;
  store.endSessionsForUser(uid);
  store.users.delete(uid);
  for (const key of Array.from(store.perms.keys())) {
    if (key.startsWith(`${uid}:`)) store.perms.delete(key);
  }
  for (const dev of store.devices.values()) {
    if (dev.macropad_user_id === uid) {
      dev.macropad_user_id = null;
      dev.studio_legacy_unscoped = false;
    }
  }
  store.save();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "user.deleted", target_type: "user", target_id: String(uid), details: { name: deletedName }, ip: req.ip || null });
  hub.refresh(uid);
  res.json({ ok: true });
});

app.put("/api/admin/users/:uid/permissions", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "user.permissions_updated", target_type: "user", target_id: String(uid), ip: req.ip || null });
  hub.refresh(uid);
  res.json({ ok: true });
});

app.post("/api/admin/groups", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "group.created", target_type: "group", target_id: String(g.id), details: { name: g.name }, ip: req.ip || null });
  res.json({ id: g.id });
});

app.patch("/api/admin/groups/:gid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "group.updated", target_type: "group", target_id: String(gid), details: { name }, ip: req.ip || null });
  hub.refresh();
  res.json({ ok: true, id: gid, name });
});

app.delete("/api/admin/groups/:gid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const gid = Number(req.params.gid);
  if (gid === UNASSIGNED_GROUP_ID) {
    res.status(400).json({ detail: "Die Gruppe „Unzugeordnet“ ist fest." });
    return;
  }
  const existingGroup = store.groups.get(gid);
  if (!existingGroup) {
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "group.deleted", target_type: "group", target_id: String(gid), details: { name: existingGroup.name }, ip: req.ip || null });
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
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.group_updated", target_type: "device", target_id: String(did), details: { group_id: parsed.groupId, secondary_group_id: parsed.secondaryGroupId }, ip: req.ip || null });
  hub.refresh();
  res.json({ ok: true });
});

app.put("/api/admin/bundles/:bid/group", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "bundle.group_updated", target_type: "bundle", target_id: String(bid), details: { group_id: gid }, ip: req.ip || null });
  hub.refresh();
  res.json({ ok: true });
});

app.post("/api/admin/bundles", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "bundle.created", target_type: "bundle", target_id: String(bundle.id), details: { device_id: dev.id, type: t, name }, ip: req.ip || null });
  hub.refresh();
  res.json({ id: bundle.id });
});

app.delete("/api/admin/bundles/:bid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const bid = Number(req.params.bid);
  const existing = store.bundles.get(bid);
  if (!existing) {
    res.status(404).json({ detail: "Bundle nicht gefunden." });
    return;
  }
  store.bundles.delete(bid);
  store.pruneLayouts();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "bundle.deleted", target_type: "bundle", target_id: String(bid), details: { name: existing.name }, ip: req.ip || null });
  hub.refresh();
  res.json({ ok: true });
});

app.post("/api/bundles/:bid/control", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const bid = Number(req.params.bid);
  const b = store.bundles.get(bid);
  const lv = b ? store.getLevelForBundle(user, b) : 0;
  if (!b || lv < 2) {
    res.status(403).json({ detail: "Keine Berechtigung: Für dieses Gerät fehlt die Steuerungsfreigabe (Admin kontaktieren)." });
    return;
  }
  const result = await comms.executeBundleCommand({
    bundle: b,
    value: req.body?.value,
    userId: user.id,
    reqId: req.body?.req_id ?? null,
    idempotencyKey: req.body?.idempotency_key ? String(req.body.idempotency_key) : undefined,
  });
  const status = result.ok ? 200 : result.stage === "no_response" ? 504 : result.error_details?.code === "DEVICE_OFFLINE" ? 409 : 502;
  res.status(status).json({
    ok: result.ok,
    detail: result.ok ? undefined : result.message,
    result,
    bundle: bundleView(b, lv),
    error_details: result.error_details || null,
  });
});

app.post("/api/devices/:did/warning/ack", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const hasAccess =
    user.role === "admin" || store.getDeviceGroupIds(dev).some((gid) => store.getLevel(user, gid) >= 1);
  if (!hasAccess) {
    res.status(403).json({ detail: "Keine Berechtigung: Du benötigst Zugriff auf mindestens eine Gruppe dieses Geräts." });
    return;
  }
  const warn = store.evaluateDeviceWarning(dev);
  const fingerprint = req.body?.fingerprint
    ? String(req.body.fingerprint)
    : warn.info?.fingerprint || dev.warning_fingerprint || `no_status_feedback:${dev.connection_type}`;
  dev.warning_ack = {
    acknowledged: true,
    fingerprint,
    acknowledged_at: new Date().toISOString(),
    acknowledged_by: user.id,
  };
  store.save();
  for (const b of store.bundles.values()) {
    if (b.device_id === dev.id) hub.publish(b.id);
  }
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.post("/api/devices/:did/warning/unack", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const hasAccess =
    user.role === "admin" || store.getDeviceGroupIds(dev).some((gid) => store.getLevel(user, gid) >= 1);
  if (!hasAccess) {
    res.status(403).json({ detail: "Keine Berechtigung: Du benötigst Zugriff auf mindestens eine Gruppe dieses Geräts." });
    return;
  }
  dev.warning_ack = null;
  store.save();
  for (const b of store.bundles.values()) {
    if (b.device_id === dev.id) hub.publish(b.id);
  }
  res.json({ ok: true, device: deviceFullView(dev) });
});

app.get("/api/admin/settings", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    buffer_offline: store.settings.get("buffer_offline") === "1",
    macropad_plugin_enabled: store.isMacropadPluginEnabled(),
    macropad_plugin_key: store.isMacropadPluginEnabled() ? store.ensureMacropadPluginKey() : null,
    macropad_data_transfer_enabled: store.isMacropadDataTransferEnabled(),
    macropad_background_service_enabled: store.isMacropadBackgroundServiceEnabled(),
    macropad_default_execution_mode: store.getMacropadDefaultExecutionMode(),
    ...store.getHealthSettings(),
    ble_max_connections: store.bleConfig.max_connections,
    ble_hold_ms: store.bleConfig.hold_ms,
    ble_scan_duration_s: store.bleConfig.duration_s,
  });
});

app.put("/api/admin/settings", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  if (req.body?.buffer_offline !== undefined) {
    store.settings.set("buffer_offline", req.body.buffer_offline ? "1" : "0");
  }
  let pluginToggled = false;
  if (req.body?.macropad_plugin_enabled !== undefined) {
    const enabled = Boolean(req.body.macropad_plugin_enabled);
    const prev = store.isMacropadPluginEnabled();
    store.settings.set("macropad_plugin_enabled", enabled ? "1" : "0");
    if (enabled) store.ensureMacropadPluginKey();
    pluginToggled = prev !== enabled;
  }
  if (req.body?.macropad_data_transfer_enabled !== undefined) {
    const enabled = Boolean(req.body.macropad_data_transfer_enabled);
    const prev = store.isMacropadDataTransferEnabled();
    store.settings.set("macropad_data_transfer_enabled", enabled ? "1" : "0");
    if (prev !== enabled) pluginToggled = true;
  }
  if (req.body?.macropad_background_service_enabled !== undefined) {
    store.settings.set("macropad_background_service_enabled", req.body.macropad_background_service_enabled ? "1" : "0");
  }
  if (req.body?.macropad_default_execution_mode !== undefined) {
    const mode = String(req.body.macropad_default_execution_mode);
    if (mode !== "mcu_local" && mode !== "raw_events") {
      res.status(400).json({ detail: "Ungültiger Ausführungsmodus. Erlaubt: mcu_local oder raw_events." });
      return;
    }
    store.settings.set("macropad_default_execution_mode", mode);
  }
  const numericBounds: Record<string, [number, number]> = {
    health_check_interval_ms: [1000, 300000],
    reconnect_interval_ms: [1000, 300000],
    heartbeat_timeout_ms: [500, 120000],
    unstable_threshold: [1, 10],
    offline_threshold: [1, 20],
    command_timeout_ms: [200, 30000],
    command_max_retries: [0, 5],
  };
  let healthChanged = false;
  if (req.body?.auto_reconnect_enabled !== undefined) {
    const enabled = Boolean(req.body.auto_reconnect_enabled);
    const prev = store.settings.get("auto_reconnect_enabled") !== "0";
    store.settings.set("auto_reconnect_enabled", enabled ? "1" : "0");
    if (prev !== enabled) healthChanged = true;
  }
  for (const [k, [min, max]] of Object.entries(numericBounds)) {
    if (req.body?.[k] !== undefined) {
      const val = Number(req.body[k]);
      if (!Number.isFinite(val)) {
        res.status(400).json({ detail: `Ungültiger Zahlenwert für ${k}.` });
        return;
      }
      store.settings.set(k, String(Math.max(min, Math.min(max, Math.round(val)))));
      healthChanged = true;
    }
  }
  let blePoolChanged = false;
  if (req.body?.ble_max_connections !== undefined) {
    const val = Number(req.body.ble_max_connections);
    if (!Number.isFinite(val)) {
      res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_max_connections." });
      return;
    }
    store.bleConfig.max_connections = Math.max(1, Math.min(20, Math.round(val)));
    blePoolChanged = true;
  }
  if (req.body?.ble_hold_ms !== undefined) {
    const val = Number(req.body.ble_hold_ms);
    if (!Number.isFinite(val)) {
      res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_hold_ms." });
      return;
    }
    store.bleConfig.hold_ms = Math.max(0, Math.min(86_400_000, Math.round(val)));
    blePoolChanged = true;
  }
  if (req.body?.ble_scan_duration_s !== undefined) {
    const val = Number(req.body.ble_scan_duration_s);
    if (!Number.isFinite(val)) {
      res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_scan_duration_s." });
      return;
    }
    store.bleConfig.duration_s = Math.max(2, Math.min(30, Math.round(val)));
  }
  store.save();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "settings.updated", details: { keys: Object.keys(req.body || {}).filter((k) => !/pass|secret|key/i.test(k)) }, ip: req.ip || null });
  if (healthChanged) comms.startHealthMonitor();
  if (blePoolChanged) comms.enforceBlePoolLimit();
  if (pluginToggled) hub.refresh();
  res.json({
    ok: true,
    buffer_offline: store.settings.get("buffer_offline") === "1",
    macropad_plugin_enabled: store.isMacropadPluginEnabled(),
    macropad_plugin_key: store.isMacropadPluginEnabled() ? store.ensureMacropadPluginKey() : null,
    macropad_data_transfer_enabled: store.isMacropadDataTransferEnabled(),
    macropad_background_service_enabled: store.isMacropadBackgroundServiceEnabled(),
    macropad_default_execution_mode: store.getMacropadDefaultExecutionMode(),
    ...store.getHealthSettings(),
    ble_max_connections: store.bleConfig.max_connections,
    ble_hold_ms: store.bleConfig.hold_ms,
    ble_scan_duration_s: store.bleConfig.duration_s,
  });
});

function getMacropadAppDownloads() {
  const dir = path.resolve(process.cwd(), "dist-macropad");
  const defs = [
    {
      id: "win",
      file: "Macropad-Studio-win.exe",
      label: "Windows App (.exe)",
      platform: "Windows 64-Bit",
    },
    {
      id: "linux",
      file: "Macropad-Studio-linux",
      label: "Linux App (x64)",
      platform: "Linux 64-Bit",
    },
  ];
  return defs.map((item) => {
    const fullPath = path.join(dir, item.file);
    let available = false;
    let sizeBytes: number | null = null;
    try {
      if (fs.existsSync(fullPath)) {
        const st = fs.statSync(fullPath);
        if (st.isFile() && st.size > 0) {
          available = true;
          sizeBytes = st.size;
        }
      }
    } catch {
      // ignore missing executable
    }
    return {
      ...item,
      available,
      size_bytes: sizeBytes,
      url: `/api/admin/macropad-app/download/${encodeURIComponent(item.file)}`,
    };
  });
}

app.post("/api/admin/plugins/macropad/key", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  if (!store.isMacropadPluginEnabled()) {
    res.status(403).json({
      detail: "Das Macropad-Plugin ist deaktiviert. Bitte zuerst aktivieren.",
      code: "MACROPAD_PLUGIN_DISABLED",
    });
    return;
  }
  const key = store.rotateMacropadPluginKey();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "macropad.plugin_key_rotated", ip: req.ip || null });
  res.json({ ok: true, macropad_plugin_key: key });
});

app.post("/api/admin/macropad/clear-cache", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const mpDataDir = path.resolve(process.cwd(), "data", "macropad");
  const result = clearMacropadBuildCaches(mpDataDir);
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "macropad.cache_cleared",
    details: { removed: result.removed, bytes_freed: result.bytesFreed },
    ip: req.ip || null,
  });
  res.json({ ok: true, removed: result.removed, bytes_freed: result.bytesFreed });
});

let macropadBuildPromise: Promise<void> | null = null;

app.get("/api/admin/macropad-app/downloads", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    server_dir: process.cwd(),
    downloads: getMacropadAppDownloads(),
  });
});

app.post("/api/admin/macropad-app/build", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const root = process.cwd();
  const scriptPath = path.resolve(root, "macropad-app", "build-exe.ts");
  if (!fs.existsSync(scriptPath)) {
    res.status(404).json({
      detail: `macropad-app/build-exe.ts wurde in ${root} nicht gefunden. Bitte Server-Dateien aktualisieren (git pull oder install.sh).`,
    });
    return;
  }
  try {
    if (!macropadBuildPromise) {
      macropadBuildPromise = (async () => {
        const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
        const pkgBin = path.resolve(root, "node_modules", ".bin", process.platform === "win32" ? "pkg.cmd" : "pkg");
        const esbuildDir = path.resolve(root, "node_modules", "esbuild");
        if (!fs.existsSync(pkgBin) || !fs.existsSync(esbuildDir)) {
          await execFileAsync(
            npmBin,
            ["install", "--no-save", "--no-audit", "--no-fund", "esbuild", "@yao-pkg/pkg"],
            { cwd: root, timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
          );
        }
        await execFileAsync(npmBin, ["run", "build:macropad-exe"], {
          cwd: root,
          timeout: 300000,
          maxBuffer: 8 * 1024 * 1024,
        });
      })().finally(() => {
        macropadBuildPromise = null;
      });
    }
    await macropadBuildPromise;
    res.json({
      ok: true,
      server_dir: root,
      downloads: getMacropadAppDownloads(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Build fehlgeschlagen.";
    res.status(500).json({ detail: `Erstellen auf dem Server fehlgeschlagen: ${msg}` });
  }
});

app.get("/api/admin/macropad-app/download/:filename", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const filename = String(req.params.filename || "");
  if (filename !== "Macropad-Studio-win.exe" && filename !== "Macropad-Studio-linux") {
    res.status(404).json({ detail: "Unbekannte Macropad-App-Datei." });
    return;
  }
  const fullPath = path.resolve(process.cwd(), "dist-macropad", filename);
  if (!fs.existsSync(fullPath)) {
    res.status(404).json({ detail: `Ausführbare App ist noch nicht gebaut (cd ${process.cwd()} && npm run build:macropad-exe).` });
    return;
  }
  res.download(fullPath, filename);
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
  device_role?: DeviceRole;
  macropad_user_id?: number | null;
  studio_legacy_unscoped?: boolean;
  online?: boolean;
  sensors?: Array<{ id: string; name: string; kind: string; pin: number; unit?: string }>;
  outputs?: Array<{ id: string; name: string; kind: string; pin: number }>;
}): { device: Device; token?: string } {
  const board = boards[params.board_id];
  const protos = (board.supported_protocols || ["usb", "serial"]) as HardwareProtocol[];
  const addressType = inferAddressType(params.connection_type);
  const needsToken = ["websocket", "wifi", "mqtt", "http"].includes(params.connection_type);
  const resolvedRole: DeviceRole = params.device_role === "macropad" ? "macropad" : "microcontroller";
  const baseCaps = params.capabilities ? [...params.capabilities] : ["gpio", "pwm", "adc", "digital_in", "digital_out"];
  if (resolvedRole === "macropad" && !baseCaps.includes("macropad")) {
    baseCaps.push("macropad");
  }

  const dev = store.createDevice({
    name: params.name,
    kind: "microcontroller",
    device_type: resolvedRole === "macropad" ? "macropad" : "microcontroller",
    device_role: resolvedRole,
    macropad_user_id: resolvedRole === "macropad" ? params.macropad_user_id ?? null : null,
    studio_legacy_unscoped: resolvedRole === "macropad" && Boolean(params.studio_legacy_unscoped),
    manufacturer: board.manufacturer || "Generisch",
    model: board.name,
    connection_type: params.connection_type,
    status: params.online ? "online" : "unknown",
    connectivity_status: params.online ? "online" : "unknown",
    online: Boolean(params.online),
    offline_since: undefined,
    group_id: params.group_id,
    secondary_group_id: params.secondary_group_id,
    address: params.address,
    address_type: addressType,
    capabilities: baseCaps,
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
  const items = [...serialRes.items];

  if (IS_TEST_INSTANCE) {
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
        ? serialRes.reason || "Keine lokal angeschlossenen Mikrocontroller gefunden. Manuelle Einrichtung oder Netzwerksuche nutzen."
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
    const inTest = IS_TEST_INSTANCE && Array.from(testBridge.mcuDevices.values()).some((m) => m.address === serialPort && m.online);
    const errMsg = exists || inTest ? undefined : `Serieller Port '${serialPort || "unbekannt"}' nicht gefunden oder nicht verbunden.`;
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

  if (IS_TEST_INSTANCE) {
    const testMatch = Array.from(testBridge.mcuDevices.values()).find(
      (m) => m.address === host || m.address === `${host}:${port}` || m.mac === host,
    );
    if (testMatch) {
      res.json({
        reachable: testMatch.online,
        detected: testMatch,
        error: testMatch.online ? undefined : `Simulierter Mikrocontroller '${testMatch.name}' ist aktuell offline.`,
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
  const dup = store.findDuplicateDevice({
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

  // Only actively verify endpoints that can be checked immediately (USB/Serial, HTTP/MQTT, or explicit host TCP)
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

  store.db.appendAudit({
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
  const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id);
  if (!roleCheck.ok) {
    res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
    return;
  }
  const connType = (req.body?.connection_type || (connectionTypesForBoard(b).includes("websocket") ? "websocket" : "usb")) as ConnectionType;
  const address = String(req.body?.address || req.body?.mac || `/dev/ttyUSB0`).trim();
  const dup = store.findDuplicateDevice({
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
  store.db.appendAudit({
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
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  res.json(deviceEditorView(dev));
});

function clearBleDiscoveryAndIgnoreFor(address?: string | null) {
  const raw = String(address || "").trim();
  if (!raw) return;
  const norm = normalizeMac(raw);
  const low = raw.toLowerCase();

  for (const key of Array.from(store.bleDiscovered.keys())) {
    if (key.toLowerCase() === low || (norm && normalizeMac(key) === norm)) {
      store.bleDiscovered.delete(key);
    }
  }
  for (const ign of Array.from(store.bleIgnored.values())) {
    if (ign.toLowerCase() === low || (norm && normalizeMac(ign) === norm)) {
      store.bleIgnored.delete(ign);
    }
  }
}

function deleteDeviceById(did: number): boolean {
  const dev = store.devices.get(did);
  if (!dev) return false;
  comms.handleDeviceDisconnect(did, "Gerät entfernt.");
  const sock = deviceSockets.get(did);
  if (sock) {
    try {
      sock.close(4001);
    } catch {
      // ignore
    }
    deviceSockets.delete(did);
  }
  if (dev.kind === "ble") {
    comms.releaseBleConnection(did);
    const bleAddr = dev.ble_address || dev.address || dev.mac || "";
    disconnectBleDevice(IS_TEST_INSTANCE, bleAddr);
    clearBleDiscoveryAndIgnoreFor(bleAddr);
  }
  store.devices.delete(did);
  store.pinStates.delete(did);
  for (const [bid, b] of store.bundles.entries()) {
    if (b.device_id === did) store.bundles.delete(bid);
  }
  store.pruneLayouts();
  store.save();
  hub.refresh();
  return true;
}

app.delete("/api/devices/:did", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  if (!deleteDeviceById(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.deleted", target_type: "device", target_id: String(did), ip: req.ip || null });
  res.status(204).end();
});

app.put("/api/devices/:did/pins", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.pins_updated", target_type: "device", target_id: String(did), details: { pin_count: dev.pins.length }, ip: req.ip || null });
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
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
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
    const candidateDup = store.findDuplicateDevice({
      kind: dev.kind,
      connection_type: dev.connection_type,
      address: nextAddr,
      mac: req.body?.mac ? String(req.body.mac).trim() : dev.mac,
      connection: typeof req.body?.connection === "object" ? { ...dev.connection, ...req.body.connection } : dev.connection,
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

  store.pruneLayouts();
  store.save();
  store.db.appendAudit({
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
  res.json({ ok: true, ...summary, devices: Array.from(store.devices.values()).map(deviceFullView) });
});

app.post("/api/admin/devices/refresh", async (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const list = Array.from(store.devices.values()).sort((a, b) => a.name.localeCompare(b.name));
  let okCount = 0;
  let skippedCount = 0;
  const failed: Array<{ id: number; name: string; protocol: string; reason: string; code: string | null }> = [];
  for (const dev of list) {
    const protoLabel = String(dev.connection_type || dev.kind || "mcu").toUpperCase();
    // Only actively probe devices that aren't currently holding a live push socket; keep WS online status honest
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
  const views = Array.from(store.devices.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(deviceFullView);
  const ovUsers = Array.from(store.users.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ id: u.id, name: u.name, role: u.role, active: u.active ? 1 : 0 }));
  const ovGroups = Array.from(store.groups.values()).sort((a, b) => a.name.localeCompare(b.name));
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
  const dev = store.devices.get(did);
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
  if (!store.devices.has(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  res.json({
    logs: comms.logs.filter((l) => l.device_id === did).slice(0, 60),
  });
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
  if (dev.kind === "ble") {
    comms.releaseBleConnection(did);
    disconnectBleDevice(IS_TEST_INSTANCE, dev.ble_address || dev.address);
  }
  dev.online = false;
  dev.status = "offline";
  dev.connectivity_status = "offline";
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
  const r = await readBleCharacteristic(IS_TEST_INSTANCE, dev.address, serviceUuid, charUuid, store.bleConfig.adapter);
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
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "ble") {
    res.status(404).json({ detail: "BLE-Gerät nicht gefunden." });
    return;
  }
  const serviceUuid = String(req.body?.service_uuid || "");
  const charUuid = String(req.body?.characteristic_uuid || "");
  const fmt = (req.body?.data_format || dev.ble?.data_format || "hex") as BleDataFormat;
  const hex = encodeBleValue(req.body?.value ?? "", fmt);
  const r = await writeBleCharacteristic(IS_TEST_INSTANCE, dev.address, serviceUuid, charUuid, hex, fmt, store.bleConfig.adapter);
  if (!r.ok) {
    res.status(502).json({ detail: r.error });
    return;
  }
  dev.ble_last_hex = hex;
  if (dev.ble) dev.ble.last_packet_hex = hex;
  store.save();
  res.json({ ok: true, hex });
});

app.post("/api/admin/devices/:did/token", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  if (!store.devices.has(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const token = store.issueDeviceToken(did);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.token_issued", target_type: "device", target_id: String(did), ip: req.ip || null });
  res.json({ token });
});

app.post("/api/admin/devices/:did/revoke", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  dev.token_revoked = true;
  dev.allow_tokenless = false;
  dev.online = false;
  dev.status = "offline";
  dev.offline_since = dev.offline_since || new Date().toISOString();
  store.save();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.token_revoked", target_type: "device", target_id: String(did), ip: req.ip || null });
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
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  if (!deleteDeviceById(did)) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.deleted", target_type: "device", target_id: String(did), ip: req.ip || null });
  res.json({ ok: true });
});

// --- Admin Device Pairing Approval Requests (/api/admin/pairing-requests) ---
app.get("/api/admin/pairing-requests", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const requests = Array.from(pendingDevicePairings.values()).map(serializePendingPairing);
  res.json({ requests });
});

app.post("/api/admin/pairing-requests/:reqId/approve", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const reqId = String(req.params.reqId || "").trim();
  const pairing = pendingDevicePairings.get(reqId);
  if (!pairing) {
    res.status(404).json({ detail: "Verbindungsanfrage wurde nicht gefunden oder ist bereits abgelaufen." });
    return;
  }

  if (pairing.kind === "macropad_studio") {
    const pluginKey = store.ensureMacropadPluginKey();
    if (pairing.disconnect_timer) {
      clearTimeout(pairing.disconnect_timer);
      pairing.disconnect_timer = null;
    }
    pendingDevicePairings.delete(pairing.id);
    if (pairing.secret_hash) {
      pruneResolvedStudioPairings();
      resolvedStudioPairings.set(pairing.id, {
        status: "approved",
        secret_hash: pairing.secret_hash,
        plugin_key: pluginKey,
        expires_at: Date.now() + 5 * 60 * 1000,
      });
    }
    store.db.appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "macropad_studio.pairing_approved",
      target_type: "pairing_request",
      target_id: pairing.id,
      details: { name: pairing.name, controller_id: pairing.controller_id || null, remote_ip: pairing.remote_ip },
      ip: req.ip || null,
    });
    broadcastAdminEvent({
      type: "device_pairing_resolved",
      request_id: pairing.id,
      outcome: "approved",
      kind: "macropad_studio",
      device_name: pairing.name,
    });
    res.json({
      ok: true,
      kind: "macropad_studio",
      connected: true,
      device: { id: null, name: pairing.name },
    });
    return;
  }

  const action = String(req.body?.action || "").trim().toLowerCase();
  const requestedDeviceId = req.body?.device_id !== undefined && req.body?.device_id !== null && req.body?.device_id !== ""
    ? Number(req.body.device_id)
    : pairing.matched_device_id;

  let targetDev: Device | undefined;
  let issuedToken: string | undefined;

  if (action === "link" && requestedDeviceId && Number.isInteger(requestedDeviceId)) {
    targetDev = store.devices.get(requestedDeviceId);
    if (!targetDev || targetDev.kind !== "microcontroller") {
      res.status(404).json({ detail: "Ausgewähltes Zielgerät nicht gefunden." });
      return;
    }
    const roleCheck =
      req.body?.device_role !== undefined || req.body?.macropad_user_id !== undefined
        ? parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id, targetDev)
        : null;
    if (roleCheck && !roleCheck.ok) {
      res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
      return;
    }
    if (roleCheck && roleCheck.ok) {
      targetDev.device_role = roleCheck.deviceRole;
      targetDev.device_type = roleCheck.deviceRole === "macropad" ? "macropad" : "microcontroller";
      targetDev.macropad_user_id = roleCheck.macropadUserId;
      targetDev.studio_legacy_unscoped = false;
      if (roleCheck.deviceRole === "macropad") {
        if (!targetDev.capabilities.includes("macropad")) targetDev.capabilities.push("macropad");
      } else {
        targetDev.capabilities = targetDev.capabilities.filter((c) => c !== "macropad");
      }
    }
    if (pairing.mac) {
      targetDev.mac = normalizeMac(pairing.mac) || pairing.mac;
    }
    if (pairing.chip) targetDev.chip = pairing.chip;
    if (pairing.fw) targetDev.fw_version = pairing.fw;
    issuedToken = store.approveDeviceConnection(targetDev.id, {
      adminName: admin.name,
      mac: pairing.mac || undefined,
      issueIfMissing: true,
    });
  } else {
    const macVal = pairing.mac ? normalizeMac(pairing.mac) || pairing.mac : undefined;
    const addrVal = macVal || (pairing.controller_id ? `macropad:${pairing.controller_id}` : `ws:${pairing.remote_ip}:${pairing.id}`);
    const dup = store.findDuplicateDevice({
      kind: "microcontroller",
      connection_type: "websocket",
      address: addrVal,
      mac: macVal,
    });
    if (dup && dup.kind === "microcontroller") {
      const roleCheck =
        req.body?.device_role !== undefined || req.body?.macropad_user_id !== undefined
          ? parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id, dup)
          : null;
      if (roleCheck && !roleCheck.ok) {
        res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
        return;
      }
      targetDev = dup;
      if (roleCheck && roleCheck.ok) {
        targetDev.device_role = roleCheck.deviceRole;
        targetDev.device_type = roleCheck.deviceRole === "macropad" ? "macropad" : "microcontroller";
        targetDev.macropad_user_id = roleCheck.macropadUserId;
        targetDev.studio_legacy_unscoped = false;
        if (roleCheck.deviceRole === "macropad") {
          if (!targetDev.capabilities.includes("macropad")) targetDev.capabilities.push("macropad");
        } else {
          targetDev.capabilities = targetDev.capabilities.filter((c) => c !== "macropad");
        }
      }
      if (macVal && !targetDev.mac) targetDev.mac = macVal;
      if (pairing.chip) targetDev.chip = pairing.chip;
      if (pairing.fw) targetDev.fw_version = pairing.fw;
      issuedToken = store.approveDeviceConnection(targetDev.id, {
        adminName: admin.name,
        mac: macVal,
        issueIfMissing: true,
      });
    } else {
      const roleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id);
      if (!roleCheck.ok) {
        res.status(roleCheck.status).json({ detail: roleCheck.detail, code: roleCheck.code });
        return;
      }
      const requestedBoardId = String(req.body?.board_id || pairing.suggested_board_id || "").trim();
      const board = boards[requestedBoardId] || boards[pairing.suggested_board_id] || boards["esp32-devkit-30"] || Object.values(boards)[0];
      if (!board) {
        res.status(500).json({ detail: "Kein Board-Profil verfügbar." });
        return;
      }
      const requestedGroupId = Number(req.body?.group_id);
      const groupId = Number.isInteger(requestedGroupId) && store.groups.has(requestedGroupId) ? requestedGroupId : UNASSIGNED_GROUP_ID;
      const customName = String(req.body?.name || pairing.name || `${pairing.chip || "ESP32"} ${macVal || pairing.id}`).trim().slice(0, 60);
      const created = createMicrocontrollerRecord({
        name: customName || `Gerät ${pairing.id}`,
        board_id: board.id,
        variant: board.variants?.[0]?.id || "a",
        group_id: groupId,
        secondary_group_id: null,
        connection_type: "websocket",
        address: addrVal,
        mac: macVal,
        device_role: roleCheck.deviceRole,
        macropad_user_id: roleCheck.macropadUserId,
        studio_legacy_unscoped: false,
        capabilities:
          roleCheck.deviceRole === "macropad" || pairing.controller_id
            ? ["macropad", "button", "encoder", "gpio", "ota"]
            : ["gpio", "pwm", "adc", "digital_in", "digital_out", "ota"],
        online: false,
      });
      targetDev = created.device;
      targetDev.chip = pairing.chip || targetDev.chip;
      targetDev.fw_version = pairing.fw || targetDev.fw_version;
      issuedToken = created.token;
      const extraToken = store.approveDeviceConnection(targetDev.id, {
        adminName: admin.name,
        mac: macVal,
        issueIfMissing: true,
      });
      if (!issuedToken && extraToken) issuedToken = extraToken;
    }
  }

  if (pairing.controller_id && targetDev.device_role === "macropad") {
    const mp = store.macropads.get(pairing.controller_id);
    if (mp) {
      mp.smarthome_device_id = targetDev.id;
      if (!targetDev.capabilities.includes("macropad")) {
        targetDev.capabilities.push("macropad");
      }
      store.save();
    }
  }

  if (pairing.disconnect_timer) {
    clearTimeout(pairing.disconnect_timer);
    pairing.disconnect_timer = null;
  }
  pendingDevicePairings.delete(pairing.id);

  const socketAlive = Boolean(pairing.ws && pairing.ws.readyState === WebSocket.OPEN);
  if (socketAlive && pairing.activateOnApprove) {
    pairing.activateOnApprove(targetDev, issuedToken);
  }

  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "device.pairing_approved",
    target_type: "device",
    target_id: String(targetDev.id),
    details: {
      request_id: pairing.id,
      mac: pairing.mac || null,
      chip: pairing.chip,
      controller_id: pairing.controller_id || null,
      device_role: targetDev.device_role || "microcontroller",
      macropad_user_id: targetDev.macropad_user_id ?? null,
    },
    ip: req.ip || null,
  });

  broadcastAdminEvent({
    type: "device_pairing_resolved",
    request_id: pairing.id,
    outcome: "approved",
    device_id: targetDev.id,
    device_name: targetDev.name,
  });
  hub.refresh();

  res.json({
    ok: true,
    connected: socketAlive,
    device: deviceFullView(targetDev),
    token: issuedToken || null,
  });
});

app.post("/api/admin/pairing-requests/:reqId/reject", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const reqId = String(req.params.reqId || "").trim();
  const pairing = pendingDevicePairings.get(reqId);
  if (!pairing) {
    res.status(404).json({ detail: "Verbindungsanfrage wurde nicht gefunden oder ist bereits abgelaufen." });
    return;
  }

  if (pairing.disconnect_timer) {
    clearTimeout(pairing.disconnect_timer);
    pairing.disconnect_timer = null;
  }
  pendingDevicePairings.delete(pairing.id);

  if (pairing.kind === "macropad_studio" && pairing.secret_hash) {
    pruneResolvedStudioPairings();
    resolvedStudioPairings.set(pairing.id, {
      status: "rejected",
      secret_hash: pairing.secret_hash,
      message: "Verbindung wurde vom Administrator abgelehnt.",
      expires_at: Date.now() + 5 * 60 * 1000,
    });
  } else if (pairing.ws && pairing.ws.readyState === WebSocket.OPEN) {
    try {
      pairing.ws.send(
        JSON.stringify({
          t: "rejected",
          proto: 2,
          request_id: pairing.id,
          message: "Verbindung wurde vom Administrator abgelehnt.",
        }),
      );
      pairing.ws.close(4403);
    } catch {
      // ignore
    }
  }

  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "device.pairing_rejected",
    target_type: "pairing_request",
    target_id: pairing.id,
    details: { kind: pairing.kind, mac: pairing.mac || null, chip: pairing.chip, remote_ip: pairing.remote_ip },
    ip: req.ip || null,
  });

  broadcastAdminEvent({
    type: "device_pairing_resolved",
    request_id: pairing.id,
    outcome: "rejected",
  });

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
  const admin = requireAdmin(req, res);
  if (!admin) return;
  store.settings.set("wifi_ssid", String(req.body?.ssid ?? ""));
  store.setSecretSetting("wifi_pass", String(req.body?.password ?? ""));
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "settings.wifi_updated",
    ip: req.ip || null,
  });
  res.json({ ok: true });
});

app.get("/api/ports", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const scanned = discoverSerialPorts();
  const ports = [...scanned.ports];

  if (IS_TEST_INSTANCE) {
    for (const m of testBridge.mcuDevices.values()) {
      if ((m.connection_type === "usb" || m.connection_type === "serial") && !ports.some((p) => p.port === m.address)) {
        ports.push({
          port: m.address,
          path: m.address,
          name: m.name,
          label: `${m.name} (${m.chip})`,
          chip: m.chip,
          board_id: m.board_id,
          family: inferControllerFamily(m.board_id, m.chip),
          manufacturer: m.manufacturer,
          connection_type: m.connection_type === "serial" ? "serial" : "usb",
        });
      }
    }
  }

  res.json({
    available: ports.length > 0,
    reason: ports.length === 0 ? scanned.reason : undefined,
    ports,
    toolchain: await detectFlashToolchainsAsync(),
  });
});

app.post("/api/ports/probe", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const port = String(req.body?.port || "").trim();
  if (!port) {
    res.status(400).json({ ok: false, error: formatStructuredPortError("NO_CONTROLLER") });
    return;
  }

  if (IS_TEST_INSTANCE) {
    const testMcu = Array.from(testBridge.mcuDevices.values()).find((m) => m.address === port);
    if (testMcu) {
      if (!testMcu.online) {
        res.json({
          ok: false,
          port,
          reachable: false,
          error: formatStructuredPortError("CONNECTION_FAILED", port),
        });
        return;
      }
      res.json({
        ok: true,
        port,
        reachable: true,
        detected_chip: testMcu.chip,
        detected_family: inferControllerFamily(testMcu.board_id, testMcu.chip),
        smarthome_info: {
          proto: 2,
          kind: "smarthome_mcu",
          chip: testMcu.chip,
          fw: "2.0.0",
          mac: testMcu.mac || "",
          wifi: true,
        },
      });
      return;
    }
  }

  const probe = await probeSerialController(port, { timeoutMs: Number(req.body?.timeout_ms) || 1200 });
  res.json(probe);
});

app.get("/api/admin/firmware", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    version: "2.0.0",
    variants: FIRMWARE_VARIANTS.map(({ name, chip, label, board_id }) => ({ name, chip, label, board_id })),
    toolchain: await detectFlashToolchainsAsync(),
  });
});

app.get("/api/admin/firmware/bins", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ bins: listFirmwareBins() });
});

app.get("/api/admin/firmware/bins/:name", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const rawName = String(req.params.name || "");
  const safeName = path.basename(rawName);
  const allowed = safeName === rawName && listFirmwareBins().some((b) => b.name === safeName);
  const resolved = allowed ? resolveFirmwareBinPath(safeName) : null;
  if (!resolved) {
    res.status(404).json({ detail: "Firmware-Binärdatei nicht gefunden." });
    return;
  }
  res.setHeader("Content-Type", "application/octet-stream");
  res.sendFile(resolved);
});

app.get("/api/admin/devices/:did/firmware", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Mikrocontroller nicht gefunden." });
    return;
  }
  const board = boards[dev.board_id];
  const serverWsUrl = resolveFirmwareWsUrl(req);
  const token = store.issueDeviceToken(dev.id);
  const sensorDrivers = Array.from(store.bundles.values())
    .filter((b) => b.device_id === dev.id && b.options?.sensor_driver)
    .map((b) => b.options.sensor_driver!)
    .filter(Boolean);
  let rootCaPem: string | undefined;
  const tlsCertEnv = (process.env.SMARTHOME_TLS_CERT || "").trim();
  if (serverWsUrl.startsWith("wss://") && tlsCertEnv && fs.existsSync(tlsCertEnv)) {
    try {
      rootCaPem = fs.readFileSync(tlsCertEnv, "utf8");
    } catch {
      rootCaPem = undefined;
    }
  }
  const bundle = generateMicrocontrollerFirmware({
    device: dev,
    token,
    serverWsUrl,
    wifiSsid: store.settings.get("wifi_ssid") || "",
    wifiPass: store.getSecretSetting("wifi_pass") || "",
    boardName: board?.name || dev.model,
    chip: dev.chip || board?.chip || "ESP32",
    mqttBroker: dev.connection?.mqtt_broker || store.settings.get("mqtt_broker") || undefined,
    mqttUser: store.settings.get("mqtt_user") || undefined,
    mqttPass: store.getSecretSetting("mqtt_pass") || undefined,
    sensorDrivers,
    deepSleepSec: Number(req.query?.deep_sleep_s || 0),
    batteryAdcPin: req.query?.battery_adc_pin !== undefined ? Number(req.query.battery_adc_pin) : -1,
    rootCaPem,
  });
  res.json({ ...bundle, token });
});

app.post("/api/admin/flash", async (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const port = String(req.body?.port ?? "").trim();
  const variantName = String(req.body?.variant ?? "").trim();
  const reqBoardId = String(req.body?.board_id ?? "").trim();
  const customName = req.body?.name ? String(req.body.name).trim() : "";
  const reqGroupId = req.body?.group_id !== undefined ? Number(req.body.group_id) : UNASSIGNED_GROUP_ID;

  let fwVar = FIRMWARE_VARIANTS.find((v) => v.name === variantName);
  if (!fwVar && reqBoardId && boards[reqBoardId]) {
    const b = boards[reqBoardId];
    fwVar = {
      name: variantName || b.chip.toLowerCase(),
      chip: b.chip,
      board_id: b.id,
      label: b.name,
    };
  }
  if (!fwVar) {
    const errObj = formatStructuredPortError("UNSUPPORTED_CONTROLLER", port);
    res.status(400).json({ ...errObj, detail: "Firmware-Variante oder Board wird für direktes Flashen nicht unterstützt." });
    return;
  }

  const realPortExists =
    Boolean(port) &&
    discoverSerialPorts().ports.some((p) => p.port.toUpperCase() === port.toUpperCase());
  const testMcu = IS_TEST_INSTANCE
    ? Array.from(testBridge.mcuDevices.values()).find((m) => m.address === port)
    : undefined;

  if (!realPortExists && !testMcu) {
    const errObj = formatStructuredPortError("NO_CONTROLLER", port);
    res.status(400).json(errObj);
    return;
  }

  const portKey = normalizePortKey(port);
  const existingJobId = activePortJobs.get(portKey);
  if (existingJobId) {
    const existingJob = flashJobs.get(existingJobId);
    if (existingJob && existingJob.state === "running") {
      res.status(409).json({
        code: "PORT_BUSY",
        port,
        detail: `Auf Port '${port}' läuft bereits ein aktiver Flash-Vorgang.`,
        hint: "Bitte warten bis der laufende Flash-Vorgang abgeschlossen ist oder ihn zuerst abbrechen.",
      });
      return;
    }
    activePortJobs.delete(portKey);
  }

  let ssid = store.settings.get("wifi_ssid") || "";
  if (req.body?.wifi_ssid) {
    ssid = String(req.body.wifi_ssid).trim();
    store.settings.set("wifi_ssid", ssid);
    store.setSecretSetting("wifi_pass", String(req.body.wifi_pass ?? ""));
  }
  if (!ssid) {
    res.status(409).json({ detail: { need: "wifi", message: "WLAN-Daten fehlen." } });
    return;
  }

  const validGroupId = store.groups.has(reqGroupId) ? reqGroupId : UNASSIGNED_GROUP_ID;
  const flashRoleCheck = parseDeviceRoleAndUser(req.body?.device_role, req.body?.macropad_user_id);
  if (!flashRoleCheck.ok) {
    res.status(flashRoleCheck.status).json({ detail: flashRoleCheck.detail, code: flashRoleCheck.code });
    return;
  }

  if (!testMcu) {
    const toolchain = await detectFlashToolchainsAsync();
    if (!toolchain.available) {
      const errObj = formatStructuredPortError("NO_FLASH_TOOLCHAIN", port);
      res.status(501).json({ ...errObj, toolchain });
      return;
    }

    const board = boards[fwVar.board_id];
    const serverWsUrl = resolveFirmwareWsUrl(req);
    const host = req.headers.host || `127.0.0.1:${PORT}`;
    const created = createMicrocontrollerRecord({
      name: customName || `${fwVar.chip} (${port})`,
      board_id: fwVar.board_id,
      variant: "a",
      group_id: validGroupId,
      secondary_group_id: null,
      connection_type: "websocket",
      address: port,
      connection: { host, serial_port: port },
      device_role: flashRoleCheck.deviceRole,
      macropad_user_id: flashRoleCheck.macropadUserId,
      studio_legacy_unscoped: false,
      online: false,
    });
    const issuedToken = store.issueDeviceToken(created.device.id);
    const fwBundle = generateMicrocontrollerFirmware({
      device: created.device,
      token: issuedToken,
      serverWsUrl,
      wifiSsid: ssid,
      wifiPass: store.getSecretSetting("wifi_pass") || "",
      boardName: board?.name || fwVar.label,
      chip: fwVar.chip,
    });

    const jobId = crypto.randomBytes(6).toString("hex");
    const job = {
      id: jobId,
      port,
      variant: variantName || fwVar.name,
      state: "running" as "running" | "done" | "error" | "cancelled",
      stage: "compile",
      pct: 5,
      msg: "Flash-Job gestartet (Vorbereitung & Kompilierung)…",
      device: null as number | null,
    };
    pruneCompletedFlashJobs();
    flashJobs.set(jobId, job);
    activePortJobs.set(portKey, jobId);

    const abortCtrl = new AbortController();
    activeFlashControls.set(jobId, {
      cancel: () => {
        abortCtrl.abort();
      },
      child: null,
    });
    bus.publish("flash", job);

    void (async () => {
      try {
        const flashResult = await executeRealToolchainFlash({
          port,
          chip: fwVar.chip,
          boardId: fwVar.board_id,
          sketchIno: fwBundle.code,
          platformioIni: fwBundle.platformio_ini,
          signal: abortCtrl.signal,
          onChildProcess: (child) => {
            const ctrl = activeFlashControls.get(jobId);
            if (ctrl) ctrl.child = child;
          },
          onProgress: (stage, pct, msg) => {
            const cur = flashJobs.get(jobId);
            if (!cur || cur.state !== "running") return;
            cur.stage = stage;
            cur.pct = pct;
            cur.msg = msg;
            bus.publish("flash", cur);
          },
        });

        const cur = flashJobs.get(jobId);
        if (!cur) {
          deleteDeviceById(created.device.id);
          return;
        }

        if (abortCtrl.signal.aborted || cur.state === "cancelled" || flashResult.error?.code === "FLASH_CANCELLED") {
          deleteDeviceById(created.device.id);
          cur.state = "cancelled";
          cur.stage = "cancelled";
          cur.device = null;
          cur.token = undefined;
          cur.error_code = "FLASH_CANCELLED";
          cur.msg = "Flash-Vorgang durch Benutzer abgebrochen.";
          cur.raw_log = flashResult.log.slice(-4000);
          bus.publish("flash", cur);
          return;
        }

        if (!flashResult.ok) {
          deleteDeviceById(created.device.id);
          const errObj = flashResult.error || formatStructuredPortError("FLASH_CANNOT_START", port);
          cur.state = "error";
          cur.stage = errObj.code.startsWith("COMPILE") ? "compile" : "upload";
          cur.device = null;
          cur.token = undefined;
          cur.error_code = errObj.code;
          cur.msg = errObj.detail;
          cur.raw_log = flashResult.log.slice(-4000);
          bus.publish("flash", cur);
          return;
        }

        cur.state = "done";
        cur.stage = "done";
        cur.pct = 100;
        cur.device = created.device.id;
        cur.token = issuedToken;
        cur.msg = `Firmware erfolgreich geflasht (${flashResult.tool}).`;
        cur.raw_log = flashResult.log.slice(-4000);
        store.db.appendAudit({
          user_id: admin.id,
          username: admin.name,
          action: "device.flashed",
          target_type: "device",
          target_id: String(created.device.id),
          ip: req.ip || null,
        });
        bus.publish("flash", cur);
        hub.refresh();
      } catch (err) {
        deleteDeviceById(created.device.id);
        const cur = flashJobs.get(jobId);
        if (cur) {
          cur.state = abortCtrl.signal.aborted ? "cancelled" : "error";
          cur.stage = cur.state;
          cur.device = null;
          cur.token = undefined;
          cur.error_code = abortCtrl.signal.aborted ? "FLASH_CANCELLED" : "FLASH_CANNOT_START";
          cur.msg = abortCtrl.signal.aborted
            ? "Flash-Vorgang durch Benutzer abgebrochen."
            : err instanceof Error
              ? err.message
              : "Unerwarteter Fehler beim Flashen.";
          bus.publish("flash", cur);
        }
      } finally {
        if (activePortJobs.get(portKey) === jobId) {
          activePortJobs.delete(portKey);
        }
        activeFlashControls.delete(jobId);
      }
    })();

    res.json({ job: jobId });
    return;
  }

  // Test-instance flash flow against a virtual test-bridge MCU
  const jobId = crypto.randomBytes(6).toString("hex");
  const job = {
    id: jobId,
    port,
    variant: variantName || fwVar.name,
    state: "running" as "running" | "done" | "error" | "cancelled",
    stage: "probe",
    pct: 10,
    msg: "Test-Firmware wird auf virtuellen Port geflasht...",
    device: null as number | null,
  };
  pruneCompletedFlashJobs();
  flashJobs.set(jobId, job);
  activePortJobs.set(portKey, jobId);
  bus.publish("flash", job);

  const timer = setTimeout(() => {
    const cur = flashJobs.get(jobId);
    if (activePortJobs.get(portKey) === jobId) {
      activePortJobs.delete(portKey);
    }
    activeFlashControls.delete(jobId);
    if (!cur || cur.state !== "running" || !testMcu) return;
    const mac = testMcu.mac || "";
    const existingId = mac ? findDeviceByMac(mac) : null;
    let dev: Device;
    if (existingId && store.devices.has(existingId)) {
      dev = store.devices.get(existingId)!;
      if (req.body?.device_role !== undefined || req.body?.macropad_user_id !== undefined) {
        dev.device_role = flashRoleCheck.deviceRole;
        dev.device_type = flashRoleCheck.deviceRole === "macropad" ? "macropad" : "microcontroller";
        dev.macropad_user_id = flashRoleCheck.macropadUserId;
        dev.studio_legacy_unscoped = false;
      }
      dev.online = true;
      dev.status = "online";
      dev.offline_since = undefined;
      dev.last_seen = new Date().toISOString();
    } else {
      dev = createMicrocontrollerRecord({
        name: customName || testMcu.name || `${fwVar.chip} (${port})`,
        board_id: fwVar.board_id,
        variant: "a",
        group_id: validGroupId,
        secondary_group_id: null,
        connection_type: "websocket",
        address: port,
        mac: mac || undefined,
        device_role: flashRoleCheck.deviceRole,
        macropad_user_id: flashRoleCheck.macropadUserId,
        studio_legacy_unscoped: false,
        online: true,
      }).device;
    }
    cur.pct = 100;
    cur.stage = "hello";
    cur.state = "done";
    cur.device = dev.id;
    cur.token = store.issueDeviceToken(dev.id);
    cur.msg = "Firmware bereitgestellt → Gruppe „Unzugeordnet“.";
    bus.publish("flash", cur);
    hub.refresh();
  }, 450);

  activeFlashControls.set(jobId, {
    cancel: () => {
      clearTimeout(timer);
      if (activePortJobs.get(portKey) === jobId) {
        activePortJobs.delete(portKey);
      }
      activeFlashControls.delete(jobId);
      const cur = flashJobs.get(jobId);
      if (cur && cur.state === "running") {
        cur.state = "cancelled";
        cur.stage = "cancelled";
        cur.error_code = "FLASH_CANCELLED";
        cur.msg = "Flash-Vorgang durch Benutzer abgebrochen.";
        bus.publish("flash", cur);
      }
    },
    child: null,
  });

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

app.post("/api/admin/flash/:job/cancel", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const jobId = String(req.params.job || "");
  const j = flashJobs.get(jobId);
  if (!j) {
    res.status(404).json({ detail: "Job nicht gefunden." });
    return;
  }
  if (j.state === "running") {
    j.state = "cancelled";
    j.stage = "cancelled";
    j.error_code = "FLASH_CANCELLED";
    j.msg = "Flash-Vorgang wird abgebrochen…";
    activeFlashControls.get(jobId)?.cancel();
    bus.publish("flash", j);
  }
  res.json({ ok: true, job: j });
});

// --- BLE Discovery, GATT Profiles & Unified Creation ---
app.get("/api/ble/config", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(store.bleConfig);
});

app.put("/api/ble/config", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const maxConn = Number(req.body?.max_connections ?? store.bleConfig.max_connections ?? 5);
  const holdMs = Number(req.body?.hold_ms ?? store.bleConfig.hold_ms ?? 3_600_000);
  const durSec = Number(req.body?.duration_s ?? store.bleConfig.duration_s ?? 6);
  store.bleConfig = {
    enabled: Boolean(req.body?.enabled ?? store.bleConfig.enabled),
    interval_s: Math.max(5, Number(req.body?.interval_s ?? store.bleConfig.interval_s)),
    duration_s: Math.max(2, Math.min(30, Number.isFinite(durSec) ? Math.round(durSec) : 6)),
    adapter: String(req.body?.adapter ?? store.bleConfig.adapter),
    max_connections: Math.max(1, Math.min(20, Number.isFinite(maxConn) ? Math.round(maxConn) : 5)),
    hold_ms: Math.max(0, Math.min(86_400_000, Number.isFinite(holdMs) ? Math.round(holdMs) : 3_600_000)),
    test_keepalive: Boolean(req.body?.test_keepalive ?? store.bleConfig.test_keepalive),
  };
  store.save();
  comms.enforceBlePoolLimit();
  res.json(store.bleConfig);
});

app.get("/api/ble/status", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const hw = scanRealBluetooth(store.bleConfig.adapter);
  store.bleStatus = hw.available || IS_TEST_INSTANCE ? "idle" : "no_bluetooth";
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
    max_connections: store.bleConfig.max_connections,
    hold_ms: store.bleConfig.hold_ms,
    duration_s: store.bleConfig.duration_s,
    held_connections: comms.getHeldBleConnections(),
  });
});

function findBleDiscovered(address: string) {
  const norm = normalizeMac(address);
  const low = address.trim().toLowerCase();
  for (const [key, item] of store.bleDiscovered.entries()) {
    if (key.toLowerCase() === low || (norm && normalizeMac(key) === norm)) return item;
  }
  return undefined;
}

async function runBleDiscoveryScan(activeScan = true, durationOverride?: number) {
  const scanDuration =
    durationOverride && Number.isFinite(durationOverride)
      ? Math.max(2, Math.min(30, Math.round(durationOverride)))
      : store.bleConfig.duration_s || 6;
  const hw = activeScan
    ? await scanRealBluetoothAsync(store.bleConfig.adapter, scanDuration)
    : scanRealBluetooth(store.bleConfig.adapter);
  const adverts = [...hw.items];

  if (IS_TEST_INSTANCE) {
    for (const p of testBridge.blePeripherals.values()) {
      if (p.fault_mode !== "disconnect") {
        adverts.push(p);
      }
    }
  }

  const heldDeviceIds = new Set(comms.getHeldBleConnections().map((h) => h.device_id));
  const ignoredSet = new Set<string>();
  for (const ign of store.bleIgnored.values()) {
    ignoredSet.add(ign.toLowerCase());
    const nm = normalizeMac(ign);
    if (nm) ignoredSet.add(nm);
  }

  store.bleDiscovered.clear();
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
    const bridgeItem = IS_TEST_INSTANCE ? findTestBlePeripheral(adv.address) : undefined;
    const advName = String(adv.name || "").trim();

    let existingDev = store.findDuplicateDevice({
      kind: "ble",
      connection_type: "ble",
      address: key,
      mac: key,
      plugin_id: plugin.id,
      ble_name: advName && advName.toUpperCase() !== key.toUpperCase() ? advName : undefined,
    });

    // Transparently rebind rotating random-MAC addresses for duoCo / Magic Lantern strips
    if (existingDev && isRandomMacPlugin(existingDev.ble?.plugin_id || existingDev.ble_plugin)) {
      if (normAddr && normalizeMac(existingDev.address) !== normAddr) {
        existingDev = store.rebindBleAddress(existingDev.id, normAddr, advName || existingDev.ble_name) || existingDev;
      }
    }

    const isAdded = Boolean(existingDev);
    const isIgnored = ignoredSet.has(adv.address.toLowerCase()) || (Boolean(normAddr) && ignoredSet.has(normAddr));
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

    store.bleDiscovered.set(key, {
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

  const sortScanned = <T extends { plugin: string; name: string; address: string; rssi: number }>(list: T[]): T[] =>
    list.sort((a, b) => {
      const aKnown = a.plugin !== "generic_gatt" ? 1 : 0;
      const bKnown = b.plugin !== "generic_gatt" ? 1 : 0;
      if (aKnown !== bKnown) return bKnown - aKnown;
      const aNamed = a.name && a.name !== a.address ? 1 : 0;
      const bNamed = b.name && b.name !== b.address ? 1 : 0;
      if (aNamed !== bNamed) return bNamed - aNamed;
      return (b.rssi ?? -99) - (a.rssi ?? -99);
    });

  const discovered = sortScanned(Array.from(store.bleDiscovered.values()));
  sortScanned(allDevices);

  store.bleStatus = hw.available || IS_TEST_INSTANCE ? "idle" : "no_bluetooth";
  return {
    available: hw.available || (IS_TEST_INSTANCE && testBridge.blePeripherals.size > 0),
    status: store.bleStatus,
    reason: !hw.available && !IS_TEST_INSTANCE ? hw.reason : undefined,
    already_added_count: alreadyAddedCount,
    discovered,
    all_devices: allDevices,
    plugins: Object.values(BLE_PLUGINS).map((p) => ({
      id: p.id,
      label: p.label,
      manufacturer: p.manufacturer,
      device_type: p.device_type,
      bundle: p.bundle,
    })),
  };
}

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
  res.json(Array.from(store.bleDiscovered.values()));
});

app.post("/api/ble/probe", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = String(req.body?.address || "").trim();
  const pluginId = String(req.body?.plugin_id || "");
  const disc = findBleDiscovered(address);
  const bridgeItem = IS_TEST_INSTANCE ? findTestBlePeripheral(address) : undefined;
  const detection = detectBleProfile({
    address,
    name: disc?.name || req.body?.name || null,
    rssi: disc?.rssi ?? -65,
    service_uuids: disc?.service_uuids,
  });
  const plugin =
    (pluginId && BLE_PLUGINS[pluginId]) ||
    (disc && BLE_PLUGINS[disc.plugin]) ||
    detection.plugin;

  if (bridgeItem?.fault_mode === "disconnect" || bridgeItem?.fault_mode === "timeout") {
    res.status(502).json({ detail: "BLE-Verbindung beim Abfragen der GATT-Dienste fehlgeschlagen." });
    return;
  }

  const services: BleServiceConfig[] =
    bridgeItem?.services?.length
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
  const dev = store.createDevice({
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
    warning_fingerprint: !notificationsEnabled ? `no_status_feedback:ble:${plugin.id}:notifications_disabled` : null,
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

  const bundle = store.createBundle({
    device_id: dev.id,
    group_id: input.group_id,
    name: input.name,
    type: bundleType,
    pins: bundleType === "rgb" ? [1, 2, 3] : bundleType === "rgbw" ? [1, 2, 3, 4] : [1],
    options: bundleType === "rgb" || bundleType === "rgbw" ? { order: "RGB" } : {},
    assumed: !notificationsEnabled,
  });
  clearBleDiscoveryAndIgnoreFor(input.address);
  store.save();
  hub.refresh();
  return { dev, bundle };
}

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
  const bridgeItem = IS_TEST_INSTANCE ? findTestBlePeripheral(address) : undefined;
  const pluginId = String(req.body?.plugin_id || disc?.plugin || "generic_gatt");
  const advName = String(
    req.body?.ble_name || disc?.name || bridgeItem?.name || (isRandomMacPlugin(pluginId) ? name : ""),
  ).trim();
  const bleName = advName && advName.toUpperCase() !== address.toUpperCase() ? advName : undefined;

  const dup = store.findDuplicateDevice({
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
    services: Array.isArray(req.body?.services) ? req.body.services : usePluginServices ? plugin.default_services : disc?.services,
    data_format: req.body?.data_format,
    notifications_enabled: req.body?.notifications_enabled,
    bundle_type: req.body?.bundle_type,
    capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities : undefined,
    online: false,
  });

  const healthCheck = await comms.checkDeviceConnection(dev);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.created", target_type: "device", target_id: String(dev.id), details: { kind: "ble", plugin_id: plugin.id }, ip: req.ip || null });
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
  const defaultGroupId = req.body?.default_group_id ?? req.body?.group_id ?? UNASSIGNED_GROUP_ID;

  const created: Array<{ device: ReturnType<typeof deviceFullView>; bundle_id: number; health_check: unknown }> = [];
  const skipped: Array<{ address: string; name?: string; existing_device_id?: number; reason: string }> = [];
  const errors: Array<{ address: string; reason: string }> = [];

  for (const raw of rawItems as Array<Record<string, unknown>>) {
    const rawAddr = String(raw?.address ?? "").trim().slice(0, 60);
    const address = normalizeMac(rawAddr) || rawAddr;
    const disc = address ? findBleDiscovered(address) : undefined;
    const bridgeItem = IS_TEST_INSTANCE && address ? findTestBlePeripheral(address) : undefined;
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

    const dup = store.findDuplicateDevice({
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
        device_type: (raw?.device_type as DeviceType | undefined) || (usePluginServices ? plugin.device_type : undefined),
        manufacturer: (raw?.manufacturer as string | undefined) || (usePluginServices ? plugin.manufacturer : disc?.manufacturer),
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
      store.db.appendAudit({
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
  const grpCheck = parseGroupPair(req.body?.group_id ?? UNASSIGNED_GROUP_ID, req.body?.secondary_group_id);
  if (!grpCheck.ok) {
    res.status(400).json({ detail: grpCheck.detail });
    return;
  }
  const pluginId = String(req.body?.plugin_id || found.plugin || "generic_gatt");
  const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
  const advName = found.name && found.name.toUpperCase() !== found.address.toUpperCase() ? found.name : undefined;
  const dup = store.findDuplicateDevice({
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
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "device.created", target_type: "device", target_id: String(dev.id), details: { kind: "ble", plugin_id: plugin.id }, ip: req.ip || null });
  res.json({ id: dev.id, bundle_id: bundle.id, device: deviceFullView(dev) });
});

app.post("/api/ble/discovered/:address/ignore", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const address = safeDecodeURIComponent(String(req.params.address));
  const norm = normalizeMac(address) || address;
  clearBleDiscoveryAndIgnoreFor(address);
  store.bleIgnored.add(norm);
  store.save();
  res.json({ ok: true });
});

// --- Optionales Macropad-Plugin (deaktiviert bis Administrator es aktiviert) ---
interface MacropadLogEntry {
  at: string;
  controller_id: string;
  control_id: string;
  trigger: string;
  source: "ws" | "http";
  summary: string;
  ok: boolean;
}

const macropadLogs: MacropadLogEntry[] = [];
const macropadCommands: CommandLifecycleRecord[] = [];
const macropadSeenCmdIds = new Set<string>();
const macropadGlobalVars = new Map<string, string | number | boolean>();
const macropadActiveLayers = new Map<string, Set<string>>();

function addMacropadLog(entry: MacropadLogEntry) {
  macropadLogs.unshift(entry);
  if (macropadLogs.length > 100) macropadLogs.pop();
}

function recordMacropadCommand(params: {
  cmdId?: string;
  controllerId: string;
  controlId: string;
  trigger: string;
}): { record: CommandLifecycleRecord; duplicate: boolean } {
  const cmdId = params.cmdId || `sh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const existing = macropadCommands.find((c) => c.cmd_id === cmdId);
  if (existing && macropadSeenCmdIds.has(cmdId)) {
    existing.retries += 1;
    return { record: existing, duplicate: true };
  }
  const now = new Date().toISOString();
  const rec: CommandLifecycleRecord = {
    cmd_id: cmdId,
    controller_id: params.controllerId,
    control_id: params.controlId,
    trigger: params.trigger,
    stage: "received",
    simulated: false,
    retries: 0,
    summary: "",
    timestamps: { created: now, sent: now, received: now },
  };
  macropadSeenCmdIds.add(cmdId);
  macropadCommands.unshift(rec);
  if (macropadCommands.length > 150) {
    const old = macropadCommands.pop();
    if (old) macropadSeenCmdIds.delete(old.cmd_id);
  }
  return { record: rec, duplicate: false };
}

function advanceMacropadCommand(cmdId: string, stage: CommandLifecycleStage, summary = "", error?: string) {
  const rec = macropadCommands.find((c) => c.cmd_id === cmdId);
  if (!rec) return;
  rec.stage = stage;
  rec.timestamps[stage] = new Date().toISOString();
  if (summary) rec.summary = summary;
  if (error) rec.error = error;
}

function requireMacropadPlugin(req: Request, res: Response): boolean {
  if (!store.isMacropadPluginEnabled()) {
    res.status(403).json({
      detail:
        "Das Macropad-Plugin ist auf diesem SmartHome-Server deaktiviert. Bitte aktiviere es zuerst unter Verwaltung → Einstellungen.",
      code: "MACROPAD_PLUGIN_DISABLED",
    });
    return false;
  }

  const presentedKey = String(req.headers["x-macropad-plugin-key"] || "").trim();
  const configuredKey = store.settings.get("macropad_plugin_key") || "";
  if (presentedKey && configuredKey) {
    const a = Buffer.from(sha256(presentedKey));
    const b = Buffer.from(sha256(configuredKey));
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }

  const user = getAuthUser(req);
  if (user && user.role === "admin") {
    return true;
  }

  res.status(401).json({
    detail: "Ungültiger Macropad-Plugin-Schlüssel oder fehlende Administrator-Anmeldung.",
    code: "MACROPAD_PLUGIN_UNAUTHORIZED",
  });
  return false;
}

function controllerView(ctrl: MacropadController) {
  const dev = ctrl.smarthome_device_id ? store.devices.get(ctrl.smarthome_device_id) : undefined;
  const mpUser =
    dev && dev.device_role === "macropad" && typeof dev.macropad_user_id === "number"
      ? store.users.get(dev.macropad_user_id)
      : undefined;
  return {
    ...ctrl,
    device_token: undefined,
    has_device_token: Boolean(dev?.token_hash && !dev.token_revoked),
    device_online: Boolean(dev?.online),
    device_status: dev?.status || (ctrl.smarthome_device_id ? "unknown" : "unlinked"),
    device_role: dev ? dev.device_role || "microcontroller" : null,
    macropad_user_id: dev && dev.device_role === "macropad" ? dev.macropad_user_id ?? null : null,
    macropad_user_name: dev && dev.device_role === "macropad" ? mpUser?.name || null : null,
    last_seen: dev?.last_seen || null,
  };
}

const multiToggleCursors = new Map<string, number>();

function getCtrlLayersSet(ctrl: MacropadController): Set<string> {
  let set = macropadActiveLayers.get(ctrl.id);
  if (!set) {
    set = new Set<string>();
    for (const l of ctrl.layers_config || []) {
      if (l.mode === "permanent" || l.active) set.add(l.id);
    }
    if (set.size === 0) set.add(`layer_${ctrl.active_profile || 0}`);
    macropadActiveLayers.set(ctrl.id, set);
  }
  return set;
}

function evaluateBindingCondition(
  ctrl: MacropadController,
  cond: MacropadCondition | undefined,
  binding: MacropadBinding,
  execUser?: User | null,
): boolean {
  return evaluateCompoundCondition(ctrl, binding.compound_condition, cond, {
    activeLayers: getCtrlLayersSet(ctrl),
    smartHomeConnected: true,
    binding,
    getVariable: (name) => {
      const local = (ctrl.variables || []).find((v) => v.name === name);
      if (local && local.scope !== "global") return local;
      if (macropadGlobalVars.has(name)) {
        const val = macropadGlobalVars.get(name)!;
        return {
          id: `g_${name}`,
          name,
          scope: "global",
          type: typeof val === "boolean" ? "boolean" : typeof val === "number" ? "number" : "string",
          value: val,
          default_value: val,
        };
      }
      return local;
    },
    getTargetState: (tid) => {
      const bid = Number(tid);
      if (!Number.isInteger(bid)) return undefined;
      const b = store.bundles.get(bid);
      if (!b) return undefined;
      if (execUser && store.getLevelForBundle(execUser, b) < 1) return undefined;
      return {
        id: String(b.id),
        name: b.name,
        on: Boolean(b.state?.on),
        brightness: Number(b.state?.brightness ?? 100),
        color: String(b.state?.color ?? "#ffffff"),
        white: Number(b.state?.white ?? 0),
        saturation: 100,
        color_temp: 3200,
        volume: 50,
        effect_speed: 50,
        value: Number(b.state?.value ?? 0),
      };
    },
    anySmartHomeOn: () =>
      Array.from(store.bundles.values()).some(
        (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 1) && Boolean(x.state?.on),
      ),
  });
}

async function applyBindingAction(
  ctrl: MacropadController,
  binding: MacropadBinding,
  steps: number,
  execUser?: User | null,
  trigger?: string,
): Promise<Array<{ bundle_id: number; ok: boolean; code?: string; message: string }>> {
  const results: Array<{ bundle_id: number; ok: boolean; code?: string; message: string }> = [];
  const stepCount = Number.isFinite(steps) && steps !== 0 ? Math.trunc(steps) : 1;

  if (binding.delay_ms && binding.delay_ms > 0) {
    await new Promise((r) => setTimeout(r, Math.min(10_000, Math.round(binding.delay_ms!))));
  }

  const execBundle = async (bundleId: number, value: Record<string, unknown>) => {
    const b = store.bundles.get(bundleId);
    if (!b) {
      results.push({ bundle_id: bundleId, ok: false, code: "NOT_FOUND", message: `Zielgerät #${bundleId} wurde nicht gefunden (evtl. gelöscht).` });
      return;
    }
    if (!CONTROL.has(b.type)) {
      results.push({ bundle_id: bundleId, ok: false, code: "NOT_CONTROLLABLE", message: `Zielgerät #${bundleId} (${b.type}) ist ein reiner Sensor und nicht direkt steuerbar.` });
      return;
    }
    if (execUser && store.getLevelForBundle(execUser, b) < 2) {
      results.push({
        bundle_id: b.id,
        ok: false,
        code: "PERMISSION_DENIED",
        message: `Keine Steuerungsberechtigung für „${b.name}“ als Benutzer „${execUser.name}“.`,
      });
      return;
    }
    const r = await comms.executeBundleCommand({
      bundle: b,
      value,
      userId: execUser ? execUser.id : 0,
      reqId: `mp_${Date.now()}`,
    });
    results.push({ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message });
  };

  const runStepLike = async (st: Partial<MacropadSequenceStep> & { action: string }) => {
    const effCtrl =
      st.target_controller_id && store.macropads.has(st.target_controller_id)
        ? store.macropads.get(st.target_controller_id)!
        : ctrl;
    let eff = st.action;
    if (eff === "encoder_function") {
      const cfg = normalizeEncoderConfig((st as MacropadBinding).encoder_config);
      const trig = trigger || (st as MacropadBinding).trigger || "cw";
      const mult = Math.max(1, Math.abs(stepCount));
      const dir: 1 | -1 = trig === "ccw" ? -1 : stepCount < 0 ? -1 : 1;
      const isSmartHome = cfg.fn.startsWith("smarthome_");
      const isDirectLed = cfg.fn.startsWith("direct_led_");
      const isVariable = cfg.fn === "variable";
      const isPc = !isSmartHome && !isDirectLed && !isVariable;

      if (trig === "enc_press") {
        const pa = cfg.press_action || "none";
        if (pa === "none") {
          results.push({ bundle_id: 0, ok: true, message: "Keine Druck-Aktion konfiguriert." });
          return;
        }
        if (pa === "next_profile") {
          const nextIdx = switchMacropadProfile(effCtrl, undefined, 1);
          effCtrl.updated_at = new Date().toISOString();
          store.save();
          const profName = effCtrl.profiles?.[nextIdx]?.name || `Profil ${nextIdx + 1}`;
          results.push({ bundle_id: 0, ok: true, message: `Profil gewechselt auf „${profName}“.` });
          return;
        }
        if (isPc || pa === "play_pause" || pa === "hotkey" || (pa === "mute" && cfg.fn === "pc_volume")) {
          results.push({ bundle_id: 0, ok: true, message: `Lokale Drehgeber-Druckaktion (${pa}) ausgeführt.` });
          return;
        }
        if (isDirectLed) {
          results.push({ bundle_id: 0, ok: true, message: "Direkt-LED-Druckaktion wird lokal auf dem ESP32 ausgeführt." });
          return;
        }
        if (isVariable) {
          const varName = cfg.variable_name || "encoder_val";
          if (!Array.isArray(effCtrl.variables)) effCtrl.variables = [];
          let v = effCtrl.variables.find((x) => x.name === varName);
          if (!v) {
            v = { id: `v_${varName}`, name: varName, scope: "controller", type: "number", value: cfg.reset_value ?? 0, default_value: cfg.reset_value ?? 0 };
            effCtrl.variables.push(v);
          }
          v.value = pa === "reset" ? (cfg.reset_value ?? 0) : !Boolean(v.value);
          if (v.scope === "global") macropadGlobalVars.set(v.name, v.value);
          effCtrl.updated_at = new Date().toISOString();
          store.save();
          results.push({ bundle_id: 0, ok: true, message: `Variable „${v.name}“ = ${String(v.value)}` });
          return;
        }
      } else {
        if (isPc) {
          results.push({ bundle_id: 0, ok: true, message: `PC-Drehgeber-Funktion (${cfg.fn}) lokal ausgeführt.` });
          return;
        }
        if (isDirectLed) {
          results.push({ bundle_id: 0, ok: true, message: "Direkt-LED-Drehgeber wird lokal auf dem ESP32 ausgeführt." });
          return;
        }
        const defs = resolveEncoderConfigDefaults(cfg.fn);
        const stepCfg = {
          mode: "relative" as const,
          min: cfg.min ?? defs.min ?? 0,
          max: cfg.max ?? defs.max ?? 100,
          step: cfg.step ?? defs.step ?? 5,
          direction: dir,
          bounds: cfg.bounds || defs.bounds || "clamp",
        };
        if (isVariable) {
          const varName = cfg.variable_name || "encoder_val";
          if (!Array.isArray(effCtrl.variables)) effCtrl.variables = [];
          let v = effCtrl.variables.find((x) => x.name === varName);
          if (!v) {
            v = { id: `v_${varName}`, name: varName, scope: "controller", type: "number", value: stepCfg.min, default_value: stepCfg.min };
            effCtrl.variables.push(v);
          }
          const computed = computeValueStep(Number(v.value), stepCfg, mult);
          v.value = computed.value;
          if (v.scope === "global") macropadGlobalVars.set(v.name, v.value);
          effCtrl.updated_at = new Date().toISOString();
          store.save();
          results.push({ bundle_id: 0, ok: true, message: `Variable „${v.name}“ → ${v.value}` });
          return;
        }
      }

      // SmartHome execution (cw / ccw / enc_press)
      let bid = Number(cfg.bundle_id ?? st.bundle_id ?? effCtrl.active_smarthome_bundle_id ?? 0);
      if (bid === -2) {
        const firstControl = Array.from(store.bundles.values()).find(
          (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 2),
        );
        bid =
          effCtrl.active_smarthome_bundle_id !== null && effCtrl.active_smarthome_bundle_id !== undefined
            ? Number(effCtrl.active_smarthome_bundle_id)
            : firstControl?.id ?? 0;
      }
      const targetsToRun =
        bid === -1
          ? Array.from(store.bundles.values()).filter(
              (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 2),
            )
          : Number.isInteger(bid) && store.bundles.has(bid)
            ? [store.bundles.get(bid)!]
            : [];
      if (targetsToRun.length === 0) {
        results.push({
          bundle_id: bid > 0 ? bid : 0,
          ok: false,
          code: bid === -1 && execUser ? "PERMISSION_DENIED" : "NOT_FOUND",
          message:
            bid === -1 && execUser
              ? `Keine Steuerungsberechtigung für Zielgeräte als Benutzer „${execUser.name}“.`
              : "Zielgerät nicht gefunden oder nicht zugewiesen.",
        });
        return;
      }

      if (trig === "enc_press") {
        const pa = cfg.press_action || "toggle";
        if (pa === "toggle" && targetsToRun.length > 1) {
          const anyOn = targetsToRun.some((x) => Boolean(x.state.on));
          for (const b of targetsToRun) {
            await execBundle(b.id, { on: !anyOn });
          }
          return;
        }
        for (const b of targetsToRun) {
          if (pa === "mute" && cfg.fn === "smarthome_volume") {
            const curVol = Number(b.state.volume ?? 40);
            await execBundle(b.id, { volume: curVol > 0 ? 0 : (cfg.reset_value ?? 40) });
          } else if (pa === "reset") {
            const rv = cfg.reset_value ?? resolveEncoderConfigDefaults(cfg.fn).reset_value ?? 50;
            if (cfg.fn === "smarthome_temp" && b.type === "thermostat") {
              await execBundle(b.id, { target_temp: Math.round(rv * 2) / 2 });
            } else if (cfg.fn === "smarthome_volume") {
              await execBundle(b.id, { volume: Math.round(rv) });
            } else if (cfg.fn === "smarthome_hue" && (b.type === "rgb" || b.type === "rgbw")) {
              await execBundle(b.id, { on: true, color: hslToHex(rv, 90, 50) });
            } else if (cfg.fn === "smarthome_white" && b.type === "rgbw") {
              await execBundle(b.id, { on: true, white: Math.round(rv) });
            } else if (cfg.fn === "smarthome_speed" && b.type === "fan") {
              await execBundle(b.id, { on: rv > 0, speed: Math.round(rv) });
            } else if (cfg.fn === "smarthome_position" && b.type === "cover") {
              await execBundle(b.id, { position: Math.round(rv) });
            } else if (b.type !== "switch") {
              await execBundle(b.id, { on: rv > 0, brightness: Math.round(rv) });
            } else {
              await execBundle(b.id, { on: rv > 0 });
            }
          } else {
            await execBundle(b.id, { on: !Boolean(b.state.on) });
          }
        }
        return;
      }

      const defs = resolveEncoderConfigDefaults(cfg.fn);
      const stepCfg = {
        mode: "relative" as const,
        min: cfg.min ?? defs.min ?? 0,
        max: cfg.max ?? defs.max ?? 100,
        step: cfg.step ?? defs.step ?? 5,
        direction: dir,
        bounds: cfg.bounds || defs.bounds || "clamp",
      };
      for (const b of targetsToRun) {
        if (cfg.fn === "smarthome_temp") {
          const cur = Number(b.state.target_temp ?? 21);
          const computed = computeValueStep(cur, stepCfg, mult);
          const nextTemp = Math.max(5, Math.min(35, Math.round(computed.value * 2) / 2));
          await execBundle(b.id, { target_temp: nextTemp });
        } else if (cfg.fn === "smarthome_volume") {
          const cur = Number(b.state.volume ?? 50);
          const computed = computeValueStep(cur, stepCfg, mult);
          await execBundle(b.id, { volume: Math.round(computed.value) });
        } else if (cfg.fn === "smarthome_hue") {
          const curH = hexToHsl(b.state.color || "#ffffff").h;
          const computed = computeValueStep(curH, stepCfg, mult);
          await execBundle(b.id, { on: true, color: hslToHex(computed.value, 90, 50) });
        } else if (cfg.fn === "smarthome_white") {
          const cur = Number(b.state.white ?? 0);
          const computed = computeValueStep(cur, stepCfg, mult);
          await execBundle(b.id, { on: true, white: Math.round(computed.value) });
        } else if (cfg.fn === "smarthome_speed") {
          const cur = Number(b.state.speed ?? 50);
          const computed = computeValueStep(cur, stepCfg, mult);
          const spd = Math.round(computed.value);
          await execBundle(b.id, { on: spd > 0, speed: spd });
        } else if (cfg.fn === "smarthome_position") {
          const cur = Number(b.state.position ?? 0);
          const computed = computeValueStep(cur, stepCfg, mult);
          await execBundle(b.id, { position: Math.round(computed.value) });
        } else {
          const cur = Number(b.state.brightness ?? 100);
          const computed = computeValueStep(cur, stepCfg, mult);
          const br = Math.round(computed.value);
          await execBundle(b.id, b.type === "switch" ? { on: br > 0 } : { on: br > 0, brightness: br });
        }
      }
      return;
    }

    if (eff === "mode_step") {
      const mode = effCtrl.active_encoder_mode || "brightness";
      eff =
        mode === "hue"
          ? "step_hue"
          : mode === "white"
            ? "step_white"
            : mode === "saturation" || mode === "color_temp" || mode === "volume" || mode === "effect_speed"
              ? "value_change"
              : "step_brightness";
    }

    if (eff === "layer_switch" || eff === "layer_toggle" || eff === "layer_hold" || eff === "layer_pop") {
      const set = getCtrlLayersSet(effCtrl);
      const lid = st.target_layer_id || `layer_${st.target_profile_index ?? 0}`;
      if (eff === "layer_switch") {
        set.clear();
        set.add(lid);
      } else if (eff === "layer_toggle") {
        if (set.has(lid)) set.delete(lid);
        else set.add(lid);
      } else if (eff === "layer_hold") {
        set.add(lid);
      } else if (eff === "layer_pop") {
        set.delete(lid);
        if (set.size === 0) set.add(`layer_${effCtrl.active_profile || 0}`);
      }
      results.push({ bundle_id: 0, ok: true, message: `Aktive Ebenen: ${Array.from(set).join(", ")}` });
      return;
    }

    if (eff === "variable_set" && st.variable_op) {
      const op = st.variable_op;
      if (!Array.isArray(effCtrl.variables)) effCtrl.variables = [];
      let v = effCtrl.variables.find((x) => x.name === op.name);
      if (!v) {
        const gVal = macropadGlobalVars.get(op.name) ?? 0;
        v = {
          id: `v_${op.name}`,
          name: op.name,
          scope: "controller",
          type: typeof gVal === "boolean" ? "boolean" : typeof gVal === "number" ? "number" : "string",
          value: gVal,
          default_value: gVal,
        };
        effCtrl.variables.push(v);
      }
      if (op.op === "reset") v.value = v.default_value;
      else if (op.op === "toggle") v.value = !Boolean(v.value);
      else if (op.op === "add" || op.op === "sub") {
        const cur = Number(v.value) || 0;
        const delta = Number(op.value) || 1;
        v.value = op.op === "add" ? cur + delta : cur - delta;
      } else if (op.value !== undefined) {
        v.value = op.value;
      }
      if (v.scope === "global") macropadGlobalVars.set(v.name, v.value);
      effCtrl.updated_at = new Date().toISOString();
      store.save();
      results.push({ bundle_id: 0, ok: true, message: `Variable „${v.name}“ = ${String(v.value)}` });
      return;
    }

    if (eff === "value_change" && st.value_change) {
      const vc = st.value_change;
      if (vc.target_type === "variable" && vc.variable_name) {
        if (!Array.isArray(effCtrl.variables)) effCtrl.variables = [];
        let v = effCtrl.variables.find((x) => x.name === vc.variable_name);
        if (!v) {
          v = {
            id: `v_${vc.variable_name}`,
            name: vc.variable_name,
            scope: "controller",
            type: "number",
            value: vc.start_value ?? vc.min ?? 0,
            default_value: vc.start_value ?? vc.min ?? 0,
          };
          effCtrl.variables.push(v);
        }
        const computed = computeValueStep(Number(v.value), vc, Math.abs(stepCount));
        v.value = computed.value;
        if (vc.bounds === "bounce") vc.direction = computed.nextDirection;
        if (v.scope === "global") macropadGlobalVars.set(v.name, v.value);
        store.save();
        results.push({ bundle_id: 0, ok: true, message: `Variable „${v.name}“ → ${v.value}` });
        return;
      }
      const bid = Number(vc.bundle_id ?? st.bundle_id ?? effCtrl.active_smarthome_bundle_id);
      const b = store.bundles.get(bid);
      if (!b || !CONTROL.has(b.type)) {
        results.push({ bundle_id: bid || 0, ok: false, code: "NOT_FOUND", message: `Zielgerät #${bid || 0} wurde nicht gefunden oder ist ein reiner Sensor und nicht steuerbar.` });
        return;
      }
      if (execUser && store.getLevelForBundle(execUser, b) < 2) {
        results.push({
          bundle_id: b.id,
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Keine Steuerungsberechtigung für „${b.name}“ als Benutzer „${execUser.name}“.`,
        });
        return;
      }
      const mult = Math.abs(stepCount);
      const curNum =
        vc.property === "hue"
          ? hexToHsl(b.state.color || "#ffffff").h
          : vc.property === "white"
            ? Number(b.state.white ?? 0)
            : vc.property === "volume"
              ? Number(b.state.volume ?? 50)
              : Number(b.state.brightness ?? 100);
      const computed = computeValueStep(curNum, vc, mult);
      if (vc.bounds === "bounce") vc.direction = computed.nextDirection;
      if (vc.property === "hue" && (b.type === "rgb" || b.type === "rgbw")) {
        await execBundle(b.id, { on: true, color: hslToHex(computed.value, 90, 50) });
      } else if (vc.property === "white" && b.type === "rgbw") {
        await execBundle(b.id, { on: true, white: Math.round(computed.value) });
      } else if (vc.property === "volume") {
        await execBundle(b.id, { volume: Math.round(computed.value) });
      } else if (b.type === "thermostat") {
        await execBundle(b.id, { target_temp: Math.max(5, Math.min(35, Math.round(computed.value * 2) / 2)) });
      } else if (b.type === "fan") {
        await execBundle(b.id, { on: computed.value > 0, speed: Math.round(computed.value) });
      } else if (b.type === "cover") {
        await execBundle(b.id, { position: Math.round(computed.value) });
      } else if (b.type !== "switch") {
        await execBundle(b.id, { on: computed.value > 0, brightness: Math.round(computed.value) });
      }
      return;
    }

    if (eff === "next_profile" || eff === "set_profile") {
      const dir = Number(st.step) < 0 ? -1 : 1;
      const nextIdx = switchMacropadProfile(
        effCtrl,
        eff === "set_profile" ? st.target_profile_index : undefined,
        eff === "next_profile" ? dir : undefined,
      );
      effCtrl.updated_at = new Date().toISOString();
      store.save();
      const profName = effCtrl.profiles?.[nextIdx]?.name || `Profil ${nextIdx + 1}`;
      results.push({ bundle_id: 0, ok: true, message: `Profil gewechselt auf „${profName}“.` });
      return;
    }

    if (eff === "toggle_flag") {
      const fIdx = Math.max(0, Math.min(7, Math.trunc(Number(st.flag_index) || 0)));
      if (!Array.isArray(effCtrl.runtime_flags)) effCtrl.runtime_flags = Array(8).fill(false);
      const nextVal = st.flag_value === true ? true : st.flag_value === false ? false : !effCtrl.runtime_flags[fIdx];
      effCtrl.runtime_flags[fIdx] = nextVal;
      effCtrl.updated_at = new Date().toISOString();
      store.save();
      results.push({ bundle_id: 0, ok: true, message: `Zustand/Merker #${fIdx + 1} → ${nextVal ? "EIN" : "AUS"}.` });
      return;
    }

    if (eff === "stop_repeat" || eff === "led_feedback" || eff === "led_group_set" || eff === "led_effect_start" || eff === "led_effect_stop") {
      results.push({ bundle_id: 0, ok: true, message: `LED-/Status-Aktion (${eff}) bestätigt.` });
      return;
    }

    if (eff === "esp_restart") {
      results.push({ bundle_id: 0, ok: true, message: "ESP32-Neustart wird lokal auf dem Gerät ausgeführt." });
      return;
    }

    if (eff === "hotkey" || eff === "text" || eff === "media" || eff === "open_program") {
      results.push({ bundle_id: 0, ok: true, message: `Lokales Makro (${eff}) wird auf Host/ESP32 ausgeführt.` });
      return;
    }

    if (eff === "ble_command") {
      results.push({ bundle_id: 0, ok: true, message: "BLE-Direktbefehl wird lokal vom ESP32 gesendet." });
      return;
    }

    if (eff === "cycle_target" || eff === "select_target") {
      if (st.target_kind === "direct_led" && !st.bundle_id) {
        const list = (effCtrl.direct_targets || []).map((t) => t.id);
        if (eff === "select_target") {
          effCtrl.active_direct_target_id = st.direct_target_id || list[0] || null;
        } else if (list.length > 0) {
          const includeAll = (st as { include_all_target?: boolean }).include_all_target !== false && list.length > 1;
          const opts = includeAll ? [...list, "__all__"] : list;
          const rawIdx = opts.indexOf(effCtrl.active_direct_target_id || list[0]);
          const curIdx = rawIdx >= 0 ? rawIdx : 0;
          const dir = Number(st.step ?? 1) < 0 ? -1 : 1;
          effCtrl.active_direct_target_id = opts[(curIdx + dir + opts.length) % opts.length];
        }
        effCtrl.updated_at = new Date().toISOString();
        store.save();
        results.push({
          bundle_id: 0,
          ok: true,
          message: `Direkt-LED-Auswahl: ${effCtrl.active_direct_target_id === "__all__" ? "Alle LEDs" : effCtrl.active_direct_target_id || "–"}`,
        });
        return;
      }

      const controllableIds = Array.from(store.bundles.values())
        .filter((b) => CONTROL.has(b.type) && (!execUser || store.getLevelForBundle(execUser, b) >= 2))
        .map((b) => b.id);
      if (eff === "select_target") {
        const picked = Number(st.bundle_id);
        const pickedBundle = Number.isInteger(picked) ? store.bundles.get(picked) : undefined;
        if (execUser && pickedBundle && store.getLevelForBundle(execUser, pickedBundle) < 2) {
          results.push({
            bundle_id: pickedBundle.id,
            ok: false,
            code: "PERMISSION_DENIED",
            message: `Keine Steuerungsberechtigung für „${pickedBundle.name}“ als Benutzer „${execUser.name}“.`,
          });
          return;
        }
        effCtrl.active_smarthome_bundle_id =
          pickedBundle && CONTROL.has(pickedBundle.type) ? picked : controllableIds[0] ?? null;
      } else if (controllableIds.length > 0) {
        const includeAll = (st as { include_all_target?: boolean }).include_all_target !== false && controllableIds.length > 1;
        const opts: number[] = includeAll ? [...controllableIds, -1] : controllableIds;
        const hasCur =
          effCtrl.active_smarthome_bundle_id !== null && effCtrl.active_smarthome_bundle_id !== undefined;
        const cur = hasCur ? Number(effCtrl.active_smarthome_bundle_id) : controllableIds[0];
        const rawIdx = opts.indexOf(cur);
        const curIdx = rawIdx >= 0 ? rawIdx : 0;
        const dir = Number(st.step ?? 1) < 0 ? -1 : 1;
        effCtrl.active_smarthome_bundle_id = opts[(curIdx + dir + opts.length) % opts.length];
      } else if (execUser) {
        results.push({
          bundle_id: 0,
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Benutzer „${execUser.name}“ hat keine steuerbaren Zielgeräte.`,
        });
        return;
      }
      effCtrl.updated_at = new Date().toISOString();
      store.save();
      const selName =
        effCtrl.active_smarthome_bundle_id === -1
          ? "Alle Lichter"
          : store.bundles.get(Number(effCtrl.active_smarthome_bundle_id))?.name || `#${effCtrl.active_smarthome_bundle_id}`;
      results.push({ bundle_id: 0, ok: true, message: `SmartHome-Auswahl: ${selName}` });
      return;
    }

    if (st.target_kind === "direct_led" && !st.bundle_id && eff !== "cycle_mode" && eff !== "group_toggle" && eff !== "group_brightness" && eff !== "scene") {
      results.push({ bundle_id: 0, ok: true, message: "Direkt-LED-Befehl wird lokal vom ESP32 ausgeführt." });
      return;
    }

    if (eff === "cycle_mode") {
      const list: MacropadEncoderMode[] =
        binding.modes && binding.modes.length > 0 ? binding.modes : ["brightness", "hue", "white"];
      const curIdx = list.indexOf(effCtrl.active_encoder_mode || "brightness");
      effCtrl.active_encoder_mode = list[(curIdx + 1) % list.length];
      effCtrl.updated_at = new Date().toISOString();
      store.save();
      results.push({ bundle_id: 0, ok: true, message: `Modus gewechselt auf „${effCtrl.active_encoder_mode}“.` });
      return;
    }

    if (eff === "group_toggle" || eff === "group_brightness") {
      const gid = Number(st.group_id);
      if (!Number.isInteger(gid) || !store.groups.has(gid)) {
        results.push({ bundle_id: 0, ok: false, code: "NOT_FOUND", message: "Zielgruppe nicht gefunden." });
        return;
      }
      if (execUser && store.getLevel(execUser, gid) < 2) {
        results.push({
          bundle_id: 0,
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Keine Steuerungsberechtigung für Gruppe #${gid} als Benutzer „${execUser.name}“.`,
        });
        return;
      }
      const groupBundles = store.bundlesForGroup(gid).filter(
        (b) => CONTROL.has(b.type) && (!execUser || store.getLevelForBundle(execUser, b) >= 2),
      );
      if (groupBundles.length === 0 && execUser) {
        results.push({
          bundle_id: 0,
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Keine steuerbaren Geräte in Gruppe #${gid} für Benutzer „${execUser.name}“.`,
        });
        return;
      }
      if (eff === "group_toggle") {
        const anyOn = groupBundles.some((b) => Boolean(b.state.on));
        for (const b of groupBundles) {
          await execBundle(b.id, { on: !anyOn });
        }
      } else {
        const delta = Number(st.step ?? 10) * stepCount;
        for (const b of groupBundles) {
          if (b.type === "switch") continue;
          const nextBr = stepBrightness(b.state.brightness, delta);
          await execBundle(b.id, { on: nextBr > 0 ? true : Boolean(b.state.on), brightness: nextBr });
        }
      }
      return;
    }

    let bid = Number(st.bundle_id);
    if (bid === -2) {
      const firstControl = Array.from(store.bundles.values()).find(
        (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 2),
      );
      bid =
        ctrl.active_smarthome_bundle_id !== null && ctrl.active_smarthome_bundle_id !== undefined
          ? Number(ctrl.active_smarthome_bundle_id)
          : firstControl?.id ?? 0;
    }

    const targetsToRun =
      bid === -1
        ? Array.from(store.bundles.values()).filter(
            (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 2),
          )
        : Number.isInteger(bid) && store.bundles.has(bid)
          ? [store.bundles.get(bid)!]
          : [];

    if (targetsToRun.length === 0) {
      results.push({
        bundle_id: bid > 0 ? bid : 0,
        ok: false,
        code: bid === -1 && execUser ? "PERMISSION_DENIED" : "NOT_FOUND",
        message:
          bid === -1 && execUser
            ? `Keine Steuerungsberechtigung für Zielgeräte als Benutzer „${execUser.name}“.`
            : "Ziel-Bündel nicht gefunden oder nicht zugewiesen.",
      });
      return;
    }

    if (eff === "toggle" && targetsToRun.length > 1) {
      const anyOn = targetsToRun.some((x) => Boolean(x.state.on));
      for (const x of targetsToRun) {
        await execBundle(x.id, { on: !anyOn });
      }
      return;
    }

    for (const b of targetsToRun) {
      switch (eff) {
        case "toggle":
          await execBundle(b.id, { on: !Boolean(b.state.on) });
          break;
        case "turn_on":
          await execBundle(b.id, st.brightness !== undefined ? { on: true, brightness: st.brightness } : { on: true });
          break;
        case "turn_off":
          await execBundle(b.id, { on: false });
          break;
        case "step_brightness": {
          const delta = Number(st.step ?? 10) * stepCount;
          const nextBr = stepBrightness(b.state.brightness, delta);
          await execBundle(b.id, { on: nextBr > 0 ? true : false, brightness: nextBr });
          break;
        }
        case "step_white": {
          const delta = Number(st.step ?? 10) * stepCount;
          const nextWh = stepBrightness(b.state.white ?? 0, delta);
          await execBundle(b.id, { on: true, white: nextWh });
          break;
        }
        case "step_hue": {
          const delta = Number(st.step ?? 24) * stepCount;
          const nextColor = stepHueHex(b.state.color, delta);
          await execBundle(b.id, { on: true, color: nextColor });
          break;
        }
        case "set_color":
          await execBundle(
            b.id,
            st.brightness !== undefined
              ? { on: true, color: st.color || "#ffffff", brightness: st.brightness }
              : { on: true, color: st.color || "#ffffff" },
          );
          break;
        case "set_bundle":
          await execBundle(b.id, (st as { value?: Record<string, unknown> }).value || { on: true });
          break;
        default:
          break;
      }
    }
  };

  const runFlowBlockList = async (blocks: FlowBlock[]) => {
    for (const blk of blocks) {
      if (blk.disabled) continue;
      if (blk.kind === "delay" && blk.delay_ms && blk.delay_ms > 0) {
        await new Promise((r) => setTimeout(r, Math.min(10_000, Math.round(blk.delay_ms!))));
      } else if (blk.kind === "condition") {
        const pass = evaluateCompoundCondition(ctrl, blk.condition, undefined, {
          activeLayers: getCtrlLayersSet(ctrl),
          smartHomeConnected: true,
          binding,
          getVariable: (name) => (ctrl.variables || []).find((v) => v.name === name),
          getTargetState: (tid) => {
            const b = store.bundles.get(Number(tid));
            if (!b || (execUser && store.getLevelForBundle(execUser, b) < 1)) return undefined;
            return {
              id: String(b.id),
              on: Boolean(b.state?.on),
              brightness: Number(b.state?.brightness ?? 100),
              color: String(b.state?.color ?? "#ffffff"),
              white: Number(b.state?.white ?? 0),
              saturation: 100,
              color_temp: 3200,
              volume: 50,
              effect_speed: 50,
              value: 0,
            };
          },
          anySmartHomeOn: () =>
            Array.from(store.bundles.values()).some(
              (x) => CONTROL.has(x.type) && (!execUser || store.getLevelForBundle(execUser, x) >= 1) && Boolean(x.state?.on),
            ),
        });
        await runFlowBlockList(pass ? blk.children || [] : blk.else_children || []);
      } else if (blk.kind === "repeat" || blk.kind === "loop") {
        const cnt = Math.max(1, Math.min(25, Math.round(blk.repeat_count || 1)));
        for (let i = 0; i < cnt; i++) {
          await runFlowBlockList(blk.children || []);
          if (blk.interval_ms && blk.interval_ms > 0 && i < cnt - 1) {
            await new Promise((r) => setTimeout(r, Math.min(5000, blk.interval_ms!)));
          }
        }
      } else if (blk.kind === "parallel") {
        await Promise.all((blk.children || []).map((c) => runFlowBlockList([c])));
      } else if (blk.kind === "error_handler") {
        const beforeLen = results.length;
        await runFlowBlockList(blk.children || []);
        const hadErr = results.slice(beforeLen).some((r) => !r.ok);
        if (hadErr && blk.on_error?.length) {
          await runFlowBlockList(blk.on_error);
        }
      } else {
        const stepObj: Partial<MacropadSequenceStep> & { action: string } = blk.step
          ? { action: blk.step.action || "none", ...blk.step }
          : blk.value_change
            ? { action: "value_change", value_change: blk.value_change }
            : blk.variable_op
              ? { action: "variable_set", variable_op: blk.variable_op }
              : { action: "none" };
        await runStepLike(stepObj);
      }
    }
  };

  if (binding.action === "flow" && Array.isArray(binding.flow_blocks)) {
    await runFlowBlockList(binding.flow_blocks);
    return results;
  }

  if (binding.action === "sequence") {
    for (const st of binding.sequence_steps || []) {
      if (st.delay_ms && st.delay_ms > 0) {
        await new Promise((r) => setTimeout(r, Math.min(10_000, Math.round(st.delay_ms!))));
      }
      await runStepLike(st);
    }
    return results;
  }

  if (binding.action === "multi_toggle") {
    const list = binding.sequence_steps || [];
    if (list.length > 0) {
      const key = `${ctrl.id}:${binding.id}`;
      const cur = multiToggleCursors.get(key) ?? 0;
      const picked = list[cur % list.length];
      multiToggleCursors.set(key, (cur + 1) % list.length);
      await runStepLike(picked);
    }
    return results;
  }

  if (binding.action === "scene") {
    for (const s of binding.steps || []) {
      if (s && Number.isInteger(Number(s.bundle_id))) {
        await execBundle(Number(s.bundle_id), s.value || {});
      }
    }
    return results;
  }

  await runStepLike(binding);
  return results;
}

async function executeMacropadEvent(params: {
  controllerId?: string;
  deviceId?: number;
  execUser?: User | null;
  controlId: string;
  trigger: string;
  steps?: number;
  profileIndex?: number;
  cmdId?: string;
  bundleIdOverride?: number;
  valueOverride?: Record<string, unknown>;
  source: "ws" | "http";
}): Promise<{
  ok: boolean;
  code?: string;
  deduplicated?: boolean;
  message: string;
  cmd_id?: string;
  lifecycle_stage?: CommandLifecycleStage;
  controller_id?: string;
  executed_as_user_id?: number | null;
  executed_as_user_name?: string | null;
  active_profile?: number;
  active_layers?: string[];
  active_encoder_mode?: MacropadEncoderMode;
  active_direct_target_id?: string | null;
  active_smarthome_bundle_id?: number | null;
  executed: Array<{ bundle_id: number; ok: boolean; code?: string; message: string }>;
}> {
  const execUser = params.execUser ?? null;
  const cmdRec = recordMacropadCommand({
    cmdId: params.cmdId,
    controllerId: params.controllerId || String(params.deviceId || "unknown"),
    controlId: params.controlId,
    trigger: params.trigger,
  });

  if (!store.isMacropadPluginEnabled()) {
    advanceMacropadCommand(cmdRec.record.cmd_id, "failed", "Macropad-Plugin deaktiviert", "MACROPAD_PLUGIN_DISABLED");
    return {
      ok: false,
      code: "MACROPAD_PLUGIN_DISABLED",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: "failed",
      message: "Macropad-Plugin ist auf dem SmartHome-Server deaktiviert.",
      executed: [],
    };
  }

  if (!store.isMacropadDataTransferEnabled()) {
    advanceMacropadCommand(cmdRec.record.cmd_id, "failed", "Datenübertragung deaktiviert", "MACROPAD_DATA_TRANSFER_DISABLED");
    return {
      ok: false,
      code: "MACROPAD_DATA_TRANSFER_DISABLED",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: "failed",
      message: "Die Macropad-Datenübertragung zum Server ist deaktiviert.",
      executed: [],
    };
  }

  if (cmdRec.duplicate) {
    return {
      ok: true,
      code: "OK",
      deduplicated: true,
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: cmdRec.record.stage,
      controller_id: cmdRec.record.controller_id,
      executed_as_user_id: execUser?.id ?? null,
      executed_as_user_name: execUser?.name ?? null,
      message: "Doppelter Befehl erkannt und ignoriert (Idempotenz-Schutz).",
      executed: [],
    };
  }

  advanceMacropadCommand(cmdRec.record.cmd_id, "processed");

  let ctrl: MacropadController | undefined;
  if (params.controllerId && store.macropads.has(params.controllerId)) {
    ctrl = store.macropads.get(params.controllerId);
  } else if (params.deviceId) {
    ctrl = Array.from(store.macropads.values()).find((m) => m.smarthome_device_id === params.deviceId);
  }

  if (!ctrl) {
    advanceMacropadCommand(cmdRec.record.cmd_id, "failed", "Controller nicht synchronisiert", "NOT_FOUND");
    return {
      ok: false,
      code: "NOT_FOUND",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: "failed",
      message: "Macropad-Controller ist nicht synchronisiert. Bitte im Macropad Studio unter „Pins & LEDs → SmartHome“ neu verbinden.",
      executed: [],
    };
  }

  // Direct bundle invocation from Macro Studio live runner
  if (params.controlId === "__direct__" && params.bundleIdOverride) {
    const b = store.bundles.get(params.bundleIdOverride);
    if (!b || !CONTROL.has(b.type)) {
      advanceMacropadCommand(cmdRec.record.cmd_id, "failed", "Zielgerät nicht gefunden oder nicht steuerbar.", "NOT_FOUND");
      return {
        ok: false,
        code: "NOT_FOUND",
        cmd_id: cmdRec.record.cmd_id,
        lifecycle_stage: "failed",
        controller_id: ctrl.id,
        executed_as_user_id: execUser?.id ?? null,
        executed_as_user_name: execUser?.name ?? null,
        message: "Zielgerät nicht gefunden oder nicht steuerbar (bitte im Macropad-Profil neu zuweisen).",
        executed: [],
      };
    }
    if (execUser && store.getLevelForBundle(execUser, b) < 2) {
      const denyMsg = `Keine Steuerungsberechtigung für „${b.name}“ als Benutzer „${execUser.name}“.`;
      advanceMacropadCommand(cmdRec.record.cmd_id, "failed", denyMsg, "PERMISSION_DENIED");
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        cmd_id: cmdRec.record.cmd_id,
        lifecycle_stage: "failed",
        controller_id: ctrl.id,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: denyMsg,
        executed: [{ bundle_id: b.id, ok: false, code: "PERMISSION_DENIED", message: denyMsg }],
      };
    }
    const r = await comms.executeBundleCommand({
      bundle: b,
      value: params.valueOverride || { on: true },
      userId: execUser ? execUser.id : 0,
      reqId: cmdRec.record.cmd_id,
    });
    advanceMacropadCommand(cmdRec.record.cmd_id, r.ok ? "executed" : "failed", r.message);
    return {
      ok: r.ok,
      code: r.ok ? "OK" : "EXECUTION_ERROR",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: r.ok ? "executed" : "failed",
      controller_id: ctrl.id,
      executed_as_user_id: execUser?.id ?? null,
      executed_as_user_name: execUser?.name ?? null,
      active_profile: ctrl.active_profile,
      active_layers: Array.from(getCtrlLayersSet(ctrl)),
      active_encoder_mode: ctrl.active_encoder_mode,
      message: r.message,
      executed: [{ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message }],
    };
  }

  const control = ctrl.controls.find((c) => c.id === params.controlId);
  if (!control) {
    advanceMacropadCommand(cmdRec.record.cmd_id, "failed", `Steuerelement '${params.controlId}' nicht gefunden.`);
    return {
      ok: false,
      code: "NOT_FOUND",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: "failed",
      controller_id: ctrl.id,
      executed_as_user_id: execUser?.id ?? null,
      executed_as_user_name: execUser?.name ?? null,
      message: `Steuerelement '${params.controlId}' nicht gefunden.`,
      executed: [],
    };
  }

  if (params.profileIndex !== undefined && Number.isFinite(Number(params.profileIndex))) {
    switchMacropadProfile(ctrl, Number(params.profileIndex));
  }
  const curProfIdx = ctrl.active_profile ?? 0;

  const matching = [...(control.bindings || [])]
    .filter((b) => {
      if (b.disabled || b.action === "none") return false;
      let triggerMatches = b.trigger === params.trigger;
      if (!triggerMatches && b.action === "encoder_function") {
        const encCfg = normalizeEncoderConfig(b.encoder_config);
        if (params.trigger === "cw" || params.trigger === "ccw") {
          triggerMatches = true;
        } else if (params.trigger === "enc_press" && encCfg.press_action && encCfg.press_action !== "none") {
          const hasExplicitPress = (control.bindings || []).some(
            (other) =>
              other.id !== b.id &&
              !other.disabled &&
              other.action !== "none" &&
              other.trigger === "enc_press" &&
              (other.profile_index === null || other.profile_index === undefined || other.profile_index === curProfIdx),
          );
          triggerMatches = !hasExplicitPress;
        }
      }
      if (!triggerMatches) return false;
      const hasCustomProf = b.profile_index !== null && b.profile_index !== undefined;
      if (hasCustomProf) {
        const siblingConflict =
          b.action === "next_profile" &&
          (control.bindings || []).some(
            (other) =>
              other.id !== b.id &&
              !other.disabled &&
              other.trigger === params.trigger &&
              other.profile_index !== null &&
              other.profile_index !== undefined &&
              other.profile_index !== b.profile_index,
          );
        if (b.action !== "next_profile" || siblingConflict) {
          if (b.profile_index !== curProfIdx) return false;
        }
      }
      return evaluateBindingCondition(ctrl!, b.condition, b, execUser);
    })
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  if (matching.length === 0) {
    const msg = `Keine passende Aktion für „${control.label}“ (${params.trigger}) aktiv.`;
    advanceMacropadCommand(cmdRec.record.cmd_id, "executed", msg);
    addMacropadLog({
      at: new Date().toISOString(),
      controller_id: ctrl.id,
      control_id: control.id,
      trigger: params.trigger,
      source: params.source,
      summary: msg,
      ok: true,
    });
    return {
      ok: true,
      code: "OK",
      cmd_id: cmdRec.record.cmd_id,
      lifecycle_stage: "executed",
      controller_id: ctrl.id,
      executed_as_user_id: execUser?.id ?? null,
      executed_as_user_name: execUser?.name ?? null,
      active_profile: ctrl.active_profile,
      active_layers: Array.from(getCtrlLayersSet(ctrl)),
      active_encoder_mode: ctrl.active_encoder_mode,
      message: msg,
      executed: [],
    };
  }

  const allExecuted: Array<{ bundle_id: number; ok: boolean; code?: string; message: string }> = [];
  for (const b of matching) {
    const res = await applyBindingAction(ctrl, b, params.steps ?? 1, execUser, params.trigger);
    allExecuted.push(...res);
  }
  const allOk = allExecuted.every((e) => e.ok);
  const firstFailCode = allExecuted.find((e) => !e.ok && e.code)?.code;
  const summary =
    allExecuted.map((e) => e.message).filter(Boolean).join(" | ") || `${matching.length} Aktion(en) ausgeführt.`;

  advanceMacropadCommand(
    cmdRec.record.cmd_id,
    allOk ? "executed" : "failed",
    summary,
    allOk ? undefined : firstFailCode || summary,
  );

  addMacropadLog({
    at: new Date().toISOString(),
    controller_id: ctrl.id,
    control_id: control.id,
    trigger: params.trigger,
    source: params.source,
    summary,
    ok: allOk,
  });

  return {
    ok: allOk,
    code: allOk ? "OK" : firstFailCode || "EXECUTION_ERROR",
    cmd_id: cmdRec.record.cmd_id,
    lifecycle_stage: allOk ? "executed" : "failed",
    controller_id: ctrl.id,
    executed_as_user_id: execUser?.id ?? null,
    executed_as_user_name: execUser?.name ?? null,
    active_profile: ctrl.active_profile,
    active_layers: Array.from(getCtrlLayersSet(ctrl)),
    active_encoder_mode: ctrl.active_encoder_mode,
    active_direct_target_id: ctrl.active_direct_target_id ?? null,
    active_smarthome_bundle_id: ctrl.active_smarthome_bundle_id ?? null,
    message: summary,
    executed: allExecuted,
  };
}

async function executeDirectMacropadCommand(
  dev: Device,
  rawMsg: Record<string, unknown>,
  source: "ws" | "http",
  ip?: string | null,
): Promise<{
  ok: boolean;
  status: number;
  code: string;
  cmd_id: string;
  deduplicated?: boolean;
  executed_as_user_id?: number | null;
  executed_as_user_name?: string | null;
  message: string;
  executed: Array<{ bundle_id: number; ok: boolean; code?: string; message: string }>;
}> {
  const rawCmdId = rawMsg?.cmd_id ? String(rawMsg.cmd_id).trim().slice(0, 80) : undefined;
  const userRes = resolveMacropadExecutionUser(dev, { allowLegacyUnscoped: false });
  if (!userRes.ok || !userRes.user) {
    const denyCode = !userRes.ok ? userRes.code : "MACROPAD_USER_INVALID";
    const denyMsg = !userRes.ok ? userRes.message : "Kein gültiger Ausführungsbenutzer.";
    store.db.appendAudit({
      user_id: null,
      username: dev.name,
      action: "macropad.command_denied",
      target_type: "device",
      target_id: String(dev.id),
      details: { code: denyCode, reason: denyMsg, source },
      ip: ip || null,
    });
    return {
      ok: false,
      status: 403,
      code: denyCode,
      cmd_id: rawCmdId || `mpcmd_${Date.now()}`,
      message: denyMsg,
      executed: [],
    };
  }

  const execUser = userRes.user;
  const action = String(rawMsg?.action ?? rawMsg?.command ?? "").trim().toLowerCase();
  const cmdRec = recordMacropadCommand({
    cmdId: rawCmdId,
    controllerId: `dev_${dev.id}`,
    controlId: action || "command",
    trigger: source,
  });
  const cmdId = cmdRec.record.cmd_id;

  if (cmdRec.duplicate) {
    return {
      ok: true,
      status: 200,
      code: "OK",
      cmd_id: cmdId,
      deduplicated: true,
      executed_as_user_id: execUser.id,
      executed_as_user_name: execUser.name,
      message: "Doppelter Befehl erkannt und ignoriert (Idempotenz-Schutz).",
      executed: [],
    };
  }

  advanceMacropadCommand(cmdId, "processed");

  const bundleActions = new Set([
    "bundle_control",
    "set_bundle",
    "set",
    "toggle",
    "turn_on",
    "turn_off",
    "step_brightness",
    "step_hue",
    "step_white",
    "set_color",
  ]);
  const groupActions = new Set(["group_toggle", "group_brightness", "group_bulk"]);
  const sceneActions = new Set(["scene", "scene_activate"]);

  if (bundleActions.has(action)) {
    const bid = Number(rawMsg?.bundle_id ?? rawMsg?.target_bundle_id);
    if (!Number.isInteger(bid) || !store.bundles.has(bid)) {
      const msg = "Ziel-Bündel nicht gefunden.";
      advanceMacropadCommand(cmdId, "failed", msg, "NOT_FOUND");
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    const b = store.bundles.get(bid)!;
    if (!CONTROL.has(b.type)) {
      const msg = `Ziel-Bündel #${b.id} (${b.type}) ist nicht steuerbar.`;
      advanceMacropadCommand(cmdId, "failed", msg, "NOT_CONTROLLABLE");
      return {
        ok: false,
        status: 400,
        code: "NOT_CONTROLLABLE",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    if (store.getLevelForBundle(execUser, b) < 2) {
      const msg = `Keine Steuerungsberechtigung für „${b.name}“ als Benutzer „${execUser.name}“.`;
      advanceMacropadCommand(cmdId, "failed", msg, "PERMISSION_DENIED");
      store.db.appendAudit({
        user_id: execUser.id,
        username: execUser.name,
        action: "macropad.command_denied",
        target_type: "bundle",
        target_id: String(b.id),
        details: { device_id: dev.id, action, code: "PERMISSION_DENIED", source },
        ip: ip || null,
      });
      return {
        ok: false,
        status: 403,
        code: "PERMISSION_DENIED",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [{ bundle_id: b.id, ok: false, code: "PERMISSION_DENIED", message: msg }],
      };
    }

    let val: Record<string, unknown> = {};
    const stepNum = rawMsg?.steps !== undefined && Number.isFinite(Number(rawMsg.steps)) && Number(rawMsg.steps) !== 0
      ? Math.trunc(Number(rawMsg.steps))
      : 1;
    if (action === "toggle") {
      val = { on: !Boolean(b.state?.on) };
    } else if (action === "turn_on") {
      val = rawMsg?.brightness !== undefined ? { on: true, brightness: Number(rawMsg.brightness) } : { on: true };
    } else if (action === "turn_off") {
      val = { on: false };
    } else if (action === "step_brightness") {
      const delta = Number(rawMsg?.step ?? 10) * stepNum;
      const nextBr = stepBrightness(b.state?.brightness, delta);
      val = { on: nextBr > 0, brightness: nextBr };
    } else if (action === "step_white") {
      const delta = Number(rawMsg?.step ?? 10) * stepNum;
      const nextWh = stepBrightness(b.state?.white ?? 0, delta);
      val = { on: true, white: nextWh };
    } else if (action === "step_hue") {
      const delta = Number(rawMsg?.step ?? 24) * stepNum;
      val = { on: true, color: stepHueHex(b.state?.color, delta) };
    } else if (action === "set_color") {
      val =
        rawMsg?.brightness !== undefined
          ? { on: true, color: String(rawMsg?.color || "#ffffff"), brightness: Number(rawMsg.brightness) }
          : { on: true, color: String(rawMsg?.color || "#ffffff") };
    } else if (rawMsg?.value && typeof rawMsg.value === "object" && !Array.isArray(rawMsg.value)) {
      val = rawMsg.value as Record<string, unknown>;
    } else {
      val = { on: true };
    }

    const r = await comms.executeBundleCommand({
      bundle: b,
      value: val,
      userId: execUser.id,
      reqId: cmdId,
    });
    advanceMacropadCommand(cmdId, r.ok ? "executed" : "failed", r.message, r.ok ? undefined : r.message);
    store.db.appendAudit({
      user_id: execUser.id,
      username: execUser.name,
      action: "macropad.command_executed",
      target_type: "bundle",
      target_id: String(b.id),
      details: { device_id: dev.id, action, ok: r.ok, source },
      ip: ip || null,
    });
    return {
      ok: r.ok,
      status: r.ok ? 200 : 502,
      code: r.ok ? "OK" : "EXECUTION_ERROR",
      cmd_id: cmdId,
      executed_as_user_id: execUser.id,
      executed_as_user_name: execUser.name,
      message: r.message,
      executed: [{ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message }],
    };
  }

  if (groupActions.has(action)) {
    const gid = Number(rawMsg?.group_id);
    if (!Number.isInteger(gid) || !store.groups.has(gid)) {
      const msg = "Zielgruppe nicht gefunden.";
      advanceMacropadCommand(cmdId, "failed", msg, "NOT_FOUND");
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    if (store.getLevel(execUser, gid) < 2) {
      const msg = `Keine Steuerungsberechtigung für Gruppe #${gid} als Benutzer „${execUser.name}“.`;
      advanceMacropadCommand(cmdId, "failed", msg, "PERMISSION_DENIED");
      store.db.appendAudit({
        user_id: execUser.id,
        username: execUser.name,
        action: "macropad.command_denied",
        target_type: "group",
        target_id: String(gid),
        details: { device_id: dev.id, action, code: "PERMISSION_DENIED", source },
        ip: ip || null,
      });
      return {
        ok: false,
        status: 403,
        code: "PERMISSION_DENIED",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    const groupBundles = store
      .bundlesForGroup(gid)
      .filter((b) => CONTROL.has(b.type) && store.getLevelForBundle(execUser, b) >= 2);
    if (groupBundles.length === 0) {
      const msg = `Keine steuerbaren Geräte in Gruppe #${gid} für Benutzer „${execUser.name}“.`;
      advanceMacropadCommand(cmdId, "failed", msg, "PERMISSION_DENIED");
      return {
        ok: false,
        status: 403,
        code: "PERMISSION_DENIED",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    const executed: Array<{ bundle_id: number; ok: boolean; code?: string; message: string }> = [];
    if (action === "group_toggle") {
      const anyOn = groupBundles.some((b) => Boolean(b.state?.on));
      for (const b of groupBundles) {
        const r = await comms.executeBundleCommand({ bundle: b, value: { on: !anyOn }, userId: execUser.id, reqId: cmdId });
        executed.push({ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message });
      }
    } else if (action === "group_brightness") {
      const delta = Number(rawMsg?.step ?? 10);
      for (const b of groupBundles) {
        if (b.type === "switch") continue;
        const nextBr = stepBrightness(b.state?.brightness, delta);
        const r = await comms.executeBundleCommand({
          bundle: b,
          value: { on: nextBr > 0 ? true : Boolean(b.state?.on), brightness: nextBr },
          userId: execUser.id,
          reqId: cmdId,
        });
        executed.push({ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message });
      }
    } else {
      const val =
        rawMsg?.value && typeof rawMsg.value === "object" && !Array.isArray(rawMsg.value)
          ? (rawMsg.value as Record<string, unknown>)
          : { on: true };
      for (const b of groupBundles) {
        const r = await comms.executeBundleCommand({ bundle: b, value: val, userId: execUser.id, reqId: cmdId });
        executed.push({ bundle_id: b.id, ok: r.ok, code: r.ok ? "OK" : "EXECUTION_ERROR", message: r.message });
      }
    }
    const allOk = executed.every((e) => e.ok);
    const summary = executed.map((e) => e.message).filter(Boolean).join(" | ") || `Gruppe #${gid} gesteuert.`;
    advanceMacropadCommand(cmdId, allOk ? "executed" : "failed", summary, allOk ? undefined : summary);
    store.db.appendAudit({
      user_id: execUser.id,
      username: execUser.name,
      action: "macropad.command_executed",
      target_type: "group",
      target_id: String(gid),
      details: { device_id: dev.id, action, ok: allOk, count: executed.length, source },
      ip: ip || null,
    });
    return {
      ok: allOk,
      status: allOk ? 200 : 502,
      code: allOk ? "OK" : "EXECUTION_ERROR",
      cmd_id: cmdId,
      executed_as_user_id: execUser.id,
      executed_as_user_name: execUser.name,
      message: summary,
      executed,
    };
  }

  if (sceneActions.has(action)) {
    const sceneId = Number(rawMsg?.scene_id);
    if (!Number.isInteger(sceneId) || sceneId <= 0) {
      const msg = "Ungültige Szenen-ID.";
      advanceMacropadCommand(cmdId, "failed", msg, "NOT_FOUND");
      return {
        ok: false,
        status: 400,
        code: "NOT_FOUND",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    const row = store.db.getScene(sceneId);
    if (!row) {
      const msg = "Szene nicht gefunden.";
      advanceMacropadCommand(cmdId, "failed", msg, "NOT_FOUND");
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    let scene;
    try {
      scene = automations.parseSceneRow(row);
    } catch {
      const msg = "Szene enthält ungültige Aktionsdaten.";
      advanceMacropadCommand(cmdId, "failed", msg, "EXECUTION_ERROR");
      return {
        ok: false,
        status: 500,
        code: "EXECUTION_ERROR",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: msg,
        executed: [],
      };
    }
    const perm = automations.canUserExecuteActions(execUser, scene.actions, new Set([sceneId]));
    if (!perm.ok) {
      advanceMacropadCommand(cmdId, "failed", perm.error, "PERMISSION_DENIED");
      store.db.appendAudit({
        user_id: execUser.id,
        username: execUser.name,
        action: "macropad.command_denied",
        target_type: "scene",
        target_id: String(sceneId),
        details: { device_id: dev.id, action, reason: perm.error, code: "PERMISSION_DENIED", source },
        ip: ip || null,
      });
      return {
        ok: false,
        status: 403,
        code: "PERMISSION_DENIED",
        cmd_id: cmdId,
        executed_as_user_id: execUser.id,
        executed_as_user_name: execUser.name,
        message: perm.error,
        executed: [],
      };
    }
    const sceneRes = await automations.activateScene(sceneId);
    const msg = `Szene „${scene.name}“ als „${execUser.name}“ aktiviert.`;
    advanceMacropadCommand(cmdId, sceneRes.ok ? "executed" : "failed", msg);
    store.db.appendAudit({
      user_id: execUser.id,
      username: execUser.name,
      action: "macropad.command_executed",
      target_type: "scene",
      target_id: String(sceneId),
      details: { device_id: dev.id, action, ok: sceneRes.ok, source },
      ip: ip || null,
    });
    return {
      ok: sceneRes.ok,
      status: sceneRes.ok ? 200 : 502,
      code: sceneRes.ok ? "OK" : "EXECUTION_ERROR",
      cmd_id: cmdId,
      executed_as_user_id: execUser.id,
      executed_as_user_name: execUser.name,
      message: msg,
      executed: [],
    };
  }

  const forbiddenMsg = `Aktion „${action || "unbekannt"}“ ist für Macropads nicht erlaubt.`;
  advanceMacropadCommand(cmdId, "failed", forbiddenMsg, "FORBIDDEN_ACTION");
  store.db.appendAudit({
    user_id: execUser.id,
    username: execUser.name,
    action: "macropad.command_denied",
    target_type: "device",
    target_id: String(dev.id),
    details: { action, code: "FORBIDDEN_ACTION", source },
    ip: ip || null,
  });
  return {
    ok: false,
    status: 403,
    code: "FORBIDDEN_ACTION",
    cmd_id: cmdId,
    executed_as_user_id: execUser.id,
    executed_as_user_name: execUser.name,
    message: forbiddenMsg,
    executed: [],
  };
}

app.post("/api/devices/macropad/command", async (req: Request, res: Response) => {
  const dev = authenticateDeviceBearer(req);
  if (!dev) {
    res.status(401).json({ detail: "Ungültiger oder fehlender Geräte-Token.", code: "UNAUTHORIZED" });
    return;
  }
  const result = await executeDirectMacropadCommand(
    dev,
    (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>,
    "http",
    req.ip || null,
  );
  res.status(result.status).json(result);
});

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

  if (pendingDevicePairings.size >= MAX_PENDING_PAIRINGS) {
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

  // Re-use existing studio pairing from same controller/IP if already waiting, or issue fresh secret
  let existingStudio: PendingDevicePairing | undefined;
  for (const p of pendingDevicePairings.values()) {
    if (p.kind === "macropad_studio" && p.remote_ip === remoteIp && p.controller_id === controllerId) {
      existingStudio = p;
      break;
    }
  }

  const pairingSecret = crypto.randomBytes(24).toString("hex");
  const secretHash = sha256(pairingSecret);
  const nowIso = new Date().toISOString();
  let pairing: PendingDevicePairing;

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
  }, PENDING_DISCONNECT_GRACE_MS);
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
    instanceMode: INSTANCE_MODE,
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
  const groupId = Number.isInteger(requestedGroupId) && store.groups.has(requestedGroupId) ? requestedGroupId : UNASSIGNED_GROUP_ID;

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

// --- Isolated Test-Bridge API (ONLY mounted when SMARTHOME_INSTANCE === "test") ---
if (IS_TEST_INSTANCE) {
  const requireTestKey = (req: Request, res: Response): boolean => {
    const key = String(req.headers["x-test-api-key"] || "");
    if (!TEST_API_KEY || key !== TEST_API_KEY) {
      res.status(403).json({ detail: "Ungültiger Test-Bridge-Schlüssel." });
      return false;
    }
    return true;
  };

  app.get("/api/test-bridge/health", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    res.json({
      ok: true,
      mode: INSTANCE_MODE,
      port: PORT,
      users: store.users.size,
      groups: store.groups.size,
      devices: store.devices.size,
      virtualBle: testBridge.blePeripherals.size,
      virtualMcu: testBridge.mcuDevices.size,
    });
  });

  app.post("/api/test-bridge/ble/register", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const address = String(req.body?.address || "").trim().toUpperCase();
    if (!address) {
      res.status(400).json({ detail: "BLE-Adresse erforderlich." });
      return;
    }
    const periph = {
      address,
      name: String(req.body?.name || address),
      rssi: Number(req.body?.rssi ?? -62),
      service_uuids: Array.isArray(req.body?.service_uuids) ? req.body.service_uuids : [],
      services: Array.isArray(req.body?.services) ? req.body.services : [],
      device_type: req.body?.device_type,
      manufacturer: req.body?.manufacturer,
      connected: Boolean(req.body?.connected),
      fault_mode: req.body?.fault_mode || "none",
      drop_after_write: Boolean(req.body?.drop_after_write),
    };
    testBridge.blePeripherals.set(address, periph);

    // Sync online/offline/error state onto any already paired device
    for (const dev of store.devices.values()) {
      if (dev.kind === "ble" && dev.address.toUpperCase() === address) {
        if (periph.fault_mode === "disconnect" || periph.fault_mode === "timeout") {
          dev.online = false;
          dev.status = "error";
          dev.connectivity_status = "offline";
          dev.error_message = periph.fault_mode === "timeout" ? "BLE Timeout" : "Verbindung unterbrochen";
          dev.last_error_details = {
            cause: dev.error_message,
            code: periph.fault_mode === "timeout" ? "TIMEOUT" : "DISCONNECTED",
            timestamp: new Date().toISOString(),
            protocol: "ble",
            device_id: dev.id,
            address: dev.address,
          };
          dev.offline_since = dev.offline_since || new Date().toISOString();
        } else {
          dev.online = true;
          dev.status = "online";
          dev.connectivity_status = "online";
          dev.missed_heartbeats = 0;
          dev.error_message = undefined;
          dev.last_error_details = null;
          dev.offline_since = undefined;
          dev.last_seen = new Date().toISOString();
        }
        if (dev.ble) dev.ble.rssi = periph.rssi;
        store.save();
        for (const b of store.bundles.values()) {
          if (b.device_id === dev.id) hub.publish(b.id);
        }
      }
    }

    res.json({ ok: true, peripheral: periph });
  });

  app.delete("/api/test-bridge/ble/:address", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const address = safeDecodeURIComponent(String(req.params.address)).toUpperCase();
    testBridge.blePeripherals.delete(address);
    for (const dev of store.devices.values()) {
      if (dev.kind === "ble" && dev.address.toUpperCase() === address) {
        dev.online = false;
        dev.status = "offline";
        dev.connectivity_status = "offline";
        dev.offline_since = new Date().toISOString();
        store.save();
        for (const b of store.bundles.values()) {
          if (b.device_id === dev.id) hub.publish(b.id);
        }
      }
    }
    res.json({ ok: true });
  });

  app.post("/api/test-bridge/ble/:address/notify", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const address = safeDecodeURIComponent(String(req.params.address)).toUpperCase();
    const periph = testBridge.blePeripherals.get(address);
    if (!periph) {
      res.status(404).json({ detail: "Virtuelles BLE-Gerät nicht registriert." });
      return;
    }
    if (periph.fault_mode === "disconnect") {
      res.status(502).json({ detail: "BLE-Gerät im Zustand disconnect." });
      return;
    }

    const serviceUuid = String(req.body?.service_uuid || "");
    const charUuid = String(req.body?.characteristic_uuid || "");
    const format = (req.body?.data_format || "utf8") as BleDataFormat;
    const value = req.body?.value;
    const hex = req.body?.hex ? String(req.body.hex) : encodeBleValue(value, format);

    const svc = periph.services.find((s) => !serviceUuid || s.uuid.toLowerCase() === serviceUuid.toLowerCase());
    const ch = svc?.characteristics.find((c) => !charUuid || c.uuid.toLowerCase() === charUuid.toLowerCase());
    if (ch) {
      ch.value_hex = hex;
      ch.value_decoded = decodeBleValue(hex, ch.data_format || format);
    }

    // Update paired device & bundles
    let updatedBundles = 0;
    for (const dev of store.devices.values()) {
      if (dev.kind === "ble" && dev.address.toUpperCase() === address) {
        dev.online = true;
        dev.status = "online";
        dev.connectivity_status = "online";
        dev.missed_heartbeats = 0;
        dev.no_status_feedback = false;
        dev.warning_fingerprint = null;
        dev.last_seen = new Date().toISOString();
        dev.ble_last_hex = hex;
        if (dev.ble) dev.ble.last_packet_hex = hex;
        for (const b of store.bundles.values()) {
          if (b.device_id === dev.id) {
            b.assumed = false;
            if (b.type === "sensor") {
              const plugin = BLE_PLUGINS[dev.ble_plugin || ""] || BLE_PLUGINS.generic_gatt;
              const decoded = plugin.decode ? plugin.decode(hex, format) : { value };
              b.state = { value: decoded.value ?? value };
            } else if (b.type === "button") {
              b.state = { pressed: Boolean(value) };
            } else if (b.type === "switch") {
              b.state = { on: Boolean(value) };
            }
            updatedBundles++;
            hub.publish(b.id);
          }
        }
      }
    }
    store.save();
    res.json({ ok: true, hex, updatedBundles });
  });

  app.get("/api/test-bridge/ble/writes", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    res.json(testBridge.bleWriteLog);
  });

  app.get("/api/test-bridge/ble/peripherals", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    res.json(
      Array.from(testBridge.blePeripherals.values()).map((p) => ({
        address: p.address,
        name: p.name,
        connected: Boolean(p.connected),
        fault_mode: p.fault_mode || "none",
      })),
    );
  });

  app.post("/api/test-bridge/mcu/register", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const id = String(req.body?.id || "").trim();
    if (!id) {
      res.status(400).json({ detail: "MCU-ID erforderlich." });
      return;
    }
    const rec = {
      id,
      name: String(req.body?.name || id),
      board_id: String(req.body?.board_id || "esp32-devkit-30"),
      chip: String(req.body?.chip || "ESP32"),
      manufacturer: String(req.body?.manufacturer || "Espressif"),
      architecture: String(req.body?.architecture || "ESP32"),
      connection_type: (req.body?.connection_type || "websocket") as ConnectionType,
      address: String(req.body?.address || "127.0.0.1"),
      mac: req.body?.mac ? String(req.body.mac) : undefined,
      supported_protocols: Array.isArray(req.body?.supported_protocols) ? req.body.supported_protocols : ["usb", "serial"],
      online: req.body?.online !== false,
    };
    testBridge.mcuDevices.set(id, rec);
    res.json({ ok: true, mcu: rec });
  });

  app.delete("/api/test-bridge/mcu/:id", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const id = safeDecodeURIComponent(String(req.params.id));
    testBridge.mcuDevices.delete(id);
    res.json({ ok: true });
  });

  app.post("/api/test-bridge/mcu/:did/fault", (req: Request, res: Response) => {
    if (!requireTestKey(req, res)) return;
    const did = Number(req.params.did);
    const dev = store.devices.get(did);
    if (!dev) {
      res.status(404).json({ detail: "Gerät nicht gefunden." });
      return;
    }
    const online = Boolean(req.body?.online);
    dev.online = online;
    dev.status = online ? "online" : req.body?.error_message ? "error" : "offline";
    dev.connectivity_status = online ? "online" : "offline";
    dev.missed_heartbeats = online ? 0 : dev.missed_heartbeats || 1;
    dev.error_message = req.body?.error_message ? String(req.body.error_message) : undefined;
    dev.last_error_details = online
      ? null
      : {
          cause: dev.error_message || "Simulierter Verbindungsabbruch",
          code: "MCU_FAULT",
          timestamp: new Date().toISOString(),
          protocol: dev.connection_type,
          device_id: dev.id,
          address: dev.address,
        };
    dev.offline_since = online ? undefined : new Date().toISOString();
    if (!online) {
      comms.handleDeviceDisconnect(did, dev.error_message || "Verbindung unterbrochen");
      const sock = deviceSockets.get(did);
      if (sock) {
        try {
          sock.close(4000);
        } catch {
          // ignore
        }
        deviceSockets.delete(did);
      }
    }
    store.save();
    for (const b of store.bundles.values()) {
      if (b.device_id === did) hub.publish(b.id);
    }
    res.json({ ok: true });
  });
}

// --- Health, Installer & Extended SmartHome APIs ---
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    mode: INSTANCE_MODE,
    uptime_s: Math.floor(process.uptime()),
    sqlite: true,
    mqtt_connected: comms.mqtt.connected,
  });
});

function readEnergyConfig() {
  const priceRaw = Number(store.settings.get("energy_price_per_kwh"));
  const co2Raw = Number(store.settings.get("energy_co2_g_per_kwh"));
  const goalRaw = Number(store.settings.get("energy_monthly_goal_kwh"));
  const currencyRaw = String(store.settings.get("energy_currency") || "€").trim().slice(0, 6);
  return {
    price_per_kwh: Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : 0.32,
    currency: currencyRaw || "€",
    co2_g_per_kwh: Number.isFinite(co2Raw) && co2Raw >= 0 ? co2Raw : 380,
    monthly_goal_kwh: Number.isFinite(goalRaw) && goalRaw >= 0 ? goalRaw : 250,
  };
}

app.get("/api/admin/energy/config", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(readEnergyConfig());
});

app.put("/api/admin/energy/config", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  if (req.body?.price_per_kwh !== undefined) {
    const v = Number(req.body.price_per_kwh);
    if (!Number.isFinite(v) || v < 0 || v > 100) {
      res.status(400).json({ detail: "Ungültiger Strompreis pro kWh (0–100)." });
      return;
    }
    store.settings.set("energy_price_per_kwh", String(Math.round(v * 10000) / 10000));
  }
  if (req.body?.co2_g_per_kwh !== undefined) {
    const v = Number(req.body.co2_g_per_kwh);
    if (!Number.isFinite(v) || v < 0 || v > 5000) {
      res.status(400).json({ detail: "Ungültiger CO₂-Emissionsfaktor (0–5000 g/kWh)." });
      return;
    }
    store.settings.set("energy_co2_g_per_kwh", String(Math.round(v)));
  }
  if (req.body?.monthly_goal_kwh !== undefined) {
    const v = Number(req.body.monthly_goal_kwh);
    if (!Number.isFinite(v) || v < 0 || v > 100000) {
      res.status(400).json({ detail: "Ungültiges Monatsziel (0–100000 kWh)." });
      return;
    }
    store.settings.set("energy_monthly_goal_kwh", String(Math.round(v * 10) / 10));
  }
  if (req.body?.currency !== undefined) {
    const c = String(req.body.currency || "€").trim().slice(0, 6);
    if (!c) {
      res.status(400).json({ detail: "Währungssymbol darf nicht leer sein." });
      return;
    }
    store.settings.set("energy_currency", c);
  }
  store.save();
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "energy.config_updated",
    details: readEnergyConfig(),
    ip: req.ip || null,
  });
  res.json({ ok: true, ...readEnergyConfig() });
});

app.get("/api/admin/system", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const mem = process.memoryUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const dbStats = store.db.getTableStats();
  const allDevs = Array.from(store.devices.values());
  const onlineDevs = allDevs.filter((d) => d.online).length;
  const warnDevs = allDevs.filter((d) => {
    const w = store.evaluateDeviceWarning(d);
    return w.active && !w.acknowledged;
  }).length;
  const macropads = allDevs.filter((d) => d.device_role === "macropad" || d.device_type === "macropad").length;
  const bleDevs = allDevs.filter((d) => d.kind === "ble").length;
  const mcuDevs = allDevs.length - bleDevs;
  const mqttEnabled = store.settings.get("mqtt_enabled") === "1" || Boolean(process.env.SMARTHOME_MQTT_BROKER);
  const loadAvg = os.loadavg();
  res.json({
    ok: true,
    timestamp: new Date().toISOString(),
    mode: INSTANCE_MODE,
    node_version: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    hostname: os.hostname(),
    uptime_s: Math.floor(process.uptime()),
    os_uptime_s: Math.floor(os.uptime()),
    cpu_count: os.cpus().length,
    load_avg: loadAvg.map((v) => Math.round(v * 100) / 100),
    memory: {
      rss_bytes: mem.rss,
      heap_used_bytes: mem.heapUsed,
      heap_total_bytes: mem.heapTotal,
      os_total_bytes: totalMem,
      os_free_bytes: freeMem,
      os_used_percent: totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 1000) / 10 : 0,
    },
    database: {
      mode: store.db.sqlitePath === ":memory:" ? "in-memory" : "sqlite-wal",
      size_bytes: dbStats.size_bytes,
      tables: dbStats.tables,
    },
    devices: {
      total: allDevs.length,
      online: onlineDevs,
      offline: allDevs.length - onlineDevs,
      warnings: warnDevs,
      ble: bleDevs,
      microcontroller: mcuDevs,
      macropads,
      bundles: store.bundles.size,
      groups: store.groups.size,
      users: store.users.size,
    },
    network: {
      port: PORT,
      https: shouldSendHsts(req),
      mqtt_enabled: mqttEnabled,
      mqtt_connected: comms.mqtt.connected,
      mqtt_last_error: comms.mqtt.lastError || null,
      ws_ui_clients: wssUi.clients.size,
      ws_device_clients: wssDev.clients.size,
      ble_max_connections: store.bleConfig.max_connections,
      auto_reconnect_enabled: store.settings.get("auto_reconnect_enabled") !== "0",
      reconnect_interval_ms: store.getHealthSettings().reconnect_interval_ms,
      macropad_plugin_enabled: store.isMacropadPluginEnabled(),
      pending_pairings: pendingDevicePairings.size,
    },
  });
});

app.get("/install.sh", (_req: Request, res: Response) => {
  const installerPath = path.resolve(process.cwd(), "install.sh");
  if (!fs.existsSync(installerPath)) {
    res.status(404).type("text/plain").send("install.sh nicht gefunden.");
    return;
  }
  const bundleUrl = process.env.SMARTHOME_PUBLIC_BUNDLE_URL || "";
  const content = fs.readFileSync(installerPath, "utf8").replace("__SMARTHOME_DEFAULT_BUNDLE_URL__", bundleUrl);
  res.setHeader("Content-Type", "text/x-shellscript; charset=utf-8");
  res.send(content);
});

app.get("/api/sensors/drivers", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  res.json({
    drivers: listSensorDrivers().map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      primary_bus: d.primary_bus,
      supported_buses: d.supported_buses,
      default_i2c_addr: d.default_i2c_addr || null,
      baud_rate: d.baud_rate || null,
      metrics: d.metrics,
      arduino_libs: d.arduino_libs,
    })),
  });
});

app.get("/api/sensors/history", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  let bundleId: number | undefined;
  if (req.query?.bundle_id !== undefined && req.query.bundle_id !== "") {
    bundleId = Number(req.query.bundle_id);
    if (!Number.isInteger(bundleId) || bundleId <= 0) {
      res.status(400).json({ detail: "Ungültige bundle_id." });
      return;
    }
  }
  let deviceId: number | undefined;
  if (req.query?.device_id !== undefined && req.query.device_id !== "") {
    deviceId = Number(req.query.device_id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      res.status(400).json({ detail: "Ungültige device_id." });
      return;
    }
  }
  const since = req.query?.since ? String(req.query.since) : undefined;
  if (since && Number.isNaN(Date.parse(since))) {
    res.status(400).json({ detail: "Ungültiger Zeitstempel (since)." });
    return;
  }
  const limit = req.query?.limit !== undefined && req.query.limit !== "" ? Number(req.query.limit) : 240;
  const offset = req.query?.offset !== undefined && req.query.offset !== "" ? Number(req.query.offset) : 0;
  if (!Number.isFinite(limit) || limit < 1 || !Number.isFinite(offset) || offset < 0) {
    res.status(400).json({ detail: "Ungültige Paginierungsparameter (limit/offset)." });
    return;
  }

  if (bundleId !== undefined) {
    const b = store.bundles.get(bundleId);
    if (!b || store.getLevelForBundle(user, b) < 1) {
      res.status(403).json({ detail: "Kein Zugriff auf diesen Sensor." });
      return;
    }
  }
  if (deviceId !== undefined && user.role !== "admin") {
    const d = store.devices.get(deviceId);
    if (!d || !store.getDeviceGroupIds(d).some((gid) => store.getLevel(user, gid) >= 1)) {
      res.status(403).json({ detail: "Kein Zugriff auf dieses Gerät." });
      return;
    }
  }

  const isAdmin = user.role === "admin";
  const allowedBundleIds = isAdmin
    ? undefined
    : Array.from(store.bundles.values())
        .filter((b) => store.getLevelForBundle(user, b) >= 1)
        .map((b) => b.id);
  const allowedDeviceIds = isAdmin
    ? undefined
    : Array.from(store.devices.values())
        .filter((d) => store.getDeviceGroupIds(d).some((gid) => store.getLevel(user, gid) >= 1))
        .map((d) => d.id);

  const paged = store.db.querySensorHistoryPaged({
    bundle_id: bundleId,
    device_id: deviceId,
    metric: req.query?.metric ? String(req.query.metric) : undefined,
    since,
    limit,
    offset,
    restrict_to_allowed: !isAdmin,
    allowed_bundle_ids: allowedBundleIds,
    allowed_device_ids: allowedDeviceIds,
  });
  res.json({
    readings: paged.rows,
    total: paged.total,
    limit: paged.limit,
    offset: paged.offset,
    has_more: paged.has_more,
  });
});

app.get("/api/energy/history", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  let deviceId: number | undefined;
  if (req.query?.device_id !== undefined && req.query.device_id !== "") {
    deviceId = Number(req.query.device_id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      res.status(400).json({ detail: "Ungültige device_id." });
      return;
    }
  }
  let bundleId: number | undefined;
  if (req.query?.bundle_id !== undefined && req.query.bundle_id !== "") {
    bundleId = Number(req.query.bundle_id);
    if (!Number.isInteger(bundleId) || bundleId <= 0) {
      res.status(400).json({ detail: "Ungültige bundle_id." });
      return;
    }
  }
  const since = req.query?.since ? String(req.query.since) : undefined;
  if (since && Number.isNaN(Date.parse(since))) {
    res.status(400).json({ detail: "Ungültiger Zeitstempel (since)." });
    return;
  }
  const limit = req.query?.limit !== undefined && req.query.limit !== "" ? Number(req.query.limit) : 240;
  const offset = req.query?.offset !== undefined && req.query.offset !== "" ? Number(req.query.offset) : 0;
  if (!Number.isFinite(limit) || limit < 1 || !Number.isFinite(offset) || offset < 0) {
    res.status(400).json({ detail: "Ungültige Paginierungsparameter (limit/offset)." });
    return;
  }

  if (bundleId !== undefined) {
    const b = store.bundles.get(bundleId);
    if (!b || store.getLevelForBundle(user, b) < 1) {
      res.status(403).json({ detail: "Kein Zugriff auf diesen Energiezähler." });
      return;
    }
  }
  if (deviceId !== undefined && user.role !== "admin") {
    const d = store.devices.get(deviceId);
    if (!d || !store.getDeviceGroupIds(d).some((gid) => store.getLevel(user, gid) >= 1)) {
      res.status(403).json({ detail: "Kein Zugriff auf dieses Gerät." });
      return;
    }
  }

  const isAdmin = user.role === "admin";
  const allowedBundleIds = isAdmin
    ? undefined
    : Array.from(store.bundles.values())
        .filter((b) => store.getLevelForBundle(user, b) >= 1)
        .map((b) => b.id);
  const allowedDeviceIds = isAdmin
    ? undefined
    : Array.from(store.devices.values())
        .filter((d) => store.getDeviceGroupIds(d).some((gid) => store.getLevel(user, gid) >= 1))
        .map((d) => d.id);

  const paged = store.db.queryEnergyReadingsPaged({
    device_id: deviceId,
    bundle_id: bundleId,
    since,
    limit,
    offset,
    restrict_to_allowed: !isAdmin,
    allowed_bundle_ids: allowedBundleIds,
    allowed_device_ids: allowedDeviceIds,
  });
  const meters = Array.from(store.bundles.values())
    .filter((b) => b.type === "energy_meter" && store.getLevelForBundle(user, b) >= 1)
    .map((b) => bundleView(b, store.getLevelForBundle(user, b)));
  res.json({
    meters,
    readings: paged.rows,
    total: paged.total,
    limit: paged.limit,
    offset: paged.offset,
    has_more: paged.has_more,
    energy_config: readEnergyConfig(),
  });
});

app.post("/api/devices/:did/telemetry", (req: Request, res: Response) => {
  const did = Number(req.params.did);
  const devAuth = authenticateDeviceBearer(req, did);
  const adminUser = devAuth ? null : getAuthUser(req);
  if (!devAuth && (!adminUser || adminUser.role !== "admin")) {
    res.status(401).json({ detail: "Geräte-Token oder Administrator-Anmeldung erforderlich." });
    return;
  }
  const dev = devAuth || store.devices.get(did);
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  comms.recordDeviceHeartbeat(dev.id);
  const bundleId = req.body?.bundle_id !== undefined ? Number(req.body.bundle_id) : undefined;
  const payloadData = req.body?.data ?? req.body;
  comms.ingestDeviceTelemetry(dev, payloadData, bundleId);
  if (payloadData && typeof payloadData === "object") {
    ingestPinChangesFromObject(dev.id, payloadData as Record<string, unknown>);
  }
  res.json({ ok: true });
});

// --- Group Bulk Control (capability-filtered, parallel per device) ---
app.post("/api/groups/:gid/bulk", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const gid = Number(req.params.gid);
  const g = store.groups.get(gid);
  if (!g || store.getLevel(user, gid) < 2) {
    res.status(403).json({ detail: "Keine Steuerungsberechtigung für diese Gruppe." });
    return;
  }
  const rawPayload: Record<string, unknown> =
    req.body?.value && typeof req.body.value === "object" && !Array.isArray(req.body.value)
      ? { ...(req.body.value as Record<string, unknown>) }
      : {};
  for (const key of ["on", "brightness", "color", "white", "effect", "transition_ms", "speed", "position", "target_temp", "locked", "armed", "mode"]) {
    if (req.body?.[key] !== undefined && rawPayload[key] === undefined) {
      rawPayload[key] = req.body[key];
    }
  }
  if (Object.keys(rawPayload).length === 0) {
    res.status(400).json({ detail: "Keine gültigen Steuerwerte übergeben." });
    return;
  }

  const allInGroup = store.bundlesForGroup(gid);
  const eligible = allInGroup.filter((b) => CONTROL.has(b.type) && store.getLevelForBundle(user, b) >= 2);
  const skipped: Array<{ bundle_id: number; reason: string }> = [];
  const byDevice = new Map<number, Array<{ bundle: (typeof eligible)[number]; payload: Record<string, unknown> }>>();

  for (const b of eligible) {
    const filtered = filterPayloadForBundle(b.type, rawPayload);
    if (Object.keys(filtered).length === 0) {
      skipped.push({ bundle_id: b.id, reason: `Funktion wird von Typ '${b.type}' nicht unterstützt.` });
      continue;
    }
    const list = byDevice.get(b.device_id) || [];
    list.push({ bundle: b, payload: filtered });
    byDevice.set(b.device_id, list);
  }

  const results: Array<{ bundle_id: number; ok: boolean; message: string; payload: Record<string, unknown> }> = [];
  await Promise.all(
    Array.from(byDevice.values()).map(async (entries) => {
      for (const entry of entries) {
        const r = await comms.executeBundleCommand({
          bundle: entry.bundle,
          value: entry.payload,
          userId: user.id,
          source: "group_bulk",
          groupId: gid,
        });
        results.push({ bundle_id: entry.bundle.id, ok: r.ok, message: r.message, payload: entry.payload });
      }
    }),
  );

  res.json({
    ok: results.length > 0 && results.every((r) => r.ok),
    count: results.length,
    skipped_count: skipped.length,
    skipped,
    results,
  });
});

// --- Command History (RBAC-filtered) ---
app.get("/api/command-history", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const limit = Number(req.query.limit ?? 50);
  const offset = Number(req.query.offset ?? 0);
  const deviceId = req.query.device_id !== undefined && req.query.device_id !== "" ? Number(req.query.device_id) : undefined;
  const bundleId = req.query.bundle_id !== undefined && req.query.bundle_id !== "" ? Number(req.query.bundle_id) : undefined;
  const groupId = req.query.group_id !== undefined && req.query.group_id !== "" ? Number(req.query.group_id) : undefined;
  const source = typeof req.query.source === "string" && req.query.source.trim() ? req.query.source.trim() : undefined;
  const okParam = typeof req.query.ok === "string" ? req.query.ok.toLowerCase() : "";
  const okFilter = okParam === "1" || okParam === "true" ? true : okParam === "0" || okParam === "false" ? false : undefined;

  const isAdmin = user.role === "admin";
  const allowedBundleIds = isAdmin
    ? undefined
    : Array.from(store.bundles.values()).filter((b) => store.getLevelForBundle(user, b) >= 1).map((b) => b.id);
  const allowedDeviceIds = isAdmin
    ? undefined
    : Array.from(store.devices.values()).filter((d) => store.getDeviceGroupIds(d).some((gid) => store.getLevel(user, gid) >= 1)).map((d) => d.id);
  const allowedGroupIds = isAdmin
    ? undefined
    : Array.from(store.groups.values()).filter((g) => store.getLevel(user, g.id) >= 1).map((g) => g.id);

  const data = store.db.queryCommandHistory({
    limit: Number.isFinite(limit) ? limit : 50,
    offset: Number.isFinite(offset) ? offset : 0,
    device_id: deviceId !== undefined && Number.isInteger(deviceId) ? deviceId : undefined,
    bundle_id: bundleId !== undefined && Number.isInteger(bundleId) ? bundleId : undefined,
    group_id: groupId !== undefined && Number.isInteger(groupId) ? groupId : undefined,
    source,
    ok: okFilter,
    restrict_to_allowed: !isAdmin,
    allowed_bundle_ids: allowedBundleIds,
    allowed_device_ids: allowedDeviceIds,
    allowed_group_ids: allowedGroupIds,
  });
  res.json(data);
});

app.delete("/api/admin/command-history", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const olderThanDays = req.query.older_than_days !== undefined ? Number(req.query.older_than_days) : undefined;
  const deleted = store.db.clearCommandHistory(olderThanDays);
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "command_history.cleared",
    details: { deleted, older_than_days: olderThanDays ?? null },
    ip: req.ip || null,
  });
  res.json({ ok: true, deleted });
});

// --- Favorites ---
app.get("/api/favorites", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  res.json({ favorites: store.db.listFavorites(user.id) });
});

app.post("/api/favorites", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const itemType = String(req.body?.item_type || "") as "bundle" | "scene" | "device" | "group";
  const itemId = Number(req.body?.item_id);
  const sortOrder = Number(req.body?.sort_order ?? 0);
  if (!["bundle", "scene", "device", "group"].includes(itemType) || !Number.isInteger(itemId)) {
    res.status(400).json({ detail: "Ungültiger Favoriteneintrag." });
    return;
  }
  store.db.addFavorite(user.id, itemType, itemId, Number.isFinite(sortOrder) ? sortOrder : 0);
  res.status(201).json({ ok: true, favorites: store.db.listFavorites(user.id) });
});

app.delete("/api/favorites/:itemType/:itemId", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const itemType = String(req.params.itemType) as "bundle" | "scene" | "device" | "group";
  const itemId = Number(req.params.itemId);
  if (!["bundle", "scene", "device", "group"].includes(itemType) || !Number.isInteger(itemId)) {
    res.status(400).json({ detail: "Ungültiger Favoriteneintrag." });
    return;
  }
  store.db.removeFavorite(user.id, itemType, itemId);
  res.json({ ok: true, favorites: store.db.listFavorites(user.id) });
});

// --- Scenes ---
app.get("/api/scenes", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const scenes = automations.listScenes().filter((sc) => automations.canUserViewScene(user, sc));
  res.json({ scenes });
});

app.post("/api/scenes", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const name = String(req.body?.name ?? "").trim().slice(0, 60);
  if (!name) {
    res.status(400).json({ detail: "Szenenname erforderlich." });
    return;
  }
  const rawActions = req.body?.actions !== undefined ? req.body.actions : [];
  const actionsCheck = validateActions(rawActions);
  if (!actionsCheck.ok) {
    res.status(400).json({ detail: actionsCheck.error });
    return;
  }
  if (automations.wouldCreateSceneCycle(null, actionsCheck.actions)) {
    res.status(400).json({ detail: "Zyklische Szenenreferenz erkannt." });
    return;
  }
  const created = store.db.createScene({
    name,
    icon: req.body?.icon ? String(req.body.icon).slice(0, 32) : null,
    description: req.body?.description ? String(req.body.description).slice(0, 200) : null,
    actions_json: JSON.stringify(actionsCheck.actions),
  });
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "scene.created", target_type: "scene", target_id: String(created.id), ip: req.ip || null });
  res.status(201).json({ scene: automations.parseSceneRow(created) });
});

app.patch("/api/scenes/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Szenen-ID." });
    return;
  }
  if (!store.db.getScene(id)) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  let nextName: string | undefined;
  if (req.body?.name !== undefined) {
    nextName = String(req.body.name).trim().slice(0, 60);
    if (!nextName) {
      res.status(400).json({ detail: "Szenenname darf nicht leer sein." });
      return;
    }
  }
  let nextActionsJson: string | undefined;
  if (req.body?.actions !== undefined) {
    const actionsCheck = validateActions(req.body.actions);
    if (!actionsCheck.ok) {
      res.status(400).json({ detail: actionsCheck.error });
      return;
    }
    if (automations.wouldCreateSceneCycle(id, actionsCheck.actions)) {
      res.status(400).json({ detail: "Zyklische Szenenreferenz verhindert (Selbst-/Ringverweis)." });
      return;
    }
    nextActionsJson = JSON.stringify(actionsCheck.actions);
  }
  const updated = store.db.updateScene(id, {
    name: nextName,
    icon: req.body?.icon !== undefined ? (req.body.icon ? String(req.body.icon).slice(0, 32) : null) : undefined,
    description: req.body?.description !== undefined ? (req.body.description ? String(req.body.description).slice(0, 200) : null) : undefined,
    actions_json: nextActionsJson,
  });
  if (!updated) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "scene.updated", target_type: "scene", target_id: String(id), ip: req.ip || null });
  res.json({ scene: automations.parseSceneRow(updated) });
});

app.delete("/api/scenes/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Szenen-ID." });
    return;
  }
  if (!store.db.getScene(id)) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  store.db.deleteScene(id);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "scene.deleted", target_type: "scene", target_id: String(id), ip: req.ip || null });
  res.json({ ok: true });
});

app.post("/api/scenes/:id/activate", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Szenen-ID." });
    return;
  }
  const row = store.db.getScene(id);
  if (!row) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  let scene;
  try {
    scene = automations.parseSceneRow(row);
  } catch {
    res.status(500).json({ detail: "Szene enthält ungültige Aktionsdaten." });
    return;
  }
  const perm = automations.canUserExecuteActions(user, scene.actions, new Set([id]));
  if (!perm.ok) {
    res.status(403).json({ detail: perm.error });
    return;
  }
  const result = await automations.activateScene(id);
  store.db.appendAudit({ user_id: user.id, username: user.name, action: "scene.activated", target_type: "scene", target_id: String(id), ip: req.ip || null });
  res.json(result);
});

app.post("/api/scenes/:id/duplicate", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Szenen-ID." });
    return;
  }
  const row = store.db.getScene(id);
  if (!row) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  const baseName = `${row.name} (Kopie)`.slice(0, 60);
  const created = store.db.createScene({
    name: typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 60) : baseName,
    icon: row.icon,
    description: row.description,
    actions_json: row.actions_json,
  });
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "scene.duplicated", target_type: "scene", target_id: String(created.id), details: { source_id: id }, ip: req.ip || null });
  res.status(201).json({ scene: automations.parseSceneRow(created) });
});

app.post("/api/scenes/preview", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const rawActions = req.body?.actions;
  const actionsCheck = validateActions(rawActions);
  if (!actionsCheck.ok) {
    res.status(400).json({ detail: actionsCheck.error });
    return;
  }
  if (automations.wouldCreateSceneCycle(null, actionsCheck.actions)) {
    res.status(400).json({ detail: "Zyklische Szenenreferenz erkannt." });
    return;
  }
  const perm = automations.canUserExecuteActions(user, actionsCheck.actions, new Set());
  if (!perm.ok) {
    res.status(403).json({ detail: perm.error });
    return;
  }
  const result = await automations.runActions(actionsCheck.actions);
  store.db.appendAudit({ user_id: user.id, username: user.name, action: "scene.previewed", target_type: "scene", target_id: "preview", ip: req.ip || null });
  res.json(result);
});

app.get("/api/macropad-controllers", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const controllers = Array.from(store.macropads.values()).map((c) => ({
    id: c.id,
    name: c.name,
    all_targets_mode: c.all_targets_mode === "connected" ? "connected" : "all",
    profiles: (c.profiles || []).map((p) => ({ id: p.id, index: p.index, name: p.name, mode: p.mode })),
    controls: (c.controls || []).map((ctrl) => ({ id: ctrl.id, label: ctrl.label, type: ctrl.kind })),
  }));
  const groups = Array.from(store.groups.values())
    .filter((g) => store.getLevel(user, g.id) >= 1)
    .map((g) => ({ id: g.id, name: g.name }));
  res.json({ controllers, groups });
});

app.post("/api/scenes/:id/bind-macropad", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const sceneId = Number(req.params.id);
  const sceneRow = store.db.getScene(sceneId);
  if (!sceneRow) {
    res.status(404).json({ detail: "Szene nicht gefunden." });
    return;
  }
  const controllerId = String(req.body?.controller_id || "").trim();
  const controlId = String(req.body?.control_id || "").trim();
  const trigger = String(req.body?.trigger || "click").trim();
  const profileId = req.body?.profile_id ? String(req.body.profile_id).trim() : null;
  const allowedTriggers = new Set(["click", "double_click", "long_press", "press", "enc_press"]);
  if (!allowedTriggers.has(trigger)) {
    res.status(400).json({ detail: "Ungültiger Auslöser (Trigger)." });
    return;
  }
  const ctrl = store.macropads.get(controllerId);
  if (!ctrl) {
    res.status(404).json({ detail: "Makropad-Controller nicht gefunden." });
    return;
  }
  const control = (ctrl.controls || []).find((c) => c.id === controlId);
  if (!control) {
    res.status(404).json({ detail: "Taste/Element auf diesem Makropad nicht gefunden." });
    return;
  }
  let profileIndex: number | null = null;
  if (profileId) {
    const matchedProf = (ctrl.profiles || []).find((p) => p.id === profileId || String(p.index) === profileId);
    if (matchedProf && Number.isFinite(matchedProf.index)) {
      profileIndex = Math.max(0, Math.trunc(matchedProf.index));
    }
  }
  if (!Array.isArray(control.bindings)) control.bindings = [];
  const bindingId = `scene_${sceneId}_${controlId}_${trigger}${profileIndex !== null ? `_p${profileIndex}` : ""}`;
  const existingIdx = control.bindings.findIndex(
    (b) => b.id === bindingId || (b.trigger === trigger && (b.profile_index ?? null) === profileIndex),
  );
  const nextBinding = {
    id: bindingId,
    label: `Szene: ${sceneRow.name}`,
    profile_index: profileIndex,
    trigger: trigger as "click",
    mode: "single" as const,
    steps: [
      {
        action: "scene_activate" as unknown as "toggle",
        scene_id: sceneId,
      } as Record<string, unknown>,
    ],
  };
  if (existingIdx >= 0) {
    control.bindings[existingIdx] = nextBinding as unknown as (typeof control.bindings)[number];
  } else {
    control.bindings.push(nextBinding as unknown as (typeof control.bindings)[number]);
  }
  ctrl.updated_at = new Date().toISOString();
  store.macropads.set(ctrl.id, ctrl);
  store.save();
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "scene.bound_macropad",
    target_type: "scene",
    target_id: String(sceneId),
    details: { controller_id: ctrl.id, control_id: controlId, trigger, profile_id: profileId, profile_index: profileIndex },
    ip: req.ip || null,
  });
  res.json({ ok: true, controller_id: ctrl.id, control_id: controlId, trigger, profile_index: profileIndex, binding: nextBinding });
});

// --- Automations & Solar ---
app.get("/api/solar", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  res.json(automations.getSolarInfo());
});

app.put("/api/admin/solar", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const lat = Number(req.body?.lat);
  const lon = Number(req.body?.lon);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    res.status(400).json({ detail: "Ungültige Koordinaten (lat: -90..90, lon: -180..180)." });
    return;
  }
  let timezone: string | undefined;
  if (req.body?.timezone !== undefined) {
    const rawTz = String(req.body.timezone ?? "").trim();
    if (rawTz.length > 0) {
      if (!isValidIanaTimeZone(rawTz)) {
        res.status(400).json({ detail: `Ungültige IANA-Zeitzone: '${rawTz}'. Beispiel: Europe/Berlin.` });
        return;
      }
      timezone = rawTz;
      store.settings.set("location_timezone", timezone);
    } else {
      store.settings.delete("location_timezone");
    }
  }
  store.settings.set("location_lat", String(lat));
  store.settings.set("location_lon", String(lon));
  store.save();
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "solar.config_updated",
    details: { lat, lon, timezone: timezone || automations.getConfiguredTimeZone() },
    ip: req.ip || null,
  });
  res.json({ ok: true, ...automations.getSolarInfo() });
});

app.get("/api/automations", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const list = automations.listAutomations().filter((a) => automations.canUserViewAutomation(user, a));
  res.json({ automations: list, solar: automations.getSolarInfo() });
});

app.get("/api/automations/runs", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const rows = store.db.listAutomationRuns(Number(req.query?.limit || 60));
  const runs = rows.map((r) => {
    let steps: Array<{ ok?: boolean; skipped?: boolean }> = [];
    if (r.steps_json) {
      try {
        const parsed = JSON.parse(r.steps_json);
        if (Array.isArray(parsed)) steps = parsed;
      } catch {
        steps = [];
      }
    }
    const hasOk = steps.some((s) => s && s.ok === true && !s.skipped);
    const hasFail = steps.some((s) => s && s.ok === false && !s.skipped);
    const status = r.status === "error" && hasOk && hasFail ? "partial" : r.status;
    return {
      ...r,
      status,
      raw_status: r.status,
      ran_at: r.ts,
      steps,
    };
  });
  res.json({ runs });
});

app.post("/api/automations", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const name = String(req.body?.name ?? "").trim().slice(0, 80);
  if (!name || !req.body?.trigger) {
    res.status(400).json({ detail: "Name und Auslöser (Trigger) sind erforderlich." });
    return;
  }
  const trigCheck = validateTrigger(req.body.trigger);
  if (!trigCheck.ok) {
    res.status(400).json({ detail: trigCheck.error });
    return;
  }
  const condCheck = validateConditions(req.body?.conditions !== undefined ? req.body.conditions : []);
  if (!condCheck.ok) {
    res.status(400).json({ detail: condCheck.error });
    return;
  }
  const actCheck = validateActions(req.body?.actions !== undefined ? req.body.actions : []);
  if (!actCheck.ok) {
    res.status(400).json({ detail: actCheck.error });
    return;
  }
  let executionMode: "sequential" | "parallel" = "sequential";
  if (req.body?.execution_mode !== undefined) {
    if (req.body.execution_mode !== "sequential" && req.body.execution_mode !== "parallel") {
      res.status(400).json({ detail: "execution_mode muss 'sequential' oder 'parallel' sein." });
      return;
    }
    executionMode = req.body.execution_mode;
  }
  const stopOnError = Boolean(req.body?.stop_on_error);
  let cooldownS = 60;
  if (req.body?.cooldown_s !== undefined && req.body.cooldown_s !== "") {
    const parsedCooldown = Number(req.body.cooldown_s);
    if (!Number.isFinite(parsedCooldown) || parsedCooldown < 0 || parsedCooldown > 86400) {
      res.status(400).json({ detail: "Abkühlzeit (cooldown_s) muss eine Zahl zwischen 0 und 86400 sein." });
      return;
    }
    cooldownS = Math.round(parsedCooldown);
  }
  const created = store.db.createAutomation({
    name,
    enabled: req.body?.enabled !== false,
    trigger_json: JSON.stringify(trigCheck.trigger),
    conditions_json: JSON.stringify(condCheck.conditions),
    actions_json: JSON.stringify(actCheck.actions),
    execution_mode: executionMode,
    stop_on_error: stopOnError,
    cooldown_s: cooldownS,
  });
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "automation.created", target_type: "automation", target_id: String(created.id), ip: req.ip || null });
  res.status(201).json({ automation: automations.parseAutomationRow(created) });
});

app.patch("/api/automations/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Automations-ID." });
    return;
  }
  if (!store.db.getAutomation(id)) {
    res.status(404).json({ detail: "Automation nicht gefunden." });
    return;
  }
  let nextName: string | undefined;
  if (req.body?.name !== undefined) {
    nextName = String(req.body.name).trim().slice(0, 80);
    if (!nextName) {
      res.status(400).json({ detail: "Automationsname darf nicht leer sein." });
      return;
    }
  }
  let nextTriggerJson: string | undefined;
  if (req.body?.trigger !== undefined) {
    const trigCheck = validateTrigger(req.body.trigger);
    if (!trigCheck.ok) {
      res.status(400).json({ detail: trigCheck.error });
      return;
    }
    nextTriggerJson = JSON.stringify(trigCheck.trigger);
  }
  let nextConditionsJson: string | undefined;
  if (req.body?.conditions !== undefined) {
    const condCheck = validateConditions(req.body.conditions);
    if (!condCheck.ok) {
      res.status(400).json({ detail: condCheck.error });
      return;
    }
    nextConditionsJson = JSON.stringify(condCheck.conditions);
  }
  let nextActionsJson: string | undefined;
  if (req.body?.actions !== undefined) {
    const actCheck = validateActions(req.body.actions);
    if (!actCheck.ok) {
      res.status(400).json({ detail: actCheck.error });
      return;
    }
    nextActionsJson = JSON.stringify(actCheck.actions);
  }
  let nextExecMode: "sequential" | "parallel" | undefined;
  if (req.body?.execution_mode !== undefined) {
    if (req.body.execution_mode !== "sequential" && req.body.execution_mode !== "parallel") {
      res.status(400).json({ detail: "execution_mode muss 'sequential' oder 'parallel' sein." });
      return;
    }
    nextExecMode = req.body.execution_mode;
  }
  let nextCooldown: number | undefined;
  if (req.body?.cooldown_s !== undefined) {
    const parsedCooldown = Number(req.body.cooldown_s);
    if (!Number.isFinite(parsedCooldown) || parsedCooldown < 0 || parsedCooldown > 86400) {
      res.status(400).json({ detail: "Abkühlzeit (cooldown_s) muss eine Zahl zwischen 0 und 86400 sein." });
      return;
    }
    nextCooldown = Math.round(parsedCooldown);
  }
  const updated = store.db.updateAutomation(id, {
    name: nextName,
    enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : undefined,
    trigger_json: nextTriggerJson,
    conditions_json: nextConditionsJson,
    actions_json: nextActionsJson,
    execution_mode: nextExecMode,
    stop_on_error: req.body?.stop_on_error !== undefined ? Boolean(req.body.stop_on_error) : undefined,
    cooldown_s: nextCooldown,
  });
  if (!updated) {
    res.status(404).json({ detail: "Automation nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "automation.updated", target_type: "automation", target_id: String(id), ip: req.ip || null });
  res.json({ automation: automations.parseAutomationRow(updated) });
});

app.post("/api/automations/:id/duplicate", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Automations-ID." });
    return;
  }
  const row = store.db.getAutomation(id);
  if (!row) {
    res.status(404).json({ detail: "Automation nicht gefunden." });
    return;
  }
  const baseName = `${row.name} (Kopie)`.slice(0, 80);
  const created = store.db.createAutomation({
    name: typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : baseName,
    enabled: false,
    trigger_json: row.trigger_json,
    conditions_json: row.conditions_json,
    actions_json: row.actions_json,
    execution_mode: row.execution_mode === "parallel" ? "parallel" : "sequential",
    stop_on_error: Boolean(row.stop_on_error),
    cooldown_s: row.cooldown_s,
  });
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "automation.duplicated", target_type: "automation", target_id: String(created.id), details: { source_id: id }, ip: req.ip || null });
  res.status(201).json({ automation: automations.parseAutomationRow(created) });
});

app.delete("/api/automations/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Automations-ID." });
    return;
  }
  if (!store.db.getAutomation(id)) {
    res.status(404).json({ detail: "Automation nicht gefunden." });
    return;
  }
  store.db.deleteAutomation(id);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "automation.deleted", target_type: "automation", target_id: String(id), ip: req.ip || null });
  res.json({ ok: true });
});

app.post("/api/automations/:id/run", async (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ detail: "Ungültige Automations-ID." });
    return;
  }
  if (!store.db.getAutomation(id)) {
    res.status(404).json({ detail: "Automation nicht gefunden." });
    return;
  }
  const resRun = await automations.triggerAutomationNow(id);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "automation.manual_run", target_type: "automation", target_id: String(id), ip: req.ip || null });
  res.json(resRun);
});

// --- MQTT Configuration, Discovery & Home Assistant ---
app.get("/api/admin/mqtt", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    enabled: store.settings.get("mqtt_enabled") === "1" || Boolean(process.env.SMARTHOME_MQTT_BROKER),
    broker_url: store.settings.get("mqtt_broker") || process.env.SMARTHOME_MQTT_BROKER || "",
    username: store.settings.get("mqtt_user") || process.env.SMARTHOME_MQTT_USER || "",
    password_configured: Boolean(store.getSecretSetting("mqtt_pass") || process.env.SMARTHOME_MQTT_PASS),
    tls_insecure: store.settings.get("mqtt_tls_insecure") === "1",
    discovery_prefix: store.settings.get("mqtt_discovery_prefix") || "homeassistant",
    base_topic: store.settings.get("mqtt_base_topic") || "smarthome",
    connected: comms.mqtt.connected,
    last_error: comms.mqtt.lastError,
    discovered_count: comms.mqtt.discovered.size,
  });
});

app.put("/api/admin/mqtt", async (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const broker = String(req.body?.broker_url ?? "").trim();
  if (broker) {
    const check = await resolveAndValidateOutboundUrl(broker, { allowLan: true, allowedProtocols: ["mqtt:", "mqtts:"] });
    if (!check.ok) {
      res.status(400).json({ detail: check.error });
      return;
    }
  }
  store.settings.set("mqtt_enabled", req.body?.enabled ? "1" : "0");
  store.settings.set("mqtt_broker", broker);
  if (req.body?.username !== undefined) store.settings.set("mqtt_user", String(req.body.username).trim());
  if (typeof req.body?.password === "string" && req.body.password.length > 0) {
    store.setSecretSetting("mqtt_pass", req.body.password);
  }
  if (req.body?.tls_insecure !== undefined) {
    store.settings.set("mqtt_tls_insecure", req.body.tls_insecure ? "1" : "0");
  }
  if (req.body?.discovery_prefix) {
    store.settings.set("mqtt_discovery_prefix", String(req.body.discovery_prefix).trim());
  }
  if (req.body?.base_topic) {
    store.settings.set("mqtt_base_topic", String(req.body.base_topic).trim());
  }
  store.save();
  comms.configureMqttFromStore();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "mqtt.config_updated", ip: req.ip || null });
  res.json({ ok: true, connected: comms.mqtt.connected, last_error: comms.mqtt.lastError });
});

app.get("/api/mqtt/discovered", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({
    connected: comms.mqtt.connected,
    devices: Array.from(comms.mqtt.discovered.values()),
  });
});

app.post("/api/admin/devices/:did/ha-discovery", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const dev = store.devices.get(Number(req.params.did));
  if (!dev) {
    res.status(404).json({ detail: "Gerät nicht gefunden." });
    return;
  }
  const r = await comms.publishHomeAssistantDiscovery(dev);
  res.status(r.ok ? 200 : 502).json(r);
});

// --- Notifications (Web Push, Telegram, Email) ---
app.get("/api/notifications/vapid-public-key", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const keys = notifications.ensureVapidKeys();
  res.json({ public_key: keys.publicKeyB64Url });
});

app.post("/api/notifications/subscribe", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const endpoint = String(req.body?.endpoint || "").trim();
  const keys = req.body?.keys;
  const check = await resolveAndValidateOutboundUrl(endpoint, { allowLan: false, allowedProtocols: ["https:"] });
  if (!check.ok || !keys || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") {
    res.status(400).json({ detail: check.ok ? "Ungültige Web-Push-Schlüssel." : check.error });
    return;
  }
  store.db.upsertPushSubscription(user.id, endpoint, JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth }));
  res.status(201).json({ ok: true });
});

app.delete("/api/notifications/subscribe", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const endpoint = String(req.body?.endpoint || "").trim();
  if (endpoint) store.db.removePushSubscription(endpoint);
  res.json({ ok: true });
});

app.get("/api/admin/notifications", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(notifications.getSettings());
});

app.put("/api/admin/notifications", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  notifications.updateSettings((req.body || {}) as Record<string, unknown>);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "notifications.config_updated" });
  res.json({ ok: true, settings: notifications.getSettings() });
});

app.post("/api/admin/notifications/test", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const channel = (req.body?.channel || "all") as "all" | "push" | "telegram" | "email";
  const results = await notifications.dispatch({
    eventType: "test",
    title: "Smarthome Testbenachrichtigung",
    message: "Dies ist eine Testnachricht deines Smarthome-Servers.",
    channel,
    force: true,
  });
  res.json({ ok: results.some((r) => r.ok) || results.length === 0, results });
});

app.get("/api/admin/notifications/logs", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ logs: store.db.listNotificationLogs(Number(req.query?.limit || 100)) });
});

// --- Firmware Releases & OTA ---
app.get("/api/admin/ota/releases", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ releases: store.db.listFirmwareReleases() });
});

app.post("/api/admin/ota/releases", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  try {
    const rel = ota.registerRelease({
      version: String(req.body?.version || ""),
      chip: String(req.body?.chip || ""),
      board_id: req.body?.board_id ? String(req.body.board_id) : null,
      filename: String(req.body?.filename || "firmware.bin"),
      binaryBase64: String(req.body?.binary_base64 || ""),
      expected_sha256: req.body?.expected_sha256 ? String(req.body.expected_sha256) : null,
      release_notes: req.body?.release_notes ? String(req.body.release_notes) : null,
    });
    store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "ota.release_uploaded", target_type: "release", target_id: String(rel.id), details: { version: rel.version, chip: rel.chip, sha256: rel.sha256 }, ip: req.ip || null });
    res.status(201).json({ release: rel });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Release ungültig." });
  }
});

app.delete("/api/admin/ota/releases/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const relId = Number(req.params.id);
  const rel = store.db.getFirmwareRelease(relId);
  if (!rel || !ota.deleteRelease(relId)) {
    res.status(404).json({ detail: "Release nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "ota.release_deleted", target_type: "release", target_id: String(relId), details: { version: rel.version, chip: rel.chip }, ip: req.ip || null });
  res.json({ ok: true });
});

app.post("/api/admin/devices/:did/ota", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  const releaseId = Number(req.body?.release_id);
  try {
    const job = ota.createDeploymentJob(did, releaseId);
    const rel = store.db.getFirmwareRelease(releaseId)!;
    const sent = sendToDevice(did, {
      t: "ota",
      job_id: job.id,
      version: rel.version,
      sha256: rel.sha256,
      download_path: `/api/ota/download/${rel.id}`,
    });
    if (sent) {
      store.db.updateOtaJob(job.id, { status: "dispatched", progress: 10 });
    }
    store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "ota.deploy", target_type: "device", target_id: String(did), details: { release_id: releaseId, job_id: job.id, version: rel.version }, ip: req.ip || null });
    res.status(201).json({ ok: true, dispatched_ws: sent, job: store.db.getOtaJob(job.id) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "OTA-Start fehlgeschlagen." });
  }
});

app.get("/api/admin/ota/jobs", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = req.query?.device_id !== undefined ? Number(req.query.device_id) : undefined;
  res.json({ jobs: store.db.listOtaJobs(did) });
});

app.get("/api/ota/check", (req: Request, res: Response) => {
  const dev = authenticateDeviceBearer(req);
  if (!dev) {
    res.status(401).json({ detail: "Ungültiger Geräte-Token." });
    return;
  }
  const currentFw = String(req.query?.fw || dev.fw_version || "0.0.0");

  // 1) Prioritize an explicit pending deployment job for this device
  const pendingJob = store.db
    .listOtaJobs(dev.id, 10)
    .find((j) => j.status === "queued" || j.status === "dispatched");
  if (pendingJob) {
    const jobRel = store.db.getFirmwareRelease(pendingJob.release_id);
    if (jobRel && ota.isReleaseCompatibleWithDevice(jobRel, dev).ok && ota.verifyReleaseIntegrity(jobRel).ok) {
      res.json({
        update_available: true,
        job_id: pendingJob.id,
        release_id: jobRel.id,
        version: jobRel.version,
        sha256: jobRel.sha256,
        size_bytes: jobRel.size_bytes,
        download_path: `/api/ota/download/${jobRel.id}`,
      });
      return;
    }
  }

  // 2) Otherwise check if a strictly newer compatible release exists
  const latest = ota.findLatestReleaseForDevice(dev.chip || "ESP32", dev.board_id);
  if (!latest || compareVersions(latest.version, currentFw) <= 0 || !ota.verifyReleaseIntegrity(latest).ok) {
    res.json({ update_available: false, current_version: currentFw });
    return;
  }
  res.json({
    update_available: true,
    release_id: latest.id,
    version: latest.version,
    sha256: latest.sha256,
    size_bytes: latest.size_bytes,
    download_path: `/api/ota/download/${latest.id}`,
  });
});

app.get("/api/ota/download/:id", (req: Request, res: Response) => {
  const dev = authenticateDeviceBearer(req);
  const admin = dev ? null : getAuthUser(req);
  if (!dev && (!admin || admin.role !== "admin")) {
    res.status(401).json({ detail: "Geräte-Token oder Administrator erforderlich." });
    return;
  }
  const rel = store.db.getFirmwareRelease(Number(req.params.id));
  if (!rel) {
    res.status(404).json({ detail: "Firmware-Release nicht gefunden." });
    return;
  }
  if (dev) {
    const compat = ota.isReleaseCompatibleWithDevice(rel, dev);
    if (!compat.ok) {
      res.status(403).json({ detail: compat.error });
      return;
    }
  }
  const integrity = ota.verifyReleaseIntegrity(rel);
  if (!integrity.ok) {
    res.status(integrity.error.includes("nicht gefunden") ? 404 : 409).json({ detail: integrity.error });
    return;
  }
  res.setHeader("X-Firmware-SHA256", integrity.sha256);
  res.setHeader("Content-Type", "application/octet-stream");
  res.sendFile(integrity.filePath);
});

const VALID_OTA_STATUSES = new Set(["queued", "dispatched", "downloading", "verifying", "flashing", "done", "error", "rolled_back"]);

app.post("/api/ota/status", (req: Request, res: Response) => {
  const dev = authenticateDeviceBearer(req);
  if (!dev) {
    res.status(401).json({ detail: "Ungültiger Geräte-Token." });
    return;
  }
  const jobId = req.body?.job_id !== undefined && req.body?.job_id !== null ? Number(req.body.job_id) : null;
  const status = String(req.body?.status || "progress").trim();
  if (!VALID_OTA_STATUSES.has(status)) {
    res.status(400).json({ detail: "Ungültiger OTA-Status." });
    return;
  }
  const progress = Math.max(0, Math.min(100, Number(req.body?.progress || 0)));
  const error = req.body?.error ? String(req.body.error).slice(0, 300) : null;
  if (jobId !== null) {
    if (!Number.isInteger(jobId) || jobId <= 0) {
      res.status(400).json({ detail: "Ungültige job_id." });
      return;
    }
    const existingJob = store.db.getOtaJob(jobId);
    if (!existingJob || existingJob.device_id !== dev.id) {
      res.status(403).json({ detail: "OTA-Job gehört nicht zu diesem Gerät." });
      return;
    }
    store.db.updateOtaJob(jobId, {
      status,
      progress,
      error,
      finished_at: status === "done" || status === "error" || status === "rolled_back" ? new Date().toISOString() : undefined,
    });
  }
  if (status === "done" && req.body?.version) {
    dev.fw_version = String(req.body.version).slice(0, 40);
    store.save();
    store.db.appendAudit({ user_id: null, username: `device:${dev.id}`, action: "ota.completed", target_type: "device", target_id: String(dev.id), details: { job_id: jobId, version: dev.fw_version }, ip: req.ip || null });
  } else if (status === "error" || status === "rolled_back") {
    store.db.appendAudit({ user_id: null, username: `device:${dev.id}`, action: status === "rolled_back" ? "ota.rolled_back" : "ota.failed", target_type: "device", target_id: String(dev.id), details: { job_id: jobId, error }, ip: req.ip || null });
    notifications
      .dispatch({
        eventType: "ota.error",
        title: status === "rolled_back" ? "OTA-Update zurückgerollt" : "OTA-Update fehlgeschlagen",
        message: `${dev.name}: ${error || "Unbekannter OTA-Fehler"}`,
      })
      .catch((err) => {
        console.error("[Notifications] OTA-Benachrichtigungsfehler:", err);
      });
  }
  res.json({ ok: true });
});

// --- Third-Party Smart-Home Integrations ---
app.get("/api/integrations/catalog", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ catalog: THIRD_PARTY_CATALOG });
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
  const zigbeeBridge = Array.from(comms.mqtt.discovered.values());
  res.json({
    ...scanZigbeeCoordinators(),
    mqtt_discovered: zigbeeBridge,
  });
});

app.post("/api/admin/integrations/import", async (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const name = String(req.body?.name || "").trim().slice(0, 60);
  const ecosystem = String(req.body?.ecosystem || "http");
  const connType = (req.body?.connection_type || (ecosystem === "zigbee2mqtt" || ecosystem === "sonoff" ? "mqtt" : "http")) as ConnectionType;
  const address = String(req.body?.address || "").trim();
  const bundleType = (req.body?.bundle_type || "switch") as BundleType;
  const grpCheck = parseGroupPair(req.body?.group_id ?? UNASSIGNED_GROUP_ID, req.body?.secondary_group_id);
  if (!name || !address || !grpCheck.ok || !(bundleType in NEED)) {
    res.status(400).json({ detail: !grpCheck.ok ? grpCheck.detail : "Name, Adresse und gültiger Gerätetyp sind erforderlich." });
    return;
  }
  const dup = store.findDuplicateDevice({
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
  const dev = store.createDevice({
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
  const bundle = store.createBundle({
    device_id: dev.id,
    group_id: dev.group_id,
    name,
    type: bundleType,
    pins,
    options: validOptions(bundleType, req.body?.options || {}),
  });
  const health = await comms.checkDeviceConnection(dev);
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "integration.imported", target_type: "device", target_id: String(dev.id), details: { ecosystem } });
  hub.refresh();
  res.status(201).json({ device: deviceFullView(dev), bundle_id: bundle.id, health_check: health });
});

// --- Security Audit Logs & Backup / Restore ---
app.get("/api/admin/audit-logs", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json({ logs: store.db.listAuditLogs(Number(req.query?.limit || 200)) });
});

app.get("/api/admin/backup", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const payload = store.exportBackupPayload();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "admin.backup_exported", ip: req.ip || null });
  res.setHeader("Content-Disposition", `attachment; filename="smarthome-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(payload);
});

app.post("/api/admin/restore", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const ip = req.ip || "unknown";
  const wait = checkRateLimit(ip, `restore:${admin.id}`);
  if (wait > 0) {
    res.setHeader("Retry-After", String(wait));
    res.status(429).json({ detail: `Zu viele Versuche. Bitte in ${wait} s erneut versuchen.` });
    return;
  }
  const result = store.restoreBackupPayload(req.body);
  if (!result.ok) {
    recordFail(`user_ip:restore:${admin.id}:${ip}`, 5);
    res.status(400).json({ detail: result.error || "Backup konnte nicht wiederhergestellt werden." });
    return;
  }
  store.fails.delete(`user_ip:restore:${admin.id}:${ip}`);
  comms.configureMqttFromStore();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "admin.backup_restored", ip });
  hub.refresh();
  res.json({ ok: true });
});

// --- Optional Module Settings (Module und Funktionen) ---
function getActiveModules() {
  return resolveModuleState(store.db.getModuleSettingsMap());
}

app.get("/api/modules", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const state = getActiveModules();
  res.json({
    categories: MODULE_CATEGORIES,
    modules: getModuleDependenciesInfo(state),
    state,
  });
});

app.get("/api/admin/modules", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const state = getActiveModules();
  res.json({
    categories: MODULE_CATEGORIES,
    modules: getModuleDependenciesInfo(state),
    state,
  });
});

app.put("/api/admin/modules", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const patch = req.body?.modules && typeof req.body.modules === "object" ? req.body.modules : req.body;
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    res.status(400).json({ detail: "Ungültige Moduleinstellungen." });
    return;
  }
  const current = getActiveModules();
  const check = validateModuleUpdates(current, patch as Record<string, unknown>);
  if (!check.ok) {
    res.status(400).json({ detail: check.error });
    return;
  }
  store.db.setModuleSettings(check.next);
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "admin.modules_updated",
    details: { autoEnabled: check.autoEnabled, autoDisabled: check.autoDisabled },
    ip: req.ip || null,
  });
  hub.refresh();
  res.json({
    ok: true,
    categories: MODULE_CATEGORIES,
    modules: getModuleDependenciesInfo(check.next),
    state: check.next,
    auto_enabled: check.autoEnabled,
    auto_disabled: check.autoDisabled,
  });
});

// --- Local Network Info (No domain/cloud required) ---
function getLocalIpv4Addresses(): Array<{ interface: string; address: string }> {
  const out: Array<{ interface: string; address: string }> = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === "IPv4" && !info.internal) {
        out.push({ interface: name, address: info.address });
      }
    }
  }
  return out;
}

app.get("/api/network/local-info", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const addrs = getLocalIpv4Addresses();
  res.json({
    hostname: os.hostname(),
    port: PORT,
    local_only: true,
    cloud_required: false,
    addresses: addrs,
    suggested_urls: addrs.map((a) => `http://${a.address}:${PORT}`),
    ws_ui_clients: wssUi.clients.size,
    ws_device_clients: wssDev.clients.size,
    mqtt_connected: comms.mqtt.connected,
  });
});

// --- Optional Weather Config & Cached Fetch (Open-Meteo allowlist) ---
let weatherCache: { key: string; fetchedAt: number; data: Record<string, unknown> } | null = null;

function readWeatherConfig() {
  const enabled = store.settings.get("weather_enabled") === "1";
  const label = store.settings.get("weather_label") || "";
  const lat = Number(store.settings.get("weather_lat") || "");
  const lon = Number(store.settings.get("weather_lon") || "");
  const greeting = store.settings.get("dashboard_greeting") || "";
  const statusNote = store.settings.get("dashboard_status_note") || "";
  return {
    enabled,
    label,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    configured: enabled && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180,
    greeting,
    status_note: statusNote,
  };
}

async function fetchWeatherIfConfigured(): Promise<Record<string, unknown>> {
  const cfg = readWeatherConfig();
  if (!cfg.configured || cfg.lat === null || cfg.lon === null) {
    return { configured: false, cloud_service: true, label: cfg.label || null };
  }
  const key = `${cfg.lat.toFixed(2)},${cfg.lon.toFixed(2)}`;
  if (weatherCache && weatherCache.key === key && Date.now() - weatherCache.fetchedAt < 15 * 60_000) {
    return { ...weatherCache.data, label: cfg.label, configured: true, cloud_service: true };
  }
  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(cfg.lat));
    url.searchParams.set("longitude", String(cfg.lon));
    url.searchParams.set("current", "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m");
    url.searchParams.set("timezone", "auto");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(url.toString(), { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = (await resp.json()) as {
      current?: {
        temperature_2m?: number;
        relative_humidity_2m?: number;
        weather_code?: number;
        wind_speed_10m?: number;
        time?: string;
      };
    };
    const cur = json.current || {};
    const data = {
      temperature_c: typeof cur.temperature_2m === "number" ? cur.temperature_2m : null,
      humidity_pct: typeof cur.relative_humidity_2m === "number" ? cur.relative_humidity_2m : null,
      weather_code: typeof cur.weather_code === "number" ? cur.weather_code : null,
      wind_kmh: typeof cur.wind_speed_10m === "number" ? cur.wind_speed_10m : null,
      observed_at: cur.time || new Date().toISOString(),
      offline: false,
    };
    weatherCache = { key, fetchedAt: Date.now(), data };
    return { ...data, label: cfg.label, configured: true, cloud_service: true };
  } catch (err) {
    return {
      configured: true,
      cloud_service: true,
      offline: true,
      label: cfg.label,
      error: err instanceof Error ? err.message : "Wetterdienst nicht erreichbar",
    };
  }
}

app.get("/api/admin/weather", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(readWeatherConfig());
});

app.put("/api/admin/weather", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const enabled = Boolean(req.body?.enabled);
  const label = String(req.body?.label ?? "").trim().slice(0, 60);
  const greeting = String(req.body?.greeting ?? "").trim().slice(0, 120);
  const statusNote = String(req.body?.status_note ?? "").trim().slice(0, 160);
  const latRaw = req.body?.lat;
  const lonRaw = req.body?.lon;
  if (enabled) {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      res.status(400).json({ detail: "Gültiger Breitengrad (-90..90) und Längengrad (-180..180) erforderlich." });
      return;
    }
    store.settings.set("weather_lat", String(lat));
    store.settings.set("weather_lon", String(lon));
  } else if (latRaw !== undefined && lonRaw !== undefined && latRaw !== "" && lonRaw !== "") {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      store.settings.set("weather_lat", String(lat));
      store.settings.set("weather_lon", String(lon));
    }
  }
  store.settings.set("weather_enabled", enabled ? "1" : "0");
  store.settings.set("weather_label", label);
  store.settings.set("dashboard_greeting", greeting);
  store.settings.set("dashboard_status_note", statusNote);
  weatherCache = null;
  store.save();
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "admin.weather_updated", details: { enabled, label }, ip: req.ip || null });
  res.json(readWeatherConfig());
});

// --- Pin Change Tracking, Edge Detection & Anti-Loop Flow Evaluation ---
const lastKnownPinValues = new Map<string, string>();
const activeFlowIds = new Set<number>();
const flowNodeLastRun = new Map<string, number>();

function normalizePinValue(raw: unknown): { text: string; numeric: number | null; isHigh: boolean; isAnalog: boolean } {
  if (typeof raw === "boolean") {
    return { text: raw ? "1" : "0", numeric: raw ? 1 : 0, isHigh: raw, isAnalog: false };
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const isAnalog = raw > 1 || raw < 0 || !Number.isInteger(raw);
    return { text: String(raw), numeric: raw, isHigh: raw > 0, isAnalog };
  }
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "HIGH" || s === "TRUE" || s === "ON" || s === "1") {
    return { text: "1", numeric: 1, isHigh: true, isAnalog: false };
  }
  if (s === "LOW" || s === "FALSE" || s === "OFF" || s === "0") {
    return { text: "0", numeric: 0, isHigh: false, isAnalog: false };
  }
  const n = Number(s);
  if (Number.isFinite(n)) {
    return { text: String(n), numeric: n, isHigh: n > 0, isAnalog: n > 1 || n < 0 || !Number.isInteger(n) };
  }
  return { text: s.slice(0, 32), numeric: null, isHigh: Boolean(s), isAnalog: false };
}

function recordPinStateChange(deviceId: number, pin: number, rawValue: unknown): { changed: boolean; edge: "rising" | "falling" | "change" } {
  const key = `${deviceId}:${pin}`;
  const norm = normalizePinValue(rawValue);
  const prevText = lastKnownPinValues.get(key) ?? null;
  if (prevText === norm.text) {
    return { changed: false, edge: "change" };
  }
  const prevNorm = prevText !== null ? normalizePinValue(prevText) : null;
  let edge: "rising" | "falling" | "change" = "change";
  if (prevNorm !== null && !norm.isAnalog && !prevNorm.isAnalog) {
    if (!prevNorm.isHigh && norm.isHigh) edge = "rising";
    else if (prevNorm.isHigh && !norm.isHigh) edge = "falling";
  } else if (prevNorm === null && !norm.isAnalog) {
    edge = norm.isHigh ? "rising" : "falling";
  }
  lastKnownPinValues.set(key, norm.text);

  // Update live store pinStates map
  const devPins = store.pinStates.get(deviceId) || {};
  (devPins as Record<string, unknown>)[String(pin)] = norm.numeric !== null ? norm.numeric : norm.text;
  store.pinStates.set(deviceId, devPins as never);

  try {
    store.db.recordPinEvent({
      device_id: deviceId,
      pin,
      prev_value: prevText,
      new_value: norm.text,
      edge,
    });
  } catch {
    // ignore db logging error
  }

  const ev: DomainEvent = {
    type: "pin.change",
    device_id: deviceId,
    pin,
    value: norm.numeric !== null ? norm.numeric : norm.text,
    prev_value: prevText,
    edge,
    is_analog: norm.isAnalog,
  };
  automations.handleDomainEvent(ev).catch((err) => {
    console.error("[PinTrigger] Automation-Fehler:", err);
  });
  evaluateFlowsForEvent(ev).catch((err) => {
    console.error("[PinTrigger] Flow-Fehler:", err);
  });
  return { changed: true, edge };
}

function ingestPinChangesFromObject(deviceId: number, obj: Record<string, unknown>) {
  if (obj.pins && typeof obj.pins === "object" && !Array.isArray(obj.pins)) {
    for (const [pinKey, val] of Object.entries(obj.pins as Record<string, unknown>)) {
      const pinNum = Number(pinKey);
      if (Number.isInteger(pinNum) && pinNum >= 0 && pinNum <= 200) {
        recordPinStateChange(deviceId, pinNum, val);
      }
    }
  }
  if (obj.pin !== undefined && obj.value !== undefined) {
    const pinNum = Number(obj.pin);
    if (Number.isInteger(pinNum) && pinNum >= 0 && pinNum <= 200) {
      recordPinStateChange(deviceId, pinNum, obj.value);
    }
  }
}

function getEligiblePinsForDevice(dev: Device): Array<{ pin: number; label: string; kind: "digital" | "analog" | "both"; capabilities: string[]; assigned_bundle?: string | null; current_value: unknown }> {
  const board = boards[dev.board_id];
  const devBundles = Array.from(store.bundles.values()).filter((b) => b.device_id === dev.id);
  const pinToBundle = new Map<number, string>();
  for (const b of devBundles) {
    for (const p of b.pins || []) pinToBundle.set(Number(p), b.name);
  }
  const pinStates = (store.pinStates.get(dev.id) || {}) as Record<string, unknown>;
  const result: Array<{ pin: number; label: string; kind: "digital" | "analog" | "both"; capabilities: string[]; assigned_bundle?: string | null; current_value: unknown }> = [];
  const seen = new Set<number>();

  if (board && Array.isArray(board.pins)) {
    for (const p of board.pins) {
      const caps = Array.isArray(p.capabilities) ? p.capabilities.map(String) : [];
      const hasInput = caps.some((c) => /in|adc|analog|digital|gpio|pwm|touch|irq/i.test(c)) || caps.length === 0;
      const isFlashReserved = Boolean((p as { flash?: boolean }).flash) || /flash|boot_strapping_blocked/i.test(String((p as { note?: string }).note || ""));
      if (!hasInput || isFlashReserved) continue;
      const num = Number((p as { gpio?: number; pin?: number }).gpio ?? (p as { pin?: number }).pin);
      if (!Number.isInteger(num) || num < 0 || seen.has(num)) continue;
      seen.add(num);
      const isAnalog = caps.some((c) => /adc|analog/i.test(c));
      const isDigital = caps.some((c) => /in|out|gpio|digital|pwm/i.test(c)) || !isAnalog;
      result.push({
        pin: num,
        label: String((p as { name?: string; label?: string }).name || (p as { label?: string }).label || `GPIO ${num}`),
        kind: isAnalog && isDigital ? "both" : isAnalog ? "analog" : "digital",
        capabilities: caps,
        assigned_bundle: pinToBundle.get(num) || null,
        current_value: pinStates[String(num)] ?? null,
      });
    }
  }
  // Also include explicitly configured MCU sensor/output pins if not listed on board
  for (const s of dev.mcu?.sensors || []) {
    const num = Number(s.pin);
    if (Number.isInteger(num) && num >= 0 && !seen.has(num)) {
      seen.add(num);
      result.push({
        pin: num,
        label: `${s.name} (Pin ${num})`,
        kind: "both",
        capabilities: ["input", "analog"],
        assigned_bundle: pinToBundle.get(num) || s.name,
        current_value: pinStates[String(num)] ?? null,
      });
    }
  }
  for (const o of dev.mcu?.outputs || []) {
    const num = Number(o.pin);
    if (Number.isInteger(num) && num >= 0 && !seen.has(num)) {
      seen.add(num);
      result.push({
        pin: num,
        label: `${o.name} (Pin ${num})`,
        kind: "digital",
        capabilities: ["output", "digital"],
        assigned_bundle: pinToBundle.get(num) || o.name,
        current_value: pinStates[String(num)] ?? null,
      });
    }
  }
  for (const b of devBundles) {
    for (const rawPin of b.pins || []) {
      const num = Number(rawPin);
      if (Number.isInteger(num) && num >= 0 && !seen.has(num)) {
        seen.add(num);
        result.push({
          pin: num,
          label: `Pin ${num} (${b.name})`,
          kind: "digital",
          capabilities: ["gpio"],
          assigned_bundle: b.name,
          current_value: pinStates[String(num)] ?? null,
        });
      }
    }
  }
  return result.sort((a, b) => a.pin - b.pin);
}

app.get("/api/devices/:did/eligible-pins", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Microcontroller nicht gefunden." });
    return;
  }
  res.json({
    device_id: dev.id,
    device_name: dev.name,
    board_id: dev.board_id,
    pins: getEligiblePinsForDevice(dev),
  });
});

app.post("/api/admin/devices/:did/pin-state", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Microcontroller nicht gefunden." });
    return;
  }
  const pin = Number(req.body?.pin);
  if (!Number.isInteger(pin) || pin < 0 || pin > 200) {
    res.status(400).json({ detail: "Ungültige Pin-Nummer." });
    return;
  }
  const eligible = getEligiblePinsForDevice(dev);
  if (eligible.length > 0 && !eligible.some((p) => p.pin === pin)) {
    res.status(400).json({ detail: `Pin ${pin} ist für diesen Microcontroller nicht unterstützt oder nicht freigegeben.` });
    return;
  }
  const change = recordPinStateChange(did, pin, req.body?.value);
  res.json({ ok: true, device_id: did, pin, ...change });
});

// --- Microcontroller Saved Bundles (Create, List, Re-Download, Delete) ---
app.get("/api/admin/devices/:did/bundles", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Microcontroller nicht gefunden." });
    return;
  }
  const rows = store.db.listMcuBundles(did).map((r) => ({
    id: r.id,
    device_id: r.device_id,
    name: r.name,
    version: r.version,
    format: r.format,
    filename: r.filename,
    size_bytes: Buffer.byteLength(r.content, "utf8"),
    status: r.status,
    created_at: r.created_at,
    meta: (() => {
      try {
        return JSON.parse(r.meta_json || "{}");
      } catch {
        return {};
      }
    })(),
  }));
  res.json({ device_id: did, device_name: dev.name, bundles: rows });
});

app.post("/api/admin/devices/:did/bundles", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  const dev = store.devices.get(did);
  if (!dev || dev.kind !== "microcontroller") {
    res.status(404).json({ detail: "Microcontroller nicht gefunden." });
    return;
  }
  const board = boards[dev.board_id];
  const serverWsUrl = resolveFirmwareWsUrl(req);
  const token = store.issueDeviceToken(dev.id);
  const devBundles = Array.from(store.bundles.values()).filter((b) => b.device_id === dev.id);
  const sensorDrivers = devBundles.map((b) => b.options?.sensor_driver).filter(Boolean) as string[];
  const generated = generateMicrocontrollerFirmware({
    device: dev,
    token,
    serverWsUrl,
    wifiSsid: store.settings.get("wifi_ssid") || "",
    wifiPass: store.getSecretSetting("wifi_pass") || "",
    boardName: board?.name || dev.model,
    chip: dev.chip || board?.chip || "ESP32",
    mqttBroker: dev.connection?.mqtt_broker || store.settings.get("mqtt_broker") || undefined,
    mqttUser: store.settings.get("mqtt_user") || undefined,
    mqttPass: store.getSecretSetting("mqtt_pass") || undefined,
    sensorDrivers,
  });
  const slug = dev.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `mcu-${dev.id}`;
  const version = String(req.body?.version || dev.fw_version || "2.0.0").trim().slice(0, 32) || "2.0.0";
  const format = req.body?.format === "json" ? "json" : "ino";
  const name = String(req.body?.name || `${dev.name} Bundle`).trim().slice(0, 80);
  const filename = `${slug}-v${version.replace(/[^a-zA-Z0-9._-]/g, "_")}.${format}`;
  const content =
    format === "json"
      ? JSON.stringify(
          {
            device: { id: dev.id, name: dev.name, board_id: dev.board_id, chip: dev.chip || board?.chip || "ESP32" },
            version,
            generated_at: new Date().toISOString(),
            bundles: devBundles.map((b) => ({ id: b.id, name: b.name, type: b.type, pins: b.pins })),
            firmware: generated,
          },
          null,
          2,
        )
      : generated.code || JSON.stringify(generated, null, 2);

  const saved = store.db.createMcuBundle({
    device_id: dev.id,
    name,
    version,
    format,
    filename,
    content,
    meta_json: JSON.stringify({
      board_id: dev.board_id,
      chip: dev.chip || board?.chip || "ESP32",
      bundle_count: devBundles.length,
      sensor_drivers: sensorDrivers,
    }),
    status: "ready",
  });
  store.db.appendAudit({
    user_id: admin.id,
    username: admin.name,
    action: "mcu_bundle.created",
    target_type: "device",
    target_id: String(dev.id),
    details: { bundle_id: saved.id, version, format },
    ip: req.ip || null,
  });
  res.status(201).json({
    bundle: {
      id: saved.id,
      device_id: saved.device_id,
      name: saved.name,
      version: saved.version,
      format: saved.format,
      filename: saved.filename,
      size_bytes: Buffer.byteLength(saved.content, "utf8"),
      status: saved.status,
      created_at: saved.created_at,
    },
  });
});

app.get("/api/admin/devices/:did/bundles/:bid/download", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const did = Number(req.params.did);
  const bid = Number(req.params.bid);
  const row = store.db.getMcuBundle(bid);
  if (!row || row.device_id !== did) {
    res.status(404).json({ detail: "Bundle für diesen Microcontroller nicht gefunden." });
    return;
  }
  const safeFile = path.basename(row.filename).replace(/[^a-zA-Z0-9._-]/g, "_") || `bundle-${row.id}.txt`;
  res.setHeader("Content-Disposition", `attachment; filename="${safeFile}"`);
  res.setHeader("Content-Type", row.format === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8");
  res.send(row.content);
});

app.delete("/api/admin/devices/:did/bundles/:bid", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const did = Number(req.params.did);
  const bid = Number(req.params.bid);
  if (!store.db.deleteMcuBundle(bid, did)) {
    res.status(404).json({ detail: "Bundle nicht gefunden." });
    return;
  }
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "mcu_bundle.deleted", target_type: "device", target_id: String(did), details: { bundle_id: bid }, ip: req.ip || null });
  res.json({ ok: true });
});

// --- Visual Flow Graphs (Node-RED-style Editor for Automations & Scenes) ---
function parseFlowRow(row: ReturnType<typeof store.db.getFlowGraph>) {
  if (!row) return null;
  let nodes: FlowNode[] = [];
  let edges: FlowEdge[] = [];
  let viewport: Record<string, unknown> = {};
  try {
    nodes = JSON.parse(row.nodes_json || "[]");
  } catch {
    nodes = [];
  }
  try {
    edges = JSON.parse(row.edges_json || "[]");
  } catch {
    edges = [];
  }
  try {
    viewport = JSON.parse(row.viewport_json || "{}");
  } catch {
    viewport = {};
  }
  return {
    id: row.id,
    kind: row.kind,
    target_id: row.target_id,
    name: row.name,
    enabled: Boolean(row.enabled),
    nodes,
    edges,
    viewport,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function buildFlowExecutionContext(triggerType: "manual" | "pin" | "sensor" | "device" | "mqtt" | "schedule", ev?: DomainEvent, dryRun = false) {
  return {
    triggerType,
    event: ev
      ? {
          device_id: ev.device_id,
          bundle_id: ev.bundle_id,
          pin: ev.pin,
          value: ev.value,
          prev_value: ev.prev_value,
          edge: ev.edge,
          metric: ev.metric,
        }
      : undefined,
    dryRun,
    lastRunByNode: flowNodeLastRun,
    readBundleValue: (bundleId: number) => {
      const b = store.bundles.get(bundleId);
      return b ? (b.state as unknown as Record<string, unknown>) : null;
    },
    readDeviceOnline: (deviceId: number) => Boolean(store.devices.get(deviceId)?.online),
    readPinValue: (deviceId: number, pin: number) => {
      const ps = (store.pinStates.get(deviceId) || {}) as Record<string, unknown>;
      return ps[String(pin)] ?? null;
    },
    executeBundle: async (bundleId: number, value: Record<string, unknown>) => {
      const b = store.bundles.get(bundleId);
      if (!b) return { ok: false, message: `Bundle #${bundleId} nicht gefunden.` };
      const r = await comms.executeBundleCommand({ bundle: b, value, userId: 0, source: "flow" });
      return { ok: r.ok, message: r.message || (r.ok ? "OK" : "Fehler") };
    },
    setPin: async (deviceId: number, pin: number, value: number | boolean) => {
      const dev = store.devices.get(deviceId);
      if (!dev) return { ok: false, message: `Gerät #${deviceId} nicht gefunden.` };
      recordPinStateChange(deviceId, pin, value);
      const sock = deviceSockets.get(deviceId);
      if (sock && sock.readyState === WebSocket.OPEN) {
        sock.send(JSON.stringify({ t: "pin_set", pin, value: value === true ? 1 : value === false ? 0 : value }));
      }
      return { ok: true, message: `Pin ${pin} auf ${String(value)} gesetzt.` };
    },
    activateScene: async (sceneId: number) => {
      const r = await automations.activateScene(sceneId);
      return { ok: r.ok, message: r.summary.join(" | ") };
    },
    triggerAutomation: async (automationId: number) => {
      const r = await automations.triggerAutomationNow(automationId, "Aus Flow gestartet");
      return { ok: r.ok, message: r.summary.join(" | ") };
    },
    publishMqtt: async (topic: string, payload: unknown) => {
      const safePayload =
        payload !== null && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : String(payload ?? "");
      const pubRes = await comms.mqtt.publish(topic, safePayload);
      return { ok: pubRes.ok, ...(pubRes.ok ? {} : { error: pubRes.error || "MQTT nicht verbunden" }) };
    },
  };
}

async function evaluateFlowsForEvent(ev: DomainEvent) {
  const triggerType =
    ev.type === "pin.change" ? "pin" : ev.type === "sensor.reading" ? "sensor" : "device";
  const rows = store.db.listFlowGraphs("automation").filter((r) => Boolean(r.enabled));
  for (const row of rows) {
    if (activeFlowIds.has(row.id)) continue; // anti-loop protection
    let nodes: FlowNode[] = [];
    let edges: FlowEdge[] = [];
    try {
      nodes = JSON.parse(row.nodes_json || "[]");
      edges = JSON.parse(row.edges_json || "[]");
    } catch {
      continue;
    }
    const relevant = nodes.some((n) => {
      if (ev.type === "pin.change" && n.type === "in_pin") {
        return Number(n.config?.device_id) === ev.device_id && Number(n.config?.pin) === ev.pin;
      }
      if (ev.type === "sensor.reading" && n.type === "in_sensor") {
        return Number(n.config?.bundle_id) === ev.bundle_id && (!n.config?.metric || n.config?.metric === ev.metric);
      }
      if ((ev.type === "device.online" || ev.type === "device.offline") && n.type === "in_network") {
        return Number(n.config?.device_id) === ev.device_id;
      }
      return false;
    });
    if (!relevant) continue;

    activeFlowIds.add(row.id);
    try {
      const res = await executeFlowGraph(nodes, edges, buildFlowExecutionContext(triggerType, ev, false));
      store.db.updateFlowGraph(row.id, { last_error: res.ok ? null : `${res.failed_outputs} Ausgang/Ausgänge fehlgeschlagen` });
    } catch (err) {
      store.db.updateFlowGraph(row.id, { last_error: err instanceof Error ? err.message : String(err) });
    } finally {
      activeFlowIds.delete(row.id);
    }
  }
}

app.get("/api/flows/catalog", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  res.json({ nodes: FLOW_NODE_CATALOG });
});

app.get("/api/flows", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const kind = req.query?.kind === "scene" ? "scene" : req.query?.kind === "automation" ? "automation" : undefined;
  res.json({ flows: store.db.listFlowGraphs(kind).map((r) => parseFlowRow(r)) });
});

app.get("/api/flows/:id", (req: Request, res: Response) => {
  if (!requireAuth(req, res)) return;
  const id = Number(req.params.id);
  const row = store.db.getFlowGraph(id);
  if (!row) {
    res.status(404).json({ detail: "Flow nicht gefunden." });
    return;
  }
  res.json({ flow: parseFlowRow(row) });
});

app.post("/api/flows", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const kind = req.body?.kind === "scene" ? "scene" : "automation";
  const name = String(req.body?.name || (kind === "scene" ? "Neuer Szenen-Flow" : "Neuer Automations-Flow")).trim().slice(0, 80);
  const nodesRaw = req.body?.nodes ?? [];
  const edgesRaw = req.body?.edges ?? [];
  const validation = validateFlowGraph(nodesRaw, edgesRaw, {
    validDeviceIds: new Set(store.devices.keys()),
    validBundleIds: new Set(store.bundles.keys()),
    validSceneIds: new Set(store.db.listScenes().map((s) => s.id)),
    validAutomationIds: new Set(store.db.listAutomations().map((a) => a.id)),
  });
  const created = store.db.createFlowGraph({
    kind,
    target_id: req.body?.target_id ? Number(req.body.target_id) : null,
    name,
    enabled: req.body?.enabled !== false,
    nodes_json: JSON.stringify(validation.nodes),
    edges_json: JSON.stringify(validation.edges),
    viewport_json: JSON.stringify(req.body?.viewport || { x: 0, y: 0, zoom: 1 }),
    last_error: validation.ok ? null : validation.issues.filter((i) => i.level === "error").map((i) => i.message).join("; "),
  });
  store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "flow.created", target_type: "flow", target_id: String(created.id), ip: req.ip || null });
  res.status(201).json({ flow: parseFlowRow(created), validation: { ok: validation.ok, issues: validation.issues } });
});

app.put("/api/flows/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  const cur = store.db.getFlowGraph(id);
  if (!cur) {
    res.status(404).json({ detail: "Flow nicht gefunden." });
    return;
  }
  const nodesRaw = req.body?.nodes !== undefined ? req.body.nodes : JSON.parse(cur.nodes_json || "[]");
  const edgesRaw = req.body?.edges !== undefined ? req.body.edges : JSON.parse(cur.edges_json || "[]");
  const validation = validateFlowGraph(nodesRaw, edgesRaw, {
    validDeviceIds: new Set(store.devices.keys()),
    validBundleIds: new Set(store.bundles.keys()),
    validSceneIds: new Set(store.db.listScenes().map((s) => s.id)),
    validAutomationIds: new Set(store.db.listAutomations().map((a) => a.id)),
  });
  const updated = store.db.updateFlowGraph(id, {
    ...(req.body?.name !== undefined ? { name: String(req.body.name).trim().slice(0, 80) || cur.name } : {}),
    ...(req.body?.enabled !== undefined ? { enabled: Boolean(req.body.enabled) } : {}),
    ...(req.body?.target_id !== undefined ? { target_id: req.body.target_id ? Number(req.body.target_id) : null } : {}),
    nodes_json: JSON.stringify(validation.nodes),
    edges_json: JSON.stringify(validation.edges),
    ...(req.body?.viewport !== undefined ? { viewport_json: JSON.stringify(req.body.viewport || { x: 0, y: 0, zoom: 1 }) } : {}),
    last_error: validation.ok ? null : validation.issues.filter((i) => i.level === "error").map((i) => i.message).join("; "),
  });
  res.json({ flow: parseFlowRow(updated), validation: { ok: validation.ok, issues: validation.issues } });
});

app.delete("/api/flows/:id", (req: Request, res: Response) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const id = Number(req.params.id);
  if (!store.db.deleteFlowGraph(id)) {
    res.status(404).json({ detail: "Flow nicht gefunden." });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/flows/:id/validate", (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  const row = store.db.getFlowGraph(id);
  if (!row) {
    res.status(404).json({ detail: "Flow nicht gefunden." });
    return;
  }
  const nodesRaw = req.body?.nodes ?? JSON.parse(row.nodes_json || "[]");
  const edgesRaw = req.body?.edges ?? JSON.parse(row.edges_json || "[]");
  const validation = validateFlowGraph(nodesRaw, edgesRaw, {
    validDeviceIds: new Set(store.devices.keys()),
    validBundleIds: new Set(store.bundles.keys()),
    validSceneIds: new Set(store.db.listScenes().map((s) => s.id)),
    validAutomationIds: new Set(store.db.listAutomations().map((a) => a.id)),
  });
  res.json({ ok: validation.ok, issues: validation.issues });
});

app.post("/api/flows/:id/run", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  const row = store.db.getFlowGraph(id);
  if (!row) {
    res.status(404).json({ detail: "Flow nicht gefunden." });
    return;
  }
  if (activeFlowIds.has(id)) {
    res.status(409).json({ detail: "Flow läuft bereits." });
    return;
  }
  const nodes = JSON.parse(row.nodes_json || "[]") as FlowNode[];
  const edges = JSON.parse(row.edges_json || "[]") as FlowEdge[];
  const dryRun = Boolean(req.body?.dry_run);
  activeFlowIds.add(id);
  try {
    const result = await executeFlowGraph(nodes, edges, buildFlowExecutionContext("manual", undefined, dryRun));
    res.json({ ...result, dry_run: dryRun });
  } finally {
    activeFlowIds.delete(id);
  }
});

// --- Customizable Dashboard Layouts & Live Summary ---
const DEFAULT_DASHBOARD_WIDGETS = [
  { id: "w_clock", type: "clock_greeting", x: 0, y: 0, w: 6, h: 2, visible: true, config: {} },
  { id: "w_weather", type: "weather", x: 6, y: 0, w: 6, h: 2, visible: true, config: {} },
  { id: "w_status", type: "devices_summary", x: 0, y: 2, w: 4, h: 2, visible: true, config: {} },
  { id: "w_climate", type: "climate_overview", x: 4, y: 2, w: 4, h: 2, visible: true, config: {} },
  { id: "w_auto", type: "automations_status", x: 8, y: 2, w: 4, h: 2, visible: true, config: {} },
  { id: "w_rooms", type: "rooms_overview", x: 0, y: 4, w: 6, h: 3, visible: true, config: {} },
  { id: "w_scenes", type: "quick_scenes", x: 6, y: 4, w: 6, h: 3, visible: true, config: {} },
  { id: "w_activity", type: "activity_feed", x: 0, y: 7, w: 6, h: 3, visible: true, config: {} },
  { id: "w_mcus", type: "microcontrollers", x: 6, y: 7, w: 6, h: 3, visible: true, config: {} },
  { id: "w_network", type: "network_health", x: 0, y: 10, w: 6, h: 2, visible: true, config: {} },
  { id: "w_system", type: "system_health", x: 6, y: 10, w: 6, h: 2, visible: true, config: {} },
];

function parseDashboardLayoutRow(r: NonNullable<ReturnType<typeof store.db.getDashboardLayout>>) {
  let widgets: unknown[] = [];
  let settings: Record<string, unknown> = {};
  try {
    widgets = JSON.parse(r.widgets_json || "[]");
  } catch {
    widgets = [];
  }
  try {
    settings = JSON.parse(r.settings_json || "{}");
  } catch {
    settings = {};
  }
  return {
    id: r.id,
    name: r.name,
    is_default: Boolean(r.is_default),
    widgets,
    settings,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

app.get("/api/dashboard/layouts", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  let rows = store.db.listDashboardLayouts(user.id);
  if (rows.length === 0) {
    const created = store.db.createDashboardLayout({
      user_id: user.id,
      name: "Standard-Dashboard",
      is_default: true,
      widgets_json: JSON.stringify(DEFAULT_DASHBOARD_WIDGETS),
      settings_json: JSON.stringify({}),
    });
    rows = [created];
  }
  res.json({ layouts: rows.map(parseDashboardLayoutRow) });
});

app.post("/api/dashboard/layouts", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const name = String(req.body?.name || "Neues Dashboard").trim().slice(0, 80) || "Neues Dashboard";
  const widgets = Array.isArray(req.body?.widgets) ? req.body.widgets.slice(0, 40) : DEFAULT_DASHBOARD_WIDGETS;
  const settings = req.body?.settings && typeof req.body.settings === "object" ? req.body.settings : {};
  const created = store.db.createDashboardLayout({
    user_id: user.id,
    name,
    is_default: Boolean(req.body?.is_default),
    widgets_json: JSON.stringify(widgets),
    settings_json: JSON.stringify(settings),
  });
  res.status(201).json({ layout: parseDashboardLayoutRow(created) });
});

app.put("/api/dashboard/layouts/:id", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const id = Number(req.params.id);
  const cur = store.db.getDashboardLayout(id);
  if (!cur || cur.user_id !== user.id) {
    res.status(404).json({ detail: "Dashboard-Layout nicht gefunden." });
    return;
  }
  const updated = store.db.updateDashboardLayout(id, {
    ...(req.body?.name !== undefined ? { name: String(req.body.name).trim().slice(0, 80) || cur.name } : {}),
    ...(req.body?.is_default !== undefined ? { is_default: Boolean(req.body.is_default) } : {}),
    ...(Array.isArray(req.body?.widgets) ? { widgets_json: JSON.stringify(req.body.widgets.slice(0, 40)) } : {}),
    ...(req.body?.settings && typeof req.body.settings === "object" ? { settings_json: JSON.stringify(req.body.settings) } : {}),
  });
  res.json({ layout: updated ? parseDashboardLayoutRow(updated) : null });
});

app.post("/api/dashboard/layouts/:id/default", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const id = Number(req.params.id);
  const cur = store.db.getDashboardLayout(id);
  if (!cur || cur.user_id !== user.id) {
    res.status(404).json({ detail: "Dashboard-Layout nicht gefunden." });
    return;
  }
  const updated = store.db.updateDashboardLayout(id, { is_default: true });
  res.json({ layout: updated ? parseDashboardLayoutRow(updated) : null });
});

app.delete("/api/dashboard/layouts/:id", (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const id = Number(req.params.id);
  const cur = store.db.getDashboardLayout(id);
  if (!cur || cur.user_id !== user.id) {
    res.status(404).json({ detail: "Dashboard-Layout nicht gefunden." });
    return;
  }
  store.db.deleteDashboardLayout(id);
  const remaining = store.db.listDashboardLayouts(user.id);
  if (remaining.length > 0 && !remaining.some((r) => r.is_default)) {
    store.db.updateDashboardLayout(remaining[0].id, { is_default: true });
  }
  res.json({ ok: true });
});

app.get("/api/dashboard/summary", async (req: Request, res: Response) => {
  const user = requireAuth(req, res);
  if (!user) return;
  const modules = getActiveModules();
  const visibleGroups = store.groupsForUser(user);
  const visibleGroupIds = new Set(visibleGroups.map((g) => g.id));
  const allBundles = Array.from(store.bundles.values()).filter((b) => store.getLevelForBundle(user, b) >= 1);
  const allDevs = Array.from(store.devices.values()).filter((d) => visibleGroupIds.has(d.group_id) || user.role === "admin");

  const onlineDevs = allDevs.filter((d) => d.online);
  const offlineDevs = allDevs.filter((d) => !d.online);
  const warningDevs = allDevs
    .map((d) => ({ d, w: store.evaluateDeviceWarning(d) }))
    .filter(({ w }) => w.active && !w.acknowledged)
    .map(({ d, w }) => ({ id: d.id, name: d.name, online: d.online, reason: w.info?.message || d.error_message || "Warnung" }));

  // Auto-detect thermostats & temperature/humidity sensors
  const thermostats = allBundles
    .filter((b) => b.type === "thermostat" || (b.state && typeof (b.state as Record<string, unknown>).target_temp === "number"))
    .map((b) => {
      const v = (b.state || {}) as Record<string, unknown>;
      const histRows = store.db.querySensorHistory({ bundle_id: b.id, metric: "temperature", limit: 16 });
      return {
        bundle_id: b.id,
        name: b.name,
        group_name: store.groups.get(b.group_id)?.name || "",
        online: Boolean(store.devices.get(b.device_id)?.online),
        can_control: store.getLevelForBundle(user, b) >= 2,
        current_temp: typeof v.temperature === "number" ? v.temperature : typeof v.current_temp === "number" ? v.current_temp : null,
        target_temp: typeof v.target_temp === "number" ? v.target_temp : null,
        humidity: typeof v.humidity === "number" ? v.humidity : null,
        mode: typeof v.mode === "string" ? v.mode : null,
        modes: ["off", "heat", "cool", "auto"],
        history: histRows.map((h) => ({ ts: h.recorded_at, value: h.value_num })).filter((h) => h.value !== null).reverse(),
      };
    });

  const climateSensors = allBundles
    .filter((b) => b.type === "sensor" && b.state && (typeof (b.state as Record<string, unknown>).temperature === "number" || typeof (b.state as Record<string, unknown>).humidity === "number"))
    .map((b) => {
      const v = (b.state || {}) as Record<string, unknown>;
      const histRows = store.db.querySensorHistory({ bundle_id: b.id, metric: "temperature", limit: 16 });
      return {
        bundle_id: b.id,
        name: b.name,
        group_name: store.groups.get(b.group_id)?.name || "",
        online: Boolean(store.devices.get(b.device_id)?.online),
        temperature: typeof v.temperature === "number" ? v.temperature : null,
        humidity: typeof v.humidity === "number" ? v.humidity : null,
        history: histRows.map((h) => ({ ts: h.recorded_at, value: h.value_num })).filter((h) => h.value !== null).reverse(),
      };
    });

  // Open windows / doors
  const openContacts = allBundles
    .filter((b) => {
      const lowName = b.name.toLowerCase();
      const v = (b.state || {}) as Record<string, unknown>;
      const isContact = (b.type as string) === "contact" || lowName.includes("fenster") || lowName.includes("tür") || lowName.includes("door") || lowName.includes("window") || typeof v.open === "boolean";
      return isContact;
    })
    .map((b) => {
      const v = (b.state || {}) as Record<string, unknown>;
      const isOpen = v.open === true || v.contact === false || v.state === "open";
      return {
        bundle_id: b.id,
        name: b.name,
        group_name: store.groups.get(b.group_id)?.name || "",
        open: isOpen,
        online: Boolean(store.devices.get(b.device_id)?.online),
      };
    });

  const favIds = store.db.listFavorites(user.id).filter((f) => f.item_type === "bundle").map((f) => f.item_id);
  const favorites = favIds
    .map((id) => store.bundles.get(id))
    .filter((b): b is NonNullable<typeof b> => Boolean(b && store.getLevelForBundle(user, b) >= 1))
    .map((b) => ({
      bundle_id: b.id,
      name: b.name,
      type: b.type,
      group_name: store.groups.get(b.group_id)?.name || "",
      online: Boolean(store.devices.get(b.device_id)?.online),
      can_control: store.getLevelForBundle(user, b) >= 2,
      value: b.state || {},
    }));

  const rooms = visibleGroups.map((g) => {
    const rb = allBundles.filter((b) => store.getBundleGroupIds(b).includes(g.id));
    const temps = rb
      .map((b) => (b.state as unknown as Record<string, unknown> | undefined)?.temperature)
      .filter((t): t is number => typeof t === "number");
    const hums = rb
      .map((b) => (b.state as unknown as Record<string, unknown> | undefined)?.humidity)
      .filter((h): h is number => typeof h === "number");
    const onCount = rb.filter((b) => (b.state as unknown as Record<string, unknown> | undefined)?.on === true).length;
    return {
      id: g.id,
      name: g.name,
      total_bundles: rb.length,
      online_bundles: rb.filter((b) => store.devices.get(b.device_id)?.online).length,
      on_count: onCount,
      avg_temp: temps.length ? Math.round((temps.reduce((a, b) => a + b, 0) / temps.length) * 10) / 10 : null,
      avg_humidity: hums.length ? Math.round(hums.reduce((a, b) => a + b, 0) / hums.length) : null,
    };
  });

  const allAutos = automations.listAutomations();
  const runningIds = new Set(automations.getRunningAutomationIds());
  const autoRuns = store.db.listAutomationRuns(15);
  const failedRuns = autoRuns.filter((r) => r.status === "error").slice(0, 5);
  const scenes = automations.listScenes().map((s) => ({
    id: s.id,
    name: s.name,
    icon: s.icon,
    description: s.description,
    action_count: s.actions.length,
  }));

  const bundleCounts = store.db.listAllMcuBundleCounts();
  const microcontrollers = allDevs
    .filter((d) => d.kind === "microcontroller")
    .map((d) => {
      const assignedPins = Object.keys((store.pinStates.get(d.id) || {}) as Record<string, unknown>).length;
      const lastPin = store.db.listPinEvents({ device_id: d.id, limit: 3 });
      return {
        id: d.id,
        name: d.name,
        board_id: d.board_id,
        online: Boolean(d.online),
        fw_version: d.fw_version || "—",
        active_pins: assignedPins,
        bundle_count: bundleCounts[d.id] || 0,
        last_pin_events: lastPin,
      };
    });

  const recentCmds = store.db.queryCommandHistory({ limit: 12 }).rows;
  const recentPins = store.db.listPinEvents({ limit: 10 });
  const recentDevices = recentCmds
    .filter((c) => c.bundle_id)
    .reduce<Array<{ bundle_id: number; name: string; ts: string; summary: string }>>((acc, c) => {
      if (!acc.some((x) => x.bundle_id === c.bundle_id)) {
        acc.push({ bundle_id: c.bundle_id!, name: c.bundle_name || `Bundle #${c.bundle_id}`, ts: c.ts, summary: c.command_summary });
      }
      return acc;
    }, [])
    .slice(0, 6);

  const activity = [
    ...recentCmds.slice(0, 8).map((c) => ({
      ts: c.ts,
      kind: c.ok ? "command" : "error",
      title: c.bundle_name || c.device_name || "Befehl",
      detail: c.command_summary + (c.ok ? "" : ` (${c.error_message || "Fehler"})`),
    })),
    ...autoRuns.slice(0, 6).map((r) => ({
      ts: r.ts,
      kind: r.status === "ok" ? "automation" : "error",
      title: allAutos.find((a) => a.id === r.automation_id)?.name || `Automation #${r.automation_id}`,
      detail: r.summary || r.status,
    })),
    ...recentPins.slice(0, 6).map((p) => ({
      ts: p.ts,
      kind: "pin",
      title: `${store.devices.get(p.device_id)?.name || `MCU #${p.device_id}`} · Pin ${p.pin}`,
      detail: `${p.prev_value ?? "?"} → ${p.new_value} (${p.edge})`,
    })),
  ]
    .sort((a, b) => (a.ts < b.ts ? 1 : -1))
    .slice(0, 14);

  const scheduleAutos = allAutos
    .filter((a) => a.enabled && (a.trigger.type === "schedule" || a.trigger.type === "solar"))
    .map((a) => ({ id: a.id, name: a.name, trigger: a.trigger }));

  const weather = modules.weather_widgets ? await fetchWeatherIfConfigured() : { configured: false, disabled: true };
  const wCfg = readWeatherConfig();
  const localAddrs = getLocalIpv4Addresses();
  const mem = process.memoryUsage();

  res.json({
    timestamp: new Date().toISOString(),
    user: { id: user.id, name: user.name, role: user.role },
    greeting: wCfg.greeting || null,
    status_note: wCfg.status_note || null,
    weather,
    devices: {
      total: allDevs.length,
      online: onlineDevs.length,
      offline: offlineDevs.length,
      offline_list: offlineDevs.slice(0, 6).map((d) => ({ id: d.id, name: d.name, kind: d.kind })),
      warnings: warningDevs,
      nodes: allDevs.slice(0, 16).map((d) => ({ id: d.id, name: d.name, kind: d.kind, online: Boolean(d.online), connection: d.connection_type })),
    },
    rooms,
    thermostats,
    climate_sensors: climateSensors,
    open_contacts: openContacts,
    favorites,
    recent_devices: recentDevices,
    scenes,
    automations: {
      total: allAutos.length,
      enabled: allAutos.filter((a) => a.enabled).length,
      running: allAutos.filter((a) => runningIds.has(a.id)).map((a) => ({ id: a.id, name: a.name })),
      list: allAutos.slice(0, 12).map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, trigger: a.trigger, last_triggered_at: a.last_triggered_at })),
      recent_runs: autoRuns.slice(0, 8),
      failed_runs: failedRuns,
      schedules: scheduleAutos,
    },
    microcontrollers,
    activity,
    system: {
      hostname: os.hostname(),
      uptime_s: Math.floor(process.uptime()),
      mem_rss_mb: Math.round(mem.rss / (1024 * 1024)),
      os_mem_used_pct: os.totalmem() > 0 ? Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100) : 0,
      db_mode: store.db.sqlitePath === ":memory:" ? "in-memory" : "sqlite-wal",
      local_only: true,
      local_urls: localAddrs.map((a) => `http://${a.address}:${PORT}`),
      mqtt_connected: comms.mqtt.connected,
      ws_ui_clients: wssUi.clients.size,
      ws_device_clients: wssDev.clients.size,
    },
    modules,
  });
});

// --- Static Web UI ---
const publicDir = path.resolve(process.cwd(), "public");
const sharedTokensPath = path.resolve(process.cwd(), "shared", "tokens.css");
app.get("/tokens.css", (_req: Request, res: Response) => {
  res.sendFile(sharedTokensPath);
});
app.get(["/boards", "/boards/"], (_req: Request, res: Response) => {
  res.sendFile(path.join(publicDir, "index.html"));
});
app.use(
  "/",
  express.static(publicDir, {
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css|webmanifest)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      }
    },
  }),
);

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status = typeof (err as { status?: number })?.status === "number" ? (err as { status: number }).status : 500;
  if (status >= 500) {
    console.error(`[HTTP] Unbehandelter Fehler bei ${req.method} ${req.path}:`, err);
  }
  if (res.headersSent) return;
  res.status(status).json({
    detail:
      status === 413
        ? "Anfrage-Nutzlast zu groß."
        : status === 400
          ? "Ungültige Anfrage oder fehlerhaftes JSON."
          : "Interner Serverfehler.",
  });
});

// --- HTTP + WebSocket Server ---
const server = http.createServer(app);
const wssUi = new WebSocketServer({ noServer: true });
const wssDev = new WebSocketServer({ noServer: true });

wssUi.on("error", (err) => {
  console.error("[WS-UI] Server-Fehler:", err);
});

wssDev.on("error", (err) => {
  console.error("[WS-Device] Server-Fehler:", err);
});

wssUi.on("connection", (ws: WebSocket, uid: number) => {
  ws.on("error", () => {
    // ignore broken client socket errors
  });
  const client = hub.add(ws, uid);
  hub.snapshot(client);

  ws.on("message", async (data) => {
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
      hub.send(client, { type: "error", message: "Ungültige WebSocket-Nachricht (erwartet: Aktion „set“ mit gültigem JSON)." });
      return;
    }
    const reqId = typeof msg.req_id === "string" || typeof msg.req_id === "number" ? msg.req_id : null;
    const curUser = store.users.get(client.uid);
    const b = store.bundles.get(Number(msg.bundle_id));
    if (!curUser || !b || store.getLevelForBundle(curUser, b) < 2) {
      hub.send(client, { type: "error", bundle_id: Number(msg.bundle_id) || null, req_id: reqId, message: "Keine Berechtigung: Dein Konto darf dieses Gerät nicht steuern." });
      return;
    }
    const idempKey = typeof msg.idempotency_key === "string" ? msg.idempotency_key : undefined;
    try {
      const result = await comms.executeBundleCommand({
        bundle: b,
        value: msg.value,
        userId: curUser.id,
        reqId,
        idempotencyKey: idempKey,
      });
      if (!result.ok) {
        hub.send(client, {
          type: "error",
          bundle_id: b.id,
          req_id: reqId,
          command_id: result.command_id,
          stage: result.stage,
          message: result.message,
          error_details: result.error_details || null,
        });
        return;
      }
      hub.send(client, {
        type: "ack",
        bundle_id: b.id,
        req_id: reqId,
        command_id: result.command_id,
        stage: result.stage,
        assumed: result.assumed,
        feedback_confirmed: result.feedback_confirmed,
        attempts: result.attempts,
        message: result.message,
      });
    } catch (err) {
      hub.send(client, {
        type: "error",
        bundle_id: b.id,
        req_id: reqId,
        stage: "failed",
        message: err instanceof Error ? err.message : "Unerwarteter Fehler bei der Befehlsausführung. Bitte Gerätestatus prüfen.",
        error_details: null,
      });
    }
  });

  ws.on("close", () => {
    hub.remove(client);
  });
});

wssDev.on("connection", (ws: WebSocket, ctxInput: DeviceWsConnectionCtx | number) => {
  ws.on("error", () => {
    // ignore broken device socket errors
  });

  const ctx: DeviceWsConnectionCtx =
    typeof ctxInput === "number"
      ? { deviceId: ctxInput, remoteIp: "", authHintId: null, tokenSupplied: true, tokenReason: "ok" }
      : ctxInput;

  let sessionDeviceId: number | null = ctx.deviceId;
  let dev: Device | undefined = sessionDeviceId !== null ? store.devices.get(sessionDeviceId) : undefined;
  let welcomed = false;
  let pendingId: string | null = null;

  if (sessionDeviceId !== null) {
    const prev = deviceSockets.get(sessionDeviceId);
    if (prev && prev !== ws) {
      try {
        prev.close(4000);
      } catch {
        // ignore
      }
    }
    deviceSockets.set(sessionDeviceId, ws);
  }

  let helloReceivedForPending = false;
  const queueOrUpdatePendingPairing = (meta: {
    chip?: string;
    fw?: string;
    proto?: number;
    mac?: string;
    controller_id?: string;
    name?: string;
  }) => {
    const actualMac = normalizeMac(String(meta.mac || "")) || String(meta.mac || "").trim().slice(0, 32);
    const chip = String(meta.chip || "ESP32").trim().slice(0, 40) || "ESP32";
    const fw = String(meta.fw || "1.0.0").trim().slice(0, 40) || "1.0.0";
    const controllerId = String(meta.controller_id || "").trim().slice(0, 80);
    const customName = String(meta.name || "").trim().slice(0, 60);
    const protoNum = Number(meta.proto) || 2;

    const approvedExisting = findTokenlessApprovedDevice(actualMac);
    if (approvedExisting) {
      activatePendingSession(approvedExisting, undefined, { chip, fw, proto: protoNum, mac: actualMac, controller_id: controllerId });
      return;
    }

    const suggestedDev = findSuggestedDeviceForPairing({
      mac: actualMac,
      controllerId,
      authHintId: ctx.authHintId,
    });
    const mpCtrl = controllerId ? store.macropads.get(controllerId) : undefined;
    const displayName =
      customName ||
      (mpCtrl?.name ? mpCtrl.name : "") ||
      (suggestedDev?.name ? suggestedDev.name : "") ||
      `${chip}${actualMac ? ` (${actualMac})` : ""}`;

    const dedupKey = actualMac
      ? `mac:${actualMac.toLowerCase()}`
      : controllerId
        ? `ctrl:${controllerId}:${ctx.remoteIp}`
        : `ip:${ctx.remoteIp}:${chip}`;

    let existingReq: PendingDevicePairing | undefined = pendingId ? pendingDevicePairings.get(pendingId) : undefined;
    if (!existingReq) {
      for (const p of pendingDevicePairings.values()) {
        if (p.kind !== "device") continue;
        const pKey = p.mac
          ? `mac:${p.mac.toLowerCase()}`
          : p.controller_id
            ? `ctrl:${p.controller_id}:${p.remote_ip}`
            : `ip:${p.remote_ip}:${p.chip}`;
        if (pKey === dedupKey || (!p.mac && !actualMac && p.remote_ip === ctx.remoteIp && p.ws === ws)) {
          existingReq = p;
          break;
        }
      }
    }

    if (!existingReq && pendingDevicePairings.size >= MAX_PENDING_PAIRINGS) {
      let evicted = false;
      for (const [k, p] of pendingDevicePairings.entries()) {
        if (!p.ws || p.ws.readyState !== WebSocket.OPEN) {
          if (p.disconnect_timer) clearTimeout(p.disconnect_timer);
          pendingDevicePairings.delete(k);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        ws.close(4029);
        return;
      }
    }

    const nowIso = new Date().toISOString();
    let pairing: PendingDevicePairing;
    if (existingReq) {
      if (existingReq.disconnect_timer) {
        clearTimeout(existingReq.disconnect_timer);
        existingReq.disconnect_timer = null;
      }
      if (existingReq.ws && existingReq.ws !== ws && existingReq.ws.readyState === WebSocket.OPEN) {
        try {
          existingReq.ws.close(4000);
        } catch {
          // ignore
        }
      }
      existingReq.ws = ws;
      existingReq.remote_ip = ctx.remoteIp;
      existingReq.chip = chip;
      existingReq.mac = actualMac;
      existingReq.fw = fw;
      existingReq.proto = protoNum;
      existingReq.controller_id = controllerId;
      existingReq.name = displayName;
      existingReq.auth_hint_device_id = ctx.authHintId;
      existingReq.token_supplied = ctx.tokenSupplied;
      existingReq.token_reason = ctx.tokenReason;
      existingReq.matched_device_id = suggestedDev ? suggestedDev.id : existingReq.matched_device_id;
      existingReq.matched_device_name = suggestedDev ? suggestedDev.name : existingReq.matched_device_name;
      existingReq.suggested_board_id = suggestBoardIdFromChip(chip);
      existingReq.last_attempt_at = nowIso;
      pairing = existingReq;
    } else {
      const reqId = `pair_${crypto.randomBytes(6).toString("hex")}`;
      pairing = {
        id: reqId,
        kind: "device",
        ws,
        remote_ip: ctx.remoteIp,
        chip,
        mac: actualMac,
        fw,
        proto: protoNum,
        controller_id: controllerId,
        name: displayName,
        auth_hint_device_id: ctx.authHintId,
        token_supplied: ctx.tokenSupplied,
        token_reason: ctx.tokenReason,
        matched_device_id: suggestedDev ? suggestedDev.id : null,
        matched_device_name: suggestedDev ? suggestedDev.name : null,
        suggested_board_id: suggestBoardIdFromChip(chip),
        received_at: nowIso,
        last_attempt_at: nowIso,
        disconnect_timer: null,
      };
      pendingDevicePairings.set(reqId, pairing);
    }

    pairing.activateOnApprove = (approvedDev, issuedToken) => {
      activatePendingSession(approvedDev, issuedToken, {
        chip,
        fw,
        proto: protoNum,
        mac: actualMac,
        controller_id: controllerId,
      });
    };

    helloReceivedForPending = true;
    pendingId = pairing.id;
    clearTimeout(helloTimeout);

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          t: "pending_approval",
          proto: 2,
          request_id: pairing.id,
          message: "Warte auf Bestätigung durch einen Administrator auf der SmartHome-Website.",
        }),
      );
    }

    const notified = broadcastAdminEvent({
      type: "device_pairing_request",
      request: serializePendingPairing(pairing),
    });
    console.info(
      `[Pairing] Geräte-Anfrage ${pairing.id} (name="${pairing.name}", chip=${pairing.chip}, mac=${pairing.mac || "-"}, ip=${pairing.remote_ip}, reason=${pairing.token_reason}) -> Admins per WS: ${notified}`,
    );
  };

  const helloTimeout = setTimeout(() => {
    if (!welcomed && !helloReceivedForPending) {
      if (sessionDeviceId === null && ws.readyState === WebSocket.OPEN) {
        queueOrUpdatePendingPairing({ chip: "WebSocket-Gerät", fw: "1.0.0", proto: 2 });
      } else {
        ws.close(4002);
      }
    }
  }, sessionDeviceId === null ? 1500 : 10000);
  helloTimeout.unref?.();

  const activatePendingSession = (approvedDev: Device, issuedToken?: string, helloMeta?: { chip?: string; fw?: string; proto?: number; mac?: string; controller_id?: string }) => {
    sessionDeviceId = approvedDev.id;
    dev = approvedDev;
    welcomed = true;
    helloReceivedForPending = false;
    pendingId = null;
    clearTimeout(helloTimeout);
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(
          JSON.stringify({
            t: "approved",
            proto: 2,
            device_id: approvedDev.id,
            name: approvedDev.name,
            controller_id: helloMeta?.controller_id || undefined,
            token: issuedToken || undefined,
          }),
        );
      } catch {
        // ignore
      }
    }
    activateConnectedDeviceSession(ws, approvedDev.id, approvedDev, {
      chip: helloMeta?.chip,
      fw: helloMeta?.fw,
      proto: helloMeta?.proto,
      mac: helloMeta?.mac,
    });
  };

  ws.on("pong", () => {
    if (welcomed && sessionDeviceId !== null) comms.recordDeviceHeartbeat(sessionDeviceId);
  });

  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (!welcomed) {
        if (helloReceivedForPending) {
          if (msg?.t === "ping") {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ t: "pong", ts: msg.ts }));
            }
          }
          // Update metadata if a real hello arrives after fallback timeout
          if (msg?.t === "hello") {
            queueOrUpdatePendingPairing({
              chip: msg.chip,
              fw: msg.fw,
              proto: msg.proto,
              mac: msg.mac,
              controller_id: msg.controller_id,
              name: msg.name,
            });
          }
          return;
        }

        const isHello = msg?.t === "hello";
        const protoNum = msg?.proto !== undefined && msg?.proto !== null ? Number(msg.proto) : 2;
        if (isHello && (!Number.isFinite(protoNum) || protoNum < 1)) {
          console.warn(
            `[WS-Device] Hello abgelehnt (device=${sessionDeviceId ?? "pending"}, proto=${String(msg?.proto ?? "")}).`,
          );
          ws.close(4002);
          return;
        }
        if (
          !isHello &&
          sessionDeviceId === null &&
          (msg?.t === "telemetry" ||
            msg?.t === "macropad_event" ||
            msg?.t === "command" ||
            msg?.t === "macropad_command" ||
            msg?.t === "event" ||
            msg?.t === "ping")
        ) {
          queueOrUpdatePendingPairing({
            chip: msg.chip,
            fw: msg.fw,
            proto: protoNum,
            mac: msg.mac,
            controller_id: msg.controller_id,
            name: msg.name,
          });
          if (msg?.t === "ping" && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ t: "pong", ts: msg.ts }));
          }
          return;
        }
        if (!isHello) {
          console.warn(
            `[WS-Device] Hello abgelehnt (device=${sessionDeviceId ?? "pending"}, t=${String(msg?.t || "")}, proto=${String(msg?.proto ?? "")}).`,
          );
          ws.close(4002);
          return;
        }

        // Case 1: Pre-authenticated device via valid Bearer token
        if (sessionDeviceId !== null) {
          if (!dev) {
            ws.close(4002);
            return;
          }
          const expectedMac = (normalizeMac(dev.mac) || dev.mac || "").toLowerCase();
          const actualMac = (normalizeMac(String(msg.mac || "")) || String(msg.mac || "")).toLowerCase();
          if (expectedMac && actualMac && actualMac !== expectedMac) {
            console.warn(
              `[WS-Device] MAC-Abweichung bei Hello (device=${sessionDeviceId}, erwartet=${expectedMac}, erhalten=${actualMac}).`,
            );
            ws.close(4002);
            return;
          }
          welcomed = true;
          clearTimeout(helloTimeout);
          activateConnectedDeviceSession(ws, sessionDeviceId, dev, {
            chip: msg.chip ? String(msg.chip).slice(0, 40) : undefined,
            fw: msg.fw ? String(msg.fw).slice(0, 40) : undefined,
            proto: protoNum,
            mac: actualMac || undefined,
          });
          return;
        }

        // Case 2: Token missing, placeholder, or mismatched -> check prior admin approval or queue pairing prompt
        queueOrUpdatePendingPairing({
          chip: msg.chip,
          fw: msg.fw,
          proto: protoNum,
          mac: msg.mac,
          controller_id: msg.controller_id,
          name: msg.name,
        });
        return;
      }

      if (sessionDeviceId === null) {
        return;
      }

      const activeDeviceId = sessionDeviceId;
      const activeDev = dev || store.devices.get(activeDeviceId);

      if (msg?.t === "ping") {
        comms.recordDeviceHeartbeat(activeDeviceId);
        ws.send(JSON.stringify({ t: "pong", ts: msg.ts }));
      } else if (msg?.t === "pong") {
        comms.recordDeviceHeartbeat(activeDeviceId);
      } else if (msg?.t === "ack") {
        comms.handleDeviceAck(activeDeviceId, msg);
      } else if (msg?.t === "event" && activeDev) {
        comms.recordDeviceHeartbeat(activeDeviceId);
        activeDev.no_status_feedback = false;
        activeDev.warning_fingerprint = null;
        for (const b of store.bundles.values()) {
          if (b.device_id === activeDeviceId && b.pins[0] === msg.pin && (b.type === "sensor" || b.type === "button")) {
            b.state = b.type === "sensor" ? { value: msg.v } : { pressed: Boolean(msg.v) };
            b.assumed = false;
            store.save();
            hub.publish(b.id);
          }
        }
        comms.ingestDeviceTelemetry(activeDev, msg);
        if (msg && typeof msg === "object") ingestPinChangesFromObject(activeDev.id, msg as Record<string, unknown>);
      } else if (msg?.t === "telemetry" && activeDev) {
        comms.recordDeviceHeartbeat(activeDeviceId);
        if (msg.fw) activeDev.fw_version = String(msg.fw);
        comms.ingestDeviceTelemetry(activeDev, msg, msg.bundle_id !== undefined ? Number(msg.bundle_id) : undefined);
        if (msg && typeof msg === "object") ingestPinChangesFromObject(activeDev.id, msg as Record<string, unknown>);
      } else if ((msg?.t === "command" || msg?.t === "macropad_command") && activeDev) {
        comms.recordDeviceHeartbeat(activeDeviceId);
        executeDirectMacropadCommand(activeDev, msg as Record<string, unknown>, "ws", null)
          .then((r) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  t: "command_ack",
                  proto: 2,
                  cmd_id: r.cmd_id,
                  deduplicated: Boolean(r.deduplicated),
                  ok: r.ok,
                  code: r.code,
                  executed_as_user_id: r.executed_as_user_id ?? null,
                  executed_as_user_name: r.executed_as_user_name ?? null,
                  executed: r.executed,
                  message: r.message,
                }),
              );
            }
          })
          .catch((err) => {
            console.error(`[Macropad-WS] Fehler bei Befehl für Gerät #${activeDeviceId}:`, err);
          });
      } else if (msg?.t === "macropad_event" && activeDev) {
        comms.recordDeviceHeartbeat(activeDeviceId);
        const cmdId = msg.cmd_id ? String(msg.cmd_id) : undefined;
        const effectiveRole: DeviceRole =
          activeDev.device_role || (activeDev.device_type === "macropad" ? "macropad" : "microcontroller");
        if (effectiveRole !== "macropad") {
          ws.send(
            JSON.stringify({
              t: "macropad_ack",
              proto: 2,
              cmd_id: cmdId,
              ok: false,
              code: "NOT_A_MACROPAD",
              message: "Gerät ist als normaler Microcontroller konfiguriert und darf keine Macropad-Befehle ausführen.",
            }),
          );
          return;
        }
        if (!store.isMacropadPluginEnabled()) {
          ws.send(
            JSON.stringify({
              t: "macropad_ack",
              proto: 2,
              cmd_id: cmdId,
              ok: false,
              code: "MACROPAD_PLUGIN_DISABLED",
              message: "Macropad-Plugin ist auf dem Server deaktiviert.",
            }),
          );
          return;
        }
        if (!store.isMacropadDataTransferEnabled()) {
          ws.send(
            JSON.stringify({
              t: "macropad_ack",
              proto: 2,
              cmd_id: cmdId,
              ok: false,
              code: "MACROPAD_DATA_TRANSFER_DISABLED",
              message: "Die Macropad-Datenübertragung zum Server ist deaktiviert.",
            }),
          );
          return;
        }
        const userRes = resolveMacropadExecutionUser(activeDev, { allowLegacyUnscoped: true });
        if (!userRes.ok) {
          store.db.appendAudit({
            user_id: null,
            username: activeDev.name,
            action: "macropad.command_denied",
            target_type: "device",
            target_id: String(activeDev.id),
            details: { code: userRes.code, reason: userRes.message, source: "ws_macropad_event" },
            ip: null,
          });
          ws.send(
            JSON.stringify({
              t: "macropad_ack",
              proto: 2,
              cmd_id: cmdId,
              ok: false,
              code: userRes.code,
              message: userRes.message,
            }),
          );
          return;
        }
        executeMacropadEvent({
          controllerId: msg.controller_id ? String(msg.controller_id) : undefined,
          deviceId: activeDeviceId,
          execUser: userRes.user,
          controlId: String(msg.control_id || ""),
          trigger: String(msg.trigger || "click"),
          steps: msg.steps !== undefined ? Number(msg.steps) : 1,
          profileIndex: msg.profile_index !== undefined ? Number(msg.profile_index) : undefined,
          cmdId,
          source: "ws",
        })
          .then((r) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  t: "macropad_ack",
                  proto: 2,
                  cmd_id: cmdId || r.cmd_id,
                  lifecycle_stage: r.lifecycle_stage,
                  deduplicated: Boolean(r.deduplicated),
                  ok: r.ok,
                  code: r.ok ? "OK" : r.code || "EXECUTION_ERROR",
                  controller_id: r.controller_id,
                  executed_as_user_id: userRes.user?.id ?? r.executed_as_user_id ?? null,
                  executed_as_user_name: userRes.user?.name ?? r.executed_as_user_name ?? null,
                  control_id: String(msg.control_id || ""),
                  trigger: String(msg.trigger || "click"),
                  active_profile: r.active_profile,
                  active_layers: r.active_layers,
                  active_encoder_mode: r.active_encoder_mode,
                  active_direct_target_id: r.active_direct_target_id,
                  active_smarthome_bundle_id: r.active_smarthome_bundle_id,
                  executed: r.executed,
                  message: r.message,
                }),
              );
            }
          })
          .catch((err) => {
            console.error(`[Macropad-WS] Fehler bei Event für Gerät #${activeDeviceId}:`, err);
          });
      }
    } catch {
      // ignore invalid device packet
    }
  });

  ws.on("close", () => {
    clearTimeout(helloTimeout);
    if (sessionDeviceId !== null) {
      const closedDeviceId = sessionDeviceId;
      if (deviceSockets.get(closedDeviceId) === ws) {
        deviceSockets.delete(closedDeviceId);
      }
      comms.handleDeviceDisconnect(closedDeviceId, "WebSocket-Verbindung getrennt.");
      const closedDev = dev || store.devices.get(closedDeviceId);
      if (closedDev) {
        closedDev.online = false;
        closedDev.status = "offline";
        closedDev.connectivity_status = "offline";
        closedDev.offline_since = closedDev.offline_since || new Date().toISOString();
        closedDev.last_error_details = {
          cause: "WebSocket-Verbindung getrennt.",
          code: "WS_CLOSED",
          timestamp: new Date().toISOString(),
          protocol: closedDev.connection_type,
          device_id: closedDev.id,
          address: closedDev.address,
        };
        store.save();
        bus.publish("device.offline", { id: closedDeviceId });
        for (const b of store.bundles.values()) {
          if (b.device_id === closedDeviceId) hub.publish(b.id);
        }
      }
    } else if (pendingId) {
      const pairing = pendingDevicePairings.get(pendingId);
      if (pairing && pairing.ws === ws) {
        broadcastAdminEvent({
          type: "device_pairing_request",
          request: serializePendingPairing(pairing),
        });
        pairing.disconnect_timer = setTimeout(() => {
          const cur = pendingDevicePairings.get(pairing.id);
          if (cur && cur.ws === ws && (!cur.ws || cur.ws.readyState !== WebSocket.OPEN)) {
            pendingDevicePairings.delete(pairing.id);
            broadcastAdminEvent({
              type: "device_pairing_resolved",
              request_id: pairing.id,
              outcome: "expired",
            });
          }
        }, PENDING_DISCONNECT_GRACE_MS);
        pairing.disconnect_timer.unref?.();
      }
    }
  });
});

function closeWsUpgradeSocket(socket: import("node:stream").Duplex, statusLine: string) {
  try {
    if (!socket.destroyed) {
      socket.write(`${statusLine}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    }
  } catch {
    // ignore
  }
}

export function handleWsUpgrade(req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) {
  socket.on("error", () => {
    // ignore abrupt client socket disconnect during upgrade
  });

  try {
    let url: URL;
    try {
      const safeHost = typeof req.headers.host === "string" && req.headers.host.trim() ? req.headers.host.trim() : "localhost";
      url = new URL(req.url || "/", `http://${safeHost}`);
    } catch {
      closeWsUpgradeSocket(socket, "HTTP/1.1 400 Bad Request");
      return;
    }

    if (url.pathname === "/ws/ui") {
      if (!isAllowedOrigin(req)) {
        closeWsUpgradeSocket(socket, "HTTP/1.1 403 Forbidden");
        return;
      }
      const cookies = parseCookieHeader(req.headers.cookie);
      const auth = req.headers.authorization || "";
      const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : undefined;
      const token = (cookies.sid && cookies.sid.trim()) || bearer || undefined;
      const found = token ? store.userForSession(token) : null;
      if (!found) {
        closeWsUpgradeSocket(socket, "HTTP/1.1 401 Unauthorized");
        return;
      }
      wssUi.handleUpgrade(req, socket, head, (ws) => {
        wssUi.emit("connection", ws, found.user.id);
      });
      return;
    }

    if (url.pathname === "/ws/device") {
      const rawAuth = String(req.headers.authorization || "").trim();
      const authMatch = rawAuth.match(/^Bearer\s+([^\s]+)$/i);
      const token = authMatch ? authMatch[1] : "";
      const dotIdx = token.indexOf(".");
      const devIdStr = dotIdx > 0 ? token.slice(0, dotIdx) : "";
      const parsedId = devIdStr && /^\d+$/.test(devIdStr) ? Number(devIdStr) : null;
      const secret = dotIdx > 0 ? token.slice(dotIdx + 1) : "";
      const dev = parsedId !== null ? store.devices.get(parsedId) : undefined;
      const hashOk = Boolean(dev && secret && dev.token_hash && safeTimingEqual(dev.token_hash, sha256(secret)));
      const remoteIp = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");

      if (authMatch && dev && secret && !dev.token_revoked && hashOk) {
        const connCtx: DeviceWsConnectionCtx = {
          deviceId: dev.id,
          remoteIp,
          authHintId: dev.id,
          tokenSupplied: true,
          tokenReason: "ok",
        };
        wssDev.handleUpgrade(req, socket, head, (ws) => {
          wssDev.emit("connection", ws, connCtx);
        });
        return;
      }

      const reason = !rawAuth
        ? "missing_auth_header"
        : !authMatch
          ? "invalid_auth_scheme"
          : !devIdStr || !secret
            ? "malformed_token"
            : !dev
              ? "unknown_device"
              : dev.token_revoked
                ? "token_revoked"
                : "token_hash_mismatch";

      const connCtx: DeviceWsConnectionCtx = {
        deviceId: null,
        remoteIp,
        authHintId: parsedId,
        tokenSupplied: Boolean(rawAuth && rawAuth !== "Bearer DEVICE_ID.SECRET_HIER_EINSETZEN"),
        tokenReason: reason,
      };
      wssDev.handleUpgrade(req, socket, head, (ws) => {
        wssDev.emit("connection", ws, connCtx);
      });
      return;
    }

    closeWsUpgradeSocket(socket, "HTTP/1.1 404 Not Found");
  } catch (err) {
    console.error("[WS-Upgrade] Unerwarteter Fehler beim Upgrade:", err);
    closeWsUpgradeSocket(socket, "HTTP/1.1 400 Bad Request");
  }
}

server.on("upgrade", handleWsUpgrade);

let httpsServerInstance: https.Server | null = null;

function shutdownServices() {
  for (const p of pendingDevicePairings.values()) {
    if (p.disconnect_timer) clearTimeout(p.disconnect_timer);
    try {
      p.ws?.close(1001);
    } catch {
      // ignore
    }
  }
  pendingDevicePairings.clear();
  comms.stopHealthMonitor();
  automations.stop();
  comms.mqtt.disconnect();
  try {
    store.db.close();
  } catch {
    // ignore if already closed
  }
}

server.on("close", () => {
  shutdownServices();
});

let fatalShuttingDown = false;
function handleFatalProcessError(kind: string, err: unknown) {
  console.error(`[Process] Kritischer Prozessfehler (${kind}) – leite sauberen Shutdown ein:`, err);
  if (fatalShuttingDown) return;
  fatalShuttingDown = true;
  try {
    store.save();
  } catch {
    // ignore
  }
  try {
    shutdownServices();
  } catch {
    // ignore
  }
  const forceTimer = setTimeout(() => {
    process.exit(1);
  }, 1500);
  forceTimer.unref?.();
  try {
    httpsServerInstance?.close();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(1);
    });
  } catch {
    process.exit(1);
  }
}

process.on("unhandledRejection", (reason) => {
  console.error("[Process] Unbehandelte Promise-Rejection:", reason);
});

process.on("uncaughtException", (err) => {
  handleFatalProcessError("uncaughtException", err);
});

let listenHost = HOST;
server.on("error", (err: NodeJS.ErrnoException) => {
  if (
    (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN" || err.code === "EADDRNOTAVAIL") &&
    listenHost !== "0.0.0.0"
  ) {
    console.warn(
      `WARNUNG: Konnte nicht auf SMARTHOME_HOST='${listenHost}' binden (${err.code}). Weiche auf 0.0.0.0:${PORT} aus.`,
    );
    listenHost = "0.0.0.0";
    server.listen(PORT, listenHost);
    return;
  }
  throw err;
});

server.once("listening", () => {
  console.log(`Smarthome (${INSTANCE_MODE}) running on http://${listenHost}:${PORT}`);
});

if (process.env.SMARTHOME_NO_LISTEN !== "1") {
  server.listen(PORT, listenHost);

  // Optional native HTTPS listener for Web Bluetooth / Web Serial in LAN without external reverse proxy
  const httpsPort = Number(process.env.SMARTHOME_HTTPS_PORT || 0);
  const tlsCertPath = (process.env.SMARTHOME_TLS_CERT || "").trim();
  const tlsKeyPath = (process.env.SMARTHOME_TLS_KEY || "").trim();
  if (httpsPort > 0 && tlsCertPath && tlsKeyPath && fs.existsSync(tlsCertPath) && fs.existsSync(tlsKeyPath)) {
    try {
      const httpsServer = https.createServer(
        {
          cert: fs.readFileSync(tlsCertPath),
          key: fs.readFileSync(tlsKeyPath),
        },
        app,
      );
      httpsServerInstance = httpsServer;
      httpsServer.on("upgrade", handleWsUpgrade);
      httpsServer.listen(httpsPort, listenHost, () => {
        console.log(`Smarthome (${INSTANCE_MODE}) HTTPS running on https://${listenHost}:${httpsPort}`);
      });
    } catch (err) {
      console.warn(`WARNUNG: HTTPS-Server auf Port ${httpsPort} konnte nicht gestartet werden:`, err);
    }
  }
}
