import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { BleAdvert } from "./ble.js";
import { ConnectionType } from "./devices.js";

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
  source: "usb" | "serial" | "wifi" | "mqtt";
  supported_protocols: string[];
}

export function scanRealBluetooth(adapterName = ""): HardwareScanResult<BleAdvert> {
  const btDir = "/sys/class/bluetooth";
  if (!fs.existsSync(btDir)) {
    return {
      available: false,
      reason: "Kein lokaler Host-Bluetooth-Adapter (HCI) vorhanden. Nutze Web Bluetooth im Browser.",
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
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist auf dem Server nicht aktiv; Web Bluetooth im Browser verfügbar.",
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
        architecture: "Per Web Serial / Host erkennen",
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
    reason: items.length === 0 ? "Am Server selbst sind keine seriellen USB-Ports (/dev/ttyUSB*, /dev/ttyACM*) angeschlossen." : undefined,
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
