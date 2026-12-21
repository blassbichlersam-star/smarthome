import { DomainEvent } from "./comms.js";
import { CONTROL, filterPayloadForBundle, normalizeColorHex } from "./bundles.js";
import { Store } from "./store.js";

export type TriggerType =
  | { type: "sensor_threshold"; bundle_id?: number; device_id?: number; metric?: string; op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq"; value: number | boolean }
  | { type: "event"; event_type: DomainEvent["type"]; device_id?: number; bundle_id?: number }
  | { type: "pin_trigger"; device_id: number; pin: number; mode: "high" | "low" | "change" | "rising" | "falling" | "analog_threshold"; op?: "gt" | "gte" | "lt" | "lte" | "eq" | "neq"; value?: number }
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

export type ExecutionMode = "sequential" | "parallel";

export type AutomationAction =
  | { type: "bundle_control"; bundle_id: number; value: Record<string, unknown> }
  | { type: "scene_activate"; scene_id: number }
  | { type: "group_bulk"; group_id: number; on?: boolean; value?: Record<string, unknown> }
  | { type: "notify"; title: string; message: string; channel?: "all" | "push" | "telegram" | "email" }
  | { type: "mqtt_publish"; topic: string; payload: unknown }
  | { type: "delay"; delay_ms: number }
  | { type: "parallel"; actions: AutomationAction[] };

export interface AutomationStepResult {
  index: number;
  type: AutomationAction["type"];
  label: string;
  ok: boolean;
  skipped?: boolean;
  duration_ms: number;
  message: string;
  error?: string;
  sub_steps?: AutomationStepResult[];
}

export interface AutomationRunResult {
  ok: boolean;
  status: "ok" | "partial" | "error";
  summary: string[];
  steps: AutomationStepResult[];
  skipped?: boolean;
}

export interface ParsedAutomation {
  id: number;
  name: string;
  enabled: boolean;
  trigger: TriggerType;
  conditions: AutomationCondition[];
  actions: AutomationAction[];
  execution_mode: ExecutionMode;
  stop_on_error: boolean;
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

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function isValidIanaTimeZone(tz: string): boolean {
  const cleaned = tz.trim();
  if (!cleaned || cleaned.length > 80) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: cleaned }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getDefaultTimeZone(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz && isValidIanaTimeZone(tz) ? tz : "UTC";
}

export function getClockPartsInTimeZone(
  date: Date,
  timeZone?: string,
): { year: number; month: number; day: number; hour: number; minute: number; hhmm: string; weekday: number } {
  const tz = timeZone && isValidIanaTimeZone(timeZone) ? timeZone : getDefaultTimeZone();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = Number(map.year || date.getUTCFullYear());
  const month = Number(map.month || date.getUTCMonth() + 1);
  const day = Number(map.day || date.getUTCDate());
  let hour = Number(map.hour ?? 0);
  if (hour === 24) hour = 0;
  const minute = Number(map.minute ?? 0);
  const weekday = WEEKDAY_MAP[map.weekday || ""] ?? date.getUTCDay();
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { year, month, day, hour, minute, hhmm, weekday };
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function isWithinTimeWindow(hhmmNow: string, after_hhmm?: string, before_hhmm?: string): boolean {
  const nowMin = hhmmToMinutes(hhmmNow);
  const hasAfter = typeof after_hhmm === "string" && HHMM_RE.test(after_hhmm);
  const hasBefore = typeof before_hhmm === "string" && HHMM_RE.test(before_hhmm);
  if (hasAfter && hasBefore) {
    const afterMin = hhmmToMinutes(after_hhmm!);
    const beforeMin = hhmmToMinutes(before_hhmm!);
    if (afterMin <= beforeMin) {
      return nowMin >= afterMin && nowMin <= beforeMin;
    }
    // Midnight-crossing window (e.g. 22:00 .. 06:00)
    return nowMin >= afterMin || nowMin <= beforeMin;
  }
  if (hasAfter) return nowMin >= hhmmToMinutes(after_hhmm!);
  if (hasBefore) return nowMin <= hhmmToMinutes(before_hhmm!);
  return true;
}

function computeRawSunMinutesFromUtcMidnight(dayOfYear: number, latDeg: number, lonDeg: number): { rawSunriseMin: number; rawSunsetMin: number } {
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

  return {
    rawSunriseMin: 720 - 4 * (lonDeg + haDeg) - eqtime,
    rawSunsetMin: 720 - 4 * (lonDeg - haDeg) - eqtime,
  };
}

/**
 * Computes approximate UTC minutes from midnight for sunrise & sunset using NOAA solar equation.
 */
export function calculateSunTimesUtc(date: Date, latDeg: number, lonDeg: number): { sunriseUtcMin: number; sunsetUtcMin: number } {
  const startOfYear = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const diff = date.getTime() - startOfYear.getTime();
  const dayOfYear = Math.floor(diff / 86_400_000);
  const { rawSunriseMin, rawSunsetMin } = computeRawSunMinutesFromUtcMidnight(dayOfYear, latDeg, lonDeg);
  return {
    sunriseUtcMin: ((rawSunriseMin % 1440) + 1440) % 1440,
    sunsetUtcMin: ((rawSunsetMin % 1440) + 1440) % 1440,
  };
}

export function calculateSolarInstants(
  localYear: number,
  localMonth: number,
  localDay: number,
  latDeg: number,
  lonDeg: number,
): { sunrise: Date; sunset: Date } {
  const dayStartUtcMs = Date.UTC(localYear, localMonth - 1, localDay);
  const startOfYearMs = Date.UTC(localYear, 0, 0);
  const dayOfYear = Math.floor((dayStartUtcMs - startOfYearMs) / 86_400_000);
  const { rawSunriseMin, rawSunsetMin } = computeRawSunMinutesFromUtcMidnight(dayOfYear, latDeg, lonDeg);
  return {
    sunrise: new Date(dayStartUtcMs + Math.round(rawSunriseMin) * 60_000),
    sunset: new Date(dayStartUtcMs + Math.round(rawSunsetMin) * 60_000),
  };
}

export function formatUtcMinutesLocal(utcMin: number, referenceDate = new Date(), timeZone?: string): string {
  const dayStartUtc = Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate());
  const d = new Date(dayStartUtc + Math.round(utcMin) * 60_000);
  return getClockPartsInTimeZone(d, timeZone).hhmm;
}

export interface AutomationDeps {
  store: Store;
  executeBundle: (bundleId: number, value: Record<string, unknown>) => Promise<{ ok: boolean; message: string }>;
  publishMqtt: (topic: string, payload: unknown) => Promise<{ ok: boolean; error?: string }>;
  sendNotification: (opts: { eventType: string; title: string; message: string; channel?: "all" | "push" | "telegram" | "email" }) => Promise<void>;
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALID_THRESHOLD_OPS = new Set(["gt", "gte", "lt", "lte", "eq", "neq"]);
const VALID_COND_OPS = new Set(["eq", "neq", "gt", "lt"]);
const VALID_NOTIFY_CHANNELS = new Set(["all", "push", "telegram", "email"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function toBooleanStrict(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === "1" || v === "true") return true;
  if (v === 0 || v === "0" || v === "false") return false;
  return null;
}

function toFiniteNumberStrict(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function compareValue(actual: unknown, op: "gt" | "gte" | "lt" | "lte" | "eq" | "neq", target: number | boolean): boolean {
  if (actual === null || actual === undefined || typeof actual === "object") return false;
  if (typeof actual === "string" && actual.trim() === "") return false;

  if (typeof target === "boolean") {
    const av = toBooleanStrict(actual);
    if (av === null) return false;
    if (op === "eq") return av === target;
    if (op === "neq") return av !== target;
    return false;
  }

  if (typeof target !== "number" || !Number.isFinite(target)) return false;

  if (typeof actual === "boolean") {
    // Allow numeric 0/1 matching only for equality operators, never for ordered thresholds or empty/null
    if (op === "eq" && (target === 0 || target === 1)) return (actual ? 1 : 0) === target;
    if (op === "neq" && (target === 0 || target === 1)) return (actual ? 1 : 0) !== target;
    return false;
  }

  const a = toFiniteNumberStrict(actual);
  if (a === null) return false;

  switch (op) {
    case "eq":
      return a === target;
    case "neq":
      return a !== target;
    case "gt":
      return a > target;
    case "gte":
      return a >= target;
    case "lt":
      return a < target;
    case "lte":
      return a <= target;
  }
}

export function validateTrigger(raw: unknown): { ok: true; trigger: TriggerType } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "Trigger muss ein Objekt sein." };
  const t = raw.type;
  if (t === "sensor_threshold") {
    if (raw.bundle_id !== undefined && !isPositiveInt(raw.bundle_id)) {
      return { ok: false, error: "Ungültige bundle_id im Sensor-Trigger." };
    }
    if (raw.device_id !== undefined && !isPositiveInt(raw.device_id)) {
      return { ok: false, error: "Ungültige device_id im Sensor-Trigger." };
    }
    if (raw.metric !== undefined && (typeof raw.metric !== "string" || raw.metric.trim().length === 0 || raw.metric.length > 64)) {
      return { ok: false, error: "Ungültige Metrik im Sensor-Trigger." };
    }
    if (typeof raw.op !== "string" || !VALID_THRESHOLD_OPS.has(raw.op)) {
      return { ok: false, error: "Ungültiger Vergleichsoperator im Sensor-Trigger." };
    }
    const valOk =
      typeof raw.value === "boolean" || (typeof raw.value === "number" && Number.isFinite(raw.value));
    if (!valOk) {
      return { ok: false, error: "Schwellenwert muss eine gültige Zahl oder ein Wahrheitswert sein." };
    }
    return {
      ok: true,
      trigger: {
        type: "sensor_threshold",
        ...(raw.bundle_id !== undefined ? { bundle_id: raw.bundle_id } : {}),
        ...(raw.device_id !== undefined ? { device_id: raw.device_id } : {}),
        ...(typeof raw.metric === "string" && raw.metric.trim() ? { metric: raw.metric.trim() } : {}),
        op: raw.op as TriggerType & { type: "sensor_threshold" } extends { op: infer O } ? O : never,
        value: raw.value as number | boolean,
      },
    };
  }
  if (t === "event") {
    if (typeof raw.event_type !== "string" || !raw.event_type.trim() || raw.event_type.length > 64) {
      return { ok: false, error: "Ungültiger event_type im Ereignis-Trigger." };
    }
    if (raw.bundle_id !== undefined && !isPositiveInt(raw.bundle_id)) {
      return { ok: false, error: "Ungültige bundle_id im Ereignis-Trigger." };
    }
    if (raw.device_id !== undefined && !isPositiveInt(raw.device_id)) {
      return { ok: false, error: "Ungültige device_id im Ereignis-Trigger." };
    }
    return {
      ok: true,
      trigger: {
        type: "event",
        event_type: raw.event_type.trim() as DomainEvent["type"],
        ...(raw.bundle_id !== undefined ? { bundle_id: raw.bundle_id } : {}),
        ...(raw.device_id !== undefined ? { device_id: raw.device_id } : {}),
      },
    };
  }
  if (t === "schedule") {
    if (typeof raw.time_hhmm !== "string" || !HHMM_RE.test(raw.time_hhmm)) {
      return { ok: false, error: "Zeitplan benötigt gültiges HH:MM-Format (00:00–23:59)." };
    }
    let weekdays: number[] | undefined;
    if (raw.weekdays !== undefined) {
      if (!Array.isArray(raw.weekdays) || raw.weekdays.some((d) => !Number.isInteger(d) || Number(d) < 0 || Number(d) > 6)) {
        return { ok: false, error: "Wochentage müssen Ganzzahlen von 0 bis 6 sein." };
      }
      weekdays = Array.from(new Set(raw.weekdays.map(Number)));
    }
    return {
      ok: true,
      trigger: { type: "schedule", time_hhmm: raw.time_hhmm, ...(weekdays ? { weekdays } : {}) },
    };
  }
  if (t === "solar") {
    if (raw.solar_event !== "sunrise" && raw.solar_event !== "sunset") {
      return { ok: false, error: "Solar-Trigger benötigt 'sunrise' oder 'sunset'." };
    }
    let offsetMin: number | undefined;
    if (raw.offset_min !== undefined) {
      if (typeof raw.offset_min !== "number" || !Number.isFinite(raw.offset_min) || raw.offset_min < -720 || raw.offset_min > 720) {
        return { ok: false, error: "Solar-Offset muss zwischen -720 und 720 Minuten liegen." };
      }
      offsetMin = Math.round(raw.offset_min);
    }
    return {
      ok: true,
      trigger: { type: "solar", solar_event: raw.solar_event, ...(offsetMin !== undefined ? { offset_min: offsetMin } : {}) },
    };
  }
  if (t === "pin_trigger") {
    if (!isPositiveInt(raw.device_id)) {
      return { ok: false, error: "Pin-Trigger benötigt eine gültige Microcontroller-ID (device_id)." };
    }
    const pinNum = Number(raw.pin);
    if (!Number.isInteger(pinNum) || pinNum < 0 || pinNum > 200) {
      return { ok: false, error: "Pin-Trigger benötigt eine gültige Pin-Nummer (0–200)." };
    }
    const mode = String(raw.mode || "");
    const validModes = new Set(["high", "low", "change", "rising", "falling", "analog_threshold"]);
    if (!validModes.has(mode)) {
      return { ok: false, error: "Ungültiger Pin-Trigger-Modus." };
    }
    if (mode === "analog_threshold") {
      if (typeof raw.op !== "string" || !VALID_THRESHOLD_OPS.has(raw.op)) {
        return { ok: false, error: "Ungültiger Vergleichsoperator für Analog-Grenzwert." };
      }
      if (typeof raw.value !== "number" || !Number.isFinite(raw.value)) {
        return { ok: false, error: "Analog-Grenzwert muss eine Zahl sein." };
      }
      return {
        ok: true,
        trigger: {
          type: "pin_trigger",
          device_id: raw.device_id,
          pin: pinNum,
          mode: "analog_threshold",
          op: raw.op as "gt" | "gte" | "lt" | "lte" | "eq" | "neq",
          value: raw.value,
        },
      };
    }
    return {
      ok: true,
      trigger: {
        type: "pin_trigger",
        device_id: raw.device_id,
        pin: pinNum,
        mode: mode as "high" | "low" | "change" | "rising" | "falling",
      },
    };
  }
  return { ok: false, error: "Unbekannter Trigger-Typ." };
}

export function validateConditions(raw: unknown): { ok: true; conditions: AutomationCondition[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Bedingungen müssen ein Array sein." };
  if (raw.length > 25) return { ok: false, error: "Maximal 25 Bedingungen pro Regel erlaubt." };
  const out: AutomationCondition[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) return { ok: false, error: "Jede Bedingung muss ein Objekt sein." };
    if (item.type === "bundle_state") {
      if (!isPositiveInt(item.bundle_id)) {
        return { ok: false, error: "bundle_state-Bedingung benötigt gültige bundle_id." };
      }
      if (item.op !== undefined && (typeof item.op !== "string" || !VALID_COND_OPS.has(item.op))) {
        return { ok: false, error: "Ungültiger Operator in bundle_state-Bedingung." };
      }
      if (item.field !== undefined && (typeof item.field !== "string" || !item.field.trim() || item.field.length > 64)) {
        return { ok: false, error: "Ungültiges Feld in bundle_state-Bedingung." };
      }
      out.push({
        type: "bundle_state",
        bundle_id: item.bundle_id,
        ...(typeof item.field === "string" && item.field.trim() ? { field: item.field.trim() } : {}),
        ...(typeof item.op === "string" ? { op: item.op as AutomationCondition["op"] } : {}),
        ...(item.value !== undefined ? { value: item.value } : {}),
      });
    } else if (item.type === "time_window") {
      if (item.after_hhmm !== undefined && (typeof item.after_hhmm !== "string" || !HHMM_RE.test(item.after_hhmm))) {
        return { ok: false, error: "after_hhmm muss im Format HH:MM vorliegen." };
      }
      if (item.before_hhmm !== undefined && (typeof item.before_hhmm !== "string" || !HHMM_RE.test(item.before_hhmm))) {
        return { ok: false, error: "before_hhmm muss im Format HH:MM vorliegen." };
      }
      out.push({
        type: "time_window",
        ...(typeof item.after_hhmm === "string" ? { after_hhmm: item.after_hhmm } : {}),
        ...(typeof item.before_hhmm === "string" ? { before_hhmm: item.before_hhmm } : {}),
      });
    } else {
      return { ok: false, error: "Unbekannter Bedingungstyp." };
    }
  }
  return { ok: true, conditions: out };
}

export const MAX_ACTIONS_PER_RULE = 50;
export const MAX_PARALLEL_SUB_ACTIONS = 20;
export const MAX_DELAY_MS = 300_000;

export function normalizeLegacyActions(raw: unknown): AutomationAction[] {
  if (Array.isArray(raw)) return raw as AutomationAction[];
  if (isPlainObject(raw) && typeof raw.type === "string") {
    return [raw as unknown as AutomationAction];
  }
  return [];
}

function validateActionsInternal(
  raw: unknown,
  allowParallel: boolean,
  maxItems: number,
): { ok: true; actions: AutomationAction[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Aktionen müssen ein Array sein." };
  if (raw.length > maxItems) return { ok: false, error: `Maximal ${maxItems} Aktionen erlaubt.` };
  const out: AutomationAction[] = [];
  for (const act of raw) {
    if (!isPlainObject(act)) return { ok: false, error: "Jede Aktion muss ein Objekt sein." };
    if (act.type === "bundle_control") {
      if (!isPositiveInt(act.bundle_id)) {
        return { ok: false, error: "bundle_control benötigt eine gültige bundle_id." };
      }
      if (!isPlainObject(act.value) || Object.keys(act.value).length === 0) {
        return { ok: false, error: "bundle_control benötigt ein nicht-leeres value-Objekt." };
      }
      const normalizedVal: Record<string, unknown> = { ...act.value };
      if (normalizedVal.color !== undefined) {
        const hex = normalizeColorHex(normalizedVal.color);
        if (!hex) {
          return { ok: false, error: "Ungültige Farbe in bundle_control (erwartet #rrggbb oder { r, g, b })." };
        }
        normalizedVal.color = hex;
      }
      if (normalizedVal.transition_ms !== undefined) {
        const tr = Number(normalizedVal.transition_ms);
        if (!Number.isFinite(tr) || tr < 0 || tr > 30000) {
          return { ok: false, error: "transition_ms muss zwischen 0 und 30000 ms liegen." };
        }
        normalizedVal.transition_ms = Math.round(tr);
      }
      if (normalizedVal.effect !== undefined) {
        if (typeof normalizedVal.effect !== "string" || !/^[a-z0-9_-]{1,32}$/i.test(normalizedVal.effect.trim())) {
          return { ok: false, error: "Ungültiger Effektname in bundle_control." };
        }
        normalizedVal.effect = normalizedVal.effect.trim().toLowerCase();
      }
      out.push({ type: "bundle_control", bundle_id: act.bundle_id, value: normalizedVal });
    } else if (act.type === "scene_activate") {
      if (!isPositiveInt(act.scene_id)) {
        return { ok: false, error: "scene_activate benötigt eine gültige scene_id." };
      }
      out.push({ type: "scene_activate", scene_id: act.scene_id });
    } else if (act.type === "group_bulk") {
      if (!isPositiveInt(act.group_id)) {
        return { ok: false, error: "group_bulk benötigt eine gültige group_id." };
      }
      const hasOn = typeof act.on === "boolean";
      const hasValue = isPlainObject(act.value) && Object.keys(act.value).length > 0;
      if (!hasOn && !hasValue) {
        return { ok: false, error: "group_bulk benötigt boolean 'on' oder ein value-Objekt." };
      }
      const mergedVal: Record<string, unknown> = hasValue ? { ...(act.value as Record<string, unknown>) } : {};
      if (hasOn && mergedVal.on === undefined) mergedVal.on = act.on;
      if (mergedVal.color !== undefined) {
        const hex = normalizeColorHex(mergedVal.color);
        if (!hex) {
          return { ok: false, error: "Ungültige Farbe in group_bulk (erwartet #rrggbb oder { r, g, b })." };
        }
        mergedVal.color = hex;
      }
      if (mergedVal.transition_ms !== undefined) {
        const tr = Number(mergedVal.transition_ms);
        if (!Number.isFinite(tr) || tr < 0 || tr > 30000) {
          return { ok: false, error: "transition_ms muss zwischen 0 und 30000 ms liegen." };
        }
        mergedVal.transition_ms = Math.round(tr);
      }
      if (mergedVal.effect !== undefined) {
        if (typeof mergedVal.effect !== "string" || !/^[a-z0-9_-]{1,32}$/i.test(mergedVal.effect.trim())) {
          return { ok: false, error: "Ungültiger Effektname in group_bulk." };
        }
        mergedVal.effect = mergedVal.effect.trim().toLowerCase();
      }
      out.push({
        type: "group_bulk",
        group_id: act.group_id,
        ...(typeof mergedVal.on === "boolean" ? { on: mergedVal.on } : {}),
        value: mergedVal,
      });
    } else if (act.type === "notify") {
      const title = typeof act.title === "string" ? act.title.trim().slice(0, 120) : "";
      const message = typeof act.message === "string" ? act.message.trim().slice(0, 1000) : "";
      if (!title && !message) {
        return { ok: false, error: "notify benötigt Titel oder Nachricht." };
      }
      if (act.channel !== undefined && (typeof act.channel !== "string" || !VALID_NOTIFY_CHANNELS.has(act.channel))) {
        return { ok: false, error: "Ungültiger Benachrichtigungskanal." };
      }
      out.push({
        type: "notify",
        title: title || "Smarthome-Automation",
        message: message || "Regel ausgelöst.",
        ...(typeof act.channel === "string" ? { channel: act.channel as "all" | "push" | "telegram" | "email" } : {}),
      });
    } else if (act.type === "mqtt_publish") {
      const topic = typeof act.topic === "string" ? act.topic.trim() : "";
      if (!topic || topic.length > 256 || topic.includes("+") || topic.includes("#") || /[\r\n\0]/.test(topic)) {
        return { ok: false, error: "Ungültiges MQTT-Publish-Topic." };
      }
      out.push({ type: "mqtt_publish", topic, payload: act.payload ?? "" });
    } else if (act.type === "delay") {
      const ms = Number(act.delay_ms);
      if (!Number.isFinite(ms) || ms < 0 || ms > MAX_DELAY_MS) {
        return { ok: false, error: `delay_ms muss zwischen 0 und ${MAX_DELAY_MS} ms liegen.` };
      }
      out.push({ type: "delay", delay_ms: Math.round(ms) });
    } else if (act.type === "parallel") {
      if (!allowParallel) {
        return { ok: false, error: "Verschachtelte parallel-Blöcke sind nicht erlaubt." };
      }
      if (!Array.isArray(act.actions) || act.actions.length === 0) {
        return { ok: false, error: "parallel-Block benötigt mindestens eine Aktion." };
      }
      const sub = validateActionsInternal(act.actions, false, MAX_PARALLEL_SUB_ACTIONS);
      if (!sub.ok) return sub;
      out.push({ type: "parallel", actions: sub.actions });
    } else {
      return { ok: false, error: "Unbekannter Aktionstyp." };
    }
  }
  return { ok: true, actions: out };
}

export function validateActions(raw: unknown): { ok: true; actions: AutomationAction[] } | { ok: false; error: string } {
  return validateActionsInternal(raw, true, MAX_ACTIONS_PER_RULE);
}

function collectSceneRefs(actions: AutomationAction[]): number[] {
  const refs: number[] = [];
  for (const act of actions) {
    if (act.type === "scene_activate") refs.push(act.scene_id);
    else if (act.type === "parallel" && Array.isArray(act.actions)) {
      refs.push(...collectSceneRefs(act.actions));
    }
  }
  return refs;
}

function sumExplicitDelayMs(actions: AutomationAction[]): number {
  let total = 0;
  for (const act of actions) {
    if (act.type === "delay") {
      total += Math.max(0, Math.min(MAX_DELAY_MS, Number(act.delay_ms) || 0));
    } else if (act.type === "parallel" && Array.isArray(act.actions)) {
      let maxBranch = 0;
      for (const sub of act.actions) {
        if (sub.type === "delay") {
          maxBranch = Math.max(maxBranch, Math.max(0, Math.min(MAX_DELAY_MS, Number(sub.delay_ms) || 0)));
        }
      }
      total += maxBranch;
    }
  }
  return total;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  const clamped = Math.max(0, Math.round(ms));
  if (clamped <= 0) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, clamped);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function describeActionValue(val: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof val.on === "boolean") parts.push(val.on ? "Ein" : "Aus");
  if (val.brightness !== undefined) parts.push(`${val.brightness}%`);
  if (val.color) parts.push(String(val.color));
  if (val.white !== undefined) parts.push(`Weiß ${val.white}%`);
  if (val.effect) parts.push(`Effekt ${val.effect}`);
  if (val.target_temp !== undefined) parts.push(`${val.target_temp}°C`);
  if (val.position !== undefined) parts.push(`Pos ${val.position}%`);
  if (val.speed !== undefined) parts.push(`Stufe ${val.speed}%`);
  if (val.volume !== undefined) parts.push(`Vol ${val.volume}%`);
  if (typeof val.locked === "boolean") parts.push(val.locked ? "Verriegelt" : "Entriegelt");
  if (typeof val.armed === "boolean") parts.push(val.armed ? "Scharf" : "Unscharf");
  if (val.mode) parts.push(`Modus ${val.mode}`);
  return parts.length ? parts.join(" · ") : Object.keys(val).join(", ") || "Aktion";
}

export class AutomationEngine {
  private scheduleTimer: NodeJS.Timeout | null = null;
  private lastScheduleMinuteKey = "";
  private firedScheduleSlots = new Set<string>();
  private ticking = false;
  private runningAutomationIds = new Set<number>();
  private abortController = new AbortController();

  constructor(private readonly deps: AutomationDeps) {}

  public start() {
    this.stop();
    this.abortController = new AbortController();
    this.scheduleTimer = setInterval(() => {
      if (this.ticking) return;
      this.ticking = true;
      this.tickSchedules(new Date())
        .catch((err) => {
          console.error("[Automation] Fehler im Zeitplan-Tick:", err);
        })
        .finally(() => {
          this.ticking = false;
        });
    }, 30_000);
    this.scheduleTimer.unref?.();
  }

  public stop() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    this.abortController.abort();
  }

  public parseAutomationRow(row: ReturnType<Store["db"]["listAutomations"]>[number]): ParsedAutomation {
    const rawActions = row.actions_json ? JSON.parse(row.actions_json) : [];
    const actions = normalizeLegacyActions(rawActions);
    const rawConds = row.conditions_json ? JSON.parse(row.conditions_json) : [];
    const conditions = Array.isArray(rawConds) ? (rawConds as AutomationCondition[]) : [];
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      trigger: JSON.parse(row.trigger_json) as TriggerType,
      conditions,
      actions,
      execution_mode: row.execution_mode === "parallel" ? "parallel" : "sequential",
      stop_on_error: Boolean(row.stop_on_error),
      cooldown_s: row.cooldown_s,
      last_triggered_at: row.last_triggered_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public parseSceneRow(row: ReturnType<Store["db"]["listScenes"]>[number]): ParsedScene {
    const rawActions = row.actions_json ? JSON.parse(row.actions_json) : [];
    return {
      id: row.id,
      name: row.name,
      icon: row.icon,
      description: row.description,
      actions: normalizeLegacyActions(rawActions),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  public listAutomations(): ParsedAutomation[] {
    const out: ParsedAutomation[] = [];
    for (const row of this.deps.store.db.listAutomations()) {
      try {
        out.push(this.parseAutomationRow(row));
      } catch (err) {
        console.error(`[Automation] Ungültige Automationsregel #${row.id}:`, err);
      }
    }
    return out;
  }

  public listScenes(): ParsedScene[] {
    const out: ParsedScene[] = [];
    for (const row of this.deps.store.db.listScenes()) {
      try {
        out.push(this.parseSceneRow(row));
      } catch (err) {
        console.error(`[Automation] Ungültige Szene #${row.id}:`, err);
      }
    }
    return out;
  }

  public wouldCreateSceneCycle(sceneId: number | null, proposedActions: AutomationAction[]): boolean {
    const sceneGraph = new Map<number, number[]>();
    for (const sc of this.listScenes()) {
      sceneGraph.set(sc.id, collectSceneRefs(sc.actions));
    }
    const directRefs = collectSceneRefs(proposedActions);

    if (sceneId !== null) {
      sceneGraph.set(sceneId, directRefs);
      const visited = new Set<number>();
      const stack = [...directRefs];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === sceneId) return true;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const nxt of sceneGraph.get(cur) || []) {
          stack.push(nxt);
        }
      }
      return false;
    }

    // Even when creating a new scene, detect if any reachable existing graph has cycles or self-cycles
    const checkCycleFrom = (start: number): boolean => {
      const state = new Map<number, 1 | 2>();
      const dfs = (node: number): boolean => {
        const st = state.get(node);
        if (st === 1) return true;
        if (st === 2) return false;
        state.set(node, 1);
        for (const nxt of sceneGraph.get(node) || []) {
          if (dfs(nxt)) return true;
        }
        state.set(node, 2);
        return false;
      };
      return dfs(start);
    };
    return directRefs.some((ref) => checkCycleFrom(ref));
  }

  public canUserExecuteActions(
    user: Parameters<Store["getLevel"]>[0],
    actions: AutomationAction[],
    visitedScenes = new Set<number>(),
    depth = 0,
  ): { ok: true } | { ok: false; error: string } {
    if (!user) return { ok: false, error: "Nicht angemeldet." };
    if (user.role === "admin") return { ok: true };
    if (depth > 5) {
      return { ok: false, error: "Maximale Szenen-Verschachtelungstiefe überschritten." };
    }
    for (const act of actions) {
      if (act.type === "bundle_control") {
        const b = this.deps.store.bundles.get(act.bundle_id);
        if (!b || this.deps.store.getLevelForBundle(user, b) < 2) {
          return { ok: false, error: "Keine Steuerungsberechtigung für mindestens ein Ziel dieser Szene." };
        }
      } else if (act.type === "group_bulk") {
        const grp = this.deps.store.groups.get(act.group_id);
        if (!grp || this.deps.store.getLevel(user, act.group_id) < 2) {
          return { ok: false, error: `Keine Steuerungsberechtigung für Gruppe #${act.group_id}.` };
        }
        const groupBundles = this.deps.store.bundlesForGroup(act.group_id).filter((b) => CONTROL.has(b.type));
        for (const b of groupBundles) {
          if (this.deps.store.getLevelForBundle(user, b) < 2) {
            return { ok: false, error: "Keine Steuerungsberechtigung für alle Ziele dieser Gruppe." };
          }
        }
      } else if (act.type === "scene_activate") {
        if (visitedScenes.has(act.scene_id)) {
          return { ok: false, error: `Zyklische Szenenreferenz erkannt (Szene #${act.scene_id}).` };
        }
        const subRow = this.deps.store.db.getScene(act.scene_id);
        if (!subRow) {
          return { ok: false, error: `Unter-Szene #${act.scene_id} nicht gefunden.` };
        }
        let subScene: ParsedScene;
        try {
          subScene = this.parseSceneRow(subRow);
        } catch {
          return { ok: false, error: `Unter-Szene #${act.scene_id} ist ungültig.` };
        }
        const nextVisited = new Set(visitedScenes);
        nextVisited.add(act.scene_id);
        const subCheck = this.canUserExecuteActions(user, subScene.actions, nextVisited, depth + 1);
        if (!subCheck.ok) return subCheck;
      } else if (act.type === "mqtt_publish") {
        return { ok: false, error: "MQTT-Publish-Aktionen erfordern Administratorrechte." };
      } else if (act.type === "notify") {
        return { ok: false, error: "Benachrichtigungsaktionen in Szenen erfordern Administratorrechte." };
      } else if (act.type === "delay") {
        continue;
      } else if (act.type === "parallel") {
        const subCheck = this.canUserExecuteActions(user, act.actions, visitedScenes, depth + 1);
        if (!subCheck.ok) return subCheck;
      }
    }
    return { ok: true };
  }

  public canUserViewScene(
    user: Parameters<Store["getLevel"]>[0],
    scene: ParsedScene,
    visitedScenes = new Set<number>(),
    depth = 0,
  ): boolean {
    if (!user) return false;
    if (user.role === "admin") return true;
    if (depth > 5) return false;
    const nextVisited = new Set(visitedScenes);
    nextVisited.add(scene.id);
    for (const act of scene.actions) {
      if (act.type === "bundle_control") {
        const b = this.deps.store.bundles.get(act.bundle_id);
        if (!b || this.deps.store.getLevelForBundle(user, b) < 1) return false;
      } else if (act.type === "group_bulk") {
        const grp = this.deps.store.groups.get(act.group_id);
        if (!grp || this.deps.store.getLevel(user, act.group_id) < 1) return false;
      } else if (act.type === "scene_activate") {
        if (nextVisited.has(act.scene_id)) return false;
        const subRow = this.deps.store.db.getScene(act.scene_id);
        if (!subRow) return false;
        try {
          const sub = this.parseSceneRow(subRow);
          if (!this.canUserViewScene(user, sub, nextVisited, depth + 1)) return false;
        } catch {
          return false;
        }
      } else if (act.type === "mqtt_publish") {
        return false;
      } else if (act.type === "delay") {
        continue;
      } else if (act.type === "parallel") {
        const synthetic: ParsedScene = { ...scene, actions: act.actions };
        if (!this.canUserViewScene(user, synthetic, visitedScenes, depth + 1)) return false;
      }
    }
    return true;
  }

  public canUserViewAutomation(user: Parameters<Store["getLevel"]>[0], auto: ParsedAutomation): boolean {
    if (!user) return false;
    if (user.role === "admin") return true;
    const trig = auto.trigger;
    if ("bundle_id" in trig && trig.bundle_id !== undefined) {
      const b = this.deps.store.bundles.get(trig.bundle_id);
      if (!b || this.deps.store.getLevelForBundle(user, b) < 1) return false;
    }
    if ("device_id" in trig && trig.device_id !== undefined) {
      const d = this.deps.store.devices.get(trig.device_id);
      if (!d || !this.deps.store.getDeviceGroupIds(d).some((gid) => this.deps.store.getLevel(user, gid) >= 1)) {
        return false;
      }
    }
    for (const cond of auto.conditions) {
      if (cond.type === "bundle_state" && cond.bundle_id !== undefined) {
        const b = this.deps.store.bundles.get(cond.bundle_id);
        if (!b || this.deps.store.getLevelForBundle(user, b) < 1) return false;
      }
    }
    for (const act of auto.actions) {
      if (act.type === "bundle_control") {
        const b = this.deps.store.bundles.get(act.bundle_id);
        if (!b || this.deps.store.getLevelForBundle(user, b) < 1) return false;
      } else if (act.type === "group_bulk") {
        const g = this.deps.store.groups.get(act.group_id);
        if (!g || this.deps.store.getLevel(user, act.group_id) < 1) return false;
      } else if (act.type === "scene_activate") {
        const subRow = this.deps.store.db.getScene(act.scene_id);
        if (!subRow) return false;
        try {
          if (!this.canUserViewScene(user, this.parseSceneRow(subRow))) return false;
        } catch {
          return false;
        }
      } else if (act.type === "mqtt_publish") {
        return false;
      } else if (act.type === "delay") {
        continue;
      } else if (act.type === "parallel") {
        const subAuto: ParsedAutomation = { ...auto, actions: act.actions };
        if (!this.canUserViewAutomation(user, subAuto)) return false;
      }
    }
    return true;
  }

  public getConfiguredTimeZone(): string {
    const raw = (this.deps.store.settings.get("location_timezone") || "").trim();
    return raw && isValidIanaTimeZone(raw) ? raw : getDefaultTimeZone();
  }

  public getSolarInfo(date = new Date()) {
    const lat = Number(this.deps.store.settings.get("location_lat") || 52.52);
    const lon = Number(this.deps.store.settings.get("location_lon") || 13.405);
    const timezone = this.getConfiguredTimeZone();
    const localDate = getClockPartsInTimeZone(date, timezone);
    const { sunrise, sunset } = calculateSolarInstants(localDate.year, localDate.month, localDate.day, lat, lon);
    return {
      lat,
      lon,
      timezone,
      sunrise_hhmm: getClockPartsInTimeZone(sunrise, timezone).hhmm,
      sunset_hhmm: getClockPartsInTimeZone(sunset, timezone).hhmm,
    };
  }

  private checkConditions(conditions: AutomationCondition[], now: Date): boolean {
    const tz = this.getConfiguredTimeZone();
    const hhmmNow = getClockPartsInTimeZone(now, tz).hhmm;
    for (const cond of conditions) {
      if (cond.type === "bundle_state" && cond.bundle_id !== undefined) {
        const b = this.deps.store.bundles.get(Number(cond.bundle_id));
        if (!b) return false;
        const field = cond.field || "on";
        const val = (b.state as Record<string, unknown>)[field];
        const op = cond.op || "eq";
        if (op === "eq") {
          if (val === undefined || val === null) return false;
          if (val !== cond.value) return false;
        } else if (op === "neq") {
          if (val === cond.value) return false;
        } else if (op === "gt") {
          const av = toFiniteNumberStrict(val);
          const bv = toFiniteNumberStrict(cond.value);
          if (av === null || bv === null || !(av > bv)) return false;
        } else if (op === "lt") {
          const av = toFiniteNumberStrict(val);
          const bv = toFiniteNumberStrict(cond.value);
          if (av === null || bv === null || !(av < bv)) return false;
        }
      } else if (cond.type === "time_window") {
        if (!isWithinTimeWindow(hhmmNow, cond.after_hhmm, cond.before_hhmm)) return false;
      }
    }
    return true;
  }

  private labelForAction(act: AutomationAction): string {
    if (act.type === "bundle_control") {
      const b = this.deps.store.bundles.get(act.bundle_id);
      const name = b?.name || `Bündel #${act.bundle_id}`;
      return `${name} → ${describeActionValue(act.value || {})}`;
    }
    if (act.type === "scene_activate") {
      const row = this.deps.store.db.getScene(act.scene_id);
      return `Szene „${row?.name || `#${act.scene_id}`}“`;
    }
    if (act.type === "group_bulk") {
      const g = this.deps.store.groups.get(act.group_id);
      const rawVal: Record<string, unknown> = { ...(act.value || {}) };
      if (typeof act.on === "boolean" && rawVal.on === undefined) rawVal.on = act.on;
      return `Gruppe „${g?.name || `#${act.group_id}`}“ → ${describeActionValue(rawVal)}`;
    }
    if (act.type === "notify") {
      return `Benachrichtigung: ${act.title || "Smarthome-Automation"}`;
    }
    if (act.type === "mqtt_publish") {
      return `MQTT ${act.topic}`;
    }
    if (act.type === "delay") {
      const sec = (Number(act.delay_ms) || 0) / 1000;
      return `Warten (${sec % 1 === 0 ? sec : sec.toFixed(1)} s)`;
    }
    if (act.type === "parallel") {
      return `Parallel (${act.actions.length} Aktionen)`;
    }
    return "Unbekannte Aktion";
  }

  private async executeSingleAction(
    act: AutomationAction,
    index: number,
    ctx: { visitedScenes: Set<number>; depth: number; deadlineMs: number; signal?: AbortSignal },
  ): Promise<AutomationStepResult> {
    const started = Date.now();
    const label = this.labelForAction(act);
    if (ctx.signal?.aborted) {
      return {
        index,
        type: act.type,
        label,
        ok: false,
        skipped: true,
        duration_ms: 0,
        message: "Abgebrochen (Systemstopp)",
        error: "Ausführung abgebrochen",
      };
    }
    if (Date.now() > ctx.deadlineMs) {
      return {
        index,
        type: act.type,
        label,
        ok: false,
        skipped: true,
        duration_ms: 0,
        message: "Zeitlimit für Aktionsausführung überschritten.",
        error: "Zeitlimit überschritten",
      };
    }
    try {
      if (act.type === "bundle_control") {
        const res = await this.deps.executeBundle(act.bundle_id, act.value || {});
        return {
          index,
          type: act.type,
          label,
          ok: res.ok,
          duration_ms: Date.now() - started,
          message: res.ok ? `${label}: OK` : `${label}: ${res.message}`,
          ...(res.ok ? {} : { error: res.message }),
        };
      }
      if (act.type === "scene_activate") {
        const res = await this.activateScene(act.scene_id, {
          visitedScenes: ctx.visitedScenes,
          depth: ctx.depth + 1,
          deadlineMs: ctx.deadlineMs,
          signal: ctx.signal,
        });
        return {
          index,
          type: act.type,
          label,
          ok: res.ok,
          duration_ms: Date.now() - started,
          message: res.ok ? `${label}: aktiviert` : `${label}: ${res.summary.join(", ")}`,
          ...(res.ok ? {} : { error: res.summary.join("; ") }),
          sub_steps: res.steps,
        };
      }
      if (act.type === "group_bulk") {
        const rawVal: Record<string, unknown> = {
          ...(act.value && typeof act.value === "object" ? act.value : {}),
        };
        if (typeof act.on === "boolean" && rawVal.on === undefined) rawVal.on = act.on;
        const bundles = this.deps.store.bundlesForGroup(act.group_id).filter((b) => CONTROL.has(b.type));
        const byDevice = new Map<number, typeof bundles>();
        let skipped = 0;
        for (const b of bundles) {
          const filtered = filterPayloadForBundle(b.type, rawVal);
          if (Object.keys(filtered).length === 0) {
            skipped += 1;
            continue;
          }
          const arr = byDevice.get(b.device_id) || [];
          arr.push(b);
          byDevice.set(b.device_id, arr);
        }
        const subSteps: AutomationStepResult[] = [];
        let subIdx = 0;
        let failedCount = 0;
        await Promise.all(
          Array.from(byDevice.values()).map(async (devBundles) => {
            for (const b of devBundles) {
              const bStart = Date.now();
              const filtered = filterPayloadForBundle(b.type, rawVal);
              const r = await this.deps.executeBundle(b.id, filtered);
              if (!r.ok) failedCount += 1;
              subSteps.push({
                index: subIdx++,
                type: "bundle_control",
                label: `${b.name} → ${describeActionValue(filtered)}`,
                ok: r.ok,
                duration_ms: Date.now() - bStart,
                message: r.ok ? "OK" : r.message,
                ...(r.ok ? {} : { error: r.message }),
              });
            }
          }),
        );
        const executed = subSteps.length;
        const ok = failedCount === 0;
        const msg = `${label} (${executed} Ziele${skipped > 0 ? `, ${skipped} übersprungen` : ""}${failedCount > 0 ? `, ${failedCount} fehlgeschlagen` : ""})`;
        return {
          index,
          type: act.type,
          label,
          ok,
          duration_ms: Date.now() - started,
          message: msg,
          ...(ok ? {} : { error: `${failedCount} von ${executed} Geräten fehlgeschlagen` }),
          sub_steps: subSteps,
        };
      }
      if (act.type === "notify") {
        await this.deps.sendNotification({
          eventType: "automation",
          title: act.title || "Smarthome-Automation",
          message: act.message || "Regel ausgelöst.",
          channel: act.channel || "all",
        });
        return {
          index,
          type: act.type,
          label,
          ok: true,
          duration_ms: Date.now() - started,
          message: `Benachrichtigung: ${act.title}`,
        };
      }
      if (act.type === "mqtt_publish") {
        const r = await this.deps.publishMqtt(act.topic, act.payload);
        return {
          index,
          type: act.type,
          label,
          ok: r.ok,
          duration_ms: Date.now() - started,
          message: `MQTT ${act.topic}: ${r.ok ? "gesendet" : r.error}`,
          ...(r.ok ? {} : { error: r.error || "MQTT-Publish fehlgeschlagen" }),
        };
      }
      if (act.type === "delay") {
        const delayMs = Math.max(0, Math.min(MAX_DELAY_MS, Math.round(Number(act.delay_ms) || 0)));
        const completed = await sleepAbortable(delayMs, ctx.signal);
        return {
          index,
          type: act.type,
          label,
          ok: completed,
          skipped: !completed,
          duration_ms: Date.now() - started,
          message: completed ? `${label}: abgeschlossen` : `${label}: abgebrochen`,
          ...(completed ? {} : { error: "Wartezeit unterbrochen" }),
        };
      }
      if (act.type === "parallel") {
        const res = await this.runActions(act.actions, {
          visitedScenes: ctx.visitedScenes,
          depth: ctx.depth + 1,
          deadlineMs: ctx.deadlineMs,
          executionMode: "parallel",
          stopOnError: false,
          signal: ctx.signal,
        });
        return {
          index,
          type: act.type,
          label,
          ok: res.ok,
          duration_ms: Date.now() - started,
          message: res.ok
            ? `${label}: alle erfolgreich`
            : `${label}: ${res.steps.filter((s) => !s.ok).length} von ${res.steps.length} fehlgeschlagen`,
          ...(res.ok ? {} : { error: res.steps.filter((s) => !s.ok).map((s) => s.error || s.message).join("; ") }),
          sub_steps: res.steps,
        };
      }
      return {
        index,
        type: (act as { type: AutomationAction["type"] }).type,
        label,
        ok: false,
        duration_ms: Date.now() - started,
        message: "Unbekannter Aktionstyp",
        error: "Unbekannter Aktionstyp",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Aktion fehlgeschlagen";
      return {
        index,
        type: act.type,
        label,
        ok: false,
        duration_ms: Date.now() - started,
        message: `${label}: Fehler (${msg})`,
        error: msg,
      };
    }
  }

  private actionDeviceBucket(act: AutomationAction): string | null {
    if (act.type === "bundle_control") {
      const b = this.deps.store.bundles.get(act.bundle_id);
      return b ? `dev:${b.device_id}` : `bnd:${act.bundle_id}`;
    }
    return null;
  }

  public async runActions(
    actions: AutomationAction[],
    ctx?: {
      visitedScenes?: Set<number>;
      depth?: number;
      deadlineMs?: number;
      executionMode?: ExecutionMode;
      stopOnError?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<AutomationRunResult> {
    const visitedScenes = ctx?.visitedScenes ?? new Set<number>();
    const depth = ctx?.depth ?? 0;
    const executionMode: ExecutionMode = ctx?.executionMode === "parallel" ? "parallel" : "sequential";
    const stopOnError = Boolean(ctx?.stopOnError);
    const signal = ctx?.signal ?? this.abortController.signal;
    const delayBudgetMs = Math.min(600_000, sumExplicitDelayMs(actions));
    const deadlineMs = ctx?.deadlineMs ?? Date.now() + 15_000 + delayBudgetMs;

    const steps: AutomationStepResult[] = new Array(actions.length);

    if (executionMode === "parallel" && actions.length > 1) {
      // Group commands targeting the same device so they stay safely serialized,
      // while independent devices, scenes, notifications, and MQTT run in parallel.
      const buckets = new Map<string, Array<{ act: AutomationAction; index: number }>>();
      actions.forEach((act, index) => {
        const key = this.actionDeviceBucket(act) || `slot:${index}`;
        const list = buckets.get(key) || [];
        list.push({ act, index });
        buckets.set(key, list);
      });

      await Promise.all(
        Array.from(buckets.values()).map(async (bucket) => {
          for (const item of bucket) {
            steps[item.index] = await this.executeSingleAction(item.act, item.index, {
              visitedScenes,
              depth,
              deadlineMs,
              signal,
            });
          }
        }),
      );
    } else {
      let aborted = false;
      for (let i = 0; i < actions.length; i++) {
        const act = actions[i];
        if (aborted) {
          steps[i] = {
            index: i,
            type: act.type,
            label: this.labelForAction(act),
            ok: false,
            skipped: true,
            duration_ms: 0,
            message: "Übersprungen wegen vorherigem Fehler",
          };
          continue;
        }
        const res = await this.executeSingleAction(act, i, {
          visitedScenes,
          depth,
          deadlineMs,
          signal,
        });
        steps[i] = res;
        if (!res.ok && stopOnError) {
          aborted = true;
        }
      }
    }

    const validSteps = steps.filter(Boolean);
    const okCount = validSteps.filter((s) => s.ok).length;
    const failCount = validSteps.filter((s) => !s.ok).length;
    const status: "ok" | "partial" | "error" =
      failCount === 0 ? "ok" : okCount > 0 ? "partial" : "error";
    const summary = validSteps.map((s) =>
      s.ok ? s.message : s.skipped ? `ÜBERSPRUNGEN: ${s.label}` : `FEHLER: ${s.message}`,
    );

    return {
      ok: failCount === 0,
      status,
      summary,
      steps: validSteps,
    };
  }

  public async activateScene(
    sceneId: number,
    ctx?: { visitedScenes?: Set<number>; depth?: number; deadlineMs?: number; signal?: AbortSignal },
  ): Promise<AutomationRunResult> {
    const depth = ctx?.depth ?? 0;
    const visitedScenes = ctx?.visitedScenes ?? new Set<number>();

    if (depth > 5) {
      const msg = `Maximale Szenen-Verschachtelungstiefe überschritten (Szene #${sceneId}).`;
      return { ok: false, status: "error", summary: [msg], steps: [] };
    }
    if (ctx?.deadlineMs !== undefined && Date.now() > ctx.deadlineMs) {
      const msg = "Zeitlimit für Szenenausführung überschritten.";
      return { ok: false, status: "error", summary: [msg], steps: [] };
    }
    if (visitedScenes.has(sceneId)) {
      const msg = `Zyklische Szenenreferenz verhindert (Szene #${sceneId}).`;
      return { ok: false, status: "error", summary: [msg], steps: [] };
    }

    const row = this.deps.store.db.getScene(sceneId);
    if (!row) {
      return { ok: false, status: "error", summary: ["Szene nicht gefunden."], steps: [] };
    }

    let scene: ParsedScene;
    try {
      scene = this.parseSceneRow(row);
    } catch {
      return { ok: false, status: "error", summary: ["Szene enthält ungültige Aktionsdaten."], steps: [] };
    }

    const nextVisited = new Set(visitedScenes);
    nextVisited.add(sceneId);
    const delayBudgetMs = Math.min(600_000, sumExplicitDelayMs(scene.actions));
    const deadlineMs = ctx?.deadlineMs ?? Date.now() + 15_000 + delayBudgetMs;
    return this.runActions(scene.actions, {
      visitedScenes: nextVisited,
      depth,
      deadlineMs,
      signal: ctx?.signal,
    });
  }

  public async triggerAutomationNow(id: number, reason = "Manuell gestartet"): Promise<AutomationRunResult> {
    const row = this.deps.store.db.getAutomation(id);
    if (!row) return { ok: false, status: "error", summary: ["Automation nicht gefunden."], steps: [] };
    if (this.runningAutomationIds.has(id)) {
      const msg = "Automation läuft bereits – doppelte Ausführung verhindert.";
      this.deps.store.db.recordAutomationRun(id, "skipped", `${reason}: ${msg}`, JSON.stringify([]));
      return { ok: false, status: "error", summary: [msg], steps: [], skipped: true };
    }
    let auto: ParsedAutomation;
    try {
      auto = this.parseAutomationRow(row);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ungültige Automationsdaten";
      this.deps.store.db.recordAutomationRun(id, "error", `${reason}: ${msg}`, JSON.stringify([]));
      return { ok: false, status: "error", summary: [msg], steps: [] };
    }

    this.runningAutomationIds.add(id);
    const startIso = new Date().toISOString();
    this.deps.store.db.updateAutomation(id, { last_triggered_at: startIso });
    try {
      const res = await this.runActions(auto.actions, {
        executionMode: auto.execution_mode,
        stopOnError: auto.stop_on_error,
        signal: this.abortController.signal,
      });
      this.deps.store.db.recordAutomationRun(
        id,
        res.ok ? "ok" : "error",
        `${reason}: ${res.summary.join(" | ")}`,
        JSON.stringify(res.steps),
      );
      return res;
    } finally {
      this.runningAutomationIds.delete(id);
    }
  }

  private withinCooldown(auto: ParsedAutomation, nowMs: number): boolean {
    if (!auto.last_triggered_at || auto.cooldown_s <= 0) return false;
    const prevMs = Date.parse(auto.last_triggered_at);
    return Number.isFinite(prevMs) && nowMs - prevMs < auto.cooldown_s * 1000;
  }

  public getRunningAutomationIds(): number[] {
    return Array.from(this.runningAutomationIds);
  }

  public async handleDomainEvent(event: DomainEvent): Promise<void> {
    const now = new Date();
    const nowMs = now.getTime();
    let autos: ParsedAutomation[] = [];
    try {
      autos = this.listAutomations();
    } catch (err) {
      console.error("[Automation] Konnte Regeln für Ereignis nicht laden:", err);
      return;
    }

    for (const auto of autos) {
      try {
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
        } else if (trig.type === "pin_trigger" && event.type === "pin.change") {
          if (trig.device_id === event.device_id && trig.pin === event.pin) {
            const val = event.value;
            const isHigh = val === true || val === 1 || String(val).toUpperCase() === "HIGH" || (typeof val === "number" && val > 0);
            if (trig.mode === "high") matched = isHigh;
            else if (trig.mode === "low") matched = !isHigh;
            else if (trig.mode === "rising") matched = event.edge === "rising";
            else if (trig.mode === "falling") matched = event.edge === "falling";
            else if (trig.mode === "change") matched = true;
            else if (trig.mode === "analog_threshold" && trig.op && trig.value !== undefined) {
              matched = compareValue(val, trig.op, trig.value);
            }
          }
        }

        if (!matched) continue;
        if (!this.checkConditions(auto.conditions, now)) continue;

        const reason =
          event.type === "pin.change"
            ? `Pin ${event.pin} (${event.edge || "change"})`
            : `Ereignis ${event.type}`;
        await this.triggerAutomationNow(auto.id, reason);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unbekannter Fehler";
        console.error(`[Automation] Fehler bei Regel #${auto.id} (${auto.name}):`, err);
        try {
          this.deps.store.db.recordAutomationRun(auto.id, "error", `Ereignis ${event.type}: ${msg}`);
        } catch {
          // ignore
        }
      }
    }
  }

  public async tickSchedules(now: Date): Promise<void> {
    const tz = this.getConfiguredTimeZone();
    const clock = getClockPartsInTimeZone(now, tz);
    const dayPrefix = `${tz}:${clock.year}-${clock.month}-${clock.day}`;
    const epochMinute = Math.floor(now.getTime() / 60_000);
    const minuteKey = `${dayPrefix}-${clock.hhmm}:${epochMinute}`;
    if (minuteKey === this.lastScheduleMinuteKey) return;
    this.lastScheduleMinuteKey = minuteKey;

    // Prune slot deduplication entries from previous calendar days
    if (this.firedScheduleSlots.size > 500) {
      for (const k of Array.from(this.firedScheduleSlots)) {
        if (!k.includes(dayPrefix)) this.firedScheduleSlots.delete(k);
      }
    }

    const hhmmNow = clock.hhmm;
    const weekday = clock.weekday;
    const lat = Number(this.deps.store.settings.get("location_lat") || 52.52);
    const lon = Number(this.deps.store.settings.get("location_lon") || 13.405);
    const sunInstants = calculateSolarInstants(clock.year, clock.month, clock.day, lat, lon);

    let autos: ParsedAutomation[] = [];
    try {
      autos = this.listAutomations();
    } catch (err) {
      console.error("[Automation] Konnte Zeitpläne nicht laden:", err);
      return;
    }

    for (const auto of autos) {
      try {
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
          const baseInstant = trig.solar_event === "sunrise" ? sunInstants.sunrise : sunInstants.sunset;
          const shifted = new Date(baseInstant.getTime() + (trig.offset_min || 0) * 60_000);
          const targetClock = getClockPartsInTimeZone(shifted, tz);
          if (
            targetClock.year === clock.year &&
            targetClock.month === clock.month &&
            targetClock.day === clock.day &&
            targetClock.hhmm === hhmmNow
          ) {
            matched = true;
          }
        }

        if (!matched) continue;
        // Guard against DST fall-back repeated wall-clock hour firing the same rule twice on one day
        const slotKey = `${auto.id}:${dayPrefix}:${hhmmNow}`;
        if (this.firedScheduleSlots.has(slotKey)) continue;
        if (!this.checkConditions(auto.conditions, now)) continue;
        this.firedScheduleSlots.add(slotKey);
        await this.triggerAutomationNow(auto.id, trig.type === "solar" ? `Solar (${trig.solar_event})` : `Zeitplan ${hhmmNow}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unbekannter Fehler";
        console.error(`[Automation] Zeitplan-Fehler bei Regel #${auto.id} (${auto.name}):`, err);
        try {
          this.deps.store.db.recordAutomationRun(auto.id, "error", `Zeitplan ${hhmmNow}: ${msg}`);
        } catch {
          // ignore
        }
      }
    }
  }
}
