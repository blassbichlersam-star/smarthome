import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Express, Request, Response } from "express";
import { clearMacropadBuildCaches } from "../../shared/macropad-cache.js";
import type { Store, User } from "../store.js";

const execFileAsync = promisify(execFile);

export interface MacropadAppDownloadItem {
  id: string;
  file: string;
  label: string;
  platform: string;
  available: boolean;
  size_bytes: number | null;
  url: string;
}

export function getMacropadAppDownloads(): MacropadAppDownloadItem[] {
  const dir = path.resolve(process.cwd(), "dist-macropad");
  const defs = [
    {
      id: "win",
      file: "Macropad-Studio-win.exe",
      label: "Windows App (.exe)",
      platform: "Windows 64-Bit",
    },
    {
      id: "linux",
      file: "Macropad-Studio-linux",
      label: "Linux App (x64)",
      platform: "Linux 64-Bit",
    },
  ];
  return defs.map((item) => {
    const fullPath = path.join(dir, item.file);
    let available = false;
    let sizeBytes: number | null = null;
    try {
      if (fs.existsSync(fullPath)) {
        const st = fs.statSync(fullPath);
        if (st.isFile() && st.size > 0) {
          available = true;
          sizeBytes = st.size;
        }
      }
    } catch {
      // ignore missing executable
    }
    return {
      ...item,
      available,
      size_bytes: sizeBytes,
      url: `/api/admin/macropad-app/download/${encodeURIComponent(item.file)}`,
    };
  });
}

export interface AdminSettingsRouteDeps {
  store: Store;
  requireAdmin: (req: Request, res: Response) => User | null;
  comms: {
    startHealthMonitor: () => void;
    enforceBlePoolLimit: () => void;
  };
  hub: {
    refresh: () => void;
  };
}

