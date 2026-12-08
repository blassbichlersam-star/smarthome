export interface RequiredArduinoLibrary {
  name: string;
  include: string;
  authorHint: string;
  reason: string;
}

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

export function resolveEsp32Fqbn(chipRaw: string): { supported: boolean; fqbn: string; reason?: string } {
  const chip = String(chipRaw || "esp32").trim().toLowerCase();
  if (chip === "esp32s3") return { supported: true, fqbn: "esp32:esp32:esp32s3:CDCOnBoot=cdc" };
  if (chip === "esp32s2") return { supported: true, fqbn: "esp32:esp32:esp32s2:CDCOnBoot=cdc" };
  if (chip === "esp32c3") return { supported: true, fqbn: "esp32:esp32:esp32c3" };
  if (chip === "esp32c6") return { supported: true, fqbn: "esp32:esp32:esp32c6" };
  if (chip === "esp32c5") return { supported: true, fqbn: "esp32:esp32:esp32c5" };
  if (chip === "esp32h2") return { supported: true, fqbn: "esp32:esp32:esp32h2" };
  if (chip === "esp32") return { supported: true, fqbn: "esp32:esp32:esp32" };
  return {
    supported: false,
    fqbn: "",
    reason: `Direktes ESP32-Flashen per arduino-cli wird für '${chip}' nicht direkt unterstützt. Bitte nutze den manuellen Sketch/Export für dieses Board.`,
  };
}

export function extractRequiredArduinoLibraries(sketchIno: string): RequiredArduinoLibrary[] {
  const libs: RequiredArduinoLibrary[] = [];
  if (sketchIno.includes("<Adafruit_NeoPixel.h>")) {
    libs.push({
      name: "Adafruit NeoPixel",
      include: "Adafruit_NeoPixel.h",
      authorHint: "Adafruit",
      reason: "WS2812 / NeoPixel Status- & Zusatz-LEDs",
    });
  }
  if (sketchIno.includes("<WebSocketsClient.h>")) {
    libs.push({
      name: "WebSockets",
      include: "WebSocketsClient.h",
      authorHint: "Markus Sattler (Links2004)",
      reason: "SmartHome WebSocket-Verbindung",
    });
  }
  if (sketchIno.includes("<ArduinoJson.h>")) {
    libs.push({
      name: "ArduinoJson",
      include: "ArduinoJson.h",
      authorHint: "Benoit Blanchon",
      reason: "SmartHome JSON-Nachrichten",
    });
  }
  return libs;
}

export function prepareStudioFirmwareFiles<
  T extends { sketchIno: string; includedModules: string[]; pluginEnabled?: boolean },
>(
  files: T,
  chipRaw: string,
): T & { requiredLibraries: RequiredArduinoLibrary[]; requiredCore: string } {
  const chip = String(chipRaw || "esp32").trim().toLowerCase();
  let sketchIno = files.sketchIno;
  let includedModules = [...(files.includedModules || [])];

  // ESP32-S2 has no Bluetooth/BLE hardware; strip BLEDevice includes & force DIRECT_BLE_ENABLED 0
  if (chip === "esp32s2" && sketchIno.includes("<BLEDevice.h>")) {
    sketchIno = sketchIno
      .replace("#include <BLEDevice.h>\n", "")
      .replace("#include <BLEUtils.h>\n", "")
      .replace("#include <BLEClient.h>\n", "")
      .replace("#define DIRECT_BLE_ENABLED 1", "#define DIRECT_BLE_ENABLED 0");
    includedModules = includedModules.filter((m) => !m.startsWith("BLE GATT Treiber:"));
    includedModules.push("Hinweis: ESP32-S2 besitzt kein Bluetooth/BLE (Direkt-BLE deaktiviert)");
  }

  const requiredLibraries = extractRequiredArduinoLibraries(sketchIno);
  const usesBleDevice = sketchIno.includes("<BLEDevice.h>");

  const guards: string[] = [];
  if (usesBleDevice) {
    guards.push(
      `#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 4`,
      `#error "ESP32 Board-Paket 4.x entfernt BLEDevice.h. Bitte im Arduino Boardverwalter 'esp32' Version 3.x (z. B. 3.3.x) auswaehlen oder direkt ueber Macropad Studio flashen."`,
      `#endif`,
    );
  }
  for (const lib of requiredLibraries) {
    guards.push(
      `#if defined(__has_include) && !__has_include(<${lib.include}>)`,
      `#error "Fehlende Bibliothek '${lib.name}' (${lib.authorHint}): Bitte im Arduino Bibliotheksverwalter installieren oder direkt ueber Macropad Studio flashen."`,
      `#endif`,
    );
  }

  if (guards.length > 0 && sketchIno.includes("#include <Arduino.h>")) {
    const reqSummary = [
      ` * Arduino IDE Hinweise: Board-Paket 'esp32' Version 3.x${usesBleDevice ? " (erforderlich fuer BLEDevice.h)" : ""}`,
      requiredLibraries.length > 0
        ? ` * Benoetigte Bibliotheken (Bibliotheksverwalter): ${requiredLibraries.map((l) => `${l.name} [${l.authorHint}]`).join(", ")}`
        : " * Benoetigte Bibliotheken: Keine zusaetzlichen externen Bibliotheken erforderlich",
    ].join("\n");

    sketchIno = sketchIno
      .replace(" */\n#include <Arduino.h>", `${reqSummary}\n */\n#include <Arduino.h>\n${guards.join("\n")}`);
  }

  return {
    ...files,
    sketchIno,
    includedModules,
    requiredLibraries,
    requiredCore: "esp32:esp32 (3.x)",
  };
}

export function formatStudioFlashError(rawInput: string): string {
  const raw = stripAnsiCodes(rawInput).trim();
  if (/FLASH_COMPILE_TIMEOUT/i.test(raw)) {
    return "Zeitüberschreitung beim Kompilieren der ESP32-Firmware (über 5 Minuten). Falls ein Virenscanner (z. B. Windows Defender) die Dateien in AppData\\Roaming\\MacropadStudio prüft, bitte kurz warten oder erneut starten.";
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
