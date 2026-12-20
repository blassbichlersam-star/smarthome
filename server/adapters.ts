import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { promisify } from "node:util";
import { BleAdvert } from "./ble.js";
import { BleDataFormat, BleServiceConfig, ConnectionType, DeviceType, normalizeMac } from "./devices.js";
import { discoverSerialPorts } from "./ports.js";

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

export interface BluezGattAttribute {
  kind: "service" | "characteristic" | "descriptor";
  path: string;
  uuid: string;
  handle?: string;
  servicePath?: string;
  flags?: string[];
}

interface BluezCachedDevice {
  devPath?: string;
  attrs: BluezGattAttribute[];
  resolvedAt: number;
}

const bluezCache = new Map<string, BluezCachedDevice>();
const BLUEZ_CACHE_TTL_MS = 60 * 60 * 1000;
let bluezCacheMaxEntries = 5;

export function setBluezCacheMaxEntries(max: number): void {
  const clamped = Math.max(1, Math.min(50, Math.round(max || 5)));
  bluezCacheMaxEntries = clamped;
  while (bluezCache.size > bluezCacheMaxEntries) {
    const oldestKey = bluezCache.keys().next().value;
    if (oldestKey === undefined) break;
    bluezCache.delete(oldestKey);
  }
}

export function invalidateBleCache(address?: string): void {
  if (!address) {
    bluezCache.clear();
    return;
  }
  const norm = normalizeMac(address);
  if (norm) bluezCache.delete(norm);
  bluezCache.delete(address.trim());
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

function stripAnsi(text: string): string {
  return String(text || "")
    .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g, "")
    .replace(/\r/g, "");
}

export function expandUuid128(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase().replace(/^0x/, "");
  if (/^[0-9a-f]{4}$/.test(clean)) {
    return `0000${clean}-0000-1000-8000-00805f9b34fb`;
  }
  if (/^[0-9a-f]{8}$/.test(clean)) {
    return `${clean}-0000-1000-8000-00805f9b34fb`;
  }
  return clean;
}

const bleAdapterQueues = new Map<string, Promise<unknown>>();

export function enqueueBleAdapterOp<T>(adapterName: string, fn: () => Promise<T>): Promise<T> {
  const key = (adapterName || "default").trim() || "default";
  const prev = bleAdapterQueues.get(key) || Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tracked = run.finally(() => {
    if (bleAdapterQueues.get(key) === tracked) {
      bleAdapterQueues.delete(key);
    }
  });
  bleAdapterQueues.set(key, tracked);
  return run;
}

function resolveBluezAdapterName(adapterName = ""): string {
  const explicit = adapterName.trim();
  if (explicit) return explicit;
  const btDir = "/sys/class/bluetooth";
  try {
    if (!fs.existsSync(btDir)) return "hci0";
    const adapters = fs.readdirSync(btDir).filter((x) => /^hci\d+$/i.test(x)).sort();
    if (adapters.includes("hci0")) return "hci0";
    return adapters[0] || "hci0";
  } catch {
    return "hci0";
  }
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

function isDashMacName(name: string, address: string): boolean {
  const dash = address.replace(/:/g, "-").toUpperCase();
  return !name || name.toUpperCase() === dash || name.toUpperCase() === address.toUpperCase();
}

export function parseBluetoothctlScanOutput(out: string): BleAdvert[] {
  const map = new Map<string, BleAdvert>();
  const ensure = (rawAddr: string): BleAdvert => {
    const address = normalizeMac(rawAddr);
    let item = map.get(address);
    if (!item) {
      item = {
        address,
        name: address,
        rssi: -65,
        service_uuids: [],
      };
      map.set(address, item);
    }
    return item;
  };

  for (const rawLine of stripAnsi(out).split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("[DEL]")) continue;

    // [CHG] Device AA:BB:CC:DD:EE:FF <Property>: <Value>
    const chgMatch = line.match(/^\[CHG\]\s+Device\s+([0-9A-Fa-f:]{17})\s+(.*)$/);
    if (chgMatch) {
      const item = ensure(chgMatch[1]);
      const rest = (chgMatch[2] || "").trim();
      const rssiMatch = rest.match(/^RSSI:\s*(?:0x[0-9a-fA-F]+\s*\(\s*(-?\d+)\s*\)|(-?\d+))/i);
      if (rssiMatch) {
        const val = Number(rssiMatch[1] ?? rssiMatch[2]);
        if (Number.isFinite(val) && val < 0 && val > -128) item.rssi = val;
        continue;
      }
      const nameMatch = rest.match(/^(?:Name|Alias):\s*(.+)$/i);
      if (nameMatch) {
        const cand = nameMatch[1].trim();
        if (!isDashMacName(cand, item.address)) {
          item.name = cand;
        }
        continue;
      }
      const uuidMatch = rest.match(/^UUIDs?:\s*([0-9a-fA-F-]{4,36})/i);
      if (uuidMatch) {
        const exp = expandUuid128(uuidMatch[1]);
        if (!item.service_uuids) item.service_uuids = [];
        if (!item.service_uuids.includes(exp)) item.service_uuids.push(exp);
        continue;
      }
      continue;
    }

    // [NEW] Device AA:BB:CC:DD:EE:FF Name  OR  Device AA:BB:CC:DD:EE:FF Name
    const devMatch = line.match(/^(?:\[(?:NEW|OLD)\]\s+)?Device\s+([0-9A-Fa-f:]{17})\s*(.*)$/);
    if (devMatch) {
      const item = ensure(devMatch[1]);
      const candName = (devMatch[2] || "").trim();
      if (
        candName &&
        !/^(?:RSSI|TxPower|Class|Icon|Connected|Paired|Bonded|Trusted|Blocked|Modalias|ManufacturerData|ServiceData|UUIDs?):/i.test(
          candName,
        )
      ) {
        if (!isDashMacName(candName, item.address)) {
          item.name = candName;
        }
      }
    }
  }
  return Array.from(map.values());
}

