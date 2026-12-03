import { EventEmitter } from "node:events";
import { BLE_PLUGINS, BleAdvert, decodeBleValue, encodeBleValue } from "./ble.js";
import { BoardDef } from "./boards.js";
import { BundleState, BundleType } from "./bundles.js";
import { BleDataFormat, BleServiceConfig, ConnectionType, DeviceType } from "./devices.js";

export interface VirtualLogEntry {
  at: string;
  dir: "rx" | "tx" | "info";
  summary: string;
  hex?: string;
}

export interface VirtualBleDeviceState {
  id: string;
  kind: "ble";
  address: string;
  name: string;
  rssi: number;
  plugin_id: string;
  plugin_label: string;
  device_type: DeviceType;
  bundle_type: BundleType;
  manufacturer: string;
  online: boolean;
  fault_mode: "none" | "disconnect" | "timeout";
  is_on: boolean;
  brightness: number;
  color: string;
  white: number;
  sensor_value: number | string | boolean | null;
  pressed: boolean;
  services: BleServiceConfig[];
  last_hex: string;
  last_command_at: string | null;
  smarthome_device_id: number | null;
  paired: boolean;
  paired_name: string | null;
  paired_group: string | null;
  logs: VirtualLogEntry[];
}

export interface VirtualMcuBundleMirror {
  bundle_id: number;
  name: string;
  type: BundleType;
  pins: number[];
  is_on: boolean;
  brightness: number;
  color: string;
  white: number;
  value: number | string | boolean | null;
  pressed: boolean;
}

export interface VirtualMcuDeviceState {
  id: string;
  kind: "mcu";
  name: string;
  board_id: string;
  board_name: string;
  chip: string;
  manufacturer: string;
  architecture: string;
  connection_type: ConnectionType;
  address: string;
  mac: string;
  supported_protocols: string[];
  attachment_kind: "led_strip_rgb" | "led_strip_rgbw" | "led_single" | "relay" | "sensor" | "button" | "none";
  online: boolean;
  is_on: boolean;
  brightness: number;
  color: string;
  white: number;
  sensor_value: number | string | boolean | null;
  pressed: boolean;
  pin_states: Record<number, number>;
  configured_pins: Array<{ pin: number; mode: string; label?: string }>;
  attached_bundles: VirtualMcuBundleMirror[];
  smarthome_device_id: number | null;
  paired: boolean;
  paired_name: string | null;
  paired_group: string | null;
  last_command_at: string | null;
  logs: VirtualLogEntry[];
}

function randomMacWithPrefix(prefix = "A4:C1:38"): string {
  const byte = () => Math.floor(Math.random() * 255).toString(16).padStart(2, "0").toUpperCase();
  return `${prefix}:${byte()}:${byte()}:${byte()}`;
}

function pushLog(logs: VirtualLogEntry[], entry: Omit<VirtualLogEntry, "at">) {
  logs.unshift({ at: new Date().toISOString(), ...entry });
  if (logs.length > 40) logs.pop();
}

function deriveRgbFromPins(pinStates: Record<number, number>, pins: number[]): { is_on: boolean; brightness: number; color: string; white: number } {
  if (pins.length >= 3) {
    const r = Math.max(0, Math.min(255, Math.round(pinStates[pins[0]] ?? 0)));
    const g = Math.max(0, Math.min(255, Math.round(pinStates[pins[1]] ?? 0)));
    const b = Math.max(0, Math.min(255, Math.round(pinStates[pins[2]] ?? 0)));
    const w = pins.length >= 4 ? Math.max(0, Math.min(255, Math.round(pinStates[pins[3]] ?? 0))) : 0;
    const maxCh = Math.max(r, g, b, w);
    if (maxCh <= 0) {
      return { is_on: false, brightness: 0, color: "#000000", white: 0 };
    }
    const maxRgb = Math.max(r, g, b);
    const color =
      maxRgb > 0
        ? "#" +
          [r, g, b]
            .map((v) => Math.max(0, Math.min(255, Math.round((v / maxRgb) * 255))).toString(16).padStart(2, "0"))
            .join("")
        : "#ffffff";
    return {
      is_on: true,
      brightness: Math.max(1, Math.min(100, Math.round((maxCh / 255) * 100))),
      color,
      white: Math.round((w / 255) * 100),
    };
  }
  const single = Math.max(0, Math.min(255, Math.round(pinStates[pins[0]] ?? 0)));
  return {
    is_on: single > 0,
    brightness: Math.round((single / 255) * 100),
    color: "#ffffff",
    white: 0,
  };
}

