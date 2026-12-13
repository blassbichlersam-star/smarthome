import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadBoards } from "../server/boards.js";
import { BundleType, clean, CONTROL, defaultState, toPins, validOptions } from "../server/bundles.js";
import { generateMicrocontrollerFirmware } from "../server/firmware.js";
import { OtaManager } from "../server/ota.js";
import { decodeSensorReading, listSensorDrivers } from "../server/sensors.js";
import { Store } from "../server/store.js";

const ALL_BUNDLE_TYPES: BundleType[] = [
  "switch",
  "dimmer",
  "rgb",
  "rgbw",
  "sensor",
  "button",
  "thermostat",
  "cover",
  "lock",
  "fan",
  "camera",
  "alarm",
  "energy_meter",
];

test("All 13 bundle types support clean/CONTROL, defaultState, validOptions, and toPins", () => {
  for (const type of ALL_BUNDLE_TYPES) {
    const def = defaultState(type);
    assert.ok(def && typeof def === "object");
    const opts = validOptions(type, { sensor_driver: "bme280", bus: "i2c", min_temp: 16, max_temp: 28 });
    assert.ok(opts && typeof opts === "object");

    const samplePayload: Record<string, unknown> =
      type === "thermostat"
        ? { target_temp: 22.5, mode: "heat", on: true }
        : type === "cover"
          ? { position: 60 }
          : type === "lock"
            ? { locked: false }
            : type === "fan"
              ? { on: true, speed: 75 }
              : type === "alarm"
                ? { armed: true, mode: "armed_away" }
                : type === "rgbw"
                  ? { on: true, color: "#112233", white: 40, brightness: 80 }
                  : type === "rgb"
                    ? { on: true, color: "#445566", brightness: 90 }
                    : type === "dimmer"
                      ? { on: true, brightness: 50 }
                      : { on: true };

    if (!CONTROL.has(type)) {
      assert.throws(() => clean(type, samplePayload, def));
      const pinValues = toPins(type, def, [12], opts);
      assert.ok(pinValues && typeof pinValues === "object");
      continue;
    }

    const cleaned = clean(type, samplePayload, def);
    assert.ok(cleaned && typeof cleaned === "object");
    const pins = type === "rgbw" ? [12, 13, 14, 15] : type === "rgb" ? [12, 13, 14] : [12];
    const pinValues = toPins(type, cleaned, pins, opts);
    assert.ok(pinValues && typeof pinValues === "object");
  }
});

test("All 11 sensor drivers register cleanly and decode telemetry metrics", () => {
  const drivers = listSensorDrivers();
  const expectedIds = [
    "bme280",
    "sht31",
    "bh1750",
    "scd40",
    "mh_z19",
    "dht22",
    "ds18b20",
    "ld2410",
    "reed_contact",
    "water_leak",
    "pzem_004t",
  ];
  for (const id of expectedIds) {
    assert.ok(drivers.some((d) => d.id === id), `Missing sensor driver ${id}`);
  }

  assert.equal(decodeSensorReading("bme280", { temperature: 22.456, humidity: 48.1, pressure: 1013.2 }).temperature, 22.46);
  assert.equal(decodeSensorReading("scd40", { co2: 640, temperature: 21.5, humidity: 44 }).co2, 640);
  assert.equal(decodeSensorReading("bh1750", { lux: 345.6 }).illuminance, 345.6);
  assert.equal(decodeSensorReading("water_leak", { leak: true }).water_leak, true);
  assert.equal(decodeSensorReading("pzem_004t", { power_w: 142.5, voltage_v: 230.2, current_a: 0.62, energy_kwh: 12.4 }).power_w, 142.5);
});

test("All 43 board profiles load cleanly and carry explicit verified metadata", () => {
  const boardsRecord = loadBoards(path.resolve(process.cwd(), "boards"));
  const boards = Object.values(boardsRecord);
  assert.equal(boards.length, 43);
  let verifiedCount = 0;
  let betaCount = 0;
  for (const b of boards) {
    assert.ok(b.id && b.name && b.chip);
    assert.ok(Array.isArray(b.pins) && b.pins.length > 0);
    assert.equal(typeof b.verified, "boolean");
    if (b.verified) verifiedCount++;
    else betaCount++;
  }
  assert.ok(verifiedCount >= 30);
  assert.ok(betaCount >= 1, "Unverified/Beta boards must remain marked honestly as verified: false");
});

test("Firmware generator includes MQTT, sensor drivers, Deep-Sleep, and OTA support; OtaManager verifies SHA-256", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-ota-"));
  try {
    const store = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
      SMARTHOME_SECRET_KEY: "OtaTestSecret!2026",
    });
    const grp = store.createGroup("Technik");
    const dev = store.createDevice({
      name: "ESP32-Sensorik",
      kind: "microcontroller",
      device_type: "mcu",
      manufacturer: "Espressif",
      model: "DevKit",
      connection_type: "mqtt",
      status: "unknown",
      online: false,
      address: "192.168.1.55",
      address_type: "ip",
      capabilities: ["gpio", "i2c"],
      supported_protocols: ["wifi", "mqtt", "i2c"],
      connection: { mqtt_topic: "smarthome/sensor1" },
      board_id: "esp32-devkit-30",
      variant: "default",
      pins: [],
      chip: "ESP32",
      group_id: grp.id,
      secondary_group_id: null,
    });
    store.createBundle({
      device_id: dev.id,
      group_id: grp.id,
      name: "Klima BME280",
      type: "sensor",
      pins: [21],
      options: { sensor_driver: "bme280", bus: "i2c" },
    });

    const fw = generateMicrocontrollerFirmware({
      device: dev,
      token: "1.tok",
      serverWsUrl: "wss://smarthome.local:3443/ws/device",
      wifiSsid: "MeinWLAN",
      wifiPass: "MeinPasswort",
      boardName: "ESP32 DevKit",
      chip: "ESP32",
      mqttBroker: "192.168.1.10",
      sensorDrivers: ["bme280", "scd40"],
      deepSleepSec: 300,
      batteryAdcPin: 34,
    });
    assert.ok(fw.code.includes("PubSubClient"));
    assert.ok(fw.code.includes("Adafruit_BME280"));
    assert.ok(fw.code.includes("ESP.deepSleep"));
    assert.ok(fw.code.includes("/api/ota/check"));

    const ota = new OtaManager(store);
    const binPayload = Buffer.from("ESP32_FIRMWARE_BINARY_IMAGE_V1.2.0", "utf8");
    const expectedSha = crypto.createHash("sha256").update(binPayload).digest("hex");
    const rel = ota.registerRelease({
      version: "1.2.0",
      chip: "ESP32",
      board_id: "esp32-devkit-30",
      filename: "esp32-v1.2.0.bin",
      binaryBase64: binPayload.toString("base64"),
      release_notes: "Deep-Sleep Fix",
    });
    assert.equal(rel.sha256, expectedSha);
    assert.equal(rel.size_bytes, binPayload.length);
    const found = ota.findLatestReleaseForDevice("ESP32", "esp32-devkit-30");
    assert.equal(found?.id, rel.id);
    const filePath = ota.resolveReleaseFile(rel.filename);
    assert.ok(filePath && fs.existsSync(filePath));
    store.db.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
