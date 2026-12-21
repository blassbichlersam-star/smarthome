import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import { MqttClient, matchMqttTopic } from "../server/protocols/mqtt-client.js";
import { sendHttpDeviceCommand } from "../server/protocols/http-transport.js";
import { validateOutboundUrl } from "../server/protocols/net-guard.js";
import { isValidSerialPortPath, sendSerialDeviceCommand } from "../server/protocols/serial-transport.js";
import { Bundle, Device } from "../server/store.js";

function readVarInt(buf: Buffer, offset: number): { value: number; next: number } | null {
  let multiplier = 1;
  let value = 0;
  let idx = offset;
  while (idx < buf.length) {
    const b = buf[idx++];
    value += (b & 127) * multiplier;
    if ((b & 128) === 0) return { value, next: idx };
    multiplier *= 128;
  }
  return null;
}

function encodeVarInt(n: number): Buffer {
  const bytes: number[] = [];
  let x = n;
  do {
    let eb = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) eb |= 128;
    bytes.push(eb);
  } while (x > 0);
  return Buffer.from(bytes);
}

function buildMqttPublishPacket(topic: string, payload: string): Buffer {
  const tBuf = Buffer.from(topic, "utf8");
  const tLen = Buffer.alloc(2);
  tLen.writeUInt16BE(tBuf.length, 0);
  const pBuf = Buffer.from(payload, "utf8");
  const body = Buffer.concat([tLen, tBuf, pBuf]);
  return Buffer.concat([Buffer.from([0x30]), encodeVarInt(body.length), body]);
}

function startMockMqttBroker() {
  const published: Array<{ topic: string; payload: string }> = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    let rx = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length >= 2) {
        const header = rx[0];
        const vi = readVarInt(rx, 1);
        if (!vi || rx.length < vi.next + vi.value) break;
        const body = rx.subarray(vi.next, vi.next + vi.value);
        rx = rx.subarray(vi.next + vi.value);
        const type = header >> 4;
        if (type === 1) {
          // CONNECT -> CONNACK accepted
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (type === 3) {
          // PUBLISH (QoS 0 or 1)
          const qos = (header >> 1) & 0x03;
          const tLen = body.readUInt16BE(0);
          let pos = 2 + tLen;
          const topic = body.subarray(2, pos).toString("utf8");
          let pid = 0;
          if (qos > 0) {
            pid = body.readUInt16BE(pos);
            pos += 2;
          }
          const payload = body.subarray(pos).toString("utf8");
          published.push({ topic, payload });
          if (qos === 1) {
            const ack = Buffer.alloc(4);
            ack[0] = 0x40;
            ack[1] = 0x02;
            ack.writeUInt16BE(pid, 2);
            sock.write(ack);
          }
        } else if (type === 8) {
          // SUBSCRIBE -> SUBACK
          const pid = body.readUInt16BE(0);
          sock.write(Buffer.from([0x90, 0x03, (pid >> 8) & 0xff, pid & 0xff, 0x01]));
        } else if (type === 12) {
          // PINGREQ -> PINGRESP
          sock.write(Buffer.from([0xd0, 0x00]));
        }
      }
    });
  });
  return {
    server,
    published,
    sockets,
    listen: () =>
      new Promise<number>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          resolve((server.address() as net.AddressInfo).port);
        });
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

test("MqttClient connects to local TCP broker, publishes QoS1 with PUBACK, and parses Home Assistant discovery", async () => {
  const broker = startMockMqttBroker();
  const port = await broker.listen();
  const client = new MqttClient();

  try {
    client.configure({
      enabled: true,
      brokerUrl: `mqtt://127.0.0.1:${port}`,
      username: "smarthome",
      password: "secret",
      discoveryPrefix: "homeassistant",
    });

    const connected = await client.connect();
    assert.equal(connected, true);
    assert.equal(client.connected, true);

    const pubRes = await client.publish("smarthome/1/bundle/2/set", { on: true }, { qos: 1 });
    assert.equal(pubRes.ok, true);
    assert.ok(broker.published.some((p) => p.topic === "smarthome/1/bundle/2/set" && p.payload.includes(`"on":true`)));

    // Simulate broker sending a Home Assistant MQTT Discovery config message to client
    const haTopic = "homeassistant/switch/plug_01/relay/config";
    const haPayload = JSON.stringify({
      name: "Büro Steckdose",
      unique_id: "plug_01_relay",
      state_topic: "plug_01/stat/POWER",
      command_topic: "plug_01/cmnd/POWER",
    });
    for (const sock of broker.sockets) {
      sock.write(buildMqttPublishPacket(haTopic, haPayload));
    }
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(client.discovered.size, 1);
    const entry = Array.from(client.discovered.values())[0];
    assert.equal(entry.name, "Büro Steckdose");
    assert.equal(entry.component, "switch");
    assert.equal(matchMqttTopic("homeassistant/+/+/+/config", haTopic), true);
  } finally {
    client.disconnect();
    await broker.close();
  }
});

