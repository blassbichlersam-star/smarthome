import fs from "node:fs";
import path from "node:path";
import {
  buildModularMacropadFirmware,
  FIRMWARE_BUILD_CONTEXT_SYMBOL,
  type FirmwareBuildContext,
} from "../server/firmware-modules/builder.js";
import {
  buildLibraryGuardsBlock,
  extractRequiredArduinoLibraries,
  getChipCapabilities,
  resolveEsp32Fqbn,
} from "../server/firmware-modules/hal.js";
import type { RequiredArduinoLibrary } from "../server/firmware-modules/types.js";

export type { RequiredArduinoLibrary };
export { extractRequiredArduinoLibraries, resolveEsp32Fqbn };

declare const __MACROPAD_BUILD_ID__: string | undefined;

export function getMacropadBuildId(): string {
  return typeof __MACROPAD_BUILD_ID__ !== "undefined" ? __MACROPAD_BUILD_ID__ : "dev";
}

const ANSI_ESCAPE_RE = /(?:\x1b\[|\x9b)[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function stripAnsiCodes(input: string): string {
  return String(input || "").replace(ANSI_ESCAPE_RE, "");
}

function extractJsonPayload(clean: string): string | null {
  const trimmed = clean.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // fall through to bracket scan
    }
  }
  const objIdx = trimmed.indexOf("{");
  const arrIdx = trimmed.indexOf("[");
  const start =
    objIdx === -1 ? arrIdx : arrIdx === -1 ? objIdx : Math.min(objIdx, arrIdx);
  if (start === -1) return null;
  const closeChar = trimmed[start] === "{" ? "}" : "]";
  const end = trimmed.lastIndexOf(closeChar);
  if (end <= start) return null;
  return trimmed.slice(start, end + 1);
}

export function findIncompatibleEsp32DirNames(dirNames: string[]): string[] {
  return dirNames.filter((name) => {
    const trimmed = String(name || "").trim();
    if (!/^\d+\.\d+\.\d+/.test(trimmed)) return false;
    return needsEsp32CoreSwitch(trimmed);
  });
}

export function parseInstalledEsp32CoreVersion(rawOutput: string): string | null {
  const clean = stripAnsiCodes(rawOutput).trim();
  if (!clean) return null;

  const jsonText = extractJsonPayload(clean);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as
        | { platforms?: Array<{ id?: string; installed_version?: string; installed?: string; version?: string }> }
        | Array<{ id?: string; installed_version?: string; installed?: string; version?: string }>;
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.platforms) ? parsed.platforms : [];
      const match = list.find((p) => String(p?.id || "").toLowerCase() === "esp32:esp32");
      if (match) {
        const ver = String(match.installed_version || match.installed || match.version || "").trim();
        return ver || null;
      }
    } catch {
      // fallback to plain-text parsing
    }
  }

  const m = clean.match(/^\s*esp32:esp32\s+(\d+\.\d+\.\d+[^\s]*)/m);
  return m ? m[1] : null;
}

export function needsEsp32CoreSwitch(installedVersion: string | null): boolean {
  if (!installedVersion) return true;
  const major = Number(String(installedVersion).trim().split(".")[0]);
  return !Number.isFinite(major) || major >= 4 || major < 2;
}

