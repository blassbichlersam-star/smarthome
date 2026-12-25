import crypto from "node:crypto";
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

  const tooltip = escPs(opts.tooltip || "Macropad Studio");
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
    `$mService = $menu.Items.Add('${openServiceLabel}')`,
    "$mService.Font = New-Object System.Drawing.Font($mService.Font, [System.Drawing.FontStyle]::Bold)",
    "$mService.Add_Click({ [Console]::WriteLine('OPEN_SERVICE'); [Console]::Out.Flush() })",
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

/**
 * Verifies a service auth key sent by a plugged-in macropad using constant-time
 * comparison. Returns false for empty, whitespace-only, or mismatched keys.
 */
export function verifyServiceAuthKey(provided: unknown, expected: unknown): boolean {
  const p = String(provided ?? "").trim();
  const e = String(expected ?? "").trim();
  if (!p || !e) return false;
  const pBuf = Buffer.from(p, "utf8");
  const eBuf = Buffer.from(e, "utf8");
  if (pBuf.length !== eBuf.length) return false;
  return crypto.timingSafeEqual(pBuf, eBuf);
}

/**
 * Generates a Windows PowerShell 5.1-compatible USB-Serial bridge script.
 * Strictly avoids PowerShell 7+ operators (like `??` or `?.`) so it runs
 * reliably on stock Windows 10 and Windows 11.
 */
