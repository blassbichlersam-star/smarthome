import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { promisify } from "node:util";
import { BleAdvert } from "./ble.js";
import { BleDataFormat, BleServiceConfig, ConnectionType, DeviceType, normalizeMac } from "./devices.js";

const execFileAsync = promisify(execFile);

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
  source: "usb" | "serial" | "wifi" | "mqtt" | "test_bridge";
  supported_protocols: string[];
}

export interface TestBleRegistration extends BleAdvert {
  device_type?: DeviceType;
  manufacturer?: string;
  connected?: boolean;
  services: BleServiceConfig[];
  fault_mode?: "none" | "disconnect" | "timeout" | "corrupt";
  drop_after_write?: boolean;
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

export function findTestBlePeripheral(address: string): TestBleRegistration | undefined {
  const norm = normalizeMac(address);
  return (
    testBridge.blePeripherals.get(norm) ||
    testBridge.blePeripherals.get(address.toUpperCase()) ||
    testBridge.blePeripherals.get(address)
  );
}

function checkBluetoothAdapter(adapterName = ""): { available: boolean; reason?: string } {
  const btDir = "/sys/class/bluetooth";
  if (!fs.existsSync(btDir)) {
    return {
      available: false,
      reason: "Kein Bluetooth-Adapter (HCI) auf diesem System gefunden.",
    };
  }
  const adapters = fs.readdirSync(btDir).filter((x) => !adapterName || x === adapterName);
  if (adapters.length === 0) {
    return {
      available: false,
      reason: adapterName ? `Bluetooth-Adapter '${adapterName}' nicht vorhanden.` : "Kein aktiver Bluetooth-Adapter erkannt.",
    };
  }
  return { available: true };
}

function parseBluetoothctlDevices(out: string): BleAdvert[] {
  const items: BleAdvert[] = [];
  const seen = new Set<string>();
  for (const line of out.split("\n")) {
    const m = line.match(/^Device\s+([0-9A-Fa-f:]{17})\s*(.*)$/);
    if (m) {
      const address = normalizeMac(m[1]);
      if (seen.has(address)) continue;
      seen.add(address);
      items.push({
        address,
        name: (m[2] || "").trim() || address,
        rssi: -65,
        service_uuids: [],
      });
    }
  }
  return items;
}

export function scanRealBluetooth(adapterName = ""): HardwareScanResult<BleAdvert> {
  const adapter = checkBluetoothAdapter(adapterName);
  if (!adapter.available) {
    return { available: false, reason: adapter.reason, items: [] };
  }
  try {
    const out = execFileSync("bluetoothctl", ["devices"], { timeout: 2000, encoding: "utf8" });
    return { available: true, items: parseBluetoothctlDevices(out) };
  } catch {
    return {
      available: false,
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist nicht aktiv oder Berechtigung fehlt.",
      items: [],
    };
  }
}

export async function scanRealBluetoothAsync(adapterName = "", durationSec = 4): Promise<HardwareScanResult<BleAdvert>> {
  const adapter = checkBluetoothAdapter(adapterName);
  if (!adapter.available) {
    return { available: false, reason: adapter.reason, items: [] };
  }
  const clampedSec = Math.max(2, Math.min(10, Math.round(durationSec || 4)));
  try {
    // Trigger active BLE discovery scan (ignore InProgress / timeout exit codes cleanly)
    await execFileAsync("bluetoothctl", ["--timeout", String(clampedSec), "scan", "on"], {
      timeout: (clampedSec + 3) * 1000,
      encoding: "utf8",
    }).catch(() => {});
    const { stdout } = await execFileAsync("bluetoothctl", ["devices"], {
      timeout: 2500,
      encoding: "utf8",
    });
    return { available: true, items: parseBluetoothctlDevices(stdout) };
  } catch {
    return {
      available: false,
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist nicht aktiv oder Berechtigung fehlt.",
      items: [],
    };
  }
}

export function disconnectBleDevice(isTestInstance: boolean, address: string): void {
  const cleanAddr = normalizeMac(address) || address.trim();
  if (!cleanAddr) return;
  if (isTestInstance) {
    const periph = findTestBlePeripheral(cleanAddr);
    if (periph) {
      periph.connected = false;
    }
    return;
  }
  const adapter = checkBluetoothAdapter();
  if (!adapter.available) return;
  try {
    execFileSync("bluetoothctl", ["disconnect", cleanAddr], { timeout: 3000, encoding: "utf8" });
  } catch {
    // Ignore if already disconnected or not known to BlueZ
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

export async function probeTcpEndpoint(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<{ reachable: boolean; error?: string; code?: string; rtt_ms?: number }> {
  const cleanHost = host.trim();
  if (!cleanHost || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { reachable: false, error: "Ungültiger Host oder Port.", code: "INVALID_ENDPOINT" };
  }
  const started = Date.now();
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (reachable: boolean, error?: string, code?: string) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ reachable, error, code, rtt_ms: Date.now() - started });
    };
    sock.setTimeout(timeoutMs);
    sock.on("connect", () => finish(true));
    sock.on("timeout", () => finish(false, `Zeitüberschreitung beim Verbindungsaufbau (${timeoutMs} ms).`, "TIMEOUT"));
    sock.on("error", (err: NodeJS.ErrnoException) =>
      finish(false, err.message || "TCP-Verbindungsfehler", err.code || "CONN_ERROR"),
    );
    sock.connect(port, cleanHost);
  });
}

