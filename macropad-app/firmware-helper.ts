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

function supportsBleChip(chip: string): boolean {
  return chip === "esp32" || chip === "esp32c3" || chip === "esp32c6" || chip === "esp32h2" || chip === "esp32s3";
}

function boardHasNativeUsbHid(chip: string, sketchIno: string): boolean {
  return chip === "esp32s2" || chip === "esp32s3" || sketchIno.includes('#include "USBHIDKeyboard.h"');
}

function sketchNeedsBleHid(sketchIno: string): boolean {
  const hasMacroSteps =
    sketchIno.includes("DACT_HID_HOTKEY") &&
    (sketchIno.includes("DACT_HID_HOTKEY,") ||
      sketchIno.includes("DACT_HID_TEXT,") ||
      sketchIno.includes("DACT_HID_MEDIA,") ||
      /LocalMacroRule localMacroRules\[\]\s*=/.test(sketchIno));
  return hasMacroSteps;
}

const BLE_HID_CPP_SUPPORT = `
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
static const uint8_t MACROPAD_HID_REPORT_MAP[] = {
  // Report ID 1: Standard Keyboard (Modifiers + 6 Keys)
  0x05, 0x01,       // Usage Page (Generic Desktop)
  0x09, 0x06,       // Usage (Keyboard)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x01,       //   Report ID (1)
  0x05, 0x07,       //   Usage Page (Keyboard/Keypad)
  0x19, 0xE0,       //   Usage Minimum (Left Control)
  0x29, 0xE7,       //   Usage Maximum (Right GUI)
  0x15, 0x00,       //   Logical Minimum (0)
  0x25, 0x01,       //   Logical Maximum (1)
  0x75, 0x01,       //   Report Size (1)
  0x95, 0x08,       //   Report Count (8)
  0x81, 0x02,       //   Input (Data, Variable, Absolute)
  0x95, 0x01,       //   Report Count (1)
  0x75, 0x08,       //   Report Size (8)
  0x81, 0x01,       //   Input (Constant)
  0x95, 0x06,       //   Report Count (6)
  0x75, 0x08,       //   Report Size (8)
  0x15, 0x00,       //   Logical Minimum (0)
  0x25, 0x73,       //   Logical Maximum (115 / F24)
  0x05, 0x07,       //   Usage Page (Keyboard/Keypad)
  0x19, 0x00,       //   Usage Minimum (0)
  0x29, 0x73,       //   Usage Maximum (115)
  0x81, 0x00,       //   Input (Data, Array)
  0xC0,             // End Collection

  // Report ID 2: Consumer Control (Media / Volume)
  0x05, 0x0C,       // Usage Page (Consumer)
  0x09, 0x01,       // Usage (Consumer Control)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x02,       //   Report ID (2)
  0x15, 0x00,       //   Logical Minimum (0)
  0x26, 0xFF, 0x03, //   Logical Maximum (0x03FF)
  0x19, 0x00,       //   Usage Minimum (0)
  0x2A, 0xFF, 0x03, //   Usage Maximum (0x03FF)
  0x75, 0x10,       //   Report Size (16)
  0x95, 0x01,       //   Report Count (1)
  0x81, 0x00,       //   Input (Data, Array)
  0xC0              // End Collection
};

BLEServer* bleHidServer = nullptr;
BLEHIDDevice* bleHidDevice = nullptr;
BLECharacteristic* bleHidInputKey = nullptr;
BLECharacteristic* bleHidInputMedia = nullptr;
volatile bool bleHidConnected = false;
volatile bool bleHidWasEverPaired = false;
uint32_t bleHidLastAdvKeepaliveMs = 0;

class MacropadBleHidCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override {
    (void)pServer;
    bool wasPaired = bleHidWasEverPaired;
    bleHidConnected = true;
    bleHidWasEverPaired = true;
    Serial.printf("{\\"t\\":\\"ble_hid\\",\\"connected\\":true,\\"reconnected\\":%s}\\n", wasPaired ? "true" : "false");
  }
  void onDisconnect(BLEServer* pServer) override {
    (void)pServer;
    bleHidConnected = false;
    Serial.println("{\\"t\\":\\"ble_hid\\",\\"connected\\":false,\\"status\\":\\"out_of_range\\"}");
    bleHidLastAdvKeepaliveMs = millis();
    BLEDevice::startAdvertising();
  }
};

void startBleHidService() {
  bleHidServer = BLEDevice::createServer();
  bleHidServer->setCallbacks(new MacropadBleHidCallbacks());
  bleHidDevice = new BLEHIDDevice(bleHidServer);
  bleHidInputKey = bleHidDevice->inputReport(1);
  bleHidInputMedia = bleHidDevice->inputReport(2);
  bleHidDevice->manufacturer()->setValue("Macropad Studio");
  bleHidDevice->pnp(0x02, 0xe502, 0xa111, 0x0210);
  bleHidDevice->hidInfo(0x00, 0x01);

  BLESecurity::setAuthenticationMode(ESP_LE_AUTH_BOND);
  BLESecurity::setCapability(ESP_IO_CAP_NONE);
  BLESecurity::setInitEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  BLESecurity::setRespEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);

  bleHidDevice->reportMap((uint8_t*)MACROPAD_HID_REPORT_MAP, sizeof(MACROPAD_HID_REPORT_MAP));
  bleHidDevice->startServices();
  bleHidDevice->setBatteryLevel(100);

  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->setAppearance(HID_KEYBOARD);
  adv->addServiceUUID(bleHidDevice->hidService()->getUUID());
  adv->setScanResponse(true);
  adv->setMinPreferred(0x06);
  adv->setMaxPreferred(0x12);
  bleHidLastAdvKeepaliveMs = millis();
  BLEDevice::startAdvertising();
}

void maintainBleHidAdvertising(uint32_t now) {
  if (!bleHidConnected && (int32_t)(now - bleHidLastAdvKeepaliveMs) >= 4000) {
    bleHidLastAdvKeepaliveMs = now;
    BLEDevice::startAdvertising();
  }
}

uint8_t asciiToBleHidUsage(char c, uint8_t& modOut) {
  modOut = 0;
  if (c >= 'a' && c <= 'z') return (uint8_t)(0x04 + (c - 'a'));
  if (c >= 'A' && c <= 'Z') { modOut = 0x02; return (uint8_t)(0x04 + (c - 'A')); }
  if (c >= '1' && c <= '9') return (uint8_t)(0x1E + (c - '1'));
  if (c == '0') return 0x27;
  switch (c) {
    case '\\n': case '\\r': return 0x28;
    case '\\t': return 0x2B;
    case ' ': return 0x2C;
    case '!': modOut = 0x02; return 0x1E;
    case '@': modOut = 0x02; return 0x1F;
    case '#': modOut = 0x02; return 0x20;
    case '$': modOut = 0x02; return 0x21;
    case '%': modOut = 0x02; return 0x22;
    case '^': modOut = 0x02; return 0x23;
    case '&': modOut = 0x02; return 0x24;
    case '*': modOut = 0x02; return 0x25;
    case '(': modOut = 0x02; return 0x26;
    case ')': modOut = 0x02; return 0x27;
    case '-': return 0x2D;
    case '_': modOut = 0x02; return 0x2D;
    case '=': return 0x2E;
    case '+': modOut = 0x02; return 0x2E;
    case '[': return 0x2F;
    case '{': modOut = 0x02; return 0x2F;
    case ']': return 0x30;
    case '}': modOut = 0x02; return 0x30;
    case '\\\\': return 0x31;
    case '|': modOut = 0x02; return 0x31;
    case ';': return 0x33;
    case ':': modOut = 0x02; return 0x33;
    case '\\'': return 0x34;
    case '"': modOut = 0x02; return 0x34;
    case '\`': return 0x35;
    case '~': modOut = 0x02; return 0x35;
    case ',': return 0x36;
    case '<': modOut = 0x02; return 0x36;
    case '.': return 0x37;
    case '>': modOut = 0x02; return 0x37;
    case '/': return 0x38;
    case '?': modOut = 0x02; return 0x38;
    default: return 0;
  }
}

void sendBleKeyboardReport(uint8_t mod, const uint8_t keys[6]) {
  if (!bleHidConnected || !bleHidInputKey) return;
  uint8_t rep[8] = { mod, 0x00, keys[0], keys[1], keys[2], keys[3], keys[4], keys[5] };
  bleHidInputKey->setValue(rep, sizeof(rep));
  bleHidInputKey->notify();
}

void releaseBleKeyboard() {
  uint8_t empty[6] = { 0, 0, 0, 0, 0, 0 };
  sendBleKeyboardReport(0, empty);
}

void triggerBleHidHotkey(const char* combo) {
  if (!combo || !bleHidConnected || !bleHidInputKey) return;
  uint8_t mod = 0;
  uint8_t keys[6] = { 0, 0, 0, 0, 0, 0 };
  uint8_t kCount = 0;
  String s = String(combo);
  int start = 0;
  while (start < (int)s.length()) {
    int plus = s.indexOf('+', start);
    String tok = (plus >= 0 ? s.substring(start, plus) : s.substring(start));
    tok.trim();
    tok.toUpperCase();
    uint8_t code = 0;
    if (tok == "CTRL" || tok == "CONTROL" || tok == "STRG") mod |= 0x01;
    else if (tok == "SHIFT") mod |= 0x02;
    else if (tok == "ALT") mod |= 0x04;
    else if (tok == "GUI" || tok == "WIN" || tok == "CMD") mod |= 0x08;
    else if (tok == "ALTGR") mod |= 0x40;
    else if (tok == "ENTER" || tok == "RETURN") code = 0x28;
    else if (tok == "ESC" || tok == "ESCAPE") code = 0x29;
    else if (tok == "BACKSPACE") code = 0x2A;
    else if (tok == "TAB") code = 0x2B;
    else if (tok == "SPACE") code = 0x2C;
    else if (tok == "INSERT" || tok == "INS") code = 0x49;
    else if (tok == "HOME" || tok == "POS1") code = 0x4A;
    else if (tok == "PAGEUP" || tok == "PGUP") code = 0x4B;
    else if (tok == "DELETE" || tok == "DEL") code = 0x4C;
    else if (tok == "END" || tok == "ENDE") code = 0x4D;
    else if (tok == "PAGEDOWN" || tok == "PGDN") code = 0x4E;
    else if (tok == "RIGHT") code = 0x4F;
    else if (tok == "LEFT") code = 0x50;
    else if (tok == "DOWN") code = 0x51;
    else if (tok == "UP") code = 0x52;
    else if (tok.startsWith("F") && tok.length() >= 2 && isDigit(tok.charAt(1))) {
      int fnum = tok.substring(1).toInt();
      if (fnum >= 1 && fnum <= 12) code = (uint8_t)(0x3A + (fnum - 1));
      else if (fnum >= 13 && fnum <= 24) code = (uint8_t)(0x68 + (fnum - 13));
    } else if (tok.length() == 1) {
      uint8_t dummyMod = 0;
      code = asciiToBleHidUsage((char)tolower(tok.charAt(0)), dummyMod);
    }
    if (code != 0 && kCount < 6) keys[kCount++] = code;
    if (plus < 0) break;
    start = plus + 1;
  }
  sendBleKeyboardReport(mod, keys);
  delay(24);
  releaseBleKeyboard();
  delay(12);
}

void triggerBleHidText(const char* text) {
  if (!text || !bleHidConnected || !bleHidInputKey) return;
  for (size_t i = 0; text[i] != '\\0'; i++) {
    uint8_t mod = 0;
    uint8_t code = asciiToBleHidUsage(text[i], mod);
    if (code == 0) continue;
    uint8_t keys[6] = { code, 0, 0, 0, 0, 0 };
    sendBleKeyboardReport(mod, keys);
    delay(12);
    releaseBleKeyboard();
    delay(12);
  }
}

void triggerBleHidMedia(const char* mediaCmd) {
  if (!mediaCmd || !bleHidConnected || !bleHidInputMedia) return;
  uint16_t usage = 0;
  if (strcmp(mediaCmd, "play_pause") == 0) usage = 0x00CD;
  else if (strcmp(mediaCmd, "next") == 0) usage = 0x00B5;
  else if (strcmp(mediaCmd, "prev") == 0) usage = 0x00B6;
  else if (strcmp(mediaCmd, "vol_up") == 0) usage = 0x00E9;
  else if (strcmp(mediaCmd, "vol_down") == 0) usage = 0x00EA;
  else if (strcmp(mediaCmd, "mute") == 0) usage = 0x00E2;
  if (usage == 0) return;
  uint8_t pressBuf[2] = { (uint8_t)(usage & 0xFF), (uint8_t)(usage >> 8) };
  bleHidInputMedia->setValue(pressBuf, 2);
  bleHidInputMedia->notify();
  delay(20);
  uint8_t relBuf[2] = { 0x00, 0x00 };
  bleHidInputMedia->setValue(relBuf, 2);
  bleHidInputMedia->notify();
  delay(10);
}
#endif
`;

