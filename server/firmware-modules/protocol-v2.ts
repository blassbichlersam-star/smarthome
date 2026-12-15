export const SMARTHOME_PROTOCOL_VERSION = 2;

export function generateProtocolV2WsCpp(opts: {
  chip: string;
  controllerId: string;
  pluginEnabled: boolean;
}): string {
  if (!opts.pluginEnabled) return "";
  return `void onWsEvent(WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED) {
    wsReady = true;
    JsonDocument hello;
    hello["t"] = "hello";
    hello["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
    hello["chip"] = "${opts.chip}";
    hello["controller_id"] = "${opts.controllerId}";
    hello["fw"] = "macropad-3.1.0";
    hello["mac"] = WiFi.macAddress();
    String out;
    serializeJson(hello, out);
    ws.sendTXT(out);
    setLedHealth(LED_TX_OK);
  } else if (type == WStype_DISCONNECTED) {
    wsReady = false;
    setLedHealth(LED_ERROR, "Verbindung zum SmartHome-Server verloren");
  } else if (type == WStype_TEXT) {
    JsonDocument doc;
    if (deserializeJson(doc, payload, len) == DeserializationError::Ok) {
      const char* t = doc["t"] | "";
      if (strcmp(t, "ping") == 0) {
        JsonDocument pong;
        pong["t"] = "pong";
        pong["ts"] = doc["ts"];
        String out;
        serializeJson(pong, out);
        ws.sendTXT(out);
      } else if (strcmp(t, "macropad_ack") == 0) {
        bool ok = doc["ok"] | false;
        if (doc["active_profile"].is<int>()) {
          activeProfile = (uint8_t)(doc["active_profile"].as<int>() % PROFILE_COUNT);
        }
        setLedHealth(ok ? LED_TX_OK : LED_ERROR, doc["message"] | "Befehlsfehler");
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
        Serial.printf("SMARTHOME_INFO {\\"proto\\":${SMARTHOME_PROTOCOL_VERSION},\\"kind\\":\\"macropad\\",\\"chip\\":\\"${opts.chip}\\",\\"controller_id\\":\\"%s\\",\\"fw\\":\\"macropad-3.1.0\\",\\"wifi\\":%s}\\n",
                      CONTROLLER_ID, ${opts.hasWifi ? '(WiFi.status() == WL_CONNECTED ? "true" : "false")' : '"false"'});
      }
      mpSerialLine = "";
    } else if (c != '\\r') {
      mpSerialLine += c;
    }
  }
}`;
}
