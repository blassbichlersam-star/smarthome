import { ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import { Response } from "express";

export interface UsbDetected {
  port: string;
  chip: string;
  mac: string;
  board_id: string;
  device?: number | null;
}

export interface FlashJob {
  id: string;
  port: string;
  variant: string;
  state: "running" | "done" | "error" | "cancelled";
  stage: "prepare" | "compile" | "upload" | "probe" | "hello" | "done" | "error" | "cancelled" | string;
  pct: number;
  msg: string;
  device: number | null;
  token?: string;
  error_code?: string;
  raw_log?: string;
}

export interface ActiveFlashControl {
  cancel: () => void;
  child?: ChildProcess | null;
}

export const FIRMWARE_VARIANTS = [
  { name: "esp32", chip: "ESP32", board_id: "esp32-devkit-30", label: "ESP32 (DevKit)" },
  { name: "esp32s2", chip: "ESP32-S2", board_id: "esp32s2-mini", label: "ESP32-S2 Mini" },
  { name: "esp32s3", chip: "ESP32-S3", board_id: "esp32s3-devkitc-1", label: "ESP32-S3-DevKitC-1" },
  { name: "esp32c3", chip: "ESP32-C3", board_id: "esp32c3-supermini", label: "ESP32-C3 Super Mini" },
  { name: "esp32c6", chip: "ESP32-C6", board_id: "esp32c6-devkitc-1", label: "ESP32-C6-DevKitC-1" },
  { name: "esp32c6_usb", chip: "ESP32-C6", board_id: "waveshare-esp32c6-lcd-147", label: "ESP32-C6 (USB/CDC)" },
];

class EventBus {
  private clients = new Set<Response>();

  add(res: Response) {
    this.clients.add(res);
    res.on("close", () => {
      this.clients.delete(res);
    });
  }

  publish(event: string, data: unknown) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }
}

export const bus = new EventBus();
export const usbDetected = new Map<string, UsbDetected>();
export const flashJobs = new Map<string, FlashJob>();
export const activePortJobs = new Map<string, string>();
export const activeFlashControls = new Map<string, ActiveFlashControl>();

const MAX_COMPLETED_FLASH_JOBS = 100;

export function pruneCompletedFlashJobs(): void {
  const completedKeys: string[] = [];
  for (const [id, job] of flashJobs.entries()) {
    if (job.state !== "running") {
      completedKeys.push(id);
    }
  }
  if (completedKeys.length <= MAX_COMPLETED_FLASH_JOBS) return;
  const excess = completedKeys.length - MAX_COMPLETED_FLASH_JOBS;
  for (let i = 0; i < excess; i++) {
    flashJobs.delete(completedKeys[i]);
  }
}

export function normalizePortKey(port: string): string {
  const clean = String(port || "").trim();
  return process.platform === "win32" ? clean.toUpperCase() : clean;
}

export async function killProcessTree(child: ChildProcess | null | undefined): Promise<void> {
  if (!child || !child.pid) return;
  const pid = child.pid;
  const waitClose = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const t = setTimeout(resolve, 2000);
    child.once("close", () => {
      clearTimeout(t);
      resolve();
    });
  });

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      try {
        const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        const t = setTimeout(resolve, 2500);
        killer.once("error", () => {
          clearTimeout(t);
          resolve();
        });
        killer.once("close", () => {
          clearTimeout(t);
          resolve();
        });
      } catch {
        resolve();
      }
    });
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
    await waitClose;
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }
  await waitClose;
}

export function randomMac(): string {
  const bytes = crypto.randomBytes(6);
  bytes[0] = (bytes[0] & 0xfe) | 0x02;
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(":");
}
