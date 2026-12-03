const $ = (s, el = document) => el.querySelector(s);
const { logoSvg, svgIcon } = window.SHIcons;

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k);
  return e;
}

function setChildren(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

function announce(msg) {
  const live = $("#a11yLive");
  if (!live) return;
  live.textContent = "";
  requestAnimationFrame(() => {
    live.textContent = msg;
  });
}

let toastT;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("show"), 3200);
}

let memTok = "";
function getTok() {
  if (memTok) return memTok;
  try {
    return sessionStorage.getItem("sh_tok") || "";
  } catch {
    return "";
  }
}
function setTok(t) {
  memTok = t || "";
  try {
    if (t) sessionStorage.setItem("sh_tok", t);
    else sessionStorage.removeItem("sh_tok");
  } catch {
    // ignore
  }
}

const WEB_BLE_OPTIONAL_SERVICES = [
  0x1800,
  0x1801,
  0x1809,
  0x180a,
  0x180f,
  0x1815,
  0x181a,
  "00001910-0000-1000-8000-00805f9b34fb",
  "0000fd50-0000-1000-8000-00805f9b34fb",
  "0000fcd2-0000-1000-8000-00805f9b34fb",
  "0000ffe0-0000-1000-8000-00805f9b34fb",
  "0000ffe5-0000-1000-8000-00805f9b34fb",
  "0000fff0-0000-1000-8000-00805f9b34fb",
  "0000fe87-0000-1000-8000-00805f9b34fb",
  "0000feaa-0000-1000-8000-00805f9b34fb",
  "00010203-0405-0607-0809-0a0b0c0d1910",
  "00010203-0405-0607-0809-0a0b0c0d1912",
  "8e2f0cbd-1a66-4b53-ace6-b494e25f87bd",
  "ebe0ccb0-7a0a-4b0c-8a1a-6ff2997da3a6",
  "cba20d00-224d-11e6-9fb8-0002a5d5c51b",
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  "19b10000-e8f2-537e-4f6c-d104768a1214",
  "f000aa00-0451-4000-b000-000000000000",
];
const webBleSessions = new Map(); // deviceIdOrAddr -> { device, server, services, charMap }

function dataViewToHex(dv) {
  if (!dv || typeof dv.byteLength !== "number") return "";
  const out = [];
  for (let i = 0; i < dv.byteLength; i++) {
    out.push(dv.getUint8(i).toString(16).padStart(2, "0"));
  }
  return out.join("");
}

function hexToBytes(hex) {
  const clean = String(hex || "").replace(/[^0-9a-f]/gi, "");
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeWebBleBundlePayload(stateObj, bundleType) {
  const on = Boolean(stateObj?.on);
  if (bundleType === "rgb" || bundleType === "rgbw") {
    const hexColor = String(stateObj?.color || "#ffffff").replace("#", "");
    const r = parseInt(hexColor.slice(0, 2) || "ff", 16) || 0;
    const g = parseInt(hexColor.slice(2, 4) || "ff", 16) || 0;
    const b = parseInt(hexColor.slice(4, 6) || "ff", 16) || 0;
    const br = Math.max(0, Math.min(100, Number(stateObj?.brightness ?? 100))) / 100;
    return new Uint8Array([0x56, Math.round(r * br), Math.round(g * br), Math.round(b * br), 0x00, on ? 0xf0 : 0x00, 0xaa]);
  }
  return new Uint8Array([on ? 0x01 : 0x00]);
}

async function connectWebBluetoothDevice(customUuid = "") {
  if (!navigator.bluetooth) {
    throw new Error("Web Bluetooth wird von diesem Browser nicht unterstützt (HTTPS + Chrome/Edge erforderlich).");
  }
  const optionalServices = [...WEB_BLE_OPTIONAL_SERVICES];
  const custom = String(customUuid || "").trim().toLowerCase();
  if (custom) optionalServices.push(custom);

  const btDev = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices,
  });

  const server = await btDev.gatt.connect();
  let discoveredServices = [];
  const charMap = new Map();

  try {
    const primaryServices = await server.getPrimaryServices();
    for (const svc of primaryServices) {
      const chars = await svc.getCharacteristics().catch(() => []);
      const charList = [];
      for (const ch of chars) {
        const props = [];
        if (ch.properties.read) props.push("read");
        if (ch.properties.write) props.push("write");
        if (ch.properties.writeWithoutResponse) props.push("writeWithoutResponse");
        if (ch.properties.notify) props.push("notify");
        if (ch.properties.indicate) props.push("indicate");

        let initialHex = "";
        if (ch.properties.read) {
          try {
            const val = await ch.readValue();
            initialHex = dataViewToHex(val);
          } catch {
            // some characteristics disallow immediate read
          }
        }
        charMap.set(`${svc.uuid.toLowerCase()}::${ch.uuid.toLowerCase()}`, ch);
        charList.push({
          uuid: ch.uuid,
          label: `Characteristic ${ch.uuid.slice(0, 8)}`,
          properties: props.length ? props : ["read", "write"],
          data_format: "hex",
          value_hex: initialHex || undefined,
        });
      }
      discoveredServices.push({
        uuid: svc.uuid,
        label: `GATT Service ${svc.uuid.slice(0, 8)}`,
        characteristics: charList,
      });
    }
  } catch {
    // Fallback if peripheral denies primary discovery without custom UUID
  }

  const addr = btDev.id || `WEB-BLE-${Date.now()}`;
  const session = { device: btDev, server, services: discoveredServices, charMap };
  webBleSessions.set(addr.toLowerCase(), session);

  return {
    address: addr,
    name: btDev.name || `BLE-Gerät (${addr.slice(0, 8)})`,
    rssi: -58,
    plugin: "generic_gatt",
    plugin_label: "Web Bluetooth (Browser GATT)",
    device_type: discoveredServices.some((s) => s.uuid.toLowerCase().includes("181a")) ? "ble_sensor" : "ble_generic",
    manufacturer: "Web Bluetooth",
    service_uuids: discoveredServices.map((s) => s.uuid),
    services: discoveredServices,
    browser_connected: true,
    session,
  };
}

function writeHexToWebBleSession(deviceId, hexPayload) {
  const bleSess = webBleSessions.get(`dev:${deviceId}`);
  if (!bleSess || !bleSess.server?.connected || !hexPayload) return;
  const firstPacket = String(hexPayload).split("|")[0].trim();
  const payload = hexToBytes(firstPacket);
  if (!payload.length) return;
  for (const ch of bleSess.charMap.values()) {
    if (ch.properties?.writeWithoutResponse) {
      ch.writeValueWithoutResponse(payload).catch(() => {});
      return;
    }
    if (ch.properties?.write) {
      ch.writeValue(payload).catch(() => {});
      return;
    }
  }
}

function bindWebBleSessionToDevice(deviceId, address, session) {
  if (!session) return;
  webBleSessions.set(`dev:${deviceId}`, session);
  if (address) webBleSessions.set(address.toLowerCase(), session);
  for (const ch of session.charMap.values()) {
    if (ch.properties?.notify || ch.properties?.indicate) {
      ch.startNotifications().then(() => {
        ch.addEventListener("characteristicvaluechanged", (ev) => {
          const hex = dataViewToHex(ev.target.value);
          api(`/api/admin/devices/${deviceId}/ble/browser-sync`, "POST", {
            online: true,
            last_hex: hex,
          }).catch(() => {});
        });
      }).catch(() => {});
    }
  }
}

async function api(path, method = "GET", body) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const tok = getTok();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  const r = await fetch(path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let d = {};
  if (text) {
    try {
      d = JSON.parse(text);
    } catch {
      if (r.ok) {
        throw new Error("Unerwartete Server-Antwort.");
      }
    }
  }
  if (r.status === 401 && path !== "/api/login") {
    setTok("");
    showLogin();
    throw new Error("Bitte anmelden.");
  }
  if (!r.ok) {
    const err = new Error(typeof d.detail === "string" ? d.detail : d.detail?.message || "Fehler " + r.status);
    err.status = r.status;
    err.detail = d.detail;
    throw err;
  }
  return d;
}

const act =
  (fn) =>
  async (...a) => {
    try {
      await fn(...a);
    } catch (e) {
      toast(e.message);
    }
  };

// --- Einheitliches Theme (Sonne/Mond + aria-pressed) ---
try {
  const savedTheme = localStorage.getItem("theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
} catch {
  // ignore
}

function isDarkTheme() {
  return document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
}

function syncThemeButtons() {
  const dark = isDarkTheme();
  const label = dark ? "Dunkelmodus" : "Hellmodus";
  const ariaLabel = dark ? "Dunkelmodus aktiv – zu Hellmodus wechseln" : "Hellmodus aktiv – zu Dunkelmodus wechseln";
  for (const btn of document.querySelectorAll(".theme-btn")) {
    btn.setAttribute("aria-pressed", String(dark));
    btn.setAttribute("aria-label", ariaLabel);
    setChildren(btn, svgIcon(dark ? "moon" : "sun", 17), h("span", {}, label));
  }
}

function toggleTheme() {
  const next = isDarkTheme() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("theme", next);
  } catch {
    // ignore
  }
  syncThemeButtons();
  announce(next === "dark" ? "Dunkelmodus aktiviert." : "Hellmodus aktiviert.");
}

// --- Modal-Helfer ---
function openDialog(title, fields, submitLabel, onSubmit) {
  const dlg = $("#dlg");
  dlg.className = "";
  const err = h("p", { class: "err", role: "alert" });
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = "";
        try {
          await onSubmit();
          dlg.close();
        } catch (x) {
          err.textContent = x.message;
        }
      },
    },
    h("h2", {}, title),
    ...fields,
    err,
    h(
      "div",
      { class: "btns", style: "justify-content:flex-end" },
      h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
      h("button", { class: "primary", type: "submit" }, submitLabel),
    ),
  );
  setChildren(dlg, form);
  dlg.showModal();
}

function confirmDialog(title, text, okLabel = "Bestätigen", danger = false) {
  return new Promise((resolve) => {
    const dlg = $("#dlg");
    dlg.className = "";
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(val);
    };
    const form = h(
      "form",
      { method: "dialog" },
      h("h2", {}, title),
      h("p", { class: "muted" }, text),
      h(
        "div",
        { class: "btns", style: "justify-content:flex-end" },
        h("button", { type: "button", onclick: () => finish(false) }, "Abbrechen"),
        h("button", { type: "button", class: danger ? "danger" : "primary", onclick: () => finish(true) }, okLabel),
      ),
    );
    dlg.addEventListener("cancel", () => finish(false), { once: true });
    setChildren(dlg, form);
    dlg.showModal();
  });
}

// --- Zustand ---
let me,
  ws,
  sse,
  boardApi = null,
  optionsOpen = false,
  retry = 1000;
let adminTab = "users";
const store = new Map();
const view = { type: "group", gid: null, deviceId: null, layout: [], items: [], editing: false };
const ctlState = new Map(); // bundle_id -> { status: '', timer: 0, timeout: 0, mode: '' }

function formatOfflineSince(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function initStaticBrandAndTheme() {
  setChildren($("#setupBrand"), logoSvg(24), h("span", {}, "Smarthome"));
  setChildren($("#loginBrand"), logoSvg(24), h("span", {}, "Smarthome"));
  setChildren($("#logoHome"), logoSvg(24), h("span", {}, "Smarthome"));
  $("#logoHome").addEventListener("click", goHomeDashboard);
  $("#setupTheme").addEventListener("click", toggleTheme);
  $("#loginTheme").addEventListener("click", toggleTheme);
  $("#themeToggle").addEventListener("click", toggleTheme);
  syncThemeButtons();
}

let serverConfig = { setupRequired: false, httpsEnabled: false, httpsPort: null };

async function loadAuthConfig() {
  try {
    const cfg = await fetch("/api/auth/config").then((r) => (r.ok ? r.json() : {}));
    if (cfg && typeof cfg === "object") {
      serverConfig = {
        setupRequired: Boolean(cfg.setupRequired),
        httpsEnabled: Boolean(cfg.httpsEnabled),
        httpsPort: cfg.httpsPort || null,
      };
    }
    return serverConfig;
  } catch {
    return serverConfig;
  }
}

function buildSecureContextNotice(featureLabel) {
  if (window.isSecureContext) return null;
  const httpsUrl =
    serverConfig.httpsEnabled && serverConfig.httpsPort
      ? `https://${location.hostname}:${serverConfig.httpsPort}${location.pathname}${location.hash}`
      : null;
  return h(
    "div",
    { class: "notice-box warn", style: "display:grid;gap:8px" },
    h(
      "div",
      {},
      `Chrome sperrt „${featureLabel}“ auf unverschlüsselten IP-Adressen (${location.origin}), bevor eine Berechtigungsabfrage erscheinen kann.`,
    ),
    httpsUrl
      ? h(
          "div",
          { class: "btns" },
          h(
            "button",
            {
              type: "button",
              class: "primary sm",
              onclick: () => {
                location.href = httpsUrl;
              },
            },
            `Über HTTPS öffnen (${serverConfig.httpsPort})`,
          ),
          h("span", { class: "small muted" }, "Beim ersten Öffnen das lokale Zertifikat im Browser akzeptieren, dann fragt Chrome nach der USB/BLE-Berechtigung."),
        )
      : h(
          "div",
          { class: "small muted" },
          `Alternativ in Chrome „chrome://flags/#unsafely-treat-insecure-origin-as-secure“ öffnen und ${location.origin} eintragen, oder oben den Server-Scan / WLAN nutzen.`,
        ),
  );
}

async function showLogin() {
  $("#app").hidden = true;
  optionsOpen = false;
  ws?.close();
  sse?.close();
  sse = null;
  const cfg = await loadAuthConfig();
  if (cfg.setupRequired) {
    $("#login").hidden = true;
    $("#setup").hidden = false;
  } else {
    $("#setup").hidden = true;
    $("#login").hidden = false;
  }
}

$("#setupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const pw = String(f.get("password") || "");
  const confirmPw = String(f.get("confirm") || "");
  if (pw !== confirmPw) {
    $("#setupErr").textContent = "Die Passwörter stimmen nicht überein.";
    return;
  }
  try {
    const res = await api("/api/setup", "POST", { name: f.get("name"), password: pw });
    if (res.token) setTok(res.token);
    $("#setupErr").textContent = "";
    e.target.reset();
    await boot();
  } catch (err) {
    $("#setupErr").textContent = err.message;
  }
});

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const res = await api("/api/login", "POST", { name: f.get("name"), password: f.get("password") });
    if (res.token) setTok(res.token);
    $("#loginErr").textContent = "";
    e.target.reset();
    await boot();
  } catch (err) {
    $("#loginErr").textContent = err.message;
  }
});