export function ensureBleConnection(
  isTestInstance: boolean,
  address: string,
  adapterName = "",
): { ok: boolean; reconnected?: boolean; rssi?: number; services?: BleServiceConfig[]; error?: string; code?: string } {
  if (!isTestInstance) {
    const bt = scanRealBluetooth(adapterName);
    if (!bt.available) {
      return {
        ok: false,
        code: "NO_BLE_ADAPTER",
        error: bt.reason || "Kein Bluetooth-Adapter verfügbar.",
      };
    }
    const btAddr = normalizeMac(address) || address;
    try {
      const info = execFileSync("bluetoothctl", ["info", btAddr], { timeout: 2500, encoding: "utf8" });
      if (!/Connected:\s*yes/i.test(info)) {
        execFileSync("bluetoothctl", ["connect", btAddr], { timeout: 5000, encoding: "utf8" });
        return { ok: true, reconnected: true };
      }
      return { ok: true, reconnected: false };
    } catch (err) {
      return {
        ok: false,
        code: "BLE_CONNECT_FAILED",
        error: err instanceof Error ? err.message : `BLE-Verbindung zu ${btAddr} fehlgeschlagen.`,
      };
    }
  }

  const periph = findTestBlePeripheral(address);
  if (!periph) {
    return { ok: false, code: "NOT_FOUND", error: "BLE-Gerät im Test-Bridge-Scanner nicht erreichbar." };
  }
  if (periph.fault_mode === "disconnect") {
    periph.connected = false;
    return { ok: false, code: "DISCONNECTED", error: "BLE-Verbindung vom Gerät abgelehnt oder getrennt." };
  }
  if (periph.fault_mode === "timeout") {
    return { ok: false, code: "TIMEOUT", error: "BLE-Verbindungs-Timeout." };
  }
  const reconnected = !periph.connected;
  periph.connected = true;
  return { ok: true, reconnected, rssi: periph.rssi, services: periph.services };
}

export function readBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
): { ok: boolean; hex?: string; error?: string; code?: string } {
  if (!isTestInstance) {
    return {
      ok: false,
      code: "NO_BLE_ADAPTER",
      error: "Direktes GATT-Lesen erfordert einen aktiven lokalen BLE-Adapter (BlueZ/Web Bluetooth).",
    };
  }
  const conn = ensureBleConnection(isTestInstance, address);
  if (!conn.ok) return { ok: false, error: conn.error, code: conn.code };

  const periph = findTestBlePeripheral(address);
  if (!periph) return { ok: false, code: "NOT_FOUND", error: "BLE-Gerät nicht erreichbar." };
  const svc = periph.services.find((s) => !serviceUuid || s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => !charUuid || c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (!ch) return { ok: false, code: "CHAR_NOT_FOUND", error: "GATT-Characteristic nicht gefunden." };
  return { ok: true, hex: ch.value_hex || "00" };
}

export function writeBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
  hex: string,
  _format: BleDataFormat = "hex",
  adapterName = "",
): { ok: boolean; reconnected?: boolean; error?: string; code?: string } {
  if (!isTestInstance) {
    const conn = ensureBleConnection(false, address, adapterName);
    if (!conn.ok) return { ok: false, error: conn.error, code: conn.code };
    try {
      const cleanHex = hex.replace(/[^0-9a-fA-F]/g, "");
      execFileSync("gatttool", ["-b", address, "--char-write-req", "--value", cleanHex], {
        timeout: 4000,
        encoding: "utf8",
      });
      return { ok: true, reconnected: conn.reconnected };
    } catch (err) {
      return {
        ok: false,
        code: "BLE_WRITE_FAILED",
        error: err instanceof Error ? err.message : "GATT-Schreibvorgang fehlgeschlagen.",
      };
    }
  }

  const periph = findTestBlePeripheral(address);
  if (!periph) return { ok: false, code: "NOT_FOUND", error: "BLE-Gerät nicht verbunden." };
  if (periph.fault_mode === "disconnect") {
    periph.connected = false;
    return { ok: false, code: "DISCONNECTED", error: "BLE-Verbindung getrennt." };
  }
  if (periph.fault_mode === "timeout") {
    return { ok: false, code: "TIMEOUT", error: "GATT Write Timeout." };
  }

  // Auto-restore stale BLE GATT connection if peripheral is healthy
  let reconnected = false;
  if (!periph.connected) {
    periph.connected = true;
    reconnected = true;
  }

  const svc = periph.services.find((s) => !serviceUuid || s.uuid.toLowerCase() === serviceUuid.toLowerCase());
  const ch = svc?.characteristics.find((c) => !charUuid || c.uuid.toLowerCase() === charUuid.toLowerCase());
  if (!ch) return { ok: false, code: "CHAR_NOT_FOUND", error: "GATT-Characteristic nicht gefunden." };

  ch.value_hex = hex;
  testBridge.bleWriteLog.push({
    address: periph.address,
    serviceUuid: svc?.uuid || serviceUuid,
    charUuid: ch.uuid || charUuid,
    hex,
    at: new Date().toISOString(),
  });
  if (testBridge.bleWriteLog.length > 200) testBridge.bleWriteLog.shift();

  // Simulate real-world BLE devices (like Govee LED strips) that drop GATT idle/post-write session
  if (periph.drop_after_write) {
    periph.connected = false;
  }

  return { ok: true, reconnected };
}
