import { sendHttpDeviceCommand } from "./http-transport.js";
import type { MqttClient } from "./mqtt-client.js";
import { TransportRegistry } from "./registry.js";
import { sendSerialDeviceCommand } from "./serial-transport.js";
import type { DeviceTransportAdapter, TransportCommandContext, TransportCommandResult, TransportDevice } from "./types.js";

export function createMqttTransportAdapter(mqtt: Pick<MqttClient, "publish">): DeviceTransportAdapter {
  return {
    id: "mqtt",
    protocols: ["mqtt"],
    priority: 100,
    supports: (device: TransportDevice) => device.connection_type === "mqtt",
    async sendCommand(ctx: TransportCommandContext): Promise<TransportCommandResult> {
      const { device, bundle, pins, nextState, commandId, timeoutMs, mqttBaseTopic } = ctx;
      const baseTopic = (
        device.connection?.mqtt_topic ||
        `${mqttBaseTopic || "smarthome"}/${device.id ?? 0}`
      ).replace(/\/+$/, "");
      const cmdTopic = baseTopic.endsWith("/set") || baseTopic.endsWith("/cmd") ? baseTopic : `${baseTopic}/set`;
      const pubRes = await mqtt.publish(
        cmdTopic,
        {
          cmd_id: commandId,
          bundle_id: bundle.id,
          type: bundle.type,
          state: nextState,
          pins: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
        },
        { qos: 1, timeoutMs },
      );
      if (!pubRes.ok) {
        return {
          ok: false,
          protocol: "mqtt",
          stage: "failed",
          assumed: false,
          feedbackConfirmed: false,
          address: cmdTopic,
          code: pubRes.code || "MQTT_PUBLISH_FAILED",
          error: pubRes.error || "MQTT-Befehl konnte nicht an Broker gesendet werden.",
          message: pubRes.error || "MQTT-Befehl konnte nicht an Broker gesendet werden.",
        };
      }
      return {
        ok: true,
        protocol: "mqtt",
        stage: "sent",
        assumed: true,
        feedbackConfirmed: false,
        noStatusFeedback: false,
        warningFingerprint: null,
        address: cmdTopic,
        message: `Befehl über MQTT (${cmdTopic}) gesendet`,
        logLevel: "ok",
        logMessage: `MQTT-Publish an '${cmdTopic}' per PUBACK bestätigt.`,
      };
    },
  };
}

export const httpTransportAdapter: DeviceTransportAdapter = {
  id: "http",
  protocols: ["http"],
  priority: 90,
  supports: (device: TransportDevice) =>
    device.connection_type === "http" ||
    ((device.connection_type === "wifi" || device.connection_type === "websocket") &&
      Boolean(device.connection?.http_endpoint)),
  async sendCommand(ctx: TransportCommandContext): Promise<TransportCommandResult> {
    const { device, bundle, pins, nextState, timeoutMs } = ctx;
    const httpRes = await sendHttpDeviceCommand(device, bundle, pins, nextState, { timeoutMs });
    if (!httpRes.ok) {
      return {
        ok: false,
        protocol: "http",
        stage: httpRes.code === "HTTP_TIMEOUT" ? "no_response" : "failed",
        assumed: false,
        feedbackConfirmed: false,
        address: device.connection?.http_endpoint || device.address,
        code: httpRes.code || "HTTP_ERROR",
        error: httpRes.error || "HTTP-Befehl fehlgeschlagen.",
        message: httpRes.error || "HTTP-Befehl fehlgeschlagen.",
      };
    }
    return {
      ok: true,
      protocol: "http",
      stage: "executed",
      assumed: false,
      feedbackConfirmed: true,
      noStatusFeedback: false,
      warningFingerprint: null,
      address: device.connection?.http_endpoint || device.address,
      message: `HTTP-Befehl ausgeführt (Status ${httpRes.status})`,
    };
  },
};

export const serialTransportAdapter: DeviceTransportAdapter = {
  id: "serial",
  protocols: ["usb", "serial"],
  priority: 80,
  supports: (device: TransportDevice) =>
    device.connection_type === "usb" || device.connection_type === "serial",
  async sendCommand(ctx: TransportCommandContext): Promise<TransportCommandResult> {
    const { device, bundle, pins, nextState, commandId, isTestInstance, testOnline } = ctx;
    const port = (device.connection?.serial_port || device.address || "").trim();
    const proto = device.connection_type || "serial";
    const serialRes = await sendSerialDeviceCommand({
      dev: device,
      bundle,
      pins,
      nextState,
      commandId,
      isTestInstance,
      testOnline,
    });
    if (!serialRes.ok) {
      return {
        ok: false,
        protocol: proto,
        stage: "failed",
        assumed: false,
        feedbackConfirmed: false,
        address: port,
        code: serialRes.code || "SERIAL_WRITE_FAILED",
        error: serialRes.error || "Serieller Befehl konnte nicht gesendet werden.",
        message: serialRes.error || "Serieller Befehl konnte nicht gesendet werden.",
      };
    }
    const confirmed = Boolean(serialRes.ackReceived);
    return {
      ok: true,
      protocol: proto,
      stage: confirmed ? "executed" : "sent",
      assumed: !confirmed,
      feedbackConfirmed: confirmed,
      noStatusFeedback: !confirmed,
      warningFingerprint: confirmed ? null : `no_status_feedback:${proto}:serial_unconfirmed`,
      address: port,
      message: confirmed
        ? `Serieller Befehl auf ${port} bestätigt (${serialRes.bytesWritten} B)`
        : `Serieller Befehl auf ${port} geschrieben (${serialRes.bytesWritten} B, keine ACK-Rückmeldung)`,
    };
  },
};

export function createDefaultTransportRegistry(mqtt: Pick<MqttClient, "publish">): TransportRegistry {
  const registry = new TransportRegistry();
  registry.register(createMqttTransportAdapter(mqtt));
  registry.register(httpTransportAdapter);
  registry.register(serialTransportAdapter);
  return registry;
}
