import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AutomationEngine, calculateSunTimesUtc } from "../server/automations.js";
import { probeThirdPartyHttpDevice } from "../server/integrations.js";
import { NotificationManager } from "../server/notifications.js";
import { Store } from "../server/store.js";

async function startServer(envOverrides: Record<string, string>) {
  const port = 35000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-auto-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      ...envOverrides,
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // retry
    }
  }
  assert.equal(ready, true, `Server failed to start on ${baseUrl}`);

  return {
    baseUrl,
    port,
    stop: async () => {
      try {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise<void>((resolve) => proc.once("exit", () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 1200)),
        ]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test("AutomationEngine computes NOAA solar times, evaluates sensor thresholds, activates scenes, and records runs", async () => {
  const sunSummer = calculateSunTimesUtc(new Date("2026-06-21T12:00:00Z"), 52.52, 13.405);
  const sunWinter = calculateSunTimesUtc(new Date("2026-12-21T12:00:00Z"), 52.52, 13.405);
  assert.ok(sunSummer.sunriseUtcMin < sunWinter.sunriseUtcMin, "Summer sunrise in Berlin must be earlier than winter");
  assert.ok(sunSummer.sunsetUtcMin > sunWinter.sunsetUtcMin, "Summer sunset in Berlin must be later than winter");

  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });

  const calls: Array<{ bundleId: number; value: Record<string, unknown> }> = [];
  const notifications: Array<{ title: string; message: string }> = [];

  const engine = new AutomationEngine({
    store,
    executeBundle: async (bundleId, value) => {
      calls.push({ bundleId, value });
      return { ok: true, message: "OK" };
    },
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async (opts) => {
      notifications.push({ title: opts.title, message: opts.message });
    },
  });

  const scene = store.db.createScene({
    name: "Kühlung starten",
    icon: "fan",
    description: "Lüfter auf 80%",
    actions_json: JSON.stringify([{ type: "bundle_control", bundle_id: 7, value: { on: true, speed: 80 } }]),
  });

  store.db.createAutomation({
    name: "Hitze-Alarm",
    enabled: true,
    trigger_json: JSON.stringify({ type: "sensor_threshold", bundle_id: 2, metric: "temperature", op: "gt", value: 28 }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "scene_activate", scene_id: scene.id },
      { type: "notify", title: "Übertemperatur", message: "Temperatur > 28°C", channel: "all" },
    ]),
    cooldown_s: 60,
  });

  await engine.handleDomainEvent({
    type: "sensor.reading",
    device_id: 1,
    bundle_id: 2,
    metric: "temperature",
    value: 25.4,
  });
  assert.equal(calls.length, 0, "Threshold <= 28 must not trigger");

  await engine.handleDomainEvent({
    type: "sensor.reading",
    device_id: 1,
    bundle_id: 2,
    metric: "temperature",
    value: 30.2,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { bundleId: 7, value: { on: true, speed: 80 } });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "Übertemperatur");

  // Cooldown suppresses immediate re-trigger
  await engine.handleDomainEvent({
    type: "sensor.reading",
    device_id: 1,
    bundle_id: 2,
    metric: "temperature",
    value: 31.0,
  });
  assert.equal(calls.length, 1);
  store.db.close();
});

test("NotificationManager generates VAPID ECDSA P-256 keys and keeps Telegram/SMTP secrets encrypted", () => {
  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  const mgr = new NotificationManager(store);
  const vapid = mgr.ensureVapidKeys();
  assert.ok(vapid.publicKeyB64Url.length > 40);
  assert.ok(vapid.privateKeyPem.includes("BEGIN PRIVATE KEY"));

  mgr.updateSettings({
    telegram_enabled: true,
    telegram_chat_id: "123456789",
    telegram_bot_token: "bot_secret_token_999",
    email_enabled: true,
    smtp_host: "smtp.example.local",
    smtp_port: 587,
    smtp_user: "alerts@example.local",
    smtp_pass: "smtp_secret_pass",
  });

  const view = mgr.getSettings();
  assert.equal(view.telegram_configured, true);
  assert.equal(view.smtp_configured, true);
  assert.equal((view as unknown as Record<string, unknown>).telegram_bot_token, undefined);
  assert.equal((view as unknown as Record<string, unknown>).smtp_pass, undefined);
  assert.ok(store.vault.isEncrypted(store.settings.get("telegram_bot_token") || ""));
  store.db.close();
});

test("Third-party device probe detects Shelly and WLED JSON endpoints", async () => {
  const mockIoT = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/rpc/Shelly.GetDeviceInfo") {
      res.end(JSON.stringify({ name: "Küche Shelly 1PM", model: "SNSW-001P16EU", mac: "AA:BB:CC:11:22:33", ver: "1.3.0" }));
      return;
    }
    if (req.url === "/json/info") {
      res.end(JSON.stringify({ name: "Wohnzimmer LED-Band", ver: "0.14.4", mac: "11:22:33:44:55:66" }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const port = await new Promise<number>((resolve) => {
    mockIoT.listen(0, "127.0.0.1", () => resolve((mockIoT.address() as net.AddressInfo).port));
  });

  try {
    const shelly = await probeThirdPartyHttpDevice("shelly", `127.0.0.1:${port}`);
    assert.equal(shelly.ok, true);
    assert.equal(shelly.name, "Küche Shelly 1PM");
    assert.equal(shelly.bundle_type, "switch");

    const wled = await probeThirdPartyHttpDevice("wled", `127.0.0.1:${port}`);
    assert.equal(wled.ok, true);
    assert.equal(wled.name, "Wohnzimmer LED-Band");
    assert.equal(wled.bundle_type, "rgb");
  } finally {
    await new Promise<void>((resolve) => mockIoT.close(() => resolve()));
  }
});

test("Server serves /api/health, /install.sh (with shared & NODE_ENV=production), PWA manifest, service worker, and valid PNG icons", async () => {
  const srv = await startServer({
    NODE_ENV: "production",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  try {
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    const hJson = (await health.json()) as { status: string; sqlite: boolean };
    assert.equal(hJson.status, "ok");
    assert.equal(hJson.sqlite, true);

    const instRes = await fetch(`${srv.baseUrl}/install.sh`);
    assert.equal(instRes.status, 200);
    const instText = await instRes.text();
    assert.ok(instText.includes("shared"), "install.sh must copy shared/");
    assert.ok(instText.includes("NODE_ENV=production"), "install.sh must set NODE_ENV=production");
    assert.ok(instText.includes("openssl"), "install.sh must auto-generate TLS cert with openssl");

    const manRes = await fetch(`${srv.baseUrl}/manifest.webmanifest`);
    assert.equal(manRes.status, 200);
    const manJson = (await manRes.json()) as { display: string; icons: Array<{ src: string; purpose?: string }> };
    assert.equal(manJson.display, "standalone");
    assert.ok(manJson.icons.some((i) => i.src === "/pwa-192x192.png"));

    const swRes = await fetch(`${srv.baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    const swText = await swRes.text();
    assert.ok(swText.includes("/api/") && swText.includes("push"));

    const iconRes = await fetch(`${srv.baseUrl}/pwa-192x192.png`);
    assert.equal(iconRes.status, 200);
    const buf = Buffer.from(await iconRes.arrayBuffer());
    assert.deepEqual(Array.from(buf.subarray(0, 4)), [0x89, 0x50, 0x4e, 0x47], "PWA icon must have valid PNG header");
  } finally {
    await srv.stop();
  }
});
