import { DomainEvent } from "./comms.js";
import { CONTROL } from "./bundles.js";
import { Store } from "./store.js";

export type TriggerType =
  | { type: "sensor_threshold"; bundle_id?: number; device_id?: number; metric?: string; op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq"; value: number | boolean }
  | { type: "event"; event_type: DomainEvent["type"]; device_id?: number; bundle_id?: number }
  | { type: "schedule"; time_hhmm: string; weekdays?: number[] } // weekdays 0=Sun..6=Sat
  | { type: "solar"; solar_event: "sunrise" | "sunset"; offset_min?: number };

export interface AutomationCondition {
  type: "bundle_state" | "time_window";
  bundle_id?: number;
  field?: string;
  op?: "eq" | "neq" | "gt" | "lt";
  value?: unknown;
  after_hhmm?: string;
  before_hhmm?: string;
}

export type AutomationAction =
  | { type: "bundle_control"; bundle_id: number; value: Record<string, unknown> }
  | { type: "scene_activate"; scene_id: number }
  | { type: "group_bulk"; group_id: number; on: boolean }
  | { type: "notify"; title: string; message: string; channel?: "all" | "push" | "telegram" | "email" }
  | { type: "mqtt_publish"; topic: string; payload: unknown };

export interface ParsedAutomation {
  id: number;
  name: string;
  enabled: boolean;
  trigger: TriggerType;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  cooldown_s: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ParsedScene {
  id: number;
  name: string;
  icon: string | null;
  description: string | null;
  actions: AutomationAction[];
  created_at: string;
  updated_at: string;
}

/**
 * Computes approximate UTC minutes from midnight for sunrise & sunset using NOAA solar equation.
 */
export function calculateSunTimesUtc(date: Date, latDeg: number, lonDeg: number): { sunriseUtcMin: number; sunsetUtcMin: number } {
  const startOfYear = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const diff = date.getTime() - startOfYear.getTime();
  const dayOfYear = Math.floor(diff / 86_400_000);
  const rad = Math.PI / 180;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1);

  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latRad = latDeg * rad;
  const cosHa = Math.max(
    -1,
    Math.min(1, Math.cos(90.833 * rad) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl)),
  );
  const haDeg = Math.acos(cosHa) / rad;

  const sunriseUtcMin = 720 - 4 * (lonDeg + haDeg) - eqtime;
  const sunsetUtcMin = 720 - 4 * (lonDeg - haDeg) - eqtime;
  return {
    sunriseUtcMin: ((sunriseUtcMin % 1440) + 1440) % 1440,
    sunsetUtcMin: ((sunsetUtcMin % 1440) + 1440) % 1440,
  };
}