function initialRouteForUser() {
  const groups = Array.isArray(me?.groups) ? me.groups : [];
  const boardMatch = location.hash.match(/^#\/boards(?:\/(\d+))?$/);
  const wantsBoards = location.pathname.startsWith("/boards") || Boolean(boardMatch);
  if (wantsBoards && me?.role === "admin") {
    return { type: "boards", deviceId: boardMatch?.[1] ? Number(boardMatch[1]) : null };
  }
  if (location.hash === "#/devices" && me?.role === "admin") return { type: "devices" };
  if (location.hash === "#/admin" && me?.role === "admin") return { type: "admin" };
  return groups[0]
    ? { type: "group", gid: groups[0].id }
    : me?.role === "admin"
      ? { type: "devices" }
      : { type: "none" };
}

function goHomeDashboard() {
  if (!me) return;
  const groups = Array.isArray(me.groups) ? me.groups : [];
  const target = groups[0]
    ? { type: "group", gid: groups[0].id }
    : me.role === "admin"
      ? { type: "admin" }
      : { type: "none" };
  go(target);
}

async function boot() {
  try {
    me = await api("/api/me");
    if (!me || typeof me.id !== "number" || !Array.isArray(me.groups)) {
      throw new Error("Ungültige Sitzungsantwort.");
    }
  } catch {
    await showLogin();
    return;
  }
  $("#setup").hidden = true;
  $("#login").hidden = true;
  $("#app").hidden = false;
  syncThemeButtons();
  try {
    connect();
  } catch {
    // WebSocket-Verbindung darf die UI nicht blockieren
  }
  go(initialRouteForUser());
}

function connect() {
  ws?.close();
  const tok = getTok();
  const q = tok ? `?token=${encodeURIComponent(tok)}` : "";
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/ui${q}`);
  ws.onopen = () => {
    retry = 1000;
  };
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (e.code === 4401) return showLogin();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 10000);
  };
}

function setControlStatus(bundleId, text, mode = "") {
  let st = ctlState.get(bundleId);
  if (!st) ctlState.set(bundleId, (st = { text: "", mode: "", clearTimer: 0, ackTimer: 0 }));
  clearTimeout(st.clearTimer);
  st.text = text;
  st.mode = mode;

  const el = $(`[data-ctl-status="${bundleId}"]`);
  if (el) {
    el.className = "ctl-status" + (mode ? " " + mode : "");
    if (mode === "ok") setChildren(el, svgIcon("check", 14), h("span", {}, text));
    else if (mode === "err") setChildren(el, svgIcon("warn", 14), h("span", {}, text));
    else el.textContent = text;
  }

  if (mode === "ok") {
    st.clearTimer = setTimeout(() => {
      st.text = "";
      st.mode = "";
      const node = $(`[data-ctl-status="${bundleId}"]`);
      if (node) {
        node.className = "ctl-status";
        node.textContent = "";
      }
    }, 1800);
  }
}

async function onMsg(m) {
  if (m.type === "snapshot") {
    store.clear();
    m.bundles.forEach((b) => store.set(b.id, b));
    me = await api("/api/me");
    renderNav();
    renderOptionsDock();
    if (view.type === "group" && !me.groups.some((g) => g.id === view.gid)) {
      go(me.groups[0] ? { type: "group", gid: me.groups[0].id } : { type: "none" });
    } else if (view.type === "group" && !view.editing) {
      view.items = items();
      draw();
    }
  } else if (m.type === "ack") {
    const st = ctlState.get(m.bundle_id);
    if (st) clearTimeout(st.ackTimer);
    setControlStatus(m.bundle_id, "Gesendet", "ok");
  } else if (m.type === "state") {
    const prev = store.get(m.bundle.id);
    store.set(m.bundle.id, m.bundle);
    if (m.bundle.last_hex && m.bundle.last_hex !== prev?.last_hex) {
      writeHexToWebBleSession(m.bundle.device_id, m.bundle.last_hex);
    }
    const st = ctlState.get(m.bundle.id);
    if (st && st.text === "Sendet…") {
      clearTimeout(st.ackTimer);
      setControlStatus(m.bundle.id, "Gesendet", "ok");
    }
    paint(m.bundle.id, prev?.online !== m.bundle.online);
  } else if (m.type === "error") {
    if (m.bundle_id) {
      const st = ctlState.get(m.bundle_id);
      if (st) clearTimeout(st.ackTimer);
      setControlStatus(m.bundle_id, m.message || "Fehler", "err");
    }
    toast(m.message);
  }
}

// --- Navigation & Shell ---
function syncLocationHash(v) {
  const nextHash =
    v.type === "boards"
      ? v.deviceId
        ? `#/boards/${v.deviceId}`
        : "#/boards"
      : v.type === "devices"
        ? "#/devices"
        : v.type === "admin"
          ? "#/admin"
          : v.type === "group" && v.gid
            ? `#/group/${v.gid}`
            : "#/";
  try {
    if (location.pathname.startsWith("/boards") && v.type !== "boards") {
      history.replaceState(null, "", "/" + nextHash);
    } else if (location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  } catch {
    // ignore history restrictions
  }
}

function go(v) {
  Object.assign(view, { type: "group", gid: null, deviceId: null, editing: false }, v);
  if (v.type !== "devices" && sse) {
    sse.close();
    sse = null;
  }
  if (v.type !== "boards") boardApi = null;
  optionsOpen = false;
  syncLocationHash(view);
  renderNav();
  renderTopbarContext();
  renderOptionsDock();
  if (v.type === "group") loadGroup();
  else if (v.type === "devices") loadDevicesView();
  else if (v.type === "admin") loadAdmin();
  else if (v.type === "boards") loadBoardEditorView();
  else {
    setChildren(
      $("#view"),
      h("p", { class: "empty" }, "Für dich ist noch keine Gruppe freigegeben. Bitte einen Administrator um Zugriff."),
    );
  }
}

function renderTopbarContext() {
  const crumb =
    view.type === "devices"
      ? "/ Geräte"
      : view.type === "admin"
        ? "/ Verwaltung"
        : view.type === "boards"
          ? "/ Platinen-Editor"
          : view.type === "group" && view.name
            ? `/ ${view.name}`
            : "";
  $("#topbarCrumb").textContent = crumb;
  $("#topbarUser").textContent = me ? `${me.name} · ${me.role === "admin" ? "Admin" : "Benutzer"}` : "";
}

function passwordDialog() {
  const cur = h("input", { type: "password", autocomplete: "current-password", required: true });
  const nw = h("input", { type: "password", minlength: 10, required: true });
  const rep = h("input", { type: "password", minlength: 10, required: true });
  openDialog(
    "Passwort ändern",
    [
      h("label", {}, "Aktuelles Passwort", cur),
      h("label", {}, "Neues Passwort (mind. 10 Zeichen)", nw),
      h("label", {}, "Wiederholen", rep),
    ],
    "Passwort ändern",
    async () => {
      if (nw.value !== rep.value) throw new Error("Die Passwörter stimmen nicht überein.");
      await api("/api/auth/password", "POST", { current_password: cur.value, new_password: nw.value });
      toast("Passwort geändert. Bitte neu anmelden.");
      showLogin();
    },
  );
}

function renderNav() {
  const groups = Array.isArray(me?.groups) ? me.groups : [];
  setChildren(
    $("#nav"),
    groups.length ? h("div", { class: "nav-sec" }, "Gruppen") : null,
    groups.map((g) =>
      h(
        "button",
        {
          type: "button",
          "aria-current": view.type === "group" && view.gid === g.id ? "page" : null,
          onclick: () => go({ type: "group", gid: g.id }),
        },
        g.name,
      ),
    ),
    h("div", { class: "sp" }),
    me.role === "admin" ? h("div", { class: "nav-sec" }, "Administration") : null,
    me.role === "admin"
      ? h(
          "button",
          {
            type: "button",
            "aria-current": view.type === "devices" ? "page" : null,
            onclick: () => go({ type: "devices" }),
          },
          "Geräte",
        )
      : null,
    me.role === "admin"
      ? h(
          "button",
          {
            type: "button",
            "aria-current": view.type === "boards" ? "page" : null,
            onclick: () => go({ type: "boards" }),
          },
          "Platinen-Editor",
        )
      : null,
    me.role === "admin"
      ? h(
          "button",
          {
            type: "button",
            "aria-current": view.type === "admin" ? "page" : null,
            onclick: () => go({ type: "admin" }),
          },
          "Verwaltung",
        )
      : null,
  );
}

// --- Fixe Seitenoptionen unten rechts (Abschnitt 3) ---
function renderOptionsDock() {
  const dock = $("#optionsDock");
  if (!me || $("#app").hidden) {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;

  const pageActions = [];
  if (view.type === "group" && me.role === "admin") {
    if (view.editing) {
      pageActions.push(
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              view.editing = false;
              loadGroup();
            },
          },
          "Abbrechen",
        ),
        h("button", { type: "button", class: "primary", onclick: saveLayout }, "Layout speichern"),
      );
    } else {
      pageActions.push(
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              view.editing = true;
              draw();
              renderOptionsDock();
            },
          },
          "Layout bearbeiten",
        ),
      );
    }
  } else if (view.type === "devices") {
    pageActions.push(
      h("button", { type: "button", onclick: () => loadDevicesView() }, "Aktualisieren"),
      h("button", { type: "button", class: "primary", onclick: () => go({ type: "boards" }) }, "Platinen-Editor"),
    );
  } else if (view.type === "admin") {
    pageActions.push(
      h("button", { type: "button", onclick: () => loadAdmin() }, "Aktualisieren"),
      h("button", { type: "button", class: "primary", onclick: () => go({ type: "devices" }) }, "Geräte"),
    );
  } else if (view.type === "boards") {
    pageActions.push(
      h("button", { type: "button", onclick: () => go({ type: "devices" }) }, svgIcon("back", 16), "Alle Geräte"),
      h("button", { type: "button", onclick: goHomeDashboard }, "Dashboard"),
    );
    if (boardApi?.hasDevice()) {
      pageActions.push(
        h("button", { type: "button", onclick: () => boardApi.fit() }, svgIcon("fit", 16), "Einpassen"),
      );
      if (boardApi.isDirty?.()) {
        pageActions.push(
          h("button", { type: "button", class: "primary", onclick: () => boardApi.saveDraft() }, "Auf Gerät speichern"),
        );
      }
    }
  }

  const menu = optionsOpen
    ? h(
        "div",
        { id: "optionsMenu", class: "options-menu", role: "region", "aria-label": "Konto-Optionen" },
        h("button", { type: "button", onclick: () => { optionsOpen = false; renderOptionsDock(); passwordDialog(); } }, "Passwort ändern"),
        h(
          "button",
          {
            type: "button",
            class: "danger",
            onclick: async () => {
              await api("/api/logout", "POST").catch(() => {});
              setTok("");
              showLogin();
            },
          },
          "Abmelden",
        ),
      )
    : null;

  const optBtn = h(
    "button",
    {
      type: "button",
      "aria-expanded": String(optionsOpen),
      "aria-controls": "optionsMenu",
      onclick: () => {
        optionsOpen = !optionsOpen;
        renderOptionsDock();
      },
    },
    svgIcon("sliders", 17),
    "Optionen",
  );

  setChildren(
    dock,
    menu,
    h("div", { class: "options-bar" }, ...pageActions, optBtn),
  );
}

document.addEventListener("click", (e) => {
  if (optionsOpen && !$("#optionsDock").contains(e.target)) {
    optionsOpen = false;
    renderOptionsDock();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && optionsOpen) {
    optionsOpen = false;
    renderOptionsDock();
  }
});

// --- Dashboard & Widget-Logik: Kanten-Resize, FLIP-Animationen & Verdrängung ---
const hit = (a, c) => a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
function fit(it, others, startY = 0) {
  for (let y = Math.max(0, startY); ; y++) {
    for (let x = 0; x + it.w <= 12; x++) {
      const t = { ...it, x, y };
      if (!others.some((o) => hit(t, o))) return t;
    }
  }
}

function resolveGridPush(activeItem, targetRect, allItems) {
  const w = Math.max(1, Math.min(12, Math.round(targetRect.w)));
  const h = Math.max(1, Math.min(6, Math.round(targetRect.h)));
  const x = Math.max(0, Math.min(12 - w, Math.round(targetRect.x)));
  const y = Math.max(0, Math.round(targetRect.y));

  const rects = new Map();
  const activeCopy = { x, y, w, h };
  rects.set(activeItem, activeCopy);
  const placed = [activeCopy];

  const siblings = allItems.filter((o) => o !== activeItem);
  // First keep all non-colliding siblings in place, then resolve collisions cleanly
  const toResolve = [];
  for (const o of siblings) {
    const base = { x: o.x, y: o.y, w: o.w, h: o.h };
    if (!placed.some((p) => hit(base, p))) {
      placed.push(base);
      rects.set(o, base);
    } else {
      toResolve.push(o);
    }
  }

  for (const o of toResolve) {
    const orig = { x: o.x, y: o.y, w: o.w, h: o.h };
    const candidates = [];
    for (const p of placed) {
      if (!hit(orig, p)) continue;
      // Push right, left, down, or up around colliding block
      candidates.push(
        { x: p.x + p.w, y: orig.y, w: orig.w, h: orig.h },
        { x: p.x - orig.w, y: orig.y, w: orig.w, h: orig.h },
        { x: orig.x, y: p.y + p.h, w: orig.w, h: orig.h },
        { x: orig.x, y: p.y - orig.h, w: orig.w, h: orig.h },
      );
    }
    const valid = candidates.filter(
      (c) => c.x >= 0 && c.x + c.w <= 12 && c.y >= 0 && !placed.some((p) => hit(c, p)),
    );
    valid.sort((a, b) => {
      const da = Math.abs(a.x - orig.x) + Math.abs(a.y - orig.y) * 1.1;
      const db = Math.abs(b.x - orig.x) + Math.abs(b.y - orig.y) * 1.1;
      return da - db;
    });
    const chosen = valid[0] || fit(orig, placed, orig.y);
    placed.push(chosen);
    rects.set(o, chosen);
  }

  // Cascade check: make sure zero siblings overlap one another
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 24) {
    changed = false;
    for (let i = 0; i < siblings.length; i++) {
      const a = rects.get(siblings[i]);
      const othersPlaced = [activeCopy];
      for (let j = 0; j < siblings.length; j++) {
        if (i !== j) othersPlaced.push(rects.get(siblings[j]));
      }
      if (othersPlaced.some((p) => hit(a, p))) {
        const nextSlot = fit(a, othersPlaced, a.y);
        rects.set(siblings[i], nextSlot);
        changed = true;
      }
    }
  }

  return rects;
}

