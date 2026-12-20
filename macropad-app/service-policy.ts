import type {
  EncoderFunctionKind,
  MacropadBinding,
  MacropadControl,
  MacropadController,
  MacropadProfileExecutionMode,
} from "../server/macropad.js";

export type EncoderPresetId =
  | "bright_color_toggle"
  | "bright_toggle"
  | "volume"
  | "media"
  | "app_volume"
  | "scroll";

export interface EncoderPresetDef {
  id: EncoderPresetId;
  label: string;
  description: string;
  group: "led" | "pc" | "service";
  requiresService: boolean;
}

export const ENCODER_PRESETS: EncoderPresetDef[] = [
  {
    id: "bright_color_toggle",
    label: "Helligkeit ↔ Farbe wechseln",
    description: "Drücken wechselt Modus · Drehen ändert Helligkeit oder Farbe",
    group: "led",
    requiresService: false,
  },
  {
    id: "bright_toggle",
    label: "Helligkeit & An/Aus",
    description: "Drücken schaltet LED um · Drehen regelt Helligkeit",
    group: "led",
    requiresService: false,
  },
  {
    id: "volume",
    label: "PC-Lautstärke (+ / − / Stumm)",
    description: "Drehen ändert Lautstärke · Drücken schaltet stumm",
    group: "pc",
    requiresService: false,
  },
  {
    id: "media",
    label: "Mediensteuerung",
    description: "Drehen: Nächster/Zurück · Drücken: Play/Pause",
    group: "pc",
    requiresService: false,
  },
  {
    id: "app_volume",
    label: "App-Lautstärke (z. B. Spotify)",
    description: "Steuert nur eine bestimmte App über den Hintergrundservice",
    group: "service",
    requiresService: true,
  },
  {
    id: "scroll",
    label: "Scrollen (Hoch / Runter)",
    description: "Sendet Scroll- bzw. Pfeiltasten an das aktive Fenster",
    group: "pc",
    requiresService: false,
  },
];

const SERVICE_REQUIRED_ACTIONS = new Map<string, string>([
  ["app_volume", "App-spezifische Lautstärke benötigt den Laptop-Hintergrundservice."],
  ["program", "Programme oder URLs auf dem PC starten benötigt den Laptop-Hintergrundservice."],
  ["open_app", "Programme auf dem PC starten benötigt den Laptop-Hintergrundservice."],
  ["system_action", "PC-Systembefehle benötigen den Laptop-Hintergrundservice."],
]);

const SERVICE_REQUIRED_ENCODER_FNS = new Map<string, string>([
  ["app_volume", "App-spezifische Drehgeber-Lautstärke benötigt den Laptop-Hintergrundservice."],
]);

export function requiresBackgroundServiceForAction(
  action?: string | null,
  encoderFn?: string | null,
): { required: boolean; reason: string | null } {
  const act = String(action || "").trim();
  const enc = String(encoderFn || "").trim();
  if (act && SERVICE_REQUIRED_ACTIONS.has(act)) {
    return { required: true, reason: SERVICE_REQUIRED_ACTIONS.get(act) || null };
  }
  if (enc && SERVICE_REQUIRED_ENCODER_FNS.has(enc)) {
    return { required: true, reason: SERVICE_REQUIRED_ENCODER_FNS.get(enc) || null };
  }
  if (act === "encoder_function" && enc === "app_volume") {
    return { required: true, reason: SERVICE_REQUIRED_ENCODER_FNS.get("app_volume") || null };
  }
  return { required: false, reason: null };
}

export function resolveEffectiveProfileExecutionMode(
  ctrl: Pick<MacropadController, "execution_mode" | "profiles">,
  profileIndex: number,
): MacropadProfileExecutionMode {
  const profiles = Array.isArray(ctrl.profiles) ? ctrl.profiles : [];
  const prof = profiles[profileIndex] || profiles.find((p) => p.index === profileIndex);
  if (
    prof?.execution_mode === "mcu_local" ||
    prof?.execution_mode === "server_direct" ||
    prof?.execution_mode === "raw_events"
  ) {
    return prof.execution_mode;
  }
  if (ctrl.execution_mode === "raw_events") return "raw_events";
  return prof?.mode === "macro" ? "raw_events" : "mcu_local";
}

