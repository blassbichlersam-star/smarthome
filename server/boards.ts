import fs from "node:fs";
import path from "node:path";

export interface PinDef {
  gpio: number | null;
  label: string;
  capabilities: string[];
  flags: string[];
  variant_flags?: Record<string, string[]>;
  variants?: string[];
  notes?: string;
  side?: string;
  pos?: number;
  verified?: boolean;
  [key: string]: unknown;
}

export interface BoardVariant {
  id: string;
  name: string;
  diff?: string;
  [key: string]: unknown;
}

export interface BoardDef {
  id: string;
  name: string;
  chip: string;
  verified: boolean;
  notes?: string;
  variants: BoardVariant[];
  pins: PinDef[];
  [key: string]: unknown;
}

export interface PinAssignment {
  gpio: number;
  function: string;
  role?: string | null;
  label?: string | null;
  risky_ack?: boolean;
}

export const FUNCTIONS: Record<string, { label: string; cap: string; roles: string[] }> = {
  digital_out: { label: "Digitaler Ausgang", cap: "digital_out", roles: [] },
  pwm_out: { label: "PWM-Ausgang", cap: "pwm", roles: [] },
  digital_in: { label: "Digitaler Eingang", cap: "digital_in", roles: [] },
  adc: { label: "Analogeingang (ADC)", cap: "adc", roles: [] },
  button: { label: "Taster", cap: "digital_in", roles: [] },
  i2c: { label: "I²C", cap: "i2c", roles: ["sda", "scl"] },
  spi: { label: "SPI", cap: "spi", roles: ["sck", "mosi", "miso", "cs"] },
  uart: { label: "UART", cap: "uart", roles: ["tx", "rx"] },
};

export const RISKY = ["strapping", "flash", "usb"] as const;

export function loadBoards(directory?: string): Record<string, BoardDef> {
  const dir = directory || path.resolve(process.cwd(), "boards");
  const out: Record<string, BoardDef> = {};
  if (!fs.existsSync(dir)) return out;
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const raw = fs.readFileSync(path.join(dir, file), "utf-8");
    const board = JSON.parse(raw) as BoardDef;
    out[board.id] = board;
  }
  return out;
}

export function effectivePins(board: BoardDef, variant: string): Record<number, PinDef> {
  const allVariants = board.variants.map((v) => v.id);
  const res: Record<number, PinDef> = {};
  for (const p of board.pins) {
    const allowedVariants = p.variants ?? allVariants;
    if (p.gpio === null || !allowedVariants.includes(variant)) continue;
    const vFlags = p.variant_flags?.[variant] ?? [];
    const flags = Array.from(new Set([...(p.flags || []), ...vFlags]));
    res[p.gpio] = { ...p, flags };
  }
  return res;
}

export function validatePins(board: BoardDef, variant: string, items: PinAssignment[]): string[] {
  if (!board.variants.some((v) => v.id === variant)) {
    return [`Variante '${variant}' gibt es bei ${board.name} nicht.`];
  }
  const pins = effectivePins(board, variant);
  const errs: string[] = [];
  const seen = new Set<number>();
  const bus = new Map<string, number>();

  for (const it of items) {
    const g = it.gpio;
    const fn = it.function;
    const role = it.role ?? null;
    const p = pins[g];
    const f = FUNCTIONS[fn];

    if (!p) {
      errs.push(`GPIO ${g} gibt es bei ${board.name} (Variante ${variant}) nicht oder er ist kein GPIO.`);
      continue;
    }
    if (seen.has(g)) {
      errs.push(`GPIO ${g} ist doppelt belegt.`);
      continue;
    }
    seen.add(g);

    if (!f) {
      errs.push(`GPIO ${g}: unbekannte Funktion '${fn}'.`);
      continue;
    }
    if (!p.capabilities.includes(f.cap)) {
      const why = p.flags.includes("input_only")
        ? "ist ein reiner Eingang"
        : f.cap === "adc" && (p.notes || "").includes("ADC2")
          ? "kann ADC bei aktivem WLAN nicht"
          : "unterstützt das nicht";
      errs.push(`GPIO ${g} ${why} und kann daher nicht als '${f.label}' dienen.`);
    }
    const risky = RISKY.filter((x) => p.flags.includes(x));
    if (risky.length && !it.risky_ack) {
      errs.push(`GPIO ${g} ist riskant (${risky.join(", ")}); Zuweisung nur mit ausdrücklicher Bestätigung (risky_ack).`);
    }
    if (f.roles.length > 0) {
      if (!role || !f.roles.includes(role)) {
        errs.push(`GPIO ${g}: '${f.label}' braucht eine Rolle (${f.roles.join(", ")}).`);
      } else {
        const key = `${fn}:${role}`;
        if (bus.has(key)) {
          errs.push(`${f.label}-Rolle '${role}' ist schon an GPIO ${bus.get(key)} vergeben.`);
        } else {
          bus.set(key, g);
        }
      }
    } else if (role) {
      errs.push(`GPIO ${g}: '${f.label}' hat keine Rollen.`);
    }
  }
  return errs;
}
