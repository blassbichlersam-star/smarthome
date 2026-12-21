import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWindowsTrayScript } from "./service-policy.js";

export interface WindowsTrayCallbacks {
  onOpenService: () => void;
  onOpenStudio: () => void;
  onToggleService: () => void;
  onExitApp: () => void;
  onLog?: (msg: string) => void;
}

export interface WindowsTrayHandle {
  supported: boolean;
  running: boolean;
  stop: () => void;
}

/**
 * Starts a native Windows 11 notification area ("Pfeil nach oben") tray icon
 * via PowerShell NotifyIcon. On non-Windows platforms returns a harmless no-op handle.
 */
export function startWindowsTray(callbacks: WindowsTrayCallbacks): WindowsTrayHandle {
  if (process.platform !== "win32" || process.env.MACROPAD_NO_TRAY === "1") {
    return {
      supported: false,
      running: false,
      stop: () => {},
    };
  }

  let child: ChildProcess | null = null;
  let stopped = false;
  let scriptPath: string | null = null;

  try {
    const tmpDir = path.join(os.tmpdir(), "macropad-studio-tray");
    fs.mkdirSync(tmpDir, { recursive: true });
    scriptPath = path.join(tmpDir, `tray-${process.pid}.ps1`);
    fs.writeFileSync(scriptPath, buildWindowsTrayScript(), "utf8");

    child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );

    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const raw of lines) {
        const token = raw.trim();
        if (token === "OPEN_SERVICE") {
          callbacks.onOpenService();
        } else if (token === "OPEN_STUDIO") {
          callbacks.onOpenStudio();
        } else if (token === "TOGGLE_SERVICE") {
          callbacks.onToggleService();
        } else if (token === "EXIT_APP") {
          callbacks.onExitApp();
        } else if (token === "TRAY_READY") {
          callbacks.onLog?.("Windows Tray-Icon bereit.");
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) callbacks.onLog?.(`Tray-Hinweis: ${msg.slice(0, 240)}`);
    });

    child.once("exit", () => {
      if (scriptPath) {
        try {
          fs.rmSync(scriptPath, { force: true });
        } catch {
          // ignore temp cleanup failure
        }
        scriptPath = null;
      }
    });

    return {
      supported: true,
      get running() {
        return !stopped && Boolean(child && child.exitCode === null);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        try {
          if (child && child.exitCode === null) {
            if (process.platform === "win32" && child.pid) {
              try {
                spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
                  stdio: "ignore",
                  windowsHide: true,
                }).unref();
              } catch {
                // fallback to direct kill below
              }
            }
            child.kill();
          }
        } catch {
          // ignore kill error
        }
        if (scriptPath) {
          try {
            fs.rmSync(scriptPath, { force: true });
          } catch {
            // ignore cleanup error
          }
          scriptPath = null;
        }
      },
    };
  } catch (err) {
    callbacks.onLog?.(`Tray-Icon konnte nicht gestartet werden: ${String(err)}`);
    return {
      supported: false,
      running: false,
      stop: () => {},
    };
  }
}
