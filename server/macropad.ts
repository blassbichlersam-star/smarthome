import { BoardDef, effectivePins, RISKY } from "./boards.js";

export type MacropadWiringMode = "direct" | "matrix";
export type MatrixScanDirection = "rows_out_cols_in" | "cols_out_rows_in";
export type MacropadControlKind = "button" | "encoder";
export type MacropadTrigger =
  | "click"
  | "double_click"
  | "triple_click"
  | "short_press"
  | "long_press"
  | "hold_repeat"
  | "press"
  | "release"
  | "chord"
  | "cw"
  | "ccw"
  | "enc_press"
  | "enc_double"
  | "enc_triple"
  | "enc_long"
  | "enc_hold_repeat"
  | "enc_release";

export type MacropadEncoderMode = "brightness" | "hue" | "white" | "saturation" | "color_temp" | "volume" | "effect_speed" | "custom";
export type MacropadProfileMode = "led" | "macro" | "mixed";
export type StatusLedHardwareMode = "none" | "single" | "triple_gpio" | "triple_ws2812";
export type StatusLedErrorBehavior = "all_red" | "led3_red_blink" | "led3_steady";
export type MacropadLedHealthState = "ok" | "connecting" | "tx" | "error";

export type DirectLedTransport = "ble_gatt" | "http_json" | "gpio_pwm" | "neopixel";
export type DirectBleLedProtocol = "govee_h617a" | "duoco_strip" | "switchbot_relay" | "generic_gatt";
export type MacropadLayoutMode = "grid" | "free";
export type MacropadControlShape = "rect" | "wide" | "tall" | "circle" | "knob";

export interface ControllerTimingConfig {
  debounce_ms: number;
  double_click_ms: number;
  triple_click_ms: number;
  long_press_ms: number;
  hold_repeat_ms: number;
  chord_window_ms: number;
}

export interface EncoderSettings {
  has_switch?: boolean;
  steps_per_detent?: number;
  invert?: boolean;
  accel_enabled?: boolean;
  accel_fast_ms?: number;
  accel_multiplier?: number;
  wrap?: boolean;
  modes?: MacropadEncoderMode[];
}

export interface MacropadProfile {
  id: string;
  index: number;
  name: string;
  mode: MacropadProfileMode;
  color: string;
  led_slot: number;
  description?: string;
}

export interface MacropadStatusLedConfig {
  mode: StatusLedHardwareMode;
  ws2812_pin: number | null;
  pins: [number | null, number | null, number | null];
  error_behavior: StatusLedErrorBehavior;
  error_color: string;
  connecting_color: string;
  ok_flash_color: string;
}

export interface MacropadDirectLedTarget {
  id: string;
  name: string;
  transport: DirectLedTransport;
  ble_mac?: string;
  ble_protocol?: DirectBleLedProtocol;
  ble_service_uuid?: string;
  ble_char_uuid?: string;
  http_url?: string;
  gpio_r?: number | null;
  gpio_g?: number | null;
  gpio_b?: number | null;
  gpio_w?: number | null;
  neopixel_pin?: number | null;
  neopixel_count?: number;
  source_bundle_id?: number | null;
}

export type MacropadActionType =
  | "none"
  | "toggle"
  | "multi_toggle"
  | "turn_on"
  | "turn_off"
  | "step_brightness"
  | "step_hue"
  | "set_color"
  | "step_white"
  | "set_bundle"
  | "group_toggle"
  | "group_brightness"
  | "cycle_mode"
  | "mode_step"
  | "scene"
  | "next_profile"
  | "set_profile"
  | "hotkey"
  | "text"
  | "media"
  | "ble_command"
  | "sequence"
  | "stop_repeat"
  | "toggle_flag"
  | "led_feedback"
  | "esp_restart"
  | "cycle_target"
  | "select_target"
  | "value_change"
  | "layer_switch"
  | "layer_hold"
  | "layer_toggle"
  | "layer_pop"
  | "variable_set"
  | "timer_control"
  | "led_group_set"
  | "led_effect_start"
  | "led_effect_stop"
  | "flow"
  | "open_program"
  | "cross_pad_action";

export type MacropadConditionKind =
  | "always"
  | "target_on"
  | "target_off"
  | "encoder_mode_is"
  | "flag_on"
  | "flag_off"
  | "smarthome_connected"
  | "layer_active"
  | "profile_is"
  | "variable_cmp";

export type ComparisonOp = "==" | "!=" | ">" | ">=" | "<" | "<=" | "contains";

export interface ConditionClause {
  kind: MacropadConditionKind;
  target_id?: string | null;
  encoder_mode?: MacropadEncoderMode;
  flag_index?: number;
  layer_id?: string;
  profile_index?: number;
  variable_name?: string;
  op?: ComparisonOp;
  compare_value?: string | number | boolean;
}

export interface CompoundConditionExpr {
  operator: "AND" | "OR";
  clauses: ConditionClause[];
}

export interface MacropadCondition {
  kind: MacropadConditionKind;
  target_id?: string | null;
  encoder_mode?: MacropadEncoderMode;
  flag_index?: number;
  layer_id?: string;
  profile_index?: number;
  variable_name?: string;
  op?: ComparisonOp;
  compare_value?: string | number | boolean;
}

export interface ValueChangeConfig {
  target_type: "direct_led" | "smarthome" | "variable" | "led_group";
  target_id?: string | null;
  bundle_id?: number | null;
  variable_name?: string;
  property: "brightness" | "hue" | "saturation" | "color_temp" | "white" | "volume" | "effect_speed" | "value";
  mode: "relative" | "absolute" | "toggle" | "reset";
  start_value?: number;
  min?: number;
  max?: number;
  step: number;
  direction?: 1 | -1;
  bounds?: "clamp" | "wrap" | "bounce";
  fast_step?: number;
  reset_value?: number;
}

export interface VariableOpConfig {
  name: string;
  op: "set" | "add" | "sub" | "toggle" | "reset";
  value?: string | number | boolean;
}

export interface TimerOpConfig {
  timer_id: string;
  op: "start" | "stop" | "reset" | "toggle";
  interval_ms: number;
  repeat?: boolean;
  variable_name?: string;
}

export interface LedGroupOpConfig {
  group_id: string;
  mode: "on" | "off" | "toggle" | "color" | "brightness" | "effect" | "stop_effect";
  color?: string;
  secondary_color?: string;
  brightness?: number;
  effect_kind?: MacropadLedEffectKind;
  speed_ms?: number;
  duration_ms?: number;
}

export type FlowBlockKind =
  | "action"
  | "condition"
  | "delay"
  | "repeat"
  | "loop"
  | "parallel"
  | "variable"
  | "value_change"
  | "smarthome"
  | "led"
  | "profile_layer"
  | "event"
  | "error_handler";

export interface FlowBlock {
  id: string;
  kind: FlowBlockKind;
  label?: string;
  disabled?: boolean;
  delay_ms?: number;
  repeat_count?: number;
  interval_ms?: number;
  condition?: CompoundConditionExpr;
  step?: Partial<MacropadSequenceStep>;
  value_change?: ValueChangeConfig;
  variable_op?: VariableOpConfig;
  led_group_op?: LedGroupOpConfig;
  timer_op?: TimerOpConfig;
  children?: FlowBlock[];
  else_children?: FlowBlock[];
  on_error?: FlowBlock[];
}

export type MacropadLayerMode = "permanent" | "momentary" | "toggle" | "conditional";

export interface MacropadLayerDef {
  id: string;
  index: number;
  name: string;
  mode: MacropadLayerMode;
  color: string;
  priority: number;
  active?: boolean;
  condition?: CompoundConditionExpr;
}

export type MacropadLedSelector = "all" | "row" | "col" | "range" | "manual" | "cross_pad";
export type MacropadLedEffectKind =
  | "static"
  | "blink"
  | "pulse"
  | "fade"
  | "rainbow"
  | "chase"
  | "gradient"
  | "status_truthful"
  | "custom";

export interface MacropadLedGroup {
  id: string;
  name: string;
  selector: MacropadLedSelector;
  row?: number;
  col?: number;
  from_index?: number;
  to_index?: number;
  led_ids?: string[];
  target_controller_id?: string | null;
  color?: string;
  brightness?: number;
}

export interface MacropadLedEffect {
  id: string;
  name: string;
  group_id: string;
  kind: MacropadLedEffectKind;
  color: string;
  secondary_color?: string;
  speed_ms: number;
  brightness: number;
  duration_ms?: number;
  active: boolean;
}

export interface MacropadExtraLed {
  id: string;
  label: string;
  pin?: number | null;
  led_index?: number;
  x?: number;
  y?: number;
  default_color?: string;
}

export type MacropadVariableScope = "global" | "controller" | "profile";
export type MacropadVariableType = "number" | "string" | "boolean" | "counter" | "timer" | "state";

export interface MacropadVariable {
  id: string;
  name: string;
  scope: MacropadVariableScope;
  type: MacropadVariableType;
  value: string | number | boolean;
  default_value: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  persist?: boolean;
}

export type AutomationEventType =
  | "key_press"
  | "key_release"
  | "key_combo"
  | "encoder_turn"
  | "profile_change"
  | "layer_change"
  | "encoder_mode_change"
  | "device_online"
  | "device_offline"
  | "device_value_change"
  | "variable_change"
  | "timer_tick"
  | "macro_complete"
  | "action_error";

export interface MacropadAutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  event: AutomationEventType;
  source_control_id?: string | null;
  source_device_id?: number | null;
  source_variable?: string;
  timer_id?: string;
  condition?: CompoundConditionExpr;
  actions: FlowBlock[];
}

export interface MacropadProfileVersion {
  id: string;
  version: number;
  created_at: string;
  note: string;
  snapshot: {
    profiles: MacropadProfile[];
    layers_config: MacropadLayerDef[];
    led_groups: MacropadLedGroup[];
    led_effects: MacropadLedEffect[];
    variables: MacropadVariable[];
    automations: MacropadAutomationRule[];
    controls_bindings: Array<{ control_id: string; label: string; kind: MacropadControlKind; bindings: MacropadBinding[] }>;
  };
}

export interface LogicalProfileBundle {
  format: "macropad-studio-logical-v2";
  exported_at: string;
  name: string;
  timing: ControllerTimingConfig;
  profiles: MacropadProfile[];
  layers_config: MacropadLayerDef[];
  led_groups: MacropadLedGroup[];
  led_effects: MacropadLedEffect[];
  variables: MacropadVariable[];
  automations: MacropadAutomationRule[];
  saved_macros: MacropadSavedMacro[];
  logical_controls: Array<{
    slot: number;
    kind: MacropadControlKind;
    label: string;
    encoder_settings?: EncoderSettings;
    bindings: MacropadBinding[];
  }>;
}

export interface MacropadSceneStep {
  bundle_id: number;
  value: Record<string, unknown>;
}

export interface MacropadSequenceStep {
  id?: string;
  action: MacropadActionType;
  target_kind?: "smarthome" | "direct_led" | "profile" | "hid" | "system" | "ble" | "layer" | "variable" | "led_group";
  direct_target_id?: string | null;
  bundle_id?: number | null;
  group_id?: number | null;
  target_profile_index?: number | null;
  target_layer_id?: string | null;
  target_controller_id?: string | null;
  step?: number;
  color?: string;
  brightness?: number;
  value?: Record<string, unknown>;
  keys?: string[];
  text?: string;
  media?: "play_pause" | "next" | "prev" | "vol_up" | "vol_down" | "mute";
  ble_hex?: string;
  flag_index?: number;
  flag_value?: boolean | null;
  delay_ms?: number;
  include_all_target?: boolean;
  value_change?: ValueChangeConfig;
  variable_op?: VariableOpConfig;
  timer_op?: TimerOpConfig;
  led_group_op?: LedGroupOpConfig;
  program_preset?: string;
  program_args?: string[];
  label?: string;
}

export interface MacropadBinding {
  id: string;
  trigger: MacropadTrigger;
  action: MacropadActionType;
  target_kind?: "smarthome" | "direct_led" | "profile" | "hid" | "system" | "ble" | "layer" | "variable" | "led_group";
  profile_index?: number | null;
  layer_index?: number | null;
  target_profile_index?: number | null;
  target_layer_id?: string | null;
  target_controller_id?: string | null;
  direct_target_id?: string | null;
  bundle_id?: number | null;
  group_id?: number | null;
  combo_keys?: string[];
  step?: number;
  color?: string;
  brightness?: number;
  value?: Record<string, unknown>;
  modes?: MacropadEncoderMode[];
  steps?: MacropadSceneStep[];
  sequence_steps?: MacropadSequenceStep[];
  flow_blocks?: FlowBlock[];
  value_change?: ValueChangeConfig;
  variable_op?: VariableOpConfig;
  timer_op?: TimerOpConfig;
  led_group_op?: LedGroupOpConfig;
  program_preset?: string;
  program_args?: string[];
  keys?: string[];
  text?: string;
  media?: "play_pause" | "next" | "prev" | "vol_up" | "vol_down" | "mute";
  ble_hex?: string;
  delay_ms?: number;
  hold_ms?: number;
  repeat_ms?: number;
  repeat_count?: number;
  condition?: MacropadCondition;
  compound_condition?: CompoundConditionExpr;
  flag_index?: number;
  flag_value?: boolean | null;
  include_all_target?: boolean;
  order?: number;
  disabled?: boolean;
  label?: string;
}

export interface MacropadSavedMacro {
  id: string;
  name: string;
  description?: string;
  binding: Omit<MacropadBinding, "id">;
}

export interface MacropadLocalMacro {
  kind: "none" | "hotkey" | "text" | "media" | "serial_msg";
  keys?: string[];
  text?: string;
  media?: "play_pause" | "next" | "prev" | "vol_up" | "vol_down" | "mute";
  serial_msg?: string;
}

export interface MacropadControl {
  id: string;
  label: string;
  kind: MacropadControlKind;
  row: number;
  col: number;
  w?: number;
  h?: number;
  x?: number;
  y?: number;
  w_units?: number;
  h_units?: number;
  shape?: MacropadControlShape;
  rotation?: number;
  pin?: number | null;
  matrix_row?: number | null;
  matrix_col?: number | null;
  pin_a?: number | null;
  pin_b?: number | null;
  pin_sw?: number | null;
  led_index?: number | null;
  active_low?: boolean;
  debounce_ms?: number;
  double_click_ms?: number;
  long_press_ms?: number;
  hold_repeat_ms?: number;
  encoder_settings?: EncoderSettings;
  layers: Record<
    string,
    {
      label?: string;
      macro: MacropadLocalMacro;
      triggers?: Partial<Record<MacropadTrigger, MacropadLocalMacro>>;
    }
  >;
  bindings: MacropadBinding[];
}

export interface MacropadController {
  schema_version?: number;
  id: string;
  name: string;
  board_id: string;
  variant: string;
  cols: number;
  rows: number;
  layout_mode?: MacropadLayoutMode;
  wiring_mode: MacropadWiringMode;
  matrix_scan_direction?: MatrixScanDirection;
  matrix_row_pins: number[];
  matrix_col_pins: number[];
  status_led_pin?: number | null;
  status_leds: MacropadStatusLedConfig;
  timing?: ControllerTimingConfig;
  profiles: MacropadProfile[];
  active_profile: number;
  layers_config?: MacropadLayerDef[];
  led_groups?: MacropadLedGroup[];
  led_effects?: MacropadLedEffect[];
  extra_leds?: MacropadExtraLed[];
  variables?: MacropadVariable[];
  automations?: MacropadAutomationRule[];
  profile_versions?: MacropadProfileVersion[];
  direct_targets: MacropadDirectLedTarget[];
  plugin_connected: boolean;
  smarthome_url?: string;
  smarthome_device_id?: number | null;
  smarthome_mac?: string | null;
  device_token?: string | null;
  active_layer: number;
  active_encoder_mode: MacropadEncoderMode;
  active_direct_target_id?: string | null;
  active_smarthome_bundle_id?: number | null;
  runtime_flags?: boolean[];
  saved_macros?: MacropadSavedMacro[];
  controls: MacropadControl[];
  updated_at: string;
  last_sync_at?: string | null;
}

export interface MacropadPinIssue {
  level: "error" | "warning";
  message: string;
}

export interface MacropadValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  usedPins: number[];
  pinIssues?: Record<number, MacropadPinIssue[]>;
  unconfiguredControls?: string[];
  brokenReferences?: string[];
}

export interface StatusLedPreviewItem {
  index: number; // 0, 1, 2
  active: boolean;
  color: string;
  blink: boolean;
  roleLabel: string;
  stateLabel: string;
}

