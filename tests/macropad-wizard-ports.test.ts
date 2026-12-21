import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import WebSocket from "ws";
import {
  DEFAULT_MACROPAD_COMPILE_TIMEOUT_MS,
  DEFAULT_MACROPAD_UPLOAD_TIMEOUT_MS,
  formatStudioFlashError,
  prepareStudioFirmwareFiles,
  resolveMacropadFlashTimeouts,
} from "../macropad-app/firmware-helper.js";
import { createMacropadApp } from "../macropad-app/server.js";
import { buildMacropadFirmwareFiles, normalizeMacropadController } from "../server/macropad.js";
import {
  DEFAULT_COMPILE_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  detectFlashToolchains,
  detectFlashToolchainsAsync,
  extractVidPidFromText,
  formatStructuredPortError,
  lookupUsbVidPid,
  parseSmarthomeInfoLine,
  probeSerialController,
  resolveFlashTimeouts,
} from "../server/ports.js";
import { TestBridgeClient } from "../test-suite/bridge-client.js";
import { McuSimulatorManager } from "../test-suite/simulators/mcu-sim.js";

async function startServer(testKey: string) {
  const port = 35000 + Math.floor(Math.random() * 9000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-wizard-test-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_INSTANCE: "test",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "TestAdminPassword!2026",
      SMARTHOME_TEST_API_KEY: testKey,
      SMARTHOME_MEMORY_ONLY: "1",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 35; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await fetch(`${baseUrl}/api/auth/config`);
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
          new Promise<void>((resolve) => setTimeout(resolve, 1000)),
        ]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function loginAdmin(baseUrl: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "admin", password: "TestAdminPassword!2026" }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as { csrf_token: string };
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  return { cookie, csrf: json.csrf_token };
}

test("Modular Macropad firmware emits clean HAL/BLE/v2 headers and supports Govee keep-alive, duoCo, and Magic Lantern GRB", () => {
  const ctrl = normalizeMacropadController({
    id: "mp-mod-1",
    name: "Studio Testpad",
    board_id: "esp32s3-devkitc-1",
    chip: "ESP32-S3",
    connection_mode: "hybrid",
    plugin_connected: true,
    direct_targets: [
      { id: "t1", name: "Govee_H617A_1F79", transport: "ble_gatt", ble_mac: "E6:55:85:86:1F:79", ble_protocol: "govee_h617a", auto_reconnect: true },
      { id: "t2", name: "SHY-V8.1.9R8578", transport: "ble_gatt", ble_mac: "BE:59:30:00:05:AD", ble_protocol: "duoco_strip", auto_reconnect: true },
      { id: "t3", name: "MELK-OA21", transport: "ble_gatt", ble_mac: "BE:16:A2:00:0F:6D", ble_protocol: "magic_lantern", auto_reconnect: true },
    ],
  });

  const built = buildMacropadFirmwareFiles(ctrl, {
    wsUrl: "ws://127.0.0.1:3000/ws/device",
    token: "123.token",
    wifiSsid: "TestWifi",
    wifiPass: "TestPass",
  });

  assert.ok(built.files["macropad.ino"], "Main .ino sketch must exist");
  assert.ok(built.files["hal_config.h"], "HAL header must exist");
  assert.ok(built.files["ble_drivers.h"], "BLE drivers header must exist");
  assert.ok(built.files["protocol_v2.h"], "Protocol v2 header must exist");
  assert.ok(built.files["platformio.ini"], "platformio.ini must exist");

  assert.ok(built.files["hal_config.h"].includes("#define"));
  assert.ok(built.files["macropad.ino"].includes("SMARTHOME_INFO"));

  // Protocol v2 handshake & ack handling
  assert.ok(built.files["protocol_v2.h"].includes('hello["proto"] = 2'));
  assert.ok(built.files["protocol_v2.h"].includes("macropad_ack"));

  // BLE Drivers: Govee 2s keep-alive (0xAA 0x01 + XOR = 0xAB), duoCo power frames, Magic Lantern GRB (bleProto == 5)
  const drivers = built.files["ble_drivers.h"];
  assert.ok(drivers.includes("2000UL"), "Govee 2000ms keep-alive interval must be present");
  assert.ok(drivers.includes("0xAA, 0x01"), "Govee keep-alive command must be present");
  assert.ok(drivers.includes("bleProto == 5"), "Magic Lantern GRB branch must be present");
  assert.ok(drivers.includes("0x7E, 0x07, 0x05, 0x03, t.g, t.r, t.b, 0x10, 0xEF"), "Magic Lantern must swap R/G bytes to GRB");
  assert.ok(drivers.includes("0x7E, 0x07, 0x04, 0xFF, 0x00, 0x01, 0x02, 0x01, 0xEF"), "duoCo power-ON frame must match hardware capture");

  // Clean modular override via prepareStudioFirmwareFiles without regex breakage
  const prepared = prepareStudioFirmwareFiles(built, "esp32c6", {
    autoReconnectByTarget: [true, false, true],
  });
  assert.ok(prepared.files?.["platformio.ini"].includes("esp32-c6-devkitc-1"));
  assert.ok(prepared.files?.["ble_drivers.h"].includes("bleProto == 5"));
});

