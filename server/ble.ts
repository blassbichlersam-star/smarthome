export interface BleAdvert {
  address: string;
  name: string | null;
  rssi: number;
  service_uuids?: string[];
  manufacturer_data?: Record<number, number[]>;
}

export interface BlePlugin {
  id: string;
  label: string;
  bundle: "rgb" | "rgbw" | "dimmer" | "switch";
  match(adv: BleAdvert): boolean;
  capabilities(): string[];
  encode(state: { on?: boolean; brightness?: number; color?: string }): {
    packetsHex: string[];
    note?: string;
  };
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

export const GoveeH617APlugin: BlePlugin = {
  id: "govee_h617a",
  label: "Govee H617A",
  bundle: "rgb",
  match(adv: BleAdvert): boolean {
    return Boolean(adv.name && adv.name.toUpperCase().includes("H617A"));
  },
  capabilities(): string[] {
    return ["rgb", "brightness"];
  },
  encode(state) {
    // Hinweis aus smarthome-m5/plugins/govee_h617a.py:
    // Govee-Protokoll-Rahmen (0x33 Header, XOR-Checksumme am Ende)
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
      note: "Angenommener Zustand (Govee H617A BLE-Paket)",
    };
  },
};

export const DuoCoStripPlugin: BlePlugin = {
  id: "duoco_strip",
  label: "duoCo Strip",
  bundle: "rgb",
  match(adv: BleAdvert): boolean {
    const upper = (adv.name || "").toUpperCase();
    return upper.includes("DUOCO") || upper.includes("ELK-BLEDOM");
  },
  capabilities(): string[] {
    // Kein 'power' in capabilities() (siehe docs/ble.md: Aus wird als Helligkeit 0 gesendet)
    return ["rgb", "brightness"];
  },
  encode(state) {
    const [r, g, b] = parseHexColor(state.color);
    const br = state.on ? Math.max(0, Math.min(100, Math.round(state.brightness ?? 100))) : 0;
    const scale = br / 100;
    const pkt = [
      0x7e,
      0x00,
      0x05,
      0x03,
      Math.round(r * scale),
      Math.round(g * scale),
      Math.round(b * scale),
      0x00,
      0xef,
    ];
    return {
      packetsHex: [toHexBytes(pkt)],
      note: "Angenommener Zustand (duoCo ohne belegten Power-Befehl: Aus = Helligkeit 0)",
    };
  },
};

export const BLE_PLUGINS: Record<string, BlePlugin> = {
  [GoveeH617APlugin.id]: GoveeH617APlugin,
  [DuoCoStripPlugin.id]: DuoCoStripPlugin,
};

export function matchPlugin(adv: BleAdvert): BlePlugin | null {
  for (const plugin of Object.values(BLE_PLUGINS)) {
    if (plugin.match(adv)) return plugin;
  }
  return null;
}

export const DEMO_BLE_ADVERTS: BleAdvert[] = [
  {
    address: "A4:C1:38:92:10:44",
    name: "ihoment_H617A_1044",
    rssi: -58,
    service_uuids: ["00010203-0405-0607-0809-0a0b0c0d1910"],
  },
  {
    address: "BE:FF:22:01:7A:19",
    name: "ELK-BLEDOM-duoCo",
    rssi: -67,
    service_uuids: ["0000fff0-0000-1000-8000-00805f9b34fb"],
  },
];
