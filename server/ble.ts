import { BleDataFormat, BleServiceConfig, DeviceType } from "./devices.js";
import { BundleType } from "./bundles.js";

export interface BleAdvert {
  address: string;
  name: string | null;
  rssi: number;
  service_uuids?: string[];
  manufacturer_data?: Record<number, number[]>;
  services?: BleServiceConfig[];
}

export interface BlePlugin {
  id: string;
  label: string;
  manufacturer: string;
  device_type: DeviceType;
  bundle: BundleType;
  default_services: BleServiceConfig[];
  match(adv: BleAdvert): boolean;
  capabilities(): string[];
  encode(state: { on?: boolean; brightness?: number; color?: string; white?: number }, format?: BleDataFormat): {
    packetsHex: string[];
    note?: string;
  };
  decode?(rawHex: string, format?: BleDataFormat): Record<string, unknown>;
}

export const STANDARD_GATT_PROFILES: Record<string, { label: string; device_type: DeviceType; services: BleServiceConfig[] }> = {
  environmental_sensing: {
    label: "Environmental Sensing (0x181A)",
    device_type: "ble_temp_humidity",
    services: [
      {
        uuid: "0000181a-0000-1000-8000-00805f9b34fb",
        label: "Environmental Sensing",
        characteristics: [
          {
            uuid: "00002a6e-0000-1000-8000-00805f9b34fb",
            label: "Temperatur",
            properties: ["read", "notify"],
            data_format: "int16le",
          },
          {
            uuid: "00002a6f-0000-1000-8000-00805f9b34fb",
            label: "Luftfeuchtigkeit",
            properties: ["read", "notify"],
            data_format: "uint16le",
          },
        ],
      },
    ],
  },
  health_thermometer: {
    label: "Thermometer (0x1809)",
    device_type: "ble_thermometer",
    services: [
      {
        uuid: "00001809-0000-1000-8000-00805f9b34fb",
        label: "Health Thermometer",
        characteristics: [
          {
            uuid: "00002a1c-0000-1000-8000-00805f9b34fb",
            label: "Temperaturmessung",
            properties: ["indicate", "read"],
            data_format: "float32le",
          },
        ],
      },
    ],
  },
  automation_io: {
    label: "Automation IO (0x1815)",
    device_type: "ble_switch",
    services: [
      {
        uuid: "00001815-0000-1000-8000-00805f9b34fb",
        label: "Automation IO",
        characteristics: [
          {
            uuid: "00002a56-0000-1000-8000-00805f9b34fb",
            label: "Digital IO",
            properties: ["read", "write", "notify"],
            data_format: "uint8",
          },
        ],
      },
    ],
  },
  led_strip_rgb: {
    label: "RGB LED-Streifen (0xFFF0 / GATT Light)",
    device_type: "ble_light",
    services: [
      {
        uuid: "0000fff0-0000-1000-8000-00805f9b34fb",
        label: "LED Light Control",
        characteristics: [
          {
            uuid: "0000fff3-0000-1000-8000-00805f9b34fb",
            label: "RGB-Befehl",
            properties: ["read", "write", "writeWithoutResponse", "notify"],
            data_format: "hex",
          },
        ],
      },
    ],
  },
  led_dimmer: {
    label: "BLE Dimmer (0x1815 Analog Out)",
    device_type: "ble_dimmer",
    services: [
      {
        uuid: "00001815-0000-1000-8000-00805f9b34fb",
        label: "Automation IO Dimmer",
        characteristics: [
          {
            uuid: "00002a58-0000-1000-8000-00805f9b34fb",
            label: "Analog / Helligkeit (0–100)",
            properties: ["read", "write", "notify"],
            data_format: "uint8",
          },
        ],
      },
    ],
  },
  beacon: {
    label: "BLE Beacon (Eddystone / iBeacon)",
    device_type: "ble_beacon",
    services: [
      {
        uuid: "0000feaa-0000-1000-8000-00805f9b34fb",
        label: "Beacon Broadcast",
        characteristics: [
          {
            uuid: "a3c87501-8ed3-4bdf-8a39-a01bebede295",
            label: "Beacon-Payload",
            properties: ["read", "notify"],
            data_format: "hex",
          },
        ],
      },
    ],
  },
};

