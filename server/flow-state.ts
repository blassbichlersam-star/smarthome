export type FlowStateKind =
  | "var"
  | "counter"
  | "stopwatch"
  | "countdown"
  | "device_status"
  | "edge_trig"
  | "iec_bistable"
  | "iec_counter"
  | "iec_timer";

export interface IecCounterState {
  cv: number;
  prev_cu: boolean;
  prev_cd: boolean;
}

export interface IecTimerState {
  started_at_ms: number | null;
  prev_in: boolean;
  q: boolean;
  et_ms: number;
  active_pulse?: boolean;
}

export interface StopwatchState {
  started_at_ms: number;
  elapsed_ms?: number;
}

export interface CountdownState {
  ends_at_ms: number;
  duration_ms: number;
  started_at_ms: number;
}

export interface DeviceTrackedStatus {
  status: "online" | "offline";
  ever_online: boolean;
  last_changed_at_ms: number;
}

export interface DeviceStatusEventEntry {
  id?: number;
  device_id: number;
  name: string;
  status: "online" | "offline" | "reconnected";
  reconnected: boolean;
  protocol?: string | null;
  reason?: string | null;
  ts: string;
}

export interface FlowStateRowLike {
  kind: string;
  key: string;
  value_json: string;
  updated_at: string;
}

export interface FlowStateStorage {
  listFlowRuntimeState(kind?: FlowStateKind): FlowStateRowLike[];
  upsertFlowRuntimeState(kind: FlowStateKind, key: string, valueJson: string): void;
  deleteFlowRuntimeState(kind: FlowStateKind, key: string): void;
  recordDeviceStatusEvent(input: {
    device_id: number;
    name: string;
    status: "online" | "offline" | "reconnected";
    reconnected: boolean;
    protocol?: string | null;
    reason?: string | null;
    ts?: string;
  }): DeviceStatusEventEntry;
  listDeviceStatusEvents(limit?: number): DeviceStatusEventEntry[];
}

export interface PersistResult {
  ok: boolean;
  error?: string;
}

export interface DeviceTransitionResult {
  emit: boolean;
  suppressedByDebounce: boolean;
  duplicate: boolean;
  reconnected: boolean;
  status: "online" | "offline" | "reconnected";
  reason: string;
}

/**
 * Computes elapsed seconds for a running stopwatch based on its persisted start timestamp.
 * Works accurately across server restarts.
 */
export function computeStopwatchElapsedSeconds(state: StopwatchState | undefined, nowMs = Date.now()): number {
  if (!state || !Number.isFinite(state.started_at_ms)) return 0;
  const base = Number.isFinite(state.elapsed_ms) ? Number(state.elapsed_ms) : 0;
  return Math.max(0, Math.round((base + Math.max(0, nowMs - state.started_at_ms)) / 100) / 10);
}

/**
 * Computes remaining seconds and expiry state for a persisted countdown timestamp.
 * Works accurately across server restarts.
 */
export function computeCountdownRemaining(
  state: CountdownState | undefined,
  nowMs = Date.now(),
): { running: boolean; expired: boolean; remaining_s: number; duration_s: number } {
  if (!state || !Number.isFinite(state.ends_at_ms)) {
    return { running: false, expired: false, remaining_s: 0, duration_s: 0 };
  }
  const remMs = state.ends_at_ms - nowMs;
  const durS = Math.max(0, Math.round((state.duration_ms || 0) / 100) / 10);
  if (remMs <= 0) {
    return { running: false, expired: true, remaining_s: 0, duration_s: durS };
  }
  return { running: true, expired: false, remaining_s: Math.round(remMs / 100) / 10, duration_s: durS };
}

/**
 * Write-through persistent map that deduplicates unchanged writes, logs failures,
 * and surfaces errors explicitly instead of silently reporting success.
 */
export class PersistentMap<V> extends Map<string, V> {
  private lastSerialized = new Map<string, string>();
  public lastError: string | null = null;

  constructor(
    private readonly kind: FlowStateKind,
    private readonly store: Pick<FlowStateStorage, "upsertFlowRuntimeState" | "deleteFlowRuntimeState">,
    private readonly onError?: (msg: string, err: unknown) => void,
    initial?: Array<[string, V]>,
  ) {
    super();
    if (initial) {
      for (const [k, v] of initial) {
        super.set(k, v);
        try {
          this.lastSerialized.set(k, JSON.stringify(v));
        } catch {
          // ignore non-serializable seed
        }
      }
    }
  }

  override set(key: string, value: V): this {
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch (err) {
      const msg = `[FlowState:${this.kind}] Wert für '${key}' nicht serialisierbar`;
      this.lastError = msg;
      this.onError?.(msg, err);
      return this;
    }
    if (this.lastSerialized.get(key) === serialized && super.has(key)) {
      return this; // deduplicate identical writes
    }
    try {
      this.store.upsertFlowRuntimeState(this.kind, key, serialized);
      this.lastSerialized.set(key, serialized);
      super.set(key, value);
      this.lastError = null;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const msg = `[FlowState:${this.kind}] Speichern von '${key}' fehlgeschlagen: ${detail}`;
      this.lastError = msg;
      this.onError?.(msg, err);
      throw new Error(msg);
    }
    return this;
  }

