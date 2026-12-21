import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { SmarthomeDatabase } from "../server/db.js";
import { generateMicrocontrollerFirmware, parseMqttBrokerUrl } from "../server/firmware.js";
import { generateMacropadSerialInfoCpp } from "../server/firmware-modules/protocol-v2.js";
import { OtaManager } from "../server/ota.js";
import { MqttClient } from "../server/protocols/mqtt-client.js";
import { isForbiddenIp, safeOutboundFetch } from "../server/protocols/net-guard.js";
import { sendSerialDeviceCommand } from "../server/protocols/serial-transport.js";
import { Store } from "../server/store.js";
import { Device } from "../server/devices.js";
import { flashJobs, pruneCompletedFlashJobs } from "../server/flasher.js";

function makeSampleDevice(overrides: Partial<Device> = {}): Device {
  return {
    id: 42,
    device_uid: "uid-audit-42",
    name: "Audit ESP",
    kind: "microcontroller",
    device_role: "microcontroller",
    board_id: "esp32-devkit-30",
    chip: "ESP32",
    manufacturer: "Espressif",
    model: "ESP32 DevKit",
    connection_type: "websocket",
    address: "192.168.1.50",
    group_id: 1,
    connection: {},
    pins: [],
    status: "online",
    connectivity_status: "online",
    last_seen: new Date().toISOString(),
    ...overrides,
  } as Device;
}

test("net-guard: blocks NAT64 and 6to4 private/metadata IPv6 addresses", () => {
  assert.equal(isForbiddenIp("64:ff9b::169.254.169.254", true).forbidden, true);
  assert.equal(isForbiddenIp("64:ff9b::127.0.0.1", false).forbidden, true);
  assert.equal(isForbiddenIp("64:ff9b::192.168.1.1", false).forbidden, true);
  assert.equal(isForbiddenIp("2002:7f00:0001::1", false).forbidden, true);
  assert.equal(isForbiddenIp("2002:a9fe:a9fe::1", true).forbidden, true);
  assert.equal(isForbiddenIp("64:ff9b::8.8.8.8", false).forbidden, false);
});

test("net-guard: strips sensitive headers on cross-origin redirects and caps response size", async () => {
  let receivedHeadersOnTarget: http.IncomingHttpHeaders = {};
  const targetServer = http.createServer((req, res) => {
    receivedHeadersOnTarget = req.headers;
    if (req.url === "/big") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("x".repeat(32 * 1024));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", r));
  const targetAddr = targetServer.address() as net.AddressInfo;

  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(302, {
      Location: `http://127.0.0.1:${targetAddr.port}/dest`,
    });
    res.end();
  });
  await new Promise<void>((r) => redirectServer.listen(0, "127.0.0.1", r));
  const redirAddr = redirectServer.address() as net.AddressInfo;

  try {
    const resp = await safeOutboundFetch(
      `http://127.0.0.1:${redirAddr.port}/start`,
      {
        method: "GET",
        headers: {
          Authorization: "Bearer super-secret-token",
          Cookie: "sid=abc123",
          "X-Api-Key": "secret-key",
          Accept: "application/json",
        },
        maxRedirects: 2,
      },
      { allowLan: true },
    );
    assert.equal(resp.status, 200);
    assert.equal(receivedHeadersOnTarget.authorization, undefined);
    assert.equal(receivedHeadersOnTarget.cookie, undefined);
    assert.equal(receivedHeadersOnTarget["x-api-key"], undefined);
    assert.equal(receivedHeadersOnTarget.accept, "application/json");

    await assert.rejects(
      () =>
        safeOutboundFetch(
          `http://127.0.0.1:${targetAddr.port}/big`,
          { maxResponseBytes: 4096 },
          { allowLan: true },
        ),
      (err: Error & { code?: string }) => err.code === "RESPONSE_TOO_LARGE",
    );
  } finally {
    redirectServer.close();
    targetServer.close();
  }
});

