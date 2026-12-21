import type { DirectBleLedProtocol as ModularDirectBleLedProtocol } from "./firmware-modules/types.js";

export type MacropadWiringMode = "direct" | "matrix";
export type MatrixScanDirection = "rows_out_cols_in" | "cols_out_rows_in";
export type MacropadControlKind = "button" | "encoder";
export type FlowRestartMode = "ignore" | "cancel_restart" | "parallel";
export type VariableScopeMode = "shared" | "local";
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
export type DirectBleLedProtocol = ModularDirectBleLedProtocol;
export type MacropadLayoutMode = "grid" | "free";
export type MacropadExecutionMode = "mcu_local" | "raw_events";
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

export type MacropadProfileExecutionMode = "mcu_local" | "server_direct" | "raw_events";

export interface MacropadProfile {
  id: string;
  index: number;
  name: string;
  mode: MacropadProfileMode;
  color: string;
  led_slot: number;
  description?: string;
  execution_mode?: MacropadProfileExecutionMode;
  hardcoded?: boolean;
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
  connected?: boolean;
  online?: boolean;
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
  | "app_volume"
  | "cross_pad_action"
  | "encoder_function";

export type EncoderFunctionKind =
  | "pc_volume"
  | "app_volume"
  | "pc_media"
  | "pc_scroll"
  | "pc_hotkey"
  | "smarthome_brightness"
  | "smarthome_temp"
  | "smarthome_volume"
  | "smarthome_hue"
  | "smarthome_white"
  | "smarthome_speed"
  | "smarthome_position"
  | "direct_led_brightness"
  | "direct_led_hue"
  | "direct_led_white"
  | "variable";

export type EncoderPressActionKind =
  | "none"
  | "mute"
  | "play_pause"
  | "toggle"
  | "reset"
  | "hotkey"
  | "next_profile";

export type EncoderScrollMode =
  | "arrows_ud"
  | "arrows_lr"
  | "zoom"
  | "page_ud"
  | "tabs"
  | "undo_redo";

export interface EncoderFunctionConfig {
  fn: EncoderFunctionKind;
  bundle_id?: number | null;
  direct_target_id?: string | null;
  variable_name?: string;
  app_name?: string;
  step?: number;
  min?: number;
  max?: number;
  bounds?: "clamp" | "wrap" | "bounce";
  reset_value?: number;
  scroll_mode?: EncoderScrollMode;
  cw_keys?: string[];
  ccw_keys?: string[];
  press_keys?: string[];
  press_action?: EncoderPressActionKind;
}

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
  scene_id?: number | null;
  wait_for_scene?: boolean;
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
  encoder_config?: EncoderFunctionConfig;
  flow_restart_mode?: FlowRestartMode;
  wait_for_scene?: boolean;
  scene_id?: number | null;
  app_name?: string;
  volume_delta?: number;
  volume_percent?: number;
  volume_mute?: boolean;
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
  triple_click_ms?: number;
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
  all_targets_mode?: "connected" | "all";
  execution_mode?: MacropadExecutionMode;
  flow_restart_mode?: FlowRestartMode;
  flow_variable_scope?: VariableScopeMode;
  ui_prefs?: {
    locale?: "de" | "en";
    density?: "comfortable" | "compact";
    theme_style?: "studio" | "gaming";
    sidebar_collapsed?: boolean;
  };
  runtime_flags?: boolean[];
  saved_macros?: MacropadSavedMacro[];
  controls: MacropadControl[];
  updated_at: string;
  last_sync_at?: string | null;
}

export const ENCODER_FUNCTION_KINDS: readonly EncoderFunctionKind[] = [
  "pc_volume",
  "app_volume",
  "pc_media",
  "pc_scroll",
  "pc_hotkey",
  "smarthome_brightness",
  "smarthome_temp",
  "smarthome_volume",
  "smarthome_hue",
  "smarthome_white",
  "smarthome_speed",
  "smarthome_position",
  "direct_led_brightness",
  "direct_led_hue",
  "direct_led_white",
  "variable",
];