class VirtualHardwareHub extends EventEmitter {
  private bleDevices = new Map<string, VirtualBleDeviceState>();
  private mcuDevices = new Map<string, VirtualMcuDeviceState>();
  private mcuCounter = 1;

  private emitUpdate(reason: string, id?: string) {
    this.emit("change", { reason, id, at: new Date().toISOString() });
  }

  snapshot() {
    return {
      ble: this.listBle(),
      mcu: this.listMcu(),
      server_time: new Date().toISOString(),
    };
  }

  listBle(): VirtualBleDeviceState[] {
    return Array.from(this.bleDevices.values());
  }

  listMcu(): VirtualMcuDeviceState[] {
    return Array.from(this.mcuDevices.values());
  }

  getBle(addressOrId: string): VirtualBleDeviceState | undefined {
    const raw = (addressOrId || "").trim();
    if (!raw) return undefined;
    const byUpper = this.bleDevices.get(raw.toUpperCase());
    if (byUpper) return byUpper;
    for (const d of this.bleDevices.values()) {
      if (d.id === raw || d.address.toUpperCase() === raw.toUpperCase()) return d;
    }
    return undefined;
  }

  getMcu(idOrAddress: string): VirtualMcuDeviceState | undefined {
    const raw = (idOrAddress || "").trim();
    if (!raw) return undefined;
    const direct = this.mcuDevices.get(raw);
    if (direct) return direct;
    const lower = raw.toLowerCase();
    for (const m of this.mcuDevices.values()) {
      if (m.address.toLowerCase() === lower || m.mac.toLowerCase() === lower) {
        return m;
      }
    }
    return undefined;
  }

  createBle(input: {
    plugin_id?: string;
    name?: string;
    address?: string;
    rssi?: number;
    online?: boolean;
  }): VirtualBleDeviceState {
    const pluginId = input.plugin_id && BLE_PLUGINS[input.plugin_id] ? input.plugin_id : "govee_h617a";
    const plugin = BLE_PLUGINS[pluginId];
    let addr = (input.address || randomMacWithPrefix()).trim().toUpperCase();
    while (this.bleDevices.has(addr)) {
      addr = randomMacWithPrefix();
    }
    const countSame = Array.from(this.bleDevices.values()).filter((d) => d.plugin_id === pluginId).length + 1;
    const defaultNames: Record<string, string> = {
      govee_h617a: `Govee_H617A_${countSame}`,
      govee_rgbw: `Govee_H619A_RGBW_${countSame}`,
      duoco_strip: `ELK-BLEDOM_${countSame}`,
      magichome_zengge: `LEDBLE_Zengge_${countSame}`,
      tuya_ble_strip: `Tuya_LED_Strip_${countSame}`,
      yeelight_ble: `Yeelight_Strip_${countSame}`,
      ble_dimmer: `BLE_Dimmer_${countSame}`,
      switchbot_relay: `SwitchBot_Relais_${countSame}`,
      ble_smart_lock: `BLE_Lock_${countSame}`,
      ble_curtain_cover: `SwitchBot_Curtain_${countSame}`,
      xiaomi_atc_env: `ATC_Klima_${countSame}`,
      shelly_blu: `SBBT_Taster_${countSame}`,
      generic_gatt: `BLE_Geraet_${countSame}`,
    };

    const services = structuredClone(plugin.default_services);
    const initColor = "#ffaa22";
    const initSensorVal = plugin.bundle === "sensor" ? 22.4 : null;
    if (plugin.bundle === "sensor" && services[0]?.characteristics[0]) {
      services[0].characteristics[0].value_hex = encodeBleValue(2240, services[0].characteristics[0].data_format);
      services[0].characteristics[0].value_decoded = 22.4;
      if (services[0].characteristics[1]) {
        services[0].characteristics[1].value_hex = encodeBleValue(4850, services[0].characteristics[1].data_format);
        services[0].characteristics[1].value_decoded = 48.5;
      }
    }

    const dev: VirtualBleDeviceState = {
      id: `vble-${addr.replace(/:/g, "").toLowerCase()}`,
      kind: "ble",
      address: addr,
      name: (input.name || defaultNames[pluginId] || plugin.label).trim().slice(0, 60),
      rssi: Number.isFinite(Number(input.rssi)) ? Number(input.rssi) : -54,
      plugin_id: plugin.id,
      plugin_label: plugin.label,
      device_type: plugin.device_type,
      bundle_type: plugin.bundle,
      manufacturer: plugin.manufacturer,
      online: input.online ?? true,
      fault_mode: input.online === false ? "disconnect" : "none",
      is_on: false,
      brightness: 100,
      color: initColor,
      white: 0,
      sensor_value: initSensorVal,
      pressed: false,
      services,
      last_hex: "00",
      last_command_at: null,
      smarthome_device_id: null,
      paired: false,
      paired_name: null,
      paired_group: null,
      logs: [],
    };
    pushLog(dev.logs, { dir: "info", summary: `Virtuelles BLE-Gerät „${dev.name}“ (${plugin.label}) bereit.` });
    this.bleDevices.set(addr, dev);
    this.emitUpdate("ble.created", dev.id);
    return dev;
  }