export function defaultProfiles(): MacropadProfile[] {
  return [
    { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
    { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
  ];
}

export function defaultStatusLedConfig(legacySinglePin?: number | null): MacropadStatusLedConfig {
  if (legacySinglePin !== null && legacySinglePin !== undefined && Number.isInteger(legacySinglePin)) {
    return {
      mode: "triple_ws2812",
      ws2812_pin: legacySinglePin,
      pins: [legacySinglePin, 22, 23],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    };
  }
  return {
    mode: "triple_ws2812",
    ws2812_pin: 4,
    pins: [4, 22, 23],
    error_behavior: "all_red",
    error_color: "#ef4444",
    connecting_color: "#f59e0b",
    ok_flash_color: "#22c55e",
  };
}

export function switchMacropadProfile(
  ctrl: Pick<MacropadController, "profiles" | "active_profile" | "active_layer">,
  targetIndex?: number | null,
): number {
  const count = Math.max(1, ctrl.profiles?.length || 1);
  let next: number;
  if (targetIndex !== null && targetIndex !== undefined && Number.isFinite(Number(targetIndex))) {
    const raw = Math.trunc(Number(targetIndex));
    next = ((raw % count) + count) % count;
  } else {
    next = (Math.max(0, Math.trunc(Number(ctrl.active_profile) || 0)) + 1) % count;
  }
  ctrl.active_profile = next;
  ctrl.active_layer = next;
  return next;
}

export function computeStatusLedPreview(
  ctrl: Pick<MacropadController, "profiles" | "active_profile" | "status_leds">,
  health: MacropadLedHealthState = "ok",
  errorReason = "Kommunikations-/Hardwarefehler",
): StatusLedPreviewItem[] {
  const cfg = ctrl.status_leds || defaultStatusLedConfig();
  const profiles = ctrl.profiles?.length ? ctrl.profiles : defaultProfiles();
  const activeIdx = Math.max(0, Math.min(profiles.length - 1, Math.trunc(Number(ctrl.active_profile) || 0)));
  const activeProfile = profiles[activeIdx] || profiles[0];
  const activeSlot = Math.max(0, Math.min(2, Math.trunc(Number(activeProfile?.led_slot ?? activeIdx) || 0)));

  if (health === "error") {
    if (cfg.mode === "triple_gpio" || cfg.error_behavior === "led3_red_blink" || cfg.error_behavior === "led3_steady") {
      return [0, 1, 2].map((i) => {
        const isErrLed = i === 2;
        const prof = profiles.find((p) => p.led_slot === i);
        const isProfActive = i === activeSlot;
        if (isErrLed) {
          return {
            index: i,
            active: true,
            color: cfg.error_color || "#ef4444",
            blink: cfg.error_behavior !== "led3_steady",
            roleLabel: "LED 3 · Fehler (Rot)",
            stateLabel: errorReason,
          };
        }
        return {
          index: i,
          active: isProfActive,
          color: prof?.color || "#0284c7",
          blink: false,
          roleLabel: `LED ${i + 1} · ${prof?.name || `Profil ${i + 1}`}`,
          stateLabel: isProfActive ? "Aktiv (Profil)" : "Aus",
        };
      });
    }

    return [0, 1, 2].map((i) => ({
      index: i,
      active: true,
      color: cfg.error_color || "#ef4444",
      blink: true,
      roleLabel: `LED ${i + 1}`,
      stateLabel: `Fehler: ${errorReason}`,
    }));
  }

  if (health === "connecting") {
    return [0, 1, 2].map((i) => ({
      index: i,
      active: i === activeSlot || i === 2,
      color: cfg.connecting_color || "#f59e0b",
      blink: true,
      roleLabel: `LED ${i + 1}`,
      stateLabel: "Verbindungsaufbau…",
    }));
  }

  if (health === "tx") {
    return [0, 1, 2].map((i) => {
      const prof = profiles.find((p) => p.led_slot === i);
      const isSlot = i === activeSlot;
      return {
        index: i,
        active: isSlot || i === 2,
        color: i === 2 ? cfg.ok_flash_color || "#22c55e" : prof?.color || "#0284c7",
        blink: false,
        roleLabel: i === 2 && !prof ? "LED 3 · Rückmeldung" : `LED ${i + 1} · ${prof?.name || `Profil ${i + 1}`}`,
        stateLabel: i === 2 ? "Befehl bestätigt" : isSlot ? "Aktiv" : "Bereit",
      };
    });
  }

  return [0, 1, 2].map((i) => {
    const prof = profiles.find((p) => p.led_slot === i);
    const isSlot = i === activeSlot;
    return {
      index: i,
      active: isSlot,
      color: isSlot ? activeProfile?.color || "#0284c7" : "#475569",
      blink: false,
      roleLabel: prof ? `LED ${i + 1} · ${prof.name}` : `LED ${i + 1} · Fehler / Status`,
      stateLabel: isSlot ? `Aktiv (${activeProfile?.name})` : prof ? "Inaktiv" : "Bereit (Rot bei Fehler)",
    };
  });
}

export function stepBrightness(current: unknown, delta: number): number {
  const num = Number(current);
  const base = Number.isFinite(num) ? num : 100;
  return Math.max(0, Math.min(100, Math.round(base + delta)));
}

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  const raw = clean ? clean[1] : "ff9933";
  const r = Number.parseInt(raw.slice(0, 2), 16) / 255;
  const g = Number.parseInt(raw.slice(2, 4), 16) / 255;
  const b = Number.parseInt(raw.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }
  return {
    h: Math.round(h) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(100, s)) / 100;
  const ll = Math.max(0, Math.min(100, l)) / 100;

  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (hh < 60) {
    r = c;
    g = x;
  } else if (hh < 120) {
    r = x;
    g = c;
  } else if (hh < 180) {
    g = c;
    b = x;
  } else if (hh < 240) {
    g = x;
    b = c;
  } else if (hh < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toByte = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function stepHueHex(currentHex: string | undefined, deltaDeg: number): string {
  const hsl = hexToHsl(currentHex || "#ff7700");
  const sat = hsl.s < 20 ? 90 : hsl.s;
  const light = hsl.l < 15 || hsl.l > 85 ? 50 : hsl.l;
  return hslToHex(hsl.h + deltaDeg, sat, light);
}

export function defaultTimingConfig(): ControllerTimingConfig {
  return {
    debounce_ms: 25,
    double_click_ms: 300,
    triple_click_ms: 340,
    long_press_ms: 650,
    hold_repeat_ms: 180,
    chord_window_ms: 90,
  };
}

export function defaultLayersConfig(profiles: MacropadProfile[]): MacropadLayerDef[] {
  return profiles.map((p, idx) => ({
    id: `layer_${idx}`,
    index: idx,
    name: p.name || `Ebene ${idx + 1}`,
    mode: idx === 0 ? "permanent" : "toggle",
    color: p.color || "#0284c7",
    priority: idx,
    active: idx === 0,
  }));
}

export function computeValueStep(
  currentValue: number | undefined,
  cfg: Pick<ValueChangeConfig, "mode" | "start_value" | "min" | "max" | "step" | "direction" | "bounds" | "reset_value">,
  multiplier = 1,
): { value: number; nextDirection: 1 | -1 } {
  const minVal = Number.isFinite(Number(cfg.min)) ? Number(cfg.min) : 0;
  const maxVal = Number.isFinite(Number(cfg.max)) ? Number(cfg.max) : 100;
  const lo = Math.min(minVal, maxVal);
  const hi = Math.max(minVal, maxVal);
  const cur = Number.isFinite(Number(currentValue))
    ? Number(currentValue)
    : Number.isFinite(Number(cfg.start_value))
      ? Number(cfg.start_value)
      : lo;
  const dir: 1 | -1 = cfg.direction === -1 ? -1 : 1;

  if (cfg.mode === "reset") {
    const resetTo = Number.isFinite(Number(cfg.reset_value))
      ? Number(cfg.reset_value)
      : Number.isFinite(Number(cfg.start_value))
        ? Number(cfg.start_value)
        : lo;
    return { value: Math.max(lo, Math.min(hi, resetTo)), nextDirection: dir };
  }
  if (cfg.mode === "absolute") {
    const target = Number.isFinite(Number(cfg.start_value)) ? Number(cfg.start_value) : cur;
    return { value: Math.max(lo, Math.min(hi, target)), nextDirection: dir };
  }
  if (cfg.mode === "toggle") {
    return { value: cur > lo ? lo : hi, nextDirection: dir };
  }

  const delta = (Number.isFinite(Number(cfg.step)) ? Number(cfg.step) : 5) * dir * multiplier;
  const raw = cur + delta;
  const bounds = cfg.bounds || "clamp";
  const span = hi - lo;

  if (bounds === "wrap" && span > 0) {
    const wrapped = ((((raw - lo) % (span + 1)) + (span + 1)) % (span + 1)) + lo;
    return { value: Math.round(wrapped * 1000) / 1000, nextDirection: dir };
  }
  if (bounds === "bounce" && span > 0) {
    if (raw > hi) {
      return { value: Math.max(lo, hi - (raw - hi)), nextDirection: -1 };
    }
    if (raw < lo) {
      return { value: Math.min(hi, lo + (lo - raw)), nextDirection: 1 };
    }
  }
  return { value: Math.max(lo, Math.min(hi, Math.round(raw * 1000) / 1000)), nextDirection: dir };
}

export function createProfileVersionSnapshot(ctrl: MacropadController, note = "Manueller Schnappschuss"): MacropadProfileVersion {
  const existing = Array.isArray(ctrl.profile_versions) ? ctrl.profile_versions : [];
  const nextVer = existing.reduce((mx, v) => Math.max(mx, v.version || 0), 0) + 1;
  const snap: MacropadProfileVersion = {
    id: `ver_${Date.now().toString(36)}_${nextVer}`,
    version: nextVer,
    created_at: new Date().toISOString(),
    note: String(note || `Version ${nextVer}`).slice(0, 120),
    snapshot: {
      profiles: structuredClone(ctrl.profiles || []),
      layers_config: structuredClone(ctrl.layers_config || []),
      led_groups: structuredClone(ctrl.led_groups || []),
      led_effects: structuredClone(ctrl.led_effects || []),
      variables: structuredClone(ctrl.variables || []),
      automations: structuredClone(ctrl.automations || []),
      controls_bindings: (ctrl.controls || []).map((c) => ({
        control_id: c.id,
        label: c.label,
        kind: c.kind,
        bindings: structuredClone(c.bindings || []),
      })),
    },
  };
  ctrl.profile_versions = [snap, ...existing].slice(0, 25);
  return snap;
}

export function restoreProfileVersionSnapshot(ctrl: MacropadController, versionId: string): boolean {
  const found = (ctrl.profile_versions || []).find((v) => v.id === versionId);
  if (!found) return false;
  const s = found.snapshot;
  ctrl.profiles = structuredClone(s.profiles);
  ctrl.layers_config = structuredClone(s.layers_config);
  ctrl.led_groups = structuredClone(s.led_groups);
  ctrl.led_effects = structuredClone(s.led_effects);
  ctrl.variables = structuredClone(s.variables);
  ctrl.automations = structuredClone(s.automations);
  for (const cb of s.controls_bindings) {
    const targetCtrl = ctrl.controls.find((c) => c.id === cb.control_id);
    if (targetCtrl) {
      targetCtrl.bindings = structuredClone(cb.bindings);
    }
  }
  ctrl.updated_at = new Date().toISOString();
  return true;
}

export function exportLogicalProfile(ctrl: MacropadController): LogicalProfileBundle {
  return {
    format: "macropad-studio-logical-v2",
    exported_at: new Date().toISOString(),
    name: ctrl.name,
    timing: structuredClone(ctrl.timing || defaultTimingConfig()),
    profiles: structuredClone(ctrl.profiles || defaultProfiles()),
    layers_config: structuredClone(ctrl.layers_config || defaultLayersConfig(ctrl.profiles || defaultProfiles())),
    led_groups: structuredClone(ctrl.led_groups || []),
    led_effects: structuredClone(ctrl.led_effects || []),
    variables: structuredClone(ctrl.variables || []),
    automations: structuredClone(ctrl.automations || []),
    saved_macros: structuredClone(ctrl.saved_macros || []),
    logical_controls: (ctrl.controls || []).map((c, idx) => ({
      slot: idx,
      kind: c.kind,
      label: c.label,
      encoder_settings: c.encoder_settings ? structuredClone(c.encoder_settings) : undefined,
      bindings: structuredClone(c.bindings || []),
    })),
  };
}

export function importLogicalProfileToController(
  targetCtrl: MacropadController,
  bundle: LogicalProfileBundle,
): MacropadController {
  if (!bundle || bundle.format !== "macropad-studio-logical-v2") {
    throw new Error("Ungültiges logisches Profil-Format.");
  }
  createProfileVersionSnapshot(targetCtrl, "Auto-Backup vor Logik-Import");
  targetCtrl.timing = structuredClone(bundle.timing || defaultTimingConfig());
  targetCtrl.profiles = structuredClone(bundle.profiles || targetCtrl.profiles);
  targetCtrl.layers_config = structuredClone(bundle.layers_config || targetCtrl.layers_config || []);
  targetCtrl.led_groups = structuredClone(bundle.led_groups || []);
  targetCtrl.led_effects = structuredClone(bundle.led_effects || []);
  targetCtrl.variables = structuredClone(bundle.variables || []);
  targetCtrl.automations = structuredClone(bundle.automations || []);
  targetCtrl.saved_macros = structuredClone(bundle.saved_macros || []);

  // Map logical controls cleanly onto target hardware controls by matching kind + slot order, preserving hardware pins!
  const targetButtons = targetCtrl.controls.filter((c) => c.kind === "button");
  const targetEncoders = targetCtrl.controls.filter((c) => c.kind === "encoder");
  const srcButtons = (bundle.logical_controls || []).filter((c) => c.kind === "button");
  const srcEncoders = (bundle.logical_controls || []).filter((c) => c.kind === "encoder");

  srcButtons.forEach((src, i) => {
    const dest = targetButtons[i];
    if (dest) {
      dest.label = src.label || dest.label;
      dest.bindings = structuredClone(src.bindings || []);
    }
  });
  srcEncoders.forEach((src, i) => {
    const dest = targetEncoders[i];
    if (dest) {
      dest.label = src.label || dest.label;
      if (src.encoder_settings) dest.encoder_settings = structuredClone(src.encoder_settings);
      dest.bindings = structuredClone(src.bindings || []);
    }
  });
  targetCtrl.updated_at = new Date().toISOString();
  return normalizeMacropadController(targetCtrl, targetCtrl.id);
}

export function validateMacropadConfig(
  board: BoardDef,
  variant: string,
  cfg: Pick<
    MacropadController,
    | "cols"
    | "rows"
    | "wiring_mode"
    | "matrix_scan_direction"
    | "matrix_row_pins"
    | "matrix_col_pins"
    | "status_led_pin"
    | "status_leds"
    | "direct_targets"
    | "controls"
  >,
): MacropadValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!board.variants.some((v) => v.id === variant)) {
    return {
      valid: false,
      errors: [`Variante '${variant}' existiert auf ${board.name} nicht.`],
      warnings: [],
      usedPins: [],
      pinIssues: {},
    };
  }

  const cols = Math.max(1, Math.min(8, Math.round(cfg.cols || 1)));
  const rows = Math.max(1, Math.min(6, Math.round(cfg.rows || 1)));
  const pinsMap = effectivePins(board, variant);
  const usedPins = new Map<number, string>();
  const pinIssues: Record<number, MacropadPinIssue[]> = {};
  const addPinIssue = (gpio: number, level: "error" | "warning", message: string) => {
    if (!pinIssues[gpio]) pinIssues[gpio] = [];
    pinIssues[gpio].push({ level, message });
    if (level === "error") errors.push(message);
    else warnings.push(message);
  };

  const claimPin = (gpio: number | null | undefined, owner: string, needCap: "digital_in" | "digital_out" | "pwm") => {
    if (gpio === null || gpio === undefined || !Number.isInteger(gpio)) {
      errors.push(`${owner}: Kein gültiger GPIO-Pin zugewiesen.`);
      return;
    }
    const def = pinsMap[gpio];
    if (!def) {
      addPinIssue(gpio, "error", `${owner}: GPIO ${gpio} ist auf ${board.name} (Variante ${variant}) nicht verfügbar.`);
      return;
    }
    if (def.flags.includes("flash")) {
      addPinIssue(gpio, "error", `${owner}: GPIO ${gpio} ist intern für Flash/PSRAM reserviert und darf nicht belegt werden.`);
      return;
    }
    if (usedPins.has(gpio)) {
      const msg = `GPIO ${gpio} ist doppelt belegt (${usedPins.get(gpio)} und ${owner}).`;
      addPinIssue(gpio, "error", msg);
      return;
    }
    usedPins.set(gpio, owner);

    if (!def.capabilities.includes(needCap)) {
      const reason = def.flags.includes("input_only")
        ? "ist ein reiner Eingang (Input-Only)"
        : `unterstützt '${needCap}' nicht`;
      addPinIssue(gpio, "error", `${owner}: GPIO ${gpio} ${reason}.`);
    } else if (needCap === "digital_in" && def.flags.includes("input_only")) {
      addPinIssue(
        gpio,
        "warning",
        `${owner}: GPIO ${gpio} ist ein reiner Eingang ohne internen Pull-up (externen 10 kΩ Pull-up vorsehen).`,
      );
    }
    const risky = RISKY.filter((f) => f !== "flash" && def.flags.includes(f));
    if (risky.length > 0) {
      addPinIssue(gpio, "warning", `${owner}: GPIO ${gpio} hat Hardware-Hinweis (${risky.join(", ")}).`);
    }
  };

  const sled = cfg.status_leds;
  if (sled && sled.mode !== "none") {
    if (sled.mode === "triple_ws2812") {
      claimPin(sled.ws2812_pin, "3× RGB Status-LEDs (WS2812 Data)", "digital_out");
    } else if (sled.mode === "triple_gpio") {
      const labels = ["Status-LED 1 (Profil 1)", "Status-LED 2 (Profil 2)", "Status-LED 3 (Fehler Rot / Profil 3)"];
      (sled.pins || []).forEach((pin, idx) => {
        claimPin(pin, labels[idx] || `Status-LED ${idx + 1}`, "digital_out");
      });
    } else if (sled.mode === "single") {
      const singlePin = Array.isArray(sled.pins) && sled.pins.length > 0 ? sled.pins[0] : cfg.status_led_pin;
      claimPin(singlePin, "Status-LED", "digital_out");
    }
  } else if (!sled && cfg.status_led_pin !== null && cfg.status_led_pin !== undefined) {
    claimPin(cfg.status_led_pin, "Status-LED", "digital_out");
  }

  for (const target of cfg.direct_targets || []) {
    const tLabel = `Direkt-LED „${target.name || target.id}“`;
    if (target.transport === "gpio_pwm") {
      if (target.gpio_r != null) claimPin(target.gpio_r, `${tLabel} (Rot PWM)`, "pwm");
      if (target.gpio_g != null) claimPin(target.gpio_g, `${tLabel} (Grün PWM)`, "pwm");
      if (target.gpio_b != null) claimPin(target.gpio_b, `${tLabel} (Blau PWM)`, "pwm");
      if (target.gpio_w != null) claimPin(target.gpio_w, `${tLabel} (Weiß PWM)`, "pwm");
      if (target.gpio_r == null && target.gpio_g == null && target.gpio_b == null && target.gpio_w == null) {
        errors.push(`${tLabel}: Mindestens ein PWM-GPIO-Pin erforderlich.`);
      }
    } else if (target.transport === "neopixel") {
      claimPin(target.neopixel_pin, `${tLabel} (NeoPixel Data)`, "digital_out");
    }
  }

  if (cfg.wiring_mode === "matrix") {
    const rPins = Array.isArray(cfg.matrix_row_pins) ? cfg.matrix_row_pins : [];
    const cPins = Array.isArray(cfg.matrix_col_pins) ? cfg.matrix_col_pins : [];
    const scanDir: MatrixScanDirection =
      cfg.matrix_scan_direction === "cols_out_rows_in" ? "cols_out_rows_in" : "rows_out_cols_in";
    const rowCap = scanDir === "rows_out_cols_in" ? "digital_out" : "digital_in";
    const colCap = scanDir === "rows_out_cols_in" ? "digital_in" : "digital_out";
    if (rPins.length === 0) errors.push("Matrix-Modus benötigt mindestens einen Zeilen-Pin (Row).");
    if (cPins.length === 0) errors.push("Matrix-Modus benötigt mindestens einen Spalten-Pin (Column).");
    rPins.forEach((p, idx) =>
      claimPin(p, `Matrix-Zeile R${idx} (${rowCap === "digital_out" ? "Output" : "Input"})`, rowCap),
    );
    cPins.forEach((p, idx) =>
      claimPin(p, `Matrix-Spalte C${idx} (${colCap === "digital_out" ? "Output" : "Input"})`, colCap),
    );
  }

  for (const extraLed of (cfg as Partial<MacropadController>).extra_leds || []) {
    if (extraLed.pin !== null && extraLed.pin !== undefined) {
      claimPin(extraLed.pin, `Zusatz-LED „${extraLed.label || extraLed.id}“`, "digital_out");
    }
  }

  const seenCell = new Set<string>();
  const seenMatrixPos = new Set<string>();
  const layoutMode = (cfg as Partial<MacropadController>).layout_mode === "free" ? "free" : "grid";
  const unconfiguredControls: string[] = [];
  const brokenReferences: string[] = [];
  const directIds = new Set((cfg.direct_targets || []).map((t) => t.id));
  const groupIds = new Set(((cfg as Partial<MacropadController>).led_groups || []).map((g) => g.id));

  for (const ctrl of cfg.controls || []) {
    const label = ctrl.label || ctrl.id;
    const w = Math.max(1, ctrl.w || 1);
    const h = Math.max(1, ctrl.h || 1);
    if (layoutMode === "grid") {
      if (ctrl.col < 0 || ctrl.row < 0 || ctrl.col + w > cols || ctrl.row + h > rows) {
        errors.push(`${label}: Position (${ctrl.col + 1}/${ctrl.row + 1}) liegt außerhalb des ${cols}×${rows}-Rasters.`);
      }
      for (let r = ctrl.row; r < ctrl.row + h; r++) {
        for (let c = ctrl.col; c < ctrl.col + w; c++) {
          const key = `${r}:${c}`;
          if (seenCell.has(key)) {
            errors.push(`${label}: Überlappung auf Rasterfeld Spalte ${c + 1}, Zeile ${r + 1}.`);
          } else {
            seenCell.add(key);
          }
        }
      }
    }

    const activeBindings = (ctrl.bindings || []).filter((b) => !b.disabled && b.action !== "none");
    const hasLegacyMacro = Object.values(ctrl.layers || {}).some(
      (lv) => (lv?.macro && lv.macro.kind !== "none") || Object.values(lv?.triggers || {}).some((t) => t && t.kind !== "none"),
    );
    if (activeBindings.length === 0 && !hasLegacyMacro) {
      unconfiguredControls.push(ctrl.id);
    }
    for (const b of activeBindings) {
      if (
        b.target_kind === "direct_led" &&
        b.direct_target_id &&
        b.direct_target_id !== "__all__" &&
        b.direct_target_id !== "__selected__" &&
        !directIds.has(b.direct_target_id)
      ) {
        brokenReferences.push(`${label}: Fehlendes LED-Ziel (${b.direct_target_id})`);
      }
      if (b.led_group_op?.group_id && b.led_group_op.group_id !== "__all__" && !groupIds.has(b.led_group_op.group_id)) {
        brokenReferences.push(`${label}: Fehlende LED-Gruppe (${b.led_group_op.group_id})`);
      }
    }

    if (ctrl.kind === "button") {
      if (cfg.wiring_mode === "matrix") {
        const mr = ctrl.matrix_row;
        const mc = ctrl.matrix_col;
        if (mr === null || mr === undefined || mc === null || mc === undefined || !Number.isInteger(mr) || !Number.isInteger(mc)) {
          errors.push(`${label}: Im Matrix-Modus fehlen Matrix-Zeile/Spalte.`);
        } else {
          if (mr < 0 || mr >= (cfg.matrix_row_pins?.length || 0)) {
            errors.push(`${label}: Matrix-Zeile R${mr} ist nicht definiert.`);
          }
          if (mc < 0 || mc >= (cfg.matrix_col_pins?.length || 0)) {
            errors.push(`${label}: Matrix-Spalte C${mc} ist nicht definiert.`);
          }
          const mKey = `${mr}:${mc}`;
          if (seenMatrixPos.has(mKey)) {
            errors.push(`${label}: Matrix-Position R${mr}/C${mc} ist doppelt vergeben.`);
          } else {
            seenMatrixPos.add(mKey);
          }
        }
      } else {
        claimPin(ctrl.pin, `Taste „${label}“`, "digital_in");
      }
    } else if (ctrl.kind === "encoder") {
      claimPin(ctrl.pin_a, `Drehgeber „${label}“ (CLK / A)`, "digital_in");
      claimPin(ctrl.pin_b, `Drehgeber „${label}“ (DT / B)`, "digital_in");
      if (ctrl.pin_sw !== null && ctrl.pin_sw !== undefined) {
        claimPin(ctrl.pin_sw, `Drehgeber „${label}“ (Druck-Taste SW)`, "digital_in");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    usedPins: Array.from(usedPins.keys()).sort((a, b) => a - b),
    pinIssues,
    unconfiguredControls,
    brokenReferences,
  };
}

export function autoAssignMacropadPins(
  board: BoardDef,
  variant: string,
  input: MacropadController,
): { controller: MacropadController; validation: MacropadValidationResult } {
  const ctrl: MacropadController = normalizeMacropadController(JSON.parse(JSON.stringify(input)), input.id);
  const pinsMap = effectivePins(board, variant);
  type NumericPin = (typeof pinsMap)[number] & { gpio: number };
  const pinScore = (p: NumericPin): number => {
    let score = 0;
    if (p.flags.includes("flash")) score += 1000;
    if (p.flags.includes("usb")) score += 200;
    if (p.flags.includes("strapping")) score += 50;
    if (p.flags.includes("onboard_led")) score += 20;
    if (p.flags.includes("input_only")) score += 10; // avoid input_only unless needed (no internal pullup)
    return score;
  };
  const allPins = Object.values(pinsMap)
    .filter((p): p is NumericPin => p.gpio !== null && Number.isInteger(p.gpio) && !p.flags.includes("flash"))
    .sort((a, b) => {
      const sa = pinScore(a);
      const sb = pinScore(b);
      if (sa !== sb) return sa - sb;
      return a.gpio - b.gpio;
    });

  const used = new Set<number>();
  const isValidCap = (gpio: number | null | undefined, cap: "digital_in" | "digital_out" | "pwm"): gpio is number => {
    if (gpio === null || gpio === undefined || !Number.isInteger(gpio)) return false;
    const def = pinsMap[gpio];
    return Boolean(def && !def.flags.includes("flash") && def.capabilities.includes(cap) && !used.has(gpio));
  };
  const takePin = (preferred: number | null | undefined, cap: "digital_in" | "digital_out" | "pwm"): number | null => {
    if (isValidCap(preferred, cap)) {
      used.add(preferred);
      return preferred;
    }
    const free = allPins.find((p) => p.capabilities.includes(cap) && !used.has(p.gpio));
    if (!free) return null;
    used.add(free.gpio);
    return free.gpio;
  };

  // 1) Status LEDs
  const sled = ctrl.status_leds;
  if (sled && sled.mode !== "none") {
    if (sled.mode === "triple_ws2812") {
      sled.ws2812_pin = takePin(sled.ws2812_pin, "digital_out");
      ctrl.status_led_pin = sled.ws2812_pin;
    } else if (sled.mode === "triple_gpio") {
      sled.pins = [
        takePin(sled.pins[0], "digital_out"),
        takePin(sled.pins[1], "digital_out"),
        takePin(sled.pins[2], "digital_out"),
      ];
      ctrl.status_led_pin = sled.pins[0];
    } else if (sled.mode === "single") {
      const p0 = takePin(sled.pins[0] ?? ctrl.status_led_pin, "digital_out");
      sled.pins[0] = p0;
      ctrl.status_led_pin = p0;
    }
  }

  // 2) Direct LED GPIO targets
  for (const t of ctrl.direct_targets || []) {
    if (t.transport === "gpio_pwm") {
      if (t.gpio_r != null) t.gpio_r = takePin(t.gpio_r, "pwm");
      if (t.gpio_g != null) t.gpio_g = takePin(t.gpio_g, "pwm");
      if (t.gpio_b != null) t.gpio_b = takePin(t.gpio_b, "pwm");
      if (t.gpio_w != null) t.gpio_w = takePin(t.gpio_w, "pwm");
      if (t.gpio_r == null && t.gpio_g == null && t.gpio_b == null && t.gpio_w == null) {
        t.gpio_r = takePin(null, "pwm");
      }
    } else if (t.transport === "neopixel") {
      t.neopixel_pin = takePin(t.neopixel_pin, "digital_out");
    }
  }

  for (const xl of ctrl.extra_leds || []) {
    if (xl.pin !== null && xl.pin !== undefined) {
      xl.pin = takePin(xl.pin, "digital_out");
    }
  }

  // 3) Matrix pins if matrix mode
  const rowsCount = Math.max(1, Math.min(6, Math.round(ctrl.rows || 2)));
  const colsCount = Math.max(1, Math.min(8, Math.round(ctrl.cols || 3)));
  if (ctrl.wiring_mode === "matrix") {
    const scanDir: MatrixScanDirection =
      ctrl.matrix_scan_direction === "cols_out_rows_in" ? "cols_out_rows_in" : "rows_out_cols_in";
    const rowCap = scanDir === "rows_out_cols_in" ? "digital_out" : "digital_in";
    const colCap = scanDir === "rows_out_cols_in" ? "digital_in" : "digital_out";
    const newRows: number[] = [];
    for (let r = 0; r < rowsCount; r++) {
      const pin = takePin(ctrl.matrix_row_pins[r], rowCap);
      if (pin !== null) newRows.push(pin);
    }
    const newCols: number[] = [];
    for (let c = 0; c < colsCount; c++) {
      const pin = takePin(ctrl.matrix_col_pins[c], colCap);
      if (pin !== null) newCols.push(pin);
    }
    ctrl.matrix_row_pins = newRows;
    ctrl.matrix_col_pins = newCols;
  }

  // 4) Controls (Encoders first or keep existing valid pins)
  const usedMatrix = new Set<string>();
  for (const c of ctrl.controls) {
    if (c.kind === "encoder") {
      c.pin_a = takePin(c.pin_a, "digital_in");
      c.pin_b = takePin(c.pin_b, "digital_in");
      if (c.pin_sw !== null && c.pin_sw !== undefined) {
        c.pin_sw = takePin(c.pin_sw, "digital_in");
      } else {
        c.pin_sw = takePin(null, "digital_in");
      }
    } else if (ctrl.wiring_mode === "matrix") {
      let mr = Math.max(0, Math.min(Math.max(0, ctrl.matrix_row_pins.length - 1), c.matrix_row ?? c.row ?? 0));
      let mc = Math.max(0, Math.min(Math.max(0, ctrl.matrix_col_pins.length - 1), c.matrix_col ?? c.col ?? 0));
      if (usedMatrix.has(`${mr}:${mc}`)) {
        outer: for (let r = 0; r < ctrl.matrix_row_pins.length; r++) {
          for (let colIdx = 0; colIdx < ctrl.matrix_col_pins.length; colIdx++) {
            if (!usedMatrix.has(`${r}:${colIdx}`)) {
              mr = r;
              mc = colIdx;
              break outer;
            }
          }
        }
      }
      c.matrix_row = mr;
      c.matrix_col = mc;
      usedMatrix.add(`${mr}:${mc}`);
    } else {
      c.pin = takePin(c.pin, "digital_in");
    }
  }

  return {
    controller: ctrl,
    validation: validateMacropadConfig(board, variant, ctrl),
  };
}

function normalizeStatusLeds(input: Partial<MacropadController>): MacropadStatusLedConfig {
  const base = defaultStatusLedConfig(
    input.status_led_pin !== null && input.status_led_pin !== undefined && Number.isFinite(Number(input.status_led_pin))
      ? Number(input.status_led_pin)
      : undefined,
  );
  const s = input.status_leds;
  if (!s || typeof s !== "object") return base;
  const mode: StatusLedHardwareMode =
    s.mode === "none" || s.mode === "single" || s.mode === "triple_gpio" || s.mode === "triple_ws2812"
      ? s.mode
      : base.mode;
  const hasPinsArr = Array.isArray(s.pins);
  const rawPins = hasPinsArr ? s.pins : base.pins;
  const pinAt = (i: number, fb: number | null): number | null => {
    if (hasPinsArr && i < rawPins.length) {
      if (rawPins[i] === null) return null;
      if (rawPins[i] !== undefined && Number.isFinite(Number(rawPins[i]))) return Number(rawPins[i]);
      return mode === "triple_gpio" ? fb : null;
    }
    return rawPins[i] !== null && rawPins[i] !== undefined && Number.isFinite(Number(rawPins[i])) ? Number(rawPins[i]) : fb;
  };
  const ws2812Pin =
    s.ws2812_pin === null
      ? null
      : s.ws2812_pin !== undefined && Number.isFinite(Number(s.ws2812_pin))
        ? Number(s.ws2812_pin)
        : base.ws2812_pin;
  const errorBehavior: StatusLedErrorBehavior =
    s.error_behavior === "led3_red_blink" || s.error_behavior === "led3_steady" ? s.error_behavior : "all_red";
  return {
    mode,
    ws2812_pin: ws2812Pin,
    pins: [pinAt(0, base.pins[0]), pinAt(1, mode === "single" ? null : base.pins[1]), pinAt(2, mode === "single" ? null : base.pins[2])],
    error_behavior: errorBehavior,
    error_color: s.error_color ? String(s.error_color) : "#ef4444",
    connecting_color: s.connecting_color ? String(s.connecting_color) : "#f59e0b",
    ok_flash_color: s.ok_flash_color ? String(s.ok_flash_color) : "#22c55e",
  };
}

export function normalizeMacropadController(input: Partial<MacropadController>, fallbackId?: string): MacropadController {
  const cols = Math.max(1, Math.min(8, Math.round(Number(input.cols) || 3)));
  const rows = Math.max(1, Math.min(6, Math.round(Number(input.rows) || 2)));
  const now = new Date().toISOString();

  const profiles: MacropadProfile[] =
    Array.isArray(input.profiles) && input.profiles.length > 0
      ? input.profiles.slice(0, 4).map((p, idx) => ({
          id: String(p.id || `prof_${idx + 1}`),
          index: idx,
          name: String(p.name || `Profil ${idx + 1}`).trim().slice(0, 48) || `Profil ${idx + 1}`,
          mode: p.mode === "macro" || p.mode === "mixed" ? p.mode : "led",
          color: String(p.color || (idx === 0 ? "#0284c7" : idx === 1 ? "#10b981" : "#7c3aed")),
          led_slot: Math.max(0, Math.min(2, Math.trunc(Number(p.led_slot ?? idx) || 0))),
        }))
      : defaultProfiles();

  const status_leds = normalizeStatusLeds(input);

  const direct_targets: MacropadDirectLedTarget[] = Array.isArray(input.direct_targets)
    ? input.direct_targets.map((t, idx) => ({
        id: String(t.id || `d_led_${idx + 1}`),
        name: String(t.name || `Direkt-LED ${idx + 1}`).trim().slice(0, 48),
        transport:
          t.transport === "http_json" || t.transport === "gpio_pwm" || t.transport === "neopixel"
            ? t.transport
            : "ble_gatt",
        ble_mac: t.ble_mac ? String(t.ble_mac).trim().toUpperCase() : undefined,
        ble_protocol:
          t.ble_protocol === "duoco_strip" || t.ble_protocol === "switchbot_relay" || t.ble_protocol === "generic_gatt"
            ? t.ble_protocol
            : "govee_h617a",
        ble_service_uuid: t.ble_service_uuid ? String(t.ble_service_uuid).trim() : undefined,
        ble_char_uuid: t.ble_char_uuid ? String(t.ble_char_uuid).trim() : undefined,
        http_url: t.http_url ? String(t.http_url).trim() : undefined,
        gpio_r: t.gpio_r !== null && t.gpio_r !== undefined && Number.isFinite(Number(t.gpio_r)) ? Number(t.gpio_r) : null,
        gpio_g: t.gpio_g !== null && t.gpio_g !== undefined && Number.isFinite(Number(t.gpio_g)) ? Number(t.gpio_g) : null,
        gpio_b: t.gpio_b !== null && t.gpio_b !== undefined && Number.isFinite(Number(t.gpio_b)) ? Number(t.gpio_b) : null,
        gpio_w: t.gpio_w !== null && t.gpio_w !== undefined && Number.isFinite(Number(t.gpio_w)) ? Number(t.gpio_w) : null,
        neopixel_pin:
          t.neopixel_pin !== null && t.neopixel_pin !== undefined && Number.isFinite(Number(t.neopixel_pin))
            ? Number(t.neopixel_pin)
            : null,
        neopixel_count:
          t.neopixel_count !== null && t.neopixel_count !== undefined && Number.isFinite(Number(t.neopixel_count))
            ? Math.max(1, Math.min(300, Math.round(Number(t.neopixel_count))))
            : 12,
        source_bundle_id:
          t.source_bundle_id !== null && t.source_bundle_id !== undefined && Number.isFinite(Number(t.source_bundle_id))
            ? Number(t.source_bundle_id)
            : null,
      }))
    : [];

  const baseTiming = defaultTimingConfig();
  const timing: ControllerTimingConfig = {
    debounce_ms: Math.max(5, Math.min(200, Math.round(Number(input.timing?.debounce_ms ?? baseTiming.debounce_ms)))),
    double_click_ms: Math.max(120, Math.min(1000, Math.round(Number(input.timing?.double_click_ms ?? baseTiming.double_click_ms)))),
    triple_click_ms: Math.max(120, Math.min(1200, Math.round(Number(input.timing?.triple_click_ms ?? baseTiming.triple_click_ms)))),
    long_press_ms: Math.max(150, Math.min(5000, Math.round(Number(input.timing?.long_press_ms ?? baseTiming.long_press_ms)))),
    hold_repeat_ms: Math.max(50, Math.min(5000, Math.round(Number(input.timing?.hold_repeat_ms ?? baseTiming.hold_repeat_ms)))),
    chord_window_ms: Math.max(30, Math.min(500, Math.round(Number(input.timing?.chord_window_ms ?? baseTiming.chord_window_ms)))),
  };

  const controls: MacropadControl[] = Array.isArray(input.controls)
    ? input.controls.map((c, idx) => ({
        id: String(c.id || `ctrl_${idx + 1}`),
        label: String(c.label || `Taste ${idx + 1}`).slice(0, 48),
        kind: c.kind === "encoder" ? "encoder" : "button",
        row: Math.max(0, Math.round(Number(c.row) || 0)),
        col: Math.max(0, Math.round(Number(c.col) || 0)),
        w: Math.max(1, Math.round(Number(c.w) || 1)),
        h: Math.max(1, Math.round(Number(c.h) || 1)),
        x: c.x !== undefined && Number.isFinite(Number(c.x)) ? Number(c.x) : Math.max(0, Math.round(Number(c.col) || 0)),
        y: c.y !== undefined && Number.isFinite(Number(c.y)) ? Number(c.y) : Math.max(0, Math.round(Number(c.row) || 0)),
        w_units: c.w_units !== undefined && Number.isFinite(Number(c.w_units)) ? Math.max(0.5, Math.min(6, Number(c.w_units))) : Math.max(1, Math.round(Number(c.w) || 1)),
        h_units: c.h_units !== undefined && Number.isFinite(Number(c.h_units)) ? Math.max(0.5, Math.min(6, Number(c.h_units))) : Math.max(1, Math.round(Number(c.h) || 1)),
        shape: c.shape || (c.kind === "encoder" ? "knob" : "rect"),
        rotation: Number.isFinite(Number(c.rotation)) ? Number(c.rotation) : 0,
        pin: c.pin !== null && c.pin !== undefined && Number.isFinite(Number(c.pin)) ? Number(c.pin) : null,
        matrix_row:
          c.matrix_row !== null && c.matrix_row !== undefined && Number.isFinite(Number(c.matrix_row))
            ? Number(c.matrix_row)
            : null,
        matrix_col:
          c.matrix_col !== null && c.matrix_col !== undefined && Number.isFinite(Number(c.matrix_col))
            ? Number(c.matrix_col)
            : null,
        pin_a: c.pin_a !== null && c.pin_a !== undefined && Number.isFinite(Number(c.pin_a)) ? Number(c.pin_a) : null,
        pin_b: c.pin_b !== null && c.pin_b !== undefined && Number.isFinite(Number(c.pin_b)) ? Number(c.pin_b) : null,
        pin_sw:
          c.pin_sw !== null && c.pin_sw !== undefined && Number.isFinite(Number(c.pin_sw)) ? Number(c.pin_sw) : null,
        led_index: c.led_index !== null && c.led_index !== undefined && Number.isFinite(Number(c.led_index)) ? Number(c.led_index) : idx,
        active_low: c.active_low !== false,
        debounce_ms: Math.max(5, Math.min(200, Math.round(Number(c.debounce_ms) || timing.debounce_ms))),
        double_click_ms: c.double_click_ms !== undefined && Number.isFinite(Number(c.double_click_ms)) ? Math.max(120, Math.min(1000, Math.round(Number(c.double_click_ms)))) : undefined,
        long_press_ms: c.long_press_ms !== undefined && Number.isFinite(Number(c.long_press_ms)) ? Math.max(150, Math.min(5000, Math.round(Number(c.long_press_ms)))) : undefined,
        hold_repeat_ms: c.hold_repeat_ms !== undefined && Number.isFinite(Number(c.hold_repeat_ms)) ? Math.max(50, Math.min(5000, Math.round(Number(c.hold_repeat_ms)))) : undefined,
        encoder_settings: c.kind === "encoder" ? {
          steps_per_detent: Math.max(1, Math.min(8, Math.round(Number(c.encoder_settings?.steps_per_detent) || 4))),
          invert: Boolean(c.encoder_settings?.invert),
          accel_enabled: c.encoder_settings?.accel_enabled !== false,
          accel_fast_ms: Math.max(15, Math.min(300, Math.round(Number(c.encoder_settings?.accel_fast_ms) || 65))),
          accel_multiplier: Math.max(1, Math.min(10, Math.round(Number(c.encoder_settings?.accel_multiplier) || 4))),
          wrap: Boolean(c.encoder_settings?.wrap),
          modes: Array.isArray(c.encoder_settings?.modes) && c.encoder_settings!.modes.length > 0 ? c.encoder_settings!.modes : ["brightness", "hue", "white"],
        } : undefined,
        layers:
          c.layers && typeof c.layers === "object"
            ? Object.fromEntries(
                Object.entries(c.layers).map(([lk, lv]) => [
                  lk,
                  {
                    label: lv?.label,
                    macro: lv?.macro || { kind: "none" },
                    triggers: lv?.triggers && typeof lv.triggers === "object" ? lv.triggers : undefined,
                  },
                ]),
              )
            : { "0": { macro: { kind: "none" } } },
        bindings: Array.isArray(c.bindings)
          ? c.bindings
              .map((b, bIdx) => {
                const tk: MacropadBinding["target_kind"] =
                  b.target_kind === "direct_led" ||
                  b.target_kind === "profile" ||
                  b.target_kind === "hid" ||
                  b.target_kind === "system" ||
                  b.target_kind === "ble" ||
                  b.target_kind === "smarthome" ||
                  b.target_kind === "layer" ||
                  b.target_kind === "variable" ||
                  b.target_kind === "led_group"
                    ? b.target_kind
                    : b.action === "next_profile" || b.action === "set_profile"
                      ? "profile"
                      : b.action === "layer_switch" || b.action === "layer_hold" || b.action === "layer_toggle" || b.action === "layer_pop"
                        ? "layer"
                        : b.action === "variable_set" || b.action === "timer_control"
                          ? "variable"
                          : b.action === "led_group_set" || b.action === "led_effect_start" || b.action === "led_effect_stop"
                            ? "led_group"
                            : b.action === "hotkey" || b.action === "text" || b.action === "media"
                              ? "hid"
                              : b.action === "stop_repeat" ||
                                  b.action === "toggle_flag" ||
                                  b.action === "led_feedback" ||
                                  b.action === "esp_restart" ||
                                  b.action === "open_program"
                                ? "system"
                                : b.action === "ble_command"
                                  ? "ble"
                                  : "smarthome";
                const cond: MacropadCondition | undefined =
                  b.condition && typeof b.condition === "object" && b.condition.kind
                    ? {
                        kind: b.condition.kind,
                        target_id: b.condition.target_id ? String(b.condition.target_id) : null,
                        encoder_mode: b.condition.encoder_mode,
                        flag_index:
                          b.condition.flag_index !== undefined && Number.isFinite(Number(b.condition.flag_index))
                            ? Math.max(0, Math.min(7, Math.trunc(Number(b.condition.flag_index))))
                            : 0,
                        layer_id: b.condition.layer_id ? String(b.condition.layer_id) : undefined,
                        profile_index: b.condition.profile_index !== undefined ? Number(b.condition.profile_index) : undefined,
                        variable_name: b.condition.variable_name ? String(b.condition.variable_name) : undefined,
                        op: b.condition.op,
                        compare_value: b.condition.compare_value,
                      }
                    : undefined;
                const seqSteps: MacropadSequenceStep[] | undefined = Array.isArray(b.sequence_steps)
                  ? b.sequence_steps.map((st, sIdx) => ({
                      id: st.id ? String(st.id) : `step_${bIdx}_${sIdx}`,
                      action: st.action || "none",
                      target_kind: st.target_kind,
                      direct_target_id: st.direct_target_id ? String(st.direct_target_id) : null,
                      bundle_id: st.bundle_id !== null && st.bundle_id !== undefined ? Number(st.bundle_id) : null,
                      group_id: st.group_id !== null && st.group_id !== undefined ? Number(st.group_id) : null,
                      target_profile_index:
                        st.target_profile_index !== null &&
                        st.target_profile_index !== undefined &&
                        Number.isFinite(Number(st.target_profile_index))
                          ? Math.max(0, Math.trunc(Number(st.target_profile_index)))
                          : null,
                      target_layer_id: st.target_layer_id ? String(st.target_layer_id) : null,
                      target_controller_id: st.target_controller_id ? String(st.target_controller_id) : null,
                      step: st.step !== undefined ? Number(st.step) : undefined,
                      color: st.color ? String(st.color) : undefined,
                      brightness:
                        st.brightness !== undefined && Number.isFinite(Number(st.brightness))
                          ? Math.max(0, Math.min(100, Math.round(Number(st.brightness))))
                          : undefined,
                      value: st.value && typeof st.value === "object" ? st.value : undefined,
                      keys: Array.isArray(st.keys) ? st.keys.map(String).filter(Boolean) : undefined,
                      text: st.text !== undefined ? String(st.text) : undefined,
                      media: st.media,
                      ble_hex: st.ble_hex ? String(st.ble_hex).trim() : undefined,
                      flag_index:
                        st.flag_index !== undefined && Number.isFinite(Number(st.flag_index))
                          ? Math.max(0, Math.min(7, Math.trunc(Number(st.flag_index))))
                          : undefined,
                      flag_value: st.flag_value === true ? true : st.flag_value === false ? false : null,
                      delay_ms:
                        st.delay_ms !== undefined && Number.isFinite(Number(st.delay_ms))
                          ? Math.max(0, Math.min(60000, Math.round(Number(st.delay_ms))))
                          : 0,
                      include_all_target: st.include_all_target !== false,
                      value_change: st.value_change,
                      variable_op: st.variable_op,
                      timer_op: st.timer_op,
                      led_group_op: st.led_group_op,
                      program_preset: st.program_preset,
                      program_args: st.program_args,
                      label: st.label ? String(st.label) : undefined,
                    }))
                  : undefined;

                return {
                  id: String(b.id || `bind_${idx}_${bIdx}`),
                  trigger: b.trigger,
                  action: b.action,
                  target_kind: tk,
                  profile_index:
                    b.profile_index !== null && b.profile_index !== undefined && Number.isFinite(Number(b.profile_index))
                      ? Math.max(0, Math.trunc(Number(b.profile_index)))
                      : null,
                  layer_index:
                    b.layer_index !== null && b.layer_index !== undefined && Number.isFinite(Number(b.layer_index))
                      ? Math.max(0, Math.trunc(Number(b.layer_index)))
                      : null,
                  target_profile_index:
                    b.target_profile_index !== null &&
                    b.target_profile_index !== undefined &&
                    Number.isFinite(Number(b.target_profile_index))
                      ? Math.max(0, Math.trunc(Number(b.target_profile_index)))
                      : null,
                  target_layer_id: b.target_layer_id ? String(b.target_layer_id) : null,
                  target_controller_id: b.target_controller_id ? String(b.target_controller_id) : null,
                  direct_target_id: b.direct_target_id ? String(b.direct_target_id) : null,
                  bundle_id: b.bundle_id !== null && b.bundle_id !== undefined ? Number(b.bundle_id) : null,
                  group_id: b.group_id !== null && b.group_id !== undefined ? Number(b.group_id) : null,
                  combo_keys: Array.isArray(b.combo_keys) ? b.combo_keys.map(String).filter(Boolean) : undefined,
                  step: b.step !== undefined ? Number(b.step) : undefined,
                  color: b.color ? String(b.color) : undefined,
                  brightness:
                    b.brightness !== undefined && Number.isFinite(Number(b.brightness))
                      ? Math.max(0, Math.min(100, Math.round(Number(b.brightness))))
                      : undefined,
                  value: b.value && typeof b.value === "object" ? b.value : undefined,
                  modes: Array.isArray(b.modes) ? b.modes : undefined,
                  steps: Array.isArray(b.steps) ? b.steps : undefined,
                  sequence_steps: seqSteps,
                  flow_blocks: Array.isArray(b.flow_blocks) ? b.flow_blocks : undefined,
                  value_change: b.value_change,
                  variable_op: b.variable_op,
                  timer_op: b.timer_op,
                  led_group_op: b.led_group_op,
                  program_preset: b.program_preset ? String(b.program_preset) : undefined,
                  program_args: Array.isArray(b.program_args) ? b.program_args.map(String) : undefined,
                  keys: Array.isArray(b.keys) ? b.keys.map(String).filter(Boolean) : undefined,
                  text: b.text !== undefined ? String(b.text) : undefined,
                  media: b.media,
                  ble_hex: b.ble_hex ? String(b.ble_hex).trim() : undefined,
                  delay_ms:
                    b.delay_ms !== undefined && Number.isFinite(Number(b.delay_ms))
                      ? Math.max(0, Math.min(60000, Math.round(Number(b.delay_ms))))
                      : 0,
                  hold_ms:
                    b.hold_ms !== undefined && Number.isFinite(Number(b.hold_ms))
                      ? Math.max(150, Math.min(5000, Math.round(Number(b.hold_ms))))
                      : undefined,
                  repeat_ms:
                    b.repeat_ms !== undefined && Number.isFinite(Number(b.repeat_ms))
                      ? Math.max(50, Math.min(5000, Math.round(Number(b.repeat_ms))))
                      : undefined,
                  repeat_count:
                    b.repeat_count !== undefined && Number.isFinite(Number(b.repeat_count))
                      ? Math.max(1, Math.min(100, Math.round(Number(b.repeat_count))))
                      : undefined,
                  condition: cond,
                  compound_condition: b.compound_condition,
                  flag_index:
                    b.flag_index !== undefined && Number.isFinite(Number(b.flag_index))
                      ? Math.max(0, Math.min(7, Math.trunc(Number(b.flag_index))))
                      : undefined,
                  flag_value: b.flag_value === true ? true : b.flag_value === false ? false : null,
                  include_all_target: b.include_all_target !== false,
                  order: b.order !== undefined && Number.isFinite(Number(b.order)) ? Math.round(Number(b.order)) : bIdx,
                  disabled: Boolean(b.disabled),
                  label: b.label ? String(b.label) : undefined,
                };
              })
              .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          : [],
      }))
    : [];

  const activeProfile = Math.max(0, Math.min(profiles.length - 1, Math.round(Number(input.active_profile ?? input.active_layer) || 0)));
  const runtimeFlags = Array.from({ length: 8 }, (_, i) => Boolean(Array.isArray(input.runtime_flags) ? input.runtime_flags[i] : false));
  const savedMacros: MacropadSavedMacro[] = Array.isArray(input.saved_macros)
    ? input.saved_macros
        .filter((m) => m && m.name && m.binding)
        .slice(0, 60)
        .map((m, idx) => ({
          id: String(m.id || `macro_${idx + 1}`),
          name: String(m.name).trim().slice(0, 60),
          description: m.description ? String(m.description).trim().slice(0, 120) : undefined,
          binding: m.binding,
        }))
    : [];

  const layers_config: MacropadLayerDef[] =
    Array.isArray(input.layers_config) && input.layers_config.length > 0
      ? input.layers_config.map((l, idx) => ({
          id: String(l.id || `layer_${idx}`),
          index: idx,
          name: String(l.name || `Ebene ${idx + 1}`).slice(0, 48),
          mode: l.mode === "momentary" || l.mode === "toggle" || l.mode === "conditional" ? l.mode : "permanent",
          color: String(l.color || "#0284c7"),
          priority: Number.isFinite(Number(l.priority)) ? Number(l.priority) : idx,
          active: l.active !== undefined ? Boolean(l.active) : idx === activeProfile,
          condition: l.condition,
        }))
      : defaultLayersConfig(profiles);

  const led_groups: MacropadLedGroup[] = Array.isArray(input.led_groups)
    ? input.led_groups
    : [
        {
          id: "grp_all",
          name: "Alle Tasten-LEDs",
          selector: "all",
          color: "#0284c7",
          brightness: 80,
        },
      ];

  const led_effects: MacropadLedEffect[] = Array.isArray(input.led_effects) ? input.led_effects : [];
  const extra_leds: MacropadExtraLed[] = Array.isArray(input.extra_leds) ? input.extra_leds : [];
  const variables: MacropadVariable[] = Array.isArray(input.variables) ? input.variables : [];
  const automations: MacropadAutomationRule[] = Array.isArray(input.automations) ? input.automations : [];
  const profile_versions: MacropadProfileVersion[] = Array.isArray(input.profile_versions)
    ? input.profile_versions.slice(0, 25)
    : [];

  return {
    schema_version: 2,
    id: String(input.id || fallbackId || `mp_${Date.now()}`),
    name: String(input.name || "Mein Macropad").trim().slice(0, 60) || "Mein Macropad",
    board_id: String(input.board_id || "esp32-devkit-30"),
    variant: String(input.variant || "a"),
    cols,
    rows,
    layout_mode: input.layout_mode === "free" ? "free" : "grid",
    wiring_mode: input.wiring_mode === "matrix" ? "matrix" : "direct",
    matrix_scan_direction: input.matrix_scan_direction === "cols_out_rows_in" ? "cols_out_rows_in" : "rows_out_cols_in",
    matrix_row_pins: Array.isArray(input.matrix_row_pins)
      ? input.matrix_row_pins.map((n) => Number(n)).filter(Number.isInteger)
      : [],
    matrix_col_pins: Array.isArray(input.matrix_col_pins)
      ? input.matrix_col_pins.map((n) => Number(n)).filter(Number.isInteger)
      : [],
    status_led_pin:
      status_leds.mode === "triple_ws2812"
        ? status_leds.ws2812_pin
        : status_leds.mode === "triple_gpio" || status_leds.mode === "single"
          ? status_leds.pins[0]
          : null,
    status_leds,
    timing,
    profiles,
    active_profile: activeProfile,
    layers_config,
    led_groups,
    led_effects,
    extra_leds,
    variables,
    automations,
    profile_versions,
    direct_targets,
    plugin_connected: Boolean(input.plugin_connected),
    smarthome_url: input.smarthome_url ? String(input.smarthome_url).trim() : "",
    smarthome_device_id:
      input.smarthome_device_id !== null && input.smarthome_device_id !== undefined
        ? Number(input.smarthome_device_id)
        : null,
    smarthome_mac: input.smarthome_mac ? String(input.smarthome_mac).trim() : null,
    device_token: input.device_token ? String(input.device_token).trim() : null,
    active_layer: activeProfile,
    active_encoder_mode:
      input.active_encoder_mode === "hue" ||
      input.active_encoder_mode === "white" ||
      input.active_encoder_mode === "saturation" ||
      input.active_encoder_mode === "color_temp" ||
      input.active_encoder_mode === "volume" ||
      input.active_encoder_mode === "effect_speed" ||
      input.active_encoder_mode === "custom"
        ? input.active_encoder_mode
        : "brightness",
    active_direct_target_id: input.active_direct_target_id ? String(input.active_direct_target_id) : direct_targets[0]?.id || null,
    active_smarthome_bundle_id:
      input.active_smarthome_bundle_id !== null &&
      input.active_smarthome_bundle_id !== undefined &&
      Number.isFinite(Number(input.active_smarthome_bundle_id))
        ? Math.trunc(Number(input.active_smarthome_bundle_id))
        : null,
    runtime_flags: runtimeFlags,
    saved_macros: savedMacros,
    controls,
    updated_at: input.updated_at || now,
    last_sync_at: input.last_sync_at || null,
  };
}

function cEscape(val: string): string {
  return String(val || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "")
    .replace(/\n/g, "\\n");
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  const raw = clean ? clean[1] : "0284c7";
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ];
}

function resolveBleTargetDefaults(t: MacropadDirectLedTarget): {
  svc: string;
  chr: string;
  protoCode: number;
} {
  if (t.ble_protocol === "duoco_strip") {
    return {
      svc: t.ble_service_uuid || "0000fff0-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "0000fff3-0000-1000-8000-00805f9b34fb",
      protoCode: 2,
    };
  }
  if (t.ble_protocol === "switchbot_relay") {
    return {
      svc: t.ble_service_uuid || "00001815-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "00002a56-0000-1000-8000-00805f9b34fb",
      protoCode: 3,
    };
  }
  if (t.ble_protocol === "generic_gatt") {
    return {
      svc: t.ble_service_uuid || "0000ffe0-0000-1000-8000-00805f9b34fb",
      chr: t.ble_char_uuid || "0000ffe1-0000-1000-8000-00805f9b34fb",
      protoCode: 4,
    };
  }
  return {
    svc: t.ble_service_uuid || "00010203-0405-0607-0809-0a0b0c0d1910",
    chr: t.ble_char_uuid || "00010203-0405-0607-0809-0a0b0c0d2b11",
    protoCode: 1,
  };
}

export function buildMacropadFirmwareFiles(
  controller: MacropadController,
  opts: {
    board?: BoardDef;
    wifiSsid?: string;
    wifiPass?: string;
    serverHost?: string;
    serverPort?: number;
    useTls?: boolean;
    deviceToken?: string;
  } = {},
) {
  const chip = String(opts.board?.chip || "esp32").toLowerCase();
  const supportsUsbHid = chip === "esp32s2" || chip === "esp32s3";
  const isNetworked = chip.startsWith("esp") || chip === "rp2040w";
  const supportsBle = chip.startsWith("esp32");

  const buttons = controller.controls.filter((c) => c.kind === "button");
  const encoders = controller.controls.filter((c) => c.kind === "encoder");

  const globalTiming = controller.timing || defaultTimingConfig();
  const controlTimingMeta = (ctrl: MacropadControl) => {
    const activeBindings = (ctrl.bindings || []).filter((b) => !b.disabled);
    const triggersInLayers = Object.values(ctrl.layers || {}).flatMap((l) =>
      Object.entries(l?.triggers || {})
        .filter(([, m]) => m && m.kind !== "none")
        .map(([t]) => t),
    );
    const allTrigs = new Set<string>([
      ...activeBindings.map((b) => b.trigger),
      ...triggersInLayers,
    ]);
    const hasMultiClick =
      allTrigs.has("double_click") ||
      allTrigs.has("triple_click") ||
      allTrigs.has("enc_double") ||
      allTrigs.has("enc_triple");
    const hasShortPress = allTrigs.has("short_press");
    const hasHoldOrLong =
      hasShortPress ||
      allTrigs.has("long_press") ||
      allTrigs.has("hold_repeat") ||
      allTrigs.has("enc_long") ||
      allTrigs.has("enc_hold_repeat");
    const holdBind = activeBindings.find((b) => b.hold_ms && b.hold_ms > 0);
    const repBind = activeBindings.find((b) => b.repeat_ms && b.repeat_ms > 0);
    const holdMs = Math.max(150, Math.min(5000, Math.round(holdBind?.hold_ms ?? ctrl.long_press_ms ?? globalTiming.long_press_ms ?? 650)));
    const repeatMs = Math.max(50, Math.min(5000, Math.round(repBind?.repeat_ms ?? ctrl.hold_repeat_ms ?? globalTiming.hold_repeat_ms ?? 180)));
    return { hasMultiClick, hasShortPress, hasHoldOrLong, holdMs, repeatMs };
  };

  const directBtnDefs =
    controller.wiring_mode === "direct"
      ? buttons.map((b) => {
          const tm = controlTimingMeta(b);
          return `{ "${cEscape(b.id)}", "${cEscape(b.label)}", ${b.pin ?? -1}, ${b.debounce_ms ?? globalTiming.debounce_ms ?? 25}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${tm.hasShortPress ? "true" : "false"}, false, false, 0, 0, false, 0, 0, 0 }`;
        })
      : [];

  const matrixBtnDefs =
    controller.wiring_mode === "matrix"
      ? buttons.map((b) => {
          const tm = controlTimingMeta(b);
          return `{ "${cEscape(b.id)}", "${cEscape(b.label)}", ${b.matrix_row ?? 0}, ${b.matrix_col ?? 0}, ${b.debounce_ms ?? globalTiming.debounce_ms ?? 25}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${tm.hasShortPress ? "true" : "false"}, false, false, 0, 0, false, 0, 0, 0 }`;
        })
      : [];

  const encoderDefs = encoders.map((e) => {
    const tm = controlTimingMeta(e);
    const accelEnabled = e.encoder_settings?.accel_enabled !== false;
    const accelFastMs = Math.max(15, Math.min(300, Math.round(Number(e.encoder_settings?.accel_fast_ms) || 65)));
    const accelMult = Math.max(1, Math.min(10, Math.round(Number(e.encoder_settings?.accel_multiplier) || 4)));
    return `{ "${cEscape(e.id)}", "${cEscape(e.label)}", ${e.pin_a ?? -1}, ${e.pin_b ?? -1}, ${e.pin_sw ?? -1}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${accelEnabled ? "true" : "false"}, ${accelFastMs}, ${accelMult}, 0, 0, 0, false, false, 0, 0, false, 0, 0, 0 }`;
  });

  const serverHost = opts.serverHost || "192.168.178.10";
  const serverPort = opts.serverPort || 3000;
  const deviceToken = opts.deviceToken || controller.device_token || "DEVICE_ID.SECRET_HIER_EINSETZEN";
  const pluginEnabled = Boolean(controller.plugin_connected && isNetworked);

  const directTargets = controller.direct_targets || [];
  const bleTargets = directTargets.filter((t) => t.transport === "ble_gatt");
  const httpTargets = directTargets.filter((t) => t.transport === "http_json");
  const pwmTargets = directTargets.filter((t) => t.transport === "gpio_pwm");
  const neoTargets = directTargets.filter((t) => t.transport === "neopixel");

  const usedBleProtos = new Set(bleTargets.map((t) => t.ble_protocol || "govee_h617a"));
  const hasGoveeBle = supportsBle && usedBleProtos.has("govee_h617a");
  const hasDuocoBle = supportsBle && usedBleProtos.has("duoco_strip");
  const hasSwitchbotBle = supportsBle && usedBleProtos.has("switchbot_relay");
  const hasGenericBle = supportsBle && usedBleProtos.has("generic_gatt");

  const useDirectBle = Boolean(bleTargets.length > 0 && supportsBle);
  const useDirectHttp = Boolean(httpTargets.length > 0 && isNetworked);
  const useWifi = pluginEnabled || useDirectHttp;

  const sled = controller.status_leds || defaultStatusLedConfig(controller.status_led_pin);
  const useWs2812Status = sled.mode === "triple_ws2812";
  const useNeoPixel = useWs2812Status || neoTargets.length > 0;
  const profiles = controller.profiles?.length ? controller.profiles : defaultProfiles();

  const errRgb = hexToRgbTuple(sled.error_color || "#ef4444");
  const connRgb = hexToRgbTuple(sled.connecting_color || "#f59e0b");
  const okRgb = hexToRgbTuple(sled.ok_flash_color || "#22c55e");

  const profileStructs = profiles.map((p) => {
    const [r, g, b] = hexToRgbTuple(p.color || "#0284c7");
    const modeCode = p.mode === "macro" ? "PMODE_MACRO" : p.mode === "mixed" ? "PMODE_MIXED" : "PMODE_LED";
    return `{ "${cEscape(p.id)}", "${cEscape(p.name)}", ${modeCode}, ${p.led_slot}, ${r}, ${g}, ${b} }`;
  });

  // Collect direct action rules, profile switch rules, unified rules/steps, and per-trigger local macro rules
  const profileSwitchRules: string[] = [];
  const directActionRules: string[] = [];
  const localMacroRules: string[] = [];
  const unifiedRules: string[] = [];
  const unifiedSteps: string[] = [];

  let hasHidKeyboardMacros = false;
  let hasHidMediaMacros = false;
  let hasRawBleHexCommands = false;
  let hasSmartHomeBindings = false;

  const formatMacroPayload = (m: MacropadLocalMacro): string =>
    m.kind === "hotkey"
      ? (m.keys || []).join("+")
      : m.kind === "text"
        ? m.text || ""
        : m.kind === "media"
          ? m.media || "play_pause"
          : m.serial_msg || "";

  const mapStepActionCode = (act: string): string => {
    switch (act) {
      case "turn_on":
        return "DACT_ON";
      case "turn_off":
        return "DACT_OFF";
      case "step_brightness":
        return "DACT_STEP_BRIGHT";
      case "step_hue":
        return "DACT_STEP_HUE";
      case "set_color":
        return "DACT_SET_COLOR";
      case "cycle_mode":
        return "DACT_CYCLE_MODE";
      case "mode_step":
        return "DACT_MODE_STEP";
      case "step_white":
        return "DACT_STEP_WHITE";
      case "hotkey":
        return "DACT_HID_HOTKEY";
      case "text":
        return "DACT_HID_TEXT";
      case "media":
        return "DACT_HID_MEDIA";
      case "ble_command":
        return "DACT_BLE_HEX";
      case "next_profile":
      case "set_profile":
        return "DACT_PROFILE";
      case "toggle_flag":
        return "DACT_TOGGLE_FLAG";
      case "stop_repeat":
        return "DACT_STOP_REPEAT";
      case "led_feedback":
        return "DACT_LED_FEEDBACK";
      case "esp_restart":
        return "DACT_ESP_RESTART";
      case "cycle_target":
        return "DACT_CYCLE_TARGET";
      case "select_target":
        return "DACT_SELECT_TARGET";
      case "set_bundle":
      case "group_toggle":
      case "group_brightness":
      case "scene":
        return "DACT_SMARTHOME";
      case "toggle":
      default:
        return "DACT_TOGGLE";
    }
  };

  const resolveDirectTargetIndex = (id?: string | null, tk?: string): number => {
    if (id === "__all__") return -2;
    if (id === "__selected__") return -3;
    if (id) {
      const idx = directTargets.findIndex((t) => t.id === id);
      return idx >= 0 ? idx : -1;
    }
    return directTargets.length > 0 && (tk === "direct_led" || tk === "ble") ? 0 : -1;
  };

  const mapCondCode = (cond?: MacropadCondition): { code: string; targetIdx: number; param: number } => {
    if (!cond || cond.kind === "always") return { code: "COND_ALWAYS", targetIdx: -1, param: 0 };
    const tIdx =
      cond.target_id === "__all__"
        ? -2
        : cond.target_id === "__selected__"
          ? -3
          : cond.target_id
            ? directTargets.findIndex((t) => t.id === cond.target_id)
            : 0;
    if (cond.kind === "target_on") return { code: "COND_TARGET_ON", targetIdx: tIdx, param: 0 };
    if (cond.kind === "target_off") return { code: "COND_TARGET_OFF", targetIdx: tIdx, param: 0 };
    if (cond.kind === "encoder_mode_is") {
      const mIdx = cond.encoder_mode === "hue" ? 1 : cond.encoder_mode === "white" ? 2 : 0;
      return { code: "COND_ENC_MODE", targetIdx: -1, param: mIdx };
    }
    if (cond.kind === "flag_on") return { code: "COND_FLAG_ON", targetIdx: -1, param: Math.max(0, Math.min(7, Number(cond.flag_index) || 0)) };
    if (cond.kind === "flag_off") return { code: "COND_FLAG_OFF", targetIdx: -1, param: Math.max(0, Math.min(7, Number(cond.flag_index) || 0)) };
    if (cond.kind === "smarthome_connected") return { code: "COND_SH_CONN", targetIdx: -1, param: 0 };
    return { code: "COND_ALWAYS", targetIdx: -1, param: 0 };
  };

  const pushUnifiedStep = (stepLike: {
    action: string;
    target_kind?: string;
    direct_target_id?: string | null;
    target_profile_index?: number | null;
    step?: number;
    color?: string;
    brightness?: number;
    keys?: string[];
    text?: string;
    media?: string;
    ble_hex?: string;
    flag_index?: number;
    flag_value?: boolean | null;
    include_all_target?: boolean;
    delay_ms?: number;
  }) => {
    if (stepLike.action === "hotkey" || stepLike.action === "text") hasHidKeyboardMacros = true;
    if (stepLike.action === "media") hasHidMediaMacros = true;
    if (stepLike.action === "ble_command") hasRawBleHexCommands = true;
    if (
      stepLike.target_kind === "smarthome" ||
      stepLike.action === "set_bundle" ||
      stepLike.action === "group_toggle" ||
      stepLike.action === "group_brightness" ||
      stepLike.action === "scene"
    ) {
      hasSmartHomeBindings = true;
    }

    const isSmCycleOrSelect =
      stepLike.target_kind === "smarthome" && (stepLike.action === "cycle_target" || stepLike.action === "select_target");
    if (isSmCycleOrSelect) hasSmartHomeBindings = true;

    const actCode = isSmCycleOrSelect ? "DACT_SMARTHOME" : mapStepActionCode(stepLike.action);
    const tIdx = resolveDirectTargetIndex(stepLike.direct_target_id, stepLike.target_kind);
    const [cr, cg, cb] = hexToRgbTuple(stepLike.color || "#3b82f6");
    const briVal =
      stepLike.brightness !== undefined && Number.isFinite(Number(stepLike.brightness))
        ? Math.max(0, Math.min(100, Math.round(Number(stepLike.brightness))))
        : -1;
    const payload =
      stepLike.action === "hotkey"
        ? (stepLike.keys || []).join("+")
        : stepLike.action === "text"
          ? stepLike.text || ""
          : stepLike.action === "media"
            ? stepLike.media || "play_pause"
            : stepLike.action === "ble_command"
              ? (stepLike.ble_hex || "").replace(/[^0-9a-fA-F]/g, "")
              : "";
    const profTgt =
      stepLike.action === "set_profile"
        ? Math.max(0, Math.trunc(Number(stepLike.target_profile_index) || 0))
        : -1;
    const flagIdx = Math.max(0, Math.min(7, Math.trunc(Number(stepLike.flag_index) || 0)));
    const flagVal =
      stepLike.action === "cycle_target"
        ? stepLike.include_all_target === false
          ? 0
          : 1
        : stepLike.flag_value === true
          ? 1
          : stepLike.flag_value === false
            ? 0
            : -1;
    const stepVal =
      stepLike.action === "set_profile"
        ? profTgt
        : stepLike.action === "toggle_flag"
          ? flagIdx
          : stepLike.action === "cycle_target"
            ? Number(stepLike.step) < 0
              ? -1
              : 1
            : Math.trunc(Number(stepLike.step) || 15);
    const delayMs = Math.max(0, Math.min(60000, Math.round(Number(stepLike.delay_ms) || 0)));

    unifiedSteps.push(
      `{ ${actCode}, ${tIdx}, ${stepVal}, ${cr}, ${cg}, ${cb}, ${briVal}, ${flagVal}, ${delayMs}, "${cEscape(payload)}" }`,
    );
  };

  for (const ctrl of controller.controls) {
    const sortedBindings = [...(ctrl.bindings || [])]
      .filter((b) => !b.disabled && b.action !== "none")
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    for (const bind of sortedBindings) {
      const pFilter = bind.profile_index !== null && bind.profile_index !== undefined ? bind.profile_index : -1;
      const condInfo = mapCondCode(bind.condition);
      const isSimpleAlways = condInfo.code === "COND_ALWAYS" && (!bind.delay_ms || bind.delay_ms === 0);

      // Keep legacy tables populated for baseline compatibility & single-purpose direct rules
      if (isSimpleAlways && (bind.action === "next_profile" || bind.action === "set_profile")) {
        const tgt = bind.action === "set_profile" ? Math.max(0, Math.trunc(Number(bind.target_profile_index) || 0)) : -1;
        profileSwitchRules.push(`{ "${cEscape(ctrl.id)}", "${cEscape(bind.trigger)}", ${tgt} }`);
      } else if (
        bind.action !== "sequence" &&
        bind.action !== "multi_toggle" &&
        bind.action !== "cycle_target" &&
        bind.action !== "select_target" &&
        bind.target_kind === "direct_led" &&
        (bind.direct_target_id || directTargets.length > 0 || bind.action === "cycle_mode")
      ) {
        const tIdx = resolveDirectTargetIndex(bind.direct_target_id, bind.target_kind);
        if (bind.action === "cycle_mode" || tIdx >= 0) {
          const actCode = mapStepActionCode(bind.action);
          if (
            ["DACT_TOGGLE", "DACT_ON", "DACT_OFF", "DACT_STEP_BRIGHT", "DACT_STEP_HUE", "DACT_SET_COLOR", "DACT_CYCLE_MODE", "DACT_MODE_STEP"].includes(
              actCode,
            ) &&
            isSimpleAlways
          ) {
            const [cr, cg, cb] = hexToRgbTuple(bind.color || "#3b82f6");
            directActionRules.push(
              `{ "${cEscape(ctrl.id)}", "${cEscape(bind.trigger)}", ${pFilter}, ${tIdx}, ${actCode}, ${Math.trunc(Number(bind.step) || 15)}, ${cr}, ${cg}, ${cb} }`,
            );
          }
        }
      }

      // Unified extensible rule compilation (all actions, conditions, sequences, multi_toggle, HID, BLE hex, flags, delays)
      if (bind.action === "sequence" || bind.action === "multi_toggle") {
        const seqList = Array.isArray(bind.sequence_steps) ? bind.sequence_steps : [];
        if (seqList.length > 0) {
          const startIdx = unifiedSteps.length;
          for (const st of seqList) {
            pushUnifiedStep(st);
          }
          const ruleMode = bind.action === "multi_toggle" ? "URULE_MULTI_TOGGLE" : "URULE_SEQUENCE";
          unifiedRules.push(
            `{ "${cEscape(ctrl.id)}", "${cEscape(bind.trigger)}", ${pFilter}, ${ruleMode}, ${startIdx}, ${seqList.length}, ${Math.max(0, Math.round(Number(bind.delay_ms) || 0))}, ${condInfo.code}, ${condInfo.targetIdx}, ${condInfo.param}, 0 }`,
          );
        }
      } else {
        const startIdx = unifiedSteps.length;
        pushUnifiedStep(bind);
        unifiedRules.push(
          `{ "${cEscape(ctrl.id)}", "${cEscape(bind.trigger)}", ${pFilter}, URULE_SINGLE, ${startIdx}, 1, ${Math.max(0, Math.round(Number(bind.delay_ms) || 0))}, ${condInfo.code}, ${condInfo.targetIdx}, ${condInfo.param}, 0 }`,
        );
      }
    }

    for (const [layerKey, layerVal] of Object.entries(ctrl.layers || {})) {
      const pIdx = Number.parseInt(layerKey, 10) || 0;
      const trigMap = layerVal?.triggers;
      let addedTriggerSpecific = false;
      if (trigMap && typeof trigMap === "object") {
        for (const [trigName, tm] of Object.entries(trigMap)) {
          if (!tm || tm.kind === "none") continue;
          addedTriggerSpecific = true;
          if (tm.kind === "hotkey" || tm.kind === "text") hasHidKeyboardMacros = true;
          if (tm.kind === "media") hasHidMediaMacros = true;
          localMacroRules.push(
            `{ "${cEscape(ctrl.id)}", "${cEscape(trigName)}", ${pIdx}, "${cEscape(tm.kind)}", "${cEscape(formatMacroPayload(tm))}" }`,
          );
        }
      }
      const m = layerVal?.macro;
      if (m && m.kind !== "none" && !addedTriggerSpecific) {
        if (m.kind === "hotkey" || m.kind === "text") hasHidKeyboardMacros = true;
        if (m.kind === "media") hasHidMediaMacros = true;
        localMacroRules.push(`{ "${cEscape(ctrl.id)}", "", ${pIdx}, "${cEscape(m.kind)}", "${cEscape(formatMacroPayload(m))}" }`);
      }
    }
  }

  const useUsbKeyboard = supportsUsbHid && (hasHidKeyboardMacros || localMacroRules.length > 0);
  const useUsbConsumer = supportsUsbHid && hasHidMediaMacros;

  const includedModules: string[] = [];
  if (sled.mode === "triple_ws2812") includedModules.push("3× WS2812 Status-LEDs");
  else if (sled.mode === "triple_gpio") includedModules.push("3× GPIO Status-LEDs");
  else if (sled.mode === "single") includedModules.push("1× GPIO Status-LED");
  if (hasGoveeBle) includedModules.push("BLE GATT Treiber: Govee H617A / H167");
  if (hasDuocoBle) includedModules.push("BLE GATT Treiber: ELK-BLEDOM / duoCo Strip");
  if (hasSwitchbotBle) includedModules.push("BLE GATT Treiber: SwitchBot / Automation IO");
  if (hasGenericBle || hasRawBleHexCommands) includedModules.push("BLE GATT Treiber: Generisches GATT / Hex Write");
  if (httpTargets.length > 0) includedModules.push("Direkt-WLAN HTTP / WLED JSON");
  if (pwmTargets.length > 0) includedModules.push("Lokale GPIO-PWM RGB/RGBW");
  if (neoTargets.length > 0) includedModules.push("Lokaler NeoPixel-Streifen");
  if (pluginEnabled) includedModules.push("SmartHome /ws/device WebSocket-Plugin");
  if (useUsbKeyboard) includedModules.push("USB-HID Tastatur & Hotkeys");
  if (useUsbConsumer) includedModules.push("USB-HID Medien-Steuerung (Vol/Mute/Play)");
  if (!supportsUsbHid && (localMacroRules.length > 0 || hasHidKeyboardMacros || hasHidMediaMacros)) {
    includedModules.push("Serielle Makro-Ausgabe (JSON)");
  }
  if (unifiedRules.length > 0) includedModules.push(`Aktions-Engine (${unifiedRules.length} Regeln · Sequenzen/Bedingungen)`);
  if (hasSmartHomeBindings && !pluginEnabled) includedModules.push("Hinweis: SmartHome-Regeln benötigen Plugin-Verbindung");

  const directTargetStructs = directTargets.map((t) => {
    const bleDef = resolveBleTargetDefaults(t);
    const transportCode =
      t.transport === "http_json"
        ? "DTRANS_HTTP"
        : t.transport === "gpio_pwm"
          ? "DTRANS_PWM"
          : t.transport === "neopixel"
            ? "DTRANS_NEOPIXEL"
            : "DTRANS_BLE";
    return `{ "${cEscape(t.id)}", "${cEscape(t.name)}", ${transportCode}, "${cEscape(t.ble_mac || "")}", ${bleDef.protoCode}, "${cEscape(bleDef.svc)}", "${cEscape(bleDef.chr)}", "${cEscape(t.http_url || "")}", ${t.gpio_r ?? -1}, ${t.gpio_g ?? -1}, ${t.gpio_b ?? -1}, ${t.gpio_w ?? -1}, ${t.neopixel_pin ?? -1}, ${t.neopixel_count ?? 12}, false, 100, 255, 180, 90, 30, 0 }`;
  });

  const sketchIno = `/*
 * SmartHome Macropad Firmware (Generiert durch Macropad Studio)
 * Controller: ${cEscape(controller.name)} (${cEscape(controller.id)})
 * Board: ${cEscape(opts.board?.name || controller.board_id)} (${chip.toUpperCase()})
 * Verdrahtung: ${controller.wiring_mode === "matrix" ? "Schalter-Matrix" : "Direkte GPIO-Pins"}
 * Profile: ${profiles.map((p) => p.name).join(" | ")}
 * Gebündelte Module: ${includedModules.join(", ") || "Basis-Macropad"}
 */
#include <Arduino.h>
${useWifi ? "#include <WiFi.h>" : ""}
${pluginEnabled ? "#include <WebSocketsClient.h>\n#include <ArduinoJson.h>" : ""}
${useDirectHttp ? "#include <HTTPClient.h>" : ""}
${useDirectBle ? "#include <BLEDevice.h>\n#include <BLEUtils.h>\n#include <BLEClient.h>" : ""}
${useNeoPixel ? "#include <Adafruit_NeoPixel.h>" : ""}
${useUsbKeyboard || useUsbConsumer ? `#include "USB.h"` : ""}
${useUsbKeyboard ? `#include "USBHIDKeyboard.h"\nUSBHIDKeyboard Keyboard;` : ""}
${useUsbConsumer ? `#include "USBHIDConsumerControl.h"\nUSBHIDConsumerControl ConsumerControl;` : ""}

#define CONTROLLER_ID "${cEscape(controller.id)}"
#define CONTROLLER_NAME "${cEscape(controller.name)}"
#define SMARTHOME_PLUGIN_ENABLED ${pluginEnabled ? "1" : "0"}
#define DIRECT_BLE_ENABLED ${useDirectBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_GOVEE ${hasGoveeBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_DUOCO ${hasDuocoBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_SWITCHBOT ${hasSwitchbotBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_GENERIC ${hasGenericBle ? "1" : "0"}
#define DIRECT_HTTP_ENABLED ${useDirectHttp ? "1" : "0"}
#define STATUS_LED_MODE_${sled.mode.toUpperCase()} 1
#define STATUS_WS2812_PIN ${sled.ws2812_pin ?? -1}
#define STATUS_ERROR_BEHAVIOR_${sled.error_behavior.toUpperCase()} 1
#define DOUBLE_CLICK_MS ${Math.max(120, Math.min(1000, Math.round(globalTiming.double_click_ms || 300)))}
#define LONG_PRESS_MS ${Math.max(150, Math.min(5000, Math.round(globalTiming.long_press_ms || 650)))}

const int8_t STATUS_GPIO_PINS[3] = { ${sled.pins[0] ?? -1}, ${sled.pins[1] ?? -1}, ${sled.pins[2] ?? -1} };
${useWs2812Status ? "Adafruit_NeoPixel statusStrip(3, STATUS_WS2812_PIN, NEO_GRB + NEO_KHZ800);" : ""}

const uint8_t LED_OK = 0;
const uint8_t LED_CONNECTING = 1;
const uint8_t LED_TX_OK = 2;
const uint8_t LED_ERROR = 3;
uint8_t currentHealth = LED_OK;
uint32_t txFlashUntilMs = 0;
uint32_t lastLedBlinkMs = 0;
bool ledBlinkPhase = false;
String lastErrorMsg = "";
uint8_t directEncoderMode = 0; // 0 = Helligkeit, 1 = Farbe (Hue), 2 = Weiß
int8_t activeDirectTargetIdx = ${
    controller.active_direct_target_id === "__all__"
      ? -2
      : controller.active_direct_target_id && directTargets.findIndex((t) => t.id === controller.active_direct_target_id) >= 0
        ? directTargets.findIndex((t) => t.id === controller.active_direct_target_id)
        : 0
  }; // 0..N-1 = einzelne LED, -2 = alle LEDs
bool userFlags[8] = { ${controller.runtime_flags?.slice(0, 8).map((v) => (v ? "true" : "false")).join(", ") || "false, false, false, false, false, false, false, false"} };
uint16_t activeLayerMask = 1; // Bitmaske aktiver Ebenen

enum ProfileMode { PMODE_LED, PMODE_MACRO, PMODE_MIXED };
struct MacropadProfileCfg {
  const char* id;
  const char* name;
  ProfileMode mode;
  uint8_t ledSlot;
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

MacropadProfileCfg profiles[] = {
  ${profileStructs.join(",\n  ")}
};
const size_t PROFILE_COUNT = sizeof(profiles) / sizeof(profiles[0]);
uint8_t activeProfile = ${Math.min(profiles.length - 1, controller.active_profile || 0)};

${
  pluginEnabled
    ? `const char* WIFI_SSID = "${cEscape(opts.wifiSsid || "DEIN_WLAN")}";
const char* WIFI_PASS = "${cEscape(opts.wifiPass || "DEIN_WLAN_PASSWORT")}";
const char* SH_HOST = "${cEscape(serverHost)}";
const uint16_t SH_PORT = ${serverPort};
const char* DEVICE_TOKEN = "${cEscape(deviceToken)}";
WebSocketsClient ws;
bool wsReady = false;
`
    : useDirectHttp
      ? `const char* WIFI_SSID = "${cEscape(opts.wifiSsid || "DEIN_WLAN")}";
const char* WIFI_PASS = "${cEscape(opts.wifiPass || "DEIN_WLAN_PASSWORT")}";
`
      : ""
}
enum WiringMode { WIRING_DIRECT, WIRING_MATRIX };
static const WiringMode ACTIVE_WIRING = ${controller.wiring_mode === "matrix" ? "WIRING_MATRIX" : "WIRING_DIRECT"};
static const bool MATRIX_COLS_OUT_ROWS_IN = ${controller.matrix_scan_direction === "cols_out_rows_in" ? "true" : "false"};

struct DirectBtn {
  const char* id;
  const char* label;
  int8_t pin;
  uint16_t debounceMs;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasHoldOrLong;
  bool hasShortPress;
  bool lastRaw;
  bool stable;
  uint32_t lastChangeMs;
  uint32_t pressStartMs;
  bool longFired;
  uint8_t clickCount;
  uint32_t lastReleaseMs;
  uint32_t lastRepeatMs;
};

${
  directBtnDefs.length > 0
    ? `DirectBtn directBtns[] = {\n  ${directBtnDefs.join(",\n  ")}\n};\nconst size_t DIRECT_BTN_COUNT = sizeof(directBtns) / sizeof(directBtns[0]);`
    : `DirectBtn directBtns[1] = {};\nconst size_t DIRECT_BTN_COUNT = 0;`
}

const int8_t MATRIX_ROW_PINS[] = { ${controller.matrix_row_pins.length ? controller.matrix_row_pins.join(", ") : "-1"} };
const int8_t MATRIX_COL_PINS[] = { ${controller.matrix_col_pins.length ? controller.matrix_col_pins.join(", ") : "-1"} };
const size_t MATRIX_ROWS = ${controller.matrix_row_pins.length};
const size_t MATRIX_COLS = ${controller.matrix_col_pins.length};

struct MatrixBtn {
  const char* id;
  const char* label;
  uint8_t row;
  uint8_t col;
  uint16_t debounceMs;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasHoldOrLong;
  bool hasShortPress;
  bool lastRaw;
  bool stable;
  uint32_t lastChangeMs;
  uint32_t pressStartMs;
  bool longFired;
  uint8_t clickCount;
  uint32_t lastReleaseMs;
  uint32_t lastRepeatMs;
};

${
  matrixBtnDefs.length > 0
    ? `MatrixBtn matrixBtns[] = {\n  ${matrixBtnDefs.join(",\n  ")}\n};\nconst size_t MATRIX_BTN_COUNT = sizeof(matrixBtns) / sizeof(matrixBtns[0]);`
    : `MatrixBtn matrixBtns[1] = {};\nconst size_t MATRIX_BTN_COUNT = 0;`
}

struct EncoderCfg {
  const char* id;
  const char* label;
  int8_t pinA;
  int8_t pinB;
  int8_t pinSw;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasHoldOrLong;
  bool accelEnabled;
  uint16_t accelFastMs;
  uint8_t accelMult;
  uint32_t lastDetentMs;
  uint8_t prevAb;
  int8_t accum;
  bool swLastRaw;
  bool swStable;
  uint32_t swChangeMs;
  uint32_t swPressMs;
  bool swLongFired;
  uint8_t swClicks;
  uint32_t swReleaseMs;
  uint32_t swRepeatMs;
};

${
  encoderDefs.length > 0
    ? `EncoderCfg encoders[] = {\n  ${encoderDefs.join(",\n  ")}\n};\nconst size_t ENCODER_COUNT = sizeof(encoders) / sizeof(encoders[0]);`
    : `EncoderCfg encoders[1] = {};\nconst size_t ENCODER_COUNT = 0;`
}

// --- 3 Status-LED Engine (Aktives Profil + Fehler Rot + Verbinden + Bestätigung) ---
void refreshStatusLeds(uint32_t now) {
  if (currentHealth == LED_TX_OK && now > txFlashUntilMs) {
    currentHealth = LED_OK;
  }
  if (now - lastLedBlinkMs >= 320) {
    lastLedBlinkMs = now;
    ledBlinkPhase = !ledBlinkPhase;
  }
  uint8_t activeSlot = profiles[activeProfile].ledSlot % 3;

#if defined(STATUS_LED_MODE_TRIPLE_WS2812)
  if (STATUS_WS2812_PIN >= 0) {
    for (uint8_t i = 0; i < 3; i++) {
      if (currentHealth == LED_ERROR) {
#if defined(STATUS_ERROR_BEHAVIOR_LED3_STEADY) || defined(STATUS_ERROR_BEHAVIOR_LED3_RED_BLINK)
        if (i == 2) {
          bool errOn =
#if defined(STATUS_ERROR_BEHAVIOR_LED3_STEADY)
            true;
#else
            ledBlinkPhase;
#endif
          statusStrip.setPixelColor(i, errOn ? statusStrip.Color(${errRgb[0]}, ${errRgb[1]}, ${errRgb[2]}) : statusStrip.Color(55, 0, 0));
        } else if (i == activeSlot) {
          statusStrip.setPixelColor(i, statusStrip.Color(profiles[activeProfile].r, profiles[activeProfile].g, profiles[activeProfile].b));
        } else {
          statusStrip.setPixelColor(i, 0);
        }
#else
        if (ledBlinkPhase) statusStrip.setPixelColor(i, statusStrip.Color(${errRgb[0]}, ${errRgb[1]}, ${errRgb[2]}));
        else statusStrip.setPixelColor(i, statusStrip.Color(55, 0, 0));
#endif
      } else if (currentHealth == LED_CONNECTING) {
        bool lit = (i == activeSlot || i == 2) && ledBlinkPhase;
        statusStrip.setPixelColor(i, lit ? statusStrip.Color(${connRgb[0]}, ${connRgb[1]}, ${connRgb[2]}) : 0);
      } else if (currentHealth == LED_TX_OK && i == 2) {
        statusStrip.setPixelColor(i, statusStrip.Color(${okRgb[0]}, ${okRgb[1]}, ${okRgb[2]}));
      } else if (i == activeSlot) {
        statusStrip.setPixelColor(i, statusStrip.Color(profiles[activeProfile].r, profiles[activeProfile].g, profiles[activeProfile].b));
      } else {
        statusStrip.setPixelColor(i, 0);
      }
    }
    statusStrip.show();
  }
#elif defined(STATUS_LED_MODE_TRIPLE_GPIO)
  for (uint8_t i = 0; i < 3; i++) {
    if (STATUS_GPIO_PINS[i] < 0) continue;
    bool on = false;
    if (currentHealth == LED_ERROR) {
#if defined(STATUS_ERROR_BEHAVIOR_LED3_STEADY)
      on = (i == 2) ? true : (i == activeSlot);
#elif defined(STATUS_ERROR_BEHAVIOR_ALL_RED)
      on = ledBlinkPhase;
#else
      on = (i == 2) ? ledBlinkPhase : (i == activeSlot);
#endif
    } else if (currentHealth == LED_CONNECTING) {
      on = (i == activeSlot) && ledBlinkPhase;
    } else {
      on = (i == activeSlot) || (currentHealth == LED_TX_OK && i == 2);
    }
    digitalWrite(STATUS_GPIO_PINS[i], on ? HIGH : LOW);
  }
#elif defined(STATUS_LED_MODE_SINGLE)
  if (STATUS_GPIO_PINS[0] >= 0) {
    bool on = (currentHealth == LED_ERROR) ? ledBlinkPhase : (currentHealth != LED_CONNECTING);
    digitalWrite(STATUS_GPIO_PINS[0], on ? HIGH : LOW);
  }
#endif
}

void setLedHealth(uint8_t st, const char* msg = "") {
  currentHealth = st;
  if (st == LED_TX_OK) txFlashUntilMs = millis() + 450;
  if (st == LED_ERROR && msg && strlen(msg) > 0) {
    lastErrorMsg = msg;
    Serial.printf("[LED-FEHLER ROT] %s\\n", msg);
  }
  refreshStatusLeds(millis());
}

void switchProfile(int targetIdx) {
  if (targetIdx < 0) activeProfile = (activeProfile + 1) % PROFILE_COUNT;
  else activeProfile = (uint8_t)(targetIdx % PROFILE_COUNT);
  Serial.printf("{\\"t\\":\\"profile_changed\\",\\"profile\\":%u,\\"name\\":\\"%s\\"}\\n",
                activeProfile, profiles[activeProfile].name);
  if (currentHealth == LED_ERROR) currentHealth = LED_OK;
  setLedHealth(LED_TX_OK);
}

// --- Direkte LED-Steuerung & Erweiterte Aktions-Engine ---
enum DirectTransport { DTRANS_BLE, DTRANS_HTTP, DTRANS_PWM, DTRANS_NEOPIXEL };
enum DirectActionCode {
  DACT_TOGGLE,
  DACT_ON,
  DACT_OFF,
  DACT_STEP_BRIGHT,
  DACT_STEP_HUE,
  DACT_SET_COLOR,
  DACT_CYCLE_MODE,
  DACT_MODE_STEP,
  DACT_STEP_WHITE,
  DACT_HID_HOTKEY,
  DACT_HID_TEXT,
  DACT_HID_MEDIA,
  DACT_BLE_HEX,
  DACT_PROFILE,
  DACT_TOGGLE_FLAG,
  DACT_STOP_REPEAT,
  DACT_LED_FEEDBACK,
  DACT_ESP_RESTART,
  DACT_CYCLE_TARGET,
  DACT_SELECT_TARGET,
  DACT_SMARTHOME
};

enum UnifiedRuleKind { URULE_SINGLE, URULE_SEQUENCE, URULE_MULTI_TOGGLE };
enum ConditionCode {
  COND_ALWAYS,
  COND_TARGET_ON,
  COND_TARGET_OFF,
  COND_ENC_MODE,
  COND_FLAG_ON,
  COND_FLAG_OFF,
  COND_SH_CONN
};

struct DirectLedTargetCfg {
  const char* id;
  const char* name;
  DirectTransport transport;
  const char* bleMac;
  uint8_t bleProto; // 1=Govee H617A, 2=ELK-BLEDOM, 3=SwitchBot, 4=Generic
  const char* bleSvc;
  const char* bleChr;
  const char* httpUrl;
  int8_t pinR;
  int8_t pinG;
  int8_t pinB;
  int8_t pinW;
  int8_t neoPin;
  uint16_t neoCount;
  bool on;
  uint8_t brightness;
  uint16_t hue;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  uint8_t white;
};

${
  directTargetStructs.length > 0
    ? `DirectLedTargetCfg directTargets[] = {\n  ${directTargetStructs.join(",\n  ")}\n};\nconst size_t DIRECT_TARGET_COUNT = sizeof(directTargets) / sizeof(directTargets[0]);`
    : `DirectLedTargetCfg directTargets[1] = {};\nconst size_t DIRECT_TARGET_COUNT = 0;`
}

struct ProfileSwitchRule {
  const char* controlId;
  const char* trigger;
  int8_t targetProfile; // -1 = next_profile
};

${
  profileSwitchRules.length > 0
    ? `ProfileSwitchRule profileSwitchRules[] = {\n  ${profileSwitchRules.join(",\n  ")}\n};\nconst size_t PROFILE_SWITCH_COUNT = sizeof(profileSwitchRules) / sizeof(profileSwitchRules[0]);`
    : `ProfileSwitchRule profileSwitchRules[1] = {};\nconst size_t PROFILE_SWITCH_COUNT = 0;`
}

struct DirectActionRule {
  const char* controlId;
  const char* trigger;
  int8_t profileFilter;
  int8_t targetIdx;
  DirectActionCode action;
  int16_t step;
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

${
  directActionRules.length > 0
    ? `DirectActionRule directActionRules[] = {\n  ${directActionRules.join(",\n  ")}\n};\nconst size_t DIRECT_ACTION_COUNT = sizeof(directActionRules) / sizeof(directActionRules[0]);`
    : `DirectActionRule directActionRules[1] = {};\nconst size_t DIRECT_ACTION_COUNT = 0;`
}

struct UnifiedStep {
  DirectActionCode action;
  int8_t targetIdx;
  int16_t step;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  int8_t brightness; // -1 = unverändert
  int8_t flagVal;    // -1 = toggle, 0 = false, 1 = true
  uint16_t delayMs;
  const char* payload;
};

${
  unifiedSteps.length > 0
    ? `UnifiedStep unifiedSteps[] = {\n  ${unifiedSteps.join(",\n  ")}\n};\nconst size_t UNIFIED_STEP_COUNT = sizeof(unifiedSteps) / sizeof(unifiedSteps[0]);`
    : `UnifiedStep unifiedSteps[1] = {};\nconst size_t UNIFIED_STEP_COUNT = 0;`
}

struct UnifiedRule {
  const char* controlId;
  const char* trigger;
  int8_t profileFilter;
  UnifiedRuleKind ruleKind;
  uint16_t stepStart;
  uint16_t stepCount;
  uint16_t delayMs;
  ConditionCode cond;
  int8_t condTargetIdx;
  uint8_t condParam;
  uint8_t multiCursor;
};

${
  unifiedRules.length > 0
    ? `UnifiedRule unifiedRules[] = {\n  ${unifiedRules.join(",\n  ")}\n};\nconst size_t UNIFIED_RULE_COUNT = sizeof(unifiedRules) / sizeof(unifiedRules[0]);`
    : `UnifiedRule unifiedRules[1] = {};\nconst size_t UNIFIED_RULE_COUNT = 0;`
}

struct LocalMacroRule {
  const char* controlId;
  const char* trigger;
  uint8_t profileIdx;
  const char* kind;
  const char* payload;
};

${
  localMacroRules.length > 0
    ? `LocalMacroRule localMacroRules[] = {\n  ${localMacroRules.join(",\n  ")}\n};\nconst size_t LOCAL_MACRO_COUNT = sizeof(localMacroRules) / sizeof(localMacroRules[0]);`
    : `LocalMacroRule localMacroRules[1] = {};\nconst size_t LOCAL_MACRO_COUNT = 0;`
}

#define MAX_SCHED_TASKS 24
struct ScheduledActionTask {
  bool active;
  uint32_t runAtMs;
  uint16_t stepIdx;
  int16_t steps;
  const char* controlId;
};
ScheduledActionTask schedTasks[MAX_SCHED_TASKS] = {};

void hueToRgb(uint16_t hue, uint8_t& r, uint8_t& g, uint8_t& b) {
  uint16_t h = hue % 360;
  uint8_t x = (uint8_t)(255 - abs((int)((h % 120) - 60)) * 255 / 60);
  if (h < 60) { r = 255; g = x; b = 0; }
  else if (h < 120) { r = x; g = 255; b = 0; }
  else if (h < 180) { r = 0; g = 255; b = x; }
  else if (h < 240) { r = 0; g = x; b = 255; }
  else if (h < 300) { r = x; g = 0; b = 255; }
  else { r = 255; g = 0; b = x; }
}

bool applyDirectTarget(size_t targetIdx) {
  if (targetIdx >= DIRECT_TARGET_COUNT) return false;
  DirectLedTargetCfg& t = directTargets[targetIdx];
  uint8_t outR = t.on ? (uint8_t)((uint16_t)t.r * t.brightness / 100) : 0;
  uint8_t outG = t.on ? (uint8_t)((uint16_t)t.g * t.brightness / 100) : 0;
  uint8_t outB = t.on ? (uint8_t)((uint16_t)t.b * t.brightness / 100) : 0;

  if (t.transport == DTRANS_PWM) {
    if (t.pinR >= 0) analogWrite(t.pinR, outR);
    if (t.pinG >= 0) analogWrite(t.pinG, outG);
    if (t.pinB >= 0) analogWrite(t.pinB, outB);
    if (t.pinW >= 0) analogWrite(t.pinW, t.on ? (uint8_t)(t.white > 0 ? t.white * 255 / 100 : t.brightness * 255 / 100) : 0);
    setLedHealth(LED_TX_OK);
    return true;
  }

#if ${neoTargets.length > 0 ? "1" : "0"}
  if (t.transport == DTRANS_NEOPIXEL && t.neoPin >= 0) {
    Adafruit_NeoPixel strip(t.neoCount, t.neoPin, NEO_GRB + NEO_KHZ800);
    strip.begin();
    for (uint16_t p = 0; p < t.neoCount; p++) strip.setPixelColor(p, strip.Color(outR, outG, outB));
    strip.show();
    setLedHealth(LED_TX_OK);
    return true;
  }
#endif

#if DIRECT_BLE_ENABLED
  if (t.transport == DTRANS_BLE && strlen(t.bleMac) >= 11) {
    setLedHealth(LED_CONNECTING);
    BLEClient* client = BLEDevice::createClient();
    BLEAddress addr(t.bleMac);
    if (!client->connect(addr)) {
      delete client;
      setLedHealth(LED_ERROR, "BLE Direktverbindung fehlgeschlagen");
      return false;
    }
    BLERemoteService* svc = client->getService(t.bleSvc);
    BLERemoteCharacteristic* chr = svc ? svc->getCharacteristic(t.bleChr) : nullptr;
    if (!chr) {
      client->disconnect();
      delete client;
      setLedHealth(LED_ERROR, "BLE GATT Service/Characteristic nicht gefunden");
      return false;
    }

#if DIRECT_BLE_PROTO_GOVEE
    if (t.bleProto == 1) { // Govee H617A / H167
      uint8_t pwr[20] = { 0x33, 0x01, (uint8_t)(t.on ? 0x01 : 0x00) };
      uint8_t x = 0; for (int i = 0; i < 19; i++) x ^= pwr[i]; pwr[19] = x;
      chr->writeValue(pwr, 20, false);
      if (t.on) {
        delay(20);
        uint8_t bri[20] = { 0x33, 0x04, t.brightness };
        x = 0; for (int i = 0; i < 19; i++) x ^= bri[i]; bri[19] = x;
        chr->writeValue(bri, 20, false);
        delay(20);
        uint8_t col[20] = { 0x33, 0x05, 0x15, 0x01, t.r, t.g, t.b, 0,0,0,0,0, 0xFF, 0x7F };
        x = 0; for (int i = 0; i < 19; i++) x ^= col[i]; col[19] = x;
        chr->writeValue(col, 20, false);
      }
      client->disconnect();
      delete client;
      setLedHealth(LED_TX_OK);
      return true;
    }
#endif
#if DIRECT_BLE_PROTO_DUOCO
    if (t.bleProto == 2) { // ELK-BLEDOM / duoCo
      uint8_t pwr[9] = { 0x7E, 0x04, 0x04, (uint8_t)(t.on ? 1 : 0), 0x00, (uint8_t)(t.on ? 1 : 0), 0xFF, 0x00, 0xEF };
      chr->writeValue(pwr, 9, false);
      if (t.on) {
        delay(20);
        uint8_t col[9] = { 0x7E, 0x00, 0x05, 0x03, outR, outG, outB, 0x00, 0xEF };
        chr->writeValue(col, 9, false);
      }
      client->disconnect();
      delete client;
      setLedHealth(LED_TX_OK);
      return true;
    }
#endif
#if DIRECT_BLE_PROTO_SWITCHBOT || DIRECT_BLE_PROTO_GENERIC
    {
      uint8_t val[1] = { (uint8_t)(t.on ? 1 : 0) };
      chr->writeValue(val, 1, false);
    }
#endif
    client->disconnect();
    delete client;
    setLedHealth(LED_TX_OK);
    return true;
  }
#endif

#if DIRECT_HTTP_ENABLED
  if (t.transport == DTRANS_HTTP && strlen(t.httpUrl) > 0) {
    if (WiFi.status() != WL_CONNECTED) {
      setLedHealth(LED_ERROR, "WLAN getrennt für Direkt-HTTP");
      return false;
    }
    HTTPClient http;
    http.begin(t.httpUrl);
    http.addHeader("Content-Type", "application/json");
    char jsonBody[160];
    snprintf(jsonBody, sizeof(jsonBody), "{\\"on\\":%s,\\"bri\\":%u,\\"seg\\":[{\\"col\\":[[%u,%u,%u]]}]}",
             t.on ? "true" : "false", (uint8_t)(t.brightness * 255 / 100), t.r, t.g, t.b);
    int code = http.POST(jsonBody);
    http.end();
    if (code < 200 || code >= 300) {
      setLedHealth(LED_ERROR, "HTTP Direkt-LED Fehler");
      return false;
    }
    setLedHealth(LED_TX_OK);
    return true;
  }
#endif

  setLedHealth(LED_ERROR, "Direkt-LED Transport auf diesem Board nicht unterstützt");
  return false;
}

bool writeRawBleHex(size_t targetIdx, const char* hexStr) {
#if DIRECT_BLE_ENABLED
  if (targetIdx >= DIRECT_TARGET_COUNT || !hexStr) return false;
  DirectLedTargetCfg& t = directTargets[targetIdx];
  if (t.transport != DTRANS_BLE || strlen(t.bleMac) < 11) {
    setLedHealth(LED_ERROR, "Ungültiges BLE-GATT-Ziel für Rohbefehl");
    return false;
  }
  uint8_t buf[32];
  size_t len = 0;
  size_t slen = strlen(hexStr);
  for (size_t i = 0; i + 1 < slen && len < sizeof(buf); i += 2) {
    char hi = hexStr[i];
    char lo = hexStr[i + 1];
    auto hexVal = [](char c) -> int {
      if (c >= '0' && c <= '9') return c - '0';
      if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
      if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
      return -1;
    };
    int h = hexVal(hi), l = hexVal(lo);
    if (h < 0 || l < 0) break;
    buf[len++] = (uint8_t)((h << 4) | l);
  }
  if (len == 0) return false;
  setLedHealth(LED_CONNECTING);
  BLEClient* client = BLEDevice::createClient();
  BLEAddress addr(t.bleMac);
  if (!client->connect(addr)) {
    delete client;
    setLedHealth(LED_ERROR, "BLE Direktverbindung fehlgeschlagen");
    return false;
  }
  BLERemoteService* svc = client->getService(t.bleSvc);
  BLERemoteCharacteristic* chr = svc ? svc->getCharacteristic(t.bleChr) : nullptr;
  if (!chr) {
    client->disconnect();
    delete client;
    setLedHealth(LED_ERROR, "BLE GATT Characteristic nicht gefunden");
    return false;
  }
  chr->writeValue(buf, len, false);
  client->disconnect();
  delete client;
  setLedHealth(LED_TX_OK);
  return true;
#else
  (void)targetIdx;
  (void)hexStr;
  setLedHealth(LED_ERROR, "BLE wird auf diesem ESP32-Modell nicht unterstützt");
  return false;
#endif
}

${
  useUsbKeyboard
    ? `void triggerHidHotkey(const char* combo) {
  String s = String(combo);
  int start = 0;
  while (start < (int)s.length()) {
    int plus = s.indexOf('+', start);
    String tok = (plus >= 0 ? s.substring(start, plus) : s.substring(start));
    tok.trim();
    tok.toUpperCase();
    if (tok == "CTRL" || tok == "CONTROL" || tok == "STRG") Keyboard.press(KEY_LEFT_CTRL);
    else if (tok == "SHIFT") Keyboard.press(KEY_LEFT_SHIFT);
    else if (tok == "ALT") Keyboard.press(KEY_LEFT_ALT);
    else if (tok == "GUI" || tok == "WIN" || tok == "CMD") Keyboard.press(KEY_LEFT_GUI);
    else if (tok == "ENTER" || tok == "RETURN") Keyboard.press(KEY_RETURN);
    else if (tok == "TAB") Keyboard.press(KEY_TAB);
    else if (tok == "ESC" || tok == "ESCAPE") Keyboard.press(KEY_ESC);
    else if (tok == "SPACE") Keyboard.press(' ');
    else if (tok == "UP") Keyboard.press(KEY_UP_ARROW);
    else if (tok == "DOWN") Keyboard.press(KEY_DOWN_ARROW);
    else if (tok == "LEFT") Keyboard.press(KEY_LEFT_ARROW);
    else if (tok == "RIGHT") Keyboard.press(KEY_RIGHT_ARROW);
    else if (tok == "BACKSPACE") Keyboard.press(KEY_BACKSPACE);
    else if (tok == "DELETE" || tok == "DEL") Keyboard.press(KEY_DELETE);
    else if (tok == "HOME" || tok == "POS1") Keyboard.press(KEY_HOME);
    else if (tok == "END" || tok == "ENDE") Keyboard.press(KEY_END);
    else if (tok == "PAGEUP" || tok == "PGUP") Keyboard.press(KEY_PAGE_UP);
    else if (tok == "PAGEDOWN" || tok == "PGDN") Keyboard.press(KEY_PAGE_DOWN);
    else if (tok == "INSERT" || tok == "INS") Keyboard.press(KEY_INSERT);
    else if (tok.startsWith("F") && tok.length() >= 2 && isDigit(tok.charAt(1))) {
      int fnum = tok.substring(1).toInt();
      if (fnum >= 1 && fnum <= 12) Keyboard.press(KEY_F1 + (fnum - 1));
      else if (fnum >= 13 && fnum <= 24) Keyboard.press(KEY_F13 + (fnum - 13));
    } else if (tok.length() == 1) {
      Keyboard.press((uint8_t)tolower(tok.charAt(0)));
    }
    if (plus < 0) break;
    start = plus + 1;
  }
  delay(12);
  Keyboard.releaseAll();
}`
    : ""
}
${
  useUsbConsumer
    ? `void triggerHidMedia(const char* mediaCmd) {
  if (strcmp(mediaCmd, "play_pause") == 0) ConsumerControl.press(CONSUMER_CONTROL_PLAY_PAUSE);
  else if (strcmp(mediaCmd, "next") == 0) ConsumerControl.press(CONSUMER_CONTROL_SCAN_NEXT);
  else if (strcmp(mediaCmd, "prev") == 0) ConsumerControl.press(CONSUMER_CONTROL_SCAN_PREVIOUS);
  else if (strcmp(mediaCmd, "vol_up") == 0) ConsumerControl.press(CONSUMER_CONTROL_VOLUME_INCREMENT);
  else if (strcmp(mediaCmd, "vol_down") == 0) ConsumerControl.press(CONSUMER_CONTROL_VOLUME_DECREMENT);
  else if (strcmp(mediaCmd, "mute") == 0) ConsumerControl.press(CONSUMER_CONTROL_MUTE);
  delay(12);
  ConsumerControl.release();
}`
    : ""
}

void cancelScheduledTasksForControl(const char* controlId) {
  if (!controlId) return;
  for (size_t i = 0; i < MAX_SCHED_TASKS; i++) {
    if (schedTasks[i].active && schedTasks[i].controlId && strcmp(schedTasks[i].controlId, controlId) == 0) {
      schedTasks[i].active = false;
    }
  }
}

void scheduleStepExecution(uint16_t stepIdx, int16_t steps, uint32_t delayMs, const char* controlId) {
  for (size_t i = 0; i < MAX_SCHED_TASKS; i++) {
    if (!schedTasks[i].active) {
      schedTasks[i].active = true;
      schedTasks[i].runAtMs = millis() + delayMs;
      schedTasks[i].stepIdx = stepIdx;
      schedTasks[i].steps = steps;
      schedTasks[i].controlId = controlId;
      return;
    }
  }
}

bool evalRuleCondition(size_t ruleIdx) {
  if (ruleIdx >= UNIFIED_RULE_COUNT) return false;
  UnifiedRule& r = unifiedRules[ruleIdx];
  if (r.cond == COND_ALWAYS) return true;
  if (r.cond == COND_TARGET_ON || r.cond == COND_TARGET_OFF) {
    int8_t tIdx = r.condTargetIdx == -3 ? activeDirectTargetIdx : r.condTargetIdx;
    bool isOn = false;
    if (tIdx == -2) {
      for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) {
        if (directTargets[k].on) { isOn = true; break; }
      }
    } else if (tIdx >= 0 && (size_t)tIdx < DIRECT_TARGET_COUNT) {
      isOn = directTargets[tIdx].on;
    }
    return r.cond == COND_TARGET_ON ? isOn : !isOn;
  }
  if (r.cond == COND_ENC_MODE) {
    return directEncoderMode == r.condParam;
  }
  if (r.cond == COND_FLAG_ON) {
    return r.condParam < 8 && userFlags[r.condParam];
  }
  if (r.cond == COND_FLAG_OFF) {
    return r.condParam < 8 && !userFlags[r.condParam];
  }
  if (r.cond == COND_SH_CONN) {
#if SMARTHOME_PLUGIN_ENABLED
    return wsReady;
#else
    return false;
#endif
  }
  return true;
}

void applyDirectStepToIndex(size_t targetIdx, uint8_t actionCode, int16_t steps, int16_t stepVal, uint8_t r, uint8_t g, uint8_t b, int8_t brightness) {
  if (targetIdx >= DIRECT_TARGET_COUNT) return;
  DirectLedTargetCfg& t = directTargets[targetIdx];
  if (actionCode == DACT_TOGGLE) t.on = !t.on;
  else if (actionCode == DACT_ON) {
    t.on = true;
    if (brightness >= 0) t.brightness = (uint8_t)brightness;
  } else if (actionCode == DACT_OFF) t.on = false;
  else if (actionCode == DACT_STEP_BRIGHT || (actionCode == DACT_MODE_STEP && directEncoderMode == 0)) {
    int nb = (int)t.brightness + (int)stepVal * steps;
    t.brightness = (uint8_t)max(0, min(100, nb));
    if (t.brightness > 0) t.on = true;
  } else if (actionCode == DACT_STEP_HUE || (actionCode == DACT_MODE_STEP && directEncoderMode == 1)) {
    int hStep = (actionCode == DACT_MODE_STEP) ? (stepVal >= 0 ? 24 : -24) : (int)stepVal;
    int nh = ((int)t.hue + hStep * steps) % 360;
    if (nh < 0) nh += 360;
    t.hue = (uint16_t)nh;
    hueToRgb(t.hue, t.r, t.g, t.b);
    t.on = true;
  } else if (actionCode == DACT_STEP_WHITE || (actionCode == DACT_MODE_STEP && directEncoderMode == 2)) {
    int nw = (int)t.white + (int)stepVal * steps;
    t.white = (uint8_t)max(0, min(100, nw));
    if (t.white > 0) t.on = true;
  } else if (actionCode == DACT_SET_COLOR) {
    t.r = r; t.g = g; t.b = b; t.on = true;
    if (brightness >= 0) t.brightness = (uint8_t)brightness;
  }
  applyDirectTarget(targetIdx);
}

void executeUnifiedStep(size_t stepIdx, int16_t steps, const char* controlId) {
  if (stepIdx >= UNIFIED_STEP_COUNT) return;
  UnifiedStep& st = unifiedSteps[stepIdx];
  if (st.action == DACT_STOP_REPEAT) {
    cancelScheduledTasksForControl(controlId);
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_PROFILE) {
    switchProfile(st.step);
    return;
  }
  if (st.action == DACT_CYCLE_MODE) {
    directEncoderMode = (directEncoderMode + 1) % 3;
    Serial.printf("{\\"t\\":\\"encoder_mode\\",\\"mode\\":\\"%s\\"}\\n",
                  directEncoderMode == 0 ? "brightness" : directEncoderMode == 1 ? "hue" : "white");
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_CYCLE_TARGET) {
    if (DIRECT_TARGET_COUNT == 0) return;
    bool includeAll = (st.flagVal != 0) && (DIRECT_TARGET_COUNT > 1);
    int dir = st.step < 0 ? -1 : 1;
    if (dir > 0) {
      if (activeDirectTargetIdx == -2) activeDirectTargetIdx = 0;
      else if (activeDirectTargetIdx + 1 < (int)DIRECT_TARGET_COUNT) activeDirectTargetIdx++;
      else activeDirectTargetIdx = includeAll ? -2 : 0;
    } else {
      if (activeDirectTargetIdx == -2) activeDirectTargetIdx = (int8_t)(DIRECT_TARGET_COUNT - 1);
      else if (activeDirectTargetIdx > 0) activeDirectTargetIdx--;
      else activeDirectTargetIdx = includeAll ? -2 : (int8_t)(DIRECT_TARGET_COUNT - 1);
    }
    const char* tName = activeDirectTargetIdx == -2 ? "Alle LEDs" : directTargets[activeDirectTargetIdx].name;
    Serial.printf("{\\"t\\":\\"target_selected\\",\\"target_index\\":%d,\\"all\\":%s,\\"name\\":\\"%s\\"}\\n",
                  activeDirectTargetIdx, activeDirectTargetIdx == -2 ? "true" : "false", tName);
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_SELECT_TARGET) {
    if (st.targetIdx == -2 || (st.targetIdx >= 0 && (size_t)st.targetIdx < DIRECT_TARGET_COUNT)) {
      activeDirectTargetIdx = st.targetIdx;
      const char* tName = activeDirectTargetIdx == -2 ? "Alle LEDs" : directTargets[activeDirectTargetIdx].name;
      Serial.printf("{\\"t\\":\\"target_selected\\",\\"target_index\\":%d,\\"all\\":%s,\\"name\\":\\"%s\\"}\\n",
                    activeDirectTargetIdx, activeDirectTargetIdx == -2 ? "true" : "false", tName);
      setLedHealth(LED_TX_OK);
    }
    return;
  }
  if (st.action == DACT_TOGGLE_FLAG) {
    uint8_t fIdx = (uint8_t)(st.step >= 0 && st.step < 8 ? st.step : 0);
    if (st.flagVal == 1) userFlags[fIdx] = true;
    else if (st.flagVal == 0) userFlags[fIdx] = false;
    else userFlags[fIdx] = !userFlags[fIdx];
    Serial.printf("{\\"t\\":\\"flag_changed\\",\\"flag\\":%u,\\"value\\":%s}\\n",
                  fIdx, userFlags[fIdx] ? "true" : "false");
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_LED_FEEDBACK) {
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_ESP_RESTART) {
    Serial.println("{\\"t\\":\\"system_restart\\"}");
    delay(80);
    ESP.restart();
    return;
  }
  if (st.action == DACT_HID_HOTKEY) {
    Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"hotkey\\",\\"payload\\":\\"%s\\"}\\n",
                  controlId ? controlId : "", st.payload);
${useUsbKeyboard ? `    triggerHidHotkey(st.payload);` : ""}
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_HID_TEXT) {
    Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"text\\",\\"payload\\":\\"%s\\"}\\n",
                  controlId ? controlId : "", st.payload);
${useUsbKeyboard ? `    Keyboard.print(st.payload);` : ""}
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_HID_MEDIA) {
    Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"media\\",\\"payload\\":\\"%s\\"}\\n",
                  controlId ? controlId : "", st.payload);
