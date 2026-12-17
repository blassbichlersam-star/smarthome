export const SMARTHOME_PROTOCOL_VERSION = 2;

export function generateProtocolV2WsCpp(opts: {
  chip: string;
  controllerId: string;
  controllerName?: string;
  pluginEnabled: boolean;
  supportsPreferences?: boolean;
}): string {
  if (!opts.pluginEnabled) return "";
  const hasPrefs = opts.supportsPreferences !== false;
  return `bool wsEverConnected = false;
bool wsPendingApproval = false;
uint16_t wsDisconnectCount = 0;
uint32_t lastWsPingSentMs = 0;

void saveSmartHomeToken(const String& tok) {
  if (tok.length() == 0) return;
  wsActiveToken = tok;
  wsAuthHeader = String("Authorization: Bearer ") + tok;
  ws.setExtraHeaders(wsAuthHeader.c_str());
${
  hasPrefs
    ? `  Preferences prefs;
  if (prefs.begin("smarthome", false)) {
    prefs.putString("token", tok);
    prefs.end();
  }`
    : ""
}
}

void maintainSmartHomeWs(uint32_t now) {
  if (!wsReady) return;
  if ((uint32_t)(now - lastWsPingSentMs) >= 25000UL) {
    lastWsPingSentMs = now;
    JsonDocument ping;
    ping["t"] = "ping";
    ping["ts"] = now;
    String out;
    serializeJson(ping, out);
    ws.sendTXT(out);
  }
}

void onWsEvent(WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED) {
    wsReady = true;
    wsEverConnected = true;
    wsPendingApproval = false;
    wsDisconnectCount = 0;
    lastWsPingSentMs = millis();
    Serial.printf("[SmartHome-WS] Verbunden mit %s:%u/ws/device\\n", SH_HOST, SH_PORT);
    JsonDocument hello;
    hello["t"] = "hello";
    hello["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
    hello["chip"] = "${opts.chip}";
    hello["controller_id"] = "${opts.controllerId}";
    hello["name"] = CONTROLLER_NAME;
    hello["fw"] = "macropad-3.1.0";
    hello["mac"] = WiFi.macAddress();
    String out;
    serializeJson(hello, out);
    ws.sendTXT(out);
    setLedHealth(LED_TX_OK);
  } else if (type == WStype_DISCONNECTED) {
    wsReady = false;
    wsPendingApproval = false;
    wsDisconnectCount++;
    Serial.printf("[SmartHome-WS] Getrennt von %s:%u/ws/device (Versuch #%u)\\n",
                  SH_HOST, SH_PORT, (unsigned)wsDisconnectCount);
    if (wsEverConnected || wsDisconnectCount >= 2) {
      setLedHealth(LED_ERROR, "Verbindung zum SmartHome-Server verloren");
    } else if (currentHealth != LED_ERROR) {
      setLedHealth(LED_CONNECTING);
    }
  } else if (type == WStype_ERROR) {
    Serial.printf("[SmartHome-WS FEHLER] %s:%u -> %.*s\\n",
                  SH_HOST, SH_PORT, (int)len, payload ? (const char*)payload : "");
  } else if (type == WStype_TEXT) {
    JsonDocument doc;
    if (deserializeJson(doc, payload, len) == DeserializationError::Ok) {
      const char* t = doc["t"] | "";
      if (strcmp(t, "ping") == 0) {
        lastWsPingSentMs = millis();
        JsonDocument pong;
        pong["t"] = "pong";
        pong["ts"] = doc["ts"];
        String out;
        serializeJson(pong, out);
        ws.sendTXT(out);
      } else if (strcmp(t, "pending_approval") == 0) {
        wsPendingApproval = true;
        setLedHealth(LED_CONNECTING, doc["message"] | "Warte auf Administrator-Bestätigung");
        Serial.println("[SmartHome-WS] Verbindung wartet auf Administrator-Freigabe auf der Website.");
      } else if (strcmp(t, "approved") == 0) {
        wsPendingApproval = false;
        const char* tok = doc["token"] | "";
        if (strlen(tok) > 0) {
          saveSmartHomeToken(String(tok));
        }
        setLedHealth(LED_TX_OK);
        Serial.printf("[SmartHome-WS] Von Administrator freigegeben (Gerät #%d).\\n", doc["device_id"] | 0);
      } else if (strcmp(t, "rejected") == 0) {
        wsPendingApproval = false;
        setLedHealth(LED_ERROR, doc["message"] | "Verbindung vom Administrator abgelehnt");
        Serial.println("[SmartHome-WS] Verbindung vom Administrator abgelehnt.");
      } else if (strcmp(t, "macropad_ack") == 0) {
        bool ok = doc["ok"] | false;
        if (doc["active_profile"].is<int>()) {
          uint8_t srvProf = (uint8_t)(doc["active_profile"].as<int>() % PROFILE_COUNT);
          if (srvProf != activeProfile) {
            activeProfile = srvProf;
            activeLayerMask = (uint16_t)(1u << (activeProfile % 16));
            Serial.printf("{\\"t\\":\\"profile_changed\\",\\"profile\\":%u,\\"name\\":\\"%s\\"}\\n",
                          activeProfile, profiles[activeProfile].name);
          }
        }
        setLedHealth(ok ? LED_TX_OK : LED_ERROR, doc["message"] | "Befehlsfehler");
      } else if (strcmp(t, "set_profile") == 0 && doc["profile_index"].is<int>()) {
        switchProfile(doc["profile_index"].as<int>());
      }
    }
  }
}`;
}

export function generateMacropadSerialInfoCpp(opts: {
  chip: string;
  controllerId: string;
  hasWifi: boolean;
}): string {
  return `String mpSerialLine = "";
void pollMacropadSerial() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\\n') {
      mpSerialLine.trim();
      if (mpSerialLine == "SMARTHOME_INFO") {
        Serial.printf("SMARTHOME_INFO {\\"proto\\":${SMARTHOME_PROTOCOL_VERSION},\\"kind\\":\\"macropad\\",\\"chip\\":\\"${opts.chip}\\",\\"controller_id\\":\\"%s\\",\\"fw\\":\\"macropad-3.1.0\\",\\"wifi\\":%s,\\"profile\\":%u}\\n",
                      CONTROLLER_ID, ${opts.hasWifi ? '(WiFi.status() == WL_CONNECTED ? "true" : "false")' : '"false"'}, activeProfile);
      } else if (mpSerialLine == "NEXT_PROFILE") {
        switchProfile(-1);
      } else if (mpSerialLine == "PREV_PROFILE") {
        switchProfile(-2);
      } else if (mpSerialLine.startsWith("SET_PROFILE ")) {
        int idx = mpSerialLine.substring(12).toInt();
        switchProfile(idx);
      }
      mpSerialLine = "";
    } else if (c != '\\r') {
      mpSerialLine += c;
    }
  }
}`;
}