export function encodeBleValue(value: unknown, format: BleDataFormat): string {
  if (format === "hex") {
    const clean = String(value ?? "").replace(/[^0-9a-fA-F]/g, "");
    const padded = clean.length % 2 === 1 ? "0" + clean : clean;
    const pairs = padded.match(/.{1,2}/g) || ["00"];
    return pairs.map((p) => p.toLowerCase()).join(" ");
  }
  if (format === "utf8") {
    return toHexBytes(Array.from(Buffer.from(String(value ?? ""), "utf8")));
  }
  if (format === "json") {
    const txt = typeof value === "string" ? value : JSON.stringify(value ?? {});
    return toHexBytes(Array.from(Buffer.from(txt, "utf8")));
  }
  if (format === "uint8") {
    const n = typeof value === "boolean" ? (value ? 1 : 0) : Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
    return toHexBytes([n]);
  }
  if (format === "int16le") {
    const buf = Buffer.alloc(2);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(Number(value) || 0))), 0);
    return toHexBytes(Array.from(buf));
  }
  if (format === "uint16le") {
    const buf = Buffer.alloc(2);
    buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(Number(value) || 0))), 0);
    return toHexBytes(Array.from(buf));
  }
  if (format === "float32le") {
    const buf = Buffer.alloc(4);
    buf.writeFloatLE(Number(value) || 0, 0);
    return toHexBytes(Array.from(buf));
  }
  return "00";
}

export function decodeBleValue(rawHex: string, format: BleDataFormat): string | number | boolean | null {
  const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "");
  if (!clean) return null;
  const buf = Buffer.from(clean.length % 2 === 1 ? "0" + clean : clean, "hex");
  switch (format) {
    case "hex":
      return toHexBytes(Array.from(buf));
    case "utf8":
      return buf.toString("utf8");
    case "json":
      return buf.toString("utf8");
    case "uint8":
      return buf.length >= 1 ? buf.readUInt8(0) : null;
    case "int16le":
      return buf.length >= 2 ? buf.readInt16LE(0) : null;
    case "uint16le":
      return buf.length >= 2 ? buf.readUInt16LE(0) : null;
    case "float32le":
      return buf.length >= 4 ? Number(buf.readFloatLE(0).toFixed(3)) : null;
  }
}

function parseHexColor(hex?: string): [number, number, number] {
  const clean = (hex || "#ffffff").replace("#", "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [255, 255, 255];
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"))
      .join("")
  );
}

function parseHexBytes(rawHex: string): number[] {
  const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "");
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push(Number.parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

function toHexBytes(bytes: number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).padStart(2, "0")).join(" ");
}

function normalizeRgbFromScaled(r: number, g: number, b: number): { on: boolean; brightness: number; color: string } {
  const maxC = Math.max(r, g, b);
  if (maxC <= 0) return { on: false, brightness: 0, color: "#000000" };
  const br = Math.max(1, Math.min(100, Math.round((maxC / 255) * 100)));
  const factor = 255 / maxC;
  return {
    on: true,
    brightness: br,
    color: rgbToHex(r * factor, g * factor, b * factor),
  };
}

