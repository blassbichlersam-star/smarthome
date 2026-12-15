import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AutomationEngine } from "../server/automations.js";
import { DeviceCommsManager } from "../server/comms.js";
import { NotificationManager } from "../server/notifications.js";
import { MqttClient } from "../server/protocols/mqtt-client.js";
import { Store } from "../server/store.js";

async function startServer(envOverrides: Record<string, string> = {}) {
  const port = 36000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-stab-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      SMARTHOME_HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      NODE_ENV: "production",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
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
    proc,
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

function sendRawTcpRequest(port: number, rawHttp: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => {
      sock.write(rawHttp);
    });
    let data = "";
    sock.setTimeout(2500);
    sock.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.includes("\r\n\r\n")) {
        sock.destroy();
        resolve(data);
      }
    });
    sock.on("timeout", () => {
      sock.destroy();
      resolve(data);
    });
    sock.on("error", (err) => reject(err));
    sock.on("end", () => resolve(data));
  });
}

test("MqttClient and DeviceCommsManager survive unreachable broker and invalid broker URLs without unhandled error crash", async () => {
  // Reserve an unused local port that refuses connections
  const closedPort = await new Promise<number>((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const p = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(p));
    });
  });

  // 1) Standalone MqttClient WITHOUT an 'error' listener must not throw Unhandled 'error' event
  const standalone = new MqttClient();
  standalone.configure({
    enabled: true,
    brokerUrl: `mqtt://127.0.0.1:${closedPort}`,
  });
  const ok1 = await standalone.connect();
  assert.equal(ok1, false);
  assert.equal(standalone.connected, false);
  assert.ok(standalone.lastError && standalone.lastError.length > 0);
  standalone.disconnect();

  // 2) Invalid broker URL / unsupported protocol / out-of-range port
  for (const badUrl of ["http://example.com:1883", "mqtt://:1883", "mqtt://127.0.0.1:99999", "not a valid ::: url"]) {
    standalone.configure({ enabled: true, brokerUrl: badUrl });
    const okBad = await standalone.connect();
    assert.equal(okBad, false);
    assert.ok(standalone.lastError);
    standalone.disconnect();
  }

  // 3) DeviceCommsManager configured with unreachable broker keeps running & records error log
  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  store.settings.set("mqtt_enabled", "1");
  store.settings.set("mqtt_broker", `mqtt://127.0.0.1:${closedPort}`);

  const comms = new DeviceCommsManager(store, new Map(), true, {
    publishBundle: () => undefined,
    refreshUi: () => undefined,
    emitCommandStatus: () => undefined,
  });
  const connected = await comms.mqtt.connect();
  assert.equal(connected, false);
  assert.equal(comms.mqtt.connected, false);
  assert.ok(comms.logs.some((l) => l.protocol === "mqtt" && l.level === "error"));
  comms.stopHealthMonitor();
  comms.mqtt.disconnect();
  store.db.close();
});

test("Server handles malformed percent-encoded cookies on HTTP and /ws/ui WebSocket upgrades without crashing", async () => {
  const srv = await startServer();
  try {
    // Malformed HTTP Cookie header
    const httpRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Cookie: "sid=%E0%A4%A; broken=%zz" },
    });
    assert.equal(httpRes.status, 401);

    // Malformed Cookie header on /ws/ui WebSocket upgrade
    const wsBadCookie = await sendRawTcpRequest(
      srv.port,
      [
        "GET /ws/ui HTTP/1.1",
        `Host: 127.0.0.1:${srv.port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        "Cookie: sid=%E0%A4%A; malformed=%zz",
        "",
        "",
      ].join("\r\n"),
    );
    assert.ok(wsBadCookie.startsWith("HTTP/1.1 401"), `Expected 401 Unauthorized, got: ${wsBadCookie}`);

    // Malformed Host header on WebSocket upgrade
    const wsBadHost = await sendRawTcpRequest(
      srv.port,
      [
        "GET /ws/ui HTTP/1.1",
        "Host: bad host name:99999",
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        "",
        "",
      ].join("\r\n"),
    );
    assert.ok(
      wsBadHost.startsWith("HTTP/1.1 400") || wsBadHost.startsWith("HTTP/1.1 403") || wsBadHost.startsWith("HTTP/1.1 401"),
      `Expected graceful HTTP error status, got: ${wsBadHost}`,
    );

    // Server must still be alive and healthy
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(srv.proc.exitCode, null);
  } finally {
    await srv.stop();
  }
});

test("AutomationEngine and NotificationManager isolate failing rules, actions, and channels", async () => {
  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });

  const executedBundles: number[] = [];
  const engine = new AutomationEngine({
    store,
    executeBundle: async (bundleId) => {
      if (bundleId === 999) {
        throw new Error("Simulated bundle explosion");
      }
      executedBundles.push(bundleId);
      return { ok: true, message: "OK" };
    },
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => {
      throw new Error("Simulated notification rejection");
    },
  });

  const failingRule = store.db.createAutomation({
    name: "Failing Rule",
    enabled: true,
    trigger_json: JSON.stringify({ type: "event", event_type: "device.offline" }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([
      { type: "notify", title: "Test", message: "Boom", channel: "all" },
      { type: "bundle_control", bundle_id: 999, value: { on: true } },
      { type: "bundle_control", bundle_id: 2, value: { on: true } },
    ]),
    cooldown_s: 0,
  });

  const healthyRule = store.db.createAutomation({
    name: "Healthy Rule",
    enabled: true,
    trigger_json: JSON.stringify({ type: "event", event_type: "device.offline" }),
    conditions_json: JSON.stringify([]),
    actions_json: JSON.stringify([{ type: "bundle_control", bundle_id: 3, value: { on: false } }]),
    cooldown_s: 0,
  });

  // Must not throw/reject even though rule 1 rejects inside notify & bundle 999
  await engine.handleDomainEvent({ type: "device.offline", device_id: 1, message: "Test offline" });

  assert.deepEqual(executedBundles, [2, 3], "Remaining actions and subsequent rules must still execute");
  const runs = store.db.listAutomationRuns(20);
  const rFail = runs.find((r) => r.automation_id === failingRule.id);
  const rOk = runs.find((r) => r.automation_id === healthyRule.id);
  assert.equal(rFail?.status, "error");
  assert.equal(rOk?.status, "ok");

  // Also check NotificationManager isolates broken Push subscription from remaining flow
  const notif = new NotificationManager(store);
  store.db.upsertPushSubscription(1, "http://127.0.0.1/invalid-push", JSON.stringify({ p256dh: "bad", auth: "bad" }));
  const dispatchRes = await notif.dispatch({
    eventType: "alarm",
    title: "Alarm",
    message: "Test",
    channel: "all",
    force: true,
  });
  assert.ok(dispatchRes.some((r) => r.channel === "push" && r.ok === false));
  store.db.close();
});