${useUsbConsumer ? `    triggerHidMedia(st.payload);` : ""}
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_BLE_HEX) {
    int8_t resolved = (st.targetIdx == -3) ? activeDirectTargetIdx : st.targetIdx;
    if (resolved == -2) {
      for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) writeRawBleHex(k, st.payload);
    } else if (resolved >= 0 && (size_t)resolved < DIRECT_TARGET_COUNT) {
      writeRawBleHex((size_t)resolved, st.payload);
    }
    return;
  }
  if (st.action == DACT_SMARTHOME) {
    // Wird über /ws/device SmartHome-Server ausgeführt
    return;
  }
  int8_t resolved = (st.targetIdx == -3) ? activeDirectTargetIdx : st.targetIdx;
  if (resolved == -2) {
    if (DIRECT_TARGET_COUNT == 0) return;
    uint8_t effAct = (uint8_t)st.action;
    if (st.action == DACT_TOGGLE) {
      bool anyOn = false;
      for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) {
        if (directTargets[k].on) { anyOn = true; break; }
      }
      effAct = anyOn ? DACT_OFF : DACT_ON;
    }
    for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) {
      applyDirectStepToIndex(k, effAct, steps, st.step, st.r, st.g, st.b, st.brightness);
    }
    return;
  }
  if (resolved >= 0 && (size_t)resolved < DIRECT_TARGET_COUNT) {
    applyDirectStepToIndex((size_t)resolved, (uint8_t)st.action, steps, st.step, st.r, st.g, st.b, st.brightness);
  }
}

