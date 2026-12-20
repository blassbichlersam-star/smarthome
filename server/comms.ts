import crypto from "node:crypto";
import fs from "node:fs";
import { WebSocket } from "ws";
import {
  disconnectBleDevice,
  enableBleNotifications,
  ensureBleConnection,
  findTestBlePeripheral,
  probeTcpEndpoint,
  readBleCharacteristic,
  scanRealBluetooth,
  scanRealBluetoothAsync,
  setBluezCacheMaxEntries,
  testBridge,
  writeBleCharacteristic,
} from "./adapters.js";
import { BLE_PLUGINS, BleChangedFields, GOVEE_KEEPALIVE_HEX, GOVEE_KEEPALIVE_INTERVAL_MS, isRandomMacPlugin } from "./ble.js";
import { clean, CONTROL, toPins } from "./bundles.js";
import {
  CommandStage,
  ConnectivityStatus,
  defaultPortForProtocol,
  normalizeMac,
  TechnicalErrorDetails,
} from "./devices.js";
import { bus } from "./flasher.js";
import { probeHttpEndpoint, sendHttpDeviceCommand } from "./protocols/http-transport.js";
import { MqttClient } from "./protocols/mqtt-client.js";
import { sendSerialDeviceCommand } from "./protocols/serial-transport.js";
import { decodeSensorReading } from "./sensors.js";
import { Bundle, Device, Store } from "./store.js";

export interface CommandExecutionResult {
  ok: boolean;
  command_id: string;
  stage: CommandStage;
  bundle_id: number;
  device_id: number;
  attempts: number;
  assumed: boolean;
  feedback_confirmed: boolean;
  message: string;
  error_details?: TechnicalErrorDetails;
}

export interface HealthCheckResult {
  device_id: number;
  reachable: boolean;
  status: Device["status"];
  connectivity_status: ConnectivityStatus;
  rtt_ms?: number;
  reconnected?: boolean;
  error_details?: TechnicalErrorDetails;
}

interface PendingAckWaiter {
  command_id: string;
  device_id: number;
  bundle_id: number;
  received: boolean;
  onStage?: (stage: CommandStage) => void;
  resolve: (res: { ok: boolean; stage: CommandStage; error?: string; code?: string }) => void;
  timer: NodeJS.Timeout;
}

export interface CommsLogEntry {
  at: string;
  device_id: number;
  command_id?: string;
  level: "info" | "warn" | "error" | "ok";
  protocol: string;
  message: string;
  details?: TechnicalErrorDetails;
}

export interface DomainEvent {
  type: "device.online" | "device.offline" | "sensor.reading" | "water_leak" | "alarm" | "ota.error" | "button.pressed" | "pin.change";
  device_id?: number;
  bundle_id?: number;
  pin?: number;
  metric?: string;
  value?: number | string | boolean | null;
  prev_value?: number | string | boolean | null;
  edge?: "rising" | "falling" | "change";
  is_analog?: boolean;
  unit?: string;
  message?: string;
  data?: Record<string, unknown>;
}

export interface CommsCallbacks {
  publishBundle: (bundleId: number) => void;
  refreshUi: (uid?: number) => void;
  onDomainEvent?: (event: DomainEvent) => void;
  emitCommandStatus: (payload: {
    command_id: string;
    bundle_id: number;
    device_id: number;
    stage: CommandStage;
    req_id?: string | number | null;
    attempts?: number;
    assumed?: boolean;
    message?: string;
    error_details?: TechnicalErrorDetails;
  }) => void;
}

interface HeldBleConnection {
  deviceId: number;
  address: string;
  pluginId: string;
  bleName: string;
  enteredAt: number;
  lastActivityAt: number;
  expiresAt: number;
  svcUuid: string;
  charUuid: string;
  sendGoveeKeepAlive: boolean;
  keepAliveInFlight: boolean;
  notifySubscribed: boolean;
  tickMs: number;
  timer: NodeJS.Timeout;
}

export class DeviceCommsManager {
  private pendingAcks = new Map<string, PendingAckWaiter>();
  private processedClientKeys = new Map<string, { at: number; result: CommandExecutionResult }>();
  private lastPongAt = new Map<number, number>();
  private checkingDevices = new Set<number>();
  private bleDeviceQueues = new Map<number, Promise<unknown>>();
  private heldBleConnections = new Map<number, HeldBleConnection>();
  private healthTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private activeReconnectSweep: Promise<{
    checked: number;
    reconnected: number;
    skipped: number;
    results: HealthCheckResult[];
  }> | null = null;
  public logs: CommsLogEntry[] = [];
  public readonly mqtt = new MqttClient();

  constructor(
    private readonly store: Store,
    private readonly deviceSockets: Map<number, WebSocket>,
    private readonly isTestInstance: boolean,
    private readonly callbacks: CommsCallbacks,
  ) {
    setBluezCacheMaxEntries(this.getBlePoolLimits().maxConnections);
    this.setupMqttHandlers();
    this.configureMqttFromStore();
  }

  private healthMonitorActive = false;

  private setupMqttHandlers() {
    this.mqtt.on("error", (err: Error) => {
      const msg = err?.message || "Unbekannter MQTT-Broker-Fehler.";
      this.logEvent({
        device_id: 0,
        level: "error",
        protocol: "mqtt",
        message: `MQTT-Broker-Fehler: ${msg}`,
      });
      console.warn(`[MQTT] Broker-Fehler (${this.mqtt.config.brokerUrl || "-"}): ${msg}`);
    });

    this.mqtt.on("connected", () => {
      this.logEvent({
        device_id: 0,
        level: "ok",
        protocol: "mqtt",
        message: `Mit MQTT-Broker (${this.mqtt.config.brokerUrl}) verbunden.`,
      });
    });

    this.mqtt.on("disconnected", () => {
      this.logEvent({
        device_id: 0,
        level: "warn",
        protocol: "mqtt",
        message: "Verbindung zum MQTT-Broker getrennt.",
      });
    });

    this.mqtt.on("message", ({ topic, payload }: { topic: string; payload: string }) => {
      try {
        let parsed: unknown = payload;
        try {
          parsed = JSON.parse(payload);
        } catch {
          // plain scalar
        }

        for (const dev of this.store.devices.values()) {
          if (dev.connection_type !== "mqtt") continue;
          const baseTopic = (dev.connection.mqtt_topic || `smarthome/${dev.id}`).replace(/\/+$/, "");
          if (topic === `${baseTopic}/availability` || topic === `${baseTopic}/LWT`) {
            const online = /^(online|1|true)$/i.test(String(payload ?? "").trim());
            if (online) {
              this.applyHealthSuccess(dev, 5);
            } else {
              this.applyHealthMiss(
                dev,
                {
                  cause: "MQTT-Verfügbarkeit meldet offline (LWT).",
                  code: "MQTT_LWT_OFFLINE",
                  timestamp: new Date().toISOString(),
                  protocol: "mqtt",
                  device_id: dev.id,
                  address: baseTopic,
                },
                true,
              );
            }
            continue;
          }
          if (topic === `${baseTopic}/state` || topic === `${baseTopic}/telemetry` || topic === baseTopic) {
            this.applyHealthSuccess(dev, 5);
            this.ingestDeviceTelemetry(dev, parsed);
          }
        }
      } catch (err) {
        this.logEvent({
          device_id: 0,
          level: "error",
          protocol: "mqtt",
          message: `Fehler beim Verarbeiten von MQTT-Nachricht (${topic}): ${err instanceof Error ? err.message : "unbekannt"}`,
        });
      }
    });
  }

  public configureMqttFromStore() {
    const brokerUrl = this.store.settings.get("mqtt_broker") || process.env.SMARTHOME_MQTT_BROKER || "";
    const enabled = this.store.settings.get("mqtt_enabled") === "1" || Boolean(process.env.SMARTHOME_MQTT_BROKER);
    const username = this.store.settings.get("mqtt_user") || process.env.SMARTHOME_MQTT_USER || "";
    const password = this.store.getSecretSetting("mqtt_pass") || process.env.SMARTHOME_MQTT_PASS || "";
    const tlsInsecure = this.store.settings.get("mqtt_tls_insecure") === "1";
    const discoveryPrefix = this.store.settings.get("mqtt_discovery_prefix") || "homeassistant";
    const baseTopic = this.store.settings.get("mqtt_base_topic") || "smarthome";

    this.mqtt.configure({
      enabled: Boolean(enabled && brokerUrl),
      brokerUrl,
      username: username || undefined,
      password: password || undefined,
      tlsInsecure,
      discoveryPrefix,
      baseTopic,
    });
  }

  public async publishHomeAssistantDiscovery(dev: Device): Promise<{ ok: boolean; published: number; error?: string }> {
    if (!this.mqtt.connected) {
      return { ok: false, published: 0, error: "MQTT-Broker ist nicht verbunden." };
    }
    const prefix = (this.store.settings.get("mqtt_discovery_prefix") || "homeassistant").replace(/\/+$/, "");
    const baseTopic = (dev.connection.mqtt_topic || `${this.store.settings.get("mqtt_base_topic") || "smarthome"}/${dev.id}`).replace(/\/+$/, "");
    let published = 0;
    let total = 0;

    for (const b of this.store.bundles.values()) {
      if (b.device_id !== dev.id) continue;
      total++;
      const compMap: Record<string, string> = {
        switch: "switch",
        dimmer: "light",
        rgb: "light",
        rgbw: "light",
        thermostat: "climate",
        cover: "cover",
        lock: "lock",
        fan: "fan",
        alarm: "alarm_control_panel",
        sensor: "sensor",
        energy_meter: "sensor",
        button: "binary_sensor",
        camera: "switch",
      };
      const component = compMap[b.type] || "sensor";
      const objectId = `bundle_${b.id}`;
      const nodeId = `smarthome_dev_${dev.id}`;
      const topic = `${prefix}/${component}/${nodeId}/${objectId}/config`;
      const payload = {
        name: b.name,
        unique_id: `${nodeId}_${objectId}`,
        state_topic: `${baseTopic}/bundle/${b.id}/state`,
        command_topic: CONTROL.has(b.type) ? `${baseTopic}/bundle/${b.id}/set` : undefined,
        availability_topic: `${baseTopic}/availability`,
        device: {
          identifiers: [dev.device_uid],
          name: dev.name,
          manufacturer: dev.manufacturer,
          model: dev.model,
        },
      };
      const res = await this.mqtt.publish(topic, payload, { retain: true, qos: 1 });
      if (res.ok) published++;
    }
    const ok = total === 0 || published > 0;
    return {
      ok,
      published,
      ...(ok ? {} : { error: "Kein Discovery-Eintrag konnte an den MQTT-Broker veröffentlicht werden." }),
    };
  }

