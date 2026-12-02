import fs from "node:fs";
import path from "node:path";
import { VirtualBleDevice, BLE_TEMPLATES } from "./simulators/ble-sim.js";
import { VirtualMcuDevice } from "./simulators/mcu-sim.js";

export interface SimulationPreset {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  builtin?: boolean;
  bleDevices: VirtualBleDevice[];
  mcuDevices: VirtualMcuDevice[];
}

const BUILTIN_PRESETS: SimulationPreset[] = [
  {
    id: "wohnzimmer-standard",
    name: "Wohnzimmer Standard (LED + Klima + ESP32 + Arduino)",
    description: "Simuliert Govee LED-Streifen, Xiaomi/ATC Temperatursensor, ESP32-S3 WLAN/WebSocket und Arduino Uno per Seriell.",
    createdAt: "2026-01-01T00:00:00.000Z",
    builtin: true,
    bleDevices: [
      {
        address: "A4:C1:38:11:22:01",
        name: "Govee_H617A_Wohnzimmer",
        rssi: -58,
        template_id: "govee_h617a",
        device_type: "ble_light",
        manufacturer: "Govee",
        connected: true,
        fault_mode: "none",
        services: structuredClone(BLE_TEMPLATES[0].services),
      },
      {
        address: "A4:C1:38:21:44:90",
        name: "ATC_Klima_Wohnzimmer",
        rssi: -64,
        template_id: "xiaomi_atc_env",
        device_type: "ble_temp_humidity",
        manufacturer: "Xiaomi / ATC",
        connected: true,
        fault_mode: "none",
        services: structuredClone(BLE_TEMPLATES[2].services),
      },
    ],
    mcuDevices: [
      {
        id: "sim-esp32s3-wohnzimmer",
        name: "ESP32-S3 Wohnzimmer-Controller",
        board_id: "esp32s3-devkitc-1",
        chip: "ESP32-S3",
        manufacturer: "Espressif",
        architecture: "ESP32-S3 (Xtensa LX7)",
        connection_type: "websocket",
        address: "192.168.178.60",
        mac: "02:42:AC:11:00:10",
        supported_protocols: ["usb", "serial", "wifi", "websocket", "mqtt", "http", "ble", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
        online: true,
        ws_connected: false,
        pin_states: {},
        configured_pins: [],
      },
      {
        id: "sim-arduino-uno-werkbank",
        name: "Arduino Uno Relais-Modul",
        board_id: "arduino-uno",
        chip: "ATmega328P",
        manufacturer: "Arduino",
        architecture: "AVR 8-Bit",
        connection_type: "serial",
        address: "/dev/ttyACM0",
        mac: "02:42:AC:11:00:11",
        supported_protocols: ["usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
        online: true,
        ws_connected: false,
        pin_states: {},
        configured_pins: [],
      },
    ],
  },
  {
    id: "multi-board-lab",
    name: "Multi-Plattform-Labor (ESP8266 + Pico W + Shelly BLU)",
    description: "Deckt verschiedene Hersteller und Protokolle inkl. generischem GATT-Sensor ab.",
    createdAt: "2026-01-01T00:00:00.000Z",
    builtin: true,
    bleDevices: [
      {
        address: "3C:2E:F5:71:09:05",
        name: "Shelly-BLU-Flur",
        rssi: -71,
        template_id: "shelly_blu",
        device_type: "ble_button",
        manufacturer: "Shelly",
        connected: true,
        fault_mode: "none",
        services: structuredClone(BLE_TEMPLATES[4].services),
      },
    ],
    mcuDevices: [
      {
        id: "sim-esp8266-kueche",
        name: "ESP8266 NodeMCU Küche",
        board_id: "esp8266-nodemcu",
        chip: "ESP8266EX",
        manufacturer: "Espressif",
        architecture: "ESP8266 (Xtensa L106)",
        connection_type: "websocket",
        address: "192.168.178.72",
        mac: "02:42:AC:11:00:22",
        supported_protocols: ["usb", "serial", "wifi", "websocket", "mqtt", "http", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
        online: true,
        ws_connected: false,
        pin_states: {},
        configured_pins: [],
      },
      {
        id: "sim-picow-garten",
        name: "Raspberry Pi Pico W Bewässerung",
        board_id: "rpi-pico-w",
        chip: "RP2040 + CYW43439",
        manufacturer: "Raspberry Pi",
        architecture: "ARM Cortex-M0+",
        connection_type: "mqtt",
        address: "smarthome/picow-garten/cmd",
        mac: "02:42:AC:11:00:23",
        supported_protocols: ["usb", "serial", "wifi", "websocket", "mqtt", "http", "ble", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
        online: true,
        ws_connected: false,
        pin_states: {},
        configured_pins: [],
      },
    ],
  },
];

export class PresetStore {
  private filePath: string;
  private customPresets: SimulationPreset[] = [];

  constructor(dataDir = path.resolve(process.cwd(), "test-suite", "data")) {
    this.filePath = path.join(dataDir, "presets.json");
    this.load();
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(raw)) this.customPresets = raw;
    } catch {
      this.customPresets = [];
    }
  }

  private save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.customPresets, null, 2), "utf8");
  }

  list(): SimulationPreset[] {
    return [...BUILTIN_PRESETS, ...this.customPresets];
  }

  get(id: string): SimulationPreset | undefined {
    return this.list().find((p) => p.id === id);
  }

  saveCustom(name: string, description: string, bleDevices: VirtualBleDevice[], mcuDevices: VirtualMcuDevice[]): SimulationPreset {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "preset";
    const id = `${slug}-${Date.now().toString(36)}`;
    const preset: SimulationPreset = {
      id,
      name,
      description,
      createdAt: new Date().toISOString(),
      builtin: false,
      bleDevices: structuredClone(bleDevices),
      mcuDevices: structuredClone(mcuDevices),
    };
    this.customPresets.push(preset);
    this.save();
    return preset;
  }

  deleteCustom(id: string): boolean {
    const before = this.customPresets.length;
    this.customPresets = this.customPresets.filter((p) => p.id !== id);
    if (this.customPresets.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
}