void processScheduledTasks(uint32_t now) {
  for (size_t i = 0; i < MAX_SCHED_TASKS; i++) {
    if (schedTasks[i].active && (int32_t)(now - schedTasks[i].runAtMs) >= 0) {
      schedTasks[i].active = false;
      executeUnifiedStep(schedTasks[i].stepIdx, schedTasks[i].steps, schedTasks[i].controlId);
    }
  }
}

void executeLocalMacro(const char* controlId, const char* trigger) {
  for (size_t i = 0; i < LOCAL_MACRO_COUNT; i++) {
    if (localMacroRules[i].profileIdx != activeProfile || strcmp(localMacroRules[i].controlId, controlId) != 0) continue;
    bool trigMatch = (strlen(localMacroRules[i].trigger) == 0 && (strcmp(trigger, "click") == 0 || strcmp(trigger, "enc_press") == 0)) ||
                     strcmp(localMacroRules[i].trigger, trigger) == 0;
    if (!trigMatch) continue;
    Serial.printf("{\\"t\\":\\"macro\\",\\"profile\\":%u,\\"control_id\\":\\"%s\\",\\"trigger\\":\\"%s\\",\\"kind\\":\\"%s\\",\\"payload\\":\\"%s\\"}\\n",
                  activeProfile, controlId, trigger, localMacroRules[i].kind, localMacroRules[i].payload);
${useUsbKeyboard ? `    if (strcmp(localMacroRules[i].kind, "text") == 0) Keyboard.print(localMacroRules[i].payload);
    else if (strcmp(localMacroRules[i].kind, "hotkey") == 0) triggerHidHotkey(localMacroRules[i].payload);` : ""}
${useUsbConsumer ? `    else if (strcmp(localMacroRules[i].kind, "media") == 0) triggerHidMedia(localMacroRules[i].payload);` : ""}
    setLedHealth(LED_TX_OK);
  }
}