  setSafe(key: string, value: V): PersistResult {
    try {
      this.set(key, value);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  override delete(key: string): boolean {
    const existed = super.has(key);
    try {
      this.store.deleteFlowRuntimeState(this.kind, key);
      this.lastSerialized.delete(key);
      super.delete(key);
      this.lastError = null;
      return existed;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const msg = `[FlowState:${this.kind}] Löschen von '${key}' fehlgeschlagen: ${detail}`;
      this.lastError = msg;
      this.onError?.(msg, err);
      return false;
    }
  }
}

/**
 * Tracks unambiguous device online/offline/reconnected transitions with persistence
 * and debounce protection against flapping connections.
 */
export class DeviceStatusTracker {
  public readonly states: PersistentMap<DeviceTrackedStatus>;
  public recentEvents: DeviceStatusEventEntry[] = [];
  public lastError: string | null = null;

  constructor(
    private readonly storage: FlowStateStorage,
    private readonly debounceMs = 3_000,
    private readonly onError?: (msg: string, err: unknown) => void,
  ) {
    const initialStates: Array<[string, DeviceTrackedStatus]> = [];
    try {
      for (const row of storage.listFlowRuntimeState("device_status")) {
        const parsed = JSON.parse(row.value_json) as DeviceTrackedStatus;
        if (parsed && (parsed.status === "online" || parsed.status === "offline")) {
          initialStates.push([row.key, parsed]);
        }
      }
      this.recentEvents = storage.listDeviceStatusEvents(40);
    } catch (err) {
      const msg = `[DeviceStatusTracker] Wiederherstellung fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
      this.lastError = msg;
      this.onError?.(msg, err);
    }
    this.states = new PersistentMap<DeviceTrackedStatus>("device_status", storage, onError, initialStates);
  }

  public recordTransition(input: {
    device_id: number;
    name: string;
    nextStatus: "online" | "offline";
    protocol?: string | null;
    reason?: string | null;
    nowMs?: number;
  }): DeviceTransitionResult {
    const nowMs = input.nowMs ?? Date.now();
    const key = String(input.device_id);
    const prev = this.states.get(key);

    // 1. Suppress duplicate heartbeats / repeated same-state events
    if (prev && prev.status === input.nextStatus) {
      return {
        emit: false,
        suppressedByDebounce: false,
        duplicate: true,
        reconnected: false,
        status: input.nextStatus,
        reason: "Unveränderter Gerätestatus (Duplikat unterdrückt)",
      };
    }

    // 2. Determine whether this is a reconnect (previously online -> offline -> online)
    const isReconnect = input.nextStatus === "online" && Boolean(prev && prev.status === "offline" && prev.ever_online);
    const eventStatus: "online" | "offline" | "reconnected" = isReconnect ? "reconnected" : input.nextStatus;
    const everOnline = input.nextStatus === "online" || Boolean(prev?.ever_online);

    // 3. Debounce rapid flapping connections
    const elapsedSinceLast = prev ? nowMs - prev.last_changed_at_ms : Number.POSITIVE_INFINITY;
    const suppressedByDebounce = Boolean(prev && this.debounceMs > 0 && elapsedSinceLast >= 0 && elapsedSinceLast < this.debounceMs);

    // Persist updated state (throw propagates only via setSafe -> lastError)
    const nextState: DeviceTrackedStatus = {
      status: input.nextStatus,
      ever_online: everOnline,
      last_changed_at_ms: nowMs,
    };
    const stateRes = this.states.setSafe(key, nextState);
    if (!stateRes.ok) {
      this.lastError = stateRes.error || "Status konnte nicht gespeichert werden";
      return {
        emit: false,
        suppressedByDebounce: false,
        duplicate: false,
        reconnected: false,
        status: eventStatus,
        reason: this.lastError,
      };
    }

    if (suppressedByDebounce) {
      return {
        emit: false,
        suppressedByDebounce: true,
        duplicate: false,
        reconnected: isReconnect,
        status: eventStatus,
        reason: `Statuswechsel entprellt (${Math.round(elapsedSinceLast)} ms < ${this.debounceMs} ms)`,
      };
    }

    const defaultReason =
      eventStatus === "reconnected"
        ? "Gerät nach Verbindungsverlust wiederverbunden"
        : eventStatus === "online"
          ? "Gerät erstmalig online"
          : "Verbindung zum Gerät getrennt";
    const ts = new Date(nowMs).toISOString();

    try {
      const saved = this.storage.recordDeviceStatusEvent({
        device_id: input.device_id,
        name: input.name,
        status: eventStatus,
        reconnected: isReconnect,
        protocol: input.protocol || null,
        reason: input.reason || defaultReason,
        ts,
      });
      this.recentEvents.unshift(saved);
      if (this.recentEvents.length > 40) this.recentEvents.length = 40;
      this.lastError = null;
    } catch (err) {
      const msg = `[DeviceStatusTracker] Ereignisprotokoll fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
      this.lastError = msg;
      this.onError?.(msg, err);
    }

    return {
      emit: true,
      suppressedByDebounce: false,
      duplicate: false,
      reconnected: isReconnect,
      status: eventStatus,
      reason: input.reason || defaultReason,
    };
  }
}

export function loadPersistentFlowMaps(
  storage: FlowStateStorage,
  onError?: (msg: string, err: unknown) => void,
): {
  variables: PersistentMap<unknown>;
  counters: PersistentMap<number>;
  stopwatches: PersistentMap<number>;
  countdowns: PersistentMap<CountdownState>;
  edgeStates: PersistentMap<boolean>;
  iecBistables: PersistentMap<boolean>;
  iecCounters: PersistentMap<IecCounterState>;
  iecTimers: PersistentMap<IecTimerState>;
  restoreErrors: string[];
} {
  const restoreErrors: string[] = [];
  const loadKind = <V>(kind: FlowStateKind, validate: (raw: unknown) => V | undefined): Array<[string, V]> => {
    const entries: Array<[string, V]> = [];
    try {
      for (const row of storage.listFlowRuntimeState(kind)) {
        try {
          const parsed = JSON.parse(row.value_json);
          const validated = validate(parsed);
          if (validated !== undefined) entries.push([row.key, validated]);
        } catch (err) {
          const msg = `[FlowState:${kind}] Eintrag '${row.key}' beschädigt und übersprungen`;
          restoreErrors.push(msg);
          onError?.(msg, err);
        }
      }
    } catch (err) {
      const msg = `[FlowState:${kind}] Laden fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
      restoreErrors.push(msg);
      onError?.(msg, err);
    }
    return entries;
  };

  const varInit = loadKind<unknown>("var", (v) => v);
  const cntInit = loadKind<number>("counter", (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined));
  const swInit = loadKind<number>("stopwatch", (v) => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (v && typeof v === "object" && typeof (v as StopwatchState).started_at_ms === "number") {
      return (v as StopwatchState).started_at_ms;
    }
    return undefined;
  });
  const cdInit = loadKind<CountdownState>("countdown", (v) => {
    if (
      v &&
      typeof v === "object" &&
      typeof (v as CountdownState).ends_at_ms === "number" &&
      Number.isFinite((v as CountdownState).ends_at_ms)
    ) {
      return v as CountdownState;
    }
    return undefined;
  });

  const edgeInit = loadKind<boolean>("edge_trig", (v) => (typeof v === "boolean" ? v : undefined));
  const bistableInit = loadKind<boolean>("iec_bistable", (v) => (typeof v === "boolean" ? v : undefined));
  const iecCounterInit = loadKind<IecCounterState>("iec_counter", (v) => {
    if (v && typeof v === "object" && typeof (v as IecCounterState).cv === "number") {
      const c = v as IecCounterState;
      return {
        cv: Number.isFinite(c.cv) ? c.cv : 0,
        prev_cu: Boolean(c.prev_cu),
        prev_cd: Boolean(c.prev_cd),
      };
    }
    return undefined;
  });
  const iecTimerInit = loadKind<IecTimerState>("iec_timer", (v) => {
    if (v && typeof v === "object" && typeof (v as IecTimerState).q === "boolean") {
      const t = v as IecTimerState;
      return {
        started_at_ms: typeof t.started_at_ms === "number" && Number.isFinite(t.started_at_ms) ? t.started_at_ms : null,
        prev_in: Boolean(t.prev_in),
        q: Boolean(t.q),
        et_ms: typeof t.et_ms === "number" && Number.isFinite(t.et_ms) ? t.et_ms : 0,
        active_pulse: Boolean(t.active_pulse),
      };
    }
    return undefined;
  });

  return {
    variables: new PersistentMap<unknown>("var", storage, onError, varInit),
    counters: new PersistentMap<number>("counter", storage, onError, cntInit),
    stopwatches: new PersistentMap<number>("stopwatch", storage, onError, swInit),
    countdowns: new PersistentMap<CountdownState>("countdown", storage, onError, cdInit),
    edgeStates: new PersistentMap<boolean>("edge_trig", storage, onError, edgeInit),
    iecBistables: new PersistentMap<boolean>("iec_bistable", storage, onError, bistableInit),
    iecCounters: new PersistentMap<IecCounterState>("iec_counter", storage, onError, iecCounterInit),
    iecTimers: new PersistentMap<IecTimerState>("iec_timer", storage, onError, iecTimerInit),
    restoreErrors,
  };
}
