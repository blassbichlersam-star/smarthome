import fs from "node:fs";
import path from "node:path";
import { PinAssignment } from "./boards.js";
import { getSensorDriver } from "./sensors.js";
import { Device } from "./store.js";

export interface GeneratedFirmwareBundle {
  filename: string;
  board_id: string;
  chip: string;
  code: string;
  platformio_ini: string;
  serial_provisioning: string;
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

export function platformIoBoardFor(boardId: string, chip: string): { platform: string; board: string } {
  const c = `${boardId} ${chip}`.toLowerCase();
  if (c.includes("esp-01s")) return { platform: "espressif8266", board: "esp01_1m" };
  if (c.includes("esp8266") || c.includes("nodemcu") || c.includes("esp8266-d1-mini")) {
    return { platform: "espressif8266", board: c.includes("d1") ? "d1_mini" : "nodemcuv2" };
  }
  if (c.includes("esp32-cam")) return { platform: "espressif32", board: "esp32cam" };
  if (c.includes("esp32-wrover")) return { platform: "espressif32", board: "esp-wrover-kit" };
  if (c.includes("esp32-wroom-d1-mini")) return { platform: "espressif32", board: "wemos_d1_mini32" };
  if (c.includes("m5stack-atoms3")) return { platform: "espressif32", board: "m5stack-atoms3" };
  if (c.includes("m5stack-atom")) return { platform: "espressif32", board: "m5stack-atom" };
  if (c.includes("m5stack-stickc")) return { platform: "espressif32", board: "m5stick-c" };
  if (c.includes("m5stack-core")) return { platform: "espressif32", board: "m5stack-core-esp32" };
  if (c.includes("lilygo-t-display-s3")) return { platform: "espressif32", board: "lilygo-t-display-s3" };
  if (c.includes("adafruit-feather-esp32-s3")) return { platform: "espressif32", board: "adafruit_feather_esp32s3" };
  if (c.includes("lolin-s3")) return { platform: "espressif32", board: "lolin_s3" };
  if (c.includes("arduino-nano-esp32")) return { platform: "espressif32", board: "arduino_nano_esp32" };
  if (c.includes("esp32s3-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32s3" };
  if (c.includes("esp32c3-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32c3" };
  if (c.includes("esp32c6-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32c6" };
  if (c.includes("h2") || c.includes("esp32h2")) return { platform: "espressif32", board: "esp32-h2-devkitm-1" };
  if (c.includes("s3")) return { platform: "espressif32", board: "esp32-s3-devkitc-1" };
  if (c.includes("s2")) return { platform: "espressif32", board: "lolin_s2_mini" };
  if (c.includes("c3")) return { platform: "espressif32", board: "esp32-c3-devkitm-1" };
  if (c.includes("c6")) return { platform: "espressif32", board: "esp32-c6-devkitc-1" };
  if (c.includes("uno-r4") || c.includes("ra4m1")) return { platform: "renesas-ra", board: "uno_r4_wifi" };
  if (c.includes("mega") || c.includes("2560")) return { platform: "atmelavr", board: "megaatmega2560" };
  if (c.includes("arduino-uno")) return { platform: "atmelavr", board: "uno" };
  if (c.includes("arduino-nano-matter") || c.includes("mgm240s")) {
    return { platform: "siliconlabsefm32", board: "arduino_nano_matter" };
  }
  if (c.includes("arduino-nano")) return { platform: "atmelavr", board: "nanoatmega328" };
  if (c.includes("seeed-xiao-rp2040")) return { platform: "raspberrypi", board: "seeed_xiao_rp2040" };
  if (c.includes("pico-2-w") || c.includes("rp2350w")) return { platform: "raspberrypi", board: "rpipico2w" };
  if (c.includes("pico-2") || c.includes("rp2350")) return { platform: "raspberrypi", board: "rpipico2" };
  if (c.includes("pico")) return { platform: "raspberrypi", board: "rpipicow" };
  if (c.includes("nrf52840")) return { platform: "nordicnrf52", board: "nrf52840_dk" };
  if (c.includes("teensy-41")) return { platform: "teensy", board: "teensy41" };
  if (c.includes("teensy-40") || c.includes("imxrt1062")) return { platform: "teensy", board: "teensy40" };
  if (c.includes("stm32")) return { platform: "ststm32", board: "blackpill_f411ce" };
  return { platform: "espressif32", board: "esp32dev" };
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
${isEsp8266 ? "#include <ESP8266WiFi.h>\n#include <ESP8266mDNS.h>\n#include <ESP8266HTTPClient.h>\n#include <ESP8266httpUpdate.h>" : "#include <WiFi.h>\n#include <ESPmDNS.h>\n#include <HTTPClient.h>\n#include <Update.h>"}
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
const char* DEVICE_CHIP = "${escapeCString(chip)}";
const char* FW_VERSION  = "2.0.0";
const int BATTERY_ADC_PIN = ${batteryAdcPin};
const uint32_t DEEP_SLEEP_SEC = ${deepSleepSec};

${mqttEnabled ? `String mqttHost = "${escapeCString(mqttHostClean)}";\nuint16_t mqttPort = ${mqttPort};\nString mqttTopicBase = "${escapeCString(mqttTopicBase)}";\nWiFiClient mqttNetClient;\nPubSubClient mqttClient(mqttNetClient);` : ""}

WebSocketsClient webSocket;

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
  if (WiFi.status() != WL_CONNECTED || wsHost.length() == 0) return;
  WiFiClient client;
  HTTPClient http;
  String statusUrl = String(wsSsl ? "https://" : "http://") + wsHost + ":" + String(wsPort) + "/api/ota/status";
  if (!http.begin(client, statusUrl)) return;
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
  if (WiFi.status() != WL_CONNECTED || wsHost.length() == 0) return;
  WiFiClient client;
  HTTPClient http;
  String checkUrl = String(wsSsl ? "https://" : "http://") + wsHost + ":" + String(wsPort) + "/api/ota/check?fw=" + FW_VERSION;
  if (!http.begin(client, checkUrl)) return;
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
        String dlUrl = String(wsSsl ? "https://" : "http://") + wsHost + ":" + String(wsPort) + dlPath;
        Serial.println("[OTA] Starte Firmware-Update: " + dlUrl);
        reportOtaStatus(jobId, "downloading", 25, "", "");
        ${isEsp8266 ? "// ESP8266httpUpdate.update(client, dlUrl);" : "HTTPClient dlHttp;\n        dlHttp.begin(client, dlUrl);\n        dlHttp.addHeader(\"Authorization\", \"Bearer \" + devToken);\n        int dlCode = dlHttp.GET();\n        if (dlCode == 200 && Update.begin(dlHttp.getSize())) {\n          reportOtaStatus(jobId, \"flashing\", 65, \"\", \"\");\n          size_t written = Update.writeStream(dlHttp.getStream());\n          if (written == (size_t)dlHttp.getSize() && Update.end(true)) {\n            reportOtaStatus(jobId, \"done\", 100, \"\", nextVersion.c_str());\n            Serial.println(\"[OTA] Erfolgreich, SHA-256 erwartet: \" + expectedSha + \", starte neu...\");\n            ESP.restart();\n          } else {\n            reportOtaStatus(jobId, \"error\", 0, \"OTA Schreiben/Prüfung fehlgeschlagen\", \"\");\n          }\n        } else {\n          reportOtaStatus(jobId, \"error\", 0, \"OTA Download fehlgeschlagen\", \"\");\n        }\n        dlHttp.end();"}
      }
    }
  }
  http.end();
}

void sendHello() {
  StaticJsonDocument<256> doc;
  doc["t"] = "hello";
  doc["proto"] = 1;
  doc["mac"] = WiFi.macAddress();
  doc["chip"] = DEVICE_CHIP;
  doc["fw"] = FW_VERSION;
  String out;
  serializeJson(doc, out);
  webSocket.sendTXT(out);
}

void onWsEvent(WStype_t type, uint8_t * payload, size_t length) {
  if (type == WStype_CONNECTED) {
    Serial.println("[SmartHome] Verbunden mit Server");
    sendHello();
    sendDiagnostics();
    return;
  }
  if (type == WStype_DISCONNECTED) {
    Serial.println("[SmartHome] Verbindung getrennt");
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
  if (strcmp(msgType, "ota") == 0) {
    checkForOtaUpdate();
    return;
  }
  if (strcmp(msgType, "config") == 0) {
    if (doc["pins"].is<JsonArray>()) {
      configurePins(doc["pins"].as<JsonArray>());
      Serial.printf("[SmartHome] %d Pins vom Editor uebernommen\\n", slotCount);
    }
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

void connectWifiAndWs() {
  if (wifiSsid.length() == 0) {
    Serial.println("[SmartHome] Warte auf WLAN-Daten per USB-Seriell (SMARTHOME_CFG {...})");
    return;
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
    String authHeader = "Authorization: Bearer " + devToken;
    webSocket.setExtraHeaders(authHeader.c_str());
    if (wsSsl) {
      webSocket.beginSSL(wsHost.c_str(), wsPort, wsPath.c_str());
    } else {
      webSocket.begin(wsHost.c_str(), wsPort, wsPath.c_str());
    }
    webSocket.onEvent(onWsEvent);
    webSocket.setReconnectInterval(4000);
${mqttEnabled ? `    if (mqttHost.length() > 0) {\n      mqttClient.setServer(mqttHost.c_str(), mqttPort);\n    }` : ""}
  }
}

void handleSerialLine(const String& line) {
  if (line == "SMARTHOME_INFO") {
    StaticJsonDocument<256> info;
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
  webSocket.loop();
  ${isEsp8266 ? "MDNS.update();" : ""}
${mqttEnabled ? `  if (mqttHost.length() > 0 && WiFi.status() == WL_CONNECTED) {\n    if (!mqttClient.connected()) {\n      mqttClient.connect(DEVICE_CHIP, "${escapeCString(opts.mqttUser || "")}", "${escapeCString(opts.mqttPass || "")}", (mqttTopicBase + "/availability").c_str(), 1, true, "offline");\n      if (mqttClient.connected()) mqttClient.publish((mqttTopicBase + "/availability").c_str(), "online", true);\n    }\n    mqttClient.loop();\n  }` : ""}
  if (millis() - lastTelemetryMs > 5000) {
    lastTelemetryMs = millis();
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
    if (DEEP_SLEEP_SEC > 0) {
      delay(200);
      ESP.deepSleep((uint64_t)DEEP_SLEEP_SEC * 1000000ULL);
    }
  }
  if (millis() - lastOtaCheckMs > 3600000UL) {
    lastOtaCheckMs = millis();
    checkForOtaUpdate();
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
    token,
  })}`;

  const safeSlug =
    device.name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || `device-${device.id}`;

  return {
    filename: `smarthome-${safeSlug}.ino`,
    board_id: device.board_id,
    chip,
    code,
    platformio_ini,
    serial_provisioning,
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
