import { BleDataFormat, BleServiceConfig, DeviceType } from "../../server/devices.js";
import { encodeBleValue } from "../../server/ble.js";
import { TestBridgeClient } from "../bridge-client.js";

export type BleFaultMode = "none" | "disconnect" | "timeout" | "corrupt";

export interface VirtualBleDevice {
  address: string;
  name: string;
  rssi: number;
  template_id: string;
  device_type: DeviceType;
  manufacturer: string;
  connected: boolean;
  fault_mode: BleFaultMode;
  services: BleServiceConfig[];
  auto_stream?: {
    enabled: boolean;
    interval_ms: number;
    service_uuid: string;
    characteristic_uuid: string;
    data_format: BleDataFormat;
    min: number;
    max: number;
  };
  last_notified_at?: string;
  last_notified_value?: string;
}

export interface BleTemplateDef {
  id: string;
  label: string;
  default_name: string;
  default_address: string;
  device_type: DeviceType;
  manufacturer: string;
  services: BleServiceConfig[];
}

export const BLE_TEMPLATES: BleTemplateDef[] = [
  {
    id: "govee_h617a",
    label: "Govee H617A RGB LED-Streifen",
    default_name: "Govee_H617A_Test",
    default_address: "A4:C1:38:11:22:01",
    device_type: "ble_light",
    manufacturer: "Govee",
    services: [
      {
        uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
        label: "Govee Control",
        characteristics: [
          {
            uuid: "00010203-0405-0607-0809-0a0b0c0d2b11",
            label: "LED-Befehl",
            properties: ["write", "writeWithoutResponse", "read"],
            data_format: "hex",
            value_hex: "33 01 01 00",
          },
        ],
      },
    ],
  },
  {
    id: "duoco_strip",
    label: "duoCo / ELK-BLEDOM LED-Streifen",
    default_name: "ELK-BLEDOM-Test",
    default_address: "BE:FF:20:00:44:02",
    device_type: "ble_light",
    manufacturer: "ELK-BLEDOM",
    services: [
      {
        uuid: "0000fff0-0000-1000-8000-00805f9b34fb",
        label: "LED Strip Service",
        characteristics: [
          {
            uuid: "0000fff3-0000-1000-8000-00805f9b34fb",
            label: "RGBW Steuerung",
            properties: ["writeWithoutResponse", "write", "read"],
            data_format: "hex",
            value_hex: "7e 00 04 f0 00 01 ff 00 ef",
          },
        ],
      },
    ],
  },
  {
    id: "xiaomi_atc_env",
    label: "Xiaomi / ATC Temp & Feuchtigkeit (0x181A)",
    default_name: "ATC_214490",
    default_address: "A4:C1:38:21:44:90",
    device_type: "ble_temp_humidity",
    manufacturer: "Xiaomi / ATC",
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
            value_hex: "c4 08",
          },
          {
            uuid: "00002a6f-0000-1000-8000-00805f9b34fb",
            label: "Luftfeuchtigkeit",
            properties: ["read", "notify"],
            data_format: "uint16le",
            value_hex: "88 13",
          },
        ],
      },
    ],
  },
  {
    id: "switchbot_relay",
    label: "SwitchBot / BLE Relais (0x1815)",
    default_name: "SwitchBot-Test",
    default_address: "D8:12:65:99:10:04",
    device_type: "ble_relay",
    manufacturer: "SwitchBot / Generic",
    services: [
      {
        uuid: "00001815-0000-1000-8000-00805f9b34fb",
        label: "Automation IO",
        characteristics: [
          {
            uuid: "00002a56-0000-1000-8000-00805f9b34fb",
            label: "Schaltkanal",
            properties: ["read", "write", "notify"],
            data_format: "uint8",
            value_hex: "00",
          },
        ],
      },
    ],
  },
  {
    id: "shelly_blu",
    label: "Shelly BLU Button / Bewegung",
    default_name: "SBBT-002C-Test",
    default_address: "3C:2E:F5:71:09:05",
    device_type: "ble_button",
    manufacturer: "Shelly",
    services: [
      {
        uuid: "0000fcd2-0000-1000-8000-00805f9b34fb",
        label: "BTHome Sensor",
        characteristics: [
          {
            uuid: "00002a56-0000-1000-8000-00805f9b34fb",
            label: "Taster / Bewegung",
            properties: ["read", "notify"],
            data_format: "uint8",
            value_hex: "01",
          },
        ],
      },
    ],
  },
  {
    id: "govee_rgbw",
    label: "Govee RGBW LED-Streifen (RGB + Warmweiß)",
    default_name: "Govee_H619A_RGBW",
    default_address: "A4:C1:38:44:99:10",
    device_type: "ble_rgbw_light",
    manufacturer: "Govee",
    services: [
      {
        uuid: "00010203-0405-0607-0809-0a0b0c0d1910",
        label: "Govee RGBW Light Control",
        characteristics: [
          {
            uuid: "00010203-0405-0607-0809-0a0b0c0d2b11",
            label: "RGBW-Befehl",
            properties: ["write", "writeWithoutResponse", "read"],
            data_format: "hex",
            value_hex: "33 05 15 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 23",
          },
        ],
      },
    ],
  },
  {
    id: "magichome_zengge",
    label: "Magic Home / Zengge LED-Streifen",
    default_name: "LEDBLE_Zengge_01",
    default_address: "84:C2:E4:12:34:56",
    device_type: "ble_rgbw_light",
    manufacturer: "Zengge / Magic Home",
    services: [
      {
        uuid: "0000ffe5-0000-1000-8000-00805f9b34fb",
        label: "Zengge LED Service",
        characteristics: [
          {
            uuid: "0000ffe9-0000-1000-8000-00805f9b34fb",
            label: "RGBW-Befehl",
            properties: ["writeWithoutResponse", "write", "read"],
            data_format: "hex",
            value_hex: "31 00 00 00 00 00 0f",
          },
        ],
      },
    ],
  },
  {
    id: "tuya_ble_strip",
    label: "Tuya / SmartLife BLE LED-Streifen",
    default_name: "Tuya_LED_Strip",
    default_address: "DC:23:4D:88:11:22",
    device_type: "ble_light",
    manufacturer: "Tuya / SmartLife",
    services: [
      {
        uuid: "00001910-0000-1000-8000-00805f9b34fb",
        label: "Tuya BLE Light",
        characteristics: [
          {
            uuid: "00002b11-0000-1000-8000-00805f9b34fb",
            label: "JSON DP-Steuerung",
            properties: ["read", "write", "writeWithoutResponse", "notify"],
            data_format: "json",
            value_hex: "7b 22 6f 6e 22 3a 66 61 6c 73 65 7d",
          },
        ],
      },
    ],
  },
  {
    id: "ble_dimmer",
    label: "BLE Dimmer / Monochrom LED-Streifen",
    default_name: "BLE_Dimmer_Warm",
    default_address: "C4:DD:57:30:11:08",
    device_type: "ble_dimmer",
    manufacturer: "Generisch (PWM BLE)",
    services: [
      {
        uuid: "00001815-0000-1000-8000-00805f9b34fb",
        label: "Automation IO Dimmer",
        characteristics: [
          {
            uuid: "00002a58-0000-1000-8000-00805f9b34fb",
            label: "Helligkeit (%)",
            properties: ["read", "write", "notify"],
            data_format: "uint8",
            value_hex: "00",
          },
        ],
      },
    ],
  },
  {
    id: "generic_gatt",
    label: "Generisches GATT-Gerät (Benutzerdefiniert)",
    default_name: "Generic-BLE-Sensor",
    default_address: "DE:AD:BE:EF:00:06",
    device_type: "ble_generic",
    manufacturer: "Generisch",
    services: [
      {
        uuid: "0000ffe0-0000-1000-8000-00805f9b34fb",
        label: "Custom GATT",
        characteristics: [
          {
            uuid: "0000ffe1-0000-1000-8000-00805f9b34fb",
            label: "Datenkanal",
            properties: ["read", "write", "notify"],
            data_format: "utf8",
            value_hex: "4f 4b",
          },
        ],
      },
    ],
  },
];

