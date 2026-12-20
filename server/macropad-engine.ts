import {
  AutomationEventType,
  ComparisonOp,
  CompoundConditionExpr,
  computeStatusLedPreview,
  computeValueStep,
  ConditionClause,
  defaultTimingConfig,
  FlowBlock,
  FlowRestartMode,
  hexToHsl,
  hslToHex,
  MacropadBinding,
  MacropadCondition,
  MacropadControl,
  MacropadController,
  MacropadEncoderMode,
  MacropadLedEffect,
  MacropadLedEffectKind,
  MacropadLedGroup,
  MacropadLedHealthState,
  MacropadSequenceStep,
  MacropadTrigger,
  MacropadVariable,
  normalizeEncoderConfig,
  resolveEncoderConfigDefaults,
  StatusLedPreviewItem,
  stepBrightness,
  stepHueHex,
  switchMacropadProfile,
  ValueChangeConfig,
} from "./macropad.js";

export type CommandLifecycleStage = "created" | "sent" | "received" | "processed" | "executed" | "failed";

export interface CommandLifecycleRecord {
  cmd_id: string;
  controller_id: string;
  control_id: string;
  trigger: string;
  stage: CommandLifecycleStage;
  simulated: boolean;
  retries: number;
  summary: string;
  error?: string;
  timestamps: Partial<Record<CommandLifecycleStage, string>>;
}

export interface RuntimeLogEntry {
  id: string;
  at: string;
  controller_id: string;
  control_id: string;
  trigger: string;
  action: string;
  simulated: boolean;
  ok: boolean;
  summary: string;
}

export interface RuntimeErrorEntry {
  id: string;
  at: string;
  controller_id: string;
  control_id?: string;
  source: string;
  message: string;
  simulated: boolean;
}

export interface VirtualTargetState {
  id: string;
  name?: string;
  on: boolean;
  brightness: number;
  color: string;
  white: number;
  saturation: number;
  color_temp: number;
  volume: number;
  effect_speed: number;
  value: number;
  target_temp?: number;
  speed?: number;
  position?: number;
  capabilities?: {
    on?: boolean;
    brightness?: boolean;
    color?: boolean;
    white?: boolean;
    color_temp?: boolean;
    volume?: boolean;
  };
}

export interface MacroRunTraceStep {
  block_id: string;
  kind: string;
  label: string;
  ok: boolean;
  simulated: boolean;
  message: string;
  duration_ms: number;
}

export interface MacroRunStatus {
  run_id: string;
  controller_id: string;
  binding_id: string;
  label: string;
  status: "running" | "paused" | "completed" | "stopped" | "failed";
  simulated: boolean;
  started_at: string;
  finished_at?: string;
  steps_executed: number;
  trace: MacroRunTraceStep[];
  error?: string;
}

export interface LedFramePixel {
  id: string;
  label: string;
  kind: "control" | "extra" | "status";
  led_index: number;
  active: boolean;
  color: string;
  brightness: number;
  effect?: MacropadLedEffectKind;
}

export interface LedFrameResult {
  controller_id: string;
  at_ms: number;
  health: MacropadLedHealthState;
  error_reason: string;
  status_leds: StatusLedPreviewItem[];
  pixels: LedFramePixel[];
}

export interface RuntimeDispatchHooks {
  executeSmartHomeBundle?: (params: {
    controller: MacropadController;
    bundleId: number;
    value: Record<string, unknown>;
  }) => Promise<{ ok: boolean; message: string; state?: Record<string, unknown> }>;
  executeSmartHomeGroup?: (params: {
    controller: MacropadController;
    groupId: number;
    action: "toggle" | "brightness";
    delta?: number;
  }) => Promise<{ ok: boolean; message: string }>;
  executeScene?: (params: {
    controller: MacropadController;
    sceneId: number;
    signal?: AbortSignal;
  }) => Promise<{ ok: boolean; message: string }>;
  getSmartHomeBundleState?: (bundleId: number) => VirtualTargetState | undefined;
  listSmartHomeBundleIds?: () => number[];
  listSmartHomeConnectedBundleIds?: () => number[];
  launchProgram?: (params: {
    preset: string;
    args?: string[];
  }) => Promise<{ ok: boolean; message: string }>;
  executeAppVolume?: (params: {
    controller: MacropadController;
    appName: string;
    delta?: number;
    percent?: number;
    mute?: boolean;
  }) => Promise<{ ok: boolean; message: string }>;
}

export interface RuntimeStreamEvent {
  type: "input" | "run_start" | "run_end" | "error" | "led_frame" | "health";
  at: string;
  controller_id?: string;
  control_id?: string;
  trigger?: string;
  run_id?: string;
  status?: MacroRunStatus["status"];
  message?: string;
  led_frame?: LedFrameResult;
  data?: Record<string, unknown>;
}

interface ActiveRunHandle {
  status: MacroRunStatus;
  bindingKey: string;
  stopRequested: boolean;
  pauseRequested: boolean;
  resumeResolvers: Array<() => void>;
  abortController: AbortController;
  backgroundTasks: Promise<void>[];
  isolateVars: boolean;
  donePromise?: Promise<MacroRunStatus>;
}

interface KeyInputState {
  pressed: boolean;
  lastRawMs: number;
  pressMs: number;
  releaseMs: number;
  longFired: boolean;
  lastRepeatMs: number;
  clickCount: number;
  clickDeadlineMs: number;
  lastDetentMs: number;
}

export class InputTriggerProcessor {
  private states = new Map<string, KeyInputState>();
  private recentChordKeys = new Map<string, Array<{ controlId: string; pressedAt: number }>>();

  private key(controllerId: string, controlId: string): string {
    return `${controllerId}::${controlId}`;
  }

  private getState(controllerId: string, controlId: string): KeyInputState {
    const k = this.key(controllerId, controlId);
    let st = this.states.get(k);
    if (!st) {
      st = {
        pressed: false,
        lastRawMs: -10_000,
        pressMs: 0,
        releaseMs: 0,
        longFired: false,
        lastRepeatMs: 0,
        clickCount: 0,
        clickDeadlineMs: 0,
        lastDetentMs: 0,
      };
      this.states.set(k, st);
    }
    return st;
  }

  resetController(controllerId: string) {
    for (const k of this.states.keys()) {
      if (k.startsWith(`${controllerId}::`)) this.states.delete(k);
    }
    this.recentChordKeys.delete(controllerId);
  }

  hasPendingEvents(): boolean {
    for (const st of this.states.values()) {
      if (st.pressed || st.clickCount > 0) return true;
    }
    return false;
  }

  private resolveThresholds(ctrl: MacropadController, control: MacropadControl) {
    const t = ctrl.timing || defaultTimingConfig();
    return {
      debounceMs: control.debounce_ms ?? t.debounce_ms,
      doubleClickMs: control.double_click_ms ?? t.double_click_ms,
      tripleClickMs: control.triple_click_ms ?? t.triple_click_ms,
      longPressMs: control.long_press_ms ?? t.long_press_ms,
      holdRepeatMs: control.hold_repeat_ms ?? t.hold_repeat_ms,
      chordWindowMs: t.chord_window_ms,
    };
  }

  private getControlMultiClickFlags(ctrl: MacropadController, control: MacropadControl) {
    const activeProf = ctrl.active_profile ?? 0;
    const trigs = new Set<string>();
    for (const b of control.bindings || []) {
      if (b.disabled || b.action === "none") continue;
      const profOk =
        b.profile_index === null ||
        b.profile_index === undefined ||
        Number(b.profile_index) === activeProf;
      if (profOk) trigs.add(b.trigger);
    }
    const layerTriggers = control.layers?.[String(activeProf)]?.triggers;
    if (layerTriggers && typeof layerTriggers === "object") {
      for (const [trigName, m] of Object.entries(layerTriggers)) {
        if (m && m.kind !== "none") trigs.add(trigName);
      }
    }
    const hasDoubleClick = trigs.has("double_click") || trigs.has("enc_double");
    const hasTripleClick = trigs.has("triple_click") || trigs.has("enc_triple");
    return {
      hasDoubleClick,
      hasTripleClick,
      hasMultiClick: hasDoubleClick || hasTripleClick,
    };
  }

  feedKeyState(
    ctrl: MacropadController,
    controlId: string,
    pressed: boolean,
    nowMs: number,
  ): Array<{ trigger: MacropadTrigger; control_id: string; steps: number; combo_keys?: string[] }> {
    const control = ctrl.controls.find((c) => c.id === controlId);
    if (!control) return [];
    const th = this.resolveThresholds(ctrl, control);
    const st = this.getState(ctrl.id, controlId);
    const isEncoderBtn = control.kind === "encoder";

    if (st.pressed === pressed) return [];
    // Debounce mechanical bounce: ignore rapid re-press immediately after a release
    if (pressed && st.releaseMs > 0 && nowMs - st.releaseMs < th.debounceMs) {
      return [];
    }
    st.lastRawMs = nowMs;

    const out: Array<{ trigger: MacropadTrigger; control_id: string; steps: number; combo_keys?: string[] }> = [];

    if (pressed) {
      st.pressed = true;
      st.pressMs = nowMs;
      st.longFired = false;
      st.lastRepeatMs = nowMs;
      out.push({ trigger: "press", control_id: controlId, steps: 1 });

      // Multi-key chord detection within chord_window_ms
      const list = (this.recentChordKeys.get(ctrl.id) || []).filter(
        (x) => nowMs - x.pressedAt <= th.chordWindowMs && x.controlId !== controlId,
      );
      list.push({ controlId, pressedAt: nowMs });
      this.recentChordKeys.set(ctrl.id, list);

      if (list.length >= 2) {
        const combo = Array.from(new Set(list.map((x) => x.controlId))).sort();
        // Check if any control on this controller has a matching chord binding
        for (const c of ctrl.controls) {
          for (const b of c.bindings || []) {
            if (!b.disabled && b.trigger === "chord" && Array.isArray(b.combo_keys) && b.combo_keys.length >= 2) {
              const targetCombo = [...b.combo_keys].sort();
              if (targetCombo.every((id) => combo.includes(id))) {
                out.push({ trigger: "chord", control_id: c.id, steps: 1, combo_keys: combo });
              }
            }
          }
        }
      }
      return out;
    }

    // Release transition
    st.pressed = false;
    st.releaseMs = nowMs;
    out.push({
      trigger: isEncoderBtn ? "enc_release" : "release",
      control_id: controlId,
      steps: 1,
    });

    // Strict disambiguation: if long_press ALREADY fired while held, NEVER emit short_press or click!
    if (st.longFired) {
      st.clickCount = 0;
      st.clickDeadlineMs = 0;
      return out;
    }

    const heldMs = nowMs - st.pressMs;
    if (heldMs >= th.longPressMs) {
      st.longFired = true;
      st.clickCount = 0;
      st.clickDeadlineMs = 0;
      out.push({
        trigger: isEncoderBtn ? "enc_long" : "long_press",
        control_id: controlId,
        steps: 1,
      });
      return out;
    }

    const { hasMultiClick, hasTripleClick } = this.getControlMultiClickFlags(ctrl, control);

    if (!hasMultiClick) {
      // Zero-wait single click & short_press when no double/triple click is configured on this control
      st.clickCount = 0;
      st.clickDeadlineMs = 0;
      if (!isEncoderBtn) {
        out.push({ trigger: "short_press", control_id: controlId, steps: 1 });
      }
      out.push({
        trigger: isEncoderBtn ? "enc_press" : "click",
        control_id: controlId,
        steps: 1,
      });
      return out;
    }

    // Multi-click disambiguation: defer short_press & click until multi-click window finishes,
    // and resolve double_click immediately on 2nd release if no triple_click is configured.
    st.clickCount += 1;
    if (!hasTripleClick && st.clickCount === 2) {
      st.clickCount = 0;
      st.clickDeadlineMs = 0;
      out.push({
        trigger: isEncoderBtn ? "enc_double" : "double_click",
        control_id: controlId,
        steps: 1,
      });
      return out;
    }

    const winMs = st.clickCount >= 2 ? Math.max(th.doubleClickMs, th.tripleClickMs) : th.doubleClickMs;
    st.clickDeadlineMs = nowMs + winMs;

    return out;
  }

  tick(
    ctrl: MacropadController,
    nowMs: number,
  ): Array<{ trigger: MacropadTrigger; control_id: string; steps: number }> {
    const out: Array<{ trigger: MacropadTrigger; control_id: string; steps: number }> = [];

    for (const control of ctrl.controls) {
      const th = this.resolveThresholds(ctrl, control);
      const st = this.getState(ctrl.id, control.id);
      const isEncoderBtn = control.kind === "encoder";

      if (st.pressed) {
        if (!st.longFired && nowMs - st.pressMs >= th.longPressMs) {
          st.longFired = true;
          st.clickCount = 0;
          st.clickDeadlineMs = 0;
          st.lastRepeatMs = nowMs;
          out.push({
            trigger: isEncoderBtn ? "enc_long" : "long_press",
            control_id: control.id,
            steps: 1,
          });
        } else if (st.longFired && nowMs - st.lastRepeatMs >= th.holdRepeatMs) {
          st.lastRepeatMs = nowMs;
          out.push({
            trigger: isEncoderBtn ? "enc_hold_repeat" : "hold_repeat",
            control_id: control.id,
            steps: 1,
          });
        }
      } else if (st.clickCount > 0 && nowMs >= st.clickDeadlineMs) {
        const count = st.clickCount;
        st.clickCount = 0;
        st.clickDeadlineMs = 0;
        if (count >= 3) {
          out.push({
            trigger: isEncoderBtn ? "enc_triple" : "triple_click",
            control_id: control.id,
            steps: 1,
          });
        } else if (count === 2) {
          out.push({
            trigger: isEncoderBtn ? "enc_double" : "double_click",
            control_id: control.id,
            steps: 1,
          });
        } else {
          if (!isEncoderBtn) {
            out.push({
              trigger: "short_press",
              control_id: control.id,
              steps: 1,
            });
          }
          out.push({
            trigger: isEncoderBtn ? "enc_press" : "click",
            control_id: control.id,
            steps: 1,
          });
        }
      }
    }

    return out;
  }