export function parseBusctlDiscoveredDevices(rawJson: string, adapterName = ""): BleAdvert[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const objRoot = (parsed as { data?: unknown })?.data;
  const objectsMap: Record<string, Record<string, Record<string, { data?: unknown }>>> =
    Array.isArray(objRoot) && objRoot[0] && typeof objRoot[0] === "object"
      ? (objRoot[0] as Record<string, Record<string, Record<string, { data?: unknown }>>>)
      : objRoot && typeof objRoot === "object" && !Array.isArray(objRoot)
        ? (objRoot as Record<string, Record<string, Record<string, { data?: unknown }>>>)
        : {};

  const out: BleAdvert[] = [];
  for (const [objPath, ifaces] of Object.entries(objectsMap)) {
    const devPathMatch = objPath.match(/^\/org\/bluez\/([^/]+)\/dev_([0-9A-Fa-f_]{17})$/);
    if (!devPathMatch) continue;
    if (adapterName && devPathMatch[1] !== adapterName) continue;
    const dev1 = ifaces?.["org.bluez.Device1"];
    if (!dev1) continue;

    const rawAddr = String(dev1.Address?.data || devPathMatch[2].replace(/_/g, ":"));
    const address = normalizeMac(rawAddr);
    if (!address) continue;

    const rawName = String(dev1.Name?.data || dev1.Alias?.data || "").trim();
    const rssiRaw = Number(dev1.RSSI?.data);
    const rssi = Number.isFinite(rssiRaw) && rssiRaw < 0 && rssiRaw > -128 ? rssiRaw : -65;
    const uuidsRaw = Array.isArray(dev1.UUIDs?.data) ? dev1.UUIDs.data.map((u) => expandUuid128(String(u))) : [];

    let mfrData: Record<number, number[]> | undefined;
    if (dev1.ManufacturerData?.data && typeof dev1.ManufacturerData.data === "object") {
      const mObj = dev1.ManufacturerData.data as Record<string, { data?: unknown } | unknown>;
      for (const [k, v] of Object.entries(mObj)) {
        const cid = Number(k);
        const arr = Array.isArray((v as { data?: unknown })?.data)
          ? ((v as { data: unknown[] }).data as unknown[])
          : Array.isArray(v)
            ? (v as unknown[])
            : null;
        if (Number.isInteger(cid) && arr) {
          if (!mfrData) mfrData = {};
          mfrData[cid] = arr.map((b) => Number(b) & 0xff);
        }
      }
    }

    out.push({
      address,
      name: !isDashMacName(rawName, address) ? rawName : address,
      rssi,
      service_uuids: Array.from(new Set(uuidsRaw.filter(Boolean))),
      manufacturer_data: mfrData,
    });
  }
  return out;
}

function parseBluetoothctlDevices(out: string): BleAdvert[] {
  return parseBluetoothctlScanOutput(out);
}

export function parseBluetoothctlAttributes(raw: string): BluezGattAttribute[] {
  const lines = stripAnsi(raw).split("\n");
  const attrs: BluezGattAttribute[] = [];
  let current: Partial<BluezGattAttribute> | null = null;
  let lastServicePath = "";

  const flush = () => {
    if (current?.kind && current.path && current.uuid) {
      if (current.kind === "service") {
        lastServicePath = current.path;
      }
      attrs.push({
        kind: current.kind,
        path: current.path,
        uuid: expandUuid128(current.uuid),
        handle: current.handle,
        servicePath: current.kind === "characteristic" ? current.servicePath || lastServicePath : undefined,
        flags: current.flags,
      });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const svcMatch = line.match(/^(?:Primary\s+)?Service(?:\s*\(Handle\s*(0x[0-9a-fA-F]+)\))?/i);
    if (svcMatch && !line.startsWith("/")) {
      flush();
      current = { kind: "service", handle: svcMatch[1]?.toLowerCase() };
      continue;
    }
    const charMatch = line.match(/^Characteristic(?:\s*\(Handle\s*(0x[0-9a-fA-F]+)\))?/i);
    if (charMatch && !line.startsWith("/")) {
      flush();
      current = { kind: "characteristic", handle: charMatch[1]?.toLowerCase(), servicePath: lastServicePath };
      continue;
    }
    const descMatch = line.match(/^Descriptor(?:\s*\(Handle\s*(0x[0-9a-fA-F]+)\))?/i);
    if (descMatch && !line.startsWith("/")) {
      flush();
      current = { kind: "descriptor", handle: descMatch[1]?.toLowerCase() };
      continue;
    }

    if (!current) continue;
    if (line.startsWith("/org/bluez/")) {
      const pathToken = line.split(/\s+/)[0];
      current.path = pathToken;
      if (current.kind === "characteristic") {
        const svcMatchFromPath = pathToken.match(/^(\/org\/bluez\/[^/]+\/dev_[^/]+\/service[^/]+)\//);
        if (svcMatchFromPath) current.servicePath = svcMatchFromPath[1];
      }
      continue;
    }
    const uuidMatch = line.match(/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|(?:0x)?[0-9a-fA-F]{4})$/);
    if (uuidMatch && !current.uuid) {
      current.uuid = expandUuid128(uuidMatch[1]);
      continue;
    }
  }
  flush();
  return attrs;
}

export function parseBusctlManagedObjects(rawJson: string, btAddr: string): BluezGattAttribute[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const devSlug = `dev_${normalizeMac(btAddr).replace(/:/g, "_")}`;
  const objRoot = (parsed as { data?: unknown })?.data;
  const objectsMap: Record<string, Record<string, Record<string, { data?: unknown }>>> =
    Array.isArray(objRoot) && objRoot[0] && typeof objRoot[0] === "object"
      ? (objRoot[0] as Record<string, Record<string, Record<string, { data?: unknown }>>>)
      : objRoot && typeof objRoot === "object" && !Array.isArray(objRoot)
        ? (objRoot as Record<string, Record<string, Record<string, { data?: unknown }>>>)
        : {};

  const out: BluezGattAttribute[] = [];
  for (const [objPath, ifaces] of Object.entries(objectsMap)) {
    if (!objPath.includes(`/${devSlug}/`)) continue;
    const svc = ifaces?.["org.bluez.GattService1"];
    if (svc) {
      const uuid = String(svc.UUID?.data || "");
      if (uuid) {
        out.push({ kind: "service", path: objPath, uuid: expandUuid128(uuid) });
      }
    }
    const ch = ifaces?.["org.bluez.GattCharacteristic1"];
    if (ch) {
      const uuid = String(ch.UUID?.data || "");
      const servicePath = ch.Service?.data ? String(ch.Service.data) : undefined;
      const flags = Array.isArray(ch.Flags?.data) ? ch.Flags.data.map((f) => String(f).toLowerCase()) : [];
      if (uuid) {
        out.push({
          kind: "characteristic",
          path: objPath,
          uuid: expandUuid128(uuid),
          servicePath,
          flags,
        });
      }
    }
  }
  return out;
}

export function pickMatchingBluezCharacteristic(
  attrs: BluezGattAttribute[],
  serviceUuid?: string,
  charUuid?: string,
): BluezGattAttribute | undefined {
  const chars = attrs.filter((a) => a.kind === "characteristic");
  if (!chars.length) return undefined;

  const targetChar = charUuid ? expandUuid128(charUuid) : "";
  const targetSvc = serviceUuid ? expandUuid128(serviceUuid) : "";
  const matchedServices = targetSvc
    ? new Set(attrs.filter((a) => a.kind === "service" && a.uuid === targetSvc).map((a) => a.path))
    : new Set<string>();

  if (targetChar) {
    if (matchedServices.size > 0) {
      const exactInSvc = chars.find(
        (c) => c.uuid === targetChar && c.servicePath && matchedServices.has(c.servicePath),
      );
      if (exactInSvc) return exactInSvc;
    }
    const exact = chars.find((c) => c.uuid === targetChar);
    if (exact) return exact;
  }

  const isWritable = (c: BluezGattAttribute) =>
    !c.flags ||
    c.flags.length === 0 ||
    c.flags.includes("write-without-response") ||
    c.flags.includes("write");

  if (matchedServices.size > 0) {
    const inSvcWritable = chars.find((c) => c.servicePath && matchedServices.has(c.servicePath) && isWritable(c));
    if (inSvcWritable) return inSvcWritable;
    const inSvcAny = chars.find((c) => c.servicePath && matchedServices.has(c.servicePath));
    if (inSvcAny) return inSvcAny;
  }

  // Fallback: avoid standard GAP/GATT/DeviceInformation services (0x1800, 0x1801, 0x180a)
  const stdGapUuids = new Set([
    "00001800-0000-1000-8000-00805f9b34fb",
    "00001801-0000-1000-8000-00805f9b34fb",
    "0000180a-0000-1000-8000-00805f9b34fb",
  ]);
  const nonStdPaths = new Set(attrs.filter((a) => a.kind === "service" && !stdGapUuids.has(a.uuid)).map((a) => a.path));
  const customWritable = chars.find((c) => (!c.servicePath || nonStdPaths.has(c.servicePath)) && isWritable(c));
  return customWritable || chars.find(isWritable) || chars[0];
}

export function parseBluezReadOutput(raw: string): string | null {
  const clean = stripAnsi(raw).trim();
  if (!clean) return null;

  // 1) busctl --json=short output: {"type":"ay","data":[51,1,1,...]}
  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as { data?: unknown };
      if (Array.isArray(parsed.data)) {
        return parsed.data.map((n) => (Number(n) & 0xff).toString(16).padStart(2, "0")).join(" ");
      }
    } catch {
      // fall through
    }
  }

  // 2) busctl text output: ay 3 51 1 1  OR  ay 3 0x33 0x01 0x01
  const busctlMatch = clean.match(/^ay\s+\d+\s+(.+)$/i);
  if (busctlMatch) {
    const tokens = busctlMatch[1].trim().split(/\s+/);
    const bytes = tokens
      .map((t) => (t.toLowerCase().startsWith("0x") ? Number.parseInt(t, 16) : Number.parseInt(t, 10)))
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
    if (bytes.length > 0) {
      return bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    }
  }

  // 3) gdbus output: ([byte 0x33, 0x01],) or ([0x33, 0x01],)
  const gdbusMatch = clean.match(/\(\s*\[([^\]]*)\]/);
  if (gdbusMatch) {
    const tokens = gdbusMatch[1]
      .replace(/byte\s+/gi, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const bytes = tokens
      .map((t) => (t.toLowerCase().startsWith("0x") ? Number.parseInt(t, 16) : Number.parseInt(t, 10)))
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
    if (bytes.length > 0) {
      return bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    }
  }

  // 4) bluetoothctl gatt read output: Value: \n 33 01 01 ... OR [0x33, ...]
  const hexPairs = clean.match(/\b[0-9a-fA-F]{2}\b/g);
  if (hexPairs && hexPairs.length > 0 && /Value:/i.test(clean)) {
    const afterValue = clean.split(/Value:/i).pop() || "";
    const valPairs = afterValue.match(/\b[0-9a-fA-F]{2}\b/g);
    if (valPairs && valPairs.length > 0) {
      return valPairs.map((b) => b.toLowerCase()).join(" ");
    }
  }

  return null;
}

