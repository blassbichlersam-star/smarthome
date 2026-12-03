import { execFile, execFileSync, spawn } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { BleAdvert } from "./ble.js";
import { ConnectionType } from "./devices.js";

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
  source: "usb" | "serial" | "wifi" | "mqtt";
  supported_protocols: string[];
}

function getBluetoothAdapters(adapterName = ""): { exists: boolean; adapters: string[]; error?: string } {
  const btDir = "/sys/class/bluetooth";
  if (!fs.existsSync(btDir)) {
    return {
      exists: false,
      adapters: [],
      error: "Kein lokaler Host-Bluetooth-Adapter (HCI) am Server vorhanden.",
    };
  }
  const adapters = fs.readdirSync(btDir).filter((x) => !adapterName || x === adapterName);
  if (adapters.length === 0) {
    return {
      exists: true,
      adapters: [],
      error: adapterName ? `Bluetooth-Adapter '${adapterName}' nicht vorhanden.` : "Kein aktiver Bluetooth-Adapter erkannt.",
    };
  }
  return { exists: true, adapters };
}

function parseBluetoothDevicesOutput(out: string): Array<{ address: string; name: string }> {
  const items: Array<{ address: string; name: string }> = [];
  const seen = new Set<string>();
  for (const line of out.split("\n")) {
    const m = line.match(/^Device\s+([0-9A-Fa-f:]{17})\s*(.*)$/);
    if (!m) continue;
    const mac = m[1].toUpperCase();
    if (seen.has(mac)) continue;
    seen.add(mac);
    items.push({ address: mac, name: (m[2] || mac).trim() || mac });
  }
  return items;
}

function parseBluetoothInfo(mac: string, infoOut: string, fallbackName: string): BleAdvert {
  let name: string | null = fallbackName;
  let rssi = -65;
  const serviceUuids: string[] = [];

  for (const line of infoOut.split("\n")) {
    const t = line.trim();
    const nameMatch = t.match(/^(?:Name|Alias):\s+(.+)$/);
    if (nameMatch && nameMatch[1].trim() && !/^[0-9A-Fa-f:-]{17}$/.test(nameMatch[1].trim())) {
      name = nameMatch[1].trim();
    }
    const rssiMatch = t.match(/^RSSI:\s+(?:0x[0-9a-fA-F]+\s+)?\(?(-?\d+)\)?/);
    if (rssiMatch) {
      rssi = Number(rssiMatch[1]) || -65;
    }
    const uuidMatch = t.match(/^UUID:\s+.*?\(([0-9a-fA-F-]{4,36})\)/);
    if (uuidMatch) {
      serviceUuids.push(uuidMatch[1].toLowerCase());
    }
  }

  return {
    address: mac.toUpperCase(),
    name,
    rssi,
    service_uuids: Array.from(new Set(serviceUuids)),
  };
}

export function scanRealBluetooth(adapterName = ""): HardwareScanResult<BleAdvert> {
  const bt = getBluetoothAdapters(adapterName);
  if (!bt.exists || bt.adapters.length === 0) {
    return {
      available: false,
      reason: bt.error,
      items: [],
    };
  }
  try {
    const out = execFileSync("bluetoothctl", ["devices"], { timeout: 2000, encoding: "utf8" });
    const parsed = parseBluetoothDevicesOutput(out).map((d) => ({
      address: d.address,
      name: d.name,
      rssi: -65,
      service_uuids: [],
    }));
    return { available: true, items: parsed };
  } catch {
    return {
      available: false,
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) antwortet auf dem Server nicht (ggf. 'sudo usermod -aG bluetooth smarthome' & 'systemctl start bluetooth' prüfen).",
      items: [],
    };
  }
}

