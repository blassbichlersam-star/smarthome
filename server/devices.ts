import { BoardDef, HardwareProtocol } from "./boards.js";

export type DeviceCategory = "microcontroller" | "ble";

export type DeviceType =
  | "microcontroller"
  | "ble_generic"
  | "ble_sensor"
  | "ble_temp_humidity"
  | "ble_motion"
  | "ble_contact"
  | "ble_switch"
  | "ble_button"
  | "ble_light"
  | "ble_rgbw_light"
  | "ble_dimmer"
  | "ble_thermometer"
  | "ble_beacon"
  | "ble_relay"
  | "ble_lock"
  | "ble_cover";

export type ConnectionType = "usb" | "serial" | "wifi" | "websocket" | "mqtt" | "http" | "ble";

export type AddressType = "ble_mac" | "ip" | "serial" | "mqtt_topic" | "mac" | "device_id";

export type DeviceStatus = "online" | "offline" | "connecting" | "error";

export type BleDataFormat = "utf8" | "hex" | "uint8" | "int16le" | "uint16le" | "float32le" | "json";

export interface BleCharacteristicConfig {
  uuid: string;
  label?: string;
  properties: Array<"read" | "write" | "writeWithoutResponse" | "notify" | "indicate">;
  data_format: BleDataFormat;
  value_hex?: string;
  value_decoded?: string | number | boolean | null;
}

export interface BleServiceConfig {
  uuid: string;
  label?: string;
  characteristics: BleCharacteristicConfig[];
}

export interface BleDeviceConfig {
  plugin_id: string;
  rssi?: number;
  services: BleServiceConfig[];
  notifications_enabled?: boolean;
  data_format?: BleDataFormat;
  last_packet_hex?: string;
}

export interface McuSensorConfig {
  id: string;
  name: string;
  kind: "temperature" | "humidity" | "analog" | "digital" | "motion" | "contact" | "button" | "co2" | "lux" | "pressure" | "power" | "moisture";
  pin: number;
  unit?: string;
}

export interface McuOutputConfig {
  id: string;
  name: string;
  kind: "relay" | "switch" | "led" | "pwm" | "led_strip" | "ws2812" | "rgbw_strip";
  pin: number;
  pins?: number[];
}

export interface ConnectionConfig {
  host?: string;
  port?: number;
  ws_url?: string;
  serial_port?: string;
  baud_rate?: number;
  mqtt_broker?: string;
  mqtt_topic?: string;
  http_endpoint?: string;
  poll_interval_ms?: number;
}

export interface McuDeviceConfig {
  architecture: string;
  supported_protocols: HardwareProtocol[];
  sensors?: McuSensorConfig[];
  outputs?: McuOutputConfig[];
}

export interface UnifiedDeviceMetadata {
  device_type: DeviceType;
  manufacturer: string;
  model: string;
  connection_type: ConnectionType;
  address_type: AddressType;
  address: string;
  capabilities: string[];
  supported_protocols: HardwareProtocol[];
  connection: ConnectionConfig;
  ble?: BleDeviceConfig;
  mcu?: McuDeviceConfig;
}

export const MCU_CONNECTION_PROTOCOLS: ConnectionType[] = ["usb", "serial", "wifi", "websocket", "mqtt", "http"];

export function inferAddressType(conn: ConnectionType): AddressType {
  switch (conn) {
    case "ble":
      return "ble_mac";
    case "usb":
    case "serial":
      return "serial";
    case "mqtt":
      return "mqtt_topic";
    case "wifi":
    case "http":
    case "websocket":
      return "ip";
  }
}

export function formatAddressBadge(addressType: AddressType | undefined, address: string | undefined): string {
  const val = (address || "").trim();
  if (!val) return "Keine Adresse";
  switch (addressType) {
    case "ble_mac":
      return `BLE ${val}`;
    case "ip":
      return `IP/Host ${val}`;
    case "serial":
      return `Port ${val}`;
    case "mqtt_topic":
      return `MQTT ${val}`;
    case "mac":
      return `MAC ${val}`;
    default:
      return `ID ${val}`;
  }
}

export function connectionTypesForBoard(board: BoardDef | undefined): ConnectionType[] {
  const protos = new Set<string>(board?.supported_protocols || ["usb", "serial"]);
  const out: ConnectionType[] = [];
  if (protos.has("usb")) out.push("usb");
  if (protos.has("serial")) out.push("serial");
  if (protos.has("websocket")) out.push("websocket");
  if (protos.has("wifi")) out.push("wifi");
  if (protos.has("mqtt")) out.push("mqtt");
  if (protos.has("http")) out.push("http");
  if (protos.has("ble")) out.push("ble");
  return out.length ? out : ["usb", "serial"];
}