function captureGridRects(gridEl) {
  const m = new Map();
  if (!gridEl) return m;
  for (const el of gridEl.querySelectorAll(".w[data-b]")) {
    m.set(Number(el.dataset.b), el.getBoundingClientRect());
  }
  return m;
}

function animateGridLayout(gridEl, prevRects, skipBundleId = null) {
  if (!gridEl || !prevRects.size) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const moves = [];
  for (const el of gridEl.querySelectorAll(".w[data-b]")) {
    const bid = Number(el.dataset.b);
    if (bid === skipBundleId) continue;
    const prev = prevRects.get(bid);
    if (!prev) continue;
    const next = el.getBoundingClientRect();
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    const sx = next.width > 0 ? prev.width / next.width : 1;
    const sy = next.height > 0 ? prev.height / next.height : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
    el.style.transition = "none";
    el.style.transformOrigin = "top left";
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
    moves.push(el);
  }
  if (!moves.length) return;
  gridEl.offsetHeight;
  requestAnimationFrame(() => {
    for (const el of moves) {
      el.style.transition = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = "";
      el.addEventListener(
        "transitionend",
        () => {
          el.style.transition = "";
          el.style.transformOrigin = "";
        },
        { once: true },
      );
    }
  });
}

function syncWidgetElement(el, it) {
  place(el, it);
  const wIn = el.querySelector('input[data-dim="w"]');
  const hIn = el.querySelector('input[data-dim="h"]');
  if (wIn) wIn.value = String(it.w);
  if (hIn) hIn.value = String(it.h);
  const curP = presetFor(it);
  el.querySelectorAll(".size-presets button").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.textContent === curP));
  });
  const title = it.label || store.get(it.bundle_id)?.name || "Widget";
  el.querySelector(".grip")?.setAttribute(
    "aria-label",
    `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Pfeiltasten verwenden.`,
  );
}

function applyResolvedRectsToGrid(gridEl, resolvedMap, skipBundleId = null) {
  const prevRects = captureGridRects(gridEl);
  for (const [item, rect] of resolvedMap.entries()) {
    item.x = rect.x;
    item.y = rect.y;
    item.w = rect.w;
    item.h = rect.h;
    if (gridEl && item.bundle_id !== skipBundleId) {
      const node = gridEl.querySelector(`.w[data-b="${item.bundle_id}"]`);
      if (node) syncWidgetElement(node, item);
    }
  }
  animateGridLayout(gridEl, prevRects, skipBundleId);
}

function bundleInGroup(b, gid) {
  return Boolean(b && (b.group_id === gid || b.secondary_group_id === gid));
}
function items() {
  const out = view.layout.filter((i) => bundleInGroup(store.get(i.bundle_id), view.gid));
  const have = new Set(out.map((i) => i.bundle_id));
  for (const b of store.values()) {
    if (bundleInGroup(b, view.gid) && !have.has(b.id)) {
      out.push(fit({ bundle_id: b.id, x: 0, y: 0, w: 3, h: 2, label: "" }, out));
    }
  }
  return out;
}
const place = (el, it) => {
  el.style.gridColumn = `${it.x + 1} / span ${it.w}`;
  el.style.gridRow = `${it.y + 1} / span ${it.h}`;
};

const loadGroup = act(async () => {
  try {
    const d = await api(`/api/groups/${view.gid}/dashboard`);
    d.bundles.forEach((b) => store.set(b.id, b));
    view.layout = d.layout;
    view.level = d.group.level;
    view.name = d.group.name;
    view.items = items();
    renderTopbarContext();
    draw();
  } catch (err) {
    setChildren(
      $("#view"),
      h(
        "div",
        { class: "empty" },
        h("p", {}, err.message || "Dashboard konnte nicht geladen werden."),
        h("button", { type: "button", class: "primary", onclick: () => loadGroup() }, "Erneut laden"),
      ),
    );
    throw err;
  }
});

function draw() {
  const canEdit = me.role === "admin";
  const ed = view.editing;
  const count = view.items.length;
  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, view.name || ""),
        h("span", { class: "bar-meta" }, `${count} Bündel · ${view.level === 2 || view.level === "steuern" ? "Steuern" : "Ansehen"}`),
      ),
      canEdit
        ? h(
            "div",
            { class: "bar-actions" },
            ed
              ? [
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () => {
                        view.editing = false;
                        loadGroup();
                      },
                    },
                    "Abbrechen",
                  ),
                  h("button", { type: "button", class: "primary", onclick: saveLayout }, "Layout speichern"),
                ]
              : h(
                  "button",
                  {
                    type: "button",
                    id: "editBtn",
                    onclick: () => {
                      view.editing = true;
                      draw();
                      renderOptionsDock();
                    },
                  },
                  "Layout bearbeiten",
                ),
          )
        : null,
    ),
    count
      ? h("div", { class: "grid" + (ed ? " edit" : "") }, view.items.map(widget))
      : h("p", { class: "empty" }, "In dieser Gruppe gibt es noch keine Bündel."),
  );
  renderOptionsDock();
}

const saveLayout = act(async () => {
  await api(`/api/groups/${view.gid}/layout`, "PUT", { widgets: view.items });
  view.editing = false;
  toast("Layout gespeichert.");
  await loadGroup();
});

function presetFor(it) {
  if (it.w >= 9) return "L";
  if (it.w >= 5) return "M";
  return "S";
}

function applySizePreset(it, preset) {
  const dims = preset === "L" ? { w: 12, h: 3 } : preset === "M" ? { w: 6, h: 2 } : { w: 3, h: 2 };
  const gridEl = $(".grid");
  const resolved = resolveGridPush(it, { ...it, w: dims.w, h: dims.h, x: Math.min(it.x, 12 - dims.w) }, view.items);
  applyResolvedRectsToGrid(gridEl, resolved);
  announce(`Größe auf ${preset} geändert.`);
}

function moveWidgetOrder(it, delta) {
  const idx = view.items.indexOf(it);
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= view.items.length) return;
  const gridEl = $(".grid");
  const prevRects = captureGridRects(gridEl);
  const swap = view.items[nextIdx];
  view.items[idx] = swap;
  view.items[nextIdx] = it;

  const placed = [];
  for (const item of view.items) {
    const pos = fit({ ...item, x: 0, y: 0 }, placed);
    item.x = pos.x;
    item.y = pos.y;
    placed.push(item);
    const node = gridEl?.querySelector(`.w[data-b="${item.bundle_id}"]`);
    if (node) syncWidgetElement(node, item);
  }
  animateGridLayout(gridEl, prevRects);
  const title = it.label || store.get(it.bundle_id)?.name || "Widget";
  announce(`${title} an Position ${nextIdx + 1} verschoben.`);
}

function moveWidgetStep(it, dx, dy, gripEl) {
  const gridEl = gripEl?.closest(".grid");
  const nx = Math.max(0, Math.min(12 - it.w, it.x + dx));
  const ny = Math.max(0, it.y + dy);
  if (nx === it.x && ny === it.y) return;

  const resolved = resolveGridPush(it, { x: nx, y: ny, w: it.w, h: it.h }, view.items);
  applyResolvedRectsToGrid(gridEl, resolved);
  const title = it.label || store.get(it.bundle_id)?.name || "Widget";
  announce(`„${title}“ verschoben auf Spalte ${it.x + 1}, Zeile ${it.y + 1}.`);
}

function widget(it) {
  const b = store.get(it.bundle_id);
  const ed = view.editing;
  const title = it.label || b.name;
  const el = h("article", { class: "w" + (b.online ? "" : " off"), "data-b": b.id });
  place(el, it);

  const sizeInput = (k, max) =>
    h(
      "label",
      {},
      k === "w" ? "Breite" : "Höhe",
      h("input", {
        type: "number",
        min: 1,
        max,
        "data-dim": k,
        value: it[k],
        onchange: (e) => resize(it, k, +e.target.value, max),
      }),
    );

  let gripBtn = null;
  if (ed) {
    gripBtn = h(
      "button",
      {
        type: "button",
        class: "grip",
        "aria-label": `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Pfeiltasten verwenden.`,
        onpointerdown: (e) => drag(e, it, el, gripBtn),
        onkeydown: (e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            moveWidgetStep(it, -1, 0, gripBtn);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            moveWidgetStep(it, 1, 0, gripBtn);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moveWidgetStep(it, 0, -1, gripBtn);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            moveWidgetStep(it, 0, 1, gripBtn);
          }
        },
      },
      svgIcon("grip", 20),
    );
  }

  const headerStatus = b.online
    ? h("span", { class: "w-online-dot", title: "Online", "aria-label": "Online" }, svgIcon("check", 13))
    : h("span", { class: "meta-warn" }, svgIcon("warn", 15), "Offline");

  const idx = view.items.indexOf(it);
  const curPreset = presetFor(it);
  const editBody = ed
    ? h(
        "div",
        { class: "edit-controls" },
        h("div", { class: "size" }, sizeInput("w", 12), sizeInput("h", 6)),
        h(
          "div",
          { class: "mobile-edit-row" },
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                disabled: idx <= 0,
                "aria-label": `„${title}“ nach oben verschieben`,
                onclick: () => moveWidgetOrder(it, -1),
              },
              svgIcon("up", 17),
              "Hoch",
            ),
            h(
              "button",
              {
                type: "button",
                disabled: idx >= view.items.length - 1,
                "aria-label": `„${title}“ nach unten verschieben`,
                onclick: () => moveWidgetOrder(it, 1),
              },
              svgIcon("down", 17),
              "Runter",
            ),
          ),
          h(
            "div",
            { class: "size-presets", role: "group", "aria-label": "Widget-Größe" },
            ["S", "M", "L"].map((p) =>
              h(
                "button",
                {
                  type: "button",
                  "aria-pressed": String(curPreset === p),
                  onclick: () => applySizePreset(it, p),
                },
                p,
              ),
            ),
          ),
        ),
      )
    : null;

  const resizeHandles = ed
    ? ["e", "w", "s", "n", "se"].map((dir) =>
        h("div", {
          class: `resize-h rh-${dir}`,
          "data-resize": dir,
          title: dir === "se" ? "Größe an Ecke ziehen" : "Größe an Kante ziehen",
          onpointerdown: (e) => startResize(e, it, dir, el),
        }),
      )
    : [];

  el.append(
    h(
      "header",
      {},
      gripBtn,
      ed
        ? h("input", {
            class: "lbl",
            value: title,
            "aria-label": "Beschriftung",
            oninput: (e) => {
              it.label = e.target.value;
            },
          })
        : h("h3", {}, title),
      headerStatus,
    ),
    ed ? editBody : widgetBody(b),
    ...resizeHandles,
  );
  return el;
}

function resize(it, k, v, max) {
  const gridEl = $(".grid");
  const nextVal = Math.max(1, Math.min(max, v || 1));
  const nextRect = { ...it, [k]: nextVal };
  nextRect.x = Math.min(nextRect.x, 12 - nextRect.w);
  const resolved = resolveGridPush(it, nextRect, view.items);
  applyResolvedRectsToGrid(gridEl, resolved);
}

function drag(ev, it, el, gripBtn) {
  if (ev.button > 0) return;
  ev.preventDefault();
  const gridEl = el.parentElement;
  const r = gridEl.getBoundingClientRect();
  const cw = r.width / 12;
  const rowStep = 96; // 84px row + 12px gap
  const s = { x: it.x, y: it.y, px: ev.clientX, py: ev.clientY };

  const snapshot = view.items.map((item) => ({ ref: item, x: item.x, y: item.y, w: item.w, h: item.h }));
  const snapshotItems = snapshot.map((x) => x.ref);
  let lastCellKey = `${it.x}:${it.y}`;

  const preview = h("div", { class: "grid-preview", "aria-hidden": "true" });
  place(preview, it);
  gridEl.append(preview);
  el.classList.add("dragging");
  el.setPointerCapture(ev.pointerId);

  const mv = (e) => {
    const dxPx = e.clientX - s.px;
    const dyPx = e.clientY - s.py;
    const nx = Math.max(0, Math.min(12 - it.w, s.x + Math.round(dxPx / cw)));
    const ny = Math.max(0, s.y + Math.round(dyPx / rowStep));
    const snapDx = (nx - s.x) * cw;
    const snapDy = (ny - s.y) * rowStep;
    el.style.transform = `translate3d(${dxPx - snapDx}px, ${dyPx - snapDy}px, 0) scale(1.015)`;

    const cellKey = `${nx}:${ny}`;
    if (cellKey !== lastCellKey) {
      lastCellKey = cellKey;
      // Restore snapshot coords before computing deterministic push
      for (const snap of snapshot) {
        snap.ref.x = snap.x;
        snap.ref.y = snap.y;
        snap.ref.w = snap.w;
        snap.ref.h = snap.h;
      }
      const resolved = resolveGridPush(it, { x: nx, y: ny, w: it.w, h: it.h }, snapshotItems);
      applyResolvedRectsToGrid(gridEl, resolved, it.bundle_id);
      it.x = nx;
      it.y = ny;
      place(el, it);
      place(preview, it);
    }
  };

  const cleanup = () => {
    el.removeEventListener("pointermove", mv);
    el.removeEventListener("pointerup", cleanup);
    el.removeEventListener("pointercancel", cleanup);
    el.classList.remove("dragging");
    preview.remove();
    el.style.transition = "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)";
    el.style.transform = "";
    el.addEventListener("transitionend", () => {
      el.style.transition = "";
    }, { once: true });
    syncWidgetElement(el, it);
    const title = it.label || store.get(it.bundle_id)?.name || "Widget";
    gripBtn?.setAttribute(
      "aria-label",
      `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Pfeiltasten verwenden.`,
    );
    announce(`„${title}“ abgelegt auf Spalte ${it.x + 1}, Zeile ${it.y + 1}.`);
  };
  el.addEventListener("pointermove", mv);
  el.addEventListener("pointerup", cleanup);
  el.addEventListener("pointercancel", cleanup);
}

