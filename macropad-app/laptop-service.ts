import { execFile } from "node:child_process";
import type { MacropadTrigger } from "../server/macropad.js";

export interface RawMacropadEvent {
  controller_id: string;
  control_id: string;
  trigger: MacropadTrigger | string;
  steps: number;
  click_count: number;
  duration_ms: number;
  profile_index?: number | null;
  mode: "raw" | "mcu";
  received_at: string;
}

export interface AppVolumeRequest {
  appName: string;
  delta?: number;
  percent?: number;
  mute?: boolean;
}

export interface AppVolumeCommandSpec {
  supported: boolean;
  command: string;
  args: string[];
  env?: Record<string, string>;
  description: string;
  reason?: string;
}

export interface LaptopServiceRecentEntry {
  at: string;
  controller_id: string;
  control_id: string;
  trigger: string;
  click_count: number;
  duration_ms: number;
  steps: number;
  ok: boolean;
  summary: string;
}

export interface LaptopServiceStatus {
  running: boolean;
  platform: string;
  supports_app_volume: boolean;
  events_processed: number;
  last_event_at: string | null;
  last_event: string;
  last_error: string;
  recent: LaptopServiceRecentEntry[];
}

export const KNOWN_AUDIO_APP_SUGGESTIONS = [
  "Spotify",
  "Discord",
  "Chrome",
  "Firefox",
  "Edge",
  "VLC",
  "Steam",
  "OBS",
  "Zoom",
  "Teams",
] as const;

export function sanitizeAppName(raw: unknown): string {
  const trimmed = String(raw || "").trim();
  // Allow only printable safe app/process characters — prevents shell/PS injection
  const cleaned = trimmed.replace(/[^a-zA-Z0-9._\- äöüÄÖÜß]/g, "").trim();
  return cleaned.slice(0, 80);
}

export function normalizeRawMacropadEvent(raw: unknown): RawMacropadEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const controlId = String(r.control_id || "").trim().slice(0, 80);
  if (!controlId) return null;
  const controllerId = String(r.controller_id || "").trim().slice(0, 80);
  const rawSteps = Number(r.steps);
  const steps = Number.isFinite(rawSteps) && rawSteps !== 0 ? Math.max(-50, Math.min(50, Math.trunc(rawSteps))) : 1;
  const rawClicks = Number(r.click_count);
  const clickCount = Number.isFinite(rawClicks) && rawClicks > 0 ? Math.min(10, Math.trunc(rawClicks)) : 1;
  const rawDur = Number(r.duration_ms);
  const durationMs = Number.isFinite(rawDur) && rawDur >= 0 ? Math.min(60_000, Math.round(rawDur)) : 0;
  const profileRaw = r.profile_index ?? r.profile;
  const profileIndex =
    profileRaw !== undefined && profileRaw !== null && Number.isFinite(Number(profileRaw))
      ? Math.max(0, Math.min(15, Math.trunc(Number(profileRaw))))
      : null;
  const mode: "raw" | "mcu" = r.mode === "raw" ? "raw" : "mcu";
  const trigger = resolveRawTrigger(String(r.trigger || "").trim(), clickCount, durationMs);
  return {
    controller_id: controllerId,
    control_id: controlId,
    trigger,
    steps,
    click_count: clickCount,
    duration_ms: durationMs,
    profile_index: profileIndex,
    mode,
    received_at: new Date().toISOString(),
  };
}

export function resolveRawTrigger(rawTrigger: string, clickCount: number, durationMs: number, longPressThresholdMs = 650): string {
  const cleaned = rawTrigger.trim();
  if (cleaned && cleaned !== "raw") return cleaned;
  if (durationMs >= longPressThresholdMs) return "long_press";
  if (clickCount >= 3) return "triple_click";
  if (clickCount === 2) return "double_click";
  return "click";
}

