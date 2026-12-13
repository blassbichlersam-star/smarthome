const $ = (s, el = document) => el.querySelector(s);
const { logoSvg, svgIcon } = window.SHIcons;
const t = (k) => (window.SHI18n ? window.SHI18n.t(k) : k);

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
  const tEl = $("#toast");
  tEl.textContent = msg;
  tEl.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => tEl.classList.remove("show"), 3200);
}

let csrfToken = "";

function formatUiError(rawMsg, status = 0, fallback = "") {
  const msg = String(rawMsg || "").trim();
  if (msg && !/^Fehler\s+\d+$/i.test(msg) && msg !== "Unbekannter Fehler" && msg !== "Failed to fetch") {
    return msg;
  }
  if (msg === "Failed to fetch") {
    return "Der Server ist momentan nicht erreichbar. Prüfe die Netzwerkverbindung und versuche es erneut.";
  }
  if (status === 401) return "Sitzung abgelaufen. Bitte melde dich erneut an.";
  if (status === 403) return "Für diese Aktion fehlen Administratorrechte. Melde dich mit einem Admin-Konto an.";
  if (status === 404) return "Das ausgewählte Element wurde nicht gefunden. Aktualisiere die Ansicht.";
  if (status === 409) return "Dieser Name oder diese Adresse wird bereits verwendet. Bitte wähle einen anderen Wert.";
  if (status === 429) return "Zu viele Anfragen in kurzer Zeit. Warte einen Moment und versuche es erneut.";
  if (status >= 500) return "Auf dem Server ist ein Fehler aufgetreten. Prüfe die Eingaben und versuche es erneut.";
  return fallback || "Aktion konnte nicht ausgeführt werden. Prüfe Eingaben und Gerätestatus und versuche es erneut.";
}

async function api(path, method = "GET", body) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const upperMethod = String(method || "GET").toUpperCase();
  if (csrfToken && upperMethod !== "GET" && upperMethod !== "HEAD") {
    headers["X-CSRF-Token"] = csrfToken;
  }
  let r;
  try {
    r = await fetch(path, {
      method: upperMethod,
      headers,
      credentials: "same-origin",
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (netErr) {
    throw new Error(formatUiError(netErr?.message || "Failed to fetch", 0));
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login") {
    csrfToken = "";
    showLogin();
    throw new Error("Sitzung abgelaufen. Bitte erneut anmelden.");
  }
  if (!r.ok) {
    const raw = typeof d.detail === "string" ? d.detail : d.detail?.message || "";
    const err = new Error(formatUiError(raw, r.status));
    err.status = r.status;
    err.detail = d.detail;
    err.code = d.code || d.error_details?.code || null;
    err.error_details = d.error_details || d.detail?.error_details || (typeof d.detail === "object" && d.detail ? d.detail : null);
    err.existing_device = d.existing_device || null;
    throw err;
  }
  return d;
}

let activeModalErrorSink = null;

function routeErrorToActiveSurface(err) {
  const dlg = $("#dlg");
  if (dlg && dlg.open) {
    if (typeof activeModalErrorSink === "function") {
      activeModalErrorSink(err);
      return;
    }
    const inlineErr = dlg.querySelector(".err");
    if (inlineErr) {
      inlineErr.textContent = err.message;
      inlineErr.scrollIntoView?.({ block: "nearest" });
      return;
    }
  }
  toast(err.message);
}

const act =
  (fn) =>
  async (...a) => {
    try {
      await fn(...a);
    } catch (e) {
      routeErrorToActiveSurface(e);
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

// --- Modal-Helfer & Modal-Meldungszentrum ---
function createModalMessageCenter() {
  const listEl = h("div", { class: "modal-msg-center", role: "region", "aria-live": "polite", "aria-label": "Meldungen" });
  const entries = [];

  function formatTechDetails(details) {
    if (!details || typeof details !== "object") return "";
    const lines = [];
    if (details.cause) lines.push(`Ursache: ${details.cause}`);
    if (details.code) lines.push(`Fehlercode: ${details.code}`);
    if (details.protocol) lines.push(`Protokoll: ${String(details.protocol).toUpperCase()}`);
    if (details.address) lines.push(`Ziel/Adresse: ${details.address}`);
    if (details.device_id != null) lines.push(`Geräte-ID: #${details.device_id}`);
    if (details.timeout_ms != null) lines.push(`Timeout: ${details.timeout_ms} ms`);
    if (details.attempts != null) lines.push(`Versuche: ${details.attempts}`);
    if (details.timestamp) lines.push(`Zeitpunkt: ${details.timestamp}`);
    if (!lines.length) {
      try {
        return JSON.stringify(details, null, 2);
      } catch {
        return String(details);
      }
    }
    return lines.join("\n");
  }

  function render() {
    setChildren(
      listEl,
      entries.map((entry, idx) => {
        const titleMap = {
          error: "Fehler",
          warning: "Warnung",
          info: "Hinweis",
          success: "Erfolg",
        };
        const techText = formatTechDetails(entry.details);
        return h(
          "div",
          { class: `modal-msg-item ${entry.kind}`, role: entry.kind === "error" ? "alert" : "status" },
          h(
            "div",
            { class: "modal-msg-head" },
            h("span", {}, titleMap[entry.kind] || "Meldung"),
              h(
                "button",
                {
                  type: "button",
                  class: "ghost sm modal-msg-close",
                  "aria-label": "Meldung schließen",
                  onclick: () => {
                    entries.splice(idx, 1);
                    render();
                  },
                },
                svgIcon("close", 14),
              ),
          ),
          h("div", { class: "modal-msg-text" }, entry.message),
          techText
            ? h(
                "details",
                { class: "modal-tech-details" },
                h("summary", {}, "Technische Details"),
                h("pre", { class: "modal-tech-pre" }, techText),
              )
            : null,
        );
      }),
    );
    if (entries.length) listEl.scrollTop = 0;
  }

  return {
    el: listEl,
    clear() {
      entries.length = 0;
      render();
    },
    add(kind, message, details = null) {
      entries.unshift({
        kind,
        message: formatUiError(message, 0, "Vorgang fehlgeschlagen. Bitte Eingaben und Gerät prüfen."),
        details,
      });
      if (entries.length > 15) entries.pop();
      render();
      listEl.scrollIntoView?.({ block: "nearest" });
    },
    bindAsActiveSink() {
      activeModalErrorSink = (err) => {
        this.add("error", err?.message, err?.error_details || null);
      };
    },
  };
}

function openDialog(title, fields, submitLabel, onSubmit) {
  const dlg = $("#dlg");
  dlg.className = "";
  activeModalErrorSink = null;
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
  retry = 1000,
  deferredInstallPrompt = null;
let adminTab = "users";
let addDeviceMode = "usb";
const store = new Map();
const favoriteKeys = new Set();
const view = { type: "group", gid: null, deviceId: null, layout: [], items: [], editing: false };
const ctlState = new Map(); // bundle_id -> { status: '', timer: 0, timeout: 0, mode: '' }

async function refreshFavorites() {
  try {
    const r = await api("/api/favorites");
    favoriteKeys.clear();
    for (const f of r.favorites || []) {
      favoriteKeys.add(`${f.item_type}:${f.item_id}`);
    }
  } catch {
    // ignore
  }
}
function isFavorite(itemType, itemId) {
  return favoriteKeys.has(`${itemType}:${itemId}`);
}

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

function bindPasswordToggle(input, btn) {
  if (!input || !btn || btn.dataset.pwBound) return;
  btn.dataset.pwBound = "1";
  const sync = () => {
    const shown = input.type === "text";
    btn.setAttribute("aria-pressed", String(shown));
    btn.setAttribute("aria-label", shown ? "Passwort verbergen" : "Passwort anzeigen");
    btn.title = shown ? "Passwort verbergen" : "Passwort anzeigen";
    setChildren(btn, svgIcon(shown ? "eyeOff" : "eye", 16));
  };
  btn.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    sync();
    input.focus();
  });
  sync();
}

function createPasswordInput(attrs = {}) {
  const input = h("input", { type: "password", ...attrs });
  const btn = h("button", { type: "button", class: "ghost pw-toggle", "aria-pressed": "false", "aria-label": "Passwort anzeigen" });
  bindPasswordToggle(input, btn);
  return { input, wrap: h("div", { class: "pw-wrap" }, input, btn) };
}

function syncOfflineBanner() {
  const bar = $("#offlineBanner");
  if (!bar) return;
  if (navigator.onLine) {
    bar.hidden = true;
    bar.textContent = "";
  } else {
    bar.textContent = t("offline_banner");
    bar.hidden = false;
  }
}

function syncLangButton() {
  const btn = $("#langToggle");
  if (!btn || !window.SHI18n) return;
  const lang = window.SHI18n.getLang();
  btn.textContent = lang.toUpperCase();
  btn.setAttribute("aria-label", `${t("lang_label")}: ${lang.toUpperCase()}`);
}

function initStaticBrandAndTheme() {
  setChildren($("#setupBrand"), logoSvg(24), h("span", {}, "Smarthome"));
  setChildren($("#loginBrand"), logoSvg(24), h("span", {}, "Smarthome"));
  setChildren($("#logoHome"), logoSvg(24), h("span", {}, "Smarthome"));
  $("#logoHome").addEventListener("click", goHomeDashboard);
  $("#setupTheme").addEventListener("click", toggleTheme);
  $("#loginTheme").addEventListener("click", toggleTheme);
  $("#themeToggle").addEventListener("click", toggleTheme);
  $("#langToggle")?.addEventListener("click", () => {
    if (!window.SHI18n) return;
    window.SHI18n.setLang(window.SHI18n.getLang() === "de" ? "en" : "de");
    syncLangButton();
    renderNav();
    renderTopbarContext();
    if (view.type === "favorites") extra?.loadFavoritesView();
    else if (view.type === "scenes") extra?.loadScenesView();
    else if (view.type === "automations") extra?.loadAutomationsView();
    else if (view.type === "energy") extra?.loadEnergyView();
    else if (view.type === "admin") loadAdmin();
    else if (view.type === "devices") loadDevices();
    else if (view.type === "group") draw();
  });

  // PWA Service Worker & Install Prompt
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  const installBtn = $("#pwaInstallBtn");
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (installBtn && !isStandalone) {
    setChildren(installBtn, svgIcon("download", 14), h("span", {}, t("pwa_install")));
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn.hidden = false;
    });
    if (isIos) installBtn.hidden = false;
    installBtn.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(() => {});
        deferredInstallPrompt = null;
        installBtn.hidden = true;
      } else if (isIos) {
        toast(t("pwa_ios_hint"));
      }
    });
  }

  window.addEventListener("online", syncOfflineBanner);
  window.addEventListener("offline", syncOfflineBanner);
  syncOfflineBanner();
  syncLangButton();

  for (const wrap of document.querySelectorAll(".pw-wrap")) {
    bindPasswordToggle(wrap.querySelector("input"), wrap.querySelector(".pw-toggle"));
  }
  syncThemeButtons();
}

async function loadAuthConfig() {
  try {
    const cfg = await fetch("/api/auth/config").then((r) => (r.ok ? r.json() : {}));
    return cfg || {};
  } catch {
    return {};
  }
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
    if (res.csrf_token) csrfToken = res.csrf_token;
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
    if (res.csrf_token) csrfToken = res.csrf_token;
    $("#loginErr").textContent = "";
    e.target.reset();
    await boot();
  } catch (err) {
    $("#loginErr").textContent = err.message;
  }
});

