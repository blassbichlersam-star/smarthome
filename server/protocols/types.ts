export interface TransportConnectionInfo {
  host?: string;
  port?: number;
  http_endpoint?: string;
  serial_port?: string;
  baud_rate?: number;
}

export interface TransportDevice {
  address?: string;
  connection?: TransportConnectionInfo;
}

export interface TransportBundle {
  id: number;
  type?: string;
}
