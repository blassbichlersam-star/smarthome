import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import type { TransportBundle, TransportDevice } from "./types.js";

const execFileAsync = promisify(execFile);

export interface SerialCommandResult {
  ok: boolean;
  bytesWritten?: number;
  ackReceived?: boolean;
  responseLine?: string;
  code?: string;
  error?: string;
}

const SAFE_SERIAL_PORT_RE = /^(?:\/dev\/(?:tty(?:USB|ACM|AMA|S|XR)\d+|cu\.[A-Za-z0-9_.-]+)|COM\d{1,3})$/i;

export function isValidSerialPortPath(port: string): boolean {
  return SAFE_SERIAL_PORT_RE.test(port.trim());
}

async function configureLinuxBaud(port: string, baudRate: number): Promise<void> {
  if (process.platform !== "linux" || !isValidSerialPortPath(port)) return;
  try {
    await execFileAsync("stty", ["-F", port, String(baudRate), "raw", "-echo", "-echoe", "-echok"], {
      timeout: 1500,
    });
  } catch {
    // non-fatal if device tty rejects stty or platform lacks stty
  }
}

export async function sendSerialDeviceCommand(params: {
  dev: TransportDevice;
  bundle: TransportBundle;
  pins: Record<number, number>;
  nextState: Record<string, unknown>;
  commandId: string;
  isTestInstance: boolean;
  testOnline?: boolean;
}): Promise<SerialCommandResult> {
  const { dev, bundle, pins, nextState, commandId, isTestInstance, testOnline } = params;
  const port = (dev.connection?.serial_port || dev.address || "").trim();
  if (!port) {
    return {
      ok: false,
      code: "SERIAL_PORT_MISSING",
      error: "Kein serieller Port bzw. USB-Gerätepfad konfiguriert.",
    };
  }
  if (!isValidSerialPortPath(port)) {
    return {
      ok: false,
      code: "SERIAL_PORT_INVALID",
      error: `Ungültiger serieller Portpfad '${port}'.`,
    };
  }

  const frameObj = {
    t: "set",
    cmd_id: commandId,
    bundle_id: bundle.id,
    pins: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
    state: nextState,
  };
  const line = `SMARTHOME_CMD ${JSON.stringify(frameObj)}\n`;

  if (isTestInstance && testOnline !== undefined) {
    if (!testOnline) {
      return {
        ok: false,
        code: "SERIAL_UNAVAILABLE",
        error: `Serielles Gerät an ${port} ist offline.`,
      };
    }
    return {
      ok: true,
      bytesWritten: Buffer.byteLength(line, "utf8"),
      ackReceived: false,
    };
  }

  if (!fs.existsSync(port)) {
    return {
      ok: false,
      code: "SERIAL_PORT_NOT_FOUND",
      error: `Serieller Port '${port}' ist nicht verbunden.`,
    };
  }

  const baud = dev.connection?.baud_rate || 115200;
  await configureLinuxBaud(port, baud);

  let fd: number | null = null;
  try {
    fd = fs.openSync(port, fs.constants.O_RDWR | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
  } catch (openErr) {
    try {
      // Fallback write-only
      fd = fs.openSync(port, fs.constants.O_WRONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
    } catch (wErr) {
      const msg = wErr instanceof Error ? wErr.message : openErr instanceof Error ? openErr.message : "Port kann nicht geöffnet werden.";
      return {
        ok: false,
        code: "SERIAL_OPEN_FAILED",
        error: `Serieller Port '${port}' konnte nicht geöffnet werden: ${msg}`,
      };
    }
  }

  try {
    const buf = Buffer.from(line, "utf8");
    const written = fs.writeSync(fd, buf, 0, buf.length);
    if (written <= 0) {
      return {
        ok: false,
        code: "SERIAL_WRITE_FAILED",
        error: `Schreibvorgang auf seriellen Port '${port}' fehlgeschlagen (0 Bytes geschrieben).`,
      };
    }

    // Brief non-blocking read window for optional SMARTHOME_ACK
    let responseLine = "";
    let ackReceived = false;
    await new Promise((r) => setTimeout(r, 40));
    try {
      const rx = Buffer.alloc(512);
      const bytesRead = fs.readSync(fd, rx, 0, rx.length, null);
      if (bytesRead > 0) {
        responseLine = rx.subarray(0, bytesRead).toString("utf8").trim();
        if (responseLine.includes("SMARTHOME_ACK") || responseLine.includes(`"ok":true`)) {
          ackReceived = true;
        }
      }
    } catch {
      // EAGAIN expected if unidirectional / write-only serial port
    }

    return {
      ok: true,
      bytesWritten: written,
      ackReceived,
      responseLine: responseLine || undefined,
    };
  } catch (err) {
    return {
      ok: false,
      code: "SERIAL_IO_ERROR",
      error: `Serieller Schreibfehler an '${port}': ${err instanceof Error ? err.message : "E/A-Fehler"}`,
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}
