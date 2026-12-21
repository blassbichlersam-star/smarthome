import { ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inferControllerFamily, resolveEsp32Fqbn } from "./firmware-modules/hal.js";
import type { ControllerFamily } from "./firmware-modules/types.js";
import { killProcessTree } from "./flasher.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_COMPILE_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_TOOL_LOG_BYTES = 1024 * 1024;
const TOOLCHAIN_CACHE_TTL_MS = 60_000;

export type PortErrorCode =
  | "NO_CONTROLLER"
  | "PORT_BUSY"
  | "UNSUPPORTED_CONTROLLER"
  | "CONNECTION_FAILED"
  | "FLASH_CANNOT_START"
  | "NO_FLASH_TOOLCHAIN"
  | "COMPILE_FAILED"
  | "UPLOAD_FAILED"
  | "COMPILE_TIMEOUT"
  | "UPLOAD_TIMEOUT"
  | "FLASH_CANCELLED";

export interface StructuredPortError {
  code: PortErrorCode;
  detail: string;
  hint: string;
}

export interface UsbVidPidEntry {
  vid: string;
  pid?: string;
  family: ControllerFamily;
  chipHint: string;
  boardId: string;
  manufacturer: string;
  label: string;
}

export interface DiscoveredSerialPort {
  port: string;
  path: string;
  name: string;
  label: string;
  chip: string;
  board_id: string;
  family: ControllerFamily;
  manufacturer: string;
  vid?: string;
  pid?: string;
  serial_number?: string;
  connection_type: "usb" | "serial";
  by_id?: string;
  busy?: boolean;
  smarthome_info?: SmarthomeSerialInfo | null;
}

export interface SmarthomeSerialInfo {
  proto?: number;
  kind?: string;
  chip?: string;
  fw?: string;
  mac?: string;
  controller_id?: string;
  wifi?: boolean;
  [key: string]: unknown;
}

export interface SerialScanResult {
  available: boolean;
  reason?: string;
  ports: DiscoveredSerialPort[];
}

export interface FlashToolchainInfo {
  available: boolean;
  preferred: "arduino-cli" | "platformio" | null;
  arduino_cli: boolean;
  arduino_cli_path: string | null;
  platformio: boolean;
  platformio_path: string | null;
  esptool: boolean;
  esptool_path: string | null;
  reason?: string;
}

export interface PortProbeResult {
  ok: boolean;
  port: string;
  reachable: boolean;
  detected_chip?: string;
  detected_family?: ControllerFamily;
  smarthome_info?: SmarthomeSerialInfo | null;
  error?: StructuredPortError;
}

export const USB_VID_PID_TABLE: UsbVidPidEntry[] = [
  { vid: "303A", pid: "0002", family: "esp32", chipHint: "ESP32-S2", boardId: "esp32s2-mini", manufacturer: "Espressif", label: "ESP32-S2 Native USB" },
  { vid: "303A", pid: "1001", family: "esp32", chipHint: "ESP32-S3 / C3 / C6 USB-JTAG", boardId: "esp32s3-devkitc-1", manufacturer: "Espressif", label: "Espressif USB-JTAG/Seriell" },
  { vid: "303A", family: "esp32", chipHint: "ESP32 USB-CDC/JTAG", boardId: "esp32s3-devkitc-1", manufacturer: "Espressif", label: "Espressif ESP32 USB" },
  { vid: "10C4", pid: "EA60", family: "esp32", chipHint: "ESP32 (CP210x)", boardId: "esp32-devkit-30", manufacturer: "Silicon Labs", label: "CP210x USB-UART Bridge (ESP32)" },
  { vid: "10C4", family: "esp32", chipHint: "ESP32 (Silicon Labs)", boardId: "esp32-devkit-30", manufacturer: "Silicon Labs", label: "Silicon Labs USB-UART" },
  { vid: "1A86", pid: "55D4", family: "esp32", chipHint: "ESP32 (CH9102)", boardId: "esp32c3-supermini", manufacturer: "QinHeng (WCH)", label: "CH9102 USB-Seriell (ESP32)" },
  { vid: "1A86", pid: "7523", family: "esp32", chipHint: "ESP32 / Arduino (CH340)", boardId: "esp32-devkit-30", manufacturer: "QinHeng (WCH)", label: "CH340 USB-Seriell" },
  { vid: "1A86", family: "esp32", chipHint: "CH34x USB-Seriell", boardId: "esp32-devkit-30", manufacturer: "QinHeng (WCH)", label: "WCH USB-Seriell" },
  { vid: "0403", pid: "6001", family: "esp32", chipHint: "FT232R Seriell", boardId: "esp32-devkit-30", manufacturer: "FTDI", label: "FTDI FT232R USB-UART" },
  { vid: "0403", pid: "6015", family: "esp32", chipHint: "FT231X Seriell", boardId: "esp32-devkit-30", manufacturer: "FTDI", label: "FTDI FT-X USB-UART" },
  { vid: "2341", pid: "0043", family: "arduino", chipHint: "Arduino Uno", boardId: "arduino-uno", manufacturer: "Arduino", label: "Arduino Uno" },
  { vid: "2341", pid: "0042", family: "arduino", chipHint: "Arduino Mega 2560", boardId: "arduino-mega-2560", manufacturer: "Arduino", label: "Arduino Mega 2560" },
  { vid: "2341", pid: "006D", family: "arduino", chipHint: "Arduino Nano ESP32", boardId: "arduino-nano-esp32", manufacturer: "Arduino", label: "Arduino Nano ESP32" },
  { vid: "2341", pid: "1002", family: "arduino", chipHint: "Arduino Uno R4 WiFi", boardId: "arduino-uno-r4-wifi", manufacturer: "Arduino", label: "Arduino Uno R4 WiFi" },
  { vid: "2341", family: "arduino", chipHint: "Arduino", boardId: "arduino-uno", manufacturer: "Arduino", label: "Arduino USB" },
  { vid: "2E8A", pid: "0005", family: "rp2040", chipHint: "RP2040 (MicroPython/Pico)", boardId: "rpi-pico-w", manufacturer: "Raspberry Pi", label: "Raspberry Pi Pico" },
  { vid: "2E8A", pid: "000A", family: "rp2040", chipHint: "RP2040 Pico SDK", boardId: "rpi-pico-w", manufacturer: "Raspberry Pi", label: "Raspberry Pi Pico W" },
  { vid: "2E8A", pid: "000F", family: "rp2040", chipHint: "RP2350 Pico 2", boardId: "rpi-pico-2-w", manufacturer: "Raspberry Pi", label: "Raspberry Pi Pico 2 W" },
  { vid: "2E8A", family: "rp2040", chipHint: "RP2040 / RP2350", boardId: "rpi-pico-w", manufacturer: "Raspberry Pi", label: "Raspberry Pi Pico" },
  { vid: "2886", family: "esp32", chipHint: "Seeed XIAO", boardId: "esp32c3-xiao", manufacturer: "Seeed Studio", label: "Seeed XIAO USB" },
  { vid: "16C0", pid: "0483", family: "other", chipHint: "Teensy 4.x", boardId: "teensy-40", manufacturer: "PJRC", label: "Teensy USB Serial" },
  { vid: "0483", family: "other", chipHint: "STM32 Virtual COM", boardId: "stm32-blackpill-f411", manufacturer: "STMicroelectronics", label: "STM32 CDC" },
];

