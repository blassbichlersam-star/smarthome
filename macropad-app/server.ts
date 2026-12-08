import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { Request, Response } from "express";
import { scanRealBluetoothAsync, scanRealSerialPorts } from "../server/adapters.js";
import { matchPlugin } from "../server/ble.js";
import { effectivePins, loadBoards } from "../server/boards.js";
import {
  autoAssignMacropadPins,
  buildMacropadFirmwareFiles,
  computeStatusLedPreview,
  createProfileVersionSnapshot,
  DirectBleLedProtocol,
  exportLogicalProfile,
  importLogicalProfileToController,
  LogicalProfileBundle,
  MacropadController,
  MacropadLedHealthState,
  normalizeMacropadController as baseNormalizeMacropadController,
  restoreProfileVersionSnapshot,
  validateMacropadConfig,
} from "../server/macropad.js";
import { MacroRuntimeCoordinator } from "../server/macropad-engine.js";
import {
  findIncompatibleEsp32DirNames,
  formatStudioFlashError,
  getMacropadBuildId,
  needsEsp32CoreSwitch,
  parseInstalledArduinoLibs,
  parseInstalledEsp32CoreVersion,
  pickCompatibleEsp32CoreVersion,
  prepareStudioFirmwareFiles,
  resolveEsp32Fqbn,
  stripAnsiCodes,
} from "./firmware-helper.js";

