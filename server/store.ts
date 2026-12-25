import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { BundleOptions, BundleState, BundleType, defaultState } from "./bundles.js";
import { HardwareProtocol, PinAssignment } from "./boards.js";
import { isRandomMacPlugin } from "./ble.js";
import { SecretVault } from "./crypto.js";
import { SmarthomeDatabase } from "./db.js";
import { MacropadController, normalizeMacropadController } from "./macropad.js";
import {
  AddressType,
  BleDeviceConfig,
  computeCanonicalDeviceKey,
  ConnectionConfig,
  ConnectionType,
  ConnectivityStatus,
  DeviceRole,
  DeviceStatus,
  DeviceType,
  McuDeviceConfig,
  normalizeMac,
  TechnicalErrorDetails,
  WarningAck,
  WarningInfo,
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
  canonical_key?: string;
  name: string;
  kind: "microcontroller" | "ble";
  device_role?: DeviceRole;
  device_type: DeviceType;
  macropad_user_id?: number | null;
  studio_legacy_unscoped?: boolean;
  manufacturer: string;
  model: string;
  connection_type: ConnectionType;
  status: DeviceStatus;
  connectivity_status?: ConnectivityStatus;
  online: boolean;
  offline_since?: string;
  error_message?: string;
  last_error_details?: TechnicalErrorDetails | null;
  missed_heartbeats?: number;
  last_health_check_at?: string;
  no_status_feedback?: boolean;
  warning_fingerprint?: string | null;
  warning_ack?: WarningAck | null;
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
  protocol_version?: number;
  token_hash?: string;
  token_revoked?: boolean;
  allow_tokenless?: boolean;
  approved_at?: string;
  approved_by?: string;
  last_seen?: string;
  ble_address?: string;
  ble_plugin?: string;
  ble_name?: string;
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
      return null;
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
  bleConfig: {
    enabled: boolean;
    interval_s: number;
    duration_s: number;
    adapter: string;
    max_connections?: number;
    hold_ms?: number;
  };
  bleIgnored: string[];
  macropads?: MacropadController[];
}

export const SECRET_SETTING_KEYS = new Set([
  "wifi_pass",
  "mqtt_pass",
  "telegram_bot_token",
  "smtp_pass",
  "vapid_private_key",
  "ha_token",
]);

export class Store {
  readonly mode: InstanceMode;
  readonly dataDir: string | null;
  readonly dbPath: string | null;
  readonly vault: SecretVault;
  readonly db: SmarthomeDatabase;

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
  macropads = new Map<string, MacropadController>();
  settings = new Map<string, string>([
    ["buffer_offline", "0"],
    ["usb_detect", "1"],
    ["macropad_plugin_enabled", "0"],
    ["macropad_data_transfer_enabled", "1"],
    ["macropad_background_service_enabled", "1"],
    ["macropad_default_execution_mode", "mcu_local"],
    ["health_check_interval_ms", "15000"],
    ["reconnect_interval_ms", "30000"],
    ["auto_reconnect_enabled", "1"],
    ["heartbeat_timeout_ms", "10000"],
    ["unstable_threshold", "1"],
    ["offline_threshold", "3"],
    ["command_timeout_ms", "4000"],
    ["command_max_retries", "2"],
    ["location_lat", "52.52"],
    ["location_lon", "13.405"],
  ]);
  pinStates = new Map<number, Record<number, number>>();
  fails = new Map<string, { count: number; lockedUntil: number; lastAt: number }>();