export function compareSemverDesc(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function pickCompatibleEsp32CoreVersion(searchOutput: string, fallback = "3.3.13"): string {
  const clean = stripAnsiCodes(searchOutput).trim();
  const candidates = new Set<string>();

  const jsonText = extractJsonPayload(clean);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as
        | { platforms?: Array<{ id?: string; releases?: Record<string, unknown>; installed_version?: string; latest_version?: string }> }
        | Array<{ id?: string; releases?: Record<string, unknown>; version?: string; Version?: string }>;
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.platforms) ? parsed.platforms : [];
      for (const item of list) {
        if (String(item?.id || "").toLowerCase() !== "esp32:esp32") continue;
        if (item.releases && typeof item.releases === "object") {
          for (const key of Object.keys(item.releases)) {
            if (/^[23]\.\d+\.\d+$/.test(key.trim())) candidates.add(key.trim());
          }
        }
        const single = String(
          (item as { version?: string; Version?: string; latest_version?: string }).version ||
            (item as { Version?: string }).Version ||
            (item as { latest_version?: string }).latest_version ||
            "",
        ).trim();
        if (/^[23]\.\d+\.\d+$/.test(single)) candidates.add(single);
      }
    } catch {
      // fallback to regex scanning
    }
  }

  for (const line of clean.split(/\r?\n/)) {
    const m = line.match(/\besp32:esp32\s+([23]\.\d+\.\d+)\b/);
    if (m) candidates.add(m[1]);
  }

  const v3 = Array.from(candidates)
    .filter((v) => v.startsWith("3."))
    .sort(compareSemverDesc);
  if (v3.length > 0) return v3[0];

  const v2 = Array.from(candidates)
    .filter((v) => v.startsWith("2."))
    .sort(compareSemverDesc);
  if (v2.length > 0) return v2[0];

  return fallback;
}

export function parseInstalledArduinoLibs(rawOutput: string): Set<string> {
  const clean = stripAnsiCodes(rawOutput).trim();
  const installed = new Set<string>();
  if (!clean) return installed;

  const jsonText = extractJsonPayload(clean);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as
        | { installed_libraries?: Array<{ library?: { name?: string }; name?: string }> }
        | Array<{ library?: { name?: string }; name?: string }>;
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.installed_libraries)
          ? parsed.installed_libraries
          : [];
      for (const entry of list) {
        const name = String(entry?.library?.name || entry?.name || "").trim();
        if (name) installed.add(name.toLowerCase());
      }
      return installed;
    } catch {
      // fallback to plain-text parsing
    }
  }

  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^Name\b/i.test(trimmed) || /^No libraries/i.test(trimmed)) continue;
    const cols = trimmed.split(/\s{2,}/);
    const libName = cols[0]?.trim();
    if (libName) installed.add(libName.toLowerCase());
  }
  return installed;
}

export function prepareStudioFirmwareFiles<
  T extends { sketchIno: string; includedModules: string[]; pluginEnabled?: boolean },
>(
  files: T,
  chipRaw: string,
  options?: { autoReconnectByTarget?: boolean[] },
): T & {
  files?: Record<string, string>;
  requiredLibraries: RequiredArduinoLibrary[];
  requiredCore: string;
  bleHidEnabled: boolean;
} {
  const chip = String(chipRaw || "esp32").trim().toLowerCase();
  const buildCtx = (files as unknown as Record<symbol, FirmwareBuildContext | undefined>)[FIRMWARE_BUILD_CONTEXT_SYMBOL];

  if (buildCtx && buildCtx.controller) {
    const modular = buildModularMacropadFirmware(buildCtx.controller, {
      ...buildCtx.opts,
      chipOverride: chip,
      autoReconnectByTarget: options?.autoReconnectByTarget ?? buildCtx.opts?.autoReconnectByTarget,
    });
    return {
      ...files,
      ...modular,
    };
  }

  // Fallback for synthetic/plain inputs (without FirmwareBuildContext): inspect without brittle regex mutations
  const hal = getChipCapabilities(chip);
  const sketchIno = String(files.sketchIno || "");
  const requiredLibraries = extractRequiredArduinoLibraries(sketchIno);
  const { headerNotes, guards } = buildLibraryGuardsBlock(requiredLibraries, sketchIno.includes("<BLEDevice.h>"));
  let outSketch = sketchIno;
  if (guards && outSketch.includes("#include <Arduino.h>") && !outSketch.includes("ESP_ARDUINO_VERSION_MAJOR")) {
    outSketch = outSketch.replace(" */\n#include <Arduino.h>", `${headerNotes}\n */\n#include <Arduino.h>\n${guards}`);
  }
  return {
    ...files,
    sketchIno: outSketch,
    requiredLibraries,
    requiredCore: hal.requiredCore,
    bleHidEnabled: outSketch.includes("#define BLE_HID_ENABLED 1"),
  };
}

export const DEFAULT_MACROPAD_COMPILE_TIMEOUT_MS = 900_000;
export const DEFAULT_MACROPAD_UPLOAD_TIMEOUT_MS = 180_000;