function initialRouteForUser() {
  const boardMatch = location.hash.match(/^#\/boards(?:\/(\d+))?$/);
  const wantsBoards = location.pathname.startsWith("/boards") || Boolean(boardMatch);
  if (wantsBoards && me.role === "admin") {
    return { type: "boards", deviceId: boardMatch?.[1] ? Number(boardMatch[1]) : null };
  }
  if (location.hash === "#/favorites") return { type: "favorites" };
  if (location.hash === "#/scenes") return { type: "scenes" };
  if (location.hash === "#/automations") return { type: "automations" };
  if (location.hash === "#/energy") return { type: "energy" };
  if (location.hash === "#/devices" && me.role === "admin") return { type: "devices" };
  if (location.hash === "#/macropad" && me.role === "admin" && me.features?.macropad_plugin) return { type: "macropad" };
  if (location.hash === "#/admin" && me.role === "admin") return { type: "admin" };
  return me.groups[0]
    ? { type: "group", gid: me.groups[0].id }
    : me.role === "admin"
      ? { type: "devices" }
      : { type: "none" };
}

function goHomeDashboard() {
  if (!me) return;
  const target = me.groups[0]
    ? { type: "group", gid: me.groups[0].id }
    : me.role === "admin"
      ? { type: "admin" }
      : { type: "none" };
  go(target);
}

async function boot() {
  const cfg = await loadAuthConfig();
  if (cfg.setupRequired) {
    await showLogin();
    return;
  }
  try {
    me = await api("/api/me");
    if (me.csrf_token) csrfToken = me.csrf_token;
  } catch {
    await showLogin();
    return;
  }
  await refreshFavorites();
  $("#setup").hidden = true;
  $("#login").hidden = true;
  $("#app").hidden = false;
  syncThemeButtons();
  connect();
  go(initialRouteForUser());
}

function connect() {
  ws?.close();
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/ui`);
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
    }, 2200);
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
  } else if (m.type === "command_status") {
    const st = ctlState.get(m.bundle_id);
    if (st) clearTimeout(st.ackTimer);
    if (m.stage === "sent") setControlStatus(m.bundle_id, "Gesendet…");
    else if (m.stage === "received") setControlStatus(m.bundle_id, "Empfangen…");
    else if (m.stage === "executed") setControlStatus(m.bundle_id, "Ausgeführt", "ok");
    else if (m.stage === "no_response") setControlStatus(m.bundle_id, "Keine Rückmeldung", "err");
    else if (m.stage === "failed") setControlStatus(m.bundle_id, m.message || "Fehlgeschlagen", "err");
  } else if (m.type === "ack") {
    const st = ctlState.get(m.bundle_id);
    if (st) clearTimeout(st.ackTimer);
    pendLastState.delete(m.bundle_id);
    if (m.assumed || m.stage === "sent") {
      setControlStatus(m.bundle_id, "Gesendet (ohne Rückmeldung)", "warn");
    } else {
      setControlStatus(m.bundle_id, "Ausgeführt", "ok");
    }
  } else if (m.type === "state") {
    const prev = store.get(m.bundle.id);
    store.set(m.bundle.id, m.bundle);
    const changedHeader =
      prev?.online !== m.bundle.online ||
      prev?.connectivity_status !== m.bundle.connectivity_status ||
      prev?.warning_active !== m.bundle.warning_active ||
      prev?.warning_acknowledged !== m.bundle.warning_acknowledged;
    paint(m.bundle.id, changedHeader);
  } else if (m.type === "error") {
    const errMsg = m.error_details?.cause || m.message || "Befehl fehlgeschlagen.";
    if (m.bundle_id) {
      const st = ctlState.get(m.bundle_id);
      if (st) clearTimeout(st.ackTimer);
      const prevState = pendLastState.get(m.bundle_id);
      const b = store.get(m.bundle_id);
      if (prevState && b && m.stage !== "no_response") {
        b.state = prevState;
        paint(m.bundle_id, true);
      }
      pendLastState.delete(m.bundle_id);
      setControlStatus(
        m.bundle_id,
        m.stage === "no_response" ? "Keine Rückmeldung" : errMsg,
        "err",
      );
    }
    toast(errMsg);
  }
}

// --- Navigation & Shell ---
function syncLocationHash(v) {
  const nextHash =
    v.type === "boards"
      ? v.deviceId
        ? `#/boards/${v.deviceId}`
        : "#/boards"
      : v.type === "favorites"
        ? "#/favorites"
        : v.type === "scenes"
          ? "#/scenes"
          : v.type === "automations"
            ? "#/automations"
            : v.type === "energy"
              ? "#/energy"
              : v.type === "devices"
                ? "#/devices"
                : v.type === "macropad"
                  ? "#/macropad"
                  : v.type === "admin"
                    ? "#/admin"
                    : v.type === "group" && v.gid
                      ? `#/group/${v.gid}`
                      : "#/";
  if (location.pathname.startsWith("/boards") && v.type !== "boards") {
    history.replaceState(null, "", "/" + nextHash);
  } else if (location.hash !== nextHash) {
    history.replaceState(null, "", nextHash);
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
  else if (v.type === "favorites") extra?.loadFavoritesView();
  else if (v.type === "scenes") extra?.loadScenesView();
  else if (v.type === "automations") extra?.loadAutomationsView();
  else if (v.type === "energy") extra?.loadEnergyView();
  else if (v.type === "devices") loadDevicesView();
  else if (v.type === "macropad") loadMacropadPluginView();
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
      ? t("nav_devices")
      : view.type === "favorites"
        ? t("nav_favorites")
        : view.type === "scenes"
          ? t("nav_scenes")
          : view.type === "automations"
            ? t("nav_automations")
            : view.type === "energy"
              ? t("nav_energy")
              : view.type === "macropad"
                ? t("nav_macropad")
                : view.type === "admin"
                  ? t("nav_admin")
                  : view.type === "boards"
                    ? t("nav_boards")
                    : view.type === "group" && view.name
                      ? view.name
                      : "";
  $("#topbarCrumb").textContent = crumb;
  let userLabel = "";
  if (me) {
    if (me.role === "admin") {
      userLabel = String(me.name || "").trim().toLowerCase() === "admin" ? "Admin" : `${me.name} · Admin`;
    } else {
      userLabel = `${me.name} · Benutzer`;
    }
  }
  $("#topbarUser").textContent = userLabel;
}

function passwordDialog() {
  const curId = "pw-dlg-cur";
  const nwId = "pw-dlg-nw";
  const repId = "pw-dlg-rep";
  const cur = createPasswordInput({ id: curId, autocomplete: "current-password", placeholder: "Aktuelles Passwort", required: true });
  const nw = createPasswordInput({ id: nwId, autocomplete: "new-password", minlength: 10, placeholder: "Neues Passwort", "aria-describedby": "pw-dlg-hint", required: true });
  const rep = createPasswordInput({ id: repId, autocomplete: "new-password", minlength: 10, placeholder: "Passwort nochmals eingeben", required: true });
  openDialog(
    "Passwort ändern",
    [
      h("div", { class: "field-group" }, h("label", { for: curId }, "Aktuelles Passwort"), cur.wrap),
      h("div", { class: "field-group" }, h("label", { for: nwId }, "Neues Passwort"), nw.wrap, h("span", { id: "pw-dlg-hint", class: "field-hint" }, "Mindestens 10 Zeichen")),
      h("div", { class: "field-group" }, h("label", { for: repId }, "Neues Passwort wiederholen"), rep.wrap),
    ],
    "Passwort ändern",
    async () => {
      if (nw.input.value !== rep.input.value) throw new Error("Die Passwörter stimmen nicht überein.");
      await api("/api/auth/password", "POST", { current_password: cur.input.value, new_password: nw.input.value });
      csrfToken = "";
      toast("Passwort geändert. Bitte neu anmelden.");
      showLogin();
    },
  );
}

function renderNav() {
  setChildren(
    $("#nav"),
    me.groups.length ? h("div", { class: "nav-sec" }, t("nav_groups")) : null,
    me.groups.map((g) =>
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
    h("div", { class: "nav-sec" }, t("nav_overview")),
    h("button", { type: "button", "aria-current": view.type === "favorites" ? "page" : null, onclick: () => go({ type: "favorites" }) }, t("nav_favorites")),
    h("button", { type: "button", "aria-current": view.type === "scenes" ? "page" : null, onclick: () => go({ type: "scenes" }) }, t("nav_scenes")),
    h("button", { type: "button", "aria-current": view.type === "automations" ? "page" : null, onclick: () => go({ type: "automations" }) }, t("nav_automations")),
    h("button", { type: "button", "aria-current": view.type === "energy" ? "page" : null, onclick: () => go({ type: "energy" }) }, t("nav_energy")),
    h("div", { class: "sp" }),
    me.role === "admin" ? h("div", { class: "nav-sec" }, t("nav_admin_sec")) : null,
    me.role === "admin"
      ? h(
          "button",
          {
            type: "button",
            "aria-current": view.type === "devices" ? "page" : null,
            onclick: () => go({ type: "devices" }),
          },
          t("nav_devices"),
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
          t("nav_boards"),
        )
      : null,
    me.role === "admin" && me.features?.macropad_plugin
      ? h(
          "button",
          {
            type: "button",
            "aria-current": view.type === "macropad" ? "page" : null,
            onclick: () => go({ type: "macropad" }),
          },
          t("nav_macropad"),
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
          t("nav_admin"),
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
  if (view.type === "boards" && boardApi?.hasDevice()) {
    pageActions.push(
      h("button", { type: "button", onclick: () => boardApi.fit() }, svgIcon("fit", 16), "Einpassen"),
    );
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
              csrfToken = "";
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

// --- Dashboard & Widget-Logik (M4 + Priorität 1) ---
const hit = (a, c) => a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
function fit(it, others) {
  for (let y = 0; ; y++) {
    for (let x = 0; x + it.w <= 12; x++) {
      const t = { ...it, x, y };
      if (!others.some((o) => hit(t, o))) return t;
    }
  }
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
  const d = await api(`/api/groups/${view.gid}/dashboard`);
  d.bundles.forEach((b) => store.set(b.id, b));
  view.layout = d.layout;
  view.level = d.group.level;
  view.name = d.group.name;
  view.items = items();
  renderTopbarContext();
  draw();
});

function draw() {
  const canEdit = me.role === "admin";
  const canBulk = !view.editing && countControlBundles(view.items) > 0 && (me.role === "admin" || view.level === "steuern");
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
        h("span", { class: "bar-meta" }, `${count} Bündel · ${view.level === "steuern" ? "Steuern" : "Ansehen"}`),
      ),
      h(
        "div",
        { class: "bar-actions" },
        canBulk
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  await api(`/api/groups/${view.gid}/bulk`, "POST", { on: true });
                  toast("Gruppe eingeschaltet.");
                  await loadGroup();
                }),
              },
              t("all_on"),
            )
          : null,
        canBulk
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  await api(`/api/groups/${view.gid}/bulk`, "POST", { on: false });
                  toast("Gruppe ausgeschaltet.");
                  await loadGroup();
                }),
              },
              t("all_off"),
            )
          : null,
        canEdit
          ? ed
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
              )
          : null,
      ),
    ),
    count
      ? h("div", { class: "grid" + (ed ? " edit" : "") }, view.items.map(widget))
      : h("p", { class: "empty" }, "In dieser Gruppe gibt es noch keine Bündel."),
  );
  renderOptionsDock();
}
function countControlBundles(list) {
  return (list || []).filter((it) => {
    const b = store.get(it.bundle_id);
    return b && b.type !== "sensor" && b.type !== "button" && b.type !== "energy_meter";
  }).length;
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
  const n = { ...it, w: dims.w, h: dims.h, x: Math.min(it.x, 12 - dims.w) };
  Object.assign(
    it,
    view.items.some((o) => o !== it && hit(n, o)) ? fit(n, view.items.filter((o) => o !== it)) : n,
  );
  draw();
  announce(`Größe auf ${preset} geändert.`);
}