void emitMacropadTrigger(const char* controlId, const char* trigger, int steps = 1) {
  Serial.printf("{\\"t\\":\\"macropad_event\\",\\"controller_id\\":\\"%s\\",\\"profile\\":%u,\\"control_id\\":\\"%s\\",\\"trigger\\":\\"%s\\",\\"steps\\":%d}\\n",
                CONTROLLER_ID, activeProfile, controlId, trigger, steps);

  if (strcmp(trigger, "release") == 0 || strcmp(trigger, "enc_release") == 0) {
    cancelScheduledTasksForControl(controlId);
  }

  // 1) Erweiterte Unified-Regeln (Einzel-/Doppel-/Dreifachklick, Hold, Sequenzen, Bedingungen, Flags, HID, BLE)
  bool anyUnifiedMatched = false;
  bool needsSmartHome = false;
  for (size_t i = 0; i < UNIFIED_RULE_COUNT; i++) {
    UnifiedRule& r = unifiedRules[i];
    if (strcmp(r.controlId, controlId) != 0 || strcmp(r.trigger, trigger) != 0) continue;
    if (r.profileFilter >= 0 && r.profileFilter != (int8_t)activeProfile) continue;
    if (!evalRuleCondition(i)) continue;
    anyUnifiedMatched = true;
    if (r.ruleKind == URULE_MULTI_TOGGLE && r.stepCount > 0) {
      size_t pick = (size_t)(r.stepStart + (r.multiCursor % r.stepCount));
      r.multiCursor = (uint8_t)((r.multiCursor + 1) % r.stepCount);
      if (r.delayMs > 0) scheduleStepExecution((uint16_t)pick, (int16_t)steps, r.delayMs, controlId);
      else executeUnifiedStep(pick, (int16_t)steps, controlId);
    } else if (r.ruleKind == URULE_SEQUENCE) {
      uint32_t accDelay = r.delayMs;
      for (uint16_t k = 0; k < r.stepCount; k++) {
        size_t sIdx = (size_t)(r.stepStart + k);
        if (sIdx >= UNIFIED_STEP_COUNT) break;
        if (unifiedSteps[sIdx].action == DACT_SMARTHOME) needsSmartHome = true;
        accDelay += unifiedSteps[sIdx].delayMs;
        if (accDelay > 0) scheduleStepExecution((uint16_t)sIdx, (int16_t)steps, accDelay, controlId);
        else executeUnifiedStep(sIdx, (int16_t)steps, controlId);
      }
    } else if (r.stepStart < UNIFIED_STEP_COUNT) {
      if (unifiedSteps[r.stepStart].action == DACT_SMARTHOME) needsSmartHome = true;
      if (r.delayMs > 0) scheduleStepExecution(r.stepStart, (int16_t)steps, r.delayMs, controlId);
      else executeUnifiedStep(r.stepStart, (int16_t)steps, controlId);
    }
  }

  // 2) Legacy Profile/Direct-Regeln nur falls keine Unified-Regel gegriffen hat
  if (!anyUnifiedMatched) {
    for (size_t i = 0; i < PROFILE_SWITCH_COUNT; i++) {
      if (strcmp(profileSwitchRules[i].controlId, controlId) == 0 && strcmp(profileSwitchRules[i].trigger, trigger) == 0) {
        switchProfile(profileSwitchRules[i].targetProfile);
        return;
      }
    }
    if (profiles[activeProfile].mode == PMODE_MACRO) {
      executeLocalMacro(controlId, trigger);
    } else {
      for (size_t i = 0; i < DIRECT_ACTION_COUNT; i++) {
        DirectActionRule& rule = directActionRules[i];
        if (strcmp(rule.controlId, controlId) != 0 || strcmp(rule.trigger, trigger) != 0) continue;
        if (rule.profileFilter >= 0 && rule.profileFilter != (int8_t)activeProfile) continue;
        if (rule.action == DACT_CYCLE_MODE) {
          directEncoderMode = (directEncoderMode == 0) ? 1 : 0;
          setLedHealth(LED_TX_OK);
          continue;
        }
        if (rule.targetIdx < 0 || (size_t)rule.targetIdx >= DIRECT_TARGET_COUNT) continue;
        DirectLedTargetCfg& t = directTargets[rule.targetIdx];
        if (rule.action == DACT_TOGGLE) t.on = !t.on;
        else if (rule.action == DACT_ON) t.on = true;
        else if (rule.action == DACT_OFF) t.on = false;
        else if (rule.action == DACT_STEP_BRIGHT || (rule.action == DACT_MODE_STEP && directEncoderMode == 0)) {
          int nb = (int)t.brightness + (int)rule.step * steps;
          t.brightness = (uint8_t)max(0, min(100, nb));
          if (t.brightness > 0) t.on = true;
        } else if (rule.action == DACT_STEP_HUE || (rule.action == DACT_MODE_STEP && directEncoderMode == 1)) {
          int hStep = (rule.action == DACT_MODE_STEP) ? ((rule.step >= 0 ? 24 : -24)) : (int)rule.step;
          int nh = ((int)t.hue + hStep * steps) % 360;
          if (nh < 0) nh += 360;
          t.hue = (uint16_t)nh;
          hueToRgb(t.hue, t.r, t.g, t.b);
          t.on = true;
        } else if (rule.action == DACT_SET_COLOR) {
          t.r = rule.r; t.g = rule.g; t.b = rule.b; t.on = true;
        }
        applyDirectTarget((size_t)rule.targetIdx);
      }
    }
  } else if (profiles[activeProfile].mode == PMODE_MACRO) {
    executeLocalMacro(controlId, trigger);
  }

  // 3) Optionales SmartHome-Server-Plugin über /ws/device WebSocket
#if SMARTHOME_PLUGIN_ENABLED
  if (wsReady) {
    JsonDocument doc;
    doc["t"] = "macropad_event";
    doc["controller_id"] = CONTROLLER_ID;
    doc["control_id"] = controlId;
    doc["trigger"] = trigger;
    doc["steps"] = steps;
    doc["profile_index"] = activeProfile;
    String out;
    serializeJson(doc, out);
    ws.sendTXT(out);
  } else if (needsSmartHome || !anyUnifiedMatched) {
    setLedHealth(LED_ERROR, "SmartHome-WebSocket nicht verbunden");
  }
#else
  (void)needsSmartHome;
#endif
}

