import { scanRealSerialPorts } from "./adapters.js";
import { BundleType } from "./bundles.js";
import { resolveAndValidateOutboundUrl, safeOutboundFetch } from "./protocols/net-guard.js";
import { ConnectionType } from "./devices.js";

export type ThirdPartyEcosystem = "shelly" | "tasmota" | "sonoff" | "esphome" | "wled" | "zigbee2mqtt";

export interface ThirdPartyCatalogEntry {
  id: string;
  ecosystem: ThirdPartyEcosystem;
  name: string;
  manufacturer: string;
  model: string;
  connection_type: ConnectionType;
  bundle_type: BundleType;
  description: string;
  default_port?: number;
  notes?: string;
}

export const THIRD_PARTY_CATALOG: ThirdPartyCatalogEntry[] = [
  {
    id: "shelly_plug_1pm",
    ecosystem: "shelly",
    name: "Shelly Plug S / 1PM",
    manufacturer: "Shelly",
    model: "Shelly Plug / 1PM (Gen1 & Gen2)",
    connection_type: "http",
    bundle_type: "switch",
    default_port: 80,
    description: "WLAN-Schaltsteckdose/Relais mit Leistungsmessung über Shelly HTTP/RPC API.",
  },
  {
    id: "shelly_dimmer",
    ecosystem: "shelly",
    name: "Shelly Dimmer 2 / Pro Dimmer",
    manufacturer: "Shelly",
    model: "Shelly Dimmer",
    connection_type: "http",
    bundle_type: "dimmer",
    default_port: 80,
    description: "Dimmbarer Lichtaktor über Shelly HTTP /light/0 bzw. Gen2 /rpc/Light.Set.",
  },
  {
    id: "sonoff_basic_mini",
    ecosystem: "sonoff",
    name: "Sonoff Basic / Mini (Tasmota oder DIY)",
    manufacturer: "Sonoff",
    model: "Sonoff Basic / MINI R2/R4",
    connection_type: "mqtt",
    bundle_type: "switch",
    default_port: 1883,
    description: "Steuerung über MQTT cmnd/<topic>/POWER oder HTTP Tasmota/DIY-Mode.",
  },
  {
    id: "tasmota_plug_meter",
    ecosystem: "tasmota",
    name: "Tasmota Schaltsteckdose / Sensor",
    manufacturer: "Tasmota",
    model: "Tasmota HTTP/MQTT",
    connection_type: "http",
    bundle_type: "switch",
    default_port: 80,
    description: "Direkte Steuerung über /cm?cmnd=Power%20On oder MQTT tele/+/SENSOR.",
  },
  {
    id: "esphome_rest",
    ecosystem: "esphome",
    name: "ESPHome Gerät (REST API)",
    manufacturer: "ESPHome",
    model: "ESPHome HTTP Web Server",
    connection_type: "http",
    bundle_type: "switch",
    default_port: 80,
    description: "Anbindung an ESPHome web_server (/switch/..., /light/..., /sensor/...).",
  },
  {
    id: "wled_json",
    ecosystem: "wled",
    name: "WLED LED-Controller",
    manufacturer: "WLED",
    model: "WLED JSON API (/json/state)",
    connection_type: "http",
    bundle_type: "rgb",
    default_port: 80,
    description: "Vollständige Steuerung von Farbe, Helligkeit und Effekten über /json/state & /json/info.",
  },
  {
    id: "zigbee_aqara_sensor",
    ecosystem: "zigbee2mqtt",
    name: "Aqara Temperatur-/Feuchte- oder Türsensor",
    manufacturer: "Aqara",
    model: "WSDCGQ11LM / MCCGQ11LM (Zigbee2MQTT)",
    connection_type: "mqtt",
    bundle_type: "sensor",
    default_port: 1883,
    description: "Empfängt Messwerte vom Topic zigbee2mqtt/<friendly_name>.",
  },
  {
    id: "zigbee_ikea_light",
    ecosystem: "zigbee2mqtt",
    name: "IKEA TRÅDFRI Lampe / Steckdose",
    manufacturer: "IKEA",
    model: "TRÅDFRI (Zigbee2MQTT)",
    connection_type: "mqtt",
    bundle_type: "dimmer",
    default_port: 1883,
    description: "Steuerung über zigbee2mqtt/<friendly_name>/set.",
  },
];

export interface ProbeThirdPartyResult {
  ok: boolean;
  ecosystem: ThirdPartyEcosystem;
  name?: string;
  manufacturer?: string;
  model?: string;
  mac?: string;
  fw_version?: string;
  bundle_type?: BundleType;
  endpoint?: string;
  details?: Record<string, unknown>;
  error?: string;
}