  createMcu(
    board: BoardDef,
    input: {
      name?: string;
      board_id?: string;
      connection_type?: ConnectionType;
      address?: string;
      attachment_kind?: VirtualMcuDeviceState["attachment_kind"];
      online?: boolean;
    },
  ): VirtualMcuDeviceState {
    const allowed = board.supported_protocols || ["usb", "serial"];
    let conn = (input.connection_type || (allowed.includes("websocket") ? "websocket" : "usb")) as ConnectionType;
    if (!allowed.includes(conn as never)) {
      throw new Error(`${board.name} unterstützt das Protokoll „${conn}“ nicht.`);
    }

    const idx = this.mcuCounter++;
    const id = `vmcu-${board.id}-${idx}`;
    const mac = randomMacWithPrefix("02:42");
    const defaultAddr =
      conn === "usb" || conn === "serial"
        ? `/dev/ttyVUSB${idx}`
        : conn === "mqtt"
          ? `smarthome/${id}/cmd`
          : `192.168.178.${100 + idx}`;

    const dev: VirtualMcuDeviceState = {
      id,
      kind: "mcu",
      name: (input.name || `${board.name} #${idx}`).trim().slice(0, 60),
      board_id: board.id,
      board_name: board.name,
      chip: board.chip,
      manufacturer: board.manufacturer || "Generisch",
      architecture: board.architecture || board.chip,
      connection_type: conn,
      address: (input.address || defaultAddr).trim().slice(0, 120),
      mac,
      supported_protocols: [...allowed],
      attachment_kind: input.attachment_kind || "led_strip_rgb",
      online: input.online ?? true,
      is_on: false,
      brightness: 100,
      color: "#ffaa22",
      white: 0,
      sensor_value: input.attachment_kind === "sensor" ? 21.8 : null,
      pressed: false,
      pin_states: {},
      configured_pins: [],
      attached_bundles: [],
      smarthome_device_id: null,
      paired: false,
      paired_name: null,
      paired_group: null,
      last_command_at: null,
      logs: [],
    };
    pushLog(dev.logs, { dir: "info", summary: `Virtueller Mikrocontroller „${dev.name}“ (${board.name}, ${conn.toUpperCase()}) bereit.` });
    this.mcuDevices.set(id, dev);
    this.emitUpdate("mcu.created", dev.id);
    return dev;
  }

  getBleAdverts(): BleAdvert[] {
    const out: BleAdvert[] = [];
    for (const d of this.bleDevices.values()) {
      if (!d.online || d.fault_mode === "disconnect") continue;
      out.push({
        address: d.address,
        name: d.name,
        rssi: d.rssi,
        service_uuids: d.services.map((s) => s.uuid),
        services: d.services,
      });
    }
    return out;
  }

