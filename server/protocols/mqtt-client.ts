import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";

const MAX_MQTT_PACKET_BYTES = 1 * 1024 * 1024;
const MAX_MQTT_RX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_DISCOVERED_ENTRIES = 500;

export interface MqttConfig {
  enabled: boolean;
  brokerUrl: string;
  username?: string;
  password?: string;
  clientId?: string;
  tlsInsecure?: boolean;
  caPem?: string;
  discoveryPrefix?: string;
  baseTopic?: string;
}

export interface MqttDiscoveryEntry {
  node_id: string;
  object_id: string;
  component: string;
  name: string;
  unique_id: string;
  state_topic?: string;
  command_topic?: string;
  availability_topic?: string;
  device_class?: string;
  unit_of_measurement?: string;
  raw_config: Record<string, unknown>;
  discovered_at: string;
}

function encodeVarInt(n: number): Buffer {
  const bytes: number[] = [];
  let x = n;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 128;
    bytes.push(encodedByte);
  } while (x > 0);
  return Buffer.from(bytes);
}

function encodeMqttString(s: string): Buffer {
  const buf = Buffer.from(s, "utf8");
  const len = Buffer.alloc(2);
  len.writeUInt16BE(buf.length, 0);
  return Buffer.concat([len, buf]);
}

function buildPacket(fixedHeader: number, variableAndPayload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([fixedHeader]), encodeVarInt(variableAndPayload.length), variableAndPayload]);
}

