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
    const rawPath = u.pathname || "";
    const cleanPath = !rawPath || rawPath === "/" ? "/ws/device" : rawPath;
    return {
      host: u.hostname.replace(/^\[|\]$/g, "") || "192.168.1.100",
      port: Number.isFinite(port) && port > 0 ? port : 3000,
      path: `${cleanPath}${u.search || ""}`,
      ssl,
    };
  } catch {
    return { host: "192.168.1.100", port: 3000, path: "/ws/device", ssl: false };
  }
}

export function parseMqttBrokerUrl(rawBroker: string): { host: string; port: number; useTls: boolean } {
  const trimmed = String(rawBroker || "").trim();
  if (!trimmed) return { host: "", port: 1883, useTls: false };
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `mqtt://${trimmed}`;
    const u = new URL(withScheme);
    const useTls = u.protocol === "mqtts:" || u.protocol === "tls:" || u.protocol === "ssl:";
    const parsedPort = u.port ? Number(u.port) : useTls ? 8883 : 1883;
    const host = u.hostname.replace(/^\[|\]$/g, "").trim();
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : useTls ? 8883 : 1883;
    return { host, port, useTls };
  } catch {
    return { host: "", port: 1883, useTls: false };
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
  rootCaPem?: string;
}): GeneratedFirmwareBundle {
  const { device, token, serverWsUrl, wifiSsid, wifiPass, boardName, chip } = opts;
  const parsed = parseWsUrl(serverWsUrl);
  const isEsp8266 = `${device.board_id} ${chip}`.toLowerCase().includes("esp8266");
  const pio = platformIoBoardFor(device.board_id, chip);
  const mqttEnabled = Boolean(opts.mqttBroker || device.connection_type === "mqtt");
  const deepSleepSec = Math.max(0, Math.min(86400, Number(opts.deepSleepSec || 0)));
  const batteryAdcPin = opts.batteryAdcPin !== undefined ? Number(opts.batteryAdcPin) : -1;
  const rootCaPemClean = typeof opts.rootCaPem === "string" && opts.rootCaPem.includes("BEGIN CERTIFICATE")
    ? opts.rootCaPem.trim()
    : "";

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

  const mqttParsed = parseMqttBrokerUrl(opts.mqttBroker || device.connection.mqtt_broker || "");
  const mqttHostClean = mqttParsed.host;
  const mqttPort = mqttParsed.port;
  const mqttUseTls = mqttParsed.useTls;
  const mqttTopicBase = device.connection.mqtt_topic || `smarthome/${device.id}`;
  const caCertLiteral = rootCaPemClean
    ? `const char* SERVER_ROOT_CA_PEM = R"SMARTHOME_CA(\n${rootCaPemClean.replace(/\)SMARTHOME_CA"/g, "")}\n)SMARTHOME_CA";\nconst bool HAS_SERVER_ROOT_CA = true;`
    : `const char* SERVER_ROOT_CA_PEM = "";\nconst bool HAS_SERVER_ROOT_CA = false;`;

  const code = `/*
 * SmartHome Firmware für ${device.name} (${boardName} / ${chip})
 * Protokoll: WebSocket /ws/device + OTA (/api/ota/check) + USB-Serielle Provisionierung (115200 Baud)
 *
 * Initial konfigurierte Pins:
${initialPinsComment || "// (noch keine Pins festgelegt — werden live vom SmartHome-Server gesendet)"}
${sensorComments ? `\n * Sensor-Module:\n${sensorComments}` : ""}
 */

#include <Arduino.h>
${
  isEsp8266
    ? "#include <ESP8266WiFi.h>\n#include <ESP8266mDNS.h>\n#include <ESP8266HTTPClient.h>\n#include <Updater.h>\n#include <WiFiClientSecureBearSSL.h>\n#include <bearssl/bearssl_hash.h>"
    : "#include <WiFi.h>\n#include <ESPmDNS.h>\n#include <HTTPClient.h>\n#include <Update.h>\n#if defined(ESP32)\n#include <Preferences.h>\n#include <WiFiClientSecure.h>\n#include <mbedtls/sha256.h>\n#endif"
}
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
const size_t MAX_OTA_BYTES = ${isEsp8266 ? "1048576" : "4194304"};
const size_t MAX_SERIAL_LINE_LEN = 1024;
${caCertLiteral}

${
  mqttEnabled
    ? `String mqttHost = "${escapeCString(mqttHostClean)}";\nuint16_t mqttPort = ${mqttPort};\nbool mqttUseTls = ${mqttUseTls ? "true" : "false"};\nString mqttTopicBase = "${escapeCString(mqttTopicBase)}";\nunsigned long lastMqttRetryMs = 0;\n${
        isEsp8266
          ? `WiFiClient mqttPlainClient;\nBearSSL::WiFiClientSecure mqttTlsClient;\nPubSubClient mqttClient(${mqttUseTls ? "mqttTlsClient" : "mqttPlainClient"});`
          : `WiFiClient mqttPlainClient;\n#if defined(ESP32)\nWiFiClientSecure mqttTlsClient;\nPubSubClient mqttClient(${mqttUseTls ? "mqttTlsClient" : "mqttPlainClient"});\n#else\nPubSubClient mqttClient(mqttPlainClient);\n#endif`
      }`
    : ""
}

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

bool isValidSha256Hex(const String& s) {
  if (s.length() != 64) return false;
  for (int i = 0; i < 64; i++) {
    char c = s.charAt(i);
    bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    if (!hex) return false;
  }
  return true;
}

String bytesToLowerHex(const uint8_t* data, size_t len) {
  static const char hexChars[] = "0123456789abcdef";
  String out;
  out.reserve(len * 2);
  for (size_t i = 0; i < len; i++) {
    out += hexChars[(data[i] >> 4) & 0x0f];
    out += hexChars[data[i] & 0x0f];
  }
  return out;
}

bool ensureTlsClockSynced() {
  if (time(nullptr) > 1700000000) return true;
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
  unsigned long start = millis();
  while (time(nullptr) <= 1700000000 && millis() - start < 8000) {
    delay(200);
  }
  return time(nullptr) > 1700000000;
}

bool beginServerHttpClient(
  HTTPClient& http,
  const String& url,
  WiFiClient& plainClient,
${isEsp8266 ? "  BearSSL::WiFiClientSecure& tlsClient,\n  BearSSL::X509List& trustAnchors" : "  WiFiClientSecure& tlsClient"}
) {
  if (wsSsl) {
    if (!HAS_SERVER_ROOT_CA) {
      Serial.println("[TLS] Abbruch: HTTPS angefordert, aber kein Root-CA-Zertifikat eingebettet.");
      return false;
    }
    ensureTlsClockSynced();
${
  isEsp8266
    ? "    trustAnchors = BearSSL::X509List(SERVER_ROOT_CA_PEM);\n    tlsClient.setTrustAnchors(&trustAnchors);"
    : "    tlsClient.setCACert(SERVER_ROOT_CA_PEM);"
}
    if (!http.begin(tlsClient, url)) return false;
  } else {
    if (!http.begin(plainClient, url)) return false;
  }
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  return true;
}

void reportOtaStatus(int jobId, const char* status, int progress, const char* errMsg, const char* version) {
  if (WiFi.status() != WL_CONNECTED || wsHost.length() == 0 || !isValidWsTokenStr(devToken)) return;
  HTTPClient http;
  String statusUrl = buildHttpBaseUrl() + "/api/ota/status";
  WiFiClient plainClient;
${isEsp8266 ? "  BearSSL::WiFiClientSecure tlsClient;\n  BearSSL::X509List trustAnchors;\n  if (!beginServerHttpClient(http, statusUrl, plainClient, tlsClient, trustAnchors)) return;" : "  WiFiClientSecure tlsClient;\n  if (!beginServerHttpClient(http, statusUrl, plainClient, tlsClient)) return;"}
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
  WiFiClient plainClient;
${isEsp8266 ? "  BearSSL::WiFiClientSecure tlsClient;\n  BearSSL::X509List trustAnchors;\n  if (!beginServerHttpClient(http, checkUrl, plainClient, tlsClient, trustAnchors)) return;" : "  WiFiClientSecure tlsClient;\n  if (!beginServerHttpClient(http, checkUrl, plainClient, tlsClient)) return;"}
  http.addHeader("Authorization", "Bearer " + devToken);
  int code = http.GET();
  if (code == 200) {
    StaticJsonDocument<512> doc;
    if (!deserializeJson(doc, http.getString()) && doc["update_available"] == true) {
      int jobId = doc["job_id"] | 0;
      String dlPath = String((const char*)(doc["download_path"] | ""));
      String nextVersion = String((const char*)(doc["version"] | ""));
      String expectedSha = String((const char*)(doc["sha256"] | ""));
      expectedSha.toLowerCase();
      if (!dlPath.startsWith("/api/ota/")) {
        reportOtaStatus(jobId, "error", 0, "Ungültiger OTA-Downloadpfad", "");
        http.end();
        return;
      }
      if (!isValidSha256Hex(expectedSha)) {
        reportOtaStatus(jobId, "error", 0, "Fehlende oder ungültige SHA-256-Prüfsumme", "");
        http.end();
        return;
      }
      String dlUrl = buildHttpBaseUrl() + dlPath;
      Serial.println("[OTA] Starte Firmware-Update: " + dlUrl);
      reportOtaStatus(jobId, "downloading", 25, "", "");
      HTTPClient dlHttp;
      WiFiClient dlPlainClient;
${
  isEsp8266
    ? `      BearSSL::WiFiClientSecure dlTlsClient;
      BearSSL::X509List dlTrustAnchors;
      if (beginServerHttpClient(dlHttp, dlUrl, dlPlainClient, dlTlsClient, dlTrustAnchors)) {
        dlHttp.addHeader("Authorization", "Bearer " + devToken);
        int dlCode = dlHttp.GET();
        int contentLen = dlHttp.getSize();
        if (dlCode == 200 && contentLen > 0 && (size_t)contentLen <= MAX_OTA_BYTES) {
          if (Update.begin((size_t)contentLen)) {
            reportOtaStatus(jobId, "flashing", 65, "", "");
            WiFiClient* stream = dlHttp.getStreamPtr();
            br_sha256_context shaCtx;
            br_sha256_init(&shaCtx);
            uint8_t buf[512];
            size_t totalWritten = 0;
            unsigned long lastDataMs = millis();
            bool streamError = false;
            while (totalWritten < (size_t)contentLen) {
              int avail = stream->available();
              if (avail > 0) {
                size_t toRead = (size_t)avail > sizeof(buf) ? sizeof(buf) : (size_t)avail;
                size_t remaining = (size_t)contentLen - totalWritten;
                if (toRead > remaining) toRead = remaining;
                int rd = stream->readBytes(buf, toRead);
                if (rd > 0) {
                  br_sha256_update(&shaCtx, buf, (size_t)rd);
                  size_t wr = Update.write(buf, (size_t)rd);
                  if (wr != (size_t)rd) {
                    streamError = true;
                    break;
                  }
                  totalWritten += wr;
                  lastDataMs = millis();
                }
              } else if (!dlHttp.connected() || millis() - lastDataMs > 15000UL) {
                streamError = true;
                break;
              } else {
                delay(10);
              }
            }
            uint8_t digest[32];
            br_sha256_out(&shaCtx, digest);
            String actualSha = bytesToLowerHex(digest, sizeof(digest));
            if (!streamError && totalWritten == (size_t)contentLen && actualSha == expectedSha) {
              if (Update.end(false)) {
                reportOtaStatus(jobId, "done", 100, "", nextVersion.c_str());
                Serial.println("[OTA] SHA-256 verifiziert (" + actualSha + "), starte neu...");
                dlHttp.end();
                http.end();
                delay(200);
                ESP.restart();
                return;
              } else {
                reportOtaStatus(jobId, "error", 0, "OTA Abschluss fehlgeschlagen", "");
              }
            } else {
              Update.end(false);
              if (actualSha != expectedSha) {
                reportOtaStatus(jobId, "error", 0, "SHA-256-Prüfsumme stimmt nicht überein", "");
              } else {
                reportOtaStatus(jobId, "error", 0, "OTA Download unvollständig", "");
              }
            }
          } else {
            reportOtaStatus(jobId, "error", 0, "Nicht genug Flash-Speicher für OTA", "");
          }
        } else {
          reportOtaStatus(jobId, "error", 0, "OTA Download fehlgeschlagen oder ungültige Größe", "");
        }
        dlHttp.end();
      }`
    : `      WiFiClientSecure dlTlsClient;
      if (beginServerHttpClient(dlHttp, dlUrl, dlPlainClient, dlTlsClient)) {
        dlHttp.addHeader("Authorization", "Bearer " + devToken);
        int dlCode = dlHttp.GET();
        int contentLen = dlHttp.getSize();
        if (dlCode == 200 && contentLen > 0 && (size_t)contentLen <= MAX_OTA_BYTES) {
          if (Update.begin((size_t)contentLen)) {
            reportOtaStatus(jobId, "flashing", 65, "", "");
            WiFiClient* stream = dlHttp.getStreamPtr();
            mbedtls_sha256_context shaCtx;
            mbedtls_sha256_init(&shaCtx);
            mbedtls_sha256_starts(&shaCtx, 0);
            uint8_t buf[1024];
            size_t totalWritten = 0;
            unsigned long lastDataMs = millis();
            bool streamError = false;
            while (totalWritten < (size_t)contentLen) {
              int avail = stream->available();
              if (avail > 0) {
                size_t toRead = (size_t)avail > sizeof(buf) ? sizeof(buf) : (size_t)avail;
                size_t remaining = (size_t)contentLen - totalWritten;
                if (toRead > remaining) toRead = remaining;
                int rd = stream->readBytes(buf, toRead);
                if (rd > 0) {
                  mbedtls_sha256_update(&shaCtx, buf, (size_t)rd);
                  size_t wr = Update.write(buf, (size_t)rd);
                  if (wr != (size_t)rd) {
                    streamError = true;
                    break;
                  }
                  totalWritten += wr;
                  lastDataMs = millis();
                }
              } else if (!dlHttp.connected() || millis() - lastDataMs > 15000UL) {
                streamError = true;
                break;
              } else {
                delay(10);
              }
            }
            uint8_t digest[32];
            mbedtls_sha256_finish(&shaCtx, digest);
            mbedtls_sha256_free(&shaCtx);
            String actualSha = bytesToLowerHex(digest, sizeof(digest));
            if (!streamError && totalWritten == (size_t)contentLen && actualSha == expectedSha) {
              if (Update.end(true)) {
                reportOtaStatus(jobId, "done", 100, "", nextVersion.c_str());
                Serial.println("[OTA] SHA-256 verifiziert (" + actualSha + "), starte neu...");
                dlHttp.end();
                http.end();
                delay(200);
                ESP.restart();
                return;
              } else {
                Update.abort();
                reportOtaStatus(jobId, "error", 0, "OTA Abschluss fehlgeschlagen", "");
              }
            } else {
              Update.abort();
              if (actualSha != expectedSha) {
                reportOtaStatus(jobId, "error", 0, "SHA-256-Prüfsumme stimmt nicht überein", "");
              } else {
                reportOtaStatus(jobId, "error", 0, "OTA Download unvollständig", "");
              }
            }
          } else {
            reportOtaStatus(jobId, "error", 0, "Nicht genug Flash-Speicher für OTA", "");
          }
        } else {
          reportOtaStatus(jobId, "error", 0, "OTA Download fehlgeschlagen oder ungültige Größe", "");
        }
        dlHttp.end();
      }`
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
${
  mqttEnabled
    ? `    if (mqttHost.length() > 0) {\n      if (mqttUseTls) {\n        if (HAS_SERVER_ROOT_CA) {\n          ensureTlsClockSynced();\n${isEsp8266 ? "          static BearSSL::X509List mqttAnchors(SERVER_ROOT_CA_PEM);\n          mqttTlsClient.setTrustAnchors(&mqttAnchors);" : "#if defined(ESP32)\n          mqttTlsClient.setCACert(SERVER_ROOT_CA_PEM);\n#endif"}\n        } else {\n          Serial.println("[MQTT] Warnung: mqtts:// ohne eingebettetes Root-CA-Zertifikat wird abgelehnt.");\n        }\n      }\n      mqttClient.setServer(mqttHost.c_str(), mqttPort);\n    }`
    : ""
}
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
  if (cfg["path"].is<const char*>()) {
    String p = String((const char*)cfg["path"]);
    p.trim();
    wsPath = (p.length() == 0 || p == "/") ? "/ws/device" : p;
  }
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
      if (serialLine.length() < MAX_SERIAL_LINE_LEN) {
        serialLine += c;
      } else {
        serialLine = "";
      }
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
${
  mqttEnabled
    ? `  if (mqttHost.length() > 0 && WiFi.status() == WL_CONNECTED) {\n    if (!mqttClient.connected() && (!mqttUseTls || HAS_SERVER_ROOT_CA) && (unsigned long)(millis() - lastMqttRetryMs) >= 10000UL) {\n      lastMqttRetryMs = millis();\n      String macClean = WiFi.macAddress();\n      macClean.replace(":", "");\n      String mqttCid = String(DEVICE_CHIP) + "-" + macClean;\n      if (mqttClient.connect(mqttCid.c_str(), "${escapeCString(opts.mqttUser || "")}", "${escapeCString(opts.mqttPass || "")}", (mqttTopicBase + "/availability").c_str(), 1, true, "offline")) {\n        mqttClient.publish((mqttTopicBase + "/availability").c_str(), "online", true);\n      }\n    }\n    mqttClient.loop();\n  }`
    : ""
}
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
