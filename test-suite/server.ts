import { ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import express, { Request, Response } from "express";
import { TestBridgeClient } from "./bridge-client.js";
import { PresetStore } from "./presets.js";
import { BLE_TEMPLATES, BleSimulatorManager } from "./simulators/ble-sim.js";
import { McuSimulatorManager } from "./simulators/mcu-sim.js";

const PORT = Number(process.env.TEST_SUITE_PORT || 3100);
const HOST = process.env.TEST_SUITE_HOST || "127.0.0.1";
const DEFAULT_TARGET_URL = process.env.SMARTHOME_TEST_URL || "http://127.0.0.1:3001";
const DEFAULT_TEST_KEY = process.env.SMARTHOME_TEST_API_KEY || "smarthome-local-test-key";

const bridge = new TestBridgeClient(DEFAULT_TARGET_URL, DEFAULT_TEST_KEY);
const bleSim = new BleSimulatorManager();
const mcuSim = new McuSimulatorManager();
const presets = new PresetStore();

let managedProc: ChildProcess | null = null;
let managedLogTail: string[] = [];

function stopManagedInstance() {
  if (!managedProc) return;
  try {
    managedProc.kill("SIGTERM");
  } catch {
    // ignore
  }
  managedProc = null;
}

process.on("SIGINT", () => {
  stopManagedInstance();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopManagedInstance();
  process.exit(0);
});

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/api/sim/status", async (_req: Request, res: Response) => {
  let health = null;
  let connectionError: string | null = null;
  try {
    health = await bridge.verifyTestTarget();
  } catch (err) {
    connectionError = err instanceof Error ? err.message : "Test-Instanz nicht erreichbar.";
  }

  let bleWrites: unknown[] = [];
  if (bridge.verified) {
    try {
      bleWrites = await bridge.request<unknown[]>("/api/test-bridge/ble/writes");
    } catch {
      bleWrites = [];
    }
  }

  const combinedLogs = [
    ...bleSim.logs.map((l) => ({ ...l, source: "BLE" })),
    ...mcuSim.logs.map((l) => ({ ...l, source: "MCU" })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 80);

  res.json({
    target_url: bridge.targetUrl,
    verified: bridge.verified,
    connection_error: connectionError,
    health,
    managed_running: Boolean(managedProc && !managedProc.killed),
    managed_logs: managedLogTail.slice(-20),
    ble_templates: BLE_TEMPLATES,
    mcu_boards: mcuSim.getBoardCatalog(),
    ble_devices: bleSim.list(),
    mcu_devices: mcuSim.list(),
    ble_writes: bleWrites.slice(-25).reverse(),
    logs: combinedLogs,
  });
});

app.post("/api/sim/target", async (req: Request, res: Response) => {
  const targetUrl = String(req.body?.target_url || DEFAULT_TARGET_URL).trim();
  const apiKey = String(req.body?.api_key || DEFAULT_TEST_KEY).trim();
  try {
    bridge.setTarget(targetUrl, apiKey);
    const health = await bridge.verifyTestTarget();
    await bleSim.syncAll(bridge);
    await mcuSim.syncAll(bridge);
    res.json({ ok: true, health });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Verbindung fehlgeschlagen." });
  }
});

app.post("/api/sim/instance/start", async (req: Request, res: Response) => {
  if (managedProc && !managedProc.killed) {
    res.json({ ok: true, alreadyRunning: true, url: "http://127.0.0.1:3001" });
    return;
  }
  const testPort = Number(req.body?.port || 3001);
  if (testPort === 3000) {
    res.status(400).json({ detail: "Port 3000 ist für das Produktivsystem reserviert. Bitte z. B. Port 3001 verwenden." });
    return;
  }
  const apiKey = String(req.body?.api_key || bridge.apiKey || DEFAULT_TEST_KEY).trim();
  const adminPw = String(req.body?.admin_password || "TestAdminPass!2026").trim();

  managedLogTail = [];
  const child = spawn("npx", ["tsx", "server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(testPort),
      HOST: "127.0.0.1",
      SMARTHOME_INSTANCE: "test",
      SMARTHOME_DATA_DIR: path.resolve(process.cwd(), "data", "test"),
      SMARTHOME_TEST_API_KEY: apiKey,
      SMARTHOME_ADMIN_PASSWORD: adminPw,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  managedProc = child;

  const pushLog = (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
      managedLogTail.push(line);
      if (managedLogTail.length > 80) managedLogTail.shift();
    }
  };
  child.stdout?.on("data", pushLog);
  child.stderr?.on("data", pushLog);
  child.on("exit", () => {
    if (managedProc === child) managedProc = null;
  });

  const targetUrl = `http://127.0.0.1:${testPort}`;
  bridge.setTarget(targetUrl, apiKey);

  // Poll briefly until ready
  let ready = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      await bridge.verifyTestTarget();
      ready = true;
      break;
    } catch {
      // retry
    }
  }
  if (!ready) {
    res.status(500).json({ detail: "Test-Instanz konnte nicht rechtzeitig gestartet werden.", logs: managedLogTail });
    return;
  }

  await bleSim.syncAll(bridge);
  await mcuSim.syncAll(bridge);
  res.json({ ok: true, url: targetUrl, health: bridge.lastHealth });
});

app.post("/api/sim/instance/stop", (_req: Request, res: Response) => {
  stopManagedInstance();
  bridge.verified = false;
  bridge.lastHealth = null;
  res.json({ ok: true });
});

