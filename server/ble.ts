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

export type BleChangedFields = {
  on?: boolean;
  brightness?: boolean;
  color?: boolean;
  white?: boolean;
};

export interface BlePlugin {
  id: string;
  label: string;
  manufacturer: string;
  device_type: DeviceType;
  bundle: BundleType;
  default_services: BleServiceConfig[];
  matchNameHints?: readonly string[];
  match(adv: BleAdvert): boolean;
  capabilities(): string[];
  encode(
    state: { on?: boolean; brightness?: number; color?: string; white?: number },
    format?: BleDataFormat,
    changedFields?: BleChangedFields,
  ): {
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

function toHexBytes(bytes: number[]): string {
  return bytes.map((b) => (b & 0xff).toString(16).padStart(2, "0")).join(" ");
}

function buildGoveePacket(cmd: number, payload: number[]): string {
  const pkt = new Array<number>(20).fill(0);
  pkt[0] = 0x33;
  pkt[1] = cmd & 0xff;
  for (let i = 0; i < payload.length && i + 2 < 19; i++) {
    pkt[i + 2] = payload[i] & 0xff;
  }
  let xor = 0;
  for (let i = 0; i < 19; i++) xor ^= pkt[i];
  pkt[19] = xor;
  return toHexBytes(pkt);
}

export const GOVEE_KEEPALIVE_HEX = "aa 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 ab";
export const GOVEE_KEEPALIVE_INTERVAL_MS = 2000;

export function isRandomMacPlugin(pluginId?: string | null): boolean {
  return pluginId === "duoco_strip" || pluginId === "magic_lantern";
}

export const GoveeH617APlugin: BlePlugin = {
  id: "govee_h617a",
  label: "Govee H617A LED",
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
          properties: ["write", "writeWithoutResponse"],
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
    const hasSvc = (adv.service_uuids || []).some((u) => u.toLowerCase().includes("0a0b0c0d1910"));
    return (
      upper.includes("H617") ||
      upper.includes("H167") ||
      upper.includes("GOVEE") ||
      upper.includes("IHOMECTRL") ||
      hasSvc
    );
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write", "gatt_notify"];
  },
  encode(state, _format, changedFields) {
    if (!state.on) {
      return {
        packetsHex: [buildGoveePacket(0x01, [0x00])],
        note: "Govee H617/H617A Power-OFF BLE-Paket",
      };
    }
    const [r, g, b] = parseHexColor(state.color);
    const brPct = Math.max(1, Math.min(100, Math.round(state.brightness ?? 100)));
    const powerOnPkt = buildGoveePacket(0x01, [0x01]);
    const brightnessPkt = buildGoveePacket(0x04, [brPct]);
    // H617 / H617A RGBIC strips require segmented solid-color format (0x15 0x01 R G B ... 0xFF 0x7F)
    const colorPkt = buildGoveePacket(0x05, [0x15, 0x01, r, g, b, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x7f]);

    if (changedFields && !changedFields.on) {
      const packets: string[] = [];
      if (changedFields.brightness) packets.push(brightnessPkt);
      if (changedFields.color) packets.push(colorPkt);
      if (packets.length > 0) {
        return {
          packetsHex: packets,
          note: "Govee H617/H617A Delta-Paket",
        };
      }
    }

    return {
      packetsHex: [powerOnPkt, brightnessPkt, colorPkt],
      note: "Govee H617/H617A Power-ON + Helligkeit + RGBIC-Farbe BLE-Pakete",
    };
  },
  decode(rawHex) {
    const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "");
    if (clean.length < 6) return {};
    const buf = Buffer.from(clean, "hex");
    if (buf[0] === 0x33 && buf[1] === 0x01) {
      return { on: buf[2] === 0x01 };
    }
    if (buf[0] === 0x33 && buf[1] === 0x04) {
      return { brightness: buf[2] <= 100 ? buf[2] : Math.round((buf[2] / 255) * 100) };
    }
    if (buf[0] === 0x33 && buf[1] === 0x05) {
      if (buf[2] === 0x15 && buf[3] === 0x01 && buf.length >= 7) {
        const hex = `#${buf[4].toString(16).padStart(2, "0")}${buf[5].toString(16).padStart(2, "0")}${buf[6].toString(16).padStart(2, "0")}`;
        return { color: hex };
      }
      if (buf[2] === 0x02 && buf.length >= 6) {
        const hex = `#${buf[3].toString(16).padStart(2, "0")}${buf[4].toString(16).padStart(2, "0")}${buf[5].toString(16).padStart(2, "0")}`;
        return { color: hex };
      }
    }
    return {};
  },
};

