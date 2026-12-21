export type FlowNodeCategory = "input" | "logic" | "time" | "output";

export type FlowNodeType =
  // Eingänge
  | "in_sensor"
  | "in_sensor_change"
  | "in_device_state"
  | "in_device_online"
  | "in_device_offline"
  | "in_device_reconnected"
  | "in_device_discovered"
  | "in_pin"
  | "in_battery_low"
  | "in_wifi_rssi"
  | "in_contact"
  | "in_motion"
  | "in_mqtt"
  | "in_manual"
  | "in_network"
  | "in_schedule"
  // Logik
  | "logic_and"
  | "logic_or"
  | "logic_not"
  | "logic_nand"
  | "logic_nor"
  | "logic_xor"
  | "logic_xnor"
  | "logic_if_else"
  | "logic_multi_condition"
  | "logic_condition"
  | "logic_compare"
  | "logic_between"
  | "logic_store_var"
  | "logic_read_var"
  | "logic_random"
  | "logic_counter"
  | "logic_switch"
  | "logic_debounce"
  | "logic_r_trig"
  | "logic_f_trig"
  | "logic_sr"
  | "logic_rs"
  | "logic_ctu"
  | "logic_ctd"
  | "logic_ctud"
  // Zeit
  | "time_ton"
  | "time_tof"
  | "time_tp"
  | "time_timer"
  | "time_delay"
  | "time_interval"
  | "time_clock"
  | "time_weekdays"
  | "time_stopwatch"
  | "time_countdown"
  | "time_repeat"
  | "time_wait_event"
  | "time_timeout"
  // Ausgänge
  | "out_device_on"
  | "out_device_off"
  | "out_brightness"
  | "out_color"
  | "out_pin_set"
  | "out_pin_reset"
  | "out_scene"
  | "out_automation"
  | "out_mqtt"
  | "out_notify"
  | "out_push_notify"
  | "out_store_var"
  | "out_multi_action"
  | "out_set_value";

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  label: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
  // Optional editor metadata preserved across validation/persistence
  comment?: string;
  locked?: boolean;
  collapsed?: boolean;
  color?: string;
  groupId?: string;
  groupLabel?: string;
  groupColor?: string;
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
  negated?: boolean;
}

export interface FlowNodeDef {
  type: FlowNodeType;
  category: FlowNodeCategory;
  label: string;
  description: string;
  inputs: number;
  outputs: number;
  inputPorts?: string[];
  outputPorts?: string[];
  defaultConfig: Record<string, unknown>;
}

export interface FlowLookup {
  devices?: Array<{ id: number; name: string }>;
  bundles?: Array<{ id: number; name: string }>;
  scenes?: Array<{ id: number; name: string }>;
  automations?: Array<{ id: number; name: string }>;
}