  public ingestDeviceTelemetry(dev: Device, payload: unknown, bundleId?: number) {
    const bundles = Array.from(this.store.bundles.values()).filter((b) =>
      bundleId ? b.id === bundleId : b.device_id === dev.id,
    );
    const dataObj = (payload && typeof payload === "object" ? payload : { value: payload }) as Record<string, unknown>;

    for (const b of bundles) {
      if (b.type === "sensor") {
        const driverId = b.options.sensor_driver || "";
        const metrics = driverId ? decodeSensorReading(driverId, dataObj) : decodeSensorReading("", dataObj);
        const primaryMetric = Object.entries(metrics)[0];
        const primaryVal = primaryMetric ? primaryMetric[1] : (dataObj.value as number | string | boolean | null) ?? null;
        b.state = {
          ...b.state,
          value: primaryVal,
          metrics: Object.keys(metrics).length ? metrics : b.state.metrics,
        };
        b.assumed = false;
        for (const [metric, val] of Object.entries(metrics)) {
          this.store.db.insertSensorReading({
            device_id: dev.id,
            bundle_id: b.id,
            metric,
            value_num: typeof val === "number" ? val : typeof val === "boolean" ? (val ? 1 : 0) : null,
            value_text: typeof val === "boolean" ? String(val) : null,
            unit: b.options.unit || null,
          });
          this.callbacks.onDomainEvent?.({
            type: metric === "water_leak" && val === true ? "water_leak" : "sensor.reading",
            device_id: dev.id,
            bundle_id: b.id,
            metric,
            value: val,
            unit: b.options.unit,
          });
        }
        this.callbacks.publishBundle(b.id);
      } else if (b.type === "energy_meter") {
        const decoded = decodeSensorReading("pzem_004t", dataObj);
        const power_w = typeof decoded.power_w === "number" ? decoded.power_w : Number(dataObj.power_w ?? dataObj.value ?? 0);
        const voltage_v = typeof decoded.voltage_v === "number" ? decoded.voltage_v : null;
        const current_a = typeof decoded.current_a === "number" ? decoded.current_a : null;
        const energy_kwh = typeof decoded.energy_kwh === "number" ? decoded.energy_kwh : null;
        b.state = {
          ...b.state,
          value: power_w,
          power_w,
          voltage_v,
          current_a,
          energy_kwh,
        };
        b.assumed = false;
        this.store.db.insertEnergyReading({
          device_id: dev.id,
          bundle_id: b.id,
          power_w,
          voltage_v,
          current_a,
          energy_kwh,
        });
        this.store.db.insertSensorReading({
          device_id: dev.id,
          bundle_id: b.id,
          metric: "power_w",
          value_num: power_w,
          unit: "W",
        });
        this.callbacks.onDomainEvent?.({
          type: "sensor.reading",
          device_id: dev.id,
          bundle_id: b.id,
          metric: "power_w",
          value: power_w,
          unit: "W",
        });
        this.callbacks.publishBundle(b.id);
      } else if (b.type === "thermostat" && typeof dataObj.temperature === "number") {
        b.state = { ...b.state, current_temp: dataObj.temperature };
        this.callbacks.publishBundle(b.id);
      } else if (b.type === "alarm" && (dataObj.triggered === true || dataObj.alarm === true)) {
        b.state = { ...b.state, triggered: true, mode: "triggered", on: true };
        this.callbacks.publishBundle(b.id);
        this.callbacks.onDomainEvent?.({
          type: "alarm",
          device_id: dev.id,
          bundle_id: b.id,
          message: `Alarm ausgelöst bei ${b.name} (${dev.name}).`,
        });
      }
    }
    this.store.save();
  }

  private getBlePoolLimits() {
    const maxConnections = Math.max(1, Math.min(20, Math.round(this.store.bleConfig.max_connections || 5)));
    const rawHold = this.store.bleConfig.hold_ms;
    const holdMs = Number.isFinite(rawHold) ? Math.max(0, Math.round(rawHold)) : 3_600_000;
    return { maxConnections, holdMs };
  }

  public getHeldBleConnections() {
    return Array.from(this.heldBleConnections.values()).map((e) => ({
      device_id: e.deviceId,
      address: e.address,
      plugin_id: e.pluginId,
      ble_name: e.bleName,
      send_govee_keepalive: e.sendGoveeKeepAlive,
      keepalive_interval_ms: e.tickMs,
      notify_subscribed: e.notifySubscribed,
      entered_at: new Date(e.enteredAt).toISOString(),
      last_activity_at: new Date(e.lastActivityAt).toISOString(),
      expires_at: e.expiresAt === Number.MAX_SAFE_INTEGER ? null : new Date(e.expiresAt).toISOString(),
    }));
  }

  private enqueueBleTask<T>(deviceId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.bleDeviceQueues.get(deviceId) || Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tracked = run.finally(() => {
      if (this.bleDeviceQueues.get(deviceId) === tracked) {
        this.bleDeviceQueues.delete(deviceId);
      }
    });
    this.bleDeviceQueues.set(deviceId, tracked);
    return run;
  }

  public releaseBleConnection(deviceId: number, opts?: { disconnect?: boolean; reason?: string }) {
    const entry = this.heldBleConnections.get(deviceId);
    if (!entry) return;
    clearInterval(entry.timer);
    this.heldBleConnections.delete(deviceId);
    if (opts?.disconnect) {
      disconnectBleDevice(this.isTestInstance, entry.address);
      this.logEvent({
        device_id: deviceId,
        level: "info",
        protocol: "ble",
        message: opts.reason || `BLE-Verbindung für ${entry.address} getrennt.`,
      });
    }
  }

  private evictOldestBleIfNeeded(incomingDeviceId?: number, reserveOneSlot = false): boolean {
    const { maxConnections } = this.getBlePoolLimits();
    if (incomingDeviceId !== undefined && this.heldBleConnections.has(incomingDeviceId)) {
      if (this.heldBleConnections.size <= maxConnections) return false;
    }
    const targetLimit = reserveOneSlot ? Math.max(0, maxConnections - 1) : maxConnections;
    let evictedAny = false;
    while (this.heldBleConnections.size > targetLimit) {
      const oldestId = this.heldBleConnections.keys().next().value;
      if (oldestId === undefined) break;
      if (incomingDeviceId !== undefined && oldestId === incomingDeviceId && this.heldBleConnections.size === 1) {
        break;
      }
      const oldest = this.heldBleConnections.get(oldestId);
      this.releaseBleConnection(oldestId, {
        disconnect: true,
        reason: `Max. aktive BLE-Geräte (${maxConnections}) überschritten – ältestes Gerät (${oldest?.address || oldestId}) getrennt.`,
      });
      evictedAny = true;
    }
    return evictedAny;
  }

  public enforceBlePoolLimit() {
    setBluezCacheMaxEntries(this.getBlePoolLimits().maxConnections);
    this.evictOldestBleIfNeeded(undefined, false);
  }