  readBleCharacteristic(address: string, serviceUuid: string, charUuid: string): { ok: boolean; hex?: string; error?: string } {
    const dev = this.getBle(address);
    if (!dev) return { ok: false, error: "Virtuelles BLE-Gerät nicht gefunden." };
    if (!dev.online || dev.fault_mode === "disconnect") return { ok: false, error: "BLE-Verbindung getrennt." };
    if (dev.fault_mode === "timeout") return { ok: false, error: "BLE-GATT Timeout." };
    const svc = dev.services.find((s) => !serviceUuid || s.uuid.toLowerCase() === serviceUuid.toLowerCase()) || dev.services[0];
    const ch = svc?.characteristics.find((c) => !charUuid || c.uuid.toLowerCase() === charUuid.toLowerCase()) || svc?.characteristics[0];
    if (!ch) return { ok: false, error: "GATT-Characteristic nicht gefunden." };
    return { ok: true, hex: ch.value_hex || "00" };
  }

  writeBleCharacteristic(
    address: string,
    serviceUuid: string,
    charUuid: string,
    hex: string,
    stateOverride?: BundleState,
    label?: string,
  ): { ok: boolean; error?: string } {
    const dev = this.getBle(address);
    if (!dev) return { ok: false, error: "Virtuelles BLE-Gerät nicht gefunden." };
    if (!dev.online || dev.fault_mode === "disconnect") return { ok: false, error: "BLE-Verbindung getrennt." };
    if (dev.fault_mode === "timeout") return { ok: false, error: "BLE-GATT Write Timeout." };

    const svc = dev.services.find((s) => !serviceUuid || s.uuid.toLowerCase() === serviceUuid.toLowerCase()) || dev.services[0];
    const ch = svc?.characteristics.find((c) => !charUuid || c.uuid.toLowerCase() === charUuid.toLowerCase()) || svc?.characteristics[0];
    if (ch) {
      ch.value_hex = hex;
      ch.value_decoded = decodeBleValue(hex, ch.data_format);
    }

    dev.last_hex = hex;
    dev.last_command_at = new Date().toISOString();

    const plugin = BLE_PLUGINS[dev.plugin_id] || BLE_PLUGINS.generic_gatt;
    const decoded = stateOverride && Object.keys(stateOverride).length > 0
      ? stateOverride
      : (plugin.decode ? plugin.decode(hex, (ch?.data_format || "hex") as BleDataFormat) : {});

    if (typeof decoded.on === "boolean") {
      dev.is_on = decoded.on;
    }
    if (typeof decoded.brightness === "number") {
      dev.brightness = Math.max(0, Math.min(100, Math.round(decoded.brightness)));
    }
    if (typeof decoded.color === "string" && /^#[0-9a-fA-F]{6}$/.test(decoded.color)) {
      dev.color = decoded.color.toLowerCase();
    }
    if (typeof decoded.white === "number") {
      dev.white = Math.max(0, Math.min(100, Math.round(decoded.white)));
    }

    const parts: string[] = [dev.is_on ? "EIN" : "AUS"];
    if (dev.bundle_type === "rgb" || dev.bundle_type === "rgbw") {
      parts.push(dev.color.toUpperCase(), `${dev.brightness} %`);
      if (dev.bundle_type === "rgbw") parts.push(`W:${dev.white}%`);
    } else if (dev.bundle_type === "dimmer") {
      parts.push(`${dev.brightness} %`);
    }
    pushLog(dev.logs, {
      dir: "rx",
      summary: `${label ? `${label}: ` : ""}${parts.join(" · ")}`,
      hex,
    });
    this.emitUpdate("ble.state", dev.id);
    return { ok: true };
  }