function moveWidgetOrder(it, delta) {
  const idx = view.items.indexOf(it);
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= view.items.length) return;
  const swap = view.items[nextIdx];
  view.items[idx] = swap;
  view.items[nextIdx] = it;

  // Neu anordnen im Raster ohne Überlappung
  const placed = [];
  for (const item of view.items) {
    const pos = fit({ ...item, x: 0, y: 0 }, placed);
    item.x = pos.x;
    item.y = pos.y;
    placed.push(item);
  }
  draw();
  const title = it.label || store.get(it.bundle_id)?.name || "Widget";
  announce(`${title} an Position ${nextIdx + 1} verschoben.`);
}

function moveWidgetStep(it, dx, dy, gripEl) {
  const others = view.items.filter((o) => o !== it);
  let nx = Math.max(0, Math.min(12 - it.w, it.x + dx));
  let ny = Math.max(0, it.y + dy);
  let candidate = { ...it, x: nx, y: ny };

  if (others.some((o) => hit(candidate, o))) {
    // Freie Nachbarposition in Bewegungsrichtung suchen
    let found = null;
    for (let step = 1; step <= 8 && !found; step++) {
      const tx = Math.max(0, Math.min(12 - it.w, it.x + dx * step));
      const ty = Math.max(0, it.y + dy * step);
      const test = { ...it, x: tx, y: ty };
      if (!others.some((o) => hit(test, o))) found = test;
    }
    if (!found) {
      announce("Verschieben in diese Richtung durch anderes Widget blockiert.");
      return;
    }
    candidate = found;
  }

  it.x = candidate.x;
  it.y = candidate.y;
  const el = gripEl.closest(".w");
  if (el) place(el, it);
  const title = it.label || store.get(it.bundle_id)?.name || "Widget";
  gripEl.setAttribute(
    "aria-label",
    `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Pfeiltasten verwenden.`,
  );
  announce(`„${title}“ verschoben auf Spalte ${it.x + 1}, Zeile ${it.y + 1}.`);
}

function statusMeta(item) {
  const cs = item.connectivity_status || (item.online ? "online" : item.status === "error" ? "offline" : item.status || "unknown");
  if (item.online || cs === "online") return { cls: "online", label: "Online", icon: "check" };
  if (cs === "checking") return { cls: "checking", label: "Verbindet", icon: "refresh" };
  if (cs === "unstable") return { cls: "unstable", label: "Instabil", icon: "warn" };
  if (cs === "unknown") return { cls: "unknown", label: "Unbekannt", icon: "question" };
  if (item.status === "error") return { cls: "error", label: "Fehler", icon: "warn" };
  return { cls: "offline", label: "Offline", icon: "offline" };
}

function renderWidgetHeaderStatus(b) {
  const sm = statusMeta(b);
  if (sm.cls === "online") {
    return h("span", { class: "w-online-dot", title: "Online", "aria-label": "Online" }, svgIcon("check", 13));
  }
  if (sm.cls === "unstable") {
    return h("span", { class: "meta-amber" }, svgIcon("warn", 14), sm.label);
  }
  if (sm.cls === "checking" || sm.cls === "unknown") {
    return h("span", { class: "meta-inline" }, svgIcon(sm.icon, 13), " ", sm.label);
  }
  return h("span", { class: "meta-warn" }, svgIcon("offline", 14), sm.label);
}

function openWarningPopover(info, deviceId, deviceName, onChanged) {
  const dlg = $("#dlg");
  dlg.className = "";
  activeModalErrorSink = null;
  const errEl = h("p", { class: "err", role: "alert" });
  const title = info?.title || "Gerät liefert keine Statusrückmeldung";
  const explanation =
    info?.message ||
    "Das Gerät hat den Befehl möglicherweise empfangen, konnte seinen aktuellen Zustand jedoch nicht an den Server zurückmelden.";
  const techReason = info?.technical_reason || "Keine Statusrückmeldung vom Gerät empfangen.";
  const fingerprint = info?.fingerprint || "";

  const box = h(
    "div",
    { style: "display:grid;gap:14px" },
    h(
      "div",
      { class: "dlg-head" },
      h("h2", {}, deviceName ? `Statushinweis: ${deviceName}` : "Statushinweis"),
      h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18)),
    ),
    h(
      "div",
      { class: "warn-popover-box" },
      h("strong", {}, title),
      h("span", {}, explanation),
      h("div", { class: "warn-popover-reason" }, `Technische Ursache: ${techReason}`),
    ),
    errEl,
    h(
      "div",
      { class: "btns", style: "justify-content:flex-end" },
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            dlg.close();
          },
        },
        "Nicht akzeptieren",
      ),
      h(
        "button",
        {
          type: "button",
          class: "primary",
          onclick: async () => {
            errEl.textContent = "";
            try {
              await api(`/api/devices/${deviceId}/warning/ack`, "POST", { fingerprint });
              dlg.close();
              toast("Hinweis bestätigt. Überwachung bleibt aktiv.");
              if (typeof onChanged === "function") await onChanged();
            } catch (err) {
              errEl.textContent = err.message;
            }
          },
        },
        "Akzeptieren",
      ),
    ),
  );
  setChildren(dlg, box);
  dlg.showModal();
}

function makeWarnBangBtn(item, onChanged) {
  if (!item?.warning_active || item?.warning_acknowledged) return null;
  return h(
    "button",
    {
      type: "button",
      class: "warn-bang-btn",
      title: "Statushinweis anzeigen",
      "aria-label": `Warnung für ${item.device_name || item.name}: Keine Statusrückmeldung`,
      onclick: (e) => {
        e.stopPropagation();
        openWarningPopover(item.warning_info, item.device_id ?? item.id, item.device_name || item.name, onChanged);
      },
    },
    "!",
  );
}

function widget(it) {
  const b = store.get(it.bundle_id);
  const ed = view.editing;
  const title = it.label || b.name;
  const showWarn = !ed && Boolean(b.warning_active && !b.warning_acknowledged);
  const el = h("article", { class: "w" + (b.online ? "" : " off") + (showWarn ? " has-warn" : ""), "data-b": b.id });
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

  const headerStatus = renderWidgetHeaderStatus(b);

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

  const warnBtn = showWarn ? makeWarnBangBtn(b, () => loadGroup()) : null;
  const isFav = isFavorite("bundle", b.id);
  const favBtn = !ed
    ? h(
        "button",
        {
          type: "button",
          class: "fav-star-btn" + (isFav ? " is-fav" : ""),
          "aria-label": isFav ? `${title} aus Favoriten entfernen` : `${title} zu Favoriten hinzufügen`,
          onclick: act(async (e) => {
            e.stopPropagation();
            if (isFav) await api(`/api/favorites/bundle/${b.id}`, "DELETE");
            else await api("/api/favorites", "POST", { item_type: "bundle", item_id: b.id });
            await refreshFavorites();
            draw();
          }),
        },
        svgIcon(isFav ? "starFilled" : "star", 15),
      )
    : null;

  el.append(
    warnBtn,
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
      favBtn,
      headerStatus,
    ),
    ed ? editBody : widgetBody(b),
  );
  return el;
}

function resize(it, k, v, max) {
  const n = { ...it, [k]: Math.max(1, Math.min(max, v || 1)) };
  n.x = Math.min(n.x, 12 - n.w);
  Object.assign(
    it,
    view.items.some((o) => o !== it && hit(n, o)) ? fit(n, view.items.filter((o) => o !== it)) : n,
  );
  draw();
}

function drag(ev, it, el, gripBtn) {
  const r = el.parentElement.getBoundingClientRect();
  const cw = r.width / 12;
  const s = { x: it.x, y: it.y, px: ev.clientX, py: ev.clientY };
  el.setPointerCapture(ev.pointerId);
  const mv = (e) => {
    const n = {
      ...it,
      x: Math.max(0, Math.min(12 - it.w, s.x + Math.round((e.clientX - s.px) / cw))),
      y: Math.max(0, s.y + Math.round((e.clientY - s.py) / 96)),
    };
    if (!view.items.some((o) => o !== it && hit(n, o))) {
      it.x = n.x;
      it.y = n.y;
      place(el, it);
    }
  };
  const up = () => {
    el.removeEventListener("pointermove", mv);
    el.removeEventListener("pointerup", up);
    const title = it.label || store.get(it.bundle_id)?.name || "Widget";
    gripBtn?.setAttribute(
      "aria-label",
      `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Pfeiltasten verwenden.`,
    );
    announce(`„${title}“ abgelegt auf Spalte ${it.x + 1}, Zeile ${it.y + 1}.`);
  };
  el.addEventListener("pointermove", mv);
  el.addEventListener("pointerup", up);
}

function widgetBody(b) {
  const sm = statusMeta(b);
  const since = formatOfflineSince(b.offline_since);
  let statusBanner = null;
  if (!b.online) {
    let bannerText = since ? `Offline seit ${since} – Steuerung deaktiviert` : "Offline – Gerät nicht erreichbar";
    if (sm.cls === "unknown") bannerText = "Status unbekannt – warte auf Verbindung";
    else if (sm.cls === "checking") bannerText = "Verbindung wird geprüft…";
    statusBanner = h(
      "div",
      { class: "offline-banner", role: "status" },
      svgIcon(sm.cls === "unknown" || sm.cls === "checking" ? "question" : "warn", 16),
      h("span", {}, bannerText),
    );
  } else if (sm.cls === "unstable") {
    statusBanner = h(
      "div",
      { class: "notice-box warn", role: "status" },
      "Verbindung instabil – letzte Rückmeldung verzögert.",
    );
  }

  return h("div", { class: "ctl-wrap", style: "display:grid;gap:8px" }, statusBanner, controls(b));
}

