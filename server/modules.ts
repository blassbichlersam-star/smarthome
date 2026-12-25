export interface ModuleDefinition {
  id: string;
  category:
    | "dashboard"
    | "smarthome"
    | "devices"
    | "entertainment"
    | "advanced";
  label: string;
  description: string;
  defaultEnabled: boolean;
  requires?: string[];
  localOnly?: boolean;
  cloudOptional?: boolean;
  cloudNote?: string;
}

export const MODULE_CATEGORIES: Array<{ id: ModuleDefinition["category"]; label: string }> = [
  { id: "dashboard", label: "Dashboard und Oberfläche" },
  { id: "smarthome", label: "SmartHome-Funktionen" },
  { id: "devices", label: "Geräte und Technik" },
  { id: "entertainment", label: "Entertainment" },
  { id: "advanced", label: "Erweiterte Funktionen" },
];

export const MODULE_CATALOG: ModuleDefinition[] = [
  // Dashboard und Oberfläche
  {
    id: "custom_dashboard",
    category: "dashboard",
    label: "Erweitertes Dashboard",
    description: "Anpassbare SmartHome-Zentrale als eigene Unterseite mit frei konfigurierbaren Widgets und mehreren Layouts.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "weather_widgets",
    category: "dashboard",
    label: "Wetter-Widgets",
    description: "Zeigt Außentemperatur und Wetterlage auf dem Dashboard an, sofern eine Wetterquelle konfiguriert ist.",
    defaultEnabled: true,
    requires: ["custom_dashboard"],
    cloudOptional: true,
    cloudNote: "Optionaler externer Wetterabruf (Open-Meteo). Ohne Konfiguration vollständig offline.",
  },
  {
    id: "climate_widgets",
    category: "dashboard",
    label: "Temperatur- und Raumklima-Widgets",
    description: "Erkennt Thermostate und Klimasensoren automatisch mit Solltemperatur, Modus und Temperaturverlauf.",
    defaultEnabled: true,
    requires: ["custom_dashboard"],
    localOnly: true,
  },
  {
    id: "network_overview",
    category: "dashboard",
    label: "Netzwerkübersicht",
    description: "Lokale IP-Adressen, verbundene Clients und grafische Übersicht lokaler SmartHome-Geräte.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "system_info",
    category: "dashboard",
    label: "Systeminformationen",
    description: "Server-Status, Laufzeit, Arbeitsspeicher, Datenbankstatus und Systemgesundheit.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "advanced_stats",
    category: "dashboard",
    label: "Erweiterte Statistiken",
    description: "Zusätzliche Auswertungen zu Nutzung, Verfügbarkeit und Auslösehäufigkeiten.",
    defaultEnabled: false,
    localOnly: true,
  },
  {
    id: "notification_center",
    category: "dashboard",
    label: "Benachrichtigungszentrum",
    description: "Nachrichten-Unterseite für Warnungen, Kopplungsanfragen und Systemhinweise.",
    defaultEnabled: true,
    localOnly: true,
  },

  // SmartHome-Funktionen
  {
    id: "room_management",
    category: "smarthome",
    label: "Raumverwaltung",
    description: "Räume und Gruppen in der Navigation sowie Raumstatus-Übersichten anzeigen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "favorites",
    category: "smarthome",
    label: "Favoriten",
    description: "Markierte Geräte und Szenen als eigene Schnellzugriffsseite anzeigen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "schedules",
    category: "smarthome",
    label: "Zeitpläne",
    description: "Geplante Automationen, Sonnenstands-Auslöser und Kalenderübersicht.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "advanced_scenes",
    category: "smarthome",
    label: "Erweiterte Szenen",
    description: "Szenen-Seite mit verketteten Aktionen, Pausen und visueller Bearbeitung.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "visual_flow_editor",
    category: "smarthome",
    label: "Visueller Automationseditor",
    description: "Grafischer Drag-and-drop-Flow-Editor im Node-RED-Stil für Automationen und Szenen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "event_log",
    category: "smarthome",
    label: "Ereignisprotokoll",
    description: "Chronologischer Aktivitätsfeed für Pin-Wechsel, Geräteaktionen und Automationen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "device_groups",
    category: "smarthome",
    label: "Gerätegruppen",
    description: "Gruppensteuerung und gemeinsame Dashboard-Layouts pro Raum.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "presence_detection",
    category: "smarthome",
    label: "Anwesenheitserkennung",
    description: "Optionale Vorbereitung für anwesenheitsabhängige Automationen im lokalen Netz.",
    defaultEnabled: false,
    localOnly: true,
  },

  // Geräte und Technik
  {
    id: "mcu_management",
    category: "devices",
    label: "Microcontroller-Verwaltung",
    description: "Verwaltung von ESP32, ESP8266, RP2040 und Arduino inklusive Platinen-Editor.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "bundle_management",
    category: "devices",
    label: "Bundle-Verwaltung",
    description: "Erstellen, Speichern und erneutes Herunterladen von Bundles direkt beim jeweiligen Microcontroller.",
    defaultEnabled: true,
    requires: ["mcu_management"],
    localOnly: true,
  },
  {
    id: "mqtt_integration",
    category: "devices",
    label: "MQTT-Integration",
    description: "Lokale MQTT-Broker-Anbindung für Sensoren, Aktoren und Automations-Auslöser.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "ha_integration",
    category: "devices",
    label: "Home-Assistant-Integration",
    description: "Optionales MQTT Discovery für die Anbindung an eine lokale Home-Assistant-Instanz.",
    defaultEnabled: false,
    requires: ["mqtt_integration"],
    localOnly: true,
  },
  {
    id: "network_discovery",
    category: "devices",
    label: "Netzwerkgeräte-Erkennung",
    description: "Automatische Suche nach kompatiblen Geräten im lokalen Netzwerk (z. B. Shelly, WLED).",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "advanced_sensors",
    category: "devices",
    label: "Erweiterte Sensorübersicht",
    description: "Detailansichten für Sensoren, Grenzwerte, Fenster-/Türkontakte und Messverläufe.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "firmware_management",
    category: "devices",
    label: "Firmware-Verwaltung",
    description: "Firmware-Releases, OTA-Updates und WebSerial-Flashing für Microcontroller.",
    defaultEnabled: true,
    requires: ["mcu_management"],
    localOnly: true,
  },

  // Entertainment
  {
    id: "playstation_integration",
    category: "entertainment",
    label: "PlayStation-Integration",
    description: "Optionale Einbindung von PlayStation-Konsolen (Status / Wake / Mediensteuerung).",
    defaultEnabled: false,
    cloudOptional: true,
    cloudNote: "Optionales externes Konto/Protokoll. Standardmäßig deaktiviert.",
  },
  {
    id: "entertainment_devices",
    category: "entertainment",
    label: "Weitere Entertainment-Geräte",
    description: "Steuerung für Smart-TVs, Receiver und Streaming-Boxen.",
    defaultEnabled: false,
    localOnly: true,
  },
  {
    id: "media_overview",
    category: "entertainment",
    label: "Medienübersicht",
    description: "Zentrale Anzeige aktiver Medien- und Entertainment-Geräte auf dem Dashboard.",
    defaultEnabled: false,
    requires: ["custom_dashboard"],
    localOnly: true,
  },

  // Erweiterte Funktionen
  {
    id: "energy_management",
    category: "advanced",
    label: "Energieverwaltung",
    description: "Deaktiviertes optionales Modul für Stromverbrauch und Leistungsmessungen. Standardmäßig ausgeblendet.",
    defaultEnabled: false,
    localOnly: true,
  },
  {
    id: "advanced_charts",
    category: "advanced",
    label: "Erweiterte Diagramme",
    description: "Zeitreihen- und Verlaufsdiagramme für Sensoren und Raumklima.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "system_diagnostics",
    category: "advanced",
    label: "Systemdiagnose",
    description: "Befehlsverlauf, Fehlerprotokolle und Verbindungsdiagnosen in den Einstellungen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "backup_restore",
    category: "advanced",
    label: "Backup und Wiederherstellung",
    description: "Lokale Sicherung und Wiederherstellung aller Daten, Automationen und Einstellungen.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "local_notifications",
    category: "advanced",
    label: "Lokale Benachrichtigungen",
    description: "Web-Benachrichtigungen im Browser und lokale Ereignismeldungen ohne Pflicht-Cloud.",
    defaultEnabled: true,
    localOnly: true,
  },
  // Optionale Komfort- und Oberflächen-Module (Verbesserungsrunde 1)
  {
    id: "flow_advanced_tools",
    category: "smarthome",
    label: "Erweiterte Flow-Editor-Werkzeuge",
    description: "Gruppierungen, Sperren, Kommentare, Farb-Kategorien, Mehrfachauswahl, Vorlagen sowie Import/Export im visuellen Flow-Editor.",
    defaultEnabled: true,
    requires: ["visual_flow_editor"],
    localOnly: true,
  },
  {
    id: "flow_node_summaries",
    category: "smarthome",
    label: "Block-Konfigurationsübersicht",
    description: "Zeigt die aktuelle Konfiguration (z. B. Temperatur > 24 °C, Pin 4 rising, MQTT-Topic) direkt auf jedem Flow-Block an.",
    defaultEnabled: true,
    requires: ["visual_flow_editor"],
    localOnly: true,
  },
  {
    id: "flow_auto_layout",
    category: "smarthome",
    label: "Automatisches Flow-Layout",
    description: "Ermöglicht das automatische Ausrichten und Sortieren von Flow-Blöcken nach Signalfluss sowie Zoom-to-Fit.",
    defaultEnabled: true,
    requires: ["visual_flow_editor"],
    localOnly: true,
  },
  {
    id: "flow_custom_group_colors",
    category: "smarthome",
    label: "Freie Gruppenfarben im Flow-Editor",
    description: "Erlaubt neben den Farb-Presets eine freie Hex-Farbauswahl für Flow-Gruppen mit automatischem Kontrast.",
    defaultEnabled: true,
    requires: ["flow_advanced_tools"],
    localOnly: true,
  },
  {
    id: "dashboard_extended_widgets",
    category: "dashboard",
    label: "Erweiterte Dashboard-Widgets",
    description: "Zusätzliche Widgets für Sensorverläufe, Benachrichtigungen, Online/Offline-Wechsel, fehlgeschlagene Automationen und gefundene Geräte.",
    defaultEnabled: true,
    requires: ["custom_dashboard"],
    localOnly: true,
  },
  {
    id: "ui_compact_views",
    category: "dashboard",
    label: "Kompakte Ansichten",
    description: "Verringert Abstände und Kartenhöhen für mehr Information pro Bildschirm auf Desktop und Tablet.",
    defaultEnabled: false,
    localOnly: true,
  },
  {
    id: "ui_extra_animations",
    category: "dashboard",
    label: "Zusätzliche Animationen",
    description: "Sanfte Übergänge, Hervorhebung zuletzt ausgelöster Flow-Blöcke und dezente Status-Übergänge.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "ui_extra_status_badges",
    category: "dashboard",
    label: "Zusätzliche Statusanzeigen",
    description: "Zeigt erweiterte Qualitäts-, Reconnect-, Kontaktzeit- und Konfigurations-Badges in Listen und Karten an.",
    defaultEnabled: true,
    localOnly: true,
  },
  {
    id: "device_discovery_notifications",
    category: "devices",
    label: "Entdeckungs-Benachrichtigungen",
    description: "Informiert über neu erkannte, noch nicht bestätigte Geräte im Netzwerk oder per MQTT/BLE.",
    defaultEnabled: true,
    requires: ["network_discovery"],
    localOnly: true,
  },
  {
    id: "device_extended_history",
    category: "devices",
    label: "Erweiterter Geräteverlauf",
    description: "Zeigt ausführlichere Verbindungs-, Befehls- und Pin-Verläufe in den Gerätedetails an.",
    defaultEnabled: true,
    localOnly: true,
  },
];