// --- BLE Simulator Routes ---
app.post("/api/sim/ble", async (req: Request, res: Response) => {
  try {
    const dev = bleSim.createFromInput(req.body || {});
    if (bridge.verified) await bleSim.syncToBridge(bridge, dev.address);
    res.status(201).json(dev);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler beim Erstellen." });
  }
});

app.patch("/api/sim/ble/:address", async (req: Request, res: Response) => {
  try {
    const address = decodeURIComponent(String(req.params.address));
    const dev = bleSim.update(address, req.body || {});
    if (bridge.verified) await bleSim.syncToBridge(bridge, dev.address);
    res.json(dev);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler beim Aktualisieren." });
  }
});

app.delete("/api/sim/ble/:address", async (req: Request, res: Response) => {
  const address = decodeURIComponent(String(req.params.address));
  await bleSim.remove(bridge, address);
  res.json({ ok: true });
});

app.post("/api/sim/ble/:address/notify", async (req: Request, res: Response) => {
  try {
    const address = decodeURIComponent(String(req.params.address));
    const result = await bleSim.notifyValue(bridge, address, {
      service_uuid: req.body?.service_uuid,
      characteristic_uuid: req.body?.characteristic_uuid,
      data_format: req.body?.data_format,
      value: req.body?.value,
      hex: req.body?.hex,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler beim Senden." });
  }
});

app.post("/api/sim/ble/:address/stream", (req: Request, res: Response) => {
  try {
    const address = decodeURIComponent(String(req.params.address));
    if (req.body?.enabled) {
      bleSim.startAutoStream(bridge, address, req.body || {});
    } else {
      bleSim.stopAutoStream(address);
    }
    res.json({ ok: true, device: bleSim.get(address) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler beim Stream." });
  }
});

// --- Microcontroller Simulator Routes ---
app.post("/api/sim/mcu", async (req: Request, res: Response) => {
  try {
    const dev = mcuSim.create(req.body || {});
    if (bridge.verified) await mcuSim.syncToBridge(bridge, dev.id);
    res.status(201).json(dev);
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler beim Erstellen." });
  }
});

app.delete("/api/sim/mcu/:id", async (req: Request, res: Response) => {
  const id = decodeURIComponent(String(req.params.id));
  await mcuSim.remove(bridge, id);
  res.json({ ok: true });
});

app.post("/api/sim/mcu/:id/ws/connect", async (req: Request, res: Response) => {
  try {
    const id = decodeURIComponent(String(req.params.id));
    const dev = await mcuSim.bindAndConnectSocket(
      bridge,
      id,
      req.body?.device_id ? Number(req.body.device_id) : undefined,
      req.body?.token ? String(req.body.token).trim() : undefined,
    );
    res.json({ ok: true, device: dev });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "WebSocket-Verbindung fehlgeschlagen." });
  }
});

app.post("/api/sim/mcu/:id/ws/disconnect", (req: Request, res: Response) => {
  const id = decodeURIComponent(String(req.params.id));
  mcuSim.disconnectSocket(id);
  res.json({ ok: true, device: mcuSim.get(id) });
});

app.post("/api/sim/mcu/:id/event", (req: Request, res: Response) => {
  try {
    const id = decodeURIComponent(String(req.params.id));
    mcuSim.sendPinEvent(id, Number(req.body?.pin), req.body?.value);
    res.json({ ok: true, device: mcuSim.get(id) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Ereignis fehlgeschlagen." });
  }
});

app.post("/api/sim/mcu/:id/fault", async (req: Request, res: Response) => {
  try {
    const id = decodeURIComponent(String(req.params.id));
    await mcuSim.injectFault(bridge, id, Boolean(req.body?.online), req.body?.error_message);
    res.json({ ok: true, device: mcuSim.get(id) });
  } catch (err) {
    res.status(400).json({ detail: err instanceof Error ? err.message : "Fehler-Injektion fehlgeschlagen." });
  }
});

// --- Presets ---
app.get("/api/sim/presets", (_req: Request, res: Response) => {
  res.json(presets.list());
});

app.post("/api/sim/presets", (req: Request, res: Response) => {
  const name = String(req.body?.name || "").trim();
  if (!name) {
    res.status(400).json({ detail: "Name für Preset erforderlich." });
    return;
  }
  const saved = presets.saveCustom(
    name,
    String(req.body?.description || "").trim(),
    bleSim.exportState(),
    mcuSim.exportState(),
  );
  res.status(201).json(saved);
});

app.post("/api/sim/presets/:id/load", async (req: Request, res: Response) => {
  const preset = presets.get(String(req.params.id));
  if (!preset) {
    res.status(404).json({ detail: "Preset nicht gefunden." });
    return;
  }
  await bleSim.importState(bridge, preset.bleDevices);
  await mcuSim.importState(bridge, preset.mcuDevices);
  res.json({ ok: true, preset: preset.name });
});

app.delete("/api/sim/presets/:id", (req: Request, res: Response) => {
  const ok = presets.deleteCustom(String(req.params.id));
  if (!ok) {
    res.status(400).json({ detail: "Preset nicht gefunden oder schreibgeschützt." });
    return;
  }
  res.json({ ok: true });
});

app.use("/", express.static(path.resolve(process.cwd(), "test-suite", "public")));

app.listen(PORT, HOST, () => {
  console.log(`SmartHome Testsoftware (isolierte Test-Umgebung) läuft auf http://${HOST}:${PORT}`);
});