export function lookupUsbVidPid(vidRaw?: string | null, pidRaw?: string | null): UsbVidPidEntry | null {
  const vid = String(vidRaw || "").trim().toUpperCase().replace(/^0X/, "");
  const pid = String(pidRaw || "").trim().toUpperCase().replace(/^0X/, "");
  if (!vid) return null;
  if (pid) {
    const exact = USB_VID_PID_TABLE.find((e) => e.vid === vid && e.pid === pid);
    if (exact) return exact;
  }
  return USB_VID_PID_TABLE.find((e) => e.vid === vid && !e.pid) || null;
}

export function extractVidPidFromText(text: string): { vid?: string; pid?: string } {
  const m = String(text || "").match(/VID[_:]([0-9A-Fa-f]{4}).*?PID[_:]([0-9A-Fa-f]{4})/i);
  if (m) {
    return { vid: m[1].toUpperCase(), pid: m[2].toUpperCase() };
  }
  const m2 = String(text || "").match(/([0-9A-Fa-f]{4}):([0-9A-Fa-f]{4})/);
  if (m2) {
    return { vid: m2[1].toUpperCase(), pid: m2[2].toUpperCase() };
  }
  return {};
}

export function formatStructuredPortError(codeOrRaw: PortErrorCode | string, port = ""): StructuredPortError {
  const raw = String(codeOrRaw || "").trim();
  const portSuffix = port ? ` (${port})` : "";

  if (raw === "NO_CONTROLLER" || /no such file|not found|does not exist|nicht gefunden|kein .*controller/i.test(raw)) {
    return {
      code: "NO_CONTROLLER",
      detail: `Kein angeschlossener Mikrocontroller am Port${portSuffix} erkannt.`,
      hint: "Prüfe USB-Datenkabel (keine reinen Ladekabel) und wähle den richtigen Port nach erneutem Scan.",
    };
  }
  if (raw === "PORT_BUSY" || /access is denied|permission denied|resource busy|ebusy|could not open port|port.*belegt/i.test(raw)) {
    return {
      code: "PORT_BUSY",
      detail: `Der serielle Port${portSuffix} ist derzeit blockiert oder belegt.`,
      hint: "Schließe Serial Monitor, Arduino IDE oder andere Browser-Tabs mit WebSerial und versuche es erneut.",
    };
  }
  if (raw === "UNSUPPORTED_CONTROLLER" || /unsupported|nicht unterstützt|nicht direkt unterstützt/i.test(raw)) {
    return {
      code: "UNSUPPORTED_CONTROLLER",
      detail: `Dieser Controller-Typ wird beim direkten Server-Flash${portSuffix} nicht unterstützt.`,
      hint: "Nutze die manuelle Einrichtung oder exportiere den generierten Arduino/PlatformIO-Sketch.",
    };
  }
  if (raw === "NO_FLASH_TOOLCHAIN") {
    return {
      code: "NO_FLASH_TOOLCHAIN",
      detail: "Auf diesem Host ist kein Flash-Werkzeug (arduino-cli oder PlatformIO) installiert.",
      hint: "Nutze alternativ WebSerial im Browser (Chrome/Edge) oder lade den fertigen Sketch (.ino) herunter.",
    };
  }
  if (raw === "FLASH_CANCELLED") {
    return {
      code: "FLASH_CANCELLED",
      detail: `Flashvorgang auf${portSuffix || " dem Controller"} wurde durch den Benutzer abgebrochen.`,
      hint: "Ein Abbruch während des Uploads kann das Gerät in einem unfertigen Zustand lassen. Ggf. BOOT-Taste halten und neu flashen.",
    };
  }
  if (raw === "COMPILE_TIMEOUT") {
    return {
      code: "COMPILE_TIMEOUT",
      detail: "Zeitüberschreitung beim Kompilieren der Firmware.",
      hint: "Prüfe installierte Bibliotheken/Board-Pakete oder erhöhe SMARTHOME_FLASH_COMPILE_TIMEOUT_MS.",
    };
  }
  if (raw === "UPLOAD_TIMEOUT") {
    return {
      code: "UPLOAD_TIMEOUT",
      detail: `Zeitüberschreitung beim Übertragen der Firmware auf${portSuffix || " den Controller"}.`,
      hint: "Halte ggf. die BOOT-Taste gedrückt, prüfe USB-Datenkabel und erhöhe bei Bedarf SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS.",
    };
  }
  if (raw === "COMPILE_FAILED") {
    return {
      code: "COMPILE_FAILED",
      detail: "Kompilierung der Firmware fehlgeschlagen.",
      hint: "Prüfe das Build-Protokoll (raw_log), installierte ESP32-Kerne (3.x) und Bibliotheken.",
    };
  }
  if (raw === "UPLOAD_FAILED") {
    return {
      code: "UPLOAD_FAILED",
      detail: `Übertragung der Firmware auf${portSuffix || " den Controller"} fehlgeschlagen.`,
      hint: "Halte beim Start die BOOT-Taste am ESP32 gedrückt, tippe kurz EN/RST an und prüfe den Port.",
    };
  }
  if (raw === "FLASH_CANNOT_START" || /failed to connect|wrong boot mode|timed out waiting for packet header|flash_upload_timeout|flash_compile_timeout/i.test(raw)) {
    return {
      code: "FLASH_CANNOT_START",
      detail: `Flashvorgang konnte auf${portSuffix || " dem Controller"} nicht gestartet oder abgeschlossen werden.`,
      hint: "Halte beim Start die BOOT-Taste am ESP32 gedrückt, tippe kurz EN/RST an und prüfe den gewählten Chip.",
    };
  }
  return {
    code: "CONNECTION_FAILED",
    detail: raw && !raw.includes("\n") ? raw : `Verbindung zum Controller${portSuffix} fehlgeschlagen.`,
    hint: "USB-Kabel neu verbinden, Treiber (CP210x/CH340) prüfen und Port erneut testen.",
  };
}

