import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AutomationEngine,
  getClockPartsInTimeZone,
  isValidIanaTimeZone,
  isWithinTimeWindow,
} from "../server/automations.js";
import { compareVersions, OtaManager } from "../server/ota.js";
import { Store } from "../server/store.js";

async function startServer(envOverrides: Record<string, string>) {
  const port = 36000 + Math.floor(Math.random() * 10000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-p5-"));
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
  const data = (await res.json()) as { csrf_token: string };
  const sidMatch = (res.headers.get("set-cookie") || "").match(/sid=([^;]+)/);
  assert.ok(sidMatch, "Missing sid cookie");
  return { cookie: `sid=${sidMatch[1]}`, csrf: data.csrf_token };
}

test("IANA timezones handle DST transitions, fall-back deduplication, and midnight-crossing time_window", async () => {
  assert.equal(isValidIanaTimeZone("Europe/Berlin"), true);
  assert.equal(isValidIanaTimeZone("Mars/Olympus_Mons"), false);

  // Midnight-crossing time_window (22:00 .. 06:00)
  assert.equal(isWithinTimeWindow("23:30", "22:00", "06:00"), true);
  assert.equal(isWithinTimeWindow("02:15", "22:00", "06:00"), true);
  assert.equal(isWithinTimeWindow("22:00", "22:00", "06:00"), true);
  assert.equal(isWithinTimeWindow("06:00", "22:00", "06:00"), true);
  assert.equal(isWithinTimeWindow("14:00", "22:00", "06:00"), false);

  // Regular window (08:00 .. 18:00)
  assert.equal(isWithinTimeWindow("12:00", "08:00", "18:00"), true);
  assert.equal(isWithinTimeWindow("23:00", "08:00", "18:00"), false);

  // DST check in Europe/Berlin: 2026-07-01T12:00Z = 14:00 CEST; 2026-01-15T12:00Z = 13:00 CET
  assert.equal(getClockPartsInTimeZone(new Date("2026-07-01T12:00:00Z"), "Europe/Berlin").hhmm, "14:00");
  assert.equal(getClockPartsInTimeZone(new Date("2026-01-15T12:00:00Z"), "Europe/Berlin").hhmm, "13:00");

  // DST Fall-back Sunday 2026-10-25 in Europe/Berlin: 00:30Z = 02:30 CEST, 01:30Z = 02:30 CET
  const store = new Store({
    NODE_ENV: "production",
    SMARTHOME_MEMORY_ONLY: "1",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
  });
  store.settings.set("location_timezone", "Europe/Berlin");
  let triggerCount = 0;
  const engine = new AutomationEngine({
    store,
    executeBundle: async () => {
      triggerCount++;
      return { ok: true, message: "OK" };
    },
    publishMqtt: async () => ({ ok: true }),
    sendNotification: async () => {},
  });

  store.db.createAutomation({
    name: "Nachtlicht 02:30",
    enabled: true,
    trigger_json: JSON.stringify({ type: "schedule", time_hhmm: "02:30" }),
    conditions_json: JSON.stringify([{ type: "time_window", after_hhmm: "22:00", before_hhmm: "06:00" }]),
    actions_json: JSON.stringify([{ type: "bundle_control", bundle_id: 1, value: { on: true } }]),
    cooldown_s: 0,
  });

  await engine.tickSchedules(new Date("2026-10-25T00:30:00Z")); // 02:30 CEST
  await engine.tickSchedules(new Date("2026-10-25T01:30:00Z")); // 02:30 CET (repeated hour)
  assert.equal(triggerCount, 1, "Schedule at 02:30 must fire once across DST fall-back repeated hour");

  const summerSolar = engine.getSolarInfo(new Date("2026-06-21T12:00:00Z"));
  assert.equal(summerSolar.timezone, "Europe/Berlin");
  assert.ok(summerSolar.sunrise_hhmm.startsWith("04:"), `Berlin summer sunrise expected ~04:43 CEST, got ${summerSolar.sunrise_hhmm}`);
  store.db.close();
});

test("OtaManager enforces expected_sha256, board/chip compatibility, version ordering, and on-disk integrity", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-ota-p5-"));
  try {
    const store = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
      SMARTHOME_SECRET_KEY: "OtaPhase5Secret!2026",
    });
    const grp = store.createGroup("Werkstatt");
    const devS3 = store.createDevice({
      name: "S3 Node",
      kind: "microcontroller",
      device_type: "mcu",
      manufacturer: "Espressif",
      model: "ESP32-S3-DevKitC-1",
      connection_type: "websocket",
      status: "online",
      online: true,
      address: "10.0.0.70",
      address_type: "ip",
      capabilities: ["gpio"],
      supported_protocols: ["websocket"],
      connection: {},
      board_id: "esp32s3-devkitc-1",
      variant: "a",
      pins: [],
      chip: "ESP32-S3",
      group_id: grp.id,
      secondary_group_id: null,
    });

    const ota = new OtaManager(store);
    const bin = Buffer.from("FIRMWARE_BIN_S3_V2", "utf8");
    const sha = crypto.createHash("sha256").update(bin).digest("hex");

    assert.throws(
      () =>
        ota.registerRelease({
          version: "2.0.0",
          chip: "ESP32-S3",
          board_id: "esp32s3-devkitc-1",
          filename: "bad.bin",
          binaryBase64: bin.toString("base64"),
          expected_sha256: "0".repeat(64),
        }),
      /SHA-256/,
    );

    const relOtherBoard = ota.registerRelease({
      version: "9.9.9",
      chip: "ESP32-S3",
      board_id: "lilygo-t-display-s3",
      filename: "lilygo.bin",
      binaryBase64: Buffer.from("LILYGO_BIN", "utf8").toString("base64"),
    });
    const relEsp8266 = ota.registerRelease({
      version: "3.0.0",
      chip: "ESP8266",
      filename: "esp8266.bin",
      binaryBase64: Buffer.from("ESP8266_BIN", "utf8").toString("base64"),
    });
    const relS3 = ota.registerRelease({
      version: "2.1.0",
      chip: "ESP32-S3",
      board_id: "esp32s3-devkitc-1",
      filename: "s3.bin",
      binaryBase64: bin.toString("base64"),
      expected_sha256: sha,
    });

    assert.equal(compareVersions("2.10.0", "2.2.0"), 1);
    assert.equal(compareVersions("v1.0.0", "1.0.0"), 0);

    // Must never pick lilygo release for devkitc-1
    const latestForS3 = ota.findLatestReleaseForDevice("ESP32-S3", "esp32s3-devkitc-1");
    assert.equal(latestForS3?.id, relS3.id);

    // Deployment must block chip/board mismatch
    assert.throws(() => ota.createDeploymentJob(devS3.id, relEsp8266.id), /Chip-Inkompatibilität/);
    assert.throws(() => ota.createDeploymentJob(devS3.id, relOtherBoard.id), /Board-Inkompatibilität/);

    const job = ota.createDeploymentJob(devS3.id, relS3.id);
    assert.equal(job.status, "queued");

    // Corrupt binary on disk -> size check catches different size, SHA-256 catches same-size bit flip
    const filePath = ota.resolveReleaseFile(relS3.filename)!;
    fs.writeFileSync(filePath, Buffer.from("TAMPERED_BINARY", "utf8"));
    assert.equal(ota.verifyReleaseIntegrity(relS3).ok, false);
    assert.throws(() => ota.createDeploymentJob(devS3.id, relS3.id), /Dateigröße|Integritätsprüfung/);

    const sameLenTampered = Buffer.from(bin);
    sameLenTampered[0] = sameLenTampered[0] ^ 0xff;
    fs.writeFileSync(filePath, sameLenTampered);
    assert.equal(ota.verifyReleaseIntegrity(relS3).ok, false);
    assert.throws(() => ota.createDeploymentJob(devS3.id, relS3.id), /Integritätsprüfung/);

    store.db.close();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("HTTP OTA endpoints enforce SHA-256 disk integrity & device job ownership, solar validates timezone, and audit log covers admin actions", async () => {
  const srv = await startServer({
    NODE_ENV: "production",
    SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    SMARTHOME_SECRET_KEY: "Phase5HttpSecret!2026",
  });
  try {
    const auth = await login(srv.baseUrl, "admin", "AdminSuperSafePassword!2026");

    // 1) Solar timezone validation
    const badTz = await fetch(`${srv.baseUrl}/api/admin/solar`, {
      method: "PUT",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ lat: 48.2, lon: 16.37, timezone: "Invalid/Zone" }),
    });
    assert.equal(badTz.status, 400);

    const goodTz = await fetch(`${srv.baseUrl}/api/admin/solar`, {
      method: "PUT",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ lat: 48.2, lon: 16.37, timezone: "Europe/Vienna" }),
    });
    assert.equal(goodTz.status, 200);
    const solarData = (await goodTz.json()) as { timezone: string };
    assert.equal(solarData.timezone, "Europe/Vienna");

    // 2) Create two ESP32 devices & upload release
    const grpRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Labor" }),
    });
    const grp = (await grpRes.json()) as { id: number };

    const dev1Res = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ESP-A",
        board_id: "esp32-devkit-30",
        variant: "a",
        group_id: grp.id,
        connection_type: "websocket",
        address: "10.0.1.10",
      }),
    });
    assert.equal(dev1Res.status, 201);
    const dev1 = (await dev1Res.json()) as { device: { id: number }; token: string };

    const dev2Res = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "ESP-B",
        board_id: "esp32-devkit-30",
        variant: "a",
        group_id: grp.id,
        connection_type: "websocket",
        address: "10.0.1.11",
      }),
    });
    assert.equal(dev2Res.status, 201);
    const dev2 = (await dev2Res.json()) as { device: { id: number }; token: string };

    const fwBin = Buffer.from("ESP32_REAL_TEST_IMAGE_1_5_0", "utf8");
    const fwSha = crypto.createHash("sha256").update(fwBin).digest("hex");
    const relRes = await fetch(`${srv.baseUrl}/api/admin/ota/releases`, {
      method: "POST",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({
        version: "1.5.0",
        chip: "ESP32",
        board_id: "esp32-devkit-30",
        filename: "esp-a-1.5.0.bin",
        binary_base64: fwBin.toString("base64"),
        expected_sha256: fwSha,
      }),
    });
    assert.equal(relRes.status, 201);
    const rel = ((await relRes.json()) as { release: { id: number; filename: string } }).release;

    const depRes = await fetch(`${srv.baseUrl}/api/admin/devices/${dev1.device.id}/ota`, {
      method: "POST",
      headers: { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, "Content-Type": "application/json" },
      body: JSON.stringify({ release_id: rel.id }),
    });
    assert.equal(depRes.status, 201);
    const depJson = (await depRes.json()) as { job: { id: number } };

    // Device 1 checks OTA -> receives job_id & SHA-256
    const chkRes = await fetch(`${srv.baseUrl}/api/ota/check?fw=1.0.0`, {
      headers: { Authorization: `Bearer ${dev1.token}` },
    });
    assert.equal(chkRes.status, 200);
    const chk = (await chkRes.json()) as { update_available: boolean; job_id: number; sha256: string; download_path: string };
    assert.equal(chk.update_available, true);
    assert.equal(chk.job_id, depJson.job.id);
    assert.equal(chk.sha256, fwSha);

    // Device 1 downloads intact binary
    const dlRes = await fetch(`${srv.baseUrl}${chk.download_path}`, {
      headers: { Authorization: `Bearer ${dev1.token}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("x-firmware-sha256"), fwSha);

    // Device 2 CANNOT hijack Device 1's OTA job status
    const idorRes = await fetch(`${srv.baseUrl}/api/ota/status`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dev2.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: depJson.job.id, status: "done", progress: 100, version: "1.5.0" }),
    });
    assert.equal(idorRes.status, 403);

    // Device 1 reports done
    const doneRes = await fetch(`${srv.baseUrl}/api/ota/status`, {
      method: "POST",
      headers: { Authorization: `Bearer ${dev1.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ job_id: depJson.job.id, status: "done", progress: 100, version: "1.5.0" }),
    });
    assert.equal(doneRes.status, 200);

    // Tamper release file on disk -> download refuses with 409
    const relFile = path.join(srv.dataDir, "firmware-releases", rel.filename);
    fs.writeFileSync(relFile, Buffer.from("CORRUPTED_BIN", "utf8"));
    const tamperedDl = await fetch(`${srv.baseUrl}${chk.download_path}`, {
      headers: { Authorization: `Bearer ${dev1.token}` },
    });
    assert.equal(tamperedDl.status, 409);

    // Audit log recorded all actions
    const auditRes = await fetch(`${srv.baseUrl}/api/admin/audit-logs?limit=50`, {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(auditRes.status, 200);
    const actions = ((await auditRes.json()) as { logs: Array<{ action: string }> }).logs.map((l) => l.action);
    for (const expectedAction of ["solar.config_updated", "group.created", "device.created", "ota.release_uploaded", "ota.deploy", "ota.completed"]) {
      assert.ok(actions.includes(expectedAction), `Expected audit action ${expectedAction}`);
    }
  } finally {
    await srv.stop();
  }
});
