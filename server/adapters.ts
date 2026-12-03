import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { BleAdvert } from "./ble.js";
import { BleDataFormat, BleServiceConfig, ConnectionType, DeviceType } from "./devices.js";
import { virtualHub } from "./virtual-hub.js";

export interface HardwareScanResult<T> {
  available: boolean;
  reason?: string;
  items: T[];
}

export interface DiscoveredMcu {
  id: string;
  name: string;
  board_id: string;
  chip: string;
  manufacturer: string;
  architecture: string;
  connection_type: ConnectionType;
  address: string;
  mac?: string;
  source: "usb" | "serial" | "wifi" | "mqtt" | "test_bridge" | "virtual_app";
  supported_protocols: string[];
}

export interface TestBleRegistration extends BleAdvert {
  device_type?: DeviceType;
  manufacturer?: string;
  connected?: boolean;
  services: BleServiceConfig[];
  fault_mode?: "none" | "disconnect" | "timeout" | "corrupt";
}

export interface TestMcuRegistration {
  id: string;
  name: string;
  board_id: string;
  chip: string;
  manufacturer: string;
  architecture: string;
  connection_type: ConnectionType;
  address: string;
  mac?: string;
  supported_protocols: string[];
  online: boolean;
}

/**
 * Isolated test-bridge storage. Populated ONLY when SMARTHOME_INSTANCE === "test".
 * In production mode these maps remain permanently empty and unreachable.
 */
export const testBridge = {
  blePeripherals: new Map<string, TestBleRegistration>(),
  mcuDevices: new Map<string, TestMcuRegistration>(),
  bleWriteLog: [] as Array<{ address: string; serviceUuid: string; charUuid: string; hex: string; at: string }>,
};

export function scanRealBluetooth(adapterName = ""): HardwareScanResult<BleAdvert> {
  const btDir = "/sys/class/bluetooth";
  if (!fs.existsSync(btDir)) {
    return {
      available: false,
      reason: "Kein Bluetooth-Adapter (HCI) auf diesem System gefunden.",
      items: [],
    };
  }
  const adapters = fs.readdirSync(btDir).filter((x) => !adapterName || x === adapterName);
  if (adapters.length === 0) {
    return {
      available: false,
      reason: adapterName ? `Bluetooth-Adapter '${adapterName}' nicht vorhanden.` : "Kein aktiver Bluetooth-Adapter erkannt.",
      items: [],
    };
  }
  try {
    const out = execFileSync("bluetoothctl", ["devices"], { timeout: 2000, encoding: "utf8" });
    const items: BleAdvert[] = [];
    for (const line of out.split("\n")) {
      const m = line.match(/^Device\s+([0-9A-Fa-f:]{17})\s+(.+)$/);
      if (m) {
        items.push({
          address: m[1].toUpperCase(),
          name: m[2].trim(),
          rssi: -65,
          service_uuids: [],
        });
      }
    }
    return { available: true, items };
  } catch {
    return {
      available: false,
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist nicht aktiv oder Berechtigung fehlt.",
      items: [],
    };
  }
}

export function scanRealSerialPorts(): HardwareScanResult<DiscoveredMcu> {
  const items: DiscoveredMcu[] = [];
  try {
    const devFiles = fs.readdirSync("/dev").filter((f) => /^(ttyUSB|ttyACM)\d+$/.test(f));
    for (const f of devFiles) {
      const port = `/dev/${f}`;
      items.push({
        id: `serial:${port}`,
        name: `Serielles Gerät (${f})`,
        board_id: "esp32-devkit-30",
        chip: "ESP32 / Seriell",
        manufacturer: "USB-Seriell",
        architecture: "Unbekannt (per Seriell erkennen)",
        connection_type: f.startsWith("ttyACM") ? "usb" : "serial",
        address: port,
        source: f.startsWith("ttyACM") ? "usb" : "serial",
        supported_protocols: ["usb", "serial", "gpio", "uart"],
      });
    }
  } catch {
    // /dev not readable or empty
  }
  return {
    available: items.length > 0,
    reason: items.length === 0 ? "Keine seriellen USB-Geräte (/dev/ttyUSB*, /dev/ttyACM*) erkannt." : undefined,
    items,
  };
}

export async function probeTcpEndpoint(host: string, port: number, timeoutMs = 1200): Promise<{ reachable: boolean; error?: string }> {
  const cleanHost = host.trim();
  if (!cleanHost || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { reachable: false, error: "Ungültiger Host oder Port." };
  }
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (reachable: boolean, error?: string) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ reachable, error });
    };
    sock.setTimeout(timeoutMs);
    sock.on("connect", () => finish(true));
    sock.on("timeout", () => finish(false, "Zeitüberschreitung beim Verbindungsaufbau."));
    sock.on("error", (err) => finish(false, err.message));
    sock.connect(port, cleanHost);
  });
}

export function readBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
): { ok: boolean; hex?: string; error?: string } {
  if (virtualHub.getBle(address)) {
    return virtualHub.readBleCharacteristic(address, serviceUuid, charUuid);
  }
  if (!isTestInstance) {
    return { ok: false, error: "Direktes GATT-Lesen erfordert einen aktiven lokalen BLE-Adapter (BlueZ/Web Bluetooth)." };
  }
  const periph = testBridge.blePeripherals.get(address.toUpperCase()) || testBridge.blePeripherals.get(address);
  if (!periph) return { ok: false, error: "BLE-Gerät nicht erreichbar." };
  if (periph.fault_mode === "disconnect") return { ok: false, error: "BLE-Verbindung abgebrochen." };
  if (periph.fault_mode === "timeout") return { ok: false, error: "BLE-GATT Timeout." };
  const svc = periph.services.find((s) => s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (!ch) return { ok: false, error: "GATT-Characteristic nicht gefunden." };
  return { ok: true, hex: ch.value_hex || "00" };
}

export function writeBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
  hex: string,
  _format: BleDataFormat = "hex",
): { ok: boolean; error?: string } {
  if (virtualHub.getBle(address)) {
    return virtualHub.writeBleCharacteristic(address, serviceUuid, charUuid, hex);
  }
  if (!isTestInstance) {
    return { ok: false, error: "Direktes GATT-Schreiben erfordert einen aktiven lokalen BLE-Adapter (BlueZ/Web Bluetooth)." };
  }
  const periph = testBridge.blePeripherals.get(address.toUpperCase()) || testBridge.blePeripherals.get(address);
  if (!periph) return { ok: false, error: "BLE-Gerät nicht verbunden." };
  if (periph.fault_mode === "disconnect") return { ok: false, error: "BLE-Verbindung getrennt." };
  if (periph.fault_mode === "timeout") return { ok: false, error: "GATT Write Timeout." };
  const svc = periph.services.find((s) => s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (!ch) return { ok: false, error: "GATT-Characteristic nicht gefunden." };
  ch.value_hex = hex;
  testBridge.bleWriteLog.push({
    address: periph.address,
    serviceUuid,
    charUuid,
    hex,
    at: new Date().toISOString(),
  });
  if (testBridge.bleWriteLog.length > 200) testBridge.bleWriteLog.shift();
  return { ok: true };
}