function startResize(ev, it, dir, el) {
  if (ev.button > 0) return;
  ev.preventDefault();
  ev.stopPropagation();
  const gridEl = el.parentElement;
  const r = gridEl.getBoundingClientRect();
  const cw = r.width / 12;
  const rowStep = 96;
  const start = { x: it.x, y: it.y, w: it.w, h: it.h, px: ev.clientX, py: ev.clientY };

  const snapshot = view.items.map((item) => ({ ref: item, x: item.x, y: item.y, w: item.w, h: item.h }));
  const snapshotItems = snapshot.map((x) => x.ref);
  let lastKey = `${it.x}:${it.y}:${it.w}:${it.h}`;

  const preview = h("div", { class: "grid-preview", "aria-hidden": "true" });
  place(preview, it);
  gridEl.append(preview);
  el.classList.add("resizing");
  el.setPointerCapture(ev.pointerId);

  const mv = (e) => {
    const dwCols = Math.round((e.clientX - start.px) / cw);
    const dhRows = Math.round((e.clientY - start.py) / rowStep);
    let nx = start.x;
    let ny = start.y;
    let nw = start.w;
    let nh = start.h;

    if (dir.includes("e")) {
      nw = Math.max(1, Math.min(12 - start.x, start.w + dwCols));
    }
    if (dir.includes("w")) {
      const shiftedX = Math.max(0, Math.min(start.x + start.w - 1, start.x + dwCols));
      nw = start.w + (start.x - shiftedX);
      nx = shiftedX;
    }
    if (dir.includes("s")) {
      nh = Math.max(1, Math.min(6, start.h + dhRows));
    }
    if (dir.includes("n")) {
      const shiftedY = Math.max(0, Math.min(start.y + start.h - 1, start.y + dhRows));
      nh = Math.min(6, start.h + (start.y - shiftedY));
      ny = shiftedY;
    }

    const key = `${nx}:${ny}:${nw}:${nh}`;
    if (key === lastKey) return;
    lastKey = key;

    for (const snap of snapshot) {
      snap.ref.x = snap.x;
      snap.ref.y = snap.y;
      snap.ref.w = snap.w;
      snap.ref.h = snap.h;
    }
    const resolved = resolveGridPush(it, { x: nx, y: ny, w: nw, h: nh }, snapshotItems);
    applyResolvedRectsToGrid(gridEl, resolved);
    place(preview, it);
  };

  const cleanup = () => {
    el.removeEventListener("pointermove", mv);
    el.removeEventListener("pointerup", cleanup);
    el.removeEventListener("pointercancel", cleanup);
    el.classList.remove("resizing");
    preview.remove();
    const title = it.label || store.get(it.bundle_id)?.name || "Widget";
    announce(`Größe von „${title}“ auf ${it.w} × ${it.h} angepasst.`);
  };
  el.addEventListener("pointermove", mv);
  el.addEventListener("pointerup", cleanup);
  el.addEventListener("pointercancel", cleanup);
}

function widgetBody(b) {
  const since = formatOfflineSince(b.offline_since);
  const offlineBanner = !b.online
    ? h(
        "div",
        { class: "offline-banner", role: "status" },
        svgIcon("warn", 16),
        h("span", {}, since ? `Offline seit ${since} – Steuerung deaktiviert` : "Offline – Gerät nicht erreichbar"),
      )
    : null;

  const assumedNotice = b.assumed
    ? h(
        "div",
        { class: "assumed-box" },
        svgIcon("question", 16),
        h("span", {}, h("strong", {}, "Angenommener Zustand: "), "Gerät liefert keine Rückmeldung zum tatsächlichen Status."),
      )
    : null;

  return h("div", { class: "ctl-wrap", style: "display:grid;gap:8px" }, offlineBanner, controls(b), assumedNotice);
}

function controls(b) {
  const s = b.state;
  const t = b.type;
  const ro = !b.can_control || !b.online;
  if (t === "sensor") return h("div", { class: "val" }, s.value == null ? "–" : String(s.value));
  if (t === "button") return h("div", { class: "val" }, s.pressed ? "Gedrückt" : "Losgelassen");

  const st = ctlState.get(b.id);
  const statusEl = h(
    "span",
    { class: "ctl-status" + (st?.mode ? " " + st.mode : ""), "data-ctl-status": b.id, role: "status", "aria-live": "polite" },
    st?.mode === "ok" ? svgIcon("check", 14) : st?.mode === "err" ? svgIcon("warn", 14) : null,
    st?.text || "",
  );

  const range = (key, label) => {
    const valEl = h("span", { class: "range-val mono", "data-range-val": `${b.id}:${key}` }, `${s[key]} %`);
    const slider = h("input", {
      type: "range",
      min: 0,
      max: 100,
      value: s[key],
      disabled: ro,
      "aria-label": `${b.name} ${label}`,
      oninput: (e) => {
        const nextVal = +e.target.value;
        valEl.textContent = `${nextVal} %`;
        push(b.id, { [key]: nextVal }, false);
      },
      onchange: (e) => {
        const nextVal = +e.target.value;
        valEl.textContent = `${nextVal} %`;
        push(b.id, { [key]: nextVal }, true);
      },
    });
    return h("label", { class: "row" }, label, slider, valEl);
  };

  const isOn = Boolean(s.on);
  const switchBtn = h(
    "button",
    {
      type: "button",
      role: "switch",
      "aria-checked": String(isOn),
      "aria-label": `${b.name} schalten`,
      class: "switch-ctl",
      disabled: ro,
      onclick: () => {
        if (ro) return;
        const next = !Boolean(store.get(b.id).state.on);
        push(b.id, { on: next }, true);
        paint(b.id, true);
      },
    },
    h("span", { class: "switch-track", "aria-hidden": "true" }, h("span", { class: "switch-thumb" })),
    h("span", {}, isOn ? "Eingeschaltet" : "Ausgeschaltet"),
  );

  return h(
    "div",
    { class: "ctl" },
    t === "rgb" || t === "rgbw"
      ? h("input", {
          type: "color",
          value: s.color,
          disabled: ro,
          "aria-label": `${b.name} Farbe`,
          oninput: (e) => push(b.id, { color: e.target.value }, false),
          onchange: (e) => push(b.id, { color: e.target.value }, true),
        })
      : null,
    switchBtn,
    t !== "switch" ? range("brightness", "Helligkeit") : null,
    t === "rgbw" ? range("white", "Weißanteil") : null,
    statusEl,
  );
}

function paint(id, force = false) {
  const el = $(`[data-b="${id}"]`);
  const b = store.get(id);
  if (!el || !b || view.editing) return;
  if (!force && el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;

  el.classList.toggle("off", !b.online);
  const header = el.querySelector("header");
  const nextStatus = b.online
    ? h("span", { class: "w-online-dot", title: "Online", "aria-label": "Online" }, svgIcon("check", 13))
    : h("span", { class: "meta-warn" }, svgIcon("warn", 15), "Offline");
  if (header && header.lastElementChild) {
    header.replaceChild(nextStatus, header.lastElementChild);
  }
  el.replaceChild(widgetBody(b), el.lastElementChild);
}

const pend = new Map();
let reqSeq = 1;

function push(id, value, immediate = false) {
  const b = store.get(id);
  if (!b || !b.online) {
    setControlStatus(id, "Gerät ist offline", "err");
    return;
  }
  b.state = { ...b.state, ...value };

  let p = pend.get(id);
  if (!p) pend.set(id, (p = { value: null, timer: 0, lastSentJson: "" }));
  p.value = { ...p.value, ...value };
  setControlStatus(id, "Sendet…");

  clearTimeout(p.timer);
  if (immediate) {
    p.timer = 0;
    flush(id);
  } else {
    p.timer = setTimeout(() => {
      p.timer = 0;
      flush(id);
    }, 120);
  }
}

function flush(id) {
  const p = pend.get(id);
  if (!p || !p.value) return;
  const v = p.value;
  p.value = null;

  const b = store.get(id);
  const bleSess = b ? webBleSessions.get(`dev:${b.device_id}`) : null;
  if (bleSess && bleSess.server?.connected && ws?.readyState !== 1) {
    const payload = encodeWebBleBundlePayload(b.state, b.type);
    for (const ch of bleSess.charMap.values()) {
      if (ch.properties?.writeWithoutResponse) {
        ch.writeValueWithoutResponse(payload).catch(() => {});
        break;
      }
      if (ch.properties?.write) {
        ch.writeValue(payload).catch(() => {});
        break;
      }
    }
  }

  const json = JSON.stringify(v);
  if (json === p.lastSentJson) {
    setControlStatus(id, "Gesendet", "ok");
    return;
  }

  if (ws?.readyState === 1) {
    const rid = reqSeq++;
    p.lastSentJson = json;
    ws.send(JSON.stringify({ type: "set", bundle_id: id, value: v, req_id: rid }));
    const st = ctlState.get(id);
    if (st) {
      clearTimeout(st.ackTimer);
      st.ackTimer = setTimeout(() => {
        if (st.text === "Sendet…") {
          setControlStatus(id, "Verzögerung bei Übertragung", "err");
        }
      }, 4500);
    }
  } else {
    setControlStatus(id, "Keine Verbindung", "err");
    toast("Keine Verbindung zum Server.");
  }
}

// --- Verwaltung (ARIA Tabs: Benutzer & Gruppen + Bündel & Geräte) ---
const LV = ["keine", "ansehen", "steuern"];
const UNASSIGNED_ID = 1;

const sel = (opts, cur, on) =>
  h(
    "select",
    { onchange: (e) => on(e.target.value) },
    opts.map(([v, l]) => h("option", { value: v, selected: String(v) === String(cur) }, l)),
  );
const field = (label, el) => h("label", {}, label, el);

const loadAdmin = act(async () => {
  if (adminTab !== "users" && adminTab !== "bundles") adminTab = "users";
  const tabs = [
    ["users", "Benutzer & Gruppen"],
    ["bundles", "Bündel & Geräte"],
  ];

  const panelId = `panel-${adminTab}`;
  const tabId = `tab-${adminTab}`;
  const body = h("div", { id: panelId, role: "tabpanel", "aria-labelledby": tabId, tabindex: "0" });

  const tabBtns = tabs.map(([id, label], idx) =>
    h(
      "button",
      {
        type: "button",
        id: `tab-${id}`,
        role: "tab",
        "aria-selected": String(adminTab === id),
        "aria-controls": `panel-${id}`,
        tabindex: adminTab === id ? "0" : "-1",
        onclick: () => {
          adminTab = id;
          loadAdmin();
        },
        onkeydown: (e) => {
          let next = null;
          if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
          else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = tabs.length - 1;
          if (next === null) return;
          e.preventDefault();
          adminTab = tabs[next][0];
          loadAdmin().then(() => {
            $(`#tab-${adminTab}`)?.focus();
          });
        },
      },
      label,
    ),
  );

  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, "Verwaltung"),
        h("span", { class: "bar-meta" }, "Benutzer, Gruppenrechte und Bündel-Steuerung"),
      ),
      h(
        "div",
        { class: "bar-actions" },
        h("button", { type: "button", onclick: () => go({ type: "devices" }) }, "Geräte verwalten"),
        h("button", { type: "button", class: "primary", onclick: () => go({ type: "boards" }) }, "Platinen-Editor öffnen"),
      ),
    ),
    h("div", { class: "tabs", role: "tablist", "aria-label": "Verwaltungsbereiche" }, tabBtns),
    body,
  );

  if (adminTab === "users") await renderAdminUsersGroups(body);
  else if (adminTab === "bundles") await renderAdminBundles(body);
  renderOptionsDock();
});

