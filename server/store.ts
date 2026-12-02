import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BundleOptions, BundleState, BundleType, defaultState } from "./bundles.js";
import { HardwareProtocol, PinAssignment } from "./boards.js";
import {
  AddressType,
  BleDeviceConfig,
  ConnectionConfig,
  ConnectionType,
  DeviceStatus,
  DeviceType,
  McuDeviceConfig,
} from "./devices.js";

export type Role = "admin" | "user";
export type PermLevelNum = 0 | 1 | 2;
export type PermLevelName = "keine" | "ansehen" | "steuern";
export type InstanceMode = "production" | "test";

export const LEVELS: Record<PermLevelName, PermLevelNum> = {
  keine: 0,
  ansehen: 1,
  steuern: 2,
};

export interface User {
  id: number;
  name: string;
  pwHash: string;
  role: Role;
  active: boolean;
  createdAt: string;
}

export interface Session {
  tokenHash: string;
  userId: number;
  expiresAt: number;
  csrfToken: string;
}

export interface Group {
  id: number;
  name: string;
}

export interface Device {
  id: number;
  device_uid: string;
  name: string;
  kind: "microcontroller" | "ble";
  device_type: DeviceType;
  manufacturer: string;
  model: string;
  connection_type: ConnectionType;
  status: DeviceStatus;
  online: boolean;
  offline_since?: string;
  error_message?: string;
  group_id: number;
  secondary_group_id: number | null;
  address: string;
  address_type: AddressType;
  capabilities: string[];
  supported_protocols: HardwareProtocol[];
  connection: ConnectionConfig;
  ble?: BleDeviceConfig;
  mcu?: McuDeviceConfig;
  board_id: string;
  variant: string;
  pins: PinAssignment[];
  mac?: string;
  chip?: string;
  fw_version?: string;
  token_hash?: string;
  token_revoked?: boolean;
  last_seen?: string;
  ble_address?: string;
  ble_plugin?: string;
  ble_last_hex?: string;
}

export interface Bundle {
  id: number;
  device_id: number;
  group_id: number;
  name: string;
  type: BundleType;
  pins: number[];
  options: BundleOptions;
  state: BundleState;
  assumed?: boolean;
  last_hex?: string;
}