function parseTimeoutEnv(raw: string | undefined, fallbackMs: number, minMs = 15_000): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  return Math.max(minMs, Math.round(n));
}

export function resolveMacropadFlashTimeouts(): { compileTimeoutMs: number; uploadTimeoutMs: number } {
  const compileTimeoutMs = parseTimeoutEnv(
    process.env.MACROPAD_FLASH_COMPILE_TIMEOUT_MS || process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS,
    DEFAULT_MACROPAD_COMPILE_TIMEOUT_MS,
  );
  const uploadTimeoutMs = parseTimeoutEnv(
    process.env.MACROPAD_FLASH_UPLOAD_TIMEOUT_MS || process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS,
    DEFAULT_MACROPAD_UPLOAD_TIMEOUT_MS,
  );
  return { compileTimeoutMs, uploadTimeoutMs };
}

export function formatStudioFlashError(rawInput: string): string {
  const raw = stripAnsiCodes(rawInput).trim();
  if (/MACROPAD_FLASH_CANCELLED|FLASH_CANCELLED/i.test(raw)) {
    return "Kompilier-/Flash-Vorgang durch Benutzer abgebrochen (Exit-Code 0).";
  }
  if (/FLASH_COMPILE_TIMEOUT/i.test(raw)) {
    return "Zeitüberschreitung beim Kompilieren der ESP32-Firmware (Kompilierungs-Limit überschritten). Falls ein Virenscanner (z. B. Windows Defender) die Dateien in AppData\\Roaming\\MacropadStudio prüft, bitte kurz warten oder Limit über MACROPAD_FLASH_COMPILE_TIMEOUT_MS erhöhen.";
  }
  if (/FLASH_UPLOAD_TIMEOUT/i.test(raw)) {
    return "Zeitüberschreitung beim Übertragen auf den ESP32 (Kompilierung war erfolgreich, Upload auf den USB-Port hing). Halte am ESP32 beim Starten kurz die BOOT-Taste gedrückt, schließe andere Programme (Serial Monitor / Arduino IDE / Browser-WebSerial) oder stecke das USB-Kabel kurz neu an.";
  }
  if (/FLASH_EXEC_TIMEOUT/i.test(raw)) {
    return "Zeitüberschreitung bei der ESP32-Toolchain-Ausführung. Bitte Internetverbindung bzw. USB-Verbindung prüfen und erneut versuchen.";
  }
  if (/Failed to connect|Wrong boot mode|Timed out waiting for packet header|Serial port .* not found|does not exist/i.test(raw)) {
    return "ESP32 antwortet nicht im Bootloader-Modus oder der USB-Port ist nicht bereit. Halte beim Starten des Uploads die BOOT-Taste am ESP32 gedrückt (und tippe ggf. kurz EN/RST), oder prüfe USB-Datenkabel & Port-Auswahl.";
  }
  if (/Access is denied|Permission denied|Resource busy|could not open port|Cannot configure port/i.test(raw)) {
    return "USB-Port ist blockiert oder Zugriff verweigert (z. B. durch Serial Monitor, Arduino IDE oder aktive Web-Serial-Verbindung im Browser). Bitte Port freigeben bzw. ESP32 kurz ab- und wieder anstecken.";
  }
  if (/BLEDevice\.h:\s*No such file or directory|ESP32 Board-Paket 4\.x/i.test(raw)) {
    return "Inkompatibles ESP32-Boardpaket (4.x) erkannt: ESP32 Core 4.0+ hat BLEDevice.h entfernt. Macropad Studio wechselt automatisch auf ESP32 Core 3.x — bitte Flash erneut starten (oder in der Arduino IDE unter Boardverwalter 'esp32' Version 3.x wählen).";
  }
  if (/WebSocketsClient\.h:\s*No such file or directory/i.test(raw)) {
    return "Die Bibliothek 'WebSockets' (von Markus Sattler / Links2004) fehlt. Bitte erneut über Macropad Studio flashen oder in der Arduino IDE über den Bibliotheksverwalter 'WebSockets' installieren.";
  }
  if (/ArduinoJson\.h:\s*No such file or directory/i.test(raw)) {
    return "Die Bibliothek 'ArduinoJson' fehlt. Bitte über Macropad Studio flashen oder in der Arduino IDE über den Bibliotheksverwalter 'ArduinoJson' installieren.";
  }
  if (/Adafruit_NeoPixel\.h:\s*No such file or directory/i.test(raw)) {
    return "Die Bibliothek 'Adafruit NeoPixel' fehlt. Bitte über Macropad Studio flashen oder in der Arduino IDE über den Bibliotheksverwalter 'Adafruit NeoPixel' installieren.";
  }
  if (/^Command failed:/i.test(raw) && !/\n/.test(raw)) {
    return "arduino-cli wurde ohne Detailmeldung abgebrochen (möglicherweise USB-Port getrennt, durch anderes Programm/Virenscanner blockiert oder Zeitüberschreitung). Bitte USB-Kabel & COM-Port prüfen und Flash erneut starten.";
  }
  return raw;
}

