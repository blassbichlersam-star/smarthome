import { scanRealSerialPorts } from "./adapters.js";
import { BundleType } from "./bundles.js";
import { resolveAndValidateOutboundUrl, safeOutboundFetch } from "./protocols/net-guard.js";
import { ConnectionType } from "./devices.js";

export type ThirdPartyEcosystem = "shelly" | "tasmota" | "sonoff" | "esphome" | "wled" | "zigbee2mqtt" | (string & {});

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

export interface ThirdPartyIntegrationAdapter {
  readonly ecosystem: ThirdPartyEcosystem;
  readonly catalog: readonly ThirdPartyCatalogEntry[];
  readonly probePaths: readonly string[];
  parseResponse?(ctx: {
    baseUrl: string;
    suffix: string;
    text: string;
    json: Record<string, unknown> | null;
  }): ProbeThirdPartyResult | null;
}

const ADAPTER_REGISTRY = new Map<string, ThirdPartyIntegrationAdapter>();

export function registerIntegrationAdapter(adapter: ThirdPartyIntegrationAdapter): void {
  const id = String(adapter?.ecosystem || "").trim();
  if (!id) throw new Error("Integration-Ecosystem darf nicht leer sein.");
  ADAPTER_REGISTRY.set(id, adapter);
}

export function unregisterIntegrationAdapter(ecosystem: string): boolean {
  return ADAPTER_REGISTRY.delete(ecosystem);
}

export function listIntegrationAdapters(): ThirdPartyIntegrationAdapter[] {
  return Array.from(ADAPTER_REGISTRY.values());
}

export function listIntegrationCatalog(): ThirdPartyCatalogEntry[] {
  const items: ThirdPartyCatalogEntry[] = [];
  for (const adapter of ADAPTER_REGISTRY.values()) {
    items.push(...adapter.catalog);
  }
  return items;
}

const BUILTIN_ADAPTERS: ThirdPartyIntegrationAdapter[] = [
  {
    ecosystem: "shelly",
    probePaths: ["/rpc/Shelly.GetDeviceInfo", "/shelly"],
    catalog: [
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
    ],
    parseResponse({ baseUrl, suffix, json }) {
      if (!json) return null;
      return {
        ok: true,
        ecosystem: "shelly",
        name: String(json.name || json.id || json.model || "Shelly Gerät"),
        manufacturer: "Shelly",
        model: String(json.model || json.type || "Shelly"),
        mac: json.mac ? String(json.mac) : undefined,
        fw_version: json.ver || json.fw ? String(json.ver || json.fw) : undefined,
        bundle_type: String(json.model || json.type || "").toLowerCase().includes("dimmer") ? "dimmer" : "switch",
        endpoint: `${baseUrl}${suffix.includes("/rpc/") ? "/rpc/Switch.Set" : "/relay/0"}`,
        details: json,
      };
    },
  },
  {
    ecosystem: "sonoff",
    probePaths: ["/zeroconf/info", "/cm?cmnd=Status%200"],
    catalog: [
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
    ],
    parseResponse({ baseUrl, json }) {
      if (!json) return null;
      const status = (json.Status as Record<string, unknown> | undefined) || json;
      const net = (json.StatusNET as Record<string, unknown> | undefined) || {};
      return {
        ok: true,
        ecosystem: "sonoff",
        name: String(status.DeviceName || status.FriendlyName || "Tasmota Gerät"),
        manufacturer: "Sonoff",
        model: String(status.Module || "Tasmota"),
        mac: net.Mac ? String(net.Mac) : undefined,
        fw_version: (json.StatusFWR as Record<string, unknown> | undefined)?.Version
          ? String((json.StatusFWR as Record<string, unknown>).Version)
          : undefined,
        bundle_type: "switch",
        endpoint: `${baseUrl}/cm`,
        details: json,
      };
    },
  },
  {
    ecosystem: "tasmota",
    probePaths: ["/cm?cmnd=Status%200"],
    catalog: [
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
    ],
    parseResponse({ baseUrl, json }) {
      if (!json) return null;
      const status = (json.Status as Record<string, unknown> | undefined) || json;
      const net = (json.StatusNET as Record<string, unknown> | undefined) || {};
      return {
        ok: true,
        ecosystem: "tasmota",
        name: String(status.DeviceName || status.FriendlyName || "Tasmota Gerät"),
        manufacturer: "Tasmota",
        model: String(status.Module || "Tasmota"),
        mac: net.Mac ? String(net.Mac) : undefined,
        fw_version: (json.StatusFWR as Record<string, unknown> | undefined)?.Version
          ? String((json.StatusFWR as Record<string, unknown>).Version)
          : undefined,
        bundle_type: "switch",
        endpoint: `${baseUrl}/cm`,
        details: json,
      };
    },
  },
  {
    ecosystem: "esphome",
    probePaths: ["/"],
    catalog: [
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
    ],
  },
  {
    ecosystem: "wled",
    probePaths: ["/json/info"],
    catalog: [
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
    ],
    parseResponse({ baseUrl, json }) {
      if (!json) return null;
      return {
        ok: true,
        ecosystem: "wled",
        name: String(json.name || "WLED Controller"),
        manufacturer: "WLED",
        model: String(json.arch || "ESP32/ESP8266 WLED"),
        mac: json.mac ? String(json.mac) : undefined,
        fw_version: json.ver ? String(json.ver) : undefined,
        bundle_type: "rgb",
        endpoint: `${baseUrl}/json/state`,
        details: json,
      };
    },
  },
  {
    ecosystem: "zigbee2mqtt",
    probePaths: ["/"],
    catalog: [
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
    ],
  },
];

for (const adapter of BUILTIN_ADAPTERS) {
  registerIntegrationAdapter(adapter);
}

/**
 * Snapshot export kept for backwards compatibility; prefer `listIntegrationCatalog()`
 * when dynamically registered adapters should be included.
 */
export const THIRD_PARTY_CATALOG: ThirdPartyCatalogEntry[] = listIntegrationCatalog();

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

  const adapter = ADAPTER_REGISTRY.get(ecosystem);
  const paths = adapter?.probePaths?.length ? adapter.probePaths : ["/"];

  for (const suffix of paths) {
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

      if (adapter?.parseResponse) {
        const parsed = adapter.parseResponse({ baseUrl, suffix, text, json });
        if (parsed) return parsed;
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
