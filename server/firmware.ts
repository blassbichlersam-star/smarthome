import fs from "node:fs";
import path from "node:path";
import { PinAssignment } from "./boards.js";
import { platformIoBoardFor } from "./firmware-modules/hal.js";
import { SMARTHOME_PROTOCOL_VERSION } from "./firmware-modules/protocol-v2.js";
import { getSensorDriver } from "./sensors.js";
import { Device } from "./store.js";

export { platformIoBoardFor };

export interface GeneratedFirmwareBundle {
  filename: string;
  board_id: string;
  chip: string;
  code: string;
  platformio_ini: string;
  serial_provisioning: string;
  platformio_board: string;
  firmware_version: string;
  ws_url: string;
}

function escapeCString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r|\n/g, "");
}

function parseWsUrl(wsUrl: string): { host: string; port: number; path: string; ssl: boolean } {
  try {
    const u = new URL(wsUrl);
    const ssl = u.protocol === "wss:";
    const port = u.port ? Number(u.port) : ssl ? 443 : 80;
    return {
      host: u.hostname || "192.168.1.100",
      port: Number.isFinite(port) && port > 0 ? port : 3000,
      path: `${u.pathname || "/ws/device"}${u.search || ""}`,
      ssl,
    };
  } catch {
    return { host: "192.168.1.100", port: 3000, path: "/ws/device", ssl: false };
  }
}

