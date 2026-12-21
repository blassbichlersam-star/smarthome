import type { BoardDef } from "../boards.js";
import {
  normalizeEncoderConfig,
  type ControllerTimingConfig,
  type MacropadCondition,
  type MacropadControl,
  type MacropadController,
  type MacropadLocalMacro,
  type MacropadProfile,
  type MacropadStatusLedConfig,
} from "../macropad-types.js";
import {
  generateBleClientConnectHelperCpp,
  generateBleHidSupportCpp,
  generateDirectBleTargetBlockCpp,
  generateWriteRawBleHexCpp,
  resolveBleTargetDefaults,
} from "./ble-drivers.js";
import {
  buildLibraryGuardsBlock,
  extractRequiredArduinoLibraries,
  getChipCapabilities,
} from "./hal.js";
import { generateMacropadSerialInfoCpp, generateProtocolV2WsCpp, SMARTHOME_PROTOCOL_VERSION } from "./protocol-v2.js";
import type { ModularFirmwareOutput } from "./types.js";

export const FIRMWARE_BUILD_CONTEXT_SYMBOL = Symbol("macropadFirmwareBuildContext");

export interface FirmwareBuildContext {
  controller: MacropadController;
  opts: MacropadFirmwareBuildOptions;
}

export interface MacropadFirmwareBuildOptions {
  board?: BoardDef;
  chipOverride?: string;
  wifiSsid?: string;
  wifiPass?: string;
  serverHost?: string;
  serverPort?: number;
  useTls?: boolean;
  deviceToken?: string;
  serviceAuthKey?: string;
  autoReconnectByTarget?: boolean[];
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

function fallbackTiming(): ControllerTimingConfig {
  return {
    debounce_ms: 25,
    double_click_ms: 400,
    triple_click_ms: 460,
    long_press_ms: 650,
    hold_repeat_ms: 180,
    chord_window_ms: 80,
  };
}

function fallbackStatusLeds(pin: number | null): MacropadStatusLedConfig {
  return {
    mode: pin !== null && pin !== undefined ? "triple_ws2812" : "triple_ws2812",
    ws2812_pin: pin ?? 48,
    pins: [pin ?? 48, null, null],
    error_behavior: "led3_red_blink",
    error_color: "#ef4444",
    connecting_color: "#f59e0b",
    ok_flash_color: "#22c55e",
  };
}

function fallbackProfiles(): MacropadProfile[] {
  return [
    { id: "prof_1", index: 0, name: "Profil 1 · LED", mode: "led", color: "#0284c7", led_slot: 0 },
    { id: "prof_2", index: 1, name: "Profil 2 · Studio", mode: "mixed", color: "#10b981", led_slot: 1 },
    { id: "prof_3", index: 2, name: "Profil 3 · Makro", mode: "macro", color: "#7c3aed", led_slot: 2 },
  ];
}

export function buildModularMacropadFirmware(
  controller: MacropadController,
  opts: MacropadFirmwareBuildOptions = {},
): ModularFirmwareOutput {
  const chip = String(opts.chipOverride || opts.board?.chip || "esp32").trim().toLowerCase();
  const hal = getChipCapabilities(chip, opts.board?.id || controller.board_id);
  const supportsUsbHid = hal.supportsNativeUsbHid;
  const isNetworked = hal.supportsWifi;
  const supportsBle = hal.supportsBle;

  const buttons = controller.controls.filter((c) => c.kind === "button");
  const encoders = controller.controls.filter((c) => c.kind === "encoder");

  const globalTiming = controller.timing || fallbackTiming();
  const hasAnyRawProfile =
    controller.execution_mode === "raw_events" ||
    (controller.profiles || []).some((p) => p.execution_mode === "raw_events");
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
    const hasTripleClick = hasAnyRawProfile || allTrigs.has("triple_click") || allTrigs.has("enc_triple");
    const hasMultiClick =
      hasAnyRawProfile ||
      hasTripleClick ||
      allTrigs.has("double_click") ||
      allTrigs.has("enc_double");
    const hasShortPress = allTrigs.has("short_press");
    const hasHoldOrLong =
      hasAnyRawProfile ||
      hasShortPress ||
      allTrigs.has("long_press") ||
      allTrigs.has("hold_repeat") ||
      allTrigs.has("enc_long") ||
      allTrigs.has("enc_hold_repeat");
    const debounceMs = Math.max(5, Math.min(200, Math.round(ctrl.debounce_ms ?? globalTiming.debounce_ms ?? 25)));
    const doubleClickMs = Math.max(120, Math.min(1000, Math.round(ctrl.double_click_ms ?? globalTiming.double_click_ms ?? 400)));
    const tripleClickMs = Math.max(150, Math.min(1200, Math.round(ctrl.triple_click_ms ?? globalTiming.triple_click_ms ?? 460)));
    const holdBind = activeBindings.find((b) => b.hold_ms && b.hold_ms > 0);
    const repBind = activeBindings.find((b) => b.repeat_ms && b.repeat_ms > 0);
    const holdMs = Math.max(150, Math.min(5000, Math.round(holdBind?.hold_ms ?? ctrl.long_press_ms ?? globalTiming.long_press_ms ?? 650)));
    const repeatMs = Math.max(50, Math.min(5000, Math.round(repBind?.repeat_ms ?? ctrl.hold_repeat_ms ?? globalTiming.hold_repeat_ms ?? 180)));
    return { hasMultiClick, hasTripleClick, hasShortPress, hasHoldOrLong, debounceMs, doubleClickMs, tripleClickMs, holdMs, repeatMs };
  };

  const directBtnDefs =
    controller.wiring_mode === "direct"
      ? buttons.map((b) => {
          const tm = controlTimingMeta(b);
          return `{ "${cEscape(b.id)}", "${cEscape(b.label)}", ${b.pin ?? -1}, ${tm.debounceMs}, ${tm.doubleClickMs}, ${tm.tripleClickMs}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasTripleClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${tm.hasShortPress ? "true" : "false"}, false, false, 0, 0, false, 0, 0, 0, 0 }`;
        })
      : [];

  const matrixBtnDefs =
    controller.wiring_mode === "matrix"
      ? buttons.map((b) => {
          const tm = controlTimingMeta(b);
          return `{ "${cEscape(b.id)}", "${cEscape(b.label)}", ${b.matrix_row ?? 0}, ${b.matrix_col ?? 0}, ${tm.debounceMs}, ${tm.doubleClickMs}, ${tm.tripleClickMs}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasTripleClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${tm.hasShortPress ? "true" : "false"}, false, false, 0, 0, false, 0, 0, 0, 0 }`;
        })
      : [];

