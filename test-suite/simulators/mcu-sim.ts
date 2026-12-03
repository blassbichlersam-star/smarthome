import WebSocket from "ws";
import { loadBoards, BoardDef } from "../../server/boards.js";
import { ConnectionType } from "../../server/devices.js";
import { TestBridgeClient } from "../bridge-client.js";

export type McuFaultMode = "none" | "drop_ack" | "fail_exec" | "delay_ack";

export interface VirtualMcuDevice {
  id: string;
  name: string;
  board_id: string;
  chip: string;
  manufacturer: string;
  architecture: string;
  connection_type: ConnectionType;
  address: string;
  mac: string;
  supported_protocols: string[];
  online: boolean;
  smarthome_device_id?: number;
  device_token?: string;
  ws_connected: boolean;
  fault_mode?: McuFaultMode;
  processed_commands_count?: number;
  pin_states: Record<number, number>;
  configured_pins: Array<{ gpio: number; function: string; label?: string }>;
  last_packet_at?: string;
}

export class McuSimulatorManager {
  private boards: Record<string, BoardDef>;
  private devices = new Map<string, VirtualMcuDevice>();
  private sockets = new Map<string, WebSocket>();
  private processedCmdIds = new Map<string, Set<string>>();
  public logs: Array<{ at: string; kind: string; id: string; message: string }> = [];

  constructor() {
    this.boards = loadBoards();
  }

  private log(kind: string, id: string, message: string) {
    this.logs.unshift({ at: new Date().toISOString(), kind, id, message });
    if (this.logs.length > 250) this.logs.pop();
  }

  getBoardCatalog() {
    return Object.values(this.boards).map((b) => ({
      id: b.id,
      name: b.name,
      chip: b.chip,
      manufacturer: b.manufacturer || "Generisch",
      architecture: b.architecture || b.chip,
      supported_protocols: b.supported_protocols || ["usb", "serial"],
      verified: b.verified,
    }));
  }

  list(): VirtualMcuDevice[] {
    return Array.from(this.devices.values());
  }

  get(id: string): VirtualMcuDevice | undefined {
    return this.devices.get(id);
  }

  create(input: Partial<VirtualMcuDevice>): VirtualMcuDevice {
    const boardId = input.board_id && this.boards[input.board_id] ? input.board_id : "esp32-devkit-30";
    const board = this.boards[boardId];
    const allowedProtos = board.supported_protocols || ["usb", "serial"];
    let conn = (input.connection_type || (allowedProtos.includes("websocket") ? "websocket" : "usb")) as ConnectionType;
    if (!allowedProtos.includes(conn as never)) {
      throw new Error(`${board.name} unterstützt das Protokoll „${conn}“ nicht.`);
    }

    const randHex = () => Math.floor(Math.random() * 255).toString(16).padStart(2, "0").toUpperCase();
    const id = (input.id || `sim-${boardId}-${randHex()}${randHex()}`).trim();
    const mac = (input.mac || `02:42:${randHex()}:${randHex()}:${randHex()}:${randHex()}`).trim();
    const defaultAddr =
      conn === "usb" || conn === "serial"
        ? `/dev/ttySIM${this.devices.size}`
        : conn === "mqtt"
          ? `smarthome/${id}/cmd`
          : `192.168.178.${50 + this.devices.size}`;

    const dev: VirtualMcuDevice = {
      id,
      name: (input.name || `${board.name} (Test)`).trim(),
      board_id: board.id,
      chip: board.chip,
      manufacturer: board.manufacturer || "Generisch",
      architecture: board.architecture || board.chip,
      connection_type: conn,
      address: (input.address || defaultAddr).trim(),
      mac,
      supported_protocols: [...allowedProtos],
      online: input.online ?? true,
      smarthome_device_id: input.smarthome_device_id,
      device_token: input.device_token,
      ws_connected: false,
      fault_mode: input.fault_mode || "none",
      processed_commands_count: 0,
      pin_states: input.pin_states || {},
      configured_pins: input.configured_pins || [],
    };
    this.devices.set(dev.id, dev);
    this.processedCmdIds.set(dev.id, new Set<string>());
    this.log("mcu", dev.id, `Virtueller Microcontroller '${dev.name}' (${board.name}) erstellt.`);
    return dev;
  }