  applyMcuBundleState(
    addressOrId: string,
    deviceId: number,
    pins: Record<number, number>,
    bundleInfo?: { bundle_id: number; name: string; type: BundleType; pinList: number[]; state: BundleState },
  ): boolean {
    const dev = this.findMcuByDevice(deviceId, addressOrId);
    if (!dev) return false;
    dev.smarthome_device_id = deviceId;
    dev.paired = true;
    dev.last_command_at = new Date().toISOString();
    for (const [k, v] of Object.entries(pins)) {
      dev.pin_states[Number(k)] = Number(v);
    }

    if (bundleInfo) {
      const existingIdx = dev.attached_bundles.findIndex((b) => b.bundle_id === bundleInfo.bundle_id);
      const isControl = ["switch", "dimmer", "rgb", "rgbw"].includes(bundleInfo.type);
      const derived = deriveRgbFromPins(dev.pin_states, bundleInfo.pinList);
      const mirror: VirtualMcuBundleMirror = {
        bundle_id: bundleInfo.bundle_id,
        name: bundleInfo.name,
        type: bundleInfo.type,
        pins: bundleInfo.pinList,
        is_on: isControl ? Boolean(bundleInfo.state.on ?? derived.is_on) : derived.is_on,
        brightness: Number(bundleInfo.state.brightness ?? derived.brightness),
        color: String(bundleInfo.state.color || derived.color || "#ffffff").toLowerCase(),
        white: Number(bundleInfo.state.white ?? derived.white),
        value: bundleInfo.state.value ?? null,
        pressed: Boolean(bundleInfo.state.pressed),
      };
      if (existingIdx >= 0) dev.attached_bundles[existingIdx] = mirror;
      else dev.attached_bundles.push(mirror);

      // Update aggregate device ON/OFF + color + brightness for quick visual inspection
      const activeControlBundles = dev.attached_bundles.filter((b) => ["switch", "dimmer", "rgb", "rgbw"].includes(b.type));
      if (activeControlBundles.length > 0) {
        dev.is_on = activeControlBundles.some((b) => b.is_on);
        const primaryLight = activeControlBundles.find((b) => b.is_on && (b.type === "rgb" || b.type === "rgbw")) || activeControlBundles[0];
        dev.brightness = primaryLight.brightness;
        dev.color = primaryLight.color;
        dev.white = primaryLight.white;
      } else {
        dev.is_on = derived.is_on;
        dev.brightness = derived.brightness;
        dev.color = derived.color;
      }

      const pinText = Object.entries(pins)
        .map(([p, v]) => `GPIO${p}=${v}`)
        .join(", ");
      pushLog(dev.logs, {
        dir: "rx",
        summary: `${bundleInfo.name}: ${mirror.is_on ? "EIN" : "AUS"}${mirror.type === "rgb" || mirror.type === "rgbw" ? ` · ${mirror.color.toUpperCase()} · ${mirror.brightness}%` : ""} (${pinText})`,
      });
    }

    this.emitUpdate("mcu.state", dev.id);
    return true;
  }

  pushMcuConfig(addressOrId: string, deviceId: number, pins: Array<{ pin: number; mode: string; label?: string }>) {
    const dev = this.findMcuByDevice(deviceId, addressOrId);
    if (!dev) return;
    dev.smarthome_device_id = deviceId;
    dev.paired = true;
    dev.configured_pins = pins;
    pushLog(dev.logs, { dir: "info", summary: `Pin-Konfiguration aktualisiert (${pins.length} Pins).` });
    this.emitUpdate("mcu.config", dev.id);
  }

  syncPairingMeta(
    kind: "ble" | "mcu",
    key: string,
    meta: {
      device_id: number | null;
      paired: boolean;
      name?: string | null;
      group_name?: string | null;
      bundles?: VirtualMcuBundleMirror[];
    },
  ) {
    if (kind === "ble") {
      const dev = this.getBle(key);
      if (!dev) return;
      dev.smarthome_device_id = meta.device_id;
      dev.paired = meta.paired;
      dev.paired_name = meta.name ?? null;
      dev.paired_group = meta.group_name ?? null;
      pushLog(dev.logs, {
        dir: "info",
        summary: meta.paired ? `Mit Smarthome gekoppelt (ID #${meta.device_id}, Gruppe „${meta.group_name || "?"}“).` : "Aus Smarthome entfernt.",
      });
      this.emitUpdate("ble.paired", dev.id);
    } else {
      const dev = this.findMcuByDevice(meta.device_id ?? -1, key);
      if (!dev) return;
      dev.smarthome_device_id = meta.device_id;
      dev.paired = meta.paired;
      dev.paired_name = meta.name ?? null;
      dev.paired_group = meta.group_name ?? null;
      if (meta.bundles) {
        dev.attached_bundles = meta.bundles;
        const ctrl = meta.bundles.filter((b) => ["switch", "dimmer", "rgb", "rgbw"].includes(b.type));
        if (ctrl.length) {
          dev.is_on = ctrl.some((b) => b.is_on);
        }
      }
      pushLog(dev.logs, {
        dir: "info",
        summary: meta.paired ? `Mit Smarthome gekoppelt (ID #${meta.device_id}, Gruppe „${meta.group_name || "?"}“).` : "Aus Smarthome entfernt.",
      });
      this.emitUpdate("mcu.paired", dev.id);
    }
  }

