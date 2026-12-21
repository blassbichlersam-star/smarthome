import { ESPLoader, Transport } from "/vendor/esptool.mjs";

const USB_KNOWN = [
  { vid: 0x303a, pid: 0x1001, chip: "ESP32-S3 / C3 / C6", board_id: "esp32s3-devkitc-1", manufacturer: "Espressif USB-JTAG", isEsp: true },
  { vid: 0x303a, pid: 0x0002, chip: "ESP32-S2", board_id: "esp32s2-mini", manufacturer: "Espressif USB-CDC", isEsp: true },
  { vid: 0x303a, pid: null, chip: "ESP32 (Native USB)", board_id: "esp32c3-supermini", manufacturer: "Espressif", isEsp: true },
  { vid: 0x10c4, pid: 0xea60, chip: "ESP32 (CP210x)", board_id: "esp32-devkit-30", manufacturer: "Silicon Labs / Espressif", isEsp: true },
  { vid: 0x1a86, pid: 0x55d4, chip: "ESP32 (CH9102)", board_id: "esp32-devkit-30", manufacturer: "WCH / Espressif", isEsp: true },
  { vid: 0x1a86, pid: 0x7523, chip: "ESP32 / ESP8266 (CH340)", board_id: "esp32-devkit-30", manufacturer: "WCH", isEsp: true },
  { vid: 0x0403, pid: null, chip: "ESP32 / FTDI UART", board_id: "esp32-devkit-30", manufacturer: "FTDI", isEsp: true },
  { vid: 0x2e8a, pid: 0x000f, chip: "RP2350 (Raspberry Pi Pico 2 W)", board_id: "rpi-pico-2-w", manufacturer: "Raspberry Pi", isEsp: false },
  { vid: 0x2e8a, pid: null, chip: "RP2040 (Raspberry Pi Pico)", board_id: "rpi-pico-w", manufacturer: "Raspberry Pi", isEsp: false },
  { vid: 0x2341, pid: 0x0070, chip: "ESP32-S3 (Arduino Nano ESP32)", board_id: "arduino-nano-esp32", manufacturer: "Arduino", isEsp: true },
  { vid: 0x2341, pid: 0x1002, chip: "RA4M1 + ESP32-S3 (Arduino Uno R4 WiFi)", board_id: "arduino-uno-r4-wifi", manufacturer: "Arduino", isEsp: false },
  { vid: 0x2341, pid: 0x0042, chip: "ATmega2560 (Arduino Mega 2560)", board_id: "arduino-mega-2560", manufacturer: "Arduino", isEsp: false },
  { vid: 0x2341, pid: 0x0010, chip: "ATmega2560 (Arduino Mega 2560)", board_id: "arduino-mega-2560", manufacturer: "Arduino", isEsp: false },
  { vid: 0x2341, pid: 0x0043, chip: "ATmega328P (Arduino Uno)", board_id: "arduino-uno", manufacturer: "Arduino", isEsp: false },
  { vid: 0x2341, pid: null, chip: "Arduino USB", board_id: "arduino-nano", manufacturer: "Arduino", isEsp: false },
  { vid: 0x0483, pid: 0x5740, chip: "STM32F411 (BlackPill)", board_id: "stm32-blackpill-f411", manufacturer: "STMicroelectronics", isEsp: false },
];

const portSessions = new Map();

function matchUsbIds(info) {
  const vid = info?.usbVendorId;
  const pid = info?.usbProductId;
  if (!vid) return null;
  return (
    USB_KNOWN.find((x) => x.vid === vid && x.pid === pid) ||
    USB_KNOWN.find((x) => x.vid === vid && x.pid === null) ||
    null
  );
}