/**
 * Writes companion firmware files (headers/sources) safely into a target build directory.
 * Blocks absolute paths, path traversal (`..`), and skips overwriting the main sketch entry.
 */
export function writeFirmwareCompanionFiles(
  targetDir: string,
  extraFiles?: Record<string, string>,
  skipBasenames: string[] = ["macropad_fw.ino", "macropad.ino", "main.cpp", "platformio.ini"],
): string[] {
  if (!extraFiles || typeof extraFiles !== "object") return [];
  const written: string[] = [];
  const rootResolved = path.resolve(targetDir);
  const skipSet = new Set(skipBasenames.map((s) => s.toLowerCase()));

  for (const [rawRel, content] of Object.entries(extraFiles)) {
    if (typeof content !== "string") continue;
    const rawStr = String(rawRel || "");
    if (!rawStr || rawStr.includes("\0") || rawStr.startsWith("/") || rawStr.startsWith("\\") || /^[a-zA-Z]:/.test(rawStr)) {
      continue;
    }
    const normalized = rawStr.replace(/\\/g, "/");
    if (!normalized || normalized.split("/").some((seg) => seg === ".." || seg === ".")) {
      continue;
    }
    const base = path.posix.basename(normalized).toLowerCase();
    if (skipSet.has(base)) continue;
    if (skipSet.has("macropad_fw.ino") && base.endsWith(".ino")) continue;
    const dest = path.resolve(rootResolved, normalized);
    if (!dest.startsWith(rootResolved + path.sep)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, "utf8");
    written.push(normalized);
  }
  return written;
}

/**
 * Returns a persistent per-FQBN build cache directory so arduino-cli reuses
 * compiled ESP32 core and library objects across flashes instead of recompiling
 * everything from scratch every time.
 */
export function resolveArduinoBuildCacheDir(dataDir: string, fqbn: string): string {
  const safeFqbn = String(fqbn || "default")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 96) || "default";
  return path.join(dataDir, "arduino-build-cache", safeFqbn);
}

/**
 * Detects compiler/linker errors caused by a stale or partially written build cache.
 */
