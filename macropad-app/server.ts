import { ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { Request, Response } from "express";
import { ensureBleConnection, scanRealBluetoothAsync, scanRealSerialPorts } from "../server/adapters.js";
import { detectBleProfile, matchPlugin } from "../server/ble.js";
import { effectivePins, loadBoards } from "../server/boards.js";
import { discoverSerialPorts } from "../server/ports.js";
import {
  autoAssignMacropadPins,
  buildMacropadFirmwareFiles,
  computeStatusLedPreview,
  createProfileVersionSnapshot,
  createStandard8KeyEncoderPreset,
  DirectBleLedProtocol,
  exportLogicalProfile,
  importLogicalProfileToController,
  LogicalProfileBundle,
  MacropadController,
  MacropadLedHealthState,
  normalizeMacropadController as baseNormalizeMacropadController,
  restoreProfileVersionSnapshot,
  switchMacropadProfile,
  validateMacropadConfig,
} from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";
import {
  buildArduinoCompileArgs,
  buildArduinoUploadArgs,
  clearMacropadBuildCaches,
  findIncompatibleEsp32DirNames,
  formatStudioFlashError,
  getMacropadBuildId,
  needsEsp32CoreSwitch,
  parseInstalledArduinoLibs,
  parseInstalledEsp32CoreVersion,
  pickCompatibleEsp32CoreVersion,
  prepareStudioFirmwareFiles,
  resolveArduinoBuildCacheDir,
  resolveEsp32Fqbn,
  resolveMacropadFlashTimeouts,
  resolveSafeCompileJobs,
  shouldResetArduinoBuildCache,
  shouldRetryUploadAtLowerBaud,
  stripAnsiCodes,
  writeFirmwareCompanionFiles,
} from "./firmware-helper.js";
import {
  executeAppVolumeControl,
  KNOWN_AUDIO_APP_SUGGESTIONS,
  LaptopBackgroundService,
  listActiveAudioApps,
} from "./laptop-service.js";
import {
  buildWindowsSerialBridgeScript,
  ENCODER_PRESETS,
  resolveEffectiveProfileExecutionMode,
  verifyServiceAuthKey,
} from "./service-policy.js";
import {
  BleScanAdvertisement,
  buildPairedDeviceKey,
  classifyBleRssi,
  markPairedDeviceOutOfRange,
  normalizeBleMac,
  normalizeBleRssi,
  PairedBleDeviceRecord,
  planReconnectActions,
  reconcilePairedDevicesWithScan,
  recordConnectAttemptResult,
  syncPairedDevicesFromControllers,
} from "./ble-reconnect.js";

function normalizeMacropadController(input: Partial<MacropadController> & Record<string, unknown>, id?: string): MacropadController {
  const noSwitchFlags = new Map<string, boolean>();
  const rawControls = Array.isArray(input?.controls) ? input.controls : [];
  rawControls.forEach((rawCtrl, idx) => {
    const c = rawCtrl as { id?: string; kind?: string; encoder_settings?: { has_switch?: boolean } } | null;
    if (c && c.kind === "encoder" && c.encoder_settings && typeof c.encoder_settings.has_switch === "boolean") {
      noSwitchFlags.set(String(c.id || `idx_${idx}`), c.encoder_settings.has_switch);
    }
  });
  const targetMeta = new Map<string, { auto_reconnect?: boolean; web_device_id?: string | null }>();
  const rawTargets = Array.isArray(input?.direct_targets) ? input.direct_targets : [];
  rawTargets.forEach((rawTgt, idx) => {
    const t = rawTgt as { id?: string; auto_reconnect?: boolean; web_device_id?: string | null } | null;
    if (t) {
      const meta: { auto_reconnect?: boolean; web_device_id?: string | null } = {};
      if (typeof t.auto_reconnect === "boolean") meta.auto_reconnect = t.auto_reconnect;
      if (typeof t.web_device_id === "string" && t.web_device_id) meta.web_device_id = t.web_device_id;
      targetMeta.set(String(t.id || `idx_${idx}`), meta);
      targetMeta.set(`idx_${idx}`, meta);
    }
  });
  const norm = baseNormalizeMacropadController(input, id);
  norm.controls.forEach((ctrl, idx) => {
    if (ctrl.kind === "encoder") {
      const flag = noSwitchFlags.get(String(ctrl.id)) ?? noSwitchFlags.get(`idx_${idx}`);
      if (flag === false) {
        ctrl.pin_sw = null;
        (ctrl.encoder_settings as { has_switch?: boolean }).has_switch = false;
      } else if (flag === true) {
        (ctrl.encoder_settings as { has_switch?: boolean }).has_switch = true;
      }
    }
  });
  norm.direct_targets.forEach((tgt, idx) => {
    const meta = targetMeta.get(String(tgt.id)) ?? targetMeta.get(`idx_${idx}`);
    const ext = tgt as unknown as { auto_reconnect?: boolean; web_device_id?: string | null };
    ext.auto_reconnect = meta?.auto_reconnect !== false;
    if (meta?.web_device_id) ext.web_device_id = meta.web_device_id;
  });
  return norm;
}

export interface MacropadAppPaths {
  isPackaged: boolean;
  boardsDir: string;
  publicDir: string;
  dataDir: string;
}

export function resolveMacropadPaths(): MacropadAppPaths {
  const isPackaged = Boolean((process as { pkg?: unknown }).pkg);
  const baseDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();
  const boardsDir = isPackaged
    ? path.join(baseDir, "boards")
    : path.resolve(process.cwd(), "boards");
  const publicDir = isPackaged
    ? path.join(baseDir, "public")
    : path.resolve(process.cwd(), "macropad-app", "public");

  let dataDir: string;
  if (process.env.MACROPAD_DATA_DIR) {
    dataDir = path.resolve(process.env.MACROPAD_DATA_DIR);
  } else if (isPackaged) {
    if (process.platform === "win32") {
      const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
      dataDir = path.join(appData, "MacropadStudio");
    } else if (process.platform === "darwin") {
      dataDir = path.join(os.homedir(), "Library", "Application Support", "MacropadStudio");
    } else {
      const cfgHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
      dataDir = path.join(cfgHome, "MacropadStudio");
    }
  } else {
    dataDir = path.resolve(process.cwd(), "data", "macropad");
  }

  return { isPackaged, boardsDir, publicDir, dataDir };
}

const APP_PATHS = resolveMacropadPaths();
const isMemoryOnly = () => process.env.MACROPAD_MEMORY_ONLY === "1";
const DB_PATH = path.join(APP_PATHS.dataDir, "projects.json");
const STATE_PATH = path.join(APP_PATHS.dataDir, "studio-state.json");
const BLE_PAIRED_PATH = path.join(APP_PATHS.dataDir, "ble-paired.json");

export interface StudioAppState {
  onboarding_completed: boolean;
  onboarding_completed_at: string | null;
  last_connection_mode: string | null;
  last_wifi_ssid?: string | null;
  server_transfer_enabled?: boolean;
  default_execution_mode?: "mcu_local" | "raw_events";
  service_auth_key?: string | null;
}

const boards = loadBoards(APP_PATHS.boardsDir);
const projects = new Map<string, MacropadController>();
let pairedBleDevices: PairedBleDeviceRecord[] = [];
let studioState: StudioAppState = {
  onboarding_completed: false,
  onboarding_completed_at: null,
  last_connection_mode: null,
  last_wifi_ssid: null,
  server_transfer_enabled: true,
  default_execution_mode: "mcu_local",
  service_auth_key: null,
};

function ensureServiceAuthKey(): string {
  const existing = String(studioState.service_auth_key || "").trim();
  if (existing.length >= 16) return existing;
  const generated = crypto.randomBytes(32).toString("hex");
  studioState.service_auth_key = generated;
  saveStudioState();
  return generated;
}

function getServiceAuthKeyFingerprint(): string {
  const key = String(studioState.service_auth_key || "").trim();
  if (!key) return "";
  return crypto.createHash("sha256").update(key, "utf8").digest("hex").slice(0, 8);
}

function loadStudioState() {
  if (isMemoryOnly() || !fs.existsSync(STATE_PATH)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) as Partial<StudioAppState>;
    studioState = {
      onboarding_completed: Boolean(raw.onboarding_completed),
      onboarding_completed_at: typeof raw.onboarding_completed_at === "string" ? raw.onboarding_completed_at : null,
      last_connection_mode: typeof raw.last_connection_mode === "string" ? raw.last_connection_mode : null,
      last_wifi_ssid: typeof raw.last_wifi_ssid === "string" ? raw.last_wifi_ssid : null,
      server_transfer_enabled: raw.server_transfer_enabled !== false,
      default_execution_mode: raw.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
      service_auth_key: typeof raw.service_auth_key === "string" && raw.service_auth_key.trim().length >= 16
        ? raw.service_auth_key.trim()
        : null,
    };
  } catch {
    // ignore corrupt state file
  }
}

function saveStudioState() {
  if (isMemoryOnly()) return;
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(studioState, null, 2), "utf8");
  fs.renameSync(tmp, STATE_PATH);
}

export function getPreferredLanIpv4(): string | null {
  try {
    const nets = os.networkInterfaces();
    const candidates: Array<{ address: string; score: number }> = [];
    for (const [ifName, list] of Object.entries(nets)) {
      if (!list) continue;
      const lowerIf = ifName.toLowerCase();
      for (const info of list) {
        if (info.family !== "IPv4" || info.internal) continue;
        const addr = info.address;
        if (!addr || addr.startsWith("127.") || addr.startsWith("169.254.")) continue;
        let score = 10;
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr)) score += 30;
        if (/(wi-fi|wifi|wlan|ethernet|lan|en0|eth0)/i.test(lowerIf)) score += 20;
        if (/(vethernet|vmware|virtualbox|docker|wsl|tailscale|zerotier|loopback)/i.test(lowerIf)) score -= 25;
        candidates.push({ address: addr, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.address || null;
  } catch {
    return null;
  }
}

export function resolveEsp32ServerHost(requestedHost: string | undefined, smarthomeUrl: string | undefined): string {
  const reqTrim = String(requestedHost || "").trim();
  if (reqTrim && reqTrim !== "127.0.0.1" && reqTrim.toLowerCase() !== "localhost") {
    return reqTrim;
  }
  if (smarthomeUrl) {
    try {
      const parsed = new URL(smarthomeUrl);
      if (parsed.hostname && parsed.hostname !== "127.0.0.1" && parsed.hostname.toLowerCase() !== "localhost") {
        return parsed.hostname;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return getPreferredLanIpv4() || "192.168.178.10";
}

loadStudioState();

function parseHostHeader(raw: string): { hostname: string; port: string } | null {
  const trimmed = String(raw || "").trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const u = new URL(`http://${trimmed}`);
    return { hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port };
  } catch {
    return null;
  }
}

export function createMacropadSecurityMiddleware(configuredHost?: string) {
  const allowedHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  const envHost = String(configuredHost ?? process.env.MACROPAD_HOST ?? "").trim().toLowerCase();
  if (envHost && envHost !== "0.0.0.0" && envHost !== "::") {
    const parsedEnv = parseHostHeader(envHost);
    if (parsedEnv?.hostname) allowedHosts.add(parsedEnv.hostname);
  }

  return (req: Request, res: Response, next: express.NextFunction) => {
    const hostHeader = String(req.headers.host || "").trim();
    const parsedHost = hostHeader ? parseHostHeader(hostHeader) : null;
    if (hostHeader && (!parsedHost || !allowedHosts.has(parsedHost.hostname))) {
      res.status(403).json({
        detail: `Ungültiger Host-Header ('${hostHeader}'). Zugriff auf die lokale Macropad-API blockiert.`,
      });
      return;
    }

    const method = String(req.method || "GET").toUpperCase();
    if (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") {
      const originHeader = String(req.headers.origin || "").trim();
      if (originHeader) {
        let parsedOrigin: URL | null = null;
        try {
          parsedOrigin = new URL(originHeader);
        } catch {
          parsedOrigin = null;
        }
        const originHost = parsedOrigin ? parsedOrigin.hostname.replace(/^\[|\]$/g, "").toLowerCase() : "";
        const originPort = parsedOrigin ? parsedOrigin.port || (parsedOrigin.protocol === "https:" ? "443" : "80") : "";
        const reqPort = parsedHost ? parsedHost.port || "80" : "";
        const samePort = !parsedHost || originPort === reqPort;
        if (!parsedOrigin || !allowedHosts.has(originHost) || !samePort) {
          res.status(403).json({
            detail: `Fremder Origin ('${originHeader}') blockiert (CSRF-Schutz).`,
          });
          return;
        }
      }
    }
    next();
  };
}

function createStarterProject(): MacropadController {
  const boardId = boards["esp32-devkit-30"] ? "esp32-devkit-30" : Object.keys(boards)[0] || "esp32-devkit-30";
  const preset = createStandard8KeyEncoderPreset(boardId);
  return normalizeMacropadController(
    {
      ...preset,
      id: "mp_studio_1",
      name: "Standard-Macropad 8 Tasten + Drehgeber",
    },
    "mp_studio_1",
  );
}

function loadProjects() {
  if (isMemoryOnly() || !fs.existsSync(DB_PATH)) {
    const starter = createStarterProject();
    projects.set(starter.id, starter);
    saveProjects();
    return;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(DB_PATH, "utf8")) as MacropadController[];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const norm = normalizeMacropadController(item as unknown as Partial<MacropadController> & Record<string, unknown>);
        projects.set(norm.id, norm);
      }
    }
  } catch {
    // ignore corrupt local file
  }
  if (projects.size === 0) {
    const starter = createStarterProject();
    projects.set(starter.id, starter);
    saveProjects();
  }
}

function loadPairedBleDevices() {
  if (isMemoryOnly() || !fs.existsSync(BLE_PAIRED_PATH)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(BLE_PAIRED_PATH, "utf8")) as PairedBleDeviceRecord[];
    if (Array.isArray(raw)) {
      pairedBleDevices = raw;
    }
  } catch {
    // ignore corrupt paired BLE file
  }
}