export function boardIdForChip(chipName, fallbackBoard = "esp32-devkit-30") {
  const c = String(chipName || "").toLowerCase();
  if (c.includes("nano esp32")) return "arduino-nano-esp32";
  if (c.includes("uno r4") || c.includes("ra4m1")) return "arduino-uno-r4-wifi";
  if (c.includes("mega") || c.includes("2560")) return "arduino-mega-2560";
  if (c.includes("xiao") && c.includes("s3")) return "esp32s3-xiao";
  if (c.includes("xiao") && c.includes("c3")) return "esp32c3-xiao";
  if (c.includes("xiao") && c.includes("c6")) return "esp32c6-xiao";
  if (c.includes("atom")) return "m5stack-atom-lite";
  if (c.includes("waveshare") && c.includes("c6")) return "waveshare-esp32c6-lcd-147";
  if (c.includes("s3")) return "esp32s3-devkitc-1";
  if (c.includes("s2")) return "esp32s2-mini";
  if (c.includes("c3")) return "esp32c3-supermini";
  if (c.includes("c6")) return "esp32c6-devkitc-1";
  if (c.includes("8266") && c.includes("d1")) return "esp8266-d1-mini";
  if (c.includes("8266")) return "esp8266-nodemcu";
  if (c.includes("esp32") && c.includes("d1")) return "esp32-wroom-d1-mini";
  if (c.includes("esp32")) return "esp32-devkit-30";
  if (c.includes("rp2350") || c.includes("pico 2 w")) return "rpi-pico-2-w";
  if (c.includes("pico 2")) return "rpi-pico-2";
  if (c.includes("rp2040") || c.includes("pico")) return "rpi-pico-w";
  if (c.includes("stm32") || c.includes("blackpill")) return "stm32-blackpill-f411";
  if (c.includes("uno")) return "arduino-uno";
  if (c.includes("nano") || c.includes("atmega")) return "arduino-nano";
  return fallbackBoard;
}

function bufferToBinaryString(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return out;
}

async function safeClosePort(port) {
  try {
    if (port?.readable?.locked) {
      // let reader cancel
    }
    if (port && (port.readable || port.writable)) {
      await port.close();
    }
  } catch {
    // ignore close errors
  }
}

async function queryRunningFirmwareOverSerial(port, onLog) {
  let reader = null;
  let writer = null;
  try {
    if (!port.readable && !port.writable) {
      await port.open({ baudRate: 115200 });
    }
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    writer = port.writable?.getWriter();
    if (writer) {
      await writer.write(enc.encode("SMARTHOME_INFO\n"));
      writer.releaseLock();
      writer = null;
    }
    reader = port.readable?.getReader();
    if (!reader) return null;
    let buf = "";
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      const race = await Promise.race([
        reader.read(),
        new Promise((r) => setTimeout(() => r({ timeout: true }), 350)),
      ]);
      if (race.timeout) break;
      if (race.done) break;
      buf += dec.decode(race.value || new Uint8Array(), { stream: true });
      const m = buf.match(/SMARTHOME_INFO\s+(\{[^\r\n]+\})/);
      if (m) {
        try {
          const parsed = JSON.parse(m[1]);
          onLog?.(`Laufende SmartHome-Firmware erkannt: ${parsed.chip || "MCU"} (${parsed.fw || "?"})`);
          return parsed;
        } catch {
          // continue
        }
      }
    }
  } catch {
    // ignore
  } finally {
    try {
      await reader?.cancel();
      reader?.releaseLock();
    } catch {
      // ignore
    }
    try {
      writer?.releaseLock();
    } catch {
      // ignore
    }
    await safeClosePort(port);
  }
  return null;
}