export class BleSimulatorManager {
  private devices = new Map<string, VirtualBleDevice>();
  private timers = new Map<string, NodeJS.Timeout>();
  public logs: Array<{ at: string; kind: string; address: string; message: string }> = [];

  private log(kind: string, address: string, message: string) {
    this.logs.unshift({ at: new Date().toISOString(), kind, address, message });
    if (this.logs.length > 250) this.logs.pop();
  }

  list(): VirtualBleDevice[] {
    return Array.from(this.devices.values());
  }

  get(address: string): VirtualBleDevice | undefined {
    return this.devices.get(address.toUpperCase());
  }

  createFromInput(input: Partial<VirtualBleDevice> & { template_id?: string }): VirtualBleDevice {
    const tpl = BLE_TEMPLATES.find((t) => t.id === input.template_id) || BLE_TEMPLATES[BLE_TEMPLATES.length - 1];
    const randByte = () => Math.floor(Math.random() * 255).toString(16).padStart(2, "0").toUpperCase();
    const rawAddr = (input.address || `${tpl.default_address.slice(0, 14)}${randByte()}`).trim().toUpperCase();
    const services = Array.isArray(input.services) && input.services.length > 0
      ? structuredClone(input.services)
      : structuredClone(tpl.services);

    const dev: VirtualBleDevice = {
      address: rawAddr,
      name: (input.name || `${tpl.default_name}`).trim(),
      rssi: Number.isFinite(Number(input.rssi)) ? Number(input.rssi) : -60,
      template_id: tpl.id,
      device_type: input.device_type || tpl.device_type,
      manufacturer: input.manufacturer || tpl.manufacturer,
      connected: input.connected ?? true,
      fault_mode: input.fault_mode || "none",
      services,
      auto_stream: input.auto_stream,
    };
    this.devices.set(dev.address, dev);
    this.log("ble", dev.address, `Virtuelles BLE-Gerät '${dev.name}' erstellt (${dev.manufacturer}).`);
    return dev;
  }

