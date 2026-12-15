import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BLE_PLUGINS,
  detectBleProfile,
  DuoCoStripPlugin,
  GOVEE_KEEPALIVE_HEX,
  GOVEE_KEEPALIVE_INTERVAL_MS,
  GoveeH617APlugin,
  isRandomMacPlugin,
  MagicLanternPlugin,
  matchPlugin,
} from "../server/ble.js";
import { TestBridgeClient } from "../test-suite/bridge-client.js";
import { BleSimulatorManager } from "../test-suite/simulators/ble-sim.js";

async function startTestServer(testKey: string) {
  const port = 34000 + Math.floor(Math.random() * 9000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-ble-test-"));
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
  const setCookie = res.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";")[0];
  return { cookie, csrf: json.csrf_token };
}

test("duoCo Strip (SHY-V8.1.9R8578 / ELK-BLEDOM) generates verified RGB, brightness, and power packets", () => {
  assert.equal(matchPlugin({ address: "BE:59:30:00:05:AD", name: "SHY-V8.1.9R8578" }).id, "duoco_strip");
  assert.equal(isRandomMacPlugin("duoco_strip"), true);

  const onRes = DuoCoStripPlugin.encode({ on: true, brightness: 100, color: "#FFFFFF" }, "hex", { on: true });
  assert.equal(onRes.packetsHex[0], "7e 07 04 ff 00 01 02 01 ef");
  assert.equal(onRes.packetsHex.length, 3);

  const offRes = DuoCoStripPlugin.encode({ on: false }, "hex", { on: true });
  assert.deepEqual(offRes.packetsHex, ["7e 07 04 00 00 00 02 01 ef"]);

  const redRes = DuoCoStripPlugin.encode({ on: true, color: "#FF0000" }, "hex", { color: true });
  assert.deepEqual(redRes.packetsHex, ["7e 07 05 03 ff 00 00 10 ef"]);

  const br50 = DuoCoStripPlugin.encode({ on: true, brightness: 50 }, "hex", { brightness: true });
  assert.deepEqual(br50.packetsHex, ["7e 04 01 32 ff ff 00 ef"]);

  const br100 = DuoCoStripPlugin.encode({ on: true, brightness: 100 }, "hex", { brightness: true });
  assert.deepEqual(br100.packetsHex, ["7e 04 01 64 ff ff 00 ef"]);

  assert.deepEqual(DuoCoStripPlugin.decode?.("7e 07 05 03 ff 00 00 10 ef"), { color: "#ff0000" });
  assert.deepEqual(DuoCoStripPlugin.decode?.("7e 07 04 ff 00 01 02 01 ef"), { on: true });
  assert.deepEqual(DuoCoStripPlugin.decode?.("7e 07 04 00 00 00 02 01 ef"), { on: false });
});

test("Magic Lantern (MELK-OA21) generates verified GRB color, brightness, and power packets", () => {
  const detection = detectBleProfile({ address: "BE:16:A2:00:0F:6D", name: "MELK-OA21", service_uuids: ["fff0"] });
  assert.equal(detection.plugin.id, "magic_lantern");
  assert.equal(detection.confidence, "high");
  assert.equal(isRandomMacPlugin("magic_lantern"), true);
  assert.ok(BLE_PLUGINS.magic_lantern);

  // Color RGB #FF2288 must be transmitted in GRB byte order: 22 ff 88
  const colorRes = MagicLanternPlugin.encode({ on: true, color: "#FF2288" }, "hex", { color: true });
  assert.deepEqual(colorRes.packetsHex, ["7e 07 05 03 22 ff 88 10 ef"]);

  const decodedColor = MagicLanternPlugin.decode?.("7e 07 05 03 22 ff 88 10 ef");
  assert.deepEqual(decodedColor, { color: "#ff2288" });

  const brRes = MagicLanternPlugin.encode({ on: true, brightness: 64 }, "hex", { brightness: true });
  assert.deepEqual(brRes.packetsHex, ["7e 04 01 40 01 ff ff 00 ef"]);

  const onRes = MagicLanternPlugin.encode({ on: true, brightness: 100, color: "#FFFFFF" }, "hex", { on: true });
  assert.equal(onRes.packetsHex[0], "7e 04 04 f0 00 01 ff 00 ef");
  assert.equal(onRes.packetsHex.length, 3);

  const offRes = MagicLanternPlugin.encode({ on: false }, "hex", { on: true });
  assert.deepEqual(offRes.packetsHex, ["7e 04 04 00 00 00 ff 00 ef"]);
});

test("Govee H617A builds exact 20-byte XOR packets, clamps brightness 1..100, and exposes 2s keep-alive frame", () => {
  assert.equal(GOVEE_KEEPALIVE_INTERVAL_MS, 2000);
  const kaBytes = GOVEE_KEEPALIVE_HEX.split(" ").map((x) => Number.parseInt(x, 16));
  assert.equal(kaBytes.length, 20);
  assert.equal(kaBytes[0], 0xaa);
  assert.equal(kaBytes[1], 0x01);
  assert.equal(kaBytes[19], kaBytes.slice(0, 19).reduce((a, b) => a ^ b, 0));

  const brZero = GoveeH617APlugin.encode({ on: true, brightness: 0 }, "hex", { brightness: true });
  assert.ok(brZero.packetsHex[0].startsWith("33 04 01 00"), "Brightness 0 must clamp to 1 per Govee spec (1..100)");

  const det = detectBleProfile({ address: "E6:55:85:86:1F:79", name: "Govee_H617A_1F79", service_uuids: ["00010203-0405-0607-0809-0a0b0c0d1910"] });
  assert.equal(det.plugin.id, "govee_h617a");
  assert.equal(det.ambiguous, false);
});