  feedEncoderDetent(
    ctrl: MacropadController,
    controlId: string,
    rawDirection: 1 | -1,
    nowMs: number,
  ): { trigger: "cw" | "ccw"; control_id: string; steps: number; accelerated: boolean; dt_ms: number } | null {
    const control = ctrl.controls.find((c) => c.id === controlId && c.kind === "encoder");
    if (!control) return null;

    const es = control.encoder_settings || {};
    const effDir: 1 | -1 = es.invert ? (rawDirection > 0 ? -1 : 1) : rawDirection > 0 ? 1 : -1;
    const st = this.getState(ctrl.id, controlId);
    const dtMs = st.lastDetentMs > 0 ? Math.max(0, nowMs - st.lastDetentMs) : 9999;
    st.lastDetentMs = nowMs;

    const accelEnabled = es.accel_enabled !== false;
    const accelFastMs = es.accel_fast_ms ?? 65;
    const accelMult = es.accel_multiplier ?? 4;
    const accelerated = accelEnabled && dtMs <= accelFastMs;
    const steps = accelerated ? Math.max(1, accelMult) : 1;

    return {
      trigger: effDir > 0 ? "cw" : "ccw",
      control_id: controlId,
      steps,
      accelerated,
      dt_ms: dtMs,
    };
  }
}

function compareValues(actual: unknown, op: ComparisonOp | undefined, expected: unknown): boolean {
  const operator = op || "==";
  if (operator === "contains") {
    return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
  }
  const numA = Number(actual);
  const numB = Number(expected);
  const bothNum =
    actual !== "" &&
    expected !== "" &&
    typeof actual !== "boolean" &&
    typeof expected !== "boolean" &&
    Number.isFinite(numA) &&
    Number.isFinite(numB);

  switch (operator) {
    case "==":
      return bothNum ? numA === numB : String(actual) === String(expected);
    case "!=":
      return bothNum ? numA !== numB : String(actual) !== String(expected);
    case ">":
      return bothNum ? numA > numB : String(actual) > String(expected);
    case ">=":
      return bothNum ? numA >= numB : String(actual) >= String(expected);
    case "<":
      return bothNum ? numA < numB : String(actual) < String(expected);
    case "<=":
      return bothNum ? numA <= numB : String(actual) <= String(expected);
    default:
      return false;
  }
}

export interface ConditionEvalContext {
  activeLayers: Set<string>;
  getVariable: (name: string) => MacropadVariable | undefined;
  getTargetState: (targetId: string) => VirtualTargetState | undefined;
  anySmartHomeOn: () => boolean;
  smartHomeConnected: boolean;
  binding?: MacropadBinding;
}

export function evaluateConditionClause(
  ctrl: MacropadController,
  clause: ConditionClause,
  ctx: ConditionEvalContext,
): boolean {
  switch (clause.kind) {
    case "always":
      return true;
    case "smarthome_connected":
      return ctx.smartHomeConnected;
    case "encoder_mode_is":
      return (ctrl.active_encoder_mode || "brightness") === (clause.encoder_mode || "brightness");
    case "profile_is":
      return Number(ctrl.active_profile ?? 0) === Number(clause.profile_index ?? 0);
    case "layer_active": {
      const lid = String(clause.layer_id || "");
      if (!lid) return true;
      return ctx.activeLayers.has(lid);
    }
    case "flag_on":
    case "flag_off": {
      const idx = Math.max(0, Math.min(7, Math.trunc(Number(clause.flag_index) || 0)));
      const val = Boolean(ctrl.runtime_flags?.[idx]);
      return clause.kind === "flag_on" ? val : !val;
    }
    case "variable_cmp": {
      const v = ctx.getVariable(String(clause.variable_name || ""));
      return compareValues(v?.value, clause.op, clause.compare_value);
    }
    case "target_on":
    case "target_off": {
      const tid = clause.target_id || (ctx.binding?.bundle_id != null ? String(ctx.binding.bundle_id) : ctx.binding?.direct_target_id) || "";
      if (tid === "__all__" || tid === "-1") {
        const anyOn = ctx.anySmartHomeOn();
        return clause.kind === "target_on" ? anyOn : !anyOn;
      }
      const resolvedId =
        tid === "__selected__" || tid === "-2"
          ? String(ctrl.active_smarthome_bundle_id || ctrl.active_direct_target_id || "")
          : String(tid);
      if (!resolvedId) return true;
      const st = ctx.getTargetState(resolvedId);
      if (!st) return true;
      return clause.kind === "target_on" ? Boolean(st.on) : !Boolean(st.on);
    }
    default:
      return true;
  }
}

export function evaluateCompoundCondition(
  ctrl: MacropadController,
  compound: CompoundConditionExpr | undefined,
  legacy: MacropadCondition | undefined,
  ctx: ConditionEvalContext,
): boolean {
  if (compound && Array.isArray(compound.clauses) && compound.clauses.length > 0) {
    if (compound.operator === "OR") {
      return compound.clauses.some((c) => evaluateConditionClause(ctrl, c, ctx));
    }
    return compound.clauses.every((c) => evaluateConditionClause(ctrl, c, ctx));
  }
  if (legacy && legacy.kind !== "always") {
    return evaluateConditionClause(ctrl, legacy, ctx);
  }
  return true;
}

export class LedStateEngine {
  resolveGroupTargets(
    controllers: Map<string, MacropadController>,
    ctrl: MacropadController,
    group: MacropadLedGroup | undefined,
  ): Array<{ controller_id: string; control_id: string; led_index: number }> {
    if (!group) {
      return (ctrl.controls || []).map((c, idx) => ({
        controller_id: ctrl.id,
        control_id: c.id,
        led_index: c.led_index ?? idx,
      }));
    }

    if (group.selector === "cross_pad") {
      const targetCtrl = group.target_controller_id ? controllers.get(group.target_controller_id) : ctrl;
      if (!targetCtrl) return [];
      const wanted = new Set(group.led_ids || []);
      return targetCtrl.controls
        .filter((c) => wanted.size === 0 || wanted.has(c.id))
        .map((c, idx) => ({
          controller_id: targetCtrl.id,
          control_id: c.id,
          led_index: c.led_index ?? idx,
        }));
    }

    const controls = ctrl.controls || [];
    if (group.selector === "all") {
      return controls.map((c, idx) => ({ controller_id: ctrl.id, control_id: c.id, led_index: c.led_index ?? idx }));
    }
    if (group.selector === "row") {
      return controls
        .filter((c) => c.row === (group.row ?? 0))
        .map((c, idx) => ({ controller_id: ctrl.id, control_id: c.id, led_index: c.led_index ?? idx }));
    }
    if (group.selector === "col") {
      return controls
        .filter((c) => c.col === (group.col ?? 0))
        .map((c, idx) => ({ controller_id: ctrl.id, control_id: c.id, led_index: c.led_index ?? idx }));
    }
    if (group.selector === "range") {
      const from = group.from_index ?? 0;
      const to = group.to_index ?? controls.length - 1;
      return controls
        .map((c, idx) => ({ c, idx: c.led_index ?? idx }))
        .filter((item) => item.idx >= from && item.idx <= to)
        .map((item) => ({ controller_id: ctrl.id, control_id: item.c.id, led_index: item.idx }));
    }
    const manualSet = new Set(group.led_ids || []);
    return controls
      .filter((c) => manualSet.has(c.id))
      .map((c, idx) => ({ controller_id: ctrl.id, control_id: c.id, led_index: c.led_index ?? idx }));
  }

  private dimHex(hex: string, brightnessPct: number): string {
    const clean = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
    const raw = clean ? clean[1] : "0284c7";
    const factor = Math.max(0, Math.min(100, brightnessPct)) / 100;
    const r = Math.round(Number.parseInt(raw.slice(0, 2), 16) * factor);
    const g = Math.round(Number.parseInt(raw.slice(2, 4), 16) * factor);
    const b = Math.round(Number.parseInt(raw.slice(4, 6), 16) * factor);
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }

  computeFrame(
    controllers: Map<string, MacropadController>,
    ctrl: MacropadController,
    health: MacropadLedHealthState,
    errorReason: string,
    nowMs: number,
  ): LedFrameResult {
    const statusLeds = computeStatusLedPreview(ctrl, health, errorReason);
    const activeProfile = ctrl.profiles?.[ctrl.active_profile] || ctrl.profiles?.[0];
    const baseColor = activeProfile?.color || "#0284c7";

    const pixels: LedFramePixel[] = (ctrl.controls || []).map((c, idx) => ({
      id: c.id,
      label: c.label,
      kind: "control",
      led_index: c.led_index ?? idx,
      active: true,
      color: baseColor,
      brightness: 65,
      effect: "static",
    }));

    for (const ex of ctrl.extra_leds || []) {
      pixels.push({
        id: ex.id,
        label: ex.label,
        kind: "extra",
        led_index: ex.led_index ?? pixels.length,
        active: true,
        color: ex.default_color || baseColor,
        brightness: 80,
        effect: "static",
      });
    }

    // Apply static LED group colors
    for (const grp of ctrl.led_groups || []) {
      const grpColor = grp.color || baseColor;
      const grpBr = grp.brightness ?? 80;
      const targets = this.resolveGroupTargets(controllers, ctrl, grp);
      for (const t of targets) {
        if (t.controller_id !== ctrl.id) continue;
        const px = pixels.find((p) => p.id === t.control_id);
        if (px) {
          px.color = grpColor;
          px.brightness = grpBr;
          px.active = grpBr > 0;
        }
      }
    }

    // Apply active LED effects deterministically at timestamp nowMs
    for (const eff of (ctrl.led_effects || []).filter((e) => e.active)) {
      const grp = (ctrl.led_groups || []).find((g) => g.id === eff.group_id);
      const targets =
        eff.group_id === "__all__"
          ? pixels.map((p) => ({ controller_id: ctrl.id, control_id: p.id, led_index: p.led_index }))
          : this.resolveGroupTargets(controllers, ctrl, grp);
      const speedMs = Math.max(120, eff.speed_ms || 1200);
      const phase = ((nowMs % speedMs) / speedMs) * Math.PI * 2;

      targets.forEach((t, tIdx) => {
        if (t.controller_id !== ctrl.id) return;
        const px = pixels.find((p) => p.id === t.control_id);
        if (!px) return;
        px.effect = eff.kind;

        switch (eff.kind) {
          case "static":
            px.color = eff.color;
            px.brightness = eff.brightness;
            px.active = eff.brightness > 0;
            break;
          case "blink": {
            const on = Math.floor(nowMs / Math.max(80, speedMs / 2)) % 2 === 0;
            px.active = on;
            px.color = on ? eff.color : "#1e293b";
            px.brightness = on ? eff.brightness : 5;
            break;
          }
          case "pulse":
          case "fade": {
            const wave = (Math.sin(phase) + 1) / 2;
            const br = Math.round(Math.max(10, wave * (eff.brightness ?? 100)));
            px.active = true;
            px.brightness = br;
            px.color = this.dimHex(eff.color, br);
            break;
          }
          case "rainbow": {
            const hue = Math.round(((nowMs / speedMs) * 360 + tIdx * 36) % 360);
            px.active = true;
            px.brightness = eff.brightness;
            px.color = hslToHex(hue, 90, 55);
            break;
          }
          case "chase": {
            const activeSlot = Math.floor(nowMs / Math.max(80, speedMs / Math.max(1, targets.length))) % Math.max(1, targets.length);
            const on = activeSlot === tIdx;
            px.active = on;
            px.color = on ? eff.color : eff.secondary_color || "#1e293b";
            px.brightness = on ? eff.brightness : 15;
            break;
          }
          case "gradient": {
            const h1 = hexToHsl(eff.color);
            const h2 = hexToHsl(eff.secondary_color || "#7c3aed");
            const ratio = targets.length > 1 ? tIdx / (targets.length - 1) : 0;
            const hue = Math.round(h1.h + (h2.h - h1.h) * ratio);
            px.active = true;
            px.brightness = eff.brightness;
            px.color = hslToHex(hue, 85, 55);
            break;
          }
          case "status_truthful": {
            px.active = true;
            px.color = health === "error" ? "#ef4444" : health === "connecting" ? "#f59e0b" : eff.color || "#22c55e";
            px.brightness = eff.brightness;
            break;
          }
          default:
            px.color = eff.color;
            px.brightness = eff.brightness;
            px.active = true;
            break;
        }
      });
    }

    return {
      controller_id: ctrl.id,
      at_ms: nowMs,
      health,
      error_reason: errorReason,
      status_leds: statusLeds,
      pixels,
    };
  }
}

export class MacroRuntimeCoordinator {
  public readonly input = new InputTriggerProcessor();
  public readonly leds = new LedStateEngine();

  private controllers = new Map<string, MacropadController>();
  private globalVariables = new Map<string, MacropadVariable>();
  private realVirtualTargets = new Map<string, VirtualTargetState>();
  private dryRunVirtualTargets = new Map<string, VirtualTargetState>();
  private activeLayers = new Map<string, Set<string>>();
  private timers = new Map<
    string,
    {
      controllerId: string;
      timerId: string;
      intervalMs: number;
      repeat: boolean;
      variableName?: string;
      active: boolean;
      nextTickMs: number;
      ticks: number;
    }
  >();
  private multiToggleCursors = new Map<string, number>();
  private selectionRevisions = new Map<string, number>();
  private activeTargetTransport = new Map<string, "direct" | "smarthome">();
  private healthState = new Map<string, { state: MacropadLedHealthState; reason: string }>();
  private commandLifecycle: CommandLifecycleRecord[] = [];
  private seenCmdIds = new Set<string>();
  private historyLog: RuntimeLogEntry[] = [];
  private errorLog: RuntimeErrorEntry[] = [];
  private runningMacros = new Map<string, ActiveRunHandle>();
  private bindingRuns = new Map<string, Set<string>>();
  private recentRuns: MacroRunStatus[] = [];
  private eventListeners = new Set<(ev: RuntimeStreamEvent) => void>();

  private hooks: RuntimeDispatchHooks;
  private persistenceCallback?: (ctrl: MacropadController) => void;

  constructor(
    hooks: RuntimeDispatchHooks = {},
    persistenceCallback?: (ctrl: MacropadController) => void,
  ) {
    this.hooks = hooks;
    this.persistenceCallback = persistenceCallback;
  }

  setHooks(hooks: RuntimeDispatchHooks) {
    this.hooks = hooks;
  }

  public getSelectionRevision(controllerId: string): number {
    return this.selectionRevisions.get(controllerId) || 0;
  }

  private bumpSelectionRevision(controllerId: string): number {
    const next = (this.selectionRevisions.get(controllerId) || 0) + 1;
    this.selectionRevisions.set(controllerId, next);
    return next;
  }