export function buildAppVolumeCommand(
  opts: AppVolumeRequest & { platform?: NodeJS.Platform },
): AppVolumeCommandSpec {
  const platform = opts.platform ?? process.platform;
  const appName = sanitizeAppName(opts.appName);
  if (!appName) {
    return {
      supported: false,
      command: "",
      args: [],
      description: "Kein gültiger App-Name.",
      reason: "Bitte einen gültigen App-/Prozessnamen angeben (z. B. Spotify oder Discord).",
    };
  }

  const isMute = Boolean(opts.mute);
  const hasPercent = opts.percent !== undefined && Number.isFinite(Number(opts.percent));
  const clampedPercent = hasPercent ? Math.max(0, Math.min(100, Math.round(Number(opts.percent)))) : undefined;
  const delta = !isMute && !hasPercent && Number.isFinite(Number(opts.delta))
    ? Math.max(-100, Math.min(100, Math.round(Number(opts.delta))))
    : !isMute && !hasPercent
      ? 5
      : undefined;

  const desc = isMute
    ? `App „${appName}“: Stumm umgeschaltet`
    : clampedPercent !== undefined
      ? `App „${appName}“: Lautstärke auf ${clampedPercent}%`
      : `App „${appName}“: Lautstärke ${(delta ?? 0) >= 0 ? "+" : ""}${delta ?? 0}%`;

  if (platform === "win32") {
    const mode = isMute ? "mute" : clampedPercent !== undefined ? "set" : "delta";
    const value = isMute ? "0" : clampedPercent !== undefined ? String(clampedPercent) : String(delta ?? 0);
    // Uses Windows Core Audio COM interfaces via C# Add-Type; app name passed strictly via env var.
    const psScript = `
$target = ($env:MP_TARGET_APP).ToLowerInvariant()
$mode = $env:MP_VOL_MODE
$val = [double]($env:MP_VOL_VAL)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), ComImport] public class MMDeviceEnumerator {}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
  int NotImpl1();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, out IAudioSessionManager2 ppInterface);
}
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionManager2 {
  int NotImpl1(); int NotImpl2();
  int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
}
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionEnumerator {
  int GetCount(out int SessionCount);
  int GetSession(int SessionCount, out IAudioSessionControl2 Session);
}
[Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl2 {
  int NotImpl1(); int NotImpl2(); int NotImpl3(); int NotImpl4(); int NotImpl5();
  int NotImpl6(); int NotImpl7(); int NotImpl8(); int NotImpl9();
  int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
  int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
  int GetProcessId(out uint pRetVal);
}
[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISimpleAudioVolume {
  int SetMasterVolume(float fLevel, ref Guid EventContext);
  int GetMasterVolume(out float pfLevel);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid EventContext);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}
"@
$enum = (New-Object MMDeviceEnumerator) -as [IMMDeviceEnumerator]
$dev = $null; [void]$enum.GetDefaultAudioEndpoint(0, 1, [ref]$dev)
$iid = [Guid]"77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"
$mgr = $null; [void]$dev.Activate([ref]$iid, 23, [IntPtr]::Zero, [ref]$mgr)
$sesEnum = $null; [void]$mgr.GetSessionEnumerator([ref]$sesEnum)
$count = 0; [void]$sesEnum.GetCount([ref]$count)
$ctx = [Guid]::Empty
$matched = 0
for ($i = 0; $i -lt $count; $i++) {
  $ctl = $null; [void]$sesEnum.GetSession($i, [ref]$ctl)
  $pidVal = [uint32]0; [void]$ctl.GetProcessId([ref]$pidVal)
  if ($pidVal -eq 0) { continue }
  $pname = ""
  try { $pname = (Get-Process -Id $pidVal -ErrorAction Stop).ProcessName.ToLowerInvariant() } catch {}
  if ($pname -like "*$target*") {
    $vol = $ctl -as [ISimpleAudioVolume]
    if ($mode -eq "mute") {
      $curM = $false; [void]$vol.GetMute([ref]$curM)
      [void]$vol.SetMute(-not $curM, [ref]$ctx)
    } elseif ($mode -eq "set") {
      [void]$vol.SetMasterVolume([float]([Math]::Max(0, [Math]::Min(100, $val)) / 100.0), [ref]$ctx)
    } else {
      $curV = [float]0; [void]$vol.GetMasterVolume([ref]$curV)
      $next = [Math]::Max(0.0, [Math]::Min(1.0, $curV + ($val / 100.0)))
      [void]$vol.SetMasterVolume([float]$next, [ref]$ctx)
    }
    $matched++
  }
}
if ($matched -eq 0) { throw "Keine aktive Audio-Sitzung für '$env:MP_TARGET_APP' gefunden." }
Write-Output "OK:$matched"
`.trim();
    return {
      supported: true,
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      env: { MP_TARGET_APP: appName, MP_VOL_MODE: mode, MP_VOL_VAL: value },
      description: desc,
    };
  }

  if (platform === "linux") {
    const mode = isMute ? "mute" : clampedPercent !== undefined ? "set" : "delta";
    const value = isMute ? "toggle" : clampedPercent !== undefined ? `${clampedPercent}%` : `${(delta ?? 0) >= 0 ? "+" : ""}${delta ?? 0}%`;
    // Safe POSIX script reading target/mode/value from env vars (no string interpolation)
    const sh = `
set -e
command -v pactl >/dev/null 2>&1 || { echo "pactl nicht installiert" >&2; exit 2; }
TARGET_LC=$(printf '%s' "$MP_TARGET_APP" | tr '[:upper:]' '[:lower:]')
IDS=$(pactl list sink-inputs | awk -v tgt="$TARGET_LC" '
  /^Sink Input #/ { id=substr($3,2); hit=0 }
  tolower($0) ~ /(application\\.name|application\\.process\\.binary|media\\.name|node\\.name)/ && index(tolower($0), tgt) > 0 { hit=1 }
  hit && id != "" { print id; id=""; hit=0 }
')
if [ -z "$IDS" ]; then
  echo "Kein aktiver Audio-Stream fuer $MP_TARGET_APP gefunden" >&2
  exit 3
fi
for id in $IDS; do
  if [ "$MP_VOL_MODE" = "mute" ]; then
    pactl set-sink-input-mute "$id" toggle
  else
    pactl set-sink-input-volume "$id" "$MP_VOL_VAL"
  fi
done
echo "OK:$IDS"
`.trim();
    return {
      supported: true,
      command: "sh",
      args: ["-c", sh],
      env: { MP_TARGET_APP: appName, MP_VOL_MODE: mode, MP_VOL_VAL: value },
      description: desc,
    };
  }

  if (platform === "darwin") {
    const allowedAppleApps = new Set(["spotify", "music", "vlc"]);
    const lower = appName.toLowerCase();
    if (!allowedAppleApps.has(lower)) {
      return {
        supported: false,
        command: "",
        args: [],
        description: desc,
        reason: "Unter macOS wird die Einzel-App-Lautstärke direkt für Spotify, Music und VLC unterstützt.",
      };
    }
    const appleName = lower === "vlc" ? "VLC" : lower === "music" ? "Music" : "Spotify";
    const expr = isMute
      ? `tell application "${appleName}" to set sound volume to (if sound volume is 0 then 50 else 0)`
      : clampedPercent !== undefined
        ? `tell application "${appleName}" to set sound volume to ${clampedPercent}`
        : `tell application "${appleName}" to set sound volume to (max 0, min 100, sound volume + (${delta ?? 0}))`;
    return {
      supported: true,
      command: "osascript",
      args: ["-e", expr],
      description: desc,
    };
  }

  return {
    supported: false,
    command: "",
    args: [],
    description: desc,
    reason: `Plattform „${platform}“ unterstützt keine App-Lautstärkesteuerung.`,
  };
}

