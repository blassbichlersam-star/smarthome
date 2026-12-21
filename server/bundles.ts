export type BundleType =
  | "switch"
  | "dimmer"
  | "rgb"
  | "rgbw"
  | "sensor"
  | "button"
  | "thermostat"
  | "cover"
  | "lock"
  | "fan"
  | "camera"
  | "alarm"
  | "energy_meter";

export interface BundleOptions {
  invert?: boolean;
  gamma?: number;
  fade_ms?: number;
  order?: string;
  sensor_driver?: string;
  bus?: "gpio" | "i2c" | "spi" | "adc" | "uart";
  i2c_addr?: string;
  unit?: string;
  stream_url?: string;
  min_temp?: number;
  max_temp?: number;
}

export interface BundleState {
  on?: boolean;
  brightness?: number;
  color?: string;
  white?: number;
  value?: number | string | boolean | null;
  pressed?: boolean;
  // Thermostat
  target_temp?: number;
  current_temp?: number | null;
  mode?: string;
  // Cover
  position?: number;
  action?: "open" | "close" | "stop";
  // Lock
  locked?: boolean;
  // Fan
  speed?: number;
  // Audio / Media volume (optional on controllable bundles)
  volume?: number;
  // Camera
  motion?: boolean;
  stream_url?: string;
  // Alarm
  armed?: boolean;
  triggered?: boolean;
  // Light effects / transitions (optional)
  effect?: string;
  transition_ms?: number;
  // Energy meter / Multi-metric sensor
  power_w?: number | null;
  voltage_v?: number | null;
  current_a?: number | null;
  energy_kwh?: number | null;
  metrics?: Record<string, number | boolean | string>;
}

export const AVAILABLE_EFFECTS = [
  "none",
  "pulse",
  "rainbow",
  "candle",
  "wave",
  "strobe",
  "fade",
  "warm_glow",
] as const;

export function normalizeColorHex(v: unknown): string | null {
  if (typeof v === "string") {
    const s = v.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
    const short = /^#([0-9a-fA-F]{3})$/.exec(s);
    if (short) {
      const [r, g, b] = short[1].toLowerCase().split("");
      return `#${r}${r}${g}${g}${b}${b}`;
    }
    return null;
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const obj = v as Record<string, unknown>;
    const r = Number(obj.r);
    const g = Number(obj.g);
    const b = Number(obj.b);
    if (
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b) &&
      r >= 0 && r <= 255 &&
      g >= 0 && g <= 255 &&
      b >= 0 && b <= 255
    ) {
      const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");
      return `#${hex(r)}${hex(g)}${hex(b)}`;
    }
  }
  return null;
}

export interface GroupCapabilities {
  power: boolean;
  brightness: boolean;
  color: boolean;
  white: boolean;
  effect: boolean;
  transition: boolean;
  speed: boolean;
  position: boolean;
  target_temp: boolean;
  lock: boolean;
  alarm: boolean;
  controllable_count: number;
  by_capability: {
    power: number[];
    brightness: number[];
    color: number[];
    white: number[];
    effect: number[];
  };
}

export function getBundleCapabilities(t: BundleType): {
  power: boolean;
  brightness: boolean;
  color: boolean;
  white: boolean;
  effect: boolean;
  transition: boolean;
  speed: boolean;
  position: boolean;
  target_temp: boolean;
  lock: boolean;
  alarm: boolean;
} {
  const isLight = t === "dimmer" || t === "rgb" || t === "rgbw";
  return {
    power: CONTROL.has(t),
    brightness: isLight,
    color: t === "rgb" || t === "rgbw",
    white: t === "rgbw",
    effect: t === "rgb" || t === "rgbw",
    transition: isLight,
    speed: t === "fan",
    position: t === "cover",
    target_temp: t === "thermostat",
    lock: t === "lock",
    alarm: t === "alarm",
  };
}