export const MagicLanternPlugin: BlePlugin = {
  id: "magic_lantern",
  label: "Magic Lantern (MELK-OA21)",
  manufacturer: "Magic Lantern / MELK",
  device_type: "ble_light",
  bundle: "rgb",
  default_services: [
    {
      uuid: "0000fff0-0000-1000-8000-00805f9b34fb",
      label: "MELK-OA21 Light Service",
      characteristics: [
        {
          uuid: "0000fff3-0000-1000-8000-00805f9b34fb",
          label: "GRB-Steuerung",
          properties: ["writeWithoutResponse"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("MELK-OA21") || upper.includes("MELK-") || upper.includes("MAGIC LANTERN");
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write"];
  },
  encode(state, _format, changedFields) {
    if (!state.on) {
      return {
        packetsHex: [toHexBytes([0x7e, 0x04, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef])],
        note: "Magic Lantern Power-OFF BLE-Paket",
      };
    }
    const [r, g, b] = parseHexColor(state.color);
    const brPct = Math.max(0, Math.min(100, Math.round(state.brightness ?? 100)));
    const powerOn = [0x7e, 0x04, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef];
    const brightnessPkt = [0x7e, 0x04, 0x01, brPct, 0x01, 0xff, 0xff, 0x00, 0xef];
    // MELK-OA21 expects GRB byte order: 7E 07 05 03 GG RR BB 10 EF
    const colorPkt = [0x7e, 0x07, 0x05, 0x03, g, r, b, 0x10, 0xef];

    if (changedFields && !changedFields.on) {
      const packets: string[] = [];
      if (changedFields.brightness) packets.push(toHexBytes(brightnessPkt));
      if (changedFields.color) packets.push(toHexBytes(colorPkt));
      if (packets.length > 0) {
        return {
          packetsHex: packets,
          note: "Magic Lantern Delta-Paket (GRB / Helligkeit)",
        };
      }
    }

    return {
      packetsHex: [toHexBytes(powerOn), toHexBytes(brightnessPkt), toHexBytes(colorPkt)],
      note: "Magic Lantern Power-ON + Helligkeit + GRB-Farbe",
    };
  },
  decode(rawHex) {
    const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "");
    if (clean.length < 16) return {};
    const buf = Buffer.from(clean, "hex");
    if (buf[0] !== 0x7e) return {};
    if (buf.length >= 9 && buf[1] === 0x04 && buf[2] === 0x04) {
      return { on: buf[3] === 0xf0 };
    }
    if (buf.length >= 9 && buf[1] === 0x04 && buf[2] === 0x01) {
      return { brightness: Math.max(0, Math.min(100, buf[3])) };
    }
    if (buf.length >= 9 && buf[1] === 0x07 && buf[2] === 0x05 && buf[3] === 0x03) {
      const g = buf[4];
      const r = buf[5];
      const b = buf[6];
      const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
      return { color: hex };
    }
    return {};
  },
};

export const DuoCoStripPlugin: BlePlugin = {
  id: "duoco_strip",
  label: "duoCo Strip (SHY / ELK-BLEDOM)",
  manufacturer: "duoCo / ELK-BLEDOM",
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
          properties: ["writeWithoutResponse"],
          data_format: "hex",
        },
      ],
    },
  ],
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    if (upper.includes("MELK-OA21") || upper.includes("MELK-") || upper.includes("MAGIC LANTERN")) {
      return false;
    }
    if (upper.includes("SHY-") || upper.includes("DUOCO") || upper.includes("ELK-BLEDOM")) {
      return true;
    }
    return (adv.service_uuids || []).some((u) => {
      const lower = u.toLowerCase();
      return lower === "fff0" || lower.includes("0000fff0");
    });
  },
  capabilities(): string[] {
    return ["switch", "rgb", "brightness", "gatt_write"];
  },
  encode(state, _format, changedFields) {
    if (!state.on) {
      return {
        packetsHex: [toHexBytes([0x7e, 0x07, 0x04, 0x00, 0x00, 0x00, 0x02, 0x01, 0xef])],
        note: "duoCo Power-OFF BLE-Paket",
      };
    }
    const [r, g, b] = parseHexColor(state.color);
    const brPct = Math.max(0, Math.min(100, Math.round(state.brightness ?? 100)));
    const powerOn = [0x7e, 0x07, 0x04, 0xff, 0x00, 0x01, 0x02, 0x01, 0xef];
    const brightnessPkt = [0x7e, 0x04, 0x01, brPct, 0xff, 0xff, 0x00, 0xef];
    const colorPkt = [0x7e, 0x07, 0x05, 0x03, r, g, b, 0x10, 0xef];

    if (changedFields && !changedFields.on) {
      const packets: string[] = [];
      if (changedFields.brightness) packets.push(toHexBytes(brightnessPkt));
      if (changedFields.color) packets.push(toHexBytes(colorPkt));
      if (packets.length > 0) {
        return {
          packetsHex: packets,
          note: "duoCo Delta-Paket (RGB / Helligkeit)",
        };
      }
    }

    return {
      packetsHex: [toHexBytes(powerOn), toHexBytes(brightnessPkt), toHexBytes(colorPkt)],
      note: "duoCo Power-ON + Helligkeit + RGB-Befehl",
    };
  },
  decode(rawHex) {
    const clean = String(rawHex || "").replace(/[^0-9a-fA-F]/g, "");
    if (clean.length < 16) return {};
    const buf = Buffer.from(clean, "hex");
    if (buf[0] !== 0x7e) return {};
    if (buf.length >= 9 && buf[1] === 0x07 && buf[2] === 0x04) {
      return { on: buf[3] === 0xff };
    }
    if (buf.length >= 8 && buf[1] === 0x04 && buf[2] === 0x01) {
      return { brightness: Math.max(0, Math.min(100, buf[3])) };
    }
    if (buf.length >= 9 && buf[1] === 0x07 && buf[2] === 0x05 && buf[3] === 0x03) {
      const hex = `#${buf[4].toString(16).padStart(2, "0")}${buf[5].toString(16).padStart(2, "0")}${buf[6].toString(16).padStart(2, "0")}`;
      return { color: hex };
    }
    return {};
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
    return upper.includes("LYWSD") || upper.includes("ATC_") || upper.includes("THERMO") || hasEnv;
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
  label: "BLE Schalter / Relais",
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
    return { value: decodeBleValue(rawHex, format) };
  },
};