const MODULE_MAP = new Map<string, ModuleDefinition>(MODULE_CATALOG.map((m) => [m.id, m]));

export function getModuleDefinition(id: string): ModuleDefinition | undefined {
  return MODULE_MAP.get(id);
}

export function buildDefaultModuleState(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const mod of MODULE_CATALOG) {
    out[mod.id] = mod.defaultEnabled;
  }
  return out;
}

export function resolveModuleState(stored: Record<string, boolean>): Record<string, boolean> {
  const out = buildDefaultModuleState();
  for (const [k, v] of Object.entries(stored)) {
    if (MODULE_MAP.has(k) && typeof v === "boolean") {
      out[k] = v;
    }
  }
  return out;
}

export function getModuleDependenciesInfo(state: Record<string, boolean>) {
  return MODULE_CATALOG.map((mod) => {
    const requiredBy = MODULE_CATALOG.filter((m) => m.requires?.includes(mod.id)).map((m) => m.id);
    const missingDeps = (mod.requires || []).filter((reqId) => !state[reqId]);
    const activeDependents = requiredBy.filter((depId) => state[depId]);
    return {
      ...mod,
      enabled: Boolean(state[mod.id]),
      required_by: requiredBy,
      missing_dependencies: missingDeps,
      active_dependents: activeDependents,
    };
  });
}