async function runBluetoothctlScript(
  commands: string[],
  timeoutMs = 3000,
): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let finished = false;

    const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
    const done = (timedOut: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(quitTimer);
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve({ stdout: stripAnsi(stdout), stderr: stripAnsi(stderr), timedOut });
    };

    const MAX_BT_OUTPUT_BYTES = 4 * 1024 * 1024;
    const timer = setTimeout(() => done(true), timeoutMs);
    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_BT_OUTPUT_BYTES) {
        stdout += d.toString().slice(0, MAX_BT_OUTPUT_BYTES - stdout.length);
      }
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < MAX_BT_OUTPUT_BYTES) {
        stderr += d.toString().slice(0, MAX_BT_OUTPUT_BYTES - stderr.length);
      }
    });
    child.on("error", (err) => {
      stderr += err.message || "bluetoothctl spawn error";
      done(false);
    });
    child.on("close", () => done(false));

    let delay = 35;
    for (const cmd of commands) {
      setTimeout(() => {
        if (!finished && child.stdin.writable) {
          child.stdin.write(`${cmd}\n`);
        }
      }, delay);
      delay += 55;
    }

    const quitTimer = setTimeout(() => {
      if (!finished && child.stdin.writable) {
        child.stdin.write("quit\n");
      }
    }, delay + 160);
  });
}

function deriveDevPathFromAttrs(attrs: BluezGattAttribute[]): string | undefined {
  for (const a of attrs) {
    const m = a.path.match(/^(\/org\/bluez\/[^/]+\/dev_[^/]+)\//);
    if (m) return m[1];
  }
  return undefined;
}

function parseBusctlPropertyValue(raw: string): string {
  const clean = stripAnsi(raw).trim();
  // e.g. `s "00010203-0405-0607-0809-0a0b0c0d2b11"` or `b true`
  const strMatch = clean.match(/^[so]\s+"([^"]*)"$/);
  if (strMatch) return strMatch[1];
  const boolMatch = clean.match(/^b\s+(true|false)$/i);
  if (boolMatch) return boolMatch[1].toLowerCase();
  return clean;
}

function parseBusctlStringArray(raw: string): string[] {
  const clean = stripAnsi(raw).trim();
  const matches = Array.from(clean.matchAll(/"([^"]+)"/g));
  return matches.map((m) => m[1].toLowerCase());
}