const BLE_CLIENT_CONNECT_HELPER = `
#if DIRECT_BLE_ENABLED
static String discoveredBleMac[16];
static uint8_t discoveredBleType[16];
static bool discoveredBleValid[16] = { false };
static BLEClient* bleClients[16] = { nullptr };
static BLERemoteCharacteristic* bleWriteChars[16] = { nullptr };
static volatile bool bleClientReady[16] = { false };
static bool bleWasEverPaired[16] = { false };
static bool blePendingResync[16] = { false };
static bool bleAutoReconnect[16] = { true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true };
static uint32_t bleNextRetryMs[16] = { 0 };
static uint8_t bleRetryCount[16] = { 0 };
static int bleLastRssi[16] = { 0 };
static Preferences blePairPrefs;
static uint32_t bleGlobalScanCooldownMs = 0;
static uint32_t bleRssiSampleMs = 0;

bool applyDirectTarget(size_t targetIdx);

uint32_t computeBleBackoffMs(uint8_t retryIdx) {
  uint8_t clamped = retryIdx > 4 ? 4 : retryIdx;
  uint32_t ms = 2000UL << clamped;
  return ms > 30000UL ? 30000UL : ms;
}

void savePairedBleTargetToNvs(size_t idx, const String& mac, uint8_t addrType) {
  if (idx >= 16 || mac.length() < 11) return;
  if (blePairPrefs.begin("mp_ble", false)) {
    char km[8], kt[8], kp[8];
    snprintf(km, sizeof(km), "m%u", (unsigned)idx);
    snprintf(kt, sizeof(kt), "t%u", (unsigned)idx);
    snprintf(kp, sizeof(kp), "p%u", (unsigned)idx);
    blePairPrefs.putString(km, mac);
    blePairPrefs.putUChar(kt, addrType);
    blePairPrefs.putBool(kp, true);
    blePairPrefs.end();
  }
}

class MacropadBleTargetClientCallbacks : public BLEClientCallbacks {
  size_t _idx;
public:
  explicit MacropadBleTargetClientCallbacks(size_t idx) : _idx(idx) {}
  void onConnect(BLEClient* pClient) override {
    if (_idx >= 16) return;
    bool wasPreviouslyPaired = bleWasEverPaired[_idx];
    bleClientReady[_idx] = true;
    bleWasEverPaired[_idx] = true;
    bleRetryCount[_idx] = 0;
    bleNextRetryMs[_idx] = 0;
    int liveRssi = pClient ? pClient->getRssi() : 0;
    if (liveRssi < 0) bleLastRssi[_idx] = liveRssi;
    const char* tId = (_idx < DIRECT_TARGET_COUNT) ? directTargets[_idx].id : "";
    const char* statusStr = wasPreviouslyPaired ? "reconnected" : "connected";
    Serial.printf("{\\"t\\":\\"ble_target\\",\\"idx\\":%u,\\"id\\":\\"%s\\",\\"status\\":\\"%s\\",\\"rssi\\":%d}\\n",
                  (unsigned)_idx, tId, statusStr, bleLastRssi[_idx]);
  }
  void onDisconnect(BLEClient* pClient) override {
    (void)pClient;
    if (_idx >= 16) return;
    bleClientReady[_idx] = false;
    bleWriteChars[_idx] = nullptr;
    bleLastRssi[_idx] = 0;
    bleNextRetryMs[_idx] = millis() + 2000UL;
    const char* tId = (_idx < DIRECT_TARGET_COUNT) ? directTargets[_idx].id : "";
    Serial.printf("{\\"t\\":\\"ble_target\\",\\"idx\\":%u,\\"id\\":\\"%s\\",\\"status\\":\\"out_of_range\\"}\\n",
                  (unsigned)_idx, tId);
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
    if (!bleHidConnected) BLEDevice::startAdvertising();
#endif
  }
};
static MacropadBleTargetClientCallbacks* bleTargetCallbacks[16] = { nullptr };

void initPairedBleTargets() {
  if (blePairPrefs.begin("mp_ble", true)) {
    for (size_t i = 0; i < DIRECT_TARGET_COUNT && i < 16; i++) {
      DirectLedTargetCfg& t = directTargets[i];
      if (t.transport != DTRANS_BLE) continue;
      char km[8], kt[8], kp[8];
      snprintf(km, sizeof(km), "m%u", (unsigned)i);
      snprintf(kt, sizeof(kt), "t%u", (unsigned)i);
      snprintf(kp, sizeof(kp), "p%u", (unsigned)i);
      String savedMac = blePairPrefs.getString(km, "");
      if (savedMac.length() >= 11) {
        discoveredBleMac[i] = savedMac;
        discoveredBleType[i] = blePairPrefs.getUChar(kt, 0);
        discoveredBleValid[i] = true;
      }
      bool hasExplicitMac = (strlen(t.bleMac) >= 11 && strcasecmp(t.bleMac, "A4:C1:38:00:11:22") != 0);
      if (hasExplicitMac || discoveredBleValid[i] || blePairPrefs.getBool(kp, false)) {
        bleWasEverPaired[i] = true;
        bleNextRetryMs[i] = millis() + 1200UL + (uint32_t)(i * 350UL);
      }
    }
    blePairPrefs.end();
  }
}

bool bleNameMatchesTarget(const String& gotRaw, const char* targetNameRaw) {
  if (!targetNameRaw || strlen(targetNameRaw) == 0) return false;
  String want = String(targetNameRaw);
  want.trim();
  want.toLowerCase();
  if (want.length() == 0 || want == "neue ble-led" || want == "bluetooth led") return false;
  String got = gotRaw;
  got.trim();
  got.toLowerCase();
  if (got.length() == 0) return false;
  return got == want || got.startsWith(want) || want.startsWith(got);
}

bool bleAdvMatchesTarget(BLEAdvertisedDevice& dev, const DirectLedTargetCfg& t, size_t targetIdx) {
  String mac = (targetIdx < 16 && discoveredBleValid[targetIdx])
                 ? discoveredBleMac[targetIdx]
                 : String(t.bleMac);
  bool hasMac = (mac.length() >= 11 && strcasecmp(mac.c_str(), "A4:C1:38:00:11:22") != 0);
  if (hasMac) {
    mac.toLowerCase();
    String gotMac = dev.getAddress().toString().c_str();
    gotMac.toLowerCase();
    if (gotMac == mac) return true;
  }
  if (dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), t.name)) {
    return true;
  }
  if (t.bleSvc && strlen(t.bleSvc) > 4 && dev.haveServiceUUID()) {
    BLEUUID wantSvc(t.bleSvc);
    if (dev.isAdvertisingService(wantSvc)) return true;
  }
  return false;
}

bool connectBleTargetRobust(BLEClient* client, const char* macStr, const char* targetName, const char* targetSvcUuid, size_t targetIdx, BLEAdvertisedDevice* preScannedDev = nullptr) {
  if (!client) return false;
  if (preScannedDev) {
    String advMac = preScannedDev->getAddress().toString().c_str();
    uint8_t advType = (uint8_t)preScannedDev->getAddressType();
    if (targetIdx < 16) {
      discoveredBleMac[targetIdx] = advMac;
      discoveredBleType[targetIdx] = advType;
      discoveredBleValid[targetIdx] = true;
      int advRssi = preScannedDev->getRSSI();
      if (advRssi < 0) bleLastRssi[targetIdx] = advRssi;
      savePairedBleTargetToNvs(targetIdx, advMac, advType);
    }
    if (client->connect(preScannedDev)) return true;
  }

  bool hasExplicitMac = (macStr && strlen(macStr) >= 11 && strcasecmp(macStr, "A4:C1:38:00:11:22") != 0);

  if (targetIdx < 16 && discoveredBleValid[targetIdx]) {
    BLEAddress cachedAddr(discoveredBleMac[targetIdx].c_str(), discoveredBleType[targetIdx]);
    if (client->connect(cachedAddr, discoveredBleType[targetIdx], 3000)) return true;
  }
  if (hasExplicitMac) {
    BLEAddress pubAddr(macStr, 0);
    if (client->connect(pubAddr, 0, 3000)) {
      if (targetIdx < 16) savePairedBleTargetToNvs(targetIdx, String(macStr), 0);
      return true;
    }
    BLEAddress rndAddr(macStr, 1);
    if (client->connect(rndAddr, 1, 3000)) {
      if (targetIdx < 16) savePairedBleTargetToNvs(targetIdx, String(macStr), 1);
      return true;
    }
  }

  BLEScan* pScan = BLEDevice::getScan();
  if (!pScan) return false;
  pScan->setActiveScan(true);
  pScan->setInterval(100);
  pScan->setWindow(99);
  BLEScanResults* results = pScan->start(2, false);
  bool connected = false;
  if (results) {
    String wantMac = macStr ? String(macStr) : "";
    wantMac.toLowerCase();
    bool hasSvcFilter = (targetSvcUuid && strlen(targetSvcUuid) > 4);
    BLEUUID wantSvc(hasSvcFilter ? targetSvcUuid : "00001800-0000-1000-8000-00805f9b34fb");

    for (int pass = 0; pass < 2 && !connected; pass++) {
      for (int i = 0; i < results->getCount(); i++) {
        BLEAdvertisedDevice dev = results->getDevice(i);
        bool match = false;
        if (hasExplicitMac) {
          if (pass == 0) {
            String gotMac = dev.getAddress().toString().c_str();
            gotMac.toLowerCase();
            match = (gotMac == wantMac);
          }
        } else if (pass == 0) {
          if (dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), targetName)) match = true;
        } else {
          if (hasSvcFilter && dev.haveServiceUUID() && dev.isAdvertisingService(wantSvc)) match = true;
        }
        if (match) {
          String advMac = dev.getAddress().toString().c_str();
          uint8_t advType = (uint8_t)dev.getAddressType();
          if (targetIdx < 16) {
            discoveredBleMac[targetIdx] = advMac;
            discoveredBleType[targetIdx] = advType;
            discoveredBleValid[targetIdx] = true;
            int advRssi = dev.getRSSI();
            if (advRssi < 0) bleLastRssi[targetIdx] = advRssi;
            savePairedBleTargetToNvs(targetIdx, advMac, advType);
          }
          connected = client->connect(&dev);
          break;
        }
      }
    }
    pScan->clearResults();
  }
  return connected;
}

BLERemoteCharacteristic* ensureBleTargetCharacteristic(size_t targetIdx, BLEAdvertisedDevice* preScannedDev = nullptr, bool quietFail = false) {
  if (targetIdx >= DIRECT_TARGET_COUNT || targetIdx >= 16) return nullptr;
  DirectLedTargetCfg& t = directTargets[targetIdx];
  if (t.transport != DTRANS_BLE) return nullptr;

  if (bleClients[targetIdx] && bleClientReady[targetIdx] && bleClients[targetIdx]->isConnected() && bleWriteChars[targetIdx]) {
    return bleWriteChars[targetIdx];
  }

  if (bleClients[targetIdx]) {
    if (bleClients[targetIdx]->isConnected()) bleClients[targetIdx]->disconnect();
    delete bleClients[targetIdx];
    bleClients[targetIdx] = nullptr;
    bleWriteChars[targetIdx] = nullptr;
    bleClientReady[targetIdx] = false;
  }

  if (!quietFail) setLedHealth(LED_CONNECTING);
  BLEClient* client = BLEDevice::createClient();
  if (!bleTargetCallbacks[targetIdx]) bleTargetCallbacks[targetIdx] = new MacropadBleTargetClientCallbacks(targetIdx);
  client->setClientCallbacks(bleTargetCallbacks[targetIdx]);
  if (!connectBleTargetRobust(client, t.bleMac, t.name, t.bleSvc, targetIdx, preScannedDev)) {
    delete client;
    bleWasEverPaired[targetIdx] = true;
    bleRetryCount[targetIdx] = bleRetryCount[targetIdx] < 10 ? bleRetryCount[targetIdx] + 1 : 10;
    bleNextRetryMs[targetIdx] = millis() + computeBleBackoffMs(bleRetryCount[targetIdx] - 1);
    if (!quietFail) {
      blePendingResync[targetIdx] = true;
      setLedHealth(LED_ERROR, "BLE Direktverbindung fehlgeschlagen");
    }
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
    if (!bleHidConnected) BLEDevice::startAdvertising();
#endif
    return nullptr;
  }

  BLERemoteService* svc = client->getService(t.bleSvc);
  BLERemoteCharacteristic* chr = svc ? svc->getCharacteristic(t.bleChr) : nullptr;
  if (!chr) {
    client->disconnect();
    delete client;
    bleClientReady[targetIdx] = false;
    bleRetryCount[targetIdx] = bleRetryCount[targetIdx] < 10 ? bleRetryCount[targetIdx] + 1 : 10;
    bleNextRetryMs[targetIdx] = millis() + computeBleBackoffMs(bleRetryCount[targetIdx] - 1);
    if (!quietFail) setLedHealth(LED_ERROR, "BLE GATT Service/Characteristic nicht gefunden");
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
    if (!bleHidConnected) BLEDevice::startAdvertising();
#endif
    return nullptr;
  }

  bleClients[targetIdx] = client;
  bleWriteChars[targetIdx] = chr;
  bleClientReady[targetIdx] = true;
  bleWasEverPaired[targetIdx] = true;
  bleRetryCount[targetIdx] = 0;
  bleNextRetryMs[targetIdx] = 0;
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
  if (!bleHidConnected) BLEDevice::startAdvertising();
#endif
  return chr;
}

void invalidateBleTargetConnection(size_t targetIdx, bool schedulePendingResync) {
  if (targetIdx >= 16) return;
  bleClientReady[targetIdx] = false;
  bleWriteChars[targetIdx] = nullptr;
  if (schedulePendingResync) blePendingResync[targetIdx] = true;
  bleNextRetryMs[targetIdx] = millis() + 2000UL;
  if (bleClients[targetIdx]) {
    if (bleClients[targetIdx]->isConnected()) bleClients[targetIdx]->disconnect();
    delete bleClients[targetIdx];
    bleClients[targetIdx] = nullptr;
  }
}

void maintainBleTargetReconnects(uint32_t now) {
  if ((int32_t)(now - bleGlobalScanCooldownMs) < 0) return;

  bool anyDue = false;
  for (size_t i = 0; i < DIRECT_TARGET_COUNT && i < 16; i++) {
    DirectLedTargetCfg& t = directTargets[i];
    if (t.transport != DTRANS_BLE || !bleAutoReconnect[i] || !bleWasEverPaired[i]) continue;
    if (bleClients[i] && bleClientReady[i] && bleClients[i]->isConnected()) continue;
    bleClientReady[i] = false;
    if ((int32_t)(now - bleNextRetryMs[i]) >= 0) {
      anyDue = true;
      break;
    }
  }
  if (!anyDue) return;

  bleGlobalScanCooldownMs = now + 2000UL;
  BLEScan* pScan = BLEDevice::getScan();
  if (!pScan) return;
  pScan->setActiveScan(true);
  pScan->setInterval(100);
  pScan->setWindow(80);
  BLEScanResults* results = pScan->start(1, false);

  for (size_t i = 0; i < DIRECT_TARGET_COUNT && i < 16; i++) {
    DirectLedTargetCfg& t = directTargets[i];
    if (t.transport != DTRANS_BLE || !bleAutoReconnect[i] || !bleWasEverPaired[i]) continue;
    if (bleClientReady[i] && bleClients[i] && bleClients[i]->isConnected()) continue;
    if ((int32_t)(now - bleNextRetryMs[i]) < 0) continue;

    bool foundInScan = false;
    if (results) {
      for (int r = 0; r < results->getCount(); r++) {
        BLEAdvertisedDevice dev = results->getDevice(r);
        if (bleAdvMatchesTarget(dev, t, i)) {
          foundInScan = true;
          BLERemoteCharacteristic* chr = ensureBleTargetCharacteristic(i, &dev, true);
          if (chr) {
            if (blePendingResync[i]) {
              blePendingResync[i] = false;
              applyDirectTarget(i);
            } else {
              setLedHealth(LED_OK);
            }
          }
          break;
        }
      }
    }
    if (!foundInScan) {
      bleRetryCount[i] = bleRetryCount[i] < 10 ? bleRetryCount[i] + 1 : 10;
      bleNextRetryMs[i] = now + computeBleBackoffMs(bleRetryCount[i] - 1);
    }
  }
  if (results) pScan->clearResults();
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
  if (!bleHidConnected) BLEDevice::startAdvertising();
#endif
}
void sampleConnectedBleRssi(uint32_t now) {
  if ((int32_t)(now - bleRssiSampleMs) < 0) return;
  bleRssiSampleMs = now + 5000UL;
  for (size_t i = 0; i < DIRECT_TARGET_COUNT && i < 16; i++) {
    if (!bleClients[i] || !bleClientReady[i] || !bleClients[i]->isConnected()) continue;
    int liveRssi = bleClients[i]->getRssi();
    if (liveRssi < 0 && liveRssi >= -127) {
      bleLastRssi[i] = liveRssi;
      Serial.printf("{\\"t\\":\\"ble_target\\",\\"idx\\":%u,\\"id\\":\\"%s\\",\\"status\\":\\"connected\\",\\"rssi\\":%d}\\n",
                    (unsigned)i, directTargets[i].id, liveRssi);
    }
  }
}
#endif

void maintainBleConnections(uint32_t now) {
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
  maintainBleHidAdvertising(now);
#endif
#if DIRECT_BLE_ENABLED
  sampleConnectedBleRssi(now);
  maintainBleTargetReconnects(now);
#endif
}
`;