test("Cross-OS serial helpers detect USB VID/PID, parse SMARTHOME_INFO, and return structured German errors", () => {
  const espressif = lookupUsbVidPid("0x303a", "0x1001");
  assert.equal(espressif?.chipHint, "ESP32-S3 / C3 / C6 USB-JTAG");
  assert.equal(espressif?.family, "esp32");

  const extracted = extractVidPidFromText("USB\\VID_10C4&PID_EA60\\0001");
  assert.equal(extracted.vid, "10C4");
  assert.equal(extracted.pid, "EA60");
  assert.equal(lookupUsbVidPid(extracted.vid, extracted.pid)?.family, "esp32");

  const info = parseSmarthomeInfoLine('boot log...\nSMARTHOME_INFO {"kind":"smarthome_mcu","board_id":"esp32s3-devkitc-1","chip":"ESP32-S3","fw":"2.1.0","proto":2,"mac":"AA:BB:CC:11:22:33"}\n');
  assert.equal(info?.board_id, "esp32s3-devkitc-1");
  assert.equal(info?.proto, 2);

  const errBusy = formatStructuredPortError("PORT_BUSY", "/dev/ttyUSB0");
  assert.equal(errBusy.code, "PORT_BUSY");
  assert.ok(errBusy.detail.includes("/dev/ttyUSB0"));
  assert.ok(errBusy.hint.length > 10);

  const tc = detectFlashToolchains();
  assert.equal(typeof tc.available, "boolean");
});