export function needsServicePromptForProfile(
  ctrl: Pick<MacropadController, "execution_mode" | "profiles">,
  profileIndex: number,
  action?: string | null,
  encoderFn?: string | null,
  serviceRunning = true,
): { showPrompt: boolean; reason: string | null; targetMode: MacropadProfileExecutionMode } {
  const check = requiresBackgroundServiceForAction(action, encoderFn);
  if (!check.required) {
    return { showPrompt: false, reason: null, targetMode: resolveEffectiveProfileExecutionMode(ctrl, profileIndex) };
  }
  const currentMode = resolveEffectiveProfileExecutionMode(ctrl, profileIndex);
  if (currentMode !== "raw_events" || !serviceRunning) {
    const reason =
      currentMode !== "raw_events"
        ? `${check.reason} Dieses Profil nutzt aktuell „${currentMode === "server_direct" ? "Direkt zum Server" : "Code auf Microcontroller (Option 1)"}“.`
        : `${check.reason} Der Hintergrundservice ist aktuell pausiert.`;
    return { showPrompt: true, reason, targetMode: "raw_events" };
  }
  return { showPrompt: false, reason: null, targetMode: currentMode };
}

export function applyEncoderPresetToControl(
  ctrl: MacropadControl,
  profileIndex: number,
  presetId: EncoderPresetId,
  opts: { directTargetId?: string | null; appName?: string; step?: number } = {},
): MacropadBinding[] {
  const existingOtherProfiles = (ctrl.bindings || []).filter(
    (b) => (b.profile_index ?? 0) !== profileIndex,
  );
  const directTargetId = opts.directTargetId ?? null;
  const appName = String(opts.appName || "Spotify").trim() || "Spotify";
  const step = Math.max(1, Math.min(25, Number(opts.step) || 5));
  const prefix = `b_${ctrl.id}_p${profileIndex}`;

  let nextBindings: MacropadBinding[] = [];

  if (presetId === "bright_color_toggle") {
    nextBindings = [
      {
        id: `${prefix}_cw`,
        trigger: "cw",
        action: "mode_step",
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        step,
        profile_index: profileIndex,
      },
      {
        id: `${prefix}_ccw`,
        trigger: "ccw",
        action: "mode_step",
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        step: -step,
        profile_index: profileIndex,
      },
      {
        id: `${prefix}_pr`,
        trigger: "enc_press",
        action: "cycle_mode",
        modes: ["brightness", "hue"],
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        profile_index: profileIndex,
      },
    ];
  } else if (presetId === "bright_toggle") {
    nextBindings = [
      {
        id: `${prefix}_cw`,
        trigger: "cw",
        action: "step_brightness",
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        step,
        profile_index: profileIndex,
      },
      {
        id: `${prefix}_ccw`,
        trigger: "ccw",
        action: "step_brightness",
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        step: -step,
        profile_index: profileIndex,
      },
      {
        id: `${prefix}_pr`,
        trigger: "enc_press",
        action: "toggle",
        target_kind: "direct_led",
        direct_target_id: directTargetId,
        profile_index: profileIndex,
      },
    ];
  } else {
    const fnMap: Record<"volume" | "media" | "app_volume" | "scroll", { fn: EncoderFunctionKind; press: "mute" | "play_pause" | "none" }> = {
      volume: { fn: "pc_volume", press: "mute" },
      media: { fn: "pc_media", press: "play_pause" },
      app_volume: { fn: "app_volume", press: "mute" },
      scroll: { fn: "pc_scroll", press: "none" },
    };
    const spec = fnMap[presetId] || fnMap.volume;
    nextBindings = [
      {
        id: `${prefix}_cw`,
        trigger: "cw",
        action: "encoder_function",
        target_kind: "hid",
        profile_index: profileIndex,
        encoder_config: {
          fn: spec.fn,
          step,
          press_action: spec.press,
          ...(spec.fn === "app_volume" ? { app_name: appName } : {}),
          ...(spec.fn === "pc_scroll" ? { scroll_mode: "arrows_ud" } : {}),
        },
      },
    ];
  }

  return [...existingOtherProfiles, ...nextBindings];
}

export function detectEncoderPreset(
  ctrl: MacropadControl,
  profileIndex: number,
): EncoderPresetId | "custom" {
  const list = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) === profileIndex);
  if (!list.length) return "custom";
  const encFn = list.find((b) => b.action === "encoder_function")?.encoder_config?.fn;
  if (encFn === "pc_volume") return "volume";
  if (encFn === "pc_media") return "media";
  if (encFn === "app_volume") return "app_volume";
  if (encFn === "pc_scroll") return "scroll";
  const hasModeStep = list.some((b) => b.action === "mode_step");
  const hasCycleMode = list.some((b) => b.action === "cycle_mode");
  if (hasModeStep && hasCycleMode) return "bright_color_toggle";
  const hasBright = list.some((b) => b.action === "step_brightness");
  const hasToggle = list.some((b) => b.action === "toggle");
  if (hasBright && hasToggle) return "bright_toggle";
  return "custom";
}