  findMcuByDevice(deviceId: number, addressOrId?: string): VirtualMcuDeviceState | undefined {
    for (const m of this.mcuDevices.values()) {
      if (deviceId > 0 && m.smarthome_device_id === deviceId) return m;
    }
    if (addressOrId) {
      return this.getMcu(addressOrId);
    }
    return undefined;
  }

  setBleOnline(addressOrId: string, online: boolean): VirtualBleDeviceState | undefined {
    const dev = this.getBle(addressOrId);
    if (!dev) return undefined;
    dev.online = online;
    dev.fault_mode = online ? "none" : "disconnect";
    pushLog(dev.logs, { dir: "info", summary: online ? "Gerät eingeschaltet / erreichbar." : "Verbindung getrennt (Offline)." });
    this.emitUpdate("ble.online", dev.id);
    return dev;
  }

  setMcuOnline(idOrAddr: string, online: boolean): VirtualMcuDeviceState | undefined {
    const dev = this.getMcu(idOrAddr);
    if (!dev) return undefined;
    dev.online = online;
    pushLog(dev.logs, { dir: "info", summary: online ? "Mikrocontroller online." : "Mikrocontroller getrennt (Offline)." });
    this.emitUpdate("mcu.online", dev.id);
    return dev;
  }

  updateBleSensor(addressOrId: string, value: number | string | boolean, pressed?: boolean): VirtualBleDeviceState | undefined {
    const dev = this.getBle(addressOrId);
    if (!dev) return undefined;
    if (typeof pressed === "boolean") {
      dev.pressed = pressed;
      dev.is_on = pressed;
    }
    if (dev.bundle_type === "sensor") {
      dev.sensor_value = value;
      const ch = dev.services[0]?.characteristics[0];
      if (ch) {
        const encIn =
          (ch.data_format === "int16le" || ch.data_format === "uint16le") && typeof value === "number"
            ? Math.round(value * 100)
            : value;
        ch.value_hex = encodeBleValue(encIn, ch.data_format);
        ch.value_decoded = value;
        dev.last_hex = ch.value_hex;
      }
      pushLog(dev.logs, { dir: "tx", summary: `Sensorwert gesendet: ${value}` });
    } else if (dev.bundle_type === "button") {
      const p = typeof pressed === "boolean" ? pressed : Boolean(value);
      dev.pressed = p;
      pushLog(dev.logs, { dir: "tx", summary: p ? "Taster gedrückt" : "Taster losgelassen" });
    } else {
      dev.is_on = Boolean(value);
      pushLog(dev.logs, { dir: "tx", summary: `Lokaler Status: ${dev.is_on ? "EIN" : "AUS"}` });
    }
    this.emitUpdate("ble.tx", dev.id);
    return dev;
  }

  removeBle(addressOrId: string): VirtualBleDeviceState | undefined {
    const dev = this.getBle(addressOrId);
    if (!dev) return undefined;
    this.bleDevices.delete(dev.address);
    this.emitUpdate("ble.removed", dev.id);
    return dev;
  }

  removeMcu(idOrAddr: string): VirtualMcuDeviceState | undefined {
    const dev = this.getMcu(idOrAddr);
    if (!dev) return undefined;
    this.mcuDevices.delete(dev.id);
    this.emitUpdate("mcu.removed", dev.id);
    return dev;
  }
}

export const virtualHub = new VirtualHardwareHub();
