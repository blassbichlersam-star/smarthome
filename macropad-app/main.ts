import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createMacropadApp, resolveMacropadPaths } from "./server.js";

const DESIRED_PORT = Number(process.env.MACROPAD_PORT || 3010);
const BIND_HOST = process.env.MACROPAD_HOST || "127.0.0.1";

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

function openAppWindow(url: string): void {
  if (process.env.MACROPAD_NO_OPEN === "1") return;
  try {
    const browser = findBrowserExecutable();
    if (browser && browser.appFlag) {
      const child = spawn(
        browser.bin,
        [`--app=${url}`, "--window-size=1380,880", "--new-window"],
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

async function probeExistingInstance(port: number): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const data = (await res.json()) as { app?: string };
    return data.app === "macropad-studio";
  } catch {
    return false;
  }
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

  const app = createMacropadApp({
    desktop: true,
    onShutdown: () => {
      writeLog("Macropad Studio wird beendet.");
      if (httpServer) {
        httpServer.close(() => process.exit(0));
      }
      setTimeout(() => process.exit(0), 250).unref();
    },
  });

  const listenOnPort = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const srv = http.createServer(app);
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
      const running = await probeExistingInstance(DESIRED_PORT);
      if (running) {
        const existingUrl = `http://127.0.0.1:${DESIRED_PORT}`;
        writeLog(`Bestehende Instanz geöffnet: ${existingUrl}`);
        openAppWindow(existingUrl);
        setTimeout(() => process.exit(0), 300);
        return;
      }
      activePort = await listenOnPort(0);
    } else {
      throw err;
    }
  }

  const appUrl = `http://127.0.0.1:${activePort}`;
  writeLog(`Macropad Studio gestartet: ${appUrl} (Daten: ${paths.dataDir})`);
  console.log(`Macropad Studio gestartet: ${appUrl}`);
  console.log(`Datenverzeichnis: ${paths.dataDir}`);
  openAppWindow(appUrl);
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