${
  pluginEnabled
    ? `void onWsEvent(WStype_t type, uint8_t* payload, size_t len) {
  if (type == WStype_CONNECTED) {
    wsReady = true;
    JsonDocument hello;
    hello["t"] = "hello";
    hello["proto"] = 1;
    hello["chip"] = "${chip}";
    hello["fw"] = "macropad-3.0.0";
    hello["mac"] = WiFi.macAddress();
    String out;
    serializeJson(hello, out);
    ws.sendTXT(out);
    setLedHealth(LED_TX_OK);
  } else if (type == WStype_DISCONNECTED) {
    wsReady = false;
    setLedHealth(LED_ERROR, "Verbindung zum SmartHome-Server verloren");
  } else if (type == WStype_TEXT) {
    JsonDocument doc;
    if (deserializeJson(doc, payload, len) == DeserializationError::Ok) {
      const char* t = doc["t"] | "";
      if (strcmp(t, "ping") == 0) {
        JsonDocument pong;
        pong["t"] = "pong";
        pong["ts"] = doc["ts"];
        String out;
        serializeJson(pong, out);
        ws.sendTXT(out);
      } else if (strcmp(t, "macropad_ack") == 0) {
        bool ok = doc["ok"] | false;
        if (doc["active_profile"].is<int>()) {
          activeProfile = (uint8_t)(doc["active_profile"].as<int>() % PROFILE_COUNT);
        }
        setLedHealth(ok ? LED_TX_OK : LED_ERROR, doc["message"] | "Befehlsfehler");
      }
    }
  }
}`
    : ""
}