export const BLE_PLUGINS: Record<string, BlePlugin> = {
  [GoveeH617APlugin.id]: GoveeH617APlugin,
  [MagicLanternPlugin.id]: MagicLanternPlugin,
  [DuoCoStripPlugin.id]: DuoCoStripPlugin,
  [XiaomiAtcTempPlugin.id]: XiaomiAtcTempPlugin,
  [SwitchBotRelayPlugin.id]: SwitchBotRelayPlugin,
  [ShellyBluSensorPlugin.id]: ShellyBluSensorPlugin,
  [GenericGattPlugin.id]: GenericGattPlugin,
};

export function registerBlePlugin(plugin: BlePlugin): void {
  const id = String(plugin?.id || "").trim();
  if (!id) throw new Error("BLE-Plugin-ID darf nicht leer sein.");
  BLE_PLUGINS[id] = plugin;
}

export function unregisterBlePlugin(id: string): boolean {
  if (!id || id === "generic_gatt" || !(id in BLE_PLUGINS)) return false;
  delete BLE_PLUGINS[id];
  return true;
}

export function listBlePlugins(): BlePlugin[] {
  return Object.values(BLE_PLUGINS);
}

export interface BleProfileDetection {
  plugin: BlePlugin;
  confidence: "high" | "medium" | "low";
  ambiguous: boolean;
  reason: string;
  candidates: Array<{ id: string; label: string; device_type: DeviceType }>;
}