function savePairedBleDevices() {
  if (isMemoryOnly()) return;
  fs.mkdirSync(path.dirname(BLE_PAIRED_PATH), { recursive: true });
  const tmp = `${BLE_PAIRED_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pairedBleDevices, null, 2), "utf8");
  fs.renameSync(tmp, BLE_PAIRED_PATH);
}

function syncPairedBleRegistry() {
  pairedBleDevices = syncPairedDevicesFromControllers(
    pairedBleDevices,
    Array.from(projects.values()) as unknown as Array<{ id: string; direct_targets?: Array<Record<string, unknown>> }>,
  );
  savePairedBleDevices();
}

function saveProjects() {
  if (isMemoryOnly()) return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(Array.from(projects.values()), null, 2), "utf8");
  fs.renameSync(tmp, DB_PATH);
}

loadPairedBleDevices();
loadProjects();
syncPairedBleRegistry();

export interface CreateMacropadAppOptions {
  desktop?: boolean;
  onShutdown?: () => void;
  onCleanupReady?: (cleanup: () => Promise<void>) => void;
  onServiceControllerReady?: (ctrl: {
    start: () => unknown;
    stop: () => unknown;
    isRunning: () => boolean;
  }) => void;
}

export const SAFE_SYSTEM_PRESETS = [
  { id: "calculator", label: "Taschenrechner öffnen" },
  { id: "notepad", label: "Editor / Notizen öffnen" },
  { id: "data_folder", label: "Macropad-Datenordner öffnen" },
  { id: "browser_smarthome", label: "SmartHome Web-Oberfläche öffnen" },
] as const;

export type SafeSystemPresetId = (typeof SAFE_SYSTEM_PRESETS)[number]["id"];

export function isAllowedSystemPreset(preset: string): preset is SafeSystemPresetId {
  return SAFE_SYSTEM_PRESETS.some((p) => p.id === preset);
}

async function launchSafeDesktopPreset(
  preset: string,
  args: string[] | undefined,
  isDesktop: boolean,
  dataDir: string,
): Promise<{ ok: boolean; message: string }> {
  if (!isDesktop) {
    return { ok: false, message: "System-Programmstart ist aus Sicherheitsgründen nur in der lokalen Desktop-App erlaubt." };
  }
  if (!isAllowedSystemPreset(preset)) {
    return { ok: false, message: `Programm-Preset „${preset}“ steht nicht auf der Sicherheits-Allowlist.` };
  }

  let cmd = "";
  let cmdArgs: string[] = [];
  const plat = process.platform;

  if (preset === "calculator") {
    if (plat === "win32") {
      cmd = "calc.exe";
    } else if (plat === "darwin") {
      cmd = "open";
      cmdArgs = ["-a", "Calculator"];
    } else {
      cmd = "gnome-calculator";
    }
  } else if (preset === "notepad") {
    if (plat === "win32") {
      cmd = "notepad.exe";
    } else if (plat === "darwin") {
      cmd = "open";
      cmdArgs = ["-a", "TextEdit"];
    } else {
      cmd = "gedit";
    }
  } else if (preset === "data_folder") {
    fs.mkdirSync(dataDir, { recursive: true });
    if (plat === "win32") {
      cmd = "explorer.exe";
      cmdArgs = [dataDir];
    } else if (plat === "darwin") {
      cmd = "open";
      cmdArgs = [dataDir];
    } else {
      cmd = "xdg-open";
      cmdArgs = [dataDir];
    }
  } else if (preset === "browser_smarthome") {
    let targetUrl = "http://127.0.0.1:3000";
    if (args?.[0]) {
      try {
        const parsed = new URL(args[0]);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          targetUrl = parsed.toString();
        }
      } catch {
        return { ok: false, message: "Ungültige Ziel-URL für Browser-Preset." };
      }
    }
    if (plat === "win32") {
      cmd = "explorer.exe";
      cmdArgs = [targetUrl];
    } else if (plat === "darwin") {
      cmd = "open";
      cmdArgs = [targetUrl];
    } else {
      cmd = "xdg-open";
      cmdArgs = [targetUrl];
    }
  }

  return new Promise((resolve) => {
    try {
      const child = execFile(cmd, cmdArgs, { windowsHide: false }, (err: Error | null) => {
        if (err) {
          resolve({ ok: false, message: `Start fehlgeschlagen (${cmd}): ${err.message}` });
        }
      });
      child.unref();
      setTimeout(() => {
        resolve({ ok: true, message: `Systemaktion „${preset}“ gestartet (${cmd}).` });
      }, 60);
    } catch (err) {
      resolve({ ok: false, message: err instanceof Error ? err.message : "Programmstart fehlgeschlagen." });
    }
  });
}

export function createMacropadApp(options: CreateMacropadAppOptions = {}) {
  const isDesktop = Boolean(options.desktop ?? (APP_PATHS.isPackaged || process.env.MACROPAD_DESKTOP === "1"));
  if (isMemoryOnly()) {
    projects.clear();
    const starter = createStarterProject();
    projects.set(starter.id, starter);
    pairedBleDevices = [];
    syncPairedBleRegistry();
  }
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", createMacropadSecurityMiddleware());

  const runtime = new MacroRuntimeCoordinator(
    {
      launchProgram: ({ preset, args }) => launchSafeDesktopPreset(preset, args, isDesktop, APP_PATHS.dataDir),
      executeAppVolume: ({ appName, delta, percent, mute }) =>
        executeAppVolumeControl(
          { appName, delta, percent, mute },
          { allowSystemExec: isDesktop },
        ),
      executeSmartHomeBundle: async ({ controller, bundleId, value }) => {
        if (studioState.server_transfer_enabled === false || controller.plugin_connected === false) {
          return { ok: false, message: "Datenübertragung zum Server ist deaktiviert." };
        }
        if (!controller.smarthome_url) {
          return { ok: true, message: `Lokal simuliert für SmartHome-Bündel #${bundleId}` };
        }
        try {
          const pluginKey = String(
            (controller as unknown as Record<string, unknown>).smarthome_plugin_key || "",
          ).trim();
          const bundleHeaders: Record<string, string> = { "Content-Type": "application/json" };
          if (pluginKey) bundleHeaders["X-Macropad-Plugin-Key"] = pluginKey;
          const resp = await fetch(
            `${controller.smarthome_url.replace(/\/+$/, "")}/api/plugins/macropad/controllers/${encodeURIComponent(controller.id)}/trigger`,
            {
              method: "POST",
              headers: bundleHeaders,
              body: JSON.stringify({ control_id: "__direct__", trigger: "set_bundle", bundle_id: bundleId, value }),
            },
          );
          const json = (await resp.json().catch(() => ({}))) as { message?: string; ok?: boolean };
          return { ok: resp.ok && json.ok !== false, message: json.message || `HTTP ${resp.status}` };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : "SmartHome nicht erreichbar." };
        }
      },
      executeScene: async ({ controller, sceneId, signal }) => {
        if (studioState.server_transfer_enabled === false || controller.plugin_connected === false) {
          return { ok: false, message: "Datenübertragung zum Server ist deaktiviert." };
        }
        if (!controller.smarthome_url) {
          return { ok: true, message: `Lokal simuliert für SmartHome-Szene #${sceneId}` };
        }
        try {
          const pluginKey = String(
            (controller as unknown as Record<string, unknown>).smarthome_plugin_key || "",
          ).trim();
          const sceneHeaders: Record<string, string> = { "Content-Type": "application/json" };
          if (pluginKey) sceneHeaders["X-Macropad-Plugin-Key"] = pluginKey;
          const resp = await fetch(
            `${controller.smarthome_url.replace(/\/+$/, "")}/api/plugins/macropad/controllers/${encodeURIComponent(controller.id)}/trigger`,
            {
              method: "POST",
              headers: sceneHeaders,
              body: JSON.stringify({ control_id: "__direct__", trigger: "scene_activate", scene_id: sceneId }),
              signal,
            },
          );
          const json = (await resp.json().catch(() => ({}))) as { message?: string; ok?: boolean };
          return { ok: resp.ok && json.ok !== false, message: json.message || `HTTP ${resp.status}` };
        } catch (err) {
          if (signal?.aborted) {
            return { ok: false, message: `Szene #${sceneId} abgebrochen.` };
          }
          return { ok: false, message: err instanceof Error ? err.message : "SmartHome nicht erreichbar." };
        }
      },
    },
    (ctrl) => {
      projects.set(ctrl.id, ctrl);
      saveProjects();
    },
  );
  runtime.syncControllers(Array.from(projects.values()));

  const laptopService = new LaptopBackgroundService(async (evt) => {
    const targetCtrlId =
      (evt.controller_id && projects.has(evt.controller_id) ? evt.controller_id : "") ||
      Array.from(projects.keys())[0] ||
      "";
    if (!targetCtrlId) {
      return { ok: false, summary: "Kein Macropad-Projekt geladen." };
    }
    const ctrl = projects.get(targetCtrlId);
    if (ctrl) {
      runtime.syncControllers([ctrl]);
      if (evt.profile_index !== null && evt.profile_index !== undefined && evt.profile_index >= 0 && evt.profile_index < (ctrl.profiles?.length || 1)) {
        ctrl.active_profile = evt.profile_index;
      }
      const effMode = resolveEffectiveProfileExecutionMode(ctrl, ctrl.active_profile ?? 0);
      if (effMode === "mcu_local" && evt.mode === "raw") {
        // Still allow explicit raw events routed via /api/service/event while exposing mode context
      }
    }
    const res = await runtime.dispatchControlTrigger({
      controllerId: targetCtrlId,
      controlId: evt.control_id,
      trigger: evt.trigger,
      steps: evt.steps,
      dryRun: false,
    });
    const outSummary = res.message || `${evt.control_id} · ${evt.trigger}`;
    broadcastServiceEvent({
      type: "raw_event",
      controller_id: targetCtrlId,
      control_id: evt.control_id,
      trigger: evt.trigger,
      click_count: evt.click_count,
      duration_ms: evt.duration_ms,
      steps: evt.steps,
      mode: evt.mode,
      ok: res.ok,
      summary: outSummary,
      events_processed: laptopService.getStatus().events_processed + 1,
    });
    return {
      ok: res.ok,
      summary: outSummary,
    };
  }, true);

  let serviceRevision = 1;
  const serviceSseSenders = new Set<(payload: unknown) => void>();
  const serviceSseResponses = new Set<Response>();
  function broadcastServiceEvent(payload: Record<string, unknown>) {
    serviceRevision += 1;
    const msg = { ...payload, revision: serviceRevision, at: new Date().toISOString() };
    for (const send of serviceSseSenders) {
      try {
        send(msg);
      } catch {
        // ignore broken client
      }
    }
  }

  const isServerTransferAllowed = () => studioState.server_transfer_enabled !== false;

  if (typeof options.onServiceControllerReady === "function") {
    options.onServiceControllerReady({
      start: () => {
        const st = laptopService.start();
        broadcastServiceEvent({ type: "service_status", running: st.running });
        return st;
      },
      stop: () => {
        const st = laptopService.stop();
        void stopSerialBridge();
        broadcastServiceEvent({ type: "service_status", running: st.running });
        return st;
      },
      isRunning: () => laptopService.getStatus().running,
    });
  }

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      app: "macropad-studio",
      build_id: getMacropadBuildId(),
      projects: projects.size,
      desktop: isDesktop,
      packaged: APP_PATHS.isPackaged,
      data_dir: APP_PATHS.dataDir,
    });
  });

  let bleReconnectBgTimer: NodeJS.Timeout | null = null;
  let runtimeTickBgTimer: NodeJS.Timeout | null = null;
  const lastSimDryRunByController = new Map<string, boolean>();
  const usesExplicitClockByController = new Map<string, boolean>();
  const recentTickResolvedByController = new Map<string, { detected: unknown[]; results: unknown[] }>();
  const savedBaselineProfileByController = new Map<string, number>();
  const stopBgTimers = () => {
    if (bleReconnectBgTimer) {
      clearInterval(bleReconnectBgTimer);
      bleReconnectBgTimer = null;
    }
    if (runtimeTickBgTimer) {
      clearInterval(runtimeTickBgTimer);
      runtimeTickBgTimer = null;
    }
  };

  const activeFlashCancels = new Map<string, () => void>();
  let cleanupExecuted = false;
  const cleanupAllResources = async () => {
    if (cleanupExecuted) return;
    cleanupExecuted = true;
    stopBgTimers();
    for (const cancelFn of activeFlashCancels.values()) {
      try {
        cancelFn();
      } catch {
        // ignore cancel failures
      }
    }
    laptopService.stop();
    await stopSerialBridge().catch(() => undefined);
    for (const res of serviceSseResponses) {
      try {
        res.end();
      } catch {
        // ignore closed SSE
      }
    }
    serviceSseResponses.clear();
    serviceSseSenders.clear();
  };
  if (typeof options.onCleanupReady === "function") {
    options.onCleanupReady(cleanupAllResources);
  }

  if (isDesktop) {
    app.post("/api/app/shutdown", (_req: Request, res: Response) => {
      res.json({ ok: true });
      void cleanupAllResources().finally(() => {
        if (options.onShutdown) {
          options.onShutdown();
        } else {
          setTimeout(() => process.exit(0), 150).unref();
        }
      });
    });
  }

  function detectBleAdapterAvailable(): { available: boolean; reason: string | null } {
    if (process.platform === "linux") {
      try {
        if (fs.existsSync("/sys/class/bluetooth")) {
          const entries = fs.readdirSync("/sys/class/bluetooth").filter((e) => e.startsWith("hci"));
          if (entries.length > 0) return { available: true, reason: null };
        }
      } catch {
        // ignore sysfs read failure
      }
      return { available: false, reason: "Kein aktiver Linux-Bluetooth-Adapter (hci*) gefunden." };
    }
    return { available: true, reason: null };
  }

  function getStudioCapabilities() {
    const serial = scanRealSerialPorts();
    const bleAdapter = detectBleAdapterAvailable();
    const toolchain = detectFlashToolchain();
    return {
      auto_discovery: { supported: true, serial_available: serial.available, ble_available: bleAdapter.available },
      usb_serial: {
        supported: true,
        available: serial.available,
        ports_count: serial.items.length,
        ports: serial.items,
        reason: serial.reason || null,
        toolchain,
        bridge_supported: process.platform === "win32",
        bridge_running: serialBridgeState.running,
        bridge_port: serialBridgeState.port,
      },
      ble_scan: {
        supported: bleAdapter.available,
        available: bleAdapter.available,
        native_windows: process.platform === "win32",
        reason: bleAdapter.reason,
      },
      smarthome: {
        supported: true,
        default_url: "http://127.0.0.1:3000",
        lan_ipv4: getPreferredLanIpv4(),
      },
      wifi: {
        last_ssid: studioState.last_wifi_ssid || "",
      },
      manual: { supported: true },
      virtual: { supported: true },
      import_export: { supported: true },
      boards_count: Object.keys(boards).length,
      desktop: isDesktop,
    };
  }

  app.get("/api/capabilities", (_req: Request, res: Response) => {
    res.json(getStudioCapabilities());
  });

  app.get("/api/onboarding", (_req: Request, res: Response) => {
    res.json({
      first_run: !studioState.onboarding_completed,
      completed: studioState.onboarding_completed,
      completed_at: studioState.onboarding_completed_at,
      last_connection_mode: studioState.last_connection_mode,
      projects_count: projects.size,
      capabilities: getStudioCapabilities(),
    });
  });

  app.post("/api/onboarding/complete", (req: Request, res: Response) => {
    const completed = req.body?.completed !== false;
    const mode = req.body?.connection_mode ? String(req.body.connection_mode).trim().slice(0, 40) : studioState.last_connection_mode;
    studioState = {
      ...studioState,
      onboarding_completed: completed,
      onboarding_completed_at: completed ? new Date().toISOString() : null,
      last_connection_mode: mode || null,
    };
    saveStudioState();
    res.json({
      ok: true,
      first_run: !studioState.onboarding_completed,
      onboarding_completed: studioState.onboarding_completed,
      onboarding_completed_at: studioState.onboarding_completed_at,
      last_connection_mode: studioState.last_connection_mode,
      server_transfer_enabled: isServerTransferAllowed(),
      default_execution_mode: studioState.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
    });
  });

  app.post("/api/onboarding/reset", (_req: Request, res: Response) => {
    studioState = {
      ...studioState,
      onboarding_completed: false,
      onboarding_completed_at: null,
      last_connection_mode: null,
    };
    saveStudioState();
    res.json({
      ok: true,
      first_run: true,
      onboarding_completed: studioState.onboarding_completed,
      onboarding_completed_at: studioState.onboarding_completed_at,
      last_connection_mode: studioState.last_connection_mode,
      server_transfer_enabled: isServerTransferAllowed(),
      default_execution_mode: studioState.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
    });
  });

  app.get("/api/boards", (_req: Request, res: Response) => {
    const list = Object.values(boards).map((b) => {
      const chip = String(b.chip || "").toLowerCase();
      const protos = new Set((b.supported_protocols || []).map((p) => String(p).toLowerCase()));
      return {
        id: b.id,
        name: b.name,
        chip: b.chip,
        manufacturer: b.manufacturer || "Generisch",
        architecture: b.architecture || b.chip,
        supported_protocols: b.supported_protocols || [],
        capabilities_summary: {
          supports_usb_hid: chip === "esp32s2" || chip === "esp32s3" || protos.has("usb-hid"),
          supports_ble: chip.startsWith("esp32") || protos.has("ble"),
          supports_wifi: chip.startsWith("esp") || chip === "rp2040w" || chip === "rp2350w" || protos.has("wifi"),
        },
        verified: b.verified,
        variants: b.variants,
        pins_by_variant: Object.fromEntries(
          b.variants.map((v) => [
            v.id,
            Object.values(effectivePins(b, v.id)).sort((a, c) => (a.gpio ?? 0) - (c.gpio ?? 0)),
          ]),
        ),
      };
    });
    res.json(list);
  });

  app.get("/api/macropads", (_req: Request, res: Response) => {
    res.json(Array.from(projects.values()));
  });

  app.post("/api/macropads", (req: Request, res: Response) => {
    const id = String(req.body?.id || `mp_${Date.now()}`).trim();
    const ctrl = normalizeMacropadController({ ...req.body, id, updated_at: new Date().toISOString() }, id);
    projects.set(ctrl.id, ctrl);
    runtime.registerController(ctrl);
    saveProjects();
    syncPairedBleRegistry();
    res.status(201).json(ctrl);
  });

  app.post("/api/macropads/replace", (req: Request, res: Response) => {
    const id = String(req.body?.id || "mp_studio_1").trim();
    const ctrl = normalizeMacropadController({ ...req.body, id, updated_at: new Date().toISOString() }, id);
    projects.clear();
    projects.set(ctrl.id, ctrl);
    runtime.syncControllers([ctrl]);
    saveProjects();
    syncPairedBleRegistry();
    res.status(200).json(ctrl);
  });

  app.post("/api/macropads/import", (req: Request, res: Response) => {
    const rawInput = (req.body?.controller && typeof req.body.controller === "object"
      ? req.body.controller
      : req.body) as Record<string, unknown> | undefined;
    if (!rawInput || typeof rawInput !== "object" || (!Array.isArray(rawInput.controls) && !rawInput.name && !rawInput.board_id)) {
      res.status(400).json({ detail: "Ungültige Macropad-Konfigurationsdatei (JSON mit controls/board_id erwartet)." });
      return;
    }
    const replaceExisting = req.body?.replace_existing === true;
    const requestedId = String(rawInput.id || `mp_${Date.now().toString(36)}`).trim() || `mp_${Date.now().toString(36)}`;
    const id = !replaceExisting && projects.has(requestedId) ? `${requestedId}_${Date.now().toString(36).slice(-4)}` : requestedId;
    const norm = normalizeMacropadController(
      {
        ...rawInput,
        id,
        smarthome_device_id: null,
        device_token: null,
        plugin_connected: false,
        updated_at: new Date().toISOString(),
      },
      id,
    );
    const board = boards[norm.board_id] || boards["esp32-devkit-30"];
    const validation = board
      ? validateMacropadConfig(board, norm.variant, norm)
      : { valid: true, errors: [], warnings: [], usedPins: [], pinIssues: {} };
    if (replaceExisting) {
      projects.clear();
      projects.set(norm.id, norm);
      runtime.syncControllers([norm]);
    } else {
      projects.set(norm.id, norm);
      runtime.registerController(norm);
    }
    saveProjects();
    syncPairedBleRegistry();
    studioState = {
      ...studioState,
      onboarding_completed: true,
      onboarding_completed_at: new Date().toISOString(),
      last_connection_mode: "import",
    };
    saveStudioState();
    res.status(201).json({ ok: true, controller: norm, validation });
  });

  app.get("/api/macropads/:id/export", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const sanitized = {
      ...structuredClone(existing),
      device_token: null,
      smarthome_plugin_key: "",
      export_version: 1,
      exported_at: new Date().toISOString(),
    };
    res.json(sanitized);
  });

  app.put("/api/macropads/:id", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const incomingToken = req.body?.device_token;
    const preserveToken =
      req.body?.plugin_connected !== false &&
      (incomingToken === null || incomingToken === undefined || incomingToken === "") &&
      isValidDeviceToken(existing.device_token);
    const incomingSmId = req.body?.smarthome_device_id;
    const preserveSmId =
      req.body?.plugin_connected !== false &&
      (incomingSmId === null || incomingSmId === undefined) &&
      typeof existing.smarthome_device_id === "number";
    const updated = normalizeMacropadController({
      ...existing,
      ...req.body,
      ...(preserveToken ? { device_token: existing.device_token } : {}),
      ...(preserveSmId ? { smarthome_device_id: existing.smarthome_device_id } : {}),
      id,
      updated_at: new Date().toISOString(),
    });
    projects.set(id, updated);
    savedBaselineProfileByController.set(id, updated.active_profile);
    runtime.registerController(updated);
    saveProjects();
    syncPairedBleRegistry();
    broadcastServiceEvent({
      type: "config_updated",
      controller_id: id,
      updated_at: updated.updated_at,
    });
    res.json(updated);
  });

  app.post("/api/macropads/:id/active-profile", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const ctrl = runtime.getController(id) || projects.get(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const targetIdx =
      req.body?.profile_index !== null && req.body?.profile_index !== undefined && Number.isFinite(Number(req.body.profile_index))
        ? Number(req.body.profile_index)
        : undefined;
    const stepDelta =
      req.body?.step !== null && req.body?.step !== undefined && Number.isFinite(Number(req.body.step))
        ? Number(req.body.step)
        : undefined;
    const nextIdx = switchMacropadProfile(ctrl, targetIdx, stepDelta);
    ctrl.updated_at = new Date().toISOString();
    savedBaselineProfileByController.set(id, nextIdx);
    const proj = projects.get(id);
    if (proj && proj !== ctrl) {
      switchMacropadProfile(proj, nextIdx);
      proj.updated_at = ctrl.updated_at;
    }
    runtime.registerController(ctrl);
    saveProjects();
    const h = runtime.getHealth(id);
    res.json({
      ok: true,
      active_profile: ctrl.active_profile,
      active_layer: ctrl.active_layer,
      profile: ctrl.profiles?.[nextIdx] || null,
      led_frame: runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, Date.now()),
    });
  });

  app.delete("/api/macropads/:id", (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!projects.has(id)) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    projects.delete(id);
    runtime.unregisterController(id);
    saveProjects();
    syncPairedBleRegistry();
    res.json({ ok: true });
  });

  app.post("/api/macropads/:id/clone", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const newId = String(req.body?.new_id || `mp_${Date.now().toString(36)}`).trim();
    const cloned = normalizeMacropadController(
      {
        ...structuredClone(existing),
        id: newId,
        name: String(req.body?.name || `${existing.name} (Kopie)`).slice(0, 60),
        smarthome_device_id: null,
        device_token: null,
        plugin_connected: false,
        updated_at: new Date().toISOString(),
      },
      newId,
    );
    projects.set(cloned.id, cloned);
    runtime.registerController(cloned);
    saveProjects();
    res.status(201).json(cloned);
  });

  app.get("/api/macropads/:id/export-logical", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    res.json(exportLogicalProfile(existing));
  });

  app.post("/api/macropads/:id/import-logical", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    try {
      const updated = importLogicalProfileToController(existing, req.body as LogicalProfileBundle);
      projects.set(id, updated);
      runtime.registerController(updated);
      saveProjects();
      res.json(updated);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Logischer Profil-Import fehlgeschlagen." });
    }
  });

  app.get("/api/macropads/:id/versions", (req: Request, res: Response) => {
    const existing = projects.get(String(req.params.id));
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    res.json({ versions: existing.profile_versions || [] });
  });

  app.post("/api/macropads/:id/versions", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const snap = createProfileVersionSnapshot(existing, String(req.body?.note || "Manueller Schnappschuss"));
    projects.set(id, existing);
    saveProjects();
    res.status(201).json({ snapshot: snap, versions: existing.profile_versions || [] });
  });

  app.post("/api/macropads/:id/versions/restore", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = projects.get(id);
    if (!existing) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const versionId = String(req.body?.version_id || "");
    const ok = restoreProfileVersionSnapshot(existing, versionId);
    if (!ok) {
      res.status(404).json({ detail: "Version nicht gefunden." });
      return;
    }
    projects.set(id, existing);
    runtime.registerController(existing);
    saveProjects();
    res.json({ ok: true, controller: existing });
  });

  app.post("/api/macropads/:id/validate", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const base = projects.get(id);
    const ctrl = normalizeMacropadController(req.body?.controller || req.body || base || {}, id);
    const board = boards[ctrl.board_id];
    if (!board) {
      res.status(404).json({ detail: `Board '${ctrl.board_id}' nicht gefunden.` });
      return;
    }
    res.json(validateMacropadConfig(board, ctrl.variant, ctrl));
  });

  app.post("/api/macropads/:id/led-preview", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const base = projects.get(id);
    const ctrl = normalizeMacropadController(req.body?.controller || base || {}, id);
    const rawHealth = String(req.body?.health || "ok");
    const health: MacropadLedHealthState =
      rawHealth === "error" || rawHealth === "connecting" || rawHealth === "tx" ? rawHealth : "ok";
    const reason = String(req.body?.reason || "Kommunikations-/Hardwarefehler");
    res.json({
      active_profile: ctrl.active_profile,
      leds: computeStatusLedPreview(ctrl, health, reason),
    });
  });

  app.post("/api/macropads/:id/auto-pins", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const base = projects.get(id);
    const rawBody = (req.body?.controller || req.body || base || {}) as Partial<MacropadController>;
    const disabledSwitchIds = new Set<string>();
    for (const c of rawBody.controls || []) {
      if (c && c.kind === "encoder" && c.encoder_settings?.has_switch === false && c.id) {
        disabledSwitchIds.add(String(c.id));
      }
    }
    const ctrl = normalizeMacropadController(rawBody, id);
    const board = boards[ctrl.board_id] || boards["esp32-devkit-30"];
    if (!board) {
      res.status(404).json({ detail: `Board '${ctrl.board_id}' nicht gefunden.` });
      return;
    }
    const result = autoAssignMacropadPins(board, ctrl.variant, ctrl);
    if (disabledSwitchIds.size > 0) {
      for (const c of result.controller.controls) {
        if (c.kind === "encoder" && disabledSwitchIds.has(c.id)) {
          c.pin_sw = null;
          c.encoder_settings = { ...(c.encoder_settings || {}), has_switch: false };
        }
      }
      result.validation = validateMacropadConfig(board, result.controller.variant, result.controller);
    }
    res.json(result);
  });

  function isValidDeviceToken(token: unknown): boolean {
    const t = String(token || "").trim();
    if (!t || t === "DEVICE_ID.SECRET_HIER_EINSETZEN") return false;
    const dot = t.indexOf(".");
    return dot > 0 && dot < t.length - 1;
  }

  function resolveServerUseTls(explicitUseTls: unknown, smarthomeUrl: string | null | undefined, port: number): boolean {
    if (typeof explicitUseTls === "boolean") return explicitUseTls;
    const rawUrl = String(smarthomeUrl || "").trim().toLowerCase();
    if (rawUrl.startsWith("https://")) return true;
    return port === 443;
  }

  app.post("/api/macropads/:id/firmware", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const saved = projects.get(id);
    const ctrl = normalizeMacropadController(req.body?.controller || saved || {}, id);
    const board = boards[ctrl.board_id];
    if (!board) {
      res.status(404).json({ detail: `Board '${ctrl.board_id}' nicht gefunden.` });
      return;
    }
    const validation = validateMacropadConfig(board, ctrl.variant, ctrl);
    const serverHost = resolveEsp32ServerHost(req.body?.server_host, ctrl.smarthome_url);
    let serverPort = Number(req.body?.server_port || 0);
    if (!serverPort && ctrl.smarthome_url) {
      try {
        const parsed = new URL(ctrl.smarthome_url);
        serverPort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      } catch {
        // fallback below
      }
    }
    const effectivePort = serverPort || 3000;
    const useTls = resolveServerUseTls(req.body?.use_tls, ctrl.smarthome_url, effectivePort);
    const effectiveToken = req.body?.device_token
      ? String(req.body.device_token).trim()
      : isValidDeviceToken(ctrl.device_token)
        ? String(ctrl.device_token).trim()
        : isValidDeviceToken(saved?.device_token)
          ? String(saved?.device_token).trim()
          : undefined;
    const effectiveCtrlForFw = isServerTransferAllowed()
      ? ctrl
      : { ...ctrl, plugin_connected: false, smarthome_url: undefined, device_token: undefined };
    const rawFiles = buildMacropadFirmwareFiles(effectiveCtrlForFw, {
      board,
      wifiSsid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : "",
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost,
      serverPort: effectivePort,
      useTls,
      deviceToken: isServerTransferAllowed() ? effectiveToken : undefined,
      serviceAuthKey: req.body?.include_service_auth === false ? "" : ensureServiceAuthKey(),
    });
    const autoReconnectByTarget = (ctrl.direct_targets || []).map(
      (t) => (t as unknown as { auto_reconnect?: boolean }).auto_reconnect !== false,
    );
    const files = prepareStudioFirmwareFiles(rawFiles, board.chip, { autoReconnectByTarget });
    const missingDeviceToken = Boolean(files.pluginEnabled && !isValidDeviceToken(effectiveToken));
    if (missingDeviceToken) {
      validation.warnings.push(
        "Kein SmartHome-Geräte-Token hinterlegt – das Gerät kann sich direkt verbinden und muss einmalig auf der SmartHome-Website vom Administrator angenommen werden.",
      );
    }
    res.json({
      ...files,
      validation,
      resolvedServerHost: serverHost,
      resolvedServerPort: effectivePort,
      useTls,
      missingDeviceToken,
    });
  });

  const managedToolchainDir = path.join(APP_PATHS.dataDir, "toolchain");
  const managedArduinoRoot = path.join(APP_PATHS.dataDir, "arduino");
  const managedArduinoBin = path.join(
    managedToolchainDir,
    process.platform === "win32" ? "arduino-cli.exe" : "arduino-cli",
  );

  function arduinoEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ARDUINO_DIRECTORIES_DATA: path.join(managedArduinoRoot, "data"),
      ARDUINO_DIRECTORIES_DOWNLOADS: path.join(managedArduinoRoot, "downloads"),
      ARDUINO_DIRECTORIES_USER: path.join(managedArduinoRoot, "user"),
      ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS: "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
      NO_COLOR: "1",
      CLICOLOR: "0",
      CLICOLOR_FORCE: "0",
    };
  }

  function resolveArduinoCliBin(): string | null {
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      execFileSync(cmd, ["arduino-cli"], { stdio: "ignore", timeout: 1500, windowsHide: true });
      return "arduino-cli";
    } catch {
      // check managed location
    }
    if (fs.existsSync(managedArduinoBin)) return managedArduinoBin;
    return null;
  }

  function hasPlatformIoBin(): boolean {
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      execFileSync(cmd, ["pio"], { stdio: "ignore", timeout: 1500, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  function detectFlashToolchain(): { arduino_cli: boolean; platformio: boolean; managed_ready: boolean } {
    return {
      arduino_cli: Boolean(resolveArduinoCliBin()),
      platformio: hasPlatformIoBin(),
      managed_ready: fs.existsSync(managedArduinoBin),
    };
  }

  class FlashCancelledError extends Error {
    readonly exitCode = 0;
    readonly combinedLog: string;
    constructor(combinedLog = "") {
      super("MACROPAD_FLASH_CANCELLED");
      this.name = "FlashCancelledError";
      this.combinedLog = combinedLog;
    }
  }

  class TailBuffer {
    private chunks: Buffer[] = [];
    private bytes = 0;
    private readonly maxBytes: number;
    constructor(maxBytes = 2 * 1024 * 1024) {
      this.maxBytes = maxBytes;
    }
    append(data: Buffer | string) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length === 0) return;
      if (buf.length >= this.maxBytes) {
        this.chunks = [buf.subarray(buf.length - this.maxBytes)];
        this.bytes = this.maxBytes;
        return;
      }
      this.chunks.push(buf);
      this.bytes += buf.length;
      while (this.bytes > this.maxBytes && this.chunks.length > 1) {
        const dropped = this.chunks.shift()!;
        this.bytes -= dropped.length;
      }
      if (this.bytes > this.maxBytes && this.chunks.length === 1) {
        const only = this.chunks[0];
        this.chunks[0] = only.subarray(only.length - this.maxBytes);
        this.bytes = this.maxBytes;
      }
    }
    toString(): string {
      return Buffer.concat(this.chunks).toString("utf8");
    }
  }

  async function killProcessTree(target: ChildProcess | number | undefined): Promise<void> {
    if (!target) return;
    const child = typeof target === "number" ? null : target;
    const pid = typeof target === "number" ? target : target.pid;
    if (!pid) return;

    const waitClose = child
      ? new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.killed) {
            resolve();
            return;
          }
          const t = setTimeout(resolve, 2000);
          child.once("close", () => {
            clearTimeout(t);
            resolve();
          });
        })
      : Promise.resolve();

    if (process.platform === "win32") {
      await new Promise<void>((resolve) => {
        try {
          const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          const t = setTimeout(resolve, 2500);
          killer.once("error", () => {
            clearTimeout(t);
            resolve();
          });
          killer.once("close", () => {
            clearTimeout(t);
            resolve();
          });
        } catch {
          resolve();
        }
      });
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
      await waitClose;
      return;
    }

    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    await waitClose;
  }

  function runExecDetailed(
    cmd: string,
    args: string[],
    opts: {
      cwd?: string;
      timeout?: number;
      env?: NodeJS.ProcessEnv;
      timeoutMarker?: string;
      signal?: AbortSignal;
      onChildProcess?: (child: ChildProcess) => void;
      onOutput?: (chunkText: string) => void;
    } = {},
  ): Promise<{ stdout: string; stderr: string; combined: string }> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new FlashCancelledError(""));
        return;
      }
      const timeoutMs = opts.timeout ?? 180_000;
      const child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? arduinoEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      opts.onChildProcess?.(child);

      const outBuf = new TailBuffer();
      const errBuf = new TailBuffer();
      const combinedBuf = new TailBuffer();
      let timedOut = false;
      let cancelRequested = false;
      let settled = false;

      const onAbort = () => {
        if (cancelRequested || settled) return;
        cancelRequested = true;
        void killProcessTree(child).then(() => {
          finish(null);
        });
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      const finish = (err: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
        const cleanOut = stripAnsiCodes(outBuf.toString()).trim();
        const cleanErr = stripAnsiCodes(errBuf.toString()).trim();
        const combined = stripAnsiCodes(combinedBuf.toString()).trim() || [cleanOut, cleanErr].filter(Boolean).join("\n").trim();
        if (cancelRequested || opts.signal?.aborted) {
          reject(new FlashCancelledError(combined));
          return;
        }
        if (timedOut) {
          const marker = opts.timeoutMarker || "FLASH_EXEC_TIMEOUT";
          reject(new Error([marker, combined].filter(Boolean).join("\n")));
          return;
        }
        if (err) {
          reject(new Error(combined || `${err.message} (Befehl: ${path.basename(cmd)} ${args.slice(0, 3).join(" ")})`));
          return;
        }
        resolve({ stdout: cleanOut, stderr: cleanErr, combined });
      };

      const appendChunk = (target: TailBuffer, chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        target.append(buf);
        combinedBuf.append(buf);
        if (opts.onOutput) {
          const txt = stripAnsiCodes(buf.toString("utf8"));
          if (txt) opts.onOutput(txt);
        }
      };

      child.stdout?.on("data", (d) => appendChunk(outBuf, d));
      child.stderr?.on("data", (d) => appendChunk(errBuf, d));

      const timer = setTimeout(() => {
        timedOut = true;
        void killProcessTree(child).then(() => {
          finish(null);
        });
      }, timeoutMs);

      child.once("error", (err) => finish(err));
      child.once("close", (code, signal) => {
        if (cancelRequested || opts.signal?.aborted) {
          finish(null);
        } else if (code === 0 && !timedOut) {
          finish(null);
        } else {
          finish(new Error(`Prozess beendet (Code ${code ?? "null"}${signal ? `, Signal ${signal}` : ""})`));
        }
      });
    });
  }

  function runExec(
    cmd: string,
    args: string[],
    opts: {
      cwd?: string;
      timeout?: number;
      env?: NodeJS.ProcessEnv;
      timeoutMarker?: string;
      signal?: AbortSignal;
      onChildProcess?: (child: ChildProcess) => void;
      onOutput?: (chunkText: string) => void;
    } = {},
  ): Promise<string> {
    return runExecDetailed(cmd, args, opts).then((r) => r.combined);
  }

  function getEsp32HardwareDir(): string {
    return path.join(managedArduinoRoot, "data", "packages", "esp32", "hardware", "esp32");
  }

  function listDiskIncompatibleEsp32Dirs(): string[] {
    const hwDir = getEsp32HardwareDir();
    if (!fs.existsSync(hwDir)) return [];
    try {
      const entries = fs
        .readdirSync(hwDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
      return findIncompatibleEsp32DirNames(entries);
    } catch {
      return [];
    }
  }

  function removeDiskIncompatibleEsp32Dirs(): string[] {
    const hwDir = getEsp32HardwareDir();
    const bad = listDiskIncompatibleEsp32Dirs();
    for (const verDir of bad) {
      try {
        fs.rmSync(path.join(hwDir, verDir), { recursive: true, force: true });
      } catch {
        // ignore removal failure; core uninstall handles normal path
      }
    }
    return bad;
  }

  async function readInstalledEsp32Version(bin: string, signal?: AbortSignal): Promise<string | null> {
    const jsonRes = await runExecDetailed(bin, ["core", "list", "--no-color", "--format", "json"], { signal }).catch(() => null);
    if (jsonRes?.stdout) {
      const parsed = parseInstalledEsp32CoreVersion(jsonRes.stdout);
      if (parsed) return parsed;
    }
    const textRes = await runExecDetailed(bin, ["core", "list", "--no-color"], { signal }).catch(() => null);
    return textRes ? parseInstalledEsp32CoreVersion(textRes.stdout || textRes.combined) : null;
  }

  let verifiedToolchainCache: {
    bin: string;
    esp32Version: string;
    verifiedLibs: Set<string>;
    checkedAt: number;
  } | null = null;

  async function ensureArduinoCliAndEsp32(
    neededLibs: string[],
    opts: {
      signal?: AbortSignal;
      onChildProcess?: (child: ChildProcess) => void;
      onLog?: (line: string) => void;
      compileTimeoutMs?: number;
      forceVerify?: boolean;
    } = {},
  ): Promise<{ bin: string; setupLog: string[] }> {
    const setupLog: string[] = [];
    const pushSetup = (line: string) => {
      setupLog.push(line);
      opts.onLog?.(line);
    };
    const assertNotAborted = () => {
      if (opts.signal?.aborted) throw new FlashCancelledError(setupLog.join("\n"));
    };

    assertNotAborted();
    let bin = resolveArduinoCliBin();

    // Fast path: reuse verified toolchain & libs from earlier in this session
    if (
      !opts.forceVerify &&
      bin &&
      verifiedToolchainCache &&
      verifiedToolchainCache.bin === bin &&
      Date.now() - verifiedToolchainCache.checkedAt < 60 * 60 * 1000 &&
      neededLibs.every((lib) => verifiedToolchainCache!.verifiedLibs.has(lib.toLowerCase()))
    ) {
      pushSetup(`Toolchain bereit (ESP32-Core ${verifiedToolchainCache.esp32Version}, zwischengespeichert).`);
      return { bin, setupLog };
    }

    if (!bin) {
      verifiedToolchainCache = null;
      fs.mkdirSync(managedToolchainDir, { recursive: true });
      fs.mkdirSync(managedArduinoRoot, { recursive: true });
      const arch = process.arch === "arm64" ? "ARM64" : "64bit";
      let dlUrl = "";
      let archiveName = "";
      if (process.platform === "win32") {
        archiveName = "arduino-cli.zip";
        dlUrl = "https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip";
      } else if (process.platform === "darwin") {
        archiveName = "arduino-cli.tar.gz";
        dlUrl = `https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_macOS_${arch}.tar.gz`;
      } else {
        archiveName = "arduino-cli.tar.gz";
        dlUrl = `https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Linux_${arch}.tar.gz`;
      }

      pushSetup(`Lade arduino-cli herunter (${dlUrl})...`);
      const dlSignal = opts.signal
        ? AbortSignal.any([opts.signal, AbortSignal.timeout(90_000)])
        : AbortSignal.timeout(90_000);
      const resp = await fetch(dlUrl, { signal: dlSignal });
      assertNotAborted();
      if (!resp.ok) {
        throw new Error(`arduino-cli Download fehlgeschlagen (HTTP ${resp.status}).`);
      }
      const archivePath = path.join(managedToolchainDir, archiveName);
      fs.writeFileSync(archivePath, Buffer.from(await resp.arrayBuffer()));

      if (process.platform === "win32") {
        await runExec(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${managedToolchainDir.replace(/'/g, "''")}' -Force`,
          ],
          { signal: opts.signal, onChildProcess: opts.onChildProcess },
        );
      } else {
        await runExec("tar", ["-xzf", archivePath, "-C", managedToolchainDir], {
          signal: opts.signal,
          onChildProcess: opts.onChildProcess,
        });
        fs.chmodSync(managedArduinoBin, 0o755);
      }
      try {
        fs.unlinkSync(archivePath);
      } catch {
        // ignore cleanup error
      }
      if (!fs.existsSync(managedArduinoBin)) {
        throw new Error("arduino-cli wurde entpackt, aber die ausführbare Datei fehlt.");
      }
      bin = managedArduinoBin;
      pushSetup("arduino-cli erfolgreich eingerichtet.");
    }

    assertNotAborted();
    // Ensure compatible ESP32 core (3.x; core 4.x removed BLEDevice.h)
    let activeEsp32Version =
      !opts.forceVerify && verifiedToolchainCache && verifiedToolchainCache.bin === bin
        ? verifiedToolchainCache.esp32Version
        : await readInstalledEsp32Version(bin, opts.signal);
    const incompatibleDiskDirs = listDiskIncompatibleEsp32Dirs();

    if (needsEsp32CoreSwitch(activeEsp32Version) || incompatibleDiskDirs.length > 0) {
      verifiedToolchainCache = null;
      const esp32IndexUrl = "https://espressif.github.io/arduino-esp32/package_esp32_index.json";
      await runExec(bin, ["core", "update-index", "--no-color", "--additional-urls", esp32IndexUrl], {
        signal: opts.signal,
        onChildProcess: opts.onChildProcess,
      });
      const searchOut = await runExecDetailed(
        bin,
        ["core", "search", "esp32:esp32", "--all", "--no-color", "--format", "json", "--additional-urls", esp32IndexUrl],
        { signal: opts.signal, onChildProcess: opts.onChildProcess },
      ).catch((err) => {
        if (err instanceof FlashCancelledError || opts.signal?.aborted) throw err;
        return { stdout: "", stderr: "", combined: "" };
      });
      const targetCoreVersion = pickCompatibleEsp32CoreVersion(searchOut.stdout || searchOut.combined, "3.3.13");

      const detectedBadVersion = activeEsp32Version || incompatibleDiskDirs.join(", ");
      if (detectedBadVersion) {
        pushSetup(
          `Inkompatibles ESP32-Core ${detectedBadVersion} erkannt – wechsle automatisch auf kompatibles ESP32-Core ${targetCoreVersion}...`,
        );
        await runExec(bin, ["core", "uninstall", "--no-color", "esp32:esp32"], {
          signal: opts.signal,
          onChildProcess: opts.onChildProcess,
        }).catch((err) => {
          if (err instanceof FlashCancelledError || opts.signal?.aborted) throw err;
          return "";
        });
        removeDiskIncompatibleEsp32Dirs();
      } else {
        pushSetup(`Installiere kompatibles ESP32-Platinenpaket (esp32:esp32@${targetCoreVersion})...`);
      }

      const installTimeout = Math.max(420_000, opts.compileTimeoutMs ?? 900_000);
      await runExec(
        bin,
        ["core", "install", "--no-color", `esp32:esp32@${targetCoreVersion}`, "--additional-urls", esp32IndexUrl],
        {
          timeout: installTimeout,
          signal: opts.signal,
          onChildProcess: opts.onChildProcess,
          onOutput: (chunk) => {
            const firstLine = chunk.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop();
            if (firstLine) pushSetup(firstLine.slice(0, 180));
          },
        },
      );

      // Final safeguard: ensure no 4.x directory or active core remains
      removeDiskIncompatibleEsp32Dirs();
      const verifiedVersion = await readInstalledEsp32Version(bin, opts.signal);
      if (needsEsp32CoreSwitch(verifiedVersion)) {
        throw new Error(
          `Wechsel auf ESP32-Core 3.x (${targetCoreVersion}) fehlgeschlagen (aktuell: ${verifiedVersion || "unbekannt"}). Bitte Internetverbindung prüfen oder Ordner '${getEsp32HardwareDir()}' bereinigen.`,
        );
      }
      activeEsp32Version = verifiedVersion || targetCoreVersion;
      pushSetup(`ESP32-Core ${activeEsp32Version} aktiv.`);
    }

    assertNotAborted();
    const cachedLibs =
      !opts.forceVerify && verifiedToolchainCache && verifiedToolchainCache.bin === bin
        ? new Set(verifiedToolchainCache.verifiedLibs)
        : new Set<string>();
    const missingFromCache = neededLibs.filter((l) => !cachedLibs.has(l.toLowerCase()));
    if (missingFromCache.length > 0) {
      const libsRes = await runExecDetailed(bin, ["lib", "list", "--no-color", "--format", "json"], {
        signal: opts.signal,
        onChildProcess: opts.onChildProcess,
      }).catch((err) => {
        if (err instanceof FlashCancelledError || opts.signal?.aborted) throw err;
        return runExecDetailed(bin, ["lib", "list", "--no-color"], {
          signal: opts.signal,
          onChildProcess: opts.onChildProcess,
        }).catch(() => ({ stdout: "", stderr: "", combined: "" }));
      });
      const installedSet = parseInstalledArduinoLibs(libsRes.stdout || libsRes.combined);
      for (const libName of installedSet) cachedLibs.add(libName);
      for (const lib of missingFromCache) {
        assertNotAborted();
        if (!installedSet.has(lib.toLowerCase())) {
          pushSetup(`Installiere Bibliothek: ${lib}...`);
          await runExec(bin, ["lib", "install", "--no-color", lib], {
            timeout: 180_000,
            signal: opts.signal,
            onChildProcess: opts.onChildProcess,
            onOutput: (chunk) => {
              const firstLine = chunk.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop();
              if (firstLine) pushSetup(firstLine.slice(0, 180));
            },
          });
        }
        cachedLibs.add(lib.toLowerCase());
      }
    }

    verifiedToolchainCache = {
      bin,
      esp32Version: activeEsp32Version || "3.x",
      verifiedLibs: cachedLibs,
      checkedAt: Date.now(),
    };

    return { bin, setupLog };
  }

  function formatFlashError(raw: string): string {
    return formatStudioFlashError(raw);
  }

  function mapBleProto(pluginId: string): DirectBleLedProtocol {
    if (
      pluginId === "govee_h617a" ||
      pluginId === "duoco_strip" ||
      pluginId === "magic_lantern" ||
      pluginId === "switchbot_relay"
    ) {
      return pluginId;
    }
    return "generic_gatt";
  }

  interface SerialBridgeStatus {
    supported: boolean;
    running: boolean;
    port: string;
    authenticated: boolean;
    auth_required: boolean;
    auth_attempts: number;
    lines_seen: number;
    auth_seen: number;
    dtr_enabled: boolean;
    events_count: number;
    last_event: string;
    error: string;
    recent: string[];
  }
  let serialBridgeProc: ReturnType<typeof spawn> | null = null;
  let lastBridgeSmartHomeUrl = "";
  let lastBridgePluginKey = "";
  let serialBridgeState: SerialBridgeStatus = {
    supported: process.platform === "win32",
    running: false,
    port: "",
    authenticated: false,
    auth_required: false,
    auth_attempts: 0,
    lines_seen: 0,
    auth_seen: 0,
    dtr_enabled: false,
    events_count: 0,
    last_event: "",
    error: "",
    recent: [],
  };

  async function stopSerialBridge(): Promise<void> {
    if (serialBridgeProc) {
      const p = serialBridgeProc;
      serialBridgeProc = null;
      await killProcessTree(p).catch(() => undefined);
      try {
        p.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
    serialBridgeState.running = false;
    serialBridgeState.authenticated = false;
    serialBridgeState.auth_attempts = 0;
    serialBridgeState.lines_seen = 0;
    serialBridgeState.auth_seen = 0;
  }

  function startWindowsSerialBridge(port: string, smarthomeUrl: string, pluginKey: string): SerialBridgeStatus {
    if (process.platform !== "win32") {
      return { ...serialBridgeState, supported: false, running: false, error: "USB-Live-Brücke ist nur auf Windows verfügbar." };
    }
    const activeServiceAuthKey = ensureServiceAuthKey();
    const authRequired = activeServiceAuthKey.length >= 16;
    fs.mkdirSync(APP_PATHS.dataDir, { recursive: true });
    const bridgeScriptPath = path.join(APP_PATHS.dataDir, "usb-hid-bridge.ps1");
    const psScript = buildWindowsSerialBridgeScript();
    fs.writeFileSync(bridgeScriptPath, psScript, "utf8");
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      bridgeScriptPath,
      "-PortName",
      port,
      "-RequireAuth",
      authRequired ? "1" : "0",
    ];
    if (isServerTransferAllowed() && smarthomeUrl) args.push("-SmartHomeUrl", smarthomeUrl);
    if (isServerTransferAllowed() && pluginKey) args.push("-PluginKey", pluginKey);

    lastBridgeSmartHomeUrl = smarthomeUrl;
    lastBridgePluginKey = pluginKey;
    serialBridgeState = {
      supported: true,
      running: true,
      port,
      authenticated: !authRequired,
      auth_required: authRequired,
      auth_attempts: 0,
      lines_seen: 0,
      auth_seen: 0,
      dtr_enabled: false,
      events_count: 0,
      last_event: authRequired
        ? `Verbunden mit ${port} – warte auf Auth-Key vom Macropad...`
        : `Starte USB-Live-Brücke auf ${port}...`,
      error: "",
      recent: [],
    };
    const child = spawn("powershell", args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    serialBridgeProc = child;

    let buf = "";
    child.stdout?.on("data", (d) => {
      buf += d.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const ln of lines) {
        const t = ln.trim();
        if (!t) continue;
        if (t.startsWith("BRIDGE_READY:")) {
          if (t.includes("|dtr=1")) serialBridgeState.dtr_enabled = true;
          else if (t.includes("|dtr=0")) serialBridgeState.dtr_enabled = false;
          serialBridgeState.last_event = serialBridgeState.auth_required && !serialBridgeState.authenticated
            ? `Verbunden mit ${port} – warte auf Auth-Key...`
            : `Verbunden mit ${port} (bereit für Hotkeys & Medien)`;
        } else if (t.startsWith("BRIDGE_DIAG:")) {
          const parts = t.slice(12).split(";");
          for (const part of parts) {
            const [k, v] = part.split("=");
            if (k === "lines") serialBridgeState.lines_seen = Math.max(0, Number(v) || 0);
            else if (k === "auth_seen") serialBridgeState.auth_seen = Math.max(0, Number(v) || 0);
            else if (k === "dtr") serialBridgeState.dtr_enabled = v === "1";
          }
          if (serialBridgeState.auth_required && !serialBridgeState.authenticated && serialBridgeState.auth_attempts === 0) {
            if (serialBridgeState.lines_seen > 0 && serialBridgeState.auth_seen === 0) {
              serialBridgeState.last_event = `Daten von ${port} empfangen (${serialBridgeState.lines_seen} Zeilen), aber kein Auth-Handshake – bitte Macropad mit aktueller Firmware neu flashen.`;
            }
          }
        } else if (t.startsWith("SERVICE_AUTH_REQ:")) {
          try {
            const authReq = JSON.parse(t.slice(17)) as { controller_id?: string; key?: string };
            serialBridgeState.auth_attempts += 1;
            serialBridgeState.auth_seen = Math.max(serialBridgeState.auth_seen, serialBridgeState.auth_attempts);
            const valid = verifyServiceAuthKey(authReq.key, activeServiceAuthKey);
            if (valid) {
              serialBridgeState.authenticated = true;
              serialBridgeState.error = "";
              serialBridgeState.last_event = `Macropad authentifiziert (${port})`;
              try {
                child.stdin?.write("SERVICE_AUTH_OK\n");
              } catch {
                // ignore broken pipe on shutdown
              }
              broadcastServiceEvent({
                type: "bridge_auth",
                authenticated: true,
                controller_id: String(authReq.controller_id || ""),
                port,
              });
            } else {
              serialBridgeState.authenticated = false;
              const providedStr = String(authReq.key || "").trim();
              const providedFp = providedStr
                ? crypto.createHash("sha256").update(providedStr, "utf8").digest("hex").slice(0, 8)
                : "leer";
              const expectedFp = getServiceAuthKeyFingerprint() || "unbekannt";
              serialBridgeState.last_event = `Auth-Key abgelehnt (${port}, Gerät ${providedFp} ≠ Studio ${expectedFp}) – bitte Firmware neu flashen`;
              try {
                child.stdin?.write("SERVICE_AUTH_FAIL\n");
              } catch {
                // ignore broken pipe on shutdown
              }
              broadcastServiceEvent({
                type: "bridge_auth",
                authenticated: false,
                controller_id: String(authReq.controller_id || ""),
                port,
              });
            }
          } catch {
            // ignore malformed auth request without logging sensitive content
          }
        } else if (t.startsWith("BLE_TARGET:")) {
          if (serialBridgeState.auth_required && !serialBridgeState.authenticated) continue;
          try {
            const bleEvt = JSON.parse(t.slice(11)) as { id?: string; status?: string; rssi?: number };
            if (bleEvt.id) {
              const nowMs = Date.now();
              const cleanRssi = normalizeBleRssi(bleEvt.rssi);
              pairedBleDevices = pairedBleDevices.map((rec) => {
                if (rec.targetId !== bleEvt.id) return rec;
                if (bleEvt.status === "connected" || bleEvt.status === "reconnected") {
                  return recordConnectAttemptResult(rec, true, nowMs, null, cleanRssi);
                }
                if (bleEvt.status === "out_of_range") {
                  return markPairedDeviceOutOfRange(rec, nowMs, "ESP32 meldet: BLE-Gerät außer Reichweite");
                }
                if (cleanRssi !== null) {
                  return { ...rec, lastRssi: cleanRssi, lastSeenAt: new Date(nowMs).toISOString() };
                }
                return rec;
              });
              savePairedBleDevices();
            }
          } catch {
            // ignore malformed JSON
          }
        } else if (t.startsWith("RAW_EVENT:")) {
          if (serialBridgeState.auth_required && !serialBridgeState.authenticated) continue;
          try {
            const rawEvt = JSON.parse(t.slice(10));
            void laptopService.processRawEvent(rawEvt).then((out) => {
              const evLabel = `${out.event?.control_id || "?"}:${out.event?.trigger || "?"}`;
              serialBridgeState.events_count += 1;
              serialBridgeState.last_event = out.summary || evLabel;
              serialBridgeState.recent.unshift(evLabel);
              if (serialBridgeState.recent.length > 15) serialBridgeState.recent.pop();
            });
          } catch {
            // ignore malformed JSON
          }
        } else if (t.startsWith("EVENT:")) {
          if (serialBridgeState.auth_required && !serialBridgeState.authenticated) continue;
          const ev = t.slice(6);
          serialBridgeState.events_count += 1;
          serialBridgeState.last_event = ev;
          serialBridgeState.recent.unshift(ev);
          if (serialBridgeState.recent.length > 15) serialBridgeState.recent.pop();
        }
      }
    });
    child.stderr?.on("data", (d) => {
      const msg = stripAnsiCodes(d.toString("utf8")).trim();
      if (msg) serialBridgeState.error = msg.slice(0, 260);
    });
    child.once("exit", (code) => {
      if (serialBridgeProc === child) {
        serialBridgeProc = null;
        serialBridgeState.running = false;
        serialBridgeState.authenticated = false;
        if (code && !serialBridgeState.error) {
          serialBridgeState.error = `USB-Brücke beendet (Code ${code}).`;
        }
      }
    });
    return serialBridgeState;
  }

  async function scanWindowsBleAdvertisements(durationSec: number): Promise<{
    available: boolean;
    adapter: string;
    reason?: string;
    items: Array<{ address: string; name?: string; rssi?: number; service_uuids?: string[] }>;
  }> {
    const dur = Math.max(2, Math.min(12, Math.round(durationSec || 4)));
    const psCmd = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher, Windows.Devices.Bluetooth, ContentType = WindowsRuntime]
  $watcher = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher]::new()
  $watcher.ScanningMode = [Windows.Devices.Bluetooth.Advertisement.BluetoothLEScanningMode]::Active
  $sync = [hashtable]::Synchronized(@{})
  $ev = Register-ObjectEvent -InputObject $watcher -EventName Received -MessageData $sync -Action {
    $a = $EventArgs
    $addrNum = [uint64]$a.BluetoothAddress
    if ($addrNum -eq 0) { return }
    $hex = $addrNum.ToString("X12")
    $mac = ($hex -replace '(.{2})(?!$)', '$1:').ToUpper()
    $name = ""
    if ($a.Advertisement -and $a.Advertisement.LocalName) { $name = [string]$a.Advertisement.LocalName }
    $uuids = @()
    if ($a.Advertisement -and $a.Advertisement.ServiceUuids) {
      foreach ($u in $a.Advertisement.ServiceUuids) { $uuids += $u.ToString().ToLower() }
    }
    $map = $Event.MessageData
    if (-not $map.ContainsKey($mac)) {
      $map[$mac] = @{ address = $mac; name = $name; rssi = [int]$a.RawSignalStrengthInDBm; service_uuids = $uuids }
    } else {
      $cur = $map[$mac]
      if (-not $cur.name -and $name) { $cur.name = $name }
      $cur.rssi = [int]$a.RawSignalStrengthInDBm
      if ($uuids.Count -gt 0) { $cur.service_uuids = @($cur.service_uuids + $uuids | Select-Object -Unique) }
    }
  }
  $watcher.Start()
  $deadline = [DateTime]::UtcNow.AddSeconds(${dur})
  while ([DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 150 }
  $watcher.Stop()
  Unregister-Event -SourceIdentifier $ev.Name -ErrorAction SilentlyContinue
  $list = @($sync.Values | Sort-Object { $_.rssi } -Descending)
  $out = @{ ok = $true; items = $list } | ConvertTo-Json -Depth 4 -Compress
  Write-Output $out
} catch {
  $err = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
  Write-Output $err
}
`;
    try {
      const res = await runExecDetailed("powershell", ["-NoProfile", "-Command", psCmd], {
        timeout: (dur + 8) * 1000,
      });
      const line = res.stdout.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
      if (!line) {
        return {
          available: false,
          adapter: "winrt-ble",
          reason: "Windows Bluetooth-Scan lieferte keine Antwort. Ist Bluetooth am PC eingeschaltet?",
          items: [],
        };
      }
      const parsed = JSON.parse(line) as {
        ok?: boolean;
        error?: string;
        items?: Array<{ address: string; name?: string; rssi?: number; service_uuids?: string[] }>;
      };
      if (!parsed.ok) {
        return {
          available: false,
          adapter: "winrt-ble",
          reason: parsed.error || "Windows Bluetooth-Adapter nicht bereit (bitte Bluetooth aktivieren).",
          items: [],
        };
      }
      const items = (Array.isArray(parsed.items) ? parsed.items : []).filter((x) => x && x.address);
      return {
        available: true,
        adapter: "winrt-ble",
        items,
      };
    } catch (err) {
      return {
        available: false,
        adapter: "winrt-ble",
        reason: err instanceof Error ? err.message : "Windows Bluetooth-Scan fehlgeschlagen.",
        items: [],
      };
    }
  }

  app.post("/api/ble/scan", async (req: Request, res: Response) => {
    const adapter = String(req.body?.adapter || "hci0");
    const duration = Math.max(2, Math.min(20, Math.round(Number(req.body?.duration_s) || 5)));
    const hw =
      process.platform === "win32"
        ? await scanWindowsBleAdvertisements(duration)
        : await scanRealBluetoothAsync(adapter, duration);
    const items = hw.items.map((adv) => {
      const normalizedAdv = {
        address: adv.address,
        name: adv.name ?? null,
        rssi: typeof adv.rssi === "number" ? adv.rssi : -99,
        service_uuids: adv.service_uuids,
        manufacturer_data: "manufacturer_data" in adv ? adv.manufacturer_data : undefined,
        services: "services" in adv ? adv.services : undefined,
      };
      const detection = detectBleProfile(normalizedAdv);
      const plugin = detection.plugin;
      const writeSvc = plugin.default_services.find((s) =>
        s.characteristics?.some((c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse")),
      );
      const writeChar = writeSvc?.characteristics?.find(
        (c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse"),
      );
      return {
        address: normalizedAdv.address,
        name: normalizedAdv.name || normalizedAdv.address,
        rssi: normalizedAdv.rssi,
        plugin_id: plugin.id,
        plugin_label: plugin.label,
        manufacturer: plugin.manufacturer,
        device_type: plugin.device_type,
        confidence: detection.confidence,
        ambiguous: detection.ambiguous,
        ambiguity_reason: detection.reason || null,
        candidates: detection.candidates,
        ble_protocol: mapBleProto(plugin.id),
        ble_service_uuid: writeSvc?.uuid || null,
        ble_char_uuid: writeChar?.uuid || null,
        service_uuids: normalizedAdv.service_uuids || [],
      };
    });
    if (items.length > 0) {
      const recRes = reconcilePairedDevicesWithScan(pairedBleDevices, items, Date.now());
      pairedBleDevices = recRes.records;
      savePairedBleDevices();
    }
    res.json({
      available: hw.available,
      adapter: "adapter" in hw ? hw.adapter : adapter,
      reason: hw.reason || null,
      count: items.length,
      items,
    });
  });

  app.get("/api/ble/paired", (_req: Request, res: Response) => {
    syncPairedBleRegistry();
    const nowMs = Date.now();
    const due = planReconnectActions(pairedBleDevices, nowMs);
    const items = pairedBleDevices.map((rec) => ({
      ...rec,
      signal: classifyBleRssi(rec.lastRssi, rec.status),
    }));
    res.json({
      items,
      due_count: due.length,
    });
  });

  app.post("/api/ble/paired", (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || "").trim() || "Bluetooth LED";
    const bleMac = normalizeBleMac(body.ble_mac ? String(body.ble_mac) : "");
    const targetId = body.target_id ? String(body.target_id).trim() : null;
    const webDeviceId = body.web_device_id ? String(body.web_device_id).trim() : null;
    const key = String(
      body.key ||
        buildPairedDeviceKey({
          targetId,
          bleMac,
          webDeviceId,
          name,
        }),
    ).trim();
    const nowIso = new Date().toISOString();
    const idx = pairedBleDevices.findIndex(
      (r) => r.key === key || (targetId && r.targetId === targetId) || (bleMac && normalizeBleMac(r.bleMac) === bleMac),
    );
    const existing = idx >= 0 ? pairedBleDevices[idx] : null;
    const nextStatus =
      body.status === "connected" || body.status === "out_of_range" || body.status === "reconnecting" || body.status === "paired_idle"
        ? body.status
        : existing?.status || "paired_idle";
    const incomingRssi = normalizeBleRssi(typeof body.rssi === "number" ? body.rssi : body.rssi !== undefined ? Number(body.rssi) : null);

    const updated: PairedBleDeviceRecord = {
      key,
      targetId: targetId ?? existing?.targetId ?? null,
      controllerId: body.controller_id ? String(body.controller_id) : existing?.controllerId ?? null,
      name,
      bleMac: bleMac || existing?.bleMac || "",
      addressType: body.address_type !== undefined ? Number(body.address_type) : existing?.addressType ?? null,
      bleProtocol: body.ble_protocol ? String(body.ble_protocol) : existing?.bleProtocol ?? null,
      bleServiceUuid: body.ble_service_uuid ? String(body.ble_service_uuid) : existing?.bleServiceUuid ?? null,
      bleCharUuid: body.ble_char_uuid ? String(body.ble_char_uuid) : existing?.bleCharUuid ?? null,
      webDeviceId: webDeviceId ?? existing?.webDeviceId ?? null,
      autoReconnect: body.auto_reconnect !== undefined ? Boolean(body.auto_reconnect) : existing?.autoReconnect ?? true,
      status: nextStatus,
      pairedAt: existing?.pairedAt || nowIso,
      lastSeenAt: nextStatus === "connected" || incomingRssi !== null ? nowIso : existing?.lastSeenAt ?? null,
      lastConnectedAt: nextStatus === "connected" ? nowIso : existing?.lastConnectedAt ?? null,
      lastDisconnectedAt: nextStatus === "out_of_range" ? nowIso : existing?.lastDisconnectedAt ?? null,
      reconnectAttempts: nextStatus === "connected" ? 0 : existing?.reconnectAttempts ?? 0,
      nextRetryAtMs: nextStatus === "connected" ? 0 : existing?.nextRetryAtMs ?? 0,
      lastRssi: incomingRssi !== null ? incomingRssi : existing?.lastRssi ?? null,
      lastError: nextStatus === "connected" ? null : existing?.lastError ?? null,
    };

    if (idx >= 0) {
      pairedBleDevices[idx] = updated;
    } else {
      pairedBleDevices.push(updated);
    }
    savePairedBleDevices();
    res.status(idx >= 0 ? 200 : 201).json({
      ok: true,
      device: { ...updated, signal: classifyBleRssi(updated.lastRssi, updated.status) },
      items: pairedBleDevices.map((rec) => ({ ...rec, signal: classifyBleRssi(rec.lastRssi, rec.status) })),
    });
  });

  app.post("/api/ble/paired/:key/status", (req: Request, res: Response) => {
    const key = decodeURIComponent(String(req.params.key || ""));
    const keyMac = normalizeBleMac(key.startsWith("mac:") ? key.slice(4) : key);
    const idx = pairedBleDevices.findIndex(
      (r) => r.key === key || r.targetId === key || (keyMac && normalizeBleMac(r.bleMac) === keyMac),
    );
    if (idx < 0) {
      res.status(404).json({ detail: "Gekoppeltes BLE-Gerät nicht gefunden." });
      return;
    }
    const nowMs = Date.now();
    const status = String(req.body?.status || "").trim();
    const errText = req.body?.error !== undefined ? (req.body.error ? String(req.body.error) : null) : undefined;
    const cleanRssi = normalizeBleRssi(
      typeof req.body?.rssi === "number" ? req.body.rssi : req.body?.rssi !== undefined ? Number(req.body.rssi) : null,
    );
    let rec = pairedBleDevices[idx];
    if (req.body?.auto_reconnect !== undefined) {
      rec = { ...rec, autoReconnect: Boolean(req.body.auto_reconnect) };
    }
    if (req.body?.ble_mac) {
      const mac = normalizeBleMac(String(req.body.ble_mac));
      if (mac) rec = { ...rec, bleMac: mac };
    }
    if (status === "connected") {
      rec = recordConnectAttemptResult(rec, true, nowMs, null, cleanRssi);
    } else if (status === "out_of_range") {
      rec = markPairedDeviceOutOfRange(rec, nowMs, errText);
    } else if (status === "reconnecting") {
      rec = {
        ...rec,
        status: "reconnecting",
        lastSeenAt: new Date(nowMs).toISOString(),
        lastRssi: cleanRssi !== null ? cleanRssi : rec.lastRssi ?? null,
        lastError: null,
      };
    } else if (status === "failed") {
      rec = recordConnectAttemptResult(rec, false, nowMs, errText, cleanRssi);
    } else if (cleanRssi !== null) {
      rec = {
        ...rec,
        lastRssi: cleanRssi,
        lastSeenAt: new Date(nowMs).toISOString(),
      };
    }
    pairedBleDevices[idx] = rec;
    savePairedBleDevices();
    res.json({ ok: true, device: { ...rec, signal: classifyBleRssi(rec.lastRssi, rec.status) } });
  });

  app.delete("/api/ble/paired/:key", (req: Request, res: Response) => {
    const key = decodeURIComponent(String(req.params.key || ""));
    const keyMac = normalizeBleMac(key.startsWith("mac:") ? key.slice(4) : key);
    const before = pairedBleDevices.length;
    pairedBleDevices = pairedBleDevices.filter(
      (r) => r.key !== key && r.targetId !== key && !(keyMac && normalizeBleMac(r.bleMac) === keyMac),
    );
    savePairedBleDevices();
    res.json({ ok: true, removed: before - pairedBleDevices.length, items: pairedBleDevices });
  });

  let bleReconnectCycleInFlight = false;

  async function runBleReconnectCheckCycle(opts?: {
    explicitAdvs?: BleScanAdvertisement[] | null;
    adapter?: string;
    durationS?: number;
  }) {
    syncPairedBleRegistry();
    const nowMs = Date.now();
    const explicitAdvs = opts?.explicitAdvs ?? null;
    const adapter = String(opts?.adapter || "hci0");
    const duration = Math.max(2, Math.min(12, Math.round(Number(opts?.durationS) || 3)));

    let available = true;
    let reason: string | null = null;
    let scannedAdvs: BleScanAdvertisement[] = [];

    if (explicitAdvs) {
      scannedAdvs = explicitAdvs;
    } else {
      const hw =
        process.platform === "win32"
          ? await scanWindowsBleAdvertisements(duration)
          : await scanRealBluetoothAsync(adapter, duration);
      available = hw.available;
      reason = hw.reason || null;
      scannedAdvs = hw.items.map((adv) => {
        const normalizedAdv = {
          address: adv.address,
          name: adv.name ?? null,
          rssi: typeof adv.rssi === "number" ? adv.rssi : -99,
          service_uuids: adv.service_uuids,
          manufacturer_data: "manufacturer_data" in adv ? adv.manufacturer_data : undefined,
          services: "services" in adv ? adv.services : undefined,
        };
        const plugin = matchPlugin(normalizedAdv);
        const writeSvc = plugin.default_services.find((s) =>
          s.characteristics?.some((c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse")),
        );
        const writeChar = writeSvc?.characteristics?.find(
          (c) => c.properties?.includes("write") || c.properties?.includes("writeWithoutResponse"),
        );
        return {
          address: adv.address,
          name: adv.name || adv.address,
          rssi: adv.rssi,
          service_uuids: adv.service_uuids || [],
          ble_protocol: mapBleProto(plugin.id),
          ble_service_uuid: writeSvc?.uuid || null,
          ble_char_uuid: writeChar?.uuid || null,
        };
      });
    }

    const reconciled = reconcilePairedDevicesWithScan(pairedBleDevices, scannedAdvs, nowMs);
    pairedBleDevices = reconciled.records;

    // Backfill resolved MAC addresses into matching controller direct_targets
    let projectsModified = false;
    if (reconciled.resolvedMacs.length > 0) {
      for (const rm of reconciled.resolvedMacs) {
        const pairedRec = pairedBleDevices.find((p) => p.key === rm.key);
        if (!pairedRec) continue;
        for (const [ctrlId, ctrl] of projects.entries()) {
          let changed = false;
          const nextTargets = (ctrl.direct_targets || []).map((t) => {
            if (
              t.transport === "ble_gatt" &&
              !normalizeBleMac(t.ble_mac) &&
              ((pairedRec.targetId && t.id === pairedRec.targetId) ||
                (t.name && t.name.trim().toLowerCase() === pairedRec.name.trim().toLowerCase()))
            ) {
              changed = true;
              return { ...t, ble_mac: rm.bleMac };
            }
            return t;
          });
          if (changed) {
            const updatedCtrl = normalizeMacropadController({ ...ctrl, direct_targets: nextTargets }, ctrlId);
            projects.set(ctrlId, updatedCtrl);
            runtime.registerController(updatedCtrl);
            projectsModified = true;
          }
        }
      }
      if (projectsModified) saveProjects();
    }

    let dueForReconnect = planReconnectActions(pairedBleDevices, nowMs);
    if (!explicitAdvs && available && process.platform !== "win32" && dueForReconnect.length > 0) {
      for (const due of dueForReconnect) {
        if (!due.bleMac) continue;
        const idx = pairedBleDevices.findIndex((p) => p.key === due.key);
        if (idx < 0) continue;
        const connRes = await ensureBleConnection(false, due.bleMac, adapter).catch((err) => ({
          ok: false,
          error: err instanceof Error ? err.message : "BLE-Verbindung fehlgeschlagen.",
        }));
        pairedBleDevices[idx] = recordConnectAttemptResult(
          pairedBleDevices[idx],
          Boolean(connRes.ok),
          Date.now(),
          connRes.ok ? null : connRes.error || "BLE-Verbindung fehlgeschlagen.",
          pairedBleDevices[idx].lastRssi ?? null,
        );
      }
      dueForReconnect = planReconnectActions(pairedBleDevices, Date.now());
    }

    savePairedBleDevices();
    return {
      ok: true,
      available,
      reason,
      returned_in_range: reconciled.returnedInRange,
      resolved_macs: reconciled.resolvedMacs,
      due_for_reconnect: dueForReconnect,
      items: pairedBleDevices.map((rec) => ({
        ...rec,
        signal: classifyBleRssi(rec.lastRssi, rec.status),
      })),
    };
  }

  if (process.env.MACROPAD_DISABLE_BG_TIMERS !== "1") {
    bleReconnectBgTimer = setInterval(() => {
      if (bleReconnectCycleInFlight) return;
      const hasDisconnectedBle = pairedBleDevices.some((r) => r.autoReconnect !== false && r.status !== "connected");
      if (!hasDisconnectedBle) return;
      if (process.platform !== "win32" && !detectBleAdapterAvailable().available) return;
      bleReconnectCycleInFlight = true;
      void runBleReconnectCheckCycle({ durationS: 3 })
        .catch(() => undefined)
        .finally(() => {
          bleReconnectCycleInFlight = false;
        });
    }, 30_000);
    bleReconnectBgTimer.unref?.();

    let tickInFlight = false;
    runtimeTickBgTimer = setInterval(() => {
      if (tickInFlight || !runtime.input.hasPendingEvents()) return;
      tickInFlight = true;
      const now = Date.now();
      void (async () => {
        for (const c of runtime.listControllers()) {
          if (usesExplicitClockByController.get(c.id)) continue;
          const dryRun = lastSimDryRunByController.get(c.id) ?? true;
          const res = await runtime.tickController(c.id, now, dryRun);
          if (res.detected.length > 0) {
            const prev = recentTickResolvedByController.get(c.id) || { detected: [], results: [] };
            recentTickResolvedByController.set(c.id, {
              detected: [...prev.detected, ...res.detected],
              results: [...prev.results, ...res.results],
            });
          }
        }
      })()
        .catch(() => undefined)
        .finally(() => {
          tickInFlight = false;
        });
    }, 30);
    runtimeTickBgTimer.unref?.();
  }

  app.post("/api/ble/reconnect/check", async (req: Request, res: Response) => {
    const explicitAdvs = Array.isArray(req.body?.advertisements)
      ? (req.body.advertisements as BleScanAdvertisement[])
      : null;
    const out = await runBleReconnectCheckCycle({
      explicitAdvs,
      adapter: req.body?.adapter ? String(req.body.adapter) : "hci0",
      durationS: Number(req.body?.duration_s) || 3,
    });
    res.json(out);
  });

  app.get("/api/serial/ports", (_req: Request, res: Response) => {
    const detailed = discoverSerialPorts();
    const serial = scanRealSerialPorts();
    const enriched = serial.items.map((item) => {
      const match = detailed.ports.find((p) => p.port.toUpperCase() === item.address.toUpperCase());
      return match
        ? {
            ...item,
            family: match.family,
            vid: match.vid || null,
            pid: match.pid || null,
            by_id: match.by_id || null,
          }
        : item;
    });
    res.json({
      available: serial.available,
      reason: serial.reason || null,
      ports: enriched,
      toolchain: detectFlashToolchain(),
      bridge: serialBridgeState,
    });
  });

  app.get("/api/serial/bridge/status", (_req: Request, res: Response) => {
    res.json(serialBridgeState);
  });

  app.post("/api/serial/bridge/start", async (req: Request, res: Response) => {
    const port = String(req.body?.port || "").trim();
    if (!port) {
      res.status(400).json({ detail: "Bitte einen USB/COM-Port auswählen." });
      return;
    }
    await stopSerialBridge();
    const smarthomeUrl = String(req.body?.smarthome_url || "").trim();
    const pluginKey = String(req.body?.plugin_key || "").trim();
    const st = startWindowsSerialBridge(port, smarthomeUrl, pluginKey);
    res.status(st.supported ? 200 : 501).json(st);
  });

  app.post("/api/serial/bridge/stop", async (_req: Request, res: Response) => {
    await stopSerialBridge();
    res.json(serialBridgeState);
  });

  app.post("/api/esp32/bootstrap", async (_req: Request, res: Response) => {
    try {
      const info = await ensureArduinoCliAndEsp32(["Adafruit NeoPixel"]);
      res.json({ ok: true, bin: info.bin, log: info.setupLog.join("\n"), toolchain: detectFlashToolchain() });
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "ESP32 Flash-Toolchain Setup fehlgeschlagen." });
    }
  });

  app.post("/api/esp32/clear-cache", (_req: Request, res: Response) => {
    const out = clearMacropadBuildCaches(APP_PATHS.dataDir);
    res.json({ ok: true, removed: out.removed, bytes_freed: out.bytesFreed });
  });

  interface MacropadFlashJob {
    id: string;
    controller_id: string;
    port: string;
    tool: string;
    state: "running" | "done" | "error" | "cancelled";
    stage: "setup" | "compile" | "upload" | "done" | "error" | "cancelled";
    pct: number;
    exit_code: number | null;
    msg: string;
    detail?: string;
    log: string;
    includedModules: string[];
  }

  const studioFlashJobs = new Map<string, MacropadFlashJob>();
  const activePortFlashJobs = new Map<string, string>();

  const pruneStudioFlashJobs = () => {
    const doneIds = Array.from(studioFlashJobs.entries())
      .filter(([, j]) => j.state !== "running")
      .map(([id]) => id);
    if (doneIds.length <= 40) return;
    for (const id of doneIds.slice(0, doneIds.length - 40)) {
      studioFlashJobs.delete(id);
    }
  };

  const normalizeFlashPortKey = (port: string) =>
    process.platform === "win32" ? String(port || "").trim().toUpperCase() : String(port || "").trim();

  app.post("/api/macropads/:id/upload", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const saved = projects.get(id);
    let ctrl = normalizeMacropadController(req.body?.controller || saved || {}, id);
    const board = boards[ctrl.board_id];
    if (!board) {
      res.status(404).json({ detail: `Board '${ctrl.board_id}' nicht gefunden.` });
      return;
    }
    const validation = validateMacropadConfig(board, ctrl.variant, ctrl);
    if (!validation.valid) {
      res.status(400).json({ detail: validation.errors[0] || "Ungültige Pin-Konfiguration.", validation });
      return;
    }

    const port = String(req.body?.port || "").trim();
    // Always release USB-Serial Live Bridge before flashing so COM port is free
    if (serialBridgeState.running && (!port || serialBridgeState.port === port)) {
      await stopSerialBridge();
      if (process.platform === "win32") {
        await new Promise((r) => setTimeout(r, 450));
      }
    }

    if (
      isServerTransferAllowed() &&
      ctrl.plugin_connected &&
      !req.body?.device_token &&
      !isValidDeviceToken(ctrl.device_token) &&
      !isValidDeviceToken(saved?.device_token) &&
      ctrl.smarthome_url
    ) {
      try {
        const synced = await syncMacropadWithSmartHome({
          url: ctrl.smarthome_url,
          pluginKey: String(
            req.body?.plugin_key ||
              req.body?.controller?.smarthome_plugin_key ||
              (ctrl as unknown as Record<string, unknown>).smarthome_plugin_key ||
              "",
          ),
          controller: ctrl,
          rotateToken: true,
        });
        if (synced.ok && synced.local_controller) {
          ctrl = synced.local_controller;
        }
      } catch {
        // Best-effort sync before flashing: keep build functional if SmartHome is currently offline
      }
    }

    const serverHost = resolveEsp32ServerHost(req.body?.server_host, ctrl.smarthome_url);
    let serverPort = Number(req.body?.server_port || 0);
    if (!serverPort && ctrl.smarthome_url) {
      try {
        const parsed = new URL(ctrl.smarthome_url);
        serverPort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      } catch {
        // ignore
      }
    }
    const effectivePort = serverPort || 3000;
    const useTls = resolveServerUseTls(req.body?.use_tls, ctrl.smarthome_url, effectivePort);
    const effectiveToken = req.body?.device_token
      ? String(req.body.device_token).trim()
      : isValidDeviceToken(ctrl.device_token)
        ? String(ctrl.device_token).trim()
        : isValidDeviceToken(saved?.device_token)
          ? String(saved?.device_token).trim()
          : undefined;

    const wifiSsid = req.body?.wifi_ssid ? String(req.body.wifi_ssid).trim() : "";
    if (wifiSsid && wifiSsid !== studioState.last_wifi_ssid) {
      studioState.last_wifi_ssid = wifiSsid;
      saveStudioState();
    }

    const effectiveCtrlForUpload = isServerTransferAllowed()
      ? ctrl
      : { ...ctrl, plugin_connected: false, smarthome_url: undefined, device_token: undefined };
    const rawFiles = buildMacropadFirmwareFiles(effectiveCtrlForUpload, {
      board,
      wifiSsid,
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost,
      serverPort: effectivePort,
      useTls,
      deviceToken: isServerTransferAllowed() ? effectiveToken : undefined,
      serviceAuthKey: ensureServiceAuthKey(),
    });
    const autoReconnectByTarget = (ctrl.direct_targets || []).map(
      (t) => (t as unknown as { auto_reconnect?: boolean }).auto_reconnect !== false,
    );
    const files = prepareStudioFirmwareFiles(rawFiles, board.chip, { autoReconnectByTarget });

    const autoInstall = req.body?.auto_install === true;
    const usePio = hasPlatformIoBin();
    const existingArduino = resolveArduinoCliBin();

    if (!usePio && !existingArduino && !autoInstall) {
      res.status(501).json({
        code: "NO_FLASH_TOOLCHAIN",
        detail:
          "Kein lokales ESP32-Flashtool installiert. Starte den Flash mit automatischer Einrichtung oder lade den Sketch (.ino) herunter.",
        includedModules: files.includedModules,
        requiredLibraries: files.requiredLibraries,
        requiredCore: files.requiredCore,
        sketchIno: files.sketchIno,
        platformioIni: files.platformioIni,
        configLine: files.configLine,
      });
      return;
    }

    if (!port) {
      res.status(400).json({ detail: "Bitte einen seriellen USB-Port für den ESP32 auswählen." });
      return;
    }

    const fqbnInfo = usePio && !autoInstall ? { supported: true, fqbn: "" } : resolveEsp32Fqbn(board.chip);
    if (!fqbnInfo.supported) {
      res.status(400).json({ detail: fqbnInfo.reason || "Board wird beim direkten USB-Flash nicht unterstützt." });
      return;
    }

    const portKey = normalizeFlashPortKey(port);
    const existingJobId = activePortFlashJobs.get(portKey);
    if (existingJobId) {
      const existing = studioFlashJobs.get(existingJobId);
      if (existing && existing.state === "running") {
        res.status(409).json({
          code: "PORT_BUSY",
          detail: `Auf Port '${port}' läuft bereits ein Kompilier-/Flash-Vorgang.`,
        });
        return;
      }
      activePortFlashJobs.delete(portKey);
    }

    const neededLibs = files.requiredLibraries.map((l) => l.name);
    const { compileTimeoutMs, uploadTimeoutMs } = resolveMacropadFlashTimeouts();
    const jobId = crypto.randomBytes(6).toString("hex");
    const abortCtrl = new AbortController();

    const job: MacropadFlashJob = {
      id: jobId,
      controller_id: id,
      port,
      tool: usePio && !autoInstall ? "platformio" : "arduino-cli",
      state: "running",
      stage: "setup",
      pct: 5,
      exit_code: null,
      msg: "Richte Flash-Toolchain ein & bereite Kompilierung vor...",
      log: "",
      includedModules: files.includedModules,
    };
    studioFlashJobs.set(jobId, job);
    activePortFlashJobs.set(portKey, jobId);
    activeFlashCancels.set(jobId, () => {
      abortCtrl.abort();
    });

    const appendJobLog = (text: string) => {
      if (!text) return;
      const merged = job.log ? `${job.log}\n${text}` : text;
      job.log = merged.length > 60_000 ? merged.slice(-60_000) : merged;
    };

    const runFlashPipeline = async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp-flash-"));
      let buildCacheDir = "";
      try {
        let tool = "arduino-cli";
        const setupLogs: string[] = [];
        let combinedLog = "";

        if (usePio && !autoInstall) {
          tool = "platformio";
          job.stage = "compile";
          job.pct = 15;
          job.msg = "Kompiliere & übertrage Firmware (PlatformIO)...";
          fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
          fs.writeFileSync(path.join(tmpDir, "platformio.ini"), files.platformioIni, "utf8");
          fs.writeFileSync(path.join(tmpDir, "src", "main.cpp"), files.sketchIno, "utf8");
          writeFirmwareCompanionFiles(path.join(tmpDir, "src"), files.files);
          const pioCacheDir = path.join(APP_PATHS.dataDir, "pio-build-cache", board.chip || "esp32");
          fs.mkdirSync(pioCacheDir, { recursive: true });
          let pioUploadStarted = false;
          const pioLog = await runExec("pio", ["run", "-t", "upload", "--upload-port", port], {
            cwd: tmpDir,
            env: { ...process.env, PLATFORMIO_BUILD_DIR: pioCacheDir },
            timeout: compileTimeoutMs + uploadTimeoutMs,
            timeoutMarker: "FLASH_COMPILE_TIMEOUT",
            signal: abortCtrl.signal,
            onOutput: (chunk) => {
              appendJobLog(chunk.trimEnd());
              if (!pioUploadStarted && /uploading|connecting\.\.\.|writing at 0x/i.test(chunk)) {
                pioUploadStarted = true;
                job.stage = "upload";
                job.pct = 65;
                job.msg = `Übertrage Firmware auf ${port}...`;
              } else if (job.stage === "compile" && job.pct < 58) {
                job.pct = Math.min(58, job.pct + 2);
              } else if (job.stage === "upload" && job.pct < 95) {
                job.pct = Math.min(95, job.pct + 2);
              }
            },
          });
          combinedLog = [...setupLogs, pioLog].filter(Boolean).join("\n");
        } else {
          job.stage = "setup";
          job.pct = 10;
          job.msg = "Prüfe arduino-cli, ESP32-Core & Bibliotheken...";
          const ensured = await ensureArduinoCliAndEsp32(neededLibs, {
            signal: abortCtrl.signal,
            compileTimeoutMs,
            onLog: (line) => {
              appendJobLog(line);
              job.msg = line;
            },
          });
          setupLogs.push(...ensured.setupLog);

          const sketchDir = path.join(tmpDir, "macropad_fw");
          const buildOutDir = path.join(tmpDir, "build");
          const persistentBuildPath = resolveArduinoBuildCacheDir(APP_PATHS.dataDir, fqbnInfo.fqbn);
          buildCacheDir = persistentBuildPath;
          fs.mkdirSync(sketchDir, { recursive: true });
          fs.mkdirSync(buildOutDir, { recursive: true });
          fs.mkdirSync(persistentBuildPath, { recursive: true });
          fs.writeFileSync(path.join(sketchDir, "macropad_fw.ino"), files.sketchIno, "utf8");
          // Inline headers (hal_config.h, ble_drivers.h, protocol_v2.h) are already embedded in macropad_fw.ino;
          // skipping them cuts unnecessary disk writes and Windows Defender scan overhead.
          writeFirmwareCompanionFiles(sketchDir, files.files, [
            "macropad_fw.ino",
            "macropad.ino",
            "main.cpp",
            "platformio.ini",
            "hal_config.h",
            "ble_drivers.h",
            "protocol_v2.h",
          ]);

          const safeJobs = resolveSafeCompileJobs(os.cpus().length);
          job.stage = "compile";
          job.pct = 20;
          job.msg = `Kompiliere ESP32-Firmware (${safeJobs} Worker)...`;
          const compileStartMs = Date.now();
          let lastCompileOutputAt = compileStartMs;
          let lastCompilePhase = `Kompiliere ESP32-Firmware (${safeJobs} Worker)`;
          let lastCompileFile = "";
          let compileLog = "";
          const onCompileOutput = (chunk: string) => {
            lastCompileOutputAt = Date.now();
            appendJobLog(chunk.trimEnd());
            const srcMatch = chunk.match(/([^\\/\s"']+\.(?:ino|cpp|c|S|a|elf|bin))\b/i);
            if (srcMatch) {
              lastCompileFile = srcMatch[1].slice(0, 48);
            }
            if (/compiling sketch|kompiliere sketch|detecting libraries|bibliothek/i.test(chunk)) {
              lastCompilePhase = /detecting libraries|bibliothek/i.test(chunk) ? "Prüfe Bibliotheken" : "Kompiliere Sketch";
              job.msg = `${lastCompilePhase}...`;
              job.pct = Math.max(job.pct, /detecting libraries/i.test(chunk) ? 24 : 28);
            } else if (/compiling libraries|using library|benutzte bibliothek/i.test(chunk)) {
              lastCompilePhase = "Kompiliere Bibliotheken";
              job.msg = lastCompileFile ? `${lastCompilePhase}: ${lastCompileFile}` : `${lastCompilePhase}...`;
              job.pct = Math.max(job.pct, 40);
            } else if (/compiling core|using core|verwendete plattform/i.test(chunk)) {
              lastCompilePhase = "Kompiliere ESP32-Core";
              job.msg = lastCompileFile ? `${lastCompilePhase}: ${lastCompileFile}` : `${lastCompilePhase}...`;
              job.pct = Math.max(job.pct, 50);
            } else if (/linking everything|verlinke|esptool|elf2bin/i.test(chunk)) {
              lastCompilePhase = "Verlinke Firmware";
              job.msg = `${lastCompilePhase}...`;
              job.pct = Math.max(job.pct, 58);
            } else if (/sketch uses|der sketch verwendet|global variables|globale variablen/i.test(chunk)) {
              lastCompilePhase = "Kompilierung abgeschlossen – bereite Upload vor";
              job.msg = `${lastCompilePhase}...`;
              job.pct = Math.max(job.pct, 62);
            } else if (job.pct < 59) {
              job.pct = Math.min(59, job.pct + 1);
            }
          };
          const compileHeartbeat = setInterval(() => {
            if (abortCtrl.signal.aborted || job.state !== "running" || job.stage !== "compile") return;
            const nowMs = Date.now();
            const elapsedSec = Math.max(1, Math.round((nowMs - compileStartMs) / 1000));
            const idleSec = Math.max(0, Math.round((nowMs - lastCompileOutputAt) / 1000));
            if (idleSec < 15 && job.pct < 58) job.pct = Math.min(58, job.pct + 1);
            const filePart = lastCompileFile ? ` · ${lastCompileFile}` : "";
            if (idleSec >= 30) {
              job.msg = `${lastCompilePhase}${filePart} (${elapsedSec} s · keine neue Ausgabe seit ${idleSec} s)`;
            } else {
              job.msg = `${lastCompilePhase}${filePart} (${elapsedSec} s)`;
            }
          }, 2500);
          compileHeartbeat.unref?.();
          const runArduinoCompileAttempt = (useJobsFlag: boolean) => {
            const args = buildArduinoCompileArgs({
              fqbn: fqbnInfo.fqbn,
              outputDir: buildOutDir,
              sketchDir,
              buildPath: persistentBuildPath,
              jobs: safeJobs,
            });
            const finalArgs = useJobsFlag
              ? args
              : args.filter((a, idx) => a !== "--jobs" && args[idx - 1] !== "--jobs");
            return runExec(ensured.bin, finalArgs, {
              cwd: sketchDir,
              timeout: compileTimeoutMs,
              timeoutMarker: "FLASH_COMPILE_TIMEOUT",
              signal: abortCtrl.signal,
              onOutput: onCompileOutput,
            });
          };
          try {
            compileLog = await runArduinoCompileAttempt(true);
          } catch (compileErr) {
            if (compileErr instanceof FlashCancelledError || abortCtrl.signal.aborted) {
              throw compileErr;
            }
            const rawCompileErr = compileErr instanceof Error ? compileErr.message : String(compileErr);
            if (/unknown flag.*--jobs/i.test(rawCompileErr)) {
              appendJobLog("Hinweis: Älteres arduino-cli erkannt – wiederhole Kompilierung ohne --jobs...");
              job.msg = "Wiederhole Kompilierung (Kompatibilitätsmodus)...";
              job.pct = Math.max(job.pct, 22);
              compileLog = await runArduinoCompileAttempt(false);
            } else if (shouldResetArduinoBuildCache(rawCompileErr)) {
              appendJobLog("Hinweis: Build-Cache veraltet/beschädigt – starte sauberen Neu-Build...");
              job.msg = "Leere Build-Cache & kompiliere neu...";
              job.pct = Math.max(job.pct, 22);
              try {
                fs.rmSync(persistentBuildPath, { recursive: true, force: true });
                fs.mkdirSync(persistentBuildPath, { recursive: true });
              } catch {
                // ignore cache reset errors
              }
              compileLog = await runArduinoCompileAttempt(true);
            } else {
              throw compileErr;
            }
          } finally {
            clearInterval(compileHeartbeat);
          }

          job.stage = "upload";
          job.pct = 65;
          job.msg = `Übertrage Firmware auf ${port}...`;
          const onUploadOutput = (chunk: string) => {
            appendJobLog(chunk.trimEnd());
            const pctMatch = chunk.match(/\((\d{1,3})\s*%\)/);
            if (pctMatch) {
              const devPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
              job.pct = Math.min(98, Math.round(65 + (devPct / 100) * 33));
              job.msg = `Übertrage Firmware auf ${port} (${devPct}%)...`;
            } else if (/connecting/i.test(chunk)) {
              job.msg = `Verbinde mit ESP32 auf ${port} (ggf. BOOT kurz halten)...`;
            } else if (job.pct < 95) {
              job.pct = Math.min(95, job.pct + 2);
            }
          };

          let uploadLog = "";
          try {
            uploadLog = await runExec(
              ensured.bin,
              buildArduinoUploadArgs({ fqbn: fqbnInfo.fqbn, port, inputDir: buildOutDir }),
              {
                cwd: sketchDir,
                timeout: uploadTimeoutMs,
                timeoutMarker: "FLASH_UPLOAD_TIMEOUT",
                signal: abortCtrl.signal,
                onOutput: onUploadOutput,
              },
            );
          } catch (uploadErr) {
            if (uploadErr instanceof FlashCancelledError || abortCtrl.signal.aborted) {
              throw uploadErr;
            }
            const rawUploadErr = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
            if (!shouldRetryUploadAtLowerBaud(rawUploadErr)) {
              throw uploadErr;
            }
            const retryMsg = `Upload auf ${port} fehlgeschlagen – versuche automatisch 115200 Baud (USB-A kompatibel)...`;
            appendJobLog(retryMsg);
            job.msg = retryMsg;
            job.pct = 68;
            uploadLog = await runExec(
              ensured.bin,
              buildArduinoUploadArgs({ fqbn: fqbnInfo.fqbn, port, inputDir: buildOutDir, uploadSpeed: 115200 }),
              {
                cwd: sketchDir,
                timeout: uploadTimeoutMs,
                timeoutMarker: "FLASH_UPLOAD_TIMEOUT",
                signal: abortCtrl.signal,
                onOutput: onUploadOutput,
              },
            );
          }
          combinedLog = [...setupLogs, compileLog, uploadLog].filter(Boolean).join("\n");
        }

        job.tool = tool;
        job.state = "done";
        job.stage = "done";
        job.pct = 100;
        job.exit_code = 0;
        job.msg = "Firmware erfolgreich übertragen!";
        job.log = combinedLog || job.log;

        // Auto-start USB-Serial live bridge on Windows after flashing Option 2 (raw_events) firmware
        const usesRawMode =
          ctrl.execution_mode === "raw_events" ||
          (ctrl.profiles || []).some((p) => p.execution_mode === "raw_events");
        if (process.platform === "win32" && usesRawMode && port) {
          setTimeout(() => {
            if (!serialBridgeState.running && laptopService.getStatus().running) {
              const pluginKey = String(
                (ctrl as unknown as Record<string, unknown>).smarthome_plugin_key || "",
              );
              startWindowsSerialBridge(
                port,
                isServerTransferAllowed() ? ctrl.smarthome_url || "" : "",
                isServerTransferAllowed() ? pluginKey : "",
              );
            }
          }, 1200).unref?.();
        }
      } catch (err) {
        if (err instanceof FlashCancelledError || abortCtrl.signal.aborted || job.state === "cancelled") {
          job.state = "cancelled";
          job.stage = "cancelled";
          job.exit_code = 0;
          job.msg = "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
          if (err instanceof FlashCancelledError && err.combinedLog) {
            job.log = err.combinedLog;
          }
          return;
        }
        const raw = err instanceof Error ? err.message : "Upload auf ESP32 fehlgeschlagen.";
        if (buildCacheDir && shouldResetArduinoBuildCache(raw)) {
          try {
            fs.rmSync(buildCacheDir, { recursive: true, force: true });
          } catch {
            // ignore cache reset errors
          }
        }
        const failedStageLabel =
          job.stage === "compile"
            ? "Kompilierung"
            : job.stage === "upload"
              ? "USB-Upload"
              : "Vorbereitung";
        job.state = "error";
        job.stage = "error";
        job.exit_code = 1;
        const formatted = formatFlashError(raw);
        job.detail = formatted.startsWith("Fehler") ? formatted : `Fehler bei ${Math.round(job.pct)}% (${failedStageLabel}): ${formatted}`;
        job.msg = job.detail;
        job.log = stripAnsiCodes(raw);
      } finally {
        if (activePortFlashJobs.get(portKey) === jobId) {
          activePortFlashJobs.delete(portKey);
        }
        activeFlashCancels.delete(jobId);
        pruneStudioFlashJobs();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    };

    const useAsyncJob = req.body?.async === true;
    const jobPromise = runFlashPipeline();

    if (useAsyncJob) {
      void jobPromise;
      res.json({ ok: true, job: jobId });
      return;
    }

    await jobPromise;
    if (job.state === "cancelled") {
      res.json({
        ok: false,
        cancelled: true,
        exit_code: 0,
        job: jobId,
        port,
        detail: job.msg,
        log: job.log,
        includedModules: files.includedModules,
      });
      return;
    }
    if (job.state === "error") {
      res.status(500).json({
        detail: job.detail || job.msg,
        raw_log: job.log,
        exit_code: job.exit_code ?? 1,
      });
      return;
    }
    res.json({
      ok: true,
      exit_code: 0,
      tool: job.tool,
      port,
      log: job.log,
      includedModules: files.includedModules,
    });
  });

  app.get("/api/macropads/flash-jobs/:jobId", (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    const job = studioFlashJobs.get(String(req.params.jobId || ""));
    if (!job) {
      res.status(404).json({ detail: "Flash-Job nicht gefunden." });
      return;
    }
    res.json(job);
  });

  app.post("/api/macropads/flash-jobs/:jobId/cancel", (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || "");
    const job = studioFlashJobs.get(jobId);
    if (!job) {
      res.status(404).json({ detail: "Flash-Job nicht gefunden." });
      return;
    }
    if (job.state === "running") {
      job.state = "cancelled";
      job.stage = "cancelled";
      job.exit_code = 0;
      job.msg = "Kompilier-/Flash-Vorgang wird abgebrochen (Exit-Code 0)...";
      activeFlashCancels.get(jobId)?.();
    }
    res.json({ ok: true, cancelled: true, exit_code: 0, job });
  });

  // --- Server-Side Proxy for SmartHome Plugin Communication (avoids browser CORS issues) ---
  function normalizeBaseUrl(raw: unknown): string {
    const s = String(raw || "").trim().replace(/\/+$/, "");
    if (!s) throw new Error("Bitte eine gültige SmartHome-Server-URL eingeben (z. B. http://127.0.0.1:3000).");
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new Error("Nur http:// oder https:// URLs werden unterstützt.");
    }
    return u.origin;
  }

  app.post("/api/smarthome/connect", async (req: Request, res: Response) => {
    if (!isServerTransferAllowed()) {
      res.status(403).json({
        ok: false,
        blocked: true,
        code: "SERVER_TRANSFER_DISABLED",
        detail: "Datenübertragung zum Server ist deaktiviert. Es werden keine Daten gesendet.",
      });
      return;
    }
    try {
      const baseUrl = normalizeBaseUrl(req.body?.url);
      const pluginKey = String(req.body?.pluginKey || "").trim();

      const authRes = await fetch(`${baseUrl}/api/auth/config`);
      if (!authRes.ok) {
        res.status(502).json({ detail: `SmartHome-Server antwortet nicht (${authRes.status}).` });
        return;
      }
      const authJson = (await authRes.json()) as {
        instanceMode?: string;
        features?: { macropad_plugin?: boolean };
      };
      if (!authJson.features?.macropad_plugin) {
        res.status(403).json({
          code: "MACROPAD_PLUGIN_DISABLED",
          detail:
            "Das Macropad-Plugin ist auf diesem SmartHome-Server aktuell deaktiviert. Aktiviere es in SmartHome unter Verwaltung → Bündel & Geräte → Optionale Erweiterungen.",
        });
        return;
      }

      const headers: Record<string, string> = {};
      if (pluginKey) headers["X-Macropad-Plugin-Key"] = pluginKey;
      const statusRes = await fetch(`${baseUrl}/api/plugins/macropad/status`, { headers });
      const statusData = (await statusRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (!statusRes.ok) {
        if (statusRes.status === 401 && req.body?.allowPairingRequest !== false) {
          const pairRes = await fetch(`${baseUrl}/api/plugins/macropad/pairing-request`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: String(req.body?.name || "Macropad Studio").slice(0, 60),
              controller_id: String(req.body?.controller_id || "").slice(0, 80),
              board_id: String(req.body?.board_id || "").slice(0, 60),
              token_supplied: Boolean(pluginKey),
            }),
          });
          const pairData = (await pairRes.json().catch(() => ({}))) as Record<string, unknown>;
          if (pairRes.ok && pairData.request_id && pairData.pairing_secret) {
            res.status(202).json({
              ok: false,
              pending_approval: true,
              request_id: pairData.request_id,
              pairing_secret: pairData.pairing_secret,
              url: baseUrl,
              detail:
                String(pairData.message || "") ||
                "Anfrage an die SmartHome-Website gesendet. Bitte dort als Administrator auf „Annehmen“ klicken.",
            });
            return;
          }
        }
        res.status(statusRes.status).json({
          code: statusData.code || "PLUGIN_ERROR",
          detail: statusData.detail || `Verbindung abgelehnt (${statusRes.status}).`,
        });
        return;
      }

      const targetsRes = await fetch(`${baseUrl}/api/plugins/macropad/targets`, { headers });
      const targetsData = (await targetsRes.json().catch(() => ({}))) as Record<string, unknown>;
      res.json({
        ok: true,
        url: baseUrl,
        status: statusData,
        targets: targetsData,
      });
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : "SmartHome-Server nicht erreichbar." });
    }
  });

  app.post("/api/smarthome/pairing-status", async (req: Request, res: Response) => {
    if (!isServerTransferAllowed()) {
      res.status(403).json({
        ok: false,
        blocked: true,
        code: "SERVER_TRANSFER_DISABLED",
        detail: "Datenübertragung zum Server ist deaktiviert.",
      });
      return;
    }
    try {
      const baseUrl = normalizeBaseUrl(req.body?.url);
      const reqId = String(req.body?.request_id || "").trim();
      const pairingSecret = String(req.body?.pairing_secret || "").trim();
      if (!reqId || !pairingSecret) {
        res.status(400).json({ detail: "request_id und pairing_secret erforderlich." });
        return;
      }
      const stRes = await fetch(`${baseUrl}/api/plugins/macropad/pairing-status/${encodeURIComponent(reqId)}`, {
        headers: { "X-Pairing-Secret": pairingSecret },
      });
      const stData = (await stRes.json().catch(() => ({}))) as Record<string, unknown>;
      res.status(stRes.status).json(stData);
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : "SmartHome-Server nicht erreichbar." });
    }
  });

  async function syncMacropadWithSmartHome(params: {
    url: unknown;
    pluginKey?: string;
    controller: Partial<MacropadController>;
    groupId?: unknown;
    rotateToken?: boolean;
    persist?: boolean;
  }): Promise<{
    ok: boolean;
    status: number;
    data: {
      detail?: string;
      controller?: MacropadController;
      device?: { id: number };
      device_token?: string | null;
    };
    local_controller?: MacropadController;
  }> {
    if (!isServerTransferAllowed()) {
      return {
        ok: false,
        status: 403,
        data: { detail: "Datenübertragung zum Server ist deaktiviert. Es werden keine Daten gesendet." },
      };
    }
    const baseUrl = normalizeBaseUrl(params.url);
    const pluginKey = String(params.pluginKey || "").trim();
    const ctrlId = String(params.controller?.id || "");
    const existing = projects.get(ctrlId);
    const norm = normalizeMacropadController({
      ...existing,
      ...params.controller,
      ...(!isValidDeviceToken(params.controller?.device_token) && isValidDeviceToken(existing?.device_token)
        ? { device_token: existing?.device_token }
        : {}),
      smarthome_url: baseUrl,
    });
    const shouldRotate = Boolean(params.rotateToken) || !isValidDeviceToken(norm.device_token);
    const syncRes = await fetch(`${baseUrl}/api/plugins/macropad/controllers/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(pluginKey ? { "X-Macropad-Plugin-Key": pluginKey } : {}),
      },
      body: JSON.stringify({
        controller: { ...norm, device_token: undefined },
        group_id: params.groupId,
        rotate_token: shouldRotate,
      }),
    });
    const data = (await syncRes.json().catch(() => ({}))) as {
      detail?: string;
      controller?: MacropadController;
      device?: { id: number };
      device_token?: string | null;
    };
    if (!syncRes.ok) {
      return { ok: false, status: syncRes.status, data };
    }
    if (data.controller?.smarthome_device_id) {
      norm.smarthome_device_id = data.controller.smarthome_device_id;
    } else if (data.device?.id) {
      norm.smarthome_device_id = data.device.id;
    }
    if (data.device_token) {
      norm.device_token = data.device_token;
    }
    norm.plugin_connected = true;
    norm.last_sync_at = new Date().toISOString();
    if (params.persist !== false) {
      projects.set(norm.id, norm);
      saveProjects();
    }
    return { ok: true, status: syncRes.status, data, local_controller: norm };
  }

  app.post("/api/smarthome/sync", async (req: Request, res: Response) => {
    try {
      const ctrlInput = req.body?.controller;
      if (!ctrlInput?.id) {
        res.status(400).json({ detail: "Controller-Daten fehlen." });
        return;
      }
      const synced = await syncMacropadWithSmartHome({
        url: req.body?.url,
        pluginKey: String(req.body?.pluginKey || "").trim(),
        controller: ctrlInput,
        groupId: req.body?.group_id,
        rotateToken: Boolean(req.body?.rotate_token),
        persist: req.body?.persist !== false,
      });
      if (!synced.ok) {
        res.status(synced.status).json(synced.data);
        return;
      }
      res.json({ ...synced.data, local_controller: synced.local_controller });
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : "Synchronisierung fehlgeschlagen." });
    }
  });

  app.post("/api/smarthome/trigger", async (req: Request, res: Response) => {
    if (!isServerTransferAllowed()) {
      res.status(403).json({
        ok: false,
        blocked: true,
        code: "SERVER_TRANSFER_DISABLED",
        detail: "Datenübertragung zum Server ist deaktiviert. Es werden keine Daten gesendet.",
      });
      return;
    }
    try {
      const baseUrl = normalizeBaseUrl(req.body?.url);
      const pluginKey = String(req.body?.pluginKey || "").trim();
      const controllerId = String(req.body?.controller_id || "");
      const trigRes = await fetch(
        `${baseUrl}/api/plugins/macropad/controllers/${encodeURIComponent(controllerId)}/trigger`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(pluginKey ? { "X-Macropad-Plugin-Key": pluginKey } : {}),
          },
          body: JSON.stringify({
            control_id: req.body?.control_id,
            trigger: req.body?.trigger,
            steps: req.body?.steps ?? 1,
          }),
        },
      );
      const data = await trigRes.json().catch(() => ({}));
      res.status(trigRes.status).json(data);
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : "Live-Test fehlgeschlagen." });
    }
  });

  // --- Runtime, Simulation, Flows, Variables, LED Frames & Diagnostics ---
  app.get("/api/runtime/state", (_req: Request, res: Response) => {
    const controllers = runtime.listControllers().map((c) => ({
      id: c.id,
      name: c.name,
      active_profile: c.active_profile,
      active_encoder_mode: c.active_encoder_mode,
      active_layers: runtime.getActiveLayers(c.id),
      health: runtime.getHealth(c.id),
      variables: c.variables || [],
      dry_run_targets: runtime.snapshotDryRunState(c),
    }));
    res.json({
      controllers,
      runs: runtime.listMacroRuns().slice(0, 20),
      recent_runs: runtime.listRecentRuns(20),
      history: runtime.getHistory(40),
      errors: runtime.getErrors(25),
      commands: runtime.getCommands(40),
    });
  });

  app.get("/api/runtime/stream", (req: Request, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const send = (payload: unknown) => {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // Ignore broken pipe
      }
    };

    send({
      type: "connected",
      at: new Date().toISOString(),
      running: runtime.getRunningMacroCount(),
      service_running: laptopService.getStatus().running,
      revision: serviceRevision,
    });
    serviceSseSenders.add(send);
    serviceSseResponses.add(res);
    const unsubscribe = runtime.subscribeEvents((ev) => send(ev));
    const keepAlive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);

    req.on("close", () => {
      clearInterval(keepAlive);
      serviceSseSenders.delete(send);
      serviceSseResponses.delete(res);
      unsubscribe();
      res.end();
    });
  });

  app.get("/api/runtime/history", (_req: Request, res: Response) => {
    res.json({ history: runtime.getHistory(120) });
  });

  app.get("/api/runtime/errors", (_req: Request, res: Response) => {
    res.json({ errors: runtime.getErrors(80) });
  });

  app.get("/api/runtime/commands", (_req: Request, res: Response) => {
    res.json({ commands: runtime.getCommands(80) });
  });

  app.post("/api/runtime/macro/:runId/control", (req: Request, res: Response) => {
    const runId = String(req.params.runId);
    const cmd = String(req.body?.command || "").trim();
    if (cmd !== "pause" && cmd !== "resume" && cmd !== "stop") {
      res.status(400).json({ detail: "Ungültiger Steuerbefehl (pause | resume | stop)." });
      return;
    }
    const status = runtime.controlMacroRun(runId, cmd);
    if (!status) {
      res.status(404).json({ detail: "Makro-Lauf nicht gefunden." });
      return;
    }
    res.json({ ok: true, run: status });
  });

  app.post("/api/macropads/:id/simulate/input", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (req.body?.controller) {
      const prevCtrl = runtime.getController(id);
      if (!savedBaselineProfileByController.has(id)) {
        savedBaselineProfileByController.set(
          id,
          projects.get(id)?.active_profile ?? Number(req.body.controller?.active_profile ?? 0),
        );
      }
      const preserveRuntime = Boolean(req.body?.preserve_runtime_state && prevCtrl);
      const mergedInput = preserveRuntime && prevCtrl
        ? {
            ...projects.get(id),
            ...req.body.controller,
            id,
            active_profile: prevCtrl.active_profile,
            active_layer: prevCtrl.active_layer,
            active_encoder_mode: prevCtrl.active_encoder_mode,
            runtime_flags: prevCtrl.runtime_flags,
            active_direct_target_id: prevCtrl.active_direct_target_id,
            active_smarthome_bundle_id: prevCtrl.active_smarthome_bundle_id,
            layers_config: prevCtrl.layers_config,
          }
        : { ...projects.get(id), ...req.body.controller, id };
      const updated = normalizeMacropadController(mergedInput, id);
      projects.set(id, updated);
      runtime.registerController(updated);
    }
    const ctrl = runtime.getController(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    if (!savedBaselineProfileByController.has(id)) {
      savedBaselineProfileByController.set(id, ctrl.active_profile ?? 0);
    }
    try {
      const controlId = String(req.body?.control_id || ctrl.controls[0]?.id || "");
      const kind = String(req.body?.kind || "click") as Parameters<typeof runtime.simulatePhysicalInput>[0]["kind"];
      const dryRun = req.body?.dry_run !== false;
      const hasExplicitNow = req.body?.now_ms !== undefined;
      usesExplicitClockByController.set(id, hasExplicitNow);
      lastSimDryRunByController.set(id, dryRun);
      recentTickResolvedByController.delete(id);
      const nowMs = hasExplicitNow ? Number(req.body.now_ms) : Date.now();
      const sim = await runtime.simulatePhysicalInput({
        controllerId: id,
        controlId,
        kind,
        nowMs,
        dryRun,
      });
      const h = runtime.getHealth(id);
      res.json({
        ok: true,
        ...sim,
        active_profile: ctrl.active_profile,
        active_layer: ctrl.active_layer,
        active_encoder_mode: ctrl.active_encoder_mode,
        dry_run: dryRun,
        dry_run_targets: runtime.snapshotDryRunState(ctrl),
        led_frame: runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, nowMs),
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Simulation fehlgeschlagen." });
    }
  });

  app.post("/api/macropads/:id/simulate/tick", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (req.body?.controller) {
      const prevCtrl = runtime.getController(id);
      const preserveRuntime = Boolean(req.body?.preserve_runtime_state && prevCtrl);
      const mergedInput = preserveRuntime && prevCtrl
        ? {
            ...projects.get(id),
            ...req.body.controller,
            id,
            active_profile: prevCtrl.active_profile,
            active_layer: prevCtrl.active_layer,
            active_encoder_mode: prevCtrl.active_encoder_mode,
            runtime_flags: prevCtrl.runtime_flags,
            active_direct_target_id: prevCtrl.active_direct_target_id,
            active_smarthome_bundle_id: prevCtrl.active_smarthome_bundle_id,
            layers_config: prevCtrl.layers_config,
          }
        : { ...projects.get(id), ...req.body.controller, id };
      const updated = normalizeMacropadController(mergedInput, id);
      projects.set(id, updated);
      runtime.registerController(updated);
    }
    const ctrl = runtime.getController(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const hasExplicitNow = req.body?.now_ms !== undefined;
    const nowMs = hasExplicitNow ? Number(req.body.now_ms) : Date.now();
    const dryRun = req.body?.dry_run !== undefined ? req.body.dry_run !== false : (lastSimDryRunByController.get(id) ?? true);
    const pendingBg = !hasExplicitNow ? recentTickResolvedByController.get(id) : undefined;
    recentTickResolvedByController.delete(id);
    const ticked = await runtime.tickController(id, nowMs, dryRun);
    const detected = [...(pendingBg?.detected || []), ...ticked.detected];
    const results = [...(pendingBg?.results || []), ...ticked.results];
    const h = runtime.getHealth(id);
    res.json({
      ok: true,
      detected,
      results,
      active_profile: ctrl.active_profile,
      active_layer: ctrl.active_layer,
      active_encoder_mode: ctrl.active_encoder_mode,
      dry_run: dryRun,
      dry_run_targets: runtime.snapshotDryRunState(ctrl),
      led_frame: runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, nowMs),
    });
  });

  app.post("/api/macropads/:id/simulate/reset", (req: Request, res: Response) => {
    runtime.resetDryRunOverlay();
    const id = String(req.params.id);
    lastSimDryRunByController.delete(id);
    usesExplicitClockByController.delete(id);
    recentTickResolvedByController.delete(id);
    runtime.input.resetController(id);
    const ctrl = runtime.getController(id) || projects.get(id);
    if (ctrl) {
      const baseProf = savedBaselineProfileByController.get(id);
      if (baseProf !== undefined) {
        switchMacropadProfile(ctrl, baseProf);
        const proj = projects.get(id);
        if (proj && proj !== ctrl) switchMacropadProfile(proj, baseProf);
      }
      runtime.registerController(ctrl);
    }
    const h = runtime.getHealth(id);
    res.json({
      ok: true,
      active_profile: ctrl?.active_profile ?? 0,
      led_frame: ctrl ? runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, Date.now()) : null,
    });
  });

  app.post("/api/macropads/:id/macros/:bindingId/test", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (req.body?.controller) {
      const updated = normalizeMacropadController({ ...projects.get(id), ...req.body.controller, id }, id);
      projects.set(id, updated);
      runtime.registerController(updated);
    }
    const ctrl = runtime.getController(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const bindingId = String(req.params.bindingId);
    let foundControlId = String(req.body?.control_id || "");
    let binding = req.body?.binding;
    if (!binding) {
      for (const c of ctrl.controls) {
        const match = (c.bindings || []).find((b) => b.id === bindingId);
        if (match) {
          binding = match;
          foundControlId = c.id;
          break;
        }
      }
    }
    if (!binding) {
      res.status(404).json({ detail: "Makro / Bindung nicht gefunden." });
      return;
    }
    const dryRun = req.body?.dry_run !== false;
    const run = await runtime.executeBindingRun({
      controllerId: id,
      controlId: foundControlId || "direct_test",
      binding,
      steps: Number(req.body?.steps ?? 1),
      dryRun,
    });
    res.json({ ok: run.status !== "failed", run, dry_run_targets: runtime.snapshotDryRunState(ctrl) });
  });

  app.get("/api/macropads/:id/led-frame", (req: Request, res: Response) => {
    const id = String(req.params.id);
    const ctrl = runtime.getController(id) || projects.get(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    const atMs = req.query.at_ms !== undefined ? Number(req.query.at_ms) : Date.now();
    const h = runtime.getHealth(id);
    res.json(runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, Number.isFinite(atMs) ? atMs : Date.now()));
  });

  app.get("/api/system/presets", (_req: Request, res: Response) => {
    res.json({ desktop: isDesktop, presets: SAFE_SYSTEM_PRESETS });
  });

  app.post("/api/system/launch", async (req: Request, res: Response) => {
    const preset = String(req.body?.preset || "").trim();
    const args = Array.isArray(req.body?.args) ? req.body.args.map(String) : undefined;
    if (!isDesktop) {
      res.status(403).json({ detail: "System-Programmstart ist nur in der lokalen Desktop-Anwendung verfügbar." });
      return;
    }
    if (!isAllowedSystemPreset(preset)) {
      res.status(400).json({ detail: `Nicht erlaubtes System-Preset: '${preset}'.` });
      return;
    }
    const result = await launchSafeDesktopPreset(preset, args, isDesktop, APP_PATHS.dataDir);
    res.status(result.ok ? 200 : 500).json(result);
  });

  // --- Global Studio Settings (synced conceptually with SmartHome Website menu) ---
  app.get("/api/settings", (_req: Request, res: Response) => {
    res.json({
      server_transfer_enabled: isServerTransferAllowed(),
      background_service_enabled: laptopService.getStatus().running,
      default_execution_mode: studioState.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
    });
  });

  app.put("/api/settings", async (req: Request, res: Response) => {
    if (req.body?.server_transfer_enabled !== undefined) {
      studioState.server_transfer_enabled = Boolean(req.body.server_transfer_enabled);
      if (!studioState.server_transfer_enabled && serialBridgeState.running) {
        const port = serialBridgeState.port;
        await stopSerialBridge();
        if (port && laptopService.getStatus().running) {
          startWindowsSerialBridge(port, "", "");
        }
      }
    }
    if (req.body?.default_execution_mode === "mcu_local" || req.body?.default_execution_mode === "raw_events") {
      studioState.default_execution_mode = req.body.default_execution_mode;
    }
    if (req.body?.background_service_enabled !== undefined) {
      if (req.body.background_service_enabled) laptopService.start();
      else {
        laptopService.stop();
        await stopSerialBridge();
      }
    }
    saveStudioState();
    const payload = {
      ok: true,
      server_transfer_enabled: isServerTransferAllowed(),
      background_service_enabled: laptopService.getStatus().running,
      default_execution_mode: studioState.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
    };
    broadcastServiceEvent({ type: "settings_updated", ...payload });
    res.json(payload);
  });

  // --- Laptop Background Service (raw event -> local & SmartHome commands, per-app volume) ---
  app.post("/api/service/auth-key/rotate", async (_req: Request, res: Response) => {
    studioState.service_auth_key = crypto.randomBytes(32).toString("hex");
    saveStudioState();
    const prevPort = serialBridgeState.running ? serialBridgeState.port : "";
    if (prevPort) {
      await stopSerialBridge();
      startWindowsSerialBridge(prevPort, lastBridgeSmartHomeUrl, lastBridgePluginKey);
    }
    const fingerprint = getServiceAuthKeyFingerprint();
    broadcastServiceEvent({
      type: "service_auth_key_rotated",
      fingerprint,
    });
    res.json({
      ok: true,
      service_auth_key_configured: true,
      service_auth_key_fingerprint: fingerprint,
      hint: "Bitte Macropad neu flashen, damit es den neuen Auth-Key beim Einstecken sendet.",
    });
  });

  app.get("/api/service/status", (_req: Request, res: Response) => {
    ensureServiceAuthKey();
    const firstId = Array.from(projects.keys())[0] || null;
    res.json({
      ...laptopService.getStatus(),
      desktop: isDesktop,
      server_transfer_enabled: isServerTransferAllowed(),
      default_execution_mode: studioState.default_execution_mode === "raw_events" ? "raw_events" : "mcu_local",
      bridge_running: serialBridgeState.running,
      bridge_supported: serialBridgeState.supported,
      bridge_port: serialBridgeState.port,
      bridge_authenticated: serialBridgeState.authenticated,
      bridge_auth_required: serialBridgeState.auth_required,
      bridge_auth_attempts: serialBridgeState.auth_attempts,
      bridge_lines_seen: serialBridgeState.lines_seen,
      bridge_auth_seen: serialBridgeState.auth_seen,
      bridge_dtr_enabled: serialBridgeState.dtr_enabled,
      bridge_error: serialBridgeState.error,
      bridge_last_event: serialBridgeState.last_event,
      service_auth_key_configured: true,
      service_auth_key_fingerprint: getServiceAuthKeyFingerprint(),
      known_apps: KNOWN_AUDIO_APP_SUGGESTIONS,
      active_controller_id: firstId,
      revision: serviceRevision,
    });
  });

  app.get("/api/service/presets", (_req: Request, res: Response) => {
    res.json({
      encoder_presets: ENCODER_PRESETS,
      known_apps: KNOWN_AUDIO_APP_SUGGESTIONS,
    });
  });

  app.post("/api/service/sync", (_req: Request, res: Response) => {
    runtime.syncControllers(Array.from(projects.values()));
    broadcastServiceEvent({ type: "service_synced" });
    res.json({
      ok: true,
      revision: serviceRevision,
      running: laptopService.getStatus().running,
      projects: projects.size,
      updated_at: new Date().toISOString(),
    });
  });

  app.post("/api/service/start", (_req: Request, res: Response) => {
    const st = laptopService.start();
    broadcastServiceEvent({ type: "service_status", running: st.running });
    res.json(st);
  });

  app.post("/api/service/stop", async (_req: Request, res: Response) => {
    const st = laptopService.stop();
    await stopSerialBridge();
    broadcastServiceEvent({ type: "service_status", running: st.running });
    res.json(st);
  });

  app.post("/api/service/event", async (req: Request, res: Response) => {
    const out = await laptopService.processRawEvent(req.body);
    res.status(out.ok ? 200 : out.skipped ? 409 : 400).json(out);
  });

  app.get("/api/service/audio-apps", async (_req: Request, res: Response) => {
    const active = isDesktop ? await listActiveAudioApps() : [];
    res.json({
      active,
      suggestions: KNOWN_AUDIO_APP_SUGGESTIONS,
    });
  });

  app.post("/api/service/app-volume", async (req: Request, res: Response) => {
    const appName = String(req.body?.app_name || req.body?.appName || "").trim();
    if (!appName) {
      res.status(400).json({ ok: false, message: "Bitte einen App-Namen angeben." });
      return;
    }
    const delta = req.body?.delta !== undefined ? Number(req.body.delta) : undefined;
    const percent = req.body?.percent !== undefined ? Number(req.body.percent) : undefined;
    const mute = req.body?.mute === true ? true : undefined;
    const result = await executeAppVolumeControl(
      { appName, delta, percent, mute },
      { allowSystemExec: isDesktop },
    );
    res.status(result.ok ? 200 : 400).json(result);
  });

  const sendPackagedAsset = (res: Response, filePath: string, contentType: string, label: string) => {
    try {
      const content = fs.readFileSync(filePath);
      res.setHeader("Content-Type", contentType);
      res.send(content);
    } catch {
      res.status(404).json({ ok: false, detail: `${label} nicht gefunden.` });
    }
  };

  app.get("/service", (_req: Request, res: Response) => {
    sendPackagedAsset(
      res,
      path.join(APP_PATHS.publicDir, "service.html"),
      "text/html; charset=utf-8",
      "service.html",
    );
  });

  app.get("/tokens.css", (_req: Request, res: Response) => {
    const tokensPath = APP_PATHS.isPackaged
      ? path.join(APP_PATHS.publicDir, "tokens.css")
      : path.resolve(process.cwd(), "shared", "tokens.css");
    sendPackagedAsset(res, tokensPath, "text/css; charset=utf-8", "tokens.css");
  });

  app.use("/", express.static(APP_PATHS.publicDir));

  return app;
}