export function formatUtcMinutesLocal(utcMin: number, referenceDate = new Date()): string {
  const dayStartUtc = Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate());
  const d = new Date(dayStartUtc + Math.round(utcMin) * 60_000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface AutomationDeps {
  store: Store;
  executeBundle: (bundleId: number, value: Record<string, unknown>) => Promise<{ ok: boolean; message: string }>;
  publishMqtt: (topic: string, payload: unknown) => Promise<{ ok: boolean; error?: string }>;
  sendNotification: (opts: { eventType: string; title: string; message: string; channel?: "all" | "push" | "telegram" | "email" }) => Promise<void>;
}

function compareValue(actual: unknown, op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq", target: number | boolean): boolean {
  if (op === "eq") return actual === target || Number(actual) === Number(target);
  if (op === "neq") return actual !== target && Number(actual) !== Number(target);
  const a = typeof actual === "boolean" ? (actual ? 1 : 0) : Number(actual);
  const b = typeof target === "boolean" ? (target ? 1 : 0) : Number(target);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  switch (op) {
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
  }
}

export class AutomationEngine {
  private scheduleTimer: NodeJS.Timeout | null = null;
  private lastScheduleMinuteKey = "";

  constructor(private readonly deps: AutomationDeps) {}

  public start() {
    this.stop();
    this.scheduleTimer = setInterval(() => {
      void this.tickSchedules(new Date());
    }, 30_000);
    this.scheduleTimer.unref?.();
  }

  public stop() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
  }

  public parseAutomationRow(row: ReturnType<Store["db"]["listAutomations"]>[number]): ParsedAutomation {
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      trigger: JSON.parse(row.trigger_json) as TriggerType,
      conditions: JSON.parse(row.conditions_json || "[]") as AutomationCondition[],
      actions: JSON.parse(row.actions_json || "[]") as AutomationAction[],
      cooldown_s: row.cooldown_s,
      last_triggered_at: row.last_triggered_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public parseSceneRow(row: ReturnType<Store["db"]["listScenes"]>[number]): ParsedScene {
    return {
      id: row.id,
      name: row.name,
      icon: row.icon,
      description: row.description,
      actions: JSON.parse(row.actions_json || "[]") as AutomationAction[],
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public listAutomations(): ParsedAutomation[] {
    return this.deps.store.db.listAutomations().map((r) => this.parseAutomationRow(r));
  }

  public listScenes(): ParsedScene[] {
    return this.deps.store.db.listScenes().map((r) => this.parseSceneRow(r));
  }

  public getSolarInfo(date = new Date()) {
    const lat = Number(this.deps.store.settings.get("location_lat") || 52.52);
    const lon = Number(this.deps.store.settings.get("location_lon") || 13.405);
    const { sunriseUtcMin, sunsetUtcMin } = calculateSunTimesUtc(date, lat, lon);
    return {
      lat,
      lon,
      sunrise_hhmm: formatUtcMinutesLocal(sunriseUtcMin, date),
      sunset_hhmm: formatUtcMinutesLocal(sunsetUtcMin, date),
    };
  }

  private checkConditions(conditions: AutomationCondition[], now: Date): boolean {
    const hhmmNow = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    for (const cond of conditions) {
      if (cond.type === "bundle_state" && cond.bundle_id !== undefined) {
        const b = this.deps.store.bundles.get(Number(cond.bundle_id));
        if (!b) return false;
        const field = cond.field || "on";
        const val = (b.state as Record<string, unknown>)[field];
        const op = cond.op || "eq";
        if (op === "eq" && val !== cond.value) return false;
        if (op === "neq" && val === cond.value) return false;
        if (op === "gt" && !(Number(val) > Number(cond.value))) return false;
        if (op === "lt" && !(Number(val) < Number(cond.value))) return false;
      } else if (cond.type === "time_window") {
        if (cond.after_hhmm && hhmmNow < cond.after_hhmm) return false;
        if (cond.before_hhmm && hhmmNow > cond.before_hhmm) return false;
      }
    }
    return true;
  }

  public async runActions(actions: AutomationAction[]): Promise<{ ok: boolean; summary: string[] }> {
    const summary: string[] = [];
    let allOk = true;
    for (const act of actions) {
      if (act.type === "bundle_control") {
        const res = await this.deps.executeBundle(act.bundle_id, act.value || {});
        if (!res.ok) allOk = false;
        summary.push(`Bundle #${act.bundle_id}: ${res.ok ? "OK" : res.message}`);
      } else if (act.type === "scene_activate") {
        const res = await this.activateScene(act.scene_id);
        if (!res.ok) allOk = false;
        summary.push(`Szene #${act.scene_id}: ${res.ok ? "aktiviert" : res.summary.join(", ")}`);
      } else if (act.type === "group_bulk") {
        const bundles = this.deps.store.bundlesForGroup(act.group_id).filter((b) => CONTROL.has(b.type));
        for (const b of bundles) {
          const r = await this.deps.executeBundle(b.id, { on: act.on });
          if (!r.ok) allOk = false;
        }
        summary.push(`Gruppe #${act.group_id} -> ${act.on ? "Ein" : "Aus"} (${bundles.length} Ziele)`);
      } else if (act.type === "notify") {
        await this.deps.sendNotification({
          eventType: "automation",
          title: act.title || "Smarthome-Automation",
          message: act.message || "Regel ausgelöst.",
          channel: act.channel || "all",
        });
        summary.push(`Benachrichtigung: ${act.title}`);
      } else if (act.type === "mqtt_publish") {
        const r = await this.deps.publishMqtt(act.topic, act.payload);
        if (!r.ok) allOk = false;
        summary.push(`MQTT ${act.topic}: ${r.ok ? "gesendet" : r.error}`);
      }
    }
    return { ok: allOk, summary };
  }

  public async activateScene(sceneId: number): Promise<{ ok: boolean; summary: string[] }> {
    const row = this.deps.store.db.getScene(sceneId);
    if (!row) return { ok: false, summary: ["Szene nicht gefunden."] };
    const scene = this.parseSceneRow(row);
    return this.runActions(scene.actions);
  }

  public async triggerAutomationNow(id: number, reason = "Manuell gestartet"): Promise<{ ok: boolean; summary: string[] }> {
    const row = this.deps.store.db.getAutomation(id);
    if (!row) return { ok: false, summary: ["Automation nicht gefunden."] };
    const auto = this.parseAutomationRow(row);
    const res = await this.runActions(auto.actions);
    const nowIso = new Date().toISOString();
    this.deps.store.db.updateAutomation(id, { last_triggered_at: nowIso });
    this.deps.store.db.recordAutomationRun(id, res.ok ? "ok" : "error", `${reason}: ${res.summary.join(" | ")}`);
    return res;
  }

  private withinCooldown(auto: ParsedAutomation, nowMs: number): boolean {
    if (!auto.last_triggered_at || auto.cooldown_s <= 0) return false;
    const prevMs = Date.parse(auto.last_triggered_at);
    return Number.isFinite(prevMs) && nowMs - prevMs < auto.cooldown_s * 1000;
  }

  public async handleDomainEvent(event: DomainEvent): Promise<void> {
    const now = new Date();
    const nowMs = now.getTime();
    const autos = this.listAutomations();

    for (const auto of autos) {
      if (!auto.enabled) continue;
      if (this.withinCooldown(auto, nowMs)) continue;

      let matched = false;
      const trig = auto.trigger;

      if (trig.type === "event") {
        if (
          trig.event_type === event.type &&
          (trig.device_id === undefined || trig.device_id === event.device_id) &&
          (trig.bundle_id === undefined || trig.bundle_id === event.bundle_id)
        ) {
          matched = true;
        }
      } else if (trig.type === "sensor_threshold" && event.type === "sensor.reading") {
        const bundleOk = trig.bundle_id === undefined || trig.bundle_id === event.bundle_id;
        const devOk = trig.device_id === undefined || trig.device_id === event.device_id;
        const metricOk = !trig.metric || trig.metric === event.metric;
        if (bundleOk && devOk && metricOk && compareValue(event.value, trig.op, trig.value)) {
          matched = true;
        }
      }

      if (!matched) continue;
      if (!this.checkConditions(auto.conditions, now)) continue;

      await this.triggerAutomationNow(auto.id, `Ereignis ${event.type}`);
    }
  }

  public async tickSchedules(now: Date): Promise<void> {
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;
    if (minuteKey === this.lastScheduleMinuteKey) return;
    this.lastScheduleMinuteKey = minuteKey;

    const hhmmNow = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const weekday = now.getDay();
    const lat = Number(this.deps.store.settings.get("location_lat") || 52.52);
    const lon = Number(this.deps.store.settings.get("location_lon") || 13.405);
    const sun = calculateSunTimesUtc(now, lat, lon);

    for (const auto of this.listAutomations()) {
      if (!auto.enabled) continue;
      if (this.withinCooldown(auto, now.getTime())) continue;
      const trig = auto.trigger;
      let matched = false;

      if (trig.type === "schedule") {
        const dayOk = !trig.weekdays || trig.weekdays.length === 0 || trig.weekdays.includes(weekday);
        if (dayOk && trig.time_hhmm === hhmmNow) {
          matched = true;
        }
      } else if (trig.type === "solar") {
        const baseMin = trig.solar_event === "sunrise" ? sun.sunriseUtcMin : sun.sunsetUtcMin;
        const targetHhmm = formatUtcMinutesLocal(baseMin + (trig.offset_min || 0), now);
        if (targetHhmm === hhmmNow) {
          matched = true;
        }
      }

      if (!matched) continue;
      if (!this.checkConditions(auto.conditions, now)) continue;
      await this.triggerAutomationNow(auto.id, trig.type === "solar" ? `Solar (${trig.solar_event})` : `Zeitplan ${hhmmNow}`);
    }
  }
}
