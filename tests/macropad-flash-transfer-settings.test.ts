import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyUploadSpeedToFqbn,
  buildArduinoCompileArgs,
  buildArduinoUploadArgs,
  clearMacropadBuildCaches,
  resolveSafeCompileJobs,
  shouldRetryUploadAtLowerBaud,
} from "../macropad-app/firmware-helper.js";
import { buildWindowsTrayScript } from "../macropad-app/service-policy.js";

test("firmware-helper: resolveSafeCompileJobs never returns 0 and caps Windows parallelism", () => {
  assert.equal(resolveSafeCompileJobs(1, "win32"), 1);
  assert.equal(resolveSafeCompileJobs(2, "win32"), 1);
  assert.equal(resolveSafeCompileJobs(4, "win32"), 2);
  assert.equal(resolveSafeCompileJobs(16, "win32"), 2);
  assert.equal(resolveSafeCompileJobs(1, "linux"), 1);
  assert.equal(resolveSafeCompileJobs(4, "linux"), 4);
  assert.equal(resolveSafeCompileJobs(16, "linux"), 4);
  assert.equal(resolveSafeCompileJobs(0, "win32"), 1);
});

test("firmware-helper: applyUploadSpeedToFqbn injects or replaces UploadSpeed cleanly", () => {
  assert.equal(
    applyUploadSpeedToFqbn("esp32:esp32:esp32", 115200),
    "esp32:esp32:esp32:UploadSpeed=115200",
  );
  assert.equal(
    applyUploadSpeedToFqbn("esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc", 115200),
    "esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,UploadSpeed=115200",
  );
  assert.equal(
    applyUploadSpeedToFqbn("esp32:esp32:esp32s3:UploadSpeed=921600,CDCOnBoot=cdc", 115200),
    "esp32:esp32:esp32s3:CDCOnBoot=cdc,UploadSpeed=115200",
  );
});

test("firmware-helper: shouldRetryUploadAtLowerBaud retries serial failures but not cancel or busy port", () => {
  assert.equal(shouldRetryUploadAtLowerBaud("Failed to connect to ESP32: Timed out waiting for packet header"), true);
  assert.equal(shouldRetryUploadAtLowerBaud("serial.serialutil.SerialTimeoutException"), true);
  assert.equal(shouldRetryUploadAtLowerBaud("A fatal error occurred: MD5 of file does not match data in flash"), true);
  assert.equal(shouldRetryUploadAtLowerBaud("FLASH_CANCELLED"), false);
  assert.equal(shouldRetryUploadAtLowerBaud("PORT_BUSY: COM3"), false);
  assert.equal(shouldRetryUploadAtLowerBaud("Access is denied."), false);
  assert.equal(shouldRetryUploadAtLowerBaud("Unknown unrelated error"), false);
});

test("firmware-helper: buildArduinoCompileArgs & buildArduinoUploadArgs always pass --verbose", () => {
  const compileArgs = buildArduinoCompileArgs({
    fqbn: "esp32:esp32:esp32c3",
    outputDir: "/tmp/out",
    sketchDir: "/tmp/sketch",
    jobs: 2,
  });
  assert.ok(compileArgs.includes("--verbose"));
  assert.ok(compileArgs.includes("--no-color"));
  assert.deepEqual(compileArgs.slice(compileArgs.indexOf("--jobs"), compileArgs.indexOf("--jobs") + 2), ["--jobs", "2"]);
  assert.equal(compileArgs.includes("--build-path"), false);

  const uploadArgs = buildArduinoUploadArgs({
    fqbn: "esp32:esp32:esp32",
    port: "COM3",
    inputDir: "/tmp/out",
    uploadSpeed: 115200,
  });
  assert.ok(uploadArgs.includes("--verbose"));
  assert.ok(uploadArgs.includes("--no-color"));
  assert.ok(uploadArgs.includes("esp32:esp32:esp32:UploadSpeed=115200"));
});

