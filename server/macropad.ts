import { BoardDef, effectivePins, RISKY } from "./boards.js";

import { buildModularMacropadFirmware, type MacropadFirmwareBuildOptions } from "./firmware-modules/builder.js";
import type { DirectBleLedProtocol as ModularDirectBleLedProtocol } from "./firmware-modules/types.js";
export type MacropadWiringMode = "direct" | "matrix";
export type MatrixScanDirection = "rows_out_cols_in" | "cols_out_rows_in";
export type MacropadControlKind = "button" | "encoder";
export type FlowRestartMode = "ignore" | "cancel_restart" | "parallel";
export type VariableScopeMode = "shared" | "local";
export const DEFAULT_ERROR_COLOR = "#ef4444";
export const COLOR_SIMILARITY_THRESHOLD = 18;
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

export interface MacropadPinIssue {
  level: "error" | "warning";
  message: string;
}

export interface MacropadValidationIssue {
  level: "error" | "warning";
  code: string;
  message: string;
  control_id?: string;
}

export interface MacropadValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  usedPins: number[];
  pinIssues?: Record<number, MacropadPinIssue[]>;
  unconfiguredControls?: string[];
  brokenReferences?: string[];
  issues?: MacropadValidationIssue[];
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
    {
      id: "prof_led",
      index: 0,
      name: "Profil 1 · LED & Geräte",
      mode: "led",
      color: "#0284c7",
      led_slot: 0,
      execution_mode: "mcu_local",
      hardcoded: true,
    },
    {
      id: "prof_macro",
      index: 1,
      name: "Profil 2 · Normales Macropad",
      mode: "macro",
      color: "#10b981",
      led_slot: 1,
      execution_mode: "raw_events",
      hardcoded: false,
    },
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

// --- Standard Preset: 8 programmable keys + 1 rotary encoder (3×3 grid) ---
// Row 1: Key 1 | Key 2 | Drehgeber
// Row 2: Key 3 | Key 4 | Key 5
// Row 3: Key 6 | Key 7 | Key 8
export const STANDARD_8_KEY_PRESET_ID = "standard_8_encoder";

export function createStandard8KeyEncoderControls(): MacropadControl[] {
  const keyPins = [13, 14, 16, 17, 18, 19, 21, 32];
  const positions: Array<{ keyNum: number; row: number; col: number }> = [
    { keyNum: 1, row: 0, col: 0 },
    { keyNum: 2, row: 0, col: 1 },
    { keyNum: 3, row: 1, col: 0 },
    { keyNum: 4, row: 1, col: 1 },
    { keyNum: 5, row: 1, col: 2 },
    { keyNum: 6, row: 2, col: 0 },
    { keyNum: 7, row: 2, col: 1 },
    { keyNum: 8, row: 2, col: 2 },
  ];
  const controls: MacropadControl[] = [];
  for (const pos of positions) {
    const idx = pos.keyNum - 1;
    const isFirst = pos.keyNum === 1;
    const isLast = pos.keyNum === 8;
    controls.push({
      id: `btn_${pos.keyNum}`,
      label: `Key ${pos.keyNum}`,
      kind: "button",
      row: pos.row,
      col: pos.col,
      matrix_row: pos.row,
      matrix_col: pos.col,
      x: pos.col,
      y: pos.row,
      w: 1,
      h: 1,
      shape: "circle",
      pin: keyPins[idx],
      layers: {
        "0": { macro: { kind: "none" } },
        "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", String(pos.keyNum)] } },
      },
      bindings: isFirst
        ? [
            {
              id: "b_btn1_led",
              trigger: "click",
              action: "toggle",
              target_kind: "direct_led",
              direct_target_id: "d_led_desk",
              profile_index: 0,
            },
          ]
        : isLast
          ? [
              {
                id: "b_btn8_prof",
                trigger: "click",
                action: "next_profile",
                target_kind: "profile",
              },
            ]
          : [],
    });
  }
  controls.splice(2, 0, {
    id: "enc_1",
    label: "Drehgeber",
    kind: "encoder",
    row: 0,
    col: 2,
    x: 2,
    y: 0,
    w: 1,
    h: 1,
    shape: "knob",
    pin_a: 25,
    pin_b: 26,
    pin_sw: 27,
    encoder_settings: { accel_enabled: true, accel_fast_ms: 65, accel_multiplier: 4, has_switch: true },
    layers: {
      "0": { macro: { kind: "none" } },
      "1": {
        macro: { kind: "media", media: "mute" },
        triggers: {
          cw: { kind: "media", media: "vol_up" },
          ccw: { kind: "media", media: "vol_down" },
          enc_press: { kind: "media", media: "mute" },
        },
      },
    },
    bindings: [
      {
        id: "b_enc_cw",
        trigger: "cw",
        action: "mode_step",
        step: 15,
        target_kind: "direct_led",
        direct_target_id: "d_led_desk",
        profile_index: 0,
      },
      {
        id: "b_enc_ccw",
        trigger: "ccw",
        action: "mode_step",
        step: -15,
        target_kind: "direct_led",
        direct_target_id: "d_led_desk",
        profile_index: 0,
      },
      {
        id: "b_enc_press",
        trigger: "enc_press",
        action: "cycle_mode",
        modes: ["brightness", "hue"],
        target_kind: "direct_led",
        direct_target_id: "d_led_desk",
        profile_index: 0,
      },
    ],
  });
  return controls;
}

