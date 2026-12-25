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
    Serial.printf("[SmartHome-WS] Verbunden mit %s:%u/ws/device (token=%s, mac=%s, rssi=%d dBm)\\n",
                  SH_HOST, SH_PORT, wsActiveToken.length() > 0 ? "gesetzt" : "KEIN_TOKEN",
                  WiFi.macAddress().c_str(), WiFi.RSSI());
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
    Serial.printf("[SmartHome-WS TX] %s\\n", out.c_str());
    ws.sendTXT(out);
    setLedHealth(LED_TX_OK);
  } else if (type == WStype_DISCONNECTED) {
    wsReady = false;
    wsPendingApproval = false;
    wsDisconnectCount++;
    Serial.printf("[SmartHome-WS] Getrennt von %s:%u/ws/device (Versuch #%u, wifi=%d, heap=%u, grund=%.*s)\\n",
                  SH_HOST, SH_PORT, (unsigned)wsDisconnectCount, (int)WiFi.status(), (unsigned)ESP.getFreeHeap(),
                  (int)(len > 0 && payload ? len : 1), (len > 0 && payload) ? (const char*)payload : "-");
    if (wsEverConnected || wsDisconnectCount >= 2) {
      setLedHealth(LED_ERROR, "Verbindung zum SmartHome-Server verloren");
    } else if (currentHealth != LED_ERROR) {
      setLedHealth(LED_CONNECTING);
    }
  } else if (type == WStype_ERROR) {
    Serial.printf("[SmartHome-WS FEHLER] %s:%u (wifi=%d, heap=%u) -> %.*s\\n",
                  SH_HOST, SH_PORT, (int)WiFi.status(), (unsigned)ESP.getFreeHeap(),
                  (int)len, payload ? (const char*)payload : "");
  } else if (type == WStype_TEXT) {
    JsonDocument doc;
    DeserializationError jErr = deserializeJson(doc, payload, len);
    if (jErr != DeserializationError::Ok) {
      Serial.printf("[SmartHome-WS RX PARSE-FEHLER] %s: %.*s\\n", jErr.c_str(), (int)len, payload ? (const char*)payload : "");
      return;
    }
    const char* t = doc["t"] | "";
    if (strcmp(t, "ping") != 0) {
      Serial.printf("[SmartHome-WS RX] %.*s\\n", (int)len, payload ? (const char*)payload : "");
    }
    if (strcmp(t, "ping") == 0) {
      lastWsPingSentMs = millis();
      JsonDocument pong;
      pong["t"] = "pong";
      pong["ts"] = doc["ts"];
      String out;
      serializeJson(pong, out);
      ws.sendTXT(out);
    } else if (strcmp(t, "config") == 0) {
      const char* srvRole = doc["device_role"] | "unbekannt";
      int srvId = doc["device_id"] | 0;
      Serial.printf("[SmartHome-WS CONFIG] device_id=#%d, device_role=%s\\n", srvId, srvRole);
      if (strcmp(srvRole, "macropad") != 0) {
        Serial.println("[SmartHome-WS WARNUNG] Server fuehrt dieses Geraet NICHT als 'macropad' — bitte unter Geraete -> Konfiguration umstellen!");
      }
    } else if (strcmp(t, "pending_approval") == 0) {
      wsPendingApproval = true;
      const char* pMsg = doc["message"] | "Warte auf Administrator-Bestätigung";
      setLedHealth(LED_CONNECTING, pMsg);
      Serial.printf("[SmartHome-WS] Wartet auf Freigabe: %s (req=%s)\\n", pMsg, doc["request_id"] | "-");
    } else if (strcmp(t, "approved") == 0) {
      wsPendingApproval = false;
      const char* tok = doc["token"] | "";
      if (strlen(tok) > 0) {
        saveSmartHomeToken(String(tok));
      }
      setLedHealth(LED_TX_OK);
      Serial.printf("[SmartHome-WS] Von Administrator freigegeben (Gerät #%d, token_len=%u).\\n",
                    doc["device_id"] | 0, (unsigned)strlen(tok));
    } else if (strcmp(t, "rejected") == 0) {
      wsPendingApproval = false;
      wsRejectedByServer = true;
      const char* rMsg = doc["message"] | "Verbindung vom Administrator abgelehnt";
      setLedHealth(LED_ERROR, rMsg);
      Serial.printf("[SmartHome-WS] Abgelehnt: %s (Reconnect pausiert – CLEAR_TOKEN oder Neustart zum erneuten Verbinden)\\n", rMsg);
      ws.disconnect();
    } else if (strcmp(t, "macropad_ack") == 0) {
      bool ok = doc["ok"] | false;
      const char* code = doc["code"] | "";
      const char* ackMsg = doc["message"] | "Befehlsfehler";
      const char* execUser = doc["executed_as_user_name"] | "-";
      Serial.printf("[SmartHome-ACK] ok=%s, code=%s, user=%s, msg=%s\\n",
                    ok ? "true" : "false", strlen(code) ? code : "-", execUser, ackMsg);
      if (doc["active_profile"].is<int>()) {
        uint8_t srvProf = (uint8_t)(doc["active_profile"].as<int>() % PROFILE_COUNT);
        if (srvProf != activeProfile) {
          activeProfile = srvProf;
          activeLayerMask = (uint16_t)(1u << (activeProfile % 16));
          Serial.printf("{\\"t\\":\\"profile_changed\\",\\"profile\\":%u,\\"name\\":\\"%s\\"}\\n",
                        activeProfile, profiles[activeProfile].name);
        }
      }
      setLedHealth(ok ? LED_TX_OK : LED_ERROR, ackMsg);
    } else if (strcmp(t, "command_ack") == 0) {
      bool ok = doc["ok"] | false;
      Serial.printf("[SmartHome-CMD-ACK] ok=%s, code=%s, user=%s, msg=%s\\n",
                    ok ? "true" : "false", doc["code"] | "-", doc["executed_as_user_name"] | "-", doc["message"] | "-");
      setLedHealth(ok ? LED_TX_OK : LED_ERROR, doc["message"] | "Befehlsfehler");
    } else if (strcmp(t, "set_profile") == 0 && doc["profile_index"].is<int>()) {
      switchProfile(doc["profile_index"].as<int>());
    }
  }
}`;
}

export function generateMacropadSerialInfoCpp(opts: {
  chip: string;
  controllerId: string;
  hasWifi: boolean;
  pluginEnabled?: boolean;
  supportsPreferences?: boolean;
  serviceAuthEnabled?: boolean;
}): string {
  const hasPlugin = opts.pluginEnabled ?? opts.hasWifi;
  const hasTokenStore = hasPlugin && opts.supportsPreferences !== false;
  const hasServiceAuth = Boolean(opts.serviceAuthEnabled);
  return `String mpSerialLine = "";