export const GoveeH617APlugin: BlePlugin = {
  id: "govee_h617a",
  label: "Govee H617A / RGB LED-Streifen",
  manufacturer: "Govee",
  device_type: "ble_light",
  bundle: "rgb",
  default_services: [
    {
      uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
      label: "Govee Light Control",
      characteristics: [
        {
          uuid: "00010203-0405-0607-0809-0a0b0c0d2b11",
          label: "Befehl (Write)",
          properties: ["write", "writeWithoutResponse", "read"],
          data_format: "hex",
        },
        {
          uuid: "00010203-0405-0607-0809-0a0b0c0d2b10",
          label: "Status (Notify)",
          properties: ["read", "notify"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    if (upper.includes("H618") || upper.includes("H619") || upper.includes("RGBW")) return false;
    return upper.includes("H617A") || upper.includes("H617") || upper.includes("GOVEE_H61") || upper.includes("IHOMENT");
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const br = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const scale = br / 100;
    const pktColor = new Array<number>(20).fill(0);
    pktColor[0] = 0x33;
    pktColor[1] = 0x05;
    pktColor[2] = 0x02;
    pktColor[3] = Math.round(r * scale);
    pktColor[4] = Math.round(g * scale);
    pktColor[5] = Math.round(b * scale);
    let xor = 0;
    for (let i = 0; i < 19; i++) xor ^= pktColor[i];
    pktColor[19] = xor;
    return {
      packetsHex: [toHexBytes(pktColor)],
      note: "Govee H617A BLE-Paket",
    };
  },
  decode(rawHex) {
    const b = parseHexBytes(rawHex);
    if (b[0] === 0x33 && b[1] === 0x01) {
      return { on: b[2] === 0x01 };
    }
    if (b[0] === 0x33 && b[1] === 0x05 && b.length >= 6) {
      return normalizeRgbFromScaled(b[3], b[4], b[5]);
    }
    return {};
  },
};

export const GoveeRGBWPlugin: BlePlugin = {
  id: "govee_rgbw",
  label: "Govee RGBW / Warmweiß LED-Streifen",
  manufacturer: "Govee",
  device_type: "ble_rgbw_light",
  bundle: "rgbw",
  default_services: [
    {
      uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
      label: "Govee RGBW Light Control",
      characteristics: [
        {
          uuid: "00010203-0405-0607-0809-0a0b0c0d2b11",
          label: "RGBW-Befehl (Write)",
          properties: ["write", "writeWithoutResponse", "read"],
          data_format: "hex",
        },
        {
          uuid: "00010203-0405-0607-0809-0a0b0c0d2b10",
          label: "Status (Notify)",
          properties: ["read", "notify"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("H618") || upper.includes("H619") || (upper.includes("RGBW") && upper.includes("GOVEE"));
  },
  capabilities(): string[] {
    return ["switch", "rgbw", "rgb", "white", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const br = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const wPct = Math.max(0, Math.min(100, Math.round(state.white ?? 0)));
    const scale = br / 100;
    const pkt = new Array<number>(20).fill(0);
    pkt[0] = 0x33;
    pkt[1] = 0x05;
    pkt[2] = 0x15;
    pkt[3] = state.on ? 0x01 : 0x00;
    pkt[4] = Math.round(r * scale);
    pkt[5] = Math.round(g * scale);
    pkt[6] = Math.round(b * scale);
    pkt[7] = Math.round((wPct / 100) * 255 * scale);
    pkt[8] = br;
    let xor = 0;
    for (let i = 0; i < 19; i++) xor ^= pkt[i];
    pkt[19] = xor;
    return {
      packetsHex: [toHexBytes(pkt)],
      note: "Govee RGBW BLE-Paket",
    };
  },
  decode(rawHex) {
    const b = parseHexBytes(rawHex);
    if (b[0] === 0x33 && b[1] === 0x05 && b[2] === 0x15 && b.length >= 9) {
      const on = b[3] === 0x01;
      const br = b[8] || 0;
      const scale = br > 0 ? br / 100 : 1;
      const color = on && br > 0 ? rgbToHex(b[4] / scale, b[5] / scale, b[6] / scale) : "#ffffff";
      const white = br > 0 ? Math.round((b[7] / (255 * scale)) * 100) : 0;
      return { on, brightness: br, color, white: Math.max(0, Math.min(100, white)) };
    }
    return {};
  },
};

export const DuoCoStripPlugin: BlePlugin = {
  id: "duoco_strip",
  label: "duoCo / ELK-BLEDOM LED-Streifen",
  manufacturer: "duoCo / ELK",
  device_type: "ble_light",
  bundle: "rgb",
  default_services: [
    {
      uuid: "0000fff0-0000-1000-8000-00805f9b34fb",
      label: "ELK-BLEDOM Light Service",
      characteristics: [
        {
          uuid: "0000fff3-0000-1000-8000-00805f9b34fb",
          label: "RGB-Steuerung",
          properties: ["write", "writeWithoutResponse", "read"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("DUOCO") || upper.includes("ELK-BLEDOM") || upper.includes("MELK-");
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const br = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const scale = br / 100;
    const pkt = [0x7e, 0x00, 0x05, 0x03, Math.round(r * scale), Math.round(g * scale), Math.round(b * scale), 0x00, 0xef];
    return {
      packetsHex: [toHexBytes(pkt)],
      note: "duoCo-Befehl (Aus = Helligkeit 0)",
    };
  },
  decode(rawHex) {
    const b = parseHexBytes(rawHex);
    if (b[0] === 0x7e && b[2] === 0x04 && b.length >= 9) {
      return { on: b[3] === 0xf0 };
    }
    if (b[0] === 0x7e && b[2] === 0x05 && b[3] === 0x03 && b.length >= 8) {
      return normalizeRgbFromScaled(b[4], b[5], b[6]);
    }
    return {};
  },
};

export const MagicHomeZenggePlugin: BlePlugin = {
  id: "magichome_zengge",
  label: "Magic Home / Zengge / LEDBLE Strip",
  manufacturer: "Zengge / Magic Home",
  device_type: "ble_rgbw_light",
  bundle: "rgbw",
  default_services: [
    {
      uuid: "0000ffe5-0000-1000-8000-00805f9b34fb",
      label: "Zengge LED Service (0xFFE5)",
      characteristics: [
        {
          uuid: "0000ffe9-0000-1000-8000-00805f9b34fb",
          label: "RGBW-Befehl (0xFFE9)",
          properties: ["writeWithoutResponse", "write", "read"],
          data_format: "hex",
        },
        {
          uuid: "0000ffe4-0000-1000-8000-00805f9b34fb",
          label: "Status-Notify (0xFFE4)",
          properties: ["read", "notify"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasSvc = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("ffe5"));
    return upper.includes("LEDBLE") || upper.includes("ZENGGE") || upper.includes("MAGICHOME") || hasSvc;
  },
  capabilities(): string[] {
    return ["switch", "rgbw", "rgb", "white", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const br = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const scale = br / 100;
    const w = state.on ? Math.round(((state.white ?? 0) / 100) * 255 * scale) : 0;
    // 0x31 R G B W (0x00=color) 0x0F [status flag byte 8]
    const pkt = [
      0x31,
      Math.round(r * scale),
      Math.round(g * scale),
      Math.round(b * scale),
      w,
      state.on ? 0xf0 : 0x00,
      0x0f,
    ];
    return {
      packetsHex: [toHexBytes(pkt)],
      note: "Magic Home / Zengge BLE RGBW-Befehl",
    };
  },
  decode(rawHex) {
    const b = parseHexBytes(rawHex);
    if (b[0] === 0x71 && b.length >= 3) {
      return { on: b[1] === 0x23 };
    }
    if (b[0] === 0x31 && b.length >= 7) {
      const on = b[5] !== 0x00 && (b[1] > 0 || b[2] > 0 || b[3] > 0 || b[4] > 0);
      const maxVal = Math.max(b[1], b[2], b[3], b[4]);
      const br = on ? Math.max(1, Math.min(100, Math.round((maxVal / 255) * 100))) : 0;
      const rgb = Math.max(b[1], b[2], b[3]) > 0 ? normalizeRgbFromScaled(b[1], b[2], b[3]).color : "#ffffff";
      const white = br > 0 ? Math.min(100, Math.round((b[4] / (255 * (br / 100))) * 100)) : 0;
      return { on, brightness: br, color: rgb, white };
    }
    return {};
  },
};

export const TuyaBleStripPlugin: BlePlugin = {
  id: "tuya_ble_strip",
  label: "Tuya / SmartLife BLE LED-Streifen",
  manufacturer: "Tuya / SmartLife",
  device_type: "ble_light",
  bundle: "rgb",
  default_services: [
    {
      uuid: "00001910-0000-1000-8000-00805f9b34fb",
      label: "Tuya BLE Light Service",
      characteristics: [
        {
          uuid: "00002b11-0000-1000-8000-00805f9b34fb",
          label: "JSON DP-Steuerung",
          properties: ["read", "write", "writeWithoutResponse", "notify"],
          data_format: "json",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasSvc = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("fd50") || u.toLowerCase().includes("1910"));
    return upper.includes("TUYA") || upper.includes("SMARTLIFE") || hasSvc;
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const payload = {
      on: Boolean(state.on),
      brightness: Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))),
      color: (state.color || "#ffffff").toLowerCase(),
    };
    return {
      packetsHex: [encodeBleValue(payload, "json")],
      note: "Tuya BLE DP-JSON",
    };
  },
  decode(rawHex) {
    try {
      const txt = decodeBleValue(rawHex, "json");
      if (typeof txt === "string") {
        const parsed = JSON.parse(txt) as Record<string, unknown>;
        return {
          on: Boolean(parsed.on),
          brightness: typeof parsed.brightness === "number" ? parsed.brightness : 100,
          color: typeof parsed.color === "string" ? parsed.color : "#ffffff",
        };
      }
    } catch {
      // ignore
    }
    return {};
  },
};

export const YeelightBlePlugin: BlePlugin = {
  id: "yeelight_ble",
  label: "Yeelight / Mijia BLE LED & Strip",
  manufacturer: "Yeelight",
  device_type: "ble_light",
  bundle: "rgb",
  default_services: [
    {
      uuid: "8e2f0cbd-1a66-4b53-ace6-b494e25f87bd",
      label: "Yeelight BLE Control",
      characteristics: [
        {
          uuid: "aa7d3f34-2d4f-41e0-807f-52fbf8cf7443",
          label: "Yeelight Command",
          properties: ["read", "write", "notify"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasSvc = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("8e2f0cbd") || u.toLowerCase().includes("fe87"));
    return upper.includes("YEELIGHT") || upper.includes("YLTD") || upper.includes("YLDL") || hasSvc;
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const on = state.on ? 1 : 0;
    const br = state.on ? Math.max(1, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const pkt = [0x43, 0x41, on, br, r, g, b, 0x00];
    return { packetsHex: [toHexBytes(pkt)], note: "Yeelight BLE RGB-Paket" };
  },
  decode(rawHex) {
    const b = parseHexBytes(rawHex);
    if (b[0] === 0x43 && b[1] === 0x41 && b.length >= 7) {
      return { on: b[2] === 1, brightness: b[3], color: rgbToHex(b[4], b[5], b[6]) };
    }
    return {};
  },
};

export const BleDimmerPlugin: BlePlugin = {
  id: "ble_dimmer",
  label: "BLE Dimmer / Monochrom-LED-Streifen",
  manufacturer: "Generisch (PWM BLE)",
  device_type: "ble_dimmer",
  bundle: "dimmer",
  default_services: STANDARD_GATT_PROFILES.led_dimmer.services,
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("DIMMER") || upper.includes("CCT_LED") || upper.includes("MONO_STRIP");
  },
  capabilities(): string[] {
    return ["switch", "dimmer", "brightness", "gatt_read", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const level = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    return { packetsHex: [encodeBleValue(level, "uint8")] };
  },
  decode(rawHex) {
    const level = Number(decodeBleValue(rawHex, "uint8") ?? 0);
    return { on: level > 0, brightness: Math.max(0, Math.min(100, level)) };
  },
};

export const XiaomiAtcTempPlugin: BlePlugin = {
  id: "xiaomi_atc_env",
  label: "Temperatur- & Feuchtesensor (ATC/Env)",
  manufacturer: "Xiaomi / Standard Env",
  device_type: "ble_temp_humidity",
  bundle: "sensor",
  default_services: STANDARD_GATT_PROFILES.environmental_sensing.services,
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasEnv = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("181a") || u.toLowerCase().includes("1809"));
    return (
      upper.includes("LYWSD") ||
      upper.includes("ATC_") ||
      upper.includes("THERMO") ||
      upper.includes("RUUVI") ||
      upper.includes("INKBIRD") ||
      upper.includes("METER") ||
      hasEnv
    );
  },
  capabilities(): string[] {
    return ["temperature", "humidity", "gatt_read", "gatt_notify"];
  },
  encode() {
    return { packetsHex: [] };
  },
  decode(rawHex, format = "int16le") {
    const v = decodeBleValue(rawHex, format);
    if (typeof v === "number" && (format === "int16le" || format === "uint16le")) {
      return { value: Number((v / 100).toFixed(1)) };
    }
    return { value: v };
  },
};

export const SwitchBotRelayPlugin: BlePlugin = {
  id: "switchbot_relay",
  label: "BLE Schalter / Relais / Steckdose",
  manufacturer: "SwitchBot / Automation IO",
  device_type: "ble_relay",
  bundle: "switch",
  default_services: STANDARD_GATT_PROFILES.automation_io.services,
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasIo = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("1815") || u.toLowerCase().includes("cba20d00"));
    return upper.includes("SWITCHBOT") || upper.includes("RELAY") || upper.includes("PLUG") || hasIo;
  },
  capabilities(): string[] {
    return ["switch", "relay", "gatt_read", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    return { packetsHex: [state.on ? "01" : "00"] };
  },
  decode(rawHex) {
    const val = decodeBleValue(rawHex, "uint8");
    return { on: Boolean(val) };
  },
};

export const BleSmartLockPlugin: BlePlugin = {
  id: "ble_smart_lock",
  label: "BLE Smart Lock / Türschloss",
  manufacturer: "Nuki / SwitchBot Lock",
  device_type: "ble_lock",
  bundle: "switch",
  default_services: [
    {
      uuid: "00001815-0000-1000-8000-00805f9b34fb",
      label: "BLE Lock Control",
      characteristics: [
        {
          uuid: "00002a56-0000-1000-8000-00805f9b34fb",
          label: "Verriegelung (0=Zu, 1=Offen)",
          properties: ["read", "write", "notify"],
          data_format: "uint8",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("LOCK") || upper.includes("NUKI") || upper.includes("SCHLOSS");
  },
  capabilities(): string[] {
    return ["lock", "switch", "gatt_read", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    return { packetsHex: [state.on ? "01" : "00"] };
  },
  decode(rawHex) {
    const val = decodeBleValue(rawHex, "uint8");
    return { on: Boolean(val) };
  },
};

export const BleCurtainCoverPlugin: BlePlugin = {
  id: "ble_curtain_cover",
  label: "BLE Rollladen / Vorhang (0–100 %)",
  manufacturer: "SwitchBot Curtain / Cover",
  device_type: "ble_cover",
  bundle: "dimmer",
  default_services: [
    {
      uuid: "cba20d00-224d-11e6-9fb8-0002a5d5c51b",
      label: "Curtain Position Control",
      characteristics: [
        {
          uuid: "cba20002-224d-11e6-9fb8-0002a5d5c51b",
          label: "Position (%)",
          properties: ["read", "write", "notify"],
          data_format: "uint8",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("CURTAIN") || upper.includes("BLIND") || upper.includes("SHADE") || upper.includes("ROLLO");
  },
  capabilities(): string[] {
    return ["cover", "dimmer", "position", "gatt_read", "gatt_write", "gatt_notify"];
  },
  encode(state) {
    const pos = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    return { packetsHex: [encodeBleValue(pos, "uint8")] };
  },
  decode(rawHex) {
    const pos = Number(decodeBleValue(rawHex, "uint8") ?? 0);
    return { on: pos > 0, brightness: Math.max(0, Math.min(100, pos)) };
  },
};

export const ShellyBluSensorPlugin: BlePlugin = {
  id: "shelly_blu",
  label: "BLE Taster / Bewegung / Türkontakt",
  manufacturer: "Shelly BLU / BTHome",
  device_type: "ble_motion",
  bundle: "button",
  default_services: [
    {
      uuid: "0000fcd2-0000-1000-8000-00805f9b34fb",
      label: "BTHome / Contact & Motion",
      characteristics: [
        {
          uuid: "00002a56-0000-1000-8000-00805f9b34fb",
          label: "Auslöser / Zustand",
          properties: ["read", "notify", "indicate"],
          data_format: "uint8",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    const hasBth = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("fcd2"));
    return upper.includes("SBHT") || upper.includes("SBBT") || upper.includes("SBDW") || upper.includes("SBMO") || upper.includes("SHELLYBLU") || hasBth;
  },
  capabilities(): string[] {
    return ["button", "motion", "contact", "gatt_notify"];
  },
  encode() {
    return { packetsHex: [] };
  },
  decode(rawHex) {
    const val = decodeBleValue(rawHex, "uint8");
    return { pressed: Boolean(val) };
  },
};

export const GenericGattPlugin: BlePlugin = {
  id: "generic_gatt",
  label: "Generisches GATT-Profil",
  manufacturer: "Generisch (GATT)",
  device_type: "ble_generic",
  bundle: "switch",
  default_services: [
    {
      uuid: "0000ffe0-0000-1000-8000-00805f9b34fb",
      label: "Custom GATT Service",
      characteristics: [
        {
          uuid: "0000ffe1-0000-1000-8000-00805f9b34fb",
          label: "Read/Write/Notify",
          properties: ["read", "write", "notify"],
          data_format: "utf8",
        },
      ],
    },
  ],
  match(): boolean {
    return false;
  },
  capabilities(): string[] {
    return ["gatt_read", "gatt_write", "gatt_notify", "gatt_indicate"];
  },
  encode(state, format = "uint8") {
    return { packetsHex: [encodeBleValue(state.on ? 1 : 0, format)] };
  },
  decode(rawHex, format = "utf8") {
    const val = decodeBleValue(rawHex, format);
    if (format === "uint8") {
      return { on: Boolean(val), value: val };
    }
    return { value: val };
  },
};

export const BLE_PLUGINS: Record<string, BlePlugin> = {
  [GoveeH617APlugin.id]: GoveeH617APlugin,
  [GoveeRGBWPlugin.id]: GoveeRGBWPlugin,
  [DuoCoStripPlugin.id]: DuoCoStripPlugin,
  [MagicHomeZenggePlugin.id]: MagicHomeZenggePlugin,
  [TuyaBleStripPlugin.id]: TuyaBleStripPlugin,
  [YeelightBlePlugin.id]: YeelightBlePlugin,
  [BleDimmerPlugin.id]: BleDimmerPlugin,
  [XiaomiAtcTempPlugin.id]: XiaomiAtcTempPlugin,
  [SwitchBotRelayPlugin.id]: SwitchBotRelayPlugin,
  [BleSmartLockPlugin.id]: BleSmartLockPlugin,
  [BleCurtainCoverPlugin.id]: BleCurtainCoverPlugin,
  [ShellyBluSensorPlugin.id]: ShellyBluSensorPlugin,
  [GenericGattPlugin.id]: GenericGattPlugin,
};

export function matchPlugin(adv: BleAdvert): BlePlugin {
  for (const plugin of Object.values(BLE_PLUGINS)) {
    if (plugin.id !== "generic_gatt" && plugin.match(adv)) return plugin;
  }
  return GenericGattPlugin;
}
