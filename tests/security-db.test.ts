import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { SecretVault } from "../server/crypto.js";
import { Store } from "../server/store.js";

async function startServer(envOverrides: Record<string, string>) {
  const port = 34000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-sec-test-"));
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
    dataDir,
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

async function login(baseUrl: string, username: string, password: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: username, password }),
  });
  assert.equal(res.status, 200);
  const data = (await res.json()) as { csrf_token: string; user: { id: number; name: string; role: string } };
  const cookieHeader = res.headers.get("set-cookie") || "";
  const sidMatch = cookieHeader.match(/sid=([^;]+)/);
  assert.ok(sidMatch, "Missing sid cookie");
  return { cookie: `sid=${sidMatch[1]}`, csrf: data.csrf_token, user: data.user };
}

test("SecretVault encrypts with AES-256-GCM and Store migrates legacy plaintext WiFi password on load", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-vault-"));
  try {
    const vault = new SecretVault({ dataDir, env: { SMARTHOME_SECRET_KEY: "VaultMasterKey!2026" } });
    const enc = vault.encrypt("MeinGeheimesWLAN!99");
    assert.ok(vault.isEncrypted(enc));
    assert.ok(!enc.includes("MeinGeheimesWLAN!99"));
    assert.equal(vault.decrypt(enc), "MeinGeheimesWLAN!99");

    // Simulate legacy JSON snapshot with plaintext wifi_pass
    const legacySnapshot = {
      nextUserId: 2,
      nextGroupId: 2,
      nextDeviceId: 1,
      nextBundleId: 1,
      users: [],
      groups: [{ id: 1, name: "Unzugeordnet" }],
      perms: [],
      devices: [],
      bundles: [],
      layouts: [],
      settings: [
        ["wifi_ssid", "Hausnetz"],
        ["wifi_pass", "LegacyPlainPass123"],
      ],
    };
    fs.writeFileSync(path.join(dataDir, "smarthome-production.json"), JSON.stringify(legacySnapshot), "utf8");

    const store = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_SECRET_KEY: "VaultMasterKey!2026",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });

    const rawStored = store.settings.get("wifi_pass") || "";
    assert.ok(store.vault.isEncrypted(rawStored), "wifi_pass must be migrated to enc:v1: on load");
    assert.equal(store.getSecretSetting("wifi_pass"), "LegacyPlainPass123");

    const diskAfter = fs.readFileSync(path.join(dataDir, "smarthome-production.json"), "utf8");
    assert.ok(!diskAfter.includes("LegacyPlainPass123"), "Plaintext password must not remain on disk");
    store.db.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("SQLite sessions persist across Store instances and reload", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-sess-"));
  try {
    const env = {
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_SECRET_KEY: "SessionKeyStrong!2026",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    };
    const store1 = new Store(env);
    const admin = store1.findUserByName("admin");
    assert.ok(admin);
    const { rawToken, csrfToken } = store1.createSession(admin.id, { userAgent: "node-test", ip: "127.0.0.1" });
    store1.db.close();

    const store2 = new Store(env);
    const restored = store2.userForSession(rawToken);
    assert.ok(restored, "Session should persist in SQLite across Store restart");
    assert.equal(restored.user.id, admin.id);
    assert.equal(restored.session.csrfToken, csrfToken);
    store2.db.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Server enforces CSRF, security headers (no X-Frame-Options), rejects ?token= URL params, and validates backup/restore SHA-256", async () => {
  const srv = await startServer({
    NODE_ENV: "production",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    SMARTHOME_SECRET_KEY: "ServerTestSecret!2026",
  });
  try {
    // 1) Security headers & no X-Frame-Options
    const pageRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(pageRes.status, 200);
    assert.ok(pageRes.headers.get("content-security-policy"), "CSP header required");
    assert.equal(pageRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(pageRes.headers.get("x-frame-options"), null, "X-Frame-Options must remain omitted for iframe compatibility");

    // 2) Login & CSRF protection
    const auth = await login(srv.baseUrl, "admin", "AdminSuperSafePassword!2026");

    const noCsrf = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: {
        Cookie: auth.cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "CSRF-Test" }),
    });
    assert.equal(noCsrf.status, 403, "Cookie-authenticated POST without X-CSRF-Token must fail with 403");

    const withCsrf = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: {
        Cookie: auth.cookie,
        "X-CSRF-Token": auth.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Wohnzimmer" }),
    });
    assert.equal(withCsrf.status, 200);

    // 3) Reject ?token= query parameter on HTTP & WebSocket
    const queryTokenHttp = await fetch(`${srv.baseUrl}/api/me?token=fake-url-token`);
    assert.equal(queryTokenHttp.status, 401);

    const wsCloseCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ui?token=fake`);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode || 401));
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => resolve(4001));
    });
    assert.ok(wsCloseCode !== 1000, "WebSocket must reject ?token= without cookie");

    // 4) Audit logs recorded
    const auditRes = await fetch(`${srv.baseUrl}/api/admin/audit-logs`, {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(auditRes.status, 200);
    const auditData = (await auditRes.json()) as { logs: Array<{ action: string }> };
    assert.ok(auditData.logs.length >= 1, "Audit logs should contain login/admin entries");

    // 5) Backup export & SHA-256 restore validation
    const backupRes = await fetch(`${srv.baseUrl}/api/admin/backup`, {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(backupRes.status, 200);
    const backupJson = (await backupRes.json()) as {
      version: number;
      snapshot: { groups: Array<{ name: string }> };
      checksum_sha256: string;
    };
    assert.ok(backupJson.checksum_sha256);

    const tampered = structuredClone(backupJson);
    tampered.snapshot.groups.push({ name: "Manipuliert" });
    const badRestore = await fetch(`${srv.baseUrl}/api/admin/restore`, {
      method: "POST",
      headers: {
        Cookie: auth.cookie,
        "X-CSRF-Token": auth.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(tampered),
    });
    assert.equal(badRestore.status, 400, "Tampered checksum backup must be rejected");

    const goodRestore = await fetch(`${srv.baseUrl}/api/admin/restore`, {
      method: "POST",
      headers: {
        Cookie: auth.cookie,
        "X-CSRF-Token": auth.csrf,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(backupJson),
    });
    assert.equal(goodRestore.status, 200);
  } finally {
    await srv.stop();
  }
});

test("Backup v3 exports all SQLite tables, enforces checksum & vault key canary, and rolls back atomically on failure", () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "sh-bk1-"));
  const dir2WrongKey = fs.mkdtempSync(path.join(os.tmpdir(), "sh-bk2-"));
  const dir3SameKey = fs.mkdtempSync(path.join(os.tmpdir(), "sh-bk3-"));
  try {
    const store1 = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dir1,
      SMARTHOME_SECRET_KEY: "PrimaryBackupSecretKey!2026",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });
    store1.setSecretSetting("mqtt_pass", "SuperMqttSecret!");
    const admin = store1.findUserByName("admin")!;
    const grp = store1.createGroup("Küche");
    const dev = store1.createDevice({
      name: "ESP Küche",
      kind: "microcontroller",
      device_type: "relay_switch",
      manufacturer: "Espressif",
      model: "ESP32",
      connection_type: "websocket",
      status: "online",
      online: true,
      group_id: grp.id,
      secondary_group_id: null,
      address: "10.0.0.50",
      address_type: "ip",
      capabilities: ["relay"],
      supported_protocols: ["websocket"],
      connection: {},
      board_id: "esp32-devkit-30",
      variant: "a",
      pins: [],
    });
    const bnd = store1.createBundle({
      device_id: dev.id,
      group_id: grp.id,
      name: "Küche Licht",
      type: "relay",
      pins: [12],
      options: {},
    });
    store1.db.addFavorite(admin.id, "bundle", bnd.id, 1);
    store1.db.insertSensorReading({ device_id: dev.id, bundle_id: bnd.id, metric: "temperature", value_num: 22.5, unit: "°C" });
    store1.db.insertEnergyReading({ device_id: dev.id, bundle_id: bnd.id, power_w: 42.1, voltage_v: 230, current_a: 0.18, energy_kwh: 1.2 });
    store1.db.appendAudit({ user_id: admin.id, username: admin.name, action: "test.seeded", target_type: "device", target_id: String(dev.id) });

    const backup = store1.exportBackupPayload();
    assert.equal(backup.version, 3);
    assert.ok(backup.vault_key_fingerprint);
    assert.ok(backup.vault_canary);
    assert.equal(backup.sqlite.favorites.length, 1);
    assert.equal(backup.sqlite.sensor_history.length, 1);
    assert.equal(backup.sqlite.energy_readings.length, 1);
    assert.ok(backup.sqlite.audit_logs.length >= 1);

    // 1) Stripping checksum_sha256 must NOT bypass validation
    const stripped = structuredClone(backup) as Record<string, unknown>;
    delete stripped.checksum_sha256;
    const storeWrong = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dir2WrongKey,
      SMARTHOME_SECRET_KEY: "WrongSecretKey!999",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });
    assert.equal(storeWrong.restoreBackupPayload(stripped).ok, false);

    // 2) Wrong SMARTHOME_SECRET_KEY fails cleanly BEFORE modifying DB/in-memory state
    const preWrongFail = storeWrong.restoreBackupPayload(backup);
    assert.equal(preWrongFail.ok, false);
    assert.ok(preWrongFail.error?.includes("SecretVault"));
    assert.equal(storeWrong.devices.size, 0);
    assert.equal(storeWrong.db.exportSqliteTables().favorites.length, 0);

    // 3) Same SMARTHOME_SECRET_KEY restores everything, including encrypted secrets & SQLite tables
    const storeSame = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dir3SameKey,
      SMARTHOME_SECRET_KEY: "PrimaryBackupSecretKey!2026",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });
    const okRestore = storeSame.restoreBackupPayload(backup);
    assert.equal(okRestore.ok, true, okRestore.error);
    assert.equal(storeSame.getSecretSetting("mqtt_pass"), "SuperMqttSecret!");
    assert.equal(storeSame.db.exportSqliteTables().favorites.length, 1);
    assert.equal(storeSame.db.exportSqliteTables().sensor_history.length, 1);
    assert.equal(storeSame.db.exportSqliteTables().energy_readings.length, 1);

    // 4) Corrupt SQLite row inside backup triggers SQLite ROLLBACK + in-memory rollback (no partial wipe!)
    const corrupt = structuredClone(backup);
    corrupt.snapshot.groups.push({ id: 99, name: "ShouldRollBack" });
    // Break NOT NULL constraint in favorites to provoke SQL error after scenes/automations delete
    (corrupt.sqlite.favorites[0] as unknown as Record<string, unknown>).item_type = null;
    const core = JSON.stringify({
      version: corrupt.version,
      vault_key_fingerprint: corrupt.vault_key_fingerprint,
      vault_canary: corrupt.vault_canary,
      snapshot: corrupt.snapshot,
      sqlite: corrupt.sqlite,
    });
    corrupt.checksum_sha256 = crypto.createHash("sha256").update(core).digest("hex");

    const rollbackRes = storeSame.restoreBackupPayload(corrupt);
    assert.equal(rollbackRes.ok, false);
    assert.equal(storeSame.groups.has(99), false, "In-memory group must be rolled back");
    assert.equal(storeSame.db.exportSqliteTables().favorites.length, 1, "SQLite favorites must be intact after ROLLBACK");

    store1.db.close();
    storeWrong.db.close();
    storeSame.db.close();
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2WrongKey, { recursive: true, force: true });
    fs.rmSync(dir3SameKey, { recursive: true, force: true });
  }
});