export async function scanRealBluetoothActive(adapterName = "", durationSec = 4): Promise<HardwareScanResult<BleAdvert>> {
  const bt = getBluetoothAdapters(adapterName);
  if (!bt.exists || bt.adapters.length === 0) {
    return {
      available: false,
      reason: bt.error || "Kein Bluetooth-Adapter am Server verfügbar.",
      items: [],
    };
  }

  try {
    await execFileAsync("bluetoothctl", ["power", "on"], { timeout: 2000 }).catch(() => {});
  } catch {
    // ignore power on hint
  }

  // Trigger an active BlueZ BLE scan so newly advertising devices appear (not just cached ones)
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    try {
      const child = spawn("bluetoothctl", ["--timeout", String(durationSec), "scan", "on"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        done();
      }, (durationSec + 1) * 1000);
      child.on("exit", () => {
        clearTimeout(timer);
        done();
      });
      child.on("error", () => {
        clearTimeout(timer);
        done();
      });
    } catch {
      done();
    }
  });

  try {
    const { stdout } = await execFileAsync("bluetoothctl", ["devices"], { timeout: 2500, encoding: "utf8" });
    const rawList = parseBluetoothDevicesOutput(stdout);
    const items: BleAdvert[] = [];
    for (const dev of rawList.slice(0, 40)) {
      try {
        const info = await execFileAsync("bluetoothctl", ["info", dev.address], { timeout: 1500, encoding: "utf8" });
        items.push(parseBluetoothInfo(dev.address, info.stdout, dev.name));
      } catch {
        items.push({
          address: dev.address,
          name: dev.name,
          rssi: -65,
          service_uuids: [],
        });
      }
    }
    return {
      available: true,
      items,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      available: false,
      reason: `Server-Bluetooth-Scan fehlgeschlagen (${msg}). Prüfe BlueZ-Berechtigungen (Gruppe 'bluetooth') und aktiven Adapter.`,
      items: [],
    };
  }
}

export async function connectServerBleDevice(mac: string): Promise<{ ok: boolean; error?: string }> {
  const cleanMac = mac.trim().toUpperCase();
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
    return { ok: false, error: "Ungültige BLE-MAC-Adresse für Server-Verbindung." };
  }
  const bt = getBluetoothAdapters();
  if (!bt.exists || bt.adapters.length === 0) {
    return { ok: false, error: bt.error || "Kein Bluetooth-Adapter am Server." };
  }
  try {
    await execFileAsync("bluetoothctl", ["connect", cleanMac], { timeout: 7000, encoding: "utf8" });
    const info = await execFileAsync("bluetoothctl", ["info", cleanMac], { timeout: 2000, encoding: "utf8" });
    const connected = /Connected:\s+yes/i.test(info.stdout);
    return connected ? { ok: true } : { ok: false, error: `BLE-Gerät ${cleanMac} konnte nicht verbunden werden.` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `BLE-Verbindung fehlgeschlagen: ${err.message}` : "BLE-Verbindung fehlgeschlagen.",
    };
  }
}

function formatHexForBluetoothctl(hexStr: string): string {
  return String(hexStr || "")
    .replace(/[^0-9a-fA-F]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((b) => `0x${b.padStart(2, "0").slice(-2).toLowerCase()}`)
    .join(" ");
}

export async function writeServerBleGatt(
  mac: string,
  charUuid: string,
  hexStr: string,
): Promise<{ ok: boolean; error?: string }> {
  const cleanMac = mac.trim().toUpperCase();
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
    return { ok: false, error: "Keine echte BLE-MAC-Adresse." };
  }
  const bt = getBluetoothAdapters();
  if (!bt.exists || bt.adapters.length === 0) {
    return { ok: false, error: bt.error || "Kein Bluetooth-Adapter am Server." };
  }
  const bytesArg = formatHexForBluetoothctl(hexStr);
  if (!bytesArg) return { ok: false, error: "Leeres BLE-Paket." };

  const script = [
    `connect ${cleanMac}`,
    `menu gatt`,
    `select-attribute ${charUuid}`,
    `write "${bytesArg}"`,
    `quit`,
  ].join("\n");

  return new Promise((resolve) => {
    try {
      const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let settled = false;
      const finish = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        resolve({ ok, error });
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        finish(false, "Zeitüberschreitung beim BLE GATT-Schreibvorgang.");
      }, 6500);
      child.stdout.on("data", (d) => {
        out += String(d);
      });
      child.stderr.on("data", (d) => {
        out += String(d);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        if (code === 0 && !/Failed to write|Attribute .* not found|Failed to connect/i.test(out)) {
          finish(true);
        } else {
          finish(false, out.trim() || "BLE GATT-Write fehlgeschlagen.");
        }
      });
      child.stdin.write(`${script}\n`);
      child.stdin.end();
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : "BLE GATT-Write fehlgeschlagen." });
    }
  });
}