  bleConfig = {
    enabled: false,
    interval_s: 30,
    duration_s: 6,
    adapter: "",
    max_connections: 5,
    hold_ms: 3_600_000,
    test_keepalive: false,
  };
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
      confidence?: "high" | "medium" | "low";
      ambiguous?: boolean;
      reason?: string;
      candidates?: Array<{ id: string; label: string; device_type: DeviceType }>;
      service_uuids?: string[];
      services?: BleDeviceConfig["services"];
    }
  >();
  bleIgnored = new Set<string>();

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.mode = getInstanceMode(env);
    if (env.SMARTHOME_MEMORY_ONLY === "1") {
      this.dataDir = null;
      this.dbPath = null;
    } else {
      const baseDir = env.SMARTHOME_DATA_DIR
        ? path.resolve(env.SMARTHOME_DATA_DIR)
        : path.resolve(process.cwd(), "data", this.mode === "test" ? "test" : "prod");
      this.dataDir = baseDir;
      this.dbPath = path.join(baseDir, `smarthome-${this.mode}.json`);
    }

    this.vault = new SecretVault({ dataDir: this.dataDir, env });
    this.db = new SmarthomeDatabase(
      this.dataDir ? path.join(this.dataDir, `smarthome-${this.mode}.sqlite`) : null,
    );

    const loaded = this.loadFromDisk();
    this.loadPersistedSessions();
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
      // Migrate any legacy plaintext secret settings to AES-256-GCM and verify encrypted secrets can be decrypted
      let migrated = false;
      for (const secretKey of SECRET_SETTING_KEYS) {
        const rawVal = this.settings.get(secretKey);
        if (!rawVal) continue;
        if (!this.vault.isEncrypted(rawVal)) {
          this.settings.set(secretKey, this.vault.encrypt(rawVal));
          migrated = true;
        } else if (!this.vault.tryDecrypt(rawVal).ok) {
          console.error(
            `[VAULT-FEHLER] Gespeichertes Geheimnis „${secretKey}“ kann mit dem aktuellen Schlüssel (Fingerprint ${this.vault.getKeyFingerprint()}) nicht entschlüsselt werden! Bitte SMARTHOME_SECRET_KEY / .secret.key prüfen.`,
          );
        }
      }
      if (migrated) this.save();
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
      const loadedMacropads = new Map(
        Array.isArray(raw.macropads)
          ? raw.macropads.map((m) => {
              const normalized = normalizeMacropadController(m);
              return [normalized.id, normalized] as const;
            })
          : [],
      );
      const macropadDeviceIds = new Set<number>();
      for (const mp of loadedMacropads.values()) {
        if (mp.smarthome_device_id) macropadDeviceIds.add(mp.smarthome_device_id);
      }
      this.devices = new Map(
        (raw.devices || []).map((d) => {
          const isMcu = d.kind === "microcontroller";
          const resolvedRole: DeviceRole | undefined = isMcu
            ? d.device_role === "macropad" || d.device_role === "microcontroller"
              ? d.device_role
              : d.device_type === "macropad" || macropadDeviceIds.has(d.id)
                ? "macropad"
                : "microcontroller"
            : undefined;
          const resolvedType: DeviceType = isMcu
            ? resolvedRole === "macropad"
              ? "macropad"
              : "microcontroller"
            : d.device_type;
          const resolvedUid =
            isMcu && resolvedRole === "macropad" && typeof d.macropad_user_id === "number"
              ? d.macropad_user_id
              : null;
          return [
            d.id,
            {
              ...d,
              device_role: resolvedRole,
              device_type: resolvedType,
              macropad_user_id: resolvedUid,
              studio_legacy_unscoped:
                isMcu && resolvedRole === "macropad" && resolvedUid === null && Boolean(d.studio_legacy_unscoped),
              canonical_key:
                d.canonical_key ||
                computeCanonicalDeviceKey({
                  kind: d.kind,
                  connection_type: d.connection_type,
                  address: d.address || d.ble_address,
                  mac: d.mac,
                  connection: d.connection,
                }),
              secondary_group_id: d.secondary_group_id ?? null,
              // Real hardware connections start unverified ("unknown") until health-checked / connected
              online: false,
              status: "unknown",
              connectivity_status: "unknown",
              missed_heartbeats: 0,
              offline_since: d.offline_since,
            },
          ];
        }),
      );
      this.bundles = new Map((raw.bundles || []).map((b) => [b.id, b]));
      this.layouts = new Map(raw.layouts || []);
      if (raw.settings) {
        for (const [k, v] of raw.settings) this.settings.set(k, v);
      }
      if (raw.bleConfig) {
        this.bleConfig = {
          ...this.bleConfig,
          ...raw.bleConfig,
          max_connections: Math.max(1, Math.min(20, Math.round(raw.bleConfig.max_connections ?? this.bleConfig.max_connections))),
          hold_ms: Math.max(0, Math.round(raw.bleConfig.hold_ms ?? this.bleConfig.hold_ms)),
        };
      }
      if (raw.bleIgnored) this.bleIgnored = new Set(raw.bleIgnored);
      if (Array.isArray(raw.macropads)) {
        this.macropads = new Map(
          raw.macropads.map((m) => {
            const normalized = normalizeMacropadController(m);
            return [normalized.id, normalized];
          }),
        );
      }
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
      macropads: Array.from(this.macropads.values()),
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

  setSecretSetting(key: string, plaintext: string) {
    if (!plaintext) {
      this.settings.delete(key);
    } else {
      this.settings.set(key, this.vault.encrypt(plaintext));
    }
    this.save();
  }

  getSecretSetting(key: string): string {
    const raw = this.settings.get(key) || "";
    return raw ? this.vault.decrypt(raw) : "";
  }

  private loadPersistedSessions() {
    const now = Math.floor(Date.now() / 1000);
    this.db.pruneExpiredSessions(now);
    for (const row of this.db.listSessions()) {
      if (row.expires_at >= now) {
        this.sessions.set(row.token_hash, {
          tokenHash: row.token_hash,
          userId: row.user_id,
          expiresAt: row.expires_at,
          csrfToken: row.csrf_token,
        });
      }
    }
  }

  endSessionsForUser(userId: number) {
    for (const [k, s] of this.sessions.entries()) {
      if (s.userId === userId) this.sessions.delete(k);
    }
    this.db.deleteSessionsForUser(userId);
  }

  endOtherSessionsForUser(userId: number, keepTokenHash: string): number {
    for (const [k, s] of this.sessions.entries()) {
      if (s.userId === userId && k !== keepTokenHash) this.sessions.delete(k);
    }
    return this.db.deleteOtherSessionsForUser(userId, keepTokenHash);
  }

  deleteSessionByRawToken(rawToken: string | undefined) {
    if (!rawToken) return;
    const h = sha256(rawToken);
    this.sessions.delete(h);
    this.db.deleteSession(h);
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

  getHealthSettings() {
    const num = (key: string, def: number, min: number, max: number) => {
      const parsed = Number(this.settings.get(key));
      if (!Number.isFinite(parsed)) return def;
      return Math.max(min, Math.min(max, Math.round(parsed)));
    };
    return {
      health_check_interval_ms: num("health_check_interval_ms", 15000, 1000, 300000),
      reconnect_interval_ms: num("reconnect_interval_ms", 30000, 1000, 300000),
      auto_reconnect_enabled: this.settings.get("auto_reconnect_enabled") !== "0",
      heartbeat_timeout_ms: num("heartbeat_timeout_ms", 10000, 500, 120000),
      unstable_threshold: num("unstable_threshold", 1, 1, 10),
      offline_threshold: num("offline_threshold", 3, 1, 20),
      command_timeout_ms: num("command_timeout_ms", 4000, 200, 30000),
      command_max_retries: num("command_max_retries", 2, 0, 5),
    };
  }

  isMacropadPluginEnabled(): boolean {
    return this.settings.get("macropad_plugin_enabled") === "1";
  }

  isMacropadDataTransferEnabled(): boolean {
    return this.settings.get("macropad_data_transfer_enabled") !== "0";
  }

  isMacropadBackgroundServiceEnabled(): boolean {
    return this.settings.get("macropad_background_service_enabled") !== "0";
  }

  getMacropadDefaultExecutionMode(): "mcu_local" | "raw_events" {
    return this.settings.get("macropad_default_execution_mode") === "raw_events" ? "raw_events" : "mcu_local";
  }

  ensureMacropadPluginKey(): string {
    let key = this.settings.get("macropad_plugin_key") || "";
    if (!key) {
      key = crypto.randomBytes(24).toString("base64url");
      this.settings.set("macropad_plugin_key", key);
      this.save();
    }
    return key;
  }

  rotateMacropadPluginKey(): string {
    const key = crypto.randomBytes(24).toString("base64url");
    this.settings.set("macropad_plugin_key", key);
    this.save();
    return key;
  }

  findDuplicateDevice(input: {
    device_uid?: string;
    kind: "microcontroller" | "ble";
    connection_type: ConnectionType;
    address?: string;
    mac?: string;
    connection?: ConnectionConfig;
    plugin_id?: string;
    ble_name?: string;
  }): Device | undefined {
    const candidateKey = computeCanonicalDeviceKey(input);
    const candidateMac = normalizeMac(input.mac);
    const candidateAddr = String(input.address || "").trim().toLowerCase();
    const candidateNormAddr = normalizeMac(input.address);
    const candidatePlugin = String(input.plugin_id || "").trim();
    const candidateBleName = String(input.ble_name || "").trim().toLowerCase();

    for (const d of this.devices.values()) {
      if (input.device_uid && d.device_uid === input.device_uid) return d;
      const existingKey =
        d.canonical_key ||
        computeCanonicalDeviceKey({
          kind: d.kind,
          connection_type: d.connection_type,
          address: d.address || d.ble_address,
          mac: d.mac,
          connection: d.connection,
        });
      if (existingKey === candidateKey) return d;

      if (input.kind === "ble" && d.kind === "ble") {
        const dAddr = (d.ble_address || d.address || "").trim().toLowerCase();
        const dNorm = normalizeMac(d.ble_address || d.address);
        if (candidateAddr && dAddr && dAddr === candidateAddr) return d;
        if (candidateNormAddr && dNorm && dNorm === candidateNormAddr) return d;

        if (candidateBleName && isRandomMacPlugin(candidatePlugin || d.ble?.plugin_id || d.ble_plugin)) {
          const dPlugin = d.ble?.plugin_id || d.ble_plugin || "";
          const dBleName = (d.ble?.advertised_name || d.ble_name || "").trim().toLowerCase();
          if (dPlugin === candidatePlugin && dBleName && dBleName === candidateBleName) {
            return d;
          }
        }
      }

      if (candidateMac && d.mac && normalizeMac(d.mac) === candidateMac) {
        return d;
      }
    }
    return undefined;
  }

  rebindBleAddress(deviceId: number, newAddress: string, advertisedName?: string): Device | undefined {
    const dev = this.devices.get(deviceId);
    if (!dev || dev.kind !== "ble") return undefined;
    const norm = normalizeMac(newAddress) || newAddress.trim();
    if (!norm) return dev;
    dev.address = norm;
    dev.ble_address = norm;
    dev.mac = norm;
    dev.canonical_key = computeCanonicalDeviceKey({
      kind: "ble",
      connection_type: "ble",
      address: norm,
      mac: norm,
    });
    if (advertisedName) {
      dev.ble_name = advertisedName;
      if (dev.ble) dev.ble.advertised_name = advertisedName;
    }
    this.save();
    return dev;
  }

  evaluateDeviceWarning(dev: Device): { active: boolean; acknowledged: boolean; info: WarningInfo | null } {
    const noFeedback = Boolean(dev.no_status_feedback);
    if (!noFeedback) {
      return { active: false, acknowledged: false, info: null };
    }
    const reason =
      dev.kind === "ble"
        ? dev.ble?.notifications_enabled === false
          ? "BLE-Notifications sind deaktiviert oder werden vom Gerät nicht unterstützt."
          : "Das BLE-GATT-Profil liefert nach dem Schreiben keine Zustandsbestätigung."
        : `Das Protokoll „${dev.connection_type.toUpperCase()}“ hat keine Ausführungsrückmeldung geliefert.`;
    const fingerprint = dev.warning_fingerprint || `no_status_feedback:${dev.connection_type}:${reason}`;
    dev.warning_fingerprint = fingerprint;
    const acknowledged = Boolean(dev.warning_ack?.acknowledged && dev.warning_ack.fingerprint === fingerprint);
    return {
      active: true,
      acknowledged,
      info: {
        code: "NO_STATUS_FEEDBACK",
        title: "Gerät liefert keine Statusrückmeldung",
        message:
          "Das Gerät hat den Befehl möglicherweise empfangen und ausgeführt, konnte seinen aktuellen Zustand jedoch nicht an den Server zurückmelden. Der tatsächliche Gerätestatus kann deshalb nicht zuverlässig bestätigt werden.",
        technical_reason: reason,
        fingerprint,
      },
    };
  }

  createDevice(input: Omit<Device, "id" | "device_uid"> & { device_uid?: string }): Device {
    const id = this.nextDeviceId++;
    const device_uid = input.device_uid || `dev_${crypto.randomUUID()}`;
    const canonical_key =
      input.canonical_key ||
      computeCanonicalDeviceKey({
        kind: input.kind,
        connection_type: input.connection_type,
        address: input.address || input.ble_address,
        mac: input.mac,
        connection: input.connection,
      });
    const secondary =
      input.secondary_group_id && input.secondary_group_id !== input.group_id ? input.secondary_group_id : null;
    const isMcu = input.kind === "microcontroller";
    const resolvedRole: DeviceRole | undefined = isMcu
      ? input.device_role === "macropad" || input.device_type === "macropad"
        ? "macropad"
        : "microcontroller"
      : undefined;
    const resolvedType: DeviceType = isMcu
      ? resolvedRole === "macropad"
        ? "macropad"
        : "microcontroller"
      : input.device_type;
    const resolvedUid =
      isMcu && resolvedRole === "macropad" && typeof input.macropad_user_id === "number"
        ? input.macropad_user_id
        : null;
    const device: Device = {
      ...input,
      id,
      device_uid,
      device_role: resolvedRole,
      device_type: resolvedType,
      macropad_user_id: resolvedUid,
      studio_legacy_unscoped:
        isMcu && resolvedRole === "macropad" && resolvedUid === null && Boolean(input.studio_legacy_unscoped),
      canonical_key,
      connectivity_status: input.connectivity_status || (input.online ? "online" : "unknown"),
      missed_heartbeats: input.missed_heartbeats ?? 0,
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

  approveDeviceConnection(
    deviceId: number,
    opts?: { adminName?: string; mac?: string; issueIfMissing?: boolean; forceIssue?: boolean },
  ): string | undefined {
    const dev = this.devices.get(deviceId);
    if (!dev) throw new Error("Gerät nicht gefunden.");
    const hadRevoked = Boolean(dev.token_revoked);
    dev.token_revoked = false;
    dev.allow_tokenless = true;
    dev.approved_at = new Date().toISOString();
    if (opts?.adminName) dev.approved_by = opts.adminName;
    if (opts?.mac && !dev.mac) dev.mac = opts.mac;
    let issued: string | undefined;
    if (opts?.forceIssue || (opts?.issueIfMissing !== false && (!dev.token_hash || hadRevoked))) {
      const secret = crypto.randomBytes(24).toString("base64url");
      dev.token_hash = sha256(secret);
      issued = `${dev.id}.${secret}`;
    }
    this.save();
    return issued;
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

  createSession(userId: number, meta?: { userAgent?: string; ip?: string }): { rawToken: string; csrfToken: string } {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = sha256(rawToken);
    const now = Math.floor(Date.now() / 1000);
    for (const [k, s] of this.sessions.entries()) {
      if (s.expiresAt < now) this.sessions.delete(k);
    }
    this.db.pruneExpiredSessions(now);
    const session: Session = {
      tokenHash,
      userId,
      expiresAt: now + SESSION_TTL_SECONDS,
      csrfToken,
    };
    this.sessions.set(tokenHash, session);
    this.db.saveSession({
      token_hash: tokenHash,
      user_id: userId,
      expires_at: session.expiresAt,
      csrf_token: csrfToken,
      created_at: new Date().toISOString(),
      user_agent: meta?.userAgent || null,
      ip: meta?.ip || null,
    });
    return { rawToken, csrfToken };
  }

  userForSession(rawToken: string | undefined): { user: User; session: Session } | undefined {
    if (!rawToken) return undefined;
    const tokenHash = sha256(rawToken);
    let session = this.sessions.get(tokenHash);
    if (!session) {
      const row = this.db.getSession(tokenHash);
      if (row) {
        session = {
          tokenHash: row.token_hash,
          userId: row.user_id,
          expiresAt: row.expires_at,
          csrfToken: row.csrf_token,
        };
        this.sessions.set(tokenHash, session);
      }
    }
    if (!session) return undefined;
    const now = Math.floor(Date.now() / 1000);
    if (session.expiresAt < now) {
      this.sessions.delete(tokenHash);
      this.db.deleteSession(tokenHash);
      return undefined;
    }
    const user = this.users.get(session.userId);
    if (!user || !user.active) return undefined;
    return { user, session };
  }

  exportBackupPayload(): {
    version: number;
    exported_at: string;
    vault_key_fingerprint: string;
    vault_canary: string;
    snapshot: PersistedSnapshot;
    sqlite: ReturnType<SmarthomeDatabase["exportSqliteTables"]>;
    checksum_sha256: string;
  } {
    const snapshot: PersistedSnapshot = {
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
      macropads: Array.from(this.macropads.values()),
    };
    const sqlite = this.db.exportSqliteTables();
    const version = 3;
    const vault_key_fingerprint = this.vault.getKeyFingerprint();
    const vault_canary = this.vault.createKeyCanary();
    const coreStr = JSON.stringify({ version, vault_key_fingerprint, vault_canary, snapshot, sqlite });
    return {
      version,
      exported_at: new Date().toISOString(),
      vault_key_fingerprint,
      vault_canary,
      snapshot,
      sqlite,
      checksum_sha256: sha256(coreStr),
    };
  }

  restoreBackupPayload(raw: unknown): { ok: boolean; error?: string } {
    if (!raw || typeof raw !== "object") return { ok: false, error: "Ungültiges Backup-Format." };
    const payload = raw as {
      version?: number;
      vault_key_fingerprint?: string;
      vault_canary?: string;
      snapshot?: PersistedSnapshot;
      sqlite?: ReturnType<SmarthomeDatabase["exportSqliteTables"]>;
      checksum_sha256?: string;
    };
    if (!payload.snapshot || !Array.isArray(payload.snapshot.users) || !Array.isArray(payload.snapshot.groups)) {
      return { ok: false, error: "Backup enthält keine gültigen Benutzer- oder Gruppendaten." };
    }
    const version = Number(payload.version ?? 2);
    if (!payload.checksum_sha256 || !/^[a-f0-9]{64}$/i.test(String(payload.checksum_sha256))) {
      return { ok: false, error: "Backup-Prüfsumme (checksum_sha256) fehlt oder ist ungültig." };
    }
    const checksumInput =
      version >= 3
        ? {
            version,
            vault_key_fingerprint: payload.vault_key_fingerprint,
            vault_canary: payload.vault_canary,
            snapshot: payload.snapshot,
            sqlite: payload.sqlite,
          }
        : {
            version,
            snapshot: payload.snapshot,
            sqlite: payload.sqlite,
          };
    const expected = sha256(JSON.stringify(checksumInput));
    if (expected !== payload.checksum_sha256) {
      return { ok: false, error: "Backup-Prüfsumme (SHA-256) stimmt nicht überein." };
    }

    // Verify SecretVault key compatibility before modifying DB or state
    if (payload.vault_canary && !this.vault.verifyKeyCanary(payload.vault_canary)) {
      return {
        ok: false,
        error: `Schlüssel-Fehler (SecretVault): Backup-Secrets sind mit Key-Fingerprint ${payload.vault_key_fingerprint || "unbekannt"} verschlüsselt, aktueller Key ist ${this.vault.getKeyFingerprint()}. Bitte ursprünglichen SMARTHOME_SECRET_KEY oder .secret.key setzen.`,
      };
    }
    if (Array.isArray(payload.snapshot.settings)) {
      for (const [k, v] of payload.snapshot.settings) {
        if (SECRET_SETTING_KEYS.has(k) && v && this.vault.isEncrypted(v) && !this.vault.tryDecrypt(v).ok) {
          return {
            ok: false,
            error: `Schlüssel-Fehler (SecretVault): Verschlüsseltes Geheimnis „${k}“ kann mit dem aktuellen Key nicht entschlüsselt werden.`,
          };
        }
      }
    }

    // Capture in-memory rollback state before touching SQLite or maps
    const prevState = {
      nextUserId: this.nextUserId,
      nextGroupId: this.nextGroupId,
      nextDeviceId: this.nextDeviceId,
      nextBundleId: this.nextBundleId,
      users: new Map(this.users),
      groups: new Map(this.groups),
      perms: new Map(this.perms),
      devices: new Map(this.devices),
      bundles: new Map(this.bundles),
      layouts: new Map(this.layouts),
      settings: new Map(this.settings),
      bleConfig: { ...this.bleConfig },
      bleIgnored: new Set(this.bleIgnored),
      macropads: new Map(this.macropads),
    };
    const prevSqlite = payload.sqlite ? this.db.exportSqliteTables() : null;

    try {
      if (payload.sqlite) {
        this.db.importSqliteTables(payload.sqlite);
      }

      const snap = payload.snapshot;
      this.nextUserId = snap.nextUserId || 1;
      this.nextGroupId = snap.nextGroupId || 1;
      this.nextDeviceId = snap.nextDeviceId || 1;
      this.nextBundleId = snap.nextBundleId || 1;
      this.users = new Map((snap.users || []).map((u) => [u.id, u]));
      this.groups = new Map((snap.groups || []).map((g) => [g.id, g]));
      if (!this.groups.has(UNASSIGNED_GROUP_ID)) {
        this.groups.set(UNASSIGNED_GROUP_ID, { id: UNASSIGNED_GROUP_ID, name: "Unzugeordnet" });
      }
      this.perms = new Map(snap.perms || []);
      const restoredMacropads = Array.isArray(snap.macropads)
        ? new Map(snap.macropads.map((m) => [m.id, normalizeMacropadController(m)]))
        : new Map(this.macropads);
      const restoredMpDeviceIds = new Set<number>();
      for (const mp of restoredMacropads.values()) {
        if (mp.smarthome_device_id) restoredMpDeviceIds.add(mp.smarthome_device_id);
      }
      this.devices = new Map(
        (snap.devices || []).map((d) => {
          const isMcu = d.kind === "microcontroller";
          const resolvedRole: DeviceRole | undefined = isMcu
            ? d.device_role === "macropad" || d.device_role === "microcontroller"
              ? d.device_role
              : d.device_type === "macropad" || restoredMpDeviceIds.has(d.id)
                ? "macropad"
                : "microcontroller"
            : undefined;
          const resolvedType: DeviceType = isMcu
            ? resolvedRole === "macropad"
              ? "macropad"
              : "microcontroller"
            : d.device_type;
          const resolvedUid =
            isMcu && resolvedRole === "macropad" && typeof d.macropad_user_id === "number"
              ? d.macropad_user_id
              : null;
          return [
            d.id,
            {
              ...d,
              device_role: resolvedRole,
              device_type: resolvedType,
              macropad_user_id: resolvedUid,
              studio_legacy_unscoped:
                isMcu && resolvedRole === "macropad" && resolvedUid === null && Boolean(d.studio_legacy_unscoped),
            },
          ];
        }),
      );
      this.bundles = new Map((snap.bundles || []).map((b) => [b.id, b]));
      this.layouts = new Map(snap.layouts || []);
      if (Array.isArray(snap.settings)) {
        this.settings.clear();
        for (const [k, v] of snap.settings) {
          if (SECRET_SETTING_KEYS.has(k) && v && !this.vault.isEncrypted(v)) {
            this.settings.set(k, this.vault.encrypt(v));
          } else {
            this.settings.set(k, v);
          }
        }
      }
      if (snap.bleConfig) this.bleConfig = { ...this.bleConfig, ...snap.bleConfig };
      this.bleIgnored = new Set(snap.bleIgnored || []);
      if (Array.isArray(snap.macropads)) {
        this.macropads = restoredMacropads;
      }
      this.save();
      return { ok: true };
    } catch (err) {
      // Roll back both in-memory maps and SQLite tables if anything failed mid-restore
      this.nextUserId = prevState.nextUserId;
      this.nextGroupId = prevState.nextGroupId;
      this.nextDeviceId = prevState.nextDeviceId;
      this.nextBundleId = prevState.nextBundleId;
      this.users = prevState.users;
      this.groups = prevState.groups;
      this.perms = prevState.perms;
      this.devices = prevState.devices;
      this.bundles = prevState.bundles;
      this.layouts = prevState.layouts;
      this.settings = prevState.settings;
      this.bleConfig = prevState.bleConfig;
      this.bleIgnored = prevState.bleIgnored;
      this.macropads = prevState.macropads;
      if (prevSqlite) {
        try {
          this.db.importSqliteTables(prevSqlite);
        } catch {
          // best effort rollback
        }
      }
      return { ok: false, error: err instanceof Error ? err.message : "Wiederherstellung fehlgeschlagen." };
    }
  }
}

export const InMemoryStore = Store;

let _defaultStore: Store | null = null;
function getDefaultStore(): Store {
  if (!_defaultStore) {
    _defaultStore = new Store();
  }
  return _defaultStore;
}

export const store: Store = new Proxy({} as Store, {
  get(_target, prop) {
    const instance = getDefaultStore();
    const val = Reflect.get(instance, prop, instance);
    return typeof val === "function" ? val.bind(instance) : val;
  },
  set(_target, prop, value) {
    const instance = getDefaultStore();
    return Reflect.set(instance, prop, value, instance);
  },
  has(_target, prop) {
    return prop in getDefaultStore();
  },
  ownKeys() {
    return Reflect.ownKeys(getDefaultStore());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getDefaultStore(), prop);
  },
});