export function resolveEncoderConfigDefaults(
  fn: EncoderFunctionKind,
): Omit<EncoderFunctionConfig, "fn" | "bundle_id" | "direct_target_id" | "variable_name"> {
  switch (fn) {
    case "pc_volume":
      return { step: 2, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "mute" };
    case "app_volume":
      return { app_name: "", step: 5, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "mute" };
    case "pc_media":
      return { step: 1, min: 0, max: 100, bounds: "clamp", press_action: "play_pause" };
    case "pc_scroll":
      return { step: 1, scroll_mode: "arrows_ud", press_action: "none" };
    case "pc_hotkey":
      return { step: 1, cw_keys: ["RIGHT"], ccw_keys: ["LEFT"], press_keys: ["ENTER"], press_action: "none" };
    case "smarthome_brightness":
    case "direct_led_brightness":
      return { step: 8, min: 0, max: 100, bounds: "clamp", reset_value: 80, press_action: "toggle" };
    case "smarthome_temp":
      return { step: 0.5, min: 15, max: 30, bounds: "clamp", reset_value: 21, press_action: "toggle" };
    case "smarthome_volume":
      return { step: 5, min: 0, max: 100, bounds: "clamp", reset_value: 40, press_action: "mute" };
    case "smarthome_hue":
    case "direct_led_hue":
      return { step: 18, min: 0, max: 360, bounds: "wrap", reset_value: 0, press_action: "toggle" };
    case "smarthome_white":
    case "direct_led_white":
      return { step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "smarthome_speed":
      return { step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "smarthome_position":
      return { step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "variable":
      return { step: 1, min: 0, max: 100, bounds: "clamp", reset_value: 0, press_action: "reset" };
  }
}

export function normalizeEncoderConfig(raw?: Partial<EncoderFunctionConfig> | null): EncoderFunctionConfig {
  const fn: EncoderFunctionKind =
    raw?.fn && ENCODER_FUNCTION_KINDS.includes(raw.fn) ? raw.fn : "pc_volume";
  const def = resolveEncoderConfigDefaults(fn);
  const rawStep = Number(raw?.step);
  const step = Number.isFinite(rawStep) && rawStep > 0 ? Math.min(180, rawStep) : (def.step ?? 5);
  const min = Number.isFinite(Number(raw?.min)) ? Number(raw?.min) : (def.min ?? 0);
  const max = Number.isFinite(Number(raw?.max)) ? Number(raw?.max) : (def.max ?? 100);
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const bounds: "clamp" | "wrap" | "bounce" =
    raw?.bounds === "wrap" || raw?.bounds === "bounce" || raw?.bounds === "clamp"
      ? raw.bounds
      : (def.bounds ?? "clamp");
  const scrollMode: EncoderScrollMode =
    raw?.scroll_mode === "arrows_lr" ||
    raw?.scroll_mode === "zoom" ||
    raw?.scroll_mode === "page_ud" ||
    raw?.scroll_mode === "tabs" ||
    raw?.scroll_mode === "undo_redo" ||
    raw?.scroll_mode === "arrows_ud"
      ? raw.scroll_mode
      : (def.scroll_mode ?? "arrows_ud");
  const pressAction: EncoderPressActionKind =
    raw?.press_action === "none" ||
    raw?.press_action === "mute" ||
    raw?.press_action === "play_pause" ||
    raw?.press_action === "toggle" ||
    raw?.press_action === "reset" ||
    raw?.press_action === "hotkey" ||
    raw?.press_action === "next_profile"
      ? raw.press_action
      : (def.press_action ?? "none");
  const resetVal = Number.isFinite(Number(raw?.reset_value))
    ? Math.max(lo, Math.min(hi, Number(raw?.reset_value)))
    : def.reset_value;

  return {
    fn,
    bundle_id: raw?.bundle_id !== null && raw?.bundle_id !== undefined && Number.isFinite(Number(raw.bundle_id))
      ? Number(raw.bundle_id)
      : null,
    direct_target_id: raw?.direct_target_id ? String(raw.direct_target_id) : null,
    variable_name: raw?.variable_name ? String(raw.variable_name).trim().slice(0, 48) : undefined,
    app_name: raw?.app_name ? String(raw.app_name).trim().slice(0, 80) : undefined,
    step,
    min: lo,
    max: hi,
    bounds,
    reset_value: resetVal,
    scroll_mode: scrollMode,
    cw_keys: Array.isArray(raw?.cw_keys) ? raw.cw_keys.map(String).filter(Boolean) : def.cw_keys,
    ccw_keys: Array.isArray(raw?.ccw_keys) ? raw.ccw_keys.map(String).filter(Boolean) : def.ccw_keys,
    press_keys: Array.isArray(raw?.press_keys) ? raw.press_keys.map(String).filter(Boolean) : def.press_keys,
    press_action: pressAction,
  };
}