test("BLE scan, ambiguity detection, batch add, random-MAC rebinding, and group control work end-to-end", async () => {
  const testKey = "ble-strips-e2e-key-2026";
  const srv = await startTestServer(testKey);
  const bleSim = new BleSimulatorManager();

  const duocoSim = bleSim.createFromInput({
    template_id: "duoco_strip",
    name: "SHY-V8.1.9R8578",
    address: "BE:59:30:00:05:AD",
    rssi: -52,
  });
  const magicSim = bleSim.createFromInput({
    template_id: "magic_lantern",
    name: "MELK-OA21",
    address: "BE:16:A2:00:0F:6D",
    rssi: -58,
  });
  const goveeSim = bleSim.createFromInput({
    template_id: "govee_h617a",
    name: "Govee_H617A_1F79",
    address: "E6:55:85:86:1F:79",
    rssi: -61,
  });

  try {
    const auth = await loginAdmin(srv.baseUrl);
    const hdrs = { "Content-Type": "application/json", Cookie: auth.cookie, "X-CSRF-Token": auth.csrf };
    const bridge = new TestBridgeClient(srv.baseUrl, testKey);
    await bridge.verifyTestTarget();
    await bleSim.syncToBridge(bridge, duocoSim.address);
    await bleSim.syncToBridge(bridge, magicSim.address);
    await bleSim.syncToBridge(bridge, goveeSim.address);

    // 1. Scan returns all 3 devices with correct plugin auto-detection
    const scanRes = await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: "{}" });
    assert.equal(scanRes.status, 200);
    const scanJson = (await scanRes.json()) as {
      discovered: Array<{ address: string; name: string; plugin: string }>;
      all_devices: Array<{ address: string; already_added: boolean }>;
    };
    assert.equal(scanJson.discovered.length, 3);
    assert.equal(scanJson.discovered.find((d) => d.name === "SHY-V8.1.9R8578")?.plugin, "duoco_strip");
    assert.equal(scanJson.discovered.find((d) => d.name === "MELK-OA21")?.plugin, "magic_lantern");
    assert.equal(scanJson.discovered.find((d) => d.name === "Govee_H617A_1F79")?.plugin, "govee_h617a");

    // 2. Create a room group and batch-add all 3 strips at once
    const grpRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ name: "LED Wohnzimmer" }),
    });
    assert.equal(grpRes.status, 200);
    const grp = (await grpRes.json()) as { group?: { id: number }; id?: number };
    const gid = grp.group?.id ?? grp.id!;

    const batchRes = await fetch(`${srv.baseUrl}/api/devices/ble/batch`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        default_group_id: gid,
        items: scanJson.discovered.map((d) => ({
          name: d.name,
          address: d.address,
          plugin_id: d.plugin,
          group_id: gid,
        })),
      }),
    });
    assert.equal(batchRes.status, 201);
    const batchJson = (await batchRes.json()) as { created: Array<{ device: { id: number; name: string }; bundle_id: number }>; skipped: unknown[] };
    assert.equal(batchJson.created.length, 3);
    assert.equal(batchJson.skipped.length, 0);

    // 3. Re-scan shows already_added=true in all_devices and 0 new in discovered
    const scan2Res = await fetch(`${srv.baseUrl}/api/ble/scan`, { method: "POST", headers: hdrs, body: "{}" });
    const scan2 = (await scan2Res.json()) as { discovered: unknown[]; all_devices: Array<{ already_added: boolean }> };
    assert.equal(scan2.discovered.length, 0);
    assert.equal(scan2.all_devices.filter((d) => d.already_added).length, 3);

    // 4. Random-MAC duplicate guard: adding another MELK-OA21 with rotated MAC must be rejected (409)
    const dupRes = await fetch(`${srv.baseUrl}/api/devices/ble`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        name: "MELK-OA21",
        address: "BE:16:A2:99:88:77",
        plugin_id: "magic_lantern",
        group_id: gid,
      }),
    });
    assert.equal(dupRes.status, 409);

    // 5. Control all 3 strips via their created bundles with color + brightness
    for (const entry of batchJson.created) {
      const ctrlRes = await fetch(`${srv.baseUrl}/api/bundles/${entry.bundle_id}/control`, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({ value: { on: true, brightness: 80, color: "#FF2288" }, idempotency_key: `strip_${entry.device.id}` }),
      });
      assert.equal(ctrlRes.status, 200);
    }

    const writes = (await (await fetch(`${srv.baseUrl}/api/test-bridge/ble/writes`, { headers: { "X-Test-Api-Key": testKey } })).json()) as Array<{ hex: string; address: string }>;
    assert.ok(writes.some((w) => w.hex === "7e 07 05 03 ff 22 88 10 ef"), "duoCo RGB packet must be written");
    assert.ok(writes.some((w) => w.hex === "7e 07 05 03 22 ff 88 10 ef"), "Magic Lantern GRB packet must be written");
    assert.ok(writes.some((w) => w.hex.startsWith("33 05 15 01 ff 22 88")), "Govee H617A RGB packet must be written");
  } finally {
    await srv.stop();
  }
});