test("HTTP transport sends real JSON commands, evaluates status/rejection, and SSRF guard blocks cloud metadata IPs", async () => {
  const blocked = validateOutboundUrl("http://169.254.169.254/latest/meta-data", { allowLan: true });
  assert.equal(blocked.ok, false);

  let lastPayload: Record<string, unknown> | null = null;
  let forceReject = false;
  const httpServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      lastPayload = JSON.parse(body || "{}");
      if (forceReject) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: false, error: "Hardware-Relais blockiert" }));
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });

  const port = await new Promise<number>((resolve) => {
    httpServer.listen(0, "127.0.0.1", () => resolve((httpServer.address() as net.AddressInfo).port));
  });

  try {
    const dev: Device = {
      id: 10,
      device_uid: "dev_http_10",
      name: "HTTP Relais",
      kind: "microcontroller",
      board_id: "esp32-devkit-30",
      chip: "ESP32",
      manufacturer: "Espressif",
      model: "DevKit",
      connection_type: "http",
      address: "127.0.0.1",
      connection: { host: "127.0.0.1", port, http_endpoint: "/api/cmd" },
      group_id: 1,
      online: true,
    };
    const bundle: Bundle = {
      id: 3,
      device_id: 10,
      group_id: 1,
      name: "Deckenlampe",
      type: "switch",
      pins: [12],
      options: {},
      state: { on: false },
    };

    const okRes = await sendHttpDeviceCommand(dev, bundle, { 12: 1 }, { on: true });
    assert.equal(okRes.ok, true);
    assert.equal(lastPayload?.bundle_id, 3);

    forceReject = true;
    const errRes = await sendHttpDeviceCommand(dev, bundle, { 12: 0 }, { on: false });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.code, "HTTP_500");
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test("Serial transport validates paths and refuses missing ports without faking ACK", async () => {
  assert.equal(isValidSerialPortPath("/dev/ttyUSB0"), true);
  assert.equal(isValidSerialPortPath("/dev/ttyACM1"), true);
  assert.equal(isValidSerialPortPath("COM3"), true);
  assert.equal(isValidSerialPortPath("/etc/passwd"), false);

  const dev: Device = {
    id: 11,
    device_uid: "dev_ser_11",
    name: "USB Controller",
    kind: "microcontroller",
    board_id: "arduino-uno",
    chip: "ATmega328P",
    manufacturer: "Arduino",
    model: "Uno",
    connection_type: "serial",
    address: "/dev/ttyUSB999",
    connection: { serial_port: "/dev/ttyUSB999", baud_rate: 115200 },
    group_id: 1,
    online: false,
  };
  const bundle: Bundle = {
    id: 4,
    device_id: 11,
    group_id: 1,
    name: "Relais",
    type: "switch",
    pins: [4],
    options: {},
    state: { on: false },
  };

  const res = await sendSerialDeviceCommand({
    dev,
    bundle,
    pins: { 4: 1 },
    nextState: { on: true },
    commandId: "cmd_test_1",
    isTestInstance: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "SERIAL_PORT_NOT_FOUND");
  assert.notEqual(res.ackReceived, true);

  const badRes = await sendSerialDeviceCommand({
    dev: { ...dev, address: "/etc/passwd", connection: { serial_port: "/etc/passwd", baud_rate: 115200 } },
    bundle,
    pins: { 4: 1 },
    nextState: { on: true },
    commandId: "cmd_test_2",
    isTestInstance: false,
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, "SERIAL_PORT_INVALID");
});
