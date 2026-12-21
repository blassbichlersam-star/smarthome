import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareValue } from "../server/automations.js";
import { resolveAndValidateOutboundUrl, safeOutboundFetch, validateOutboundUrl } from "../server/protocols/net-guard.js";

async function startServer(envOverrides: Record<string, string>) {
  const port = 37000 + Math.floor(Math.random() * 8000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-sec-p3-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    NODE_ENV: "production",
    SMARTHOME_DATA_DIR: dataDir,
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    ...envOverrides,
  };
  // Ensure Cloud Run env doesn't implicitly turn trust proxy on during local tests unless explicitly requested
  if (!("K_SERVICE" in envOverrides)) delete env.K_SERVICE;

  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env,
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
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

async function loginAs(baseUrl: string, name: string, password: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ name, password }),
  });
  const setCookie = res.headers.get("set-cookie") || "";
  const sidMatch = setCookie.match(/sid=([^;]+)/);
  const body = (await res.json()) as { ok?: boolean; csrf_token?: string; detail?: string };
  return {
    status: res.status,
    headers: res.headers,
    body,
    cookie: sidMatch ? `sid=${sidMatch[1]}` : "",
    csrf: body.csrf_token || "",
  };
}

test("SSRF guard blocks IPv4-mapped IPv6, ULA, trailing dots, metadata, DNS rebinding, and 302 redirects while allowing valid hostnames", async () => {
  for (const bad of [
    "http://[::ffff:127.0.0.1]/admin",
    "http://[::ffff:7f00:1]/admin",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://[::ffff:a9fe:a9fe]/latest/meta-data",
    "http://[fc00::1]/secret",
    "http://[fd12:3456::1]/secret",
  ]) {
    const r = validateOutboundUrl(bad, { allowLan: false });
    assert.equal(r.ok, false, `Expected ${bad} to be blocked`);
  }

  // Trailing dot metadata host blocked even with allowLan: true
  const dotMeta = validateOutboundUrl("http://169.254.169.254./latest/meta-data", { allowLan: true });
  assert.equal(dotMeta.ok, false);

  // Domain containing 'fc' must NOT trigger ULA false positive
  const fcDomain = validateOutboundUrl("https://fc-cloud.example.com/webhook", { allowLan: false });
  assert.equal(fcDomain.ok, true);

  // DNS resolution returning loopback/metadata must be blocked asynchronously
  const rebindRes = await resolveAndValidateOutboundUrl("https://rebind.example.com/hook", {
    allowLan: false,
    lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  assert.equal(rebindRes.ok, false);

  const metaResolve = await resolveAndValidateOutboundUrl("http://meta.example.com/latest", {
    allowLan: true,
    lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
  });
  assert.equal(metaResolve.ok, false);

  // 302 redirect to metadata IP must be blocked before following
  const redirSrv = http.createServer((_req, res) => {
    res.statusCode = 302;
    res.setHeader("Location", "http://169.254.169.254/latest/meta-data");
    res.end();
  });
  const port = await new Promise<number>((resolve) => {
    redirSrv.listen(0, "127.0.0.1", () => resolve((redirSrv.address() as net.AddressInfo).port));
  });
  try {
    await assert.rejects(
      () => safeOutboundFetch(`http://127.0.0.1:${port}/start`, { timeoutMs: 2000 }, { allowLan: true }),
      (err: Error & { code?: string }) => err.code === "SSRF_REDIRECT_BLOCKED",
    );
  } finally {
    await new Promise<void>((resolve) => redirSrv.close(() => resolve()));
  }
});

test("compareValue avoids null/empty==0 false positives and handles strict types", () => {
  assert.equal(compareValue(null, "eq", 0), false);
  assert.equal(compareValue(undefined, "eq", 0), false);
  assert.equal(compareValue("", "eq", 0), false);
  assert.equal(compareValue(null, "neq", 0), false);
  assert.equal(compareValue(false, "eq", true), false);
  assert.equal(compareValue(false, "eq", false), true);
  assert.equal(compareValue(0, "eq", 0), true);
  assert.equal(compareValue("29.5", "gt", 28), true);
  assert.equal(compareValue(true, "gt", 0), false);
});

test("Sensor/energy history RBAC, SQL-level pagination, scenes cycle/RBAC, and automations validation", async () => {
  const srv = await startServer({ SMARTHOME_TRUST_PROXY: "0" });
  try {
    const admin = await loginAs(srv.baseUrl, "admin", "AdminSuperSafePassword!2026");
    assert.equal(admin.status, 200);
    const adminHdrs = {
      "Content-Type": "application/json",
      Cookie: admin.cookie,
      "x-csrf-token": admin.csrf,
    };

    // Create Group A and Group B
    const gARes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Raum A" }),
    });
    assert.equal(gARes.status, 200);
    const gA = ((await gARes.json()) as { id: number }).id;

    const gBRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Raum B" }),
    });
    assert.equal(gBRes.status, 200);
    const gB = ((await gBRes.json()) as { id: number }).id;

    // Create restricted user1 with level "steuern" (2) ONLY on Group A (0 on Group B)
    const u1Res = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "user1", password: "UserOnePassword!2026", role: "user" }),
    });
    assert.equal(u1Res.status, 200);
    const u1Id = ((await u1Res.json()) as { id: number }).id;
    const permRes = await fetch(`${srv.baseUrl}/api/admin/users/${u1Id}/permissions`, {
      method: "PUT",
      headers: adminHdrs,
      body: JSON.stringify({ levels: { [String(gA)]: "steuern" } }),
    });
    assert.equal(permRes.status, 200);

    // Create Devices A and B with sensor & energy bundles
    const dARes = await fetch(`${srv.baseUrl}/api/devices`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Dev A",
        board_id: "esp32-devkit-30",
        variant: "a",
        group_id: gA,
        connection_type: "websocket",
        address: "10.0.0.11",
      }),
    });
    assert.equal(dARes.status, 201);
    const dA = ((await dARes.json()) as { id: number }).id;

    const dBRes = await fetch(`${srv.baseUrl}/api/devices`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Dev B",
        board_id: "esp32-devkit-30",
        variant: "a",
        group_id: gB,
        connection_type: "websocket",
        address: "10.0.0.12",
      }),
    });
    assert.equal(dBRes.status, 201);
    const dB = ((await dBRes.json()) as { id: number }).id;

    const bSensorARes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Temp A",
        type: "sensor",
        group_id: gA,
        device_id: dA,
        pins: [12],
        options: { sensor_driver: "dht22", unit: "°C" },
      }),
    });
    assert.equal(bSensorARes.status, 200);
    const bSensorA = ((await bSensorARes.json()) as { id: number }).id;

    const bEnergyARes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Meter A", type: "energy_meter", group_id: gA, device_id: dA, pins: [14] }),
    });
    assert.equal(bEnergyARes.status, 200);
    const bEnergyA = ((await bEnergyARes.json()) as { id: number }).id;

    const bSensorBRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Temp B",
        type: "sensor",
        group_id: gB,
        device_id: dB,
        pins: [12],
        options: { sensor_driver: "dht22", unit: "°C" },
      }),
    });
    assert.equal(bSensorBRes.status, 200);
    const bSensorB = ((await bSensorBRes.json()) as { id: number }).id;

    const bEnergyBRes = await fetch(`${srv.baseUrl}/api/admin/bundles`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Meter B", type: "energy_meter", group_id: gB, device_id: dB, pins: [14] }),
    });
    assert.equal(bEnergyBRes.status, 200);
    const bEnergyB = ((await bEnergyBRes.json()) as { id: number }).id;

    // Insert 3 readings for A, then 5 newer readings for B (naive LIMIT 5 before RBAC would return 0 rows for user1)
    for (let i = 0; i < 3; i++) {
      await fetch(`${srv.baseUrl}/api/devices/${dA}/telemetry`, {
        method: "POST",
        headers: adminHdrs,
        body: JSON.stringify({ bundle_id: bSensorA, data: { temperature: 20 + i } }),
      });
      await fetch(`${srv.baseUrl}/api/devices/${dA}/telemetry`, {
        method: "POST",
        headers: adminHdrs,
        body: JSON.stringify({ bundle_id: bEnergyA, data: { power_w: 100 + i } }),
      });
    }
    for (let i = 0; i < 5; i++) {
      await fetch(`${srv.baseUrl}/api/devices/${dB}/telemetry`, {
        method: "POST",
        headers: adminHdrs,
        body: JSON.stringify({ bundle_id: bSensorB, data: { temperature: 30 + i } }),
      });
      await fetch(`${srv.baseUrl}/api/devices/${dB}/telemetry`, {
        method: "POST",
        headers: adminHdrs,
        body: JSON.stringify({ bundle_id: bEnergyB, data: { power_w: 500 + i } }),
      });
    }

    const u1 = await loginAs(srv.baseUrl, "user1", "UserOnePassword!2026");
    assert.equal(u1.status, 200);
    const u1Hdrs = { "Content-Type": "application/json", Cookie: u1.cookie, "x-csrf-token": u1.csrf };

    // Sensor history unfiltered: no leaks, SQL-filtered before LIMIT
    const sHistRes = await fetch(`${srv.baseUrl}/api/sensors/history?limit=2&offset=0`, { headers: u1Hdrs });
    assert.equal(sHistRes.status, 200);
    const sHist = (await sHistRes.json()) as { readings: Array<{ device_id: number }>; total: number; has_more: boolean };
    assert.equal(sHist.readings.length, 2);
    assert.equal(sHist.has_more, true);
    assert.ok(sHist.readings.every((r) => r.device_id === dA));

    // Forbidden sensor bundle / device returns 403
    const sForb1 = await fetch(`${srv.baseUrl}/api/sensors/history?bundle_id=${bSensorB}`, { headers: u1Hdrs });
    assert.equal(sForb1.status, 403);
    const sForb2 = await fetch(`${srv.baseUrl}/api/sensors/history?device_id=${dB}`, { headers: u1Hdrs });
    assert.equal(sForb2.status, 403);

    // Energy history unfiltered with limit=2 does NOT starve A readings behind 5 newer B readings
    const eHist1 = (await (await fetch(`${srv.baseUrl}/api/energy/history?limit=2&offset=0`, { headers: u1Hdrs })).json()) as {
      readings: Array<{ device_id: number }>;
      total: number;
      has_more: boolean;
    };
    assert.equal(eHist1.total, 3);
    assert.equal(eHist1.readings.length, 2);
    assert.equal(eHist1.has_more, true);
    assert.ok(eHist1.readings.every((r) => r.device_id === dA));

    const eHist2 = (await (await fetch(`${srv.baseUrl}/api/energy/history?limit=2&offset=2`, { headers: u1Hdrs })).json()) as {
      readings: Array<{ device_id: number }>;
      total: number;
      has_more: boolean;
    };
    assert.equal(eHist2.readings.length, 1);
    assert.equal(eHist2.has_more, false);

    // Scene cycle rejection & RBAC escalation blocking
    const scARes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Scene A", actions: [] }),
    });
    const scA = ((await scARes.json()) as { scene: { id: number } }).scene.id;
    const scBRes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "Scene B", actions: [{ type: "group_bulk", group_id: gB, on: true }] }),
    });
    const scB = ((await scBRes.json()) as { scene: { id: number } }).scene.id;

    // Self-cycle rejected
    const selfCyc = await fetch(`${srv.baseUrl}/api/scenes/${scA}`, {
      method: "PATCH",
      headers: adminHdrs,
      body: JSON.stringify({ actions: [{ type: "scene_activate", scene_id: scA }] }),
    });
    assert.equal(selfCyc.status, 400);

    // 2-node cycle A -> B -> A rejected
    await fetch(`${srv.baseUrl}/api/scenes/${scA}`, {
      method: "PATCH",
      headers: adminHdrs,
      body: JSON.stringify({ actions: [{ type: "scene_activate", scene_id: scB }] }),
    });
    const twoCyc = await fetch(`${srv.baseUrl}/api/scenes/${scB}`, {
      method: "PATCH",
      headers: adminHdrs,
      body: JSON.stringify({ actions: [{ type: "scene_activate", scene_id: scA }] }),
    });
    assert.equal(twoCyc.status, 400);

    // user1 cannot activate scA because it delegates to scB (group_bulk on Group B), and scB/scA are hidden in GET /api/scenes
    const scAct = await fetch(`${srv.baseUrl}/api/scenes/${scA}/activate`, { method: "POST", headers: u1Hdrs });
    assert.equal(scAct.status, 403);

    const scMqttRes = await fetch(`${srv.baseUrl}/api/scenes`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({ name: "MQTT Scene", actions: [{ type: "mqtt_publish", topic: "cmnd/all", payload: "off" }] }),
    });
    const scMqtt = ((await scMqttRes.json()) as { scene: { id: number } }).scene.id;
    const scMqttAct = await fetch(`${srv.baseUrl}/api/scenes/${scMqtt}/activate`, { method: "POST", headers: u1Hdrs });
    assert.equal(scMqttAct.status, 403);

    const u1Scenes = (await (await fetch(`${srv.baseUrl}/api/scenes`, { headers: u1Hdrs })).json()) as { scenes: Array<{ id: number }> };
    assert.equal(u1Scenes.scenes.length, 0);

    // Automations reject NaN cooldown_s and filter inaccessible automations on GET
    const badAuto = await fetch(`${srv.baseUrl}/api/automations`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Bad Cooldown",
        trigger: { type: "schedule", time_hhmm: "12:00" },
        actions: [],
        cooldown_s: "bad",
      }),
    });
    assert.equal(badAuto.status, 400);

    await fetch(`${srv.baseUrl}/api/automations`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Group B Rule",
        trigger: { type: "sensor_threshold", bundle_id: bSensorB, metric: "temperature", op: "gt", value: 25 },
        actions: [{ type: "notify", title: "Hi", message: "B" }],
      }),
    });
    await fetch(`${srv.baseUrl}/api/automations`, {
      method: "POST",
      headers: adminHdrs,
      body: JSON.stringify({
        name: "Group A Rule",
        trigger: { type: "sensor_threshold", bundle_id: bSensorA, metric: "temperature", op: "gt", value: 25 },
        actions: [{ type: "notify", title: "Hi", message: "A" }],
      }),
    });
    const u1Autos = (await (await fetch(`${srv.baseUrl}/api/automations`, { headers: u1Hdrs })).json()) as {
      automations: Array<{ name: string }>;
    };
    assert.deepEqual(u1Autos.automations.map((a) => a.name), ["Group A Rule"]);
  } finally {
    await srv.stop();
  }
});