async function renderAdminUsersGroups(body) {
  const d = await api("/api/admin/overview");
  const reload = act(async (fn) => {
    await fn();
    await loadAdmin();
  });

  const nu = h("input", { required: true });
  const np = h("input", { type: "password", minlength: 10, required: true });
  const nr = sel(
    [
      ["user", "Benutzer"],
      ["admin", "Administrator"],
    ],
    "user",
    () => {},
  );
  const ng = h("input", { required: true });
  const matrixGroups = d.groups.filter((g) => g.id !== UNASSIGNED_ID);

  setChildren(
    body,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Benutzer"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h("tr", {}, h("th", {}, "Name"), h("th", {}, "Rolle"), h("th", {}, "Status"), h("th", {}, "Aktionen")),
          d.users.map((u) =>
            h(
              "tr",
              {},
              h("td", {}, u.name),
              h("td", {}, u.role === "admin" ? "Administrator" : "Benutzer"),
              h(
                "td",
                {},
                u.active
                  ? h("span", { class: "meta-ok" }, svgIcon("check", 14), "Aktiv")
                  : h("span", { class: "meta-warn" }, svgIcon("warn", 14), "Deaktiviert"),
              ),
              h(
                "td",
                {},
                h(
                  "div",
                  { class: "btns" },
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () => {
                        const n = h("input", { value: u.name, maxlength: 40, required: true });
                        const r = sel(
                          [
                            ["user", "Benutzer"],
                            ["admin", "Administrator"],
                          ],
                          u.role,
                          () => {},
                        );
                        openDialog(
                          `Benutzer „${u.name}“ bearbeiten`,
                          [field("Name", n), field("Rolle", r)],
                          "Speichern",
                          async () => {
                            await api(`/api/admin/users/${u.id}`, "PATCH", { name: n.value, role: r.value });
                            toast("Benutzer aktualisiert.");
                            await loadAdmin();
                          },
                        );
                      },
                    },
                    "Bearbeiten",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () => {
                        const pw = h("input", { type: "password", minlength: 10, required: true });
                        openDialog(
                          `Passwort für „${u.name}“ setzen`,
                          [field("Neues Passwort (mind. 10 Zeichen)", pw)],
                          "Passwort setzen",
                          async () => {
                            await api(`/api/admin/users/${u.id}/password`, "POST", { password: pw.value });
                            toast("Passwort gesetzt, Sitzungen beendet.");
                            await loadAdmin();
                          },
                        );
                      },
                    },
                    "Passwort setzen",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      onclick: () =>
                        reload(async () => {
                          await api(`/api/admin/users/${u.id}`, "PATCH", { active: !u.active });
                          toast(u.active ? "Benutzer deaktiviert." : "Benutzer aktiviert.");
                        }),
                    },
                    u.active ? "Deaktivieren" : "Aktivieren",
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "danger",
                      onclick: () =>
                        reload(async () => {
                          await api(`/api/admin/users/${u.id}`, "DELETE");
                          toast("Benutzer gelöscht.");
                        }),
                    },
                    "Löschen",
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            reload(() => api("/api/admin/users", "POST", { name: nu.value, password: np.value, role: nr.value }));
          },
        },
        field("Neuer Benutzer", nu),
        field("Passwort (mind. 10 Zeichen)", np),
        field("Rolle", nr),
        h("button", { class: "primary" }, "Benutzer anlegen"),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Gruppen & Berechtigungsmatrix"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h("tr", {}, h("th", {}, "Gruppe"), h("th", {}, "Aktionen")),
          d.groups.map((g) =>
            h(
              "tr",
              {},
              h(
                "td",
                {},
                g.name,
                g.id === UNASSIGNED_ID ? h("span", { class: "meta-inline" }, " · Standardgruppe (nur Admins)") : null,
              ),
              h(
                "td",
                {},
                g.id !== UNASSIGNED_ID
                  ? h(
                      "div",
                      { class: "btns" },
                      h(
                        "button",
                        {
                          type: "button",
                          onclick: () => {
                            const rn = h("input", { value: g.name, maxlength: 40, required: true });
                            openDialog(
                              "Gruppe umbenennen",
                              [field("Neuer Name", rn)],
                              "Speichern",
                              async () => {
                                await api(`/api/admin/groups/${g.id}`, "PATCH", { name: rn.value });
                                toast("Gruppe umbenannt.");
                                await loadAdmin();
                              },
                            );
                          },
                        },
                        "Umbenennen",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "danger",
                          onclick: () =>
                            reload(async () => {
                              await api(`/api/admin/groups/${g.id}`, "DELETE");
                              toast("Gruppe gelöscht; Geräte nach „Unzugeordnet“ verschoben.");
                            }),
                        },
                        "Löschen",
                      ),
                    )
                  : h("span", { class: "muted" }, "–"),
              ),
            ),
          ),
        ),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            reload(() => api("/api/admin/groups", "POST", { name: ng.value }));
          },
        },
        field("Neue Gruppe", ng),
        h("button", {}, "Gruppe anlegen"),
      ),
      matrixGroups.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Benutzer"), matrixGroups.map((g) => h("th", {}, g.name))),
              d.users.map((u) =>
                h(
                  "tr",
                  {},
                  h("td", {}, u.name + (u.role === "admin" ? " (Admin)" : "")),
                  matrixGroups.map((g) =>
                    h(
                      "td",
                      {},
                      u.role === "admin"
                        ? h("span", { class: "meta-ok" }, svgIcon("check", 14), "steuern")
                        : sel(
                            LV.map((l) => [l, l]),
                            LV[u.levels[g.id] || 0],
                            act(async (v) => {
                              await api(`/api/admin/users/${u.id}/permissions`, "PUT", { levels: { [g.id]: v } });
                              toast("Rechte gespeichert.");
                            }),
                          ),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
    ),
  );
}

async function renderAdminBundles(body) {
  const d = await api("/api/admin/overview");
  const reload = act(async (fn) => {
    await fn();
    await loadAdmin();
  });
  const gopts = d.groups.map((g) => [g.id, g.name]);
  const dv = sel(
    d.devices.map((x) => [x.id, x.name]),
    d.devices[0]?.id,
    () => {},
  );
  const bn = h("input", { placeholder: "Deckenstreifen" });
  const bt = sel(
    [
      ["rgb", "RGB (3 Pins)"],
      ["rgbw", "RGBW (4 Pins)"],
      ["dimmer", "Dimmer (1 Pin)"],
      ["switch", "Schalter (1 Pin)"],
      ["sensor", "Sensor (1 Pin)"],
      ["button", "Taster (1 Pin)"],
    ],
    "rgb",
    () => {},
  );
  const bp = h("input", { placeholder: "4, 5, 6", required: true });
  const bo = h("input", { placeholder: "RGB", size: 6 });
  const bi = h("input", { type: "checkbox" });
  const bg = h("input", { placeholder: "2.2", size: 4 });
  const bf = h("input", { placeholder: "0", size: 4 });

  setChildren(
    body,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Geräte und Bündel"),
      d.devices.length === 0
        ? h("p", { class: "muted" }, "Noch keine Geräte angelegt. Im Bereich „Geräte“ können BLE-Geräte und Mikrocontroller hinzugefügt werden.")
        : d.devices.map((x) =>
            h(
              "div",
              { class: "dev-group-block" },
              h(
                "div",
                { class: "inline" },
                x.kind === "microcontroller"
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "dev-link-btn",
                        onclick: () => go({ type: "boards", deviceId: x.id }),
                      },
                      x.name,
                    )
                  : h("strong", {}, x.name),
                h("span", { class: "meta-inline" }, x.online ? "Online" : "Offline"),
                sel(gopts, x.group_id, (v) =>
                  reload(() => api(`/api/admin/devices/${x.id}/group`, "PUT", { group_id: +v })),
                ),
                x.secondary_group_name
                  ? h("span", { class: "meta-inline" }, `Sekundär: ${x.secondary_group_name}`)
                  : null,
              ),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  d.bundles
                    .filter((b) => b.device_id === x.id)
                    .map((b) =>
                      h(
                        "tr",
                        {},
                        h("td", {}, b.name, b.assumed ? h("span", { class: "meta-inline" }, " · angenommen") : null),
                        h("td", { class: "mono" }, b.type),
                        h("td", { class: "mono" }, x.kind === "ble" ? "BLE" : "Pin " + b.pins.join(", ")),
                        h(
                          "td",
                          {},
                          sel(gopts, b.group_id, (v) =>
                            reload(() => api(`/api/admin/bundles/${b.id}/group`, "PUT", { group_id: +v })),
                          ),
                        ),
                        h(
                          "td",
                          {},
                          h(
                            "div",
                            { class: "btns" },
                            h(
                              "button",
                              {
                                type: "button",
                                class: "danger",
                                onclick: () => reload(() => api(`/api/admin/bundles/${b.id}`, "DELETE")),
                              },
                              "Entfernen",
                            ),
                          ),
                        ),
                      ),
                    ),
                ),
              ),
            ),
          ),
      d.devices.length
        ? h(
            "form",
            {
              class: "inline",
              onsubmit: (e) => {
                e.preventDefault();
                reload(() =>
                  api("/api/admin/bundles", "POST", {
                    device_id: +dv.value,
                    name: bn.value,
                    type: bt.value,
                    pins: bp.value.split(",").map((p) => parseInt(p, 10)),
                    options: { order: bo.value, invert: bi.checked, gamma: bg.value, fade_ms: bf.value },
                  }),
                );
              },
            },
            field("Gerät", dv),
            field("Name", bn),
            field("Typ", bt),
            field("Pins", bp),
            field("Kanalreihenfolge", bo),
            field("Gamma", bg),
            field("Fade (ms)", bf),
            h("label", { class: "check" }, bi, "Ausgänge invertieren"),
            h("button", { class: "primary" }, "Bündel anlegen"),
          )
        : null,
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Offline-Puffer"),
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          checked: d.settings.buffer_offline,
          onchange: (e) => act(() => api("/api/admin/settings", "PUT", { buffer_offline: e.target.checked }))(),
        }),
        "Befehle für Offline-Geräte vormerken und beim Wiederverbinden anwenden",
      ),
    ),
  );
}

