export type DirectLedTransport = "ble_gatt" | "http_json" | "gpio_pwm" | "neopixel";

export type DirectBleLedProtocol =
  | "govee_h617a"
  | "duoco_strip"
  | "magic_lantern"
  | "switchbot_relay"
  | "generic_gatt";

export type ControllerFamily = "esp32" | "arduino" | "rp2040" | "other";

export interface RequiredArduinoLibrary {
  name: string;
  include: string;
  authorHint: string;
  reason: string;
}

export interface ChipCapabilities {
  chip: string;
  family: ControllerFamily;
  supportsBle: boolean;
  supportsNativeUsbHid: boolean;
  supportsWifi: boolean;
  isEsp8266: boolean;
  isEsp32: boolean;
  requiredCore: string;
  platformioPlatform: string;
  platformioBoard: string;
  fqbn: string;
  fqbnSupported: boolean;
  fqbnUnsupportedReason?: string;
}

export interface BleDriverProtocolFlags {
  useDirectBle: boolean;
  hasGoveeBle: boolean;
  hasDuocoBle: boolean;
  hasMagicLanternBle: boolean;
  hasSwitchbotBle: boolean;
  hasGenericBle: boolean;
  hasRawBleHexCommands: boolean;
  wantsBleHid: boolean;
  autoReconnectByTarget?: boolean[];
}

export interface ModularFirmwareOutput {
  files: Record<string, string>;
  sketchIno: string;
  platformioIni: string;
  configLine: string;
  supportsUsbHid: boolean;
  isNetworked: boolean;
  supportsBle: boolean;
  pluginEnabled: boolean;
  useDirectBle: boolean;
  useDirectHttp: boolean;
  useWs2812Status: boolean;
  pwmTargetsCount: number;
  includedModules: string[];
  bleProtocols: string[];
  requiredLibraries: RequiredArduinoLibrary[];
  requiredCore: string;
  bleHidEnabled: boolean;
  protocolVersion: number;
}