export function matchPlugin(adv: BleAdvert): BlePlugin {
  for (const plugin of Object.values(BLE_PLUGINS)) {
    if (plugin.id !== "generic_gatt" && plugin.match(adv)) return plugin;
  }
  return GenericGattPlugin;
}

export function detectBleProfile(adv: BleAdvert): BleProfileDetection {
  const upper = (adv.name || "").toUpperCase();
  const hasFff0 = (adv.service_uuids || []).some((u) => {
    const l = u.toLowerCase();
    return l === "fff0" || l.includes("0000fff0");
  });

  if (upper.includes("MELK-OA21") || upper.includes("MELK-") || upper.includes("MAGIC LANTERN")) {
    return {
      plugin: MagicLanternPlugin,
      confidence: "high",
      ambiguous: false,
      reason: "Bluetooth-Name eindeutig als Magic Lantern (MELK-OA21) erkannt.",
      candidates: [{ id: MagicLanternPlugin.id, label: MagicLanternPlugin.label, device_type: MagicLanternPlugin.device_type }],
    };
  }
  if (upper.includes("SHY-") || upper.includes("DUOCO") || upper.includes("ELK-BLEDOM")) {
    return {
      plugin: DuoCoStripPlugin,
      confidence: "high",
      ambiguous: false,
      reason: "Bluetooth-Name eindeutig als duoCo / ELK-BLEDOM erkannt.",
      candidates: [{ id: DuoCoStripPlugin.id, label: DuoCoStripPlugin.label, device_type: DuoCoStripPlugin.device_type }],
    };
  }
  if (hasFff0) {
    return {
      plugin: DuoCoStripPlugin,
      confidence: "low",
      ambiguous: true,
      reason: "GATT-Service FFF0 wird sowohl von duoCo (RGB) als auch Magic Lantern (GRB) genutzt – bitte Profil manuell prüfen.",
      candidates: [DuoCoStripPlugin, MagicLanternPlugin, GenericGattPlugin].map((p) => ({
        id: p.id,
        label: p.label,
        device_type: p.device_type,
      })),
    };
  }

  for (const plugin of Object.values(BLE_PLUGINS)) {
    if (plugin.id === "generic_gatt" || plugin.id === "duoco_strip" || plugin.id === "magic_lantern") continue;
    if (plugin.match(adv)) {
      const hintMatched = Array.isArray(plugin.matchNameHints)
        ? plugin.matchNameHints.some((hint) => upper.includes(hint.toUpperCase()))
        : false;
      const nameMatched =
        hintMatched ||
        (plugin.id === "govee_h617a" && (upper.includes("H617") || upper.includes("H167") || upper.includes("GOVEE") || upper.includes("IHOMECTRL"))) ||
        (plugin.id === "xiaomi_atc_env" && (upper.includes("LYWSD") || upper.includes("ATC_") || upper.includes("THERMO"))) ||
        (plugin.id === "switchbot_relay" && (upper.includes("SWITCHBOT") || upper.includes("RELAY") || upper.includes("PLUG"))) ||
        (plugin.id === "shelly_blu" && (upper.includes("SBHT") || upper.includes("SBBT") || upper.includes("SBDW") || upper.includes("SBMO") || upper.includes("SHELLYBLU")));
      return {
        plugin,
        confidence: nameMatched ? "high" : "medium",
        ambiguous: !nameMatched,
        reason: nameMatched
          ? `Gerätename eindeutig als ${plugin.label} erkannt.`
          : `Über GATT-Service-UUID als ${plugin.label} erkannt (bitte bei Bedarf prüfen).`,
        candidates: nameMatched
          ? [{ id: plugin.id, label: plugin.label, device_type: plugin.device_type }]
          : [plugin, GenericGattPlugin].map((p) => ({ id: p.id, label: p.label, device_type: p.device_type })),
      };
    }
  }

  return {
    plugin: GenericGattPlugin,
    confidence: "low",
    ambiguous: true,
    reason: "Kein eindeutiges Hersteller-Protokoll erkannt – bitte Gerätetyp manuell wählen.",
    candidates: [GenericGattPlugin, DuoCoStripPlugin, MagicLanternPlugin, GoveeH617APlugin, SwitchBotRelayPlugin].map((p) => ({
      id: p.id,
      label: p.label,
      device_type: p.device_type,
    })),
  };
}