export async function executeAppVolumeControl(
  req: AppVolumeRequest,
  options: { allowSystemExec?: boolean } = {},
): Promise<{ ok: boolean; message: string }> {
  const spec = buildAppVolumeCommand(req);
  if (!spec.supported) {
    return { ok: false, message: spec.reason || "App-Lautstärkesteuerung wird hier nicht unterstützt." };
  }
  if (options.allowSystemExec === false) {
    return { ok: false, message: "System-Audiosteuerung ist nur im lokalen Desktop-Hintergrundservice aktiv." };
  }
  return new Promise((resolve) => {
    try {
      execFile(
        spec.command,
        spec.args,
        {
          timeout: 6000,
          windowsHide: true,
          env: { ...process.env, ...(spec.env || {}) },
        },
        (err, _stdout, stderr) => {
          if (err) {
            const detail = String(stderr || err.message || "").trim().slice(0, 180);
            resolve({ ok: false, message: detail || `${spec.description} fehlgeschlagen.` });
            return;
          }
          resolve({ ok: true, message: spec.description });
        },
      );
    } catch (err) {
      resolve({ ok: false, message: err instanceof Error ? err.message : "Audiosteuerung fehlgeschlagen." });
    }
  });
}

export async function listActiveAudioApps(): Promise<string[]> {
  if (process.platform === "linux") {
    return new Promise((resolve) => {
      execFile("pactl", ["list", "sink-inputs"], { timeout: 2500 }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const names = new Set<string>();
        for (const line of String(stdout).split(/\r?\n/)) {
          const m = line.match(/application\.(?:name|process\.binary)\s*=\s*"([^"]+)"/i);
          if (m?.[1]) names.add(sanitizeAppName(m[1]));
        }
        resolve(Array.from(names).filter(Boolean).slice(0, 30));
      });
    });
  }
  if (process.platform === "win32") {
    const ps = `Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object -ExpandProperty ProcessName -Unique`;
    return new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 3000, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const names = Array.from(
          new Set(
            String(stdout)
              .split(/\r?\n/)
              .map((ln) => sanitizeAppName(ln))
              .filter(Boolean),
          ),
        );
        resolve(names.slice(0, 30));
      });
    });
  }
  return [];
}