export async function probeThirdPartyHttpDevice(
  ecosystem: ThirdPartyEcosystem,
  hostOrUrl: string,
  timeoutMs = 2500,
): Promise<ProbeThirdPartyResult> {
  const baseUrl = /^https?:\/\//i.test(hostOrUrl) ? hostOrUrl.replace(/\/+$/, "") : `http://${hostOrUrl.trim()}`;
  const check = await resolveAndValidateOutboundUrl(baseUrl, { allowLan: true, allowedProtocols: ["http:", "https:"] });
  if (!check.ok) {
    return { ok: false, ecosystem, error: check.error };
  }

  const pathsByEcosystem: Record<ThirdPartyEcosystem, string[]> = {
    shelly: ["/rpc/Shelly.GetDeviceInfo", "/shelly"],
    tasmota: ["/cm?cmnd=Status%200"],
    sonoff: ["/zeroconf/info", "/cm?cmnd=Status%200"],
    wled: ["/json/info"],
    esphome: ["/"],
    zigbee2mqtt: ["/"],
  };

  for (const suffix of pathsByEcosystem[ecosystem] || ["/"]) {
    try {
      const probeUrl = new URL(suffix, check.url.origin).toString();
      const resp = await safeOutboundFetch(
        probeUrl,
        { method: "GET", timeoutMs, maxRedirects: 2 },
        { allowLan: true, allowedProtocols: ["http:", "https:"] },
      );
      if (!resp.ok) continue;
      const text = await resp.text();
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }

      if (ecosystem === "shelly" && json) {
        return {
          ok: true,
          ecosystem,
          name: String(json.name || json.id || json.model || "Shelly Gerät"),
          manufacturer: "Shelly",
          model: String(json.model || json.type || "Shelly"),
          mac: json.mac ? String(json.mac) : undefined,
          fw_version: json.ver || json.fw ? String(json.ver || json.fw) : undefined,
          bundle_type: String(json.model || json.type || "").toLowerCase().includes("dimmer") ? "dimmer" : "switch",
          endpoint: `${baseUrl}${suffix.includes("/rpc/") ? "/rpc/Switch.Set" : "/relay/0"}`,
          details: json,
        };
      }

      if (ecosystem === "wled" && json) {
        return {
          ok: true,
          ecosystem,
          name: String(json.name || "WLED Controller"),
          manufacturer: "WLED",
          model: String(json.arch || "ESP32/ESP8266 WLED"),
          mac: json.mac ? String(json.mac) : undefined,
          fw_version: json.ver ? String(json.ver) : undefined,
          bundle_type: "rgb",
          endpoint: `${baseUrl}/json/state`,
          details: json,
        };
      }

      if ((ecosystem === "tasmota" || ecosystem === "sonoff") && json) {
        const status = (json.Status as Record<string, unknown> | undefined) || json;
        const net = (json.StatusNET as Record<string, unknown> | undefined) || {};
        return {
          ok: true,
          ecosystem,
          name: String(status.DeviceName || status.FriendlyName || "Tasmota Gerät"),
          manufacturer: ecosystem === "sonoff" ? "Sonoff" : "Tasmota",
          model: String(status.Module || "Tasmota"),
          mac: net.Mac ? String(net.Mac) : undefined,
          fw_version: (json.StatusFWR as Record<string, unknown> | undefined)?.Version
            ? String((json.StatusFWR as Record<string, unknown>).Version)
            : undefined,
          bundle_type: "switch",
          endpoint: `${baseUrl}/cm`,
          details: json,
        };
      }

      return {
        ok: true,
        ecosystem,
        name: `${ecosystem.toUpperCase()} (${new URL(baseUrl).hostname})`,
        manufacturer: ecosystem.toUpperCase(),
        model: ecosystem,
        bundle_type: "switch",
        endpoint: baseUrl,
      };
    } catch {
      // try next path
    }
  }

  return {
    ok: false,
    ecosystem,
    error: `Keine gültige ${ecosystem.toUpperCase()}-Antwort unter ${baseUrl} erhalten.`,
  };
}

export function scanZigbeeCoordinators() {
  const serial = scanRealSerialPorts();
  const dongles = serial.items.filter((item) => {
    const label = `${item.name} ${item.address}`.toLowerCase();
    return (
      label.includes("zigbee") ||
      label.includes("sonoff") ||
      label.includes("cp210") ||
      label.includes("ch34") ||
      label.includes("ttyacm") ||
      label.includes("ttyusb")
    );
  });
  return {
    available: serial.available,
    reason: serial.reason || null,
    coordinators: dongles.map((d) => ({
      port: d.address,
      label: d.name,
      likely_sonoff_dongle_e: `${d.name} ${d.chip}`.toLowerCase().includes("cp210") || `${d.name}`.toLowerCase().includes("efr32"),
    })),
  };
}
