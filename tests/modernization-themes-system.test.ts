import assert from "node:assert/strict";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

interface RunningServer {
  baseUrl: string;
  dataDir: string;
  stop: () => Promise<void>;
}

async function startServer(): Promise<RunningServer> {
  const port = 38000 + Math.floor(Math.random() * 8000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sh-modernize-"));
  const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
  const proc: ChildProcess = spawn(tsxBin, ["server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      SMARTHOME_DATA_DIR: dataDir,
      SMARTHOME_ADMIN_PASSWORD: "ModTestAdminPass!2026",
    },
    stdio: "ignore",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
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
  assert.equal(ready, true, "Test server did not start in time");

  return {
    baseUrl,
    dataDir,
    stop: async () => {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 250));
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

async function login(baseUrl: string, name: string, password: string) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${name}`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0] || "";
  const body = (await res.json()) as { csrf_token?: string; user?: { id: number; name: string; role: string } };
  const csrf = body.csrf_token || "";
  return {
    cookie,
    csrf,
    headers: (extra: Record<string, string> = {}) => ({
      Cookie: cookie,
      "X-CSRF-Token": csrf,
      "Content-Type": "application/json",
      ...extra,
    }),
    user: body.user,
  };
}

function relLum(hex: string): number {
  const h = hex.replace(/^#/, "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const ch = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const la = relLum(hexA);
  const lb = relLum(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test("modernization: system, refresh, sessions, and energy config endpoints enforce RBAC and return real data", async () => {
  const srv = await startServer();
  try {
    const admin = await login(srv.baseUrl, "admin", "ModTestAdminPass!2026");

    // Create non-admin user
    const userRes = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: "POST",
      headers: admin.headers(),
      body: JSON.stringify({ name: "bewohner", password: "UserPass!2026", role: "user" }),
    });
    assert.equal(userRes.status, 200);
    const regularUser = await login(srv.baseUrl, "bewohner", "UserPass!2026");

    // Admin-only endpoints reject non-admin with 403
    for (const [method, ep] of [
      ["GET", "/api/admin/system"],
      ["POST", "/api/admin/devices/refresh"],
      ["GET", "/api/admin/energy/config"],
      ["PUT", "/api/admin/energy/config"],
    ] as const) {
      const r = await fetch(`${srv.baseUrl}${ep}`, {
        method,
        headers: regularUser.headers(),
        body: method === "PUT" ? JSON.stringify({ price_per_kwh: 0.4 }) : undefined,
      });
      assert.equal(r.status, 403, `${method} ${ep} must require admin`);
    }

    // Create a group and an offline WS microcontroller device
    const grpRes = await fetch(`${srv.baseUrl}/api/admin/groups`, {
      method: "POST",
      headers: admin.headers(),
      body: JSON.stringify({ name: "Testzimmer" }),
    });
    assert.equal(grpRes.status, 200);
    const grp = (await grpRes.json()) as { id: number };

    const devRes = await fetch(`${srv.baseUrl}/api/devices/microcontroller`, {
      method: "POST",
      headers: admin.headers(),
      body: JSON.stringify({
        name: "Offline ESP32",
        board_id: "esp32-devkit-30",
        variant: "a",
        group_id: grp.id,
        connection_type: "websocket",
        address: "ws-offline-esp32",
        mac: "AA:BB:CC:DD:EE:01",
        device_role: "microcontroller",
      }),
    });
    assert.ok(devRes.status === 200 || devRes.status === 201, `Device create returned ${devRes.status}`);

    // POST /api/admin/devices/refresh reports offline WS device honestly as partial failure
    const refreshRes = await fetch(`${srv.baseUrl}/api/admin/devices/refresh`, {
      method: "POST",
      headers: admin.headers(),
    });
    assert.equal(refreshRes.status, 200);
    const refreshBody = (await refreshRes.json()) as {
      ok: boolean;
      total: number;
      failed_count: number;
      failed: Array<{ name: string; protocol: string; code?: string; reason: string }>;
      devices: unknown[];
    };
    assert.equal(refreshBody.ok, false);
    assert.equal(refreshBody.total, 1);
    assert.equal(refreshBody.failed_count, 1);
    assert.equal(refreshBody.failed[0]?.name, "Offline ESP32");
    assert.equal(refreshBody.failed[0]?.protocol, "WEBSOCKET");
    assert.equal(refreshBody.failed[0]?.code, "WS_OFFLINE");
    assert.ok(Array.isArray(refreshBody.devices));

    // GET /api/admin/system returns real server/memory/database/device metrics
    const sysRes = await fetch(`${srv.baseUrl}/api/admin/system`, { headers: admin.headers() });
    assert.equal(sysRes.status, 200);
    const sys = (await sysRes.json()) as {
      node_version: string;
      uptime_s: number;
      memory: { os_total_bytes: number; os_free_bytes: number; heap_used_bytes: number };
      database: { size_bytes: number; tables: Record<string, number> };
      devices: { total: number; microcontroller: number };
      network: { reconnect_interval_ms: number };
    };
    assert.ok(sys.node_version.startsWith("v"));
    assert.ok(sys.memory.os_total_bytes > 0);
    assert.ok(sys.database.size_bytes > 0);
    assert.equal(sys.devices.total, 1);
    assert.equal(sys.devices.microcontroller, 1);
    assert.ok(sys.network.reconnect_interval_ms > 0);

    // Sessions isolation: create second admin session, revoke others, verify caller & regularUser survive
    const adminSecond = await login(srv.baseUrl, "admin", "ModTestAdminPass!2026");
    const sessListRes = await fetch(`${srv.baseUrl}/api/auth/sessions`, { headers: admin.headers() });
    assert.equal(sessListRes.status, 200);
    const sessList = (await sessListRes.json()) as {
      sessions: Array<{ id: string; current: boolean; expires_at: string }>;
    };
    assert.ok(sessList.sessions.length >= 2);
    assert.equal(sessList.sessions.filter((s) => s.current).length, 1);
    // Ensure no raw token/full hash is leaked
    for (const s of sessList.sessions) {
      assert.ok(s.id.length <= 16);
      assert.equal("token_hash" in s, false);
      assert.equal("token" in s, false);
    }

    const revRes = await fetch(`${srv.baseUrl}/api/auth/sessions/revoke-others`, {
      method: "POST",
      headers: admin.headers(),
    });
    assert.equal(revRes.status, 200);
    const revBody = (await revRes.json()) as { removed: number };
    assert.ok(revBody.removed >= 1);

    // First admin session still valid, second revoked, regular user untouched
    const me1 = await fetch(`${srv.baseUrl}/api/me`, { headers: admin.headers() });
    assert.equal(me1.status, 200);
    const me2 = await fetch(`${srv.baseUrl}/api/me`, { headers: adminSecond.headers() });
    assert.equal(me2.status, 401);
    const meUser = await fetch(`${srv.baseUrl}/api/me`, { headers: regularUser.headers() });
    assert.equal(meUser.status, 200);

    // Energy config validation + persistence + inclusion in /api/energy/history
    const badCfg = await fetch(`${srv.baseUrl}/api/admin/energy/config`, {
      method: "PUT",
      headers: admin.headers(),
      body: JSON.stringify({ price_per_kwh: -5 }),
    });
    assert.equal(badCfg.status, 400);

    const saveCfg = await fetch(`${srv.baseUrl}/api/admin/energy/config`, {
      method: "PUT",
      headers: admin.headers(),
      body: JSON.stringify({ price_per_kwh: 0.42, currency: "CHF", co2_g_per_kwh: 120, monthly_goal_kwh: 250 }),
    });
    assert.equal(saveCfg.status, 200);

    const histRes = await fetch(`${srv.baseUrl}/api/energy/history?limit=10`, { headers: regularUser.headers() });
    assert.equal(histRes.status, 200);
    const hist = (await histRes.json()) as {
      energy_config: { price_per_kwh: number; currency: string; co2_g_per_kwh: number; monthly_goal_kwh: number };
    };
    assert.equal(hist.energy_config.price_per_kwh, 0.42);
    assert.equal(hist.energy_config.currency, "CHF");
    assert.equal(hist.energy_config.co2_g_per_kwh, 120);
    assert.equal(hist.energy_config.monthly_goal_kwh, 250);
  } finally {
    await srv.stop();
  }
});

test("themes: WCAG 2.2 AA contrast ratios across Slate+Teal, Classic, and Midnight palettes", () => {
  const palettes = [
    { name: "slate-teal light", bg: "#F3F6F8", surf: "#FFFFFF", ink: "#14212B", mute: "#526575", acc: "#0F766E", accink: "#FFFFFF", amber: "#92400E", amberInk: "#FFFFFF" },
    { name: "slate-teal dark", bg: "#0B1217", surf: "#111D24", ink: "#E8F1F3", mute: "#A2B5BE", acc: "#2DD4BF", accink: "#0B1217", amber: "#FBBF24", amberInk: "#0B1217" },
    { name: "classic light", bg: "#EFF3F8", surf: "#FFFFFF", ink: "#0D1526", mute: "#475569", acc: "#0369A1", accink: "#FFFFFF", amber: "#92400E", amberInk: "#FFFFFF" },
    { name: "classic dark", bg: "#090D14", surf: "#111722", ink: "#EDF2F7", mute: "#A3B3C6", acc: "#38BDF8", accink: "#04131A", amber: "#FCD34D", amberInk: "#0B1217" },
    { name: "midnight dark", bg: "#05070A", surf: "#0C1016", ink: "#F1F5F9", mute: "#9FB0C3", acc: "#60A5FA", accink: "#05070A", amber: "#FBBF24", amberInk: "#05070A" },
  ];

  for (const p of palettes) {
    assert.ok(contrastRatio(p.ink, p.surf) >= 4.5, `${p.name} ink/surf contrast >= 4.5`);
    assert.ok(contrastRatio(p.ink, p.bg) >= 4.5, `${p.name} ink/bg contrast >= 4.5`);
    assert.ok(contrastRatio(p.mute, p.surf) >= 4.5, `${p.name} mute/surf contrast >= 4.5`);
    assert.ok(contrastRatio(p.accink, p.acc) >= 4.5, `${p.name} accink/acc contrast >= 4.5`);
    assert.ok(contrastRatio(p.amberInk, p.amber) >= 4.5, `${p.name} amberInk/amber contrast >= 4.5`);
  }
});

test("static UI audit: theme wiring, zero hardcoded #2563eb, badge contrast token, and SW asset cache", () => {
  const styleCss = fs.readFileSync(path.join(process.cwd(), "public/style.css"), "utf8");
  const indexHtml = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  const swJs = fs.readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
  const appJs = fs.readFileSync(path.join(process.cwd(), "public/app.js"), "utf8");
  const viewsExtra = fs.readFileSync(path.join(process.cwd(), "public/views-extra.js"), "utf8");

  assert.equal(/#2563eb/i.test(styleCss), false, "Hardcoded #2563eb must be removed from public/style.css");
  assert.match(styleCss, /\.nav-badge\s*\{[\s\S]*?color:\s*var\(--amber-ink\)/, ".nav-badge must use var(--amber-ink)");
  assert.ok(indexHtml.indexOf("/theme-manager.js") > 0 && indexHtml.indexOf("/theme-manager.js") < indexHtml.indexOf("/app.js"));
  assert.match(swJs, /\/theme-manager\.js/);
  assert.match(appJs, /\/api\/admin\/devices\/refresh/);
  assert.match(appJs, /refreshDevicesActive\(e\.currentTarget\)/);
  assert.match(appJs, /renderAdminSystem/);
  assert.match(appJs, /\/api\/admin\/macropad-app\/downloads/);
  assert.match(appJs, /\/api\/admin\/macropad-app\/build/);
  assert.match(appJs, /renderAppearancePanel/);
  assert.match(viewsExtra, /\/api\/admin\/energy\/config/);
});

test("preview login: .run.app HTTPS origin sets SameSite=None; Secure; Partitioned and works without cookies via Bearer fallback", async () => {
  const srv = await startServer();
  try {
    // 1. Plain local HTTP login: SameSite=Lax cookie, no session_token leaked in JSON
    const localRes = await fetch(`${srv.baseUrl}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "admin", password: "ModTestAdminPass!2026" }),
    });
    assert.equal(localRes.status, 200);
    const localCookie = localRes.headers.get("set-cookie") || "";
    const localBody = (await localRes.json()) as { ok: boolean; session_token?: string };
    assert.equal(localBody.ok, true);
    assert.match(localCookie, /SameSite=Lax/i);
    assert.equal(localBody.session_token, undefined);

    // 2. Cross-site HTTPS .run.app preview login: SameSite=None; Secure; Partitioned + Bearer fallback
    const previewRes = await fetch(`${srv.baseUrl}/api/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://ais-dev-example.europe-west2.run.app",
      },
      body: JSON.stringify({ name: "admin", password: "ModTestAdminPass!2026" }),
    });
    assert.equal(previewRes.status, 200);
    const previewCookie = previewRes.headers.get("set-cookie") || "";
    const previewBody = (await previewRes.json()) as { ok: boolean; session_token?: string };
    assert.equal(previewBody.ok, true);
    assert.match(previewCookie, /SameSite=None/i);
    assert.match(previewCookie, /Secure/i);
    assert.match(previewCookie, /Partitioned/i);
    assert.ok(previewBody.session_token && previewBody.session_token.length >= 20);

    // Simulate browser dropping all third-party cookies: call /api/me with Bearer only
    const meRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${previewBody.session_token}` },
    });
    assert.equal(meRes.status, 200);

    // Logout with Bearer invalidates session
    const outRes = await fetch(`${srv.baseUrl}/api/logout`, {
      method: "POST",
      headers: {
        Origin: "https://ais-dev-example.europe-west2.run.app",
        Authorization: `Bearer ${previewBody.session_token}`,
      },
    });
    assert.equal(outRes.status, 200);
    const meAfter = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${previewBody.session_token}` },
    });
    assert.equal(meAfter.status, 401);
  } finally {
    await srv.stop();
  }
});