  update(address: string, patch: Partial<VirtualBleDevice>): VirtualBleDevice {
    const key = address.toUpperCase();
    const existing = this.devices.get(key);
    if (!existing) throw new Error("Virtuelles BLE-Gerät nicht gefunden.");
    const next: VirtualBleDevice = {
      ...existing,
      ...patch,
      address: existing.address,
      rssi: patch.rssi !== undefined ? Number(patch.rssi) : existing.rssi,
      services: Array.isArray(patch.services) ? structuredClone(patch.services) : existing.services,
    };
    this.devices.set(key, next);
    this.log("ble", key, `Konfiguration aktualisiert (RSSI ${next.rssi} dBm, Fehler=${next.fault_mode}).`);
    return next;
  }

  async syncToBridge(bridge: TestBridgeClient, address: string) {
    const dev = this.get(address);
    if (!dev) throw new Error("Virtuelles BLE-Gerät nicht gefunden.");
    await bridge.request("/api/test-bridge/ble/register", {
      method: "POST",
      body: JSON.stringify({
        address: dev.address,
        name: dev.name,
        rssi: dev.rssi,
        service_uuids: dev.services.map((s) => s.uuid),
        services: dev.services,
        device_type: dev.device_type,
        manufacturer: dev.manufacturer,
        connected: dev.connected,
        fault_mode: dev.connected ? dev.fault_mode : "disconnect",
      }),
    });
  }

  async syncAll(bridge: TestBridgeClient) {
    for (const dev of this.devices.values()) {
      await this.syncToBridge(bridge, dev.address);
    }
  }

  async remove(bridge: TestBridgeClient | null, address: string) {
    const key = address.toUpperCase();
    this.stopAutoStream(key);
    this.devices.delete(key);
    if (bridge && bridge.verified) {
      await bridge.request(`/api/test-bridge/ble/${encodeURIComponent(key)}`, { method: "DELETE" }).catch(() => {});
    }
    this.log("ble", key, "Virtuelles BLE-Gerät entfernt.");
  }

