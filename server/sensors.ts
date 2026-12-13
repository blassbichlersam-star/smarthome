export type HardwareBusType = "gpio" | "i2c" | "spi" | "adc" | "uart";

export interface SensorMetricSpec {
  key: string;
  label: string;
  unit: string;
  precision?: number;
  alert_high?: number;
  alert_low?: number;
  is_boolean?: boolean;
}

export interface SensorDriver {
  id: string;
  name: string;
  category: "climate" | "air_quality" | "light" | "presence" | "safety" | "energy" | "generic";
  primary_bus: HardwareBusType;
  supported_buses: HardwareBusType[];
  default_i2c_addr?: string;
  baud_rate?: number;
  metrics: SensorMetricSpec[];
  arduino_libs: string[];
  cpp_include: string;
  cpp_read_snippet: string;
  decode(raw: unknown): Record<string, number | boolean>;
}

const REGISTRY = new Map<string, SensorDriver>();

export function registerSensorDriver(driver: SensorDriver): void {
  REGISTRY.set(driver.id, driver);
}

export function getSensorDriver(id: string): SensorDriver | undefined {
  return REGISTRY.get(id);
}

export function listSensorDrivers(): SensorDriver[] {
  return Array.from(REGISTRY.values());
}

export function decodeSensorReading(driverId: string, raw: unknown): Record<string, number | boolean> {
  const drv = REGISTRY.get(driverId);
  if (!drv) {
    if (typeof raw === "number" && Number.isFinite(raw)) return { value: raw };
    if (raw && typeof raw === "object") {
      const out: Record<string, number | boolean> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof v === "number" || typeof v === "boolean") out[k] = v;
      }
      return out;
    }
    return {};
  }
  return drv.decode(raw);
}