export interface WindowsTrayScriptOptions {
  tooltip?: string;
  openServiceLabel?: string;
  openStudioLabel?: string;
  toggleServiceLabel?: string;
  exitLabel?: string;
}

/**
 * Generates a self-contained PowerShell script using Windows Forms NotifyIcon
 * (zero external npm binaries required on Windows 11).
 *
 * Events are emitted as single-line ASCII tokens to stdout:
 *   OPEN_SERVICE | OPEN_STUDIO | TOGGLE_SERVICE | EXIT_APP
 */
export function buildWindowsTrayScript(opts: WindowsTrayScriptOptions = {}): string {
  const escPs = (value: string) =>
    String(value)
      .replace(/[\r\n\t\0]/g, " ")
      .replace(/'/g, "''")
      .slice(0, 80);

  const tooltip = escPs(opts.tooltip || "Macropad Studio Service");
  const openServiceLabel = escPs(opts.openServiceLabel || "Macropad Schnellmenue oeffnen");
  const openStudioLabel = escPs(opts.openStudioLabel || "Macropad Studio oeffnen");
  const toggleServiceLabel = escPs(opts.toggleServiceLabel || "Hintergrundservice umschalten");
  const exitLabel = escPs(opts.exitLabel || "Beenden");

  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "",
    "$bmp = New-Object System.Drawing.Bitmap 32, 32",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.SmoothingMode = 'AntiAlias'",
    "$bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 15, 118, 110))",
    "$fg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 255, 255))",
    "$g.FillRectangle($bg, 2, 2, 28, 28)",
    "$g.FillRectangle($fg, 6, 7, 5, 5)",
    "$g.FillRectangle($fg, 13, 7, 5, 5)",
    "$g.FillRectangle($fg, 20, 7, 5, 5)",
    "$g.FillRectangle($fg, 6, 15, 5, 5)",
    "$g.FillRectangle($fg, 13, 15, 5, 5)",
    "$g.FillEllipse($fg, 20, 15, 6, 6)",
    "$g.FillRectangle($fg, 6, 22, 19, 3)",
    "$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())",
    "",
    "$tray = New-Object System.Windows.Forms.NotifyIcon",
    "$tray.Icon = $icon",
    `$tray.Text = '${tooltip}'`,
    "$tray.Visible = $true",
    "",
    "$menu = New-Object System.Windows.Forms.ContextMenuStrip",
    `$mQuick = $menu.Items.Add('${openServiceLabel}')`,
    "$mQuick.Font = New-Object System.Drawing.Font($mQuick.Font, [System.Drawing.FontStyle]::Bold)",
    "$mQuick.Add_Click({ [Console]::WriteLine('OPEN_SERVICE'); [Console]::Out.Flush() })",
    "",
    `$mStudio = $menu.Items.Add('${openStudioLabel}')`,
    "$mStudio.Add_Click({ [Console]::WriteLine('OPEN_STUDIO'); [Console]::Out.Flush() })",
    "",
    `$mToggle = $menu.Items.Add('${toggleServiceLabel}')`,
    "$mToggle.Add_Click({ [Console]::WriteLine('TOGGLE_SERVICE'); [Console]::Out.Flush() })",
    "",
    "[void]$menu.Items.Add('-')",
    `$mExit = $menu.Items.Add('${exitLabel}')`,
    "$mExit.Add_Click({",
    "  $tray.Visible = $false",
    "  [Console]::WriteLine('EXIT_APP')",
    "  [Console]::Out.Flush()",
    "  [System.Windows.Forms.Application]::Exit()",
    "})",
    "",
    "$tray.ContextMenuStrip = $menu",
    "$tray.Add_MouseClick({",
    "  param($sender, $e)",
    "  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {",
    "    [Console]::WriteLine('OPEN_SERVICE')",
    "    [Console]::Out.Flush()",
    "  }",
    "})",
    "",
    "[Console]::WriteLine('TRAY_READY')",
    "[Console]::Out.Flush()",
    "[System.Windows.Forms.Application]::Run()",
    "$tray.Visible = $false",
    "$tray.Dispose()",
    "$g.Dispose()",
    "$bmp.Dispose()",
    "$bg.Dispose()",
    "$fg.Dispose()",
  ].join("\n");
}