export async function detectUsbMcu({ probeEspBootloader = true, onLog } = {}) {
  if (!navigator.serial) {
    throw new Error("Web Serial wird von diesem Browser nicht unterstützt (bitte Chrome, Edge oder Opera nutzen).");
  }
  const port = await navigator.serial.requestPort();
  const info = port.getInfo ? port.getInfo() : {};
  const known = matchUsbIds(info);
  const vidHex = info.usbVendorId ? `0x${info.usbVendorId.toString(16).toUpperCase().padStart(4, "0")}` : "unbekannt";
  const pidHex = info.usbProductId ? `0x${info.usbProductId.toString(16).toUpperCase().padStart(4, "0")}` : "unbekannt";
  onLog?.(`USB-Port gewählt (VID ${vidHex}, PID ${pidHex}).`);

  let chip = known?.chip || "USB-Seriell Mikrocontroller";
  let boardId = known?.board_id || "esp32-devkit-30";
  let mac = "";
  let fwVersion = "";
  let bootloaderDetected = false;

  // 1) Try querying already-flashed SmartHome firmware first (non-intrusive)
  const fwInfo = await queryRunningFirmwareOverSerial(port, onLog);
  if (fwInfo) {
    if (fwInfo.chip) {
      chip = fwInfo.chip;
      boardId = boardIdForChip(fwInfo.chip, boardId);
    }
    if (fwInfo.mac) mac = String(fwInfo.mac).toUpperCase();
    if (fwInfo.fw) fwVersion = String(fwInfo.fw);
  }

  // 2) Try ESP ROM bootloader probe via esptool-js if Espressif/UART chip and MAC/chip still needed
  if (probeEspBootloader && (!known || known.isEsp) && !fwInfo) {
    let transport = null;
    try {
      onLog?.("Prüfe ESP ROM-Bootloader (DTR/RTS)…");
      transport = new Transport(port, true);
      const loader = new ESPLoader({
        transport,
        baudrate: 115200,
        terminal: {
          clean() {},
          writeLine(data) {
            onLog?.(String(data));
          },
          write() {},
        },
      });
      await loader.main();
      bootloaderDetected = true;
      if (loader.chip?.CHIP_NAME) {
        chip = loader.chip.CHIP_NAME;
        boardId = boardIdForChip(chip, boardId);
      }
      if (typeof loader.chip?.readMac === "function") {
        const readMac = await loader.chip.readMac(loader);
        if (readMac) mac = String(readMac).toUpperCase();
      }
      onLog?.(`Chip erkannt: ${chip}${mac ? ` · MAC ${mac}` : ""}`);
    } catch {
      onLog?.("Bootloader nicht aktiv – verwende USB-Chip-Erkennung.");
    } finally {
      try {
        await transport?.disconnect();
      } catch {
        // ignore
      }
      await safeClosePort(port);
    }
  }

  const sessionId = `usb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  portSessions.set(sessionId, port);

  const labelAddr = mac
    ? `USB (${chip} · ${mac})`
    : `USB-${vidHex}:${pidHex}`;

  return {
    id: sessionId,
    sessionId,
    port,
    name: `${chip}${mac ? ` (${mac.slice(-5)})` : ""}`,
    board_id: boardId,
    chip,
    manufacturer: known?.manufacturer || "USB-Seriell",
    connection_type: "usb",
    address: labelAddr,
    mac: mac || undefined,
    fw_version: fwVersion || undefined,
    bootloaderDetected,
    vid: vidHex,
    pid: pidHex,
  };
}

function makeAbortError(msg = "WebSerial-Flash durch Benutzer abgebrochen.") {
  return Object.assign(new Error(msg), { name: "AbortError" });
}

export async function flashFirmwareBin(sessionOrPort, arrayBuffer, { offset = 0x0, baudrate = 115200, signal, onProgress, onLog } = {}) {
  if (!navigator.serial) {
    throw new Error("Web Serial wird von diesem Browser nicht unterstützt.");
  }
  if (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer)) {
    throw new Error("Ungültige Firmware-Daten (ArrayBuffer erwartet).");
  }
  if (signal?.aborted) {
    throw makeAbortError();
  }
  const binaryBuffer = arrayBuffer instanceof ArrayBuffer ? arrayBuffer : arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);

  const port =
    typeof sessionOrPort === "string"
      ? portSessions.get(sessionOrPort) || (await navigator.serial.requestPort())
      : sessionOrPort || (await navigator.serial.requestPort());

  await safeClosePort(port);
  const transport = new Transport(port, true);
  const onAbort = () => {
    void transport.disconnect().catch(() => {});
    void safeClosePort(port);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (signal?.aborted) throw makeAbortError();
    onLog?.("Verbinde mit ESP-Bootloader zum Flashen…");
    const loader = new ESPLoader({
      transport,
      baudrate,
      terminal: {
        clean() {},
        writeLine(d) {
          onLog?.(String(d));
        },
        write() {},
      },
    });
    const chipName = await loader.main();
    if (signal?.aborted) throw makeAbortError();
    let mac = "";
    try {
      mac = String((await loader.chip?.readMac?.(loader)) || "").toUpperCase();
    } catch {
      // ignore
    }
    onLog?.(`Flashe ${binaryBuffer.byteLength} Bytes auf ${chipName || "ESP"} an Offset 0x${offset.toString(16)}…`);
    const binaryData = bufferToBinaryString(binaryBuffer);
    await loader.writeFlash({
      fileArray: [{ data: binaryData, address: offset }],
      flashSize: "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll: false,
      compress: true,
      reportProgress: (_idx, written, total) => {
        if (signal?.aborted) {
          throw makeAbortError();
        }
        const pct = total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 0;
        onProgress?.(pct, written, total);
      },
    });
    if (signal?.aborted) throw makeAbortError();
    onLog?.("Flash abgeschlossen – führe Reset durch…");
    await loader.after("hard_reset");
    return { ok: true, chip: chipName || "ESP32", mac };
  } catch (err) {
    if (signal?.aborted && err?.name !== "AbortError") {
      throw makeAbortError();
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      await transport.disconnect();
    } catch {
      // ignore
    }
    await safeClosePort(port);
  }
}

export async function provisionSerialConfig(sessionOrPort, provisioningLine, onLog) {
  if (!navigator.serial) {
    throw new Error("Web Serial wird von diesem Browser nicht unterstützt.");
  }
  const port =
    typeof sessionOrPort === "string"
      ? portSessions.get(sessionOrPort) || (await navigator.serial.requestPort())
      : sessionOrPort || (await navigator.serial.requestPort());

  await safeClosePort(port);
  await port.open({ baudRate: 115200 });
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let writer = null;
  let reader = null;
  try {
    writer = port.writable?.getWriter();
    if (!writer) throw new Error("Serieller Schreibkanal nicht verfügbar.");
    await writer.write(enc.encode(`${provisioningLine.trim()}\n`));
    writer.releaseLock();
    writer = null;
    onLog?.("WLAN- & Server-Konfiguration per USB gesendet.");

    reader = port.readable?.getReader();
    let ack = false;
    if (reader) {
      const deadline = Date.now() + 1800;
      let buf = "";
      while (Date.now() < deadline) {
        const res = await Promise.race([
          reader.read(),
          new Promise((r) => setTimeout(() => r({ timeout: true }), 400)),
        ]);
        if (res.timeout || res.done) break;
        buf += dec.decode(res.value || new Uint8Array(), { stream: true });
        if (buf.includes("SMARTHOME_CFG_OK")) {
          ack = true;
          break;
        }
      }
    }
    return { ok: true, acknowledged: ack };
  } finally {
    try {
      await reader?.cancel();
      reader?.releaseLock();
    } catch {
      // ignore
    }
    try {
      writer?.releaseLock();
    } catch {
      // ignore
    }
    await safeClosePort(port);
  }
}

window.SHWebSerial = {
  isSupported: () => Boolean(typeof navigator !== "undefined" && navigator.serial),
  getPortSession: (id) => portSessions.get(id) || null,
  boardIdForChip,
  detectUsbMcu,
  flashFirmwareBin,
  provisionSerialConfig,
};