test("mqtt-client: rejects malformed >4-byte varint, handles IPv6 URL host, and removes discovery entries on empty payload", async () => {
  const client = new MqttClient();
  // Simulate discovery populate & empty-payload removal
  const internal = client as unknown as {
    handleIncomingMessage: (topic: string, msg: string) => void;
    drainPackets: (cb?: (ok: boolean, err?: string) => void) => void;
    rxBuf: Buffer;
  };
  internal.handleIncomingMessage(
    "homeassistant/switch/node1/relay1/config",
    JSON.stringify({ name: "Relay 1", unique_id: "custom_uid_123" }),
  );
  assert.equal(client.discovered.size, 1);
  assert.ok(client.discovered.has("custom_uid_123"));
  internal.handleIncomingMessage("homeassistant/switch/node1/relay1/config", "");
  assert.equal(client.discovered.size, 0, "Empty retained discovery payload must remove custom unique_id entry");

  // Malformed >4-byte varint must invoke protocol error callback
  let protoError: string | undefined;
  internal.rxBuf = Buffer.from([0x30, 0x80, 0x80, 0x80, 0x80, 0x01]);
  internal.drainPackets((ok, err) => {
    assert.equal(ok, false);
    protoError = err;
  });
  assert.ok(protoError && protoError.includes("Remaining Length"));

  // IPv6 host bracket stripping verified via ephemeral IPv6 loopback if available (otherwise skip gracefully)
  let ipv6ConnectHost: string | null = null;
  const origConnect = net.connect;
  (net as unknown as { connect: typeof net.connect }).connect = ((opts: net.NetConnectOpts) => {
    if (typeof opts === "object" && opts !== null && "host" in opts) {
      ipv6ConnectHost = String(opts.host);
    }
    const fakeSock = new net.Socket();
    queueMicrotask(() => fakeSock.destroy(new Error("stubbed")));
    return fakeSock;
  }) as typeof net.connect;
  try {
    client.config = { enabled: true, brokerUrl: "mqtt://[::1]:1883" };
    await client.connect();
    assert.equal(ipv6ConnectHost, "::1");
  } finally {
    (net as unknown as { connect: typeof net.connect }).connect = origConnect;
    client.disconnect();
  }
});

test("firmware: removes setInsecure, verifies SHA-256 on ESP32 & ESP8266, fixes root WS path, parses MQTT IPv6/TLS, and caps serial buffer", () => {
  const esp32 = generateMicrocontrollerFirmware({
    device: makeSampleDevice({ board_id: "esp32-devkit-30", chip: "ESP32", connection_type: "mqtt" }),
    token: "42.secret",
    serverWsUrl: "wss://hub.example.com/",
    wifiSsid: "HomeNet",
    wifiPass: "SuperSecretWifi",
    boardName: "ESP32 DevKit",
    chip: "ESP32",
    mqttBroker: "mqtts://[::1]:8884",
  });
  assert.equal(esp32.ws_url, "wss://hub.example.com/ws/device");
  assert.equal(esp32.code.includes("setInsecure"), false);
  assert.ok(esp32.code.includes("mbedtls_sha256_context"));
  assert.ok(esp32.code.includes("Update.abort()"));
  assert.ok(esp32.code.includes("HTTPC_DISABLE_FOLLOW_REDIRECTS"));
  assert.ok(esp32.code.includes('String mqttHost = "::1";'));
  assert.ok(esp32.code.includes("uint16_t mqttPort = 8884;"));
  assert.ok(esp32.code.includes("bool mqttUseTls = true;"));
  assert.ok(esp32.code.includes("MAX_SERIAL_LINE_LEN"));
  assert.ok(esp32.code.includes("lastMqttRetryMs"));

  const esp8266 = generateMicrocontrollerFirmware({
    device: makeSampleDevice({ board_id: "esp8266-nodemcu", chip: "ESP8266" }),
    token: "42.secret",
    serverWsUrl: "wss://hub.example.com",
    wifiSsid: "HomeNet",
    wifiPass: "SuperSecretWifi",
    boardName: "NodeMCU ESP8266",
    chip: "ESP8266",
    rootCaPem: "-----BEGIN CERTIFICATE-----\nMIIBTEST\n-----END CERTIFICATE-----",
  });
  assert.equal(esp8266.ws_url, "wss://hub.example.com/ws/device");
  assert.equal(esp8266.code.includes("setInsecure"), false);
  assert.equal(esp8266.code.includes("// ESP8266httpUpdate.update"), false);
  assert.ok(esp8266.code.includes("br_sha256_context"));
  assert.ok(esp8266.code.includes("setTrustAnchors"));
  assert.ok(esp8266.code.includes("HAS_SERVER_ROOT_CA = true;"));

  assert.deepEqual(parseMqttBrokerUrl("tls://broker.local"), { host: "broker.local", port: 8883, useTls: true });
  assert.deepEqual(parseMqttBrokerUrl("mqtt://[::1]:1885"), { host: "::1", port: 1885, useTls: false });

  const mpSerial = generateMacropadSerialInfoCpp({ chip: "ESP32-S3", controllerId: "mp1", hasWifi: true });
  assert.ok(mpSerial.includes("mpSerialLine.length() < 1024"));
});