export function buildWindowsSerialBridgeScript(): string {
  return `
param([string]$PortName, [string]$SmartHomeUrl = "", [string]$PluginKey = "", [string]$RequireAuth = "0", [string]$DtrMode = "auto")
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinKeySender {
  [DllImport("user32.dll")]
  public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public const uint KEYEVENTF_KEYUP = 0x0002;
}
"@

function Resolve-Vk([string]$tok) {
  $u = $tok.Trim().ToUpperInvariant()
  switch ($u) {
    "CTRL" { return 0x11 } "CONTROL" { return 0x11 } "STRG" { return 0x11 }
    "SHIFT" { return 0x10 }
    "ALT" { return 0x12 }
    "GUI" { return 0x5B } "WIN" { return 0x5B } "CMD" { return 0x5B }
    "ENTER" { return 0x0D } "RETURN" { return 0x0D }
    "TAB" { return 0x09 }
    "ESC" { return 0x1B } "ESCAPE" { return 0x1B }
    "SPACE" { return 0x20 }
    "BACKSPACE" { return 0x08 }
    "DELETE" { return 0x2E } "DEL" { return 0x2E }
    "INSERT" { return 0x2D } "INS" { return 0x2D }
    "HOME" { return 0x24 } "POS1" { return 0x24 }
    "END" { return 0x23 } "ENDE" { return 0x23 }
    "PAGEUP" { return 0x21 } "PGUP" { return 0x21 }
    "PAGEDOWN" { return 0x22 } "PGDN" { return 0x22 }
    "UP" { return 0x26 } "DOWN" { return 0x28 } "LEFT" { return 0x25 } "RIGHT" { return 0x27 }
  }
  if ($u -match '^F(\\d{1,2})$') {
    $n = [int]$Matches[1]
    if ($n -ge 1 -and $n -le 24) { return (0x6F + $n) }
  }
  if ($u.Length -eq 1) {
    $ch = [int][char]$u[0]
    if (($ch -ge 65 -and $ch -le 90) -or ($ch -ge 48 -and $ch -le 57)) { return $ch }
  }
  return 0
}

function Send-HotkeyCombo([string]$combo) {
  $parts = $combo -split '\\+' | Where-Object { $_.Trim() -ne '' }
  $vks = @()
  foreach ($p in $parts) {
    $vk = Resolve-Vk $p
    if ($vk -gt 0) { $vks += [byte]$vk }
  }
  foreach ($vk in $vks) { [WinKeySender]::keybd_event($vk, 0, 0, [UIntPtr]::Zero) }
  Start-Sleep -Milliseconds 20
  for ($i = $vks.Count - 1; $i -ge 0; $i--) {
    [WinKeySender]::keybd_event($vks[$i], 0, [WinKeySender]::KEYEVENTF_KEYUP, [UIntPtr]::Zero)
  }
}

function Send-Media([string]$cmd) {
  $vk = switch ($cmd) {
    "play_pause" { 0xB3 }
    "next" { 0xB0 }
    "prev" { 0xB1 }
    "vol_up" { 0xAF }
    "vol_down" { 0xAE }
    "mute" { 0xAD }
    default { 0 }
  }
  if ($vk -gt 0) {
    [WinKeySender]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 15
    [WinKeySender]::keybd_event([byte]$vk, 0, [WinKeySender]::KEYEVENTF_KEYUP, [UIntPtr]::Zero)
  }
}

function Send-PlainText([string]$txt) {
  if ([string]::IsNullOrEmpty($txt)) { return }
  $escaped = ($txt -replace '([+^%~(){}\\[\\]])', '{$1}')
  [System.Windows.Forms.SendKeys]::SendWait($escaped)
}

function Test-NativeUsbCdcPort([string]$port) {
  try {
    $escaped = $port.Replace("'", "''")
    $devs = Get-CimInstance -ClassName Win32_PnPEntity -Filter ("Name LIKE '%(" + $escaped + ")%'") -ErrorAction SilentlyContinue
    foreach ($d in $devs) {
      $pnp = [string]$d.PNPDeviceID
      if ($pnp -match 'VID_303A') { return $true }
    }
  } catch {}
  return $false
}

function Emit-BridgeDiag([int]$lines, [bool]$dtr, [int]$authSeen) {
  $dtrVal = "0"
  if ($dtr) { $dtrVal = "1" }
  Write-Output ("BRIDGE_DIAG:lines=" + $lines + ";dtr=" + $dtrVal + ";auth_seen=" + $authSeen)
  [Console]::Out.Flush()
}

$authRequired = ($RequireAuth -eq "1")
$authVerified = -not $authRequired
$stdinTask = $null
try {
  $stdinTask = [Console]::In.ReadLineAsync()
} catch {
  $stdinTask = $null
}

$enableDtr = $false
if ($DtrMode -eq "on") {
  $enableDtr = $true
} elseif ($DtrMode -eq "off") {
  $enableDtr = $false
} else {
  $enableDtr = Test-NativeUsbCdcPort $PortName
}

$sp = New-Object System.IO.Ports.SerialPort($PortName, 115200, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)
$sp.DtrEnable = $enableDtr
$sp.RtsEnable = $false
$sp.ReadTimeout = 200
$sp.NewLine = "\`n"
$sp.Open()
$dtrFlag = "0"
if ($sp.DtrEnable) { $dtrFlag = "1" }
Write-Output ("BRIDGE_READY:" + $PortName + "|dtr=" + $dtrFlag)
[Console]::Out.Flush()

$linesSeen = 0
$authSeen = 0
$dtrRetried = $false
$startedAt = [DateTime]::UtcNow
$lastDiagAt = $startedAt

try {
  while ($sp.IsOpen) {
    if ($null -ne $stdinTask -and $stdinTask.IsCompleted) {
      $cmdLine = $null
      try {
        $cmdLine = $stdinTask.Result
      } catch {
        $cmdLine = $null
      }
      if ($null -ne $cmdLine) {
        $cmdTrim = $cmdLine.Trim()
        if ($cmdTrim -eq "SERVICE_AUTH_OK") {
          $authVerified = $true
          try { $sp.WriteLine("SERVICE_AUTH_OK") } catch {}
        } elseif ($cmdTrim -eq "SERVICE_AUTH_FAIL") {
          $authVerified = $false
          try { $sp.WriteLine("SERVICE_AUTH_FAIL") } catch {}
        } elseif ($cmdTrim -eq "SERVICE_AUTH_RESET") {
          $authVerified = -not $authRequired
          try { $sp.WriteLine("SERVICE_AUTH_RESET") } catch {}
        }
        try {
          $stdinTask = [Console]::In.ReadLineAsync()
        } catch {
          $stdinTask = $null
        }
      } else {
        $stdinTask = $null
      }
    }
    $nowUtc = [DateTime]::UtcNow
    if ($authRequired -and -not $authVerified) {
      if ($linesSeen -eq 0 -and -not $dtrRetried -and -not $sp.DtrEnable -and (($nowUtc - $startedAt).TotalSeconds -ge 4)) {
        try {
          $sp.DtrEnable = $true
          $dtrRetried = $true
          Emit-BridgeDiag $linesSeen $sp.DtrEnable $authSeen
          $lastDiagAt = $nowUtc
        } catch {}
      } elseif (($nowUtc - $lastDiagAt).TotalSeconds -ge 3) {
        Emit-BridgeDiag $linesSeen $sp.DtrEnable $authSeen
        $lastDiagAt = $nowUtc
      }
    }
    try {
      $rawLine = $sp.ReadLine()
      if ($null -eq $rawLine) { continue }
      $line = $rawLine.Trim()
      if ($line.Length -eq 0) { continue }
      $linesSeen++
      $jsonIdx = $line.IndexOf('{"t":')
      if ($jsonIdx -lt 0) { $jsonIdx = $line.IndexOf("{") }
      if ($jsonIdx -ge 0) {
        $jsonText = $line.Substring($jsonIdx)
        $obj = $null
        try {
          $obj = $jsonText | ConvertFrom-Json
        } catch {
          continue
        }
        if ($null -eq $obj) { continue }
        if ($obj.t -eq "service_auth") {
          $authSeen++
          Emit-BridgeDiag $linesSeen $sp.DtrEnable $authSeen
          $lastDiagAt = [DateTime]::UtcNow
          Write-Output ("SERVICE_AUTH_REQ:" + ($obj | ConvertTo-Json -Compress))
          [Console]::Out.Flush()
          continue
        }
        if ($authRequired -and -not $authVerified) {
          continue
        }
        if ($obj.t -eq "macro") {
          if ($obj.kind -eq "hotkey") { Send-HotkeyCombo ([string]$obj.payload) }
          elseif ($obj.kind -eq "media") { Send-Media ([string]$obj.payload) }
          elseif ($obj.kind -eq "text") { Send-PlainText ([string]$obj.payload) }
          Write-Output ("EVENT:" + $obj.kind + "=" + $obj.payload)
          [Console]::Out.Flush()
        } elseif ($obj.t -eq "ble_target") {
          Write-Output ("BLE_TARGET:" + ($obj | ConvertTo-Json -Compress))
          [Console]::Out.Flush()
        } elseif ($obj.t -eq "macropad_event") {
          Write-Output ("RAW_EVENT:" + ($obj | ConvertTo-Json -Compress))
          [Console]::Out.Flush()
          if ($obj.mode -ne "raw" -and -not [string]::IsNullOrWhiteSpace($SmartHomeUrl)) {
            try {
              $stepsVal = 1
              if ($null -ne $obj.steps) { $stepsVal = [int]$obj.steps }
              $clicksVal = 1
              if ($null -ne $obj.click_count) { $clicksVal = [int]$obj.click_count }
              $durVal = 0
              if ($null -ne $obj.duration_ms) { $durVal = [int]$obj.duration_ms }
              $u = $SmartHomeUrl.TrimEnd('/') + "/api/plugins/macropad/controllers/" + [uri]::EscapeDataString([string]$obj.controller_id) + "/trigger"
              $hdr = @{ "Content-Type" = "application/json" }
              if (-not [string]::IsNullOrWhiteSpace($PluginKey)) { $hdr["X-Macropad-Plugin-Key"] = $PluginKey }
              $body = (@{ control_id = $obj.control_id; trigger = $obj.trigger; steps = $stepsVal; click_count = $clicksVal; duration_ms = $durVal } | ConvertTo-Json -Compress)
              Invoke-RestMethod -Uri $u -Method Post -Headers $hdr -Body $body -TimeoutSec 2 | Out-Null
            } catch {}
          }
        }
      }
    } catch [System.TimeoutException] {
      continue
    }
  }
} finally {
  if ($sp.IsOpen) { $sp.Close() }
}
`;
}