export function computeGroupCapabilities(bundles: Array<{ id: number; type: BundleType }>): GroupCapabilities {
  const caps: GroupCapabilities = {
    power: false,
    brightness: false,
    color: false,
    white: false,
    effect: false,
    transition: false,
    speed: false,
    position: false,
    target_temp: false,
    lock: false,
    alarm: false,
    controllable_count: 0,
    by_capability: { power: [], brightness: [], color: [], white: [], effect: [] },
  };
  for (const b of bundles) {
    const bc = getBundleCapabilities(b.type);
    if (bc.power) {
      caps.power = true;
      caps.controllable_count += 1;
      caps.by_capability.power.push(b.id);
    }
    if (bc.brightness) {
      caps.brightness = true;
      caps.by_capability.brightness.push(b.id);
    }
    if (bc.color) {
      caps.color = true;
      caps.by_capability.color.push(b.id);
    }
    if (bc.white) {
      caps.white = true;
      caps.by_capability.white.push(b.id);
    }
    if (bc.effect) {
      caps.effect = true;
      caps.by_capability.effect.push(b.id);
    }
    if (bc.transition) caps.transition = true;
    if (bc.speed) caps.speed = true;
    if (bc.position) caps.position = true;
    if (bc.target_temp) caps.target_temp = true;
    if (bc.lock) caps.lock = true;
    if (bc.alarm) caps.alarm = true;
  }
  return caps;
}

export function filterPayloadForBundle(t: BundleType, raw: Record<string, unknown>): Record<string, unknown> {
  if (!CONTROL.has(t)) return {};
  const bc = getBundleCapabilities(t);
  const out: Record<string, unknown> = {};
  if (typeof raw.on === "boolean" && bc.power) out.on = raw.on;
  if (typeof raw.brightness === "number" && Number.isFinite(raw.brightness) && bc.brightness) {
    out.brightness = Math.max(0, Math.min(100, Math.round(raw.brightness)));
  }
  if (raw.color !== undefined && bc.color) {
    const norm = normalizeColorHex(raw.color);
    if (norm) out.color = norm;
  }
  if (typeof raw.white === "number" && Number.isFinite(raw.white) && bc.white) {
    out.white = Math.max(0, Math.min(100, Math.round(raw.white)));
  }
  if (typeof raw.effect === "string" && bc.effect) {
    const eff = raw.effect.trim().toLowerCase().slice(0, 32);
    if (eff) out.effect = eff;
  }
  if (typeof raw.transition_ms === "number" && Number.isFinite(raw.transition_ms) && bc.transition) {
    out.transition_ms = Math.max(0, Math.min(30000, Math.round(raw.transition_ms)));
  }
  if (typeof raw.speed === "number" && Number.isFinite(raw.speed) && bc.speed) {
    out.speed = Math.max(0, Math.min(100, Math.round(raw.speed)));
  }
  if (typeof raw.position === "number" && Number.isFinite(raw.position) && bc.position) {
    out.position = Math.max(0, Math.min(100, Math.round(raw.position)));
  }
  if (typeof raw.target_temp === "number" && Number.isFinite(raw.target_temp) && bc.target_temp) {
    out.target_temp = Math.max(5, Math.min(35, Math.round(raw.target_temp * 2) / 2));
  }
  if (typeof raw.locked === "boolean" && bc.lock) out.locked = raw.locked;
  if (typeof raw.armed === "boolean" && bc.alarm) out.armed = raw.armed;
  if (typeof raw.mode === "string" && (bc.alarm || bc.target_temp)) out.mode = raw.mode;
  return out;
}

export const NEED: Record<BundleType, number> = {
  switch: 1,
  dimmer: 1,
  rgb: 3,
  rgbw: 4,
  sensor: 1,
  button: 1,
  thermostat: 1,
  cover: 1,
  lock: 1,
  fan: 1,
  camera: 1,
  alarm: 1,
  energy_meter: 1,
};

export const CONTROL = new Set<BundleType>([
  "switch",
  "dimmer",
  "rgb",
  "rgbw",
  "thermostat",
  "cover",
  "lock",
  "fan",
  "camera",
  "alarm",
]);

export function defaultState(t: BundleType): BundleState {
  switch (t) {
    case "switch":
      return { on: false };
    case "dimmer":
      return { on: false, brightness: 100 };
    case "rgb":
      return { on: false, color: "#ffffff", brightness: 100 };
    case "rgbw":
      return { on: false, color: "#ffffff", white: 0, brightness: 100 };
    case "sensor":
      return { value: null };
    case "button":
      return { pressed: false };
    case "thermostat":
      return { on: false, target_temp: 21, current_temp: null, mode: "heat" };
    case "cover":
      return { on: false, position: 0, action: "stop" };
    case "lock":
      return { on: false, locked: true };
    case "fan":
      return { on: false, speed: 50 };
    case "camera":
      return { on: true, motion: false };
    case "alarm":
      return { on: false, armed: false, triggered: false, mode: "disarmed" };
    case "energy_meter":
      return { value: 0, power_w: 0, voltage_v: 230, current_a: 0, energy_kwh: 0 };
  }
}

