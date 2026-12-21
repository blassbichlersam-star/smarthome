export type FlowNodeCategory = "input" | "logic" | "time" | "output";

export type FlowNodeType =
  // Eingänge
  | "in_sensor"
  | "in_device_state"
  | "in_pin"
  | "in_mqtt"
  | "in_manual"
  | "in_network"
  // Logik
  | "logic_and"
  | "logic_or"
  | "logic_not"
  | "logic_xor"
  | "logic_condition"
  | "logic_compare"
  // Zeit
  | "time_timer"
  | "time_delay"
  | "time_interval"
  | "time_clock"
  | "time_weekdays"
  // Ausgänge
  | "out_device_on"
  | "out_device_off"
  | "out_pin_set"
  | "out_pin_reset"
  | "out_scene"
  | "out_automation"
  | "out_mqtt"
  | "out_set_value";

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  label: string;
  x: number;
  y: number;
  config: Record<string, unknown>;
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
}

export interface FlowNodeDef {
  type: FlowNodeType;
  category: FlowNodeCategory;
  label: string;
  description: string;
  inputs: number;
  outputs: number;
  defaultConfig: Record<string, unknown>;
}

export const FLOW_NODE_CATALOG: FlowNodeDef[] = [
  // Eingänge
  { type: "in_manual", category: "input", label: "Manueller Auslöser", description: "Startet den Flow per Klick oder Aufruf.", inputs: 0, outputs: 1, defaultConfig: {} },
  { type: "in_pin", category: "input", label: "Microcontroller-Pin", description: "Reagiert auf digitalen oder analogen Pin eines Microcontrollers.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, pin: null, mode: "rising", op: "gt", value: 512 } },
  { type: "in_sensor", category: "input", label: "Sensorwert", description: "Liest einen Messwert (Temperatur, Luftfeuchte, etc.).", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, metric: "temperature", op: "gt", value: 24 } },
  { type: "in_device_state", category: "input", label: "Gerätestatus", description: "Prüft ob ein Gerät online oder eingeschaltet ist.", inputs: 0, outputs: 1, defaultConfig: { bundle_id: null, field: "on", op: "eq", value: true } },
  { type: "in_mqtt", category: "input", label: "MQTT-Nachricht", description: "Löst bei eingehendem MQTT-Topic aus.", inputs: 0, outputs: 1, defaultConfig: { topic: "home/+/state", match: "" } },
  { type: "in_network", category: "input", label: "Netzwerkstatus", description: "Prüft Erreichbarkeit eines Geräts im lokalen Netz.", inputs: 0, outputs: 1, defaultConfig: { device_id: null, expect_online: true } },

  // Logik
  { type: "logic_and", category: "logic", label: "AND (UND)", description: "Nur wahr, wenn alle verbundenen Eingänge wahr sind.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_or", category: "logic", label: "OR (ODER)", description: "Wahr, sobald mindestens ein Eingang wahr ist.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_not", category: "logic", label: "NOT (NICHT)", description: "Invertiert das Eingangssignal.", inputs: 1, outputs: 1, defaultConfig: {} },
  { type: "logic_xor", category: "logic", label: "XOR (Entweder/Oder)", description: "Wahr, wenn genau ein Eingang wahr ist.", inputs: 2, outputs: 1, defaultConfig: {} },
  { type: "logic_condition", category: "logic", label: "Bedingung", description: "Prüft einen Bündel-Zustand oder Wert als Gate.", inputs: 1, outputs: 1, defaultConfig: { bundle_id: null, field: "on", op: "eq", value: true } },
  { type: "logic_compare", category: "logic", label: "Vergleich", description: "Vergleicht den anliegenden Wert mit einem Schwellwert.", inputs: 1, outputs: 1, defaultConfig: { op: "gt", value: 0 } },

  // Zeit
  { type: "time_timer", category: "time", label: "Timer", description: "Wartet die angegebene Zeit in Sekunden vor dem Weiterschalten.", inputs: 1, outputs: 1, defaultConfig: { seconds: 5 } },
  { type: "time_delay", category: "time", label: "Verzögerung", description: "Verzögert die Ausführung in Millisekunden.", inputs: 1, outputs: 1, defaultConfig: { delay_ms: 2000 } },
  { type: "time_interval", category: "time", label: "Zeitintervall", description: "Mindestabstand (Cooldown) zwischen zwei Auslösungen.", inputs: 1, outputs: 1, defaultConfig: { interval_s: 60 } },
  { type: "time_clock", category: "time", label: "Uhrzeit", description: "Nur im gewählten Zeitfenster aktiv.", inputs: 1, outputs: 1, defaultConfig: { after_hhmm: "07:00", before_hhmm: "22:00" } },
  { type: "time_weekdays", category: "time", label: "Wochentage", description: "Nur an ausgewählten Wochentagen aktiv (0=So..6=Sa).", inputs: 1, outputs: 1, defaultConfig: { weekdays: [1, 2, 3, 4, 5] } },

  // Ausgänge
  { type: "out_device_on", category: "output", label: "Gerät einschalten", description: "Schaltet ein gewähltes Geräte-Bundle ein.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null } },
  { type: "out_device_off", category: "output", label: "Gerät ausschalten", description: "Schaltet ein gewähltes Geräte-Bundle aus.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null } },
  { type: "out_pin_set", category: "output", label: "Pin setzen (HIGH)", description: "Setzt einen Microcontroller-Pin auf HIGH oder PWM-Wert.", inputs: 1, outputs: 0, defaultConfig: { device_id: null, pin: null, value: 1 } },
  { type: "out_pin_reset", category: "output", label: "Pin zurücksetzen (LOW)", description: "Setzt einen Microcontroller-Pin auf LOW (0).", inputs: 1, outputs: 0, defaultConfig: { device_id: null, pin: null } },
  { type: "out_scene", category: "output", label: "Szene starten", description: "Aktiviert eine gespeicherte Szene.", inputs: 1, outputs: 0, defaultConfig: { scene_id: null } },
  { type: "out_automation", category: "output", label: "Automation starten", description: "Startet eine andere Automation (mit Schleifenschutz).", inputs: 1, outputs: 0, defaultConfig: { automation_id: null } },
  { type: "out_mqtt", category: "output", label: "MQTT-Nachricht senden", description: "Sendet eine Nachricht an ein MQTT-Topic.", inputs: 1, outputs: 0, defaultConfig: { topic: "home/action", payload: "1" } },
  { type: "out_set_value", category: "output", label: "Wert verändern", description: "Setzt Helligkeit, Farbe, Solltemperatur oder beliebigen Wert.", inputs: 1, outputs: 0, defaultConfig: { bundle_id: null, field: "brightness", value: 80 } },
];

const VALID_NODE_TYPES = new Set<string>(FLOW_NODE_CATALOG.map((d) => d.type));

export function getFlowNodeDef(type: string): FlowNodeDef | undefined {
  return FLOW_NODE_CATALOG.find((d) => d.type === type);
}

export interface FlowValidationIssue {
  level: "error" | "warning";
  nodeId?: string;
  message: string;
}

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
    nodes.push({
      id,
      type: type as FlowNodeType,
      label: String(obj.label || def.label).slice(0, 80),
      x: Number.isFinite(Number(obj.x)) ? Math.round(Number(obj.x)) : 80,
      y: Number.isFinite(Number(obj.y)) ? Math.round(Number(obj.y)) : 80,
      config: cfg,
    });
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
    const key = `${from}->${to}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    edges.push({
      id: String(obj.id || `e_${from}_${to}`).slice(0, 80),
      from,
      to,
      fromPort: obj.fromPort ? String(obj.fromPort).slice(0, 24) : "out",
      toPort: obj.toPort ? String(obj.toPort).slice(0, 24) : "in",
    });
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
    if (n.type === "out_device_on" || n.type === "out_device_off" || n.type === "out_set_value" || n.type === "in_sensor" || n.type === "in_device_state") {
      const bid = Number(n.config.bundle_id);
      if (!Number.isInteger(bid) || bid <= 0) {
        issues.push({ level: "warning", nodeId: n.id, message: `Bitte Geräte-Bundle für „${n.label}“ wählen.` });
      } else if (opts.validBundleIds && !opts.validBundleIds.has(bid)) {
        issues.push({ level: "error", nodeId: n.id, message: `Geräte-Bundle #${bid} existiert nicht.` });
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
  }

  const hasError = hasCycle || issues.some((i) => i.level === "error");
  return { ok: !hasError, nodes, edges, issues };
}

