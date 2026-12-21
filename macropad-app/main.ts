import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { getMacropadBuildId } from "./firmware-helper.js";
import { createMacropadApp, resolveMacropadPaths } from "./server.js";
import { startWindowsTray } from "./tray-windows.js";

const DESIRED_PORT = Number(process.env.MACROPAD_PORT || 3010);
const BIND_HOST = process.env.MACROPAD_HOST || "127.0.0.1";
const CURRENT_BUILD_ID = getMacropadBuildId();

function findBrowserExecutable(): { bin: string; appFlag: boolean } | null {
  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localApp = process.env["LOCALAPPDATA"] || "";
    const candidates = [
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      localApp ? path.join(localApp, "Google", "Chrome", "Application", "chrome.exe") : "",
      path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
    ].filter(Boolean);
    for (const c of candidates) {
      if (fs.existsSync(c)) return { bin: c, appFlag: true };
    }
    return null;
  }
  if (process.platform === "linux") {
    const candidates = [
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge",
      "/snap/bin/chromium",
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return { bin: c, appFlag: true };
    }
    return null;
  }
  return null;
}

function openAppWindow(url: string, opts: { compact?: boolean } = {}): void {
  if (process.env.MACROPAD_NO_OPEN === "1") return;
  const sizeFlag = opts.compact ? "--window-size=480,760" : "--window-size=1380,880";
  try {
    const browser = findBrowserExecutable();
    if (browser && browser.appFlag) {
      const child = spawn(
        browser.bin,
        [`--app=${url}`, sizeFlag, "--new-window"],
        { detached: true, stdio: "ignore", windowsHide: true },
      );
      child.unref();
      return;
    }
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // Headless environment or missing browser opener; URL is still logged to stdout
  }
}

async function probeExistingInstance(port: number): Promise<{ running: boolean; buildId?: string }> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return { running: false };
    const data = (await res.json()) as { app?: string; build_id?: string };
    if (data.app !== "macropad-studio") return { running: false };
    return { running: true, buildId: typeof data.build_id === "string" ? data.build_id : undefined };
  } catch {
    return { running: false };
  }
}

async function stopExistingInstance(port: number): Promise<void> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    await fetch(`http://127.0.0.1:${port}/api/app/shutdown`, { method: "POST", signal: ctrl.signal });
    clearTimeout(timer);
  } catch {
    // ignore shutdown request failures
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot() {
  const paths = resolveMacropadPaths();
  let httpServer: http.Server | null = null;
  const writeLog = (line: string) => {
    try {
      fs.mkdirSync(paths.dataDir, { recursive: true });
      fs.appendFileSync(path.join(paths.dataDir, "macropad-studio.log"), `[${new Date().toISOString()}] ${line}\n`, "utf8");
    } catch {
      // ignore logging error
    }
  };

  let trayStop = () => {};
  let toggleBackgroundService = () => {};
  let appCleanup: () => Promise<void> = async () => {};
  let shuttingDown = false;
  const doShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    writeLog("Macropad Studio wird beendet (alle Hintergrunddienste werden gestoppt).");
    trayStop();
    const forceExit = setTimeout(() => process.exit(0), 2500);
    forceExit.unref?.();
    void Promise.resolve()
      .then(() => appCleanup())
      .catch(() => undefined)
      .finally(() => {
        if (httpServer) {
          try {
            httpServer.closeAllConnections?.();
          } catch {
            // ignore
          }
          httpServer.close(() => process.exit(0));
        } else {
          process.exit(0);
        }
      });
  };

  const app = createMacropadApp({
    desktop: true,
    onShutdown: doShutdown,
    onCleanupReady: (fn) => {
      appCleanup = fn;
    },
    onServiceControllerReady: (ctrl) => {
      toggleBackgroundService = () => {
        if (ctrl.isRunning()) ctrl.stop();
        else ctrl.start();
      };
    },
  });

  const listenOnPort = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const srv = http.createServer(app);
      srv.requestTimeout = 30 * 60 * 1000;
      srv.headersTimeout = 60 * 1000;
      srv.once("error", (err: NodeJS.ErrnoException) => reject(err));
      srv.listen(port, BIND_HOST, () => {
        httpServer = srv;
        const addr = srv.address();
        const actual = typeof addr === "object" && addr ? addr.port : port;
        resolve(actual);
      });
    });

  let activePort = DESIRED_PORT;
  try {
    activePort = await listenOnPort(DESIRED_PORT);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE") {
      const existing = await probeExistingInstance(DESIRED_PORT);
      if (existing.running && existing.buildId === CURRENT_BUILD_ID) {
        const existingUrl = `http://127.0.0.1:${DESIRED_PORT}`;
        writeLog(`Bestehende Instanz (${CURRENT_BUILD_ID}) geöffnet: ${existingUrl}`);
        openAppWindow(existingUrl);
        setTimeout(() => process.exit(0), 300);
        return;
      }
      if (existing.running) {
        writeLog(
          `Ältere Hintergrund-Instanz (${existing.buildId || "legacy"}) wird durch neuen Build (${CURRENT_BUILD_ID}) ersetzt...`,
        );
        await stopExistingInstance(DESIRED_PORT);
        let tookOver = false;
        for (let attempt = 0; attempt < 16; attempt++) {
          await sleep(250);
          try {
            activePort = await listenOnPort(DESIRED_PORT);
            tookOver = true;
            break;
          } catch (retryErr) {
            if ((retryErr as NodeJS.ErrnoException)?.code !== "EADDRINUSE") throw retryErr;
          }
        }
        if (!tookOver) {
          activePort = await listenOnPort(0);
        }
      } else {
        activePort = await listenOnPort(0);
      }
    } else {
      throw err;
    }
  }

  const appUrl = `http://127.0.0.1:${activePort}`;

  const trayHandle = startWindowsTray({
    onOpenService: () => openAppWindow(`${appUrl}/service`, { compact: true }),
    onOpenStudio: () => openAppWindow(appUrl, { compact: false }),
    onToggleService: () => toggleBackgroundService(),
    onExitApp: doShutdown,
    onLog: writeLog,
  });
  trayStop = () => trayHandle.stop();
  process.once("exit", trayStop);
  process.once("SIGINT", doShutdown);
  process.once("SIGTERM", doShutdown);

  writeLog(`Macropad Studio gestartet (${CURRENT_BUILD_ID}): ${appUrl} (Daten: ${paths.dataDir}, Tray: ${trayHandle.supported ? "aktiv" : "nicht verfügbar"})`);
  console.log(`Macropad Studio gestartet (${CURRENT_BUILD_ID}): ${appUrl}`);
  console.log(`Datenverzeichnis: ${paths.dataDir}`);
  openAppWindow(appUrl, { compact: false });
}

boot().catch((err) => {
  try {
    const p = resolveMacropadPaths();
    fs.mkdirSync(p.dataDir, { recursive: true });
    fs.appendFileSync(path.join(p.dataDir, "macropad-studio.log"), `[${new Date().toISOString()}] Startfehler: ${String(err)}\n`, "utf8");
  } catch {
    // ignore
  }
  console.error("Macropad Studio Startfehler:", err);
  process.exit(1);
});