  const encoderDefs = encoders.map((e) => {
    const tm = controlTimingMeta(e);
    const accelEnabled = e.encoder_settings?.accel_enabled !== false;
    const accelFastMs = Math.max(15, Math.min(300, Math.round(Number(e.encoder_settings?.accel_fast_ms) || 65)));
    const accelMult = Math.max(1, Math.min(10, Math.round(Number(e.encoder_settings?.accel_multiplier) || 4)));
    return `{ "${cEscape(e.id)}", "${cEscape(e.label)}", ${e.pin_a ?? -1}, ${e.pin_b ?? -1}, ${e.pin_sw ?? -1}, ${tm.debounceMs}, ${tm.doubleClickMs}, ${tm.tripleClickMs}, ${tm.holdMs}, ${tm.repeatMs}, ${tm.hasMultiClick ? "true" : "false"}, ${tm.hasTripleClick ? "true" : "false"}, ${tm.hasHoldOrLong ? "true" : "false"}, ${accelEnabled ? "true" : "false"}, ${accelFastMs}, ${accelMult}, 0, 0, 0, false, false, 0, 0, false, 0, 0, 0, 0 }`;
  });

  const serverHost = opts.serverHost || "192.168.178.10";
  const serverPort = opts.serverPort || 3000;
  const serverUseTls = Boolean(opts.useTls ?? (controller.smarthome_url?.trim().toLowerCase().startsWith("https://") || serverPort === 443));
  const deviceToken = opts.deviceToken || controller.device_token || "";
  const serviceAuthKey = String(opts.serviceAuthKey || "").trim();
  const serviceAuthEnabled = serviceAuthKey.length > 0;
  const globalRawOnly = controller.execution_mode === "raw_events";
  const pluginEnabled = Boolean(controller.plugin_connected && isNetworked);

  const directTargets = controller.direct_targets || [];
  const bleTargets = globalRawOnly ? [] : directTargets.filter((t) => t.transport === "ble_gatt");
  const httpTargets = globalRawOnly ? [] : directTargets.filter((t) => t.transport === "http_json");
  const pwmTargets = globalRawOnly ? [] : directTargets.filter((t) => t.transport === "gpio_pwm");
  const neoTargets = globalRawOnly ? [] : directTargets.filter((t) => t.transport === "neopixel");

  const usedBleProtos = new Set(bleTargets.map((t) => t.ble_protocol || "govee_h617a"));
  const hasGoveeBle = supportsBle && usedBleProtos.has("govee_h617a");
  const hasDuocoBle = supportsBle && usedBleProtos.has("duoco_strip");
  const hasMagicLanternBle = supportsBle && usedBleProtos.has("magic_lantern");
  const hasSwitchbotBle = supportsBle && usedBleProtos.has("switchbot_relay");
  const hasGenericBle = supportsBle && usedBleProtos.has("generic_gatt");

  const useDirectBle = Boolean(!globalRawOnly && bleTargets.length > 0 && supportsBle);
  const useDirectHttp = Boolean(!globalRawOnly && httpTargets.length > 0 && isNetworked);
  const useWifi = pluginEnabled || useDirectHttp;

  const sled = controller.status_leds || fallbackStatusLeds(controller.status_led_pin ?? null);
  const useWs2812Status = sled.mode === "triple_ws2812";
  const useNeoPixel = useWs2812Status || neoTargets.length > 0;
  const profiles = controller.profiles?.length ? controller.profiles : fallbackProfiles();

  const errRgb = hexToRgbTuple(sled.error_color || "#ef4444");
  const connRgb = hexToRgbTuple(sled.connecting_color || "#f59e0b");
  const okRgb = hexToRgbTuple(sled.ok_flash_color || "#22c55e");

  const profileStructs = profiles.map((p) => {
    const [r, g, b] = hexToRgbTuple(p.color || "#0284c7");
    const modeCode = p.mode === "macro" ? "PMODE_MACRO" : p.mode === "mixed" ? "PMODE_MIXED" : "PMODE_LED";
    const isRawProf = globalRawOnly || p.execution_mode === "raw_events";
    return `{ "${cEscape(p.id)}", "${cEscape(p.name)}", ${modeCode}, ${p.led_slot}, ${r}, ${g}, ${b}, ${isRawProf ? "true" : "false"} }`;
  });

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
    if (cond.kind === "profile_is") return { code: "COND_PROFILE_IS", targetIdx: -1, param: Math.max(0, Math.min(15, Number(cond.profile_index) || 0)) };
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
        : stepLike.action === "next_profile"
          ? Number(stepLike.step) < 0
            ? -2
            : -1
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
      let pFilter = bind.profile_index !== null && bind.profile_index !== undefined ? bind.profile_index : -1;
      if (bind.action === "next_profile" && pFilter >= 0) {
        const siblingConflict = sortedBindings.some(
          (other) =>
            other.id !== bind.id &&
            other.trigger === bind.trigger &&
            other.profile_index !== null &&
            other.profile_index !== undefined &&
            other.profile_index !== bind.profile_index,
        );
        if (!siblingConflict) {
          pFilter = -1;
        }
      }
      const condInfo = mapCondCode(bind.condition);
      const isSimpleAlways = condInfo.code === "COND_ALWAYS" && (!bind.delay_ms || bind.delay_ms === 0);