export function parseSmarthomeInfoLine(rawOutput: string): SmarthomeSerialInfo | null {
  const lines = String(rawOutput || "").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    const idx = trimmed.indexOf("SMARTHOME_INFO ");
    if (idx === -1) continue;
    const jsonPart = trimmed.slice(idx + "SMARTHOME_INFO ".length).trim();
    if (!jsonPart.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(jsonPart) as SmarthomeSerialInfo;
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // ignore malformed JSON line
    }
  }
  return null;
}

function classifyFromHints(port: string, label: string, vid?: string, pid?: string, byId?: string): DiscoveredSerialPort {
  const vidMatch = lookupUsbVidPid(vid, pid);
  const lower = `${port} ${label} ${byId || ""}`.toLowerCase();

  if (vidMatch) {
    let chip = vidMatch.chipHint;
    let boardId = vidMatch.boardId;
    if (lower.includes("esp32-s3") || lower.includes("esp32s3")) {
      chip = "ESP32-S3";
      boardId = "esp32s3-devkitc-1";
    } else if (lower.includes("esp32-c3") || lower.includes("esp32c3")) {
      chip = "ESP32-C3";
      boardId = "esp32c3-supermini";
    } else if (lower.includes("esp32-c6") || lower.includes("esp32c6")) {
      chip = "ESP32-C6";
      boardId = "esp32c6-devkitc-1";
    }
    return {
      port,
      path: port,
      name: label || vidMatch.label,
      label: label || vidMatch.label,
      chip,
      board_id: boardId,
      family: vidMatch.family,
      manufacturer: vidMatch.manufacturer,
      vid,
      pid,
      by_id: byId,
      connection_type: port.includes("ttyS") ? "serial" : "usb",
    };
  }

  let family: ControllerFamily = inferControllerFamily("", lower);
  let chip = "Serieller Mikrocontroller";
  let boardId = "esp32-devkit-30";
  let manufacturer = "USB-Seriell";

  if (lower.includes("arduino") || lower.includes("mega") || lower.includes("uno")) {
    family = "arduino";
    chip = lower.includes("mega") ? "ATmega2560" : "Arduino";
    boardId = lower.includes("mega") ? "arduino-mega-2560" : "arduino-uno";
    manufacturer = "Arduino";
  } else if (lower.includes("pico") || lower.includes("rp2040") || lower.includes("rp2350")) {
    family = "rp2040";
    chip = lower.includes("2350") ? "RP2350" : "RP2040";
    boardId = "rpi-pico-w";
    manufacturer = "Raspberry Pi";
  } else if (lower.includes("teensy")) {
    family = "other";
    chip = "Teensy 4.x";
    boardId = "teensy-40";
    manufacturer = "PJRC";
  } else if (lower.includes("stm32")) {
    family = "other";
    chip = "STM32F411";
    boardId = "stm32-blackpill-f411";
    manufacturer = "STMicroelectronics";
  } else if (lower.includes("s3")) {
    family = "esp32";
    chip = "ESP32-S3";
    boardId = "esp32s3-devkitc-1";
    manufacturer = "Espressif";
  } else if (lower.includes("c3")) {
    family = "esp32";
    chip = "ESP32-C3";
    boardId = "esp32c3-supermini";
    manufacturer = "Espressif";
  } else if (lower.includes("c6")) {
    family = "esp32";
    chip = "ESP32-C6";
    boardId = "esp32c6-devkitc-1";
    manufacturer = "Espressif";
  } else if (lower.includes("cp210") || lower.includes("ch34") || lower.includes("ch910") || lower.includes("slab") || lower.includes("esp") || lower.includes("ttyusb")) {
    family = "esp32";
    chip = "ESP32 / USB-UART";
    boardId = "esp32-devkit-30";
    manufacturer = "Espressif / USB-UART";
  }

  return {
    port,
    path: port,
    name: label || `Serielles Gerät (${path.basename(port)})`,
    label: label || `Serielles Gerät (${path.basename(port)})`,
    chip,
    board_id: boardId,
    family,
    manufacturer,
    vid,
    pid,
    by_id: byId,
    connection_type: port.includes("ttyS") ? "serial" : "usb",
  };
}

