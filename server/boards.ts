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

export type HardwareProtocol =
  | "wifi"
  | "ble"
  | "mqtt"
  | "http"
  | "websocket"
  | "serial"
  | "usb"
  | "gpio"
  | "pwm"
  | "adc"
  | "i2c"
  | "spi"
  | "uart"
  | "zigbee"
  | "thread"
  | "onewire"
  | "can";

export interface BoardDef {
  id: string;
  name: string;
  chip: string;
  manufacturer?: string;
  architecture?: string;
  supported_protocols?: HardwareProtocol[];
  verified: boolean;
  notes?: string;
  sources?: string[];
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

function defaultHardwareMeta(board: BoardDef): {
  manufacturer: string;
  architecture: string;
  supported_protocols: HardwareProtocol[];
} {
  const chip = String(board.chip || "").toLowerCase();
  if (chip === "esp32s2") {
    return {
      manufacturer: "Espressif",
      architecture: "ESP32-S2 (Xtensa LX7)",
      supported_protocols: ["wifi", "mqtt", "http", "websocket", "serial", "usb", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "esp32h2") {
    return {
      manufacturer: "Espressif",
      architecture: "ESP32-H2 (RISC-V BLE / 802.15.4)",
      supported_protocols: ["ble", "zigbee", "thread", "serial", "usb", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip.startsWith("esp32")) {
    const archMap: Record<string, string> = {
      esp32: "ESP32 (Xtensa LX6)",
      esp32s3: "ESP32-S3 (Xtensa LX7)",
      esp32c3: "ESP32-C3 (RISC-V)",
      esp32c6: "ESP32-C6 (RISC-V Wi-Fi 6 / BLE 5 / 802.15.4)",
    };
    const isC6 = chip === "esp32c6";
    return {
      manufacturer: "Espressif",
      architecture: archMap[chip] || chip.toUpperCase(),
      supported_protocols: isC6
        ? ["wifi", "ble", "mqtt", "http", "websocket", "serial", "usb", "gpio", "pwm", "adc", "i2c", "spi", "uart", "zigbee", "thread"]
        : ["wifi", "ble", "mqtt", "http", "websocket", "serial", "usb", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "esp8266") {
    return {
      manufacturer: "Espressif",
      architecture: "ESP8266 (Xtensa L106)",
      supported_protocols: ["wifi", "mqtt", "http", "websocket", "serial", "usb", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "atmega328p" || chip === "atmega2560") {
    return {
      manufacturer: "Arduino",
      architecture: chip === "atmega2560" ? "AVR (ATmega2560)" : "AVR (ATmega328P)",
      supported_protocols: ["usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "ra4m1_esp32s3") {
    return {
      manufacturer: "Arduino",
      architecture: "Renesas RA4M1 + ESP32-S3",
      supported_protocols: ["wifi", "ble", "mqtt", "http", "websocket", "usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart", "can"],
    };
  }
  if (chip === "rp2040w" || chip === "rp2350w") {
    return {
      manufacturer: "Raspberry Pi",
      architecture: chip === "rp2350w" ? "ARM Cortex-M33 (RP2350 + CYW43439)" : "ARM Cortex-M0+ (RP2040 + CYW43439)",
      supported_protocols: ["wifi", "ble", "mqtt", "http", "websocket", "usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "rp2040" || chip === "rp2350") {
    return {
      manufacturer: "Raspberry Pi",
      architecture: chip === "rp2350" ? "ARM Cortex-M33 (RP2350)" : "ARM Cortex-M0+ (RP2040)",
      supported_protocols: ["usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "bcm2710" || chip === "bcm2711" || chip === "bcm2712") {
    return {
      manufacturer: "Raspberry Pi",
      architecture: chip === "bcm2712" ? "ARM Cortex-A76 (BCM2712)" : chip === "bcm2711" ? "ARM Cortex-A72 (BCM2711)" : "ARM Cortex-A53 (BCM2710A1)",
      supported_protocols: ["wifi", "ble", "mqtt", "http", "websocket", "usb", "serial", "gpio", "pwm", "i2c", "spi", "uart"],
    };
  }
  if (chip === "nrf52840") {
    return {
      manufacturer: "Nordic Semiconductor",
      architecture: "ARM Cortex-M4F (nRF52840)",
      supported_protocols: ["ble", "zigbee", "thread", "usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "mgm240s") {
    return {
      manufacturer: "Arduino / Silicon Labs",
      architecture: "ARM Cortex-M33 (MGM240S)",
      supported_protocols: ["ble", "thread", "usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  if (chip === "imxrt1062") {
    return {
      manufacturer: "PJRC",
      architecture: "ARM Cortex-M7 (i.MX RT1062, 600 MHz)",
      supported_protocols: ["usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart", "can"],
    };
  }
  if (chip === "stm32f411") {
    return {
      manufacturer: "STMicroelectronics",
      architecture: "ARM Cortex-M4 (STM32F411CEU6)",
      supported_protocols: ["usb", "serial", "gpio", "pwm", "adc", "i2c", "spi", "uart"],
    };
  }
  return {
    manufacturer: "Generisch",
    architecture: chip.toUpperCase() || "Mikrocontroller",
    supported_protocols: ["usb", "serial", "gpio", "uart"],
  };
}

export function loadBoards(directory?: string): Record<string, BoardDef> {
  const dir = directory || path.resolve(process.cwd(), "boards");
  const out: Record<string, BoardDef> = {};
  if (!fs.existsSync(dir)) return out;
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const raw = fs.readFileSync(path.join(dir, file), "utf-8");
    const board = JSON.parse(raw) as BoardDef;
    const defaults = defaultHardwareMeta(board);
    board.manufacturer = board.manufacturer || defaults.manufacturer;
    board.architecture = board.architecture || defaults.architecture;
    board.supported_protocols =
      Array.isArray(board.supported_protocols) && board.supported_protocols.length > 0
        ? board.supported_protocols
        : defaults.supported_protocols;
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