template <typename T>
void updateButtonState(T& b, bool pressedNow, uint32_t now) {
  if (pressedNow != b.lastRaw) {
    b.lastRaw = pressedNow;
    b.lastChangeMs = now;
  }
  if ((now - b.lastChangeMs) >= b.debounceMs && pressedNow != b.stable) {
    b.stable = pressedNow;
    if (b.stable) {
      b.pressStartMs = now;
      b.lastRepeatMs = now;
      b.longFired = false;
      emitMacropadTrigger(b.id, "press", 1);
      // Zero-lag Einzelklick, wenn weder Mehrfachklick noch Haltefunktion konfiguriert sind
      if (!b.hasMultiClick && !b.hasHoldOrLong) {
        emitMacropadTrigger(b.id, "click", 1);
      }
    } else {
      emitMacropadTrigger(b.id, "release", 1);
      if (!b.longFired) {
        if (b.hasShortPress) emitMacropadTrigger(b.id, "short_press", 1);
        if (!b.hasMultiClick) {
          if (b.hasHoldOrLong) emitMacropadTrigger(b.id, "click", 1);
        } else {
          b.clickCount++;
          b.lastReleaseMs = now;
        }
      }
    }
  }
  if (b.stable && !b.longFired && (now - b.pressStartMs) >= b.holdMs) {
    b.longFired = true;
    b.clickCount = 0;
    b.lastRepeatMs = now;
    emitMacropadTrigger(b.id, "long_press", 1);
    emitMacropadTrigger(b.id, "hold_repeat", 1);
  } else if (b.stable && b.longFired && (now - b.lastRepeatMs) >= b.repeatMs) {
    b.lastRepeatMs = now;
    emitMacropadTrigger(b.id, "hold_repeat", 1);
  }
  if (b.hasMultiClick && !b.stable && b.clickCount > 0 && (now - b.lastReleaseMs) >= DOUBLE_CLICK_MS) {
    const char* trig = b.clickCount >= 3 ? "triple_click" : b.clickCount == 2 ? "double_click" : "click";
    emitMacropadTrigger(b.id, trig, b.clickCount);
    b.clickCount = 0;
  }
}