function readLinuxSysfsUsbMeta(devName: string): { vid?: string; pid?: string; product?: string; manufacturer?: string } {
  try {
    const ttySys = `/sys/class/tty/${devName}/device`;
    if (!fs.existsSync(ttySys)) return {};
    let cur = fs.realpathSync(ttySys);
    for (let depth = 0; depth < 4; depth++) {
      const vidPath = path.join(cur, "idVendor");
      const pidPath = path.join(cur, "idProduct");
      if (fs.existsSync(vidPath) && fs.existsSync(pidPath)) {
        const vid = fs.readFileSync(vidPath, "utf8").trim().toUpperCase();
        const pid = fs.readFileSync(pidPath, "utf8").trim().toUpperCase();
        const prodPath = path.join(cur, "product");
        const mfgPath = path.join(cur, "manufacturer");
        const product = fs.existsSync(prodPath) ? fs.readFileSync(prodPath, "utf8").trim() : undefined;
        const manufacturer = fs.existsSync(mfgPath) ? fs.readFileSync(mfgPath, "utf8").trim() : undefined;
        return { vid, pid, product, manufacturer };
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
    // ignore sysfs read failures
  }
  return {};
}

export function discoverSerialPorts(): SerialScanResult {
  const ports: DiscoveredSerialPort[] = [];
  const seen = new Set<string>();
  const addPort = (entry: DiscoveredSerialPort) => {
    const k = entry.port.trim().toUpperCase();
    if (!k || seen.has(k)) return;
    seen.add(k);
    ports.push(entry);
  };

  if (process.platform === "win32") {
    try {
      const psCmd =
        "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object { '{0}|||{1}|||{2}' -f $_.Name, $_.DeviceID, $_.Manufacturer }";
      const psOut = execFileSync("powershell", ["-NoProfile", "-Command", psCmd], {
        timeout: 3500,
        encoding: "utf8",
        windowsHide: true,
      });
      for (const line of String(psOut || "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const [namePart = "", devIdPart = "", mfgPart = ""] = trimmed.split("|||");
        const comMatch = namePart.match(/\((COM\d+)\)/i);
        if (!comMatch) continue;
        const com = comMatch[1].toUpperCase();
        const { vid, pid } = extractVidPidFromText(devIdPart);
        const item = classifyFromHints(com, namePart.trim(), vid, pid);
        if (mfgPart.trim() && item.manufacturer === "USB-Seriell") {
          item.manufacturer = mfgPart.trim();
        }
        addPort(item);
      }
    } catch {
      // fall through to registry fallback
    }

    if (ports.length === 0) {
      try {
        const regOut = execFileSync("reg", ["query", "HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM"], {
          timeout: 2500,
          encoding: "utf8",
          windowsHide: true,
        });
        for (const line of String(regOut || "").split(/\r?\n/)) {
          const m = line.match(/\b(COM\d+)\b/i);
          if (m) {
            const com = m[1].toUpperCase();
            addPort(classifyFromHints(com, `USB-Seriell (${com})`));
          }
        }
      } catch {
        // registry unavailable
      }
    }

    return {
      available: ports.length > 0,
      reason:
        ports.length === 0
          ? "Keine COM-Ports erkannt. Controller per USB-Datenkabel anschließen."
          : undefined,
      ports,
    };
  }

  if (process.platform === "darwin") {
    try {
      const devFiles = fs
        .readdirSync("/dev")
        .filter((f) => /^(cu\.(usbserial|usbmodem|SLAB_USBtoUART|wchusbserial).*)$/i.test(f))
        .sort();
      for (const f of devFiles) {
        const full = `/dev/${f}`;
        addPort(classifyFromHints(full, `USB-Seriell (${f})`));
      }
    } catch {
      // /dev unreadable
    }
    return {
      available: ports.length > 0,
      reason:
        ports.length === 0
          ? "Keine seriellen USB-Geräte (/dev/cu.usbserial*, /dev/cu.usbmodem*) erkannt."
          : undefined,
      ports,
    };
  }

  // Linux / POSIX
  const byIdMap = new Map<string, string>();
  try {
    const byIdDir = "/dev/serial/by-id";
    if (fs.existsSync(byIdDir)) {
      for (const name of fs.readdirSync(byIdDir)) {
        try {
          const target = fs.realpathSync(path.join(byIdDir, name));
          byIdMap.set(target, name);
        } catch {
          // ignore broken symlink
        }
      }
    }
  } catch {
    // ignore by-id error
  }

  try {
    const devFiles = fs
      .readdirSync("/dev")
      .filter((f) => /^(ttyUSB|ttyACM)\d+$/.test(f))
      .sort();
    for (const f of devFiles) {
      const full = `/dev/${f}`;
      const sysMeta = readLinuxSysfsUsbMeta(f);
      const byId = byIdMap.get(full);
      const label = sysMeta.product
        ? `${sysMeta.product} (${f})`
        : byId
          ? `${byId.replace(/^usb-/, "").replace(/-if\d+$/, "")} (${f})`
          : `USB-Seriell (${f})`;
      const item = classifyFromHints(full, label, sysMeta.vid, sysMeta.pid, byId);
      if (sysMeta.manufacturer && item.manufacturer === "USB-Seriell") {
        item.manufacturer = sysMeta.manufacturer;
      }
      addPort(item);
    }
  } catch {
    // /dev unreadable
  }

  return {
    available: ports.length > 0,
    reason:
      ports.length === 0
        ? "Keine seriellen USB-Geräte (/dev/ttyUSB*, /dev/ttyACM*) erkannt."
        : undefined,
    ports,
  };
}

let cachedToolchain: { value: FlashToolchainInfo; expiresAt: number } | null = null;
let inflightToolchainCheck: Promise<FlashToolchainInfo> | null = null;

function findCommandPathSync(cmd: string): string | null {
  try {
    const locator = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(locator, [cmd], { timeout: 1500, encoding: "utf8", windowsHide: true });
    const first = String(out || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

async function findCommandPathAsync(cmd: string): Promise<string | null> {
  try {
    const locator = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFileAsync(locator, [cmd], { timeout: 1500, encoding: "utf8", windowsHide: true });
    const first = String(stdout || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

function buildToolchainInfo(arduinoPath: string | null, pioPath: string | null, espPath: string | null): FlashToolchainInfo {
  const preferred = arduinoPath ? "arduino-cli" : pioPath ? "platformio" : null;
  const available = Boolean(preferred);
  return {
    available,
    preferred,
    arduino_cli: Boolean(arduinoPath),
    arduino_cli_path: arduinoPath,
    platformio: Boolean(pioPath),
    platformio_path: pioPath,
    esptool: Boolean(espPath),
    esptool_path: espPath,
    reason: available
      ? undefined
      : "Weder arduino-cli noch PlatformIO wurde auf dem Server gefunden. Nutze Browser-WebSerial oder den Sketch-Export.",
  };
}

export async function detectFlashToolchainsAsync(forceRefresh = false): Promise<FlashToolchainInfo> {
  const now = Date.now();
  if (!forceRefresh && cachedToolchain && cachedToolchain.expiresAt > now) {
    return cachedToolchain.value;
  }
  if (inflightToolchainCheck) return inflightToolchainCheck;

  inflightToolchainCheck = (async () => {
    try {
      const [arduinoPath, pioDirect, pioAlt, espDirect, espPy] = await Promise.all([
        findCommandPathAsync("arduino-cli"),
        findCommandPathAsync("pio"),
        findCommandPathAsync("platformio"),
        findCommandPathAsync("esptool"),
        findCommandPathAsync("esptool.py"),
      ]);
      const info = buildToolchainInfo(arduinoPath, pioDirect || pioAlt, espDirect || espPy);
      cachedToolchain = { value: info, expiresAt: Date.now() + TOOLCHAIN_CACHE_TTL_MS };
      return info;
    } finally {
      inflightToolchainCheck = null;
    }
  })();

  return inflightToolchainCheck;
}

export function detectFlashToolchains(): FlashToolchainInfo {
  const now = Date.now();
  if (cachedToolchain && cachedToolchain.expiresAt > now) {
    return cachedToolchain.value;
  }
  if (cachedToolchain) {
    void detectFlashToolchainsAsync(true);
    return cachedToolchain.value;
  }
  const arduinoPath = findCommandPathSync("arduino-cli");
  const pioPath = findCommandPathSync("pio") || findCommandPathSync("platformio");
  const espPath = findCommandPathSync("esptool") || findCommandPathSync("esptool.py");
  const info = buildToolchainInfo(arduinoPath, pioPath, espPath);
  cachedToolchain = { value: info, expiresAt: now + TOOLCHAIN_CACHE_TTL_MS };
  return info;
}

export async function probeSerialController(
  portRaw: string,
  options?: { timeoutMs?: number },
): Promise<PortProbeResult> {
  const port = String(portRaw || "").trim();
  if (!port) {
    return {
      ok: false,
      port: "",
      reachable: false,
      error: formatStructuredPortError("NO_CONTROLLER"),
    };
  }

  // Only accept serial ports returned by discoverSerialPorts() so arbitrary files can never be opened with O_RDWR
  const scanMatch = discoverSerialPorts().ports.find(
    (p) => p.port.toUpperCase() === port.toUpperCase(),
  );
  if (!scanMatch) {
    return {
      ok: false,
      port,
      reachable: false,
      error: formatStructuredPortError("NO_CONTROLLER", port),
    };
  }

  if (process.platform !== "win32" && !fs.existsSync(port)) {
    return {
      ok: false,
      port,
      reachable: false,
      error: formatStructuredPortError("NO_CONTROLLER", port),
    };
  }

  const timeoutMs = Math.max(400, Math.min(3000, Number(options?.timeoutMs) || 1200));

  try {
    let rawOutput = "";
    if (process.platform === "win32") {
      const safePort = port.replace(/'/g, "");
      const psScript = [
        `$sp = New-Object System.IO.Ports.SerialPort('${safePort}', 115200, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)`,
        `$sp.DtrEnable = $false; $sp.RtsEnable = $false; $sp.ReadTimeout = 350`,
        `$sp.Open()`,
        `try { $sp.WriteLine('SMARTHOME_INFO'); Start-Sleep -Milliseconds 400; while ($sp.BytesToRead -gt 0) { Write-Output $sp.ReadExisting() } } finally { if ($sp.IsOpen) { $sp.Close() } }`,
      ].join("; ");
      const res = await execFileAsync("powershell", ["-NoProfile", "-Command", psScript], {
        timeout: timeoutMs + 1500,
        encoding: "utf8",
        windowsHide: true,
      });
      rawOutput = `${res.stdout || ""}\n${res.stderr || ""}`;
    } else {
      const sttyFlag = process.platform === "darwin" ? "-f" : "-F";
      await execFileAsync("stty", [sttyFlag, port, "115200", "raw", "-echo", "-hupcl"], { timeout: 800 }).catch(() => {});

      rawOutput = await new Promise<string>((resolve, reject) => {
        let fd: number;
        try {
          fd = fs.openSync(port, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
        } catch (err) {
          reject(err);
          return;
        }
        const chunks: Buffer[] = [];
        try {
          fs.writeSync(fd, Buffer.from("SMARTHOME_INFO\n", "utf8"));
        } catch {
          // ignore transient write error
        }
        const timer = setInterval(() => {
          const buf = Buffer.alloc(1024);
          try {
            const bytes = fs.readSync(fd, buf, 0, buf.length, null);
            if (bytes > 0) chunks.push(buf.subarray(0, bytes));
          } catch {
            // EAGAIN expected with O_NONBLOCK
          }
        }, 60);
        setTimeout(() => {
          clearInterval(timer);
          try {
            fs.closeSync(fd);
          } catch {
            // ignore close error
          }
          resolve(Buffer.concat(chunks).toString("utf8"));
        }, Math.min(timeoutMs, 900));
      });
    }

    const info = parseSmarthomeInfoLine(rawOutput);
    return {
      ok: true,
      port,
      reachable: true,
      detected_chip: info?.chip || scanMatch.chip,
      detected_family: inferControllerFamily(scanMatch.board_id || "", info?.chip || scanMatch.chip || ""),
      smarthome_info: info,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code: PortErrorCode = /busy|ebusy|eacces|denied|permission/i.test(msg)
      ? "PORT_BUSY"
      : /enoent|not found/i.test(msg)
        ? "NO_CONTROLLER"
        : "CONNECTION_FAILED";
    return {
      ok: false,
      port,
      reachable: false,
      error: formatStructuredPortError(code, port),
    };
  }
}

export function resolveFlashTimeouts(opts?: { compileTimeoutMs?: number; uploadTimeoutMs?: number }): {
  compileTimeoutMs: number;
  uploadTimeoutMs: number;
} {
  const envCompile = Number(process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS || "");
  const envUpload = Number(process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS || "");
  const rawCompile = Number(opts?.compileTimeoutMs) || (Number.isFinite(envCompile) && envCompile > 0 ? envCompile : DEFAULT_COMPILE_TIMEOUT_MS);
  const rawUpload = Number(opts?.uploadTimeoutMs) || (Number.isFinite(envUpload) && envUpload > 0 ? envUpload : DEFAULT_UPLOAD_TIMEOUT_MS);
  return {
    compileTimeoutMs: Math.max(5_000, Math.round(rawCompile)),
    uploadTimeoutMs: Math.max(5_000, Math.round(rawUpload)),
  };
}

class ToolStageError extends Error {
  readonly code: PortErrorCode;
  readonly tailLog: string;
  constructor(code: PortErrorCode, tailLog: string) {
    super(tailLog || code);
    this.code = code;
    this.tailLog = tailLog;
  }
}

class TailRingBuffer {
  private chunks: Buffer[] = [];
  private totalBytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = MAX_TOOL_LOG_BYTES) {
    this.maxBytes = maxBytes;
  }

  append(chunk: Buffer | string): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    if (buf.length === 0) return;
    if (buf.length >= this.maxBytes) {
      this.chunks = [buf.subarray(buf.length - this.maxBytes)];
      this.totalBytes = this.maxBytes;
      return;
    }
    this.chunks.push(buf);
    this.totalBytes += buf.length;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 1) {
      const dropped = this.chunks.shift()!;
      this.totalBytes -= dropped.length;
    }
    if (this.totalBytes > this.maxBytes && this.chunks.length === 1) {
      const only = this.chunks[0];
      this.chunks[0] = only.subarray(only.length - this.maxBytes);
      this.totalBytes = this.chunks[0].length;
    }
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

export async function executeRealToolchainFlash(opts: {
  port: string;
  chip: string;
  boardId: string;
  sketchIno: string;
  platformioIni: string;
  compileTimeoutMs?: number;
  uploadTimeoutMs?: number;
  signal?: AbortSignal;
  onChildProcess?: (child: ChildProcess | null) => void;
  onProgress?: (stage: "compile" | "upload", pct: number, msg: string) => void;
}): Promise<{ ok: boolean; tool?: string; log: string; error?: StructuredPortError }> {
  const toolchain = await detectFlashToolchainsAsync();
  if (!toolchain.available || !toolchain.preferred) {
    return {
      ok: false,
      log: "",
      error: formatStructuredPortError("NO_FLASH_TOOLCHAIN", opts.port),
    };
  }

  if (opts.signal?.aborted) {
    return {
      ok: false,
      log: "",
      error: formatStructuredPortError("FLASH_CANCELLED", opts.port),
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-flash-"));
  const { compileTimeoutMs, uploadTimeoutMs } = resolveFlashTimeouts(opts);

  const runTool = (
    initialStage: "compile" | "upload",
    bin: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    onLine?: (text: string, setStage: (s: "compile" | "upload") => void) => void,
  ) =>
    new Promise<{ log: string }>((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new ToolStageError("FLASH_CANCELLED", ""));
        return;
      }

      let currentStage: "compile" | "upload" = initialStage;
      const ring = new TailRingBuffer(MAX_TOOL_LOG_BYTES);
      const child = spawn(bin, args, {
        cwd,
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      opts.onChildProcess?.(child);

      let settled = false;
      let cancelRequested = false;
      let timedOut = false;

      const cleanupListeners = () => {
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
        opts.onChildProcess?.(null);
      };

      const finishReject = (code: PortErrorCode) => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new ToolStageError(code, ring.toString().trim()));
      };

      const onAbort = () => {
        if (cancelRequested || settled) return;
        cancelRequested = true;
        clearTimeout(timer);
        void killProcessTree(child).finally(() => finishReject("FLASH_CANCELLED"));
      };

      if (opts.signal) {
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        if (settled || cancelRequested) return;
        timedOut = true;
        const timeoutCode: PortErrorCode = currentStage === "compile" ? "COMPILE_TIMEOUT" : "UPLOAD_TIMEOUT";
        void killProcessTree(child).finally(() => finishReject(timeoutCode));
      }, timeoutMs);

      const handleChunk = (chunk: Buffer | string) => {
        ring.append(chunk);
        if (onLine) {
          const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
          onLine(text, (s) => {
            currentStage = s;
          });
        }
      };

      child.stdout?.on("data", handleChunk);
      child.stderr?.on("data", handleChunk);

      child.once("error", (err) => {
        if (cancelRequested) {
          finishReject("FLASH_CANCELLED");
          return;
        }
        ring.append(`\n${err.message}`);
        finishReject(currentStage === "compile" ? "COMPILE_FAILED" : "UPLOAD_FAILED");
      });

      child.once("close", (code) => {
        if (settled) return;
        if (cancelRequested) {
          finishReject("FLASH_CANCELLED");
          return;
        }
        if (timedOut) {
          finishReject(currentStage === "compile" ? "COMPILE_TIMEOUT" : "UPLOAD_TIMEOUT");
          return;
        }
        if (code === 0) {
          settled = true;
          cleanupListeners();
          resolve({ log: ring.toString().trim() });
          return;
        }
        const failLog = ring.toString().trim();
        const busyOrPort = /could not open port|access is denied|permission denied|resource busy|ebusy/i.test(failLog);
        const failCode: PortErrorCode =
          busyOrPort ? "PORT_BUSY" : currentStage === "compile" ? "COMPILE_FAILED" : "UPLOAD_FAILED";
        finishReject(failCode);
      });
    });

  try {
    if (toolchain.preferred === "arduino-cli" && toolchain.arduino_cli_path) {
      const fqbnInfo = resolveEsp32Fqbn(opts.chip);
      if (!fqbnInfo.supported) {
        return {
          ok: false,
          log: fqbnInfo.reason || "",
          error: formatStructuredPortError("UNSUPPORTED_CONTROLLER", opts.port),
        };
      }
      const sketchDir = path.join(tmpDir, "smarthome_fw");
      const outDir = path.join(tmpDir, "build");
      fs.mkdirSync(sketchDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(sketchDir, "smarthome_fw.ino"), opts.sketchIno, "utf8");

      let compilePct = 15;
      const compileStartMs = Date.now();
      opts.onProgress?.("compile", compilePct, "Kompiliere Firmware (arduino-cli)…");
      const compileHeartbeat = setInterval(() => {
        const elapsedSec = Math.max(1, Math.round((Date.now() - compileStartMs) / 1000));
        if (compilePct < 54) compilePct = Math.min(54, compilePct + 1);
        opts.onProgress?.("compile", compilePct, `Kompiliere Firmware (arduino-cli, ${elapsedSec} s)…`);
      }, 2500);
      compileHeartbeat.unref?.();
      let cRes: { log: string };
      try {
        cRes = await runTool(
          "compile",
          toolchain.arduino_cli_path,
          ["compile", "--no-color", "--verbose", "--fqbn", fqbnInfo.fqbn, "--output-dir", outDir, sketchDir],
          sketchDir,
          compileTimeoutMs,
          (chunkText) => {
            if (/compiling sketch/i.test(chunkText)) {
              compilePct = Math.max(compilePct, 24);
            } else if (/compiling libraries/i.test(chunkText)) {
              compilePct = Math.max(compilePct, 36);
            } else if (/compiling core/i.test(chunkText)) {
              compilePct = Math.max(compilePct, 46);
            } else if (/linking everything/i.test(chunkText)) {
              compilePct = Math.max(compilePct, 54);
            } else if (compilePct < 52) {
              compilePct = Math.min(52, compilePct + 1);
            }
            opts.onProgress?.("compile", compilePct, "Kompiliere Firmware (arduino-cli)…");
          },
        );
      } finally {
        clearInterval(compileHeartbeat);
      }

      let uploadPct = 60;
      const onUploadOutput = (chunkText: string) => {
        const pctMatch = chunkText.match(/\((\d{1,3})\s*%\)/);
        if (pctMatch) {
          const devPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
          uploadPct = Math.min(96, Math.round(62 + (devPct / 100) * 34));
          opts.onProgress?.("upload", uploadPct, `Übertrage Firmware (${devPct}%)…`);
        } else if (/connecting/i.test(chunkText)) {
          opts.onProgress?.("upload", Math.max(uploadPct, 62), `Verbinde mit ${opts.port} (ggf. BOOT kurz halten)…`);
        } else if (uploadPct < 90) {
          uploadPct = Math.min(90, uploadPct + 2);
          opts.onProgress?.("upload", uploadPct, `Übertrage Firmware auf ${opts.port}…`);
        }
      };

      opts.onProgress?.("upload", uploadPct, `Übertrage Firmware auf ${opts.port}…`);
      let uRes: { log: string };
      try {
        uRes = await runTool(
          "upload",
          toolchain.arduino_cli_path,
          ["upload", "--no-color", "--verbose", "--fqbn", fqbnInfo.fqbn, "-p", opts.port, "--input-dir", outDir],
          sketchDir,
          uploadTimeoutMs,
          onUploadOutput,
        );
      } catch (uploadErr) {
        const rawErr = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        const canRetry115200 =
          /^esp32:esp32:(esp32|esp32s2|esp32s3|esp32c3|esp32c6)(:|$)/i.test(fqbnInfo.fqbn) &&
          !/FLASH_CANCELLED|PORT_BUSY/i.test(rawErr);
        if (!canRetry115200) throw uploadErr;
        const fqbnParts = fqbnInfo.fqbn.split(":");
        const optParts = fqbnParts.slice(3).join(":").split(",").filter((s) => s && !/^UploadSpeed=/i.test(s));
        optParts.push("UploadSpeed=115200");
        const fallbackFqbn = `${fqbnParts[0]}:${fqbnParts[1]}:${fqbnParts[2]}:${optParts.join(",")}`;
        uploadPct = 62;
        opts.onProgress?.("upload", uploadPct, `Wiederhole Upload auf ${opts.port} mit 115200 Baud (USB-A)…`);
        uRes = await runTool(
          "upload",
          toolchain.arduino_cli_path,
          ["upload", "--no-color", "--verbose", "--fqbn", fallbackFqbn, "-p", opts.port, "--input-dir", outDir],
          sketchDir,
          uploadTimeoutMs,
          onUploadOutput,
        );
      }
      return {
        ok: true,
        tool: "arduino-cli",
        log: [cRes.log, uRes.log].filter(Boolean).join("\n"),
      };
    }

    if (toolchain.platformio_path) {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "platformio.ini"), opts.platformioIni, "utf8");
      fs.writeFileSync(path.join(tmpDir, "src", "main.cpp"), opts.sketchIno, "utf8");

      let pioStage: "compile" | "upload" = "compile";
      let pioPct = 15;
      opts.onProgress?.("compile", pioPct, "Kompiliere Firmware (PlatformIO)…");
      const pRes = await runTool(
        "compile",
        toolchain.platformio_path,
        ["run", "-t", "upload", "--upload-port", opts.port],
        tmpDir,
        compileTimeoutMs + uploadTimeoutMs,
        (chunkText, setStage) => {
          if (/uploading|connecting\.\.\.|writing at 0x/i.test(chunkText)) {
            pioStage = "upload";
            setStage("upload");
            pioPct = Math.max(pioPct, 60);
          }
          const pctMatch = chunkText.match(/\((\d{1,3})\s*%\)/);
          if (pctMatch && pioStage === "upload") {
            const devPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
            pioPct = Math.min(96, Math.round(62 + (devPct / 100) * 34));
            opts.onProgress?.("upload", pioPct, `Übertrage Firmware (${devPct}%)…`);
          } else if (pioStage === "compile" && pioPct < 55) {
            pioPct = Math.min(55, pioPct + 2);
            opts.onProgress?.("compile", pioPct, "Kompiliere Firmware (PlatformIO)…");
          } else if (pioStage === "upload" && pioPct < 92) {
            pioPct = Math.min(92, pioPct + 2);
            opts.onProgress?.("upload", pioPct, `Übertrage Firmware auf ${opts.port}…`);
          }
        },
      );
      return {
        ok: true,
        tool: "platformio",
        log: pRes.log,
      };
    }

    return {
      ok: false,
      log: "",
      error: formatStructuredPortError("NO_FLASH_TOOLCHAIN", opts.port),
    };
  } catch (err) {
    if (err instanceof ToolStageError) {
      return {
        ok: false,
        log: err.tailLog,
        error: formatStructuredPortError(err.code, opts.port),
      };
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      log: rawMsg,
      error: formatStructuredPortError("FLASH_CANNOT_START", opts.port),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
