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
  state: "running" | "done" | "error";
  stage: string;
  pct: number;
  msg: string;
  device: number | null;
  token?: string;
}

export const FIRMWARE_VARIANTS = [
  { name: "esp32", chip: "ESP32", board_id: "esp32-devkit-30", label: "ESP32 (DevKit)" },
  { name: "esp32s2", chip: "ESP32-S2", board_id: "esp32s2-mini", label: "ESP32-S2 Mini" },
  { name: "esp32s3", chip: "ESP32-S3", board_id: "esp32s3-devkitc-1", label: "ESP32-S3-DevKitC-1" },
  { name: "esp32c3", chip: "ESP32-C3", board_id: "esp32c3-supermini", label: "ESP32-C3 Super Mini" },
  { name: "esp32c6", chip: "ESP32-C6", board_id: "esp32c6-devkitc-1", label: "ESP32-C6-DevKitC-1" },
  { name: "esp32c6_usb", chip: "ESP32-C6", board_id: "waveshare-esp32c6-lcd-147", label: "ESP32-C6 (USB/CDC)" },
  { name: "esp8266", chip: "ESP8266", board_id: "esp8266-nodemcu", label: "ESP8266 (NodeMCU / D1 Mini)" },
  { name: "rp2040w", chip: "RP2040W", board_id: "rpi-pico-w", label: "Raspberry Pi Pico W" },
  { name: "rp2350w", chip: "RP2350W", board_id: "rpi-pico-2-w", label: "Raspberry Pi Pico 2 W" },
  { name: "uno_r4_wifi", chip: "RA4M1+ESP32-S3", board_id: "arduino-uno-r4-wifi", label: "Arduino Uno R4 WiFi" },
  { name: "nano_esp32", chip: "ESP32-S3", board_id: "arduino-nano-esp32", label: "Arduino Nano ESP32" },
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

export function randomMac(): string {
  const bytes = crypto.randomBytes(6);
  bytes[0] = (bytes[0] & 0xfe) | 0x02;
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(":");
}