export async function readServerBleGatt(
  mac: string,
  charUuid: string,
): Promise<{ ok: boolean; hex?: string; error?: string }> {
  const cleanMac = mac.trim().toUpperCase();
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
    return { ok: false, error: "Keine echte BLE-MAC-Adresse." };
  }
  const bt = getBluetoothAdapters();
  if (!bt.exists || bt.adapters.length === 0) {
    return { ok: false, error: bt.error || "Kein Bluetooth-Adapter am Server." };
  }
  const script = [
    `connect ${cleanMac}`,
    `menu gatt`,
    `select-attribute ${charUuid}`,
    `read`,
    `quit`,
  ].join("\n");

  return new Promise((resolve) => {
    try {
      const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let settled = false;
      const finish = (res: { ok: boolean; hex?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        finish({ ok: false, error: "Zeitüberschreitung beim BLE GATT-Lesevorgang." });
      }, 6500);
      child.stdout.on("data", (d) => {
        out += String(d);
      });
      child.on("exit", () => {
        clearTimeout(timer);
        const bytesMatch = out.match(/(?:Value|[\da-fA-F]{2}(?:\s+[\da-fA-F]{2})+)/);
        if (bytesMatch) {
          const hexPairs = (bytesMatch[0].match(/\b[0-9a-fA-F]{2}\b/g) || []).join(" ").toLowerCase();
          if (hexPairs) {
            finish({ ok: true, hex: hexPairs });
            return;
          }
        }
        finish({ ok: false, error: "Keine lesbaren GATT-Daten vom Server-Adapter erhalten." });
      });
      child.stdin.write(`${script}\n`);
      child.stdin.end();
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : "BLE GATT-Read fehlgeschlagen." });
    }
  });
}

function readTrimmedIfExists(filePath: string): string {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8").trim() : "";
  } catch {
    return "";
  }
}

function matchSysfsUsbBoard(vid: string, pid: string, product: string): { board_id: string; chip: string; manufacturer: string; protocols: string[] } {
  const v = vid.toLowerCase();
  const p = pid.toLowerCase();
  const prod = product.toLowerCase();
  if (v === "303a" && p === "1001") {
    return { board_id: "esp32s3-devkitc-1", chip: "ESP32-S3 / C3 / C6 (Native USB)", manufacturer: "Espressif", protocols: ["wifi", "ble", "websocket", "mqtt", "http", "usb", "serial"] };
  }
  if (v === "303a" && p === "0002") {
    return { board_id: "esp32s2-mini", chip: "ESP32-S2", manufacturer: "Espressif", protocols: ["wifi", "websocket", "mqtt", "http", "usb", "serial"] };
  }
  if (v === "10c4" && p === "ea60") {
    return { board_id: "esp32-devkit-30", chip: "ESP32 (CP210x)", manufacturer: "Silicon Labs / Espressif", protocols: ["wifi", "ble", "websocket", "mqtt", "http", "usb", "serial"] };
  }
  if (v === "1a86" && (p === "55d4" || p === "7523")) {
    return { board_id: "esp32-devkit-30", chip: "ESP32 / ESP8266 (WCH)", manufacturer: "WCH", protocols: ["wifi", "ble", "websocket", "mqtt", "http", "usb", "serial"] };
  }
  if (v === "2e8a") {
    return {
      board_id: p === "000f" ? "rpi-pico-2-w" : "rpi-pico-w",
      chip: p === "000f" ? "RP2350 (Pico 2)" : "RP2040 (Pico)",
      manufacturer: "Raspberry Pi",
      protocols: ["wifi", "ble", "websocket", "usb", "serial"],
    };
  }
  if (v === "2341") {
    if (p === "0070") return { board_id: "arduino-nano-esp32", chip: "ESP32-S3 (Arduino Nano ESP32)", manufacturer: "Arduino", protocols: ["wifi", "ble", "websocket", "usb", "serial"] };
    if (p === "1002") return { board_id: "arduino-uno-r4-wifi", chip: "RA4M1 + ESP32-S3 (Uno R4 WiFi)", manufacturer: "Arduino", protocols: ["wifi", "ble", "websocket", "usb", "serial"] };
    if (p === "0042" || p === "0010") return { board_id: "arduino-mega-2560", chip: "ATmega2560 (Mega 2560)", manufacturer: "Arduino", protocols: ["usb", "serial"] };
    return { board_id: "arduino-uno", chip: "Arduino AVR", manufacturer: "Arduino", protocols: ["usb", "serial"] };
  }
  if (v === "0483") {
    return { board_id: "stm32-blackpill-f411", chip: "STM32F411", manufacturer: "STMicroelectronics", protocols: ["usb", "serial"] };
  }
  if (prod.includes("esp8266")) {
    return { board_id: "esp8266-nodemcu", chip: "ESP8266", manufacturer: "Espressif", protocols: ["wifi", "websocket", "mqtt", "http", "usb", "serial"] };
  }
  return { board_id: "esp32-devkit-30", chip: product || "ESP32 / USB-Seriell", manufacturer: "USB-Seriell", protocols: ["wifi", "websocket", "usb", "serial"] };
}