async function resolveBluezCharacteristic(
  btAddr: string,
  serviceUuid: string,
  charUuid: string,
  opts?: { forceRefresh?: boolean },
): Promise<{ attr?: BluezGattAttribute; attrsCount: number }> {
  const cached = bluezCache.get(btAddr);
  if (!opts?.forceRefresh && cached && cached.attrs.length > 0 && Date.now() - cached.resolvedAt < BLUEZ_CACHE_TTL_MS) {
    return {
      attr: pickMatchingBluezCharacteristic(cached.attrs, serviceUuid, charUuid),
      attrsCount: cached.attrs.length,
    };
  }

  const saveAndPick = (attrs: BluezGattAttribute[]) => {
    const devPath = deriveDevPathFromAttrs(attrs) || cached?.devPath;
    if (!bluezCache.has(btAddr)) {
      while (bluezCache.size >= bluezCacheMaxEntries) {
        const oldestKey = bluezCache.keys().next().value;
        if (oldestKey === undefined) break;
        bluezCache.delete(oldestKey);
      }
    }
    bluezCache.set(btAddr, { devPath, attrs, resolvedAt: Date.now() });
    return {
      attr: pickMatchingBluezCharacteristic(attrs, serviceUuid, charUuid),
      attrsCount: attrs.length,
    };
  };

  // 1) Fast path: query BlueZ ObjectManager via busctl --json=short
  try {
    const { stdout } = await execFileAsync(
      "busctl",
      ["--json=short", "call", "org.bluez", "/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects"],
      { timeout: 3000, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    );
    const attrs = parseBusctlManagedObjects(stdout, btAddr);
    if (attrs.length > 0) return saveAndPick(attrs);
  } catch {
    // busctl --json=short not supported on older systemd -> try busctl tree --list
  }

  // 2) Secondary fast path: busctl tree --list + get-property (works on older systemd)
  try {
    const devSlug = `dev_${normalizeMac(btAddr).replace(/:/g, "_")}`;
    const { stdout: treeOut } = await execFileAsync("busctl", ["tree", "--list", "org.bluez"], {
      timeout: 2500,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });
    const paths = stripAnsi(treeOut)
      .split("\n")
      .map((l) => l.trim())
      .filter((p) => p.includes(`/${devSlug}/`));
    const svcPaths = paths.filter((p) => /\/service[^/]+$/.test(p));
    const charPaths = paths.filter((p) => /\/service[^/]+\/char[^/]+$/.test(p));

    if (charPaths.length > 0) {
      const attrs: BluezGattAttribute[] = [];
      await Promise.all([
        ...svcPaths.map(async (p) => {
          try {
            const { stdout } = await execFileAsync(
              "busctl",
              ["get-property", "org.bluez", p, "org.bluez.GattService1", "UUID"],
              { timeout: 1200, encoding: "utf8" },
            );
            const uuid = parseBusctlPropertyValue(stdout);
            if (uuid) attrs.push({ kind: "service", path: p, uuid: expandUuid128(uuid) });
          } catch {
            // ignore
          }
        }),
        ...charPaths.map(async (p) => {
          try {
            const [{ stdout: uuidOut }, { stdout: flagsOut }] = await Promise.all([
              execFileAsync("busctl", ["get-property", "org.bluez", p, "org.bluez.GattCharacteristic1", "UUID"], {
                timeout: 1200,
                encoding: "utf8",
              }),
              execFileAsync("busctl", ["get-property", "org.bluez", p, "org.bluez.GattCharacteristic1", "Flags"], {
                timeout: 1200,
                encoding: "utf8",
              }).catch(() => ({ stdout: "" })),
            ]);
            const uuid = parseBusctlPropertyValue(uuidOut);
            const servicePath = p.replace(/\/char[^/]+$/, "");
            const flags = parseBusctlStringArray(flagsOut);
            if (uuid) {
              attrs.push({
                kind: "characteristic",
                path: p,
                uuid: expandUuid128(uuid),
                servicePath,
                flags,
              });
            }
          } catch {
            // ignore
          }
        }),
      ]);
      if (attrs.length > 0) return saveAndPick(attrs);
    }
  } catch {
    // busctl not present -> fallback to bluetoothctl
  }

  // 3) Fallback: bluetoothctl menu gatt list-attributes
  const btOut = await runBluetoothctlScript([`select ${btAddr}`, "menu gatt", `list-attributes ${btAddr}`], 3200);
  let attrs = parseBluetoothctlAttributes(btOut.stdout);
  if (attrs.length === 0) {
    const btFallback = await runBluetoothctlScript(["menu gatt", "list-attributes"], 3000);
    const devSlug = `dev_${normalizeMac(btAddr).replace(/:/g, "_")}`;
    attrs = parseBluetoothctlAttributes(btFallback.stdout).filter((a) => a.path.includes(`/${devSlug}/`));
  }
  if (attrs.length === 0) return { attrsCount: 0 };

  const picked = pickMatchingBluezCharacteristic(attrs, serviceUuid, charUuid);
  if (picked && (!picked.flags || picked.flags.length === 0)) {
    try {
      const { stdout } = await execFileAsync(
        "busctl",
        ["get-property", "org.bluez", picked.path, "org.bluez.GattCharacteristic1", "Flags"],
        { timeout: 1200, encoding: "utf8" },
      );
      const parsedFlags = parseBusctlStringArray(stdout);
      if (parsedFlags.length > 0) picked.flags = parsedFlags;
    } catch {
      // ignore if flags property read fails
    }
  }
  return saveAndPick(attrs);
}

export function formatBluezError(err: unknown, fallback: string): { code: string; error: string } {
  const raw = err instanceof Error ? stripAnsi(err.message) : String(err || fallback);
  const stdout =
    err && typeof err === "object" && "stdout" in err && typeof (err as { stdout?: unknown }).stdout === "string"
      ? stripAnsi((err as { stdout: string }).stdout)
      : "";
  const stderr =
    err && typeof err === "object" && "stderr" in err && typeof (err as { stderr?: unknown }).stderr === "string"
      ? stripAnsi((err as { stderr: string }).stderr)
      : "";
  const cleanedRaw = raw.replace(/^Command failed:\s*[^\n]*\n?/i, "").trim();
  const combined = `${cleanedRaw} ${stdout} ${stderr} ${raw}`.trim();

  if (/AlreadyConnected|already connected/i.test(combined)) {
    return { code: "ALREADY_CONNECTED", error: "BLE-Gerät ist bereits verbunden." };
  }
  if (/le-connection-abort|Software caused connection abort|ConnectionAttemptFailed/i.test(combined)) {
    return {
      code: "BLE_CONNECT_FAILED",
      error:
        "BLE-Verbindung wurde während des Aufbaus abgebrochen (le-connection-abort). Prüfe, ob eine andere App (z. B. Handy-App) noch verbunden ist, oder versuche es erneut.",
    };
  }
  if (/br-connection-page-timeout|page[- ]timeout/i.test(combined)) {
    return {
      code: "TIMEOUT",
      error:
        "BLE-Gerät antwortet nicht (Page-Timeout) – Stromversorgung/Reichweite prüfen oder per Bluetooth-LE-Scan neu suchen.",
    };
  }
  if (/br-connection-create-socket|br-connection-canceled|Input\/output error/i.test(combined)) {
    return {
      code: "BLE_CONNECT_FAILED",
      error:
        "Bluetooth-LE-Verbindungsaufbau fehlgeschlagen (Adapter-Socket/I/O). Falls ein Scan aktiv war, kurz warten und erneut verbinden.",
    };
  }
  if (/Device\s+\S+\s+not available|NotAvailable|No such device/i.test(combined)) {
    return {
      code: "NOT_IN_RANGE",
      error: "BLE-Gerät aktuell nicht in Reichweite oder nicht per LE-Scan gefunden.",
    };
  }
  if (/UnknownObject|DoesNotExist|UnknownInterface/i.test(combined)) {
    return { code: "STALE_PATH", error: "BlueZ-Objektpfad veraltet – erneute Auflösung erforderlich." };
  }
  if (/NotConnected|not connected/i.test(combined)) {
    return { code: "DISCONNECTED", error: "BLE-Verbindung getrennt oder Gerät nicht verbunden." };
  }
  if (/InProgress|in progress/i.test(combined)) {
    return { code: "BLE_BUSY", error: "Bluetooth-Adapter beschäftigt (InProgress) – erneuter Versuch erforderlich." };
  }
  if (/timed?\s*out|timeout/i.test(combined)) {
    return { code: "TIMEOUT", error: "BLE-GATT Zeitüberschreitung." };
  }
  if (/NotPermitted|NotAuthorized|AccessDenied/i.test(combined)) {
    return { code: "BLE_PERMISSION", error: "GATT-Zugriff nicht erlaubt (Bluetooth-/D-Bus-Berechtigung prüfen)." };
  }
  if (/NotReady|org\.bluez\.Error\.NotReady/i.test(combined)) {
    return { code: "NO_BLE_ADAPTER", error: "Bluetooth-Adapter ist deaktiviert oder nicht bereit." };
  }
  const detailText = [stderr.trim(), stdout.trim(), cleanedRaw].find((s) => s.length > 0 && !/^Command failed:/i.test(s));
  return { code: "BLE_WRITE_FAILED", error: detailText || fallback };
}

export function shouldRetryBleConnect(code?: string | null): boolean {
  return (
    code === "BLE_CONNECT_FAILED" ||
    code === "BLE_BUSY" ||
    code === "TIMEOUT" ||
    code === "STALE_PATH" ||
    code === "DISCONNECTED" ||
    code === "BLE_WRITE_FAILED"
  );
}

export function scanRealBluetooth(adapterName = ""): HardwareScanResult<BleAdvert> {
  const adapter = checkBluetoothAdapter(adapterName);
  if (!adapter.available) {
    return { available: false, reason: adapter.reason, items: [] };
  }
  try {
    const out = execFileSync("bluetoothctl", ["devices"], {
      timeout: 2500,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
    return { available: true, items: parseBluetoothctlDevices(out) };
  } catch {
    return {
      available: false,
      reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist nicht aktiv oder Berechtigung fehlt.",
      items: [],
    };
  }
}

function mergeBleAdverts(...lists: BleAdvert[][]): BleAdvert[] {
  const merged = new Map<string, BleAdvert>();
  for (const list of lists) {
    for (const item of list) {
      const addr = normalizeMac(item.address);
      if (!addr) continue;
      const existing = merged.get(addr);
      if (!existing) {
        merged.set(addr, {
          address: addr,
          name: item.name || addr,
          rssi: item.rssi ?? -65,
          service_uuids: [...(item.service_uuids || [])],
          manufacturer_data: item.manufacturer_data,
          services: item.services,
        });
        continue;
      }
      if (item.name && isDashMacName(existing.name || "", addr) && !isDashMacName(item.name, addr)) {
        existing.name = item.name;
      }
      if (typeof item.rssi === "number" && item.rssi !== -65) {
        existing.rssi = item.rssi;
      }
      if (item.service_uuids?.length) {
        const set = new Set([...(existing.service_uuids || []), ...item.service_uuids]);
        existing.service_uuids = Array.from(set);
      }
      if (!existing.manufacturer_data && item.manufacturer_data) {
        existing.manufacturer_data = item.manufacturer_data;
      }
    }
  }
  return Array.from(merged.values());
}

async function runActiveBleScanSession(durationSec: number): Promise<string> {
  return new Promise((resolve) => {
    let stdout = "";
    let finished = false;
    const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
    const timers: NodeJS.Timeout[] = [];

    const finish = () => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve(stripAnsi(stdout));
    };

    const MAX_BT_OUTPUT_BYTES = 4 * 1024 * 1024;
    child.stdout.on("data", (d) => {
      if (stdout.length < MAX_BT_OUTPUT_BYTES) {
        stdout += d.toString().slice(0, MAX_BT_OUTPUT_BYTES - stdout.length);
      }
    });
    child.on("error", () => finish());
    child.on("close", () => finish());

    const sendCmd = (delayMs: number, cmd: string) => {
      const t = setTimeout(() => {
        if (!finished && child.stdin.writable) {
          child.stdin.write(`${cmd}\n`);
        }
      }, delayMs);
      timers.push(t);
    };

    // Clear restrictive scan filters, focus on LE transport, allow all adverts, then scan
    sendCmd(40, "menu scan");
    sendCmd(90, "clear");
    sendCmd(140, "transport le");
    sendCmd(190, "duplicate-data on");
    sendCmd(240, "back");
    sendCmd(300, "scan on");

    const scanEndMs = 300 + durationSec * 1000;
    sendCmd(scanEndMs, "scan off");
    sendCmd(scanEndMs + 150, "devices");
    sendCmd(scanEndMs + 450, "quit");
    timers.push(setTimeout(() => finish(), scanEndMs + 1500));
  });
}

export async function scanRealBluetoothAsync(adapterName = "", durationSec = 6): Promise<HardwareScanResult<BleAdvert>> {
  const adapter = checkBluetoothAdapter(adapterName);
  if (!adapter.available) {
    return { available: false, reason: adapter.reason, items: [] };
  }
  const clampedSec = Math.max(2, Math.min(30, Math.round(durationSec || 6)));
  return enqueueBleAdapterOp(adapterName, async () => {
    try {
      const liveScanOut = await runActiveBleScanSession(clampedSec).catch(() => "");
      await stopBluezDiscovery(adapterName).catch(() => {});
      const [{ stdout: devicesOut }, busctlOut] = await Promise.all([
        execFileAsync("bluetoothctl", ["devices"], {
          timeout: 3000,
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
        }).catch(() => ({ stdout: "" })),
        execFileAsync(
          "busctl",
          ["--json=short", "call", "org.bluez", "/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects"],
          { timeout: 3500, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
        )
          .then((r) => r.stdout)
          .catch(() => ""),
      ]);

      const busctlItems = busctlOut ? parseBusctlDiscoveredDevices(busctlOut, adapterName) : [];
      const ctlItems = parseBluetoothctlScanOutput(`${liveScanOut}\n${devicesOut}`);
      return {
        available: true,
        items: mergeBleAdverts(ctlItems, busctlItems),
      };
    } catch {
      return {
        available: false,
        reason: "Bluetooth-Dienst (bluez/bluetoothctl) ist nicht aktiv oder Berechtigung fehlt.",
        items: [],
      };
    }
  });
}

export function disconnectBleDevice(isTestInstance: boolean, address: string): void {
  const cleanAddr = normalizeMac(address) || address.trim();
  if (!cleanAddr) return;
  invalidateBleCache(cleanAddr);
  if (isTestInstance) {
    const periph = findTestBlePeripheral(cleanAddr);
    if (periph) {
      periph.connected = false;
    }
    return;
  }
  const adapter = checkBluetoothAdapter();
  if (!adapter.available) return;
  enqueueBleAdapterOp("", async () => {
    try {
      await execFileAsync("bluetoothctl", ["disconnect", cleanAddr], { timeout: 3000, encoding: "utf8" });
    } catch {
      // Ignore if already disconnected or not known to BlueZ
    }
  }).catch(() => {});
}

export function scanRealSerialPorts(): HardwareScanResult<DiscoveredMcu> {
  const res = discoverSerialPorts();
  const items: DiscoveredMcu[] = res.ports.map((p) => ({
    id: `serial:${p.port}`,
    name: p.name,
    board_id: p.board_id,
    chip: p.chip,
    manufacturer: p.manufacturer,
    architecture: p.family === "arduino" ? "Arduino / AVR" : p.family === "rp2040" ? "RP2040 / Pico" : "ESP32 / Seriell",
    connection_type: p.connection_type,
    address: p.port,
    source: p.connection_type === "usb" ? "usb" : "serial",
    supported_protocols: ["usb", "serial", "gpio", "uart"],
  }));
  return {
    available: items.length > 0,
    reason: res.reason,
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

async function readBluezDeviceFlagsViaBusctl(devPath: string): Promise<{ exists: boolean; connected: boolean; servicesResolved: boolean }> {
  try {
    const [{ stdout: connOut }, { stdout: svcOut }] = await Promise.all([
      execFileAsync("busctl", ["get-property", "org.bluez", devPath, "org.bluez.Device1", "Connected"], {
        timeout: 1200,
        encoding: "utf8",
      }),
      execFileAsync("busctl", ["get-property", "org.bluez", devPath, "org.bluez.Device1", "ServicesResolved"], {
        timeout: 1200,
        encoding: "utf8",
      }).catch(() => ({ stdout: "b false" })),
    ]);
    return {
      exists: true,
      connected: parseBusctlPropertyValue(connOut) === "true",
      servicesResolved: parseBusctlPropertyValue(svcOut) === "true",
    };
  } catch {
    return { exists: false, connected: false, servicesResolved: false };
  }
}

async function stopBluezDiscovery(adapterName: string): Promise<void> {
  const adapter = resolveBluezAdapterName(adapterName);
  try {
    await execFileAsync("busctl", ["call", "org.bluez", `/org/bluez/${adapter}`, "org.bluez.Adapter1", "StopDiscovery"], {
      timeout: 1200,
      encoding: "utf8",
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      await runBluetoothctlScript(["scan off"], 1200).catch(() => {});
    }
  }
}

async function discoverSingleBleDeviceLe(btAddr: string, durationSec = 3): Promise<string> {
  const clamped = Math.max(2, Math.min(8, durationSec));
  const targetNorm = normalizeMac(btAddr) || btAddr.toUpperCase();
  return new Promise((resolve) => {
    let stdout = "";
    let finished = false;
    const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
    const timers: NodeJS.Timeout[] = [];

    const finish = () => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve(stripAnsi(stdout));
    };

    const MAX_BT_OUTPUT_BYTES = 4 * 1024 * 1024;
    let sawTarget = false;
    child.stdout.on("data", (d) => {
      const chunk = d.toString();
      if (stdout.length < MAX_BT_OUTPUT_BYTES) {
        stdout += chunk.slice(0, MAX_BT_OUTPUT_BYTES - stdout.length);
      }
      if (!sawTarget && stripAnsi(chunk).toUpperCase().includes(targetNorm)) {
        sawTarget = true;
      }
    });
    child.on("error", () => finish());
    child.on("close", () => finish());

    const sendCmd = (delayMs: number, cmd: string) => {
      timers.push(
        setTimeout(() => {
          if (!finished && child.stdin.writable) {
            child.stdin.write(`${cmd}\n`);
          }
        }, delayMs),
      );
    };

    sendCmd(35, "menu scan");
    sendCmd(80, "clear");
    sendCmd(125, "transport le");
    sendCmd(170, "duplicate-data on");
    sendCmd(215, "back");
    sendCmd(270, "scan on");

    const scanEndMs = 270 + Math.round(clamped * 1000);
    sendCmd(scanEndMs, "scan off");
    sendCmd(scanEndMs + 140, `info ${btAddr}`);
    sendCmd(scanEndMs + 320, "quit");
    timers.push(setTimeout(() => finish(), scanEndMs + 1200));
  });
}

async function findBluezDevicePath(btAddr: string, adapterName = ""): Promise<string> {
  const cached = bluezCache.get(btAddr)?.devPath;
  if (cached) return cached;
  const resolved = resolveBluezAdapterName(adapterName);
  const directPath = `/org/bluez/${resolved}/dev_${btAddr.replace(/:/g, "_")}`;
  const flags = await readBluezDeviceFlagsViaBusctl(directPath);
  if (flags.exists) return directPath;

  try {
    const devSlug = `dev_${btAddr.replace(/:/g, "_")}`;
    const { stdout } = await execFileAsync("busctl", ["tree", "--list", "org.bluez"], {
      timeout: 1800,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const matched = stripAnsi(stdout)
      .split("\n")
      .map((l) => l.trim())
      .find((p) => new RegExp(`^/org/bluez/[^/]+/${devSlug}$`).test(p));
    if (matched) return matched;
  } catch {
    // ignore if busctl tree unavailable
  }
  return directPath;
}

async function ensureBleConnectionUnlocked(
  address: string,
  adapterName = "",
): Promise<{ ok: boolean; reconnected?: boolean; rssi?: number; services?: BleServiceConfig[]; error?: string; code?: string }> {
  const adapter = checkBluetoothAdapter(adapterName);
  if (!adapter.available) {
    return {
      ok: false,
      code: "NO_BLE_ADAPTER",
      error: adapter.reason || "Kein Bluetooth-Adapter verfügbar.",
    };
  }
    const resolvedAdapter = resolveBluezAdapterName(adapterName);
    const btAddr = normalizeMac(address) || address.trim();
    let devPath = await findBluezDevicePath(btAddr, resolvedAdapter);

    // Ultra-fast D-Bus property check (<15ms when already connected)
    const fast = await readBluezDeviceFlagsViaBusctl(devPath);
    if (fast.exists && fast.connected && fast.servicesResolved) {
      return { ok: true, reconnected: false };
    }

    const readInfo = async (): Promise<string | null> => {
      try {
        const { stdout } = await execFileAsync("bluetoothctl", ["info", btAddr], { timeout: 2500, encoding: "utf8" });
        return stripAnsi(stdout);
      } catch {
        return null;
      }
    };

    const waitServicesResolved = async (reconnected: boolean): Promise<boolean> => {
      for (let i = 0; i < 16; i++) {
        const check = await readBluezDeviceFlagsViaBusctl(devPath);
        if (check.connected && check.servicesResolved) {
          return true;
        }
        const latest = !check.exists ? await readInfo() : null;
        if (latest && /Connected:\s*yes/i.test(latest) && /ServicesResolved:\s*yes/i.test(latest)) {
          return true;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      const finalCheck = await readBluezDeviceFlagsViaBusctl(devPath);
      if (finalCheck.connected) return true;
      const finalInfo = await readInfo();
      return Boolean(finalInfo && /Connected:\s*yes/i.test(finalInfo) && reconnected !== undefined);
    };

    if (fast.exists && fast.connected) {
      if (await waitServicesResolved(false)) {
        return { ok: true, reconnected: false };
      }
    }

    // Check if device exists in BlueZ; if not, run an LE-only discovery scan (avoids BR/EDR page-timeout)
    let info = fast.exists ? null : await readInfo();
    if (!fast.exists && (!info || /Device\s+\S+\s+not available/i.test(info))) {
      await stopBluezDiscovery(resolvedAdapter);
      await discoverSingleBleDeviceLe(btAddr, 3);
      devPath = await findBluezDevicePath(btAddr, resolvedAdapter);
      const afterScanFlags = await readBluezDeviceFlagsViaBusctl(devPath);
      if (!afterScanFlags.exists) {
        info = await readInfo();
        if (!info || /Device\s+\S+\s+not available/i.test(info)) {
          return {
            ok: false,
            code: "NOT_IN_RANGE",
            error: `BLE-Gerät ${btAddr} ist aktuell nicht in Reichweite oder unbekannt.`,
          };
        }
      }
    }

    let lastMappedError: { code: string; error: string } = {
      code: "BLE_CONNECT_FAILED",
      error: `BLE-Verbindung zu ${btAddr} fehlgeschlagen.`,
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      await stopBluezDiscovery(resolvedAdapter);
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 320));
      }

      // 1) Try D-Bus org.bluez.Device1.Connect when device object is known to BlueZ
      const flagsBefore = await readBluezDeviceFlagsViaBusctl(devPath);
      if (flagsBefore.exists && flagsBefore.connected) {
        if (await waitServicesResolved(false)) {
          return { ok: true, reconnected: false };
        }
      }
      if (flagsBefore.exists) {
        try {
          await execFileAsync("busctl", ["call", "org.bluez", devPath, "org.bluez.Device1", "Connect"], {
            timeout: 7000,
            encoding: "utf8",
          });
          if (await waitServicesResolved(true)) {
            return { ok: true, reconnected: true };
          }
        } catch (err) {
          const mapped = formatBluezError(err, `BLE-Verbindung zu ${btAddr} fehlgeschlagen.`);
          if (mapped.code === "ALREADY_CONNECTED") {
            return { ok: true, reconnected: false };
          }
          lastMappedError = {
            code: mapped.code === "BLE_WRITE_FAILED" ? "BLE_CONNECT_FAILED" : mapped.code,
            error: mapped.error,
          };
        }
      }

      // 2) Fallback / primary CLI path: bluetoothctl connect <MAC>
      const latestInfo = await readInfo();
      if (latestInfo && /Connected:\s*yes/i.test(latestInfo)) {
        if (await waitServicesResolved(false)) {
          return { ok: true, reconnected: false };
        }
      }

      try {
        await execFileAsync("bluetoothctl", ["connect", btAddr], { timeout: 8000, encoding: "utf8" });
        if (await waitServicesResolved(true)) {
          return { ok: true, reconnected: true };
        }
      } catch (err) {
        const mapped = formatBluezError(err, `BLE-Verbindung zu ${btAddr} fehlgeschlagen.`);
        if (mapped.code === "ALREADY_CONNECTED") {
          return { ok: true, reconnected: false };
        }
        // Check if BlueZ actually completed connection despite non-zero exit
        const postInfo = await readInfo();
        if (postInfo && /Connected:\s*yes/i.test(postInfo)) {
          return { ok: true, reconnected: true };
        }
        lastMappedError = {
          code: mapped.code === "BLE_WRITE_FAILED" ? "BLE_CONNECT_FAILED" : mapped.code,
          error: mapped.error,
        };
      }

      if (attempt === 0 && shouldRetryBleConnect(lastMappedError.code)) {
        // Refresh LE advertisement & AddressType before retry if timeout/not-in-range/stale occurred
        if (
          lastMappedError.code === "TIMEOUT" ||
          lastMappedError.code === "STALE_PATH" ||
          lastMappedError.code === "BLE_CONNECT_FAILED"
        ) {
          await discoverSingleBleDeviceLe(btAddr, 2.5);
          devPath = await findBluezDevicePath(btAddr, resolvedAdapter);
        }
        continue;
      }
      break;
    }

  return {
    ok: false,
    code: lastMappedError.code,
    error: lastMappedError.error,
  };
}

export async function ensureBleConnection(
  isTestInstance: boolean,
  address: string,
  adapterName = "",
): Promise<{ ok: boolean; reconnected?: boolean; rssi?: number; services?: BleServiceConfig[]; error?: string; code?: string }> {
  if (!isTestInstance) {
    return enqueueBleAdapterOp(adapterName, () => ensureBleConnectionUnlocked(address, adapterName));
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

export async function enableBleNotifications(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
  adapterName = "",
): Promise<{ ok: boolean; subscribed: boolean; error?: string }> {
  if (isTestInstance) {
    const periph = findTestBlePeripheral(address);
    return { ok: Boolean(periph && periph.fault_mode !== "disconnect"), subscribed: Boolean(periph) };
  }
  return enqueueBleAdapterOp(adapterName, async () => {
    const btAddr = normalizeMac(address) || address.trim();
    const resolved = await resolveBluezCharacteristic(btAddr, serviceUuid, charUuid);
    if (!resolved.attr) {
      return { ok: false, subscribed: false, error: "Notify-Characteristic nicht gefunden." };
    }
    try {
      await execFileAsync(
        "busctl",
        ["call", "org.bluez", resolved.attr.path, "org.bluez.GattCharacteristic1", "StartNotify"],
        { timeout: 2500, encoding: "utf8" },
      );
      return { ok: true, subscribed: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/Already notifying|NotPermitted/i.test(msg)) {
        return { ok: /Already notifying/i.test(msg), subscribed: /Already notifying/i.test(msg), error: msg };
      }
      return { ok: false, subscribed: false, error: msg };
    }
  });
}

export async function readBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
  adapterName = "",
): Promise<{ ok: boolean; hex?: string; error?: string; code?: string }> {
  if (!isTestInstance) {
    return enqueueBleAdapterOp(adapterName, async () => {
      const conn = await ensureBleConnectionUnlocked(address, adapterName);
      if (!conn.ok) return { ok: false, error: conn.error, code: conn.code };

      const btAddr = normalizeMac(address) || address.trim();
      const resolved = await resolveBluezCharacteristic(btAddr, serviceUuid, charUuid);
    if (!resolved.attr) {
      return {
        ok: false,
        code: "CHAR_NOT_FOUND",
        error: `GATT-Characteristic (${charUuid || serviceUuid || "unbekannt"}) auf ${btAddr} nicht gefunden.`,
      };
    }

    const charPath = resolved.attr.path;

    // 1) Try busctl --json=short ReadValue
    try {
      const { stdout } = await execFileAsync(
        "busctl",
        ["--json=short", "call", "org.bluez", charPath, "org.bluez.GattCharacteristic1", "ReadValue", "a{sv}", "0"],
        { timeout: 4000, encoding: "utf8" },
      );
      const parsedHex = parseBluezReadOutput(stdout);
      if (parsedHex) return { ok: true, hex: parsedHex };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        // Check if busctl failed due to GATT error rather than missing binary
        try {
          const { stdout: txtOut } = await execFileAsync(
            "busctl",
            ["call", "org.bluez", charPath, "org.bluez.GattCharacteristic1", "ReadValue", "a{sv}", "0"],
            { timeout: 4000, encoding: "utf8" },
          );
          const parsedHex = parseBluezReadOutput(txtOut);
          if (parsedHex) return { ok: true, hex: parsedHex };
        } catch {
          // fall through to gdbus/bluetoothctl
        }
      }
    }

    // 2) Fallback: gdbus
    try {
      const { stdout } = await execFileAsync(
        "gdbus",
        [
          "call",
          "--system",
          "--dest",
          "org.bluez",
          "--object-path",
          charPath,
          "--method",
          "org.bluez.GattCharacteristic1.ReadValue",
          "{}",
        ],
        { timeout: 4000, encoding: "utf8" },
      );
      const parsedHex = parseBluezReadOutput(stdout);
      if (parsedHex) return { ok: true, hex: parsedHex };
    } catch {
      // fall through to bluetoothctl
    }

    // 3) Fallback: bluetoothctl menu gatt read
    const btRead = await runBluetoothctlScript(["menu gatt", `select-attribute ${charPath}`, "read"], 4000);
    const btHex = parseBluezReadOutput(btRead.stdout);
    if (btHex) return { ok: true, hex: btHex };

    return {
      ok: false,
      code: "BLE_READ_FAILED",
      error: `GATT-Lesevorgang für ${btAddr} fehlgeschlagen.`,
    };
    });
  }

  const conn = await ensureBleConnection(isTestInstance, address);
  if (!conn.ok) return { ok: false, error: conn.error, code: conn.code };

  const periph = findTestBlePeripheral(address);
  if (!periph) return { ok: false, code: "NOT_FOUND", error: "BLE-Gerät nicht erreichbar." };
  const svc = periph.services.find((s) => !serviceUuid || expandUuid128(s.uuid) === expandUuid128(serviceUuid));
  const ch = svc?.characteristics.find((c) => !charUuid || expandUuid128(c.uuid) === expandUuid128(charUuid));
  if (!ch) return { ok: false, code: "CHAR_NOT_FOUND", error: "GATT-Characteristic nicht gefunden." };
  return { ok: true, hex: ch.value_hex || "00" };
}

export async function writeBleCharacteristic(
  isTestInstance: boolean,
  address: string,
  serviceUuid: string,
  charUuid: string,
  hex: string,
  _format: BleDataFormat = "hex",
  adapterName = "",
  opts?: { skipConnect?: boolean; preferWithoutResponse?: boolean },
): Promise<{ ok: boolean; reconnected?: boolean; error?: string; code?: string }> {
  if (!isTestInstance) {
    return enqueueBleAdapterOp(adapterName, async () => {
    let reconnected = false;
    if (!opts?.skipConnect) {
      const conn = await ensureBleConnectionUnlocked(address, adapterName);
      if (!conn.ok) return { ok: false, error: conn.error, code: conn.code };
      reconnected = Boolean(conn.reconnected);
    }

    const btAddr = normalizeMac(address) || address.trim();
    const cleanHex = hex.replace(/[^0-9a-fA-F]/g, "");
    if (!cleanHex || cleanHex.length % 2 !== 0) {
      return { ok: false, code: "INVALID_PAYLOAD", error: "Ungültige Hex-Payload für BLE-Schreibvorgang." };
    }
    const bytes = Array.from(Buffer.from(cleanHex, "hex"));
    const byteDecimals = bytes.map((b) => String(b));
    const byteHexPrefixed = bytes.map((b) => `0x${b.toString(16).padStart(2, "0")}`);

    let resolved = await resolveBluezCharacteristic(btAddr, serviceUuid, charUuid);
    if (!resolved.attr) {
      await new Promise((r) => setTimeout(r, 200));
      resolved = await resolveBluezCharacteristic(btAddr, serviceUuid, charUuid, { forceRefresh: true });
    }
    if (!resolved.attr) {
      return {
        ok: false,
        code: "CHAR_NOT_FOUND",
        error: `Keine passende beschreibbare GATT-Characteristic auf ${btAddr} gefunden (UUID ${charUuid || serviceUuid || "-"}).`,
      };
    }

    let target = resolved.attr;
    const flags = new Set((target.flags || []).map((f) => f.toLowerCase()));
    const preferCmd =
      opts?.preferWithoutResponse ??
      (flags.has("write-without-response") && !flags.has("write"));
    const writeModes: Array<"command" | "request" | "none"> = [];
    if (preferCmd) {
      if (flags.size === 0 || flags.has("write-without-response")) writeModes.push("command");
      if (flags.size === 0 || flags.has("write")) writeModes.push("request");
    } else {
      if (flags.size === 0 || flags.has("write")) writeModes.push("request");
      if (flags.size === 0 || flags.has("write-without-response")) writeModes.push("command");
    }
    if (writeModes.length === 0) {
      writeModes.push("command", "request");
    }
    writeModes.push("none");

    let dbusMissing = false;
    let lastErr: { code: string; error: string } = {
      code: "BLE_WRITE_FAILED",
      error: "GATT-Schreibvorgang fehlgeschlagen.",
    };

    // 1) Preferred path: BlueZ D-Bus GattCharacteristic1.WriteValue via busctl
    let retriedStalePath = false;
    for (let mi = 0; mi < writeModes.length; mi++) {
      const mode = writeModes[mi];
      const optsArgs = mode === "none" ? ["0"] : ["1", "type", "s", mode];
      try {
        await execFileAsync(
          "busctl",
          [
            "call",
            "org.bluez",
            target.path,
            "org.bluez.GattCharacteristic1",
            "WriteValue",
            "aya{sv}",
            String(bytes.length),
            ...byteDecimals,
            ...optsArgs,
          ],
          { timeout: 3500, encoding: "utf8" },
        );
        return { ok: true, reconnected };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          dbusMissing = true;
          break;
        }
        lastErr = formatBluezError(err, "busctl WriteValue fehlgeschlagen.");
        if (lastErr.code === "STALE_PATH" && !retriedStalePath) {
          retriedStalePath = true;
          invalidateBleCache(btAddr);
          const refreshed = await resolveBluezCharacteristic(btAddr, serviceUuid, charUuid, { forceRefresh: true });
          if (refreshed.attr) {
            target = refreshed.attr;
            mi = -1;
            continue;
          }
        }
        if (lastErr.code === "DISCONNECTED") break;
      }
    }

    // 2) Fallback: gdbus (if busctl missing or rejected option syntax)
    if (dbusMissing || lastErr.code === "BLE_WRITE_FAILED") {
      const gvariantBytes = `[${byteHexPrefixed.join(", ")}]`;
      for (const mode of writeModes) {
        const gvariantOpts = mode === "none" ? "{}" : `{'type': <'${mode}'>}`;
        try {
          await execFileAsync(
            "gdbus",
            [
              "call",
              "--system",
              "--dest",
              "org.bluez",
              "--object-path",
              target.path,
              "--method",
              "org.bluez.GattCharacteristic1.WriteValue",
              gvariantBytes,
              gvariantOpts,
            ],
            { timeout: 3500, encoding: "utf8" },
          );
          return { ok: true, reconnected };
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
            dbusMissing = true;
            break;
          }
          lastErr = formatBluezError(err, "gdbus WriteValue fehlgeschlagen.");
          if (lastErr.code === "DISCONNECTED") break;
        }
      }
    }

    // 3) Fallback: bluetoothctl interactive gatt write (works without busctl/gdbus)
    if (lastErr.code !== "DISCONNECTED") {
      const btWriteCmd = `write "${byteHexPrefixed.join(" ")}"`;
      const btRes = await runBluetoothctlScript(
        ["menu gatt", `select-attribute ${target.path}`, btWriteCmd],
        4500,
      );
      if (
        btRes.stdout &&
        !/Failed to write|Attribute .* not found|No attribute selected|Not connected/i.test(btRes.stdout) &&
        !btRes.timedOut
      ) {
        return { ok: true, reconnected };
      }
    }

    // 4) Last resort: gatttool ONLY when ATT handle is explicitly known & D-Bus failed/unavailable
    if (target.handle && dbusMissing) {
      const handleArg = `--handle=${target.handle}`;
      const writeFlag = preferCmd ? "--char-write" : "--char-write-req";
      for (const addrArgs of [[], ["-t", "random"]]) {
        try {
          await execFileAsync(
            "gatttool",
            ["-b", btAddr, ...addrArgs, writeFlag, handleArg, `--value=${cleanHex}`],
            { timeout: 4500, encoding: "utf8" },
          );
          return { ok: true, reconnected };
        } catch (err) {
          lastErr = formatBluezError(err, "gatttool Schreibvorgang fehlgeschlagen.");
        }
      }
    }

    return { ok: false, code: lastErr.code, error: lastErr.error };
    });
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

  const svc = periph.services.find((s) => !serviceUuid || expandUuid128(s.uuid) === expandUuid128(serviceUuid));
  const ch = svc?.characteristics.find((c) => !charUuid || expandUuid128(c.uuid) === expandUuid128(charUuid));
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