export function clean(t: BundleType, value: unknown, old: BundleState): BundleState {
  if (!CONTROL.has(t)) {
    throw new Error("Dieses Bundle kann nicht gesteuert werden.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0) {
    throw new Error("Ungültiger Wert.");
  }
  const s: BundleState = { ...defaultState(t), ...old };
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === "on" && typeof v === "boolean") {
      s.on = v;
      if (t === "lock") s.locked = !v;
      if (t === "alarm" && v === false) {
        s.armed = false;
        s.triggered = false;
        s.mode = "disarmed";
      } else if (t === "alarm" && v === true && !s.armed) {
        s.armed = true;
        s.mode = "armed_away";
      }
      if (t === "cover" && !("position" in (value as Record<string, unknown>))) {
        s.position = v ? 100 : 0;
        s.action = v ? "open" : "close";
      }
    } else if ((k === "brightness" || k === "white") && k in s && typeof v === "number" && Number.isFinite(v)) {
      s[k] = Math.max(0, Math.min(100, Math.trunc(v)));
    } else if (k === "color" && "color" in s) {
      const norm = normalizeColorHex(v);
      if (!norm) throw new Error("Ungültige Farbe (erwartet #rrggbb oder { r, g, b }).");
      s.color = norm;
    } else if (k === "effect" && (t === "rgb" || t === "rgbw") && typeof v === "string") {
      const eff = v.trim().toLowerCase().slice(0, 32);
      if (!eff || !/^[a-z0-9_-]+$/.test(eff)) throw new Error("Ungültiger Effekt.");
      s.effect = eff;
    } else if (k === "transition_ms" && (t === "dimmer" || t === "rgb" || t === "rgbw") && typeof v === "number" && Number.isFinite(v)) {
      s.transition_ms = Math.max(0, Math.min(30000, Math.round(v)));
    } else if (t === "thermostat" && k === "target_temp" && typeof v === "number" && Number.isFinite(v)) {
      s.target_temp = Math.max(5, Math.min(35, Math.round(v * 2) / 2));
    } else if (t === "thermostat" && k === "mode" && typeof v === "string" && ["heat", "cool", "auto", "off"].includes(v)) {
      s.mode = v;
      s.on = v !== "off";
    } else if (t === "cover" && k === "position" && typeof v === "number" && Number.isFinite(v)) {
      s.position = Math.max(0, Math.min(100, Math.round(v)));
      s.on = s.position > 0;
    } else if (t === "cover" && k === "action" && typeof v === "string" && ["open", "close", "stop"].includes(v)) {
      s.action = v as "open" | "close" | "stop";
      if (v === "open") {
        s.position = 100;
        s.on = true;
      } else if (v === "close") {
        s.position = 0;
        s.on = false;
      }
    } else if (t === "lock" && k === "locked" && typeof v === "boolean") {
      s.locked = v;
      s.on = !v;
    } else if (t === "fan" && k === "speed" && typeof v === "number" && Number.isFinite(v)) {
      s.speed = Math.max(0, Math.min(100, Math.round(v)));
      if (s.speed === 0) s.on = false;
    } else if (k === "volume" && typeof v === "number" && Number.isFinite(v)) {
      s.volume = Math.max(0, Math.min(100, Math.round(v)));
    } else if (t === "alarm" && k === "armed" && typeof v === "boolean") {
      s.armed = v;
      s.on = v || Boolean(s.triggered);
      if (!v) {
        s.triggered = false;
        s.mode = "disarmed";
      } else if (s.mode === "disarmed") {
        s.mode = "armed_away";
      }
    } else if (t === "alarm" && k === "triggered" && typeof v === "boolean") {
      s.triggered = v;
      if (v) {
        s.armed = true;
        s.on = true;
        s.mode = "triggered";
      }
    } else if (
      t === "alarm" &&
      k === "mode" &&
      typeof v === "string" &&
      ["disarmed", "armed_home", "armed_away", "triggered"].includes(v)
    ) {
      s.mode = v;
      s.armed = v !== "disarmed";
      s.triggered = v === "triggered";
      s.on = s.armed;
    } else {
      throw new Error(`Ungültiges Feld: ${k}`);
    }
  }
  return s;
}

