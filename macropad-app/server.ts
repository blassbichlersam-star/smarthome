import { execFile, execFileSync } from "node:child_process";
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
  DirectBleLedProtocol,
  MacropadController,
  MacropadLedHealthState,
  normalizeMacropadController,
  validateMacropadConfig,
} from "../server/macropad.js";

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

const boards = loadBoards(APP_PATHS.boardsDir);
const projects = new Map<string, MacropadController>();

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

export function createMacropadApp(options: CreateMacropadAppOptions = {}) {
  const isDesktop = Boolean(options.desktop ?? (APP_PATHS.isPackaged || process.env.MACROPAD_DESKTOP === "1"));
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      app: "macropad-studio",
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

  app.get("/api/boards", (_req: Request, res: Response) => {
    const list = Object.values(boards).map((b) => {
      const chip = String(b.chip || "").toLowerCase();
      return {
        id: b.id,
        name: b.name,
        chip: b.chip,
        manufacturer: b.manufacturer || "Generisch",
        architecture: b.architecture || b.chip,
        supported_protocols: b.supported_protocols || [],
        capabilities_summary: {
          supports_usb_hid: chip === "esp32s2" || chip === "esp32s3",
          supports_ble: chip.startsWith("esp32"),
          supports_wifi: chip.startsWith("esp") || chip === "rp2040w",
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
    saveProjects();
    res.status(201).json(ctrl);
  });

  app.post("/api/macropads/replace", (req: Request, res: Response) => {
    const id = String(req.body?.id || "mp_studio_1").trim();
    const ctrl = normalizeMacropadController({ ...req.body, id, updated_at: new Date().toISOString() }, id);
    projects.clear();
    projects.set(ctrl.id, ctrl);
    saveProjects();
    res.status(200).json(ctrl);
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
    saveProjects();
    res.json({ ok: true });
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
    const ctrl = normalizeMacropadController(req.body?.controller || req.body || base || {}, id);
    const board = boards[ctrl.board_id] || boards["esp32-devkit-30"];
    if (!board) {
      res.status(404).json({ detail: `Board '${ctrl.board_id}' nicht gefunden.` });
      return;
    }
    const result = autoAssignMacropadPins(board, ctrl.variant, ctrl);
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
    const files = buildMacropadFirmwareFiles(ctrl, {
      board,
      wifiSsid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : "",
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost: serverHost || "192.168.178.10",
      serverPort: serverPort || 3000,
      deviceToken: req.body?.device_token ? String(req.body.device_token) : ctrl.device_token || undefined,
    });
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

  function runExec(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {},
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        cmd,
        args,
        {
          cwd: opts.cwd,
          timeout: opts.timeout ?? 180_000,
          env: opts.env ?? arduinoEnv(),
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          const combined = `${stdout || ""}\n${stderr || ""}`.trim();
          if (err) reject(new Error(combined || err.message));
          else resolve(combined);
        },
      );
    });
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

    // Ensure ESP32 core installed
    const coreList = await runExec(bin, ["core", "list"]).catch(() => "");
    if (!/\besp32:esp32\b/.test(coreList)) {
      setupLog.push("Installiere ESP32-Platinenpaket (esp32:esp32)...");
      await runExec(bin, [
        "core",
        "update-index",
        "--additional-urls",
        "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
      ]);
      await runExec(
        bin,
        [
          "core",
          "install",
          "esp32:esp32",
          "--additional-urls",
          "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
        ],
        { timeout: 420_000 },
      );
      setupLog.push("ESP32-Core installiert.");
    }

    if (neededLibs.length > 0) {
      const installedLibs = await runExec(bin, ["lib", "list"]).catch(() => "");
      for (const lib of neededLibs) {
        if (!installedLibs.toLowerCase().includes(lib.toLowerCase())) {
          setupLog.push(`Installiere Bibliothek: ${lib}...`);
          await runExec(bin, ["lib", "install", lib], { timeout: 120_000 });
        }
      }
    }

    return { bin, setupLog };
  }

  function formatFlashError(raw: string): string {
    if (/Failed to connect|Wrong boot mode|Timed out waiting for packet header/i.test(raw)) {
      return "ESP32 antwortet nicht im Bootloader-Modus. Halte beim Starten des Uploads die BOOT-Taste am ESP32 gedrückt (und tippe ggf. kurz EN/RST), oder prüfe USB-Datenkabel & Port.";
    }
    if (/Access is denied|Permission denied|Resource busy|could not open port/i.test(raw)) {
      return "USB-Port ist blockiert oder Zugriff verweigert (z. B. anderer Serial Monitor / Arduino IDE geöffnet). Bitte Port freigeben und erneut versuchen.";
    }
    return raw;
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

    const files = buildMacropadFirmwareFiles(ctrl, {
      board,
      wifiSsid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : "",
      wifiPass: req.body?.wifi_pass ? String(req.body.wifi_pass) : "",
      serverHost: serverHost || "192.168.178.10",
      serverPort: serverPort || 3000,
      deviceToken: req.body?.device_token ? String(req.body.device_token) : ctrl.device_token || undefined,
    });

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

    const neededLibs: string[] = [];
    if (files.sketchIno.includes("Adafruit_NeoPixel")) neededLibs.push("Adafruit NeoPixel");
    if (files.pluginEnabled) {
      neededLibs.push("ArduinoJson", "WebSockets");
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp-flash-"));
    try {
      let tool = "arduino-cli";
      const setupLogs: string[] = [];
      let cmd = "";
      let args: string[] = [];
      let cwd = tmpDir;

      if (usePio && !autoInstall) {
        tool = "platformio";
        fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, "platformio.ini"), files.platformioIni, "utf8");
        fs.writeFileSync(path.join(tmpDir, "src", "main.cpp"), files.sketchIno, "utf8");
        cmd = "pio";
        args = ["run", "-t", "upload", "--upload-port", port];
      } else {
        const ensured = await ensureArduinoCliAndEsp32(neededLibs);
        setupLogs.push(...ensured.setupLog);
        const sketchDir = path.join(tmpDir, "macropad_fw");
        fs.mkdirSync(sketchDir, { recursive: true });
        fs.writeFileSync(path.join(sketchDir, "macropad_fw.ino"), files.sketchIno, "utf8");
        const chip = String(board.chip || "esp32").toLowerCase();
        const fqbn =
          chip === "esp32s3"
            ? "esp32:esp32:esp32s3:CDCOnBoot=cdc"
            : chip === "esp32s2"
              ? "esp32:esp32:esp32s2:CDCOnBoot=cdc"
              : chip === "esp32c3"
                ? "esp32:esp32:esp32c3"
                : chip === "esp32c6"
                  ? "esp32:esp32:esp32c6"
                  : "esp32:esp32:esp32";
        cmd = ensured.bin;
        args = ["compile", "--fqbn", fqbn, "--upload", "-p", port, sketchDir];
        cwd = sketchDir;
      }

      const uploadLog = await runExec(cmd, args, { cwd, timeout: 300_000 });
      const combinedLog = [...setupLogs, uploadLog].filter(Boolean).join("\n");
      res.json({ ok: true, tool, port, log: combinedLog, includedModules: files.includedModules });
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Upload auf ESP32 fehlgeschlagen.";
      res.status(500).json({ detail: formatFlashError(raw), raw_log: raw });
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

  app.use("/", express.static(APP_PATHS.publicDir));

  return app;
}