test("Rate limiting ignores spoofed X-Forwarded-For without trust proxy, avoids cross-IP DoS, and gates HSTS strictly", async () => {
  // 1. Default trust proxy = 0, HSTS disabled
  const srvNoProxy = await startServer({});
  try {
    const spoofedRes = await loginAs(srvNoProxy.baseUrl, "admin", "wrong-password-123", {
      "X-Forwarded-For": "203.0.113.10",
      "X-Forwarded-Proto": "https",
      Host: "home.example.com",
    });
    assert.equal(spoofedRes.status, 401);
    assert.equal(spoofedRes.headers.get("strict-transport-security"), null);

    // 4 more fails with DIFFERENT X-Forwarded-For share the same real socket IP -> 5th fail triggers 429 on 6th attempt
    for (let i = 0; i < 4; i++) {
      await loginAs(srvNoProxy.baseUrl, "admin", "wrong-password-123", {
        "X-Forwarded-For": `203.0.113.${20 + i}`,
      });
    }
    const locked = await loginAs(srvNoProxy.baseUrl, "admin", "AdminSuperSafePassword!2026", {
      "X-Forwarded-For": "198.51.100.99",
    });
    assert.equal(locked.status, 429);
  } finally {
    await srvNoProxy.stop();
  }

  // 2. Trusted proxy = 1 and HSTS enabled
  const srvTrusted = await startServer({
    SMARTHOME_TRUST_PROXY: "1",
    SMARTHOME_HSTS_ENABLED: "1",
  });
  try {
    // 5 failed attempts from attacker IP 198.51.100.10 lock only that IP+user pair
    for (let i = 0; i < 5; i++) {
      const r = await loginAs(srvTrusted.baseUrl, "admin", "wrong-password-123", {
        "X-Forwarded-For": "198.51.100.10",
      });
      assert.equal(r.status, 401);
    }
    const attackerBlocked = await loginAs(srvTrusted.baseUrl, "admin", "AdminSuperSafePassword!2026", {
      "X-Forwarded-For": "198.51.100.10",
    });
    assert.equal(attackerBlocked.status, 429);

    // Legitimate admin from another IP 203.0.113.55 is NOT locked out (no global DoS),
    // and HSTS is sent for HTTPS + real hostname via node:http.request (which preserves Host header)
    const rawHealthReq = (headers: Record<string, string>) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
        const req = http.request(
          { hostname: "127.0.0.1", port: srvTrusted.port, path: "/api/health", method: "GET", headers },
          (res) => {
            res.resume();
            res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers }));
          },
        );
        req.on("error", reject);
        req.end();
      });

    const realAdmin = await loginAs(srvTrusted.baseUrl, "admin", "AdminSuperSafePassword!2026", {
      "X-Forwarded-For": "203.0.113.55",
      "X-Forwarded-Proto": "https",
    });
    assert.equal(realAdmin.status, 200);

    const realDomainHsts = await rawHealthReq({
      "X-Forwarded-For": "203.0.113.55",
      "X-Forwarded-Proto": "https",
      Host: "home.example.com",
    });
    assert.equal(realDomainHsts.status, 200);
    assert.equal(realDomainHsts.headers["strict-transport-security"], "max-age=31536000");

    // HSTS must be omitted on IP literal & localhost even when HTTPS + HSTS enabled
    const ipHost = await rawHealthReq({ "X-Forwarded-Proto": "https", Host: "192.168.1.50:3000" });
    assert.equal(ipHost.headers["strict-transport-security"], undefined);

    const localHost = await rawHealthReq({ "X-Forwarded-Proto": "https", Host: "localhost:3000" });
    assert.equal(localHost.headers["strict-transport-security"], undefined);
  } finally {
    await srvTrusted.stop();
  }
});