export function createStandard8KeyEncoderPreset(boardId = "esp32-devkit-30"): MacropadController {
  return normalizeMacropadController({
    id: "mp_studio_1",
    name: "Standard 8 Tasten + Drehgeber",
    board_id: boardId,
    variant: "a",
    cols: 3,
    rows: 3,
    layout_mode: "grid",
    wiring_mode: "direct",
    matrix_row_pins: [16, 17, 18],
    matrix_col_pins: [19, 21, 22],
    status_led_pin: 4,
    status_leds: defaultStatusLedConfig(4),
    profiles: defaultProfiles(),
    active_profile: 0,
    execution_mode: "mcu_local",
    flow_restart_mode: "parallel",
    flow_variable_scope: "shared",
    direct_targets: [
      {
        id: "d_led_desk",
        name: "Schreibtisch-LED (Direkt BLE)",
        transport: "ble_gatt",
        ble_mac: "A4:C1:38:00:11:22",
        ble_protocol: "govee_h617a",
      },
    ],
    plugin_connected: false,
    smarthome_url: "http://127.0.0.1:3000",
    active_layer: 0,
    active_encoder_mode: "brightness",
    controls: createStandard8KeyEncoderControls(),
  });
}

// --- Perceptual Color Safety Helpers (CIEDE2000 in CIE Lab + WCAG Contrast) ---
export function parseHexRgb(raw: string): { r: number; g: number; b: number } | null {
  const s = String(raw || "").trim();
  const full = /^#?([0-9a-fA-F]{6})$/.exec(s);
  if (full) {
    const n = parseInt(full[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const short = /^#?([0-9a-fA-F]{3})$/.exec(s);
  if (short) {
    const [r, g, b] = short[1].split("").map((c) => parseInt(c + c, 16));
    return { r, g, b };
  }
  return null;
}

export function rgbToHexStr(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbToLab(rgb: { r: number; g: number; b: number }): { L: number; a: number; b: number } {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = lin(rgb.r);
  const g = lin(rgb.g);
  const b = lin(rgb.b);
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = (r * 0.2126729 + g * 0.7151522 + b * 0.072175) / 1.0;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export function deltaECiede2000(hexA: string, hexB: string): number {
  const ra = parseHexRgb(hexA);
  const rb = parseHexRgb(hexB);
  if (!ra || !rb) return 100;
  const lab1 = rgbToLab(ra);
  const lab2 = rgbToLab(rb);
  const avgL = (lab1.L + lab2.L) / 2;
  const c1 = Math.hypot(lab1.a, lab1.b);
  const c2 = Math.hypot(lab2.a, lab2.b);
  const avgC = (c1 + c2) / 2;
  const pow7 = (x: number) => Math.pow(x, 7);
  const g = 0.5 * (1 - Math.sqrt(pow7(avgC) / (pow7(avgC) + pow7(25))));
  const a1p = lab1.a * (1 + g);
  const a2p = lab2.a * (1 + g);
  const c1p = Math.hypot(a1p, lab1.b);
  const c2p = Math.hypot(a2p, lab2.b);
  const avgCp = (c1p + c2p) / 2;
  const deg = (rad: number) => (rad * 180) / Math.PI;
  const rad = (d: number) => (d * Math.PI) / 180;
  const hp = (a: number, b: number) => {
    if (a === 0 && b === 0) return 0;
    const h = deg(Math.atan2(b, a));
    return h >= 0 ? h : h + 360;
  };
  const h1p = hp(a1p, lab1.b);
  const h2p = hp(a2p, lab2.b);
  const dLp = lab2.L - lab1.L;
  const dCp = c2p - c1p;
  let dhp = 0;
  if (c1p * c2p !== 0) {
    const diff = h2p - h1p;
    dhp = Math.abs(diff) <= 180 ? diff : diff > 180 ? diff - 360 : diff + 360;
  }
  const dHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(rad(dhp / 2));
  let avgHp = h1p + h2p;
  if (c1p * c2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) avgHp = (h1p + h2p) / 2;
    else avgHp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos(rad(avgHp - 30)) +
    0.24 * Math.cos(rad(2 * avgHp)) +
    0.32 * Math.cos(rad(3 * avgHp + 6)) -
    0.2 * Math.cos(rad(4 * avgHp - 63));
  const sl = 1 + (0.015 * Math.pow(avgL - 50, 2)) / Math.sqrt(20 + Math.pow(avgL - 50, 2));
  const sc = 1 + 0.045 * avgCp;
  const sh = 1 + 0.015 * avgCp * T;
  const dTheta = 30 * Math.exp(-Math.pow((avgHp - 275) / 25, 2));
  const rc = 2 * Math.sqrt(pow7(avgCp) / (pow7(avgCp) + pow7(25)));
  const rt = -rc * Math.sin(rad(2 * dTheta));
  return Math.sqrt(
    Math.pow(dLp / sl, 2) +
      Math.pow(dCp / sc, 2) +
      Math.pow(dHp / sh, 2) +
      rt * (dCp / sc) * (dHp / sh),
  );
}

export function isColorTooSimilarToError(
  colorHex: string,
  errorColorHex: string = DEFAULT_ERROR_COLOR,
  threshold: number = COLOR_SIMILARITY_THRESHOLD,
): boolean {
  return deltaECiede2000(colorHex, errorColorHex) < threshold;
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(rgb.r) + 0.7152 * ch(rgb.g) + 0.0722 * ch(rgb.b);
}

export function wcagContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export const SAFE_PROFILE_PALETTE = [
  "#0284c7",
  "#0f766e",
  "#10b981",
  "#2563eb",
  "#6366f1",
  "#7c3aed",
  "#c026d3",
  "#0891b2",
  "#16a34a",
  "#ca8a04",
  "#ea580c",
  "#475569",
  "#ef4444",
  "#dc2626",
  "#e11d48",
];

export function suggestAllowedProfileColor(
  colorHex: string,
  errorColorHex: string = DEFAULT_ERROR_COLOR,
  threshold: number = COLOR_SIMILARITY_THRESHOLD,
): string {
  const allowed = SAFE_PROFILE_PALETTE.filter((c) => deltaECiede2000(c, errorColorHex) >= threshold);
  if (allowed.length === 0) return "#0284c7";
  let best = allowed[0];
  let bestDist = Infinity;
  for (const cand of allowed) {
    const d = deltaECiede2000(colorHex, cand);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

export function checkProfileColorSafety(
  colorHex: string,
  errorColorHex: string = DEFAULT_ERROR_COLOR,
  surfaceHex = "#ffffff",
  threshold: number = COLOR_SIMILARITY_THRESHOLD,
): { deltaE: number; tooSimilar: boolean; suggestion: string | null; contrastRatio: number; lowContrast: boolean } {
  const deltaE = Math.round(deltaECiede2000(colorHex, errorColorHex) * 10) / 10;
  const tooSimilar = deltaE < threshold;
  const contrastRatio = Math.round(wcagContrastRatio(colorHex, surfaceHex) * 100) / 100;
  return {
    deltaE,
    tooSimilar,
    suggestion: tooSimilar ? suggestAllowedProfileColor(colorHex, errorColorHex, threshold) : null,
    contrastRatio,
    lowContrast: contrastRatio < 3.0,
  };
}

export function switchMacropadProfile(
  ctrl: Pick<MacropadController, "profiles" | "active_profile" | "active_layer"> &
    Partial<Pick<MacropadController, "layers_config">>,
  targetIndex?: number | null,
  stepDelta?: number | null,
): number {
  const count = Math.max(1, ctrl.profiles?.length || 1);
  const current = Math.max(0, Math.min(count - 1, Math.trunc(Number(ctrl.active_profile) || 0)));
  let next: number;
  if (targetIndex !== null && targetIndex !== undefined && Number.isFinite(Number(targetIndex))) {
    const raw = Math.trunc(Number(targetIndex));
    next = ((raw % count) + count) % count;
  } else {
    const delta =
      stepDelta !== null && stepDelta !== undefined && Number.isFinite(Number(stepDelta)) && Math.trunc(Number(stepDelta)) !== 0
        ? Math.trunc(Number(stepDelta))
        : 1;
    next = (((current + delta) % count) + count) % count;
  }
  ctrl.active_profile = next;
  ctrl.active_layer = next;
  if (Array.isArray(ctrl.layers_config)) {
    for (const l of ctrl.layers_config) {
      if (l && (l.mode === "permanent" || /^layer_\d+$/.test(String(l.id || "")))) {
        l.active = l.index === next;
      }
    }
  }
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
    double_click_ms: 400,
    triple_click_ms: 460,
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

export function resolveEncoderConfigDefaults(fn: EncoderFunctionKind): Omit<EncoderFunctionConfig, "fn" | "bundle_id" | "direct_target_id" | "variable_name"> {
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

export function encoderFunctionTargetKind(fn: EncoderFunctionKind): MacropadBinding["target_kind"] {
  if (fn.startsWith("smarthome_")) return "smarthome";
  if (fn.startsWith("direct_led_")) return "direct_led";
  if (fn === "variable") return "variable";
  return "hid";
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
  const issues: MacropadValidationIssue[] = [];
  const directIds = new Set((cfg.direct_targets || []).map((t) => t.id));
  const groupIds = new Set(((cfg as Partial<MacropadController>).led_groups || []).map((g) => g.id));
  const varNames = new Set(((cfg as Partial<MacropadController>).variables || []).map((v) => v.name || v.id));

  // Check profile colors against error_color (perceptual CIEDE2000 warning, never silently overwrite)
  const errColor = cfg.status_leds?.error_color || DEFAULT_ERROR_COLOR;
  for (const prof of (cfg as Partial<MacropadController>).profiles || []) {
    if (!prof.color) continue;
    const safety = checkProfileColorSafety(prof.color, errColor);
    if (safety.tooSimilar) {
      const msg = `Profil „${prof.name}“: Farbe ${prof.color} ist der Fehlerfarbe ${errColor} zu ähnlich (ΔE₀₀=${safety.deltaE}). Vorschlag: ${safety.suggestion}.`;
      warnings.push(msg);
      issues.push({ level: "warning", code: "profile_color_similar_error", message: msg });
    }
  }

  for (const ctrl of cfg.controls || []) {
    const label = ctrl.label || ctrl.id;
    const w = Math.max(1, ctrl.w || 1);
    const h = Math.max(1, ctrl.h || 1);
    if (layoutMode === "grid") {
      if (ctrl.col < 0 || ctrl.row < 0 || ctrl.col + w > cols || ctrl.row + h > rows) {
        const msg = `${label}: Position (${ctrl.col + 1}/${ctrl.row + 1}) liegt außerhalb des ${cols}×${rows}-Rasters.`;
        errors.push(msg);
        issues.push({ level: "error", code: "out_of_bounds", control_id: ctrl.id, message: msg });
      }
      for (let r = ctrl.row; r < ctrl.row + h; r++) {
        for (let c = ctrl.col; c < ctrl.col + w; c++) {
          const key = `${r}:${c}`;
          if (seenCell.has(key)) {
            const msg = `${label}: Überlappung auf Rasterfeld Spalte ${c + 1}, Zeile ${r + 1}.`;
            errors.push(msg);
            issues.push({ level: "error", code: "cell_overlap", control_id: ctrl.id, message: msg });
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
    const seenTriggerKey = new Set<string>();
    for (const b of activeBindings) {
      const trigKey = `${b.profile_index ?? "all"}:${b.layer_index ?? "all"}:${b.trigger}:${b.condition?.flag_index ?? ""}`;
      if (!b.condition && !b.compound_condition && b.trigger !== "chord") {
        if (seenTriggerKey.has(trigKey)) {
          const msg = `${label}: Doppelter Auslöser „${b.trigger}“ im selben Profil/Layer.`;
          warnings.push(msg);
          issues.push({ level: "warning", code: "duplicate_trigger", control_id: ctrl.id, message: msg });
        } else {
          seenTriggerKey.add(trigKey);
        }
      }
      if (b.action === "flow" && (!Array.isArray(b.flow_blocks) || b.flow_blocks.length === 0)) {
        const msg = `${label}: Leerer Flow (keine Blöcke definiert).`;
        warnings.push(msg);
        issues.push({ level: "warning", code: "empty_flow", control_id: ctrl.id, message: msg });
      }
      if (
        b.action === "scene" &&
        !(Number.isInteger(Number(b.scene_id)) && Number(b.scene_id) > 0) &&
        (!Array.isArray(b.steps) || b.steps.length === 0)
      ) {
        const msg = `${label}: Szenen-Aktion ohne gültiges Ziel (keine scene_id oder Schritte).`;
        warnings.push(msg);
        issues.push({ level: "warning", code: "missing_scene", control_id: ctrl.id, message: msg });
      }
      if (b.action === "variable_set" && b.variable_op?.name && varNames.size > 0) {
        const exists = ((cfg as Partial<MacropadController>).variables || []).some(
          (v) => v.id === b.variable_op?.name || v.name === b.variable_op?.name,
        );
        if (!exists) {
          const msg = `${label}: Ungültige Variablen-Referenz (${b.variable_op.name}).`;
          warnings.push(msg);
          issues.push({ level: "warning", code: "invalid_variable", control_id: ctrl.id, message: msg });
        }
      }
      if (
        b.target_kind === "direct_led" &&
        b.direct_target_id &&
        b.direct_target_id !== "__all__" &&
        b.direct_target_id !== "__selected__" &&
        !directIds.has(b.direct_target_id)
      ) {
        const msg = `${label}: Fehlendes LED-Ziel (${b.direct_target_id})`;
        brokenReferences.push(msg);
        issues.push({ level: "warning", code: "missing_target", control_id: ctrl.id, message: msg });
      }
      if (b.led_group_op?.group_id && b.led_group_op.group_id !== "__all__" && !groupIds.has(b.led_group_op.group_id)) {
        const msg = `${label}: Fehlende LED-Gruppe (${b.led_group_op.group_id})`;
        brokenReferences.push(msg);
        issues.push({ level: "warning", code: "missing_led_group", control_id: ctrl.id, message: msg });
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

  for (const eMsg of errors) {
    if (!issues.some((i) => i.level === "error" && i.message === eMsg)) {
      issues.push({ level: "error", code: "pin_error", message: eMsg });
    }
  }
  for (const wMsg of warnings) {
    if (!issues.some((i) => i.level === "warning" && i.message === wMsg)) {
      issues.push({ level: "warning", code: "warning", message: wMsg });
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
    issues,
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

  const palette = ["#0284c7", "#10b981", "#7c3aed", "#f59e0b", "#ec4899", "#06b6d4"];
  const profiles: MacropadProfile[] =
    Array.isArray(input.profiles) && input.profiles.length > 0
      ? input.profiles.slice(0, 6).map((p, idx) => {
          const profMode: MacropadProfileMode =
            p.mode === "macro" || p.mode === "mixed" ? p.mode : "led";
          const rawExec = (p as MacropadProfile).execution_mode;
          const execution_mode: MacropadProfileExecutionMode =
            rawExec === "raw_events" || rawExec === "server_direct" || rawExec === "mcu_local"
              ? rawExec
              : input.execution_mode === "raw_events"
                ? "raw_events"
                : profMode === "macro"
                  ? "raw_events"
                  : "mcu_local";
          const hardcoded =
            typeof (p as MacropadProfile).hardcoded === "boolean"
              ? Boolean((p as MacropadProfile).hardcoded)
              : execution_mode === "mcu_local";
          return {
            id: String(p.id || `prof_${idx + 1}`),
            index: idx,
            name: String(p.name || `Profil ${idx + 1}`).trim().slice(0, 48) || `Profil ${idx + 1}`,
            mode: profMode,
            color: String(p.color || palette[idx % palette.length]),
            led_slot: Math.max(0, Math.min(2, Math.trunc(Number(p.led_slot ?? idx) || 0))),
            ...(p.description ? { description: String(p.description).slice(0, 140) } : {}),
            execution_mode,
            hardcoded,
          };
        })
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
          t.ble_protocol === "duoco_strip" ||
          t.ble_protocol === "magic_lantern" ||
          t.ble_protocol === "switchbot_relay" ||
          t.ble_protocol === "generic_gatt"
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
        ...(typeof t.connected === "boolean" ? { connected: t.connected } : {}),
        ...(typeof t.online === "boolean" ? { online: t.online } : {}),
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
        triple_click_ms: c.triple_click_ms !== undefined && Number.isFinite(Number(c.triple_click_ms)) ? Math.max(150, Math.min(1200, Math.round(Number(c.triple_click_ms)))) : undefined,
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
                const normalizedEncCfg =
                  b.action === "encoder_function"
                    ? normalizeEncoderConfig({
                        ...(b.encoder_config || {}),
                        bundle_id: b.encoder_config?.bundle_id ?? b.bundle_id ?? null,
                        direct_target_id: b.encoder_config?.direct_target_id ?? b.direct_target_id ?? null,
                      })
                    : undefined;
                const tk: MacropadBinding["target_kind"] =
                  b.action === "encoder_function" && normalizedEncCfg
                    ? encoderFunctionTargetKind(normalizedEncCfg.fn)
                    : b.target_kind === "direct_led" ||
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
                      scene_id:
                        st.scene_id !== null && st.scene_id !== undefined && Number.isFinite(Number(st.scene_id))
                          ? Math.trunc(Number(st.scene_id))
                          : null,
                      wait_for_scene: st.wait_for_scene !== false,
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
                  direct_target_id:
                    normalizedEncCfg
                      ? (normalizedEncCfg.direct_target_id ?? null)
                      : b.direct_target_id
                        ? String(b.direct_target_id)
                        : null,
                  bundle_id:
                    normalizedEncCfg
                      ? (normalizedEncCfg.bundle_id ?? null)
                      : b.bundle_id !== null && b.bundle_id !== undefined
                        ? Number(b.bundle_id)
                        : null,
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
                  encoder_config: normalizedEncCfg,
                  flow_restart_mode:
                    b.flow_restart_mode === "ignore" || b.flow_restart_mode === "cancel_restart" || b.flow_restart_mode === "parallel"
                      ? b.flow_restart_mode
                      : undefined,
                  wait_for_scene: b.wait_for_scene !== false,
                  scene_id:
                    b.scene_id !== null && b.scene_id !== undefined && Number.isFinite(Number(b.scene_id))
                      ? Math.trunc(Number(b.scene_id))
                      : null,
                  app_name: b.app_name ? String(b.app_name).trim().slice(0, 80) : undefined,
                  volume_delta:
                    b.volume_delta !== undefined && Number.isFinite(Number(b.volume_delta))
                      ? Math.max(-100, Math.min(100, Math.round(Number(b.volume_delta))))
                      : undefined,
                  volume_percent:
                    b.volume_percent !== undefined && Number.isFinite(Number(b.volume_percent))
                      ? Math.max(0, Math.min(100, Math.round(Number(b.volume_percent))))
                      : undefined,
                  volume_mute: typeof b.volume_mute === "boolean" ? b.volume_mute : undefined,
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
    all_targets_mode: input.all_targets_mode === "connected" ? "connected" : "all",
    execution_mode: input.execution_mode === "raw_events" ? "raw_events" : "mcu_local",
    flow_restart_mode:
      input.flow_restart_mode === "ignore" || input.flow_restart_mode === "cancel_restart" || input.flow_restart_mode === "parallel"
        ? input.flow_restart_mode
        : "parallel",
    flow_variable_scope: input.flow_variable_scope === "local" ? "local" : "shared",
    ui_prefs: input.ui_prefs && typeof input.ui_prefs === "object"
      ? {
          locale: input.ui_prefs.locale === "en" ? "en" : "de",
          density: input.ui_prefs.density === "compact" ? "compact" : "comfortable",
          theme_style: input.ui_prefs.theme_style === "gaming" ? "gaming" : "studio",
          sidebar_collapsed: Boolean(input.ui_prefs.sidebar_collapsed),
        }
      : undefined,
    runtime_flags: runtimeFlags,
    saved_macros: savedMacros,
    controls,
    updated_at: input.updated_at || now,
    last_sync_at: input.last_sync_at || null,
  };
}

export function buildMacropadFirmwareFiles(
  controller: MacropadController,
  opts: MacropadFirmwareBuildOptions = {},
) {
  return buildModularMacropadFirmware(controller, opts);
}