export function validateModuleUpdates(
  current: Record<string, boolean>,
  patch: Record<string, unknown>,
): { ok: true; next: Record<string, boolean>; autoEnabled: string[]; autoDisabled: string[] } | { ok: false; error: string } {
  const next: Record<string, boolean> = { ...current };
  const autoEnabled: string[] = [];
  const autoDisabled: string[] = [];

  for (const [k, v] of Object.entries(patch)) {
    if (!MODULE_MAP.has(k)) {
      return { ok: false, error: `Unbekanntes Modul: ${k}` };
    }
    if (typeof v !== "boolean") {
      return { ok: false, error: `Ungültiger Wert für Modul '${k}'.` };
    }
    next[k] = v;
  }

  // Ensure dependencies are satisfied when enabling modules
  let changed = true;
  let guard = 0;
  while (changed && guard < 20) {
    changed = false;
    guard += 1;
    for (const mod of MODULE_CATALOG) {
      if (next[mod.id] && mod.requires) {
        for (const reqId of mod.requires) {
          if (!next[reqId]) {
            // If the user explicitly turned off reqId in this patch (or it was already cascade-disabled), cascade disable mod
            if ((Object.prototype.hasOwnProperty.call(patch, reqId) && patch[reqId] === false) || autoDisabled.includes(reqId)) {
              next[mod.id] = false;
              if (!autoDisabled.includes(mod.id)) autoDisabled.push(mod.id);
              changed = true;
            } else {
              // Otherwise auto-enable required parent dependency
              next[reqId] = true;
              if (!autoEnabled.includes(reqId)) autoEnabled.push(reqId);
              changed = true;
            }
          }
        }
      }
    }
  }

  return { ok: true, next, autoEnabled, autoDisabled };
}