function numericField(obj: Record<string, unknown>, keys: string[], fallback?: number): number | undefined {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) {
      const n = Number(obj[k]);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

const BUILTIN_DRIVERS: SensorDriver[] = [
  {
    id: "bme280",
    name: "Bosch BME280",
    category: "climate",
    primary_bus: "i2c",
    supported_buses: ["i2c", "spi"],
    default_i2c_addr: "0x76",
    metrics: [
      { key: "temperature", label: "Temperatur", unit: "°C", precision: 1, alert_high: 45, alert_low: 0 },
      { key: "humidity", label: "Luftfeuchtigkeit", unit: "%", precision: 1, alert_high: 85 },
      { key: "pressure", label: "Luftdruck", unit: "hPa", precision: 1 },
    ],
    arduino_libs: ["adafruit/Adafruit BME280 Library@^2.2.4"],
    cpp_include: "#include <Adafruit_BME280.h>",
    cpp_read_snippet: "float t = bme.readTemperature(); float h = bme.readHumidity(); float p = bme.readPressure() / 100.0F;",
    decode(raw) {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      const t = numericField(o, ["temperature", "temp", "t", "value"]);
      const h = numericField(o, ["humidity", "hum", "h"]);
      const p = numericField(o, ["pressure", "press", "p"]);
      if (t !== undefined) out.temperature = Number(t.toFixed(2));
      if (h !== undefined) out.humidity = Number(Math.max(0, Math.min(100, h)).toFixed(2));
      if (p !== undefined) out.pressure = Number(p.toFixed(2));
      return out;
    },
  },
  {
    id: "sht31",
    name: "Sensirion SHT31",
    category: "climate",
    primary_bus: "i2c",
    supported_buses: ["i2c"],
    default_i2c_addr: "0x44",
    metrics: [
      { key: "temperature", label: "Temperatur", unit: "°C", precision: 2 },
      { key: "humidity", label: "Luftfeuchtigkeit", unit: "%", precision: 1, alert_high: 85 },
    ],
    arduino_libs: ["adafruit/Adafruit SHT31 Library@^2.2.2"],
    cpp_include: "#include <Adafruit_SHT31.h>",
    cpp_read_snippet: "float t = sht31.readTemperature(); float h = sht31.readHumidity();",
    decode(raw) {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      const t = numericField(o, ["temperature", "temp", "t", "value"]);
      const h = numericField(o, ["humidity", "hum", "h"]);
      if (t !== undefined) out.temperature = Number(t.toFixed(2));
      if (h !== undefined) out.humidity = Number(Math.max(0, Math.min(100, h)).toFixed(2));
      return out;
    },
  },
  {
    id: "bh1750",
    name: "ROHM BH1750 Lichtsensor",
    category: "light",
    primary_bus: "i2c",
    supported_buses: ["i2c"],
    default_i2c_addr: "0x23",
    metrics: [{ key: "illuminance", label: "Helligkeit", unit: "lx", precision: 0 }],
    arduino_libs: ["claws/BH1750@^1.3.0"],
    cpp_include: "#include <BH1750.h>",
    cpp_read_snippet: "float lux = lightMeter.readLightLevel();",
    decode(raw): Record<string, number | boolean> {
      if (typeof raw === "number" && Number.isFinite(raw)) return { illuminance: Math.max(0, Math.round(raw)) };
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const lux = numericField(o, ["illuminance", "lux", "value"]);
      const out: Record<string, number | boolean> = {};
      if (lux !== undefined) out.illuminance = Math.max(0, Number(lux.toFixed(1)));
      return out;
    },
  },
  {
    id: "scd40",
    name: "Sensirion SCD40 CO₂",
    category: "air_quality",
    primary_bus: "i2c",
    supported_buses: ["i2c"],
    default_i2c_addr: "0x62",
    metrics: [
      { key: "co2", label: "CO₂", unit: "ppm", precision: 0, alert_high: 1500 },
      { key: "temperature", label: "Temperatur", unit: "°C", precision: 1 },
      { key: "humidity", label: "Luftfeuchtigkeit", unit: "%", precision: 1 },
    ],
    arduino_libs: ["sensirion/Sensirion I2C SCD4x@^0.4.0"],
    cpp_include: "#include <SensirionI2CScd4x.h>",
    cpp_read_snippet: "scd4x.readMeasurement(co2, temperature, humidity);",
    decode(raw) {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      const co2 = numericField(o, ["co2", "ppm", "value"]);
      const t = numericField(o, ["temperature", "temp"]);
      const h = numericField(o, ["humidity", "hum"]);
      if (co2 !== undefined) out.co2 = Math.max(0, Math.round(co2));
      if (t !== undefined) out.temperature = Number(t.toFixed(1));
      if (h !== undefined) out.humidity = Number(h.toFixed(1));
      return out;
    },
  },
  {
    id: "mh_z19",
    name: "Winsen MH-Z19 CO₂ (UART)",
    category: "air_quality",
    primary_bus: "uart",
    supported_buses: ["uart"],
    baud_rate: 9600,
    metrics: [{ key: "co2", label: "CO₂", unit: "ppm", precision: 0, alert_high: 1500 }],
    arduino_libs: ["wifwaf/MH-Z19@^1.5.4"],
    cpp_include: "#include <MHZ19.h>",
    cpp_read_snippet: "int co2 = myMHZ19.getCO2();",
    decode(raw): Record<string, number | boolean> {
      if (typeof raw === "number" && Number.isFinite(raw)) return { co2: Math.max(0, Math.round(raw)) };
      if (Array.isArray(raw) && raw.length >= 9 && raw[0] === 0xff && raw[1] === 0x86) {
        return { co2: (Number(raw[2]) << 8) | Number(raw[3]) };
      }
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const co2 = numericField(o, ["co2", "ppm", "value"]);
      const out: Record<string, number | boolean> = {};
      if (co2 !== undefined) out.co2 = Math.max(0, Math.round(co2));
      return out;
    },
  },
  {
    id: "dht22",
    name: "DHT22 / AM2302",
    category: "climate",
    primary_bus: "gpio",
    supported_buses: ["gpio"],
    metrics: [
      { key: "temperature", label: "Temperatur", unit: "°C", precision: 1 },
      { key: "humidity", label: "Luftfeuchtigkeit", unit: "%", precision: 1, alert_high: 85 },
    ],
    arduino_libs: ["adafruit/DHT sensor library@^1.4.6"],
    cpp_include: "#include <DHT.h>",
    cpp_read_snippet: "float t = dht.readTemperature(); float h = dht.readHumidity();",
    decode(raw) {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      const t = numericField(o, ["temperature", "temp", "t", "value"]);
      const h = numericField(o, ["humidity", "hum", "h"]);
      if (t !== undefined) out.temperature = Number(t.toFixed(1));
      if (h !== undefined) out.humidity = Number(h.toFixed(1));
      return out;
    },
  },
  {
    id: "ds18b20",
    name: "Maxim DS18B20 (1-Wire)",
    category: "climate",
    primary_bus: "gpio",
    supported_buses: ["gpio"],
    metrics: [{ key: "temperature", label: "Temperatur", unit: "°C", precision: 2 }],
    arduino_libs: ["milesburton/DallasTemperature@^3.11.0", "paulstoffregen/OneWire@^2.3.8"],
    cpp_include: "#include <OneWire.h>\n#include <DallasTemperature.h>",
    cpp_read_snippet: "sensors.requestTemperatures(); float t = sensors.getTempCByIndex(0);",
    decode(raw): Record<string, number | boolean> {
      if (typeof raw === "number" && Number.isFinite(raw)) return { temperature: Number(raw.toFixed(2)) };
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const t = numericField(o, ["temperature", "temp", "t", "value"]);
      const out: Record<string, number | boolean> = {};
      if (t !== undefined) out.temperature = Number(t.toFixed(2));
      return out;
    },
  },
  {
    id: "ld2410",
    name: "HLK-LD2410 24GHz Präsenzradar",
    category: "presence",
    primary_bus: "uart",
    supported_buses: ["uart", "gpio"],
    baud_rate: 256000,
    metrics: [
      { key: "presence", label: "Präsenz", unit: "", is_boolean: true },
      { key: "distance_cm", label: "Distanz", unit: "cm", precision: 0 },
    ],
    arduino_libs: ["ncmreynolds/ld2410@^0.1.4"],
    cpp_include: "#include <ld2410.h>",
    cpp_read_snippet: "bool p = radar.presenceDetected(); int d = radar.stationaryTargetDistance();",
    decode(raw) {
      if (typeof raw === "boolean") return { presence: raw };
      if (typeof raw === "number") return { presence: raw > 0 };
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      if (o.presence !== undefined) out.presence = Boolean(o.presence);
      else if (o.value !== undefined) out.presence = Boolean(o.value);
      const dist = numericField(o, ["distance_cm", "distance"]);
      if (dist !== undefined) out.distance_cm = Math.max(0, Math.round(dist));
      return out;
    },
  },
  {
    id: "reed_contact",
    name: "Reed-Kontakt (Tür/Fenster)",
    category: "safety",
    primary_bus: "gpio",
    supported_buses: ["gpio"],
    metrics: [{ key: "open", label: "Geöffnet", unit: "", is_boolean: true }],
    arduino_libs: [],
    cpp_include: "// Digital INPUT_PULLUP GPIO",
    cpp_read_snippet: "bool isOpen = digitalRead(pin) == HIGH;",
    decode(raw) {
      if (typeof raw === "boolean") return { open: raw };
      if (typeof raw === "number") return { open: raw > 0 };
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      return { open: Boolean(o.open ?? o.contact ?? o.value) };
    },
  },
  {
    id: "water_leak",
    name: "Wasserleck-Sensor",
    category: "safety",
    primary_bus: "gpio",
    supported_buses: ["gpio", "adc"],
    metrics: [
      { key: "water_leak", label: "Wasserleck", unit: "", is_boolean: true },
      { key: "wetness", label: "Feuchtewert", unit: "%", precision: 0, alert_high: 30 },
    ],
    arduino_libs: [],
    cpp_include: "// Digital/ADC Wasserleck-Eingang",
    cpp_read_snippet: "int raw = analogRead(pin); bool leak = raw > 500;",
    decode(raw) {
      if (typeof raw === "boolean") return { water_leak: raw };
      if (typeof raw === "number") return { water_leak: raw > 0, wetness: raw > 1 ? Math.min(100, Math.round((raw / 4095) * 100)) : raw * 100 };
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {
        water_leak: Boolean(o.water_leak ?? o.leak ?? o.alarm ?? o.value),
      };
      const wet = numericField(o, ["wetness", "adc"]);
      if (wet !== undefined) out.wetness = Math.max(0, Math.min(100, Math.round(wet)));
      return out;
    },
  },
  {
    id: "pzem_004t",
    name: "Peacefair PZEM-004T v3 Stromzähler",
    category: "energy",
    primary_bus: "uart",
    supported_buses: ["uart"],
    baud_rate: 9600,
    metrics: [
      { key: "voltage_v", label: "Spannung", unit: "V", precision: 1 },
      { key: "current_a", label: "Strom", unit: "A", precision: 2 },
      { key: "power_w", label: "Leistung", unit: "W", precision: 1, alert_high: 3500 },
      { key: "energy_kwh", label: "Energie", unit: "kWh", precision: 3 },
      { key: "frequency_hz", label: "Frequenz", unit: "Hz", precision: 1 },
      { key: "pf", label: "Leistungsfaktor", unit: "", precision: 2 },
    ],
    arduino_libs: ["mandulaj/PZEM-004T-v30@^1.1.2"],
    cpp_include: "#include <PZEM004Tv30.h>",
    cpp_read_snippet: "float v = pzem.voltage(); float c = pzem.current(); float p = pzem.power(); float e = pzem.energy();",
    decode(raw) {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const out: Record<string, number | boolean> = {};
      const v = numericField(o, ["voltage_v", "voltage", "v"]);
      const c = numericField(o, ["current_a", "current", "a"]);
      const p = numericField(o, ["power_w", "power", "w", "value"]);
      const e = numericField(o, ["energy_kwh", "energy", "kwh"]);
      const f = numericField(o, ["frequency_hz", "frequency", "hz"]);
      const pf = numericField(o, ["pf", "power_factor"]);
      if (v !== undefined) out.voltage_v = Number(v.toFixed(1));
      if (c !== undefined) out.current_a = Number(c.toFixed(3));
      if (p !== undefined) out.power_w = Number(p.toFixed(1));
      if (e !== undefined) out.energy_kwh = Number(e.toFixed(3));
      if (f !== undefined) out.frequency_hz = Number(f.toFixed(1));
      if (pf !== undefined) out.pf = Number(pf.toFixed(2));
      return out;
    },
  },
];

for (const drv of BUILTIN_DRIVERS) {
  registerSensorDriver(drv);
}