export function matchMqttTopic(pattern: string, topic: string): boolean {
  if (pattern === topic) return true;
  const patParts = pattern.split("/");
  const topParts = topic.split("/");
  for (let i = 0; i < patParts.length; i++) {
    const p = patParts[i];
    if (p === "#") return true;
    if (i >= topParts.length) return false;
    if (p !== "+" && p !== topParts[i]) return false;
  }
  return patParts.length === topParts.length;
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export class MqttClient extends EventEmitter {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private rxBuf: Buffer = Buffer.alloc(0);
  private packetId = 1;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pendingPubacks = new Map<number, { resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  private subscriptions = new Set<string>();
  private closing = false;
  private fatalConfigError = false;
  private reconnectAttempts = 0;
  private lastPingRespAt = 0;
  private awaitingPingResp = false;

  public connected = false;
  public connecting = false;
  public lastError: string | null = null;
  public lastConnectedAt: string | null = null;
  public discovered = new Map<string, MqttDiscoveryEntry>();
  public config: MqttConfig = {
    enabled: false,
    brokerUrl: "",
    discoveryPrefix: "homeassistant",
    baseTopic: "smarthome",
  };

  private nextPid(): number {
    this.packetId = (this.packetId % 65535) + 1;
    return this.packetId;
  }

  public getStatus() {
    return {
      enabled: Boolean(this.config.enabled),
      broker_url: this.config.brokerUrl || "",
      connected: this.connected,
      connecting: this.connecting,
      last_error: this.lastError,
      last_connected_at: this.lastConnectedAt,
      reconnect_attempts: this.reconnectAttempts,
    };
  }

  private safeEmitError(err: Error) {
    this.lastError = err.message || "Unbekannter MQTT-Fehler.";
    this.connected = false;
    this.emit("connection_error", err);
    if (this.listenerCount("error") > 0) {
      this.emit("error", err);
    }
  }

  configure(cfg: MqttConfig) {
    this.config = {
      discoveryPrefix: "homeassistant",
      baseTopic: "smarthome",
      ...cfg,
    };
    this.fatalConfigError = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!cfg.enabled || !cfg.brokerUrl) {
      this.disconnect();
      return;
    }
    this.reconnectAttempts = 0;
    void this.connect();
  }

  disconnect() {
    this.closing = true;
    this.connecting = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.connected = false;
  }

  private cleanupSocket() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    for (const [pid, waiter] of this.pendingPubacks.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("MQTT-Verbindung getrennt."));
      this.pendingPubacks.delete(pid);
    }
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      try {
        if (this.connected && !sock.destroyed) {
          sock.write(Buffer.from([0xe0, 0x00])); // DISCONNECT
        }
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.rxBuf = Buffer.alloc(0);
  }

  connect(): Promise<boolean> {
    this.closing = false;
    this.fatalConfigError = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.connected = false;

    const rawUrl = String(this.config.brokerUrl || "").trim();
    if (!rawUrl) {
      this.fatalConfigError = true;
      this.connecting = false;
      this.lastError = "Keine MQTT-Broker-URL konfiguriert.";
      return Promise.resolve(false);
    }

    let url: URL;
    try {
      url = new URL(rawUrl.includes("://") ? rawUrl : `mqtt://${rawUrl}`);
    } catch {
      this.fatalConfigError = true;
      this.connecting = false;
      const err = new Error("Ungültige MQTT-Broker-URL.");
      this.safeEmitError(err);
      return Promise.resolve(false);
    }

    const supportedProtocols = new Set(["mqtt:", "mqtts:", "ssl:", "tls:", "tcp:"]);
    if (!supportedProtocols.has(url.protocol)) {
      this.fatalConfigError = true;
      this.connecting = false;
      const err = new Error(`Nicht unterstütztes MQTT-Protokoll: ${url.protocol}`);
      this.safeEmitError(err);
      return Promise.resolve(false);
    }

    const useTls = url.protocol === "mqtts:" || url.protocol === "ssl:" || url.protocol === "tls:";
    const host = url.hostname.trim().replace(/^\[|\]$/g, "");
    const port = url.port ? Number(url.port) : useTls ? 8883 : 1883;
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      this.fatalConfigError = true;
      this.connecting = false;
      const err = new Error(`Ungültiger MQTT-Broker-Host oder -Port (${host || "-"}:${url.port || port}).`);
      this.safeEmitError(err);
      return Promise.resolve(false);
    }

    const clientId = this.config.clientId || `smarthome-hub-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    const baseTopic = (this.config.baseTopic || "smarthome").replace(/\/+$/, "");

    this.connecting = true;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          this.connecting = false;
          resolve(ok);
        }
      };

      const onOpen = () => {
        if (this.socket !== sock) return;
        try {
          // Send CONNECT (MQTT 3.1.1)
          const protoName = encodeMqttString("MQTT");
          const protoLevel = Buffer.from([0x04]);
          let flags = 0x02; // Clean Session
          flags |= 0x04; // Will Flag
          flags |= 0x20; // Will Retain
          const username = this.config.username || (url.username ? safeDecodeUriComponent(url.username) : "");
          const password = this.config.password || (url.password ? safeDecodeUriComponent(url.password) : "");
          if (username) flags |= 0x80;
          if (password) flags |= 0x40;

          const keepAlive = Buffer.alloc(2);
          keepAlive.writeUInt16BE(30, 0);

          const parts: Buffer[] = [
            protoName,
            protoLevel,
            Buffer.from([flags]),
            keepAlive,
            encodeMqttString(clientId),
            encodeMqttString(`${baseTopic}/bridge/state`),
            encodeMqttString("offline"),
          ];
          if (username) parts.push(encodeMqttString(username));
          if (password) parts.push(encodeMqttString(password));

          this.socket?.write(buildPacket(0x10, Buffer.concat(parts)));
        } catch (err) {
          const e = err instanceof Error ? err : new Error("MQTT CONNECT konnte nicht gesendet werden.");
          this.safeEmitError(e);
          try {
            sock.destroy();
          } catch {
            // ignore
          }
          finish(false);
        }
      };

      let sock: net.Socket | tls.TLSSocket;
      try {
        sock = useTls
          ? tls.connect(
              {
                host,
                port,
                rejectUnauthorized: !this.config.tlsInsecure,
                ca: this.config.caPem ? [this.config.caPem] : undefined,
                servername: net.isIP(host) ? undefined : host,
              },
              onOpen,
            )
          : net.connect({ host, port }, onOpen);
      } catch (err) {
        this.fatalConfigError = true;
        const e = err instanceof Error ? err : new Error("MQTT-Socket konnte nicht initialisiert werden.");
        this.safeEmitError(e);
        finish(false);
        return;
      }

      this.socket = sock;
      sock.setTimeout(15_000);

      const timeoutTimer = setTimeout(() => {
        if (this.socket === sock && !this.connected) {
          this.safeEmitError(new Error(`MQTT-Verbindung zu ${host}:${port} Zeitüberschreitung.`));
          try {
            sock.destroy();
          } catch {
            // ignore
          }
          finish(false);
        }
      }, 6000);
      timeoutTimer.unref?.();

      sock.on("timeout", () => {
        if (this.socket !== sock) return;
        if (!this.connected) {
          this.safeEmitError(new Error(`MQTT-Socket-Zeitüberschreitung zu ${host}:${port}.`));
          try {
            sock.destroy();
          } catch {
            // ignore
          }
          finish(false);
        }
      });

      sock.on("data", (chunk: Buffer) => {
        if (this.socket !== sock) return;
        if (this.rxBuf.length + chunk.length > MAX_MQTT_RX_BUFFER_BYTES) {
          const err = new Error("MQTT-Empfangspuffer überschritten (Paket zu groß).");
          this.safeEmitError(err);
          this.rxBuf = Buffer.alloc(0);
          try {
            sock.destroy();
          } catch {
            // ignore
          }
          finish(false);
          return;
        }
        this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
        this.drainPackets((connOk, errMsg) => {
          clearTimeout(timeoutTimer);
          if (connOk) {
            this.connected = true;
            this.connecting = false;
            this.lastError = null;
            this.lastConnectedAt = new Date().toISOString();
            this.lastPingRespAt = Date.now();
            this.awaitingPingResp = false;
            this.reconnectAttempts = 0;
            this.startKeepAlive();
            // Publish online state + default subscriptions (deduplicated via Set)
            void this.publish(`${baseTopic}/bridge/state`, "online", { retain: true, qos: 0 });
            const discPrefix = (this.config.discoveryPrefix || "homeassistant").replace(/\/+$/, "");
            const defaultSubs = [
              `${discPrefix}/+/+/config`,
              `${discPrefix}/+/+/+/config`,
              `${baseTopic}/+/state`,
              `${baseTopic}/+/telemetry`,
              `${baseTopic}/+/availability`,
              "stat/+/+",
              "tele/+/+",
              "zigbee2mqtt/bridge/devices",
              "zigbee2mqtt/+",
            ];
            for (const sub of defaultSubs) {
              this.subscriptions.add(sub);
            }
            for (const sub of this.subscriptions) {
              this.sendSubscribe(sub);
            }
            this.emit("connected");
            finish(true);
          } else {
            const msg = errMsg || "MQTT CONNACK fehlgeschlagen.";
            this.safeEmitError(new Error(msg));
            try {
              sock.destroy();
            } catch {
              // ignore
            }
            finish(false);
          }
        });
      });

      sock.on("error", (err: Error) => {
        if (this.socket !== sock) return;
        clearTimeout(timeoutTimer);
        this.safeEmitError(err);
        finish(false);
      });

      sock.on("close", () => {
        clearTimeout(timeoutTimer);
        if (this.socket !== sock) {
          finish(false);
          return;
        }
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        if (this.keepAliveTimer) {
          clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (wasConnected) {
          this.emit("disconnected");
        }
        if (!this.closing && !this.fatalConfigError && this.config.enabled && this.config.brokerUrl && !this.reconnectTimer) {
          const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(this.reconnectAttempts, 6));
          this.reconnectAttempts += 1;
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.closing && !this.fatalConfigError && this.config.enabled && this.config.brokerUrl) {
              void this.connect();
            }
          }, delayMs);
          this.reconnectTimer.unref?.();
        }
        finish(false);
      });
    });
  }

  private startKeepAlive() {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.awaitingPingResp = false;
    this.lastPingRespAt = Date.now();
    this.keepAliveTimer = setInterval(() => {
      if (!this.socket || !this.connected || this.socket.destroyed) return;
      if (this.awaitingPingResp && Date.now() - this.lastPingRespAt > 45_000) {
        this.safeEmitError(new Error("MQTT-Keepalive-Zeitüberschreitung (kein PINGRESP)."));
        try {
          this.socket.destroy();
        } catch {
          // ignore
        }
        return;
      }
      try {
        this.awaitingPingResp = true;
        this.socket.write(Buffer.from([0xc0, 0x00])); // PINGREQ
      } catch {
        // ignore
      }
    }, 20_000);
    this.keepAliveTimer.unref?.();
  }

  private drainPackets(onConnack?: (ok: boolean, error?: string) => void) {
    while (this.rxBuf.length >= 2) {
      let multiplier = 1;
      let value = 0;
      let idx = 1;
      let encodedByte = 0;
      let incomplete = false;

      do {
        if (idx >= this.rxBuf.length) {
          incomplete = true;
          break;
        }
        encodedByte = this.rxBuf[idx++];
        value += (encodedByte & 127) * multiplier;
        multiplier *= 128;
        if (idx > 5) {
          this.failProtocol("Ungültige MQTT-Paketgröße (Remaining Length > 4 Bytes).", onConnack);
          return;
        }
      } while ((encodedByte & 128) !== 0);

      if (incomplete) return;
      if ((encodedByte & 128) !== 0) {
        this.failProtocol("Ungültige MQTT-Paketgröße (Remaining Length nicht terminiert).", onConnack);
        return;
      }
      if (value > MAX_MQTT_PACKET_BYTES) {
        this.failProtocol(`MQTT-Paket überschreitet Größenlimit (${value} > ${MAX_MQTT_PACKET_BYTES} Bytes).`, onConnack);
        return;
      }
      const totalLen = idx + value;
      if (this.rxBuf.length < totalLen) return;

      const fixed = this.rxBuf[0];
      const payload = this.rxBuf.subarray(idx, totalLen);
      this.rxBuf = this.rxBuf.subarray(totalLen);

      const pktType = (fixed >> 4) & 0x0f;
      if (pktType === 2 && payload.length >= 2) {
        // CONNACK
        const rc = payload[1];
        const rcMessages: Record<number, string> = {
          1: "Nicht unterstützte MQTT-Protokollversion.",
          2: "Client-ID vom Broker abgelehnt.",
          3: "MQTT-Broker nicht verfügbar.",
          4: "MQTT-Benutzername oder Passwort ungültig.",
          5: "MQTT-Verbindung nicht autorisiert.",
        };
        if (rc === 0) {
          onConnack?.(true);
        } else {
          if (rc === 1 || rc === 4 || rc === 5) {
            this.fatalConfigError = true;
          }
          onConnack?.(false, rcMessages[rc] || `MQTT-Broker Fehlercode ${rc}`);
        }
      } else if (pktType === 3 && payload.length >= 2) {
        // PUBLISH
        const qos = (fixed >> 1) & 0x03;
        const topicLen = payload.readUInt16BE(0);
        let pos = 2;
        if (pos + topicLen <= payload.length) {
          const topic = payload.subarray(pos, pos + topicLen).toString("utf8");
          pos += topicLen;
          let pid = 0;
          if (qos > 0 && pos + 2 <= payload.length) {
            pid = payload.readUInt16BE(pos);
            pos += 2;
          }
          const msgStr = payload.subarray(pos).toString("utf8");
          if (qos === 1 && pid > 0 && this.socket && !this.socket.destroyed) {
            const ack = Buffer.alloc(4);
            ack[0] = 0x40;
            ack[1] = 0x02;
            ack.writeUInt16BE(pid, 2);
            try {
              this.socket.write(ack);
            } catch {
              // ignore
            }
          }
          this.handleIncomingMessage(topic, msgStr);
        }
      } else if (pktType === 4 && payload.length >= 2) {
        // PUBACK
        const pid = payload.readUInt16BE(0);
        const waiter = this.pendingPubacks.get(pid);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pendingPubacks.delete(pid);
          waiter.resolve();
        }
      } else if (pktType === 13) {
        // PINGRESP
        this.awaitingPingResp = false;
        this.lastPingRespAt = Date.now();
      }
    }
  }

  private failProtocol(msg: string, onConnack?: (ok: boolean, error?: string) => void) {
    this.rxBuf = Buffer.alloc(0);
    const sock = this.socket;
    if (onConnack && !this.connected) {
      onConnack(false, msg);
    } else {
      this.safeEmitError(new Error(msg));
    }
    if (sock && !sock.destroyed) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
  }

  private handleIncomingMessage(topic: string, message: string) {
    const discPrefix = (this.config.discoveryPrefix || "homeassistant").replace(/\/+$/, "");
    if (topic.startsWith(`${discPrefix}/`) && topic.endsWith("/config")) {
      const parts = topic.slice(discPrefix.length + 1).split("/");
      if (parts.length >= 3) {
        const component = parts[0];
        const nodeId = parts.length === 4 ? parts[1] : "default";
        const objectId = parts.length === 4 ? parts[2] : parts[1];
        if (!message.trim()) {
          for (const [key, entry] of this.discovered.entries()) {
            if (entry.node_id === nodeId && entry.object_id === objectId && entry.component === component) {
              this.discovered.delete(key);
            }
          }
          this.discovered.delete(`${nodeId}:${objectId}`);
          return;
        }
        try {
          const cfg = JSON.parse(message) as Record<string, unknown>;
          const entry: MqttDiscoveryEntry = {
            node_id: nodeId,
            object_id: objectId,
            component,
            name: String(cfg.name || `${component}_${objectId}`),
            unique_id: String(cfg.unique_id || `${nodeId}_${objectId}`),
            state_topic: typeof cfg.state_topic === "string" ? cfg.state_topic : typeof cfg.stat_t === "string" ? cfg.stat_t : undefined,
            command_topic: typeof cfg.command_topic === "string" ? cfg.command_topic : typeof cfg.cmd_t === "string" ? cfg.cmd_t : undefined,
            availability_topic: typeof cfg.availability_topic === "string" ? cfg.availability_topic : typeof cfg.avty_t === "string" ? cfg.avty_t : undefined,
            device_class: typeof cfg.device_class === "string" ? cfg.device_class : undefined,
            unit_of_measurement: typeof cfg.unit_of_measurement === "string" ? cfg.unit_of_measurement : undefined,
            raw_config: cfg,
            discovered_at: new Date().toISOString(),
          };
          if (!this.discovered.has(entry.unique_id) && this.discovered.size >= MAX_DISCOVERED_ENTRIES) {
            const oldestKey = this.discovered.keys().next().value;
            if (oldestKey !== undefined) this.discovered.delete(oldestKey);
          }
          this.discovered.set(entry.unique_id, entry);
          this.emit("discovery", entry);
        } catch {
          // ignore malformed discovery json
        }
      }
    }
    this.emit("message", { topic, payload: message });
  }

  subscribe(topic: string) {
    this.subscriptions.add(topic);
    if (this.connected && this.socket) {
      this.sendSubscribe(topic);
    }
  }

  private sendSubscribe(topic: string) {
    if (!this.socket || !this.connected) return;
    const pid = this.nextPid();
    const hdr = Buffer.alloc(2);
    hdr.writeUInt16BE(pid, 0);
    const body = Buffer.concat([hdr, encodeMqttString(topic), Buffer.from([0x00])]);
    try {
      this.socket.write(buildPacket(0x82, body));
    } catch {
      // ignore
    }
  }

  async publish(
    topic: string,
    payload: string | Record<string, unknown>,
    opts: { qos?: 0 | 1; retain?: boolean; timeoutMs?: number } = {},
  ): Promise<{ ok: boolean; error?: string; code?: string }> {
    if (!this.socket || !this.connected) {
      return {
        ok: false,
        code: "MQTT_DISCONNECTED",
        error: this.lastError || "Keine aktive Verbindung zum MQTT-Broker.",
      };
    }
    const qos = opts.qos ?? 1;
    const retain = Boolean(opts.retain);
    const bodyStr = typeof payload === "string" ? payload : JSON.stringify(payload);
    const fixed = 0x30 | ((qos & 0x03) << 1) | (retain ? 0x01 : 0x00);

    const pid = qos > 0 ? this.nextPid() : 0;
    const chunks = [encodeMqttString(topic)];
    if (qos > 0) {
      const pidBuf = Buffer.alloc(2);
      pidBuf.writeUInt16BE(pid, 0);
      chunks.push(pidBuf);
    }
    chunks.push(Buffer.from(bodyStr, "utf8"));
    const packet = buildPacket(fixed, Buffer.concat(chunks));

    if (qos === 0) {
      try {
        this.socket.write(packet);
        return { ok: true };
      } catch (err) {
        return { ok: false, code: "MQTT_WRITE_FAILED", error: err instanceof Error ? err.message : "MQTT-Publish fehlgeschlagen." };
      }
    }

    return new Promise((resolve) => {
      const timeoutMs = opts.timeoutMs ?? 4000;
      const timer = setTimeout(() => {
        this.pendingPubacks.delete(pid);
        resolve({
          ok: false,
          code: "MQTT_PUBACK_TIMEOUT",
          error: `MQTT-Broker hat Publish für '${topic}' nicht innerhalb von ${timeoutMs} ms bestätigt.`,
        });
      }, timeoutMs);

      this.pendingPubacks.set(pid, {
        timer,
        resolve: () => resolve({ ok: true }),
        reject: (err) => resolve({ ok: false, code: "MQTT_DISCONNECTED", error: err.message }),
      });

      try {
        this.socket!.write(packet);
      } catch (err) {
        clearTimeout(timer);
        this.pendingPubacks.delete(pid);
        resolve({ ok: false, code: "MQTT_WRITE_FAILED", error: err instanceof Error ? err.message : "MQTT-Publish fehlgeschlagen." });
      }
    });
  }
}