export function registerAdminSettingsRoutes(app: Express, deps: AdminSettingsRouteDeps): void {
  const { store, requireAdmin, comms, hub } = deps;
  let macropadBuildPromise: Promise<void> | null = null;

  app.get("/api/admin/settings", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({
      buffer_offline: store.settings.get("buffer_offline") === "1",
      macropad_plugin_enabled: store.isMacropadPluginEnabled(),
      macropad_plugin_key: store.isMacropadPluginEnabled() ? store.ensureMacropadPluginKey() : null,
      macropad_data_transfer_enabled: store.isMacropadDataTransferEnabled(),
      macropad_background_service_enabled: store.isMacropadBackgroundServiceEnabled(),
      macropad_default_execution_mode: store.getMacropadDefaultExecutionMode(),
      ...store.getHealthSettings(),
      ble_max_connections: store.bleConfig.max_connections,
      ble_hold_ms: store.bleConfig.hold_ms,
      ble_scan_duration_s: store.bleConfig.duration_s,
    });
  });

  app.put("/api/admin/settings", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    if (req.body?.buffer_offline !== undefined) {
      store.settings.set("buffer_offline", req.body.buffer_offline ? "1" : "0");
    }
    let pluginToggled = false;
    if (req.body?.macropad_plugin_enabled !== undefined) {
      const enabled = Boolean(req.body.macropad_plugin_enabled);
      const prev = store.isMacropadPluginEnabled();
      store.settings.set("macropad_plugin_enabled", enabled ? "1" : "0");
      if (enabled) store.ensureMacropadPluginKey();
      pluginToggled = prev !== enabled;
    }
    if (req.body?.macropad_data_transfer_enabled !== undefined) {
      const enabled = Boolean(req.body.macropad_data_transfer_enabled);
      const prev = store.isMacropadDataTransferEnabled();
      store.settings.set("macropad_data_transfer_enabled", enabled ? "1" : "0");
      if (prev !== enabled) pluginToggled = true;
    }
    if (req.body?.macropad_background_service_enabled !== undefined) {
      store.settings.set("macropad_background_service_enabled", req.body.macropad_background_service_enabled ? "1" : "0");
    }
    if (req.body?.macropad_default_execution_mode !== undefined) {
      const mode = String(req.body.macropad_default_execution_mode);
      if (mode !== "mcu_local" && mode !== "raw_events") {
        res.status(400).json({ detail: "Ungültiger Ausführungsmodus. Erlaubt: mcu_local oder raw_events." });
        return;
      }
      store.settings.set("macropad_default_execution_mode", mode);
    }
    const numericBounds: Record<string, [number, number]> = {
      health_check_interval_ms: [1000, 300000],
      reconnect_interval_ms: [1000, 300000],
      heartbeat_timeout_ms: [500, 120000],
      unstable_threshold: [1, 10],
      offline_threshold: [1, 20],
      command_timeout_ms: [200, 30000],
      command_max_retries: [0, 5],
    };
    let healthChanged = false;
    if (req.body?.auto_reconnect_enabled !== undefined) {
      const enabled = Boolean(req.body.auto_reconnect_enabled);
      const prev = store.settings.get("auto_reconnect_enabled") !== "0";
      store.settings.set("auto_reconnect_enabled", enabled ? "1" : "0");
      if (prev !== enabled) healthChanged = true;
    }
    for (const [k, [min, max]] of Object.entries(numericBounds)) {
      if (req.body?.[k] !== undefined) {
        const val = Number(req.body[k]);
        if (!Number.isFinite(val)) {
          res.status(400).json({ detail: `Ungültiger Zahlenwert für ${k}.` });
          return;
        }
        store.settings.set(k, String(Math.max(min, Math.min(max, Math.round(val)))));
        healthChanged = true;
      }
    }
    let blePoolChanged = false;
    if (req.body?.ble_max_connections !== undefined) {
      const val = Number(req.body.ble_max_connections);
      if (!Number.isFinite(val)) {
        res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_max_connections." });
        return;
      }
      store.bleConfig.max_connections = Math.max(1, Math.min(20, Math.round(val)));
      blePoolChanged = true;
    }
    if (req.body?.ble_hold_ms !== undefined) {
      const val = Number(req.body.ble_hold_ms);
      if (!Number.isFinite(val)) {
        res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_hold_ms." });
        return;
      }
      store.bleConfig.hold_ms = Math.max(0, Math.min(86_400_000, Math.round(val)));
      blePoolChanged = true;
    }
    if (req.body?.ble_scan_duration_s !== undefined) {
      const val = Number(req.body.ble_scan_duration_s);
      if (!Number.isFinite(val)) {
        res.status(400).json({ detail: "Ungültiger Zahlenwert für ble_scan_duration_s." });
        return;
      }
      store.bleConfig.duration_s = Math.max(2, Math.min(30, Math.round(val)));
    }
    store.save();
    store.db.appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "settings.updated",
      details: { keys: Object.keys(req.body || {}).filter((k) => !/pass|secret|key/i.test(k)) },
      ip: req.ip || null,
    });
    if (healthChanged) comms.startHealthMonitor();
    if (blePoolChanged) comms.enforceBlePoolLimit();
    if (pluginToggled) hub.refresh();
    res.json({
      ok: true,
      buffer_offline: store.settings.get("buffer_offline") === "1",
      macropad_plugin_enabled: store.isMacropadPluginEnabled(),
      macropad_plugin_key: store.isMacropadPluginEnabled() ? store.ensureMacropadPluginKey() : null,
      macropad_data_transfer_enabled: store.isMacropadDataTransferEnabled(),
      macropad_background_service_enabled: store.isMacropadBackgroundServiceEnabled(),
      macropad_default_execution_mode: store.getMacropadDefaultExecutionMode(),
      ...store.getHealthSettings(),
      ble_max_connections: store.bleConfig.max_connections,
      ble_hold_ms: store.bleConfig.hold_ms,
      ble_scan_duration_s: store.bleConfig.duration_s,
    });
  });

  app.post("/api/admin/plugins/macropad/key", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    if (!store.isMacropadPluginEnabled()) {
      res.status(403).json({
        detail: "Das Macropad-Plugin ist deaktiviert. Bitte zuerst aktivieren.",
        code: "MACROPAD_PLUGIN_DISABLED",
      });
      return;
    }
    const key = store.rotateMacropadPluginKey();
    store.db.appendAudit({ user_id: admin.id, username: admin.name, action: "macropad.plugin_key_rotated", ip: req.ip || null });
    res.json({ ok: true, macropad_plugin_key: key });
  });

  app.post("/api/admin/macropad/clear-cache", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const mpDataDir = path.resolve(process.cwd(), "data", "macropad");
    const result = clearMacropadBuildCaches(mpDataDir);
    store.db.appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "macropad.cache_cleared",
      details: { removed: result.removed, bytes_freed: result.bytesFreed },
      ip: req.ip || null,
    });
    res.json({ ok: true, removed: result.removed, bytes_freed: result.bytesFreed });
  });

  app.get("/api/admin/macropad-app/downloads", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({
      server_dir: process.cwd(),
      downloads: getMacropadAppDownloads(),
    });
  });

  app.post("/api/admin/macropad-app/build", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const root = process.cwd();
    const scriptPath = path.resolve(root, "macropad-app", "build-exe.ts");
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({
        detail: `macropad-app/build-exe.ts wurde in ${root} nicht gefunden. Bitte Server-Dateien aktualisieren (git pull oder install.sh).`,
      });
      return;
    }
    try {
      if (!macropadBuildPromise) {
        macropadBuildPromise = (async () => {
          const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
          const pkgBin = path.resolve(root, "node_modules", ".bin", process.platform === "win32" ? "pkg.cmd" : "pkg");
          const esbuildDir = path.resolve(root, "node_modules", "esbuild");
          if (!fs.existsSync(pkgBin) || !fs.existsSync(esbuildDir)) {
            await execFileAsync(
              npmBin,
              ["install", "--no-save", "--no-audit", "--no-fund", "esbuild", "@yao-pkg/pkg"],
              { cwd: root, timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
            );
          }
          await execFileAsync(npmBin, ["run", "build:macropad-exe"], {
            cwd: root,
            timeout: 300000,
            maxBuffer: 8 * 1024 * 1024,
          });
        })().finally(() => {
          macropadBuildPromise = null;
        });
      }
      await macropadBuildPromise;
      res.json({
        ok: true,
        server_dir: root,
        downloads: getMacropadAppDownloads(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Build fehlgeschlagen.";
      res.status(500).json({ detail: `Erstellen auf dem Server fehlgeschlagen: ${msg}` });
    }
  });

  app.get("/api/admin/macropad-app/download/:filename", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const filename = String(req.params.filename || "");
    if (filename !== "Macropad-Studio-win.exe" && filename !== "Macropad-Studio-linux") {
      res.status(404).json({ detail: "Unbekannte Macropad-App-Datei." });
      return;
    }
    const baseDir = path.resolve(process.cwd(), "dist-macropad");
    const fullPath = path.resolve(baseDir, filename);
    if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).json({ detail: `Ausführbare App ist noch nicht gebaut (cd ${process.cwd()} && npm run build:macropad-exe).` });
      return;
    }
    res.download(fullPath, filename);
  });
}
