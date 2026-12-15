import type { BleDriverProtocolFlags, DirectBleLedProtocol } from "./types.js";

export interface DirectBleTargetInput {
  ble_protocol?: DirectBleLedProtocol;
  ble_service_uuid?: string;
  ble_char_uuid?: string;
}

export function resolveBleTargetDefaults(t: DirectBleTargetInput): {
  svc: string;
  chr: string;
  protoCode: number;
} {
  if (t.ble_protocol === "magic_lantern") {
    return {
      svc: t.ble_service_uuid || "0000fff0-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "0000fff3-0000-1000-8000-00805f9b34fb",
      protoCode: 5,
    };
  }
  if (t.ble_protocol === "duoco_strip") {
    return {
      svc: t.ble_service_uuid || "0000fff0-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "0000fff3-0000-1000-8000-00805f9b34fb",
      protoCode: 2,
    };
  }
  if (t.ble_protocol === "switchbot_relay") {
    return {
      svc: t.ble_service_uuid || "00001815-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "00002a56-0000-1000-8000-00805f9b34fb",
      protoCode: 3,
    };
  }
  if (t.ble_protocol === "generic_gatt") {
    return {
      svc: t.ble_service_uuid || "0000ffe0-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "0000ffe1-0000-1000-8000-00805f9b34fb",
      protoCode: 4,
    };
  }
  return {
    svc: t.ble_service_uuid || "00010203-0405-0607-0809-0a0b0c0d1910",
    chr: t.ble_char_uuid || "00010203-0405-0607-0809-0a0b0c0d2b11",
    protoCode: 1,
  };
}