  setFaultMode(id: string, mode: McuFaultMode) {
    const dev = this.devices.get(id);
    if (!dev) throw new Error("Virtueller Microcontroller nicht gefunden.");
    dev.fault_mode = mode;
  }

  async syncToBridge(bridge: TestBridgeClient, id: string) {
    const dev = this.devices.get(id);
    if (!dev) throw new Error("Virtueller Microcontroller nicht gefunden.");
    await bridge.request("/api/test-bridge/mcu/register", {
      method: "POST",
      body: JSON.stringify({
        id: dev.id,
        name: dev.name,
        board_id: dev.board_id,
        chip: dev.chip,
        manufacturer: dev.manufacturer,
        architecture: dev.architecture,
        connection_type: dev.connection_type,
        address: dev.address,
        mac: dev.mac,
        supported_protocols: dev.supported_protocols,
        online: dev.online,
      }),
    });
  }

  async syncAll(bridge: TestBridgeClient) {
    for (const dev of this.devices.values()) {
      await this.syncToBridge(bridge, dev.id);
    }
  }

  async bindAndConnectSocket(bridge: TestBridgeClient, id: string, deviceId?: number, token?: string): Promise<VirtualMcuDevice> {
    const dev = this.devices.get(id);
    if (!dev) throw new Error("Virtueller Microcontroller nicht gefunden.");
    if (deviceId) dev.smarthome_device_id = deviceId;
    if (token) dev.device_token = token;
    if (!dev.smarthome_device_id || !dev.device_token) {
      throw new Error("Bitte zuerst in der SmartHome Test-Instanz hinzufügen und Device-Token (device_id.secret) hinterlegen.");
    }

    this.disconnectSocket(id);

    const wsUrl = bridge.wsDeviceUrl();
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${dev.device_token}` },
      });
      this.sockets.set(id, ws);
      let settled = false;

      ws.on("open", () => {
        ws.send(JSON.stringify({ t: "hello", proto: 1, chip: dev.chip, fw: "sim-2.0.0", mac: dev.mac }));
        dev.ws_connected = true;
        dev.online = true;
        dev.last_packet_at = new Date().toISOString();
        this.log("ws", id, `WebSocket verbunden mit ${wsUrl} (SmartHome ID #${dev.smarthome_device_id}).`);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.on("message", (raw) => {
        dev.last_packet_at = new Date().toISOString();
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.t === "ping") {
            ws.send(JSON.stringify({ t: "pong", ts: msg.ts }));
            return;
          }
          if (msg.t === "set") {
            const cmdId = msg.cmd_id ? String(msg.cmd_id) : "";
            const seenSet = this.processedCmdIds.get(id) || new Set<string>();
            this.processedCmdIds.set(id, seenSet);

            if (dev.fault_mode === "fail_exec") {
              if (cmdId) {
                ws.send(JSON.stringify({ t: "ack", cmd_id: cmdId, stage: "received" }));
                ws.send(
                  JSON.stringify({
                    t: "ack",
                    cmd_id: cmdId,
                    stage: "failed",
                    error: "Simulierter Hardware-Ausführungsfehler",
                    code: "SIM_HW_FAIL",
                  }),
                );
              }
              return;
            }

            const alreadyExecuted = Boolean(cmdId && seenSet.has(cmdId));
            if (!alreadyExecuted) {
              if (cmdId) seenSet.add(cmdId);
              dev.processed_commands_count = (dev.processed_commands_count || 0) + 1;
              if (Array.isArray(msg.bundle)) {
                for (const item of msg.bundle) {
                  if (Number.isInteger(item?.pin)) {
                    dev.pin_states[item.pin] = Number(item.v);
                    this.log("ws_rx", id, `Befehl empfangen: GPIO ${item.pin} -> ${item.v}`);
                  }
                }
              } else if (Number.isInteger(msg.pin)) {
                dev.pin_states[msg.pin] = Number(msg.v);
                this.log("ws_rx", id, `Befehl empfangen: GPIO ${msg.pin} -> ${msg.v}`);
              }
            } else {
              this.log("ws_rx", id, `Doppelter Befehl ${cmdId} erkannt und verworfen (Idempotenz).`);
            }

            if (cmdId && dev.fault_mode !== "drop_ack") {
              ws.send(JSON.stringify({ t: "ack", cmd_id: cmdId, stage: "received" }));
              if (dev.fault_mode === "delay_ack") {
                setTimeout(() => {
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ t: "ack", cmd_id: cmdId, stage: "executed" }));
                  }
                }, 250);
              } else {
                ws.send(JSON.stringify({ t: "ack", cmd_id: cmdId, stage: "executed" }));
              }
            }
          } else if (msg.t === "config" && Array.isArray(msg.pins)) {
            dev.configured_pins = msg.pins;
            this.log("ws_rx", id, `Pin-Konfiguration empfangen (${msg.pins.length} Pins).`);
          }
        } catch {
          // ignore
        }
      });

      ws.on("close", (code) => {
        dev.ws_connected = false;
        if (this.sockets.get(id) === ws) this.sockets.delete(id);
        this.log("ws", id, `WebSocket geschlossen (Code ${code}).`);
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket-Verbindung abgelehnt (Code ${code}). Token/MAC prüfen.`));
        }
      });

      ws.on("error", (err) => {
        dev.ws_connected = false;
        this.log("error", id, `WebSocket Fehler: ${err.message}`);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });

    return dev;
  }

  disconnectSocket(id: string) {
    const ws = this.sockets.get(id);
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        // ignore
      }
      this.sockets.delete(id);
    }
    const dev = this.devices.get(id);
    if (dev) dev.ws_connected = false;
  }

  sendPinEvent(id: string, pin: number, value: number | boolean) {
    const dev = this.devices.get(id);
    if (!dev) throw new Error("Virtueller Microcontroller nicht gefunden.");
    const ws = this.sockets.get(id);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new Error("Microcontroller-WebSocket ist nicht verbunden.");
    }
    ws.send(JSON.stringify({ t: "event", pin, v: value }));
    dev.pin_states[pin] = typeof value === "boolean" ? (value ? 1 : 0) : Number(value);
    dev.last_packet_at = new Date().toISOString();
    this.log("event", id, `Sensor-/Taster-Ereignis gesendet: GPIO ${pin} = ${value}`);
  }

  async injectFault(bridge: TestBridgeClient, id: string, online: boolean, errorMessage?: string) {
    const dev = this.devices.get(id);
    if (!dev) throw new Error("Virtueller Microcontroller nicht gefunden.");
    dev.online = online;
    if (!online) this.disconnectSocket(id);
    await this.syncToBridge(bridge, id);
    if (dev.smarthome_device_id) {
      await bridge.request(`/api/test-bridge/mcu/${dev.smarthome_device_id}/fault`, {
        method: "POST",
        body: JSON.stringify({ online, error_message: errorMessage || undefined }),
      });
    }
    this.log("fault", id, online ? "Gerät wieder Online gesetzt." : `Fehler/Offline simuliert (${errorMessage || "Offline"}).`);
  }

  async remove(bridge: TestBridgeClient | null, id: string) {
    this.disconnectSocket(id);
    this.devices.delete(id);
    if (bridge && bridge.verified) {
      await bridge.request(`/api/test-bridge/mcu/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    }
    this.log("mcu", id, "Virtueller Microcontroller entfernt.");
  }

  exportState(): VirtualMcuDevice[] {
    return this.list().map((d) => ({ ...structuredClone(d), ws_connected: false }));
  }

  async importState(bridge: TestBridgeClient | null, items: VirtualMcuDevice[]) {
    for (const id of Array.from(this.sockets.keys())) this.disconnectSocket(id);
    this.devices.clear();
    for (const item of items) {
      const created = this.create(item);
      if (bridge && bridge.verified) {
        await this.syncToBridge(bridge, created.id);
      }
    }
  }
}