export class LaptopBackgroundService {
  private running = true;
  private eventsProcessed = 0;
  private lastEventAt: string | null = null;
  private lastEvent = "";
  private lastError = "";
  private recent: LaptopServiceRecentEntry[] = [];
  private readonly maxRecent = 30;
  private readonly handler: (evt: RawMacropadEvent) => Promise<{ ok: boolean; summary: string }>;

  constructor(handler: (evt: RawMacropadEvent) => Promise<{ ok: boolean; summary: string }>, autoStart = true) {
    this.handler = handler;
    this.running = autoStart;
  }

  start(): LaptopServiceStatus {
    this.running = true;
    this.lastError = "";
    return this.getStatus();
  }

  stop(): LaptopServiceStatus {
    this.running = false;
    return this.getStatus();
  }

  getStatus(): LaptopServiceStatus {
    return {
      running: this.running,
      platform: process.platform,
      supports_app_volume: process.platform === "win32" || process.platform === "linux" || process.platform === "darwin",
      events_processed: this.eventsProcessed,
      last_event_at: this.lastEventAt,
      last_event: this.lastEvent,
      last_error: this.lastError,
      recent: this.recent.slice(0, this.maxRecent),
    };
  }

  async processRawEvent(raw: unknown): Promise<{ ok: boolean; skipped?: boolean; summary: string; event?: RawMacropadEvent }> {
    const evt = normalizeRawMacropadEvent(raw);
    if (!evt) {
      this.lastError = "Ungültiges Rohereignis empfangen.";
      return { ok: false, summary: this.lastError };
    }
    if (!this.running) {
      return { ok: false, skipped: true, summary: "Hintergrund-Service ist pausiert.", event: evt };
    }
    try {
      const res = await this.handler(evt);
      this.eventsProcessed += 1;
      this.lastEventAt = evt.received_at;
      this.lastEvent = `${evt.control_id} · ${evt.trigger}${evt.click_count > 1 ? ` ×${evt.click_count}` : ""}${evt.duration_ms > 0 ? ` (${evt.duration_ms} ms)` : ""}`;
      if (!res.ok) this.lastError = res.summary;
      else this.lastError = "";
      this.recent.unshift({
        at: evt.received_at,
        controller_id: evt.controller_id,
        control_id: evt.control_id,
        trigger: evt.trigger,
        click_count: evt.click_count,
        duration_ms: evt.duration_ms,
        steps: evt.steps,
        ok: res.ok,
        summary: res.summary,
      });
      if (this.recent.length > this.maxRecent) this.recent.length = this.maxRecent;
      return { ok: res.ok, summary: res.summary, event: evt };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Fehler bei Verarbeitung des Rohereignisses.";
      this.lastError = msg;
      this.recent.unshift({
        at: evt.received_at,
        controller_id: evt.controller_id,
        control_id: evt.control_id,
        trigger: evt.trigger,
        click_count: evt.click_count,
        duration_ms: evt.duration_ms,
        steps: evt.steps,
        ok: false,
        summary: msg,
      });
      if (this.recent.length > this.maxRecent) this.recent.length = this.maxRecent;
      return { ok: false, summary: msg, event: evt };
    }
  }
}