export interface LayoutWidget {
  bundle_id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export const UNASSIGNED_GROUP_ID = 1;
export const SESSION_TTL_SECONDS = 7 * 24 * 3600;

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pw, salt, 64).toString("hex");
  return `${salt}$${derived}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  const derived = crypto.scryptSync(pw, salt, 64);
  const expected = Buffer.from(hashHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function sha256(val: string): string {
  return crypto.createHash("sha256").update(val).digest("hex");
}

const BANNED_DEFAULT_PASSWORDS = new Set([
  "admin123456",
  "password123",
  "1234567890",
  "changeme123",
  "user12345678",
]);

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production";
}

export function getInstanceMode(env: NodeJS.ProcessEnv = process.env): InstanceMode {
  return env.SMARTHOME_INSTANCE === "test" ? "test" : "production";
}

export function resolveStartupAdminPassword(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SMARTHOME_ADMIN_PASSWORD?.trim() || "";
  if (isProductionEnv(env) && getInstanceMode(env) === "production") {
    if (!raw) {
      throw new Error(
        "SICHERHEITSFEHLER: Im Produktionsbetrieb muss SMARTHOME_ADMIN_PASSWORD gesetzt sein. Serverstart abgebrochen.",
      );
    }
    if (raw.length < 10) {
      throw new Error(
        "SICHERHEITSFEHLER: SMARTHOME_ADMIN_PASSWORD muss im Produktionsbetrieb mindestens 10 Zeichen lang sein. Serverstart abgebrochen.",
      );
    }
    if (BANNED_DEFAULT_PASSWORDS.has(raw.toLowerCase())) {
      throw new Error(
        "SICHERHEITSFEHLER: Unsicheres Standard-Passwort ist im Produktionsbetrieb nicht erlaubt. Bitte eigenes SMARTHOME_ADMIN_PASSWORD setzen.",
      );
    }
    return raw;
  }
  if (raw) {
    if (raw.length < 10) {
      console.warn(
        "WARNUNG: SMARTHOME_ADMIN_PASSWORD aus Umgebung ist kürzer als 10 Zeichen und wird im Entwicklungsmodus ignoriert (bitte Ersteinrichtung nutzen).",
      );
      return null;
    }
    return raw;
  }
  return null;
}

interface PersistedSnapshot {
  nextUserId: number;
  nextGroupId: number;
  nextDeviceId: number;
  nextBundleId: number;
  users: User[];
  groups: Group[];
  perms: Array<[string, PermLevelNum]>;
  devices: Device[];
  bundles: Bundle[];
  layouts: Array<[number, LayoutWidget[]]>;
  settings: Array<[string, string]>;
  bleConfig: { enabled: boolean; interval_s: number; duration_s: number; adapter: string };
  bleIgnored: string[];
}

export class Store {
  readonly mode: InstanceMode;
  readonly dbPath: string | null;

  nextUserId = 1;
  nextGroupId = 1;
  nextDeviceId = 1;
  nextBundleId = 1;

  users = new Map<number, User>();
  sessions = new Map<string, Session>();
  groups = new Map<number, Group>();
  perms = new Map<string, PermLevelNum>();
  devices = new Map<number, Device>();
  bundles = new Map<number, Bundle>();
  layouts = new Map<number, LayoutWidget[]>();
  settings = new Map<string, string>([
    ["buffer_offline", "0"],
    ["usb_detect", "1"],
  ]);
  pinStates = new Map<number, Record<number, number>>();
  fails = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();

  bleConfig = { enabled: false, interval_s: 30, duration_s: 5, adapter: "" };
  bleStatus: "idle" | "scanning" | "no_bluetooth" | "no_permission" | "error" = "no_bluetooth";
  bleDiscovered = new Map<
    string,
    {
      address: string;
      name: string;
      rssi: number;
      plugin: string;
      plugin_label: string;
      device_type: DeviceType;
      manufacturer: string;
      service_uuids?: string[];
      services?: BleDeviceConfig["services"];
    }
  >();
  bleIgnored = new Set<string>();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.mode = getInstanceMode(env);
    if (env.SMARTHOME_MEMORY_ONLY === "1") {
      this.dbPath = null;
    } else {
      const baseDir = env.SMARTHOME_DATA_DIR
        ? path.resolve(env.SMARTHOME_DATA_DIR)
        : path.resolve(process.cwd(), "data", this.mode === "test" ? "test" : "prod");
      this.dbPath = path.join(baseDir, `smarthome-${this.mode}.json`);
    }

    const loaded = this.loadFromDisk();
    if (!loaded) {
      this.initializeEmpty(env);
    } else {
      // Ensure env-configured admin password overrides/ensures admin exists if set
      const envPw = resolveStartupAdminPassword(env);
      if (envPw) {
        const existingAdmin = this.findUserByName("admin");
        if (!existingAdmin) {
          this.createUser("admin", envPw, "admin");
        }
      }
    }
  }

  private initializeEmpty(env: NodeJS.ProcessEnv) {
    this.createGroup("Unzugeordnet"); // id=1 fixed
    const envPw = resolveStartupAdminPassword(env);
    if (envPw) {
      this.createUser("admin", envPw, "admin");
    }
    this.save();
  }

  private loadFromDisk(): boolean {
    if (!this.dbPath || !fs.existsSync(this.dbPath)) return false;
    try {
      const raw = JSON.parse(fs.readFileSync(this.dbPath, "utf8")) as PersistedSnapshot;
      this.nextUserId = raw.nextUserId || 1;
      this.nextGroupId = raw.nextGroupId || 1;
      this.nextDeviceId = raw.nextDeviceId || 1;
      this.nextBundleId = raw.nextBundleId || 1;
      this.users = new Map((raw.users || []).map((u) => [u.id, u]));
      this.groups = new Map((raw.groups || []).map((g) => [g.id, g]));
      if (!this.groups.has(UNASSIGNED_GROUP_ID)) {
        this.groups.set(UNASSIGNED_GROUP_ID, { id: UNASSIGNED_GROUP_ID, name: "Unzugeordnet" });
      }
      this.perms = new Map(raw.perms || []);
      this.devices = new Map(
        (raw.devices || []).map((d) => [
          d.id,
          {
            ...d,
            secondary_group_id: d.secondary_group_id ?? null,
            // Real hardware connections start offline until re-connected
            online: false,
            status: "offline",
            offline_since: d.offline_since || new Date().toISOString(),
          },
        ]),
      );
      this.bundles = new Map((raw.bundles || []).map((b) => [b.id, b]));
      this.layouts = new Map(raw.layouts || []);
      if (raw.settings) this.settings = new Map(raw.settings);
      if (raw.bleConfig) this.bleConfig = raw.bleConfig;
      if (raw.bleIgnored) this.bleIgnored = new Set(raw.bleIgnored);
      return true;
    } catch {
      return false;
    }
  }

  save() {
    if (!this.dbPath) return;
    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const snap: PersistedSnapshot = {
      nextUserId: this.nextUserId,
      nextGroupId: this.nextGroupId,
      nextDeviceId: this.nextDeviceId,
      nextBundleId: this.nextBundleId,
      users: Array.from(this.users.values()),
      groups: Array.from(this.groups.values()),
      perms: Array.from(this.perms.entries()),
      devices: Array.from(this.devices.values()),
      bundles: Array.from(this.bundles.values()),
      layouts: Array.from(this.layouts.entries()),
      settings: Array.from(this.settings.entries()),
      bleConfig: this.bleConfig,
      bleIgnored: Array.from(this.bleIgnored.values()),
    };
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), "utf8");
    fs.renameSync(tmp, this.dbPath);
  }

  createUser(name: string, password: string, role: Role = "user"): User {
    const id = this.nextUserId++;
    const user: User = {
      id,
      name,
      pwHash: hashPassword(password),
      role,
      active: true,
      createdAt: new Date().toISOString(),
    };
    this.users.set(id, user);
    this.save();
    return user;
  }

  countActiveAdmins(excludeUserId?: number): number {
    let count = 0;
    for (const u of this.users.values()) {
      if (u.id !== excludeUserId && u.role === "admin" && u.active) count++;
    }
    return count;
  }

  endSessionsForUser(userId: number) {
    for (const [k, s] of this.sessions.entries()) {
      if (s.userId === userId) this.sessions.delete(k);
    }
  }

  findUserByName(name: string): User | undefined {
    const target = name.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.name.toLowerCase() === target) return u;
    }
    return undefined;
  }

  createGroup(name: string): Group {
    const id = this.nextGroupId++;
    const group: Group = { id, name };
    this.groups.set(id, group);
    this.save();
    return group;
  }

  findGroupByName(name: string): Group | undefined {
    const target = name.trim().toLowerCase();
    for (const g of this.groups.values()) {
      if (g.name.toLowerCase() === target) return g;
    }
    return undefined;
  }

  setPerm(userId: number, groupId: number, level: PermLevelNum) {
    const key = `${userId}:${groupId}`;
    if (level === 0) {
      this.perms.delete(key);
    } else {
      this.perms.set(key, level);
    }
    this.save();
  }

  getLevel(user: User | undefined, groupId: number): PermLevelNum {
    if (!user || !user.active) return 0;
    if (user.role === "admin") return 2;
    return this.perms.get(`${user.id}:${groupId}`) ?? 0;
  }

  getDeviceGroupIds(dev: Device | undefined): number[] {
    if (!dev) return [];
    const ids = [dev.group_id];
    if (dev.secondary_group_id && dev.secondary_group_id !== dev.group_id && this.groups.has(dev.secondary_group_id)) {
      ids.push(dev.secondary_group_id);
    }
    return ids;
  }

  getBundleGroupIds(b: Bundle): number[] {
    const dev = this.devices.get(b.device_id);
    if (!dev) return [b.group_id];
    const ids = [b.group_id];
    if (dev.secondary_group_id && dev.secondary_group_id !== b.group_id && this.groups.has(dev.secondary_group_id)) {
      ids.push(dev.secondary_group_id);
    }
    return ids;
  }

  getLevelForBundle(user: User | undefined, b: Bundle): PermLevelNum {
    if (!user || !user.active) return 0;
    if (user.role === "admin") return 2;
    let best: PermLevelNum = 0;
    for (const gid of this.getBundleGroupIds(b)) {
      const lv = this.getLevel(user, gid);
      if (lv > best) best = lv;
    }
    return best;
  }

  bundlesForGroup(gid: number): Bundle[] {
    const out: Bundle[] = [];
    for (const b of this.bundles.values()) {
      if (this.getBundleGroupIds(b).includes(gid)) {
        out.push(b);
      }
    }
    return out;
  }

  groupsForUser(user: User): Array<{ id: number; name: string; level: PermLevelNum }> {
    const out: Array<{ id: number; name: string; level: PermLevelNum }> = [];
    const sorted = Array.from(this.groups.values()).sort((a, b) => a.name.localeCompare(b.name));
    for (const g of sorted) {
      const lv = this.getLevel(user, g.id);
      if (lv >= 1) {
        out.push({ id: g.id, name: g.name, level: lv });
      }
    }
    return out;
  }

  createDevice(input: Omit<Device, "id" | "device_uid"> & { device_uid?: string }): Device {
    const id = this.nextDeviceId++;
    const device_uid = input.device_uid || `dev_${crypto.randomUUID()}`;
    const secondary =
      input.secondary_group_id && input.secondary_group_id !== input.group_id ? input.secondary_group_id : null;
    const device: Device = {
      ...input,
      id,
      device_uid,
      secondary_group_id: secondary,
    };
    this.devices.set(id, device);
    this.save();
    return device;
  }

  issueDeviceToken(deviceId: number): string {
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error("Gerät nicht gefunden.");
    const secret = crypto.randomBytes(24).toString("base64url");
    dev.token_hash = sha256(secret);
    dev.token_revoked = false;
    this.save();
    return `${dev.id}.${secret}`;
  }

  createBundle(input: Omit<Bundle, "id" | "state">): Bundle {
    const id = this.nextBundleId++;
    const bundle: Bundle = {
      id,
      ...input,
      state: defaultState(input.type),
    };
    this.bundles.set(id, bundle);
    this.save();
    return bundle;
  }

  pruneLayouts() {
    for (const [gid, widgets] of this.layouts.entries()) {
      const kept = widgets.filter((w) => {
        const b = this.bundles.get(w.bundle_id);
        return b && this.getBundleGroupIds(b).includes(gid);
      });
      this.layouts.set(gid, kept);
    }
    this.save();
  }

  createSession(userId: number): { rawToken: string; csrfToken: string } {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = sha256(rawToken);
    const now = Math.floor(Date.now() / 1000);
    for (const [k, s] of this.sessions.entries()) {
      if (s.expiresAt < now) this.sessions.delete(k);
    }
    this.sessions.set(tokenHash, {
      tokenHash,
      userId,
      expiresAt: now + SESSION_TTL_SECONDS,
      csrfToken,
    });
    return { rawToken, csrfToken };
  }

  userForSession(rawToken: string | undefined): { user: User; session: Session } | undefined {
    if (!rawToken) return undefined;
    const tokenHash = sha256(rawToken);
    const session = this.sessions.get(tokenHash);
    if (!session) return undefined;
    const now = Math.floor(Date.now() / 1000);
    if (session.expiresAt < now) {
      this.sessions.delete(tokenHash);
      return undefined;
    }
    const user = this.users.get(session.userId);
    if (!user || !user.active) return undefined;
    return { user, session };
  }
}

export const InMemoryStore = Store;
export const store = new Store();