  async notifyValue(
    bridge: TestBridgeClient,
    address: string,
    opts: { service_uuid?: string; characteristic_uuid?: string; data_format?: BleDataFormat; value: unknown; hex?: string },
  ) {
    const key = address.toUpperCase();
    const dev = this.devices.get(key);
    if (!dev) throw new Error("Virtuelles BLE-Gerät nicht gefunden.");
    const svc = dev.services.find((s) => !opts.service_uuid || s.uuid.toLowerCase() === opts.service_uuid.toLowerCase()) || dev.services[0];
    const ch = svc?.characteristics.find((c) => !opts.characteristic_uuid || c.uuid.toLowerCase() === opts.characteristic_uuid.toLowerCase()) || svc?.characteristics[0];
    const format = opts.data_format || ch?.data_format || "utf8";

    let hex = opts.hex || encodeBleValue(opts.value, format);
    if (dev.fault_mode === "corrupt") {
      hex = "ff 00 fe 01 ??".replace("??", Math.floor(Math.random() * 255).toString(16).padStart(2, "0"));
    }

    const res = await bridge.request<{ ok: boolean; hex: string; updatedBundles: number }>(
      `/api/test-bridge/ble/${encodeURIComponent(key)}/notify`,
      {
        method: "POST",
        body: JSON.stringify({
          service_uuid: svc?.uuid,
          characteristic_uuid: ch?.uuid,
          data_format: format,
          value: opts.value,
          hex,
        }),
      },
    );
    dev.last_notified_at = new Date().toISOString();
    dev.last_notified_value = String(opts.value ?? hex);
    if (ch) ch.value_hex = res.hex;
    this.log("notify", key, `Wert gesendet (${format}: ${String(opts.value ?? hex)}) -> ${res.updatedBundles} Bündel aktualisiert.`);
    return res;
  }

  startAutoStream(
    bridge: TestBridgeClient,
    address: string,
    opts: { interval_ms?: number; min?: number; max?: number; data_format?: BleDataFormat; service_uuid?: string; characteristic_uuid?: string },
  ) {
    const key = address.toUpperCase();
    this.stopAutoStream(key);
    const dev = this.devices.get(key);
    if (!dev) throw new Error("Virtuelles BLE-Gerät nicht gefunden.");
    const interval = Math.max(500, Math.min(30000, Number(opts.interval_ms || 2500)));
    const min = Number.isFinite(Number(opts.min)) ? Number(opts.min) : 18;
    const max = Number.isFinite(Number(opts.max)) ? Number(opts.max) : 26;
    const svc = opts.service_uuid || dev.services[0]?.uuid || "";
    const charUuid = opts.characteristic_uuid || dev.services[0]?.characteristics[0]?.uuid || "";
    const format = opts.data_format || dev.services[0]?.characteristics[0]?.data_format || "int16le";

    dev.auto_stream = { enabled: true, interval_ms: interval, service_uuid: svc, characteristic_uuid: charUuid, data_format: format, min, max };

    const timer = setInterval(() => {
      if (!bridge.verified || !dev.connected || dev.fault_mode === "disconnect") return;
      const val = Number((min + Math.random() * (max - min)).toFixed(1));
      const encodedInput = format === "int16le" || format === "uint16le" ? Math.round(val * 100) : val;
      this.notifyValue(bridge, key, {
        service_uuid: svc,
        characteristic_uuid: charUuid,
        data_format: format,
        value: encodedInput,
      }).catch(() => {});
    }, interval);
    this.timers.set(key, timer);
    this.log("stream", key, `Auto-Sensor-Stream gestartet (${interval} ms, ${min}..${max}).`);
  }

  stopAutoStream(address: string) {
    const key = address.toUpperCase();
    const t = this.timers.get(key);
    if (t) {
      clearInterval(t);
      this.timers.delete(key);
    }
    const dev = this.devices.get(key);
    if (dev?.auto_stream) dev.auto_stream.enabled = false;
  }

  exportState(): VirtualBleDevice[] {
    return this.list().map((d) => structuredClone(d));
  }

  async importState(bridge: TestBridgeClient | null, items: VirtualBleDevice[]) {
    for (const key of Array.from(this.timers.keys())) this.stopAutoStream(key);
    this.devices.clear();
    for (const item of items) {
      const created = this.createFromInput(item);
      if (bridge && bridge.verified) {
        await this.syncToBridge(bridge, created.address);
      }
    }
  }
}
