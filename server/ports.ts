import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inferControllerFamily, resolveEsp32Fqbn } from "./firmware-modules/hal.js";
import type { ControllerFamily } from "./firmware-modules/types.js";

const execFileAsync = promisify(execFile);

export type PortErrorCode =
  | "NO_CONTROLLER"
  | "PORT_BUSY"
  | "UNSUPPORTED_CONTROLLER"
  | "CONNECTION_FAILED"
  | "FLASH_CANNOT_START"
  | "NO_FLASH_TOOLCHAIN";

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

function findCommandPath(cmd: string): string | null {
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

export function detectFlashToolchains(): FlashToolchainInfo {
  const arduinoPath = findCommandPath("arduino-cli");
  const pioPath = findCommandPath("pio") || findCommandPath("platformio");
  const espPath = findCommandPath("esptool") || findCommandPath("esptool.py");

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

  if (process.platform !== "win32" && !fs.existsSync(port)) {
    return {
      ok: false,
      port,
      reachable: false,
      error: formatStructuredPortError("NO_CONTROLLER", port),
    };
  }

  const scanMatch = discoverSerialPorts().ports.find(
    (p) => p.port.toUpperCase() === port.toUpperCase(),
  );
  if (process.platform === "win32" && !scanMatch && !/^COM\d+$/i.test(port)) {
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
      // Non-blocking best-effort serial open/write/read without hanging
      rawOutput = await new Promise<string>((resolve, reject) => {
        try {
          execFileSync("stty", ["-F", port, "115200", "raw", "-echo", "-hupcl"], { timeout: 800 });
        } catch {
          // ignore stty failure if platform doesn't support -F
        }
        let fd: number;
        try {
          fd = fs.openSync(port, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
        } catch (err) {
          reject(err);
          return;
        }
        let collected = "";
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
          collected = Buffer.concat(chunks).toString("utf8");
          resolve(collected);
        }, Math.min(timeoutMs, 900));
      });
    }

    const info = parseSmarthomeInfoLine(rawOutput);
    return {
      ok: true,
      port,
      reachable: true,
      detected_chip: info?.chip || scanMatch?.chip,
      detected_family: inferControllerFamily(scanMatch?.board_id || "", info?.chip || scanMatch?.chip || ""),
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

export async function executeRealToolchainFlash(opts: {
  port: string;
  chip: string;
  boardId: string;
  sketchIno: string;
  platformioIni: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; tool?: string; log: string; error?: StructuredPortError }> {
  const toolchain = detectFlashToolchains();
  if (!toolchain.available || !toolchain.preferred) {
    return {
      ok: false,
      log: "",
      error: formatStructuredPortError("NO_FLASH_TOOLCHAIN", opts.port),
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-flash-"));
  const timeoutMs = Math.max(30_000, Math.min(300_000, Number(opts.timeoutMs) || 180_000));

  const runTool = (bin: string, args: string[], cwd: string) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(bin, args, { cwd, windowsHide: true });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        reject(new Error("FLASH_UPLOAD_TIMEOUT"));
      }, timeoutMs);
      child.stdout?.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr?.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve({ stdout, stderr });
        else reject(new Error(`${stderr || stdout || `Exit-Code ${code}`}`));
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

      const cRes = await runTool(
        toolchain.arduino_cli_path,
        ["compile", "--no-color", "--fqbn", fqbnInfo.fqbn, "--output-dir", outDir, sketchDir],
        sketchDir,
      );
      const uRes = await runTool(
        toolchain.arduino_cli_path,
        ["upload", "--no-color", "--fqbn", fqbnInfo.fqbn, "-p", opts.port, "--input-dir", outDir],
        sketchDir,
      );
      return {
        ok: true,
        tool: "arduino-cli",
        log: [cRes.stdout, uRes.stdout].filter(Boolean).join("\n"),
      };
    }

    if (toolchain.platformio_path) {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "platformio.ini"), opts.platformioIni, "utf8");
      fs.writeFileSync(path.join(tmpDir, "src", "main.cpp"), opts.sketchIno, "utf8");
      const pRes = await runTool(
        toolchain.platformio_path,
        ["run", "-t", "upload", "--upload-port", opts.port],
        tmpDir,
      );
      return {
        ok: true,
        tool: "platformio",
        log: [pRes.stdout, pRes.stderr].filter(Boolean).join("\n"),
      };
    }

    return {
      ok: false,
      log: "",
      error: formatStructuredPortError("NO_FLASH_TOOLCHAIN", opts.port),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      log: rawMsg,
      error: formatStructuredPortError(rawMsg || "FLASH_CANNOT_START", opts.port),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