export interface FlowTemplate {
  id: string;
  name: string;
  kind: "automation" | "scene";
  description: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export const FLOW_NODE_CATALOG: FlowNodeDef[] = [
  // Eingänge
  { type: "in_manual", category: "input", label: "Manueller Auslöser", description: "Startet den Flow per Klick oder Aufruf.", inputs: 0, outputs: 1, defaultConfig: {} },
  { type: "in_pin", category: "input", label: "Microcontroller-Pin", description: "Reagiert auf digitalen oder analogen Pin eines Microcontrollers.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, pin: null, mode: "rising", op: "gt", value: 512 } },
  { type: "in_sensor", category: "input", label: "Sensorwert", description: "Liest einen Messwert (Temperatur, Luftfeuchte, etc.) und prüft einen Schwellwert.", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, metric: "temperature", op: "gt", value: 24 } },
  { type: "in_sensor_change", category: "input", label: "Sensorwert geändert", description: "Löst aus, sobald sich ein Messwert gegenüber dem vorherigen Wert ändert.", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, metric: "temperature", min_delta: 0.1 } },
  { type: "in_device_state", category: "input", label: "Gerätestatus", description: "Prüft ob ein Gerät online oder eingeschaltet ist.", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, field: "on", op: "eq", value: true } },
  { type: "in_device_online", category: "input", label: "Gerät online", description: "Löst beim Wechsel von offline zu online aus (inkl. Wiederverbindung, sofern nicht deaktiviert). Keine Wiederholung bei Heartbeats.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, include_reconnect: true } },
  { type: "in_device_offline", category: "input", label: "Gerät offline", description: "Löst ausschließlich beim tatsächlichen Wechsel von online zu offline aus (entprellt gegen Flackern).", inputs: 0, outputs: 1, defaultConfig: { device_id: null } },
  { type: "in_device_reconnected", category: "input", label: "Gerät wiederverbunden", description: "Löst zusätzlich aus, wenn ein zuvor verbundenes Gerät nach einem Verbindungsverlust wieder online kommt.", inputs: 0, outputs: 1, defaultConfig: { device_id: null } },
  { type: "in_device_discovered", category: "input", label: "Neues Gerät erkannt", description: "Eigener Auslöser für neu erkannte MQTT-/BLE-Geräte. Richtet Geräte niemals automatisch ein.", inputs: 0, outputs: 1, defaultConfig: { protocol: "any" } },
  { type: "in_battery_low", category: "input", label: "Batteriestand niedrig", description: "Prüft den Batteriestand eines Sensors/Geräts unter einem Schwellwert (%).", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, device_id: null, threshold: 20 } },
  { type: "in_wifi_rssi", category: "input", label: "WLAN-Signal geändert", description: "Prüft die WLAN-Signalstärke (RSSI in dBm) gegen einen Grenzwert.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, op: "lt", value: -75 } },
  { type: "in_contact", category: "input", label: "Tür-/Fensterkontakt", description: "Reagiert auf Öffnen oder Schließen eines Kontaktsensors.", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, expect: "open" } },
  { type: "in_motion", category: "input", label: "Bewegung erkannt", description: "Reagiert auf Bewegungsmelder (erkannt / frei).", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, expect: true } },
  { type: "in_mqtt", category: "input", label: "MQTT-Nachricht", description: "Löst bei eingehendem MQTT-Topic aus (unterstützt + und # Wildcards).", inputs: 0, outputs: 1, defaultConfig: { topic: "home/+/state", match: "" } },
  { type: "in_network", category: "input", label: "Netzwerkstatus", description: "Prüft Erreichbarkeit eines Geräts im lokalen Netz.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, expect_online: true } },
  { type: "in_schedule", category: "input", label: "Zeitplan / Sonne", description: "Startet zu einer Uhrzeit oder bei Sonnenauf-/untergang.", inputs: 0, outputs: 1, defaultConfig: { mode: "clock", time_hhmm: "07:00", solar_event: "sunset", offset_min: 0, weekdays: [0, 1, 2, 3, 4, 5, 6] } },

  // Logik
  { type: "logic_and", category: "logic", label: "AND (UND)", description: "Nur wahr, wenn alle verbundenen Eingänge wahr sind.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_or", category: "logic", label: "OR (ODER)", description: "Wahr, sobald mindestens ein Eingang wahr ist.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_not", category: "logic", label: "NOT (NICHT)", description: "Invertiert das Eingangssignal.", inputs: 1, outputs: 1, defaultConfig: {} },
  { type: "logic_nand", category: "logic", label: "NAND (NICHT-UND)", description: "Wahr, außer alle verbundenen Eingänge sind gleichzeitig wahr.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_nor", category: "logic", label: "NOR (NICHT-ODER)", description: "Wahr, nur wenn kein verbundener Eingang wahr ist.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_xor", category: "logic", label: "XOR (Entweder/Oder)", description: "Wahr, wenn genau ein Eingang wahr ist.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_xnor", category: "logic", label: "XNOR (Gleichheit)", description: "Wahr, wenn alle Eingänge gleich sind (gerade Anzahl wahr).", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_r_trig", category: "logic", label: "R_TRIG (Steigende Flanke)", description: "Beckhoff/IEC 61131-3: Q ist genau einmal WAHR beim Wechsel von CLK von 0 auf 1.", inputs: 1, outputs: 1, inputPorts: ["clk"], outputPorts: ["q"], defaultConfig: { init_high: false } },
  { type: "logic_f_trig", category: "logic", label: "F_TRIG (Fallende Flanke)", description: "Beckhoff/IEC 61131-3: Q ist genau einmal WAHR beim Wechsel von CLK von 1 auf 0.", inputs: 1, outputs: 1, inputPorts: ["clk"], outputPorts: ["q"], defaultConfig: { init_high: false } },
  { type: "logic_sr", category: "logic", label: "SR (Set-dominant)", description: "Beckhoff/IEC 61131-3 Bistabil: Q1 = SET1 ODER (NICHT RESET UND Q1). Setzen hat Vorrang.", inputs: 2, outputs: 1, inputPorts: ["set1", "reset"], outputPorts: ["q1"], defaultConfig: { init_q: false } },
  { type: "logic_rs", category: "logic", label: "RS (Reset-dominant)", description: "Beckhoff/IEC 61131-3 Bistabil: Q1 = NICHT RESET1 UND (SET ODER Q1). Zurücksetzen hat Vorrang.", inputs: 2, outputs: 1, inputPorts: ["set", "reset1"], outputPorts: ["q1"], defaultConfig: { init_q: false } },
  { type: "logic_ctu", category: "logic", label: "CTU (Vorwärtszähler)", description: "Beckhoff/IEC 61131-3: Zählt bei steigender Flanke an CU hoch. RESET setzt CV auf 0. Q = (CV ≥ PV).", inputs: 2, outputs: 1, inputPorts: ["cu", "reset"], outputPorts: ["q"], defaultConfig: { pv: 5 } },
  { type: "logic_ctd", category: "logic", label: "CTD (Rückwärtszähler)", description: "Beckhoff/IEC 61131-3: Zählt bei steigender Flanke an CD runter. LOAD lädt PV. Q = (CV ≤ 0).", inputs: 2, outputs: 1, inputPorts: ["cd", "load"], outputPorts: ["q"], defaultConfig: { pv: 5 } },
  { type: "logic_ctud", category: "logic", label: "CTUD (Vor-/Rückwärtszähler)", description: "Beckhoff/IEC 61131-3: Zählt bei CU hoch, bei CD runter. QU = (CV ≥ PV), QD = (CV ≤ 0).", inputs: 4, outputs: 2, inputPorts: ["cu", "cd", "reset", "load"], outputPorts: ["qu", "qd"], defaultConfig: { pv: 5 } },
  { type: "logic_if_else", category: "logic", label: "Wenn / Dann / Sonst", description: "Verzweigt anhand einer Bedingung auf die Ausgänge „Ja“ (true) oder „Nein“ (false).", inputs: 1, outputs: 2, outputPorts: ["true", "false"], defaultConfig: { op: "eq", value: true } },
  { type: "logic_multi_condition", category: "logic", label: "Mehrfachbedingung", description: "Prüft mehrere Regeln (alle/mindestens eine) auf einmal.", inputs: 1, outputs: 1, defaultConfig: { match: "all", rules: [{ bundle_id: null, field: "on", op: "eq", value: true }] } },
  { type: "logic_condition", category: "logic", label: "Bedingung", description: "Prüft einen Bündel-Zustand oder Wert als Gate.", inputs: 1, outputs: 1, defaultConfig: { bundle_id: null, field: "on", op: "eq", value: true } },
  { type: "logic_compare", category: "logic", label: "Vergleich", description: "Vergleicht den anliegenden Wert mit einem Schwellwert.", inputs: 1, outputs: 1, defaultConfig: { op: "gt", value: 0 } },
  { type: "logic_between", category: "logic", label: "Bereich (Zwischen)", description: "Wahr, wenn ein Zahlenwert zwischen Minimum und Maximum liegt.", inputs: 1, outputs: 1, defaultConfig: { min: 18, max: 24, inclusive: true } },
  { type: "logic_store_var", category: "logic", label: "Variable speichern", description: "Speichert den aktuellen Wert (oder einen Festwert) unter einem Variablennamen.", inputs: 1, outputs: 1, defaultConfig: { name: "status", use_input: true, value: "" } },
  { type: "logic_read_var", category: "logic", label: "Variable lesen", description: "Liest eine zuvor gespeicherte Flow-Variable aus.", inputs: 1, outputs: 1, defaultConfig: { name: "status", default_value: "" } },
  { type: "logic_random", category: "logic", label: "Zufallswert", description: "Erzeugt eine Zufallszahl zwischen Minimum und Maximum.", inputs: 1, outputs: 1, defaultConfig: { min: 0, max: 100, integer: true } },
  { type: "logic_counter", category: "logic", label: "Zähler", description: "Zählt Auslösungen hoch, runter oder setzt bei einem Zielwert zurück.", inputs: 1, outputs: 1, defaultConfig: { key: "counter_1", action: "inc", step: 1, max: 0, reset_on_max: false } },
  { type: "logic_switch", category: "logic", label: "Switch (Mehrfachauswahl)", description: "Leitet den Fluss je nach Wert auf passenden Ausgang (case_0, case_1, default).", inputs: 1, outputs: 3, outputPorts: ["case_0", "case_1", "default"], defaultConfig: { cases: ["on", "off"] } },
  { type: "logic_debounce", category: "logic", label: "Entprellen / Bündeln", description: "Unterdrückt mehrfache schnelle Ereignisse innerhalb eines Zeitfensters (ms).", inputs: 1, outputs: 1, defaultConfig: { window_ms: 1000 } },

  // Zeit
  { type: "time_ton", category: "time", label: "TON (Einschaltverzögerung)", description: "Beckhoff/IEC 61131-3: Schaltet Q erst auf 1, wenn IN mindestens PT lang ununterbrochen 1 ist.", inputs: 1, outputs: 1, inputPorts: ["in"], outputPorts: ["q"], defaultConfig: { pt_ms: 5000 } },
  { type: "time_tof", category: "time", label: "TOF (Ausschaltverzögerung)", description: "Beckhoff/IEC 61131-3: Hält Q nach dem Abfallen von IN noch für die Zeit PT auf 1.", inputs: 1, outputs: 1, inputPorts: ["in"], outputPorts: ["q"], defaultConfig: { pt_ms: 5000 } },
  { type: "time_tp", category: "time", label: "TP (Impuls)", description: "Beckhoff/IEC 61131-3: Erzeugt bei steigender Flanke an IN einen Impuls Q fester Dauer PT.", inputs: 1, outputs: 1, inputPorts: ["in"], outputPorts: ["q"], defaultConfig: { pt_ms: 5000 } },
  { type: "time_timer", category: "time", label: "Timer", description: "Wartet die angegebene Zeit in Sekunden vor dem Weiterschalten.", inputs: 1, outputs: 1, defaultConfig: { seconds: 5 } },
  { type: "time_delay", category: "time", label: "Verzögerung", description: "Verzögert die Ausführung in Millisekunden.", inputs: 1, outputs: 1, defaultConfig: { delay_ms: 2000 } },
  { type: "time_interval", category: "time", label: "Zeitintervall", description: "Mindestabstand (Cooldown) zwischen zwei Auslösungen.", inputs: 1, outputs: 1, defaultConfig: { interval_s: 60 } },
  { type: "time_clock", category: "time", label: "Uhrzeit", description: "Nur im gewählten Zeitfenster aktiv.", inputs: 1, outputs: 1, defaultConfig: { after_hhmm: "07:00", before_hhmm: "22:00" } },
  { type: "time_weekdays", category: "time", label: "Wochentage", description: "Nur an ausgewählten Wochentagen aktiv (0=So..6=Sa).", inputs: 1, outputs: 1, defaultConfig: { weekdays: [1, 2, 3, 4, 5] } },
  { type: "time_stopwatch", category: "time", label: "Stoppuhr", description: "Startet, stoppt oder liest die verstrichene Zeit in Sekunden.", inputs: 1, outputs: 1, defaultConfig: { key: "sw_1", action: "toggle" } },
  { type: "time_countdown", category: "time", label: "Countdown", description: "Zählt eine Restzeit (Sekunden) herunter und schaltet bei Ablauf weiter.", inputs: 1, outputs: 1, defaultConfig: { seconds: 10 } },
  { type: "time_repeat", category: "time", label: "Wiederholung", description: "Führt das Signal mehrfach in kurzem Abstand aus (mit sicherer Obergrenze).", inputs: 1, outputs: 1, defaultConfig: { count: 2, interval_ms: 500 } },
  { type: "time_wait_event", category: "time", label: "Auf Ereignis warten", description: "Prüft ob ein erwartetes Ereignis (Pin/Sensor/MQTT) bereits vorliegt oder wartet kurz.", inputs: 1, outputs: 1, defaultConfig: { event_type: "sensor", timeout_s: 5, match_value: "" } },
  { type: "time_timeout", category: "time", label: "Timeout-Abbruch", description: "Bricht die Weiterschaltung ab, wenn die bisherige Flow-Laufzeit überschritten wurde.", inputs: 1, outputs: 1, defaultConfig: { max_ms: 5000 } },

  // Ausgänge
  { type: "out_device_on", category: "output", label: "Gerät einschalten", description: "Schaltet ein gewähltes Geräte-Bundle ein.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null } },
  { type: "out_device_off", category: "output", label: "Gerät ausschalten", description: "Schaltet ein gewähltes Geräte-Bundle aus.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null } },
  { type: "out_brightness", category: "output", label: "Helligkeit setzen", description: "Setzt die Helligkeit (0–100 %) eines Licht-Bundles.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null, brightness: 80 } },
  { type: "out_color", category: "output", label: "Farbe setzen", description: "Setzt eine Farbe (HEX, z. B. #ff8800) für ein LED-Bundle.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null, color: "#ff8800" } },
  { type: "out_pin_set", category: "output", label: "Pin setzen (HIGH)", description: "Setzt einen Microcontroller-Pin auf HIGH oder PWM-Wert.", inputs: 1, outputs: 0, defaultConfig: { device_id: null, pin: null, value: 1 } },
  { type: "out_pin_reset", category: "output", label: "Pin zurücksetzen (LOW)", description: "Setzt einen Microcontroller-Pin auf LOW (0).", inputs: 1, outputs: 0, defaultConfig: { device_id: null, pin: null } },
  { type: "out_scene", category: "output", label: "Szene starten", description: "Aktiviert eine gespeicherte Szene.", inputs: 1, outputs: 0, defaultConfig: { scene_id: null } },
  { type: "out_automation", category: "output", label: "Automation starten", description: "Startet eine andere Automation (mit Schleifenschutz).", inputs: 1, outputs: 0, defaultConfig: { automation_id: null } },
  { type: "out_mqtt", category: "output", label: "MQTT-Nachricht senden", description: "Sendet eine Nachricht an ein MQTT-Topic.", inputs: 1, outputs: 0, defaultConfig: { topic: "home/action", payload: "1" } },
  { type: "out_notify", category: "output", label: "Benachrichtigung senden", description: "Sendet eine Meldung an das SmartHome-Benachrichtigungssystem.", inputs: 1, outputs: 0, defaultConfig: { title: "Flow-Hinweis", message: "Automations-Ereignis ausgelöst", channel: "all" } },
  { type: "out_push_notify", category: "output", label: "Push-Benachrichtigung", description: "Sendet gezielt eine Push-Benachrichtigung an registrierte Endgeräte.", inputs: 1, outputs: 0, defaultConfig: { title: "SmartHome Push", message: "Ereignis erkannt" } },
  { type: "out_store_var", category: "output", label: "Wert merken", description: "Speichert einen Wert dauerhaft in der Flow-Variablenliste.", inputs: 1, outputs: 0, defaultConfig: { name: "letzter_wert", use_input: true, value: "" } },
  { type: "out_multi_action", category: "output", label: "Mehrfachaktion", description: "Führt mehrere Aktionen (Ein/Aus, Helligkeit, Farbe, Szene, Hinweis) nacheinander aus.", inputs: 1, outputs: 0, defaultConfig: { actions: [{ type: "bundle_on", bundle_id: null }] } },
  { type: "out_set_value", category: "output", label: "Wert verändern", description: "Setzt Helligkeit, Farbe, Solltemperatur oder beliebigen Wert.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null, field: "brightness", value: 80 } },
];

const VALID_NODE_TYPES = new Set<string>(FLOW_NODE_CATALOG.map((d) => d.type));

const OP_SYMBOLS: Record<string, string> = {
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  eq: "=",
  neq: "≠",
  contains: "enthält",
};

const WEEKDAY_SHORT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

export function getFlowNodeDef(type: string): FlowNodeDef | undefined {
  return FLOW_NODE_CATALOG.find((d) => d.type === type);
}

export function summarizeFlowNode(node: FlowNode, lookup: FlowLookup = {}): string {
  const cfg = node.config || {};
  const devName = (id: unknown) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return "Kein Gerät";
    return lookup.devices?.find((d) => d.id === n)?.name || `Gerät #${n}`;
  };
  const bundleName = (id: unknown) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return "Kein Bundle";
    return lookup.bundles?.find((b) => b.id === n)?.name || `Bundle #${n}`;
  };
  const sceneName = (id: unknown) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return "Keine Szene";
    return lookup.scenes?.find((s) => s.id === n)?.name || `Szene #${n}`;
  };
  const autoName = (id: unknown) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return "Keine Automation";
    return lookup.automations?.find((a) => a.id === n)?.name || `Automation #${n}`;
  };
  const opSym = (op: unknown) => OP_SYMBOLS[String(op || "eq")] || String(op || "=");

  const baseSummary = (() => {
  switch (node.type) {
    case "in_manual":
      return "Start per Klick / API";
    case "in_pin":
      return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} · ${String(cfg.mode || "rising")}`;
    case "in_sensor": {
      const m = String(cfg.metric || "temperature");
      const label = m === "temperature" ? "Temperatur" : m === "humidity" ? "Luftfeuchte" : m === "power_w" ? "Leistung" : m;
      const unit = m === "temperature" ? " °C" : m === "humidity" ? " %" : m === "power_w" ? " W" : "";
      return `${label} ${opSym(cfg.op || "gt")} ${String(cfg.value ?? "")}${unit}`;
    }
    case "in_sensor_change":
      return `${bundleName(cfg.bundle_id)} · ${String(cfg.metric || "temperature")} (Δ ≥ ${String(cfg.min_delta ?? 0.1)})`;
    case "in_device_state":
      return `${bundleName(cfg.bundle_id)} · ${String(cfg.field || "on")} ${opSym(cfg.op)} ${String(cfg.value ?? "")}`;
    case "in_device_online":
      return `${devName(cfg.device_id)} online${cfg.include_reconnect === false ? " (ohne Reconnect)" : ""}`;
    case "in_device_offline":
      return `${devName(cfg.device_id)} offline`;
    case "in_device_reconnected":
      return `${devName(cfg.device_id)} wiederverbunden`;
    case "in_device_discovered":
      return `Erkennung: ${String(cfg.protocol || "alle")}`;
    case "in_battery_low":
      return `${cfg.bundle_id ? bundleName(cfg.bundle_id) : devName(cfg.device_id)} < ${String(cfg.threshold ?? 20)} %`;
    case "in_wifi_rssi":
      return `${devName(cfg.device_id)} · RSSI ${opSym(cfg.op || "lt")} ${String(cfg.value ?? -75)} dBm`;
    case "in_contact":
      return `${bundleName(cfg.bundle_id)} · ${String(cfg.expect || "open") === "open" ? "geöffnet" : "geschlossen"}`;
    case "in_motion":
      return `${bundleName(cfg.bundle_id)} · ${cfg.expect === false ? "frei" : "Bewegung"}`;
    case "in_mqtt":
      return `MQTT ${String(cfg.topic || "—")}${cfg.match ? ` (${String(cfg.match)})` : ""}`;
    case "in_network":
      return `${devName(cfg.device_id)} · ${cfg.expect_online === false ? "offline" : "online"}`;
    case "in_schedule":
      if (cfg.mode === "solar") {
        const off = Number(cfg.offset_min || 0);
        const evLabel = cfg.solar_event === "sunrise" ? "Sonnenaufgang" : "Sonnenuntergang";
        return `${evLabel}${off ? ` ${off > 0 ? "+" : ""}${off} min` : ""}`;
      }
      return `Uhrzeit: ${String(cfg.time_hhmm || "07:00")}`;
    case "logic_and":
      return "Alle Eingänge wahr";
    case "logic_or":
      return "Mind. 1 Eingang wahr";
    case "logic_not":
      return "Signal invertieren";
    case "logic_nand":
      return "Nicht alle Eingänge wahr";
    case "logic_nor":
      return "Kein Eingang wahr";
    case "logic_xor":
      return "Genau 1 Eingang wahr";
    case "logic_xnor":
      return "Eingänge gleich";
    case "logic_if_else":
      return `Wenn ${opSym(cfg.op)} ${String(cfg.value ?? true)} → Ja / Nein`;
    case "logic_multi_condition": {
      const count = Array.isArray(cfg.rules) ? cfg.rules.length : 0;
      return `${count} Regel${count === 1 ? "" : "n"} (${cfg.match === "any" ? "ODER" : "UND"})`;
    }
    case "logic_condition":
      return `${bundleName(cfg.bundle_id)} · ${String(cfg.field || "on")} ${opSym(cfg.op)} ${String(cfg.value ?? "")}`;
    case "logic_compare":
      return `Wert ${opSym(cfg.op || "gt")} ${String(cfg.value ?? 0)}`;
    case "logic_between":
      return `Bereich: ${String(cfg.min ?? 0)}–${String(cfg.max ?? 100)}`;
    case "logic_store_var":
      return `Setze $${String(cfg.name || "status")}${cfg.use_input === false ? ` = ${String(cfg.value ?? "")}` : " = Eingang"}`;
    case "logic_read_var":
      return `Lese $${String(cfg.name || "status")}`;
    case "logic_random":
      return `Zufall: ${String(cfg.min ?? 0)}–${String(cfg.max ?? 100)}`;
    case "logic_counter":
      return `Zähler „${String(cfg.key || "counter_1")}“ (${String(cfg.action || "inc")}${Number(cfg.max) > 0 ? ` / ${cfg.max}` : ""})`;
    case "logic_switch": {
      const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
      return cases.length ? `Fälle: ${cases.slice(0, 3).join(", ")}` : "Mehrfachauswahl";
    }
    case "logic_debounce":
      return `Entprellen: ${String(cfg.window_ms ?? 1000)} ms`;
    case "logic_r_trig":
      return "Steigende Flanke (CLK: 0→1)";
    case "logic_f_trig":
      return "Fallende Flanke (CLK: 1→0)";
    case "logic_sr":
      return "Bistabil · Setzen dominant";
    case "logic_rs":
      return "Bistabil · Reset dominant";
    case "logic_ctu":
      return `Vorwärtszähler · PV=${String(cfg.pv ?? 5)}`;
    case "logic_ctd":
      return `Rückwärtszähler · PV=${String(cfg.pv ?? 5)}`;
    case "logic_ctud":
      return `Auf/Ab-Zähler · PV=${String(cfg.pv ?? 5)}`;
    case "time_ton":
      return `Einschaltverz. · PT=${String(cfg.pt_ms ?? 5000)} ms`;
    case "time_tof":
      return `Ausschaltverz. · PT=${String(cfg.pt_ms ?? 5000)} ms`;
    case "time_tp":
      return `Impuls · PT=${String(cfg.pt_ms ?? 5000)} ms`;
    case "time_timer":
      return `Timer: ${String(cfg.seconds ?? 5)} s`;
    case "time_delay":
      return `Verzögerung: ${String(cfg.delay_ms ?? 2000)} ms`;
    case "time_interval":
      return `Abstand: ${String(cfg.interval_s ?? 60)} s`;
    case "time_clock":
      return `Uhrzeit: ${String(cfg.after_hhmm || "07:00")}–${String(cfg.before_hhmm || "22:00")}`;
    case "time_weekdays": {
      const ds = Array.isArray(cfg.weekdays) ? cfg.weekdays.map((d) => WEEKDAY_SHORT[Number(d)]).filter(Boolean) : [];
      return ds.length ? `Tage: ${ds.join(", ")}` : "Alle Wochentage";
    }
    case "time_stopwatch":
      return `Stoppuhr „${String(cfg.key || "sw_1")}“ (${String(cfg.action || "toggle")})`;
    case "time_countdown":
      return `Countdown: ${String(cfg.seconds ?? 10)} s`;
    case "time_repeat":
      return `${String(cfg.count ?? 2)}× alle ${String(cfg.interval_ms ?? 500)} ms`;
    case "time_wait_event":
      return `Warte auf ${String(cfg.event_type || "sensor")} (${String(cfg.timeout_s ?? 5)} s)`;
    case "time_timeout":
      return `Timeout: ${String(cfg.max_ms ?? 5000)} ms`;
    case "out_device_on":
      return `${bundleName(cfg.bundle_id)} → EIN`;
    case "out_device_off":
      return `${bundleName(cfg.bundle_id)} → AUS`;
    case "out_brightness":
      return `${bundleName(cfg.bundle_id)} → ${String(cfg.brightness ?? 80)} %`;
    case "out_color":
      return `${bundleName(cfg.bundle_id)} → ${String(cfg.color || "#ff8800")}`;
    case "out_pin_set":
      return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} → ${String(cfg.value ?? 1)}`;
    case "out_pin_reset":
      return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} → LOW`;
    case "out_scene":
      return `Szene: ${sceneName(cfg.scene_id)}`;
    case "out_automation":
      return `Automation: ${autoName(cfg.automation_id)}`;
    case "out_mqtt":
      return `Sende ${String(cfg.topic || "—")} = ${String(cfg.payload ?? "")}`;
    case "out_notify":
      return `Hinweis: ${String(cfg.title || "Flow-Hinweis")}`;
    case "out_push_notify":
      return `Push: ${String(cfg.title || "SmartHome Push")}`;
    case "out_store_var":
      return `Merke $${String(cfg.name || "letzter_wert")}`;
    case "out_multi_action": {
      const cnt = Array.isArray(cfg.actions) ? cfg.actions.length : 0;
      return `${cnt} Aktion${cnt === 1 ? "" : "en"} gebündelt`;
    }
    case "out_set_value":
      return `${bundleName(cfg.bundle_id)} · ${String(cfg.field || "brightness")} = ${String(cfg.value ?? "")}`;
    default:
      return "";
  }
  })();
  return baseSummary;
}

export function autoLayoutFlowGraph(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  if (!nodes.length) return [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    out.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    out.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  }

  const rank = new Map<string, number>();
  const catOrder = (n: FlowNode) => {
    const def = getFlowNodeDef(n.type);
    if (!def) return 1;
    return def.category === "input" ? 0 : def.category === "logic" ? 1 : def.category === "time" ? 2 : 3;
  };

  // Longest-path layering with topological queue
  const q: string[] = [];
  for (const n of nodes) {
    if ((indeg.get(n.id) || 0) === 0) {
      rank.set(n.id, catOrder(n) === 0 ? 0 : 0);
      q.push(n.id);
    }
  }
  let guard = 0;
  while (q.length && guard < nodes.length * 6) {
    guard += 1;
    const u = q.shift()!;
    const ru = rank.get(u) ?? 0;
    for (const v of out.get(u) || []) {
      const nextR = Math.max(rank.get(v) ?? 0, ru + 1);
      rank.set(v, nextR);
      indeg.set(v, (indeg.get(v) || 1) - 1);
      if (indeg.get(v) === 0) q.push(v);
    }
  }
  // Fallback for disconnected or cyclic nodes
  for (const n of nodes) {
    if (!rank.has(n.id)) rank.set(n.id, catOrder(n));
  }

  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const r = rank.get(n.id) ?? 0;
    if (!layers.has(r)) layers.set(r, []);
    layers.get(r)!.push(n);
  }

  const sortedRanks = Array.from(layers.keys()).sort((a, b) => a - b);
  const posMap = new Map<string, { x: number; y: number }>();
  const colW = 280;
  const rowH = 118;
  const startX = 48;
  const startY = 48;

  for (let colIdx = 0; colIdx < sortedRanks.length; colIdx++) {
    const list = layers.get(sortedRanks[colIdx])!;
    list.sort((a, b) => a.y - b.y || a.label.localeCompare(b.label, "de"));
    list.forEach((n, rowIdx) => {
      posMap.set(n.id, {
        x: startX + colIdx * colW,
        y: startY + rowIdx * rowH,
      });
    });
  }

  return nodes.map((n) => {
    if (n.locked) return { ...n };
    const p = posMap.get(n.id);
    return p ? { ...n, x: p.x, y: p.y } : { ...n };
  });
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: "tpl_temp_alert",
    name: "Temperaturwarnung",
    kind: "automation",
    description: "Prüft ob die Temperatur über 26 °C steigt und sendet eine Benachrichtigung.",
    nodes: [
      { id: "n_in", type: "in_sensor", label: "Raumtemperatur", x: 48, y: 80, config: { bundle_id: null, metric: "temperature", op: "gt", value: 26 } },
      { id: "n_cd", type: "time_interval", label: "10 Min Pause", x: 320, y: 80, config: { interval_s: 600 } },
      { id: "n_out", type: "out_notify", label: "Hitze-Hinweis", x: 592, y: 80, config: { title: "Temperatur hoch", message: "Im Raum wurden über 26 °C gemessen.", channel: "all" } },
    ],
    edges: [
      { id: "e_1", from: "n_in", to: "n_cd", fromPort: "out", toPort: "in" },
      { id: "e_2", from: "n_cd", to: "n_out", fromPort: "out", toPort: "in" },
    ],
  },
  {
    id: "tpl_motion_light",
    name: "Bewegungslicht mit Timer",
    kind: "automation",
    description: "Schaltet bei Bewegung abends das Licht ein und nach Verzögerung wieder aus.",
    nodes: [
      { id: "n_mov", type: "in_motion", label: "Bewegung Flur", x: 48, y: 80, config: { bundle_id: null, expect: true } },
      { id: "n_win", type: "time_clock", label: "Abendzeit", x: 320, y: 80, config: { after_hhmm: "18:00", before_hhmm: "23:59" } },
      { id: "n_on", type: "out_device_on", label: "Licht EIN", x: 592, y: 40, config: { bundle_id: null } },
      { id: "n_wait", type: "time_timer", label: "60 s halten", x: 592, y: 170, config: { seconds: 60 } },
      { id: "n_off", type: "out_device_off", label: "Licht AUS", x: 864, y: 170, config: { bundle_id: null } },
    ],
    edges: [
      { id: "e_1", from: "n_mov", to: "n_win", fromPort: "out", toPort: "in" },
      { id: "e_2", from: "n_win", to: "n_on", fromPort: "out", toPort: "in" },
      { id: "e_3", from: "n_win", to: "n_wait", fromPort: "out", toPort: "in" },
      { id: "e_4", from: "n_wait", to: "n_off", fromPort: "out", toPort: "in" },
    ],
  },
  {
    id: "tpl_if_else_branch",
    name: "Wenn/Dann/Sonst Beispiel",
    kind: "automation",
    description: "Schaltet je nach Bedingung entweder Szene A oder Licht AUS.",
    nodes: [
      { id: "n_man", type: "in_manual", label: "Start", x: 48, y: 110, config: {} },
      { id: "n_if", type: "logic_if_else", label: "Ist wahr?", x: 320, y: 110, config: { op: "eq", value: true } },
      { id: "n_yes", type: "out_notify", label: "Ja-Zweig", x: 600, y: 48, config: { title: "Bedingung wahr", message: "Ja-Zweig wurde ausgelöst.", channel: "all" } },
      { id: "n_no", type: "out_notify", label: "Nein-Zweig", x: 600, y: 178, config: { title: "Bedingung falsch", message: "Nein-Zweig wurde ausgelöst.", channel: "all" } },
    ],
    edges: [
      { id: "e_1", from: "n_man", to: "n_if", fromPort: "out", toPort: "in" },
      { id: "e_2", from: "n_if", to: "n_yes", fromPort: "true", toPort: "in" },
      { id: "e_3", from: "n_if", to: "n_no", fromPort: "false", toPort: "in" },
    ],
  },
  {
    id: "tpl_offline_warn",
    name: "Offline-Überwachung",
    kind: "automation",
    description: "Warnt sofort per Push, wenn ein wichtiges Gerät offline geht.",
    nodes: [
      { id: "n_off", type: "in_device_offline", label: "Gerät offline", x: 48, y: 80, config: { device_id: null } },
      { id: "n_deb", type: "logic_debounce", label: "Entprellen 5s", x: 320, y: 80, config: { window_ms: 5000 } },
      { id: "n_push", type: "out_push_notify", label: "Offline-Push", x: 592, y: 80, config: { title: "Gerät nicht erreichbar", message: "Bitte Stromversorgung oder WLAN prüfen." } },
    ],
    edges: [
      { id: "e_1", from: "n_off", to: "n_deb", fromPort: "out", toPort: "in" },
      { id: "e_2", from: "n_deb", to: "n_push", fromPort: "out", toPort: "in" },
    ],
  },
  {
    id: "tpl_sunset_scene",
    name: "Sonnenuntergangs-Szene",
    kind: "scene",
    description: "Aktiviert bei Sonnenuntergang eine wählbare Abend-Szene.",
    nodes: [
      { id: "n_sun", type: "in_schedule", label: "Sonnenuntergang", x: 48, y: 80, config: { mode: "solar", solar_event: "sunset", offset_min: 0, weekdays: [0, 1, 2, 3, 4, 5, 6] } },
      { id: "n_sc", type: "out_scene", label: "Abend-Szene", x: 340, y: 80, config: { scene_id: null } },
    ],
    edges: [{ id: "e_1", from: "n_sun", to: "n_sc", fromPort: "out", toPort: "in" }],
  },
];

export interface FlowValidationIssue {
  level: "error" | "warning";
  nodeId?: string;
  message: string;
}

const VALID_COLORS = new Set(["", "blue", "amber", "violet", "green", "red", "slate"]);

export function validateFlowGraph(
  nodesRaw: unknown,
  edgesRaw: unknown,
  opts: { validDeviceIds?: Set<number>; validBundleIds?: Set<number>; validSceneIds?: Set<number>; validAutomationIds?: Set<number> } = {},
): { ok: boolean; nodes: FlowNode[]; edges: FlowEdge[]; issues: FlowValidationIssue[] } {
  const issues: FlowValidationIssue[] = [];
  if (!Array.isArray(nodesRaw) || !Array.isArray(edgesRaw)) {
    return { ok: false, nodes: [], edges: [], issues: [{ level: "error", message: "Knoten und Verbindungen müssen Listen sein." }] };
  }
  if (nodesRaw.length > 150) {
    return { ok: false, nodes: [], edges: [], issues: [{ level: "error", message: "Maximal 150 Blöcke pro Flow erlaubt." }] };
  }
  if (edgesRaw.length > 300) {
    return { ok: false, nodes: [], edges: [], issues: [{ level: "error", message: "Maximal 300 Verbindungen pro Flow erlaubt." }] };
  }

  const nodes: FlowNode[] = [];
  const seenIds = new Set<string>();
  for (const r of nodesRaw) {
    if (!r || typeof r !== "object") {
      issues.push({ level: "error", message: "Ungültiger Blockeintrag." });
      continue;
    }
    const obj = r as Record<string, unknown>;
    const id = String(obj.id || "").trim().slice(0, 64);
    const type = String(obj.type || "").trim();
    if (!id || seenIds.has(id)) {
      issues.push({ level: "error", message: `Ungültige oder doppelte Block-ID '${id || "(leer)"}'.` });
      continue;
    }
    if (!VALID_NODE_TYPES.has(type)) {
      issues.push({ level: "error", nodeId: id, message: `Unbekannter Blocktyp '${type}'.` });
      continue;
    }
    seenIds.add(id);
    const def = getFlowNodeDef(type)!;
    const cfg = obj.config && typeof obj.config === "object" && !Array.isArray(obj.config) ? (obj.config as Record<string, unknown>) : {};
    const node: FlowNode = {
      id,
      type: type as FlowNodeType,
      label: String(obj.label || def.label).slice(0, 80),
      x: Number.isFinite(Number(obj.x)) ? Math.round(Number(obj.x)) : 80,
      y: Number.isFinite(Number(obj.y)) ? Math.round(Number(obj.y)) : 80,
      config: cfg,
    };
    if (typeof obj.comment === "string" && obj.comment.trim()) node.comment = obj.comment.slice(0, 300);
    if (obj.locked === true) node.locked = true;
    if (obj.collapsed === true) node.collapsed = true;
    if (typeof obj.color === "string" && VALID_COLORS.has(obj.color) && obj.color) node.color = obj.color;
    if (typeof obj.groupId === "string" && obj.groupId.trim()) node.groupId = obj.groupId.trim().slice(0, 64);
    if (typeof obj.groupLabel === "string" && obj.groupLabel.trim()) node.groupLabel = obj.groupLabel.trim().slice(0, 60);
    if (typeof obj.groupColor === "string") {
      const gc = obj.groupColor.trim();
      if (gc && (VALID_COLORS.has(gc) || /^#[0-9a-fA-F]{6}$/.test(gc))) {
        node.groupColor = gc;
      }
    }
    nodes.push(node);
  }

  const edges: FlowEdge[] = [];
  const seenEdge = new Set<string>();
  const adj = new Map<string, string[]>();
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.id, []);
    incoming.set(n.id, 0);
    outgoing.set(n.id, 0);
  }

  for (const e of edgesRaw) {
    if (!e || typeof e !== "object") continue;
    const obj = e as Record<string, unknown>;
    const from = String(obj.from || "").trim();
    const to = String(obj.to || "").trim();
    if (!seenIds.has(from) || !seenIds.has(to)) {
      issues.push({ level: "error", message: `Verbindung verweist auf unbekannten Block (${from} → ${to}).` });
      continue;
    }
    if (from === to) {
      issues.push({ level: "error", nodeId: from, message: "Ein Block darf nicht mit sich selbst verbunden werden." });
      continue;
    }
    const fromPort = obj.fromPort ? String(obj.fromPort).slice(0, 24) : "out";
    const toPort = obj.toPort ? String(obj.toPort).slice(0, 24) : "in";
    const key = `${from}:${fromPort}->${to}:${toPort}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    const edge: FlowEdge = {
      id: String(obj.id || `e_${from}_${to}_${fromPort}`).slice(0, 80),
      from,
      to,
      fromPort,
      toPort,
    };
    if (obj.negated === true) edge.negated = true;
    edges.push(edge);
    adj.get(from)!.push(to);
    outgoing.set(from, (outgoing.get(from) || 0) + 1);
    incoming.set(to, (incoming.get(to) || 0) + 1);
  }

  // Cycle detection via 3-color DFS
  const color = new Map<string, 0 | 1 | 2>();
  let hasCycle = false;
  function dfs(u: string) {
    color.set(u, 1);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) {
        hasCycle = true;
        issues.push({ level: "error", nodeId: v, message: `Schleife (Zyklus) im Flow erkannt bei Block '${v}'.` });
      } else if (c === 0) {
        dfs(v);
      }
    }
    color.set(u, 2);
  }
  for (const n of nodes) {
    if ((color.get(n.id) || 0) === 0) dfs(n.id);
  }

  // Per-node semantic checks
  for (const n of nodes) {
    const def = getFlowNodeDef(n.type)!;
    if (def.category === "output" && (incoming.get(n.id) || 0) === 0) {
      issues.push({ level: "warning", nodeId: n.id, message: `Ausgang „${n.label}“ hat keine eingehende Verbindung.` });
    }
    if (def.category === "input" && (outgoing.get(n.id) || 0) === 0) {
      issues.push({ level: "warning", nodeId: n.id, message: `Eingang „${n.label}“ ist nicht mit einem weiteren Block verbunden.` });
    }
    if (n.type === "in_pin" || n.type === "out_pin_set" || n.type === "out_pin_reset") {
      const did = Number(n.config.device_id);
      const pin = n.config.pin !== null && n.config.pin !== "" && n.config.pin !== undefined ? Number(n.config.pin) : NaN;
      if (!Number.isInteger(did) || did <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Microcontroller für „${n.label}“ wählen.` });
      } else if (opts.validDeviceIds && !opts.validDeviceIds.has(did)) {
        issues.push({ level: "error", nodeId: n.id, message: `Microcontroller #${did} existiert nicht.` });
      }
      if (!Number.isInteger(pin) || pin < 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte gültigen Pin für „${n.label}“ auswählen.` });
      }
    }
    if (
      n.type === "out_device_on" ||
      n.type === "out_device_off" ||
      n.type === "out_brightness" ||
      n.type === "out_color" ||
      n.type === "out_set_value" ||
      n.type === "in_sensor" ||
      n.type === "in_sensor_change" ||
      n.type === "in_device_state" ||
      n.type === "in_contact" ||
      n.type === "in_motion"
    ) {
      const bid = Number(n.config.bundle_id);
      if (!Number.isInteger(bid) || bid <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Geräte-Bundle für „${n.label}“ wählen.` });
      } else if (opts.validBundleIds && !opts.validBundleIds.has(bid)) {
        issues.push({ level: "error", nodeId: n.id, message: `Geräte-Bundle #${bid} existiert nicht.` });
      }
    }
    if (n.type === "in_device_online" || n.type === "in_device_offline" || n.type === "in_device_reconnected" || n.type === "in_wifi_rssi" || n.type === "in_network") {
      const did = Number(n.config.device_id);
      if (!Number.isInteger(did) || did <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Gerät für „${n.label}“ wählen.` });
      } else if (opts.validDeviceIds && !opts.validDeviceIds.has(did)) {
        issues.push({ level: "error", nodeId: n.id, message: `Gerät #${did} existiert nicht.` });
      }
    }
    if (n.type === "out_scene") {
      const sid = Number(n.config.scene_id);
      if (!Number.isInteger(sid) || sid <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Szene für „${n.label}“ wählen.` });
      } else if (opts.validSceneIds && !opts.validSceneIds.has(sid)) {
        issues.push({ level: "error", nodeId: n.id, message: `Szene #${sid} existiert nicht.` });
      }
    }
    if (n.type === "out_automation") {
      const aid = Number(n.config.automation_id);
      if (!Number.isInteger(aid) || aid <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Automation für „${n.label}“ wählen.` });
      } else if (opts.validAutomationIds && !opts.validAutomationIds.has(aid)) {
        issues.push({ level: "error", nodeId: n.id, message: `Automation #${aid} existiert nicht.` });
      }
    }
    if (n.type === "out_mqtt" && !String(n.config.topic || "").trim()) {
      issues.push({ level: "warning", nodeId: n.id, message: `Bitte MQTT-Topic für „${n.label}“ angeben.` });
    }
    if (n.type === "out_color" && n.config.color && !/^#[0-9a-f]{6}$/i.test(String(n.config.color))) {
      issues.push({ level: "warning", nodeId: n.id, message: `Ungültige Farbe bei „${n.label}“ (erwartet #RRGGBB).` });
    }
    if (n.type === "logic_between") {
      const min = Number(n.config.min);
      const max = Number(n.config.max);
      if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bereich bei „${n.label}“ ist ungültig (Min ≤ Max).` });
      }
    }
    if (n.type === "time_clock") {
      const re = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (!re.test(String(n.config.after_hhmm || "")) || !re.test(String(n.config.before_hhmm || ""))) {
        issues.push({ level: "warning", nodeId: n.id, message: `Ungültiges Zeitformat bei „${n.label}“ (erwartet HH:MM).` });
      }
    }
  }

  const hasError = hasCycle || issues.some((i) => i.level === "error");
  return { ok: !hasError, nodes, edges, issues };
}

export interface FlowExecutionContext {
  triggerType: "manual" | "pin" | "sensor" | "device" | "mqtt" | "schedule" | "discovered";
  event?: {
    device_id?: number;
    bundle_id?: number;
    pin?: number;
    value?: unknown;
    prev_value?: unknown;
    edge?: string;
    metric?: string;
    topic?: string;
    reconnected?: boolean;
    protocol?: string;
    event_name?: string;
  };
  dryRun?: boolean;
  now?: Date;
  lastRunByNode?: Map<string, number>;
  variables?: Map<string, unknown>;
  counters?: Map<string, number>;
  stopwatches?: Map<string, number>;
  countdowns?: Map<string, { ends_at_ms: number; duration_ms: number; started_at_ms: number }>;
  debounceByNode?: Map<string, number>;
  edgeStateByNode?: Map<string, boolean>;
  iecBistables?: Map<string, boolean>;
  iecCounters?: Map<string, { cv: number; prev_cu: boolean; prev_cd: boolean }>;
  iecTimers?: Map<string, { started_at_ms: number | null; prev_in: boolean; q: boolean; et_ms: number; active_pulse?: boolean }>;
  stateKeyPrefix?: string;
  solarInfo?: { sunrise_hhmm?: string; sunset_hhmm?: string };
  readBundleValue: (bundleId: number) => Record<string, unknown> | null;
  readDeviceOnline: (deviceId: number) => boolean;
  readDeviceMeta?: (deviceId: number) => { online: boolean; rssi?: number | null; battery?: number | null } | null;
  readPinValue: (deviceId: number, pin: number) => unknown;
  executeBundle: (bundleId: number, value: Record<string, unknown>) => Promise<{ ok: boolean; message: string }>;
  setPin: (deviceId: number, pin: number, value: number | boolean) => Promise<{ ok: boolean; message: string }>;
  activateScene: (sceneId: number) => Promise<{ ok: boolean; message: string }>;
  triggerAutomation: (automationId: number) => Promise<{ ok: boolean; message: string }>;
  publishMqtt: (topic: string, payload: unknown) => Promise<{ ok: boolean; error?: string }>;
  sendNotification?: (opts: { title: string; message: string; channel?: "all" | "push" | "telegram" | "email"; eventType?: string }) => Promise<{ ok: boolean; message?: string }>;
  sleep?: (ms: number) => Promise<void>;
}

export interface FlowNodeTrace {
  node_id: string;
  type: FlowNodeType;
  label: string;
  ok: boolean;
  active: boolean;
  value: unknown;
  message: string;
  duration_ms: number;
  branch?: string;
  error?: string;
}

function cmpVal(actual: unknown, op: string, target: unknown): boolean {
  if (op === "contains") {
    return String(actual ?? "").toLowerCase().includes(String(target ?? "").toLowerCase());
  }
  const numA = typeof actual === "number" ? actual : typeof actual === "boolean" ? (actual ? 1 : 0) : Number(actual);
  const numT = typeof target === "number" ? target : typeof target === "boolean" ? (target ? 1 : 0) : Number(target);
  const bothNum = Number.isFinite(numA) && Number.isFinite(numT) && actual !== "" && actual !== null && actual !== undefined && target !== "" && target !== null && target !== undefined;
  switch (op) {
    case "gt":
      return bothNum && numA > numT;
    case "gte":
      return bothNum && numA >= numT;
    case "lt":
      return bothNum && numA < numT;
    case "lte":
      return bothNum && numA <= numT;
    case "neq":
      return bothNum ? numA !== numT : String(actual) !== String(target);
    case "eq":
    default:
      if (typeof actual === "boolean" && typeof target === "boolean") return actual === target;
      return bothNum ? numA === numT : String(actual) === String(target);
  }
}

function inTimeWindow(now: Date, afterHhmm: string, beforeHhmm: string): boolean {
  const parseMin = (s: string) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const a = parseMin(afterHhmm);
  const b = parseMin(beforeHhmm);
  if (a === null || b === null) return true;
  const cur = now.getHours() * 60 + now.getMinutes();
  if (a <= b) return cur >= a && cur <= b;
  return cur >= a || cur <= b;
}

function matchHhmmWithOffset(now: Date, hhmm: string, offsetMin = 0): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return false;
  const target = (Number(m[1]) * 60 + Number(m[2]) + offsetMin + 1440) % 1440;
  const cur = now.getHours() * 60 + now.getMinutes();
  return Math.abs(cur - target) <= 1;
}

function topoSort(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    out.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    out.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  }
  const q: string[] = [];
  for (const [id, d] of indeg.entries()) {
    if (d === 0) q.push(id);
  }
  const order: FlowNode[] = [];
  while (q.length) {
    const id = q.shift()!;
    const n = nodeMap.get(id);
    if (n) order.push(n);
    for (const v of out.get(id) || []) {
      indeg.set(v, (indeg.get(v) || 0) - 1);
      if (indeg.get(v) === 0) q.push(v);
    }
  }
  return order;
}

export async function executeFlowGraph(
  nodes: FlowNode[],
  edges: FlowEdge[],
  ctx: FlowExecutionContext,
): Promise<{
  ok: boolean;
  trace: FlowNodeTrace[];
  executed_outputs: number;
  failed_outputs: number;
  pending_timers?: Array<{ node_id: string; fire_at_ms: number }>;
}> {
  const incomingEdges = new Map<string, FlowEdge[]>();
  for (const n of nodes) incomingEdges.set(n.id, []);
  for (const e of edges) {
    incomingEdges.get(e.to)?.push(e);
  }

  const ordered = topoSort(nodes, edges);
  const results = new Map<string, { active: boolean; value: unknown; branch?: string; portActive?: Record<string, boolean> }>();
  const trace: FlowNodeTrace[] = [];
  const pendingTimers: Array<{ node_id: string; fire_at_ms: number }> = [];
  const now = ctx.now || new Date();
  const flowStartMs = Date.now();
  const variables = ctx.variables || new Map<string, unknown>();
  const counters = ctx.counters || new Map<string, number>();
  const stopwatches = ctx.stopwatches || new Map<string, number>();
  const countdowns = ctx.countdowns || new Map<string, { ends_at_ms: number; duration_ms: number; started_at_ms: number }>();
  const debounceByNode = ctx.debounceByNode || new Map<string, number>();
  const edgeStateByNode = ctx.edgeStateByNode || new Map<string, boolean>();
  const iecBistables = ctx.iecBistables || new Map<string, boolean>();
  const iecCounters = ctx.iecCounters || new Map<string, { cv: number; prev_cu: boolean; prev_cd: boolean }>();
  const iecTimers = ctx.iecTimers || new Map<string, { started_at_ms: number | null; prev_in: boolean; q: boolean; et_ms: number; active_pulse?: boolean }>();
  const stateKey = (nodeId: string) => (ctx.stateKeyPrefix ? `${ctx.stateKeyPrefix}${nodeId}` : nodeId);
  let executedOutputs = 0;
  let failedOutputs = 0;

  const isEdgeActive = (e: FlowEdge) => {
    const src = results.get(e.from);
    if (!src) return { active: false, value: null };
    const rawActive =
      src.portActive && e.fromPort && e.fromPort !== "out"
        ? Boolean(src.portActive[e.fromPort])
        : Boolean(src.active);
    if (e.negated) {
      return { active: !rawActive, value: !rawActive };
    }
    return { active: rawActive, value: src.value };
  };

  for (const node of ordered) {
    const t0 = Date.now();
    const inEdges = incomingEdges.get(node.id) || [];
    const inStates = inEdges.map(isEdgeActive);
    const cfg = node.config || {};
    let active = false;
    let value: unknown = null;
    let ok = true;
    let message = "";
    let branch: string | undefined;
    let portActive: Record<string, boolean> | undefined;
    let error: string | undefined;

    try {
      switch (node.type) {
        case "in_manual": {
          active = ctx.triggerType === "manual";
          value = active;
          message = active ? "Manuell gestartet" : "Wartet auf manuellen Start";
          break;
        }
        case "in_pin": {
          const did = Number(cfg.device_id);
          const pin = Number(cfg.pin);
          const mode = String(cfg.mode || "change");
          const curVal =
            ctx.event && ctx.event.device_id === did && ctx.event.pin === pin
              ? ctx.event.value
              : ctx.readPinValue(did, pin);
          value = curVal;
          const isHigh = curVal === true || curVal === 1 || String(curVal).toUpperCase() === "HIGH" || Number(curVal) > 0;
          if (ctx.triggerType === "pin" && ctx.event && ctx.event.device_id === did && ctx.event.pin === pin) {
            if (mode === "high") active = isHigh;
            else if (mode === "low") active = !isHigh;
            else if (mode === "rising") active = ctx.event.edge === "rising";
            else if (mode === "falling") active = ctx.event.edge === "falling";
            else if (mode === "analog_threshold") active = cmpVal(curVal, String(cfg.op || "gt"), cfg.value);
            else active = true;
          } else {
            if (mode === "high") active = isHigh;
            else if (mode === "low") active = !isHigh;
            else if (mode === "analog_threshold") active = cmpVal(curVal, String(cfg.op || "gt"), cfg.value);
            else active = false;
          }
          message = `Pin ${pin}: ${String(curVal ?? "unbekannt")} (${active ? "aktiv" : "inaktiv"})`;
          break;
        }
        case "in_sensor": {
          const bid = Number(cfg.bundle_id);
          const metric = String(cfg.metric || "temperature");
          const bVal = ctx.readBundleValue(bid);
          const cur = ctx.event?.bundle_id === bid && ctx.event?.metric === metric ? ctx.event.value : bVal?.[metric];
          value = cur;
          active = cur !== undefined && cur !== null && cmpVal(cur, String(cfg.op || "gt"), cfg.value);
          message = `${metric}: ${String(cur ?? "—")} (${active ? "wahr" : "falsch"})`;
          break;
        }
        case "in_sensor_change": {
          const bid = Number(cfg.bundle_id);
          const metric = String(cfg.metric || "temperature");
          const minDelta = Math.max(0, Number(cfg.min_delta ?? 0));
          const bVal = ctx.readBundleValue(bid);
          const cur = ctx.event?.bundle_id === bid && ctx.event?.metric === metric ? ctx.event.value : bVal?.[metric];
          value = cur;
          if (ctx.triggerType === "sensor" && ctx.event?.bundle_id === bid && (!metric || ctx.event?.metric === metric)) {
            const prev = ctx.event.prev_value;
            if (prev === undefined || prev === null) {
              active = true;
            } else if (Number.isFinite(Number(cur)) && Number.isFinite(Number(prev))) {
              active = Math.abs(Number(cur) - Number(prev)) >= minDelta;
            } else {
              active = String(cur) !== String(prev);
            }
          } else {
            active = false;
          }
          message = active ? `${metric} geändert: ${String(cur ?? "—")}` : `Wartet auf Änderung (${metric})`;
          break;
        }
        case "in_device_state": {
          const bid = Number(cfg.bundle_id);
          const field = String(cfg.field || "on");
          const bVal = ctx.readBundleValue(bid);
          const cur = bVal?.[field];
          value = cur;
          active = cur !== undefined && cmpVal(cur, String(cfg.op || "eq"), cfg.value);
          message = `${field}: ${String(cur ?? "—")} (${active ? "wahr" : "falsch"})`;
          break;
        }
        case "in_device_online": {
          const did = Number(cfg.device_id);
          const online = ctx.readDeviceOnline(did);
          const includeReconnect = cfg.include_reconnect !== false;
          value = online;
          if (ctx.triggerType === "device" && ctx.event?.device_id === did && ctx.event?.event_name === "device.online") {
            active = includeReconnect ? true : !ctx.event.reconnected;
          } else {
            active = online;
          }
          message = active ? (ctx.event?.reconnected ? "Gerät wiederverbunden (online)" : "Gerät online") : "Gerät offline";
          break;
        }
        case "in_device_offline": {
          const did = Number(cfg.device_id);
          const online = ctx.readDeviceOnline(did);
          value = online;
          if (ctx.triggerType === "device" && ctx.event?.device_id === did && ctx.event?.event_name === "device.offline") {
            active = true;
          } else {
            active = !online;
          }
          message = active ? "Gerät offline" : "Gerät online";
          break;
        }
        case "in_device_reconnected": {
          const did = Number(cfg.device_id);
          const matched =
            ctx.triggerType === "device" &&
            ctx.event?.device_id === did &&
            ctx.event?.event_name === "device.online" &&
            Boolean(ctx.event?.reconnected);
          active = matched;
          value = matched;
          message = matched ? "Gerät erfolgreich wiederverbunden" : "Wartet auf Wiederverbindung";
          break;
        }
        case "in_device_discovered": {
          const proto = String(cfg.protocol || "any").toLowerCase();
          if (ctx.triggerType === "discovered") {
            const evProto = String(ctx.event?.protocol || "").toLowerCase();
            active = proto === "any" || !evProto || evProto === proto;
            value = ctx.event?.value ?? true;
            message = active ? `Neues Gerät erkannt (${evProto || "unbekannt"})` : `Anderes Protokoll (${evProto})`;
          } else {
            active = false;
            message = "Wartet auf Geräteerkennung";
          }
          break;
        }
        case "in_battery_low": {
          const bid = Number(cfg.bundle_id);
          const did = Number(cfg.device_id);
          const threshold = Number(cfg.threshold ?? 20);
          let battery: number | null = null;
          if (bid > 0) {
            const bVal = ctx.readBundleValue(bid);
            if (bVal && typeof bVal.battery === "number") battery = bVal.battery;
            else if (bVal && typeof bVal.battery_pct === "number") battery = bVal.battery_pct;
          }
          if (battery === null && did > 0 && ctx.readDeviceMeta) {
            const meta = ctx.readDeviceMeta(did);
            if (meta && typeof meta.battery === "number") battery = meta.battery;
          }
          if (battery === null && ctx.event?.metric === "battery" && Number.isFinite(Number(ctx.event.value))) {
            battery = Number(ctx.event.value);
          }
          value = battery;
          active = battery !== null && battery < threshold;
          message = battery === null ? "Kein Batteriewert vorhanden" : `Batterie: ${battery}% (Schwelle < ${threshold}%)`;
          break;
        }
        case "in_wifi_rssi": {
          const did = Number(cfg.device_id);
          const meta = did > 0 && ctx.readDeviceMeta ? ctx.readDeviceMeta(did) : null;
          const rssi =
            ctx.event?.device_id === did && ctx.event?.metric === "rssi" && Number.isFinite(Number(ctx.event.value))
              ? Number(ctx.event.value)
              : meta?.rssi ?? null;
          value = rssi;
          active = rssi !== null && cmpVal(rssi, String(cfg.op || "lt"), cfg.value ?? -75);
          message = rssi === null ? "Kein RSSI-Wert" : `RSSI: ${rssi} dBm (${active ? "aktiv" : "ok"})`;
          break;
        }
        case "in_contact": {
          const bid = Number(cfg.bundle_id);
          const bVal = ctx.readBundleValue(bid);
          const isOpen = bVal ? bVal.open === true || bVal.contact === false || bVal.state === "open" : Boolean(ctx.event?.value);
          const expectOpen = String(cfg.expect || "open") !== "closed";
          value = isOpen ? "open" : "closed";
          active = isOpen === expectOpen;
          message = `Kontakt: ${isOpen ? "offen" : "geschlossen"}`;
          break;
        }
        case "in_motion": {
          const bid = Number(cfg.bundle_id);
          const bVal = ctx.readBundleValue(bid);
          const motion = bVal
            ? Boolean(bVal.motion === true || bVal.occupancy === true || bVal.on === true)
            : Boolean(ctx.event?.value);
          const expect = cfg.expect !== false;
          value = motion;
          active = motion === expect;
          message = motion ? "Bewegung erkannt" : "Keine Bewegung";
          break;
        }
        case "in_mqtt": {
          const expected = String(cfg.topic || "").trim();
          if (ctx.triggerType === "mqtt" && ctx.event?.topic) {
            const regex = new RegExp("^" + expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\+/g, "[^/]+").replace(/\\#/g, ".*") + "$");
            const topicOk = regex.test(ctx.event.topic);
            const matchStr = String(cfg.match || "").trim();
            const valOk = !matchStr || String(ctx.event.value ?? "").includes(matchStr);
            active = topicOk && valOk;
            value = ctx.event.value;
            message = active ? `Topic getroffen: ${ctx.event.topic}` : "Topic/Wert passt nicht";
          } else {
            active = false;
            message = `Wartet auf Topic ${expected || "—"}`;
          }
          break;
        }
        case "in_network": {
          const did = Number(cfg.device_id);
          const online = ctx.readDeviceOnline(did);
          const expect = cfg.expect_online !== false;
          value = online;
          active = online === expect;
          message = online ? "Gerät online" : "Gerät offline";
          break;
        }
        case "in_schedule": {
          const days = Array.isArray(cfg.weekdays) ? cfg.weekdays.map(Number) : [0, 1, 2, 3, 4, 5, 6];
          const dayOk = days.includes(now.getDay());
          let timeOk = false;
          if (cfg.mode === "solar") {
            const target = cfg.solar_event === "sunrise" ? ctx.solarInfo?.sunrise_hhmm : ctx.solarInfo?.sunset_hhmm;
            timeOk = target ? matchHhmmWithOffset(now, target, Number(cfg.offset_min || 0)) : false;
          } else {
            timeOk = matchHhmmWithOffset(now, String(cfg.time_hhmm || "07:00"), 0);
          }
          active = ctx.triggerType === "schedule" ? dayOk && timeOk : false;
          value = active;
          message = active ? "Zeitplan getroffen" : `Wartet (${cfg.mode === "solar" ? String(cfg.solar_event || "sunset") : String(cfg.time_hhmm || "07:00")})`;
          break;
        }
        case "logic_and": {
          active = inStates.length > 0 && inStates.every((s) => s.active);
          value = active;
          message = `AND → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_or": {
          active = inStates.some((s) => s.active);
          value = active;
          message = `OR → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_not": {
          const first = inStates[0]?.active ?? false;
          active = !first;
          value = active;
          message = `NOT → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_nand": {
          active = !(inStates.length > 0 && inStates.every((s) => s.active));
          value = active;
          message = `NAND → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_nor": {
          active = !inStates.some((s) => s.active);
          value = active;
          message = `NOR → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_xor": {
          const trueCount = inStates.filter((s) => s.active).length;
          active = trueCount === 1;
          value = active;
          message = `XOR → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_xnor": {
          const trueCount = inStates.filter((s) => s.active).length;
          active = inStates.length > 0 && trueCount % 2 === 0;
          value = active;
          message = `XNOR → ${active ? "WAHR" : "FALSCH"}`;
          break;
        }
        case "logic_r_trig": {
          const clk = Boolean(inStates[0]?.active);
          const key = stateKey(node.id);
          const prevM = edgeStateByNode.has(key) ? Boolean(edgeStateByNode.get(key)) : Boolean(cfg.init_high);
          active = clk && !prevM;
          value = active;
          edgeStateByNode.set(key, clk);
          message = `R_TRIG · CLK=${clk ? "1" : "0"}, M=${prevM ? "1" : "0"} → Q=${active ? "1" : "0"}`;
          break;
        }
        case "logic_f_trig": {
          const clk = Boolean(inStates[0]?.active);
          const key = stateKey(node.id);
          const prevM = edgeStateByNode.has(key) ? Boolean(edgeStateByNode.get(key)) : Boolean(cfg.init_high);
          active = !clk && prevM;
          value = active;
          edgeStateByNode.set(key, clk);
          message = `F_TRIG · CLK=${clk ? "1" : "0"}, M=${prevM ? "1" : "0"} → Q=${active ? "1" : "0"}`;
          break;
        }
        case "logic_sr": {
          const portVal = (name: string, idx: number) =>
            inEdges.some((e, i) => ((e.toPort || "in") === name || ((e.toPort || "in") === "in" && i === idx)) && inStates[i].active);
          const set1 = portVal("set1", 0);
          const reset = portVal("reset", 1);
          const key = stateKey(node.id);
          const prevQ = iecBistables.has(key) ? Boolean(iecBistables.get(key)) : Boolean(cfg.init_q);
          const q1 = set1 || (!reset && prevQ);
          iecBistables.set(key, q1);
          active = q1;
          value = q1;
          message = `SR · SET1=${set1 ? "1" : "0"}, RESET=${reset ? "1" : "0"} → Q1=${q1 ? "1" : "0"}`;
          break;
        }
        case "logic_rs": {
          const portVal = (name: string, idx: number) =>
            inEdges.some((e, i) => ((e.toPort || "in") === name || ((e.toPort || "in") === "in" && i === idx)) && inStates[i].active);
          const set = portVal("set", 0);
          const reset1 = portVal("reset1", 1);
          const key = stateKey(node.id);
          const prevQ = iecBistables.has(key) ? Boolean(iecBistables.get(key)) : Boolean(cfg.init_q);
          const q1 = !reset1 && (set || prevQ);
          iecBistables.set(key, q1);
          active = q1;
          value = q1;
          message = `RS · SET=${set ? "1" : "0"}, RESET1=${reset1 ? "1" : "0"} → Q1=${q1 ? "1" : "0"}`;
          break;
        }
        case "logic_ctu": {
          const portVal = (name: string, idx: number) =>
            inEdges.some((e, i) => ((e.toPort || "in") === name || ((e.toPort || "in") === "in" && i === idx)) && inStates[i].active);
          const cu = portVal("cu", 0);
          const reset = portVal("reset", 1);
          const pv = Math.trunc(Number(cfg.pv ?? 5));
          const key = stateKey(node.id);
          const prev = iecCounters.get(key) || { cv: 0, prev_cu: false, prev_cd: false };
          let cv = prev.cv;
          if (reset) cv = 0;
          else if (cu && !prev.prev_cu) cv += 1;
          const q = cv >= pv;
          iecCounters.set(key, { cv, prev_cu: cu, prev_cd: prev.prev_cd });
          active = q;
          value = cv;
          message = `CTU · CV=${cv}/${pv} → Q=${q ? "1" : "0"}`;
          break;
        }
        case "logic_ctd": {
          const portVal = (name: string, idx: number) =>
            inEdges.some((e, i) => ((e.toPort || "in") === name || ((e.toPort || "in") === "in" && i === idx)) && inStates[i].active);
          const cd = portVal("cd", 0);
          const load = portVal("load", 1);
          const pv = Math.trunc(Number(cfg.pv ?? 5));
          const key = stateKey(node.id);
          const prev = iecCounters.get(key) || { cv: pv, prev_cu: false, prev_cd: false };
          let cv = prev.cv;
          if (load) cv = pv;
          else if (cd && !prev.prev_cd) cv -= 1;
          const q = cv <= 0;
          iecCounters.set(key, { cv, prev_cu: prev.prev_cu, prev_cd: cd });
          active = q;
          value = cv;
          message = `CTD · CV=${cv}/${pv} → Q=${q ? "1" : "0"}`;
          break;
        }
        case "logic_ctud": {
          const portVal = (name: string, idx: number) =>
            inEdges.some((e, i) => ((e.toPort || "in") === name || ((e.toPort || "in") === "in" && i === idx)) && inStates[i].active);
          const cu = portVal("cu", 0);
          const cd = portVal("cd", 1);
          const reset = portVal("reset", 2);
          const load = portVal("load", 3);
          const pv = Math.trunc(Number(cfg.pv ?? 5));
          const key = stateKey(node.id);
          const prev = iecCounters.get(key) || { cv: 0, prev_cu: false, prev_cd: false };
          let cv = prev.cv;
          if (reset) cv = 0;
          else if (load) cv = pv;
          else {
            if (cu && !prev.prev_cu) cv += 1;
            if (cd && !prev.prev_cd) cv -= 1;
          }
          const qu = cv >= pv;
          const qd = cv <= 0;
          iecCounters.set(key, { cv, prev_cu: cu, prev_cd: cd });
          active = qu || qd;
          value = cv;
          portActive = { qu, qd };
          message = `CTUD · CV=${cv}/${pv} → QU=${qu ? "1" : "0"}, QD=${qd ? "1" : "0"}`;
          break;
        }
        case "time_ton": {
          const inVal = inStates.some((s) => s.active);
          const ptMs = Math.max(0, Math.min(86_400_000, Number(cfg.pt_ms ?? 5000)));
          const nowMs = now.getTime();
          const key = stateKey(node.id);
          const prev = iecTimers.get(key) || { started_at_ms: null, prev_in: false, q: false, et_ms: 0 };
          let started = prev.started_at_ms;
          let q = prev.q;
          let et = 0;
          if (!inVal) {
            started = null;
            q = false;
            et = 0;
          } else {
            if (ptMs === 0) {
              started = null;
              q = true;
              et = 0;
            } else if (q) {
              started = null;
              et = ptMs;
            } else {
              if (started === null) started = nowMs;
              et = Math.min(ptMs, Math.max(0, nowMs - started));
              if (et >= ptMs) {
                q = true;
                started = null;
              } else {
                q = false;
                pendingTimers.push({ node_id: node.id, fire_at_ms: started + ptMs });
              }
            }
          }
          iecTimers.set(key, { started_at_ms: started, prev_in: inVal, q, et_ms: et });
          active = q;
          value = et;
          message = `TON · IN=${inVal ? "1" : "0"}, ET=${et}/${ptMs} ms → Q=${q ? "1" : "0"}`;
          break;
        }
        case "time_tof": {
          const inVal = inStates.some((s) => s.active);
          const ptMs = Math.max(0, Math.min(86_400_000, Number(cfg.pt_ms ?? 5000)));
          const nowMs = now.getTime();
          const key = stateKey(node.id);
          const prev = iecTimers.get(key) || { started_at_ms: null, prev_in: false, q: false, et_ms: 0 };
          let started = prev.started_at_ms;
          let q = prev.q;
          let et = 0;
          if (inVal) {
            started = null;
            q = true;
            et = 0;
          } else {
            if (prev.prev_in) {
              if (ptMs === 0) {
                started = null;
                q = false;
                et = 0;
              } else {
                started = nowMs;
                q = true;
                et = 0;
                pendingTimers.push({ node_id: node.id, fire_at_ms: nowMs + ptMs });
              }
            } else if (started !== null) {
              et = Math.min(ptMs, Math.max(0, nowMs - started));
              if (et >= ptMs) {
                q = false;
                started = null;
              } else {
                q = true;
                pendingTimers.push({ node_id: node.id, fire_at_ms: started + ptMs });
              }
            } else {
              q = false;
              et = 0;
            }
          }
          iecTimers.set(key, { started_at_ms: started, prev_in: inVal, q, et_ms: et });
          active = q;
          value = et;
          message = `TOF · IN=${inVal ? "1" : "0"}, ET=${et}/${ptMs} ms → Q=${q ? "1" : "0"}`;
          break;
        }
        case "time_tp": {
          const inVal = inStates.some((s) => s.active);
          const ptMs = Math.max(0, Math.min(86_400_000, Number(cfg.pt_ms ?? 5000)));
          const nowMs = now.getTime();
          const key = stateKey(node.id);
          const prev = iecTimers.get(key) || { started_at_ms: null, prev_in: false, q: false, et_ms: 0, active_pulse: false };
          let started = prev.started_at_ms;
          let pulsing = Boolean(prev.active_pulse);
          let q = false;
          let et = 0;
          if (!pulsing && inVal && !prev.prev_in && ptMs > 0) {
            pulsing = true;
            started = nowMs;
            q = true;
            et = 0;
            pendingTimers.push({ node_id: node.id, fire_at_ms: nowMs + ptMs });
          } else if (pulsing && started !== null) {
            et = Math.min(ptMs, Math.max(0, nowMs - started));
            if (et >= ptMs) {
              pulsing = false;
              started = null;
              q = false;
            } else {
              q = true;
              pendingTimers.push({ node_id: node.id, fire_at_ms: started + ptMs });
            }
          }
          iecTimers.set(key, { started_at_ms: started, prev_in: inVal, q, et_ms: et, active_pulse: pulsing });
          active = q;
          value = et;
          message = `TP · IN=${inVal ? "1" : "0"}, ET=${et}/${ptMs} ms → Q=${q ? "1" : "0"}`;
          break;
        }
        case "logic_if_else": {
          const upstream = inStates[0];
          if (!upstream) {
            active = false;
            portActive = { true: false, false: false };
            message = "Kein Eingangssignal";
          } else {
            const hasExplicitCmp = cfg.op !== undefined && cfg.op !== "" && cfg.value !== undefined;
            const cond = hasExplicitCmp
              ? cmpVal(upstream.value, String(cfg.op), cfg.value)
              : Boolean(upstream.active);
            active = true;
            value = upstream.value;
            branch = cond ? "true" : "false";
            portActive = { true: cond, false: !cond };
            message = `Wenn/Dann → ${cond ? "JA-Zweig" : "NEIN-Zweig"}`;
          }
          break;
        }
        case "logic_multi_condition": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const rules = Array.isArray(cfg.rules) ? cfg.rules : [];
            const checks = rules.map((r) => {
              const rule = (r || {}) as Record<string, unknown>;
              const bid = Number(rule.bundle_id);
              const bVal = bid > 0 ? ctx.readBundleValue(bid) : null;
              const cur = bVal?.[String(rule.field || "on")];
              return cmpVal(cur, String(rule.op || "eq"), rule.value);
            });
            active = cfg.match === "any" ? checks.some(Boolean) : checks.length > 0 && checks.every(Boolean);
            value = active;
            message = `Mehrfachbedingung: ${checks.filter(Boolean).length}/${checks.length} wahr`;
          }
          break;
        }
        case "logic_condition": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const bid = Number(cfg.bundle_id);
            const bVal = ctx.readBundleValue(bid);
            const cur = bVal?.[String(cfg.field || "on")];
            active = cmpVal(cur, String(cfg.op || "eq"), cfg.value);
            value = cur;
            message = `Bedingung ${active ? "erfüllt" : "nicht erfüllt"}`;
          }
          break;
        }
        case "logic_compare": {
          const upstream = inStates[0];
          if (!upstream || !upstream.active) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            active = cmpVal(upstream.value, String(cfg.op || "gt"), cfg.value);
            value = upstream.value;
            message = `Vergleich ${active ? "wahr" : "falsch"}`;
          }
          break;
        }
        case "logic_between": {
          const upstream = inStates[0];
          if (!upstream || !upstream.active) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const v = Number(upstream.value);
            const min = Number(cfg.min ?? 0);
            const max = Number(cfg.max ?? 100);
            const inc = cfg.inclusive !== false;
            active = Number.isFinite(v) && (inc ? v >= min && v <= max : v > min && v < max);
            value = upstream.value;
            message = active ? `${v} liegt in [${min}..${max}]` : `${String(upstream.value)} außerhalb [${min}..${max}]`;
          }
          break;
        }
        case "logic_store_var": {
          const upstream = inStates.find((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const key = String(cfg.name || "status").trim().slice(0, 48) || "status";
            const stored = cfg.use_input === false ? cfg.value : upstream.value;
            variables.set(key, stored);
            active = true;
            value = stored;
            message = `$${key} = ${String(stored ?? "")}`;
          }
          break;
        }
        case "logic_read_var": {
          const upstream = inStates.length === 0 || inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const key = String(cfg.name || "status").trim().slice(0, 48) || "status";
            const val = variables.has(key) ? variables.get(key) : cfg.default_value ?? null;
            active = true;
            value = val;
            message = `$${key} → ${String(val ?? "null")}`;
          }
          break;
        }
        case "logic_random": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const min = Number(cfg.min ?? 0);
            const max = Number(cfg.max ?? 100);
            const raw = min + Math.random() * Math.max(0, max - min);
            value = cfg.integer !== false ? Math.round(raw) : Math.round(raw * 100) / 100;
            active = true;
            message = `Zufallswert: ${String(value)}`;
          }
          break;
        }
        case "logic_counter": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const key = String(cfg.key || node.id).trim().slice(0, 48);
            const action = String(cfg.action || "inc");
            const step = Number.isFinite(Number(cfg.step)) ? Number(cfg.step) : 1;
            const max = Number(cfg.max || 0);
            let cur = counters.get(key) ?? 0;
            if (action === "reset") cur = 0;
            else if (action === "dec") cur -= step;
            else cur += step;
            if (max > 0 && cur >= max && cfg.reset_on_max) cur = 0;
            counters.set(key, cur);
            active = true;
            value = cur;
            message = `Zähler ${key}: ${cur}`;
          }
          break;
        }
        case "logic_switch": {
          const upstream = inStates[0];
          if (!upstream || !upstream.active) {
            active = false;
            portActive = { default: false };
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
            const valStr = String(upstream.value ?? "");
            let matchedIdx = -1;
            portActive = { default: false };
            cases.forEach((c, idx) => {
              const hit = valStr === String(c);
              portActive![`case_${idx}`] = hit;
              if (hit && matchedIdx === -1) matchedIdx = idx;
            });
            if (matchedIdx === -1) {
              portActive.default = true;
              branch = "default";
            } else {
              branch = `case_${matchedIdx}`;
            }
            active = true;
            value = upstream.value;
            message = `Switch → ${branch} (${valStr})`;
          }
          break;
        }
        case "logic_debounce": {
          const upstream = inStates.find((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const winMs = Math.max(0, Math.min(600_000, Number(cfg.window_ms ?? 1000)));
            const prev = debounceByNode.get(node.id) || 0;
            const elapsed = now.getTime() - prev;
            if (prev > 0 && elapsed < winMs) {
              active = false;
              message = `Gebündelt (${Math.ceil(winMs - elapsed)} ms übrig)`;
            } else {
              debounceByNode.set(node.id, now.getTime());
              active = true;
              value = upstream.value;
              message = "Entprellt & durchgelassen";
            }
          }
          break;
        }
        case "time_timer":
        case "time_delay":
        case "time_countdown": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const ms =
              node.type === "time_delay"
                ? Math.max(0, Math.min(300_000, Number(cfg.delay_ms || 0)))
                : Math.max(0, Math.min(86_400_000, Number(cfg.seconds || 0) * 1000));
            const cdKey = String(cfg.key || "").trim().slice(0, 48);
            const cdAction = String(cfg.action || "");
            if (node.type === "time_countdown" && (cdKey || cdAction)) {
              const effectiveKey = cdKey || node.id;
              const existing = countdowns.get(effectiveKey);
              if (cdAction === "cancel") {
                countdowns.delete(effectiveKey);
                active = true;
                value = 0;
                message = `Countdown „${effectiveKey}“ abgebrochen`;
              } else if (cdAction === "status") {
                if (!existing) {
                  active = false;
                  value = 0;
                  message = `Countdown „${effectiveKey}“ nicht aktiv`;
                } else {
                  const remMs = existing.ends_at_ms - now.getTime();
                  if (remMs <= 0) {
                    countdowns.delete(effectiveKey);
                    active = true;
                    value = 0;
                    message = `Countdown „${effectiveKey}“ abgelaufen`;
                  } else {
                    active = false;
                    value = Math.round(remMs / 100) / 10;
                    message = `Countdown „${effectiveKey}“: noch ${value} s`;
                  }
                }
              } else {
                // Start / persist deadline timestamp so restarts keep exact remaining time
                const endsAt = now.getTime() + ms;
                countdowns.set(effectiveKey, {
                  started_at_ms: now.getTime(),
                  ends_at_ms: endsAt,
                  duration_ms: ms,
                });
                active = true;
                value = Math.round(ms / 100) / 10;
                message = `Countdown „${effectiveKey}“ gestartet (${value} s)`;
              }
            } else {
              if (!ctx.dryRun && ms > 0) {
                if (ctx.sleep) await ctx.sleep(ms);
                else await new Promise((r) => setTimeout(r, Math.min(ms, 5000)));
              }
              active = true;
              value = ms;
              message = node.type === "time_countdown" ? `Countdown ${Math.round(ms / 1000)} s abgelaufen` : `Verzögerung ${ms} ms`;
            }
          }
          break;
        }
        case "time_stopwatch": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const key = String(cfg.key || node.id).trim().slice(0, 48);
            const action = String(cfg.action || "toggle");
            const started = stopwatches.get(key);
            if (action === "start" || (action === "toggle" && !started)) {
              stopwatches.set(key, now.getTime());
              value = 0;
              message = `Stoppuhr „${key}“ gestartet`;
            } else if (action === "stop" || action === "toggle") {
              const elapsedS = started ? Math.round((now.getTime() - started) / 100) / 10 : 0;
              stopwatches.delete(key);
              value = elapsedS;
              message = `Stoppuhr „${key}“ gestoppt (${elapsedS} s)`;
            } else {
              const elapsedS = started ? Math.round((now.getTime() - started) / 100) / 10 : 0;
              value = elapsedS;
              message = `Stoppuhr „${key}“: ${elapsedS} s`;
            }
            active = true;
          }
          break;
        }
        case "time_repeat": {
          const upstream = inStates.find((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const count = Math.max(1, Math.min(10, Math.round(Number(cfg.count || 1))));
            const intervalMs = Math.max(0, Math.min(10_000, Number(cfg.interval_ms || 0)));
            if (!ctx.dryRun && intervalMs > 0 && count > 1) {
              const wait = Math.min(intervalMs * (count - 1), 5000);
              if (ctx.sleep) await ctx.sleep(wait);
              else await new Promise((r) => setTimeout(r, wait));
            }
            active = true;
            value = count;
            message = `${count}× wiederholt (${intervalMs} ms)`;
          }
          break;
        }
        case "time_wait_event": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const expectedType = String(cfg.event_type || "sensor");
            const matchVal = String(cfg.match_value || "").trim();
            const typeMatches = ctx.triggerType === expectedType || ctx.dryRun;
            const valMatches = !matchVal || String(ctx.event?.value ?? "") === matchVal || ctx.dryRun;
            active = Boolean(typeMatches && valMatches);
            value = ctx.event?.value ?? active;
            message = active ? `Ereignis „${expectedType}“ erfüllt` : `Timeout beim Warten auf „${expectedType}“`;
          }
          break;
        }
        case "time_timeout": {
          const upstream = inStates.find((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const maxMs = Math.max(50, Number(cfg.max_ms || 5000));
            const elapsed = Date.now() - flowStartMs;
            active = elapsed <= maxMs;
            value = elapsed;
            message = active ? `Im Zeitlimit (${elapsed}/${maxMs} ms)` : `Abgebrochen (${elapsed} > ${maxMs} ms)`;
          }
          break;
        }
        case "time_interval": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const sec = Math.max(0, Number(cfg.interval_s || 0));
            const prev = ctx.lastRunByNode?.get(node.id) || 0;
            const elapsed = now.getTime() - prev;
            if (prev > 0 && elapsed < sec * 1000) {
              active = false;
              message = `Intervall aktiv (${Math.ceil((sec * 1000 - elapsed) / 1000)} s verbleibend)`;
            } else {
              ctx.lastRunByNode?.set(node.id, now.getTime());
              active = true;
              message = "Intervall freigegeben";
            }
          }
          break;
        }
        case "time_clock": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            active = inTimeWindow(now, String(cfg.after_hhmm || "00:00"), String(cfg.before_hhmm || "23:59"));
            message = active ? "Im Zeitfenster" : "Außerhalb des Zeitfensters";
          }
          break;
        }
        case "time_weekdays": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const days = Array.isArray(cfg.weekdays) ? cfg.weekdays.map(Number) : [0, 1, 2, 3, 4, 5, 6];
            active = days.includes(now.getDay());
            message = active ? "Wochentag passend" : "Nicht heute";
          }
          break;
        }
        case "out_device_on":
        case "out_device_off": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const bid = Number(cfg.bundle_id);
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Bundle #${bid} ${node.type === "out_device_on" ? "EIN" : "AUS"}`;
          } else {
            const res = await ctx.executeBundle(bid, { on: node.type === "out_device_on" });
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_brightness": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const bid = Number(cfg.bundle_id);
          const bri = Math.max(0, Math.min(100, Math.round(Number(cfg.brightness ?? 80))));
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Bundle #${bid} Helligkeit ${bri} %`;
          } else {
            const res = await ctx.executeBundle(bid, { on: bri > 0, brightness: bri });
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_color": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const bid = Number(cfg.bundle_id);
          const color = String(cfg.color || "#ff8800");
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Bundle #${bid} Farbe ${color}`;
          } else {
            const res = await ctx.executeBundle(bid, { on: true, color });
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_set_value": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const bid = Number(cfg.bundle_id);
          const field = String(cfg.field || "brightness");
          const val = cfg.value;
          const payload = { [field]: val };
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Bundle #${bid}: ${field}=${String(val)}`;
          } else {
            const res = await ctx.executeBundle(bid, payload);
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_pin_set":
        case "out_pin_reset": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const did = Number(cfg.device_id);
          const pin = Number(cfg.pin);
          const val = node.type === "out_pin_reset" ? 0 : cfg.value !== undefined ? Number(cfg.value) : 1;
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Gerät #${did} Pin ${pin} → ${val}`;
          } else {
            const res = await ctx.setPin(did, pin, val);
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_scene": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const sid = Number(cfg.scene_id);
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Szene #${sid} starten`;
          } else {
            const res = await ctx.activateScene(sid);
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_automation": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const aid = Number(cfg.automation_id);
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Automation #${aid} starten`;
          } else {
            const res = await ctx.triggerAutomation(aid);
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message;
            }
            message = res.message;
          }
          break;
        }
        case "out_mqtt": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const topic = String(cfg.topic || "").trim();
          const payload = cfg.payload ?? "1";
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] MQTT ${topic}`;
          } else {
            const res = await ctx.publishMqtt(topic, payload);
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.error || "MQTT-Fehler";
            }
            message = res.ok ? `Gesendet: ${topic}` : res.error || "MQTT-Fehler";
          }
          break;
        }
        case "out_notify":
        case "out_push_notify": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const title = String(cfg.title || (node.type === "out_push_notify" ? "SmartHome Push" : "Flow-Hinweis")).slice(0, 120);
          const msg = String(cfg.message || "Ereignis ausgelöst").slice(0, 500);
          const channel = node.type === "out_push_notify" ? "push" : ((cfg.channel as "all" | "push" | "telegram" | "email") || "all");
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] Benachrichtigung: ${title}`;
          } else if (ctx.sendNotification) {
            const res = await ctx.sendNotification({ title, message: msg, channel, eventType: "flow" });
            ok = res.ok;
            active = res.ok;
            if (res.ok) executedOutputs += 1;
            else {
              failedOutputs += 1;
              error = res.message || "Benachrichtigung fehlgeschlagen";
            }
            message = res.ok ? `Gesendet: ${title}` : res.message || "Fehler";
          } else {
            failedOutputs += 1;
            ok = false;
            active = false;
            error = "Kein Benachrichtigungsdienst verfügbar.";
            message = error;
          }
          break;
        }
        case "out_store_var": {
          const upstream = inStates.find((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const key = String(cfg.name || "letzter_wert").trim().slice(0, 48) || "letzter_wert";
          const stored = cfg.use_input === false ? cfg.value : upstream.value;
          variables.set(key, stored);
          executedOutputs += 1;
          active = true;
          value = stored;
          message = `$${key} gespeichert (${String(stored ?? "")})`;
          break;
        }
        case "out_multi_action": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Nicht ausgelöst";
            break;
          }
          const actions = Array.isArray(cfg.actions) ? cfg.actions : [];
          if (!actions.length) {
            active = true;
            message = "Keine Teilaktionen konfiguriert";
            break;
          }
          if (ctx.dryRun) {
            executedOutputs += 1;
            active = true;
            message = `[Simulation] ${actions.length} Teilaktion${actions.length === 1 ? "" : "en"}`;
            break;
          }
          let subOk = 0;
          let subFail = 0;
          for (const raw of actions) {
            const act = (raw || {}) as Record<string, unknown>;
            const kind = String(act.type || "bundle_on");
            if (kind === "bundle_on" && Number(act.bundle_id) > 0) {
              const r = await ctx.executeBundle(Number(act.bundle_id), { on: true });
              r.ok ? subOk++ : subFail++;
            } else if (kind === "bundle_off" && Number(act.bundle_id) > 0) {
              const r = await ctx.executeBundle(Number(act.bundle_id), { on: false });
              r.ok ? subOk++ : subFail++;
            } else if (kind === "scene" && Number(act.scene_id) > 0) {
              const r = await ctx.activateScene(Number(act.scene_id));
              r.ok ? subOk++ : subFail++;
            } else if (kind === "notify" && ctx.sendNotification) {
              const r = await ctx.sendNotification({ title: String(act.title || "Flow"), message: String(act.message || ""), channel: "all", eventType: "flow" });
              r.ok ? subOk++ : subFail++;
            }
          }
          ok = subFail === 0;
          active = subOk > 0 || subFail === 0;
          if (ok) executedOutputs += 1;
          else {
            failedOutputs += 1;
            error = `${subFail} Teilaktion(en) fehlgeschlagen`;
          }
          message = `${subOk} OK · ${subFail} Fehler`;
          break;
        }
      }
    } catch (err) {
      ok = false;
      active = false;
      error = err instanceof Error ? err.message : String(err);
      message = error;
      failedOutputs += 1;
    }

    results.set(node.id, { active, value, branch, portActive });
    trace.push({
      node_id: node.id,
      type: node.type,
      label: node.label,
      ok,
      active,
      value,
      message,
      duration_ms: Date.now() - t0,
      ...(branch ? { branch } : {}),
      ...(error ? { error } : {}),
    });
  }

  return {
    ok: failedOutputs === 0,
    trace,
    executed_outputs: executedOutputs,
    failed_outputs: failedOutputs,
    ...(pendingTimers.length > 0 ? { pending_timers: pendingTimers } : {}),
  };
}