void setup() {
  Serial.begin(115200);
#if defined(STATUS_LED_MODE_TRIPLE_WS2812)
  if (STATUS_WS2812_PIN >= 0) {
    statusStrip.begin();
    statusStrip.setBrightness(90);
    statusStrip.show();
  }
#else
  for (uint8_t i = 0; i < 3; i++) {
    if (STATUS_GPIO_PINS[i] >= 0) {
      pinMode(STATUS_GPIO_PINS[i], OUTPUT);
      digitalWrite(STATUS_GPIO_PINS[i], LOW);
    }
  }
#endif
  for (size_t i = 0; i < DIRECT_TARGET_COUNT; i++) {
    if (directTargets[i].transport == DTRANS_PWM) {
      if (directTargets[i].pinR >= 0) pinMode(directTargets[i].pinR, OUTPUT);
      if (directTargets[i].pinG >= 0) pinMode(directTargets[i].pinG, OUTPUT);
      if (directTargets[i].pinB >= 0) pinMode(directTargets[i].pinB, OUTPUT);
      if (directTargets[i].pinW >= 0) pinMode(directTargets[i].pinW, OUTPUT);
    }
  }
${useUsbKeyboard || useUsbConsumer ? "  USB.begin();" : ""}
${useUsbKeyboard ? "  Keyboard.begin();" : ""}
${useUsbConsumer ? "  ConsumerControl.begin();" : ""}
${useDirectBle ? "  BLEDevice::init(CONTROLLER_NAME);" : ""}

  if (ACTIVE_WIRING == WIRING_DIRECT) {
    for (size_t i = 0; i < DIRECT_BTN_COUNT; i++) {
      if (directBtns[i].pin >= 0) {
        pinMode(directBtns[i].pin, INPUT_PULLUP);
        directBtns[i].stable = false;
        directBtns[i].lastRaw = false;
      }
    }
  } else if (MATRIX_COLS_OUT_ROWS_IN) {
    for (size_t c = 0; c < MATRIX_COLS; c++) {
      pinMode(MATRIX_COL_PINS[c], OUTPUT);
      digitalWrite(MATRIX_COL_PINS[c], HIGH);
    }
    for (size_t r = 0; r < MATRIX_ROWS; r++) {
      pinMode(MATRIX_ROW_PINS[r], INPUT_PULLUP);
    }
  } else {
    for (size_t r = 0; r < MATRIX_ROWS; r++) {
      pinMode(MATRIX_ROW_PINS[r], OUTPUT);
      digitalWrite(MATRIX_ROW_PINS[r], HIGH);
    }
    for (size_t c = 0; c < MATRIX_COLS; c++) {
      pinMode(MATRIX_COL_PINS[c], INPUT_PULLUP);
    }
  }

  for (size_t i = 0; i < ENCODER_COUNT; i++) {
    if (encoders[i].pinA >= 0) pinMode(encoders[i].pinA, INPUT_PULLUP);
    if (encoders[i].pinB >= 0) pinMode(encoders[i].pinB, INPUT_PULLUP);
    if (encoders[i].pinSw >= 0) pinMode(encoders[i].pinSw, INPUT_PULLUP);
    uint8_t a = encoders[i].pinA >= 0 ? digitalRead(encoders[i].pinA) : 1;
    uint8_t b = encoders[i].pinB >= 0 ? digitalRead(encoders[i].pinB) : 1;
    encoders[i].prevAb = (a << 1) | b;
  }

${
  useWifi
    ? `  setLedHealth(LED_CONNECTING);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t waitStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - waitStart < 15000) {
    refreshStatusLeds(millis());
    delay(150);
  }
  if (WiFi.status() != WL_CONNECTED) {
    setLedHealth(LED_ERROR, "WLAN-Verbindung fehlgeschlagen");
  } else {
    setLedHealth(LED_OK);
  }`
    : "  setLedHealth(LED_OK);"
}
#if SMARTHOME_PLUGIN_ENABLED
  String authHeader = String("Authorization: Bearer ") + DEVICE_TOKEN;
  ws.setExtraHeaders(authHeader.c_str());
  ws.begin(SH_HOST, SH_PORT, "/ws/device");
  ws.onEvent(onWsEvent);
  ws.setReconnectInterval(3000);
#endif
}

void loop() {
#if SMARTHOME_PLUGIN_ENABLED
  ws.loop();
#endif
  uint32_t now = millis();
  processScheduledTasks(now);
  refreshStatusLeds(now);

  if (ACTIVE_WIRING == WIRING_DIRECT) {
    for (size_t i = 0; i < DIRECT_BTN_COUNT; i++) {
      if (directBtns[i].pin < 0) continue;
      bool pressed = digitalRead(directBtns[i].pin) == LOW;
      updateButtonState(directBtns[i], pressed, now);
    }
  } else if (MATRIX_COLS_OUT_ROWS_IN) {
    for (size_t c = 0; c < MATRIX_COLS; c++) {
      digitalWrite(MATRIX_COL_PINS[c], LOW);
      delayMicroseconds(30);
      for (size_t i = 0; i < MATRIX_BTN_COUNT; i++) {
        if (matrixBtns[i].col == c && matrixBtns[i].row < MATRIX_ROWS) {
          bool pressed = digitalRead(MATRIX_ROW_PINS[matrixBtns[i].row]) == LOW;
          updateButtonState(matrixBtns[i], pressed, now);
        }
      }
      digitalWrite(MATRIX_COL_PINS[c], HIGH);
    }
  } else {
    for (size_t r = 0; r < MATRIX_ROWS; r++) {
      digitalWrite(MATRIX_ROW_PINS[r], LOW);
      delayMicroseconds(30);
      for (size_t i = 0; i < MATRIX_BTN_COUNT; i++) {
        if (matrixBtns[i].row == r && matrixBtns[i].col < MATRIX_COLS) {
          bool pressed = digitalRead(MATRIX_COL_PINS[matrixBtns[i].col]) == LOW;
          updateButtonState(matrixBtns[i], pressed, now);
        }
      }
      digitalWrite(MATRIX_ROW_PINS[r], HIGH);
    }
  }

  static const int8_t QDEC_TABLE[16] = { 0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0 };
  for (size_t i = 0; i < ENCODER_COUNT; i++) {
    EncoderCfg& enc = encoders[i];
    if (enc.pinA >= 0 && enc.pinB >= 0) {
      uint8_t curAb = ((digitalRead(enc.pinA) ? 1 : 0) << 1) | (digitalRead(enc.pinB) ? 1 : 0);
      if (curAb != enc.prevAb) {
        enc.accum += QDEC_TABLE[(enc.prevAb << 2) | curAb];
        enc.prevAb = curAb;
        if (enc.accum >= 4) {
          enc.accum = 0;
          int mult = (enc.accelEnabled && enc.lastDetentMs > 0 && (now - enc.lastDetentMs) <= enc.accelFastMs) ? enc.accelMult : 1;
          enc.lastDetentMs = now;
          emitMacropadTrigger(enc.id, "cw", mult);
        } else if (enc.accum <= -4) {
          enc.accum = 0;
          int mult = (enc.accelEnabled && enc.lastDetentMs > 0 && (now - enc.lastDetentMs) <= enc.accelFastMs) ? enc.accelMult : 1;
          enc.lastDetentMs = now;
          emitMacropadTrigger(enc.id, "ccw", mult);
        }
      }
    }
    if (enc.pinSw >= 0) {
      bool swPressed = digitalRead(enc.pinSw) == LOW;
      if (swPressed != enc.swLastRaw) {
        enc.swLastRaw = swPressed;
        enc.swChangeMs = now;
      }
      if ((now - enc.swChangeMs) >= 25 && swPressed != enc.swStable) {
        enc.swStable = swPressed;
        if (enc.swStable) {
          enc.swPressMs = now;
          enc.swRepeatMs = now;
          enc.swLongFired = false;
          if (!enc.hasMultiClick && !enc.hasHoldOrLong) {
            emitMacropadTrigger(enc.id, "enc_press", 1);
          }
        } else {
          emitMacropadTrigger(enc.id, "enc_release", 1);
          if (!enc.swLongFired) {
            if (!enc.hasMultiClick) {
              if (enc.hasHoldOrLong) emitMacropadTrigger(enc.id, "enc_press", 1);
            } else {
              enc.swClicks++;
              enc.swReleaseMs = now;
            }
          }
        }
      }
      if (enc.swStable && !enc.swLongFired && (now - enc.swPressMs) >= enc.holdMs) {
        enc.swLongFired = true;
        enc.swClicks = 0;
        enc.swRepeatMs = now;
        emitMacropadTrigger(enc.id, "enc_long", 1);
        emitMacropadTrigger(enc.id, "enc_hold_repeat", 1);
      } else if (enc.swStable && enc.swLongFired && (now - enc.swRepeatMs) >= enc.repeatMs) {
        enc.swRepeatMs = now;
        emitMacropadTrigger(enc.id, "enc_hold_repeat", 1);
      }
      if (enc.hasMultiClick && !enc.swStable && enc.swClicks > 0 && (now - enc.swReleaseMs) >= DOUBLE_CLICK_MS) {
        const char* trig = enc.swClicks >= 3 ? "enc_triple" : enc.swClicks == 2 ? "enc_double" : "enc_press";
        emitMacropadTrigger(enc.id, trig, enc.swClicks);
        enc.swClicks = 0;
      }
    }
  }
}
`;

  const libs: string[] = [];
  if (pluginEnabled) {
    libs.push("  bblanchon/ArduinoJson@^7.0.0", "  links2004/WebSockets@^2.6.1");
  }
  if (useNeoPixel) {
    libs.push("  adafruit/Adafruit NeoPixel@^1.12.3");
  }

  const envName = chip === "esp32s3" ? "esp32-s3-devkitc-1" : chip === "esp32c3" ? "esp32-c3-devkitm-1" : "esp32dev";
  const platformioIni = `[env:${envName}]
platform = espressif32
board = ${envName}
framework = arduino
monitor_speed = 115200
${libs.length ? `lib_deps =\n${libs.join("\n")}\n` : ""}`;

  const configLine = `SMARTHOME_CFG:${JSON.stringify({
    ssid: opts.wifiSsid || "",
    pass: opts.wifiPass || "",
    host: serverHost,
    port: serverPort,
    token: deviceToken,
    macropad_id: controller.id,
    active_profile: controller.active_profile,
  })}`;

  return {
    sketchIno,
    platformioIni,
    configLine,
    supportsUsbHid,
    isNetworked,
    supportsBle,
    pluginEnabled,
    useDirectBle,
    useDirectHttp,
    useWs2812Status,
    pwmTargetsCount: pwmTargets.length,
    includedModules,
    bleProtocols: Array.from(usedBleProtos),
  };
}