// --- Geräte-Tab (Kompakte 3-Zeilen-Karten, +/^ Button, Popups & einheitliche Konfiguration) ---
const loadDevicesView = act(async () => {
  if (me.role !== "admin") {
    setChildren($("#view"), h("p", { class: "empty" }, "Die Geräteverwaltung ist nur für Administratoren verfügbar."));
    return;
  }

  let [devices, ov, profiles] = await Promise.all([
    api("/api/admin/devices"),
    api("/api/admin/overview"),
    api("/api/hardware/profiles"),
  ]);
  let groups = ov.groups || [];
  let addMenuOpen = false;

  const outerBox = h("section", { class: "devices-outer-box", "aria-label": "Geräteübersicht" });
  const addWrap = h("div", { class: "add-device-wrap" });

  function groupOptions(includeNone = false) {
    const opts = groups.map((g) => [g.id, g.name]);
    return includeNone ? [["", "Keine sekundäre Gruppe"], ...opts] : opts;
  }

  function formatAddr(d) {
    const val = d.address || d.mac || "";
    if (!val) return "Keine Adresse";
    switch (d.address_type) {
      case "ble_mac":
        return `BLE: ${val}`;
      case "ip":
        return `IP/Host: ${val}`;
      case "serial":
        return `Port: ${val}`;
      case "mqtt_topic":
        return `MQTT: ${val}`;
      case "mac":
        return `MAC: ${val}`;
      default:
        return `ID: ${val}`;
    }
  }

  function renderAddCombo() {
    const btn = h(
      "button",
      {
        type: "button",
        class: "add-device-combo",
        "aria-label": "Gerät hinzufügen",
        "aria-haspopup": "menu",
        "aria-expanded": String(addMenuOpen),
        onclick: (e) => {
          e.stopPropagation();
          addMenuOpen = !addMenuOpen;
          renderAddCombo();
        },
      },
      h("span", { class: "add-plus-circle", "aria-hidden": "true" }, svgIcon("plus", 18)),
      h("span", { class: "add-arrow-up", "aria-hidden": "true" }, svgIcon("chevronUp", 15)),
    );

    const menu = addMenuOpen
      ? h(
          "div",
          { class: "add-device-menu", role: "menu", "aria-label": "Gerätetyp auswählen" },
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              onclick: () => {
                addMenuOpen = false;
                renderAddCombo();
                openAddBlePopup();
              },
            },
            svgIcon("bluetooth", 17),
            "BLE-Gerät hinzufügen",
          ),
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              onclick: () => {
                addMenuOpen = false;
                renderAddCombo();
                openAddMcuPopup();
              },
            },
            svgIcon("cpu", 17),
            "Angeschlossenen Microcontroller hinzufügen",
          ),
        )
      : null;

    setChildren(addWrap, btn, menu);
  }

  async function refreshDevices() {
    const [latestDevs, ovNow] = await Promise.all([api("/api/admin/devices"), api("/api/admin/overview")]);
    devices = latestDevs;
    groups = ovNow.groups || groups;
    renderDevicesBox();
  }

  function renderDevicesBox() {
    const tiles = devices.map((d) => {
      const stCls = d.status === "error" ? "error" : d.online ? "online" : "offline";
      const stText = d.status === "error" ? "Fehler" : d.online ? "Online" : "Offline";
      const grpText = d.secondary_group_name
        ? `${d.group_name} · Sekundär: ${d.secondary_group_name}`
        : d.group_name || "Unzugeordnet";

      return h(
        "button",
        {
          type: "button",
          class: "device-tile",
          "data-device-id": d.id,
          onclick: () => openDeviceConfigModal(d.id),
        },
        h(
          "div",
          { class: "dt-row1" },
          h("span", { class: `dt-status-pill ${stCls}` }, stText),
          h("span", { class: "dt-name" }, d.name),
        ),
        h("div", { class: "dt-row2" }, `Gruppe: ${grpText}`),
        h("div", { class: "dt-row3" }, formatAddr(d)),
      );
    });

    setChildren(
      outerBox,
      h(
        "div",
        { class: "devices-outer-head" },
        h("h2", {}, "Verbundene & konfigurierte Geräte"),
        h("span", { class: "meta-inline" }, `${devices.length} Gerät${devices.length === 1 ? "" : "e"}`),
      ),
      devices.length
        ? h("div", { class: "devices-grid" }, tiles)
        : h(
            "p",
            { class: "empty" },
            "Noch keine Geräte eingerichtet. Nutze oben rechts das blaue „+“ mit Pfeil, um ein BLE-Gerät oder einen Mikrocontroller hinzuzufügen.",
          ),
    );
  }

  function renderGattEditor(services, container) {
    const repaint = () => {
      setChildren(
        container,
        services.map((svc, sIdx) => {
          const svcUuidIn = h("input", {
            class: "mono",
            value: svc.uuid,
            placeholder: "Service UUID",
            oninput: (e) => {
              svc.uuid = e.target.value;
            },
          });
          const svcLabelIn = h("input", {
            value: svc.label || "",
            placeholder: "Dienstname",
            oninput: (e) => {
              svc.label = e.target.value;
            },
          });
          return h(
            "div",
            { class: "gatt-card" },
            h(
              "div",
              { class: "cfg-grid" },
              field("Service UUID", svcUuidIn),
              field("Dienstbezeichnung", svcLabelIn),
            ),
            (svc.characteristics || []).map((ch, cIdx) => {
              const chUuidIn = h("input", {
                class: "mono",
                value: ch.uuid,
                placeholder: "Characteristic UUID",
                oninput: (e) => {
                  ch.uuid = e.target.value;
                },
              });
              const chLabelIn = h("input", {
                value: ch.label || "",
                placeholder: "Merkmal",
                oninput: (e) => {
                  ch.label = e.target.value;
                },
              });
              const fmtSel = sel(
                (profiles.ble_data_formats || ["utf8", "hex", "uint8", "int16le", "uint16le", "float32le", "json"]).map((f) => [
                  f,
                  f,
                ]),
                ch.data_format || "hex",
                (v) => {
                  ch.data_format = v;
                },
              );
              const propsIn = h("input", {
                class: "mono",
                value: (ch.properties || ["read", "write"]).join(", "),
                placeholder: "read, write, notify, indicate",
                oninput: (e) => {
                  ch.properties = e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean);
                },
              });
              return h(
                "div",
                { class: "cfg-grid", style: "padding-top:6px;border-top:1px dashed var(--line)" },
                field(`Characteristic #${cIdx + 1} UUID`, chUuidIn),
                field("Bezeichnung", chLabelIn),
                field("Datenformat", fmtSel),
                field("Eigenschaften", propsIn),
              );
            }),
            h(
              "div",
              { class: "btns" },
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () => {
                    svc.characteristics.push({
                      uuid: "0000ffe1-0000-1000-8000-00805f9b34fb",
                      label: "Neues Merkmal",
                      properties: ["read", "write", "notify"],
                      data_format: "utf8",
                    });
                    repaint();
                  },
                },
                "+ Characteristic",
              ),
              services.length > 1
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "sm danger",
                      onclick: () => {
                        services.splice(sIdx, 1);
                        repaint();
                      },
                    },
                    "Service entfernen",
                  )
                : null,
            ),
          );
        }),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              services.push({
                uuid: "0000ffe0-0000-1000-8000-00805f9b34fb",
                label: "Custom Service",
                characteristics: [
                  {
                    uuid: "0000ffe1-0000-1000-8000-00805f9b34fb",
                    label: "Wert",
                    properties: ["read", "write", "notify"],
                    data_format: "utf8",
                  },
                ],
              });
              repaint();
            },
          },
          "+ GATT-Service hinzufügen",
        ),
      );
    };
    repaint();
  }

  // --- Popup 1: BLE-Gerät hinzufügen (Browser Web Bluetooth GATT + Host-Adapter) ---
  function openAddBlePopup() {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    let tab = "scan";
    let foundList = [];
    let selectedAdv = null;
    let probeResult = null;
    let scanMsg = "";
    let customUuidVal = "";
    let contextNotice = null;

    const body = h("div", { style: "display:grid;gap:14px" });
    const errEl = h("p", { class: "err", role: "alert" });

    async function selectAndProbe(item) {
      errEl.textContent = "";
      selectedAdv = item;
      const probed = await api("/api/ble/probe", "POST", {
        address: item.address,
        name: item.name,
        plugin_id: item.plugin === "generic_gatt" ? undefined : item.plugin,
        service_uuids: item.service_uuids || item.services?.map((s) => s.uuid) || [],
      });
      probeResult = {
        ...probed,
        services: item.services && item.services.length ? item.services : probed.services,
      };
      renderPopup();
    }

    async function renderPopup() {
      const defaultGid = groups.find((g) => g.id !== UNASSIGNED_ID)?.id ?? UNASSIGNED_ID;

      const tabBar = h(
        "div",
        { class: "tabs", role: "tablist" },
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(tab === "scan"),
            onclick: () => {
              tab = "scan";
              renderPopup();
            },
          },
          "BLE-Scan & Koppeln",
        ),
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(tab === "manual"),
            onclick: () => {
              tab = "manual";
              renderPopup();
            },
          },
          "Manuell hinzufügen",
        ),
      );

      if (tab === "scan") {
        const customUuidIn = h("input", {
          class: "mono",
          value: customUuidVal,
          placeholder: "Optional (nur Browser-Scan): Service-UUID z. B. 0000ffe0-...",
          oninput: (e) => {
            customUuidVal = e.target.value;
          },
        });

        const listBox = h("div", { class: "scan-list" });
        if (foundList.length) {
          setChildren(
            listBox,
            foundList.map((item) =>
              h(
                "div",
                { class: "scan-item" + (selectedAdv?.address === item.address ? " selected" : "") },
                h(
                  "div",
                  {},
                  h("strong", {}, item.name || item.address),
                  h(
                    "div",
                    { class: "mono small muted" },
                    `${item.address} · ${item.rssi ?? -60} dBm · ${item.services?.length ? `${item.services.length} GATT-Dienste · ` : ""}${item.plugin_label}`,
                  ),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary sm",
                    onclick: act(() => selectAndProbe(item)),
                  },
                  selectedAdv?.address === item.address ? "Ausgewählt" : "Verbinden & Prüfen",
                ),
              ),
            ),
          );
        }

        let configForm = null;
        if (selectedAdv && probeResult) {
          const nameIn = h("input", { value: selectedAdv.name || selectedAdv.address, maxlength: 60, required: true });
          const pluginSel = sel(
            profiles.ble_plugins.map((p) => [p.id, p.label]),
            probeResult.plugin_id,
            (pid) => {
              const p = profiles.ble_plugins.find((x) => x.id === pid);
              if (p) {
                probeResult.plugin_id = p.id;
                if (!selectedAdv.services?.length) {
                  probeResult.services = JSON.parse(JSON.stringify(p.default_services));
                }
                probeResult.device_type = p.device_type;
                probeResult.manufacturer = p.manufacturer;
                renderPopup();
              }
            },
          );
          const grpSel = sel(groupOptions(false), defaultGid, () => {});
          const secSel = sel(groupOptions(true), "", () => {});
          const fmtSel = sel(
            profiles.ble_data_formats.map((f) => [f, f]),
            probeResult.services?.[0]?.characteristics?.[0]?.data_format || "hex",
            () => {},
          );
          const notifyChk = h("input", { type: "checkbox", checked: true });
          const services = JSON.parse(JSON.stringify(probeResult.services || []));
          const gattBox = h("div", { style: "display:grid;gap:8px" });
          renderGattEditor(services, gattBox);

          configForm = h(
            "form",
            {
              class: "cfg-section",
              onsubmit: async (e) => {
                e.preventDefault();
                errEl.textContent = "";
                try {
                  const res = await api("/api/devices/ble", "POST", {
                    name: nameIn.value.trim(),
                    address: selectedAdv.address,
                    plugin_id: probeResult.plugin_id,
                    device_type: probeResult.device_type,
                    manufacturer: probeResult.manufacturer,
                    group_id: +grpSel.value,
                    secondary_group_id: secSel.value ? +secSel.value : null,
                    data_format: fmtSel.value,
                    notifications_enabled: notifyChk.checked,
                    browser_connected: Boolean(selectedAdv.browser_connected),
                    services,
                  });
                  if (selectedAdv.session && res.device?.id) {
                    bindWebBleSessionToDevice(res.device.id, selectedAdv.address, selectedAdv.session);
                  }
                  dlg.close();
                  toast(`BLE-Gerät „${nameIn.value.trim()}“ hinzugefügt.`);
                  await refreshDevices();
                } catch (err) {
                  errEl.textContent = err.message;
                }
              },
            },
            h("h3", {}, `Konfiguration: ${selectedAdv.address}`),
            h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("BLE-Profil / Plugin", pluginSel)),
            h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
            h("div", { class: "cfg-grid" }, field("Datenformat", fmtSel), h("label", { class: "check" }, notifyChk, "Notifications / Indications aktiv")),
            h("strong", { class: "small" }, "Erkannte GATT-Services & Characteristics"),
            gattBox,
            h("div", { class: "btns", style: "justify-content:flex-end" }, h("button", { type: "submit", class: "primary" }, "Speichern & Hinzufügen")),
          );
        }

        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "BLE-Gerät hinzufügen"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          h(
            "div",
            { class: "notice-box" },
            "Der Server-BLE-Scan sucht direkt über den Bluetooth-Adapter des SmartHome-Servers (läuft unabhängig vom Browser weiter).",
          ),
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: act(async () => {
                  errEl.textContent = "";
                  contextNotice = null;
                  scanMsg = "Server sucht ca. 4 Sekunden nach BLE-Geräten in Reichweite…";
                  renderPopup();
                  const r = await api("/api/ble/scan", "POST", {});
                  foundList = r.discovered || [];
                  scanMsg = r.message || "";
                  renderPopup();
                }),
              },
              svgIcon("bluetooth", 16),
              "BLE-Geräte über Server scannen",
            ),
            h(
              "button",
              {
                type: "button",
                onclick: async () => {
                  errEl.textContent = "";
                  contextNotice = null;
                  if (!window.isSecureContext) {
                    contextNotice = buildSecureContextNotice("Web Bluetooth im Browser");
                    renderPopup();
                    return;
                  }
                  if (!navigator.bluetooth) {
                    errEl.textContent = "Web Bluetooth wird von diesem Browser nicht unterstützt (bitte Chrome oder Edge verwenden).";
                    return;
                  }
                  try {
                    scanMsg = "Warte auf Auswahl im Browser-Bluetooth-Dialog…";
                    renderPopup();
                    const btItem = await connectWebBluetoothDevice(customUuidVal);
                    foundList = [btItem, ...foundList.filter((x) => x.address !== btItem.address)];
                    scanMsg = `Verbunden über Browser Web Bluetooth: ${btItem.name} (${btItem.services.length} GATT-Dienste erkannt).`;
                    await selectAndProbe(btItem);
                  } catch (e) {
                    if (e?.name === "NotFoundError") {
                      errEl.textContent = "Bluetooth-Auswahl abgebrochen.";
                      return;
                    }
                    errEl.textContent = e.message || "Browser Web Bluetooth fehlgeschlagen.";
                  }
                },
              },
              svgIcon("refresh", 16),
              "Über Browser scannen (Web Bluetooth)",
            ),
          ),
          contextNotice,
          field("Optionale Service-UUID (für Browser Web Bluetooth)", customUuidIn),
          scanMsg ? h("div", { class: "notice-box" + (foundList.length ? "" : " warn") }, scanMsg) : null,
          listBox,
          configForm,
          errEl,
        );
      } else {
        const nameIn = h("input", { placeholder: "z. B. Wohnzimmer BLE Sensor", maxlength: 60, required: true });
        const addrIn = h("input", { class: "mono", placeholder: "AA:BB:CC:DD:EE:FF", required: true });
        const profileOpts = [
          ...profiles.ble_plugins.map((p) => [`plugin:${p.id}`, `${p.label} (${p.manufacturer})`]),
          ...Object.entries(profiles.gatt_profiles || {}).map(([k, v]) => [`gatt:${k}`, `Standard: ${v.label}`]),
        ];
        let activePluginId = "generic_gatt";
        let activeDeviceType = "ble_generic";
        let activeManufacturer = "Generisch (GATT)";
        let services = JSON.parse(JSON.stringify(profiles.ble_plugins.find((p) => p.id === "generic_gatt")?.default_services || []));
        const gattBox = h("div", { style: "display:grid;gap:8px" });
        renderGattEditor(services, gattBox);

        const profSel = sel(profileOpts, "plugin:generic_gatt", (val) => {
          if (val.startsWith("plugin:")) {
            const p = profiles.ble_plugins.find((x) => x.id === val.slice(7));
            if (p) {
              activePluginId = p.id;
              activeDeviceType = p.device_type;
              activeManufacturer = p.manufacturer;
              services = JSON.parse(JSON.stringify(p.default_services));
            }
          } else if (val.startsWith("gatt:")) {
            const g = profiles.gatt_profiles[val.slice(5)];
            if (g) {
              activePluginId = "generic_gatt";
              activeDeviceType = g.device_type;
              activeManufacturer = "Standard GATT";
              services = JSON.parse(JSON.stringify(g.services));
            }
          }
          renderGattEditor(services, gattBox);
        });
        const grpSel = sel(groupOptions(false), defaultGid, () => {});
        const secSel = sel(groupOptions(true), "", () => {});
        const fmtSel = sel(profiles.ble_data_formats.map((f) => [f, f]), "hex", () => {});
        const notifyChk = h("input", { type: "checkbox", checked: true });

        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "BLE-Gerät manuell hinzufügen"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          h(
            "form",
            {
              style: "display:grid;gap:12px",
              onsubmit: async (e) => {
                e.preventDefault();
                errEl.textContent = "";
                try {
                  await api("/api/devices/ble", "POST", {
                    name: nameIn.value.trim(),
                    address: addrIn.value.trim(),
                    plugin_id: activePluginId,
                    device_type: activeDeviceType,
                    manufacturer: activeManufacturer,
                    group_id: +grpSel.value,
                    secondary_group_id: secSel.value ? +secSel.value : null,
                    data_format: fmtSel.value,
                    notifications_enabled: notifyChk.checked,
                    services,
                  });
                  dlg.close();
                  toast(`BLE-Gerät „${nameIn.value.trim()}“ angelegt.`);
                  await refreshDevices();
                } catch (err) {
                  errEl.textContent = err.message;
                }
              },
            },
            h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("BLE-MAC / Geräte-ID", addrIn)),
            h("div", { class: "cfg-grid" }, field("BLE-Profil / GATT-Vorlage", profSel), field("Datenformat", fmtSel)),
            h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
            h("label", { class: "check" }, notifyChk, "Notifications / Indications aktiv"),
            h("strong", { class: "small" }, "GATT-Services & Characteristics"),
            gattBox,
            errEl,
            h(
              "div",
              { class: "btns", style: "justify-content:flex-end" },
              h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
              h("button", { type: "submit", class: "primary" }, "Speichern"),
            ),
          ),
        );
      }
    }

    setChildren(dlg, body);
    renderPopup();
    dlg.showModal();
  }

  // --- Helfer: USB-Firmware-Flashen & Provisioning Dialog ---
  async function openMcuFlashModal(dev, preselectedSessionId = null) {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    const errEl = h("p", { class: "err", role: "alert" });
    const [wifiCfg, binsRes] = await Promise.all([
      api("/api/admin/settings/wifi").catch(() => ({ ssid: "" })),
      api("/api/admin/firmware/bins").catch(() => ({ bins: [] })),
    ]);

    let fwBundle = await api(`/api/admin/devices/${dev.id}/firmware`, "POST", {
      issue_token: false,
      save_wifi: false,
    });

    const ssidIn = h("input", { value: wifiCfg?.ssid || "", placeholder: "MeinWLAN" });
    const passIn = h("input", { type: "password", placeholder: "WLAN-Passwort" });
    const serverBins = binsRes.bins || [];
    const binSel = sel(
      serverBins.length
        ? serverBins.map((b) => [b.name, `${b.name} (${b.chip}, ${Math.round(b.size / 1024)} KB)`])
        : [["", "Kein Server-.bin hinterlegt – eigene .bin-Datei wählen"]],
      serverBins[0]?.name || "",
      () => {},
    );
    const fileIn = h("input", { type: "file", accept: ".bin" });
    const offsetIn = h("input", { class: "mono", value: "0x0", title: "Flash-Offset (z. B. 0x0 für Merged-Bin oder 0x10000 für App-Bin)" });
    const progEl = h("progress", { max: "100", value: "0", hidden: true });
    const logEl = h("pre", { class: "fw-log" }, `Bereit für ${dev.name} (${dev.chip || dev.board_id}).\nWebSocket-Endpunkt: ${fwBundle.ws_url}`);
    const appendLog = (line) => {
      logEl.textContent += (logEl.textContent ? "\n" : "") + line;
      logEl.scrollTop = logEl.scrollHeight;
    };

    const refreshFirmwareDraft = async () => {
      fwBundle = await api(`/api/admin/devices/${dev.id}/firmware`, "POST", {
        wifi_ssid: ssidIn.value.trim(),
        wifi_pass: passIn.value,
        issue_token: true,
        save_wifi: true,
      });
      return fwBundle;
    };

    const flashContextHost = h("div");
    const showUsbSecureNotice = () => {
      const notice = buildSecureContextNotice("USB-Flash & serielle Konfiguration (Web Serial)");
      setChildren(flashContextHost, notice);
    };

    setChildren(
      dlg,
      h(
        "div",
        { style: "display:grid;gap:14px" },
        h(
          "div",
          { class: "dlg-head" },
          h("h2", {}, `Firmware & USB-Flash: ${dev.name}`),
          h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18)),
        ),
        h(
          "div",
          { class: "notice-box" },
          "Erkennt den direkt an deinem Computer angeschlossenen Mikrocontroller per USB (Web Serial) und flasht passende ESP-Firmware (.bin) oder überträgt die SmartHome-Konfiguration sowie den generierten .ino-Sketch.",
        ),
        flashContextHost,
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "1. WLAN- & Server-Konfiguration"),
          h("div", { class: "cfg-grid" }, field("WLAN-SSID", ssidIn), field("WLAN-Passwort", passIn)),
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  const bundle = await refreshFirmwareDraft();
                  const blob = new Blob([bundle.code], { type: "text/x-c++src" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = bundle.filename;
                  a.click();
                  URL.revokeObjectURL(url);
                  appendLog(`Sketch „${bundle.filename}“ mit Token & WLAN-Daten heruntergeladen.`);
                  toast("Firmware-Sketch (.ino) heruntergeladen.");
                }),
              },
              "Vorkonfigurierten .ino Sketch herunterladen",
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  errEl.textContent = "";
                  if (!window.isSecureContext) {
                    showUsbSecureNotice();
                    return;
                  }
                  if (!window.SHWebSerial?.isSupported()) {
                    throw new Error("Web Serial wird in diesem Browser nicht unterstützt (bitte Chrome oder Edge nutzen).");
                  }
                  const bundle = await refreshFirmwareDraft();
                  const session = preselectedSessionId || null;
                  const res = await window.SHWebSerial.provisionSerialConfig(session, bundle.serial_provisioning, appendLog);
                  await api(`/api/admin/devices/${dev.id}/usb-sync`, "POST", {
                    online: true,
                    chip: dev.chip,
                    fw_version: "1.2.0",
                  });
                  toast(res.acknowledged ? "Konfiguration vom Mikrocontroller bestätigt." : "Konfiguration per USB gesendet.");
                  await refreshDevices();
                }),
              },
              "WLAN & Token per USB senden",
            ),
          ),
        ),
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "2. Passende Firmware (.bin) direkt über USB flashen (Web Serial)"),
          h("div", { class: "cfg-grid" }, field("Server-Firmware-Image", binSel), field("Eigene .bin-Datei (Arduino/PlatformIO Export)", fileIn), field("Flash-Offset", offsetIn)),
          progEl,
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: act(async () => {
                  errEl.textContent = "";
                  if (!window.isSecureContext) {
                    showUsbSecureNotice();
                    return;
                  }
                  if (!window.SHWebSerial?.isSupported()) {
                    throw new Error("Web Serial wird von diesem Browser nicht unterstützt (bitte Chrome oder Edge verwenden).");
                  }
                  let buf = null;
                  if (fileIn.files?.[0]) {
                    buf = await fileIn.files[0].arrayBuffer();
                  } else if (binSel.value) {
                    const tok = getTok();
                    const r = await fetch(`/api/admin/firmware/bins/${encodeURIComponent(binSel.value)}`, {
                      headers: tok ? { Authorization: `Bearer ${tok}` } : {},
                    });
                    if (!r.ok) throw new Error("Firmware-Image konnte nicht geladen werden.");
                    buf = await r.arrayBuffer();
                  } else {
                    throw new Error("Bitte zuerst eine kompilierte .bin-Firmware-Datei auswählen (z. B. aus Arduino IDE / PlatformIO Build) oder oben den vorkonfigurierten .ino Sketch herunterladen.");
                  }

                  progEl.hidden = false;
                  progEl.value = 0;
                  const parsedOffset = parseInt(offsetIn.value.trim(), 16) || 0;
                  const session = preselectedSessionId || null;
                  const flashRes = await window.SHWebSerial.flashFirmwareBin(session, buf, {
                    offset: parsedOffset,
                    onProgress: (pct) => {
                      progEl.value = pct;
                    },
                    onLog: appendLog,
                  });

                  const bundle = await refreshFirmwareDraft();
                  if (ssidIn.value.trim()) {
                    try {
                      await new Promise((r) => setTimeout(r, 900));
                      await window.SHWebSerial.provisionSerialConfig(session, bundle.serial_provisioning, appendLog);
                    } catch {
                      appendLog("Hinweis: Falls Board noch startet, Konfiguration danach kurz per „WLAN & Token per USB senden“ übertragen.");
                    }
                  }

                  await api(`/api/admin/devices/${dev.id}/usb-sync`, "POST", {
                    online: true,
                    chip: flashRes.chip,
                    mac: flashRes.mac,
                    fw_version: "1.2.0",
                  });
                  toast(`Firmware erfolgreich auf ${dev.name} geflasht.`);
                  await refreshDevices();
                }),
              },
              svgIcon("cpu", 16),
              "Firmware per USB flashen",
            ),
            h(
              "button",
              {
                type: "button",
                onclick: () => {
                  dlg.close();
                  go({ type: "boards", deviceId: dev.id });
                },
              },
              "Zum Platinen-Editor",
            ),
          ),
        ),
        logEl,
        errEl,
      ),
    );
    dlg.showModal();
  }

  // --- Popup 2: Angeschlossenen Microcontroller hinzufügen ---
  function openAddMcuPopup() {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    let tab = "search";
    let foundMcus = [];
    let searchMsg = "";
    let selectedMcu = null;
    let mcuContextNotice = null;

    const body = h("div", { style: "display:grid;gap:14px" });
    const errEl = h("p", { class: "err", role: "alert" });
    const defaultGid = groups.find((g) => g.id !== UNASSIGNED_ID)?.id ?? UNASSIGNED_ID;

    function buildMcuForm(preset) {
      const initialBoardId = preset?.board_id && profiles.boards.some((b) => b.id === preset.board_id)
        ? preset.board_id
        : profiles.boards[0]?.id || "esp32-devkit-30";
      const nameIn = h("input", { value: preset?.name || "", placeholder: "z. B. Flur ESP32", maxlength: 60, required: true });
      const boardSel = h(
        "select",
        {},
        profiles.boards.map((b) => h("option", { value: b.id, selected: b.id === initialBoardId }, `${b.name} (${b.manufacturer})`)),
      );
      const varSel = h("select", {});
      const connSel = h("select", {});
      const protoInfo = h("div", { class: "notice-box" });
      const addrIn = h("input", { class: "mono", value: preset?.address || "USB-WebSerial", required: true });
      const hostIn = h("input", { class: "mono", value: preset?.address && !preset.address.startsWith("/dev") && !preset.address.startsWith("USB") ? preset.address : "", placeholder: "192.168.1.50" });
      const portIn = h("input", { type: "number", value: "81", placeholder: "81 / 1883" });
      const baudIn = h("input", { type: "number", value: "115200" });
      const mqttTopicIn = h("input", { class: "mono", placeholder: "smarthome/mcu1" });
      const grpSel = sel(groupOptions(false), defaultGid, () => {});
      const secSel = sel(groupOptions(true), "", () => {});
      const nextStepSel = sel(
        [
          ["flash", "Nach dem Speichern Firmware flashen & WLAN einrichten"],
          ["boards", "Nach dem Speichern Platinen-Editor öffnen (Pins festlegen)"],
          ["stay", "Nur speichern"],
        ],
        preset?.sessionId ? "flash" : "boards",
        () => {},
      );
      const probeBtn = h("button", { type: "button", class: "sm" }, "Verbindung prüfen");
      const probeStatus = h("span", { class: "small muted" });

      const syncBoardMeta = () => {
        const b = profiles.boards.find((x) => x.id === boardSel.value);
        if (!b) return;
        setChildren(varSel, b.variants.map((v) => h("option", { value: v.id }, `${v.id}: ${v.name}`)));
        const connTypes = b.connection_types || ["usb", "serial"];
        const curConn = preset?.connection_type && connTypes.includes(preset.connection_type)
          ? preset.connection_type
          : connTypes.includes("websocket") && preset?.sessionId
            ? "websocket"
            : connTypes[0];
        setChildren(connSel, connTypes.map((c) => h("option", { value: c, selected: c === curConn }, c.toUpperCase())));
        const missingNote =
          !b.supported_protocols.includes("wifi") && !b.supported_protocols.includes("ble")
            ? " Hinweis: Diese Hardware hat nativ kein WLAN und kein BLE – nur USB/Seriell verfügbar."
            : !b.supported_protocols.includes("ble")
              ? " Hinweis: Diese Hardware unterstützt kein BLE."
              : "";
        protoInfo.textContent = `Architektur: ${b.architecture} · Unterstützte Protokolle: ${b.supported_protocols.join(", ").toUpperCase()}.${missingNote}`;
      };
      boardSel.onchange = syncBoardMeta;
      syncBoardMeta();

      probeBtn.onclick = async () => {
        probeStatus.textContent = "Prüfe…";
        try {
          const r = await api("/api/discovery/microcontrollers/probe", "POST", {
            connection_type: connSel.value,
            host: hostIn.value || addrIn.value,
            port: +portIn.value || undefined,
            serial_port: addrIn.value,
          });
          probeStatus.textContent = r.reachable ? "Erreichbar" : r.error || "Nicht erreichbar";
          probeStatus.className = r.reachable ? "small meta-ok" : "small meta-warn";
        } catch (e) {
          probeStatus.textContent = e.message;
          probeStatus.className = "small meta-warn";
        }
      };

      return h(
        "form",
        {
          class: "cfg-section",
          onsubmit: async (e) => {
            e.preventDefault();
            errEl.textContent = "";
            try {
              const res = await api("/api/devices/microcontroller", "POST", {
                name: nameIn.value.trim(),
                board_id: boardSel.value,
                variant: varSel.value,
                group_id: +grpSel.value,
                secondary_group_id: secSel.value ? +secSel.value : null,
                connection_type: connSel.value,
                address: addrIn.value.trim(),
                mac: preset?.mac,
                usb_verified: Boolean(preset?.sessionId),
                connection: {
                  host: hostIn.value.trim() || undefined,
                  port: portIn.value ? +portIn.value : undefined,
                  serial_port: addrIn.value.trim(),
                  baud_rate: +baudIn.value || 115200,
                  mqtt_topic: mqttTopicIn.value.trim() || undefined,
                },
              });
              dlg.close();
              toast(`Mikrocontroller „${res.device.name}“ gespeichert.`);
              await refreshDevices();
              if (nextStepSel.value === "flash") {
                openMcuFlashModal(res.device, preset?.sessionId || null);
              } else if (nextStepSel.value === "boards") {
                go({ type: "boards", deviceId: res.device.id });
              }
            } catch (err) {
              errEl.textContent = err.message;
            }
          },
        },
        h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Platine / Modell", boardSel), field("Variante", varSel)),
        protoInfo,
        h("div", { class: "cfg-grid" }, field("Verbindungsart", connSel), field("Adresse (USB / Host / ID)", addrIn)),
        h("div", { class: "cfg-grid" }, field("Host / IP (optional)", hostIn), field("Port", portIn), field("Baudrate", baudIn), field("MQTT-Topic (optional)", mqttTopicIn)),
        h("div", { class: "btns" }, probeBtn, probeStatus),
        h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
        field("Nächster Schritt", nextStepSel),
        h("div", { class: "btns", style: "justify-content:flex-end" }, h("button", { type: "submit", class: "primary" }, "Speichern")),
      );
    }

    function renderMcuPopup() {
      const tabBar = h(
        "div",
        { class: "tabs", role: "tablist" },
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(tab === "search"),
            onclick: () => {
              tab = "search";
              renderMcuPopup();
            },
          },
          "WLAN & USB suchen",
        ),
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(tab === "manual"),
            onclick: () => {
              tab = "manual";
              renderMcuPopup();
            },
          },
          "Manuell konfigurieren",
        ),
      );

      if (tab === "search") {
        const listBox = h("div", { class: "scan-list" });
        setChildren(
          listBox,
          foundMcus.map((m) =>
            h(
              "div",
              { class: "scan-item" + (selectedMcu?.id === m.id ? " selected" : "") },
              h(
                "div",
                {},
                h("strong", {}, m.name),
                h(
                  "div",
                  { class: "mono small muted" },
                  `${m.chip} · ${m.mac ? `MAC ${m.mac} · ` : ""}${m.vid ? `${m.vid}:${m.pid} · ` : ""}${m.address}`,
                ),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "primary sm",
                  onclick: () => {
                    selectedMcu = m;
                    renderMcuPopup();
                  },
                },
                selectedMcu?.id === m.id ? "Ausgewählt" : "Auswählen",
              ),
            ),
          ),
        );

        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "Microcontroller hinzufügen (WLAN & USB)"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          h(
            "div",
            { class: "notice-box" },
            "Mikrocontroller im selben WLAN (mDNS/IP) sowie am Server-USB lassen sich direkt suchen. Für direkt am Browser-PC eingestecktes USB kannst du Web Serial starten.",
          ),
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: act(async () => {
                  errEl.textContent = "";
                  mcuContextNotice = null;
                  searchMsg = "Suche Mikrocontroller im WLAN & an Server-USB-Ports…";
                  renderMcuPopup();
                  const r = await api("/api/discovery/microcontrollers");
                  foundMcus = r.items || [];
                  searchMsg =
                    r.reason ||
                    (foundMcus.length
                      ? `${foundMcus.length} Mikrocontroller im WLAN/am Server gefunden.`
                      : "Keine Mikrocontroller gefunden.");
                  if (foundMcus.length === 1) selectedMcu = foundMcus[0];
                  renderMcuPopup();
                }),
              },
              svgIcon("refresh", 16),
              "Im WLAN & am Server suchen",
            ),
            h(
              "button",
              {
                type: "button",
                onclick: async () => {
                  errEl.textContent = "";
                  mcuContextNotice = null;
                  if (window.SHWebSerial?.isSupported()) {
                    try {
                      searchMsg = "Erkenne USB-Mikrocontroller & Chip-Typ an diesem Computer…";
                      renderMcuPopup();
                      const detected = await window.SHWebSerial.detectUsbMcu({
                        probeEspBootloader: true,
                        onLog: (line) => {
                          searchMsg = line;
                          const box = body.querySelectorAll(".notice-box")[1];
                          if (box) box.textContent = line;
                        },
                      });
                      foundMcus = [detected, ...foundMcus.filter((x) => x.id !== detected.id)];
                      selectedMcu = detected;
                      searchMsg = `Erkannt am USB-Port: ${detected.chip}${detected.mac ? ` (MAC ${detected.mac})` : ""} → Passende Platine: ${detected.board_id}`;
                      renderMcuPopup();
                    } catch (e) {
                      if (e?.name === "NotFoundError") {
                        errEl.textContent = "USB-Auswahl abgebrochen.";
                        return;
                      }
                      errEl.textContent = e.message || "USB-Erkennung fehlgeschlagen.";
                    }
                    return;
                  }
                  if (!window.isSecureContext) {
                    mcuContextNotice = buildSecureContextNotice("USB-Erkennung am Browser-PC (Web Serial)");
                    renderMcuPopup();
                    return;
                  }
                  errEl.textContent = "Web Serial wird in diesem Browser nicht unterstützt (bitte Chrome oder Edge nutzen).";
                },
              },
              svgIcon("cpu", 16),
              "USB am PC erkennen (Web Serial)",
            ),
          ),
          mcuContextNotice,
          searchMsg ? h("div", { class: "notice-box" + (foundMcus.length ? "" : " warn") }, searchMsg) : null,
          listBox,
          selectedMcu ? buildMcuForm(selectedMcu) : null,
          errEl,
        );
      } else {
        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "Microcontroller manuell konfigurieren"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          buildMcuForm(null),
          errEl,
        );
      }
    }

    setChildren(dlg, body);
    renderMcuPopup();
    dlg.showModal();
  }

  // --- Einheitliche Geräte-Konfigurationsansicht (BLE & Microcontroller) ---
  async function openDeviceConfigModal(did) {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    const errEl = h("p", { class: "err", role: "alert" });
    const [detail, ovNow] = await Promise.all([api(`/api/admin/devices/${did}`), api("/api/admin/overview")]);
    groups = ovNow.groups || groups;
    const dev = detail.device;
    const devBundles = detail.bundles || [];

    const nameIn = h("input", { value: dev.name, maxlength: 60, required: true });
    const grpSel = sel(groupOptions(false), dev.group_id, () => {});
    const secSel = sel(groupOptions(true), dev.secondary_group_id || "", () => {});
    const allowedConns = dev.kind === "ble" ? ["ble"] : (dev.supported_protocols || ["usb", "serial"]).filter((p) => ["usb", "serial", "wifi", "websocket", "mqtt", "http", "ble"].includes(p));
    const connSel = sel(allowedConns.map((c) => [c, c.toUpperCase()]), dev.connection_type, () => {});
    const addrIn = h("input", { class: "mono", value: dev.address || "", required: true });
    const hostIn = h("input", { class: "mono", value: dev.connection?.host || "" });
    const portIn = h("input", { type: "number", value: dev.connection?.port ?? "" });
    const baudIn = h("input", { type: "number", value: dev.connection?.baud_rate ?? 115200 });
    const mqttTopicIn = h("input", { class: "mono", value: dev.connection?.mqtt_topic || "" });

    const bleFmtSel = sel(
      profiles.ble_data_formats.map((f) => [f, f]),
      dev.ble?.data_format || "hex",
      () => {},
    );
    const bleNotifyChk = h("input", { type: "checkbox", checked: dev.ble?.notifications_enabled !== false });
    const bleServices = JSON.parse(JSON.stringify(dev.ble?.services || []));
    const gattBox = h("div", { style: "display:grid;gap:8px" });
    if (dev.kind === "ble") renderGattEditor(bleServices, gattBox);

    const mcuSensors = JSON.parse(JSON.stringify(dev.mcu?.sensors || []));
    const mcuOutputs = JSON.parse(JSON.stringify(dev.mcu?.outputs || []));
    const mcuIoBox = h("div", { style: "display:grid;gap:8px" });
    if (dev.kind === "microcontroller") {
      setChildren(
        mcuIoBox,
        h("div", { class: "small muted" }, `Sensoren: ${mcuSensors.map((s) => `${s.name} (Pin ${s.pin})`).join(", ") || "keine"} · Ausgänge: ${mcuOutputs.map((o) => `${o.name} (Pin ${o.pin})`).join(", ") || "keine"}`),
      );
    }

    const statusBadge = h(
      "span",
      { class: `dt-status-pill ${dev.status === "error" ? "error" : dev.online ? "online" : "offline"}` },
      dev.status === "error" ? `Fehler: ${dev.error_message || "Unbekannt"}` : dev.online ? "Online" : "Offline",
    );

    const gattTestOut = h("p", { class: "mono small muted" });

    setChildren(
      dlg,
      h(
        "form",
        {
          style: "display:grid;gap:14px",
          onsubmit: async (e) => {
            e.preventDefault();
            errEl.textContent = "";
            try {
              const payload = {
                name: nameIn.value.trim(),
                group_id: +grpSel.value,
                secondary_group_id: secSel.value ? +secSel.value : null,
                connection_type: connSel.value,
                address: addrIn.value.trim(),
                connection: {
                  host: hostIn.value.trim() || undefined,
                  port: portIn.value ? +portIn.value : undefined,
                  baud_rate: baudIn.value ? +baudIn.value : 115200,
                  mqtt_topic: mqttTopicIn.value.trim() || undefined,
                },
              };
              if (dev.kind === "ble") {
                payload.ble = {
                  plugin_id: dev.ble?.plugin_id || "generic_gatt",
                  data_format: bleFmtSel.value,
                  notifications_enabled: bleNotifyChk.checked,
                  services: bleServices,
                };
              } else {
                payload.mcu = { sensors: mcuSensors, outputs: mcuOutputs };
              }
              await api(`/api/admin/devices/${did}`, "PATCH", payload);
              dlg.close();
              toast("Gerätekonfiguration gespeichert.");
              await refreshDevices();
            } catch (err) {
              errEl.textContent = err.message;
            }
          },
        },
        h(
          "div",
          { class: "dlg-head" },
          h("div", { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap" }, h("h2", {}, dev.name), statusBadge),
          h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 18)),
        ),
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Allgemein & Gruppen"),
          h("div", { class: "small muted" }, `${dev.manufacturer} · ${dev.model} · Typ: ${dev.device_type} · UID: ${dev.device_uid}`),
          h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
          h(
            "div",
            { class: "btns" },
            dev.kind === "ble" && navigator.bluetooth
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm primary",
                    onclick: act(async () => {
                      const customSvc = bleServices[0]?.uuid || "";
                      const btItem = await connectWebBluetoothDevice(customSvc);
                      bindWebBleSessionToDevice(dev.id, dev.address, btItem.session);
                      await api(`/api/admin/devices/${did}/ble/browser-sync`, "POST", {
                        online: true,
                        services: btItem.services.length ? btItem.services : bleServices,
                      });
                      toast("Über Browser Web Bluetooth verbunden.");
                      await refreshDevices();
                      openDeviceConfigModal(did);
                    }),
                  },
                  "Im Browser per Web Bluetooth verbinden",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  await api(`/api/admin/devices/${did}/connect`, "POST");
                  toast("Verbindung erfolgreich.");
                  await refreshDevices();
                  openDeviceConfigModal(did);
                }),
              },
              "Server-Verbindung prüfen",
            ),
            dev.online
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: act(async () => {
                      const sess = webBleSessions.get(`dev:${did}`);
                      if (sess?.server?.connected) sess.server.disconnect();
                      await api(`/api/admin/devices/${did}/disconnect`, "POST");
                      toast("Verbindung getrennt.");
                      await refreshDevices();
                      openDeviceConfigModal(did);
                    }),
                  },
                  "Trennen",
                )
              : null,
          ),
        ),
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Adresse & Verbindung"),
          h("div", { class: "cfg-grid" }, field("Verbindungsart", connSel), field("Adresse", addrIn), field("Host / IP", hostIn), field("Port", portIn), field("Baudrate", baudIn), field("MQTT-Topic", mqttTopicIn)),
          dev.kind === "microcontroller"
            ? h(
                "div",
                { class: "btns" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: act(async () => {
                      const r = await api(`/api/admin/devices/${did}/token`, "POST");
                      gattTestOut.textContent = `Neuer Geräte-Token (/ws/device): ${r.token}`;
                    }),
                  },
                  "Neuen Geräte-Token erzeugen",
                ),
                !dev.token_revoked && dev.has_token
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger",
                        onclick: act(async () => {
                          await api(`/api/admin/devices/${did}/revoke`, "POST");
                          toast("Geräte-Token widerrufen.");
                          await refreshDevices();
                          openDeviceConfigModal(did);
                        }),
                      },
                      "Token widerrufen",
                    )
                  : null,
              )
            : null,
        ),
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Verfügbare Funktionen & Protokolle"),
          h("div", { class: "tags" }, (dev.supported_protocols || []).map((p) => h("span", { class: "tag" }, p.toUpperCase())), (dev.capabilities || []).map((c) => h("span", { class: "tag" }, c))),
          h("div", { class: "small muted" }, `Verknüpfte Dashboard-Bündel: ${devBundles.map((b) => `${b.name} (${b.type})`).join(", ") || "keine"}`),
        ),
        dev.kind === "ble"
          ? h(
              "div",
              { class: "cfg-section" },
              h("h3", {}, "BLE GATT-Services, UUIDs & Datenformat"),
              h("div", { class: "cfg-grid" }, field("Standard-Datenformat", bleFmtSel), h("label", { class: "check" }, bleNotifyChk, "Notifications / Indications aktiv")),
              gattBox,
              bleServices[0]?.characteristics?.[0]
                ? h(
                    "div",
                    { class: "btns" },
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm",
                        onclick: act(async () => {
                          const svcUuid = bleServices[0].uuid;
                          const chUuid = bleServices[0].characteristics[0].uuid;
                          const sess = webBleSessions.get(`dev:${did}`) || webBleSessions.get((dev.address || "").toLowerCase());
                          const liveCh = sess?.charMap?.get(`${svcUuid.toLowerCase()}::${chUuid.toLowerCase()}`);
                          if (liveCh && liveCh.properties?.read) {
                            const val = await liveCh.readValue();
                            const hex = dataViewToHex(val);
                            await api(`/api/admin/devices/${did}/ble/browser-sync`, "POST", { online: true, last_hex: hex });
                            gattTestOut.textContent = `Web BLE Live Read: ${hex}`;
                            return;
                          }
                          const r = await api(`/api/admin/devices/${did}/ble/read`, "POST", {
                            service_uuid: svcUuid,
                            characteristic_uuid: chUuid,
                            data_format: bleFmtSel.value,
                          });
                          gattTestOut.textContent = `GATT Read: ${r.hex} (${r.decoded})`;
                        }),
                      },
                      "Characteristic lesen",
                    ),
                  )
                : null,
              gattTestOut,
            )
          : h(
              "div",
              { class: "cfg-section" },
              h("h3", {}, "Mikrocontroller, Firmware & Pin-Konfiguration"),
              h("div", { class: "small muted" }, `Architektur: ${dev.mcu?.architecture || dev.chip} · Belegte Pins: ${dev.pins?.length || 0}`),
              mcuIoBox,
              gattTestOut,
              h(
                "div",
                { class: "btns" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary",
                    onclick: () => {
                      dlg.close();
                      go({ type: "boards", deviceId: dev.id });
                    },
                  },
                  svgIcon("cpu", 16),
                  "Platinen-Editor öffnen",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    onclick: () => {
                      openMcuFlashModal(dev, null);
                    },
                  },
                  "Firmware flashen / USB einrichten",
                ),
              ),
            ),
        errEl,
        h(
          "div",
          { class: "btns", style: "justify-content:space-between" },
          h(
            "button",
            {
              type: "button",
              class: "danger",
              onclick: act(async () => {
                const ok = await confirmDialog(
                  `Gerät „${dev.name}“ löschen?`,
                  "Das Gerät und alle zugehörigen Bündel werden entfernt.",
                  "Löschen",
                  true,
                );
                if (!ok) return;
                await api(`/api/admin/devices/${did}`, "DELETE");
                toast("Gerät gelöscht.");
                await refreshDevices();
              }),
            },
            "Gerät löschen",
          ),
          h(
            "div",
            { class: "btns" },
            h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
            h("button", { type: "submit", class: "primary" }, "Speichern"),
          ),
        ),
      ),
    );
    dlg.showModal();
  }

  const closeAddMenu = (e) => {
    if (addMenuOpen && !addWrap.contains(e.target)) {
      addMenuOpen = false;
      renderAddCombo();
    }
  };
  document.addEventListener("click", closeAddMenu);

  renderAddCombo();
  renderDevicesBox();

  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, "Geräte"),
        h("span", { class: "bar-meta" }, "Klick auf ein Gerät öffnet die vollständige Konfiguration"),
      ),
      h("div", { class: "bar-actions" }, addWrap),
    ),
    outerBox,
  );

  sse?.close();
  const tok = getTok();
  sse = new EventSource(`/api/admin/stream${tok ? `?token=${encodeURIComponent(tok)}` : ""}`);
  sse.addEventListener("device.online", () => refreshDevices());
  sse.addEventListener("device.offline", () => refreshDevices());

  renderOptionsDock();
});

// --- Integrierter Platinen-Editor ---
const loadBoardEditorView = act(async () => {
  if (me.role !== "admin") {
    setChildren($("#view"), h("p", { class: "empty" }, "Der Platinen-Editor ist nur für Administratoren verfügbar."));
    return;
  }
  const host = h("div");
  setChildren($("#view"), host);
  boardApi = await window.mountBoardEditor(host, {
    api,
    toast,
    announce,
    confirmDialog,
    svgIcon,
    initialDeviceId: view.deviceId ?? null,
    onBackToDevices: () => go({ type: "devices" }),
    onStateChange: (d) => {
      if (d?.id) {
        view.deviceId = d.id;
        syncLocationHash(view);
      }
      renderOptionsDock();
    },
  });
  renderOptionsDock();
});

initStaticBrandAndTheme();
loadAuthConfig();
boot();