  public resolveAllDirectTargetIds(ctrl: MacropadController): string[] {
    const mode = ctrl.all_targets_mode === "connected" ? "connected" : "all";
    const list = Array.isArray(ctrl.direct_targets) ? ctrl.direct_targets : [];
    return list
      .filter((t) => {
        if (!t || !t.id) return false;
        if (mode === "connected") {
          const rec = t as unknown as { connected?: boolean; online?: boolean };
          if (rec.connected === false || rec.online === false) return false;
        }
        return true;
      })
      .map((t) => t.id);
  }

  public resolveAllSmartHomeBundleIds(ctrl: MacropadController): number[] {
    const mode = ctrl.all_targets_mode === "connected" ? "connected" : "all";
    if (mode === "connected" && this.hooks.listSmartHomeConnectedBundleIds) {
      return this.hooks.listSmartHomeConnectedBundleIds();
    }
    return this.hooks.listSmartHomeBundleIds ? this.hooks.listSmartHomeBundleIds() : [];
  }

  public selectActiveTarget(
    ctrl: MacropadController,
    opts: { kind: "direct" | "smarthome"; directId?: string | null; bundleId?: number | null },
    dryRun = false,
  ): { ok: boolean; label: string; revision: number } {
    const revision = this.bumpSelectionRevision(ctrl.id);
    if (opts.kind === "direct") {
      ctrl.active_direct_target_id = opts.directId || null;
      this.activeTargetTransport.set(ctrl.id, "direct");
      if (!dryRun) {
        ctrl.updated_at = new Date().toISOString();
        this.persistenceCallback?.(ctrl);
      }
      const label =
        opts.directId === "__all__"
          ? ctrl.all_targets_mode === "connected"
            ? "Alle verbundenen LEDs"
            : "Alle LEDs"
          : ctrl.direct_targets?.find((t) => t.id === opts.directId)?.name || String(opts.directId || "—");
      return { ok: true, label, revision };
    }
    ctrl.active_smarthome_bundle_id = opts.bundleId ?? null;
    this.activeTargetTransport.set(ctrl.id, "smarthome");
    if (!dryRun) {
      ctrl.updated_at = new Date().toISOString();
      this.persistenceCallback?.(ctrl);
    }
    const label =
      opts.bundleId === -1
        ? ctrl.all_targets_mode === "connected"
          ? "Alle verbundenen SmartHome-LEDs"
          : "Alle SmartHome-LEDs"
        : `SmartHome #${opts.bundleId}`;
    return { ok: true, label, revision };
  }

  private getUnifiedTargetList(ctrl: MacropadController, includeAll: boolean): Array<{ kind: "direct" | "smarthome"; id: string | number; label: string }> {
    const out: Array<{ kind: "direct" | "smarthome"; id: string | number; label: string }> = [];
    for (const dt of ctrl.direct_targets || []) {
      out.push({ kind: "direct", id: dt.id, label: dt.name || dt.id });
    }
    const shIds = this.hooks.listSmartHomeBundleIds ? this.hooks.listSmartHomeBundleIds() : [];
    for (const bid of shIds) {
      out.push({ kind: "smarthome", id: bid, label: `SmartHome #${bid}` });
    }
    if (includeAll && out.length > 1) {
      const modeLabel = ctrl.all_targets_mode === "connected" ? "Alle verbundenen LEDs" : "Alle LEDs";
      if ((ctrl.direct_targets || []).length > 0 && shIds.length === 0) {
        out.push({ kind: "direct", id: "__all__", label: modeLabel });
      } else {
        out.push({ kind: "smarthome", id: -1, label: modeLabel });
      }
    }
    return out;
  }

  syncControllers(list: MacropadController[]) {
    this.controllers.clear();
    for (const c of list) {
      this.controllers.set(c.id, c);
      this.ensureControllerRuntime(c);
    }
  }

  registerController(ctrl: MacropadController) {
    this.controllers.set(ctrl.id, ctrl);
    this.ensureControllerRuntime(ctrl);
  }

  unregisterController(id: string) {
    this.controllers.delete(id);
    this.activeLayers.delete(id);
    this.input.resetController(id);
  }

  getController(id: string): MacropadController | undefined {
    return this.controllers.get(id);
  }

  listControllers(): MacropadController[] {
    return Array.from(this.controllers.values());
  }

  private ensureControllerRuntime(ctrl: MacropadController) {
    if (!this.activeLayers.has(ctrl.id)) {
      const set = new Set<string>();
      for (const l of ctrl.layers_config || []) {
        if (l.mode === "permanent" || l.active) set.add(l.id);
      }
      if (set.size === 0) set.add(`layer_${ctrl.active_profile || 0}`);
      this.activeLayers.set(ctrl.id, set);
    }
    if (!this.healthState.has(ctrl.id)) {
      this.healthState.set(ctrl.id, { state: "ok", reason: "Bereit" });
    }
    for (const t of ctrl.direct_targets || []) {
      const key = `direct:${t.id}`;
      if (!this.realVirtualTargets.has(key)) {
        this.realVirtualTargets.set(key, {
          id: t.id,
          name: t.name,
          on: false,
          brightness: 80,
          color: "#ff9b3d",
          white: 0,
          saturation: 100,
          color_temp: 3200,
          volume: 50,
          effect_speed: 50,
          value: 80,
          capabilities: { on: true, brightness: true, color: true, white: Boolean(t.gpio_w != null) },
        });
      }
    }
    for (const v of ctrl.variables || []) {
      if (v.scope === "global" && !this.globalVariables.has(v.name)) {
        this.globalVariables.set(v.name, structuredClone(v));
      }
    }
  }

  getActiveLayers(controllerId: string): string[] {
    return Array.from(this.activeLayers.get(controllerId) || []);
  }

  getHealth(controllerId: string): { state: MacropadLedHealthState; reason: string } {
    return this.healthState.get(controllerId) || { state: "ok", reason: "Bereit" };
  }

  setHealth(controllerId: string, state: MacropadLedHealthState, reason = "") {
    this.healthState.set(controllerId, { state, reason });
    this.emitEvent({ type: "health", controller_id: controllerId, message: reason, data: { state } });
  }

