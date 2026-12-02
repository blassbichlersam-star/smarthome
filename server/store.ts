import crypto from "node:crypto";
import { BundleOptions, BundleState, BundleType, defaultState } from "./bundles.js";
import { PinAssignment } from "./boards.js";

export type Role = "admin" | "user";
export type PermLevelNum = 0 | 1 | 2;
export type PermLevelName = "keine" | "ansehen" | "steuern";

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
  name: string;
  kind: "esp32" | "ble";
  board_id: string;
  variant: string;
  virtual: boolean;
  group_id: number;
  online: boolean;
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

class InMemoryStore {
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
  simPins = new Map<number, Record<number, number>>();
  fails = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();

  // M5 BLE scanner state
  bleConfig = { enabled: false, interval_s: 30, duration_s: 5, adapter: "" };
  bleStatus: "idle" | "scanning" | "no_bluetooth" | "no_permission" | "error" = "no_bluetooth";
  bleDiscovered = new Map<
    string,
    { address: string; name: string; rssi: number; plugin: string; plugin_label: string }
  >();
  bleIgnored = new Set<string>();

  constructor() {
    this.seed();
  }

  seed() {
    const envPw = process.env.SMARTHOME_ADMIN_PASSWORD?.trim();
    const adminPw = envPw && envPw.length >= 10 ? envPw : "admin123456";
    const userPw = "user12345678";

    this.createUser("admin", adminPw, "admin");
    const user1 = this.createUser("user1", userPw, "user");

    this.createGroup("Unzugeordnet"); // id=1 fixed
    const home = this.createGroup("Home");
    const garage = this.createGroup("Garage");

    this.setPerm(user1.id, home.id, 2);

    const dev1 = this.createDevice({
      name: "ESP32-C3 Wohnzimmer",
      kind: "esp32",
      board_id: "esp32c3-supermini",
      variant: "a",
      virtual: true,
      group_id: home.id,
      online: true,
      pins: [
        { gpio: 4, function: "pwm_out", label: "R" },
        { gpio: 5, function: "pwm_out", label: "G" },
        { gpio: 6, function: "pwm_out", label: "B" },
        { gpio: 3, function: "digital_out", label: "Stehlampe" },
      ],
      mac: "a0:b7:65:11:22:33",
      chip: "ESP32-C3",
      fw_version: "1.0.0",
    });

    const dev2 = this.createDevice({
      name: "ESP32 Werkstatt",
      kind: "esp32",
      board_id: "esp32-devkit-30",
      variant: "a",
      virtual: true,
      group_id: garage.id,
      online: true,
      pins: [
        { gpio: 5, function: "pwm_out", label: "Werkbank" },
        { gpio: 1, function: "adc", label: "Temperatur" },
      ],
      mac: "a0:b7:65:44:55:66",
      chip: "ESP32",
      fw_version: "1.0.0",
    });

    this.createBundle({
      device_id: dev1.id,
      group_id: home.id,
      name: "Deckenstreifen",
      type: "rgb",
      pins: [4, 5, 6],
      options: { order: "RGB" },
    });
    this.createBundle({
      device_id: dev1.id,
      group_id: home.id,
      name: "Stehlampe",
      type: "switch",
      pins: [3],
      options: {},
    });
    this.createBundle({
      device_id: dev2.id,
      group_id: garage.id,
      name: "Werkbank",
      type: "dimmer",
      pins: [5],
      options: {},
    });
    const temp = this.createBundle({
      device_id: dev2.id,
      group_id: garage.id,
      name: "Temperatur",
      type: "sensor",
      pins: [1],
      options: {},
    });
    temp.state = { value: 21.5 };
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
  }

  getLevel(user: User | undefined, groupId: number): PermLevelNum {
    if (!user || !user.active) return 0;
    if (user.role === "admin") return 2;
    return this.perms.get(`${user.id}:${groupId}`) ?? 0;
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

  createDevice(input: Omit<Device, "id">): Device {
    const id = this.nextDeviceId++;
    const device: Device = { id, ...input };
    this.devices.set(id, device);
    return device;
  }

  issueDeviceToken(deviceId: number): string {
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error("Gerät nicht gefunden.");
    const secret = crypto.randomBytes(24).toString("base64url");
    dev.token_hash = sha256(secret);
    dev.token_revoked = false;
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
    return bundle;
  }

  pruneLayouts() {
    for (const [gid, widgets] of this.layouts.entries()) {
      const kept = widgets.filter((w) => {
        const b = this.bundles.get(w.bundle_id);
        return b && b.group_id === gid;
      });
      this.layouts.set(gid, kept);
    }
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

export const store = new InMemoryStore();