export function prepareStudioFirmwareFiles<
  T extends { sketchIno: string; includedModules: string[]; pluginEnabled?: boolean },
>(
  files: T,
  chipRaw: string,
  options?: { autoReconnectByTarget?: boolean[] },
): T & { requiredLibraries: RequiredArduinoLibrary[]; requiredCore: string; bleHidEnabled: boolean } {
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

  // Inject native BLE HID (Keyboard + Consumer Control) for BLE-capable boards lacking native USB-HID
  const wantsBleHid =
    supportsBleChip(chip) &&
    !boardHasNativeUsbHid(chip, sketchIno) &&
    sketchNeedsBleHid(sketchIno);

  if (wantsBleHid) {
    const hasBleAlready = sketchIno.includes("<BLEDevice.h>");
    const hidIncludes = [
      hasBleAlready ? "" : "#include <BLEDevice.h>\n#include <BLEUtils.h>",
      "#include <BLEServer.h>",
      "#include <BLEHIDDevice.h>",
      "#include <HIDTypes.h>",
      "#include <BLESecurity.h>",
      "#define BLE_HID_ENABLED 1",
    ]
      .filter(Boolean)
      .join("\n");

    sketchIno = sketchIno.replace(
      "#include <Arduino.h>",
      () => `#include <Arduino.h>\n${hidIncludes}`,
    );

    // Inject BLE HID helper functions right before cancelScheduledTasksForControl
    if (sketchIno.includes("void cancelScheduledTasksForControl(")) {
      sketchIno = sketchIno.replace(
        "void cancelScheduledTasksForControl(",
        () => `${BLE_HID_CPP_SUPPORT}\nvoid cancelScheduledTasksForControl(`,
      );
    }

    // Wire DACT_HID_HOTKEY / DACT_HID_TEXT / DACT_HID_MEDIA in executeUnifiedStep
    sketchIno = sketchIno
      .replace(
        /(if \(st\.action == DACT_HID_HOTKEY\) \{\r?\n\s*Serial\.printf\([^;]+;\r?\n)\s*(\r?\n)*(\s*setLedHealth\(LED_TX_OK\);)/,
        "$1    triggerBleHidHotkey(st.payload);\n$3",
      )
      .replace(
        /(if \(st\.action == DACT_HID_TEXT\) \{\r?\n\s*Serial\.printf\([^;]+;\r?\n)\s*(\r?\n)*(\s*setLedHealth\(LED_TX_OK\);)/,
        "$1    triggerBleHidText(st.payload);\n$3",
      )
      .replace(
        /(if \(st\.action == DACT_HID_MEDIA\) \{\r?\n\s*Serial\.printf\([^;]+;\r?\n)\s*(\r?\n)*(\s*setLedHealth\(LED_TX_OK\);)/,
        "$1    triggerBleHidMedia(st.payload);\n$3",
      );

    // Wire executeLocalMacro() for legacy/layer-based macros
    sketchIno = sketchIno.replace(
      /(void executeLocalMacro\([^\)]*\)\s*\{[\s\S]*?Serial\.printf\([^;]+;\r?\n)\s*(\r?\n)*(\s*setLedHealth\(LED_TX_OK\);)/,
      '$1    if (strcmp(localMacroRules[i].kind, "text") == 0) triggerBleHidText(localMacroRules[i].payload);\n    else if (strcmp(localMacroRules[i].kind, "hotkey") == 0) triggerBleHidHotkey(localMacroRules[i].payload);\n    else if (strcmp(localMacroRules[i].kind, "media") == 0) triggerBleHidMedia(localMacroRules[i].payload);\n$3',
    );

    // Ensure single BLEDevice::init(CONTROLLER_NAME) and startBleHidService() in setup()
    if (sketchIno.includes("  BLEDevice::init(CONTROLLER_NAME);")) {
      sketchIno = sketchIno.replace(
        "  BLEDevice::init(CONTROLLER_NAME);",
        () => "  BLEDevice::init(CONTROLLER_NAME);\n  startBleHidService();",
      );
    } else if (sketchIno.includes("  if (ACTIVE_WIRING == WIRING_DIRECT)")) {
      sketchIno = sketchIno.replace(
        "  if (ACTIVE_WIRING == WIRING_DIRECT)",
        () => "  BLEDevice::init(CONTROLLER_NAME);\n  startBleHidService();\n\n  if (ACTIVE_WIRING == WIRING_DIRECT)",
      );
    }

    includedModules = includedModules.filter((m) => !m.startsWith("Serielle Makro-Ausgabe"));
    if (!includedModules.some((m) => m.includes("BLE HID"))) {
      includedModules.push("Bluetooth-LE Tastatur & Hotkeys (BLE HID)");
    }
  }

  // Patch Direct BLE client connection: persistent client + NVS pairing + range recovery auto-reconnect + Write-With-Response
  if (sketchIno.includes("#define DIRECT_BLE_ENABLED 1")) {
    if (!sketchIno.includes("<BLEScan.h>")) {
      sketchIno = sketchIno.replace(
        "#include <BLEClient.h>",
        () => "#include <BLEClient.h>\n#include <BLEScan.h>\n#include <BLEAdvertisedDevice.h>\n#include <Preferences.h>",
      );
    }
    if (sketchIno.includes("bool applyDirectTarget(size_t targetIdx)")) {
      let helperCode = BLE_CLIENT_CONNECT_HELPER;
      if (Array.isArray(options?.autoReconnectByTarget) && options.autoReconnectByTarget.length > 0) {
        const flags = Array.from({ length: 16 }, (_, idx) =>
          options.autoReconnectByTarget![idx] === false ? "false" : "true",
        ).join(", ");
        helperCode = helperCode.replace(
          "static bool bleAutoReconnect[16] = { true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true };",
          () => `static bool bleAutoReconnect[16] = { ${flags} };`,
        );
      }
      sketchIno = sketchIno.replace(
        "bool applyDirectTarget(size_t targetIdx)",
        () => `${helperCode}\nbool applyDirectTarget(size_t targetIdx)`,
      );
    }
    if (sketchIno.includes("  BLEDevice::init(CONTROLLER_NAME);")) {
      sketchIno = sketchIno.replace(
        /(\s*BLEDevice::init\(CONTROLLER_NAME\);(?:\r?\n\s*startBleHidService\(\);)?)/,
        "$1\n  initPairedBleTargets();",
      );
    }
    sketchIno = sketchIno
      .replace(
        "if (t.transport == DTRANS_BLE && strlen(t.bleMac) >= 11) {",
        () => "if (t.transport == DTRANS_BLE && (strlen(t.bleMac) >= 11 || strlen(t.name) > 0 || strlen(t.bleSvc) > 4)) {",
      )
      .replace(
        "if (t.transport != DTRANS_BLE || strlen(t.bleMac) < 11) {",
        () => "if (t.transport != DTRANS_BLE || (strlen(t.bleMac) < 11 && strlen(t.name) == 0 && strlen(t.bleSvc) <= 4)) {",
      )
      .replace(
        `    setLedHealth(LED_CONNECTING);
    BLEClient* client = BLEDevice::createClient();
    BLEAddress addr(t.bleMac);
    if (!client->connect(addr)) {
      delete client;
      setLedHealth(LED_ERROR, "BLE Direktverbindung fehlgeschlagen");
      return false;
    }
    BLERemoteService* svc = client->getService(t.bleSvc);
    BLERemoteCharacteristic* chr = svc ? svc->getCharacteristic(t.bleChr) : nullptr;
    if (!chr) {
      client->disconnect();
      delete client;
      setLedHealth(LED_ERROR, "BLE GATT Service/Characteristic nicht gefunden");
      return false;
    }`,
        () => `    BLERemoteCharacteristic* chr = ensureBleTargetCharacteristic(targetIdx);
    if (!chr) {
      return false;
    }`,
      )
      .replace(
        `  setLedHealth(LED_CONNECTING);
  BLEClient* client = BLEDevice::createClient();
  BLEAddress addr(t.bleMac);
  if (!client->connect(addr)) {
    delete client;
    setLedHealth(LED_ERROR, "BLE Direktverbindung fehlgeschlagen");
    return false;
  }
  BLERemoteService* svc = client->getService(t.bleSvc);
  BLERemoteCharacteristic* chr = svc ? svc->getCharacteristic(t.bleChr) : nullptr;
  if (!chr) {
    client->disconnect();
    delete client;
    setLedHealth(LED_ERROR, "BLE GATT Characteristic nicht gefunden");
    return false;
  }`,
        () => `  BLERemoteCharacteristic* chr = ensureBleTargetCharacteristic(targetIdx);
  if (!chr) {
    return false;
  }`,
      )
      .replace(
        "chr->writeValue(pwr, 20, false);",
        () => "bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();\n      chr->writeValue(pwr, 20, wrResp);\n      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, \"BLE Verbindung unterbrochen\"); return false; }",
      )
      .replace(
        "chr->writeValue(bri, 20, false);",
        () => "chr->writeValue(bri, 20, wrResp);",
      )
      .replace(
        "chr->writeValue(col, 20, false);",
        () => "chr->writeValue(col, 20, wrResp);",
      )
      .replace(
        "chr->writeValue(pwr, 9, false);",
        () => "bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();\n      chr->writeValue(pwr, 9, wrResp);\n      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, \"BLE Verbindung unterbrochen\"); return false; }",
      )
      .replace(
        "chr->writeValue(col, 9, false);",
        () => "chr->writeValue(col, 9, wrResp);",
      )
      .replace(
        "chr->writeValue(val, 1, false);",
        () => "bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();\n      chr->writeValue(val, 1, wrResp);\n      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, \"BLE Verbindung unterbrochen\"); return false; }",
      )
      .replace(
        `  chr->writeValue(buf, len, false);
  client->disconnect();
  delete client;
  setLedHealth(LED_TX_OK);
  return true;`,
        () => `  bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();
  chr->writeValue(buf, len, wrResp);
  if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) {
    invalidateBleTargetConnection(targetIdx, false);
    setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen");
    return false;
  }
  setLedHealth(LED_TX_OK);
  return true;`,
      )
      .replace(
        `      client->disconnect();
      delete client;
      setLedHealth(LED_TX_OK);
      return true;
    }`,
        () => `      blePendingResync[targetIdx] = false;
      setLedHealth(LED_TX_OK);
      return true;
    }`,
      )
      .replace(
        `      client->disconnect();
      delete client;
      setLedHealth(LED_TX_OK);
      return true;
    }`,
        () => `      blePendingResync[targetIdx] = false;
      setLedHealth(LED_TX_OK);
      return true;
    }`,
      )
      .replace(
        `    client->disconnect();
    delete client;
    setLedHealth(LED_TX_OK);
    return true;`,
        () => `    blePendingResync[targetIdx] = false;
    setLedHealth(LED_TX_OK);
    return true;`,
      );
  } else if (wantsBleHid && sketchIno.includes("void cancelScheduledTasksForControl(")) {
    // BLE HID without DIRECT_BLE: provide maintainBleConnections(now) wrapper too
    sketchIno = sketchIno.replace(
      "void cancelScheduledTasksForControl(",
      () => `void maintainBleConnections(uint32_t now) {\n  maintainBleHidAdvertising(now);\n}\nvoid cancelScheduledTasksForControl(`,
    );
  }

  // Inject maintainBleConnections(now) into loop() whenever BLE HID or Direct BLE is active
  if ((wantsBleHid || sketchIno.includes("#define DIRECT_BLE_ENABLED 1")) && sketchIno.includes("  refreshStatusLeds(now);")) {
    sketchIno = sketchIno.replace(
      "  refreshStatusLeds(now);",
      () => "  refreshStatusLeds(now);\n  maintainBleConnections(now);",
    );
  }

  // Initialize local DTRANS_NEOPIXEL target strips in setup() cleanly
  if (sketchIno.includes("t.transport == DTRANS_NEOPIXEL && t.neoPin >= 0")) {
    sketchIno = sketchIno.replace(
      "      if (directTargets[i].pinW >= 0) pinMode(directTargets[i].pinW, OUTPUT);\n    }",
      () => "      if (directTargets[i].pinW >= 0) pinMode(directTargets[i].pinW, OUTPUT);\n    } else if (directTargets[i].transport == DTRANS_NEOPIXEL && directTargets[i].neoPin >= 0) {\n      Adafruit_NeoPixel strip(directTargets[i].neoCount, directTargets[i].neoPin, NEO_GRB + NEO_KHZ800);\n      strip.begin();\n      strip.show();\n    }",
    );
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
      .replace(" */\n#include <Arduino.h>", () => `${reqSummary}\n */\n#include <Arduino.h>\n${guards.join("\n")}`);
  }

  return {
    ...files,
    sketchIno,
    includedModules,
    requiredLibraries,
    requiredCore: "esp32:esp32 (3.x)",
    bleHidEnabled: wantsBleHid,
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