export function generateMicrocontrollerFirmware(opts: {
  device: Device;
  token: string;
  serverWsUrl: string;
  wifiSsid: string;
  wifiPass: string;
  boardName: string;
  chip: string;
  mqttBroker?: string;
  mqttUser?: string;
  mqttPass?: string;
  sensorDrivers?: string[];
  deepSleepSec?: number;
  batteryAdcPin?: number;
}): GeneratedFirmwareBundle {
  const { device, token, serverWsUrl, wifiSsid, wifiPass, boardName, chip } = opts;
  const parsed = parseWsUrl(serverWsUrl);
  const isEsp8266 = `${device.board_id} ${chip}`.toLowerCase().includes("esp8266");
  const pio = platformIoBoardFor(device.board_id, chip);
  const mqttEnabled = Boolean(opts.mqttBroker || device.connection_type === "mqtt");
  const deepSleepSec = Math.max(0, Math.min(86400, Number(opts.deepSleepSec || 0)));
  const batteryAdcPin = opts.batteryAdcPin !== undefined ? Number(opts.batteryAdcPin) : -1;

  const resolvedDrivers = (opts.sensorDrivers || [])
    .map((id) => getSensorDriver(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));
  const extraLibs = Array.from(
    new Set([
      "links2004/WebSockets@^2.4.1",
      "bblanchon/ArduinoJson@^7.0.4",
      ...(mqttEnabled ? ["knolleary/PubSubClient@^2.8"] : []),
      ...resolvedDrivers.flatMap((d) => d.arduino_libs),
    ]),
  );

  const sensorIncludes = resolvedDrivers.map((d) => d.cpp_include).filter(Boolean).join("\n");
  const sensorComments = resolvedDrivers.map((d) => `// Sensor-Treiber: ${d.name} (${d.primary_bus.toUpperCase()}): ${d.cpp_read_snippet}`).join("\n");

  const initialPinsComment = (device.pins || [])
    .map((p: PinAssignment) => `// Pin ${p.gpio}: ${p.function} (${p.label || ""})`)
    .join("\n");

  const mqttHostClean = (opts.mqttBroker || device.connection.mqtt_broker || "").replace(/^mqtts?:\/\//, "").split(":")[0] || "";
  const mqttPort = Number((opts.mqttBroker || "").split(":").pop()) || 1883;
  const mqttTopicBase = device.connection.mqtt_topic || `smarthome/${device.id}`;

  const code = `/*
 * SmartHome Firmware für ${device.name} (${boardName} / ${chip})
 * Protokoll: WebSocket /ws/device + OTA (/api/ota/check) + USB-Serielle Provisionierung (115200 Baud)
 *
 * Initial konfigurierte Pins:
${initialPinsComment || "// (noch keine Pins festgelegt — werden live vom SmartHome-Server gesendet)"}
${sensorComments ? `\n * Sensor-Module:\n${sensorComments}` : ""}
 */

#include <Arduino.h>
${isEsp8266 ? "#include <ESP8266WiFi.h>\n#include <ESP8266mDNS.h>\n#include <ESP8266HTTPClient.h>\n#include <ESP8266httpUpdate.h>" : "#include <WiFi.h>\n#include <ESPmDNS.h>\n#include <HTTPClient.h>\n#include <Update.h>\n#if defined(ESP32)\n#include <Preferences.h>\n#include <WiFiClientSecure.h>\n#endif"}
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
${mqttEnabled ? "#include <PubSubClient.h>" : ""}
${sensorIncludes}

String wifiSsid = "${escapeCString(wifiSsid)}";
String wifiPass = "${escapeCString(wifiPass)}";
String wsHost   = "${escapeCString(parsed.host)}";
uint16_t wsPort = ${parsed.port};
String wsPath   = "${escapeCString(parsed.path)}";
bool wsSsl      = ${parsed.ssl ? "true" : "false"};
String devToken = "${escapeCString(token)}";
String wsAuthHeader = "";
const char* DEVICE_NAME = "${escapeCString(device.name)}";
const char* DEVICE_CHIP = "${escapeCString(chip)}";
const char* FW_VERSION  = "2.0.0";
const int BATTERY_ADC_PIN = ${batteryAdcPin};
const uint32_t DEEP_SLEEP_SEC = ${deepSleepSec};

${mqttEnabled ? `String mqttHost = "${escapeCString(mqttHostClean)}";\nuint16_t mqttPort = ${mqttPort};\nString mqttTopicBase = "${escapeCString(mqttTopicBase)}";\nWiFiClient mqttNetClient;\nPubSubClient mqttClient(mqttNetClient);` : ""}

WebSocketsClient webSocket;
bool wsConnected = false;
bool wsPendingApproval = false;
bool wsRejectedByAdmin = false;
bool wsInitialized = false;
unsigned long lastWifiRetryMs = 0;

bool isValidWsTokenStr(const String& tok) {
  int dot = tok.indexOf('.');
  if (dot <= 0 || dot >= (int)tok.length() - 1) return false;
  if (tok.indexOf("HIER_EINSETZEN") >= 0 || tok.indexOf("DEVICE_ID") >= 0) return false;
  for (int i = 0; i < dot; i++) {
    if (!isDigit(tok.charAt(i))) return false;
  }
  return true;
}

String loadStoredWsToken() {
#if defined(ESP32)
  Preferences prefs;
  if (prefs.begin("smarthome", true)) {
    String stored = prefs.getString("dev_token", "");
    prefs.end();
    if (isValidWsTokenStr(stored)) return stored;
  }
#endif
  return "";
}

void saveStoredWsToken(const String& tok) {
#if defined(ESP32)
  Preferences prefs;
  if (prefs.begin("smarthome", false)) {
    if (tok.length() > 0 && isValidWsTokenStr(tok)) {
      prefs.putString("dev_token", tok);
    } else {
      prefs.remove("dev_token");
    }
    prefs.end();
  }
#else
  (void)tok;
#endif
}

String buildHttpBaseUrl() {
  bool isDefaultPort = (wsSsl && wsPort == 443) || (!wsSsl && wsPort == 80);
  String base = String(wsSsl ? "https://" : "http://") + wsHost;
  if (!isDefaultPort) base += ":" + String(wsPort);
  return base;
}

struct PinSlot {
  int pin;
  String fn; // "out", "pwm", "in", "adc"
  int lastVal;
};

static const int MAX_SLOTS = 32;
PinSlot slots[MAX_SLOTS];
int slotCount = 0;
unsigned long lastTelemetryMs = 0;
unsigned long lastOtaCheckMs = 0;
String serialLine;
String recentCmdIds[16];
int recentCmdHead = 0;

bool isDuplicateCmdId(const String& cid) {
  if (cid.length() == 0) return false;
  for (int i = 0; i < 16; i++) {
    if (recentCmdIds[i] == cid) return true;
  }
  return false;
}

void rememberCmdId(const String& cid) {
  if (cid.length() == 0) return;
  recentCmdIds[recentCmdHead] = cid;
  recentCmdHead = (recentCmdHead + 1) % 16;
}

void sendCmdAck(const String& cmdId, const char* stage, bool ok) {
  if (cmdId.length() == 0) return;
  StaticJsonDocument<256> ack;
  ack["t"] = "ack";
  ack["cmd_id"] = cmdId;
  ack["stage"] = stage;
  ack["ok"] = ok;
  String out;
  serializeJson(ack, out);
  webSocket.sendTXT(out);
}

void applyPinValue(int pin, int val) {
  for (int i = 0; i < slotCount; i++) {
    if (slots[i].pin == pin) {
      if (slots[i].fn == "pwm") {
        int clamped = constrain(val, 0, 255);
        analogWrite(pin, clamped);
      } else {
        digitalWrite(pin, val > 0 ? HIGH : LOW);
      }
      slots[i].lastVal = val;
      return;
    }
  }
  pinMode(pin, OUTPUT);
  digitalWrite(pin, val > 0 ? HIGH : LOW);
}

void configurePins(JsonArray arr) {
  slotCount = 0;
  for (JsonObject item : arr) {
    if (slotCount >= MAX_SLOTS) break;
    int pin = item["pin"] | -1;
    const char* modeRaw = item["mode"] | (item["fn"] | "");
    String fn = String(modeRaw);
    if (pin < 0 || fn.length() == 0) continue;
    slots[slotCount].pin = pin;
    slots[slotCount].fn = fn;
    slots[slotCount].lastVal = -1;
    if (fn == "out" || fn == "pwm") {
      pinMode(pin, OUTPUT);
    } else if (fn == "in_pullup") {
      pinMode(pin, INPUT_PULLUP);
    } else if (fn == "in" || fn == "adc") {
      pinMode(pin, INPUT);
    }
    slotCount++;
  }
}

void sendDiagnostics() {
  if (!wsConnected || wsPendingApproval || wsRejectedByAdmin) return;
  StaticJsonDocument<320> doc;
  doc["t"] = "telemetry";
  doc["fw"] = FW_VERSION;
  doc["rssi"] = WiFi.RSSI();
  doc["free_heap"] = ESP.getFreeHeap();
  doc["uptime_s"] = millis() / 1000;
  if (BATTERY_ADC_PIN >= 0) {
    int raw = analogRead(BATTERY_ADC_PIN);
    doc["battery_v"] = (raw / 4095.0f) * 3.3f * 2.0f;
  }
  String out;
  serializeJson(doc, out);
  webSocket.sendTXT(out);
${mqttEnabled ? `  if (mqttClient.connected()) {\n    mqttClient.publish((mqttTopicBase + "/telemetry").c_str(), out.c_str());\n  }` : ""}
}

void reportOtaStatus(int jobId, const char* status, int progress, const char* errMsg, const char* version) {
  if (WiFi.status() != WL_CONNECTED || wsHost.length() == 0 || !isValidWsTokenStr(devToken)) return;
  HTTPClient http;
  String statusUrl = buildHttpBaseUrl() + "/api/ota/status";
${isEsp8266 ? "  WiFiClient client;\n  if (!http.begin(client, statusUrl)) return;" : "  WiFiClient plainClient;\n#if defined(ESP32)\n  WiFiClientSecure tlsClient;\n  if (wsSsl) tlsClient.setInsecure();\n  bool begun = wsSsl ? http.begin(tlsClient, statusUrl) : http.begin(plainClient, statusUrl);\n#else\n  bool begun = http.begin(plainClient, statusUrl);\n#endif\n  if (!begun) return;"}
  http.addHeader("Authorization", "Bearer " + devToken);
  http.addHeader("Content-Type", "application/json");
  StaticJsonDocument<256> doc;
  if (jobId > 0) doc["job_id"] = jobId;
  doc["status"] = status;
  doc["progress"] = progress;
  if (errMsg && strlen(errMsg) > 0) doc["error"] = errMsg;
  if (version && strlen(version) > 0) doc["version"] = version;
  String body;
  serializeJson(doc, body);
  http.POST(body);
  http.end();
}

void checkForOtaUpdate() {
  if (WiFi.status() != WL_CONNECTED || wsHost.length() == 0 || !isValidWsTokenStr(devToken)) return;
  HTTPClient http;
  String checkUrl = buildHttpBaseUrl() + "/api/ota/check?fw=" + FW_VERSION;
${isEsp8266 ? "  WiFiClient client;\n  if (!http.begin(client, checkUrl)) return;" : "  WiFiClient plainClient;\n#if defined(ESP32)\n  WiFiClientSecure tlsClient;\n  if (wsSsl) tlsClient.setInsecure();\n  bool begun = wsSsl ? http.begin(tlsClient, checkUrl) : http.begin(plainClient, checkUrl);\n#else\n  bool begun = http.begin(plainClient, checkUrl);\n#endif\n  if (!begun) return;"}
  http.addHeader("Authorization", "Bearer " + devToken);
  int code = http.GET();
  if (code == 200) {
    StaticJsonDocument<512> doc;
    if (!deserializeJson(doc, http.getString()) && doc["update_available"] == true) {
      int jobId = doc["job_id"] | 0;
      String dlPath = String((const char*)(doc["download_path"] | ""));
      String nextVersion = String((const char*)(doc["version"] | ""));
      String expectedSha = String((const char*)(doc["sha256"] | ""));
      if (dlPath.length() > 0) {
        String dlUrl = buildHttpBaseUrl() + dlPath;
        Serial.println("[OTA] Starte Firmware-Update: " + dlUrl);
        reportOtaStatus(jobId, "downloading", 25, "", "");
        ${isEsp8266 ? "// ESP8266httpUpdate.update(client, dlUrl);" : "HTTPClient dlHttp;\n        bool dlBegun = false;\n#if defined(ESP32)\n        dlBegun = wsSsl ? dlHttp.begin(tlsClient, dlUrl) : dlHttp.begin(plainClient, dlUrl);\n#else\n        dlBegun = dlHttp.begin(plainClient, dlUrl);\n#endif\n        if (dlBegun) {\n          dlHttp.addHeader(\"Authorization\", \"Bearer \" + devToken);\n          int dlCode = dlHttp.GET();\n          if (dlCode == 200 && Update.begin(dlHttp.getSize())) {\n            reportOtaStatus(jobId, \"flashing\", 65, \"\", \"\");\n            size_t written = Update.writeStream(dlHttp.getStream());\n            if (written == (size_t)dlHttp.getSize() && Update.end(true)) {\n              reportOtaStatus(jobId, \"done\", 100, \"\", nextVersion.c_str());\n              Serial.println(\"[OTA] Erfolgreich, SHA-256 erwartet: \" + expectedSha + \", starte neu...\");\n              ESP.restart();\n            } else {\n              reportOtaStatus(jobId, \"error\", 0, \"OTA Schreiben/Prüfung fehlgeschlagen\", \"\");\n            }\n          } else {\n            reportOtaStatus(jobId, \"error\", 0, \"OTA Download fehlgeschlagen\", \"\");\n          }\n          dlHttp.end();\n        }"}
      }
    }
  }
  http.end();
}

void sendHello() {
  StaticJsonDocument<360> doc;
  doc["t"] = "hello";
  doc["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
  doc["mac"] = WiFi.macAddress();
  doc["chip"] = DEVICE_CHIP;
  doc["name"] = DEVICE_NAME;
  doc["fw"] = FW_VERSION;
  JsonArray caps = doc.createNestedArray("caps");
  caps.add("ota");
  caps.add("serial_info");
  caps.add("pins");
  String out;
  serializeJson(doc, out);
  webSocket.sendTXT(out);
}

void onWsEvent(WStype_t type, uint8_t * payload, size_t length) {
  if (type == WStype_CONNECTED) {
    wsConnected = true;
    Serial.println("[SmartHome] Verbunden mit Server, sende Hello...");
    sendHello();
    return;
  }
  if (type == WStype_DISCONNECTED) {
    wsConnected = false;
    Serial.println("[SmartHome] Verbindung getrennt");
    return;
  }
  if (type == WStype_ERROR) {
    wsConnected = false;
    Serial.println("[SmartHome] WebSocket-Fehler (Host, Port oder TLS/SSL prüfen)");
    return;
  }
  if (type != WStype_TEXT) return;

  StaticJsonDocument<2048> doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) return;

  const char* msgType = doc["t"] | "";
  if (strcmp(msgType, "ping") == 0) {
    StaticJsonDocument<160> pong;
    pong["t"] = "pong";
    if (doc["ts"].is<long>()) pong["ts"] = doc["ts"].as<long>();
    String out;
    serializeJson(pong, out);
    webSocket.sendTXT(out);
    return;
  }
  if (strcmp(msgType, "pending_approval") == 0) {
    wsPendingApproval = true;
    wsRejectedByAdmin = false;
    saveStoredWsToken("");
    Serial.println("[SmartHome] Warte auf Administrator-Bestätigung auf der Website...");
    return;
  }
  if (strcmp(msgType, "approved") == 0) {
    wsPendingApproval = false;
    wsRejectedByAdmin = false;
    const char* tok = doc["token"] | "";
    if (strlen(tok) > 0 && isValidWsTokenStr(String(tok))) {
      devToken = String(tok);
      saveStoredWsToken(devToken);
      wsAuthHeader = "Authorization: Bearer " + devToken;
      webSocket.setExtraHeaders(wsAuthHeader.c_str());
    }
    Serial.println("[SmartHome] Gerät durch Administrator freigegeben.");
    sendDiagnostics();
    return;
  }
  if (strcmp(msgType, "rejected") == 0) {
    wsPendingApproval = false;
    wsRejectedByAdmin = true;
    saveStoredWsToken("");
    Serial.println("[SmartHome] Verbindung durch Administrator abgelehnt.");
    webSocket.disconnect();
    return;
  }
  if (strcmp(msgType, "ota") == 0) {
    checkForOtaUpdate();
    return;
  }
  if (strcmp(msgType, "config") == 0) {
    wsPendingApproval = false;
    if (doc["pins"].is<JsonArray>()) {
      configurePins(doc["pins"].as<JsonArray>());
      Serial.printf("[SmartHome] %d Pins vom Editor uebernommen\\n", slotCount);
    }
    sendDiagnostics();
  } else if (strcmp(msgType, "set") == 0) {
    String cmdId = String((const char*)(doc["cmd_id"] | ""));
    sendCmdAck(cmdId, "received", true);
    if (!isDuplicateCmdId(cmdId)) {
      if (doc["bundle"].is<JsonArray>()) {
        for (JsonObject item : doc["bundle"].as<JsonArray>()) {
          int pin = item["pin"] | -1;
          int v = item["v"] | 0;
          if (pin >= 0) applyPinValue(pin, v);
        }
      }
      rememberCmdId(cmdId);
    }
    sendCmdAck(cmdId, "executed", true);
  }
}

void startWebSocketClient() {
  wsConnected = false;
  wsPendingApproval = false;
  wsRejectedByAdmin = false;
  if (!isValidWsTokenStr(devToken)) {
    String stored = loadStoredWsToken();
    if (stored.length() > 0) devToken = stored;
  }
  webSocket.onEvent(onWsEvent);
  webSocket.enableHeartbeat(15000, 3000, 2);
  if (devToken.length() > 0 && isValidWsTokenStr(devToken)) {
    wsAuthHeader = "Authorization: Bearer " + devToken;
    webSocket.setExtraHeaders(wsAuthHeader.c_str());
  } else {
    wsAuthHeader = "";
    webSocket.setExtraHeaders("");
  }
  Serial.printf("[SmartHome] Verbinde WebSocket: %s://%s:%u%s\\n", wsSsl ? "wss" : "ws", wsHost.c_str(), wsPort, wsPath.c_str());
  if (wsSsl) {
    webSocket.beginSSL(wsHost.c_str(), wsPort, wsPath.c_str());
  } else {
    webSocket.begin(wsHost.c_str(), wsPort, wsPath.c_str());
  }
  webSocket.setReconnectInterval(4000);
  wsInitialized = true;
}

void connectWifiAndWs() {
  if (wifiSsid.length() == 0) {
    Serial.println("[SmartHome] Warte auf WLAN-Daten per USB-Seriell (SMARTHOME_CFG {...})");
    return;
  }
  if (wifiPass.length() == 0) {
    Serial.println("[SmartHome] Hinweis: WLAN-Passwort ist leer!");
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(250);
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[SmartHome] WLAN IP: ");
    Serial.println(WiFi.localIP());
    if (MDNS.begin("smarthome-mcu")) {
      MDNS.addService("smarthome", "tcp", 80);
    }
    startWebSocketClient();
${mqttEnabled ? `    if (mqttHost.length() > 0) {\n      mqttClient.setServer(mqttHost.c_str(), mqttPort);\n    }` : ""}
  } else {
    Serial.println("[SmartHome] WLAN-Verbindung fehlgeschlagen, versuche später erneut...");
  }
}

void handleSerialLine(const String& line) {
  if (line == "SMARTHOME_INFO") {
    StaticJsonDocument<320> info;
    info["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
    info["kind"] = "smarthome_mcu";
    info["chip"] = DEVICE_CHIP;
    info["fw"] = FW_VERSION;
    info["mac"] = WiFi.macAddress();
    info["wifi"] = WiFi.status() == WL_CONNECTED;
    String out;
    serializeJson(info, out);
    Serial.println(String("SMARTHOME_INFO ") + out);
    return;
  }
  if (!line.startsWith("SMARTHOME_CFG ")) return;
  StaticJsonDocument<512> cfg;
  if (deserializeJson(cfg, line.substring(14))) return;
  if (cfg["ssid"].is<const char*>()) wifiSsid = String((const char*)cfg["ssid"]);
  if (cfg["pass"].is<const char*>()) wifiPass = String((const char*)cfg["pass"]);
  if (cfg["token"].is<const char*>()) devToken = String((const char*)cfg["token"]);
  if (cfg["host"].is<const char*>()) wsHost = String((const char*)cfg["host"]);
  if (cfg["port"].is<int>()) wsPort = (uint16_t)(cfg["port"] | 3000);
  if (cfg["path"].is<const char*>()) wsPath = String((const char*)cfg["path"]);
  if (cfg["ssl"].is<bool>()) wsSsl = cfg["ssl"].as<bool>();
  Serial.println("SMARTHOME_CFG_OK");
  connectWifiAndWs();
}

void setup() {
  Serial.begin(115200);
  delay(150);
  connectWifiAndWs();
}

void loop() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\\n') {
      serialLine.trim();
      if (serialLine.length() > 0) handleSerialLine(serialLine);
      serialLine = "";
    } else if (c != '\\r') {
      serialLine += c;
    }
  }
  if (WiFi.status() != WL_CONNECTED && wifiSsid.length() > 0 && millis() - lastWifiRetryMs > 10000) {
    lastWifiRetryMs = millis();
    Serial.println("[SmartHome] WLAN getrennt – verbinde neu...");
    WiFi.reconnect();
  }
  if (WiFi.status() == WL_CONNECTED && !wsInitialized && !wsRejectedByAdmin) {
    startWebSocketClient();
  }
  if (WiFi.status() == WL_CONNECTED && !wsRejectedByAdmin) {
    webSocket.loop();
  }
  ${isEsp8266 ? "MDNS.update();" : ""}
${mqttEnabled ? `  if (mqttHost.length() > 0 && WiFi.status() == WL_CONNECTED) {\n    if (!mqttClient.connected()) {\n      mqttClient.connect(DEVICE_CHIP, "${escapeCString(opts.mqttUser || "")}", "${escapeCString(opts.mqttPass || "")}", (mqttTopicBase + "/availability").c_str(), 1, true, "offline");\n      if (mqttClient.connected()) mqttClient.publish((mqttTopicBase + "/availability").c_str(), "online", true);\n    }\n    mqttClient.loop();\n  }` : ""}
  if (millis() - lastTelemetryMs > 5000) {
    lastTelemetryMs = millis();
    if (wsConnected && !wsPendingApproval && !wsRejectedByAdmin) {
      for (int i = 0; i < slotCount; i++) {
        if (slots[i].fn == "in" || slots[i].fn == "adc") {
          int val = slots[i].fn == "adc" ? analogRead(slots[i].pin) : digitalRead(slots[i].pin);
          if (val != slots[i].lastVal) {
            slots[i].lastVal = val;
            StaticJsonDocument<160> ev;
            ev["t"] = "event";
            ev["pin"] = slots[i].pin;
            ev["v"] = val;
            String out;
            serializeJson(ev, out);
            webSocket.sendTXT(out);
          }
        }
      }
      sendDiagnostics();
    }
    if (DEEP_SLEEP_SEC > 0) {
      delay(200);
      ESP.deepSleep((uint64_t)DEEP_SLEEP_SEC * 1000000ULL);
    }
  }
  if (millis() - lastOtaCheckMs > 3600000UL) {
    lastOtaCheckMs = millis();
    if (!wsPendingApproval && !wsRejectedByAdmin) checkForOtaUpdate();
  }
}
`;

  const platformio_ini = `[env:${pio.board}]
platform = ${pio.platform}
board = ${pio.board}
framework = arduino
monitor_speed = 115200
lib_deps =
${extraLibs.map((lib) => `  ${lib}`).join("\n")}
`;

  const serial_provisioning = `SMARTHOME_CFG ${JSON.stringify({
    ssid: wifiSsid,
    pass: wifiPass,
    host: parsed.host,
    port: parsed.port,
    path: parsed.path,
    ssl: parsed.ssl,
    token,
  })}`;

  const safeSlug =
    device.name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || `device-${device.id}`;

  const normalizedWsUrl = `${parsed.ssl ? "wss" : "ws"}://${parsed.host}${(parsed.ssl && parsed.port === 443) || (!parsed.ssl && parsed.port === 80) ? "" : `:${parsed.port}`}${parsed.path}`;

  return {
    filename: `smarthome-${safeSlug}.ino`,
    board_id: device.board_id,
    chip,
    code,
    platformio_ini,
    serial_provisioning,
    platformio_board: pio.board,
    firmware_version: "2.0.0",
    ws_url: normalizedWsUrl,
  };
}

export function listFirmwareBins(): Array<{ name: string; size: number; chip: string }> {
  const dir = path.resolve(process.cwd(), "firmware", "bins");
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ name: string; size: number; chip: string }> = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".bin")) continue;
    const full = path.join(dir, file);
    const stat = fs.statSync(full);
    if (!stat.isFile()) continue;
    const lower = file.toLowerCase();
    const chip = lower.includes("s3")
      ? "ESP32-S3"
      : lower.includes("c6")
        ? "ESP32-C6"
        : lower.includes("c3")
          ? "ESP32-C3"
          : lower.includes("s2")
            ? "ESP32-S2"
            : lower.includes("8266")
              ? "ESP8266"
              : "ESP32";
    out.push({ name: file, size: stat.size, chip });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveFirmwareBinPath(fileName: string): string | null {
  const safe = path.basename(fileName);
  if (!safe.endsWith(".bin") || safe !== fileName) return null;
  const full = path.resolve(process.cwd(), "firmware", "bins", safe);
  return fs.existsSync(full) && fs.statSync(full).isFile() ? full : null;
}