function normalizeMacropadController(input: Partial<MacropadController> & Record<string, unknown>, id?: string): MacropadController {
  const noSwitchFlags = new Map<string, boolean>();
  const rawControls = Array.isArray(input?.controls) ? input.controls : [];
  rawControls.forEach((rawCtrl, idx) => {
    const c = rawCtrl as { id?: string; kind?: string; encoder_settings?: { has_switch?: boolean } } | null;
    if (c && c.kind === "encoder" && c.encoder_settings && typeof c.encoder_settings.has_switch === "boolean") {
      noSwitchFlags.set(String(c.id || `idx_${idx}`), c.encoder_settings.has_switch);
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
const MEMORY_ONLY = process.env.MACROPAD_MEMORY_ONLY === "1";
const DB_PATH = MEMORY_ONLY ? null : path.join(APP_PATHS.dataDir, "projects.json");
const STATE_PATH = MEMORY_ONLY ? null : path.join(APP_PATHS.dataDir, "studio-state.json");

export interface StudioAppState {
  onboarding_completed: boolean;
  onboarding_completed_at: string | null;
  last_connection_mode: string | null;
}

const boards = loadBoards(APP_PATHS.boardsDir);
const projects = new Map<string, MacropadController>();
let studioState: StudioAppState = {
  onboarding_completed: false,
  onboarding_completed_at: null,
  last_connection_mode: null,
};

function loadStudioState() {
  if (!STATE_PATH || !fs.existsSync(STATE_PATH)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) as Partial<StudioAppState>;
    studioState = {
      onboarding_completed: Boolean(raw.onboarding_completed),
      onboarding_completed_at: typeof raw.onboarding_completed_at === "string" ? raw.onboarding_completed_at : null,
      last_connection_mode: typeof raw.last_connection_mode === "string" ? raw.last_connection_mode : null,
    };
  } catch {
    // ignore corrupt state file
  }
}

function saveStudioState() {
  if (!STATE_PATH) return;
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(studioState, null, 2), "utf8");
  fs.renameSync(tmp, STATE_PATH);
}

loadStudioState();

function createStarterProject(): MacropadController {
  return normalizeMacropadController(
    {
      id: "mp_studio_1",
      name: "Schreibtisch-Macropad 3×2 + Encoder",
      board_id: boards["esp32-devkit-30"] ? "esp32-devkit-30" : Object.keys(boards)[0] || "esp32-devkit-30",
      variant: "a",
      cols: 3,
      rows: 2,
      wiring_mode: "direct",
      matrix_row_pins: [16, 17],
      matrix_col_pins: [18, 19, 21],
      status_led_pin: 4,
      status_leds: {
        mode: "triple_ws2812",
        ws2812_pin: 4,
        pins: [4, 22, 23],
        error_behavior: "all_red",
        error_color: "#ef4444",
        connecting_color: "#f59e0b",
        ok_flash_color: "#22c55e",
      },
      profiles: [
        { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
        { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
      ],
      active_profile: 0,
      direct_targets: [
        {
          id: "d_led_desk",
          name: "Schreibtisch-LED (Direkt BLE)",
          transport: "ble_gatt",
          ble_mac: "A4:C1:38:00:11:22",
          ble_protocol: "govee_h617a",
        },
      ],
      plugin_connected: false,
      smarthome_url: "http://127.0.0.1:3000",
      active_layer: 0,
      active_encoder_mode: "brightness",
      controls: [
        {
          id: "btn_1",
          label: "LED An/Aus",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", "1"] } },
          },
          bindings: [
            {
              id: "b_btn1_led",
              trigger: "click",
              action: "toggle",
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ],
        },
        {
          id: "btn_2",
          label: "Warmweiß / Media",
          kind: "button",
          row: 0,
          col: 1,
          pin: 14,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": { macro: { kind: "media", media: "play_pause" } },
          },
          bindings: [
            {
              id: "b_btn2_led",
              trigger: "click",
              action: "set_color",
              color: "#ff9b3d",
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ],
        },
        {
          id: "enc_1",
          label: "Dimmer / Lautstärke",
          kind: "encoder",
          row: 0,
          col: 2,
          pin_a: 25,
          pin_b: 26,
          pin_sw: 27,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": {
              macro: { kind: "media", media: "mute" },
              triggers: {
                cw: { kind: "media", media: "vol_up" },
                ccw: { kind: "media", media: "vol_down" },
                enc_press: { kind: "media", media: "mute" },
              },
            },
          },
          bindings: [
            {
              id: "b_enc_cw",
              trigger: "cw",
              action: "mode_step",
              step: 15,
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
            {
              id: "b_enc_ccw",
              trigger: "ccw",
              action: "mode_step",
              step: -15,
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
            {
              id: "b_enc_press",
              trigger: "enc_press",
              action: "cycle_mode",
              modes: ["brightness", "hue"],
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ],
        },
        {
          id: "btn_3",
          label: "Szene Abend",
          kind: "button",
          row: 1,
          col: 0,
          pin: 32,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": { macro: { kind: "text", text: "Guten Abend" } },
          },
          bindings: [
            {
              id: "b_btn3_led",
              trigger: "click",
              action: "set_color",
              color: "#3b82f6",
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ],
        },
        {
          id: "btn_4",
          label: "Alles Aus / Mute",
          kind: "button",
          row: 1,
          col: 1,
          pin: 33,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Shift", "M"] } },
          },
          bindings: [
            {
              id: "b_btn4_led",
              trigger: "click",
              action: "turn_off",
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ],
        },
        {
          id: "btn_profile",
          label: "Profil 1 / 2",
          kind: "button",
          row: 1,
          col: 2,
          pin: 18,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [
            {
              id: "b_prof_switch",
              trigger: "click",
              action: "next_profile",
              target_kind: "profile",
            },
          ],
        },
      ],
    },
    "mp_studio_1",
  );
}

function loadProjects() {
  if (!DB_PATH || !fs.existsSync(DB_PATH)) {
    const starter = createStarterProject();
    projects.set(starter.id, starter);
    saveProjects();
    return;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(DB_PATH, "utf8")) as MacropadController[];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const norm = normalizeMacropadController(item);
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

function saveProjects() {
  if (!DB_PATH) return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(Array.from(projects.values()), null, 2), "utf8");
  fs.renameSync(tmp, DB_PATH);
}

loadProjects();

export interface CreateMacropadAppOptions {
  desktop?: boolean;
  onShutdown?: () => void;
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
      const child = execFile(cmd, cmdArgs, { windowsHide: false }, (err) => {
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
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  const runtime = new MacroRuntimeCoordinator(
    {
      launchProgram: ({ preset, args }) => launchSafeDesktopPreset(preset, args, isDesktop, APP_PATHS.dataDir),
      executeSmartHomeBundle: async ({ controller, bundleId, value }) => {
        if (!controller.smarthome_url) {
          return { ok: true, message: `Lokal simuliert für SmartHome-Bündel #${bundleId}` };
        }
        try {
          const resp = await fetch(
            `${controller.smarthome_url.replace(/\/+$/, "")}/api/plugins/macropad/controllers/${encodeURIComponent(controller.id)}/trigger`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ control_id: "__direct__", trigger: "set_bundle", bundle_id: bundleId, value }),
            },
          );
          const json = (await resp.json().catch(() => ({}))) as { message?: string; ok?: boolean };
          return { ok: resp.ok && json.ok !== false, message: json.message || `HTTP ${resp.status}` };
        } catch (err) {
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

  if (isDesktop) {
    app.post("/api/app/shutdown", (_req: Request, res: Response) => {
      res.json({ ok: true });
      if (options.onShutdown) {
        options.onShutdown();
      } else {
        setTimeout(() => process.exit(0), 150).unref();
      }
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
      },
      ble_scan: {
        supported: bleAdapter.available,
        available: bleAdapter.available,
        reason: bleAdapter.reason,
      },
      smarthome: {
        supported: true,
        default_url: "http://127.0.0.1:3000",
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
      onboarding_completed: completed,
      onboarding_completed_at: completed ? new Date().toISOString() : null,
      last_connection_mode: mode || null,
    };
    saveStudioState();
    res.json({
      ok: true,
      first_run: !studioState.onboarding_completed,
      ...studioState,
    });
  });

  app.post("/api/onboarding/reset", (_req: Request, res: Response) => {
    studioState = {
      onboarding_completed: false,
      onboarding_completed_at: null,
      last_connection_mode: null,
    };
    saveStudioState();
    res.json({ ok: true, first_run: true, ...studioState });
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
    res.status(201).json(ctrl);
  });

  app.post("/api/macropads/replace", (req: Request, res: Response) => {
    const id = String(req.body?.id || "mp_studio_1").trim();
    const ctrl = normalizeMacropadController({ ...req.body, id, updated_at: new Date().toISOString() }, id);
    projects.clear();
    projects.set(ctrl.id, ctrl);
    runtime.syncControllers([ctrl]);
    saveProjects();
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
    studioState = {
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
    const updated = normalizeMacropadController({
      ...existing,
      ...req.body,
      id,
      updated_at: new Date().toISOString(),
    });
    projects.set(id, updated);
    runtime.registerController(updated);
    saveProjects();
    res.json(updated);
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
    let serverHost = String(req.body?.server_host || "").trim();
    let serverPort = Number(req.body?.server_port || 0);
    if ((!serverHost || !serverPort) && ctrl.smarthome_url) {
      try {
        const parsed = new URL(ctrl.smarthome_url);
        serverHost = serverHost || parsed.hostname;
        serverPort = serverPort || Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      } catch {
        // fallback below
      }
    }
    const rawFiles = buildMacropadFirmwareFiles(ctrl, {
      board,
      wifiSsid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : "",
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost: serverHost || "192.168.178.10",
      serverPort: serverPort || 3000,
      deviceToken: req.body?.device_token ? String(req.body.device_token) : ctrl.device_token || undefined,
    });
    const files = prepareStudioFirmwareFiles(rawFiles, board.chip);
    res.json({ ...files, validation });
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

  function killProcessTree(pid: number | undefined): void {
    if (!pid) return;
    if (process.platform === "win32") {
      try {
        const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", () => {});
        return;
      } catch {
        // fallback below
      }
    }
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }

  function runExecDetailed(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv; timeoutMarker?: string } = {},
  ): Promise<{ stdout: string; stderr: string; combined: string }> {
    return new Promise((resolve, reject) => {
      const timeoutMs = opts.timeout ?? 180_000;
      const child = spawn(cmd, args, {
        cwd: opts.cwd,
        env: opts.env ?? arduinoEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let totalBytes = 0;
      const maxBytes = 16 * 1024 * 1024;
      let timedOut = false;
      let settled = false;

      const finish = (err: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const cleanOut = stripAnsiCodes(Buffer.concat(outChunks).toString("utf8")).trim();
        const cleanErr = stripAnsiCodes(Buffer.concat(errChunks).toString("utf8")).trim();
        const combined = [cleanOut, cleanErr].filter(Boolean).join("\n").trim();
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

      const appendChunk = (target: Buffer[], chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (totalBytes >= maxBytes) return;
        totalBytes += buf.length;
        target.push(buf);
      };

      child.stdout?.on("data", (d) => appendChunk(outChunks, d));
      child.stderr?.on("data", (d) => appendChunk(errChunks, d));

      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child.pid);
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, timeoutMs);

      child.once("error", (err) => finish(err));
      child.once("close", (code, signal) => {
        if (code === 0 && !timedOut) {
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
    opts: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv; timeoutMarker?: string } = {},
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

  async function readInstalledEsp32Version(bin: string): Promise<string | null> {
    const jsonRes = await runExecDetailed(bin, ["core", "list", "--no-color", "--format", "json"]).catch(() => null);
    if (jsonRes?.stdout) {
      const parsed = parseInstalledEsp32CoreVersion(jsonRes.stdout);
      if (parsed) return parsed;
    }
    const textRes = await runExecDetailed(bin, ["core", "list", "--no-color"]).catch(() => null);
    return textRes ? parseInstalledEsp32CoreVersion(textRes.stdout || textRes.combined) : null;
  }

  async function ensureArduinoCliAndEsp32(neededLibs: string[]): Promise<{ bin: string; setupLog: string[] }> {
    const setupLog: string[] = [];
    let bin = resolveArduinoCliBin();

    if (!bin) {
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

      setupLog.push(`Lade arduino-cli herunter (${dlUrl})...`);
      const resp = await fetch(dlUrl, { signal: AbortSignal.timeout(90_000) });
      if (!resp.ok) {
        throw new Error(`arduino-cli Download fehlgeschlagen (HTTP ${resp.status}).`);
      }
      const archivePath = path.join(managedToolchainDir, archiveName);
      fs.writeFileSync(archivePath, Buffer.from(await resp.arrayBuffer()));

      if (process.platform === "win32") {
        await runExec("powershell", [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${managedToolchainDir.replace(/'/g, "''")}' -Force`,
        ]);
      } else {
        await runExec("tar", ["-xzf", archivePath, "-C", managedToolchainDir]);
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
      setupLog.push("arduino-cli erfolgreich eingerichtet.");
    }

    // Ensure compatible ESP32 core (3.x; core 4.x removed BLEDevice.h)
    const installedEsp32Version = await readInstalledEsp32Version(bin);
    const incompatibleDiskDirs = listDiskIncompatibleEsp32Dirs();

    if (needsEsp32CoreSwitch(installedEsp32Version) || incompatibleDiskDirs.length > 0) {
      const esp32IndexUrl = "https://espressif.github.io/arduino-esp32/package_esp32_index.json";
      await runExec(bin, ["core", "update-index", "--no-color", "--additional-urls", esp32IndexUrl]);
      const searchOut = await runExecDetailed(bin, [
        "core",
        "search",
        "esp32:esp32",
        "--all",
        "--no-color",
        "--format",
        "json",
        "--additional-urls",
        esp32IndexUrl,
      ]).catch(() => ({ stdout: "", stderr: "", combined: "" }));
      const targetCoreVersion = pickCompatibleEsp32CoreVersion(searchOut.stdout || searchOut.combined, "3.3.13");

      const detectedBadVersion = installedEsp32Version || incompatibleDiskDirs.join(", ");
      if (detectedBadVersion) {
        setupLog.push(
          `Inkompatibles ESP32-Core ${detectedBadVersion} erkannt – wechsle automatisch auf kompatibles ESP32-Core ${targetCoreVersion}...`,
        );
        await runExec(bin, ["core", "uninstall", "--no-color", "esp32:esp32"]).catch(() => "");
        removeDiskIncompatibleEsp32Dirs();
      } else {
        setupLog.push(`Installiere kompatibles ESP32-Platinenpaket (esp32:esp32@${targetCoreVersion})...`);
      }

      await runExec(
        bin,
        ["core", "install", "--no-color", `esp32:esp32@${targetCoreVersion}`, "--additional-urls", esp32IndexUrl],
        { timeout: 420_000 },
      );

      // Final safeguard: ensure no 4.x directory or active core remains
      removeDiskIncompatibleEsp32Dirs();
      const verifiedVersion = await readInstalledEsp32Version(bin);
      if (needsEsp32CoreSwitch(verifiedVersion)) {
        throw new Error(
          `Wechsel auf ESP32-Core 3.x (${targetCoreVersion}) fehlgeschlagen (aktuell: ${verifiedVersion || "unbekannt"}). Bitte Internetverbindung prüfen oder Ordner '${getEsp32HardwareDir()}' bereinigen.`,
        );
      }
      setupLog.push(`ESP32-Core ${verifiedVersion || targetCoreVersion} aktiv.`);
    }

    if (neededLibs.length > 0) {
      const libsRes = await runExecDetailed(bin, ["lib", "list", "--no-color", "--format", "json"]).catch(() =>
        runExecDetailed(bin, ["lib", "list", "--no-color"]).catch(() => ({ stdout: "", stderr: "", combined: "" })),
      );
      const installedSet = parseInstalledArduinoLibs(libsRes.stdout || libsRes.combined);
      for (const lib of neededLibs) {
        if (!installedSet.has(lib.toLowerCase())) {
          setupLog.push(`Installiere Bibliothek: ${lib}...`);
          await runExec(bin, ["lib", "install", "--no-color", lib], { timeout: 120_000 });
        }
      }
    }

    return { bin, setupLog };
  }

  function formatFlashError(raw: string): string {
    return formatStudioFlashError(raw);
  }

  function mapBleProto(pluginId: string): DirectBleLedProtocol {
    if (pluginId === "govee_h617a" || pluginId === "duoco_strip" || pluginId === "switchbot_relay") {
      return pluginId;
    }
    return "generic_gatt";
  }

  app.post("/api/ble/scan", async (req: Request, res: Response) => {
    const adapter = String(req.body?.adapter || "hci0");
    const duration = Math.max(2, Math.min(20, Math.round(Number(req.body?.duration_s) || 5)));
    const hw = await scanRealBluetoothAsync(adapter, duration);
    const items = hw.items.map((adv) => {
      const plugin = matchPlugin(adv);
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
        plugin_id: plugin.id,
        plugin_label: plugin.label,
        manufacturer: plugin.manufacturer,
        device_type: plugin.device_type,
        ble_protocol: mapBleProto(plugin.id),
        ble_service_uuid: writeSvc?.uuid || null,
        ble_char_uuid: writeChar?.uuid || null,
        service_uuids: adv.service_uuids || [],
      };
    });
    res.json({
      available: hw.available,
      adapter: hw.adapter,
      reason: hw.reason || null,
      count: items.length,
      items,
    });
  });

  app.get("/api/serial/ports", (_req: Request, res: Response) => {
    const serial = scanRealSerialPorts();
    res.json({
      available: serial.available,
      reason: serial.reason || null,
      ports: serial.items,
      toolchain: detectFlashToolchain(),
    });
  });

  app.post("/api/esp32/bootstrap", async (_req: Request, res: Response) => {
    try {
      const info = await ensureArduinoCliAndEsp32(["Adafruit NeoPixel"]);
      res.json({ ok: true, bin: info.bin, log: info.setupLog.join("\n"), toolchain: detectFlashToolchain() });
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : "ESP32 Flash-Toolchain Setup fehlgeschlagen." });
    }
  });

  app.post("/api/macropads/:id/upload", async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const saved = projects.get(id);
    const ctrl = normalizeMacropadController(req.body?.controller || saved || {}, id);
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

    let serverHost = String(req.body?.server_host || "").trim();
    let serverPort = Number(req.body?.server_port || 0);
    if ((!serverHost || !serverPort) && ctrl.smarthome_url) {
      try {
        const parsed = new URL(ctrl.smarthome_url);
        serverHost = serverHost || parsed.hostname;
        serverPort = serverPort || Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
      } catch {
        // ignore
      }
    }

    const rawFiles = buildMacropadFirmwareFiles(ctrl, {
      board,
      wifiSsid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : "",
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost: serverHost || "192.168.178.10",
      serverPort: serverPort || 3000,
      deviceToken: req.body?.device_token ? String(req.body.device_token) : ctrl.device_token || undefined,
    });
    const files = prepareStudioFirmwareFiles(rawFiles, board.chip);

    const port = String(req.body?.port || "").trim();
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

    const neededLibs = files.requiredLibraries.map((l) => l.name);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp-flash-"));
    try {
      let tool = "arduino-cli";
      const setupLogs: string[] = [];
      let combinedLog = "";

      if (usePio && !autoInstall) {
        tool = "platformio";
        fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, "platformio.ini"), files.platformioIni, "utf8");
        fs.writeFileSync(path.join(tmpDir, "src", "main.cpp"), files.sketchIno, "utf8");
        const pioLog = await runExec("pio", ["run", "-t", "upload", "--upload-port", port], {
          cwd: tmpDir,
          timeout: 300_000,
          timeoutMarker: "FLASH_UPLOAD_TIMEOUT",
        });
        combinedLog = [...setupLogs, pioLog].filter(Boolean).join("\n");
      } else {
        const fqbnInfo = resolveEsp32Fqbn(board.chip);
        if (!fqbnInfo.supported) {
          res.status(400).json({ detail: fqbnInfo.reason || "Board wird beim direkten USB-Flash nicht unterstützt." });
          return;
        }
        const ensured = await ensureArduinoCliAndEsp32(neededLibs);
        setupLogs.push(...ensured.setupLog);
        const sketchDir = path.join(tmpDir, "macropad_fw");
        const buildOutDir = path.join(tmpDir, "build");
        fs.mkdirSync(sketchDir, { recursive: true });
        fs.mkdirSync(buildOutDir, { recursive: true });
        fs.writeFileSync(path.join(sketchDir, "macropad_fw.ino"), files.sketchIno, "utf8");

        const compileLog = await runExec(
          ensured.bin,
          ["compile", "--no-color", "--fqbn", fqbnInfo.fqbn, "--output-dir", buildOutDir, sketchDir],
          { cwd: sketchDir, timeout: 300_000, timeoutMarker: "FLASH_COMPILE_TIMEOUT" },
        );
        const uploadLog = await runExec(
          ensured.bin,
          ["upload", "--no-color", "--fqbn", fqbnInfo.fqbn, "-p", port, "--input-dir", buildOutDir],
          { cwd: sketchDir, timeout: 90_000, timeoutMarker: "FLASH_UPLOAD_TIMEOUT" },
        );
        combinedLog = [...setupLogs, compileLog, uploadLog].filter(Boolean).join("\n");
      }

      res.json({ ok: true, tool, port, log: combinedLog, includedModules: files.includedModules });
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Upload auf ESP32 fehlgeschlagen.";
      res.status(500).json({ detail: formatFlashError(raw), raw_log: stripAnsiCodes(raw) });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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

  app.post("/api/smarthome/sync", async (req: Request, res: Response) => {
    try {
      const baseUrl = normalizeBaseUrl(req.body?.url);
      const pluginKey = String(req.body?.pluginKey || "").trim();
      const ctrlInput = req.body?.controller;
      if (!ctrlInput?.id) {
        res.status(400).json({ detail: "Controller-Daten fehlen." });
        return;
      }
      const norm = normalizeMacropadController({ ...projects.get(String(ctrlInput.id)), ...ctrlInput, smarthome_url: baseUrl });
      const syncRes = await fetch(`${baseUrl}/api/plugins/macropad/controllers/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(pluginKey ? { "X-Macropad-Plugin-Key": pluginKey } : {}),
        },
        body: JSON.stringify({
          controller: { ...norm, device_token: undefined },
          group_id: req.body?.group_id,
          rotate_token: Boolean(req.body?.rotate_token),
        }),
      });
      const data = (await syncRes.json().catch(() => ({}))) as {
        detail?: string;
        controller?: MacropadController;
        device?: { id: number };
        device_token?: string | null;
      };
      if (!syncRes.ok) {
        res.status(syncRes.status).json(data);
        return;
      }
      if (data.controller?.smarthome_device_id) {
        norm.smarthome_device_id = data.controller.smarthome_device_id;
      }
      if (data.device_token) {
        norm.device_token = data.device_token;
      }
      norm.plugin_connected = true;
      norm.last_sync_at = new Date().toISOString();
      projects.set(norm.id, norm);
      saveProjects();
      res.json({ ...data, local_controller: norm });
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : "Synchronisierung fehlgeschlagen." });
    }
  });

  app.post("/api/smarthome/trigger", async (req: Request, res: Response) => {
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
      history: runtime.getHistory(40),
      errors: runtime.getErrors(25),
      commands: runtime.getCommands(40),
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
      const updated = normalizeMacropadController({ ...projects.get(id), ...req.body.controller, id }, id);
      projects.set(id, updated);
      runtime.registerController(updated);
    }
    const ctrl = runtime.getController(id);
    if (!ctrl) {
      res.status(404).json({ detail: "Macropad-Projekt nicht gefunden." });
      return;
    }
    try {
      const controlId = String(req.body?.control_id || ctrl.controls[0]?.id || "");
      const kind = String(req.body?.kind || "click") as Parameters<typeof runtime.simulatePhysicalInput>[0]["kind"];
      const dryRun = req.body?.dry_run !== false;
      const nowMs = req.body?.now_ms !== undefined ? Number(req.body.now_ms) : Date.now();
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
        dry_run: dryRun,
        dry_run_targets: runtime.snapshotDryRunState(ctrl),
        led_frame: runtime.leds.computeFrame(new Map(projects), ctrl, h.state, h.reason, nowMs),
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : "Simulation fehlgeschlagen." });
    }
  });

  app.post("/api/macropads/:id/simulate/reset", (req: Request, res: Response) => {
    runtime.resetDryRunOverlay();
    const id = String(req.params.id);
    runtime.input.resetController(id);
    res.json({ ok: true });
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

  app.use("/", express.static(APP_PATHS.publicDir));

  return app;
}