  private async prepareBleConnectionSlot(dev: Device): Promise<void> {
    if (dev.kind !== "ble") return;
    const evicted = this.evictOldestBleIfNeeded(dev.id, true);
    if (evicted && !this.isTestInstance) {
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  private resolvePrimaryWriteCharacteristic(dev: Device): { svcUuid: string; charUuid: string; notifySvcUuid?: string; notifyCharUuid?: string } {
    const pluginId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
    const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
    const services = dev.ble?.services?.length ? dev.ble.services : plugin.default_services;
    const wSvc = services.find((s) =>
      s.characteristics?.some((c) =>
        c.properties?.some((p) => p.toLowerCase() === "write" || p.toLowerCase() === "writewithoutresponse"),
      ),
    );
    const wChar = wSvc?.characteristics.find((c) =>
      c.properties?.some((p) => p.toLowerCase() === "write" || p.toLowerCase() === "writewithoutresponse"),
    );
    const nSvc = services.find((s) =>
      s.characteristics?.some((c) => c.properties?.some((p) => p.toLowerCase() === "notify" || p.toLowerCase() === "indicate")),
    );
    const nChar = nSvc?.characteristics.find((c) =>
      c.properties?.some((p) => p.toLowerCase() === "notify" || p.toLowerCase() === "indicate"),
    );
    return {
      svcUuid: wSvc?.uuid || "",
      charUuid: wChar?.uuid || "",
      notifySvcUuid: nSvc?.uuid,
      notifyCharUuid: nChar?.uuid,
    };
  }

  private holdBleConnection(
    dev: Device,
    svcUuid = "",
    charUuid = "",
    opts?: { sendGoveeKeepAlive?: boolean; notifySubscribed?: boolean },
  ) {
    if (dev.kind !== "ble") return;
    const { holdMs } = this.getBlePoolLimits();
    const now = Date.now();
    const expiresAt = holdMs > 0 ? now + holdMs : Number.MAX_SAFE_INTEGER;
    const pluginId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
    const addr = dev.address || dev.ble_address || "";
    const normAddr = normalizeMac(addr);
    const bleName = (dev.ble?.advertised_name || dev.ble_name || "").trim();
    const resolvedIds = !svcUuid || !charUuid ? this.resolvePrimaryWriteCharacteristic(dev) : null;
    const effectiveSvc = svcUuid || resolvedIds?.svcUuid || "";
    const effectiveChar = charUuid || resolvedIds?.charUuid || "";
    const keepAliveFlag = opts?.sendGoveeKeepAlive ?? pluginId === "govee_h617a";

    // Enforce max 1 active held BLE connection per physical strip (same MAC or same random-MAC name+plugin)
    for (const [otherId, other] of Array.from(this.heldBleConnections.entries())) {
      if (otherId === dev.id) continue;
      const sameMac = Boolean(normAddr && normalizeMac(other.address) === normAddr);
      const sameRandomStrip = Boolean(
        bleName &&
          isRandomMacPlugin(pluginId) &&
          other.pluginId === pluginId &&
          other.bleName.toLowerCase() === bleName.toLowerCase(),
      );
      if (sameMac || sameRandomStrip) {
        this.releaseBleConnection(otherId, {
          disconnect: !sameMac,
          reason: `Doppelte BLE-Verbindung (${other.address}) zugunsten von Gerät #${dev.id} bereinigt.`,
        });
      }
    }

    const existing = this.heldBleConnections.get(dev.id);
    if (existing) {
      // Preserve FIFO insertion order ("longest held in pool") while extending active retention window
      existing.address = addr || existing.address;
      existing.pluginId = pluginId;
      if (bleName) existing.bleName = bleName;
      existing.lastActivityAt = now;
      existing.expiresAt = expiresAt;
      if (effectiveSvc) existing.svcUuid = effectiveSvc;
      if (effectiveChar) existing.charUuid = effectiveChar;
      if (opts?.sendGoveeKeepAlive !== undefined) {
        existing.sendGoveeKeepAlive = opts.sendGoveeKeepAlive;
      }
      if (opts?.notifySubscribed !== undefined) {
        existing.notifySubscribed = opts.notifySubscribed;
      }
      return;
    }

    // Ensure maximum pool capacity is never exceeded (FIFO eviction of longest-held entry)
    this.evictOldestBleIfNeeded(dev.id, true);

    const tickMs = pluginId === "govee_h617a" ? GOVEE_KEEPALIVE_INTERVAL_MS : 10_000;
    const timer = setInterval(() => {
      const current = this.heldBleConnections.get(dev.id);
      const liveDev = this.store.devices.get(dev.id);
      if (!current || !liveDev) {
        this.releaseBleConnection(dev.id);
        return;
      }
      if (Date.now() > current.expiresAt) {
        this.releaseBleConnection(dev.id, {
          disconnect: true,
          reason: `BLE-Haltezeit abgelaufen – Verbindung zu ${current.address} freigegeben.`,
        });
        return;
      }
      const allowTestKeepAlive = Boolean(this.store.bleConfig.test_keepalive);
      if (
        (this.isTestInstance && !allowTestKeepAlive) ||
        !current.sendGoveeKeepAlive ||
        !liveDev.online ||
        !current.svcUuid ||
        !current.charUuid ||
        current.keepAliveInFlight
      ) {
        return;
      }
      current.keepAliveInFlight = true;
      this.enqueueBleTask(dev.id, async () => {
        const res = await writeBleCharacteristic(
          this.isTestInstance,
          liveDev.address || liveDev.ble_address || "",
          current.svcUuid,
          current.charUuid,
          GOVEE_KEEPALIVE_HEX,
          "hex",
          this.store.bleConfig.adapter,
          { skipConnect: true, preferWithoutResponse: true },
        );
        if (!res.ok && res.code === "DISCONNECTED") {
          this.releaseBleConnection(dev.id);
        }
      })
        .catch(() => undefined)
        .finally(() => {
          const stillThere = this.heldBleConnections.get(dev.id);
          if (stillThere) stillThere.keepAliveInFlight = false;
        });
    }, tickMs);
    timer.unref?.();

    this.heldBleConnections.set(dev.id, {
      deviceId: dev.id,
      address: addr,
      pluginId,
      bleName,
      enteredAt: now,
      lastActivityAt: now,
      expiresAt,
      svcUuid: effectiveSvc,
      charUuid: effectiveChar,
      sendGoveeKeepAlive: keepAliveFlag,
      keepAliveInFlight: false,
      notifySubscribed: Boolean(opts?.notifySubscribed),
      tickMs,
      timer,
    });
  }

  private logEvent(entry: Omit<CommsLogEntry, "at">) {
    this.logs.unshift({ at: new Date().toISOString(), ...entry });
    if (this.logs.length > 300) this.logs.pop();
  }

  public startHealthMonitor() {
    this.stopHealthMonitor();
    this.healthMonitorActive = true;
    const scheduleNextHealth = () => {
      if (!this.healthMonitorActive) return;
      const cfg = this.store.getHealthSettings();
      this.healthTimer = setTimeout(healthTick, cfg.health_check_interval_ms);
      this.healthTimer.unref?.();
    };
    const healthTick = async () => {
      if (!this.healthMonitorActive) return;
      try {
        if (this.store.devices.size > 0) {
          await this.runHealthCheckSweep();
        }
      } catch (err) {
        console.error("[HealthMonitor] Sweep-Fehler:", err);
      } finally {
        scheduleNextHealth();
      }
    };
    scheduleNextHealth();

    const scheduleNextReconnect = () => {
      if (!this.healthMonitorActive) return;
      const cfg = this.store.getHealthSettings();
      if (!cfg.auto_reconnect_enabled) return;
      this.reconnectTimer = setTimeout(reconnectTick, cfg.reconnect_interval_ms);
      this.reconnectTimer.unref?.();
    };
    const reconnectTick = async () => {
      if (!this.healthMonitorActive) return;
      try {
        if (this.store.devices.size > 0) {
          await this.runReconnectSweep();
        }
      } catch (err) {
        console.error("[AutoReconnect] Sweep-Fehler:", err);
      } finally {
        scheduleNextReconnect();
      }
    };
    scheduleNextReconnect();
  }

  public stopHealthMonitor() {
    this.healthMonitorActive = false;
    if (this.healthTimer) {
      clearTimeout(this.healthTimer);
      this.healthTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const waiter of this.pendingAcks.values()) {
      clearTimeout(waiter.timer);
    }
    this.pendingAcks.clear();
    for (const id of Array.from(this.heldBleConnections.keys())) {
      this.releaseBleConnection(id);
    }
  }

  public recordDeviceHeartbeat(deviceId: number) {
    this.lastPongAt.set(deviceId, Date.now());
    const dev = this.store.devices.get(deviceId);
    if (!dev) return;
    const wasOfflineOrUnstable = !dev.online || dev.status !== "online";
    dev.missed_heartbeats = 0;
    dev.last_seen = new Date().toISOString();
    dev.last_health_check_at = dev.last_seen;
    dev.online = true;
    dev.status = "online";
    dev.connectivity_status = "online";
    dev.offline_since = undefined;
    dev.error_message = undefined;
    dev.last_error_details = null;
    if (wasOfflineOrUnstable) {
      this.store.save();
      bus.publish("device.online", { id: dev.id });
      this.publishDeviceBundles(dev.id);
    }
  }

  public handleDeviceAck(deviceId: number, msg: { cmd_id?: unknown; stage?: unknown; error?: unknown; code?: unknown }) {
    const cmdId = String(msg.cmd_id || "").trim();
    if (!cmdId) return;
    this.recordDeviceHeartbeat(deviceId);

    const waiter = this.pendingAcks.get(cmdId);
    if (!waiter || waiter.device_id !== deviceId) return;

    const rawStage = String(msg.stage || "executed");
    if (rawStage === "received") {
      waiter.received = true;
      waiter.onStage?.("received");
      return;
    }

    clearTimeout(waiter.timer);
    this.pendingAcks.delete(cmdId);

    if (rawStage === "failed" || rawStage === "error") {
      waiter.resolve({
        ok: false,
        stage: "failed",
        error: msg.error ? String(msg.error) : "Gerät hat Befehlsausführung abgelehnt.",
        code: msg.code ? String(msg.code) : "DEVICE_EXEC_ERROR",
      });
      return;
    }

    waiter.resolve({ ok: true, stage: "executed" });
  }

  public handleDeviceDisconnect(deviceId: number, reason = "Verbindung während Befehlsausführung getrennt.") {
    for (const [cmdId, waiter] of Array.from(this.pendingAcks.entries())) {
      if (waiter.device_id === deviceId) {
        clearTimeout(waiter.timer);
        this.pendingAcks.delete(cmdId);
        waiter.resolve({
          ok: false,
          stage: "failed",
          error: reason,
          code: "WS_DISCONNECTED",
        });
      }
    }
  }

  private publishDeviceBundles(deviceId: number) {
    for (const b of this.store.bundles.values()) {
      if (b.device_id === deviceId) {
        this.callbacks.publishBundle(b.id);
      }
    }
  }

  private applyHealthMiss(
    dev: Device,
    errorDetails: TechnicalErrorDetails,
    explicitDisconnect = false,
  ): HealthCheckResult {
    const cfg = this.store.getHealthSettings();
    const prevOnline = dev.online;
    const prevStatus = dev.status;
    dev.missed_heartbeats = (dev.missed_heartbeats || 0) + 1;
    dev.last_health_check_at = new Date().toISOString();
    dev.error_message = errorDetails.cause;
    dev.last_error_details = errorDetails;

    if (explicitDisconnect || dev.missed_heartbeats >= cfg.offline_threshold) {
      dev.online = false;
      dev.status = errorDetails.code === "DISCONNECTED" || errorDetails.code === "TIMEOUT" ? "error" : "offline";
      dev.connectivity_status = "offline";
      dev.offline_since = dev.offline_since || new Date().toISOString();

      const sock = this.deviceSockets.get(dev.id);
      if (sock) {
        try {
          sock.close(4000);
        } catch {
          // ignore
        }
        this.deviceSockets.delete(dev.id);
      }
      if (dev.kind === "ble") {
        this.releaseBleConnection(dev.id);
      }

      if (prevOnline || prevStatus !== dev.status) {
        this.store.save();
        bus.publish("device.offline", { id: dev.id, reason: errorDetails.cause });
        this.publishDeviceBundles(dev.id);
        this.callbacks.onDomainEvent?.({
          type: "device.offline",
          device_id: dev.id,
          message: `${dev.name} ist offline (${errorDetails.cause}).`,
        });
      }
    } else if (dev.missed_heartbeats >= cfg.unstable_threshold) {
      dev.status = "unstable";
      dev.connectivity_status = "unstable";
      if (prevStatus !== "unstable") {
        this.store.save();
        this.publishDeviceBundles(dev.id);
      }
    }

    this.logEvent({
      device_id: dev.id,
      level: dev.online ? "warn" : "error",
      protocol: dev.connection_type,
      message: errorDetails.cause,
      details: errorDetails,
    });

    return {
      device_id: dev.id,
      reachable: false,
      status: dev.status,
      connectivity_status: dev.connectivity_status || "offline",
      error_details: errorDetails,
    };
  }

  private applyHealthSuccess(dev: Device, rttMs?: number, reconnected = false): HealthCheckResult {
    const prevOnline = dev.online;
    const prevStatus = dev.status;
    dev.missed_heartbeats = 0;
    dev.last_seen = new Date().toISOString();
    dev.last_health_check_at = dev.last_seen;
    dev.online = true;
    dev.status = "online";
    dev.connectivity_status = "online";
    dev.offline_since = undefined;
    dev.error_message = undefined;
    dev.last_error_details = null;

    if (!prevOnline || prevStatus !== "online") {
      this.store.save();
      bus.publish("device.online", { id: dev.id, reconnected });
      this.publishDeviceBundles(dev.id);
      this.logEvent({
        device_id: dev.id,
        level: "ok",
        protocol: dev.connection_type,
        message: reconnected ? `${dev.name} automatisch wiederverbunden.` : `${dev.name} ist wieder online.`,
      });
      this.callbacks.onDomainEvent?.({
        type: "device.online",
        device_id: dev.id,
        message: `${dev.name} ist wieder online.`,
      });
    }

    return {
      device_id: dev.id,
      reachable: true,
      status: "online",
      connectivity_status: "online",
      rtt_ms: rttMs,
      reconnected,
    };
  }

  private pruneStaleHeldBleConnections() {
    const now = Date.now();
    for (const [id, entry] of Array.from(this.heldBleConnections.entries())) {
      const liveDev = this.store.devices.get(id);
      if (!liveDev || !liveDev.online || now > entry.expiresAt) {
        this.releaseBleConnection(id);
      }
    }
  }

  private isProbableHostOrIp(raw?: string | null): boolean {
    const val = String(raw || "").trim();
    if (!val || /^(pending|auto|none|localhost\.localdomain)$/i.test(val)) return false;
    if (/^[0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5}$/.test(val)) return false;
    if (val.startsWith("/dev/") || /^COM\d+$/i.test(val)) return false;
    return true;
  }

  private isDisconnectedDevice(dev: Device): boolean {
    return !dev.online || dev.status === "offline" || dev.status === "error" || dev.status === "unstable" || dev.status === "unknown";
  }

  private isPassiveUnconfiguredSocketDevice(dev: Device): boolean {
    if (dev.kind !== "microcontroller") return false;
    if (dev.connection_type !== "websocket" && dev.connection_type !== "wifi") return false;
    if (this.deviceSockets.has(dev.id)) return false;
    if (dev.connection?.host || dev.connection?.http_endpoint) return false;
    if (dev.status === "unknown") return true;
    return !this.isProbableHostOrIp(dev.address);
  }

  public async runHealthCheckSweep(): Promise<void> {
    const devs = Array.from(this.store.devices.values());
    for (const dev of devs) {
      if (this.checkingDevices.has(dev.id)) continue;
      // Skip passive "unknown" devices that have never connected via inbound WebSocket unless they have an active host/port or are BLE/serial
      if (
        dev.status === "unknown" &&
        dev.kind === "microcontroller" &&
        (dev.connection_type === "websocket" || dev.connection_type === "wifi") &&
        !dev.connection?.host &&
        !this.deviceSockets.has(dev.id)
      ) {
        continue;
      }
      try {
        await this.checkDeviceConnection(dev, { isBackgroundSweep: true });
      } catch (err) {
        console.error(`[HealthMonitor] Geräteprüfung #${dev.id} fehlgeschlagen:`, err);
      }
    }
  }

  public async runReconnectSweep(opts: { force?: boolean } = {}): Promise<{
    checked: number;
    reconnected: number;
    skipped: number;
    results: HealthCheckResult[];
  }> {
    if (this.activeReconnectSweep) {
      return this.activeReconnectSweep;
    }
    const run = async () => {
      const cfg = this.store.getHealthSettings();
      if (!opts.force && !cfg.auto_reconnect_enabled) {
        return { checked: 0, reconnected: 0, skipped: 0, results: [] };
      }

      const disconnected = Array.from(this.store.devices.values()).filter((d) => this.isDisconnectedDevice(d));
      if (disconnected.length === 0) {
        return { checked: 0, reconnected: 0, skipped: 0, results: [] };
      }

      const hasDisconnectedMqtt = disconnected.some((d) => d.connection_type === "mqtt");
      if (hasDisconnectedMqtt && this.mqtt.config.enabled && this.mqtt.config.brokerUrl && !this.mqtt.connected && !this.mqtt.connecting) {
        await this.mqtt.connect().catch(() => false);
      }

      let checked = 0;
      let reconnected = 0;
      let skipped = 0;
      const results: HealthCheckResult[] = [];

      for (const dev of disconnected) {
        if (this.checkingDevices.has(dev.id) || this.isPassiveUnconfiguredSocketDevice(dev)) {
          skipped++;
          continue;
        }
        try {
          checked++;
          const res = await this.checkDeviceConnection(dev, { isBackgroundSweep: true, attemptReconnect: true });
          results.push(res);
          if (res.reachable) {
            reconnected++;
          }
        } catch (err) {
          console.error(`[AutoReconnect] Gerät #${dev.id} fehlgeschlagen:`, err);
        }
      }

      return { checked, reconnected, skipped, results };
    };

    const p = run().finally(() => {
      if (this.activeReconnectSweep === p) {
        this.activeReconnectSweep = null;
      }
    });
    this.activeReconnectSweep = p;
    return p;
  }

  public async checkDeviceConnection(
    dev: Device,
    opts: { isBackgroundSweep?: boolean; attemptReconnect?: boolean } = {},
  ): Promise<HealthCheckResult> {
    if (this.checkingDevices.has(dev.id)) {
      return {
        device_id: dev.id,
        reachable: dev.online,
        status: dev.status,
        connectivity_status: dev.connectivity_status || "checking",
      };
    }
    this.checkingDevices.add(dev.id);
    const cfg = this.store.getHealthSettings();

    const wasOnline = Boolean(dev.online);
    const prevStatus = dev.status;
    if (!opts.isBackgroundSweep) {
      dev.status = "checking";
      dev.connectivity_status = "checking";
    }

    try {
      // 1) BLE devices
      if (dev.kind === "ble") {
        const started = Date.now();
        const allowActiveBleReconnect = !opts.isBackgroundSweep || Boolean(opts.attemptReconnect);
        if (this.isTestInstance) {
          const periph = findTestBlePeripheral(dev.address);
          if (!periph) {
            return this.applyHealthMiss(
              dev,
              {
                cause: "BLE-Gerät im Test-Bridge-Scanner nicht erreichbar.",
                code: "NOT_FOUND",
                timestamp: new Date().toISOString(),
                protocol: "ble",
                device_id: dev.id,
                address: dev.address,
              },
              true,
            );
          }
          if (periph.fault_mode === "disconnect") {
            periph.connected = false;
            return this.applyHealthMiss(
              dev,
              {
                cause: "BLE-Verbindung vom Gerät abgelehnt oder getrennt.",
                code: "DISCONNECTED",
                timestamp: new Date().toISOString(),
                protocol: "ble",
                device_id: dev.id,
                address: dev.address,
              },
              true,
            );
          }
          if (periph.fault_mode === "timeout") {
            return this.applyHealthMiss(
              dev,
              {
                cause: "BLE-Verbindungs-Timeout.",
                code: "TIMEOUT",
                timestamp: new Date().toISOString(),
                protocol: "ble",
                timeout_ms: cfg.heartbeat_timeout_ms,
                device_id: dev.id,
                address: dev.address,
              },
              !opts.isBackgroundSweep,
            );
          }
          const wasConnected = Boolean(periph.connected);
          if (!opts.isBackgroundSweep) {
            await this.prepareBleConnectionSlot(dev);
          }
          if (allowActiveBleReconnect) {
            this.pruneStaleHeldBleConnections();
            const { maxConnections } = this.getBlePoolLimits();
            const poolHasRoom = !opts.isBackgroundSweep || this.heldBleConnections.has(dev.id) || this.heldBleConnections.size < maxConnections;
            if (poolHasRoom) {
              periph.connected = true;
              const pId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
              const ids = this.resolvePrimaryWriteCharacteristic(dev);
              this.holdBleConnection(dev, ids.svcUuid, ids.charUuid, {
                sendGoveeKeepAlive: pId === "govee_h617a",
              });
            }
          } else {
            periph.connected = true;
          }
          if (dev.ble) {
            dev.ble.rssi = periph.rssi;
            if (periph.services?.length) dev.ble.services = periph.services;
          }
          return this.applyHealthSuccess(dev, Date.now() - started, !wasConnected || !wasOnline);
        }

        if (allowActiveBleReconnect) {
          this.pruneStaleHeldBleConnections();
          const { maxConnections } = this.getBlePoolLimits();
          const poolHasRoom = !opts.isBackgroundSweep || this.heldBleConnections.has(dev.id) || this.heldBleConnections.size < maxConnections;
          if (!opts.isBackgroundSweep) {
            await this.prepareBleConnectionSlot(dev);
          }
          if (poolHasRoom) {
            const pId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
            const bleName = (dev.ble?.advertised_name || dev.ble_name || "").trim();
            let conn = await ensureBleConnection(false, dev.address, this.store.bleConfig.adapter);
            if (!conn.ok && opts.attemptReconnect && isRandomMacPlugin(pId) && bleName) {
              const liveScan = await scanRealBluetoothAsync(this.store.bleConfig.adapter, 3).catch(() => ({
                available: false,
                items: [] as Array<{ address: string; name?: string }>,
              }));
              if (liveScan.available) {
                const devNorm = normalizeMac(dev.address);
                const found = liveScan.items.find(
                  (i) => i.name && i.name.trim().toLowerCase() === bleName.toLowerCase(),
                );
                if (found) {
                  if (normalizeMac(found.address) !== devNorm) {
                    this.store.rebindBleAddress(dev.id, found.address, found.name || bleName);
                  }
                  conn = await ensureBleConnection(false, dev.address, this.store.bleConfig.adapter);
                }
              }
            }
            if (conn.ok) {
              const ids = this.resolvePrimaryWriteCharacteristic(dev);
              let notifySubscribed = false;
              if (pId === "govee_h617a" && ids.notifySvcUuid && ids.notifyCharUuid && dev.ble?.notifications_enabled !== false) {
                const notifyRes = await enableBleNotifications(
                  false,
                  dev.address,
                  ids.notifySvcUuid,
                  ids.notifyCharUuid,
                  this.store.bleConfig.adapter,
                ).catch(() => ({ ok: false, subscribed: false }));
                notifySubscribed = Boolean(notifyRes.subscribed);
              }
              this.holdBleConnection(dev, ids.svcUuid, ids.charUuid, {
                sendGoveeKeepAlive: pId === "govee_h617a",
                notifySubscribed,
              });
              return this.applyHealthSuccess(dev, Date.now() - started, Boolean(conn.reconnected) || !wasOnline);
            }
            return this.applyHealthMiss(
              dev,
              {
                cause: conn.error || `BLE-Gerät ${dev.address} aktuell nicht in Reichweite.`,
                code: conn.code || "NOT_IN_RANGE",
                timestamp: new Date().toISOString(),
                protocol: "ble",
                device_id: dev.id,
                address: dev.address,
              },
              !opts.isBackgroundSweep,
            );
          }
        }

        const bt = scanRealBluetooth(this.store.bleConfig.adapter);
        if (!bt.available) {
          return this.applyHealthMiss(
            dev,
            {
              cause: bt.reason || "Kein Bluetooth-Adapter verfügbar.",
              code: "NO_BLE_ADAPTER",
              timestamp: new Date().toISOString(),
              protocol: "ble",
              device_id: dev.id,
              address: dev.address,
            },
            false,
          );
        }
        const devNorm = normalizeMac(dev.address);
        const pId = dev.ble?.plugin_id || dev.ble_plugin || "";
        const bleName = (dev.ble?.advertised_name || dev.ble_name || "").trim();
        let found = bt.items.find((i) => normalizeMac(i.address) === devNorm);
        if (!found && isRandomMacPlugin(pId) && bleName) {
          found = bt.items.find((i) => i.name && i.name.trim().toLowerCase() === bleName.toLowerCase());
          if (found && normalizeMac(found.address) !== devNorm) {
            this.store.rebindBleAddress(dev.id, found.address, found.name || bleName);
          }
        }
        if (!found) {
          return this.applyHealthMiss(
            dev,
            {
              cause: `BLE-Gerät ${dev.address} aktuell nicht in Reichweite.`,
              code: "NOT_IN_RANGE",
              timestamp: new Date().toISOString(),
              protocol: "ble",
              device_id: dev.id,
              address: dev.address,
            },
            false,
          );
        }
        return this.applyHealthSuccess(dev, Date.now() - started, !wasOnline);
      }

      // 2) USB / Serial Microcontrollers
      if (dev.connection_type === "usb" || dev.connection_type === "serial") {
        const port = dev.connection.serial_port || dev.address;
        const exists = Boolean(port) && fs.existsSync(port);
        const bridgeMcu = this.isTestInstance
          ? Array.from(testBridge.mcuDevices.values()).find((m) => m.address === port)
          : undefined;
        const bridgeOk = Boolean(bridgeMcu && bridgeMcu.online);
        if (!exists && !bridgeOk) {
          return this.applyHealthMiss(
            dev,
            {
              cause: `Serieller Port '${port}' nicht angeschlossen oder Gerät reagiert nicht.`,
              code: "SERIAL_UNAVAILABLE",
              timestamp: new Date().toISOString(),
              protocol: dev.connection_type,
              device_id: dev.id,
              address: port,
            },
            !opts.isBackgroundSweep,
          );
        }
        return this.applyHealthSuccess(dev, 1, !wasOnline);
      }

      // 3) WebSocket / WiFi / HTTP / MQTT Microcontrollers
      const sock = this.deviceSockets.get(dev.id);
      if (sock && sock.readyState === WebSocket.OPEN) {
        const lastSeen = this.lastPongAt.get(dev.id) || (dev.last_seen ? Date.parse(dev.last_seen) : Date.now());
        const age = Date.now() - lastSeen;
        try {
          sock.ping();
          sock.send(JSON.stringify({ t: "ping", ts: Date.now() }));
        } catch {
          return this.applyHealthMiss(
            dev,
            {
              cause: "WebSocket-Heartbeat konnte nicht gesendet werden.",
              code: "WS_SEND_FAILED",
              timestamp: new Date().toISOString(),
              protocol: dev.connection_type,
              device_id: dev.id,
              address: dev.address,
            },
            true,
          );
        }
        if (age > cfg.heartbeat_timeout_ms * 2 && opts.isBackgroundSweep) {
          return this.applyHealthMiss(
            dev,
            {
              cause: `Keine Heartbeat-Antwort seit ${Math.round(age / 1000)} s.`,
              code: "HEARTBEAT_TIMEOUT",
              timestamp: new Date().toISOString(),
              protocol: dev.connection_type,
              timeout_ms: cfg.heartbeat_timeout_ms,
              device_id: dev.id,
              address: dev.address,
            },
            false,
          );
        }
        return this.applyHealthSuccess(dev, Math.min(age, 50), !wasOnline);
      }

      // MQTT devices: verify active MQTT broker session (and attempt broker reconnect when requested)
      if (dev.connection_type === "mqtt") {
        if (this.mqtt.connected) {
          return this.applyHealthSuccess(dev, 5, !wasOnline);
        }
        if (opts.attemptReconnect && this.mqtt.config.enabled && this.mqtt.config.brokerUrl && !this.mqtt.connecting) {
          await this.mqtt.connect().catch(() => false);
          if (this.mqtt.connected) {
            return this.applyHealthSuccess(dev, 5, !wasOnline);
          }
        }
        const brokerStr = dev.connection.mqtt_broker || this.store.settings.get("mqtt_broker") || "";
        if (!brokerStr) {
          return this.applyHealthMiss(
            dev,
            {
              cause: "Kein MQTT-Broker konfiguriert oder verbunden.",
              code: "MQTT_DISCONNECTED",
              timestamp: new Date().toISOString(),
              protocol: "mqtt",
              device_id: dev.id,
              address: dev.address,
            },
            !opts.isBackgroundSweep,
          );
        }
      }

      // HTTP devices (or Wi-Fi/WS devices with explicit HTTP endpoint): probe HTTP endpoint
      if (
        (dev.connection_type === "http" ||
          ((dev.connection_type === "wifi" || dev.connection_type === "websocket") && Boolean(dev.connection.http_endpoint))) &&
        (dev.connection.http_endpoint || dev.connection.host || dev.address)
      ) {
        const host = dev.connection.host || dev.address;
        const port = dev.connection.port || 80;
        const url = dev.connection.http_endpoint?.startsWith("http")
          ? dev.connection.http_endpoint
          : `http://${host}${port === 80 ? "" : `:${port}`}${dev.connection.http_endpoint ? (dev.connection.http_endpoint.startsWith("/") ? dev.connection.http_endpoint : `/${dev.connection.http_endpoint}`) : "/"}`;
        const hProbe = await probeHttpEndpoint(url, Math.min(cfg.heartbeat_timeout_ms, 2000));
        if (hProbe.reachable) {
          return this.applyHealthSuccess(dev, hProbe.rtt_ms, !wasOnline);
        }
        return this.applyHealthMiss(
          dev,
          {
            cause: hProbe.error || `HTTP-Gerät ${url} nicht erreichbar.`,
            code: hProbe.code || "HTTP_UNREACHABLE",
            timestamp: new Date().toISOString(),
            protocol: "http",
            timeout_ms: Math.min(cfg.heartbeat_timeout_ms, 2000),
            device_id: dev.id,
            address: url,
          },
          !opts.isBackgroundSweep,
        );
      }

      // No active WS socket -> probe TCP if host exists
      let host = dev.connection.host || (dev.connection_type !== "mqtt" ? dev.address : "");
      let port = dev.connection.port || defaultPortForProtocol(dev.connection_type) || 81;
      if (dev.connection_type === "mqtt" && !host) {
        const brokerStr = dev.connection.mqtt_broker || this.store.settings.get("mqtt_broker") || "";
        if (brokerStr) {
          try {
            const parsed = new URL(brokerStr.includes("://") ? brokerStr : `mqtt://${brokerStr}`);
            host = parsed.hostname.replace(/^\[|\]$/g, "");
            port = parsed.port
              ? Number(parsed.port)
              : parsed.protocol === "mqtts:" || parsed.protocol === "tls:" || parsed.protocol === "ssl:"
                ? 8883
                : 1883;
          } catch {
            // ignore unparseable broker URL
          }
        }
      }
      if (this.isProbableHostOrIp(host) && (dev.connection_type === "mqtt" || !opts.isBackgroundSweep || opts.attemptReconnect)) {
        const probe = await probeTcpEndpoint(host, port, Math.min(cfg.heartbeat_timeout_ms, 2000));
        if (probe.reachable) {
          return this.applyHealthSuccess(dev, probe.rtt_ms, !wasOnline);
        }
        // If device has never connected before on WebSocket, mark offline on explicit check, or unknown on passive sweep
        if (opts.isBackgroundSweep && prevStatus === "unknown") {
          dev.status = "unknown";
          dev.connectivity_status = "unknown";
          return {
            device_id: dev.id,
            reachable: false,
            status: "unknown",
            connectivity_status: "unknown",
          };
        }
        return this.applyHealthMiss(
          dev,
          {
            cause: probe.error
              ? `Gerät nicht erreichbar (${probe.error}).`
              : "Gerät hat keine aktive Verbindung (/ws/device).",
            code: probe.code || "UNREACHABLE",
            timestamp: new Date().toISOString(),
            protocol: dev.connection_type,
            timeout_ms: Math.min(cfg.heartbeat_timeout_ms, 2000),
            device_id: dev.id,
            address: `${host}:${port}`,
          },
          !opts.isBackgroundSweep,
        );
      }

      if (prevStatus === "unknown" && opts.isBackgroundSweep) {
        dev.status = "unknown";
        dev.connectivity_status = "unknown";
        return {
          device_id: dev.id,
          reachable: false,
          status: "unknown",
          connectivity_status: "unknown",
        };
      }

      return this.applyHealthMiss(
        dev,
        {
          cause: "Keine aktive Geräteverbindung vorhanden.",
          code: "NO_ACTIVE_SESSION",
          timestamp: new Date().toISOString(),
          protocol: dev.connection_type,
          device_id: dev.id,
          address: dev.address,
        },
        !opts.isBackgroundSweep,
      );
    } finally {
      this.checkingDevices.delete(dev.id);
    }
  }

  private summarizeCommandValue(value: unknown): string {
    if (!value || typeof value !== "object" || Array.isArray(value)) return String(value ?? "");
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof obj.on === "boolean") parts.push(obj.on ? "Ein" : "Aus");
    if (obj.brightness !== undefined) parts.push(`Helligkeit ${obj.brightness}%`);
    if (obj.color !== undefined) parts.push(`Farbe ${typeof obj.color === "string" ? obj.color : JSON.stringify(obj.color)}`);
    if (obj.white !== undefined) parts.push(`Weiß ${obj.white}%`);
    if (obj.effect !== undefined) parts.push(`Effekt ${obj.effect}`);
    if (obj.transition_ms !== undefined) parts.push(`Übergang ${obj.transition_ms} ms`);
    if (obj.speed !== undefined) parts.push(`Stufe ${obj.speed}%`);
    if (obj.position !== undefined) parts.push(`Position ${obj.position}%`);
    if (obj.target_temp !== undefined) parts.push(`${obj.target_temp} °C`);
    if (obj.mode !== undefined) parts.push(`Modus ${obj.mode}`);
    if (typeof obj.locked === "boolean") parts.push(obj.locked ? "Verriegelt" : "Entriegelt");
    if (typeof obj.armed === "boolean") parts.push(obj.armed ? "Scharf" : "Unscharf");
    if (obj.volume !== undefined) parts.push(`Lautstärke ${obj.volume}%`);
    return parts.length > 0 ? parts.join(", ") : JSON.stringify(obj).slice(0, 120);
  }

  private recordCommandHistory(params: {
    startedAt: number;
    bundle: Bundle | null;
    dev: Device | null;
    value: unknown;
    userId: number | null;
    source: string;
    groupId: number | null;
    res: CommandExecutionResult;
  }) {
    try {
      const userObj = params.userId ? this.store.users.get(params.userId) : undefined;
      const errMsg = params.res.ok ? null : (params.res.error_details?.cause || params.res.message || "Fehler");
      this.store.db.appendCommandHistory({
        user_id: params.userId && params.userId > 0 ? params.userId : null,
        username: userObj?.name ?? (params.source === "automation" ? "Automation" : params.source === "macropad" ? "Makropad" : params.source === "scene" ? "Szene" : null),
        device_id: params.dev?.id ?? params.res.device_id ?? null,
        device_name: params.dev?.name ?? null,
        bundle_id: params.bundle?.id ?? params.res.bundle_id ?? null,
        bundle_name: params.bundle?.name ?? null,
        group_id: params.groupId ?? params.bundle?.group_id ?? null,
        source: params.source,
        command_summary: this.summarizeCommandValue(params.value),
        payload: params.value,
        status: params.res.stage,
        ok: params.res.ok,
        error_message: errMsg,
        duration_ms: Date.now() - params.startedAt,
      });
    } catch {
      // Never break command execution if history persistence fails
    }
  }

  public async executeBundleCommand(params: {
    bundle: Bundle;
    value: unknown;
    userId?: number | null;
    reqId?: string | number | null;
    idempotencyKey?: string;
    source?: string;
    groupId?: number | null;
  }): Promise<CommandExecutionResult> {
    const startedAt = Date.now();
    const { bundle, value, userId = 0, reqId = null } = params;
    const source = String(params.source || "api").slice(0, 40);
    const groupId = params.groupId ?? bundle.group_id ?? null;
    const dedupKey = params.idempotencyKey
      ? `${userId}:${bundle.id}:${params.idempotencyKey}`
      : reqId !== null && reqId !== undefined
        ? `${userId}:${bundle.id}:req:${reqId}`
        : undefined;

    if (dedupKey) {
      const existing = this.processedClientKeys.get(dedupKey);
      if (existing && Date.now() - existing.at < 60_000) {
        return existing.result;
      }
    }

    const commandId = `cmd_${crypto.randomBytes(8).toString("hex")}`;
    const dev = this.store.devices.get(bundle.device_id) || null;
    if (!dev) {
      const failRes: CommandExecutionResult = {
        ok: false,
        command_id: commandId,
        stage: "failed",
        bundle_id: bundle.id,
        device_id: bundle.device_id,
        attempts: 0,
        assumed: false,
        feedback_confirmed: false,
        message: "Zugehöriges Gerät nicht gefunden.",
      };
      this.recordCommandHistory({ startedAt, bundle, dev: null, value, userId, source, groupId, res: failRes });
      return failRes;
    }

    let nextState;
    try {
      nextState = clean(bundle.type, value, bundle.state);
    } catch (err) {
      const invalidRes: CommandExecutionResult = {
        ok: false,
        command_id: commandId,
        stage: "failed",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts: 0,
        assumed: false,
        feedback_confirmed: false,
        message: err instanceof Error ? err.message : "Ungültiger Steuerwert.",
        error_details: {
          cause: err instanceof Error ? err.message : "Ungültiger Steuerwert.",
          code: "INVALID_VALUE",
          timestamp: new Date().toISOString(),
          protocol: dev.connection_type,
          device_id: dev.id,
          address: dev.address,
        },
      };
      this.recordCommandHistory({ startedAt, bundle, dev, value, userId, source, groupId, res: invalidRes });
      return invalidRes;
    }
    const cfg = this.store.getHealthSettings();

    if (!dev.online && this.store.settings.get("buffer_offline") === "1") {
      bundle.state = nextState;
      bundle.assumed = true;
      this.store.save();
      this.callbacks.publishBundle(bundle.id);
      const buffered: CommandExecutionResult = {
        ok: true,
        command_id: commandId,
        stage: "sent",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts: 0,
        assumed: true,
        feedback_confirmed: false,
        message: "Befehl für Offline-Gerät vorgemerkt.",
      };
      this.recordCommandHistory({ startedAt, bundle, dev, value, userId, source, groupId, res: buffered });
      return buffered;
    }

    if (!dev.online && dev.status !== "unstable") {
      // Attempt one quick connection recovery before rejecting
      const recovered = await this.checkDeviceConnection(dev);
      if (!recovered.reachable) {
        const errDetails: TechnicalErrorDetails = recovered.error_details || {
          cause: "Gerät ist offline.",
          code: "DEVICE_OFFLINE",
          timestamp: new Date().toISOString(),
          protocol: dev.connection_type,
          device_id: dev.id,
          address: dev.address,
        };
        const offlineRes: CommandExecutionResult = {
          ok: false,
          command_id: commandId,
          stage: "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: "Gerät ist offline.",
          error_details: errDetails,
        };
        this.callbacks.publishBundle(bundle.id);
        this.recordCommandHistory({ startedAt, bundle, dev, value, userId, source, groupId, res: offlineRes });
        return offlineRes;
      }
    }

    const finalize = (res: CommandExecutionResult): CommandExecutionResult => {
      if (dedupKey) {
        if (this.processedClientKeys.size > 2000) this.processedClientKeys.clear();
        this.processedClientKeys.set(dedupKey, { at: Date.now(), result: res });
      }
      this.recordCommandHistory({ startedAt, bundle, dev, value, userId, source, groupId, res });
      return res;
    };

    // --- BLE Execution Path ---
    if (dev.kind === "ble") {
      const pluginId = dev.ble?.plugin_id || dev.ble_plugin || "generic_gatt";
      const plugin = BLE_PLUGINS[pluginId] || BLE_PLUGINS.generic_gatt;
      const fmt = dev.ble?.data_format || "hex";
      const valObj = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
      const changedFields: BleChangedFields = {
        on: "on" in valObj,
        brightness: "brightness" in valObj,
        color: "color" in valObj,
        white: "white" in valObj,
      };
      const encoded = plugin.encode(nextState, fmt, changedFields);

      if (!encoded.packetsHex.length) {
        return finalize({
          ok: false,
          command_id: commandId,
          stage: "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: "Dieses BLE-Profil unterstützt keine Steuerbefehle.",
        });
      }

      // Find writable characteristic across services (refresh from plugin if empty)
      if (!dev.ble) {
        dev.ble = {
          plugin_id: plugin.id,
          services: structuredClone(plugin.default_services),
          notifications_enabled: true,
          data_format: fmt,
        };
      } else if (!dev.ble.services || dev.ble.services.length === 0) {
        dev.ble.services = structuredClone(plugin.default_services);
      }

      let targetSvc = dev.ble.services.find((s) =>
        s.characteristics?.some((c) =>
          c.properties?.some((p) => p.toLowerCase() === "write" || p.toLowerCase() === "writewithoutresponse"),
        ),
      );
      let targetChar = targetSvc?.characteristics.find((c) =>
        c.properties?.some((p) => p.toLowerCase() === "write" || p.toLowerCase() === "writewithoutresponse"),
      );

      if (!targetSvc || !targetChar) {
        const errDetails: TechnicalErrorDetails = {
          cause: "Keine beschreibbare GATT-Characteristic im Geräteprofil gefunden.",
          code: "NO_WRITABLE_GATT",
          timestamp: new Date().toISOString(),
          protocol: "ble",
          device_id: dev.id,
          address: dev.address,
        };
        return finalize({
          ok: false,
          command_id: commandId,
          stage: "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: errDetails.cause,
          error_details: errDetails,
        });
      }

      const maxAttempts = cfg.command_max_retries + 1;
      const preferWithoutResponse = targetChar.properties?.some((p) => p.toLowerCase() === "writewithoutresponse");
      const bleAddr = dev.address || dev.ble_address || "";
      let lastErr: { error?: string; code?: string } = {};
      let succeeded = false;
      let attempts = 0;

      const writeRes = await this.enqueueBleTask(dev.id, async () => {
        await this.prepareBleConnectionSlot(dev);
        let localSucceeded = false;
        let localAttempts = 0;
        let localErr: { error?: string; code?: string } = {};

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          localAttempts = attempt;
          // Always ensure/refresh BLE session before writing packets
          const conn = await ensureBleConnection(
            this.isTestInstance,
            bleAddr,
            this.store.bleConfig.adapter,
          );
          if (!conn.ok) {
            localErr = { error: conn.error, code: conn.code };
            if (attempt < maxAttempts) {
              await new Promise((r) => setTimeout(r, 120 * attempt));
              continue;
            }
            break;
          }

          let allPacketsOk = true;
          for (let pi = 0; pi < encoded.packetsHex.length; pi++) {
            const pktHex = encoded.packetsHex[pi];
            const w = await writeBleCharacteristic(
              this.isTestInstance,
              bleAddr,
              targetSvc!.uuid,
              targetChar!.uuid,
              pktHex,
              targetChar!.data_format,
              this.store.bleConfig.adapter,
              { skipConnect: true, preferWithoutResponse },
            );
            if (!w.ok) {
              allPacketsOk = false;
              localErr = { error: w.error, code: w.code };
              break;
            }
            targetChar!.value_hex = pktHex;
            if (!this.isTestInstance && pi < encoded.packetsHex.length - 1) {
              await new Promise((r) => setTimeout(r, 15));
            }
          }

          if (allPacketsOk) {
            localSucceeded = true;
            break;
          }
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 120 * attempt));
          }
        }
        return { succeeded: localSucceeded, attempts: localAttempts, lastErr: localErr };
      });

      succeeded = writeRes.succeeded;
      attempts = writeRes.attempts;
      lastErr = writeRes.lastErr;

      let notifySubscribed = this.heldBleConnections.get(dev.id)?.notifySubscribed ?? false;
      if (succeeded) {
        if (!this.isTestInstance && plugin.id === "govee_h617a" && !notifySubscribed && dev.ble.notifications_enabled !== false) {
          const ids = this.resolvePrimaryWriteCharacteristic(dev);
          if (ids.notifySvcUuid && ids.notifyCharUuid) {
            const subRes = await enableBleNotifications(
              false,
              bleAddr,
              ids.notifySvcUuid,
              ids.notifyCharUuid,
              this.store.bleConfig.adapter,
            ).catch(() => ({ ok: false, subscribed: false }));
            notifySubscribed = Boolean(subRes.subscribed);
          }
        }
        this.holdBleConnection(dev, targetSvc.uuid, targetChar.uuid, {
          sendGoveeKeepAlive: plugin.id === "govee_h617a",
          notifySubscribed,
        });
      }

      if (!succeeded) {
        const errDetails: TechnicalErrorDetails = {
          cause: lastErr.error || "BLE-Befehl fehlgeschlagen.",
          code: lastErr.code || "BLE_WRITE_FAILED",
          timestamp: new Date().toISOString(),
          protocol: "ble",
          timeout_ms: lastErr.code === "TIMEOUT" ? cfg.command_timeout_ms : undefined,
          device_id: dev.id,
          address: dev.address,
          attempts,
        };
        this.applyHealthMiss(dev, errDetails, lastErr.code === "DISCONNECTED");
        this.callbacks.publishBundle(bundle.id);
        return finalize({
          ok: false,
          command_id: commandId,
          stage: lastErr.code === "TIMEOUT" ? "no_response" : "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts,
          assumed: false,
          feedback_confirmed: false,
          message: errDetails.cause,
          error_details: errDetails,
        });
      }

      // Emit sent stage
      this.callbacks.emitCommandStatus({
        command_id: commandId,
        bundle_id: bundle.id,
        device_id: dev.id,
        stage: "sent",
        req_id: reqId,
        attempts,
      });

      const hexStr = encoded.packetsHex.join(" | ");
      bundle.state = nextState;
      bundle.last_hex = hexStr;
      dev.ble_last_hex = hexStr;
      dev.ble.last_packet_hex = hexStr;

      // Determine whether BLE device actually provided confirmed feedback (active notify subscription, test bridge, or read-back verification)
      const notifySvc = dev.ble.services.find((s) =>
        s.characteristics.some((c) => c.properties.includes("notify") || c.properties.includes("indicate")),
      );
      const notifyChar = notifySvc?.characteristics.find(
        (c) => c.properties.includes("notify") || c.properties.includes("indicate"),
      );
      const hasNotifyChar = Boolean(notifyChar);
      const notifyEnabled = dev.ble.notifications_enabled !== false;

      let feedbackConfirmed = false;
      if (this.isTestInstance && notifyEnabled && hasNotifyChar) {
        feedbackConfirmed = true;
      } else if (notifyEnabled && hasNotifyChar && notifySubscribed) {
        feedbackConfirmed = true;
      } else if (notifyEnabled && notifyChar?.properties.includes("read")) {
        const readBack = await readBleCharacteristic(
          this.isTestInstance,
          bleAddr,
          notifySvc!.uuid,
          notifyChar.uuid,
          this.store.bleConfig.adapter,
        );
        feedbackConfirmed = Boolean(readBack.ok);
      } else if (notifyEnabled && targetChar.properties.includes("read")) {
        const readBack = await readBleCharacteristic(
          this.isTestInstance,
          bleAddr,
          targetSvc.uuid,
          targetChar.uuid,
          this.store.bleConfig.adapter,
        );
        feedbackConfirmed = Boolean(readBack.ok);
      }

      bundle.assumed = !feedbackConfirmed;
      dev.no_status_feedback = !feedbackConfirmed;
      if (!feedbackConfirmed) {
        const reason = !notifyEnabled
          ? "BLE-Notifications sind deaktiviert."
          : hasNotifyChar
            ? "BLE-Notify-Subscription konnte nicht bestätigt werden (kein Status-Readback)."
            : "Das BLE-GATT-Profil besitzt keine Notify-/Status-Characteristic (Write-Without-Response).";
        dev.warning_fingerprint = `no_status_feedback:ble:${plugin.id}:${reason}`;
      } else {
        dev.warning_fingerprint = null;
      }

      this.applyHealthSuccess(dev);
      this.store.save();
      this.callbacks.publishBundle(bundle.id);

      const finalStage: CommandStage = feedbackConfirmed ? "executed" : "sent";
      this.logEvent({
        device_id: dev.id,
        command_id: commandId,
        level: feedbackConfirmed ? "ok" : "warn",
        protocol: "ble",
        message: feedbackConfirmed
          ? `BLE-Befehl ausgeführt (${attempts} Versuch${attempts === 1 ? "" : "e"}).`
          : "BLE-Befehl gesendet, aber Gerät liefert keine Statusrückmeldung.",
      });

      return finalize({
        ok: true,
        command_id: commandId,
        stage: finalStage,
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts,
        assumed: !feedbackConfirmed,
        feedback_confirmed: feedbackConfirmed,
        message: feedbackConfirmed
          ? "Befehl erfolgreich ausgeführt"
          : "Befehl gesendet (keine Statusrückmeldung)",
      });
    }

    // --- Microcontroller Execution Path ---
    const pins = toPins(bundle.type, bundle.pins, bundle.options, nextState);
    const sock = this.deviceSockets.get(dev.id);

    if (sock && sock.readyState === WebSocket.OPEN) {
      const maxAttempts = cfg.command_max_retries + 1;
      let attempts = 0;
      let ackResult: { ok: boolean; stage: CommandStage; error?: string; code?: string } | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        attempts = attempt;
        const activeSock = this.deviceSockets.get(dev.id);
        if (!activeSock || activeSock.readyState !== WebSocket.OPEN) {
          ackResult = {
            ok: false,
            stage: "failed",
            error: "WebSocket-Verbindung zum Mikrocontroller unterbrochen.",
            code: "WS_DISCONNECTED",
          };
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 200 * attempt));
            continue;
          }
          break;
        }

        const waitPromise = new Promise<{ ok: boolean; stage: CommandStage; error?: string; code?: string }>(
          (resolve) => {
            const timer = setTimeout(() => {
              this.pendingAcks.delete(commandId);
              resolve({
                ok: false,
                stage: "no_response",
                error: `Keine Rückmeldung vom Mikrocontroller innerhalb von ${cfg.command_timeout_ms} ms.`,
                code: "ACK_TIMEOUT",
              });
            }, cfg.command_timeout_ms);

            this.pendingAcks.set(commandId, {
              command_id: commandId,
              device_id: dev.id,
              bundle_id: bundle.id,
              received: false,
              onStage: (st) => {
                this.callbacks.emitCommandStatus({
                  command_id: commandId,
                  bundle_id: bundle.id,
                  device_id: dev.id,
                  stage: st,
                  req_id: reqId,
                  attempts,
                });
              },
              resolve,
              timer,
            });
          },
        );

        try {
          activeSock.send(
            JSON.stringify({
              t: "set",
              cmd_id: commandId,
              bundle: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
              fade_ms: bundle.options.fade_ms ?? 0,
            }),
          );
          this.callbacks.emitCommandStatus({
            command_id: commandId,
            bundle_id: bundle.id,
            device_id: dev.id,
            stage: "sent",
            req_id: reqId,
            attempts,
          });
        } catch (err) {
          const w = this.pendingAcks.get(commandId);
          if (w) {
            clearTimeout(w.timer);
            this.pendingAcks.delete(commandId);
          }
          ackResult = {
            ok: false,
            stage: "failed",
            error: err instanceof Error ? err.message : "Senden fehlgeschlagen.",
            code: "WS_SEND_ERROR",
          };
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 200 * attempt));
            continue;
          }
          break;
        }

        ackResult = await waitPromise;
        if (ackResult.ok) break;
        if (ackResult.code === "DEVICE_EXEC_ERROR") break;
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 200 * attempt));
        }
      }

      if (ackResult?.ok) {
        const current = this.store.pinStates.get(dev.id) || {};
        this.store.pinStates.set(dev.id, { ...current, ...pins });
        bundle.state = nextState;
        bundle.assumed = false;
        dev.no_status_feedback = false;
        dev.warning_fingerprint = null;
        this.applyHealthSuccess(dev);
        this.store.save();
        this.callbacks.publishBundle(bundle.id);

        return finalize({
          ok: true,
          command_id: commandId,
          stage: "executed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts,
          assumed: false,
          feedback_confirmed: true,
          message: "Befehl erfolgreich ausgeführt",
        });
      }

      const isNoResp = ackResult?.stage === "no_response";
      const errDetails: TechnicalErrorDetails = {
        cause: ackResult?.error || "Befehl nicht bestätigt.",
        code: ackResult?.code || (isNoResp ? "ACK_TIMEOUT" : "EXEC_FAILED"),
        timestamp: new Date().toISOString(),
        protocol: dev.connection_type,
        timeout_ms: isNoResp ? cfg.command_timeout_ms : undefined,
        device_id: dev.id,
        address: dev.address,
        attempts,
      };

      if (isNoResp) {
        // Command was transmitted to socket, but MCU gave no execution acknowledgement
        dev.no_status_feedback = true;
        dev.warning_fingerprint = `no_status_feedback:mcu_timeout:${commandId.slice(0, 10)}`;
        bundle.assumed = true;
        bundle.state = nextState;
        this.applyHealthMiss(dev, errDetails, false);
        this.store.save();
        this.callbacks.publishBundle(bundle.id);

        return finalize({
          ok: false,
          command_id: commandId,
          stage: "no_response",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts,
          assumed: true,
          feedback_confirmed: false,
          message: "Keine Rückmeldung erhalten",
          error_details: errDetails,
        });
      }

      this.applyHealthMiss(dev, errDetails, ackResult?.code === "WS_DISCONNECTED");
      this.callbacks.publishBundle(bundle.id);
      return finalize({
        ok: false,
        command_id: commandId,
        stage: "failed",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts,
        assumed: false,
        feedback_confirmed: false,
        message: errDetails.cause,
        error_details: errDetails,
      });
    }

    // --- Real Non-WebSocket Microcontroller Transports (MQTT / HTTP / USB / Serial) ---
    if (dev.connection_type === "mqtt") {
      const baseTopic = (
        dev.connection.mqtt_topic ||
        `${this.store.settings.get("mqtt_base_topic") || "smarthome"}/${dev.id}`
      ).replace(/\/+$/, "");
      const cmdTopic = baseTopic.endsWith("/set") || baseTopic.endsWith("/cmd") ? baseTopic : `${baseTopic}/set`;
      const pubRes = await this.mqtt.publish(
        cmdTopic,
        {
          cmd_id: commandId,
          bundle_id: bundle.id,
          type: bundle.type,
          state: nextState,
          pins: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
        },
        { qos: 1, timeoutMs: cfg.command_timeout_ms },
      );
      if (!pubRes.ok) {
        const errDetails: TechnicalErrorDetails = {
          cause: pubRes.error || "MQTT-Befehl konnte nicht an Broker gesendet werden.",
          code: pubRes.code || "MQTT_PUBLISH_FAILED",
          timestamp: new Date().toISOString(),
          protocol: "mqtt",
          device_id: dev.id,
          address: cmdTopic,
        };
        this.applyHealthMiss(dev, errDetails, true);
        this.callbacks.publishBundle(bundle.id);
        return finalize({
          ok: false,
          command_id: commandId,
          stage: "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: errDetails.cause,
          error_details: errDetails,
        });
      }
      const current = this.store.pinStates.get(dev.id) || {};
      this.store.pinStates.set(dev.id, { ...current, ...pins });
      bundle.state = nextState;
      bundle.assumed = true;
      dev.no_status_feedback = false;
      dev.warning_fingerprint = null;
      this.applyHealthSuccess(dev);
      this.store.save();
      this.callbacks.publishBundle(bundle.id);
      this.logEvent({
        device_id: dev.id,
        command_id: commandId,
        level: "ok",
        protocol: "mqtt",
        message: `MQTT-Publish an '${cmdTopic}' per PUBACK bestätigt.`,
      });
      return finalize({
        ok: true,
        command_id: commandId,
        stage: "sent",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts: 1,
        assumed: true,
        feedback_confirmed: false,
        message: `Befehl über MQTT (${cmdTopic}) gesendet`,
      });
    }

    if (dev.connection_type === "http" || ((dev.connection_type === "wifi" || dev.connection_type === "websocket") && dev.connection.http_endpoint)) {
      const httpRes = await sendHttpDeviceCommand(dev, bundle, pins, nextState as Record<string, unknown>, {
        timeoutMs: cfg.command_timeout_ms,
      });
      if (!httpRes.ok) {
        const errDetails: TechnicalErrorDetails = {
          cause: httpRes.error || "HTTP-Befehl fehlgeschlagen.",
          code: httpRes.code || "HTTP_ERROR",
          timestamp: new Date().toISOString(),
          protocol: "http",
          device_id: dev.id,
          address: dev.connection.http_endpoint || dev.address,
        };
        this.applyHealthMiss(dev, errDetails, true);
        this.callbacks.publishBundle(bundle.id);
        return finalize({
          ok: false,
          command_id: commandId,
          stage: httpRes.code === "HTTP_TIMEOUT" ? "no_response" : "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: errDetails.cause,
          error_details: errDetails,
        });
      }
      const current = this.store.pinStates.get(dev.id) || {};
      this.store.pinStates.set(dev.id, { ...current, ...pins });
      bundle.state = nextState;
      bundle.assumed = false;
      dev.no_status_feedback = false;
      dev.warning_fingerprint = null;
      this.applyHealthSuccess(dev);
      this.store.save();
      this.callbacks.publishBundle(bundle.id);
      return finalize({
        ok: true,
        command_id: commandId,
        stage: "executed",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts: 1,
        assumed: false,
        feedback_confirmed: true,
        message: `HTTP-Befehl ausgeführt (Status ${httpRes.status})`,
      });
    }

    if (dev.connection_type === "usb" || dev.connection_type === "serial") {
      const port = (dev.connection.serial_port || dev.address || "").trim();
      const bridgeMcu = this.isTestInstance
        ? Array.from(testBridge.mcuDevices.values()).find((m) => m.address === port)
        : undefined;
      const serialRes = await sendSerialDeviceCommand({
        dev,
        bundle,
        pins,
        nextState: nextState as Record<string, unknown>,
        commandId,
        isTestInstance: this.isTestInstance,
        testOnline: bridgeMcu ? bridgeMcu.online : undefined,
      });
      if (!serialRes.ok) {
        const errDetails: TechnicalErrorDetails = {
          cause: serialRes.error || "Serieller Befehl konnte nicht gesendet werden.",
          code: serialRes.code || "SERIAL_WRITE_FAILED",
          timestamp: new Date().toISOString(),
          protocol: dev.connection_type,
          device_id: dev.id,
          address: port,
        };
        this.applyHealthMiss(dev, errDetails, true);
        this.callbacks.publishBundle(bundle.id);
        return finalize({
          ok: false,
          command_id: commandId,
          stage: "failed",
          bundle_id: bundle.id,
          device_id: dev.id,
          attempts: 1,
          assumed: false,
          feedback_confirmed: false,
          message: errDetails.cause,
          error_details: errDetails,
        });
      }
      const current = this.store.pinStates.get(dev.id) || {};
      this.store.pinStates.set(dev.id, { ...current, ...pins });
      bundle.state = nextState;
      const confirmed = Boolean(serialRes.ackReceived);
      bundle.assumed = !confirmed;
      dev.no_status_feedback = !confirmed;
      dev.warning_fingerprint = confirmed ? null : `no_status_feedback:${dev.connection_type}:serial_unconfirmed`;
      this.applyHealthSuccess(dev);
      this.store.save();
      this.callbacks.publishBundle(bundle.id);
      return finalize({
        ok: true,
        command_id: commandId,
        stage: confirmed ? "executed" : "sent",
        bundle_id: bundle.id,
        device_id: dev.id,
        attempts: 1,
        assumed: !confirmed,
        feedback_confirmed: confirmed,
        message: confirmed
          ? `Serieller Befehl auf ${port} bestätigt (${serialRes.bytesWritten} B)`
          : `Serieller Befehl auf ${port} geschrieben (${serialRes.bytesWritten} B, keine ACK-Rückmeldung)`,
      });
    }

    // WebSocket / Wi-Fi device with no active WebSocket session and no HTTP endpoint configured
    const errDetails: TechnicalErrorDetails = {
      cause: "Gerät hat keine aktive WebSocket-Verbindung (/ws/device) und keinen HTTP-/MQTT-Endpunkt.",
      code: "NO_ACTIVE_SESSION",
      timestamp: new Date().toISOString(),
      protocol: dev.connection_type,
      device_id: dev.id,
      address: dev.address,
    };
    this.applyHealthMiss(dev, errDetails, true);
    this.callbacks.publishBundle(bundle.id);
    return finalize({
      ok: false,
      command_id: commandId,
      stage: "failed",
      bundle_id: bundle.id,
      device_id: dev.id,
      attempts: 1,
      assumed: false,
      feedback_confirmed: false,
      message: errDetails.cause,
      error_details: errDetails,
    });
  }
}
