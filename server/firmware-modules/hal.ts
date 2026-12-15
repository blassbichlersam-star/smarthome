import type { ChipCapabilities, ControllerFamily, RequiredArduinoLibrary } from "./types.js";

export function platformIoBoardFor(boardId: string, chip: string): { platform: string; board: string } {
  const chipNorm = String(chip || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const c = chipNorm ? `${chipNorm} ${String(boardId || "").toLowerCase()}` : `${boardId} ${chip}`.toLowerCase();
  if (chipNorm === "esp32c6") return { platform: "espressif32", board: "esp32-c6-devkitc-1" };
  if (chipNorm === "esp32c3") return { platform: "espressif32", board: "esp32-c3-devkitm-1" };
  if (chipNorm === "esp32s2") return { platform: "espressif32", board: "lolin_s2_mini" };
  if (chipNorm === "esp32h2") return { platform: "espressif32", board: "esp32-h2-devkitm-1" };
  if (c.includes("esp-01s")) return { platform: "espressif8266", board: "esp01_1m" };
  if (c.includes("esp8266") || c.includes("nodemcu") || c.includes("esp8266-d1-mini")) {
    return { platform: "espressif8266", board: c.includes("d1") ? "d1_mini" : "nodemcuv2" };
  }
  if (c.includes("esp32-cam")) return { platform: "espressif32", board: "esp32cam" };
  if (c.includes("esp32-wrover")) return { platform: "espressif32", board: "esp-wrover-kit" };
  if (c.includes("esp32-wroom-d1-mini")) return { platform: "espressif32", board: "wemos_d1_mini32" };
  if (c.includes("m5stack-atoms3")) return { platform: "espressif32", board: "m5stack-atoms3" };
  if (c.includes("m5stack-atom")) return { platform: "espressif32", board: "m5stack-atom" };
  if (c.includes("m5stack-stickc")) return { platform: "espressif32", board: "m5stick-c" };
  if (c.includes("m5stack-core")) return { platform: "espressif32", board: "m5stack-core-esp32" };
  if (c.includes("lilygo-t-display-s3")) return { platform: "espressif32", board: "lilygo-t-display-s3" };
  if (c.includes("adafruit-feather-esp32-s3")) return { platform: "espressif32", board: "adafruit_feather_esp32s3" };
  if (c.includes("lolin-s3")) return { platform: "espressif32", board: "lolin_s3" };
  if (c.includes("arduino-nano-esp32")) return { platform: "espressif32", board: "arduino_nano_esp32" };
  if (c.includes("esp32s3-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32s3" };
  if (c.includes("esp32c3-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32c3" };
  if (c.includes("esp32c6-xiao")) return { platform: "espressif32", board: "seeed_xiao_esp32c6" };
  if (c.includes("h2") || c.includes("esp32h2")) return { platform: "espressif32", board: "esp32-h2-devkitm-1" };
  if (c.includes("s3") || c.includes("esp32s3")) return { platform: "espressif32", board: "esp32-s3-devkitc-1" };
  if (c.includes("s2") || c.includes("esp32s2")) return { platform: "espressif32", board: "lolin_s2_mini" };
  if (c.includes("c3") || c.includes("esp32c3")) return { platform: "espressif32", board: "esp32-c3-devkitm-1" };
  if (c.includes("c6") || c.includes("esp32c6")) return { platform: "espressif32", board: "esp32-c6-devkitc-1" };
  if (c.includes("uno-r4") || c.includes("ra4m1")) return { platform: "renesas-ra", board: "uno_r4_wifi" };
  if (c.includes("mega") || c.includes("2560")) return { platform: "atmelavr", board: "megaatmega2560" };
  if (c.includes("arduino-uno")) return { platform: "atmelavr", board: "uno" };
  if (c.includes("arduino-nano-matter") || c.includes("mgm240s")) {
    return { platform: "siliconlabsefm32", board: "arduino_nano_matter" };
  }
  if (c.includes("arduino-nano")) return { platform: "atmelavr", board: "nanoatmega328" };
  if (c.includes("seeed-xiao-rp2040")) return { platform: "raspberrypi", board: "seeed_xiao_rp2040" };
  if (c.includes("pico-2-w") || c.includes("rp2350w")) return { platform: "raspberrypi", board: "rpipico2w" };
  if (c.includes("pico-2") || c.includes("rp2350")) return { platform: "raspberrypi", board: "rpipico2" };
  if (c.includes("pico")) return { platform: "raspberrypi", board: "rpipicow" };
  if (c.includes("nrf52840")) return { platform: "nordicnrf52", board: "nrf52840_dk" };
  if (c.includes("teensy-41")) return { platform: "teensy", board: "teensy41" };
  if (c.includes("teensy-40") || c.includes("imxrt1062")) return { platform: "teensy", board: "teensy40" };
  if (c.includes("stm32")) return { platform: "ststm32", board: "blackpill_f411ce" };
  return { platform: "espressif32", board: "esp32dev" };
}

export function resolveEsp32Fqbn(chipRaw: string): { supported: boolean; fqbn: string; reason?: string } {
  const chip = String(chipRaw || "esp32").trim().toLowerCase();
  if (chip === "esp32s3") return { supported: true, fqbn: "esp32:esp32:esp32s3:CDCOnBoot=cdc" };
  if (chip === "esp32s2") return { supported: true, fqbn: "esp32:esp32:esp32s2:CDCOnBoot=cdc" };
  if (chip === "esp32c3") return { supported: true, fqbn: "esp32:esp32:esp32c3" };
  if (chip === "esp32c6") return { supported: true, fqbn: "esp32:esp32:esp32c6" };
  if (chip === "esp32c5") return { supported: true, fqbn: "esp32:esp32:esp32c5" };
  if (chip === "esp32h2") return { supported: true, fqbn: "esp32:esp32:esp32h2" };
  if (chip === "esp32") return { supported: true, fqbn: "esp32:esp32:esp32" };
  return {
    supported: false,
    fqbn: "",
    reason: `Direktes ESP32-Flashen per arduino-cli wird für '${chip}' nicht direkt unterstützt. Bitte nutze den manuellen Sketch/Export für dieses Board.`,
  };
}

export function inferControllerFamily(boardId: string, chip: string): ControllerFamily {
  const comb = `${boardId} ${chip}`.toLowerCase();
  if (comb.includes("esp32") || comb.includes("esp8266") || comb.includes("esp-01")) return "esp32";
  if (comb.includes("rp2040") || comb.includes("rp2350") || comb.includes("pico")) return "rp2040";
  if (comb.includes("arduino") || comb.includes("atmega") || comb.includes("ra4m1") || comb.includes("uno") || comb.includes("nano") || comb.includes("mega")) {
    return "arduino";
  }
  return "other";
}

export function getChipCapabilities(chipRaw: string, boardId = ""): ChipCapabilities {
  const chip = String(chipRaw || "esp32").trim().toLowerCase();
  const isEsp32 = chip.startsWith("esp32");
  const isEsp8266 = chip === "esp8266" || boardId.toLowerCase().includes("esp8266");
  // ESP32-S2 has NO Bluetooth/BLE hardware
  const supportsBle = isEsp32 && chip !== "esp32s2";
  const supportsNativeUsbHid = chip === "esp32s2" || chip === "esp32s3";
  const supportsWifi = chip.startsWith("esp") || chip === "rp2040w" || chip === "rp2350w" || chip === "ra4m1";
  const pio = platformIoBoardFor(boardId || chip, chip);
  const fqbnInfo = resolveEsp32Fqbn(chip);

  return {
    chip,
    family: inferControllerFamily(boardId, chip),
    supportsBle,
    supportsNativeUsbHid,
    supportsWifi,
    isEsp8266,
    isEsp32,
    requiredCore: isEsp32 ? "esp32:esp32 (3.x)" : pio.platform,
    platformioPlatform: pio.platform,
    platformioBoard: pio.board,
    fqbn: fqbnInfo.fqbn,
    fqbnSupported: fqbnInfo.supported,
    fqbnUnsupportedReason: fqbnInfo.reason,
  };
}

export function extractRequiredArduinoLibraries(sketchIno: string): RequiredArduinoLibrary[] {
  const libs: RequiredArduinoLibrary[] = [];
  if (sketchIno.includes("<Adafruit_NeoPixel.h>")) {
    libs.push({
      name: "Adafruit NeoPixel",
      include: "Adafruit_NeoPixel.h",
      authorHint: "Adafruit",
      reason: "WS2812 / NeoPixel Status- & Zusatz-LEDs",
    });
  }
  if (sketchIno.includes("<WebSocketsClient.h>")) {
    libs.push({
      name: "WebSockets",
      include: "WebSocketsClient.h",
      authorHint: "Markus Sattler (Links2004)",
      reason: "SmartHome WebSocket-Verbindung",
    });
  }
  if (sketchIno.includes("<ArduinoJson.h>")) {
    libs.push({
      name: "ArduinoJson",
      include: "ArduinoJson.h",
      authorHint: "Benoit Blanchon",
      reason: "SmartHome JSON-Nachrichten",
    });
  }
  return libs;
}

export function buildLibraryGuardsBlock(libs: RequiredArduinoLibrary[], usesBleDevice: boolean): {
  headerNotes: string;
  guards: string;
} {
  const lines: string[] = [];
  if (usesBleDevice) {
    lines.push(
      `#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 4`,
      `#error "ESP32 Board-Paket 4.x entfernt BLEDevice.h. Bitte im Arduino Boardverwalter 'esp32' Version 3.x (z. B. 3.3.x) auswaehlen oder direkt ueber Macropad Studio flashen."`,
      `#endif`,
    );
  }
  for (const lib of libs) {
    lines.push(
      `#if defined(__has_include) && !__has_include(<${lib.include}>)`,
      `#error "Fehlende Bibliothek '${lib.name}' (${lib.authorHint}): Bitte im Arduino Bibliotheksverwalter installieren oder direkt ueber Macropad Studio flashen."`,
      `#endif`,
    );
  }

  const headerNotes = [
    ` * Arduino IDE Hinweise: Board-Paket 'esp32' Version 3.x${usesBleDevice ? " (erforderlich fuer BLEDevice.h)" : ""}`,
    libs.length > 0
      ? ` * Benoetigte Bibliotheken (Bibliotheksverwalter): ${libs.map((l) => `${l.name} [${l.authorHint}]`).join(", ")}`
      : " * Benoetigte Bibliotheken: Keine zusaetzlichen externen Bibliotheken erforderlich",
  ].join("\n");

  return {
    headerNotes,
    guards: lines.join("\n"),
  };
}
