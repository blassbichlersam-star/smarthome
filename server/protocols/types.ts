export interface TransportConnectionInfo {
  host?: string;
  port?: number;
  http_endpoint?: string;
  serial_port?: string;
  baud_rate?: number;
  mqtt_topic?: string;
}

export interface TransportDevice {
  id?: number;
  address?: string;
  connection_type?: string;
  connection?: TransportConnectionInfo;
}

export interface TransportBundle {
  id: number;
  type?: string;
}

export interface TransportCommandContext {
  device: TransportDevice;
  bundle: TransportBundle;
  pins: Record<number, number>;
  nextState: Record<string, unknown>;
  commandId: string;
  timeoutMs: number;
  isTestInstance: boolean;
  testOnline?: boolean;
  mqttBaseTopic?: string;
}

export interface TransportCommandResult {
  ok: boolean;
  protocol: string;
  stage: "sent" | "executed" | "no_response" | "failed";
  assumed: boolean;
  feedbackConfirmed: boolean;
  message: string;
  address?: string;
  code?: string;
  error?: string;
  logLevel?: "info" | "warn" | "error" | "ok";
  logMessage?: string;
  warningFingerprint?: string | null;
  noStatusFeedback?: boolean;
}

export interface DeviceTransportAdapter {
  readonly id: string;
  readonly protocols: readonly string[];
  readonly priority?: number;
  supports(device: TransportDevice): boolean;
  sendCommand(ctx: TransportCommandContext): Promise<TransportCommandResult>;
}