test("Flash timeouts allow >300s via env vars and probeSerialController rejects non-serial files safely", async () => {
  const prevCompile = process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS;
  const prevUpload = process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS;
  try {
    delete process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS;
    delete process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS;
    const defs = resolveFlashTimeouts();
    assert.equal(defs.compileTimeoutMs, DEFAULT_COMPILE_TIMEOUT_MS);
    assert.equal(defs.uploadTimeoutMs, DEFAULT_UPLOAD_TIMEOUT_MS);
    assert.equal(defs.compileTimeoutMs, 900_000);
    assert.equal(defs.uploadTimeoutMs, 180_000);

    process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS = "1200000";
    process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS = "420000";
    const custom = resolveFlashTimeouts();
    assert.equal(custom.compileTimeoutMs, 1_200_000);
    assert.equal(custom.uploadTimeoutMs, 420_000);
  } finally {
    if (prevCompile === undefined) delete process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS;
    else process.env.SMARTHOME_FLASH_COMPILE_TIMEOUT_MS = prevCompile;
    if (prevUpload === undefined) delete process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS;
    else process.env.SMARTHOME_FLASH_UPLOAD_TIMEOUT_MS = prevUpload;
  }

  const tcAsync = await detectFlashToolchainsAsync();
  assert.equal(typeof tcAsync.available, "boolean");

  // Security: probeSerialController must NOT open or write to arbitrary existing files
  const tmpFile = path.join(os.tmpdir(), `sh-probe-guard-${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, "ORIGINAL_CONTENT", "utf8");
  try {
    const probeGuard = await probeSerialController(tmpFile);
    assert.equal(probeGuard.ok, false);
    assert.equal(probeGuard.error?.code, "NO_CONTROLLER");
    assert.equal(fs.readFileSync(tmpFile, "utf8"), "ORIGINAL_CONTENT");
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test("Protocol v2 WebSocket handshake, /api/ports, /api/ports/probe, and /api/admin/flash work properly without phantom devices", async () => {
  const testKey = "wizard-ports-test-key-2026";
  const srv = await startServer(testKey);
  const mcuSim = new McuSimulatorManager();

  try {
    const auth = await loginAdmin(srv.baseUrl);
    const hdrs = { "Content-Type": "application/json", Cookie: auth.cookie, "X-CSRF-Token": auth.csrf };

    // 1. /api/admin/firmware/bins & /api/ports respond cleanly
    const binsRes = await fetch(`${srv.baseUrl}/api/admin/firmware/bins`, { headers: hdrs });
    assert.equal(binsRes.status, 200);
    const binsJson = (await binsRes.json()) as { bins: unknown[] };
    assert.ok(Array.isArray(binsJson.bins));

    // 2. Flash failure on nonexistent port returns structured NO_CONTROLLER error and creates ZERO devices
    const beforeDevs = (await (await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: hdrs })).json()) as unknown[];
    const badFlashRes = await fetch(`${srv.baseUrl}/api/admin/flash`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ port: "/dev/ttyNONEXISTENT99", variant: "esp32s3", wifi_ssid: "TestNet", wifi_pass: "TestPass" }),
    });
    assert.equal(badFlashRes.status, 400);
    const badFlashJson = (await badFlashRes.json()) as { code: string; detail: string; hint: string };
    assert.equal(badFlashJson.code, "NO_CONTROLLER");
    assert.ok(badFlashJson.hint.length > 5);

    const afterBadDevs = (await (await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: hdrs })).json()) as unknown[];
    assert.equal(afterBadDevs.length, beforeDevs.length, "Failed flash must never leave behind partial/phantom device records");

    // 3. Register a virtual USB MCU via test bridge -> /api/ports and /api/ports/probe detect it
    const simMcu = mcuSim.create({
      name: "Test USB Macropad",
      board_id: "esp32s3-devkitc-1",
      chip: "ESP32-S3",
      connection_type: "usb",
      address: "/dev/ttyUSB9",
      mac: "AA:BB:CC:DD:01:02",
    });
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    await mcuSim.syncToBridge(bridge, simMcu.id);

    const portsRes = await fetch(`${srv.baseUrl}/api/ports`, { headers: hdrs });
    assert.equal(portsRes.status, 200);
    const portsJson = (await portsRes.json()) as { ports: Array<{ port: string; board_id: string }> };
    assert.ok(portsJson.ports.some((p) => p.port === "/dev/ttyUSB9"));

    const probeRes = await fetch(`${srv.baseUrl}/api/ports/probe`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ port: "/dev/ttyUSB9" }),
    });
    assert.equal(probeRes.status, 200);
    const probeJson = (await probeRes.json()) as { ok: boolean; reachable: boolean; smarthome_info?: { proto?: number } };
    assert.equal(probeJson.ok, true);
    assert.equal(probeJson.reachable, true);
    assert.equal(probeJson.smarthome_info?.proto, 2);

    // 4. Protocol v2 WS hello -> device_token -> proto=2 acknowledged cleanly
    const regRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "Proto v2 MCU",
        board_id: "esp32s3-devkitc-1",
        variant: "a",
        group_id: 1,
        connection_type: "websocket",
        address: "192.168.1.99",
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { device: { id: number }; token: string };

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/device`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ t: "hello", fw: "2.1.0", proto: 2, chip: "ESP32-S3" }));
      });
      ws.once("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as { t?: string };
        if (msg.t === "config" || msg.t === "sync") {
          resolve();
        } else {
          reject(new Error(`Unexpected message: ${raw.toString()}`));
        }
      });
      ws.once("error", reject);
    });
    ws.close();
    const devCheck = (await (await fetch(`${srv.baseUrl}/api/admin/devices`, { headers: hdrs })).json()) as Array<{ id: number; protocol_version?: number }>;
    assert.equal(devCheck.find((d) => d.id === regJson.device.id)?.protocol_version, 2);

    // 5. Protected firmware bin route blocks traversal and unknown names
    const travRes = await fetch(`${srv.baseUrl}/api/admin/firmware/bins/..%2Fpackage.json`, { headers: hdrs });
    assert.equal(travRes.status, 404);
    const missingBinRes = await fetch(`${srv.baseUrl}/api/admin/firmware/bins/does-not-exist.bin`, { headers: hdrs });
    assert.equal(missingBinRes.status, 404);

    // 6. Per-port flash lock (409) & POST /api/admin/flash/:job/cancel lifecycle
    const f1 = await fetch(`${srv.baseUrl}/api/admin/flash`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ port: "/dev/ttyUSB9", variant: "esp32s3", wifi_ssid: "TestNet", wifi_pass: "TestPass" }),
    });
    assert.equal(f1.status, 200);
    const f1Json = (await f1.json()) as { job: string };
    assert.ok(f1Json.job);

    // Second flash on same port while job is running must return 409 PORT_BUSY
    const f2 = await fetch(`${srv.baseUrl}/api/admin/flash`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ port: "/dev/ttyUSB9", variant: "esp32s3", wifi_ssid: "TestNet", wifi_pass: "TestPass" }),
    });
    assert.equal(f2.status, 409);
    const f2Json = (await f2.json()) as { code: string };
    assert.equal(f2Json.code, "PORT_BUSY");

    // Cancel running job -> state becomes cancelled and port lock is freed
    const cancelRes = await fetch(`${srv.baseUrl}/api/admin/flash/${encodeURIComponent(f1Json.job)}/cancel`, {
      method: "POST",
      headers: hdrs,
      body: "{}",
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { ok: boolean; job: { state: string } };
    assert.equal(cancelJson.ok, true);
    assert.equal(cancelJson.job.state, "cancelled");

    const f3 = await fetch(`${srv.baseUrl}/api/admin/flash`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ port: "/dev/ttyUSB9", variant: "esp32s3", wifi_ssid: "TestNet", wifi_pass: "TestPass" }),
    });
    assert.equal(f3.status, 200);
  } finally {
    await srv.stop();
  }
});