export function scanRealSerialPorts(): HardwareScanResult<DiscoveredMcu> {
  const items: DiscoveredMcu[] = [];
  try {
    const devFiles = fs.readdirSync("/dev").filter((f) => /^(ttyUSB|ttyACM)\d+$/.test(f));
    for (const f of devFiles) {
      const port = `/dev/${f}`;
      let vid = "";
      let pid = "";
      let product = "";
      let mfg = "";
      let cursor = `/sys/class/tty/${f}/device`;
      for (let depth = 0; depth < 4; depth++) {
        const resolved = path.resolve(cursor, ...Array(depth).fill(".."));
        if (!vid) vid = readTrimmedIfExists(path.join(resolved, "idVendor"));
        if (!pid) pid = readTrimmedIfExists(path.join(resolved, "idProduct"));
        if (!product) product = readTrimmedIfExists(path.join(resolved, "product"));
        if (!mfg) mfg = readTrimmedIfExists(path.join(resolved, "manufacturer"));
      }
      const matched = matchSysfsUsbBoard(vid, pid, product);
      items.push({
        id: `serial:${port}`,
        name: product ? `${product} (${f})` : `Serielles Gerät (${f})`,
        board_id: matched.board_id,
        chip: matched.chip,
        manufacturer: mfg || matched.manufacturer,
        architecture: vid && pid ? `USB ${vid}:${pid}` : "Server-USB-Port",
        connection_type: f.startsWith("ttyACM") ? "usb" : "serial",
        address: port,
        source: f.startsWith("ttyACM") ? "usb" : "serial",
        supported_protocols: matched.protocols,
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

function buildMdnsPtrQuery(serviceName: string): Buffer {
  const labels = serviceName.split(".").filter(Boolean);
  const nameBufs = labels.map((l) => {
    const b = Buffer.from(l, "utf8");
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  const header = Buffer.from([
    0x00, 0x00, // ID
    0x00, 0x00, // Flags
    0x00, 0x01, // QDCOUNT
    0x00, 0x00, // ANCOUNT
    0x00, 0x00, // NSCOUNT
    0x00, 0x00, // ARCOUNT
  ]);
  const qTypeClass = Buffer.from([0x00, 0x0c, 0x00, 0x01]); // PTR, IN
  return Buffer.concat([header, ...nameBufs, Buffer.from([0x00]), qTypeClass]);
}

function extractReadableMdnsStrings(buf: Buffer): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c >= 32 && c <= 126) {
      cur += String.fromCharCode(c);
    } else {
      if (cur.length >= 3) out.push(cur);
      cur = "";
    }
  }
  if (cur.length >= 3) out.push(cur);
  return out;
}

export async function scanLocalNetworkMcus(): Promise<DiscoveredMcu[]> {
  const discoveredByIp = new Map<string, DiscoveredMcu>();

  // 1) mDNS UDP multicast query for _smarthome._tcp.local & _arduino._tcp.local
  await new Promise<void>((resolve) => {
    let finished = false;
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const done = () => {
      if (finished) return;
      finished = true;
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve();
    };
    const timer = setTimeout(done, 750);
    sock.on("error", () => {
      clearTimeout(timer);
      done();
    });
    sock.on("message", (msg, rinfo) => {
      const ip = rinfo.address;
      if (!ip || ip === "127.0.0.1") return;
      const strings = extractReadableMdnsStrings(msg);
      const joined = strings.join(" ");
      if (!/(smarthome|esp32|esp8266|arduino|pico|tasmota|esphome|wled|shelly)/i.test(joined)) return;
      const isEsp8266 = /esp8266/i.test(joined);
      const isS3 = /esp32-?s3/i.test(joined);
      const isC3 = /esp32-?c3/i.test(joined);
      const isC6 = /esp32-?c6/i.test(joined);
      const boardId = isEsp8266
        ? "esp8266-nodemcu"
        : isS3
          ? "esp32s3-devkitc-1"
          : isC3
            ? "esp32c3-supermini"
            : isC6
              ? "esp32c6-devkitc-1"
              : "esp32-devkit-30";
      const chip = isEsp8266 ? "ESP8266" : isS3 ? "ESP32-S3" : isC3 ? "ESP32-C3" : isC6 ? "ESP32-C6" : "ESP32";
      const label = strings.find((s) => /^[a-zA-Z0-9_-]{3,32}$/.test(s) && !/^(local|tcp|udp|smarthome|arduino|http)$/i.test(s)) || `WLAN-${chip} (${ip})`;
      discoveredByIp.set(ip, {
        id: `wifi:${ip}`,
        name: `${label} (${ip})`,
        board_id: boardId,
        chip,
        manufacturer: "WLAN / mDNS",
        architecture: "WLAN / IP",
        connection_type: "websocket",
        address: ip,
        source: "wifi",
        supported_protocols: ["wifi", "websocket", "mqtt", "http"],
      });
    });
    try {
      sock.bind(0, () => {
        try {
          sock.send(buildMdnsPtrQuery("_smarthome._tcp.local"), 5353, "224.0.0.251");
          sock.send(buildMdnsPtrQuery("_arduino._tcp.local"), 5353, "224.0.0.251");
          sock.send(buildMdnsPtrQuery("_http._tcp.local"), 5353, "224.0.0.251");
        } catch {
          clearTimeout(timer);
          done();
        }
      });
    } catch {
      clearTimeout(timer);
      done();
    }
  });

  // 2) Check ARP table (/proc/net/arp) for reachable hosts with common MCU WebSocket/OTA/HTTP ports
  const arpHosts: Array<{ ip: string; mac: string }> = [];
  try {
    if (fs.existsSync("/proc/net/arp")) {
      const lines = fs.readFileSync("/proc/net/arp", "utf8").split("\n").slice(1);
      for (const line of lines) {
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 4 && cols[2] !== "0x0" && /^(\d{1,3}\.){3}\d{1,3}$/.test(cols[0])) {
          const mac = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(cols[3]) ? cols[3].toUpperCase() : "";
          if (mac && mac !== "00:00:00:00:00:00" && !discoveredByIp.has(cols[0])) {
            arpHosts.push({ ip: cols[0], mac });
          }
        }
      }
    }
  } catch {
    // ignore /proc/net/arp errors
  }

  await Promise.all(
    arpHosts.slice(0, 24).map(async ({ ip, mac }) => {
      const p81 = await probeTcpEndpoint(ip, 81, 220);
      const p8266 = p81.reachable ? { reachable: false } : await probeTcpEndpoint(ip, 8266, 220);
      if (p81.reachable || p8266.reachable) {
        discoveredByIp.set(ip, {
          id: `wifi:${ip}`,
          name: `WLAN-Mikrocontroller (${ip})`,
          board_id: "esp32-devkit-30",
          chip: "ESP32 / ESP8266",
          manufacturer: "LAN / ARP",
          architecture: "WLAN / WebSocket",
          connection_type: "websocket",
          address: ip,
          mac,
          source: "wifi",
          supported_protocols: ["wifi", "websocket", "mqtt", "http"],
        });
      }
    }),
  );

  return Array.from(discoveredByIp.values());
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