export function validOptions(t: BundleType, o: unknown): BundleOptions {
  if (!o || typeof o !== "object" || Array.isArray(o)) {
    throw new Error("Ungültige Optionen.");
  }
  const raw = o as Record<string, unknown>;
  const out: BundleOptions = {};
  if (raw.invert) {
    out.invert = true;
  }
  if (raw.gamma !== undefined && raw.gamma !== null && raw.gamma !== 0 && raw.gamma !== "") {
    const g = Number(raw.gamma);
    if (!Number.isFinite(g) || g <= 0 || g > 4) {
      throw new Error("Gamma muss zwischen 0 und 4 liegen.");
    }
    out.gamma = g;
  }
  const f = raw.fade_ms ? Number.parseInt(String(raw.fade_ms), 10) : 0;
  if (!Number.isFinite(f) || f < 0 || f > 10000) {
    throw new Error("Fade-Zeit: 0 bis 10000 ms.");
  }
  if (f > 0) {
    out.fade_ms = f;
  }
  if (t === "rgb" || t === "rgbw") {
    const base = t === "rgbw" ? "RGBW" : "RGB";
    const order = String(raw.order || base).toUpperCase();
    if (order.split("").sort().join("") !== base.split("").sort().join("")) {
      throw new Error(`Reihenfolge muss ${base} je einmal enthalten.`);
    }
    out.order = order;
  }
  if (typeof raw.sensor_driver === "string" && raw.sensor_driver.trim()) {
    out.sensor_driver = raw.sensor_driver.trim().slice(0, 40);
  }
  if (typeof raw.bus === "string" && ["gpio", "i2c", "spi", "adc", "uart"].includes(raw.bus)) {
    out.bus = raw.bus as BundleOptions["bus"];
  }
  if (typeof raw.i2c_addr === "string" && raw.i2c_addr.trim()) {
    out.i2c_addr = raw.i2c_addr.trim().slice(0, 12);
  }
  if (typeof raw.unit === "string" && raw.unit.trim()) {
    out.unit = raw.unit.trim().slice(0, 16);
  }
  if (typeof raw.stream_url === "string" && raw.stream_url.trim()) {
    out.stream_url = raw.stream_url.trim().slice(0, 256);
  }
  return out;
}

function duty(v: number, o: BundleOptions): number {
  let clamped = Math.max(0, Math.min(1, v));
  if (o.gamma) {
    clamped = Math.pow(clamped, o.gamma);
  }
  const d = Math.round(clamped * 255);
  return o.invert ? 255 - d : d;
}

export function toPins(
  t: BundleType,
  pins: number[],
  o: BundleOptions,
  s: BundleState,
): Record<number, number> {
  const br = s.on ? (s.brightness ?? 100) / 100 : 0;
  if (t === "switch" || t === "camera") {
    return { [pins[0]]: duty(s.on ? 1 : 0, o) };
  }
  if (t === "dimmer") {
    return { [pins[0]]: duty(br, o) };
  }
  if (t === "thermostat") {
    const heatActive = Boolean(s.on) && (s.current_temp == null || (s.target_temp ?? 21) > s.current_temp);
    return { [pins[0]]: duty(heatActive ? 1 : 0, o) };
  }
  if (t === "cover") {
    return { [pins[0]]: duty((s.position ?? (s.on ? 100 : 0)) / 100, o) };
  }
  if (t === "lock") {
    const unlocked = s.locked !== undefined ? !s.locked : Boolean(s.on);
    return { [pins[0]]: duty(unlocked ? 1 : 0, o) };
  }
  if (t === "fan") {
    const spd = s.on ? (s.speed ?? 100) / 100 : 0;
    return { [pins[0]]: duty(spd, o) };
  }
  if (t === "alarm") {
    return { [pins[0]]: duty(s.triggered || s.armed || s.on ? 1 : 0, o) };
  }
  if (t === "sensor" || t === "button" || t === "energy_meter") {
    return {};
  }
  const c = s.color || "#ffffff";
  const ch: Record<string, number> = {
    R: (Number.parseInt(c.slice(1, 3), 16) / 255) * br,
    G: (Number.parseInt(c.slice(3, 5), 16) / 255) * br,
    B: (Number.parseInt(c.slice(5, 7), 16) / 255) * br,
  };
  if (t === "rgbw") {
    ch.W = ((s.white ?? 0) / 100) * br;
  }
  const order = o.order || (t === "rgbw" ? "RGBW" : "RGB");
  const out: Record<number, number> = {};
  for (let i = 0; i < pins.length; i++) {
    out[pins[i]] = duty(ch[order[i]], o);
  }
  return out;
}