      if (
        bind.action !== "sequence" &&
        bind.action !== "multi_toggle" &&
        bind.action !== "cycle_target" &&
        bind.action !== "select_target" &&
        bind.action !== "next_profile" &&
        bind.action !== "set_profile" &&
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

      if (bind.action === "encoder_function") {
        const cfg = normalizeEncoderConfig(bind.encoder_config);
        const absStep = Math.max(1, Math.round(cfg.step ?? 10));
        const scrollKeyMap: Record<string, { cw: string[]; ccw: string[] }> = {
          arrows_ud: { cw: ["UP"], ccw: ["DOWN"] },
          arrows_lr: { cw: ["RIGHT"], ccw: ["LEFT"] },
          zoom: { cw: ["CTRL", "="], ccw: ["CTRL", "-"] },
          page_ud: { cw: ["PAGEUP"], ccw: ["PAGEDOWN"] },
          tabs: { cw: ["CTRL", "TAB"], ccw: ["CTRL", "SHIFT", "TAB"] },
          undo_redo: { cw: ["CTRL", "SHIFT", "Z"], ccw: ["CTRL", "Z"] },
        };
        const sk = scrollKeyMap[cfg.scroll_mode || "arrows_ud"] || scrollKeyMap.arrows_ud;
        type StepArg = Parameters<typeof pushUnifiedStep>[0];
        const emitEncRule = (trigName: string, stepObj: StepArg) => {
          const sIdx = unifiedSteps.length;
          pushUnifiedStep(stepObj);
          unifiedRules.push(
            `{ "${cEscape(ctrl.id)}", "${trigName}", ${pFilter}, URULE_SINGLE, ${sIdx}, 1, ${Math.max(0, Math.round(Number(bind.delay_ms) || 0))}, ${condInfo.code}, ${condInfo.targetIdx}, ${condInfo.param}, 0 }`,
          );
        };
        if (cfg.fn === "pc_volume") {
          emitEncRule("cw", { action: "media", target_kind: "hid", media: "vol_up" });
          emitEncRule("ccw", { action: "media", target_kind: "hid", media: "vol_down" });
        } else if (cfg.fn === "pc_media") {
          emitEncRule("cw", { action: "media", target_kind: "hid", media: "next" });
          emitEncRule("ccw", { action: "media", target_kind: "hid", media: "prev" });
        } else if (cfg.fn === "pc_scroll") {
          emitEncRule("cw", { action: "hotkey", target_kind: "hid", keys: sk.cw });
          emitEncRule("ccw", { action: "hotkey", target_kind: "hid", keys: sk.ccw });
        } else if (cfg.fn === "pc_hotkey") {
          emitEncRule("cw", { action: "hotkey", target_kind: "hid", keys: cfg.cw_keys?.length ? cfg.cw_keys : ["RIGHT"] });
          emitEncRule("ccw", { action: "hotkey", target_kind: "hid", keys: cfg.ccw_keys?.length ? cfg.ccw_keys : ["LEFT"] });
        } else if (cfg.fn === "direct_led_brightness") {
          emitEncRule("cw", { action: "step_brightness", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: absStep });
          emitEncRule("ccw", { action: "step_brightness", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: -absStep });
        } else if (cfg.fn === "direct_led_hue") {
          emitEncRule("cw", { action: "step_hue", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: absStep });
          emitEncRule("ccw", { action: "step_hue", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: -absStep });
        } else if (cfg.fn === "direct_led_white") {
          emitEncRule("cw", { action: "step_white", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: absStep });
          emitEncRule("ccw", { action: "step_white", target_kind: "direct_led", direct_target_id: cfg.direct_target_id, step: -absStep });
        } else {
          emitEncRule("cw", { action: "set_bundle", target_kind: "smarthome" });
          emitEncRule("ccw", { action: "set_bundle", target_kind: "smarthome" });
        }

        const hasExplicitPress = sortedBindings.some(
          (other) =>
            other.id !== bind.id &&
            other.trigger === "enc_press" &&
            (other.profile_index === null || other.profile_index === undefined || other.profile_index === bind.profile_index),
        );
        if (!hasExplicitPress && cfg.press_action && cfg.press_action !== "none") {
          if (cfg.press_action === "next_profile") {
            emitEncRule("enc_press", { action: "next_profile", target_kind: "profile", step: 1 });
          } else if (cfg.press_action === "play_pause") {
            emitEncRule("enc_press", { action: "media", target_kind: "hid", media: "play_pause" });
          } else if (cfg.press_action === "mute" && !cfg.fn.startsWith("smarthome_")) {
            emitEncRule("enc_press", { action: "media", target_kind: "hid", media: "mute" });
          } else if (cfg.press_action === "hotkey") {
            emitEncRule("enc_press", { action: "hotkey", target_kind: "hid", keys: cfg.press_keys?.length ? cfg.press_keys : ["ENTER"] });
          } else if (cfg.fn.startsWith("direct_led_")) {
            emitEncRule("enc_press", { action: "toggle", target_kind: "direct_led", direct_target_id: cfg.direct_target_id });
          } else {
            emitEncRule("enc_press", { action: "set_bundle", target_kind: "smarthome" });
          }
        }
      } else if (bind.action === "sequence" || bind.action === "multi_toggle") {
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

  const hasAnyHidAction = !globalRawOnly && (hasHidKeyboardMacros || hasHidMediaMacros || localMacroRules.length > 0);
  const useUsbKeyboard = !globalRawOnly && supportsUsbHid && (hasHidKeyboardMacros || localMacroRules.length > 0);
  const useUsbConsumer = !globalRawOnly && supportsUsbHid && hasHidMediaMacros;
  const wantsBleHid = !globalRawOnly && supportsBle && !supportsUsbHid && hasAnyHidAction;
  const useBleDevice = useDirectBle || wantsBleHid;

  const autoReconnectByTarget =
    Array.isArray(opts.autoReconnectByTarget) && opts.autoReconnectByTarget.length > 0
      ? opts.autoReconnectByTarget
      : directTargets.map((t) => (t as unknown as { auto_reconnect?: boolean }).auto_reconnect !== false);

  const includedModules: string[] = [];
  if (sled.mode === "triple_ws2812") includedModules.push("3× WS2812 Status-LEDs");
  else if (sled.mode === "triple_gpio") includedModules.push("3× GPIO Status-LEDs");
  else if (sled.mode === "single") includedModules.push("1× GPIO Status-LED");
  if (hasGoveeBle) includedModules.push("BLE GATT Treiber: Govee H617A / H167 (2s Keep-Alive)");
  if (hasDuocoBle) includedModules.push("BLE GATT Treiber: ELK-BLEDOM / duoCo Strip");
  if (hasMagicLanternBle) includedModules.push("BLE GATT Treiber: Magic Lantern (MELK-OA21 · GRB)");
  if (hasSwitchbotBle) includedModules.push("BLE GATT Treiber: SwitchBot / Automation IO");
  if (hasGenericBle || (hasRawBleHexCommands && supportsBle)) includedModules.push("BLE GATT Treiber: Generisches GATT / Hex Write");
  if (chip === "esp32s2" && bleTargets.length > 0) {
    includedModules.push("Hinweis: ESP32-S2 besitzt kein Bluetooth/BLE (Direkt-BLE deaktiviert)");
  }
  if (httpTargets.length > 0) includedModules.push("Direkt-WLAN HTTP / WLED JSON");
  if (pwmTargets.length > 0) includedModules.push("Lokale GPIO-PWM RGB/RGBW");
  if (neoTargets.length > 0) includedModules.push("Lokaler NeoPixel-Streifen");
  if (pluginEnabled) includedModules.push("SmartHome /ws/device WebSocket-Plugin (Protokoll v2)");
  if (useUsbKeyboard) includedModules.push("USB-HID Tastatur & Hotkeys");
  if (useUsbConsumer) includedModules.push("USB-HID Medien-Steuerung (Vol/Mute/Play)");
  if (wantsBleHid) includedModules.push("Bluetooth-LE Tastatur & Hotkeys (BLE HID)");
  if (!supportsUsbHid && !wantsBleHid && hasAnyHidAction) {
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
    return `{ "${cEscape(t.id)}", "${cEscape(t.name)}", ${transportCode}, "${cEscape(t.ble_mac || "")}", ${bleDef.protoCode}, "${cEscape(bleDef.svc)}", "${cEscape(bleDef.chr)}", "${cEscape(t.http_url || "")}", ${t.gpio_r ?? -1}, ${t.gpio_g ?? -1}, ${t.gpio_b ?? -1}, ${t.gpio_w ?? -1}, ${t.neopixel_pin ?? -1}, ${t.neopixel_count ?? 12}, false, 100, 255, 180, 90, 30, 0, true }`;
  });

  const supportsPrefs = chip.startsWith("esp32") || !chip.includes("8266");
  const bleIncludesBlock = [
    useBleDevice ? "#include <BLEDevice.h>\n#include <BLEUtils.h>" : "",
    useDirectBle ? "#include <BLEClient.h>\n#include <BLEScan.h>\n#include <BLEAdvertisedDevice.h>" : "",
    (useDirectBle || pluginEnabled) && supportsPrefs ? "#include <Preferences.h>" : "",
    wantsBleHid ? "#include <BLEServer.h>\n#include <BLEHIDDevice.h>\n#include <HIDTypes.h>\n#include <BLESecurity.h>\n#define BLE_HID_ENABLED 1" : "",
  ]
    .filter(Boolean)
    .join("\n");

  const halConfigHeader = `// Modulare Hardware-Abstraktion (hal_config.h)
#define CONTROLLER_ID "${cEscape(controller.id)}"
#define CONTROLLER_NAME "${cEscape(controller.name)}"
#define SMARTHOME_PROTOCOL_VERSION ${SMARTHOME_PROTOCOL_VERSION}
#define SMARTHOME_PLUGIN_ENABLED ${pluginEnabled ? "1" : "0"}
#define DIRECT_BLE_ENABLED ${useDirectBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_GOVEE ${hasGoveeBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_DUOCO ${hasDuocoBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_MAGIC_LANTERN ${hasMagicLanternBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_SWITCHBOT ${hasSwitchbotBle ? "1" : "0"}
#define DIRECT_BLE_PROTO_GENERIC ${hasGenericBle ? "1" : "0"}
#define DIRECT_HTTP_ENABLED ${useDirectHttp ? "1" : "0"}
#define STATUS_LED_MODE_${sled.mode.toUpperCase()} 1
#define STATUS_WS2812_PIN ${sled.ws2812_pin ?? -1}
#define STATUS_ERROR_BEHAVIOR_${sled.error_behavior.toUpperCase()} 1
#define DOUBLE_CLICK_MS ${Math.max(120, Math.min(1000, Math.round(globalTiming.double_click_ms || 400)))}
#define LONG_PRESS_MS ${Math.max(150, Math.min(5000, Math.round(globalTiming.long_press_ms || 650)))}
#define ALL_TARGETS_ONLY_CONNECTED ${controller.all_targets_mode === "connected" ? "1" : "0"}
#define EXECUTION_MODE_RAW_EVENTS ${controller.execution_mode === "raw_events" ? "1" : "0"}
#define SERVICE_AUTH_ENABLED ${serviceAuthEnabled ? "1" : "0"}
#define SERVICE_AUTH_KEY "${cEscape(serviceAuthKey)}"
#define SERVICE_AUTH_RETRY_MS 1500UL`;

  const bleHidModule = wantsBleHid ? generateBleHidSupportCpp() : "";
  const bleClientModule = generateBleClientConnectHelperCpp({
    useDirectBle,
    hasGoveeBle,
    hasDuocoBle,
    hasMagicLanternBle,
    hasSwitchbotBle,
    hasGenericBle,
    hasRawBleHexCommands,
    wantsBleHid,
    autoReconnectByTarget,
  });

  const directBleWriteBlock = generateDirectBleTargetBlockCpp();
  const writeRawBleHexBlock = generateWriteRawBleHexCpp();
  const protocolV2WsModule = generateProtocolV2WsCpp({
    chip: cEscape(chip),
    controllerId: cEscape(controller.id),
    controllerName: cEscape(controller.name),
    pluginEnabled,
    supportsPreferences: supportsPrefs,
  });
  const serialInfoModule = generateMacropadSerialInfoCpp({
    chip: cEscape(chip),
    controllerId: cEscape(controller.id),
    hasWifi: useWifi,
    pluginEnabled,
    supportsPreferences: supportsPrefs,
    serviceAuthEnabled,
  });

  const rawBody = `${useWifi ? "#include <WiFi.h>" : ""}
${pluginEnabled ? "#include <WebSocketsClient.h>\n#include <ArduinoJson.h>" : ""}
${useDirectHttp ? "#include <HTTPClient.h>" : ""}
${bleIncludesBlock}
${useNeoPixel ? "#include <Adafruit_NeoPixel.h>" : ""}
${useUsbKeyboard || useUsbConsumer ? `#include "USB.h"` : ""}
${useUsbKeyboard ? `#include "USBHIDKeyboard.h"\nUSBHIDKeyboard Keyboard;` : ""}
${useUsbConsumer ? `#include "USBHIDConsumerControl.h"\nUSBHIDConsumerControl ConsumerControl;` : ""}

${halConfigHeader}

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
  bool isRawMode;
};

MacropadProfileCfg profiles[] = {
  ${profileStructs.join(",\n  ")}
};
const size_t PROFILE_COUNT = sizeof(profiles) / sizeof(profiles[0]);
uint8_t activeProfile = ${Math.min(profiles.length - 1, controller.active_profile || 0)};

bool serviceAuthConnected = ${serviceAuthEnabled ? "false" : "true"};
uint32_t lastServiceAuthSendMs = 0;
uint32_t serviceAuthAttempts = 0;

void sendServiceAuthFrame(uint32_t now) {
#if SERVICE_AUTH_ENABLED
  lastServiceAuthSendMs = now;
  serviceAuthAttempts++;
  const char* activeMode = (EXECUTION_MODE_RAW_EVENTS || (activeProfile < PROFILE_COUNT && profiles[activeProfile].isRawMode)) ? "raw" : "mcu";
  Serial.printf("\\n{\\"t\\":\\"service_auth\\",\\"proto\\":${SMARTHOME_PROTOCOL_VERSION},\\"controller_id\\":\\"%s\\",\\"key\\":\\"%s\\",\\"mode\\":\\"%s\\",\\"attempt\\":%lu}\\n",
                CONTROLLER_ID, SERVICE_AUTH_KEY, activeMode, (unsigned long)serviceAuthAttempts);
#else
  (void)now;
#endif
}

void maintainServiceAuth(uint32_t now) {
#if SERVICE_AUTH_ENABLED
  if (!serviceAuthConnected && (lastServiceAuthSendMs == 0 || (uint32_t)(now - lastServiceAuthSendMs) >= SERVICE_AUTH_RETRY_MS)) {
    sendServiceAuthFrame(now);
  }
#else
  (void)now;
#endif
}

${
  pluginEnabled
    ? `const char* WIFI_SSID = "${cEscape(opts.wifiSsid || "DEIN_WLAN")}";
const char* WIFI_PASS = "${cEscape(opts.wifiPass || "DEIN_WLAN_PASSWORT")}";
const char* SH_HOST = "${cEscape(serverHost)}";
const uint16_t SH_PORT = ${serverPort};
const bool SH_USE_TLS = ${serverUseTls ? "true" : "false"};
const char* DEVICE_TOKEN = "${cEscape(deviceToken)}"; // Optional – ohne gueltiges Token erfolgt Freigabe ueber Admin-Meldung auf der Website
WebSocketsClient ws;
bool wsReady = false;
bool wsPendingApproval = false;
bool wsRejectedByServer = false;
String wsActiveToken = "";
String wsAuthHeader = "";
uint32_t lastWifiRetryMs = 0;
`
    : useDirectHttp
      ? `const char* WIFI_SSID = "${cEscape(opts.wifiSsid || "DEIN_WLAN")}";
const char* WIFI_PASS = "${cEscape(opts.wifiPass || "DEIN_WLAN_PASSWORT")}";
uint32_t lastWifiRetryMs = 0;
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
  uint16_t doubleClickMs;
  uint16_t tripleClickMs;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasTripleClick;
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
  uint32_t lastPressDurMs;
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
  uint16_t doubleClickMs;
  uint16_t tripleClickMs;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasTripleClick;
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
  uint32_t lastPressDurMs;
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
  uint16_t debounceMs;
  uint16_t doubleClickMs;
  uint16_t tripleClickMs;
  uint16_t holdMs;
  uint16_t repeatMs;
  bool hasMultiClick;
  bool hasTripleClick;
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
  uint32_t swLastPressDurMs;
};

${
  encoderDefs.length > 0
    ? `EncoderCfg encoders[] = {\n  ${encoderDefs.join(",\n  ")}\n};\nconst size_t ENCODER_COUNT = sizeof(encoders) / sizeof(encoders[0]);`
    : `EncoderCfg encoders[1] = {};\nconst size_t ENCODER_COUNT = 0;`
}

// --- Scheduler (muss vor switchProfile() stehen) ---
#define MAX_SCHED_TASKS 24
struct ScheduledActionTask {
  bool active;
  uint32_t runAtMs;
  uint16_t stepIdx;
  int16_t steps;
  const char* controlId;
};
ScheduledActionTask schedTasks[MAX_SCHED_TASKS] = {};

// --- 3 Status-LED Engine ---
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
  if (PROFILE_COUNT == 0) return;
  if (targetIdx == -1) {
    activeProfile = (uint8_t)((activeProfile + 1) % PROFILE_COUNT);
  } else if (targetIdx <= -2) {
    activeProfile = (uint8_t)((activeProfile + PROFILE_COUNT - 1) % PROFILE_COUNT);
  } else {
    activeProfile = (uint8_t)(targetIdx % PROFILE_COUNT);
  }
  activeLayerMask = (uint16_t)(1u << (activeProfile % 16));
  for (size_t i = 0; i < MAX_SCHED_TASKS; i++) {
    schedTasks[i].active = false;
  }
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
  COND_SH_CONN,
  COND_PROFILE_IS
};

struct DirectLedTargetCfg {
  const char* id;
  const char* name;
  DirectTransport transport;
  const char* bleMac;
  uint8_t bleProto; // 1=Govee H617A, 2=ELK-BLEDOM/duoCo, 3=SwitchBot, 4=Generic, 5=Magic Lantern GRB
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
  bool connected;
};

${
  directTargetStructs.length > 0
    ? `DirectLedTargetCfg directTargets[] = {\n  ${directTargetStructs.join(",\n  ")}\n};\nconst size_t DIRECT_TARGET_COUNT = sizeof(directTargets) / sizeof(directTargets[0]);`
    : `DirectLedTargetCfg directTargets[1] = {};\nconst size_t DIRECT_TARGET_COUNT = 0;`
}

struct ProfileSwitchRule {
  const char* controlId;
  const char* trigger;
  int8_t targetProfile;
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
  int8_t brightness;
  int8_t flagVal;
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

${bleClientModule}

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

${directBleWriteBlock}

#if DIRECT_HTTP_ENABLED
  if (t.transport == DTRANS_HTTP && strlen(t.httpUrl) > 0) {
    if (WiFi.status() != WL_CONNECTED) {
      setLedHealth(LED_ERROR, "WLAN getrennt für Direkt-HTTP");
      return false;
    }
    if (strncmp(t.httpUrl, "http://", 7) != 0 && strncmp(t.httpUrl, "https://", 8) != 0) {
      setLedHealth(LED_ERROR, "Ungültiges HTTP-URL-Schema");
      return false;
    }
    HTTPClient http;
    if (!http.begin(t.httpUrl)) {
      setLedHealth(LED_ERROR, "HTTP Direkt-LED Verbindung fehlgeschlagen");
      return false;
    }
    http.setTimeout(4000);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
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

${writeRawBleHexBlock}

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
${bleHidModule}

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

bool evalRuleCondition(size_t ruleIdx, uint8_t profSnapshot) {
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
  if (r.cond == COND_PROFILE_IS) {
    return profSnapshot == r.condParam;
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
    int reps = max(1, min(6, abs((int)steps)));
    for (int r = 0; r < reps; r++) {
      Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"hotkey\\",\\"payload\\":\\"%s\\"}\\n",
                    controlId ? controlId : "", st.payload);
${useUsbKeyboard ? "      triggerHidHotkey(st.payload);" : wantsBleHid ? "      triggerBleHidHotkey(st.payload);" : ""}
    }
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_HID_TEXT) {
    Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"text\\",\\"payload\\":\\"%s\\"}\\n",
                  controlId ? controlId : "", st.payload);
${useUsbKeyboard ? "    Keyboard.print(st.payload);" : wantsBleHid ? "    triggerBleHidText(st.payload);" : ""}
    setLedHealth(LED_TX_OK);
    return;
  }
  if (st.action == DACT_HID_MEDIA) {
    int reps = max(1, min(6, abs((int)steps)));
    for (int r = 0; r < reps; r++) {
      Serial.printf("{\\"t\\":\\"macro\\",\\"control_id\\":\\"%s\\",\\"kind\\":\\"media\\",\\"payload\\":\\"%s\\"}\\n",
                    controlId ? controlId : "", st.payload);
${useUsbConsumer ? "      triggerHidMedia(st.payload);" : wantsBleHid ? "      triggerBleHidMedia(st.payload);" : ""}
    }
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
    return;
  }
  int8_t resolved = (st.targetIdx == -3) ? activeDirectTargetIdx : st.targetIdx;
  if (DIRECT_TARGET_COUNT == 0) {
    Serial.printf("[DIRECT-LED WARN] Aktion %d ignoriert: DIRECT_TARGET_COUNT=0 (kein direktes LED-Ziel angelegt).\\n", (int)st.action);
    return;
  }
  if (resolved == -2) {
    uint8_t effAct = (uint8_t)st.action;
    if (st.action == DACT_TOGGLE) {
      bool anyOn = false;
      for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) {
#if ALL_TARGETS_ONLY_CONNECTED
        if (!directTargets[k].connected) continue;
#endif
        if (directTargets[k].on) { anyOn = true; break; }
      }
      effAct = anyOn ? DACT_OFF : DACT_ON;
    }
    for (size_t k = 0; k < DIRECT_TARGET_COUNT; k++) {
#if ALL_TARGETS_ONLY_CONNECTED
      if (!directTargets[k].connected) continue;
#endif
      applyDirectStepToIndex(k, effAct, steps, st.step, st.r, st.g, st.b, st.brightness);
    }
    return;
  }
  if (resolved >= 0 && (size_t)resolved < DIRECT_TARGET_COUNT) {
    applyDirectStepToIndex((size_t)resolved, (uint8_t)st.action, steps, st.step, st.r, st.g, st.b, st.brightness);
  } else {
    Serial.printf("[DIRECT-LED WARN] Ungueltiger Zielindex %d (Anzahl=%u).\\n", (int)resolved, (unsigned)DIRECT_TARGET_COUNT);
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
${
  useUsbKeyboard
    ? `    if (strcmp(localMacroRules[i].kind, "text") == 0) Keyboard.print(localMacroRules[i].payload);
    else if (strcmp(localMacroRules[i].kind, "hotkey") == 0) triggerHidHotkey(localMacroRules[i].payload);`
    : wantsBleHid
      ? `    if (strcmp(localMacroRules[i].kind, "text") == 0) triggerBleHidText(localMacroRules[i].payload);
    else if (strcmp(localMacroRules[i].kind, "hotkey") == 0) triggerBleHidHotkey(localMacroRules[i].payload);
    else if (strcmp(localMacroRules[i].kind, "media") == 0) triggerBleHidMedia(localMacroRules[i].payload);`
      : ""
}
${useUsbConsumer ? `    else if (strcmp(localMacroRules[i].kind, "media") == 0) triggerHidMedia(localMacroRules[i].payload);` : ""}
    setLedHealth(LED_TX_OK);
  }
}

void emitMacropadTrigger(const char* controlId, const char* trigger, int steps = 1, uint8_t clickCount = 1, uint32_t durationMs = 0) {
  uint8_t profileBeforeTrigger = activeProfile;
  bool activeProfileRaw = EXECUTION_MODE_RAW_EVENTS || (profileBeforeTrigger < PROFILE_COUNT && profiles[profileBeforeTrigger].isRawMode);
  Serial.printf("{\\"t\\":\\"macropad_event\\",\\"proto\\":${SMARTHOME_PROTOCOL_VERSION},\\"mode\\":\\"%s\\",\\"controller_id\\":\\"%s\\",\\"profile\\":%u,\\"control_id\\":\\"%s\\",\\"trigger\\":\\"%s\\",\\"steps\\":%d,\\"click_count\\":%u,\\"duration_ms\\":%lu}\\n",
                activeProfileRaw ? "raw" : "mcu", CONTROLLER_ID, profileBeforeTrigger, controlId, trigger, steps, (unsigned)clickCount, (unsigned long)durationMs);

  if (activeProfileRaw) {
    // Option 2: Microcontroller forwards only raw input info (control, clicks, duration, steps).
    // All logic runs on the laptop background service / server.
#if SMARTHOME_PLUGIN_ENABLED
    if (wsReady) {
      JsonDocument doc;
      doc["t"] = "macropad_event";
      doc["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
      doc["mode"] = "raw";
      doc["controller_id"] = CONTROLLER_ID;
      doc["control_id"] = controlId;
      doc["trigger"] = trigger;
      doc["steps"] = steps;
      doc["click_count"] = clickCount;
      doc["duration_ms"] = durationMs;
      doc["profile_index"] = profileBeforeTrigger;
      String out;
      serializeJson(doc, out);
      Serial.printf("[SmartHome-WS TX] %s\\n", out.c_str());
      ws.sendTXT(out);
    }
#endif
    setLedHealth(LED_TX_OK);
    return;
  }

  if (strcmp(trigger, "release") == 0 || strcmp(trigger, "enc_release") == 0) {
    cancelScheduledTasksForControl(controlId);
  }

  bool anyUnifiedMatched = false;
  bool needsSmartHome = false;
  for (size_t i = 0; i < UNIFIED_RULE_COUNT; i++) {
    UnifiedRule& r = unifiedRules[i];
    if (strcmp(r.controlId, controlId) != 0 || strcmp(r.trigger, trigger) != 0) continue;
    if (r.profileFilter >= 0 && r.profileFilter != (int8_t)profileBeforeTrigger) continue;
    if (!evalRuleCondition(i, profileBeforeTrigger)) continue;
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

  if (!anyUnifiedMatched) {
    bool profileSwitched = false;
    for (size_t i = 0; i < PROFILE_SWITCH_COUNT; i++) {
      if (strcmp(profileSwitchRules[i].controlId, controlId) == 0 && strcmp(profileSwitchRules[i].trigger, trigger) == 0) {
        switchProfile(profileSwitchRules[i].targetProfile);
        profileSwitched = true;
        break;
      }
    }
    if (!profileSwitched && profiles[profileBeforeTrigger].mode == PMODE_MACRO) {
      executeLocalMacro(controlId, trigger);
    } else if (!profileSwitched) {
      for (size_t i = 0; i < DIRECT_ACTION_COUNT; i++) {
        DirectActionRule& rule = directActionRules[i];
        if (strcmp(rule.controlId, controlId) != 0 || strcmp(rule.trigger, trigger) != 0) continue;
        if (rule.profileFilter >= 0 && rule.profileFilter != (int8_t)profileBeforeTrigger) continue;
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
  }

  Serial.printf("[TRIGGER] ctrl=%s trig=%s prof=%u unified=%s needsSH=%s wsReady=%s\\n",
                controlId, trigger, profileBeforeTrigger,
                anyUnifiedMatched ? "ja" : "nein",
                needsSmartHome ? "ja" : "nein",
                ${pluginEnabled ? '(wsReady ? "ja" : "nein")' : '"aus"'});

#if SMARTHOME_PLUGIN_ENABLED
  if (wsReady) {
    JsonDocument doc;
    doc["t"] = "macropad_event";
    doc["proto"] = ${SMARTHOME_PROTOCOL_VERSION};
    doc["mode"] = "mcu";
    doc["controller_id"] = CONTROLLER_ID;
    doc["control_id"] = controlId;
    doc["trigger"] = trigger;
    doc["steps"] = steps;
    doc["click_count"] = clickCount;
    doc["duration_ms"] = durationMs;
    doc["profile_index"] = profileBeforeTrigger;
    String out;
    serializeJson(doc, out);
    Serial.printf("[SmartHome-WS TX] %s\\n", out.c_str());
    ws.sendTXT(out);
  } else if (needsSmartHome || (!anyUnifiedMatched && strcmp(trigger, "press") != 0 && strcmp(trigger, "release") != 0 && strcmp(trigger, "enc_release") != 0)) {
    Serial.printf("[SmartHome-WS WARN] Ereignis nicht gesendet (wsReady=false, wifi=%d, pending=%s)\\n",
                  (int)WiFi.status(), wsPendingApproval ? "ja" : "nein");
    setLedHealth(LED_ERROR, "SmartHome-WebSocket nicht verbunden");
  }
#else
  (void)needsSmartHome;
#endif
}

${protocolV2WsModule}
${serialInfoModule}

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
      emitMacropadTrigger(b.id, "press", 1, 1, 0);
      if (!b.hasMultiClick && !b.hasHoldOrLong) {
        emitMacropadTrigger(b.id, "click", 1, 1, 0);
      }
    } else {
      uint32_t heldMs = now - b.pressStartMs;
      b.lastPressDurMs = heldMs;
      uint8_t pendingClicks = b.longFired ? 1 : (b.clickCount + 1);
      emitMacropadTrigger(b.id, "release", 1, pendingClicks, heldMs);
      if (!b.longFired) {
        if (!b.hasMultiClick) {
          if (b.hasShortPress) emitMacropadTrigger(b.id, "short_press", 1, 1, heldMs);
          if (b.hasHoldOrLong) emitMacropadTrigger(b.id, "click", 1, 1, heldMs);
        } else {
          b.clickCount++;
          b.lastReleaseMs = now;
          if (!b.hasTripleClick && b.clickCount == 2) {
            emitMacropadTrigger(b.id, "double_click", 1, 2, heldMs);
            b.clickCount = 0;
          } else if (b.hasTripleClick && b.clickCount >= 3) {
            emitMacropadTrigger(b.id, "triple_click", 1, b.clickCount, heldMs);
            b.clickCount = 0;
          }
        }
      }
    }
  }
  if (b.stable && !b.longFired && (now - b.pressStartMs) >= b.holdMs) {
    uint32_t heldMs = now - b.pressStartMs;
    b.longFired = true;
    b.clickCount = 0;
    b.lastRepeatMs = now;
    emitMacropadTrigger(b.id, "long_press", 1, 1, heldMs);
    emitMacropadTrigger(b.id, "hold_repeat", 1, 1, heldMs);
  } else if (b.stable && b.longFired && (now - b.lastRepeatMs) >= b.repeatMs) {
    b.lastRepeatMs = now;
    emitMacropadTrigger(b.id, "hold_repeat", 1, 1, now - b.pressStartMs);
  }
  uint16_t activeWinMs = (b.clickCount >= 2 && b.tripleClickMs > b.doubleClickMs) ? b.tripleClickMs : b.doubleClickMs;
  if (b.hasMultiClick && !b.stable && b.clickCount > 0 && (now - b.lastReleaseMs) >= activeWinMs) {
    uint32_t durMs = b.lastPressDurMs;
    if (b.clickCount >= 3) {
      emitMacropadTrigger(b.id, "triple_click", 1, b.clickCount, durMs);
    } else if (b.clickCount == 2) {
      emitMacropadTrigger(b.id, "double_click", 1, 2, durMs);
    } else {
      if (b.hasShortPress) emitMacropadTrigger(b.id, "short_press", 1, 1, durMs);
      emitMacropadTrigger(b.id, "click", 1, 1, durMs);
    }
    b.clickCount = 0;
  }
}

void setup() {
  Serial.begin(115200);
#if SERVICE_AUTH_ENABLED
  sendServiceAuthFrame(millis());
#endif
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
    }${neoTargets.length > 0 ? ` else if (directTargets[i].transport == DTRANS_NEOPIXEL && directTargets[i].neoPin >= 0) {\n      Adafruit_NeoPixel strip(directTargets[i].neoCount, directTargets[i].neoPin, NEO_GRB + NEO_KHZ800);\n      strip.begin();\n      strip.show();\n    }` : ""}
  }
${useUsbKeyboard || useUsbConsumer ? "  USB.begin();" : ""}
${useUsbKeyboard ? "  Keyboard.begin();" : ""}
${useUsbConsumer ? "  ConsumerControl.begin();" : ""}
${useBleDevice ? "  BLEDevice::init(CONTROLLER_NAME);" : ""}
${wantsBleHid ? "  startBleHidService();" : ""}
${useDirectBle ? "  initPairedBleTargets();" : ""}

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
    ? `  Serial.printf("\\n[BOOT] %s (%s) | Profil=%u (%s) | SSID=%s\\n",
                CONTROLLER_NAME, CONTROLLER_ID, activeProfile, profiles[activeProfile].name, WIFI_SSID);
  if (strlen(WIFI_PASS) == 0) {
    Serial.println("[WiFi WARNUNG] WIFI_PASS ist leer!");
  }
  setLedHealth(LED_CONNECTING);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint32_t waitStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - waitStart < 15000) {
    refreshStatusLeds(millis());
    delay(150);
  }
  if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("[WiFi FEHLER] Status=%d nach 15s (MAC=%s)\\n", (int)WiFi.status(), WiFi.macAddress().c_str());
    setLedHealth(LED_ERROR, "WLAN-Verbindung fehlgeschlagen");
  } else {
    Serial.printf("[WiFi] Verbunden! IP=%s, MAC=%s, RSSI=%d dBm\\n",
                  WiFi.localIP().toString().c_str(), WiFi.macAddress().c_str(), WiFi.RSSI());
    setLedHealth(${pluginEnabled ? "LED_CONNECTING" : "LED_OK"});
  }`
    : "  setLedHealth(LED_OK);"
}
#if SMARTHOME_PLUGIN_ENABLED
  {
    String compiledToken = String(DEVICE_TOKEN);
    compiledToken.trim();
    if (compiledToken == "DEVICE_ID.SECRET_HIER_EINSETZEN") compiledToken = "";
    String initialToken = compiledToken;
    const char* tokSrc = compiledToken.length() > 0 ? "DEVICE_TOKEN" : "kein";
${
  supportsPrefs
    ? `    Preferences shPrefs;
    if (shPrefs.begin("smarthome", false)) {
      String savedTok = shPrefs.getString("token", "");
      String savedFlashedTok = shPrefs.getString("flashed_tok", "");
      savedTok.trim();
      savedFlashedTok.trim();
      if (compiledToken.length() > 0 && compiledToken != savedFlashedTok) {
        // Firmware was explicitly flashed with a new DEVICE_TOKEN -> replace any stale NVS token
        initialToken = compiledToken;
        shPrefs.putString("token", compiledToken);
        shPrefs.putString("flashed_tok", compiledToken);
        tokSrc = savedTok.length() > 0 ? "DEVICE_TOKEN (altes NVS-Token aktualisiert)" : "DEVICE_TOKEN";
      } else if (savedTok.length() > 0) {
        initialToken = savedTok;
        tokSrc = "NVS-Preferences (Befehl CLEAR_TOKEN zum Loeschen)";
      }
      shPrefs.end();
    }`
    : ""
}
    wsActiveToken = initialToken;
    int dotPos = wsActiveToken.indexOf('.');
    String tokPrefix = dotPos > 0 ? wsActiveToken.substring(0, dotPos) : String(wsActiveToken.length() > 0 ? "gesetzt" : "leer");
    Serial.printf("[SmartHome-AUTH] Token-Quelle=%s, Device-Prefix=%s, Len=%u\\n",
                  tokSrc, tokPrefix.c_str(), (unsigned)wsActiveToken.length());
    ws.onEvent(onWsEvent);
    if (wsActiveToken.length() > 0) {
      wsAuthHeader = String("Authorization: Bearer ") + wsActiveToken;
      ws.setExtraHeaders(wsAuthHeader.c_str());
    }
    ws.setReconnectInterval(3000);
    ws.enableHeartbeat(15000, 3000, 2);
    Serial.printf("[SmartHome-WS] Verbinde mit %s://%s:%u/ws/device ...\\n",
                  SH_USE_TLS ? "wss" : "ws", SH_HOST, SH_PORT);
    if (SH_USE_TLS) {
      // Standard-TLS-Verifikation aktiv (ohne setInsecure)
      ws.beginSSL(SH_HOST, SH_PORT, "/ws/device");
    } else {
      ws.begin(SH_HOST, SH_PORT, "/ws/device");
    }
  }
#endif
}

void loop() {
  uint32_t now = millis();
${
  useWifi
    ? `  if (WiFi.status() != WL_CONNECTED && (uint32_t)(now - lastWifiRetryMs) >= 10000UL) {
    lastWifiRetryMs = now;
    WiFi.reconnect();
  }`
    : ""
}
#if SMARTHOME_PLUGIN_ENABLED
  if (WiFi.status() == WL_CONNECTED && !wsRejectedByServer) {
    ws.loop();
    maintainSmartHomeWs(now);
  }
#endif
  pollMacropadSerial();
  maintainServiceAuth(now);
  processScheduledTasks(now);
  refreshStatusLeds(now);
${useBleDevice ? "  maintainBleConnections(now);" : ""}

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
      if ((now - enc.swChangeMs) >= enc.debounceMs && swPressed != enc.swStable) {
        enc.swStable = swPressed;
        if (enc.swStable) {
          enc.swPressMs = now;
          enc.swRepeatMs = now;
          enc.swLongFired = false;
          if (!enc.hasMultiClick && !enc.hasHoldOrLong) {
            emitMacropadTrigger(enc.id, "enc_press", 1, 1, 0);
          }
        } else {
          uint32_t encHeldMs = now - enc.swPressMs;
          enc.swLastPressDurMs = encHeldMs;
          uint8_t encPending = enc.swLongFired ? 1 : (enc.swClicks + 1);
          emitMacropadTrigger(enc.id, "enc_release", 1, encPending, encHeldMs);
          if (!enc.swLongFired) {
            if (!enc.hasMultiClick) {
              if (enc.hasHoldOrLong) emitMacropadTrigger(enc.id, "enc_press", 1, 1, encHeldMs);
            } else {
              enc.swClicks++;
              enc.swReleaseMs = now;
              if (!enc.hasTripleClick && enc.swClicks == 2) {
                emitMacropadTrigger(enc.id, "enc_double", 1, 2, encHeldMs);
                enc.swClicks = 0;
              } else if (enc.hasTripleClick && enc.swClicks >= 3) {
                emitMacropadTrigger(enc.id, "enc_triple", 1, enc.swClicks, encHeldMs);
                enc.swClicks = 0;
              }
            }
          }
        }
      }
      if (enc.swStable && !enc.swLongFired && (now - enc.swPressMs) >= enc.holdMs) {
        uint32_t encHeldMs = now - enc.swPressMs;
        enc.swLongFired = true;
        enc.swClicks = 0;
        enc.swRepeatMs = now;
        emitMacropadTrigger(enc.id, "enc_long", 1, 1, encHeldMs);
        emitMacropadTrigger(enc.id, "enc_hold_repeat", 1, 1, encHeldMs);
      } else if (enc.swStable && enc.swLongFired && (now - enc.swRepeatMs) >= enc.repeatMs) {
        enc.swRepeatMs = now;
        emitMacropadTrigger(enc.id, "enc_hold_repeat", 1, 1, now - enc.swPressMs);
      }
      uint16_t encWinMs = (enc.swClicks >= 2 && enc.tripleClickMs > enc.doubleClickMs) ? enc.tripleClickMs : enc.doubleClickMs;
      if (enc.hasMultiClick && !enc.swStable && enc.swClicks > 0 && (now - enc.swReleaseMs) >= encWinMs) {
        const char* trig = enc.swClicks >= 3 ? "enc_triple" : enc.swClicks == 2 ? "enc_double" : "enc_press";
        emitMacropadTrigger(enc.id, trig, 1, enc.swClicks, enc.swLastPressDurMs);
        enc.swClicks = 0;
      }
    }
  }
}
`;

  const requiredLibraries = extractRequiredArduinoLibraries(rawBody);
  const { headerNotes, guards } = buildLibraryGuardsBlock(requiredLibraries, useBleDevice);

  const sketchIno = `/*
 * SmartHome Macropad Firmware (Modular generiert durch Macropad Studio)
 * Controller: ${cEscape(controller.name)} (${cEscape(controller.id)})
 * Board: ${cEscape(opts.board?.name || controller.board_id)} (${chip.toUpperCase()})
 * Verdrahtung: ${controller.wiring_mode === "matrix" ? "Schalter-Matrix" : "Direkte GPIO-Pins"}
 * Protokoll: SmartHome v${SMARTHOME_PROTOCOL_VERSION}
 * Profile: ${profiles.map((p) => p.name).join(" | ")}
 * Gebündelte Module: ${includedModules.join(", ") || "Basis-Macropad"}
${headerNotes}
 */
#include <Arduino.h>
${guards}
${rawBody}`;

  const libs: string[] = [];
  if (pluginEnabled) {
    libs.push("  bblanchon/ArduinoJson@^7.0.0", "  links2004/WebSockets@^2.6.1");
  }
  if (useNeoPixel) {
    libs.push("  adafruit/Adafruit NeoPixel@^1.12.3");
  }

  const envName = hal.platformioBoard;
  const platformioIni = `[env:${envName}]
platform = ${hal.platformioPlatform}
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
    proto: SMARTHOME_PROTOCOL_VERSION,
  })}`;

  const files: Record<string, string> = {
    "macropad.ino": sketchIno,
    "hal_config.h": halConfigHeader,
    "ble_drivers.h": [bleClientModule, directBleWriteBlock, writeRawBleHexBlock, bleHidModule].filter(Boolean).join("\n\n"),
    "protocol_v2.h": [protocolV2WsModule, serialInfoModule].filter(Boolean).join("\n\n"),
    "platformio.ini": platformioIni,
  };

  const result: ModularFirmwareOutput = {
    files,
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
    requiredLibraries,
    requiredCore: hal.requiredCore,
    bleHidEnabled: wantsBleHid,
    protocolVersion: SMARTHOME_PROTOCOL_VERSION,
  };

  Object.defineProperty(result, FIRMWARE_BUILD_CONTEXT_SYMBOL, {
    value: { controller, opts } satisfies FirmwareBuildContext,
    enumerable: false,
    configurable: true,
  });

  return result;
}