export interface FlowExecutionContext {
  triggerType: "manual" | "pin" | "sensor" | "device" | "mqtt" | "schedule";
  event?: {
    device_id?: number;
    bundle_id?: number;
    pin?: number;
    value?: unknown;
    prev_value?: unknown;
    edge?: string;
    metric?: string;
    topic?: string;
  };
  dryRun?: boolean;
  now?: Date;
  lastRunByNode?: Map<string, number>;
  readBundleValue: (bundleId: number) => Record<string, unknown> | null;
  readDeviceOnline: (deviceId: number) => boolean;
  readPinValue: (deviceId: number, pin: number) => unknown;
  executeBundle: (bundleId: number, value: Record<string, unknown>) => Promise<{ ok: boolean; message: string }>;
  setPin: (deviceId: number, pin: number, value: number | boolean) => Promise<{ ok: boolean; message: string }>;
  activateScene: (sceneId: number) => Promise<{ ok: boolean; message: string }>;
  triggerAutomation: (automationId: number) => Promise<{ ok: boolean; message: string }>;
  publishMqtt: (topic: string, payload: unknown) => Promise<{ ok: boolean; error?: string }>;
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
  error?: string;
}

function cmpVal(actual: unknown, op: string, target: unknown): boolean {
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
): Promise<{ ok: boolean; trace: FlowNodeTrace[]; executed_outputs: number; failed_outputs: number }> {
  const incomingEdges = new Map<string, FlowEdge[]>();
  for (const n of nodes) incomingEdges.set(n.id, []);
  for (const e of edges) {
    incomingEdges.get(e.to)?.push(e);
  }

  const ordered = topoSort(nodes, edges);
  const results = new Map<string, { active: boolean; value: unknown }>();
  const trace: FlowNodeTrace[] = [];
  const now = ctx.now || new Date();
  let executedOutputs = 0;
  let failedOutputs = 0;

  for (const node of ordered) {
    const t0 = Date.now();
    const inEdges = incomingEdges.get(node.id) || [];
    const inStates = inEdges.map((e) => results.get(e.from) || { active: false, value: null });
    const cfg = node.config || {};
    let active = false;
    let value: unknown = null;
    let ok = true;
    let message = "";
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
          const curVal = ctx.event && ctx.event.device_id === did && ctx.event.pin === pin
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
            else active = true; // change
          } else {
            // Passive read when combined with another trigger via AND/OR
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
        case "in_mqtt": {
          const expected = String(cfg.topic || "").trim();
          if (ctx.triggerType === "mqtt" && ctx.event?.topic) {
            const regex = new RegExp("^" + expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\+/g, "[^/]+").replace(/\\#/g, ".*") + "$");
            active = regex.test(ctx.event.topic);
            value = ctx.event.value;
            message = active ? `Topic getroffen: ${ctx.event.topic}` : "Anderes Topic";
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
        case "logic_xor": {
          const trueCount = inStates.filter((s) => s.active).length;
          active = trueCount === 1;
          value = active;
          message = `XOR → ${active ? "WAHR" : "FALSCH"}`;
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
        case "time_timer":
        case "time_delay": {
          const upstream = inStates.some((s) => s.active);
          if (!upstream) {
            active = false;
            message = "Übersprungen (Eingang inaktiv)";
          } else {
            const ms = node.type === "time_timer" ? Math.max(0, Math.min(300_000, Number(cfg.seconds || 0) * 1000)) : Math.max(0, Math.min(300_000, Number(cfg.delay_ms || 0)));
            if (!ctx.dryRun && ms > 0) {
              if (ctx.sleep) await ctx.sleep(ms);
              else await new Promise((r) => setTimeout(r, Math.min(ms, 5000)));
            }
            active = true;
            value = ms;
            message = `Verzögerung ${ms} ms`;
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
      }
    } catch (err) {
      ok = false;
      active = false;
      error = err instanceof Error ? err.message : String(err);
      message = error;
      failedOutputs += 1;
    }

    results.set(node.id, { active, value });
    trace.push({
      node_id: node.id,
      type: node.type,
      label: node.label,
      ok,
      active,
      value,
      message,
      duration_ms: Date.now() - t0,
      ...(error ? { error } : {}),
    });
  }

  return {
    ok: failedOutputs === 0,
    trace,
    executed_outputs: executedOutputs,
    failed_outputs: failedOutputs,
  };
}
