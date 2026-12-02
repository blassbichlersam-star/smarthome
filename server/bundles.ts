export type BundleType = "switch" | "dimmer" | "rgb" | "rgbw" | "sensor" | "button";

export interface BundleOptions {
  invert?: boolean;
  gamma?: number;
  fade_ms?: number;
  order?: string;
}

export interface BundleState {
  on?: boolean;
  brightness?: number;
  color?: string;
  white?: number;
  value?: number | string | boolean | null;
  pressed?: boolean;
}

export const NEED: Record<BundleType, number> = {
  switch: 1,
  dimmer: 1,
  rgb: 3,
  rgbw: 4,
  sensor: 1,
  button: 1,
};

export const CONTROL = new Set<BundleType>(["switch", "dimmer", "rgb", "rgbw"]);
const HEX = /^#[0-9a-fA-F]{6}$/;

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
    } else if ((k === "brightness" || k === "white") && k in s && typeof v === "number" && Number.isFinite(v)) {
      s[k] = Math.max(0, Math.min(100, Math.trunc(v)));
    } else if (k === "color" && "color" in s && typeof v === "string" && HEX.test(v)) {
      s.color = v.toLowerCase();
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
  if (t === "switch") {
    return { [pins[0]]: duty(s.on ? 1 : 0, o) };
  }
  if (t === "dimmer") {
    return { [pins[0]]: duty(br, o) };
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