function controls(b) {
  const s = b.state || {};
  const tType = b.type;
  const ro = !b.can_control || !b.online;

  if (tType === "sensor") {
    const metricEntries = s.metrics && typeof s.metrics === "object" ? Object.entries(s.metrics) : [];
    return h(
      "div",
      { style: "display:grid;gap:8px" },
      h(
        "div",
        { class: "val" },
        s.value == null ? "–" : String(s.value) + (b.options?.unit ? ` ${b.options.unit}` : ""),
      ),
      metricEntries.length
        ? h(
            "div",
            { class: "small muted mono" },
            metricEntries.map(([k, v]) => `${k}: ${v}`).join(" · "),
          )
        : null,
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => extra?.openSensorHistoryModal(b),
        },
        svgIcon("chart", 14),
        t("history_btn"),
      ),
    );
  }
  if (tType === "button") return h("div", { class: "val" }, s.pressed ? "Gedrückt" : "Losgelassen");

  if (tType === "energy_meter") {
    return h(
      "div",
      { style: "display:grid;gap:8px" },
      h(
        "div",
        { class: "energy-metrics" },
        h("div", { class: "energy-kv" }, h("span", {}, "Leistung"), h("strong", {}, `${Number(s.power_w ?? s.value ?? 0).toFixed(1)} W`)),
        h("div", { class: "energy-kv" }, h("span", {}, "Spannung"), h("strong", {}, `${Number(s.voltage_v ?? 230).toFixed(1)} V`)),
        h("div", { class: "energy-kv" }, h("span", {}, "Strom"), h("strong", {}, `${Number(s.current_a ?? 0).toFixed(2)} A`)),
        h("div", { class: "energy-kv" }, h("span", {}, "Energie"), h("strong", {}, `${Number(s.energy_kwh ?? 0).toFixed(3)} kWh`)),
      ),
      h(
        "button",
        { type: "button", class: "sm", onclick: () => extra?.openSensorHistoryModal(b) },
        svgIcon("chart", 14),
        t("history_btn"),
      ),
    );
  }

  const st = ctlState.get(b.id);
  const statusEl = h(
    "span",
    { class: "ctl-status" + (st?.mode ? " " + st.mode : ""), "data-ctl-status": b.id, role: "status", "aria-live": "polite" },
    st?.mode === "ok" ? svgIcon("check", 14) : st?.mode === "err" ? svgIcon("warn", 14) : null,
    st?.text || "",
  );

  if (tType === "thermostat") {
    const curTarget = Number(s.target_temp ?? 21);
    return h(
      "div",
      { class: "ctl" },
      h(
        "div",
        { class: "thermostat-row" },
        h("span", { class: "thermostat-temp" }, `${curTarget.toFixed(1)} °C`),
        s.current_temp != null ? h("span", { class: "thermostat-cur" }, `Ist: ${Number(s.current_temp).toFixed(1)} °C`) : null,
      ),
      h(
        "div",
        { class: "btns" },
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { target_temp: Math.max(5, curTarget - 0.5) }, true) }, "−0.5°"),
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { target_temp: Math.min(35, curTarget + 0.5) }, true) }, "+0.5°"),
        sel(
          [["heat", "Heizen"], ["cool", "Kühlen"], ["auto", "Auto"], ["off", "Aus"]],
          s.mode || "heat",
          (m) => push(b.id, { mode: m }, true),
        ),
      ),
      statusEl,
    );
  }

  if (tType === "cover") {
    const pos = Number(s.position ?? 0);
    const valEl = h("span", { class: "range-val mono" }, `${pos} %`);
    return h(
      "div",
      { class: "ctl" },
      h(
        "div",
        { class: "btns" },
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { action: "open" }, true) }, "Auf"),
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { action: "stop" }, true) }, "Stopp"),
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { action: "close" }, true) }, "Zu"),
      ),
      h(
        "label",
        { class: "row" },
        "Position",
        h("input", {
          type: "range",
          min: 0,
          max: 100,
          value: pos,
          disabled: ro,
          oninput: (e) => {
            valEl.textContent = `${e.target.value} %`;
            push(b.id, { position: +e.target.value }, false);
          },
          onchange: (e) => push(b.id, { position: +e.target.value }, true),
        }),
        valEl,
      ),
      statusEl,
    );
  }

  if (tType === "lock") {
    const locked = s.locked !== undefined ? Boolean(s.locked) : !s.on;
    return h(
      "div",
      { class: "ctl" },
      h(
        "div",
        { class: "btns" },
        h(
          "button",
          {
            type: "button",
            class: locked ? "primary sm" : "sm",
            disabled: ro,
            onclick: () => push(b.id, { locked: !locked }, true),
          },
          svgIcon(locked ? "lock" : "unlock", 14),
          locked ? "Verriegelt (Entsperren)" : "Entriegelt (Sperren)",
        ),
      ),
      statusEl,
    );
  }

  if (tType === "alarm") {
    const mode = s.mode || (s.triggered ? "triggered" : s.armed ? "armed_away" : "disarmed");
    return h(
      "div",
      { class: "ctl" },
      s.triggered ? h("div", { class: "alarm-banner" }, "ALARM AUSGELÖST") : null,
      h(
        "div",
        { class: "btns" },
        h("button", { type: "button", class: mode === "disarmed" ? "primary sm" : "sm", disabled: ro, onclick: () => push(b.id, { mode: "disarmed" }, true) }, "Aus"),
        h("button", { type: "button", class: mode === "armed_home" ? "primary sm" : "sm", disabled: ro, onclick: () => push(b.id, { mode: "armed_home" }, true) }, "Zuhause"),
        h("button", { type: "button", class: mode === "armed_away" ? "primary sm" : "sm", disabled: ro, onclick: () => push(b.id, { mode: "armed_away" }, true) }, "Abwesend"),
      ),
      statusEl,
    );
  }

  if (tType === "camera") {
    return h(
      "div",
      { class: "ctl" },
      h("div", { class: "small muted" }, s.motion ? "Bewegung erkannt" : "Keine Bewegung"),
      h(
        "div",
        { class: "btns" },
        h("button", { type: "button", class: "sm", disabled: ro, onclick: () => push(b.id, { on: !s.on }, true) }, svgIcon("camera", 14), s.on ? "Aktiv (Pausieren)" : "Aktivieren"),
        b.options?.stream_url ? h("a", { class: "btn-link sm", href: b.options.stream_url, target: "_blank", rel: "noopener" }, "Stream") : null,
      ),
      statusEl,
    );
  }

  const range = (key, label) => {
    const valEl = h("span", { class: "range-val mono", "data-range-val": `${b.id}:${key}` }, `${s[key] ?? 0} %`);
    const slider = h("input", {
      type: "range",
      min: 0,
      max: 100,
      value: s[key] ?? 0,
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
    tType === "rgb" || tType === "rgbw"
      ? h("input", {
          type: "color",
          value: s.color || "#ffffff",
          disabled: ro,
          "aria-label": `${b.name} Farbe`,
          oninput: (e) => push(b.id, { color: e.target.value }, false),
          onchange: (e) => push(b.id, { color: e.target.value }, true),
        })
      : null,
    switchBtn,
    tType === "fan" ? range("speed", "Drehzahl") : tType !== "switch" ? range("brightness", "Helligkeit") : null,
    tType === "rgbw" ? range("white", "Weißanteil") : null,
    statusEl,
  );
}

function paint(id, force = false) {
  const el = $(`[data-b="${id}"]`);
  const b = store.get(id);
  if (!el || !b || view.editing) return;
  if (!force && el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;

  const showWarn = Boolean(b.warning_active && !b.warning_acknowledged);
  el.classList.toggle("off", !b.online);
  el.classList.toggle("has-warn", showWarn);

  const existingBang = el.querySelector(":scope > .warn-bang-btn");
  if (showWarn && !existingBang) {
    el.prepend(makeWarnBangBtn(b, () => loadGroup()));
  } else if (!showWarn && existingBang) {
    existingBang.remove();
  }

  const header = el.querySelector("header");
  const nextStatus = renderWidgetHeaderStatus(b);
  if (header && header.lastElementChild) {
    header.replaceChild(nextStatus, header.lastElementChild);
  }
  el.replaceChild(widgetBody(b), el.lastElementChild);
}

const pend = new Map();
const pendLastState = new Map();
let reqSeq = 1;

function push(id, value, immediate = false) {
  const b = store.get(id);
  if (!b || !b.online) {
    setControlStatus(id, "Gerät ist offline", "err");
    return;
  }
  if (!pendLastState.has(id)) {
    pendLastState.set(id, { ...b.state });
  }
  b.state = { ...b.state, ...value };

  let p = pend.get(id);
  if (!p) pend.set(id, (p = { value: null, timer: 0 }));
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
    }, 60);
  }
}

async function flush(id) {
  const p = pend.get(id);
  if (!p || !p.value) return;
  const v = p.value;
  p.value = null;

  const rid = reqSeq++;
  const idempotencyKey = `ui_${rid}_${Date.now()}`;
  const st = ctlState.get(id);

  if (ws?.readyState === 1) {
    try {
      ws.send(JSON.stringify({ type: "set", bundle_id: id, value: v, req_id: rid, idempotency_key: idempotencyKey }));
      if (st) {
        clearTimeout(st.ackTimer);
        st.ackTimer = setTimeout(() => {
          if (st.text === "Sendet…" || st.text === "Gesendet…" || st.text === "Empfangen…") {
            setControlStatus(id, "Keine Rückmeldung (Timeout)", "err");
          }
        }, 16000);
      }
      return;
    } catch {
      // Fall through to HTTP control endpoint if ws.send fails
    }
  }

  // Fallback over HTTP when WebSocket is temporarily unavailable or reconnecting
  try {
    const res = await api(`/api/bundles/${id}/control`, "POST", {
      value: v,
      req_id: rid,
      idempotency_key: idempotencyKey,
    });
    if (res.bundle) {
      store.set(id, res.bundle);
    }
    pendLastState.delete(id);
    if (res.result?.assumed || res.result?.stage === "sent") {
      setControlStatus(id, "Gesendet (ohne Rückmeldung)", "warn");
    } else {
      setControlStatus(id, "Ausgeführt", "ok");
    }
    paint(id, true);
  } catch (err) {
    const prevState = pendLastState.get(id);
    const b = store.get(id);
    if (prevState && b && err.status !== 504) {
      b.state = prevState;
    }
    pendLastState.delete(id);
    const errMsg = err.error_details?.cause || err.message || "Befehl fehlgeschlagen.";
    setControlStatus(id, err.status === 504 ? "Keine Rückmeldung" : errMsg, "err");
    paint(id, true);
    toast(errMsg);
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
  const allowedTabs = ["users", "bundles", "mqtt", "notifications", "ota", "security"];
  if (!allowedTabs.includes(adminTab)) adminTab = "users";
  const tabs = [
    ["users", "Benutzer & Gruppen"],
    ["bundles", "Bündel & Geräte"],
    ["mqtt", "MQTT & HA Discovery"],
    ["notifications", "Benachrichtigungen"],
    ["ota", "Firmware & OTA"],
    ["security", "Sicherheit & Backup"],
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
        h("h1", {}, t("nav_admin")),
        h("span", { class: "bar-meta" }, t("admin_sub")),
      ),
      h(
        "div",
        { class: "bar-actions" },
        h("button", { type: "button", onclick: () => loadAdmin() }, svgIcon("refresh", 15), "Aktualisieren"),
      ),
    ),
    h("div", { class: "tabs", role: "tablist", "aria-label": "Verwaltungsbereiche" }, tabBtns),
    body,
  );

  if (adminTab === "users") await renderAdminUsersGroups(body);
  else if (adminTab === "bundles") await renderAdminBundles(body);
  else if (adminTab === "mqtt") await extra?.renderAdminMqtt(body);
  else if (adminTab === "notifications") await extra?.renderAdminNotifications(body);
  else if (adminTab === "ota") await extra?.renderAdminOta(body);
  else if (adminTab === "security") await extra?.renderAdminSecurity(body);
  renderOptionsDock();
});