export function generateBleHidSupportCpp(): string {
  return `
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
}

export function generateBleClientConnectHelperCpp(flags: BleDriverProtocolFlags): string {
  const autoFlags = Array.from({ length: 16 }, (_, idx) =>
    flags.autoReconnectByTarget && flags.autoReconnectByTarget[idx] === false ? "false" : "true",
  ).join(", ");

  if (!flags.useDirectBle && !flags.wantsBleHid) {
    return "";
  }

  const directClientCode = flags.useDirectBle
    ? `
#if DIRECT_BLE_ENABLED
static String discoveredBleMac[16];
static uint8_t discoveredBleType[16];
static bool discoveredBleValid[16] = { false };
static BLEClient* bleClients[16] = { nullptr };
static BLERemoteCharacteristic* bleWriteChars[16] = { nullptr };
static volatile bool bleClientReady[16] = { false };
static bool bleWasEverPaired[16] = { false };
static bool blePendingResync[16] = { false };
static bool bleAutoReconnect[16] = { ${autoFlags} };
static uint32_t bleNextRetryMs[16] = { 0 };
static uint8_t bleRetryCount[16] = { 0 };
static int bleLastRssi[16] = { 0 };
static uint32_t bleGoveeKeepAliveMs[16] = { 0 };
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
    bleGoveeKeepAliveMs[_idx] = millis() + 2000UL;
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
  // Random-MAC Streifen (duoCo proto 2, Magic Lantern proto 5): Bluetooth-Namen bevorzugt abgleichen
  bool randomMacProto = (t.bleProto == 2 || t.bleProto == 5);
  if (randomMacProto && dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), t.name)) {
    return true;
  }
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

  bool isRandomMacStrip = (targetIdx < DIRECT_TARGET_COUNT) && (directTargets[targetIdx].bleProto == 2 || directTargets[targetIdx].bleProto == 5);
  bool hasExplicitMac = (macStr && strlen(macStr) >= 11 && strcasecmp(macStr, "A4:C1:38:00:11:22") != 0);

  if (targetIdx < 16 && discoveredBleValid[targetIdx]) {
    BLEAddress cachedAddr(discoveredBleMac[targetIdx].c_str(), discoveredBleType[targetIdx]);
    if (client->connect(cachedAddr, discoveredBleType[targetIdx], 3000)) return true;
  }
  if (hasExplicitMac) {
    uint8_t firstType = isRandomMacStrip ? 1 : 0;
    uint8_t secondType = isRandomMacStrip ? 0 : 1;
    BLEAddress firstAddr(macStr, firstType);
    if (client->connect(firstAddr, firstType, 3000)) {
      if (targetIdx < 16) savePairedBleTargetToNvs(targetIdx, String(macStr), firstType);
      return true;
    }
    BLEAddress secondAddr(macStr, secondType);
    if (client->connect(secondAddr, secondType, 3000)) {
      if (targetIdx < 16) savePairedBleTargetToNvs(targetIdx, String(macStr), secondType);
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

    for (int pass = 0; pass < 3 && !connected; pass++) {
      for (int i = 0; i < results->getCount(); i++) {
        BLEAdvertisedDevice dev = results->getDevice(i);
        bool match = false;
        if (pass == 0) {
          if (isRandomMacStrip) {
            if (dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), targetName)) match = true;
          } else if (hasExplicitMac) {
            String gotMac = dev.getAddress().toString().c_str();
            gotMac.toLowerCase();
            match = (gotMac == wantMac);
          } else if (dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), targetName)) {
            match = true;
          }
        } else if (pass == 1) {
          if (dev.haveName() && bleNameMatchesTarget(dev.getName().c_str(), targetName)) match = true;
          else if (hasExplicitMac) {
            String gotMac = dev.getAddress().toString().c_str();
            gotMac.toLowerCase();
            match = (gotMac == wantMac);
          }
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
  bleGoveeKeepAliveMs[targetIdx] = millis() + 2000UL;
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

void maintainGoveeKeepAlives(uint32_t now) {
  for (size_t i = 0; i < DIRECT_TARGET_COUNT && i < 16; i++) {
    DirectLedTargetCfg& t = directTargets[i];
    if (t.transport != DTRANS_BLE || t.bleProto != 1) continue;
    if (!bleClients[i] || !bleClientReady[i] || !bleClients[i]->isConnected() || !bleWriteChars[i]) continue;
    if ((int32_t)(now - bleGoveeKeepAliveMs[i]) < 0) continue;
    bleGoveeKeepAliveMs[i] = now + 2000UL;
    uint8_t ka[20] = { 0xAA, 0x01 };
    ka[19] = 0xAB;
    BLERemoteCharacteristic* chr = bleWriteChars[i];
    bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();
    chr->writeValue(ka, 20, wrResp);
  }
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
`
    : "";

  return `${directClientCode}
void maintainBleConnections(uint32_t now) {
#if defined(BLE_HID_ENABLED) && BLE_HID_ENABLED
  maintainBleHidAdvertising(now);
#endif
#if DIRECT_BLE_ENABLED
  sampleConnectedBleRssi(now);
  maintainGoveeKeepAlives(now);
  maintainBleTargetReconnects(now);
#endif
}
`;
}

export function generateDirectBleTargetBlockCpp(): string {
  return `#if DIRECT_BLE_ENABLED
  if (t.transport == DTRANS_BLE && (strlen(t.bleMac) >= 11 || strlen(t.name) > 0 || strlen(t.bleSvc) > 4)) {
    BLERemoteCharacteristic* chr = ensureBleTargetCharacteristic(targetIdx);
    if (!chr) {
      return false;
    }
    bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();

#if DIRECT_BLE_PROTO_GOVEE
    if (t.bleProto == 1) { // Govee H617A / H167 (20-Byte XOR + 2s Keep-Alive)
      uint8_t pwr[20] = { 0x33, 0x01, (uint8_t)(t.on ? 0x01 : 0x00) };
      uint8_t x = 0; for (int i = 0; i < 19; i++) x ^= pwr[i]; pwr[19] = x;
      chr->writeValue(pwr, 20, wrResp);
      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen"); return false; }
      if (t.on) {
        delay(20);
        uint8_t govBri = (uint8_t)max(1, min(100, (int)t.brightness));
        uint8_t bri[20] = { 0x33, 0x04, govBri };
        x = 0; for (int i = 0; i < 19; i++) x ^= bri[i]; bri[19] = x;
        chr->writeValue(bri, 20, wrResp);
        delay(20);
        uint8_t col[20] = { 0x33, 0x05, 0x15, 0x01, t.r, t.g, t.b, 0,0,0,0,0, 0xFF, 0x7F };
        x = 0; for (int i = 0; i < 19; i++) x ^= col[i]; col[19] = x;
        chr->writeValue(col, 20, wrResp);
      }
      bleGoveeKeepAliveMs[targetIdx] = millis() + 2000UL;
      blePendingResync[targetIdx] = false;
      setLedHealth(LED_TX_OK);
      return true;
    }
#endif
#if DIRECT_BLE_PROTO_DUOCO
    if (t.bleProto == 2) { // duoCo Strip / ELK-BLEDOM (RGB, verifizierte Hardware-Pakete)
      uint8_t pwrOn[9]  = { 0x7E, 0x07, 0x04, 0xFF, 0x00, 0x01, 0x02, 0x01, 0xEF };
      uint8_t pwrOff[9] = { 0x7E, 0x07, 0x04, 0x00, 0x00, 0x00, 0x02, 0x01, 0xEF };
      chr->writeValue(t.on ? pwrOn : pwrOff, 9, wrResp);
      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen"); return false; }
      if (t.on) {
        delay(20);
        uint8_t dBri = (uint8_t)max(0, min(100, (int)t.brightness));
        uint8_t bri[8] = { 0x7E, 0x04, 0x01, dBri, 0xFF, 0xFF, 0x00, 0xEF };
        chr->writeValue(bri, 8, wrResp);
        delay(20);
        uint8_t col[9] = { 0x7E, 0x07, 0x05, 0x03, t.r, t.g, t.b, 0x10, 0xEF };
        chr->writeValue(col, 9, wrResp);
      }
      blePendingResync[targetIdx] = false;
      setLedHealth(LED_TX_OK);
      return true;
    }
#endif
#if DIRECT_BLE_PROTO_MAGIC_LANTERN
    if (t.bleProto == 5) { // Magic Lantern / MELK-OA21 (GRB-Reihenfolge!)
      uint8_t pwrOn[9]  = { 0x7E, 0x04, 0x04, 0xF0, 0x00, 0x01, 0xFF, 0x00, 0xEF };
      uint8_t pwrOff[9] = { 0x7E, 0x04, 0x04, 0x00, 0x00, 0x00, 0xFF, 0x00, 0xEF };
      chr->writeValue(t.on ? pwrOn : pwrOff, 9, wrResp);
      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen"); return false; }
      if (t.on) {
        delay(20);
        uint8_t mBri = (uint8_t)max(0, min(100, (int)t.brightness));
        uint8_t bri[9] = { 0x7E, 0x04, 0x01, mBri, 0x01, 0xFF, 0xFF, 0x00, 0xEF };
        chr->writeValue(bri, 9, wrResp);
        delay(20);
        // Farbreihenfolge ist explizit GRB: GG RR BB
        uint8_t col[9] = { 0x7E, 0x07, 0x05, 0x03, t.g, t.r, t.b, 0x10, 0xEF };
        chr->writeValue(col, 9, wrResp);
      }
      blePendingResync[targetIdx] = false;
      setLedHealth(LED_TX_OK);
      return true;
    }
#endif
#if DIRECT_BLE_PROTO_SWITCHBOT || DIRECT_BLE_PROTO_GENERIC
    {
      uint8_t val[1] = { (uint8_t)(t.on ? 1 : 0) };
      chr->writeValue(val, 1, wrResp);
      if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) { invalidateBleTargetConnection(targetIdx, true); setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen"); return false; }
    }
#endif
    blePendingResync[targetIdx] = false;
    setLedHealth(LED_TX_OK);
    return true;
  }
#endif`;
}

export function generateWriteRawBleHexCpp(): string {
  return `bool writeRawBleHex(size_t targetIdx, const char* hexStr) {
#if DIRECT_BLE_ENABLED
  if (targetIdx >= DIRECT_TARGET_COUNT || !hexStr) return false;
  DirectLedTargetCfg& t = directTargets[targetIdx];
  if (t.transport != DTRANS_BLE || (strlen(t.bleMac) < 11 && strlen(t.name) == 0 && strlen(t.bleSvc) <= 4)) {
    setLedHealth(LED_ERROR, "Ungültiges BLE-GATT-Ziel für Rohbefehl");
    return false;
  }
  uint8_t buf[32];
  size_t len = 0;
  size_t slen = strlen(hexStr);
  for (size_t i = 0; i + 1 < slen && len < sizeof(buf); i += 2) {
    char hi = hexStr[i];
    char lo = hexStr[i + 1];
    auto hexVal = [](char c) -> int {
      if (c >= '0' && c <= '9') return c - '0';
      if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
      if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
      return -1;
    };
    int h = hexVal(hi), l = hexVal(lo);
    if (h < 0 || l < 0) break;
    buf[len++] = (uint8_t)((h << 4) | l);
  }
  if (len == 0) return false;
  BLERemoteCharacteristic* chr = ensureBleTargetCharacteristic(targetIdx);
  if (!chr) {
    return false;
  }
  bool wrResp = !chr->canWriteNoResponse() && chr->canWrite();
  chr->writeValue(buf, len, wrResp);
  if (!bleClients[targetIdx] || !bleClients[targetIdx]->isConnected()) {
    invalidateBleTargetConnection(targetIdx, false);
    setLedHealth(LED_ERROR, "BLE Verbindung unterbrochen");
    return false;
  }
  setLedHealth(LED_TX_OK);
  return true;
#else
  (void)targetIdx;
  (void)hexStr;
  setLedHealth(LED_ERROR, "BLE wird auf diesem ESP32-Modell nicht unterstützt");
  return false;
#endif
}`;
}