test("Macropad Studio raises compile limit above 5 minutes and aborts running compile cleanly with exit_code 0", async () => {
  const mpTimeouts = resolveMacropadFlashTimeouts();
  assert.equal(mpTimeouts.compileTimeoutMs, DEFAULT_MACROPAD_COMPILE_TIMEOUT_MS);
  assert.equal(mpTimeouts.uploadTimeoutMs, DEFAULT_MACROPAD_UPLOAD_TIMEOUT_MS);
  assert.ok(mpTimeouts.compileTimeoutMs > 300_000, "Compile timeout must exceed the legacy 5-minute limit");

  const prevCompile = process.env.MACROPAD_FLASH_COMPILE_TIMEOUT_MS;
  process.env.MACROPAD_FLASH_COMPILE_TIMEOUT_MS = "1500000";
  try {
    assert.equal(resolveMacropadFlashTimeouts().compileTimeoutMs, 1_500_000);
  } finally {
    if (prevCompile === undefined) delete process.env.MACROPAD_FLASH_COMPILE_TIMEOUT_MS;
    else process.env.MACROPAD_FLASH_COMPILE_TIMEOUT_MS = prevCompile;
  }

  assert.ok(formatStudioFlashError("MACROPAD_FLASH_CANCELLED").includes("Exit-Code 0"));
  assert.equal(formatStudioFlashError("FLASH_COMPILE_TIMEOUT").includes("über 5 Minuten"), false);

  const mpUiJs = fs.readFileSync(path.resolve(process.cwd(), "macropad-app", "public", "app.js"), "utf8");
  new vm.Script(mpUiJs, { filename: "macropad-app/public/app.js" });
  assert.ok(mpUiJs.includes("Abbrechen (Exit 0)"));
  assert.ok(mpUiJs.includes("/api/macropads/flash-jobs/"));

  // Integration check with a stub arduino-cli process that stays running during compile until cancelled
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mp-cancel-test-"));
  const binDir = path.join(tmpRoot, "bin");
  const dataDir = path.join(tmpRoot, "data");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const pidFile = path.join(tmpRoot, "compile.pid");
  const fakeCliPath = path.join(binDir, "arduino-cli");
  fs.writeFileSync(
    fakeCliPath,
    `#!/usr/bin/env bash
if [[ "$1" == "core" && "$2" == "list" ]]; then
  echo '[{"id":"esp32:esp32","installed":"3.3.13"}]'
  exit 0
fi
if [[ "$1" == "lib" && "$2" == "list" ]]; then
  echo '[{"library":{"name":"WebSockets"}},{"library":{"name":"ArduinoJson"}},{"library":{"name":"Adafruit NeoPixel"}}]'
  exit 0
fi
if [[ "$1" == "compile" ]]; then
  echo $$ > "${pidFile}"
  echo "Compiling fake ESP32 sketch..."
  sleep 30
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );

  const prevPath = process.env.PATH || "";
  const prevDataDir = process.env.MACROPAD_DATA_DIR;
  process.env.PATH = `${binDir}${path.delimiter}${prevPath}`;
  process.env.MACROPAD_DATA_DIR = dataDir;

  const mpApp = createMacropadApp({ desktop: false });
  const srv = http.createServer(mpApp);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const created = (await (
      await fetch(`${baseUrl}/api/macropads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Cancel Test Pad", board_id: "esp32s3-devkitc-1", cols: 2, rows: 2 }),
      })
    ).json()) as { id: string };

    const autoPinned = (await (
      await fetch(`${baseUrl}/api/macropads/${encodeURIComponent(created.id)}/auto-pins`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json()) as { controller: Record<string, unknown> };

    const startRes = await fetch(`${baseUrl}/api/macropads/${encodeURIComponent(created.id)}/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        controller: autoPinned.controller,
        port: "/dev/ttyUSB77",
        async: true,
        wifi_ssid: "TestWifi",
        wifi_pass: "TestPass",
      }),
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as { ok: boolean; job: string };
    assert.equal(startJson.ok, true);
    assert.ok(startJson.job);

    // Wait until fake arduino-cli compile enters sleep
    for (let i = 0; i < 40 && !fs.existsSync(pidFile); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(fs.existsSync(pidFile), "Fake arduino-cli compile process should have started");
    const compilePid = Number(fs.readFileSync(pidFile, "utf8").trim());
    assert.ok(compilePid > 0);

    // Cancel running job -> must return exit_code 0 & terminate compile child process
    const cancelRes = await fetch(`${baseUrl}/api/macropads/flash-jobs/${encodeURIComponent(startJson.job)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { ok: boolean; cancelled: boolean; exit_code: number; job: { state: string; exit_code: number } };
    assert.equal(cancelJson.ok, true);
    assert.equal(cancelJson.cancelled, true);
    assert.equal(cancelJson.exit_code, 0);

    // Poll until finalized
    let finalState = "";
    let finalExit: number | null = null;
    for (let i = 0; i < 30; i++) {
      const st = (await (await fetch(`${baseUrl}/api/macropads/flash-jobs/${encodeURIComponent(startJson.job)}`)).json()) as {
        state: string;
        exit_code: number | null;
      };
      finalState = st.state;
      finalExit = st.exit_code;
      if (st.state === "cancelled") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(finalState, "cancelled");
    assert.equal(finalExit, 0);

    // Verify compile child process was terminated
    await new Promise((r) => setTimeout(r, 150));
    let stillAlive = true;
    try {
      process.kill(compilePid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false, "Cancelled compile child process must no longer be running");
  } finally {
    srv.close();
    process.env.PATH = prevPath;
    if (prevDataDir === undefined) delete process.env.MACROPAD_DATA_DIR;
    else process.env.MACROPAD_DATA_DIR = prevDataDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