test("firmware-helper: clearMacropadBuildCaches removes only build cache dirs and preserves data", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mp-cache-test-"));
  try {
    const arduinoCache = path.join(tmp, "arduino-build-cache");
    const pioCache = path.join(tmp, "pio-build-cache");
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(arduinoCache, { recursive: true });
    fs.mkdirSync(pioCache, { recursive: true });
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.writeFileSync(path.join(arduinoCache, "a.o"), "x".repeat(1200));
    fs.writeFileSync(path.join(pioCache, "b.o"), "y".repeat(800));
    fs.writeFileSync(path.join(projectsDir, "keep.json"), '{"keep":true}');

    const result = clearMacropadBuildCaches(tmp);
    assert.deepEqual(result.removed.sort(), ["arduino-build-cache", "pio-build-cache"]);
    assert.equal(result.bytesFreed, 2000);
    assert.equal(fs.existsSync(arduinoCache), false);
    assert.equal(fs.existsSync(pioCache), false);
    assert.equal(fs.existsSync(path.join(projectsDir, "keep.json")), true);

    const second = clearMacropadBuildCaches(tmp);
    assert.deepEqual(second, { removed: [], bytesFreed: 0 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("service-policy: Windows tray script opens compact /service quick-menu on left-click", () => {
  const script = buildWindowsTrayScript({
    openServiceLabel: "Macropad Schnellmenue oeffnen",
    openStudioLabel: "Macropad Studio oeffnen",
  });
  assert.match(script, /OPEN_SERVICE/);
  assert.match(script, /OPEN_STUDIO/);
  assert.match(script, /Macropad Schnellmenue oeffnen/);
  assert.match(script, /Add_MouseClick/);
  assert.match(script, /Buttons\]::Left[\s\S]*OPEN_SERVICE/);
});

test("macropad server: settings toggle strictly blocks outbound server traffic & cache clear works", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mp-transfer-test-"));
  let smartHomeHits = 0;
  const mockSmartHome = http.createServer((_req, res) => {
    smartHomeHits += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => mockSmartHome.listen(0, "127.0.0.1", resolve));
  const shAddr = mockSmartHome.address() as { port: number };
  const shUrl = `http://127.0.0.1:${shAddr.port}`;

  const prevDataDir = process.env.MACROPAD_DATA_DIR;
  process.env.MACROPAD_DATA_DIR = dataDir;
  const { createMacropadApp } = await import("../macropad-app/server.js");

  let cleanupDone = false;
  const app = createMacropadApp({
    onCleanupReady: () => {
      cleanupDone = true;
    },
  });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Default settings allow transfer
    const s0 = await fetch(`${baseUrl}/api/settings`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(s0.server_transfer_enabled, true);

    // 2. Clear cache route deletes cache directories
    fs.mkdirSync(path.join(dataDir, "arduino-build-cache"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "arduino-build-cache", "obj.bin"), "abcd1234");
    const cleared = await fetch(`${baseUrl}/api/esp32/clear-cache`, { method: "POST" }).then(
      (r) => r.json() as Promise<{ ok: boolean; removed: string[]; bytes_freed: number }>,
    );
    assert.equal(cleared.ok, true);
    assert.deepEqual(cleared.removed, ["arduino-build-cache"]);
    assert.equal(cleared.bytes_freed, 8);

    // 3. Create/fetch project and attach mock SmartHome URL
    const list = await fetch(`${baseUrl}/api/macropads`).then((r) => r.json() as Promise<Array<{ id: string }>>);
    assert.ok(list.length > 0);
    const id = list[0].id;
    await fetch(`${baseUrl}/api/macropads/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        smarthome_url: shUrl,
        smarthome_plugin_key: "secret-key",
        plugin_connected: true,
      }),
    });

    // 4. Disable server data transfer
    const updatedSettings = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ server_transfer_enabled: false, default_execution_mode: "raw_events" }),
    }).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(updatedSettings.server_transfer_enabled, false);
    assert.equal(updatedSettings.default_execution_mode, "raw_events");

    // 5. All outbound SmartHome endpoints must reject with 403 SERVER_TRANSFER_DISABLED and zero hits
    for (const ep of [
      { path: "/api/smarthome/connect", body: { controller_id: id, url: shUrl, plugin_key: "secret-key" } },
      { path: "/api/smarthome/pairing-status", body: { controller_id: id, url: shUrl, request_id: "r1", pairing_secret: "s1" } },
      { path: "/api/smarthome/trigger", body: { controller_id: id, control_id: "btn_1", trigger: "click" } },
    ]) {
      const r = await fetch(`${baseUrl}${ep.path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ep.body),
      });
      assert.equal(r.status, 403, `${ep.path} should return 403 when transfer disabled`);
      const body = (await r.json()) as { code?: string };
      assert.equal(body.code, "SERVER_TRANSFER_DISABLED");
    }
    assert.equal(smartHomeHits, 0, "SmartHome server must receive zero requests when disabled");

    // 6. Generated firmware must disable SmartHome plugin and omit server URL/token
    const fwResp = await fetch(`${baseUrl}/api/macropads/${encodeURIComponent(id)}/firmware`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(fwResp.status, 200);
    const fw = (await fwResp.json()) as {
      sketchIno?: string;
      pluginEnabled?: boolean;
      files?: Record<string, string>;
    };
    assert.equal(fw.pluginEnabled, false);
    const combined = `${fw.sketchIno || ""}\n${Object.values(fw.files || {}).join("\n")}`;
    assert.equal(combined.includes(shUrl), false);
    assert.equal(combined.includes("secret-key"), false);
    assert.match(combined, /#define SMARTHOME_PLUGIN_ENABLED 0|SMARTHOME_ENABLED\s*=\s*false|pluginEnabled.*0/i);

    // 7. /api/service/status mirrors server_transfer_enabled
    const svc = await fetch(`${baseUrl}/api/service/status`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(svc.server_transfer_enabled, false);
    assert.equal(svc.default_execution_mode, "raw_events");
  } finally {
    await fetch(`${baseUrl}/api/app/shutdown`, { method: "POST" }).catch(() => {});
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    await new Promise<void>((resolve) => mockSmartHome.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.MACROPAD_DATA_DIR;
    else process.env.MACROPAD_DATA_DIR = prevDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
    assert.equal(cleanupDone, true, "shutdown cleanup callback should run");
  }
});

test("website & server: Macropad & Service admin menu and server transfer guards exist", () => {
  const webAppJs = fs.readFileSync(path.resolve("public/app.js"), "utf8");
  assert.match(webAppJs, /\["macropad",\s*"Macropad & Service",\s*"cpu"\]/);
  assert.match(webAppJs, /function renderAdminMacropad\(body\)/);
  assert.match(webAppJs, /macropad_data_transfer_enabled/);
  assert.match(webAppJs, /macropad_background_service_enabled/);
  assert.match(webAppJs, /macropad_default_execution_mode/);
  assert.match(webAppJs, /\/api\/admin\/macropad\/clear-cache/);

  const srvCombined = [
    "server/index.ts",
    "server/routes/admin-settings.ts",
    "server/routes/macropad-plugin.ts",
  ]
    .map((rel) => fs.readFileSync(path.resolve(rel), "utf8"))
    .join("\n");
  const guardMatches = srvCombined.match(/isMacropadDataTransferEnabled\(\)/g) || [];
  assert.ok(guardMatches.length >= 6, `Expected >= 6 transfer guards across server sources, found ${guardMatches.length}`);
  assert.match(srvCombined, /app\.post\("\/api\/admin\/macropad\/clear-cache"/);

  const svcJs = fs.readFileSync(path.resolve("macropad-app/public/service.js"), "utf8");
  assert.match(svcJs, /svcServerTransferToggle/);
  assert.match(svcJs, /settings_updated/);
});

test("flash 20% fix: standalone HTTP firmware omits undeclared WS/Preferences symbols and polling disables caching", async () => {
  const { loadBoards } = await import("../server/boards.js");
  const { buildModularMacropadFirmware } = await import("../server/firmware-modules/builder.js");
  const { normalizeMacropadController } = await import("../server/macropad.js");

  const boards = loadBoards(path.resolve("boards"));
  const board = boards["esp32s3-devkitc-1"];
  assert.ok(board, "esp32s3-devkitc-1 board must exist");

  const ctrl = normalizeMacropadController(
    {
      id: "mp_http_only",
      name: "HTTP Test",
      board_id: "esp32s3-devkitc-1",
      plugin_connected: false,
      direct_targets: [
        { id: "t1", name: "WLED", transport: "http_json", http_url: "http://192.168.1.50/json/state" },
      ],
    },
    "mp_http_only",
  );
  const fw = buildModularMacropadFirmware(ctrl, { board, wifiSsid: "W", wifiPass: "P" });
  assert.equal(fw.pluginEnabled, false);
  assert.equal(fw.useDirectHttp, true);
  assert.equal(fw.useDirectBle, false);

  const serialStart = fw.sketchIno.indexOf("void pollMacropadSerial()");
  const serialEnd = fw.sketchIno.indexOf("template <typename T>", serialStart);
  assert.ok(serialStart >= 0 && serialEnd > serialStart);
  const serialBlock = fw.sketchIno.slice(serialStart, serialEnd);
  assert.equal(/\bwsReady\s*\?/.test(serialBlock), false, "standalone HTTP firmware must not reference undeclared wsReady");
  assert.equal(/\bwsPendingApproval\s*\?/.test(serialBlock), false, "standalone HTTP firmware must not reference undeclared wsPendingApproval");
  assert.equal(/\bPreferences\s+\w+;/.test(serialBlock), false, "standalone HTTP firmware must not reference unincluded Preferences");

  const serverTs = fs.readFileSync(path.resolve("macropad-app/server.ts"), "utf8");
  assert.match(serverTs, /resolveArduinoBuildCacheDir\(/, "arduino-cli compile must reuse persistent per-FQBN build cache");
  assert.match(serverTs, /unknown flag\.\*--jobs/i, "arduino-cli compile must retry without --jobs on older CLI versions");
  assert.match(serverTs, /Cache-Control",\s*"no-store/, "flash-jobs GET endpoint must disable caching");

  const appJs = fs.readFileSync(path.resolve("macropad-app/public/app.js"), "utf8");
  const noStorePolls = appJs.match(/\/api\/macropads\/flash-jobs\/[^\n]+cache:\s*"no-store"/g) || [];
  assert.equal(noStorePolls.length, 2, "both Flash modal and Setup Wizard modal must poll flash-jobs with cache: no-store");
  const progressBars = appJs.match(/data-flash-pct/g) || [];
  assert.ok(progressBars.length >= 4, "both Flash modal and Setup Wizard modal must render and update [data-flash-pct]");
});