async function renderAdminUsersGroups(body) {
  const d = await api("/api/admin/overview");
  const reload = act(async (fn) => {
    await fn();
    await loadAdmin();
  });

  const nu = h("input", { placeholder: "Benutzername", required: true });
  const np = createPasswordInput({ id: "admin-new-user-pw", autocomplete: "new-password", minlength: 10, placeholder: "Mind. 10 Zeichen", required: true });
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
                        const pw = createPasswordInput({ id: "admin-reset-user-pw", autocomplete: "new-password", minlength: 10, placeholder: "Neues Passwort", "aria-describedby": "admin-reset-pw-hint", required: true });
                        openDialog(
                          `Passwort für „${u.name}“ setzen`,
                          [h("div", { class: "field-group" }, h("label", { for: "admin-reset-user-pw" }, "Neues Passwort"), pw.wrap, h("span", { id: "admin-reset-pw-hint", class: "field-hint" }, "Mindestens 10 Zeichen"))],
                          "Passwort setzen",
                          async () => {
                            await api(`/api/admin/users/${u.id}/password`, "POST", { password: pw.input.value });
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
                          const ok = await confirmDialog(
                            `Benutzer „${u.name}“ löschen?`,
                            "Das Konto sowie alle zugehörigen Gruppenberechtigungen und aktiven Sitzungen werden unwiderruflich entfernt.",
                            "Benutzer löschen",
                            true,
                          );
                          if (!ok) return;
                          await api(`/api/admin/users/${u.id}`, "DELETE");
                          toast(`Benutzer „${u.name}“ gelöscht.`);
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
            reload(() => api("/api/admin/users", "POST", { name: nu.value, password: np.input.value, role: nr.value }));
          },
        },
        field("Neuer Benutzer", nu),
        h("div", { class: "field-group" }, h("label", { for: "admin-new-user-pw" }, "Passwort (mind. 10 Zeichen)"), np.wrap),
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
                              const ok = await confirmDialog(
                                `Gruppe „${g.name}“ löschen?`,
                                "Alle Geräte und Bündel dieser Gruppe werden in „Unzugeordnet“ verschoben. Bestehende Dashboard-Layouts der Gruppe werden unwiderruflich entfernt.",
                                "Gruppe löschen",
                                true,
                              );
                              if (!ok) return;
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
  const driversRes = await api("/api/sensors/drivers").catch(() => ({ drivers: [] }));
  const sensorDrivers = driversRes.drivers || [];
  const bn = h("input", { placeholder: "Deckenstreifen" });
  const bt = sel(
    [
      ["rgb", "RGB (3 Pins)"],
      ["rgbw", "RGBW (4 Pins)"],
      ["dimmer", "Dimmer (1 Pin)"],
      ["switch", "Schalter (1 Pin)"],
      ["sensor", "Sensor (1 Pin)"],
      ["button", "Taster (1 Pin)"],
      ["thermostat", "Thermostat (1 Pin)"],
      ["cover", "Rollladen / Cover (1 Pin)"],
      ["lock", "Schloss (1 Pin)"],
      ["fan", "Lüfter (1 Pin)"],
      ["camera", "Kamera (1 Pin)"],
      ["alarm", "Alarm (1 Pin)"],
      ["energy_meter", "Stromzähler (1 Pin)"],
    ],
    "rgb",
    () => {},
  );
  const bp = h("input", { placeholder: "4, 5, 6", required: true });
  const bo = h("input", { placeholder: "RGB", size: 6 });
  const bi = h("input", { type: "checkbox" });
  const bg = h("input", { placeholder: "2.2", size: 4 });
  const bf = h("input", { placeholder: "0", size: 4 });
  const drvSel = sel(
    [["", "Standard / Generisch"], ...sensorDrivers.map((dr) => [dr.id, `${dr.name} (${dr.primary_bus.toUpperCase()})`])],
    "",
    () => {},
  );
  const busSel = sel(
    [["gpio", "GPIO"], ["i2c", "I²C"], ["spi", "SPI"], ["adc", "ADC"], ["uart", "UART"]],
    "gpio",
    () => {},
  );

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
                    .map((b) => {
                      const typeLabels = {
                        rgb: "RGB",
                        rgbw: "RGBW",
                        dimmer: "Dimmer",
                        switch: "Schalter",
                        sensor: "Sensor",
                        button: "Taster",
                        thermostat: "Thermostat",
                        cover: "Rollladen",
                        lock: "Schloss",
                        fan: "Lüfter",
                        camera: "Kamera",
                        alarm: "Alarm",
                        energy_meter: "Stromzähler",
                      };
                      return h(
                        "tr",
                        {},
                        h("td", {}, b.name, b.assumed ? h("span", { class: "meta-inline" }, " · angenommen") : null),
                        h("td", {}, typeLabels[b.type] || b.type),
                        h("td", { class: x.kind === "ble" ? "" : "mono" }, x.kind === "ble" ? "BLE" : "Pin " + b.pins.join(", ")),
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
                                onclick: () =>
                                  reload(async () => {
                                    const ok = await confirmDialog(
                                      `Bündel „${b.name}“ entfernen?`,
                                      "Das Bündel wird aus dem Dashboard und der Gruppenübersicht entfernt. Diese Aktion kann nicht rückgängig gemacht werden.",
                                      "Bündel entfernen",
                                      true,
                                    );
                                    if (!ok) return;
                                    await api(`/api/admin/bundles/${b.id}`, "DELETE");
                                    toast(`Bündel „${b.name}“ entfernt.`);
                                  }),
                              },
                              "Entfernen",
                            ),
                          ),
                        ),
                      );
                    }),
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
                    options: {
                      order: bo.value,
                      invert: bi.checked,
                      gamma: bg.value,
                      fade_ms: bf.value,
                      sensor_driver: drvSel.value || undefined,
                      bus: busSel.value,
                    },
                  }),
                );
              },
            },
            field("Gerät", dv),
            field("Name", bn),
            field("Typ", bt),
            field("Pins", bp),
            field("Sensor-Treiber", drvSel),
            field("Bus", busSel),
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
      h("h2", {}, "Kommunikation & Gesundheitsüberwachung"),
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
      (() => {
        const ivIn = h("input", { type: "number", min: 1000, max: 300000, value: d.settings.health_check_interval_ms ?? 15000 });
        const hbIn = h("input", { type: "number", min: 500, max: 120000, value: d.settings.heartbeat_timeout_ms ?? 10000 });
        const unIn = h("input", { type: "number", min: 1, max: 10, value: d.settings.unstable_threshold ?? 1 });
        const offIn = h("input", { type: "number", min: 1, max: 20, value: d.settings.offline_threshold ?? 3 });
        const cmdToIn = h("input", { type: "number", min: 200, max: 30000, value: d.settings.command_timeout_ms ?? 4000 });
        const retryIn = h("input", { type: "number", min: 0, max: 5, value: d.settings.command_max_retries ?? 2 });
        const bleMaxIn = h("input", { type: "number", min: 1, max: 20, value: d.settings.ble_max_connections ?? 5 });
        const bleHoldMinIn = h("input", {
          type: "number",
          min: 0,
          max: 1440,
          value: Math.round((d.settings.ble_hold_ms ?? 3600000) / 60000),
        });
        const bleScanSecIn = h("input", { type: "number", min: 2, max: 30, value: d.settings.ble_scan_duration_s ?? 6 });
        return h(
          "form",
          {
            class: "inline",
            onsubmit: (e) => {
              e.preventDefault();
              reload(async () => {
                await api("/api/admin/settings", "PUT", {
                  health_check_interval_ms: +ivIn.value,
                  heartbeat_timeout_ms: +hbIn.value,
                  unstable_threshold: +unIn.value,
                  offline_threshold: +offIn.value,
                  command_timeout_ms: +cmdToIn.value,
                  command_max_retries: +retryIn.value,
                  ble_max_connections: +bleMaxIn.value,
                  ble_hold_ms: Math.max(0, +bleHoldMinIn.value) * 60000,
                  ble_scan_duration_s: +bleScanSecIn.value,
                });
                toast("Überwachungs-, Timeout- & BLE-Einstellungen gespeichert.");
              });
            },
          },
          field("Prüfintervall (ms)", ivIn),
          field("Heartbeat-Timeout (ms)", hbIn),
          field("Schwelle Instabil", unIn),
          field("Schwelle Offline", offIn),
          field("Befehls-Timeout (ms)", cmdToIn),
          field("Max. Wiederholungen", retryIn),
          field("Max. aktive BLE-Geräte", bleMaxIn),
          field("BLE-Haltezeit (Min, 0=unbegrenzt)", bleHoldMinIn),
          field("BLE-Scan-Dauer (s)", bleScanSecIn),
          h("button", { class: "primary", type: "submit" }, "Parameter speichern"),
        );
      })(),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Optionale Erweiterungen & Plugins"),
      h(
        "p",
        { class: "muted small" },
        "Erweiterungen sind standardmäßig deaktiviert und werden nur geladen, wenn sie hier ausdrücklich freigeschaltet werden.",
      ),
      h(
        "div",
        { class: "plugin-box", id: "macropadAppDownloadsBox" },
        h("div", { class: "small" }, h("strong", {}, "Eigenständige Macropad Studio App (ohne Node / Terminal)")),
        h(
          "div",
          { class: "small muted" },
          "Direkt per Doppelklick starten – alle Boards & die Programmier-Oberfläche sind bereits eingebaut.",
        ),
        renderMacropadDownloadsButtons(d.macropad_app_downloads || [], d.server_dir, () => loadAdmin()),
      ),
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          id: "macropadPluginToggle",
          checked: Boolean(d.settings.macropad_plugin_enabled),
          onchange: act(async (e) => {
            const enabled = Boolean(e.target.checked);
            const updated = await api("/api/admin/settings", "PUT", { macropad_plugin_enabled: enabled });
            me.features = { ...(me.features || {}), macropad_plugin: Boolean(updated.macropad_plugin_enabled) };
            renderNav();
            toast(enabled ? "Macropad-Plugin aktiviert." : "Macropad-Plugin deaktiviert.");
            await loadAdmin();
          }),
        }),
        "Macropad-Plugin aktivieren (Verbindung mit eigenständiger Macropad-App & ESP32-Direktsteuerung)",
      ),
      d.settings.macropad_plugin_enabled
        ? h(
            "div",
            { class: "plugin-box" },
            h(
              "div",
              { class: "plugin-kv" },
              h("span", { class: "small muted" }, "Server-URL für Macropad-App:"),
              h("code", { class: "mono" }, location.origin),
            ),
            h(
              "div",
              { class: "plugin-kv" },
              h("span", { class: "small muted" }, "Plugin-Verbindungsschlüssel:"),
              h("code", { class: "mono", id: "macropadPluginKey" }, d.settings.macropad_plugin_key || "–"),
            ),
            h(
              "div",
              { class: "btns" },
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: async () => {
                    const key = d.settings.macropad_plugin_key || "";
                    if (key && navigator.clipboard) {
                      await navigator.clipboard.writeText(key).catch(() => {});
                      toast("Plugin-Schlüssel kopiert.");
                    }
                  },
                },
                svgIcon("copy", 14),
                "Schlüssel kopieren",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: act(async () => {
                    const r = await api("/api/admin/plugins/macropad/key", "POST");
                    if (r.macropad_plugin_key) {
                      toast("Neuer Plugin-Schlüssel erzeugt.");
                      await loadAdmin();
                    }
                  }),
                },
                svgIcon("refresh", 14),
                "Schlüssel neu erzeugen",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm primary",
                  onclick: () => go({ type: "macropad" }),
                },
                svgIcon("keypad", 14),
                "Synchronisierte Macropads anzeigen",
              ),
            ),
          )
        : null,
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
      const sm = statusMeta(d);
      const grpText = d.secondary_group_name
        ? `${d.group_name} · Sekundär: ${d.secondary_group_name}`
        : d.group_name || "Unzugeordnet";
      const showWarn = Boolean(d.warning_active && !d.warning_acknowledged);

      return h(
        "div",
        {
          role: "button",
          tabindex: "0",
          class: "device-tile" + (showWarn ? " has-warn" : ""),
          "data-device-id": d.id,
          onclick: () => openDeviceConfigModal(d.id),
          onkeydown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openDeviceConfigModal(d.id);
            }
          },
        },
        showWarn ? makeWarnBangBtn(d, () => refreshDevices()) : null,
        h(
          "div",
          { class: "dt-row1" },
          h("span", { class: `dt-status-pill ${sm.cls}` }, svgIcon(sm.icon, 13), sm.label),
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

  // --- Popup 1: BLE-Gerät hinzufügen ---
  function openAddBlePopup() {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    let tab = "scan";
    let foundList = [];
    let selectedAdv = null;
    let probeResult = null;
    let scanMsg = "";
    let isScanning = false;
    let filterText = "";

    const body = h("div", { style: "display:grid;gap:14px" });
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();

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
        const listBox = h("div", { class: "scan-list" });
        const countEl = h("div", { class: "small muted" });

        function renderScanItems() {
          const q = filterText.trim().toLowerCase();
          const filtered = q
            ? foundList.filter((item) =>
                `${item.name || ""} ${item.address || ""} ${item.plugin_label || ""}`.toLowerCase().includes(q),
              )
            : foundList;
          countEl.textContent = foundList.length
            ? q
              ? `${filtered.length} von ${foundList.length} BLE-Geräten angezeigt`
              : `${foundList.length} BLE-Gerät(e) in der Liste`
            : "";

          if (!filtered.length) {
            setChildren(
              listBox,
              foundList.length
                ? h("p", { class: "muted small", style: "padding:8px" }, "Kein BLE-Gerät entspricht dem Filter.")
                : null,
            );
            return;
          }

          setChildren(
            listBox,
            filtered.map((item) =>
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
                    `${item.address}${typeof item.rssi === "number" && item.rssi < 0 ? ` · ${item.rssi} dBm` : ""} · ${item.plugin_label}`,
                  ),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary sm",
                    onclick: act(async () => {
                      msgCenter.clear();
                      selectedAdv = item;
                      probeResult = await api("/api/ble/probe", "POST", {
                        address: item.address,
                        name: item.name,
                        plugin_id: item.plugin,
                      });
                      renderPopup();
                    }),
                  },
                  selectedAdv?.address === item.address ? "Ausgewählt" : "Verbinden & Prüfen",
                ),
              ),
            ),
          );
        }
        renderScanItems();

        const filterInput = foundList.length
          ? h("input", {
              type: "search",
              value: filterText,
              placeholder: "Gefundene BLE-Geräte filtern (Name, MAC, Profil)…",
              oninput: (e) => {
                filterText = e.target.value;
                renderScanItems();
              },
            })
          : null;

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
                probeResult.services = JSON.parse(JSON.stringify(p.default_services));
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
                msgCenter.clear();
                try {
                  await api("/api/devices/ble", "POST", {
                    name: nameIn.value.trim(),
                    address: selectedAdv.address,
                    plugin_id: probeResult.plugin_id,
                    device_type: probeResult.device_type,
                    manufacturer: probeResult.manufacturer,
                    group_id: +grpSel.value,
                    secondary_group_id: secSel.value ? +secSel.value : null,
                    data_format: fmtSel.value,
                    notifications_enabled: notifyChk.checked,
                    services,
                  });
                  dlg.close();
                  toast(`BLE-Gerät „${nameIn.value.trim()}“ hinzugefügt.`);
                  await refreshDevices();
                } catch (err) {
                  msgCenter.add("error", err.message, err.error_details);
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
          h("div", { class: "dlg-head" }, h("h2", {}, "BLE-Gerät hinzufügen"), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          msgCenter.el,
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                disabled: isScanning,
                onclick: async () => {
                  if (isScanning) return;
                  msgCenter.clear();
                  isScanning = true;
                  renderPopup();
                  try {
                    const r = await api("/api/ble/scan", "POST", {});
                    foundList = r.discovered || [];
                    scanMsg = r.message || "";
                    if (selectedAdv && !foundList.some((x) => x.address === selectedAdv.address)) {
                      selectedAdv = null;
                      probeResult = null;
                    }
                  } catch (err) {
                    msgCenter.add("error", err.message, err.error_details);
                  } finally {
                    isScanning = false;
                    renderPopup();
                  }
                },
              },
              svgIcon("refresh", 16),
              isScanning ? "Scanne BLE-Geräte…" : "BLE-Geräte scannen",
            ),
            navigator.bluetooth
              ? h(
                  "button",
                  {
                    type: "button",
                    onclick: async () => {
                      try {
                        const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true });
                        foundList = foundList.concat({
                          address: dev.id || "WEB-BLE",
                          name: dev.name || "Web-Bluetooth-Gerät",
                          rssi: null,
                          plugin: "generic_gatt",
                          plugin_label: "Generisches GATT-Profil",
                        });
                        renderPopup();
                      } catch (e) {
                        msgCenter.add("warning", e.message || "Web Bluetooth abgebrochen.");
                      }
                    },
                  },
                  "Browser Web Bluetooth",
                )
              : null,
          ),
          scanMsg ? h("div", { class: "notice-box" + (foundList.length ? "" : " warn") }, scanMsg) : null,
          filterInput,
          foundList.length ? countEl : null,
          listBox,
          configForm,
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
          h("div", { class: "dlg-head" }, h("h2", {}, "BLE-Gerät manuell hinzufügen"), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          msgCenter.el,
          h(
            "form",
            {
              style: "display:grid;gap:12px",
              onsubmit: async (e) => {
                e.preventDefault();
                msgCenter.clear();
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
                  msgCenter.add("error", err.message, err.error_details);
                }
              },
            },
            h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("BLE-MAC / Geräte-ID", addrIn)),
            h("div", { class: "cfg-grid" }, field("BLE-Profil / GATT-Vorlage", profSel), field("Datenformat", fmtSel)),
            h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
            h("label", { class: "check" }, notifyChk, "Notifications / Indications aktiv"),
            h("strong", { class: "small" }, "GATT-Services & Characteristics"),
            gattBox,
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

  // --- Popup 2: Angeschlossenen Microcontroller hinzufügen ---
  function openAddMcuPopup() {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    let tab = "search";
    let foundMcus = [];
    let searchMsg = "";
    let selectedMcu = null;

    const body = h("div", { style: "display:grid;gap:14px" });
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();
    const defaultGid = groups.find((g) => g.id !== UNASSIGNED_ID)?.id ?? UNASSIGNED_ID;

    function showTokenResultInModal(res, openEditorOnContinue) {
      setChildren(
        body,
        h(
          "div",
          { class: "dlg-head" },
          h("h2", {}, `Mikrocontroller „${res.device.name}“ gespeichert`),
          h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18)),
        ),
        h(
          "div",
          { class: "modal-msg-item success", role: "status" },
          h("div", { class: "modal-msg-head" }, "Erfolg"),
          h("div", { class: "modal-msg-text" }, "Gerät wurde registriert. Diesen Token einmalig in die Mikrocontroller-Firmware (/ws/device) übernehmen:"),
        ),
        h("pre", { class: "modal-tech-pre", style: "font-size:13px" }, res.token),
        h(
          "div",
          { class: "btns", style: "justify-content:flex-end" },
          h(
            "button",
            {
              type: "button",
              class: "primary",
              onclick: () => {
                dlg.close();
                if (openEditorOnContinue) go({ type: "boards", deviceId: res.device.id });
              },
            },
            openEditorOnContinue ? "Zum Platinen-Editor" : "OK",
          ),
        ),
      );
    }

    function buildMcuForm(preset) {
      const initialBoardId = preset?.board_id && profiles.boards.some((b) => b.id === preset.board_id)
        ? preset.board_id
        : profiles.boards[0]?.id || "esp32-devkit-30";
      const nameIn = h("input", { value: preset?.name || "", placeholder: "z. B. Flur ESP32", maxlength: 60, required: true });
      const boardSel = h(
        "select",
        {},
        profiles.boards.map((b) =>
          h("option", { value: b.id, selected: b.id === initialBoardId }, `${b.name} (${b.manufacturer})${b.verified ? " · Verifiziert" : " · Ungeprüft"}`),
        ),
      );
      const varSel = h("select", {});
      const connSel = h("select", {});
      const protoInfo = h("div", { class: "notice-box" });
      const addrIn = h("input", { class: "mono", value: preset?.address || "/dev/ttyUSB0", required: true });
      const hostIn = h("input", { class: "mono", value: preset?.address && !preset.address.startsWith("/dev") ? preset.address : "", placeholder: "192.168.1.50" });
      const portIn = h("input", { type: "number", value: "81", placeholder: "81 / 1883" });
      const baudIn = h("input", { type: "number", value: "115200" });
      const mqttTopicIn = h("input", { class: "mono", placeholder: "smarthome/mcu1" });
      const grpSel = sel(groupOptions(false), defaultGid, () => {});
      const secSel = sel(groupOptions(true), "", () => {});
      const openEdChk = h("input", { type: "checkbox", checked: true });
      const probeBtn = h("button", { type: "button", class: "sm" }, "Verbindung prüfen");
      const probeStatus = h("span", { class: "small muted" });

      const syncBoardMeta = () => {
        const b = profiles.boards.find((x) => x.id === boardSel.value);
        if (!b) return;
        setChildren(varSel, b.variants.map((v) => h("option", { value: v.id }, `${v.id}: ${v.name}`)));
        const connTypes = b.connection_types || ["usb", "serial"];
        const curConn = preset?.connection_type && connTypes.includes(preset.connection_type) ? preset.connection_type : connTypes[0];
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
        probeStatus.className = "small muted";
        try {
          const r = await api("/api/discovery/microcontrollers/probe", "POST", {
            connection_type: connSel.value,
            host: hostIn.value || addrIn.value,
            port: +portIn.value || undefined,
            serial_port: addrIn.value,
          });
          probeStatus.textContent = r.reachable ? "Erreichbar" : r.error || "Nicht erreichbar";
          probeStatus.className = r.reachable ? "small meta-ok" : "small meta-warn";
          if (r.reachable) {
            msgCenter.add("success", `Verbindungsprüfung über ${connSel.value.toUpperCase()} erfolgreich.`);
          } else {
            msgCenter.add("error", r.error || "Verbindung zum Mikrocontroller fehlgeschlagen.", r.error_details || {
              cause: r.error || "Gerät nicht erreichbar",
              code: "PROBE_FAILED",
              protocol: connSel.value,
              address: hostIn.value || addrIn.value,
              timestamp: new Date().toISOString(),
            });
          }
        } catch (e) {
          probeStatus.textContent = e.message;
          probeStatus.className = "small meta-warn";
          msgCenter.add("error", e.message, e.error_details);
        }
      };

      return h(
        "form",
        {
          class: "cfg-section",
          onsubmit: async (e) => {
            e.preventDefault();
            msgCenter.clear();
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
                discovery_id: preset?.id,
                connection: {
                  host: hostIn.value.trim() || undefined,
                  port: portIn.value ? +portIn.value : undefined,
                  serial_port: addrIn.value.trim(),
                  baud_rate: +baudIn.value || 115200,
                  mqtt_topic: mqttTopicIn.value.trim() || undefined,
                },
              });
              await refreshDevices();
              if (res.token) {
                showTokenResultInModal(res, openEdChk.checked);
              } else {
                dlg.close();
                toast(`Mikrocontroller „${res.device.name}“ gespeichert.`);
                if (openEdChk.checked) go({ type: "boards", deviceId: res.device.id });
              }
            } catch (err) {
              msgCenter.add("error", err.message, err.error_details || {
                cause: err.message,
                code: err.code || `HTTP_${err.status || "ERR"}`,
                protocol: connSel.value,
                address: addrIn.value.trim(),
                timestamp: new Date().toISOString(),
              });
            }
          },
        },
        h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Platine / Modell", boardSel), field("Variante", varSel)),
        protoInfo,
        h("div", { class: "cfg-grid" }, field("Verbindungsart", connSel), field("Adresse (Port / Host / ID)", addrIn)),
        h("div", { class: "cfg-grid" }, field("Host / IP (optional)", hostIn), field("Port", portIn), field("Baudrate", baudIn), field("MQTT-Topic (optional)", mqttTopicIn)),
        h("div", { class: "btns" }, probeBtn, probeStatus),
        h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
        h("label", { class: "check" }, openEdChk, "Nach dem Speichern direkt im Platinen-Editor öffnen"),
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
          "Geräte suchen & verbinden",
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
                h("div", { class: "mono small muted" }, `${m.chip} · ${m.connection_type.toUpperCase()} · ${m.address}`),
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
          h("div", { class: "dlg-head" }, h("h2", {}, "Angeschlossenen Microcontroller hinzufügen"), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          msgCenter.el,
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: act(async () => {
                  msgCenter.clear();
                  const r = await api("/api/discovery/microcontrollers");
                  foundMcus = r.items || [];
                  searchMsg = r.reason || `${foundMcus.length} Gerät(e) gefunden.`;
                  if (!foundMcus.length && r.reason) {
                    msgCenter.add("info", r.reason);
                  }
                  renderMcuPopup();
                }),
              },
              svgIcon("refresh", 16),
              "Angeschlossene Geräte suchen",
            ),
            navigator.serial
              ? h(
                  "button",
                  {
                    type: "button",
                    onclick: async () => {
                      try {
                        await navigator.serial.requestPort();
                        foundMcus = foundMcus.concat({
                          id: `webserial:${Date.now()}`,
                          name: "Web-Serial Mikrocontroller",
                          board_id: "esp32-devkit-30",
                          chip: "ESP32 / Seriell",
                          connection_type: "usb",
                          address: "WebSerial",
                        });
                        renderMcuPopup();
                      } catch (e) {
                        msgCenter.add("warning", e.message || "Web-Serial-Auswahl abgebrochen.");
                      }
                    },
                  },
                  "Browser Web Serial",
                )
              : null,
          ),
          searchMsg ? h("div", { class: "notice-box" + (foundMcus.length ? "" : " warn") }, searchMsg) : null,
          listBox,
          selectedMcu ? buildMcuForm(selectedMcu) : null,
        );
      } else {
        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "Microcontroller manuell konfigurieren"), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          tabBar,
          msgCenter.el,
          buildMcuForm(null),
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
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();
    const [detail, ovNow, logRes] = await Promise.all([
      api(`/api/admin/devices/${did}`),
      api("/api/admin/overview"),
      api(`/api/admin/devices/${did}/logs`).catch(() => ({ logs: [] })),
    ]);
    groups = ovNow.groups || groups;
    const dev = detail.device;
    const devBundles = detail.bundles || [];
    const devLogs = logRes.logs || [];

    if (dev.last_error_details) {
      msgCenter.add(dev.online ? "warning" : "error", dev.last_error_details.cause || dev.error_message, dev.last_error_details);
    }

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

    // BLE specific state
    const bleFmtSel = sel(
      profiles.ble_data_formats.map((f) => [f, f]),
      dev.ble?.data_format || "hex",
      () => {},
    );
    const bleNotifyChk = h("input", { type: "checkbox", checked: dev.ble?.notifications_enabled !== false });
    const bleServices = JSON.parse(JSON.stringify(dev.ble?.services || []));
    const gattBox = h("div", { style: "display:grid;gap:8px" });
    if (dev.kind === "ble") renderGattEditor(bleServices, gattBox);

    // MCU specific sensors/outputs
    const mcuSensors = JSON.parse(JSON.stringify(dev.mcu?.sensors || []));
    const mcuOutputs = JSON.parse(JSON.stringify(dev.mcu?.outputs || []));
    const mcuIoBox = h("div", { style: "display:grid;gap:8px" });
    function paintMcuIo() {
      if (dev.kind !== "microcontroller") return;
      setChildren(
        mcuIoBox,
        h("div", { class: "small muted" }, `Sensoren: ${mcuSensors.map((s) => `${s.name} (Pin ${s.pin})`).join(", ") || "keine"} · Ausgänge: ${mcuOutputs.map((o) => `${o.name} (Pin ${o.pin})`).join(", ") || "keine"}`),
      );
    }
    paintMcuIo();

    const sm = statusMeta(dev);
    const statusBadge = h(
      "span",
      { class: `dt-status-pill ${sm.cls}` },
      svgIcon(sm.icon, 13),
      dev.status === "error" && dev.error_message ? `Fehler: ${dev.error_message}` : sm.label,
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
            msgCenter.clear();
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
              msgCenter.add("error", err.message, err.error_details);
            }
          },
        },
        h(
          "div",
          { class: "dlg-head" },
          h("div", { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap" }, h("h2", {}, dev.name), statusBadge),
          h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18)),
        ),
        msgCenter.el,
        h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Allgemein & Gruppen"),
          h("div", { class: "small muted" }, `${dev.manufacturer} · ${dev.model} · Typ: ${dev.device_type} · UID: ${dev.device_uid} · Verpasste Heartbeats: ${dev.missed_heartbeats || 0}`),
          h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  const r = await api(`/api/admin/devices/${did}/connect`, "POST");
                  msgCenter.add("success", `Verbindung bestätigt (${r.result?.rtt_ms ?? 0} ms).`);
                  await refreshDevices();
                  openDeviceConfigModal(did);
                }),
              },
              "Verbindung prüfen / verbinden",
            ),
            dev.online
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: act(async () => {
                      await api(`/api/admin/devices/${did}/disconnect`, "POST");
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
                      msgCenter.add("info", `Neuer Geräte-Token erzeugt: ${r.token}`);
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
                          const r = await api(`/api/admin/devices/${did}/ble/read`, "POST", {
                            service_uuid: bleServices[0].uuid,
                            characteristic_uuid: bleServices[0].characteristics[0].uuid,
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
              h("h3", {}, "Mikrocontroller & Pin-Konfiguration"),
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
                    onclick: () => extra?.openFirmwareModal(dev),
                  },
                  svgIcon("download", 15),
                  "Firmware (.ino) & OTA",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    onclick: act(async () => {
                      const r = await api(`/api/admin/devices/${did}/ha-discovery`, "POST");
                      toast(r.ok ? "Home-Assistant MQTT Discovery gesendet." : r.error || "MQTT nicht verbunden.");
                    }),
                  },
                  svgIcon("globe", 15),
                  "HA MQTT Discovery",
                ),
              ),
            ),
        devLogs.length
          ? h(
              "details",
              { class: "cfg-section" },
              h("summary", { style: "cursor:pointer;font-weight:600;font-size:13.5px" }, `Kommunikationsprotokoll (${devLogs.length} Einträge)`),
              h(
                "div",
                { class: "modal-msg-center" },
                devLogs.slice(0, 10).map((l) =>
                  h("div", { class: `modal-msg-item ${l.level === "ok" ? "success" : l.level === "warn" ? "warning" : l.level === "error" ? "error" : "info"}` }, `${l.at.slice(11, 19)} · ${l.protocol.toUpperCase()} · ${l.message}`),
                ),
              ),
            )
          : null,
        h(
          "div",
          { class: "btns", style: "justify-content:space-between" },
          h(
            "button",
            {
              type: "button",
              class: "danger",
              onclick: act(async () => {
                const bundleWarn = devBundles.length
                  ? ` ${devBundles.length} verknüpfte Bündel werden dabei ebenfalls unwiderruflich entfernt.`
                  : " Diese Aktion kann nicht rückgängig gemacht werden.";
                const ok = await confirmDialog(
                  `Gerät „${dev.name}“ löschen?`,
                  `Das Gerät wird dauerhaft aus SmartHome entfernt.${bundleWarn}`,
                  "Gerät löschen",
                  true,
                );
                if (!ok) return;
                await api(`/api/admin/devices/${did}`, "DELETE");
                dlg.close();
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
      h(
        "div",
        { class: "bar-actions" },
        h("button", { type: "button", onclick: () => refreshDevices() }, svgIcon("refresh", 15), "Aktualisieren"),
        h("button", { type: "button", onclick: () => extra?.openIntegrationsWizard(groups, refreshDevices) }, svgIcon("globe", 15), "Drittanbieter verbinden"),
        addWrap,
      ),
    ),
    outerBox,
  );

  sse?.close();
  sse = new EventSource("/api/admin/stream");
  sse.addEventListener("device.online", () => refreshDevices());
  sse.addEventListener("device.offline", () => refreshDevices());

  renderOptionsDock();
});

function renderMacropadDownloadsButtons(downloads, serverDir, onBuilt) {
  const makeBuildBtn = (label, primary) =>
    onBuilt
      ? h(
          "button",
          {
            type: "button",
            class: primary ? "sm primary" : "sm",
            onclick: act(async (e) => {
              const btn = e.currentTarget;
              const origText = btn.textContent;
              btn.disabled = true;
              btn.textContent = "Erstelle App-Dateien (.exe & Linux)...";
              try {
                await api("/api/admin/macropad-app/build", "POST");
                toast("Windows .exe & Linux-App erfolgreich erstellt.");
                await onBuilt();
              } finally {
                btn.disabled = false;
                btn.textContent = origText;
              }
            }),
          },
          label,
        )
      : null;

  const available = (downloads || []).filter((item) => item.available);
  if (!available.length) {
    return h(
      "div",
      { class: "dl-missing-box" },
      h(
        "div",
        { class: "small muted" },
        "Auf diesem Server sind die Desktop-Installationsdateien (.exe & Linux) noch nicht erstellt.",
      ),
      makeBuildBtn("Jetzt auf Server erstellen (.exe & Linux)", true),
    );
  }
  return h(
    "div",
    { class: "btns" },
    available.map((item) => {
      const mb = item.size_bytes ? ` (${(item.size_bytes / (1024 * 1024)).toFixed(1)} MB)` : "";
      return h(
        "a",
        {
          class: item.id === "win" ? "btn-link sm primary" : "btn-link sm",
          href: item.url,
          download: item.file,
        },
        `${item.label} herunterladen${mb}`,
      );
    }),
    makeBuildBtn("Neu erstellen (.exe & Linux)", false),
  );
}

// --- Optionales Macropad-Plugin Übersicht & Live-Test ---
let activeMacropadPluginId = "";

const loadMacropadPluginView = act(async () => {
  if (me.role !== "admin") {
    setChildren($("#view"), h("p", { class: "empty" }, "Nur für Administratoren verfügbar."));
    return;
  }
  if (!me.features?.macropad_plugin) {
    setChildren(
      $("#view"),
      h(
        "section",
        { class: "panel" },
        h("h1", {}, "Macropad-Plugin ist deaktiviert"),
        h(
          "p",
          { class: "muted" },
          "Das Macropad-Plugin ist ein optionales Server-Feature. Aktiviere es in der Verwaltung unter „Bündel & Geräte → Optionale Erweiterungen & Plugins“.",
        ),
        h(
          "div",
          { class: "btns" },
          h(
            "button",
            {
              type: "button",
              class: "primary",
              onclick: () => {
                adminTab = "bundles";
                go({ type: "admin" });
              },
            },
            "In Verwaltung öffnen",
          ),
        ),
      ),
    );
    return;
  }

  const [data, targets, dlData] = await Promise.all([
    api("/api/plugins/macropad/controllers"),
    api("/api/plugins/macropad/targets"),
    api("/api/admin/macropad-app/downloads").catch(() => ({ downloads: [] })),
  ]);
  const bundleNames = new Map((targets.bundles || []).map((b) => [b.id, `${b.name} (${b.group_name})`]));
  const groupNames = new Map((targets.groups || []).map((g) => [g.id, g.name]));

  const controllers = data.controllers || [];
  const logs = data.logs || [];

  if (controllers.length && !controllers.some((c) => c.id === activeMacropadPluginId)) {
    activeMacropadPluginId = controllers[0].id;
  }
  const activeCtrl = controllers.find((c) => c.id === activeMacropadPluginId) || controllers[0] || null;

  const MP_TRIGGER_LABELS = {
    click: "Einzelklick",
    double_click: "Doppelklick",
    triple_click: "Dreifachklick",
    hold: "Gedrückt halten",
    release: "Loslassen",
    rotate_cw: "Drehen +",
    rotate_ccw: "Drehen −",
  };
  const MP_ACTION_LABELS = {
    toggle: "Umschalten",
    on: "Einschalten",
    off: "Ausschalten",
    dim: "Helligkeit anpassen",
    color: "Farbe ändern",
    effect: "Effekt starten",
    stop_effect: "Effekt stoppen",
    next_profile: "Nächstes Profil",
    set_profile: "Profil wechseln",
  };

  const actionSummary = (ctrl, bind) => {
    const profTag =
      bind.profile_index !== null && bind.profile_index !== undefined
        ? `[${ctrl.profiles?.[bind.profile_index]?.name || `Profil ${Number(bind.profile_index) + 1}`}] `
        : "";
    const trigLabel = MP_TRIGGER_LABELS[bind.trigger] || bind.trigger;
    const actLabel = MP_ACTION_LABELS[bind.action] || bind.action;
    if (bind.action === "next_profile") {
      return `${profTag}${trigLabel} → Nächstes Profil`;
    }
    if (bind.action === "set_profile") {
      const tp = ctrl.profiles?.[bind.target_profile_index ?? 0];
      return `${profTag}${trigLabel} → Profil: ${tp?.name || `#${Number(bind.target_profile_index ?? 0) + 1}`}`;
    }
    if (bind.target_kind === "direct_led" && bind.direct_target_id) {
      const dt = (ctrl.direct_targets || []).find((t) => t.id === bind.direct_target_id);
      return `${profTag}${trigLabel} → Direkt-LED: ${dt?.name || bind.direct_target_id} (${actLabel})`;
    }
    const target =
      bind.bundle_id != null
        ? bundleNames.get(bind.bundle_id) || `Bündel #${bind.bundle_id}`
        : bind.group_id != null
          ? groupNames.get(bind.group_id) || `Gruppe #${bind.group_id}`
          : "–";
    return `${profTag}${trigLabel} → ${actLabel} (${target})`;
  };

  const renderControllerPanel = (ctrl) => {
    const activeProf = ctrl.profiles?.[ctrl.active_profile ?? 0];
    const sledMode =
      ctrl.status_leds?.mode === "triple_ws2812"
        ? `3× WS2812 (GPIO ${ctrl.status_leds.ws2812_pin ?? 4})`
        : ctrl.status_leds?.mode === "triple_gpio"
          ? `3× Status-LED (${(ctrl.status_leds.pins || []).join("/")})`
          : ctrl.status_leds?.mode || "Standard";
    const directTargets = ctrl.direct_targets || [];
    const profiles = ctrl.profiles || [];
    const ctrlOnline = Boolean(ctrl.device_online);

    return h(
      "section",
      {
        class: "panel",
        id: `mp-panel-${ctrl.id}`,
        role: "tabpanel",
        "aria-labelledby": `mp-tab-${ctrl.id}`,
        tabindex: "0",
      },
      h(
        "div",
        { class: "devices-outer-head" },
        h(
          "div",
          {},
          h(
            "div",
            { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px" },
            h("h2", {}, ctrl.name),
            h(
              "span",
              { class: `dt-status-pill ${ctrlOnline ? "online" : "offline"}` },
              svgIcon(ctrlOnline ? "check" : "offline", 13),
              ctrlOnline ? "Online" : "Offline",
            ),
          ),
          h(
            "div",
            { class: "small muted" },
            `${ctrl.board_id} · ${ctrl.cols}×${ctrl.rows} · ${ctrl.wiring_mode === "matrix" ? "Matrix" : "Direkte GPIOs"} · Profil: ${activeProf?.name || `#${(ctrl.active_profile ?? 0) + 1}`} (${profiles.length || 1} Profile) · LEDs: ${sledMode}`,
          ),
        ),
        h(
          "div",
          { class: "btns" },
          ctrl.smarthome_device_id
            ? h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () => go({ type: "boards", deviceId: ctrl.smarthome_device_id }),
                },
                "Platinen-Editor",
              )
            : null,
          h(
            "button",
            {
              type: "button",
              class: "sm danger",
              onclick: act(async () => {
                const ok = await confirmDialog(
                  `Macropad „${ctrl.name}“ vom Server entfernen?`,
                  "Die gespeicherte Synchronisation dieses Macropads wird vom Server entfernt. Das lokale Projekt in Macropad Studio bleibt davon unberührt.",
                  "Macropad entfernen",
                  true,
                );
                if (!ok) return;
                await api(`/api/plugins/macropad/controllers/${encodeURIComponent(ctrl.id)}`, "DELETE");
                if (activeMacropadPluginId === ctrl.id) activeMacropadPluginId = "";
                toast("Macropad entfernt.");
                loadMacropadPluginView();
              }),
            },
            "Entfernen",
          ),
        ),
      ),
      profiles.length || directTargets.length
        ? h(
            "div",
            { class: "mp-summary-row" },
            profiles.map((p, idx) =>
              h(
                "span",
                {
                  class: `mp-summary-tag${idx === (ctrl.active_profile ?? 0) ? " is-active" : ""}`,
                },
                `${p.name} (${p.mode === "macro" ? "Makro/HID" : "LED & Geräte"})`,
              ),
            ),
            directTargets.map((dt) =>
              h(
                "span",
                { class: "mp-summary-tag" },
                `Direkt-LED: ${dt.name} (${dt.ble_protocol || dt.transport})`,
              ),
            ),
          )
        : null,
      h(
        "div",
        { class: "mp-controls-grid" },
        (ctrl.controls || []).map((c) =>
          h(
            "div",
            { class: "mp-ctrl-card" },
            h(
              "div",
              { class: "mp-ctrl-head" },
              h("strong", {}, c.label),
              h("span", { class: "small muted" }, c.kind === "encoder" ? "Drehgeber" : "Taste"),
            ),
            h(
              "div",
              { class: "mp-ctrl-binds" },
              (c.bindings || []).length
                ? c.bindings.map((b) => h("div", { class: "small" }, actionSummary(ctrl, b)))
                : h("span", { class: "small muted" }, "Nur lokal / keine SmartHome-Aktion"),
            ),
            (c.bindings || []).length
              ? h(
                  "div",
                  { class: "btns" },
                  c.bindings.map((b) =>
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm",
                        onclick: act(async () => {
                          const res = await api(
                            `/api/plugins/macropad/controllers/${encodeURIComponent(ctrl.id)}/trigger`,
                            "POST",
                            { control_id: c.id, trigger: b.trigger, steps: 1 },
                          );
                          toast(res.message || "Ausgeführt.");
                          loadMacropadPluginView();
                        }),
                      },
                      `Test: ${MP_TRIGGER_LABELS[b.trigger] || b.trigger}`,
                    ),
                  ),
                )
              : null,
          ),
        ),
      ),
    );
  };

  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, "Macropad-Plugin"),
        h("span", { class: "bar-meta" }, "Synchronisierte Macropads aus Macropad Studio & ESP32-Steuerung"),
      ),
      h(
        "div",
        { class: "bar-actions" },
        h("button", { type: "button", onclick: () => loadMacropadPluginView() }, svgIcon("refresh", 15), "Aktualisieren"),
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              adminTab = "bundles";
              go({ type: "admin" });
            },
          },
          "Plugin-Schlüssel & Einstellungen",
        ),
      ),
    ),
    activeCtrl
      ? h(
          "div",
          { class: "mp-list" },
          h(
            "nav",
            { class: "mp-tabs", role: "tablist", "aria-label": "Synchronisierte Macropads" },
            controllers.map((ctrl, idx) => {
              const isSel = ctrl.id === activeCtrl.id;
              const ctrlOnline = Boolean(ctrl.device_online);
              return h(
                "button",
                {
                  type: "button",
                  id: `mp-tab-${ctrl.id}`,
                  role: "tab",
                  "aria-selected": isSel ? "true" : "false",
                  "aria-controls": `mp-panel-${ctrl.id}`,
                  tabindex: isSel ? "0" : "-1",
                  class: `mp-tab${isSel ? " active" : ""}`,
                  onclick: () => {
                    activeMacropadPluginId = ctrl.id;
                    loadMacropadPluginView();
                  },
                  onkeydown: (e) => {
                    let next = null;
                    if (e.key === "ArrowRight") next = (idx + 1) % controllers.length;
                    else if (e.key === "ArrowLeft") next = (idx - 1 + controllers.length) % controllers.length;
                    else if (e.key === "Home") next = 0;
                    else if (e.key === "End") next = controllers.length - 1;
                    if (next === null) return;
                    e.preventDefault();
                    activeMacropadPluginId = controllers[next].id;
                    loadMacropadPluginView().then(() => {
                      $(`#mp-tab-${activeMacropadPluginId}`)?.focus();
                    });
                  },
                },
                svgIcon(ctrlOnline ? "check" : "offline", 14),
                h("span", {}, ctrl.name),
                h("span", { class: "small muted" }, `${ctrl.cols}×${ctrl.rows}`),
              );
            }),
          ),
          renderControllerPanel(activeCtrl),
        )
      : h(
          "section",
          { class: "panel" },
          h(
            "p",
            { class: "empty" },
            "Noch kein Macropad synchronisiert. Verbinde Macropad Studio unter „Pins & LEDs → 3. SmartHome“ mit diesem Server.",
          ),
        ),
    logs.length
      ? h(
          "section",
          { class: "panel" },
          h("h2", {}, "Letzte Macropad-Ereignisse"),
          h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Zeit"), h("th", {}, "Quelle"), h("th", {}, "Steuerelement"), h("th", {}, "Ergebnis")),
              logs.slice(0, 15).map((l) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "mono small" }, String(l.at || "").slice(11, 19)),
                  h("td", { class: "mono small" }, String(l.source || "").toUpperCase()),
                  h("td", { class: "mono small" }, `${l.control_id} (${l.trigger})`),
                  h("td", {}, l.summary),
                ),
              ),
            ),
          ),
        )
      : null,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Macropad Studio Desktop-App"),
      h("p", { class: "muted small" }, "Eigenständige Anwendung zum Programmieren und Flashen ohne Browser-Einschränkungen."),
      renderMacropadDownloadsButtons(dlData?.downloads || [], dlData?.server_dir, () => loadMacropadPluginView()),
    ),
  );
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

async function enableWebPushOnThisBrowser() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    toast("Dieser Browser unterstützt kein Web Push.");
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    toast("Push-Berechtigung wurde nicht erteilt.");
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const { public_key } = await api("/api/notifications/vapid-public-key");
  const raw = atob(public_key.replace(/-/g, "+").replace(/_/g, "/"));
  const keyBuf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) keyBuf[i] = raw.charCodeAt(i);
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBuf });
  await api("/api/notifications/subscribe", "POST", sub.toJSON());
  toast("Dieses Gerät empfängt ab sofort Push-Benachrichtigungen.");
}

const extra = window.SHExtra
  ? window.SHExtra({
      $,
      h,
      setChildren,
      api,
      act,
      toast,
      confirmDialog,
      openDialog,
      svgIcon,
      getMe: () => me,
      go,
      field,
      sel,
      store,
      refreshFavorites,
      isFavorite,
      renderOptionsDock,
      createModalMessageCenter,
      bundleViewControl: (b) => widgetBody(b),
      enableWebPushOnThisBrowser,
      t,
    })
  : null;

initStaticBrandAndTheme();
loadAuthConfig();
boot();