void pollMacropadSerial() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\\n') {
      mpSerialLine.trim();
      if (mpSerialLine == "SMARTHOME_INFO") {
        Serial.printf("SMARTHOME_INFO {\\"proto\\":${SMARTHOME_PROTOCOL_VERSION},\\"kind\\":\\"macropad\\",\\"chip\\":\\"${opts.chip}\\",\\"controller_id\\":\\"%s\\",\\"fw\\":\\"macropad-3.1.0\\",\\"wifi\\":%s,\\"profile\\":%u,\\"service_auth\\":%s}\\n",
                      CONTROLLER_ID, ${opts.hasWifi ? '(WiFi.status() == WL_CONNECTED ? "true" : "false")' : '"false"'}, activeProfile, ${hasServiceAuth ? '(serviceAuthConnected ? "true" : "false")' : '"true"'});
      } else if (mpSerialLine == "DEBUG_STATUS") {
        Serial.printf("[DEBUG] ctrl=%s | profile=%u (%s) | wifi=%d | ip=%s | wsReady=%s | pending=%s | svcAuth=%s | health=%u | lastErr=%s | heap=%u\\n",
                      CONTROLLER_ID, activeProfile, profiles[activeProfile].name,
                      ${opts.hasWifi ? "(int)WiFi.status()" : "-1"},
                      ${opts.hasWifi ? "WiFi.localIP().toString().c_str()" : '"-"'},
                      ${hasPlugin ? '(wsReady ? "true" : "false")' : '"false"'},
                      ${hasPlugin ? '(wsPendingApproval ? "true" : "false")' : '"false"'},
                      ${hasServiceAuth ? '(serviceAuthConnected ? "ok" : "waiting")' : '"off"'},
                      currentHealth, lastErrorMsg.c_str(), (unsigned)ESP.getFreeHeap());
      } else if (mpSerialLine == "SERVICE_AUTH_OK" || (mpSerialLine.startsWith("{") && mpSerialLine.indexOf("\\"service_auth_ack\\"") >= 0 && mpSerialLine.indexOf("true") >= 0)) {
        ${
          hasServiceAuth
            ? `if (!serviceAuthConnected) {
          serviceAuthConnected = true;
          Serial.println("[Service-AUTH] Mit Hintergrundservice verbunden und authentifiziert.");
          setLedHealth(LED_TX_OK);
        }`
            : `Serial.println("[Service-AUTH] Keine Authentifizierung konfiguriert.");`
        }
      } else if (mpSerialLine == "SERVICE_AUTH_FAIL" || (mpSerialLine.startsWith("{") && mpSerialLine.indexOf("\\"service_auth_ack\\"") >= 0 && mpSerialLine.indexOf("false") >= 0)) {
        ${
          hasServiceAuth
            ? `serviceAuthConnected = false;
        setLedHealth(LED_ERROR, "Auth-Key vom Hintergrundservice abgelehnt");
        Serial.println("[Service-AUTH] Auth-Key abgelehnt – sende erneut...");`
            : ""
        }
      } else if (mpSerialLine == "SERVICE_AUTH_RESET") {
        ${
          hasServiceAuth
            ? `serviceAuthConnected = false;
        lastServiceAuthSendMs = 0;
        Serial.println("[Service-AUTH] Handshake wird neu gestartet.");`
            : ""
        }
      } else if (mpSerialLine == "CLEAR_TOKEN") {
        ${
          hasTokenStore
            ? `Preferences prefs;
        if (prefs.begin("smarthome", false)) {
          prefs.remove("token");
          prefs.remove("flashed_tok");
          prefs.end();
        }
        Serial.println("[CLEAR_TOKEN] Gespeichertes NVS-Token geloescht. Starte neu...");
        delay(200);
        ESP.restart();`
            : 'Serial.println("[CLEAR_TOKEN] Kein SmartHome-Token-Speicher aktiv.");'
        }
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
      if (mpSerialLine.length() < 1024) {
        mpSerialLine += c;
      } else {
        mpSerialLine = "";
      }
    }
  }
}`;
}