  subscribeEvents(listener: (ev: RuntimeStreamEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(ev: Omit<RuntimeStreamEvent, "at">) {
    if (this.eventListeners.size === 0) return;
    const payload: RuntimeStreamEvent = { at: new Date().toISOString(), ...ev };
    for (const fn of this.eventListeners) {
      try {
        fn(payload);
      } catch {
        // Never break runtime loop because of a stream subscriber error
      }
    }
  }

  getVariable(ctrl: MacropadController, name: string): MacropadVariable | undefined {
    const local = (ctrl.variables || []).find((v) => v.name === name);
    if (local && local.scope !== "global") return local;
    return this.globalVariables.get(name) || local;
  }

  setVariable(
    ctrl: MacropadController,
    name: string,
    op: "set" | "add" | "sub" | "toggle" | "reset",
    rawValue: unknown,
    simulated: boolean,
    simVars?: Map<string, MacropadVariable>,
  ): MacropadVariable {
    const existing =
      (simulated && simVars?.get(name)) ||
      this.getVariable(ctrl, name) || {
        id: `var_${name}`,
        name,
        scope: "controller" as const,
        type: typeof rawValue === "boolean" ? ("boolean" as const) : typeof rawValue === "number" ? ("number" as const) : ("string" as const),
        value: 0,
        default_value: 0,
      };
    const targetVar: MacropadVariable = simulated ? structuredClone(existing) : existing;

    if (op === "reset") {
      targetVar.value = targetVar.default_value ?? 0;
    } else if (op === "toggle") {
      targetVar.value = !Boolean(targetVar.value);
    } else if (op === "add" || op === "sub") {
      const curNum = Number(targetVar.value) || 0;
      const delta = Number(rawValue) || 1;
      let next = op === "add" ? curNum + delta : curNum - delta;
      if (targetVar.min !== undefined) next = Math.max(targetVar.min, next);
      if (targetVar.max !== undefined) next = Math.min(targetVar.max, next);
      targetVar.value = Math.round(next * 1000) / 1000;
    } else {
      targetVar.value = rawValue as string | number | boolean;
    }

    if (simulated && simVars) {
      simVars.set(name, targetVar);
      return targetVar;
    }

    if (targetVar.scope === "global") {
      this.globalVariables.set(name, targetVar);
    } else {
      if (!Array.isArray(ctrl.variables)) ctrl.variables = [];
      const idx = ctrl.variables.findIndex((v) => v.name === name);
      if (idx >= 0) ctrl.variables[idx] = targetVar;
      else ctrl.variables.push(targetVar);
      ctrl.updated_at = new Date().toISOString();
      this.persistenceCallback?.(ctrl);
    }
    return targetVar;
  }

  private getVirtualTargetStore(dryRun: boolean): Map<string, VirtualTargetState> {
    if (!dryRun) return this.realVirtualTargets;
    return this.dryRunVirtualTargets;
  }

  resetDryRunOverlay() {
    this.dryRunVirtualTargets.clear();
  }

  snapshotDryRunState(ctrl: MacropadController): Record<string, VirtualTargetState> {
    const merged: Record<string, VirtualTargetState> = {};
    for (const t of ctrl.direct_targets || []) {
      const k = `direct:${t.id}`;
      const val = this.dryRunVirtualTargets.get(k) || this.realVirtualTargets.get(k);
      if (val) merged[k] = structuredClone(val);
    }
    for (const [k, v] of this.dryRunVirtualTargets.entries()) {
      merged[k] = structuredClone(v);
    }
    return merged;
  }

  private readTargetState(targetKey: string, dryRun: boolean): VirtualTargetState {
    if (dryRun && this.dryRunVirtualTargets.has(targetKey)) {
      return this.dryRunVirtualTargets.get(targetKey)!;
    }
    if (this.realVirtualTargets.has(targetKey)) {
      const base = this.realVirtualTargets.get(targetKey)!;
      if (dryRun) {
        const clone = structuredClone(base);
        this.dryRunVirtualTargets.set(targetKey, clone);
        return clone;
      }
      return base;
    }
    if (targetKey.startsWith("bundle:") && this.hooks.getSmartHomeBundleState) {
      const bid = Number(targetKey.slice(7));
      const real = this.hooks.getSmartHomeBundleState(bid);
      if (real) {
        const clone = structuredClone(real);
        this.getVirtualTargetStore(dryRun).set(targetKey, clone);
        return clone;
      }
    }
    const fresh: VirtualTargetState = {
      id: targetKey,
      on: false,
      brightness: 80,
      color: "#ff9b3d",
      white: 0,
      saturation: 100,
      color_temp: 3200,
      volume: 50,
      effect_speed: 50,
      value: 80,
      target_temp: 21,
      speed: 50,
      position: 0,
    };
    this.getVirtualTargetStore(dryRun).set(targetKey, fresh);
    return fresh;
  }

  private recordLog(entry: Omit<RuntimeLogEntry, "id" | "at">) {
    this.historyLog.unshift({
      id: `log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...entry,
    });
    if (this.historyLog.length > 250) this.historyLog.pop();
  }

  private recordError(entry: Omit<RuntimeErrorEntry, "id" | "at">) {
    const rec: RuntimeErrorEntry = {
      id: `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      ...entry,
    };
    this.errorLog.unshift(rec);
    if (this.errorLog.length > 150) this.errorLog.pop();
    this.emitEvent({
      type: "error",
      controller_id: rec.controller_id,
      control_id: rec.control_id,
      message: rec.message,
      data: { source: rec.source, simulated: rec.simulated },
    });
  }

  createCommandRecord(params: {
    cmdId?: string;
    controllerId: string;
    controlId: string;
    trigger: string;
    simulated: boolean;
  }): { record: CommandLifecycleRecord; duplicate: boolean } {
    const cmdId = params.cmdId || `cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const existing = this.commandLifecycle.find((c) => c.cmd_id === cmdId);
    if (existing && this.seenCmdIds.has(cmdId)) {
      existing.retries += 1;
      return { record: existing, duplicate: true };
    }
    const now = new Date().toISOString();
    const rec: CommandLifecycleRecord = {
      cmd_id: cmdId,
      controller_id: params.controllerId,
      control_id: params.controlId,
      trigger: params.trigger,
      stage: "received",
      simulated: params.simulated,
      retries: 0,
      summary: "",
      timestamps: { created: now, sent: now, received: now },
    };
    this.seenCmdIds.add(cmdId);
    this.commandLifecycle.unshift(rec);
    if (this.commandLifecycle.length > 200) {
      const removed = this.commandLifecycle.pop();
      if (removed) this.seenCmdIds.delete(removed.cmd_id);
    }
    return { record: rec, duplicate: false };
  }

  advanceCommandStage(cmdId: string, stage: CommandLifecycleStage, summary = "", error?: string) {
    const rec = this.commandLifecycle.find((c) => c.cmd_id === cmdId);
    if (!rec) return;
    rec.stage = stage;
    rec.timestamps[stage] = new Date().toISOString();
    if (summary) rec.summary = summary;
    if (error) rec.error = error;
  }

  getHistory(limit = 80): RuntimeLogEntry[] {
    return this.historyLog.slice(0, limit);
  }

  getErrors(limit = 60): RuntimeErrorEntry[] {
    return this.errorLog.slice(0, limit);
  }

  getCommands(limit = 80): CommandLifecycleRecord[] {
    return this.commandLifecycle.slice(0, limit);
  }

  listMacroRuns(): MacroRunStatus[] {
    return Array.from(this.runningMacros.values()).map((r) => r.status);
  }

  listRecentRuns(limit = 30): MacroRunStatus[] {
    return this.recentRuns.slice(0, limit);
  }

  getRunningMacroCount(): number {
    return this.runningMacros.size;
  }

  private getEffectiveRestartMode(ctrl: MacropadController, binding: MacropadBinding): FlowRestartMode {
    const m = binding.flow_restart_mode ?? ctrl.flow_restart_mode;
    if (m === "ignore" || m === "cancel_restart" || m === "parallel") return m;
    return "parallel";
  }

  controlMacroRun(runId: string, command: "pause" | "resume" | "stop"): MacroRunStatus | null {
    const handle = this.runningMacros.get(runId);
    if (!handle) return null;
    if (command === "stop") {
      handle.stopRequested = true;
      handle.pauseRequested = false;
      if (handle.status.status === "running" || handle.status.status === "paused") {
        handle.status.status = "stopped";
        handle.status.finished_at = new Date().toISOString();
      }
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(new Error("Makro gestoppt"));
      }
      handle.resumeResolvers.splice(0).forEach((fn) => fn());
    } else if (command === "pause" && handle.status.status === "running") {
      handle.pauseRequested = true;
      handle.status.status = "paused";
    } else if (command === "resume" && handle.status.status === "paused") {
      handle.pauseRequested = false;
      handle.status.status = "running";
      handle.resumeResolvers.splice(0).forEach((fn) => fn());
    }
    return handle.status;
  }

  private async waitAbortablePause(runHandle: ActiveRunHandle | undefined): Promise<boolean> {
    if (!runHandle) return true;
    if (runHandle.stopRequested || runHandle.abortController.signal.aborted) return false;
    if (runHandle.pauseRequested) {
      await new Promise<void>((resolve) => {
        runHandle.resumeResolvers.push(resolve);
      });
      if (runHandle.stopRequested || runHandle.abortController.signal.aborted) return false;
    }
    return true;
  }

  private async waitGateAndDelay(
    runHandle: ActiveRunHandle | undefined,
    ms: number,
  ): Promise<boolean> {
    if (!(await this.waitAbortablePause(runHandle))) return false;
    if (ms > 0) {
      const clamped = Math.min(10_000, Math.round(ms));
      const signal = runHandle?.abortController.signal;
      if (signal?.aborted) return false;
      const waitedOk = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve(true);
        }, clamped);
        const onAbort = () => {
          clearTimeout(timer);
          resolve(false);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      if (!waitedOk || runHandle?.stopRequested || signal?.aborted) return false;
      if (!(await this.waitAbortablePause(runHandle))) return false;
    }
    return true;
  }

  private buildConditionContext(
    ctrl: MacropadController,
    binding: MacropadBinding | undefined,
    dryRun: boolean,
    simVars?: Map<string, MacropadVariable>,
    isolateVars = dryRun,
  ): ConditionEvalContext {
    return {
      activeLayers: this.activeLayers.get(ctrl.id) || new Set<string>(),
      getVariable: (name) => (isolateVars && simVars?.get(name)) || this.getVariable(ctrl, name),
      getTargetState: (tid) => {
        if (/^\d+$/.test(tid)) return this.readTargetState(`bundle:${tid}`, dryRun);
        return this.readTargetState(`direct:${tid}`, dryRun);
      },
      anySmartHomeOn: () => {
        const ids = this.hooks.listSmartHomeBundleIds ? this.hooks.listSmartHomeBundleIds() : [];
        return ids.some((bid) => Boolean(this.readTargetState(`bundle:${bid}`, dryRun).on));
      },
      smartHomeConnected: Boolean(ctrl.plugin_connected),
      binding,
    };
  }

  private isControlBindingActive(
    ctrl: MacropadController,
    binding: MacropadBinding,
    trigger: string,
    dryRun: boolean,
    simVars?: Map<string, MacropadVariable>,
    control?: MacropadControl,
  ): boolean {
    if (binding.disabled || binding.action === "none") return false;
    const curProfIdx = ctrl.active_profile ?? 0;
    let triggerMatches = binding.trigger === trigger;
    if (!triggerMatches && binding.action === "encoder_function") {
      const encCfg = normalizeEncoderConfig(binding.encoder_config);
      if (trigger === "cw" || trigger === "ccw") {
        triggerMatches = true;
      } else if (trigger === "enc_press" && encCfg.press_action && encCfg.press_action !== "none") {
        const hasExplicitPress = Boolean(
          control &&
            (control.bindings || []).some(
              (other) =>
                other.id !== binding.id &&
                !other.disabled &&
                other.action !== "none" &&
                other.trigger === "enc_press" &&
                (other.profile_index === null ||
                  other.profile_index === undefined ||
                  other.profile_index === curProfIdx),
            ),
        );
        triggerMatches = !hasExplicitPress;
      }
    }
    if (!triggerMatches) return false;
    const hasCustomProf = binding.profile_index !== null && binding.profile_index !== undefined;
    if (hasCustomProf) {
      const siblingConflict =
        binding.action === "next_profile" &&
        control &&
        (control.bindings || []).some(
          (other) =>
            other.id !== binding.id &&
            !other.disabled &&
            other.trigger === trigger &&
            other.profile_index !== null &&
            other.profile_index !== undefined &&
            other.profile_index !== binding.profile_index,
        );
      // Keep standalone single-button next_profile rules working globally unless sibling profile-scoped rules exist;
      // always honor profile_index for set_profile and regular rules.
      if (binding.action !== "next_profile" || siblingConflict) {
        if (binding.profile_index !== curProfIdx) return false;
      }
    }
    if (binding.layer_index !== null && binding.layer_index !== undefined) {
      const activeIds = this.activeLayers.get(ctrl.id) || new Set<string>();
      const matchingLayer = (ctrl.layers_config || []).find((l) => l.index === binding.layer_index);
      const layerId = matchingLayer?.id || `layer_${binding.layer_index}`;
      if (!activeIds.has(layerId) && curProfIdx !== binding.layer_index) {
        return false;
      }
    }
    return evaluateCompoundCondition(
      ctrl,
      binding.compound_condition,
      binding.condition,
      this.buildConditionContext(ctrl, binding, dryRun, simVars),
    );
  }

  private async executeStepLike(
    ctrl: MacropadController,
    st: Partial<MacropadSequenceStep> & { action: string },
    steps: number,
    dryRun: boolean,
    simVars?: Map<string, MacropadVariable>,
    trigger?: string,
    runHandle?: ActiveRunHandle,
  ): Promise<{ ok: boolean; message: string; eventsToFire?: Array<{ event: AutomationEventType; meta?: Record<string, unknown> }> }> {
    const isolateVars = dryRun || Boolean(runHandle?.isolateVars);
    const effCtrl =
      st.target_controller_id && this.controllers.has(st.target_controller_id)
        ? this.controllers.get(st.target_controller_id)!
        : ctrl;
    const stepCount = Number.isFinite(steps) && steps !== 0 ? Math.trunc(steps) : 1;
    let eff = st.action;

    if (eff === "encoder_function") {
      const cfg = normalizeEncoderConfig((st as MacropadBinding).encoder_config);
      const trig = trigger || (st as MacropadBinding).trigger || "cw";
      const mult = Math.max(1, Math.abs(stepCount));
      const dir: 1 | -1 = trig === "ccw" ? -1 : stepCount < 0 ? -1 : 1;
      const isSmartHome = cfg.fn.startsWith("smarthome_");
      const isDirectLed = cfg.fn.startsWith("direct_led_");
      const isVariable = cfg.fn === "variable";
      const isPc = !isSmartHome && !isDirectLed && !isVariable;

      if (trig === "enc_press") {
        const pa = cfg.press_action || "none";
        if (pa === "none") {
          return { ok: true, message: `${dryRun ? "[SIM] " : ""}Keine Druck-Aktion konfiguriert.` };
        }
        if (pa === "next_profile") {
          const prevIdx = effCtrl.active_profile ?? 0;
          const nextIdx = switchMacropadProfile(effCtrl, undefined, 1);
          const activeSet = this.activeLayers.get(effCtrl.id) || new Set<string>();
          activeSet.delete(`layer_${prevIdx}`);
          if ((effCtrl.layers_config || []).some((l) => l.id === `layer_${nextIdx}`)) {
            activeSet.add(`layer_${nextIdx}`);
          }
          this.activeLayers.set(effCtrl.id, activeSet);
          if (!dryRun) {
            effCtrl.updated_at = new Date().toISOString();
            this.persistenceCallback?.(effCtrl);
          }
          return {
            ok: true,
            message: `${dryRun ? "[SIM] " : ""}Profil → ${effCtrl.profiles?.[nextIdx]?.name || `Profil ${nextIdx + 1}`}`,
            eventsToFire: [{ event: "profile_change", meta: { profile_index: nextIdx } }],
          };
        }
        if (cfg.fn === "app_volume" && pa === "mute") {
          const appName = String(cfg.app_name || "").trim();
          if (!appName) return { ok: false, message: "Kein App-Name für App-Lautstärke angegeben." };
          if (dryRun || !this.hooks.executeAppVolume) {
            return { ok: true, message: `${dryRun ? "[SIM] " : ""}App-Lautstärke „${appName}“: Stumm umgeschaltet.` };
          }
          return await this.hooks.executeAppVolume({ controller: effCtrl, appName, mute: true });
        }
        if (isPc || pa === "play_pause" || pa === "hotkey" || (pa === "mute" && cfg.fn === "pc_volume")) {
          return {
            ok: true,
            message: `${dryRun ? "[SIM] " : ""}Drehgeber-Druck (${pa}) lokal ausgeführt.`,
          };
        }
        if (isVariable && cfg.variable_name) {
          const defVal = cfg.reset_value ?? 0;
          if (pa === "reset") {
            this.setVariable(effCtrl, cfg.variable_name, "set", defVal, isolateVars, simVars);
            return {
              ok: true,
              message: `${dryRun ? "[SIM] " : ""}Variable „${cfg.variable_name}“ zurückgesetzt → ${defVal}`,
              eventsToFire: [{ event: "variable_change", meta: { variable: cfg.variable_name, value: defVal } }],
            };
          }
          const updated = this.setVariable(effCtrl, cfg.variable_name, "toggle", undefined, isolateVars, simVars);
          return {
            ok: true,
            message: `${dryRun ? "[SIM] " : ""}Variable „${updated.name}“ = ${String(updated.value)}`,
            eventsToFire: [{ event: "variable_change", meta: { variable: updated.name, value: updated.value } }],
          };
        }
        const activeTransport = this.activeTargetTransport.get(effCtrl.id);
        const explicitDirect = Boolean(cfg.direct_target_id);
        const explicitSmart = cfg.bundle_id !== undefined && cfg.bundle_id !== null && Number(cfg.bundle_id) > 0;
        const resolvedIsDirect =
          explicitDirect ? true : explicitSmart ? false : activeTransport ? activeTransport === "direct" : isDirectLed;
        if (resolvedIsDirect) {
          const tid = cfg.direct_target_id || effCtrl.active_direct_target_id || effCtrl.direct_targets?.[0]?.id;
          if (!tid) return { ok: false, message: "Kein Direkt-LED-Ziel konfiguriert." };
          const targetIds = tid === "__all__" ? this.resolveAllDirectTargetIds(effCtrl) : [tid];
          if (targetIds.length === 0) {
            return { ok: false, message: effCtrl.all_targets_mode === "connected" ? "Keine verbundenen Direkt-LEDs verfügbar." : "Kein Direkt-LED-Ziel konfiguriert." };
          }
          const anyOn = targetIds.some((id) => this.readTargetState(`direct:${id}`, dryRun).on);
          const msgs: string[] = [];
          for (const targetId of targetIds) {
            const state = this.readTargetState(`direct:${targetId}`, dryRun);
            if (pa === "reset") {
              const rv = cfg.reset_value ?? resolveEncoderConfigDefaults(cfg.fn).reset_value ?? 80;
              if (cfg.fn === "direct_led_hue" || cfg.fn === "smarthome_hue") state.color = hslToHex(rv, 90, 50);
              else if (cfg.fn === "direct_led_white" || cfg.fn === "smarthome_white") state.white = Math.round(rv);
              else state.brightness = Math.round(rv);
              state.on = rv > 0 || cfg.fn === "direct_led_hue" || cfg.fn === "smarthome_hue";
            } else {
              state.on = tid === "__all__" ? !anyOn : !state.on;
            }
            msgs.push(`${targetId}: ${state.on ? "EIN" : "AUS"}`);
          }
          return {
            ok: true,
            message: `${dryRun ? "[SIM] " : ""}Direkt-LED (${targetIds.length} Ziel${targetIds.length === 1 ? "" : "e"}): ${msgs.join(", ")}`,
          };
        }
        // SmartHome press action
        let bid = Number(cfg.bundle_id ?? st.bundle_id ?? effCtrl.active_smarthome_bundle_id ?? 0);
        if (bid === -2 || bid === 0) {
          bid = Number(effCtrl.active_smarthome_bundle_id ?? this.hooks.listSmartHomeBundleIds?.()[0] ?? 0);
        }
        const ids =
          bid === -1
            ? this.resolveAllSmartHomeBundleIds(effCtrl)
            : Number.isInteger(bid) && bid > 0
              ? [bid]
              : [];
        if (ids.length === 0) {
          return { ok: false, message: effCtrl.all_targets_mode === "connected" ? "Keine verbundenen SmartHome-LEDs verfügbar." : "Kein SmartHome-Zielgerät für Drehgeber ausgewählt." };
        }
        const msgs: string[] = [];
        for (const targetBid of ids) {
          const vt = this.readTargetState(`bundle:${targetBid}`, dryRun);
          const payload: Record<string, unknown> = {};
          if (pa === "mute" && cfg.fn === "smarthome_volume") {
            const rv = cfg.reset_value ?? 40;
            vt.volume = vt.volume > 0 ? 0 : rv;
            payload.volume = vt.volume;
          } else if (pa === "reset") {
            const rv = cfg.reset_value ?? resolveEncoderConfigDefaults(cfg.fn).reset_value ?? 50;
            if (cfg.fn === "smarthome_temp") {
              vt.target_temp = Math.round(rv * 2) / 2;
              payload.target_temp = vt.target_temp;
            } else if (cfg.fn === "smarthome_volume") {
              vt.volume = Math.round(rv);
              payload.volume = vt.volume;
            } else if (cfg.fn === "smarthome_hue") {
              vt.color = hslToHex(rv, vt.saturation || 90, 50);
              vt.on = true;
              payload.on = true;
              payload.color = vt.color;
            } else if (cfg.fn === "smarthome_white") {
              vt.white = Math.round(rv);
              vt.on = true;
              payload.on = true;
              payload.white = vt.white;
            } else if (cfg.fn === "smarthome_speed") {
              vt.speed = Math.round(rv);
              vt.on = vt.speed > 0;
              payload.on = vt.on;
              payload.speed = vt.speed;
            } else if (cfg.fn === "smarthome_position") {
              vt.position = Math.round(rv);
              vt.on = vt.position > 0;
              payload.position = vt.position;
            } else {
              vt.brightness = Math.round(rv);
              vt.on = vt.brightness > 0;
              payload.on = vt.on;
              payload.brightness = vt.brightness;
            }
          } else {
            vt.on = !vt.on;
            payload.on = vt.on;
          }
          if (!dryRun && this.hooks.executeSmartHomeBundle) {
            const r = await this.hooks.executeSmartHomeBundle({
              controller: effCtrl,
              bundleId: targetBid,
              value: payload,
            });
            if (!r.ok) return { ok: false, message: r.message };
            msgs.push(r.message);
          } else {
            msgs.push(`${dryRun ? "[SIM] " : ""}SmartHome #${targetBid} (${pa})`);
          }
        }
        return { ok: true, message: msgs.join(" | ") };
      }

      // Encoder turn (cw / ccw)
      if (cfg.fn === "app_volume") {
        const appName = String(cfg.app_name || "").trim();
        const delta = Math.round((Number(cfg.step) || 5) * dir * mult);
        if (!appName) return { ok: false, message: "Kein App-Name für App-Lautstärke angegeben." };
        if (dryRun || !this.hooks.executeAppVolume) {
          return {
            ok: true,
            message: `${dryRun ? "[SIM] " : ""}App-Lautstärke „${appName}“ ${delta >= 0 ? `+${delta}` : delta}%.`,
          };
        }
        return await this.hooks.executeAppVolume({ controller: effCtrl, appName, delta });
      }
      if (isPc) {
        return {
          ok: true,
          message: `${dryRun ? "[SIM] " : ""}PC-Drehgeber (${cfg.fn}, ${dir > 0 ? "↻" : "↺"} ×${mult}) ausgeführt.`,
        };
      }

      const defs = resolveEncoderConfigDefaults(cfg.fn);
      const stepCfg = {
        mode: "relative" as const,
        min: cfg.min ?? defs.min ?? 0,
        max: cfg.max ?? defs.max ?? 100,
        step: cfg.step ?? defs.step ?? 5,
        direction: dir,
        bounds: cfg.bounds || defs.bounds || "clamp",
      };

      if (isVariable) {
        const varName = cfg.variable_name || "encoder_val";
        const cur = Number((isolateVars ? simVars?.get(varName) : this.getVariable(effCtrl, varName))?.value ?? stepCfg.min);
        const res = computeValueStep(cur, stepCfg, mult);
        this.setVariable(effCtrl, varName, "set", res.value, isolateVars, simVars);
        return {
          ok: true,
          message: `${dryRun ? "[SIM] " : ""}Variable „${varName}“ → ${res.value}`,
          eventsToFire: [{ event: "variable_change", meta: { variable: varName, value: res.value } }],
        };
      }

      const activeTurnTransport = this.activeTargetTransport.get(effCtrl.id);
      const explicitTurnDirect = Boolean(cfg.direct_target_id);
      const explicitTurnSmart = cfg.bundle_id !== undefined && cfg.bundle_id !== null && Number(cfg.bundle_id) > 0;
      const turnIsDirect =
        explicitTurnDirect ? true : explicitTurnSmart ? false : activeTurnTransport ? activeTurnTransport === "direct" : isDirectLed;
      if (turnIsDirect) {
        const tid = cfg.direct_target_id || effCtrl.active_direct_target_id || effCtrl.direct_targets?.[0]?.id;
        if (!tid) return { ok: false, message: "Kein Direkt-LED-Ziel konfiguriert." };
        const targetIds = tid === "__all__" ? this.resolveAllDirectTargetIds(effCtrl) : [tid];
        if (targetIds.length === 0) {
          return { ok: false, message: effCtrl.all_targets_mode === "connected" ? "Keine verbundenen Direkt-LEDs verfügbar." : "Kein Direkt-LED-Ziel konfiguriert." };
        }
        const msgs: string[] = [];
        for (const targetId of targetIds) {
          const state = this.readTargetState(`direct:${targetId}`, dryRun);
          if (cfg.fn === "direct_led_hue" || cfg.fn === "smarthome_hue") {
            const curH = hexToHsl(state.color).h;
            const res = computeValueStep(curH, stepCfg, mult);
            state.color = hslToHex(res.value, 90, 50);
            state.on = true;
            msgs.push(`${targetId}: Farbton ${Math.round(res.value)}° (${state.color})`);
          } else if (cfg.fn === "direct_led_white" || cfg.fn === "smarthome_white") {
            const res = computeValueStep(state.white ?? 0, stepCfg, mult);
            state.white = Math.round(res.value);
            state.on = true;
            msgs.push(`${targetId}: Weiß ${state.white}%`);
          } else {
            const res = computeValueStep(state.brightness ?? 80, stepCfg, mult);
            state.brightness = Math.round(res.value);
            state.on = state.brightness > 0;
            msgs.push(`${targetId}: Helligkeit ${state.brightness}%`);
          }
        }
        return {
          ok: true,
          message: `${dryRun ? "[SIM] " : ""}Direkt-LED (${msgs.join(" | ")})`,
        };
      }

      // SmartHome turn (unified with active target)
      let bid = Number(cfg.bundle_id ?? st.bundle_id ?? effCtrl.active_smarthome_bundle_id ?? 0);
      if (bid === -2 || bid === 0) {
        bid = Number(effCtrl.active_smarthome_bundle_id ?? this.hooks.listSmartHomeBundleIds?.()[0] ?? 0);
      }
      const ids =
        bid === -1
          ? this.resolveAllSmartHomeBundleIds(effCtrl)
          : Number.isInteger(bid) && bid > 0
            ? [bid]
            : [];
      if (ids.length === 0) {
        return { ok: false, message: effCtrl.all_targets_mode === "connected" ? "Keine verbundenen SmartHome-LEDs verfügbar." : "Kein SmartHome-Zielgerät für Drehgeber ausgewählt." };
      }
      const msgs: string[] = [];
      for (const targetBid of ids) {
        const vt = this.readTargetState(`bundle:${targetBid}`, dryRun);
        const payload: Record<string, unknown> = {};
        let desc = "";
        if (cfg.fn === "smarthome_temp") {
          const cur = Number.isFinite(Number(vt.target_temp)) ? Number(vt.target_temp) : 21;
          const res = computeValueStep(cur, stepCfg, mult);
          vt.target_temp = Math.max(5, Math.min(35, Math.round(res.value * 2) / 2));
          payload.target_temp = vt.target_temp;
          desc = `${vt.target_temp} °C`;
        } else if (cfg.fn === "smarthome_volume") {
          const cur = Number.isFinite(Number(vt.volume)) ? Number(vt.volume) : 50;
          const res = computeValueStep(cur, stepCfg, mult);
          vt.volume = Math.round(res.value);
          payload.volume = vt.volume;
          desc = `Lautstärke ${vt.volume}%`;
        } else if (cfg.fn === "smarthome_hue") {
          const curH = hexToHsl(vt.color).h;
          const res = computeValueStep(curH, stepCfg, mult);
          vt.color = hslToHex(res.value, vt.saturation || 90, 50);
          vt.on = true;
          payload.on = true;
          payload.color = vt.color;
          desc = `Farbe ${vt.color}`;
        } else if (cfg.fn === "smarthome_white") {
          const res = computeValueStep(vt.white ?? 0, stepCfg, mult);
          vt.white = Math.round(res.value);
          vt.on = true;
          payload.on = true;
          payload.white = vt.white;
          desc = `Weiß ${vt.white}%`;
        } else if (cfg.fn === "smarthome_speed") {
          const cur = Number.isFinite(Number(vt.speed)) ? Number(vt.speed) : 50;
          const res = computeValueStep(cur, stepCfg, mult);
          vt.speed = Math.round(res.value);
          vt.on = vt.speed > 0;
          payload.on = vt.on;
          payload.speed = vt.speed;
          desc = `Geschwindigkeit ${vt.speed}%`;
        } else if (cfg.fn === "smarthome_position") {
          const cur = Number.isFinite(Number(vt.position)) ? Number(vt.position) : 0;
          const res = computeValueStep(cur, stepCfg, mult);
          vt.position = Math.round(res.value);
          vt.on = vt.position > 0;
          payload.position = vt.position;
          desc = `Position ${vt.position}%`;
        } else {
          const res = computeValueStep(vt.brightness ?? 100, stepCfg, mult);
          vt.brightness = Math.round(res.value);
          vt.on = vt.brightness > 0;
          payload.on = vt.on;
          payload.brightness = vt.brightness;
          desc = `Helligkeit ${vt.brightness}%`;
        }
        if (!dryRun && this.hooks.executeSmartHomeBundle) {
          const r = await this.hooks.executeSmartHomeBundle({
            controller: effCtrl,
            bundleId: targetBid,
            value: payload,
          });
          if (!r.ok) return { ok: false, message: r.message };
          msgs.push(`${r.message} (${desc})`);
        } else {
          msgs.push(`${dryRun ? "[SIM] " : ""}SmartHome #${targetBid} → ${desc}`);
        }
      }
      return { ok: true, message: msgs.join(" | ") };
    }