test("ota: rejects board-specific release when device board_id is missing", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-ota-audit-"));
  try {
    const store = new Store({
      NODE_ENV: "production",
      SMARTHOME_DATA_DIR: tmpDir,
      SMARTHOME_SECRET_KEY: "OtaAuditSecret!2026",
      SMARTHOME_ADMIN_PASSWORD: "AdminSuperSafePassword!2026",
    });
    try {
      const ota = new OtaManager(store);
      const bin = Buffer.from("firmware-binary-content");
      const rel = ota.registerRelease({
        version: "2.1.0",
        chip: "ESP32",
        board_id: "esp32-s3-special",
        filename: "fw.bin",
        binaryBase64: bin.toString("base64"),
        expected_sha256: crypto.createHash("sha256").update(bin).digest("hex"),
      });
      assert.equal(ota.isReleaseCompatibleWithDevice(rel, { chip: "ESP32", board_id: "" }).ok, false);
      assert.equal(ota.isReleaseCompatibleWithDevice(rel, { chip: "ESP32", board_id: null }).ok, false);
      assert.equal(ota.isReleaseCompatibleWithDevice(rel, { chip: "ESP32", board_id: "esp32-s3-special" }).ok, true);
    } finally {
      store.db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("serial-transport: rejects invalid non-serial device paths before open", async () => {
  const res = await sendSerialDeviceCommand({
    dev: makeSampleDevice({ address: "/etc/passwd", connection: { serial_port: "/etc/passwd" } }),
    bundle: { id: 1 } as never,
    pins: {},
    nextState: {},
    commandId: "cmd-1",
    isTestInstance: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "SERIAL_PORT_INVALID");
});

test("db: lockfile blocks concurrent second instance, recovers stale dead PID lock, and releases on close", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-dblock-"));
  const dbPath = path.join(tmpDir, "smarthome-production.sqlite");
  const lockPath = `${dbPath}.lock`;
  try {
    const db1 = new SmarthomeDatabase(dbPath);
    assert.ok(fs.existsSync(lockPath));
    assert.throws(
      () => new SmarthomeDatabase(dbPath),
      (err: Error & { code?: string }) => err.code === "SQLITE_DB_LOCKED",
    );
    db1.close();
    assert.equal(fs.existsSync(lockPath), false);

    // Simulate stale lock from a non-existent PID
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999 }), "utf8");
    const db2 = new SmarthomeDatabase(dbPath);
    assert.ok(fs.existsSync(lockPath));
    db2.close();
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("flasher: pruneCompletedFlashJobs caps finished jobs while keeping running jobs", () => {
  flashJobs.clear();
  for (let i = 0; i < 120; i++) {
    flashJobs.set(`done-${i}`, {
      id: `done-${i}`,
      port: "/dev/ttyUSB0",
      variant: "esp32",
      state: "done",
      stage: "done",
      pct: 100,
      msg: "done",
      device: null,
    });
  }
  flashJobs.set("running-1", {
    id: "running-1",
    port: "/dev/ttyUSB1",
    variant: "esp32",
    state: "running",
    stage: "upload",
    pct: 50,
    msg: "running",
    device: null,
  });
  pruneCompletedFlashJobs();
  assert.ok(flashJobs.has("running-1"));
  assert.equal(flashJobs.size, 101);
  flashJobs.clear();
});

test("sw.js: notificationclick enforces same-origin URL and navigates existing window", async () => {
  const swSource = fs.readFileSync(path.resolve(process.cwd(), "public", "sw.js"), "utf8");
  assert.match(swSource, /const CACHE_NAME = "smarthome-shell-v\d+";/);

  const listeners: Record<string, (ev: unknown) => void> = {};
  const calls: string[] = [];
  const fakeClient = {
    url: "https://home.local/",
    async navigate(url: string) {
      calls.push(`navigate:${url}`);
      return {
        async focus() {
          calls.push("focus-navigated");
        },
      };
    },
    async focus() {
      calls.push("focus-existing");
    },
  };
  const sandbox = {
    URL,
    Promise,
    console,
    self: {
      location: { origin: "https://home.local" },
      addEventListener(name: string, fn: (ev: unknown) => void) {
        listeners[name] = fn;
      },
      clients: {
        matchAll: async () => [fakeClient],
        openWindow: async (url: string) => calls.push(`openWindow:${url}`),
      },
    },
  };
  vm.runInNewContext(swSource, sandbox);

  let waitPromise: Promise<unknown> | undefined;
  listeners.notificationclick({
    notification: { close: () => {}, data: { url: "/#devices" } },
    waitUntil: (p: Promise<unknown>) => {
      waitPromise = p;
    },
  });
  await waitPromise;
  assert.deepEqual(calls, ["navigate:https://home.local/#devices", "focus-navigated"]);

  calls.length = 0;
  listeners.notificationclick({
    notification: { close: () => {}, data: { url: "https://evil.example/phish" } },
    waitUntil: (p: Promise<unknown>) => {
      waitPromise = p;
    },
  });
  await waitPromise;
  // Already open at https://home.local/ -> focuses existing without redirecting to evil origin
  assert.deepEqual(calls, ["focus-existing"]);

  calls.length = 0;
  fakeClient.url = "https://home.local/#devices";
  listeners.notificationclick({
    notification: { close: () => {}, data: { url: "https://evil.example/phish" } },
    waitUntil: (p: Promise<unknown>) => {
      waitPromise = p;
    },
  });
  await waitPromise;
  assert.deepEqual(calls, ["navigate:https://home.local/", "focus-navigated"]);
});

test("infrastructure files: Dockerfile, docker-compose.yml and install.sh reflect audit repairs", () => {
  const dockerfile = fs.readFileSync(path.resolve(process.cwd(), "Dockerfile"), "utf8");
  assert.ok(dockerfile.includes("bun.lock*"));
  assert.ok(dockerfile.includes("[ -f package-lock.json ]"));
  assert.ok(dockerfile.includes("chmod -R a+rX,go-w /app"));

  const compose = fs.readFileSync(path.resolve(process.cwd(), "docker-compose.yml"), "utf8");
  assert.ok(compose.includes("smarthome_ble_data"));
  assert.ok(compose.includes("SMARTHOME_BLE_PORT:-3001"));
  assert.ok(compose.includes("cap_drop:"));
  assert.ok(compose.includes("condition: service_healthy"));
  assert.ok(compose.includes("127.0.0.1}:1883:1883"));

  const installer = fs.readFileSync(path.resolve(process.cwd(), "install.sh"), "utf8");
  assert.ok(installer.includes("smarthome-production.sqlite"));
  assert.ok(installer.includes("ProtectSystem=strict"));
  assert.ok(installer.includes("NoNewPrivileges=true"));
  assert.ok(installer.includes('chown -R "root:${SERVICE_USER}" "$INSTALL_DIR"'));
});