export function shouldResetArduinoBuildCache(rawError: string): boolean {
  return /file truncated|undefined reference to `|cannot open .*\.a:|archive has no index|internal compiler error|error reading .*\.o|ld returned \d+ exit status/i.test(
    String(rawError || ""),
  );
}

/**
 * Caps parallel compiler processes so Windows laptops / Defender do not thrash
 * RAM or stall silently during ESP32 compilation (`--jobs 0` can overload hosts).
 */
export function resolveSafeCompileJobs(cpuCount: number, platform: string = process.platform): number {
  const n = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 2;
  if (platform === "win32") {
    return Math.max(1, Math.min(2, Math.floor(n / 2) || 1));
  }
  return Math.max(1, Math.min(4, n));
}

/**
 * Appends or replaces `UploadSpeed=<baud>` on ESP32 FQBN strings when safe
 * (helps Windows USB-A CH340/CP2102/FTDI adapters that drop packets at 921600).
 */
export function applyUploadSpeedToFqbn(baseFqbn: string, baud: number): string {
  const clean = String(baseFqbn || "").trim();
  if (!clean) return clean;
  const safeBaud = Math.max(9600, Math.min(921600, Math.round(Number(baud) || 115200)));
  const parts = clean.split(":");
  if (parts.length < 3) return clean;
  const boardId = parts[2].toLowerCase();
  // Only UART-programmable ESP32 targets benefit reliably from UploadSpeed overrides.
  if (!["esp32", "esp32s2", "esp32s3", "esp32c3", "esp32c6"].includes(boardId)) {
    return clean;
  }
  const rawOpts = parts.slice(3).join(":");
  const optList = rawOpts
    ? rawOpts
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && !/^UploadSpeed=/i.test(s))
    : [];
  optList.push(`UploadSpeed=${safeBaud}`);
  return `${parts[0]}:${parts[1]}:${parts[2]}:${optList.join(",")}`;
}

/**
 * Returns true when an esptool / arduino-cli upload failure indicates a serial
 * timing or USB-A bridge issue worth retrying once at 115200 baud.
 */
export function shouldRetryUploadAtLowerBaud(rawError: string): boolean {
  const msg = String(rawError || "");
  if (/FLASH_CANCELLED|MACROPAD_FLASH_CANCELLED|PORT_BUSY|Access is denied|Permission denied|Resource busy|could not open port|not found|does not exist|unknown.*option.*UploadSpeed/i.test(msg)) {
    return false;
  }
  return /Failed to connect|Timed out waiting for packet header|SerialTimeoutException|serial timeout|serial data|A fatal error occurred|Packet content transfer stopped|Invalid head of packet|CRC|No serial data received|FLASH_UPLOAD_TIMEOUT/i.test(
    msg,
  );
}

/**
 * Builds deterministic `arduino-cli compile` arguments with `--verbose` so
 * live compilation output advances progress beyond 20% and avoids silent hangs.
 * Uses an isolated `--build-path` only when explicitly requested.
 */
export function buildArduinoCompileArgs(opts: {
  fqbn: string;
  outputDir: string;
  sketchDir: string;
  buildPath?: string;
  jobs?: number;
}): string[] {
  const args = [
    "compile",
    "--no-color",
    "--verbose",
    "--jobs",
    String(Math.max(1, Math.min(8, Math.round(opts.jobs ?? 2)))),
    "--fqbn",
    opts.fqbn,
  ];
  if (opts.buildPath) {
    args.push("--build-path", opts.buildPath);
  }
  args.push("--output-dir", opts.outputDir, opts.sketchDir);
  return args;
}

/**
 * Builds `arduino-cli upload` arguments with `--verbose` for real esptool
 * percentage progress and optional USB-A baud override.
 */
export function buildArduinoUploadArgs(opts: {
  fqbn: string;
  port: string;
  inputDir: string;
  uploadSpeed?: number;
}): string[] {
  const fqbn = opts.uploadSpeed ? applyUploadSpeedToFqbn(opts.fqbn, opts.uploadSpeed) : opts.fqbn;
  return [
    "upload",
    "--no-color",
    "--verbose",
    "--fqbn",
    fqbn,
    "-p",
    opts.port,
    "--input-dir",
    opts.inputDir,
  ];
}

function measureDirBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += measureDirBytes(full);
      } else {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore disappearing temp file
        }
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return total;
}

/**
 * Safely deletes persistent Arduino/PlatformIO build caches inside `dataDir`
 * without touching projects, tokens, or toolchain binaries.
 */
export function clearMacropadBuildCaches(dataDir: string): { removed: string[]; bytesFreed: number } {
  const cacheNames = ["arduino-build-cache", "pio-build-cache"];
  const removed: string[] = [];
  let bytesFreed = 0;
  const resolvedRoot = path.resolve(dataDir);

  for (const name of cacheNames) {
    const target = path.resolve(resolvedRoot, name);
    if (!target.startsWith(resolvedRoot + path.sep)) continue;
    if (!fs.existsSync(target)) continue;
    bytesFreed += measureDirBytes(target);
    try {
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // ignore locked files
    }
  }
  return { removed, bytesFreed };
}