    if (eff === "mode_step") {
      const mode = effCtrl.active_encoder_mode || "brightness";
      eff =
        mode === "hue"
          ? "step_hue"
          : mode === "white"
            ? "step_white"
            : mode === "saturation" || mode === "color_temp" || mode === "volume" || mode === "effect_speed"
              ? "value_change"
              : "step_brightness";
    }

    if (eff === "value_change") {
      const cfg: ValueChangeConfig = st.value_change || {
        target_type:
          st.bundle_id != null
            ? "smarthome"
            : st.target_kind === "variable"
              ? "variable"
              : st.target_kind === "led_group"
                ? "led_group"
                : "direct_led",
        target_id: st.direct_target_id || effCtrl.active_direct_target_id || null,
        bundle_id: st.bundle_id ?? effCtrl.active_smarthome_bundle_id ?? null,
        property:
          effCtrl.active_encoder_mode === "hue"
            ? "hue"
            : effCtrl.active_encoder_mode === "saturation"
              ? "saturation"
              : effCtrl.active_encoder_mode === "color_temp"
                ? "color_temp"
                : effCtrl.active_encoder_mode === "volume"
                  ? "volume"
                  : effCtrl.active_encoder_mode === "white"
                    ? "white"
                    : effCtrl.active_encoder_mode === "effect_speed"
                      ? "effect_speed"
                      : "brightness",
        mode: "relative",
        min: 0,
        max: effCtrl.active_encoder_mode === "hue" ? 360 : effCtrl.active_encoder_mode === "color_temp" ? 6500 : 100,
        step: Math.abs(Number(st.step ?? 5)),
        direction: Number(st.step ?? 5) < 0 ? -1 : 1,
        bounds: "clamp",
      };
      const mult = Math.abs(stepCount);
      const effectiveCfg =
        stepCount < 0 && cfg.direction === undefined
          ? { ...cfg, direction: -1 as const }
          : stepCount < 0
            ? { ...cfg, direction: (cfg.direction === -1 ? 1 : -1) as 1 | -1 }
            : cfg;

      if (cfg.target_type === "variable" && cfg.variable_name) {
        const cur = Number((isolateVars ? simVars?.get(cfg.variable_name) : this.getVariable(effCtrl, cfg.variable_name))?.value ?? cfg.start_value ?? cfg.min ?? 0);
        const res = computeValueStep(cur, effectiveCfg, mult);
        if (cfg.bounds === "bounce") cfg.direction = res.nextDirection;
        this.setVariable(effCtrl, cfg.variable_name, "set", res.value, isolateVars, simVars);
        return {
          ok: true,
          message: `Variable „${cfg.variable_name}“ → ${res.value}`,
          eventsToFire: [{ event: "variable_change", meta: { variable: cfg.variable_name, value: res.value } }],
        };
      }

      if (cfg.target_type === "smarthome" && cfg.bundle_id != null) {
        const key = `bundle:${cfg.bundle_id}`;
        const curState = this.readTargetState(key, dryRun);
        const prop = cfg.property;
        const curNum =
          prop === "hue"
            ? hexToHsl(curState.color).h
            : Number((curState as unknown as Record<string, unknown>)[prop] ?? cfg.start_value ?? 50);
        const res = computeValueStep(curNum, effectiveCfg, mult);
        if (cfg.bounds === "bounce") cfg.direction = res.nextDirection;
        const payload: Record<string, unknown> = {};
        if (prop === "hue") {
          payload.on = true;
          payload.color = hslToHex(res.value, curState.saturation || 90, 50);
          curState.color = String(payload.color);
        } else if (prop === "brightness" || prop === "white") {
          payload[prop] = Math.round(res.value);
          if (prop === "brightness") payload.on = res.value > 0;
          (curState as unknown as Record<string, unknown>)[prop] = Math.round(res.value);
        } else {
          (curState as unknown as Record<string, unknown>)[prop] = res.value;
        }
        if (!dryRun && this.hooks.executeSmartHomeBundle && Object.keys(payload).length > 0) {
          const r = await this.hooks.executeSmartHomeBundle({
            controller: effCtrl,
            bundleId: Number(cfg.bundle_id),
            value: payload,
          });
          return { ok: r.ok, message: `${r.message} (${prop}: ${res.value})` };
        }
        return {
          ok: true,
          message: `${dryRun ? "[SIM] " : ""}SmartHome #${cfg.bundle_id} ${prop} → ${res.value}`,
        };
      }

      const targetId = cfg.target_id || effCtrl.active_direct_target_id || effCtrl.direct_targets?.[0]?.id || "default";
      const curState = this.readTargetState(`direct:${targetId}`, dryRun);
      const prop = cfg.property;
      const curNum =
        prop === "hue"
          ? hexToHsl(curState.color).h
          : Number((curState as unknown as Record<string, unknown>)[prop] ?? cfg.start_value ?? 50);
      const res = computeValueStep(curNum, effectiveCfg, mult);
      if (cfg.bounds === "bounce") cfg.direction = res.nextDirection;
      if (prop === "hue") {
        curState.on = true;
        curState.color = hslToHex(res.value, 90, 50);
      } else {
        (curState as unknown as Record<string, unknown>)[prop] = res.value;
        if (prop === "brightness") curState.on = res.value > 0;
      }
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Direkt-LED „${targetId}“ ${prop} → ${res.value}`,
      };
    }

    if (eff === "variable_set" && st.variable_op) {
      const updated = this.setVariable(
        effCtrl,
        st.variable_op.name,
        st.variable_op.op,
        st.variable_op.value,
        isolateVars,
        simVars,
      );
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Variable „${updated.name}“ = ${String(updated.value)}`,
        eventsToFire: [{ event: "variable_change", meta: { variable: updated.name, value: updated.value } }],
      };
    }

    if (eff === "timer_control" && st.timer_op) {
      const key = `${effCtrl.id}:${st.timer_op.timer_id}`;
      const existing = this.timers.get(key) || {
        controllerId: effCtrl.id,
        timerId: st.timer_op.timer_id,
        intervalMs: Math.max(100, st.timer_op.interval_ms || 1000),
        repeat: st.timer_op.repeat !== false,
        variableName: st.timer_op.variable_name,
        active: false,
        nextTickMs: Date.now() + Math.max(100, st.timer_op.interval_ms || 1000),
        ticks: 0,
      };
      if (st.timer_op.op === "start") existing.active = true;
      else if (st.timer_op.op === "stop") existing.active = false;
      else if (st.timer_op.op === "toggle") existing.active = !existing.active;
      else if (st.timer_op.op === "reset") {
        existing.ticks = 0;
        existing.nextTickMs = Date.now() + existing.intervalMs;
      }
      this.timers.set(key, existing);
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Timer „${existing.timerId}“ → ${existing.active ? "läuft" : "gestoppt"}`,
      };
    }

    if (eff === "layer_switch" || eff === "layer_toggle" || eff === "layer_hold" || eff === "layer_pop") {
      const layerSet = this.activeLayers.get(effCtrl.id) || new Set<string>();
      const lid = st.target_layer_id || `layer_${st.target_profile_index ?? 0}`;
      if (eff === "layer_switch") {
        layerSet.clear();
        layerSet.add(lid);
      } else if (eff === "layer_toggle") {
        if (layerSet.has(lid)) layerSet.delete(lid);
        else layerSet.add(lid);
      } else if (eff === "layer_hold") {
        layerSet.add(lid);
      } else if (eff === "layer_pop") {
        layerSet.delete(lid);
        if (layerSet.size === 0) layerSet.add(`layer_${effCtrl.active_profile || 0}`);
      }
      this.activeLayers.set(effCtrl.id, layerSet);
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Aktive Ebenen: ${Array.from(layerSet).join(", ")}`,
        eventsToFire: [{ event: "layer_change", meta: { layer_id: lid } }],
      };
    }

    if (eff === "led_group_set" && st.led_group_op) {
      const op = st.led_group_op;
      const grp = (effCtrl.led_groups || []).find((g) => g.id === op.group_id);
      if (!grp) return { ok: false, message: `LED-Gruppe '${op.group_id}' nicht gefunden.` };
      if (!dryRun) {
        if (op.mode === "off") grp.brightness = 0;
        else if (op.mode === "on") grp.brightness = op.brightness ?? 100;
        else if (op.mode === "toggle") grp.brightness = (grp.brightness ?? 0) > 0 ? 0 : 80;
        else if (op.mode === "color" && op.color) grp.color = op.color;
        else if (op.mode === "brightness" && op.brightness !== undefined) grp.brightness = op.brightness;
        this.persistenceCallback?.(effCtrl);
      }
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}LED-Gruppe „${grp.name}“ (${op.mode}) aktualisiert.`,
      };
    }

    if ((eff === "led_effect_start" || eff === "led_effect_stop") && st.led_group_op) {
      const op = st.led_group_op;
      if (!effCtrl.led_effects) effCtrl.led_effects = [];
      if (eff === "led_effect_stop") {
        if (!dryRun) {
          for (const e of effCtrl.led_effects) {
            if (e.group_id === op.group_id || op.group_id === "__all__") e.active = false;
          }
          this.persistenceCallback?.(effCtrl);
        }
        return { ok: true, message: `${dryRun ? "[SIM] " : ""}LED-Effekt gestoppt.` };
      }
      const effect: MacropadLedEffect = {
        id: `eff_${op.group_id}`,
        name: `Effekt ${op.effect_kind || "pulse"}`,
        group_id: op.group_id,
        kind: op.effect_kind || "pulse",
        color: op.color || "#0284c7",
        secondary_color: op.secondary_color,
        speed_ms: op.speed_ms || 1200,
        brightness: op.brightness ?? 85,
        duration_ms: op.duration_ms,
        active: true,
      };
      if (!dryRun) {
        const idx = effCtrl.led_effects.findIndex((e) => e.id === effect.id);
        if (idx >= 0) effCtrl.led_effects[idx] = effect;
        else effCtrl.led_effects.push(effect);
        this.persistenceCallback?.(effCtrl);
      }
      return { ok: true, message: `${dryRun ? "[SIM] " : ""}LED-Effekt „${effect.kind}“ gestartet.` };
    }

    if (eff === "open_program") {
      const preset = String(st.program_preset || "");
      if (!preset) return { ok: false, message: "Kein Programm-Preset ausgewählt." };
      if (dryRun) {
        return { ok: true, message: `[SIM] Systemaktion „${preset}“ würde gestartet werden.` };
      }
      if (!this.hooks.launchProgram) {
        return { ok: false, message: "System-Programmstart ist nur im lokalen Desktop-Modus verfügbar." };
      }
      return await this.hooks.launchProgram({ preset, args: st.program_args });
    }

    if (eff === "next_profile" || eff === "set_profile") {
      const prevIdx = effCtrl.active_profile ?? 0;
      const dir = Number(st.step) < 0 ? -1 : 1;
      const nextIdx = switchMacropadProfile(
        effCtrl,
        eff === "set_profile" ? st.target_profile_index : undefined,
        eff === "next_profile" ? dir : undefined,
      );
      const activeSet = this.activeLayers.get(effCtrl.id) || new Set<string>();
      activeSet.delete(`layer_${prevIdx}`);
      if ((effCtrl.layers_config || []).some((l) => l.id === `layer_${nextIdx}`)) {
        activeSet.add(`layer_${nextIdx}`);
      }
      this.activeLayers.set(effCtrl.id, activeSet);
      if (!dryRun) {
        effCtrl.updated_at = new Date().toISOString();
        this.persistenceCallback?.(effCtrl);
      }
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Profil → ${effCtrl.profiles?.[nextIdx]?.name || `Profil ${nextIdx + 1}`}`,
        eventsToFire: [{ event: "profile_change", meta: { profile_index: nextIdx } }],
      };
    }

    if (eff === "toggle_flag") {
      const fIdx = Math.max(0, Math.min(7, Math.trunc(Number(st.flag_index) || 0)));
      if (!Array.isArray(effCtrl.runtime_flags)) effCtrl.runtime_flags = Array(8).fill(false);
      const nextVal = st.flag_value === true ? true : st.flag_value === false ? false : !effCtrl.runtime_flags[fIdx];
      if (!dryRun) {
        effCtrl.runtime_flags[fIdx] = nextVal;
        this.persistenceCallback?.(effCtrl);
      }
      return { ok: true, message: `${dryRun ? "[SIM] " : ""}Merker #${fIdx + 1} → ${nextVal ? "EIN" : "AUS"}` };
    }

    if (eff === "cycle_mode") {
      const encModes: MacropadEncoderMode[] = ["brightness", "hue", "white", "saturation", "color_temp"];
      const curIdx = encModes.indexOf(effCtrl.active_encoder_mode || "brightness");
      const nextMode = encModes[(curIdx + 1) % encModes.length];
      if (!dryRun) {
        effCtrl.active_encoder_mode = nextMode;
        this.persistenceCallback?.(effCtrl);
      }
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Drehgeber-Modus → ${nextMode}`,
        eventsToFire: [{ event: "encoder_mode_change", meta: { mode: nextMode } }],
      };
    }

    if (eff === "scene" || String(eff) === "scene_activate") {
      const rec = st as unknown as Record<string, unknown>;
      const sceneId = Number(rec.scene_id ?? 0);
      const waitForScene = rec.wait_for_scene !== false;
      if (!Number.isInteger(sceneId) || sceneId <= 0) {
        return { ok: false, message: "Keine gültige Szenen-ID zugewiesen." };
      }
      if (dryRun || !this.hooks.executeScene) {
        return {
          ok: true,
          message: `${dryRun ? "[SIM] " : ""}Szene #${sceneId} ${waitForScene ? "ausgelöst" : "im Hintergrund gestartet"}.`,
        };
      }
      const signal = runHandle?.abortController.signal;
      if (signal?.aborted) {
        return { ok: false, message: `Szene #${sceneId} abgebrochen.` };
      }
      if (!waitForScene) {
        const bgTask = this.hooks
          .executeScene({ controller: effCtrl, sceneId, signal })
          .then((res) => {
            if (!res.ok && !signal?.aborted) {
              this.recordError({
                controller_id: effCtrl.id,
                source: "scene_background",
                message: res.message || `Szene #${sceneId} fehlgeschlagen.`,
                simulated: false,
              });
            }
          })
          .catch((err) => {
            if (signal?.aborted) return;
            this.recordError({
              controller_id: effCtrl.id,
              source: "scene_background",
              message: err instanceof Error ? err.message : `Szene #${sceneId} Fehler.`,
              simulated: false,
            });
          });
        if (runHandle) {
          runHandle.backgroundTasks.push(bgTask);
        }
        return { ok: true, message: `Szene #${sceneId} im Hintergrund gestartet.` };
      }
      try {
        const res = await this.hooks.executeScene({ controller: effCtrl, sceneId, signal });
        if (signal?.aborted) return { ok: false, message: `Szene #${sceneId} abgebrochen.` };
        return { ok: res.ok, message: res.message };
      } catch (err) {
        if (signal?.aborted) return { ok: false, message: `Szene #${sceneId} abgebrochen.` };
        return { ok: false, message: err instanceof Error ? err.message : `Szene #${sceneId} fehlgeschlagen.` };
      }
    }

    if (eff === "select_target") {
      if (st.bundle_id !== undefined && st.bundle_id !== null && Number(st.bundle_id) !== 0) {
        const res = this.selectActiveTarget(effCtrl, { kind: "smarthome", bundleId: Number(st.bundle_id) }, dryRun);
        return { ok: res.ok, message: `${dryRun ? "[SIM] " : ""}Ziel gewählt: ${res.label} (Rev. ${res.revision})` };
      }
      const tid = st.direct_target_id || effCtrl.direct_targets?.[0]?.id;
      if (!tid) return { ok: false, message: "Kein Ziel zum Auswählen angegeben." };
      const res = this.selectActiveTarget(effCtrl, { kind: "direct", directId: tid }, dryRun);
      return { ok: res.ok, message: `${dryRun ? "[SIM] " : ""}Ziel gewählt: ${res.label} (Rev. ${res.revision})` };
    }

    if (eff === "cycle_target") {
      const includeAll = (st as unknown as Record<string, unknown>).include_all !== false;
      const list = this.getUnifiedTargetList(effCtrl, includeAll);
      if (list.length === 0) return { ok: false, message: "Keine LED-Ziele zum Durchschalten vorhanden." };
      const curTransport = this.activeTargetTransport.get(effCtrl.id);
      const curIdx = list.findIndex((item) => {
        if (curTransport === "smarthome" && item.kind === "smarthome") return item.id === effCtrl.active_smarthome_bundle_id;
        if (curTransport === "direct" && item.kind === "direct") return item.id === effCtrl.active_direct_target_id;
        return (item.kind === "direct" && item.id === effCtrl.active_direct_target_id) ||
          (item.kind === "smarthome" && item.id === effCtrl.active_smarthome_bundle_id);
      });
      const dir = Number(st.step ?? 1) < 0 ? -1 : 1;
      const nextIdx = curIdx < 0 ? 0 : (curIdx + dir + list.length) % list.length;
      const picked = list[nextIdx];
      const res = this.selectActiveTarget(
        effCtrl,
        picked.kind === "direct"
          ? { kind: "direct", directId: String(picked.id) }
          : { kind: "smarthome", bundleId: Number(picked.id) },
        dryRun,
      );
      return { ok: true, message: `${dryRun ? "[SIM] " : ""}Aktives Ziel: ${res.label} (Rev. ${res.revision})` };
    }

    if (eff === "app_volume") {
      const rec = st as unknown as Record<string, unknown>;
      const appName = String(rec.app_name || "").trim();
      if (!appName) return { ok: false, message: "Kein App-Name für App-Lautstärke angegeben." };
      const mute = rec.volume_mute === true ? true : undefined;
      const percent = rec.volume_percent !== undefined && Number.isFinite(Number(rec.volume_percent))
        ? Math.max(0, Math.min(100, Math.round(Number(rec.volume_percent))))
        : undefined;
      const delta = mute || percent !== undefined
        ? undefined
        : Number.isFinite(Number(rec.volume_delta))
          ? Math.round(Number(rec.volume_delta))
          : Number.isFinite(Number(st.step))
            ? Math.round(Number(st.step))
            : 5;
      if (dryRun || !this.hooks.executeAppVolume) {
        const desc = mute ? "Stumm umgeschaltet" : percent !== undefined ? `auf ${percent}%` : `${(delta ?? 0) >= 0 ? "+" : ""}${delta ?? 0}%`;
        return { ok: true, message: `${dryRun ? "[SIM] " : ""}App-Lautstärke „${appName}“: ${desc}.` };
      }
      return await this.hooks.executeAppVolume({ controller: effCtrl, appName, delta, percent, mute });
    }

    if (eff === "hotkey" || eff === "text" || eff === "media" || eff === "ble_command" || eff === "stop_repeat" || eff === "led_feedback" || eff === "esp_restart") {
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Lokaler Befehl (${eff}) ausgeführt.`,
      };
    }

    // Direct LED / SmartHome target operations (supports "__all__" and all_targets_mode)
    if (st.target_kind === "direct_led" || (st.direct_target_id && !st.bundle_id)) {
      const tid = st.direct_target_id || effCtrl.active_direct_target_id || effCtrl.direct_targets?.[0]?.id;
      if (!tid) return { ok: false, message: "Kein Direkt-LED-Ziel konfiguriert." };
      const targetIds = tid === "__all__" ? this.resolveAllDirectTargetIds(effCtrl) : [tid];
      if (targetIds.length === 0) {
        return {
          ok: false,
          message:
            effCtrl.all_targets_mode === "connected"
              ? "Keine verbundenen Direkt-LEDs für „Alle“ verfügbar."
              : "Kein Direkt-LED-Ziel konfiguriert.",
        };
      }
      const anyOn = targetIds.some((id) => this.readTargetState(`direct:${id}`, dryRun).on);
      const msgs: string[] = [];
      for (const targetId of targetIds) {
        const state = this.readTargetState(`direct:${targetId}`, dryRun);
        if (eff === "toggle") state.on = tid === "__all__" ? !anyOn : !state.on;
        else if (eff === "turn_on") {
          state.on = true;
          if (st.brightness !== undefined) state.brightness = st.brightness;
        } else if (eff === "turn_off") {
          state.on = false;
        } else if (eff === "step_brightness") {
          state.brightness = stepBrightness(state.brightness, Number(st.step ?? 10) * stepCount);
          state.on = state.brightness > 0;
        } else if (eff === "step_hue") {
          state.color = stepHueHex(state.color, Number(st.step ?? 24) * stepCount);
          state.on = true;
        } else if (eff === "step_white") {
          state.white = stepBrightness(state.white, Number(st.step ?? 10) * stepCount);
          state.on = true;
        } else if (eff === "set_color") {
          state.color = st.color || "#ffffff";
          state.on = true;
        }
        msgs.push(`${targetId}: ${state.on ? "EIN" : "AUS"}, ${state.brightness}%`);
      }
      return {
        ok: true,
        message: `${dryRun ? "[SIM] " : ""}Direkt-LED (${targetIds.length} Ziel${targetIds.length === 1 ? "" : "e"}): ${msgs.join(" | ")}`,
      };
    }

    // SmartHome target (honors all_targets_mode for -1 / __all__)
    let bid = Number(st.bundle_id);
    if (bid === -2) {
      bid = Number(effCtrl.active_smarthome_bundle_id ?? this.hooks.listSmartHomeBundleIds?.()[0] ?? 0);
    }
    if (!Number.isInteger(bid) || (bid <= 0 && bid !== -1)) {
      return { ok: false, message: "Ziel-Bündel nicht gefunden oder nicht zugewiesen." };
    }

    const ids =
      bid === -1
        ? this.resolveAllSmartHomeBundleIds(effCtrl)
        : [bid];
    if (ids.length === 0) {
      return {
        ok: false,
        message:
          effCtrl.all_targets_mode === "connected"
            ? "Keine verbundenen SmartHome-LEDs für „Alle“ verfügbar."
            : "Kein steuerbares SmartHome-Bündel verfügbar.",
      };
    }

    const msgs: string[] = [];
    for (const targetBid of ids) {
      const vt = this.readTargetState(`bundle:${targetBid}`, dryRun);
      const payload: Record<string, unknown> = {};
      if (eff === "toggle") {
        vt.on = !vt.on;
        payload.on = vt.on;
      } else if (eff === "turn_on") {
        vt.on = true;
        payload.on = true;
        if (st.brightness !== undefined) {
          vt.brightness = st.brightness;
          payload.brightness = st.brightness;
        }
      } else if (eff === "turn_off") {
        vt.on = false;
        payload.on = false;
      } else if (eff === "step_brightness") {
        vt.brightness = stepBrightness(vt.brightness, Number(st.step ?? 10) * stepCount);
        vt.on = vt.brightness > 0;
        payload.on = vt.on;
        payload.brightness = vt.brightness;
      } else if (eff === "step_white") {
        vt.white = stepBrightness(vt.white, Number(st.step ?? 10) * stepCount);
        vt.on = true;
        payload.on = true;
        payload.white = vt.white;
      } else if (eff === "step_hue") {
        vt.color = stepHueHex(vt.color, Number(st.step ?? 24) * stepCount);
        vt.on = true;
        payload.on = true;
        payload.color = vt.color;
      } else if (eff === "set_color") {
        vt.color = st.color || "#ffffff";
        vt.on = true;
        payload.on = true;
        payload.color = vt.color;
      } else if (eff === "set_bundle") {
        Object.assign(vt, st.value || { on: true });
        Object.assign(payload, st.value || { on: true });
      }

      if (!dryRun && this.hooks.executeSmartHomeBundle) {
        const res = await this.hooks.executeSmartHomeBundle({
          controller: effCtrl,
          bundleId: targetBid,
          value: payload,
        });
        if (!res.ok) return { ok: false, message: res.message };
        msgs.push(res.message);
      } else {
        msgs.push(`${dryRun ? "[SIM] " : ""}SmartHome #${targetBid} → ${eff}`);
      }
    }

    return { ok: true, message: msgs.join(" | ") };
  }

  private async runFlowBlocks(
    ctrl: MacropadController,
    blocks: FlowBlock[],
    steps: number,
    dryRun: boolean,
    simVars: Map<string, MacropadVariable>,
    trace: MacroRunTraceStep[],
    runHandle?: ActiveRunHandle,
  ): Promise<{ ok: boolean; events: Array<{ event: AutomationEventType; meta?: Record<string, unknown> }> }> {
    let allOk = true;
    const events: Array<{ event: AutomationEventType; meta?: Record<string, unknown> }> = [];
    const isolateVars = dryRun || Boolean(runHandle?.isolateVars);

    for (const block of blocks) {
      if (block.disabled) continue;
      if (runHandle?.stopRequested || runHandle?.abortController.signal.aborted) break;
      const t0 = Date.now();

      try {
        if (block.kind === "delay") {
          const ok = await this.waitGateAndDelay(runHandle, block.delay_ms || 0);
          trace.push({
            block_id: block.id,
            kind: block.kind,
            label: block.label || `Pause (${block.delay_ms || 0} ms)`,
            ok,
            simulated: dryRun,
            message: ok ? `Gewartet: ${block.delay_ms || 0} ms` : "Abgebrochen",
            duration_ms: Date.now() - t0,
          });
          if (!ok) {
            allOk = false;
            break;
          }
          continue;
        }

        if (block.kind === "condition") {
          const passed = evaluateCompoundCondition(
            ctrl,
            block.condition,
            undefined,
            this.buildConditionContext(ctrl, undefined, dryRun, simVars, isolateVars),
          );
          trace.push({
            block_id: block.id,
            kind: block.kind,
            label: block.label || "Bedingung",
            ok: true,
            simulated: dryRun,
            message: passed ? "Wahr (Dann-Zweig)" : "Falsch (Sonst-Zweig)",
            duration_ms: Date.now() - t0,
          });
          const branch = passed ? block.children || [] : block.else_children || [];
          const sub = await this.runFlowBlocks(ctrl, branch, steps, dryRun, simVars, trace, runHandle);
          if (!sub.ok) allOk = false;
          events.push(...sub.events);
          continue;
        }

        if (block.kind === "repeat" || block.kind === "loop") {
          const count = Math.max(1, Math.min(50, Math.round(block.repeat_count || 1)));
          for (let i = 0; i < count; i++) {
            if (runHandle?.stopRequested) break;
            const sub = await this.runFlowBlocks(ctrl, block.children || [], steps, dryRun, simVars, trace, runHandle);
            if (!sub.ok) allOk = false;
            events.push(...sub.events);
            if (block.interval_ms && block.interval_ms > 0 && i < count - 1) {
              const okWait = await this.waitGateAndDelay(runHandle, block.interval_ms);
              if (!okWait) break;
            }
          }
          trace.push({
            block_id: block.id,
            kind: block.kind,
            label: block.label || `Schleife ×${count}`,
            ok: allOk,
            simulated: dryRun,
            message: `${count}× durchlaufen`,
            duration_ms: Date.now() - t0,
          });
          continue;
        }

        if (block.kind === "parallel") {
          const childRuns = (block.children || []).map((child) =>
            this.runFlowBlocks(ctrl, [child], steps, dryRun, simVars, trace, runHandle),
          );
          const outcomes = await Promise.all(childRuns);
          for (const o of outcomes) {
            if (!o.ok) allOk = false;
            events.push(...o.events);
          }
          trace.push({
            block_id: block.id,
            kind: block.kind,
            label: block.label || "Parallel",
            ok: allOk,
            simulated: dryRun,
            message: `${(block.children || []).length} Zweige parallel ausgeführt`,
            duration_ms: Date.now() - t0,
          });
          continue;
        }

        if (block.kind === "error_handler") {
          const sub = await this.runFlowBlocks(ctrl, block.children || [], steps, dryRun, simVars, trace, runHandle);
          events.push(...sub.events);
          if (!sub.ok && block.on_error?.length) {
            const recovery = await this.runFlowBlocks(ctrl, block.on_error, steps, dryRun, simVars, trace, runHandle);
            events.push(...recovery.events);
            trace.push({
              block_id: block.id,
              kind: block.kind,
              label: block.label || "Fehlerbehandlung",
              ok: recovery.ok,
              simulated: dryRun,
              message: "Fehler abgefangen & Fallback ausgeführt",
              duration_ms: Date.now() - t0,
            });
            allOk = recovery.ok;
          }
          continue;
        }

        // Leaf action block
        const stepPayload: Partial<MacropadSequenceStep> & { action: string } = block.step
          ? { action: block.step.action || "none", ...block.step }
          : block.value_change
            ? { action: "value_change", value_change: block.value_change }
            : block.variable_op
              ? { action: "variable_set", variable_op: block.variable_op }
              : block.timer_op
                ? { action: "timer_control", timer_op: block.timer_op }
                : block.led_group_op
                  ? { action: "led_group_set", led_group_op: block.led_group_op }
                  : { action: "none" };

        const res = await this.executeStepLike(ctrl, stepPayload, steps, dryRun, simVars, undefined, runHandle);
        if (!res.ok) {
          allOk = false;
          if (block.on_error?.length) {
            await this.runFlowBlocks(ctrl, block.on_error, steps, dryRun, simVars, trace, runHandle);
          }
        }
        if (res.eventsToFire) events.push(...res.eventsToFire);
        trace.push({
          block_id: block.id,
          kind: block.kind,
          label: block.label || stepPayload.action,
          ok: res.ok,
          simulated: dryRun,
          message: res.message,
          duration_ms: Date.now() - t0,
        });
      } catch (err) {
        allOk = false;
        const msg = err instanceof Error ? err.message : "Flow-Fehler";
        trace.push({
          block_id: block.id,
          kind: block.kind,
          label: block.label || block.kind,
          ok: false,
          simulated: dryRun,
          message: msg,
          duration_ms: Date.now() - t0,
        });
        if (block.on_error?.length) {
          await this.runFlowBlocks(ctrl, block.on_error, steps, dryRun, simVars, trace, runHandle);
        }
      }
    }

    return { ok: allOk, events };
  }

  async executeBindingRun(params: {
    controllerId: string;
    controlId: string;
    binding: MacropadBinding;
    steps?: number;
    dryRun?: boolean;
    trigger?: string;
  }): Promise<MacroRunStatus> {
    const ctrl = this.controllers.get(params.controllerId);
    if (!ctrl) {
      throw new Error(`Controller '${params.controllerId}' nicht gefunden.`);
    }
    const dryRun = Boolean(params.dryRun);
    const bindingKey = `${ctrl.id}::${params.controlId}::${params.binding.id}`;
    const restartMode = this.getEffectiveRestartMode(ctrl, params.binding);

    const existingIds = this.bindingRuns.get(bindingKey);
    if (existingIds && existingIds.size > 0) {
      if (restartMode === "ignore") {
        const skippedStatus: MacroRunStatus = {
          run_id: `run_skip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          controller_id: ctrl.id,
          binding_id: params.binding.id,
          label: params.binding.label || params.binding.action,
          status: "stopped",
          simulated: dryRun,
          started_at: new Date().toISOString(),
          finished_at: new Date().toISOString(),
          steps_executed: 0,
          trace: [
            {
              block_id: params.binding.id,
              kind: "restart_mode_ignore",
              label: "Bereits aktiv",
              ok: true,
              simulated: dryRun,
              message: "Erneuter Start ignoriert (Flow läuft bereits).",
              duration_ms: 0,
            },
          ],
        };
        this.recordLog({
          controller_id: ctrl.id,
          control_id: params.controlId,
          trigger: params.binding.trigger,
          action: params.binding.action,
          simulated: dryRun,
          ok: true,
          summary: "Erneuter Start ignoriert (Flow läuft bereits)",
        });
        this.recentRuns.unshift(skippedStatus);
        if (this.recentRuns.length > 40) this.recentRuns.pop();
        return skippedStatus;
      }
      if (restartMode === "cancel_restart") {
        const waiters: Promise<unknown>[] = [];
        for (const id of Array.from(existingIds)) {
          const prev = this.runningMacros.get(id);
          if (prev) {
            this.controlMacroRun(id, "stop");
            if (prev.donePromise) waiters.push(prev.donePromise);
          }
        }
        if (waiters.length > 0) {
          await Promise.allSettled(waiters);
        }
      }
    }

    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const status: MacroRunStatus = {
      run_id: runId,
      controller_id: ctrl.id,
      binding_id: params.binding.id,
      label: params.binding.label || params.binding.action,
      status: "running",
      simulated: dryRun,
      started_at: new Date().toISOString(),
      steps_executed: 0,
      trace: [],
    };
    const isolateVars = dryRun || ctrl.flow_variable_scope === "local";
    let resolveDone!: (s: MacroRunStatus) => void;
    const donePromise = new Promise<MacroRunStatus>((resolve) => {
      resolveDone = resolve;
    });
    const handle: ActiveRunHandle = {
      status,
      bindingKey,
      stopRequested: false,
      pauseRequested: false,
      resumeResolvers: [],
      abortController: new AbortController(),
      backgroundTasks: [],
      isolateVars,
      donePromise,
    };

    this.runningMacros.set(runId, handle);
    let set = this.bindingRuns.get(bindingKey);
    if (!set) {
      set = new Set<string>();
      this.bindingRuns.set(bindingKey, set);
    }
    set.add(runId);

    this.emitEvent({
      type: "run_start",
      controller_id: ctrl.id,
      control_id: params.controlId,
      trigger: params.trigger || params.binding.trigger,
      run_id: runId,
      status: "running",
      message: status.label,
    });

    const collectedEvents: Array<{ event: AutomationEventType; meta?: Record<string, unknown> }> = [];
    const simVars = new Map<string, MacropadVariable>();
    for (const v of ctrl.variables || []) simVars.set(v.name, structuredClone(v));
    for (const [k, v] of this.globalVariables.entries()) {
      if (!simVars.has(k)) simVars.set(k, structuredClone(v));
    }

    try {
      if (params.binding.delay_ms && params.binding.delay_ms > 0) {
        const okWait = await this.waitGateAndDelay(handle, params.binding.delay_ms);
        if (!okWait) status.status = "stopped";
      }

      if (!handle.stopRequested) {
        if (params.binding.action === "flow" && Array.isArray(params.binding.flow_blocks)) {
          const res = await this.runFlowBlocks(
            ctrl,
            params.binding.flow_blocks,
            params.steps ?? 1,
            dryRun,
            simVars,
            status.trace,
            handle,
          );
          collectedEvents.push(...res.events);
          status.steps_executed = status.trace.length;
          if (!handle.stopRequested) {
            status.status = res.ok ? "completed" : "failed";
          }
        } else if (params.binding.action === "sequence") {
          const repeatCount = Math.max(1, Math.min(20, params.binding.repeat_count || 1));
          let allOk = true;
          for (let r = 0; r < repeatCount; r++) {
            for (const st of params.binding.sequence_steps || []) {
              if (handle.stopRequested || handle.abortController.signal.aborted) break;
              if (st.delay_ms && st.delay_ms > 0) {
                const okWait = await this.waitGateAndDelay(handle, st.delay_ms);
                if (!okWait) break;
              }
              const t0 = Date.now();
              const res = await this.executeStepLike(ctrl, st, params.steps ?? 1, dryRun, simVars, undefined, handle);
              if (!res.ok) allOk = false;
              if (res.eventsToFire?.length) collectedEvents.push(...res.eventsToFire);
              status.trace.push({
                block_id: st.id || `seq_${r}_${status.trace.length}`,
                kind: st.action,
                label: st.label || st.action,
                ok: res.ok,
                simulated: dryRun,
                message: res.message,
                duration_ms: Date.now() - t0,
              });
            }
          }
          status.steps_executed = status.trace.length;
          if (!handle.stopRequested) {
            status.status = allOk ? "completed" : "failed";
          }
        } else if (params.binding.action === "multi_toggle") {
          const list = params.binding.sequence_steps || [];
          if (list.length > 0) {
            const key = `${ctrl.id}:${params.binding.id}`;
            const cur = this.multiToggleCursors.get(key) ?? 0;
            const picked = list[cur % list.length];
            if (!dryRun) this.multiToggleCursors.set(key, (cur + 1) % list.length);
            const t0 = Date.now();
            const res = await this.executeStepLike(ctrl, picked, params.steps ?? 1, dryRun, simVars, undefined, handle);
            if (res.eventsToFire?.length) collectedEvents.push(...res.eventsToFire);
            status.trace.push({
              block_id: picked.id || "mt_0",
              kind: picked.action,
              label: picked.label || picked.action,
              ok: res.ok,
              simulated: dryRun,
              message: res.message,
              duration_ms: Date.now() - t0,
            });
            status.steps_executed = 1;
            if (!handle.stopRequested) {
              status.status = res.ok ? "completed" : "failed";
            }
          } else {
            status.status = "completed";
          }
        } else {
          const t0 = Date.now();
          const res = await this.executeStepLike(ctrl, params.binding, params.steps ?? 1, dryRun, simVars, params.trigger, handle);
          if (res.eventsToFire?.length) collectedEvents.push(...res.eventsToFire);
          status.trace.push({
            block_id: params.binding.id,
            kind: params.binding.action,
            label: params.binding.label || params.binding.action,
            ok: res.ok,
            simulated: dryRun,
            message: res.message,
            duration_ms: Date.now() - t0,
          });
          status.steps_executed = 1;
          if (!handle.stopRequested) {
            status.status = res.ok ? "completed" : "failed";
          }
        }
      }
      if (handle.stopRequested) {
        status.status = "stopped";
      }
    } catch (err) {
      if (handle.stopRequested || handle.abortController.signal.aborted) {
        status.status = "stopped";
      } else {
        status.status = "failed";
        status.error = err instanceof Error ? err.message : "Makro-Fehler";
      }
    } finally {
      if (handle.stopRequested && handle.backgroundTasks.length > 0) {
        await Promise.allSettled(handle.backgroundTasks);
      }
      // Guarantee single terminal state & cleanup from runningMacros/bindingRuns
      if (status.status === "running" || status.status === "paused") {
        status.status = handle.stopRequested ? "stopped" : "completed";
      }
      status.finished_at = new Date().toISOString();
      this.runningMacros.delete(runId);
      const bSet = this.bindingRuns.get(bindingKey);
      if (bSet) {
        bSet.delete(runId);
        if (bSet.size === 0) this.bindingRuns.delete(bindingKey);
      }
      this.recentRuns.unshift(status);
      if (this.recentRuns.length > 40) this.recentRuns.pop();
      resolveDone(status);
    }

    this.emitEvent({
      type: "run_end",
      controller_id: ctrl.id,
      control_id: params.controlId,
      trigger: params.trigger || params.binding.trigger,
      run_id: runId,
      status: status.status,
      message: status.error || status.trace.map((t) => t.message).filter(Boolean).join(" | ") || status.status,
    });

    if (
      status.status !== "stopped" &&
      collectedEvents.length > 0 &&
      !String(params.binding.id || "").startsWith("auto_")
    ) {
      for (const ev of collectedEvents) {
        await this.fireAutomationEvent(ctrl.id, ev.event, { controlId: params.controlId, ...ev.meta }, dryRun, 1);
      }
    }

    if (!dryRun && status.status === "failed") {
      const reason = status.error || status.trace.find((t) => !t.ok)?.message || "Ausführung fehlgeschlagen";
      this.setHealth(ctrl.id, "error", reason);
      this.recordError({
        controller_id: ctrl.id,
        control_id: params.controlId,
        source: "macro_run",
        message: reason,
        simulated: false,
      });
    } else if (!dryRun && status.status === "completed") {
      this.setHealth(ctrl.id, "ok", "Befehl bestätigt");
    }

    this.recordLog({
      controller_id: ctrl.id,
      control_id: params.controlId,
      trigger: params.binding.trigger,
      action: params.binding.action,
      simulated: dryRun,
      ok: status.status !== "failed",
      summary: status.trace.map((t) => t.message).filter(Boolean).join(" | ") || status.status,
    });

    return status;
  }

  async dispatchControlTrigger(params: {
    controllerId: string;
    controlId: string;
    trigger: string;
    steps?: number;
    dryRun?: boolean;
    cmdId?: string;
    depth?: number;
  }): Promise<{
    ok: boolean;
    simulated: boolean;
    cmd_id: string;
    controller_id: string;
    active_profile: number;
    active_layers: string[];
    active_encoder_mode: MacropadEncoderMode;
    runs: MacroRunStatus[];
    message: string;
  }> {
    const ctrl = this.controllers.get(params.controllerId);
    const dryRun = Boolean(params.dryRun);
    const { record, duplicate } = this.createCommandRecord({
      cmdId: params.cmdId,
      controllerId: params.controllerId,
      controlId: params.controlId,
      trigger: params.trigger,
      simulated: dryRun,
    });

    if (!ctrl) {
      this.advanceCommandStage(record.cmd_id, "failed", "Controller nicht gefunden.", "NOT_FOUND");
      return {
        ok: false,
        simulated: dryRun,
        cmd_id: record.cmd_id,
        controller_id: params.controllerId,
        active_profile: 0,
        active_layers: [],
        active_encoder_mode: "brightness",
        runs: [],
        message: "Controller nicht gefunden.",
      };
    }

    if (duplicate) {
      return {
        ok: true,
        simulated: dryRun,
        cmd_id: record.cmd_id,
        controller_id: ctrl.id,
        active_profile: ctrl.active_profile,
        active_layers: this.getActiveLayers(ctrl.id),
        active_encoder_mode: ctrl.active_encoder_mode,
        runs: [],
        message: "Doppelter Befehl erkannt und ignoriert (Idempotenz-Schutz).",
      };
    }

    this.advanceCommandStage(record.cmd_id, "processed");

    const control = ctrl.controls.find((c) => c.id === params.controlId);
    if (!control) {
      this.advanceCommandStage(record.cmd_id, "failed", "Steuerelement nicht gefunden.", "CONTROL_NOT_FOUND");
      return {
        ok: false,
        simulated: dryRun,
        cmd_id: record.cmd_id,
        controller_id: ctrl.id,
        active_profile: ctrl.active_profile,
        active_layers: this.getActiveLayers(ctrl.id),
        active_encoder_mode: ctrl.active_encoder_mode,
        runs: [],
        message: `Steuerelement '${params.controlId}' nicht gefunden.`,
      };
    }

    const simVars = new Map<string, MacropadVariable>();
    for (const v of ctrl.variables || []) simVars.set(v.name, structuredClone(v));

    const matching = [...(control.bindings || [])]
      .filter((b) => this.isControlBindingActive(ctrl, b, params.trigger, dryRun, simVars, control))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    const runs: MacroRunStatus[] = [];
    for (const b of matching) {
      const r = await this.executeBindingRun({
        controllerId: ctrl.id,
        controlId: control.id,
        binding: b,
        steps: params.steps ?? 1,
        dryRun,
        trigger: params.trigger,
      });
      runs.push(r);
    }

    // Evaluate event automation rules if recursion depth allows
    const depth = params.depth ?? 0;
    if (depth < 4) {
      const mappedEvent: AutomationEventType | null =
        params.trigger === "press" || params.trigger === "click"
          ? "key_press"
          : params.trigger === "release"
            ? "key_release"
            : params.trigger === "chord"
              ? "key_combo"
              : params.trigger === "cw" || params.trigger === "ccw"
                ? "encoder_turn"
                : null;
      if (mappedEvent) {
        await this.fireAutomationEvent(ctrl.id, mappedEvent, { controlId: control.id }, dryRun, depth + 1);
      }
    }

    this.emitEvent({
      type: "input",
      controller_id: ctrl.id,
      control_id: control.id,
      trigger: params.trigger,
      message: `${control.label} (${params.trigger})`,
    });

    const allOk = runs.every((r) => r.status !== "failed");
    const msg =
      runs.map((r) => r.trace.map((t) => t.message).join(" | ")).filter(Boolean).join(" | ") ||
      `Keine aktive Bindung für ${control.label} (${params.trigger}).`;

    this.advanceCommandStage(record.cmd_id, allOk ? "executed" : "failed", msg, allOk ? undefined : msg);
    if (!dryRun) {
      this.setHealth(ctrl.id, allOk ? "ok" : "error", allOk ? "Befehl ausgeführt" : msg);
    }

    return {
      ok: allOk,
      simulated: dryRun,
      cmd_id: record.cmd_id,
      controller_id: ctrl.id,
      active_profile: ctrl.active_profile,
      active_layers: this.getActiveLayers(ctrl.id),
      active_encoder_mode: ctrl.active_encoder_mode,
      runs,
      message: msg,
    };
  }

  async fireAutomationEvent(
    controllerId: string,
    event: AutomationEventType,
    meta: { controlId?: string; deviceId?: number; variable?: string; timerId?: string } = {},
    dryRun = false,
    depth = 0,
  ): Promise<MacroRunStatus[]> {
    if (depth >= 4) return [];
    const ctrl = this.controllers.get(controllerId);
    if (!ctrl) return [];
    const rules = (ctrl.automations || []).filter((r) => {
      if (!r.enabled || r.event !== event) return false;
      if (r.source_control_id && meta.controlId && r.source_control_id !== meta.controlId) return false;
      if (r.source_device_id && meta.deviceId && r.source_device_id !== meta.deviceId) return false;
      if (r.source_variable && meta.variable && r.source_variable !== meta.variable) return false;
      if (r.timer_id && meta.timerId && r.timer_id !== meta.timerId) return false;
      return true;
    });

    const out: MacroRunStatus[] = [];
    for (const rule of rules) {
      const condOk = evaluateCompoundCondition(
        ctrl,
        rule.condition,
        undefined,
        this.buildConditionContext(ctrl, undefined, dryRun),
      );
      if (!condOk) continue;

      const syntheticBinding: MacropadBinding = {
        id: `auto_${rule.id}`,
        trigger: "click",
        action: "flow",
        flow_blocks: rule.actions,
        label: `Automation: ${rule.name}`,
      };
      const run = await this.executeBindingRun({
        controllerId: ctrl.id,
        controlId: meta.controlId || "automation",
        binding: syntheticBinding,
        dryRun,
      });
      out.push(run);
    }
    return out;
  }

  async simulatePhysicalInput(params: {
    controllerId: string;
    controlId: string;
    kind:
      | "press"
      | "release"
      | "click"
      | "double_click"
      | "triple_click"
      | "short_press"
      | "long_press"
      | "hold_repeat"
      | "cw"
      | "ccw"
      | "enc_press"
      | "enc_double"
      | "enc_triple"
      | "enc_long"
      | "enc_hold_repeat"
      | "enc_release"
      | "chord";
    nowMs?: number;
    dryRun?: boolean;
  }) {
    const ctrl = this.controllers.get(params.controllerId);
    if (!ctrl) throw new Error("Controller nicht gefunden.");
    const nowMs = params.nowMs ?? Date.now();
    const dryRun = params.dryRun !== false;

    if (params.kind === "cw" || params.kind === "ccw") {
      const encEv = this.input.feedEncoderDetent(ctrl, params.controlId, params.kind === "cw" ? 1 : -1, nowMs);
      if (!encEv) throw new Error("Drehgeber nicht gefunden.");
      const res = await this.dispatchControlTrigger({
        controllerId: ctrl.id,
        controlId: encEv.control_id,
        trigger: encEv.trigger,
        steps: encEv.steps,
        dryRun,
      });
      return { detected: [encEv], results: [res], accelerated: encEv.accelerated };
    }

    if (params.kind === "press" || params.kind === "release") {
      const detected = this.input.feedKeyState(ctrl, params.controlId, params.kind === "press", nowMs);
      const results = [];
      for (const ev of detected) {
        results.push(
          await this.dispatchControlTrigger({
            controllerId: ctrl.id,
            controlId: ev.control_id,
            trigger: ev.trigger,
            steps: ev.steps,
            dryRun,
          }),
        );
      }
      return { detected, results };
    }

    // Direct trigger simulation
    const res = await this.dispatchControlTrigger({
      controllerId: ctrl.id,
      controlId: params.controlId,
      trigger: params.kind,
      steps: 1,
      dryRun,
    });
    return {
      detected: [{ trigger: params.kind as MacropadTrigger, control_id: params.controlId, steps: 1 }],
      results: [res],
    };
  }

  async tickController(controllerId: string, nowMs: number, dryRun = false) {
    const ctrl = this.controllers.get(controllerId);
    if (!ctrl) return { detected: [] as Array<{ trigger: MacropadTrigger; control_id: string; steps: number }>, results: [] };
    const trigEvents = this.input.tick(ctrl, nowMs);
    const results = [];
    for (const ev of trigEvents) {
      results.push(
        await this.dispatchControlTrigger({
          controllerId: ctrl.id,
          controlId: ev.control_id,
          trigger: ev.trigger,
          steps: ev.steps,
          dryRun,
        }),
      );
    }
    return { detected: trigEvents, results };
  }

  async tickAll(nowMs: number, dryRun = false) {
    for (const ctrl of this.controllers.values()) {
      await this.tickController(ctrl.id, nowMs, dryRun);
    }

    for (const timer of this.timers.values()) {
      if (!timer.active || nowMs < timer.nextTickMs) continue;
      timer.ticks += 1;
      timer.nextTickMs = nowMs + timer.intervalMs;
      if (!timer.repeat) timer.active = false;
      const ctrl = this.controllers.get(timer.controllerId);
      if (ctrl && timer.variableName) {
        this.setVariable(ctrl, timer.variableName, "add", 1, dryRun);
      }
      await this.fireAutomationEvent(timer.controllerId, "timer_tick", { timerId: timer.timerId }, dryRun);
    }
  }
}
