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
let toastClickHandler = null;
function toast(msg, kind = "info", opts = null) {
  const tEl = $("#toast");
  if (!tEl) return;
  const resolvedKind =
    kind === "success" || kind === "warn" || kind === "error" || kind === "info"
      ? kind
      : /fehler|fehlgeschlagen|nicht erreichbar|abgelehnt|ungültig|keine berechtigung/i.test(String(msg || ""))
        ? "error"
        : /gespeichert|ausgeführt|erstellt|angenommen|dupliziert|gelöscht|aktualisiert|eingeschaltet|ausgeschaltet|gebunden|ok\b/i.test(String(msg || ""))
          ? "success"
          : /hinweis|achtung|offline|kein |keine /i.test(String(msg || ""))
            ? "warn"
            : "info";
  tEl.className = `show toast-${resolvedKind}${opts?.onClick ? " toast-clickable" : ""}`;
  tEl.textContent = "";
  const iconName = resolvedKind === "success" ? "check" : resolvedKind === "warn" ? "warn" : resolvedKind === "error" ? "alert" : "info";
  tEl.append(h("span", { class: "toast-ico", "aria-hidden": "true" }, svgIcon(iconName, 16)));
  const txt = h("span", { class: "toast-text" }, String(msg || ""));
  tEl.append(txt);
  if (opts?.actionLabel) {
    tEl.append(h("span", { class: "toast-action" }, opts.actionLabel));
  }
  if (toastClickHandler) {
    tEl.removeEventListener("click", toastClickHandler);
    toastClickHandler = null;
  }
  if (typeof opts?.onClick === "function") {
    toastClickHandler = () => {
      tEl.classList.remove("show");
      clearTimeout(toastT);
      opts.onClick();
    };
    tEl.addEventListener("click", toastClickHandler);
  }
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    tEl.classList.remove("show");
    if (toastClickHandler) {
      tEl.removeEventListener("click", toastClickHandler);
      toastClickHandler = null;
    }
  }, opts?.durationMs || (opts?.onClick ? 7000 : 3400));
}

async function withBusyButton(btn, busyLabel, fn, opts = null) {
  if (!btn || btn.dataset.busy === "1") return;
  btn.dataset.busy = "1";
  const prevDisabled = btn.disabled;
  const prevNodes = Array.from(btn.childNodes);
  btn.disabled = true;
  btn.classList.remove("btn-ok", "btn-err");
  btn.classList.add("is-busy");
  btn.setAttribute("aria-busy", "true");
  btn.replaceChildren(h("span", { class: "btn-spin", "aria-hidden": "true" }), busyLabel || "Wird ausgeführt …");
  let failed = false;
  try {
    return await fn();
  } catch (err) {
    failed = true;
    toast(err?.message || "Aktion fehlgeschlagen.", "error");
    return undefined;
  } finally {
    btn.classList.remove("is-busy");
    btn.removeAttribute("aria-busy");
    const flashMs = opts?.flashMs ?? 0;
    const flashLabel = failed ? opts?.errLabel : opts?.okLabel;
    if (flashLabel && flashMs > 0) {
      btn.classList.add(failed ? "btn-err" : "btn-ok");
      btn.replaceChildren(svgIcon(failed ? "alert" : "check", 14), flashLabel);
      setTimeout(() => {
        btn.classList.remove("btn-ok", "btn-err");
        btn.dataset.busy = "0";
        btn.disabled = prevDisabled;
        if (btn.isConnected) btn.replaceChildren(...prevNodes);
      }, flashMs);
    } else {
      btn.dataset.busy = "0";
      btn.disabled = prevDisabled;
      if (btn.isConnected) btn.replaceChildren(...prevNodes);
    }
  }
}

let navCollapsed = false;
try {
  navCollapsed = localStorage.getItem("sh_nav_collapsed") === "1";
} catch {
  navCollapsed = false;
}
let settingsOverlayOpen = false;
let prevNonAdminView = null;

let csrfToken = "";
let fallbackSessionToken = "";
try {
  fallbackSessionToken = sessionStorage.getItem("sh_preview_session") || "";
} catch {
  fallbackSessionToken = "";
}

function setFallbackSessionToken(tok) {
  fallbackSessionToken = tok ? String(tok) : "";
  try {
    if (fallbackSessionToken) sessionStorage.setItem("sh_preview_session", fallbackSessionToken);
    else sessionStorage.removeItem("sh_preview_session");
  } catch {
    // ignore storage errors
  }
}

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
  if (fallbackSessionToken) {
    headers["Authorization"] = `Bearer ${fallbackSessionToken}`;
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
    setFallbackSessionToken("");
    showLogin();
    throw new Error("Sitzung abgelaufen. Bitte erneut anmelden.");
  }
  if (!r.ok) {
    const raw = typeof d.detail === "string" ? d.detail : d.detail?.message || "";
    const err = new Error(formatUiError(raw, r.status));
    err.status = r.status;
    err.detail = d.detail;
    err.code = d.code || d.error_details?.code || null;
    err.error_details =
      d.error_details ||
      d.detail?.error_details ||
      (typeof d.detail === "object" && d.detail ? d.detail : null) ||
      (d.code || d.hint || d.raw_log
        ? { code: d.code, cause: raw, hint: d.hint, address: d.port, raw_log: d.raw_log }
        : null);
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

// --- Einheitliches Theme (delegiert an SHTheme mit Fallback) ---
try {
  if (window.SHTheme) {
    window.SHTheme.applyPrefs(window.SHTheme.loadPrefs(), false);
  } else {
    const savedTheme = localStorage.getItem("theme");
    if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  }
} catch {
  // ignore
}

function isDarkTheme() {
  if (window.SHTheme) return window.SHTheme.isDark();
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
  let next;
  if (window.SHTheme) {
    next = window.SHTheme.toggleMode();
  } else {
    next = isDarkTheme() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // ignore
    }
  }
  syncThemeButtons();
  announce(next === "dark" ? "Dunkelmodus aktiviert." : "Hellmodus aktiviert.");
}
window.addEventListener("sh:themechange", () => syncThemeButtons());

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
    if (details.hint) lines.push(`Hinweis: ${details.hint}`);
    if (details.raw_log) lines.push(`\n--- Auszug ---\n${details.raw_log}`);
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
  setChildren($("#setupBrand"), logoSvg(28), h("span", {}, "Smarthome"));
  setChildren($("#loginBrand"), logoSvg(28), h("span", {}, "Smarthome"));
  setChildren($("#logoHome"), logoSvg(26), h("span", {}, "Smarthome"));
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
    if (view.type === "dashboard") loadDashboardHubView();
    else if (view.type === "flows") loadFlowEditorView();
    else if (view.type === "favorites") extra?.loadFavoritesView();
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
  stopPairingPoll();
  pendingPairings = [];
  renderPairingBanner(true);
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
    if (res.session_token) setFallbackSessionToken(res.session_token);
    $("#setupErr").textContent = "";
    e.target.reset();
    const ok = await boot();
    if (!ok) {
      $("#loginErr").textContent = "Sitzung konnte im Browser nicht gespeichert werden. Bitte Cookies für diese Vorschau erlauben oder in neuem Tab öffnen.";
    }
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
    if (res.session_token) setFallbackSessionToken(res.session_token);
    $("#loginErr").textContent = "";
    e.target.reset();
    const ok = await boot();
    if (!ok) {
      $("#loginErr").textContent = "Anmeldung erfolgreich, aber der Browser hat die Sitzung blockiert. Bitte Cookies für die Vorschau erlauben oder in neuem Tab öffnen.";
    }
  } catch (err) {
    $("#loginErr").textContent = err.message;
  }
});

function modOn(id) {
  if (!me?.modules) return id !== "energy_management" && id !== "ui_compact_views";
  if (id in me.modules) return Boolean(me.modules[id]);
  return id !== "energy_management" && id !== "ui_compact_views";
}

function applyUiModuleFlags() {
  if (!document.body) return;
  document.body.classList.toggle("is-compact-ui", modOn("ui_compact_views"));
  document.body.classList.toggle("no-extra-animations", !modOn("ui_extra_animations"));
  document.body.classList.toggle("no-extra-status-badges", !modOn("ui_extra_status_badges"));
}

function initialRouteForUser() {
  const boardMatch = location.hash.match(/^#\/boards(?:\/(\d+))?$/);
  const wantsBoards = location.pathname.startsWith("/boards") || Boolean(boardMatch);
  if (wantsBoards && me.role === "admin" && modOn("mcu_management")) {
    return { type: "boards", deviceId: boardMatch?.[1] ? Number(boardMatch[1]) : null };
  }
  if (location.hash === "#/dashboard" && modOn("custom_dashboard")) return { type: "dashboard" };
  if (location.hash === "#/flows" && modOn("visual_flow_editor")) return { type: "flows" };
  if (location.hash === "#/favorites" && modOn("favorites")) return { type: "favorites" };
  if (location.hash === "#/scenes" && modOn("advanced_scenes")) return { type: "scenes" };
  if (location.hash === "#/automations" && modOn("schedules")) return { type: "automations" };
  if (location.hash === "#/energy" && modOn("energy_management")) return { type: "energy" };
  if (location.hash === "#/messages" && modOn("notification_center")) return { type: "messages" };
  if (location.hash === "#/devices" && me.role === "admin" && modOn("mcu_management")) return { type: "devices" };
  if (location.hash === "#/admin" && me.role === "admin") return { type: "admin" };
  if (modOn("custom_dashboard")) return { type: "dashboard" };
  return me.groups[0]
    ? { type: "group", gid: me.groups[0].id }
    : me.role === "admin"
      ? { type: "devices" }
      : { type: "none" };
}

function goHomeDashboard() {
  if (!me) return;
  const target = modOn("custom_dashboard")
    ? { type: "dashboard" }
    : me.groups[0]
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
    return false;
  }
  try {
    me = await api("/api/me");
    if (me.csrf_token) csrfToken = me.csrf_token;
  } catch {
    setFallbackSessionToken("");
    await showLogin();
    return false;
  }
  await refreshFavorites();
  $("#setup").hidden = true;
  $("#login").hidden = true;
  $("#app").hidden = false;
  syncThemeButtons();
  connect();
  if (me.role === "admin") {
    startPairingPoll();
    loadPendingPairings();
  } else {
    stopPairingPoll();
    pendingPairings = [];
    renderPairingBanner(true);
  }
  go(initialRouteForUser());
  return true;
}

function connect() {
  ws?.close();
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/ui`);
  ws.onopen = () => {
    retry = 1000;
    if (me?.role === "admin") loadPendingPairings();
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

let pendingPairings = [];
let pairingMetaCache = { devices: [], groups: [], users: [], loadedAt: 0 };
const pairingBusyIds = new Set();
let pairingPollTimer = null;
let lastPairingRenderSig = "";

function eligibleMacropadUsers(usersList) {
  return (usersList || []).filter((u) => u && u.role === "user" && u.active);
}

function formatUserPermSummary(userObj, groupsList) {
  if (!userObj) return "";
  const levels = userObj.levels || {};
  const parts = [];
  for (const g of groupsList || []) {
    if (g.id === 1) continue;
    const lv = levels[g.id] || levels[String(g.id)] || "keine";
    if (lv !== "keine") parts.push(`${g.name}: ${lv}`);
  }
  return parts.length ? parts.slice(0, 3).join(", ") + (parts.length > 3 ? " …" : "") : "keine Gruppen-Rechte";
}

function stopPairingPoll() {
  if (pairingPollTimer) {
    clearInterval(pairingPollTimer);
    pairingPollTimer = null;
  }
}

function startPairingPoll() {
  stopPairingPoll();
  if (!me || me.role !== "admin") return;
  pairingPollTimer = setInterval(() => {
    if (me?.role === "admin" && !document.hidden) {
      loadPendingPairings();
    }
  }, 3500);
}

window.addEventListener("focus", () => {
  if (me?.role === "admin" && !$("#app").hidden) loadPendingPairings();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && me?.role === "admin" && !$("#app").hidden) loadPendingPairings();
});

$("#pairingTopbarBtn")?.addEventListener("click", () => {
  go({ type: "messages" });
});

function pairingSignature(list) {
  const userIds = eligibleMacropadUsers(pairingMetaCache.users).map((u) => `${u.id}:${u.name}`);
  return JSON.stringify([
    userIds,
    (list || []).map((r) => [
      r.id,
      r.kind || "device",
      r.connected !== false,
      r.matched_device_id || null,
      r.chip || "",
      r.mac || "",
      r.name || "",
      pairingBusyIds.has(r.id),
    ]),
  ]);
}

async function ensurePairingAdminMeta(force = false) {
  if (!me || me.role !== "admin") return pairingMetaCache;
  if (!force && Date.now() - pairingMetaCache.loadedAt < 10000 && pairingMetaCache.loadedAt > 0) {
    pairingMetaCache.groups = Array.isArray(me?.groups) ? me.groups : pairingMetaCache.groups;
    return pairingMetaCache;
  }
  try {
    const ov = await api("/api/admin/overview");
    const devs = Array.isArray(ov?.devices) ? ov.devices : [];
    pairingMetaCache = {
      devices: devs.filter((d) => d.kind === "microcontroller"),
      groups: Array.isArray(ov?.groups) ? ov.groups : Array.isArray(me?.groups) ? me.groups : [],
      users: Array.isArray(ov?.users) ? ov.users : [],
      loadedAt: Date.now(),
    };
  } catch {
    // fallback safely
  }
  return pairingMetaCache;
}

async function loadPendingPairings() {
  if (!me || me.role !== "admin") return;
  try {
    const prevSig = pairingSignature(pendingPairings);
    const [res] = await Promise.all([api("/api/admin/pairing-requests"), ensurePairingAdminMeta(false)]);
    pendingPairings = Array.isArray(res?.requests) ? res.requests : [];
    const nextSig = pairingSignature(pendingPairings);
    renderPairingBanner(prevSig !== nextSig);
    if (prevSig !== nextSig) {
      if (view.type === "devices") loadDevicesView();
    }
  } catch {
    // ignore transient error
  }
}

function buildPairingCard(req) {
  const isStudio = req.kind === "macropad_studio";
  const mcuDevices = pairingMetaCache.devices || [];
  const groups = pairingMetaCache.groups.length ? pairingMetaCache.groups : me.groups || [];
  const mpUsers = eligibleMacropadUsers(pairingMetaCache.users);
  const defaultMode = req.matched_device_id ? `link:${req.matched_device_id}` : "create";
  const matchedDev = req.matched_device_id ? mcuDevices.find((d) => d.id === req.matched_device_id) : null;
  const initialRole = matchedDev
    ? matchedDev.device_role || "microcontroller"
    : req.controller_id
      ? "macropad"
      : "microcontroller";
  const initialMpUserId = matchedDev?.macropad_user_id
    ? String(matchedDev.macropad_user_id)
    : mpUsers[0]?.id
      ? String(mpUsers[0].id)
      : "";

  const targetSel = !isStudio
    ? h(
        "select",
        { "aria-label": "Zielgerät oder Neuanlage wählen", class: "pairing-select" },
        h("option", { value: "create", selected: defaultMode === "create" }, "Als neues Gerät anlegen"),
        mcuDevices.map((d) =>
          h(
            "option",
            { value: `link:${d.id}`, selected: defaultMode === `link:${d.id}` },
            `Verknüpfen mit: ${d.name} (#${d.id}${d.mac ? " · " + d.mac : ""})`,
          ),
        ),
      )
    : null;
  const nameIn = !isStudio
    ? h("input", {
        type: "text",
        class: "pairing-name-input",
        value: req.name || req.chip || "ESP32",
        maxlength: 60,
        placeholder: "Gerätename",
        "aria-label": "Gerätename",
      })
    : null;
  const groupSel = !isStudio
    ? h(
        "select",
        { "aria-label": "Gruppe", class: "pairing-group-select" },
        groups.map((g) => h("option", { value: String(g.id), selected: g.id === 1 }, g.name)),
      )
    : null;
  const roleSel = !isStudio
    ? h(
        "select",
        { "aria-label": "Gerätetyp (Macropad oder Microcontroller)", class: "pairing-role-select" },
        h("option", { value: "microcontroller", selected: initialRole === "microcontroller" }, "Normaler Microcontroller"),
        h("option", { value: "macropad", selected: initialRole === "macropad" }, "Macropad (Benutzer-Berechtigung)"),
      )
    : null;
  const userSel = !isStudio
    ? h(
        "select",
        { "aria-label": "Ausführender Server-Benutzer", class: "pairing-user-select" },
        mpUsers.length
          ? mpUsers.map((u) =>
              h(
                "option",
                { value: String(u.id), selected: String(u.id) === initialMpUserId },
                `${u.name} (${formatUserPermSummary(u, groups)})`,
              ),
            )
          : h("option", { value: "" }, "Kein aktiver Benutzer (role: user) vorhanden"),
      )
    : null;
  const roleHintEl = !isStudio ? h("div", { class: "pairing-role-hint" }) : null;
  const newFieldsWrap = !isStudio ? h("div", { class: "pairing-create-fields" }, nameIn, groupSel) : null;
  if (targetSel && roleSel && userSel && newFieldsWrap && roleHintEl) {
    const syncRoleUi = () => {
      const isMp = roleSel.value === "macropad";
      userSel.hidden = !isMp;
      userSel.disabled = !isMp || mpUsers.length === 0;
      if (!isMp) {
        roleHintEl.className = "pairing-role-hint";
        roleHintEl.textContent = "Standard-Microcontroller: liefert Sensordaten und steuert eigene Ausgänge.";
      } else if (!mpUsers.length) {
        roleHintEl.className = "pairing-role-hint warn";
        roleHintEl.textContent = "Hinweis: Lege zuerst unter Verwaltung → Benutzer einen normalen Benutzer an (keine Admin-Rechte).";
      } else {
        const picked = mpUsers.find((u) => String(u.id) === userSel.value) || mpUsers[0];
        roleHintEl.className = "pairing-role-hint";
        roleHintEl.textContent = `Befehle dieses Macropads werden mit den Rechten von „${picked?.name || ""}“ ausgeführt.`;
      }
    };
    const syncTargetMode = () => {
      newFieldsWrap.hidden = targetSel.value !== "create";
      if (targetSel.value.startsWith("link:")) {
        const devId = Number(targetSel.value.slice(5));
        const linked = mcuDevices.find((d) => d.id === devId);
        if (linked) {
          roleSel.value = linked.device_role || "microcontroller";
          if (linked.macropad_user_id && mpUsers.some((u) => u.id === linked.macropad_user_id)) {
            userSel.value = String(linked.macropad_user_id);
          } else if (mpUsers[0]) {
            userSel.value = String(mpUsers[0].id);
          }
        }
      }
      syncRoleUi();
    };
    targetSel.addEventListener("change", syncTargetMode);
    roleSel.addEventListener("change", syncRoleUi);
    userSel.addEventListener("change", syncRoleUi);
    syncTargetMode();
  }

  const busy = pairingBusyIds.has(req.id);
  const tokenHint = isStudio
    ? req.token_supplied
      ? "Plugin-Schlüssel stimmt nicht überein (ignoriert)"
      : "Ohne Plugin-Schlüssel"
    : req.token_supplied
      ? "Token stimmt nicht überein (ignoriert)"
      : "Ohne Geräte-Token";
  const metaParts = [
    req.chip || (isStudio ? "Macropad Studio" : "MCU"),
    req.mac ? `MAC ${req.mac}` : isStudio ? null : "ohne MAC",
    req.controller_id ? `Controller ${req.controller_id}` : null,
    req.fw ? `FW ${req.fw}` : null,
    req.remote_ip ? `IP ${req.remote_ip}` : null,
    tokenHint,
  ].filter(Boolean);

  return h(
    "div",
    { class: "pairing-card", "data-pairing-id": req.id },
    h(
      "div",
      { class: "pairing-main" },
      h(
        "div",
        { class: "pairing-head" },
        h("span", { class: "pairing-badge" }, isStudio ? "Macropad Studio-Anfrage" : "Neue Verbindungsanfrage"),
        h("strong", {}, req.name || req.chip || "Unbekanntes Gerät"),
        req.connected === false ? h("span", { class: "small muted" }, "(verbindet neu…)") : null,
      ),
      h("div", { class: "pairing-meta mono small" }, metaParts.join(" · ")),
      isStudio
        ? h("div", { class: "small muted" }, "Erlaubt Macropad Studio einmalig den Zugriff auf diesen SmartHome-Server (kein Schlüssel nötig).")
        : [h("div", { class: "pairing-controls" }, targetSel, newFieldsWrap, roleSel, userSel), roleHintEl],
    ),
    h(
      "div",
      { class: "pairing-actions" },
      h(
        "button",
        {
          type: "button",
          class: "primary sm",
          disabled: busy,
          onclick: act(async () => {
            if (!isStudio && roleSel && roleSel.value === "macropad" && (!userSel || !userSel.value)) {
              toast("Für ein Macropad muss zuerst ein aktiver Server-Benutzer (role: user) ausgewählt werden.");
              return;
            }
            pairingBusyIds.add(req.id);
            renderPairingBanner(true);
            try {
              let payload = {};
              if (!isStudio && targetSel) {
                const val = targetSel.value;
                const rolePayload = roleSel
                  ? {
                      device_role: roleSel.value,
                      macropad_user_id: roleSel.value === "macropad" ? Number(userSel.value) : null,
                    }
                  : {};
                payload = val.startsWith("link:")
                  ? { action: "link", device_id: Number(val.slice(5)), ...rolePayload }
                  : {
                      action: "create",
                      name: nameIn.value.trim() || req.name || req.chip || "ESP32",
                      group_id: Number(groupSel.value) || 1,
                      ...rolePayload,
                    };
              }
              const r = await api(`/api/admin/pairing-requests/${encodeURIComponent(req.id)}/approve`, "POST", payload);
              pendingPairings = pendingPairings.filter((x) => x.id !== req.id);
              renderPairingBanner(true);
              toast(
                isStudio
                  ? `Macropad Studio „${r?.device?.name || req.name}“ angenommen.`
                  : `Gerät „${r?.device?.name || payload.name || "Controller"}“ als ${r?.device?.device_role === "macropad" ? "Macropad" : "Microcontroller"} angenommen.`,
              );
              await ensurePairingAdminMeta(true);
              if (view.type === "devices") loadDevicesView();
            } finally {
              pairingBusyIds.delete(req.id);
              renderPairingBanner(true);
            }
          }),
        },
        "Annehmen",
      ),
      h(
        "button",
        {
          type: "button",
          class: "danger sm",
          disabled: busy,
          onclick: act(async () => {
            pairingBusyIds.add(req.id);
            renderPairingBanner(true);
            try {
              await api(`/api/admin/pairing-requests/${encodeURIComponent(req.id)}/reject`, "POST", {});
              pendingPairings = pendingPairings.filter((x) => x.id !== req.id);
              renderPairingBanner(true);
              toast("Verbindungsanfrage abgelehnt.");
              if (view.type === "devices") loadDevicesView();
            } finally {
              pairingBusyIds.delete(req.id);
              renderPairingBanner(true);
            }
          }),
        },
        "Ablehnen",
      ),
    ),
  );
}

function renderPairingBanner(force = false) {
  const topBtn = $("#pairingTopbarBtn");
  const isAdminWithPending = Boolean(me && me.role === "admin" && pendingPairings.length);
  if (topBtn) {
    if (isAdminWithPending) {
      topBtn.hidden = false;
      topBtn.textContent = `Nachrichten (${pendingPairings.length})`;
      topBtn.setAttribute("aria-label", `${pendingPairings.length} offene Geräteanfrage${pendingPairings.length === 1 ? "" : "n"} im Nachrichten-Tab öffnen`);
    } else {
      topBtn.hidden = true;
      topBtn.textContent = "";
    }
  }
  const sig = pairingSignature(pendingPairings);
  if (force || sig !== lastPairingRenderSig) {
    lastPairingRenderSig = sig;
    if (me && !$("#app").hidden) renderNav();
    if (view.type === "messages") loadMessagesView();
    if (settingsOverlayOpen && adminTab === "pairings") {
      const panelEl = $("#settingsOverlay #panel-pairings");
      if (panelEl) renderAdminPairings(panelEl);
    }
  }
}

async function onMsg(m) {
  if (m.type === "snapshot") {
    store.clear();
    m.bundles.forEach((b) => store.set(b.id, b));
    me = await api("/api/me");
    renderNav();
    renderOptionsDock();
    if (me.role === "admin" && Array.isArray(m.pending_pairings)) {
      pendingPairings = m.pending_pairings;
      ensurePairingAdminMeta(false).then(() => renderPairingBanner(true));
    }
    if (view.type === "group" && !me.groups.some((g) => g.id === view.gid)) {
      go(me.groups[0] ? { type: "group", gid: me.groups[0].id } : { type: "none" });
    } else if (view.type === "group" && !view.editing) {
      view.items = items();
      draw();
    }
  } else if (m.type === "device_pairing_request") {
    if (!me || me.role !== "admin" || !m.request) return;
    await ensurePairingAdminMeta(false);
    const idx = pendingPairings.findIndex((x) => x.id === m.request.id);
    if (idx >= 0) pendingPairings[idx] = m.request;
    else pendingPairings.unshift(m.request);
    renderPairingBanner(true);
    const reqName = m.request.name || m.request.chip || "Gerät";
    announce(`Neue Geräteanfrage von ${reqName}.`);
    toast(`Neue Geräteanfrage: ${reqName}`, "warn", {
      actionLabel: "Öffnen →",
      onClick: () => go({ type: "messages" }),
      durationMs: 8000,
    });
    if (view.type === "devices") loadDevicesView();
  } else if (m.type === "device_pairing_resolved") {
    if (!me || me.role !== "admin") return;
    pendingPairings = pendingPairings.filter((x) => x.id !== m.request_id);
    renderPairingBanner(true);
    if (m.outcome === "approved") {
      await ensurePairingAdminMeta(true);
      if (view.type === "devices") loadDevicesView();
    } else if (view.type === "devices") {
      loadDevicesView();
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
      : v.type === "dashboard"
        ? "#/dashboard"
        : v.type === "flows"
          ? "#/flows"
          : v.type === "favorites"
            ? "#/favorites"
            : v.type === "scenes"
              ? "#/scenes"
              : v.type === "automations"
                ? "#/automations"
                : v.type === "energy"
                  ? "#/energy"
                  : v.type === "messages"
                    ? "#/messages"
                    : v.type === "devices"
                      ? "#/devices"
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

window.addEventListener("hashchange", () => {
  if (!me) return;
  const target = initialRouteForUser();
  if (target.type === "admin") {
    if (!settingsOverlayOpen) go(target);
    return;
  }
  if (
    target.type !== view.type ||
    (target.type === "group" && target.gid !== view.gid) ||
    (target.type === "boards" && target.deviceId !== view.deviceId)
  ) {
    go(target);
  }
});

function closeSettingsOverlay(skipUiSync = false) {
  const shouldSkipSync = skipUiSync === true;
  const wasOpen = settingsOverlayOpen;
  settingsOverlayOpen = false;
  const ov = $("#settingsOverlay");
  if (ov) {
    ov.hidden = true;
    ov.replaceChildren();
  }
  document.body.classList.remove("has-settings-overlay");
  if (view.type === "admin") {
    const fallback = prevNonAdminView || (me?.groups?.[0] ? { type: "group", gid: me.groups[0].id } : { type: "favorites" });
    Object.assign(view, fallback);
    if (!shouldSkipSync) {
      syncLocationHash(view);
      renderNav();
      renderTopbarContext();
      if (!$("#view").children.length) go(fallback);
    }
    return;
  }
  if (wasOpen && !shouldSkipSync && me) {
    syncLocationHash(view);
    renderNav();
    renderTopbarContext();
  }
}

function go(v) {
  document.querySelectorAll("dialog[open]").forEach((d) => {
    try {
      d.close();
    } catch {
      // ignore
    }
  });
  if (v.type === "admin") {
    if (!prevNonAdminView && view.type !== "admin") {
      prevNonAdminView = { type: view.type, gid: view.gid, deviceId: view.deviceId };
    }
    if (!prevNonAdminView && me?.groups?.[0]) {
      prevNonAdminView = { type: "group", gid: me.groups[0].id };
    }
    settingsOverlayOpen = true;
    syncLocationHash({ type: "admin" });
    renderNav();
    renderTopbarContext();
    loadAdmin();
    return;
  }
  closeSettingsOverlay(true);
  prevNonAdminView = { type: v.type, gid: v.gid ?? null, deviceId: v.deviceId ?? null };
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
  if (me?.role === "admin") loadPendingPairings();
  if (v.type === "group") loadGroup();
  else if (v.type === "dashboard") loadDashboardHubView();
  else if (v.type === "flows") loadFlowEditorView();
  else if (v.type === "favorites") extra?.loadFavoritesView();
  else if (v.type === "scenes") extra?.loadScenesView();
  else if (v.type === "automations") extra?.loadAutomationsView();
  else if (v.type === "energy") extra?.loadEnergyView();
  else if (v.type === "messages") loadMessagesView();
  else if (v.type === "devices") loadDevicesView();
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
    view.type === "dashboard"
      ? t("nav_dashboard")
      : view.type === "flows"
        ? t("nav_flows")
        : view.type === "devices"
          ? t("nav_devices")
          : view.type === "favorites"
            ? t("nav_favorites")
            : view.type === "scenes"
              ? t("nav_scenes")
              : view.type === "automations"
                ? t("nav_automations")
                : view.type === "energy"
                  ? t("nav_energy")
                  : view.type === "messages"
                    ? t("nav_messages")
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

function navItem(iconName, label, isActive, onClick, badgeCount = 0) {
  return h(
    "button",
    {
      type: "button",
      class: "nav-btn" + (badgeCount > 0 ? " has-badge" : ""),
      title: label,
      "aria-label": badgeCount > 0 ? `${label} (${badgeCount})` : label,
      "aria-current": isActive ? "page" : null,
      onclick: onClick,
    },
    h("span", { class: "nav-ico", "aria-hidden": "true" }, svgIcon(iconName, 17)),
    h("span", { class: "nav-lbl" }, label),
    badgeCount > 0 ? h("span", { class: "nav-badge" }, String(badgeCount)) : null,
  );
}

function toggleNavCollapse() {
  navCollapsed = !navCollapsed;
  try {
    localStorage.setItem("sh_nav_collapsed", navCollapsed ? "1" : "0");
  } catch {
    // ignore storage errors
  }
  renderNav();
}

function renderNav() {
  applyUiModuleFlags();
  const shell = $(".shell-body");
  if (shell) shell.classList.toggle("nav-collapsed", navCollapsed);
  const pendingCount = me?.role === "admin" ? pendingPairings.length : 0;

  setChildren(
    $("#nav"),
    h(
      "div",
      { class: "nav-collapse-row" },
      h(
        "button",
        {
          type: "button",
          class: "nav-collapse-btn ghost sm",
          title: navCollapsed ? "Seitenleiste ausklappen" : "Seitenleiste einklappen",
          "aria-label": navCollapsed ? "Seitenleiste ausklappen" : "Seitenleiste einklappen",
          "aria-expanded": String(!navCollapsed),
          onclick: toggleNavCollapse,
        },
        svgIcon(navCollapsed ? "plus" : "minus", 14),
        h("span", { class: "nav-lbl" }, "Einklappen"),
      ),
    ),
    modOn("room_management") && me.groups.length ? h("div", { class: "nav-sec" }, t("nav_groups")) : null,
    modOn("room_management") ? me.groups.map((g) => navItem("bolt", g.name, !settingsOverlayOpen && view.type === "group" && view.gid === g.id, () => go({ type: "group", gid: g.id }))) : null,
    h("div", { class: "nav-sec" }, t("nav_overview")),
    modOn("custom_dashboard") ? navItem("fit", t("nav_dashboard"), !settingsOverlayOpen && view.type === "dashboard", () => go({ type: "dashboard" })) : null,
    modOn("favorites") ? navItem("star", t("nav_favorites"), !settingsOverlayOpen && view.type === "favorites", () => go({ type: "favorites" })) : null,
    modOn("advanced_scenes") ? navItem("play", t("nav_scenes"), !settingsOverlayOpen && view.type === "scenes", () => go({ type: "scenes" })) : null,
    modOn("schedules") ? navItem("flame", t("nav_automations"), !settingsOverlayOpen && view.type === "automations", () => go({ type: "automations" })) : null,
    me.role === "admin" && modOn("visual_flow_editor") ? navItem("sliders", t("nav_flows"), !settingsOverlayOpen && view.type === "flows", () => go({ type: "flows" })) : null,
    me.modules?.energy_management === true ? navItem("chart", t("nav_energy"), !settingsOverlayOpen && view.type === "energy", () => go({ type: "energy" })) : null,
    modOn("notification_center") ? navItem("bell", t("nav_messages"), !settingsOverlayOpen && view.type === "messages", () => go({ type: "messages" }), pendingCount) : null,
    h("div", { class: "sp" }),
    me.role === "admin" ? h("div", { class: "nav-sec" }, t("nav_admin_sec")) : null,
    me.role === "admin" && modOn("mcu_management") ? navItem("cpu", t("nav_devices"), !settingsOverlayOpen && view.type === "devices", () => go({ type: "devices" })) : null,
    me.role === "admin" && modOn("mcu_management") ? navItem("fit", t("nav_boards"), !settingsOverlayOpen && view.type === "boards", () => go({ type: "boards" })) : null,
    me.role === "admin" ? navItem("sliders", t("nav_admin"), settingsOverlayOpen || view.type === "admin", () => go({ type: "admin" })) : null,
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
              setFallbackSessionToken("");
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

// --- Dashboard & Widget-Logik (M4 + Priorität 1 + Homarr Drag & Drop) ---
const GridLayout = () => window.SHGridLayout;
const hit = (a, c) => (GridLayout() ? GridLayout().hits(a, c) : a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h);
function fit(it, others) {
  if (GridLayout()) return GridLayout().findFirstFreeSlot(it, others, 12);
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
  const out = view.layout
    .filter((i) => bundleInGroup(store.get(i.bundle_id), view.gid))
    .map((i) => (GridLayout() ? GridLayout().cloneItem(i) : { ...i }));
  const have = new Set(out.map((i) => i.bundle_id));
  for (const b of store.values()) {
    if (bundleInGroup(b, view.gid) && !have.has(b.id)) {
      out.push(fit({ bundle_id: b.id, x: 0, y: 0, w: 3, h: 2, label: "" }, out));
    }
  }
  return GridLayout() ? GridLayout().sortWidgetsReadingOrder(out) : out;
}
const place = (el, it) => {
  el.style.gridColumn = `${it.x + 1} / span ${it.w}`;
  el.style.gridRow = `${it.y + 1} / span ${it.h}`;
};

let autoSaveLayoutTimer = null;
async function persistLayoutQuietly(snapshotItems, rollbackItems) {
  try {
    await api(`/api/groups/${view.gid}/layout`, "PUT", { widgets: snapshotItems });
    view.layout = snapshotItems.map((x) => ({ ...x }));
    announce("Dashboard-Anordnung gespeichert.");
  } catch (err) {
    if (Array.isArray(rollbackItems)) {
      view.items = rollbackItems.map((x) => ({ ...x }));
      draw();
    }
    toast(`Layout konnte nicht gespeichert werden: ${err?.message || "Fehler"}`, "error");
  }
}
function scheduleAutoSaveLayout(nextItems, rollbackItems) {
  if (view.editing || me?.role !== "admin") return;
  if (autoSaveLayoutTimer) clearTimeout(autoSaveLayoutTimer);
  autoSaveLayoutTimer = setTimeout(() => {
    autoSaveLayoutTimer = null;
    persistLayoutQuietly(nextItems.map((x) => ({ ...x })), rollbackItems);
  }, 180);
}

function animateGridFlip(gridEl, prevRects, skipBundleId) {
  if (!gridEl || !prevRects || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
  const nodes = gridEl.querySelectorAll(".w[data-b]");
  for (const node of nodes) {
    const bid = Number(node.getAttribute("data-b"));
    if (bid === skipBundleId) continue;
    const prev = prevRects.get(bid);
    if (!prev) continue;
    const next = node.getBoundingClientRect();
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    node.style.transition = "none";
    node.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    // Force layout flush so the transition glides cleanly back to identity
    node.getBoundingClientRect();
    node.style.transition = "transform 210ms cubic-bezier(0.22, 1, 0.36, 1)";
    node.style.transform = "";
    const cleanup = () => {
      node.style.transition = "";
      node.removeEventListener("transitionend", cleanup);
    };
    node.addEventListener("transitionend", cleanup);
  }
}

function captureWidgetRects(gridEl, skipBundleId) {
  const map = new Map();
  if (!gridEl) return map;
  for (const node of gridEl.querySelectorAll(".w[data-b]")) {
    const bid = Number(node.getAttribute("data-b"));
    if (bid === skipBundleId) continue;
    map.set(bid, node.getBoundingClientRect());
  }
  return map;
}

const loadGroup = act(async () => {
  const d = await api(`/api/groups/${view.gid}/dashboard`);
  d.bundles.forEach((b) => store.set(b.id, b));
  view.layout = d.layout;
  view.level = d.group.level;
  view.name = d.group.name;
  view.capabilities = d.capabilities || null;
  view.availableEffects = d.available_effects || ["none", "pulse", "rainbow", "candle", "wave", "strobe", "fade", "warm_glow"];
  view.onlineCount = d.online_count ?? 0;
  view.totalCount = d.total_count ?? d.bundles?.length ?? 0;
  view.items = items();
  renderTopbarContext();
  draw();
});

function buildGroupCapabilityBar(caps, effects) {
  if (!caps || !caps.power) return null;
  const sendBulk = async (btn, label, payload, okMsg) => {
    await withBusyButton(btn, label, async () => {
      const r = await api(`/api/groups/${view.gid}/bulk`, "POST", payload);
      const msg = r.skipped_count > 0
        ? `${okMsg} (${r.count} gesendet, ${r.skipped_count} nicht unterstützt übersprungen)`
        : okMsg;
      toast(msg, r.ok ? "success" : "warn");
      await loadGroup();
    });
  };
  const controls = [];
  if (caps.brightness) {
    const briSlider = h("input", { type: "range", min: 0, max: 100, value: 80, "aria-label": "Gruppenhelligkeit" });
    const briLbl = h("span", { class: "small mono" }, "80%");
    briSlider.addEventListener("input", () => { briLbl.textContent = `${briSlider.value}%`; });
    const applyBri = h("button", { type: "button", class: "sm", onclick: () => sendBulk(applyBri, "Setze …", { on: Number(briSlider.value) > 0, brightness: Number(briSlider.value) }, `Helligkeit ${briSlider.value}% angewendet`) }, "Anwenden");
    controls.push(h("div", { class: "grp-cap-item" }, h("span", { class: "small muted" }, "Helligkeit"), briSlider, briLbl, applyBri));
  }
  if (caps.color) {
    const colIn = h("input", { type: "color", value: "#ffaa44", style: "width:42px;height:34px;padding:2px;cursor:pointer", "aria-label": "Gruppenfarbe" });
    const applyCol = h("button", { type: "button", class: "sm", onclick: () => sendBulk(applyCol, "Sende …", { on: true, color: colIn.value }, `Farbe ${colIn.value} angewendet`) }, "Farbe senden");
    controls.push(h("div", { class: "grp-cap-item" }, h("span", { class: "small muted" }, "Farbe"), colIn, applyCol));
  }
  if (caps.white) {
    const whSlider = h("input", { type: "range", min: 0, max: 100, value: 50, "aria-label": "Gruppenweiß" });
    const applyWh = h("button", { type: "button", class: "sm", onclick: () => sendBulk(applyWh, "Sende …", { on: true, white: Number(whSlider.value) }, `Weiß ${whSlider.value}% angewendet`) }, "Weiß setzen");
    controls.push(h("div", { class: "grp-cap-item" }, h("span", { class: "small muted" }, "Weiß"), whSlider, applyWh));
  }
  if (caps.effect) {
    const effSel = sel((effects || ["none", "pulse", "rainbow", "candle"]).map((e) => [e, e]), "none", () => {});
    const applyEff = h("button", { type: "button", class: "sm", onclick: () => sendBulk(applyEff, "Starte …", { on: true, effect: effSel.value }, `Effekt „${effSel.value}“ gestartet`) }, "Effekt");
    controls.push(h("div", { class: "grp-cap-item" }, effSel, applyEff));
  }
  if (!controls.length) return null;
  return h("section", { class: "grp-cap-bar", "aria-label": "Gruppensteuerung nach Fähigkeiten" }, controls);
}

function draw() {
  const canEdit = me.role === "admin";
  const canBulk = !view.editing && countControlBundles(view.items) > 0 && (me.role === "admin" || view.level === "steuern");
  const ed = view.editing;
  const count = view.items.length;
  const allOnBtn = canBulk
    ? h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () =>
            withBusyButton(allOnBtn, "Schaltet …", async () => {
              await api(`/api/groups/${view.gid}/bulk`, "POST", { on: true });
              toast("Gruppe eingeschaltet.", "success");
              await loadGroup();
            }),
        },
        t("all_on"),
      )
    : null;
  const allOffBtn = canBulk
    ? h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () =>
            withBusyButton(allOffBtn, "Schaltet …", async () => {
              await api(`/api/groups/${view.gid}/bulk`, "POST", { on: false });
              toast("Gruppe ausgeschaltet.", "success");
              await loadGroup();
            }),
        },
        t("all_off"),
      )
    : null;
  const onlineMeta = typeof view.totalCount === "number" && view.totalCount > 0 ? ` · ${view.onlineCount ?? 0}/${view.totalCount} online` : "";
  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, view.name || ""),
        h("span", { class: "bar-meta" }, `${count} Bündel${onlineMeta} · ${view.level === "steuern" ? "Steuern" : "Ansehen"}`),
      ),
      h(
        "div",
        { class: "bar-actions" },
        allOnBtn,
        allOffBtn,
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
    canBulk ? buildGroupCapabilityBar(view.capabilities, view.availableEffects) : null,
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
  const rollback = view.items.map((x) => ({ ...x }));
  const gl = GridLayout();
  const nx = Math.max(0, Math.min(12 - it.w, it.x + dx));
  const ny = Math.max(0, it.y + dy);
  const res = gl ? gl.resolveGridPlacement(view.items, it.bundle_id, nx, ny, { allowSwap: true, compact: true }) : null;

  if (res && res.valid) {
    const gridEl = gripEl?.closest?.(".grid");
    const prevRects = captureWidgetRects(gridEl, -1);
    view.items = res.items;
    const moved = view.items.find((x) => x.bundle_id === it.bundle_id);
    if (gridEl) {
      for (const item of view.items) {
        const node = gridEl.querySelector(`.w[data-b="${item.bundle_id}"]`);
        if (node) place(node, item);
      }
      animateGridFlip(gridEl, prevRects, -1);
    }
    const targetIt = moved || it;
    const title = targetIt.label || store.get(targetIt.bundle_id)?.name || "Widget";
    gripEl?.setAttribute(
      "aria-label",
      `Widget „${title}“ verschieben, aktuell Spalte ${targetIt.x + 1}, Zeile ${targetIt.y + 1}. Ziehen oder Pfeiltasten verwenden.`,
    );
    announce(`„${title}“ verschoben auf Spalte ${targetIt.x + 1}, Zeile ${targetIt.y + 1}.`);
    scheduleAutoSaveLayout(view.items, rollback);
    return;
  }

  announce("Verschieben in diese Richtung nicht möglich.");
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
  const canDrag = me?.role === "admin";
  if (canDrag) {
    gripBtn = h(
      "button",
      {
        type: "button",
        class: "grip" + (ed ? "" : " is-subtle"),
        title: "Box verschieben (Ziehen oder Pfeiltasten)",
        "aria-label": `Widget „${title}“ verschieben, aktuell Spalte ${it.x + 1}, Zeile ${it.y + 1}. Ziehen oder Pfeiltasten verwenden.`,
        onpointerdown: (e) => {
          const liveItem = view.items.find((x) => x.bundle_id === it.bundle_id) || it;
          drag(e, liveItem, el, gripBtn);
        },
        onkeydown: (e) => {
          const liveItem = view.items.find((x) => x.bundle_id === it.bundle_id) || it;
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            moveWidgetStep(liveItem, -1, 0, gripBtn);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            moveWidgetStep(liveItem, 1, 0, gripBtn);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moveWidgetStep(liveItem, 0, -1, gripBtn);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            moveWidgetStep(liveItem, 0, 1, gripBtn);
          }
        },
      },
      svgIcon("grip", 18),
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

  if (warnBtn) el.append(warnBtn);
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
  if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === "mouse") return;
  const gridEl = el.parentElement;
  if (!gridEl) return;
  const gl = GridLayout();
  const isMobile = window.matchMedia?.("(max-width: 760px)")?.matches || false;
  const origItems = view.items.map((x) => ({ ...x }));
  const origItem = origItems.find((x) => x.bundle_id === it.bundle_id) || { ...it };
  const startRect = el.getBoundingClientRect();
  const gridRect = gridEl.getBoundingClientRect();
  const cs = getComputedStyle(gridEl);
  const colGap = parseFloat(cs.columnGap) || 12;
  const rowGap = parseFloat(cs.rowGap) || 12;
  const rowH = parseFloat(cs.gridAutoRows) || 84;
  const colPitch = (gridRect.width + colGap) / 12;
  const rowPitch = rowH + rowGap;

  const startPx = ev.clientX;
  const startPy = ev.clientY;
  const pointerId = ev.pointerId;
  let dragging = false;
  let cancelled = false;
  let validDrop = true;
  let rafId = 0;
  let latestX = startPx;
  let latestY = startPy;
  let lastTargetKey = `${origItem.x}:${origItem.y}`;
  let previewItems = origItems.map((x) => ({ ...x }));

  let originGhost = null;
  let dropPreview = null;
  let lastMobileIdx = gl
    ? gl.sortWidgetsReadingOrder(origItems).findIndex((x) => x.bundle_id === origItem.bundle_id)
    : -1;

  function applyLayoutToDom(layoutList, skipId) {
    const prevRects = captureWidgetRects(gridEl, skipId);
    for (const item of layoutList) {
      const node = gridEl.querySelector(`.w[data-b="${item.bundle_id}"]`);
      if (!node || item.bundle_id === skipId) continue;
      if (isMobile) {
        node.style.order = String(layoutList.indexOf(item));
      } else {
        place(node, item);
      }
    }
    animateGridFlip(gridEl, prevRects, skipId);
  }

  function startVisualDrag() {
    dragging = true;
    gridEl.classList.add("is-dragging-grid");
    document.body.classList.add("is-grid-dragging");

    // 1. Grayed-out original placeholder keeping exact original footprint
    originGhost = h(
      "div",
      { class: "grid-origin-ghost", "aria-hidden": "true" },
      h("span", { class: "grid-ghost-lbl" }, "Ursprüngliche Position"),
    );
    if (isMobile) {
      originGhost.style.minHeight = `${Math.round(startRect.height)}px`;
      originGhost.style.order = String(lastMobileIdx);
    } else {
      place(originGhost, origItem);
    }
    gridEl.insertBefore(originGhost, el);

    // 2. Clear target placement preview
    dropPreview = h("div", { class: "grid-drop-preview", "aria-hidden": "true" });
    if (isMobile) {
      dropPreview.style.minHeight = `${Math.round(startRect.height)}px`;
      dropPreview.style.order = String(lastMobileIdx);
    } else {
      place(dropPreview, origItem);
    }
    gridEl.appendChild(dropPreview);

    // 3. Promote active card to smooth 1:1 floating element
    el.classList.add("is-dragging");
    el.style.position = "fixed";
    el.style.left = `${startRect.left}px`;
    el.style.top = `${startRect.top}px`;
    el.style.width = `${startRect.width}px`;
    el.style.height = `${startRect.height}px`;
    el.style.margin = "0";
    el.style.zIndex = "950";
    el.style.pointerEvents = "none";
    el.style.transform = "translate3d(0px, 0px, 0px) scale(1.02)";
    if (isMobile) {
      el.style.minHeight = "0";
    }
  }

  function updateDragFrame() {
    rafId = 0;
    if (!dragging || cancelled) return;
    const dx = latestX - startPx;
    const dy = latestY - startPy;
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0px) scale(1.02)`;

    const liveGridRect = gridEl.getBoundingClientRect();
    validDrop = gl ? gl.isValidDropPoint(latestX, latestY, liveGridRect, 80) : true;
    el.classList.toggle("is-drag-invalid", !validDrop);
    if (dropPreview) dropPreview.hidden = !validDrop;

    if (!validDrop) {
      if (lastTargetKey !== "INVALID") {
        lastTargetKey = "INVALID";
        previewItems = origItems.map((x) => ({ ...x }));
        applyLayoutToDom(origItems, origItem.bundle_id);
      }
      return;
    }

    if (isMobile) {
      const siblingNodes = Array.from(gridEl.querySelectorAll(".w[data-b]")).filter(
        (n) => Number(n.getAttribute("data-b")) !== origItem.bundle_id,
      );
      let targetIdx = 0;
      for (const sNode of siblingNodes) {
        const sr = sNode.getBoundingClientRect();
        if (latestY > sr.top + sr.height / 2) targetIdx += 1;
      }
      const key = `m:${targetIdx}`;
      if (key !== lastTargetKey && gl) {
        lastTargetKey = key;
        const res = gl.reorderMobileList(origItems, origItem.bundle_id, targetIdx);
        if (res.valid) {
          previewItems = res.items;
          const orderedIds = gl.sortWidgetsReadingOrder(origItems).map((x) => x.bundle_id);
          const filtered = orderedIds.filter((id) => id !== origItem.bundle_id);
          filtered.splice(targetIdx, 0, origItem.bundle_id);
          for (const node of siblingNodes) {
            const bid = Number(node.getAttribute("data-b"));
            node.style.order = String(filtered.indexOf(bid));
          }
          if (dropPreview) dropPreview.style.order = String(targetIdx);
        }
      }
      return;
    }

    const tx = Math.max(0, Math.min(12 - origItem.w, origItem.x + Math.round(dx / colPitch)));
    const ty = Math.max(0, origItem.y + Math.round(dy / rowPitch));
    const key = `${tx}:${ty}`;
    if (key !== lastTargetKey && gl) {
      lastTargetKey = key;
      const res = gl.resolveGridPlacement(origItems, origItem.bundle_id, tx, ty, {
        allowSwap: true,
        compact: true,
      });
      if (res.valid) {
        previewItems = res.items;
        applyLayoutToDom(previewItems, origItem.bundle_id);
        const targetPos = previewItems.find((x) => x.bundle_id === origItem.bundle_id) || { ...origItem, x: tx, y: ty };
        if (dropPreview) place(dropPreview, targetPos);
      }
    }
  }

  const onMove = (e) => {
    if (e.pointerId !== pointerId) return;
    latestX = e.clientX;
    latestY = e.clientY;
    if (!dragging) {
      if (Math.hypot(latestX - startPx, latestY - startPy) < 4) return;
      startVisualDrag();
    }
    e.preventDefault();
    if (!rafId) rafId = requestAnimationFrame(updateDragFrame);
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape" && dragging) {
      e.preventDefault();
      cancelled = true;
      finish();
    }
  };

  function cleanupStyles() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    gridEl.classList.remove("is-dragging-grid");
    document.body.classList.remove("is-grid-dragging");
    originGhost?.remove();
    dropPreview?.remove();
    el.classList.remove("is-dragging", "is-drag-invalid");
    el.style.position = "";
    el.style.left = "";
    el.style.top = "";
    el.style.width = "";
    el.style.height = "";
    el.style.margin = "";
    el.style.zIndex = "";
    el.style.pointerEvents = "";
    el.style.transform = "";
    if (isMobile) el.style.minHeight = "";
    for (const node of gridEl.querySelectorAll(".w[data-b]")) {
      node.style.order = "";
    }
  }

  function finish() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKeyDown);
    try {
      gripBtn?.releasePointerCapture?.(pointerId);
    } catch {
      // ignore
    }

    if (!dragging) return;

    const shouldCommit = !cancelled && validDrop;
    cleanupStyles();

    if (shouldCommit) {
      const changed = gl ? !gl.layoutsEqual(origItems, previewItems) : true;
      view.items = previewItems.map((x) => ({ ...x }));
      draw();
      const updated = view.items.find((x) => x.bundle_id === origItem.bundle_id) || origItem;
      const title = updated.label || store.get(updated.bundle_id)?.name || "Widget";
      announce(`„${title}“ abgelegt auf Spalte ${updated.x + 1}, Zeile ${updated.y + 1}.`);
      if (changed && !view.editing && me?.role === "admin") {
        persistLayoutQuietly(
          view.items.map((x) => ({ ...x })),
          origItems,
        );
      }
    } else {
      view.items = origItems.map((x) => ({ ...x }));
      draw();
      announce("Verschieben abgebrochen – ursprüngliche Position wiederhergestellt.");
    }
  }

  const onUp = (e) => {
    if (e.pointerId !== pointerId) return;
    finish();
  };

  const onCancel = (e) => {
    if (e.pointerId !== pointerId) return;
    cancelled = true;
    finish();
  };

  ePreventSafe(ev);
  try {
    gripBtn?.setPointerCapture?.(pointerId);
  } catch {
    // ignore
  }
  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKeyDown);
}

function ePreventSafe(ev) {
  if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
  if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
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
    s.volume !== undefined ? range("volume", "Lautstärke") : null,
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

const loadMessagesView = act(async () => {
  const isAdmin = me?.role === "admin";
  if (isAdmin) {
    await ensurePairingAdminMeta(false);
    await loadPendingPairings().catch(() => {});
  }
  const notifRes = isAdmin ? await api("/api/admin/notifications/logs?limit=40").catch(() => ({ logs: [] })) : { logs: [] };
  const logs = notifRes.logs || notifRes.log || [];

  const refreshBtn = h(
    "button",
    {
      type: "button",
      onclick: () => withBusyButton(refreshBtn, "Lädt …", () => loadMessagesView()),
    },
    svgIcon("refresh", 15),
    "Aktualisieren",
  );

  setChildren(
    $("#view"),
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, "Nachrichten & Geräteanfragen"),
        h("span", { class: "bar-meta" }, isAdmin ? `${pendingPairings.length} offene Geräteanfrage${pendingPairings.length === 1 ? "" : "n"}` : "Systemmeldungen und Hinweise"),
      ),
      h("div", { class: "bar-actions" }, refreshBtn),
    ),
    isAdmin
      ? h(
          "section",
          { class: "panel" },
          h("h2", {}, "Offene Geräteanfragen"),
          pendingPairings.length
            ? h("div", { class: "pairing-list" }, pendingPairings.map((req) => buildPairingCard(req)))
            : h("p", { class: "empty" }, "Keine offenen Geräteanfragen. Neue Verbindungsanfragen von ESP/Makropad-Geräten erscheinen hier und als kompakter Hinweis."),
        )
      : null,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Letzte Nachrichten & Benachrichtigungen"),
      logs.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Zeitpunkt"), h("th", {}, "Kanal"), h("th", {}, "Titel"), h("th", {}, "Nachricht"), h("th", {}, "Status")),
              logs.slice(0, 40).map((n) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "mono small" }, n.ts ? new Date(n.ts).toLocaleString("de-DE") : "—"),
                  h("td", { class: "small" }, n.channel || "system"),
                  h("td", { class: "small" }, n.title || "—"),
                  h("td", { class: "small" }, n.message || "—"),
                  h("td", {}, n.ok ? h("span", { class: "meta-ok" }, "OK") : h("span", { class: "meta-warn" }, n.error || "Fehler")),
                ),
              ),
            ),
          )
        : h("p", { class: "empty" }, "Noch keine Benachrichtigungen protokolliert."),
    ),
  );
  renderOptionsDock();
});

async function renderAdminPairings(body) {
  await ensurePairingAdminMeta(false);
  await loadPendingPairings().catch(() => {});
  setChildren(
    body,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Offene Geräteanfragen"),
      pendingPairings.length
        ? h("div", { class: "pairing-list" }, pendingPairings.map((req) => buildPairingCard(req)))
        : h("p", { class: "empty" }, "Momentan liegen keine offenen Geräteanfragen vor."),
    ),
  );
}

async function renderAdminCommandHistory(body) {
  let filterOk = "";
  let filterSrc = "";
  const listHost = h("div", { class: "panel" });
  const okSel = sel(
    [
      ["", "Alle Status"],
      ["1", "Erfolgreich"],
      ["0", "Fehlerhaft"],
    ],
    filterOk,
    (v) => {
      filterOk = v;
      paint();
    },
  );
  const srcSel = sel(
    [
      ["", "Alle Quellen"],
      ["api", "Weboberfläche / API"],
      ["group_bulk", "Gruppensteuerung"],
      ["scene", "Szene"],
      ["automation", "Automation"],
      ["macropad", "Makropad"],
    ],
    filterSrc,
    (v) => {
      filterSrc = v;
      paint();
    },
  );

  async function paint() {
    const qs = new URLSearchParams({ limit: "80" });
    if (filterOk !== "") qs.set("ok", filterOk);
    if (filterSrc) qs.set("source", filterSrc);
    const data = await api(`/api/command-history?${qs.toString()}`);
    const rows = data.rows || [];
    setChildren(
      listHost,
      h("div", { class: "small muted", style: "margin-bottom:8px" }, `${data.total ?? rows.length} Einträge (max. 2.000 / 30 Tage Aufbewahrung)`),
      rows.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Zeit"), h("th", {}, "Ziel"), h("th", {}, "Befehl"), h("th", {}, "Quelle"), h("th", {}, "Dauer"), h("th", {}, "Status"), h("th", {}, "Benutzer / Fehler")),
              rows.map((r) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "mono small" }, r.ts ? new Date(r.ts).toLocaleString("de-DE") : "—"),
                  h("td", { class: "small" }, `${r.bundle_name || (r.bundle_id ? `#${r.bundle_id}` : "—")}${r.device_name ? ` (${r.device_name})` : ""}`),
                  h("td", { class: "small" }, r.command_summary || "—"),
                  h("td", { class: "small" }, r.source || "api"),
                  h("td", { class: "mono small" }, r.duration_ms != null ? `${r.duration_ms} ms` : "—"),
                  h("td", {}, r.ok ? h("span", { class: "meta-ok" }, r.status || "OK") : h("span", { class: "meta-warn" }, r.status || "Fehler")),
                  h("td", { class: "small" }, r.ok ? (r.username || "—") : (r.error_message || "Unbekannter Fehler")),
                ),
              ),
            ),
          )
        : h("p", { class: "empty" }, "Keine Befehle für die gewählten Filter gefunden."),
    );
  }

  const refreshBtn = h("button", { type: "button", class: "sm", onclick: () => withBusyButton(refreshBtn, "Lädt …", paint) }, svgIcon("refresh", 14), "Aktualisieren");
  const clearBtn = h(
    "button",
    {
      type: "button",
      class: "sm danger",
      onclick: async () => {
        const ok = await confirmDialog("Befehlsverlauf leeren?", "Alle gespeicherten Befehleinträge werden dauerhaft entfernt.", "Verlauf leeren", true);
        if (!ok) return;
        await withBusyButton(clearBtn, "Lösche …", async () => {
          const res = await api("/api/admin/command-history", "DELETE");
          toast(`${res.deleted ?? 0} Einträge gelöscht.`, "success");
          await paint();
        });
      },
    },
    "Verlauf leeren",
  );

  setChildren(
    body,
    h(
      "div",
      { class: "bar", style: "margin-bottom:12px" },
      h("div", { class: "bar-actions", style: "flex-wrap:wrap" }, okSel, srcSel, refreshBtn, clearBtn),
    ),
    listHost,
  );
  await paint();
}

const loadAdmin = act(async () => {
  const allowedTabs = ["appearance", "modules", "macropad", "users", "bundles", "mqtt", "notifications", "ota", "history", "pairings", "system", "security"];
  if (!allowedTabs.includes(adminTab)) adminTab = "users";
  const tabs = [
    ["appearance", "Darstellung", "sun"],
    ["modules", t("nav_modules"), "sliders"],
    ["macropad", "Macropad & Service", "cpu"],
    ["users", "Benutzer & Gruppen", "shield"],
    ["bundles", "Bündel & Geräte", "cpu"],
    ["mqtt", "MQTT & HA Discovery", "globe"],
    ["notifications", "Benachrichtigungen", "bell"],
    ["ota", "Firmware & OTA", "upload"],
    ["history", "Befehlsverlauf", "chart"],
    ["pairings", `Geräteanfragen${pendingPairings.length ? ` (${pendingPairings.length})` : ""}`, "wifi"],
    ["system", "System & Netzwerk", "sliders"],
    ["security", "Sicherheit & Backup", "lock"],
  ];

  const panelId = `panel-${adminTab}`;
  const tabId = `tab-${adminTab}`;
  const body = h("div", { id: panelId, class: "settings-panel-body", role: "tabpanel", "aria-labelledby": tabId, tabindex: "0" });

  const railBtns = tabs.map(([id, label, icon], idx) =>
    h(
      "button",
      {
        type: "button",
        id: `tab-${id}`,
        class: "settings-rail-btn" + (adminTab === id ? " is-active" : ""),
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
          if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % tabs.length;
          else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = tabs.length - 1;
          if (next === null) return;
          e.preventDefault();
          adminTab = tabs[next][0];
          loadAdmin().then(() => {
            $(`#settingsOverlay #tab-${adminTab}`)?.focus();
          });
        },
      },
      svgIcon(icon, 16),
      h("span", {}, label),
    ),
  );

  const ov = $("#settingsOverlay");
  if (!ov) return;
  settingsOverlayOpen = true;
  ov.hidden = false;
  document.body.classList.add("has-settings-overlay");
  setChildren(
    ov,
    h(
      "div",
      {
        class: "settings-backdrop",
        onclick: (e) => {
          if (e.target === e.currentTarget) closeSettingsOverlay();
        },
      },
      h(
        "div",
        { class: "settings-modal" },
        h(
          "header",
          { class: "settings-header" },
          h(
            "div",
            {},
            h("h1", { id: "settingsOverlayTitle" }, t("nav_admin")),
            h("p", { class: "small muted", style: "margin:2px 0 0" }, t("admin_sub")),
          ),
          h(
            "div",
            { class: "bar-actions" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: (e) =>
                  withBusyButton(
                    e.currentTarget,
                    "Wird aktualisiert …",
                    async () => {
                      await loadAdmin();
                      toast("Einstellungen aktualisiert.", "success");
                    },
                    { okLabel: "Aktuell", flashMs: 1200 },
                  ),
              },
              svgIcon("refresh", 14),
              "Aktualisieren",
            ),
            h("button", { type: "button", class: "sm", "aria-label": "Einstellungen schließen", onclick: () => closeSettingsOverlay() }, svgIcon("close", 15), "Schließen"),
          ),
        ),
        h(
          "div",
          { class: "settings-layout" },
          h("nav", { class: "settings-rail", role: "tablist", "aria-orientation": "vertical", "aria-label": "Einstellungsbereiche" }, railBtns),
          body,
        ),
      ),
    ),
  );

  if (adminTab === "appearance") {
    if (window.SHTheme?.renderAppearancePanel) {
      window.SHTheme.renderAppearancePanel(body, { h, setChildren, svgIcon, toast, announce, syncThemeButtons });
    } else {
      setChildren(body, h("p", { class: "muted" }, "Darstellungsmodul konnte nicht geladen werden."));
    }
  } else if (adminTab === "modules") {
    if (window.SHModulesSettings?.renderModulesSettingsPanel) {
      await window.SHModulesSettings.renderModulesSettingsPanel(body, {
        h,
        setChildren,
        api,
        svgIcon,
        toast,
        onModulesChanged: (state) => {
          me.modules = state;
          renderNav();
        },
      });
    } else {
      setChildren(body, h("p", { class: "muted" }, "Modulverwaltung konnte nicht geladen werden."));
    }
  } else if (adminTab === "macropad") await renderAdminMacropad(body);
  else if (adminTab === "users") await renderAdminUsersGroups(body);
  else if (adminTab === "bundles") await renderAdminBundles(body);
  else if (adminTab === "mqtt") await extra?.renderAdminMqtt(body);
  else if (adminTab === "notifications") await extra?.renderAdminNotifications(body);
  else if (adminTab === "ota") await extra?.renderAdminOta(body);
  else if (adminTab === "history") await renderAdminCommandHistory(body);
  else if (adminTab === "pairings") await renderAdminPairings(body);
  else if (adminTab === "system") await renderAdminSystem(body);
  else if (adminTab === "security") await extra?.renderAdminSecurity(body);
  renderOptionsDock();
});

async function renderAdminMacropad(body) {
  const settings = await api("/api/admin/settings");
  const fmtMb = (b) => `${((Number(b) || 0) / (1024 * 1024)).toFixed(1)} MB`;

  const saveSetting = async (patch, successMsg) => {
    const res = await api("/api/admin/settings", "PUT", patch);
    Object.assign(settings, res);
    if (successMsg) toast(successMsg, "success");
    return res;
  };

  const pluginCheck = h("input", {
    type: "checkbox",
    id: "admMpPluginEnabled",
    checked: Boolean(settings.macropad_plugin_enabled),
    onchange: async (e) => {
      const checked = Boolean(e.target.checked);
      try {
        await saveSetting(
          { macropad_plugin_enabled: checked },
          checked ? "Macropad-Plugin aktiviert." : "Macropad-Plugin deaktiviert.",
        );
        await renderAdminMacropad(body);
      } catch (err) {
        e.target.checked = !checked;
        toast(err.message || "Einstellung konnte nicht gespeichert werden.", "error");
      }
    },
  });

  const transferCheck = h("input", {
    type: "checkbox",
    id: "admMpDataTransfer",
    checked: settings.macropad_data_transfer_enabled !== false,
    onchange: async (e) => {
      const checked = Boolean(e.target.checked);
      try {
        await saveSetting(
          { macropad_data_transfer_enabled: checked },
          checked
            ? "Datenübertragung zum Server erlaubt."
            : "Datenübertragung zum Server vollständig deaktiviert.",
        );
      } catch (err) {
        e.target.checked = !checked;
        toast(err.message || "Einstellung konnte nicht gespeichert werden.", "error");
      }
    },
  });

  const bgServiceCheck = h("input", {
    type: "checkbox",
    id: "admMpBgService",
    checked: settings.macropad_background_service_enabled !== false,
    onchange: async (e) => {
      const checked = Boolean(e.target.checked);
      try {
        await saveSetting(
          { macropad_background_service_enabled: checked },
          checked ? "Hintergrundservice als Standard aktiviert." : "Hintergrundservice als Standard deaktiviert.",
        );
      } catch (err) {
        e.target.checked = !checked;
        toast(err.message || "Einstellung konnte nicht gespeichert werden.", "error");
      }
    },
  });

  const execModeSel = h(
    "select",
    {
      id: "admMpExecMode",
      onchange: async (e) => {
        const nextMode = e.target.value === "raw_events" ? "raw_events" : "mcu_local";
        const prevMode = settings.macropad_default_execution_mode === "raw_events" ? "raw_events" : "mcu_local";
        try {
          await saveSetting(
            { macropad_default_execution_mode: nextMode },
            nextMode === "raw_events"
              ? "Standardmodus: Option 2 (Klicks & Dauer an Hintergrundservice)."
              : "Standardmodus: Option 1 (Direkt auf Microcontroller).",
          );
        } catch (err) {
          e.target.value = prevMode;
          toast(err.message || "Einstellung konnte nicht gespeichert werden.", "error");
        }
      },
    },
    h("option", { value: "mcu_local", selected: settings.macropad_default_execution_mode !== "raw_events" }, "Option 1: Direkt auf Microcontroller"),
    h("option", { value: "raw_events", selected: settings.macropad_default_execution_mode === "raw_events" }, "Option 2: Nur Klicks & Dauer (Hintergrundservice)"),
  );

  const keyInput = h("input", {
    type: "text",
    readonly: true,
    value: settings.macropad_plugin_key || "— Plugin deaktiviert —",
    "aria-label": "Macropad Plugin-Schlüssel",
  });

  const copyKeyBtn = h(
    "button",
    {
      type: "button",
      class: "sm",
      disabled: !settings.macropad_plugin_key,
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(settings.macropad_plugin_key || "");
          toast("Plugin-Schlüssel kopiert.", "success");
        } catch {
          toast("Kopieren nicht möglich.", "error");
        }
      },
    },
    "Kopieren",
  );

  const rotateKeyBtn = h(
    "button",
    {
      type: "button",
      class: "sm",
      disabled: !settings.macropad_plugin_enabled,
      onclick: (e) =>
        withBusyButton(
          e.currentTarget,
          "Wird erneuert …",
          async () => {
            const res = await api("/api/admin/plugins/macropad/key", "POST");
            settings.macropad_plugin_key = res.macropad_plugin_key;
            keyInput.value = res.macropad_plugin_key || "";
            toast("Neuer Plugin-Schlüssel erzeugt.", "success");
          },
          { okLabel: "Erneuert", flashMs: 1400 },
        ),
    },
    "Neu erzeugen",
  );

  const clearCacheBtn = h(
    "button",
    {
      type: "button",
      class: "sm",
      onclick: (e) =>
        withBusyButton(
          e.currentTarget,
          "Wird geleert …",
          async () => {
            const res = await api("/api/admin/macropad/clear-cache", "POST");
            const msg = res.removed?.length
              ? `Build-Cache geleert (${fmtMb(res.bytes_freed)} frei).`
              : "Build-Cache war bereits leer.";
            toast(msg, "success");
          },
          { okLabel: "Geleert", flashMs: 1600 },
        ),
    },
    "Build-Cache leeren",
  );

  const openDownloadsBtn = h(
    "button",
    {
      type: "button",
      class: "sm",
      onclick: () => {
        adminTab = "system";
        loadAdmin();
      },
    },
    "Zu „System & Netzwerk“",
  );

  setChildren(
    body,
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Macropad-Plugin & Datenübertragung"),
      h(
        "p",
        { class: "small muted" },
        "Dieselben Optionen wie in der Macropad-Desktop-App. Wenn die Datenübertragung deaktiviert ist, lehnt der Server alle eingehenden Macropad-Ereignisse, Syncs und Pairing-Anfragen ab.",
      ),
      h(
        "div",
        { class: "sys-kv-grid", style: "margin-top:12px" },
        h(
          "label",
          { class: "sys-kv-row", for: "admMpPluginEnabled", style: "cursor:pointer" },
          h("span", {}, h("strong", {}, "Macropad-Plugin aktivieren"), h("br"), h("span", { class: "small muted" }, "Erlaubt die Kopplung von Macropad Studio und Hardware mit diesem Server.")),
          pluginCheck,
        ),
        h(
          "label",
          { class: "sys-kv-row", for: "admMpDataTransfer", style: "cursor:pointer" },
          h("span", {}, h("strong", {}, "Datenübertragung zum Server erlauben"), h("br"), h("span", { class: "small muted" }, "Bei Deaktivierung werden keine Macropad-Daten, Syncs oder Trigger mehr angenommen.")),
          transferCheck,
        ),
      ),
      h(
        "div",
        { style: "margin-top:14px" },
        h("label", { class: "small muted", style: "display:block;margin-bottom:6px" }, "Plugin-Schlüssel"),
        h("div", { class: "bar-actions", style: "flex-wrap:wrap" }, keyInput, copyKeyBtn, rotateKeyBtn),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Hintergrundservice & Ausführungsmodus"),
      h(
        "div",
        { class: "sys-kv-grid", style: "margin-top:8px" },
        h(
          "label",
          { class: "sys-kv-row", for: "admMpBgService", style: "cursor:pointer" },
          h("span", {}, h("strong", {}, "Hintergrundservice als Standard"), h("br"), h("span", { class: "small muted" }, "Steuert, ob der Laptop-Hintergrundservice (z. B. App-Lautstärke) standardmäßig aktiv ist.")),
          bgServiceCheck,
        ),
        h(
          "div",
          { class: "sys-kv-row", style: "align-items:center;gap:12px" },
          h("label", { for: "admMpExecMode" }, h("strong", {}, "Standard-Ausführungsmodus"), h("br"), h("span", { class: "small muted" }, "Legt fest, ob Makros direkt auf dem ESP32 oder über den Hintergrundservice laufen.")),
          execModeSel,
        ),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Wartung & Downloads"),
      h(
        "p",
        { class: "small muted" },
        "Entfernt zwischengespeicherte Arduino-/PlatformIO-Build-Artefakte auf dem Server. Den Download der Macropad-Studio-Desktop-App findest du unter „System & Netzwerk“.",
      ),
      h("div", { class: "bar-actions", style: "margin-top:10px;flex-wrap:wrap" }, clearCacheBtn, openDownloadsBtn),
    ),
  );
}

async function renderAdminSystem(body) {
  const fmtBytes = (b) => {
    const n = Number(b || 0);
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${n} B`;
  };
  const fmtUptime = (sec) => {
    const s = Math.max(0, Math.floor(Number(sec || 0)));
    const d = Math.floor(s / 86400);
    const hr = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return d > 0 ? `${d} T ${hr} Std ${m} Min` : hr > 0 ? `${hr} Std ${m} Min` : `${m} Min`;
  };
  const [sys, sessRes, mpDlRes] = await Promise.all([
    api("/api/admin/system"),
    api("/api/auth/sessions").catch(() => ({ sessions: [] })),
    api("/api/admin/macropad-app/downloads").catch(() => ({ downloads: [], server_dir: "" })),
  ]);
  const osTotal = Number(sys.memory?.os_total_bytes ?? 0);
  const osFree = Number(sys.memory?.os_free_bytes ?? 0);
  const osUsed = Math.max(0, osTotal - osFree);
  const ramPct = Number(sys.memory?.os_used_percent ?? (osTotal > 0 ? Math.round((osUsed / osTotal) * 100) : 0));
  const barCls = (pct) => (pct >= 88 ? "is-err" : pct >= 70 ? "is-warn" : "is-ok");
  const sessions = sessRes.sessions || [];
  const otherCount = sessions.filter((s) => !s.current).length;
  const mpDownloads = Array.isArray(mpDlRes?.downloads) ? mpDlRes.downloads : [];
  const anyMpBuilt = mpDownloads.some((d) => d.available);
  const downloadMacropadBinary = async (ev, item) => {
    if (!fallbackSessionToken) return;
    ev.preventDefault();
    try {
      const res = await fetch(item.url, {
        credentials: "same-origin",
        headers: { Authorization: `Bearer ${fallbackSessionToken}` },
      });
      if (!res.ok) {
        let msg = `Download fehlgeschlagen (HTTP ${res.status}).`;
        try {
          const data = await res.json();
          if (data?.detail) msg = data.detail;
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = item.file || "Macropad-Studio";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
    } catch (err) {
      toast(err?.message || "Download fehlgeschlagen.", "error");
    }
  };

  setChildren(
    body,
    h(
      "section",
      { class: "panel" },
      h(
        "div",
        { class: "bar", style: "margin-bottom:10px" },
        h("h2", {}, "Systemzustand & Ressourcen"),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: (e) =>
              withBusyButton(
                e.currentTarget,
                "Wird aktualisiert …",
                async () => {
                  await renderAdminSystem(body);
                  toast("Systemwerte aktualisiert.", "success");
                },
                { okLabel: "Aktuell", flashMs: 1200 },
              ),
          },
          svgIcon("refresh", 14),
          "Aktualisieren",
        ),
      ),
      h(
        "div",
        { class: "sys-metric-grid" },
        h(
          "div",
          { class: "sys-metric-card" },
          h("span", { class: "small muted" }, "Arbeitsspeicher (System)"),
          h("div", { class: "sys-metric-val" }, `${Math.round(ramPct)} %`),
          h("div", { class: `sys-bar ${barCls(ramPct)}` }, h("span", { style: `width:${Math.min(100, ramPct)}%` })),
          h("span", { class: "small muted" }, `${fmtBytes(osUsed)} von ${fmtBytes(osTotal)}`),
        ),
        h(
          "div",
          { class: "sys-metric-card" },
          h("span", { class: "small muted" }, "Geräte online"),
          h("div", { class: "sys-metric-val" }, `${sys.devices?.online ?? 0} / ${sys.devices?.total ?? 0}`),
          h("span", { class: "small muted" }, `${sys.devices?.ble ?? 0} BLE · ${sys.devices?.microcontroller ?? 0} MCU · ${sys.devices?.macropads ?? 0} Macropad`),
        ),
        h(
          "div",
          { class: "sys-metric-card" },
          h("span", { class: "small muted" }, "Datenbank (SQLite)"),
          h("div", { class: "sys-metric-val" }, fmtBytes(sys.database?.size_bytes)),
          h("span", { class: "small muted" }, `${sys.database?.tables?.devices ?? 0} Geräte · ${sys.database?.tables?.command_logs ?? 0} Befehlslogs`),
        ),
        h(
          "div",
          { class: "sys-metric-card" },
          h("span", { class: "small muted" }, "Server-Laufzeit"),
          h("div", { class: "sys-metric-val" }, fmtUptime(sys.uptime_s)),
          h("span", { class: "small muted" }, `Node ${sys.node_version || "–"} · CPU-Last ${(sys.load_avg?.[0] ?? 0).toFixed(2)}`),
        ),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Netzwerk & Verbindungen"),
      h(
        "div",
        { class: "sys-kv-grid" },
        h("div", { class: "sys-kv-row" }, h("span", {}, "Plattform / Architektur"), h("strong", {}, sys.platform || "–")),
        h("div", { class: "sys-kv-row" }, h("span", {}, "Node Heap-Belegung"), h("strong", {}, `${fmtBytes(sys.memory?.heap_used_bytes)} / ${fmtBytes(sys.memory?.heap_total_bytes)}`)),
        h(
          "div",
          { class: "sys-kv-row" },
          h("span", {}, "MQTT-Broker"),
          h("strong", { class: sys.network?.mqtt_connected ? "meta-ok" : sys.network?.mqtt_enabled ? "meta-warn" : "muted" },
            svgIcon(sys.network?.mqtt_connected ? "check" : sys.network?.mqtt_enabled ? "warn" : "info", 13),
            sys.network?.mqtt_connected ? "Verbunden" : sys.network?.mqtt_enabled ? "Getrennt" : "Deaktiviert",
          ),
        ),
        h("div", { class: "sys-kv-row" }, h("span", {}, "WebSocket-Verbindungen"), h("strong", {}, `${sys.network?.ws_ui_clients ?? 0} Browser · ${sys.network?.ws_device_clients ?? 0} Geräte`)),
        h("div", { class: "sys-kv-row" }, h("span", {}, "Offene Geräteanfragen"), h("strong", {}, String(sys.network?.pending_pairings ?? 0))),
        h("div", { class: "sys-kv-row" }, h("span", {}, "Auto-Reconnect-Intervall"), h("strong", {}, `${Math.round((sys.network?.reconnect_interval_ms ?? 30000) / 1000)} s`)),
      ),
      sys.network?.mqtt_last_error
        ? h("p", { class: "small meta-warn", style: "margin-top:8px" }, svgIcon("warn", 14), `Letzter MQTT-Fehler: ${sys.network.mqtt_last_error}`)
        : null,
    ),
    h(
      "section",
      { class: "panel" },
      h(
        "div",
        { class: "bar" },
        h("h2", {}, "Macropad Studio (Desktop-App)"),
        h(
          "button",
          {
            type: "button",
            class: anyMpBuilt ? "sm" : "sm primary",
            onclick: (e) =>
              withBusyButton(
                e.currentTarget,
                "Wird gebaut …",
                async () => {
                  await api("/api/admin/macropad-app/build", "POST");
                  toast("Macropad Studio wurde erfolgreich gebaut.", "success");
                  await renderAdminSystem(body);
                },
                { okLabel: "Fertig", flashMs: 1800 },
              ),
          },
          svgIcon("cpu", 14),
          anyMpBuilt ? "Neu bauen" : "Auf Server bauen",
        ),
      ),
      h(
        "p",
        { class: "small muted" },
        "Eigenständige Desktop-App für Windows und Linux zum Konfigurieren, Flashen und Testen von Macropads. Nach dem Bauen stehen die Dateien hier direkt zum Download bereit.",
      ),
      mpDownloads.length
        ? h(
            "div",
            { class: "mcu-bundle-list" },
            mpDownloads.map((item) =>
              h(
                "div",
                { class: "mcu-bundle-row" },
                h(
                  "div",
                  { class: "mcu-bundle-meta" },
                  h("strong", {}, item.label || item.file),
                  h(
                    "span",
                    { class: "small muted tabular" },
                    `${item.platform || ""} · ${item.available ? fmtBytes(item.size_bytes) : "Noch nicht gebaut"}`,
                  ),
                ),
                h(
                  "div",
                  { class: "btns" },
                  item.available
                    ? h(
                        "a",
                        {
                          class: "btn-link sm primary",
                          href: item.url,
                          download: item.file,
                          onclick: (ev) => downloadMacropadBinary(ev, item),
                        },
                        svgIcon("download", 14),
                        "Herunterladen",
                      )
                    : h(
                        "button",
                        { type: "button", class: "sm", disabled: true },
                        "Erst bauen",
                      ),
                ),
              ),
            ),
          )
        : h("p", { class: "small muted" }, "Download-Status konnte nicht geladen werden."),
      !anyMpBuilt
        ? h(
            "p",
            { class: "small muted" },
            "Hinweis: Das Bauen auf dem Server kann einige Minuten dauern. Alternativ lokal mit ",
            h("code", {}, "npm run build:macropad-exe"),
            " erstellen.",
          )
        : null,
    ),
    h(
      "section",
      { class: "panel" },
      h(
        "div",
        { class: "bar", style: "margin-bottom:10px" },
        h("h2", {}, `Aktive Sitzungen (${sessions.length})`),
        otherCount > 0
          ? h(
              "button",
              {
                type: "button",
                class: "sm danger",
                onclick: async (e) => {
                  const ok = await confirmDialog(
                    "Andere Sitzungen abmelden?",
                    `${otherCount} weitere aktive Anmeldung${otherCount === 1 ? "" : "en"} deines Kontos wird sofort beendet.`,
                    "Sitzungen abmelden",
                    true,
                  );
                  if (!ok) return;
                  await withBusyButton(e.currentTarget, "Wird abgemeldet …", async () => {
                    const r = await api("/api/auth/sessions/revoke-others", "POST");
                    const count = r.removed ?? r.revoked ?? 0;
                    toast(`${count} andere Sitzung${count === 1 ? "" : "en"} abgemeldet.`, "success");
                    await renderAdminSystem(body);
                  });
                },
              },
              "Andere Sitzungen abmelden",
            )
          : null,
      ),
      sessions.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Sitzungs-ID"), h("th", {}, "Status"), h("th", {}, "Gültig bis")),
              sessions.map((s) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "mono small" }, s.id || "–"),
                  h("td", {}, s.current ? h("span", { class: "meta-ok" }, svgIcon("check", 13), "Aktuelle Sitzung") : h("span", { class: "muted small" }, "Weitere Anmeldung")),
                  h("td", { class: "mono small" }, String(s.expires_at || "").slice(0, 19).replace("T", " ")),
                ),
              ),
            ),
          )
        : h("p", { class: "muted small" }, "Keine aktiven Sitzungen gefunden."),
    ),
  );
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && settingsOverlayOpen) {
    closeSettingsOverlay();
  }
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
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          checked: d.settings.auto_reconnect_enabled !== false,
          onchange: (e) => act(() => api("/api/admin/settings", "PUT", { auto_reconnect_enabled: e.target.checked }))(),
        }),
        "Getrennte Geräte automatisch alle 30 s versuchen wiederzuverbinden",
      ),
      (() => {
        const ivIn = h("input", { type: "number", min: 1000, max: 300000, value: d.settings.health_check_interval_ms ?? 15000 });
        const reconnIn = h("input", { type: "number", min: 1000, max: 300000, value: d.settings.reconnect_interval_ms ?? 30000 });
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
                  reconnect_interval_ms: +reconnIn.value,
                  heartbeat_timeout_ms: +hbIn.value,
                  unstable_threshold: +unIn.value,
                  offline_threshold: +offIn.value,
                  command_timeout_ms: +cmdToIn.value,
                  command_max_retries: +retryIn.value,
                  ble_max_connections: +bleMaxIn.value,
                  ble_hold_ms: Math.max(0, +bleHoldMinIn.value) * 60000,
                  ble_scan_duration_s: +bleScanSecIn.value,
                });
                toast("Überwachungs-, Reconnect- & BLE-Einstellungen gespeichert.");
              });
            },
          },
          field("Prüfintervall (ms)", ivIn),
          field("Reconnect-Intervall (ms)", reconnIn),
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
  );
}

// --- Geräte-Tab (Kompakte 3-Zeilen-Karten, +/^ Button, Popups & einheitliche Konfiguration) ---
const loadDevicesView = act(async () => {
  if (me.role !== "admin") {
    setChildren($("#view"), h("p", { class: "empty" }, "Die Geräteverwaltung ist nur für Administratoren verfügbar."));
    return;
  }

  const canDiscover = modOn("network_discovery") && modOn("device_discovery_notifications");
  let discoveredError = null;
  let [devices, ov, profiles, discoveredRes] = await Promise.all([
    api("/api/admin/devices"),
    api("/api/admin/overview"),
    api("/api/hardware/profiles"),
    canDiscover
      ? api("/api/admin/devices/discovered").catch((err) => {
          discoveredError = err?.detail || err?.message || "Neu erkannte Geräte konnten nicht geladen werden.";
          return { discovered: [] };
        })
      : Promise.resolve({ discovered: [] }),
  ]);
  let discoveredDevices = Array.isArray(discoveredRes?.discovered) ? discoveredRes.discovered : [];
  let groups = ov.groups || [];
  let users = ov.users || [];
  let addMenuOpen = false;
  let devSearch = "";
  let devFilter = "all"; // all | online | offline | warn | ble | mcu | macropad
  let devRoomFilter = "all";
  let devSort = "name";  // name | status | group
  let refreshPartialInfo = null;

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
    let nextDiscError = null;
    const [latestDevs, ovNow, discNow] = await Promise.all([
      api("/api/admin/devices"),
      api("/api/admin/overview"),
      canDiscover
        ? api("/api/admin/devices/discovered").catch((err) => {
            nextDiscError = err?.detail || err?.message || "Neu erkannte Geräte konnten nicht geladen werden.";
            return { discovered: [] };
          })
        : Promise.resolve({ discovered: [] }),
    ]);
    devices = latestDevs;
    groups = ovNow.groups || groups;
    users = ovNow.users || users;
    discoveredError = nextDiscError;
    discoveredDevices = Array.isArray(discNow?.discovered) ? discNow.discovered : [];
    renderDevicesBox();
  }

  async function refreshDevicesActive(btn) {
    const runner = async () => {
      const res = await api("/api/admin/devices/refresh", "POST");
      devices = res.devices || devices;
      groups = res.groups || groups;
      users = res.users || users;
      if (Array.isArray(res.failed) && res.failed.length > 0) {
        refreshPartialInfo = {
          at: res.refreshed_at,
          ok_count: res.ok_count,
          failed: res.failed,
        };
        toast(
          `${res.ok_count} von ${res.total} Geräten aktuell – ${res.failed.length} nicht erreichbar.`,
          "warn",
        );
        announce(`${res.failed.length} Geräte konnten nicht aktualisiert werden.`);
      } else {
        refreshPartialInfo = null;
        toast("Geräte erfolgreich aktualisiert.", "success");
        announce("Geräte erfolgreich aktualisiert.");
      }
      renderDevicesBox();
    };
    if (btn) {
      await withBusyButton(btn, "Wird aktualisiert …", runner, { okLabel: "Aktualisiert", errLabel: "Fehler", flashMs: 1400 });
    } else {
      await runner();
    }
  }

  function renderDevicesBox() {
    const buildTile = (d) => {
      const sm = statusMeta(d);
      const grpText = d.secondary_group_name
        ? `${d.group_name} · Sekundär: ${d.secondary_group_name}`
        : d.group_name || "Unzugeordnet";
      const showWarn = Boolean(d.warning_active && !d.warning_acknowledged);
      const isMcu = d.kind !== "ble";
      const isMacropad = isMcu && (d.device_role === "macropad" || d.device_type === "macropad");
      const roleBadge = isMcu
        ? isMacropad
          ? h(
              "span",
              { class: `dt-role-badge ${d.macropad_user_active ? "macropad" : "warn"}` },
              svgIcon("keypad", 12),
              "Macropad",
            )
          : h("span", { class: "dt-role-badge mcu" }, svgIcon("cpu", 12), "Microcontroller")
        : null;
      const roleSummary = isMacropad
        ? d.macropad_user_name
          ? d.macropad_user_active
            ? `Benutzer: ${d.macropad_user_name}`
            : `Benutzer inaktiv: ${d.macropad_user_name}`
          : "Kein Benutzer zugewiesen"
        : null;

      const lastSeenRaw = d.last_seen_at || d.last_heartbeat_at || d.updated_at;
      let lastSeenLabel = "";
      if (lastSeenRaw) {
        try {
          lastSeenLabel = new Date(lastSeenRaw).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
        } catch {
          lastSeenLabel = "";
        }
      }
      const missedHb = Number(d.missed_heartbeats) || 0;
      const metaBadges = [];
      if (lastSeenLabel) metaBadges.push(h("span", { class: "dt-meta-badge tabular" }, `Kontakt: ${lastSeenLabel}`));
      if (missedHb > 0) metaBadges.push(h("span", { class: `dt-meta-badge ${missedHb >= 3 ? "is-err" : "is-warn"} tabular` }, `${missedHb} verpasste HB`));
      else if (d.online) metaBadges.push(h("span", { class: "dt-meta-badge is-ok" }, "Signal stabil"));
      if (d.status === "error" && d.error_message) {
        metaBadges.push(h("span", { class: "dt-meta-badge is-err", title: d.error_message }, "Fehlerdetail prüfen"));
      }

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
          roleBadge,
        ),
        h("div", { class: "dt-row2" }, roleSummary ? `${roleSummary} · Gruppe: ${grpText}` : `Gruppe: ${grpText}`),
        h("div", { class: "dt-row3" }, formatAddr(d)),
        metaBadges.length ? h("div", { class: "dt-meta-row" }, metaBadges) : null,
      );
    };

    const onlineCount = devices.filter((d) => d.online).length;
    const offlineCount = devices.length - onlineCount;
    const warnCount = devices.filter((d) => Boolean(d.warning_active && !d.warning_acknowledged)).length;
    const macropadCount = devices.filter((d) => d.kind !== "ble" && (d.device_role === "macropad" || d.device_type === "macropad")).length;

    const q = devSearch.trim().toLowerCase();
    const filtered = devices
      .filter((d) => {
        const isMacropad = d.kind !== "ble" && (d.device_role === "macropad" || d.device_type === "macropad");
        if (devFilter === "online" && !d.online) return false;
        if (devFilter === "offline" && d.online) return false;
        if (devFilter === "warn" && !(d.warning_active && !d.warning_acknowledged)) return false;
        if (devFilter === "ble" && d.kind !== "ble") return false;
        if (devFilter === "mcu" && d.kind === "ble") return false;
        if (devFilter === "macropad" && !isMacropad) return false;
        if (devRoomFilter !== "all") {
          const rid = Number(devRoomFilter);
          if (d.group_id !== rid && d.secondary_group_id !== rid) return false;
        }
        if (q) {
          const hay = [d.name, d.group_name, d.secondary_group_name, d.address, d.mac, d.chip, d.macropad_user_name]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (devSort === "status") {
          const diff = Number(Boolean(b.online)) - Number(Boolean(a.online));
          if (diff !== 0) return diff;
        } else if (devSort === "group") {
          const diff = String(a.group_name || "").localeCompare(String(b.group_name || ""), "de");
          if (diff !== 0) return diff;
        }
        return String(a.name || "").localeCompare(String(b.name || ""), "de");
      });

    const bleDevices = filtered.filter((d) => d.kind === "ble");
    const mcuDevices = filtered.filter((d) => d.kind !== "ble");
    const hasFilter = devFilter !== "all" || devRoomFilter !== "all" || Boolean(q);

    const searchInput = h("input", {
      type: "search",
      value: devSearch,
      placeholder: "Gerät, Adresse, Chip oder Gruppe suchen …",
      "aria-label": "Geräte suchen",
      oninput: (e) => {
        devSearch = e.target.value;
        const pos = e.target.selectionStart;
        renderDevicesBox();
        const nextIn = outerBox.querySelector('input[type="search"]');
        if (nextIn) {
          nextIn.focus();
          try {
            nextIn.setSelectionRange(pos, pos);
          } catch {
            // ignore
          }
        }
      },
    });

    const sortSel = h(
      "select",
      {
        "aria-label": "Geräte sortieren",
        onchange: (e) => {
          devSort = e.target.value;
          renderDevicesBox();
        },
      },
      [
        ["name", "Sortierung: Name"],
        ["status", "Sortierung: Status"],
        ["group", "Sortierung: Gruppe"],
      ].map(([v, l]) => h("option", { value: v, selected: devSort === v }, l)),
    );

    const filterDefs = [
      ["all", "Alle"],
      ["online", "Online"],
      ["offline", "Offline"],
      ["warn", `Warnungen (${warnCount})`],
      ["ble", "BLE"],
      ["mcu", "MCU"],
      ["macropad", "Macropad"],
    ];

    setChildren(
      outerBox,
      h(
        "div",
        { class: "devices-outer-head" },
        h("h2", {}, "Verbundene & konfigurierte Geräte"),
        h(
          "div",
          { class: "btns" },
          h("span", { class: "meta-inline" }, `${devices.length} Gerät${devices.length === 1 ? "" : "e"} (${bleDevices.length} BLE · ${mcuDevices.length} Mikrocontroller)`),
          devices.some((d) => !d.online)
            ? h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: (e) =>
                    withBusyButton(
                      e.currentTarget,
                      "Verbinde neu …",
                      async () => {
                        const res = await api("/api/admin/devices/reconnect", "POST");
                        await refreshDevices();
                        toast(
                          res.reconnected > 0
                            ? `${res.reconnected} von ${res.checked} getrennten Geräten wiederverbunden.`
                            : `Verbindungsversuch für ${res.checked} getrennte Geräte abgeschlossen.`,
                          res.reconnected > 0 ? "success" : "warn",
                        );
                      },
                      { okLabel: "Geprüft", flashMs: 1400 },
                    ),
                },
                "Getrennte neu verbinden",
              )
            : null,
        ),
      ),
      devices.length
        ? h(
            "div",
            { class: "dev-health-strip", "aria-label": "Gerätegesundheitsübersicht" },
            h("div", { class: "dev-health-card" }, h("span", { class: "small muted" }, "Gesamt"), h("strong", {}, String(devices.length))),
            h("div", { class: "dev-health-card is-ok" }, h("span", { class: "small muted" }, "Online"), h("strong", {}, String(onlineCount))),
            h("div", { class: "dev-health-card" + (offlineCount > 0 ? " is-err" : "") }, h("span", { class: "small muted" }, "Offline"), h("strong", {}, String(offlineCount))),
            h("div", { class: "dev-health-card" + (warnCount > 0 ? " is-warn" : "") }, h("span", { class: "small muted" }, "Warnungen"), h("strong", {}, String(warnCount))),
            h("div", { class: "dev-health-card is-info" }, h("span", { class: "small muted" }, "Macropads"), h("strong", {}, String(macropadCount))),
          )
        : null,
      refreshPartialInfo
        ? h(
            "div",
            { class: "refresh-partial-box", role: "alert" },
            h(
              "div",
              { class: "inline", style: "justify-content:space-between;align-items:center" },
              h("strong", { class: "meta-amber" }, svgIcon("warn", 15), `${refreshPartialInfo.failed.length} Gerät${refreshPartialInfo.failed.length === 1 ? "" : "e"} nicht erreichbar (${refreshPartialInfo.ok_count} erfolgreich aktualisiert)`),
              h("button", { type: "button", class: "sm", onclick: () => { refreshPartialInfo = null; renderDevicesBox(); } }, "Schließen"),
            ),
            h(
              "ul",
              { class: "refresh-partial-list" },
              refreshPartialInfo.failed.map((f) => h("li", {}, h("strong", {}, f.name), ` (${f.protocol}): ${f.reason}`)),
            ),
          )
        : null,
      devices.length
        ? h(
            "div",
            { class: "dev-filter-bar" },
            searchInput,
            h(
              "div",
              { class: "seg-group", role: "group", "aria-label": "Geräte filtern" },
              filterDefs.map(([id, lbl]) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm seg-btn" + (devFilter === id ? " is-active" : ""),
                    "aria-pressed": String(devFilter === id),
                    onclick: () => {
                      devFilter = id;
                      renderDevicesBox();
                    },
                  },
                  lbl,
                ),
              ),
            ),
            h(
              "select",
              {
                "aria-label": "Nach Raum filtern",
                onchange: (e) => {
                  devRoomFilter = e.target.value;
                  renderDevicesBox();
                },
              },
              [
                h("option", { value: "all", selected: devRoomFilter === "all" }, "Alle Räume"),
                ...groups.map((g) => h("option", { value: String(g.id), selected: String(devRoomFilter) === String(g.id) }, g.name)),
              ],
            ),
            sortSel,
          )
        : null,
      canDiscover && (discoveredError || discoveredDevices.length)
        ? h(
            "section",
            { class: "devices-split-section dev-discovery-box", "aria-label": "Neu erkannte Geräte" },
            h(
              "div",
              { class: "devices-section-head" },
              h(
                "h3",
                {},
                svgIcon("bell", 16),
                discoveredError ? "Neu erkannte Geräte (Fehler beim Abruf)" : `Neu erkannte Geräte (${discoveredDevices.length})`,
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: act(async () => {
                    await refreshDevices();
                  }),
                },
                "Erneut prüfen",
              ),
            ),
            discoveredError
              ? h("div", { class: "dh-error-notice", role: "alert" }, `Abruf fehlgeschlagen: ${discoveredError}`)
              : h(
                  "div",
                  { class: "dev-discovery-list" },
                  discoveredDevices.slice(0, 8).map((item) =>
                    h(
                      "div",
                      { class: "dev-discovery-row" },
                      h(
                        "div",
                        {},
                        h(
                          "strong",
                          { class: "small" },
                          h("span", { class: "dh-proto-tag" }, String(item.source || "Netzwerk").toUpperCase()),
                          item.name || item.identifier || "Unbekanntes Gerät",
                        ),
                        h("div", { class: "small muted" }, item.detail || item.address || "Einrichtung möglich"),
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "sm primary",
                          onclick: () => (String(item.source || "").toLowerCase() === "ble" ? openAddBlePopup() : openAddMcuPopup()),
                        },
                        "Einrichten",
                      ),
                    ),
                  ),
                ),
          )
        : null,
      pendingPairings.length
        ? h(
            "section",
            { class: "devices-split-section", "aria-label": "Offene Verbindungsanfragen" },
            h(
              "div",
              { class: "devices-section-head" },
              h("h3", {}, svgIcon("warn", 16), `Offene Verbindungsanfragen (${pendingPairings.length})`),
            ),
            h("div", { style: "display:grid;gap:8px" }, pendingPairings.map((req) => buildPairingCard(req))),
          )
        : null,
      devices.length
        ? [
            h(
              "section",
              { class: "devices-split-section", "aria-label": "BLE-Geräte" },
              h(
                "div",
                { class: "devices-section-head" },
                h("h3", {}, svgIcon("bluetooth", 16), `BLE-Geräte (${bleDevices.length})`),
                h(
                  "button",
                  { type: "button", class: "sm", onclick: () => openAddBlePopup() },
                  svgIcon("plus", 14),
                  "BLE-Gerät hinzufügen",
                ),
              ),
              bleDevices.length
                ? h("div", { class: "devices-grid" }, bleDevices.map(buildTile))
                : h("p", { class: "empty" }, hasFilter ? "Keine passenden BLE-Geräte für diesen Filter." : "Noch keine BLE-LED-Streifen oder BLE-Sensoren gekoppelt."),
            ),
            h(
              "section",
              { class: "devices-split-section", "aria-label": "Mikrocontroller" },
              h(
                "div",
                { class: "devices-section-head" },
                h("h3", {}, svgIcon("cpu", 16), `Mikrocontroller & Steuer-Hardware (${mcuDevices.length})`),
                h(
                  "button",
                  { type: "button", class: "sm", onclick: () => openAddMcuPopup() },
                  svgIcon("plus", 14),
                  "Angeschlossenen Microcontroller hinzufügen",
                ),
              ),
              mcuDevices.length
                ? h("div", { class: "devices-grid" }, mcuDevices.map(buildTile))
                : h("p", { class: "empty" }, hasFilter ? "Keine passenden Mikrocontroller für diesen Filter." : "Noch keine Mikrocontroller eingerichtet."),
            ),
          ]
        : h(
            "p",
            { class: "empty" },
            "Noch keine Geräte eingerichtet. Nutze oben rechts das „+“ mit Pfeil, um ein BLE-Gerät oder einen Mikrocontroller hinzuzufügen.",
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
    const selectedAddrs = new Set();
    const overridePlugins = new Map();
    const defaultGid = groups.find((g) => g.id !== UNASSIGNED_ID)?.id ?? UNASSIGNED_ID;
    let batchGroupId = defaultGid;

    const body = h("div", { style: "display:grid;gap:14px" });
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();

    function itemPluginId(item) {
      return overridePlugins.get(item.address) || item.plugin_id || item.plugin || "generic_gatt";
    }

    async function renderPopup() {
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
          "BLE-Scan & Mehrfachauswahl",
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
        const batchWrap = h("div");

        function renderBatchBar() {
          if (!selectedAddrs.size) {
            setChildren(batchWrap, null);
            return;
          }
          const grpSel = sel(groupOptions(false), batchGroupId, (val) => {
            batchGroupId = +val;
          });
          setChildren(
            batchWrap,
            h(
              "div",
              { class: "batch-bar" },
              h("strong", {}, `${selectedAddrs.size} BLE-Gerät(e) zur Sammelübernahme gewählt`),
              h(
                "div",
                { class: "btns" },
                grpSel,
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary sm",
                    onclick: act(async () => {
                      msgCenter.clear();
                      const chosen = foundList.filter((x) => selectedAddrs.has(x.address) && !x.already_added);
                      if (!chosen.length) {
                        msgCenter.add("warning", "Keine neuen Geräte ausgewählt.");
                        return;
                      }
                      const payload = chosen.map((item) => ({
                        name: item.name || item.address,
                        address: item.address,
                        plugin_id: itemPluginId(item),
                        group_id: batchGroupId,
                        device_type: item.device_type,
                        manufacturer: item.manufacturer,
                      }));
                      const r = await api("/api/devices/ble/batch", "POST", { items: payload, default_group_id: batchGroupId });
                      selectedAddrs.clear();
                      const addedCount = (r.created || r.added || []).length;
                      const skippedCount = r.skipped?.length || 0;
                      await refreshDevices();
                      toast(`${addedCount} BLE-Gerät(e) hinzugefügt${skippedCount ? `, ${skippedCount} übersprungen` : ""}.`);
                      if (addedCount > 0 && !skippedCount) {
                        dlg.close();
                      } else {
                        msgCenter.add("info", `${addedCount} hinzugefügt, ${skippedCount} übersprungen (bereits vorhanden oder ungültig).`);
                        const scanRes = await api("/api/ble/scan", "POST", {}).catch(() => null);
                        if (scanRes) foundList = scanRes.all_devices || scanRes.discovered || [];
                        renderPopup();
                      }
                    }),
                  },
                  `Ausgewählte hinzufügen (${selectedAddrs.size})`,
                ),
              ),
            ),
          );
        }

        function renderScanItems() {
          const q = filterText.trim().toLowerCase();
          const filtered = q
            ? foundList.filter((item) =>
                `${item.name || ""} ${item.address || ""} ${item.plugin_label || ""} ${item.manufacturer || ""}`.toLowerCase().includes(q),
              )
            : foundList;
          const newCount = foundList.filter((x) => !x.already_added).length;
          countEl.textContent = foundList.length
            ? q
              ? `${filtered.length} von ${foundList.length} BLE-Geräten angezeigt (${newCount} neu)`
              : `${foundList.length} kompatible BLE-Geräte gefunden (${newCount} neu verfügbar)`
            : "";

          if (!filtered.length) {
            setChildren(
              listBox,
              foundList.length
                ? h("p", { class: "muted small", style: "padding:8px" }, "Kein BLE-Gerät entspricht dem Filter.")
                : null,
            );
            renderBatchBar();
            return;
          }

          setChildren(
            listBox,
            filtered.map((item) => {
              const curPid = itemPluginId(item);
              const isSelected = selectedAddrs.has(item.address);
              const isExisting = Boolean(item.already_added);
              const chk = h("input", {
                type: "checkbox",
                checked: isSelected,
                disabled: isExisting,
                "aria-label": `${item.name || item.address} auswählen`,
                onchange: (e) => {
                  if (e.target.checked) selectedAddrs.add(item.address);
                  else selectedAddrs.delete(item.address);
                  renderScanItems();
                  renderBatchBar();
                },
              });
              const profSel = sel(
                profiles.ble_plugins.map((p) => [p.id, p.label]),
                curPid,
                (pid) => {
                  overridePlugins.set(item.address, pid);
                  if (selectedAdv?.address === item.address && probeResult) {
                    const p = profiles.ble_plugins.find((x) => x.id === pid);
                    if (p) {
                      probeResult.plugin_id = p.id;
                      probeResult.services = JSON.parse(JSON.stringify(p.default_services));
                      probeResult.device_type = p.device_type;
                      probeResult.manufacturer = p.manufacturer;
                      renderPopup();
                    }
                  }
                },
              );
              profSel.style.maxWidth = "210px";
              profSel.disabled = isExisting;

              return h(
                "div",
                { class: `scan-item-multi${isSelected || selectedAdv?.address === item.address ? " selected" : ""}${isExisting ? " is-existing" : ""}` },
                chk,
                h(
                  "div",
                  { class: "scan-item-main" },
                  h(
                    "div",
                    { class: "row-inline", style: "display:flex;flex-wrap:wrap;gap:6px;align-items:center;" },
                    h("strong", {}, item.name || item.address),
                    isExisting
                      ? h("span", { class: "badge-chip ok" }, "Bereits hinzugefügt")
                      : item.connected
                        ? h("span", { class: "badge-chip acc" }, "Verbunden")
                        : h("span", { class: "badge-chip" }, "Bereit"),
                    typeof item.rssi === "number" && item.rssi < 0 ? h("span", { class: "badge-chip mono" }, `${item.rssi} dBm`) : null,
                    item.ambiguous ? h("span", { class: "badge-chip warn" }, "Protokoll prüfen") : null,
                  ),
                  h(
                    "div",
                    { class: "scan-meta-row mono" },
                    `${item.address}${item.manufacturer ? ` · ${item.manufacturer}` : ""}${item.confidence ? ` · Erkennung: ${item.confidence}` : ""}`,
                  ),
                  item.ambiguous && (item.ambiguity_reason || item.reason)
                    ? h("div", { class: "small", style: "color:var(--amber);" }, item.ambiguity_reason || item.reason)
                    : null,
                ),
                h(
                  "div",
                  { class: "scan-actions" },
                  profSel,
                  isExisting && item.existing_device_id
                    ? h(
                        "button",
                        {
                          type: "button",
                          class: "sm",
                          onclick: () => {
                            dlg.close();
                            openDeviceConfigModal(item.existing_device_id);
                          },
                        },
                        "Konfigurieren",
                      )
                    : h(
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
                              plugin_id: itemPluginId(item),
                            });
                            renderPopup();
                          }),
                        },
                        selectedAdv?.address === item.address ? "Ausgewählt" : "Einzeln konfigurieren",
                      ),
                ),
              );
            }),
          );
          renderBatchBar();
        }
        renderScanItems();

        const filterInput = foundList.length
          ? h("input", {
              type: "search",
              value: filterText,
              placeholder: "Gefundene BLE-Geräte filtern (Name, MAC, Hersteller, Profil)…",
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
                overridePlugins.set(selectedAdv.address, p.id);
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
            h("h3", {}, `Einzelkonfiguration: ${selectedAdv.name || selectedAdv.address} (${selectedAdv.address})`),
            h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("BLE-Profil / Plugin", pluginSel)),
            h("div", { class: "cfg-grid" }, field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
            h("div", { class: "cfg-grid" }, field("Datenformat", fmtSel), h("label", { class: "check" }, notifyChk, "Notifications / Indications aktiv")),
            h("strong", { class: "small" }, "Erkannte GATT-Services & Characteristics"),
            gattBox,
            h("div", { class: "btns", style: "justify-content:flex-end" }, h("button", { type: "submit", class: "primary" }, "Speichern & Hinzufügen")),
          );
        }

        const selectableNew = foundList.filter((x) => !x.already_added);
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
                    foundList = r.all_devices || r.discovered || [];
                    scanMsg = r.message || "";
                    selectedAddrs.clear();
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
            selectableNew.length > 1
              ? h(
                  "button",
                  {
                    type: "button",
                    onclick: () => {
                      if (selectedAddrs.size === selectableNew.length) selectedAddrs.clear();
                      else selectableNew.forEach((x) => selectedAddrs.add(x.address));
                      renderScanItems();
                    },
                  },
                  selectedAddrs.size === selectableNew.length ? "Auswahl aufheben" : `Alle neuen wählen (${selectableNew.length})`,
                )
              : null,
            navigator.bluetooth
              ? h(
                  "button",
                  {
                    type: "button",
                    onclick: async () => {
                      try {
                        const dev = await navigator.bluetooth.requestDevice({
                          acceptAllDevices: true,
                          optionalServices: [
                            "00010203-0405-0607-0809-0a0b0c0d1910",
                            "0000fff0-0000-1000-8000-00805f9b34fb",
                            "0000ffe0-0000-1000-8000-00805f9b34fb",
                          ],
                        });
                        const lower = (dev.name || "").toLowerCase();
                        const guessedPlugin =
                          lower.includes("govee") || lower.includes("h617")
                            ? "govee_h617a"
                            : lower.includes("melk") || lower.includes("magic")
                              ? "magic_lantern"
                              : lower.includes("shy-") || lower.includes("duoco") || lower.includes("elk") || lower.includes("bledom")
                                ? "duoco_strip"
                                : "generic_gatt";
                        const label = profiles.ble_plugins.find((p) => p.id === guessedPlugin)?.label || "Generisches GATT-Profil";
                        foundList = foundList.concat({
                          address: dev.id || "WEB-BLE",
                          name: dev.name || "Web-Bluetooth-Gerät",
                          rssi: null,
                          plugin: guessedPlugin,
                          plugin_id: guessedPlugin,
                          plugin_label: label,
                          already_added: false,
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
          batchWrap,
          listBox,
          configForm,
        );
      } else {
        const nameIn = h("input", { placeholder: "z. B. Wohnzimmer LED-Streifen", maxlength: 60, required: true });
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

  // --- Popup 2: Geführter 5-Schritte-Assistent für Makrocontroller & Mikrocontroller ---
  function openAddMcuPopup() {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    const body = h("div", { style: "display:grid;gap:14px" });
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();
    const defaultGid = groups.find((g) => g.id !== UNASSIGNED_ID)?.id ?? UNASSIGNED_ID;

    const FAMILIES = [
      { id: "esp32", title: "ESP32-Familie", desc: "ESP32, ESP32-S3, C3, C6, H2, ESP8266 (WLAN + optional BLE)" },
      { id: "arduino", title: "Arduino", desc: "Uno R4 WiFi, Nano ESP32, Nano, Mega 2560" },
      { id: "rp2040", title: "Raspberry Pi Pico", desc: "Pico, Pico W, Pico 2 / RP2350, XIAO RP2040" },
      { id: "other", title: "Weitere Controller", desc: "STM32, Teensy, nRF52840, Raspberry Pi" },
    ];

    function boardFamily(b) {
      const id = String(b.id || "").toLowerCase();
      const arch = String(b.architecture || "").toLowerCase();
      const mfg = String(b.manufacturer || "").toLowerCase();
      if (id.startsWith("arduino") || mfg.includes("arduino")) return "arduino";
      if (id.includes("pico") || id.includes("rp2040") || arch.includes("rp2040") || arch.includes("rp2350")) return "rp2040";
      if (id.startsWith("esp") || arch.includes("esp32") || arch.includes("esp8266") || id.includes("m5stack") || id.includes("lilygo") || id.includes("lolin") || id.includes("waveshare") || id.includes("feather-esp32")) return "esp32";
      return "other";
    }

    function inferFamilyFromBoardId(boardId) {
      const b = profiles.boards.find((x) => x.id === boardId);
      return b ? boardFamily(b) : "esp32";
    }

    const firstBoard = profiles.boards[0] || { id: "esp32-devkit-30", variants: [{ id: "a", name: "Standard" }], connection_types: ["websocket", "usb"], supported_protocols: ["wifi", "usb", "serial"] };
    const mpEligibleInit = eligibleMacropadUsers(users);

    const wiz = {
      step: 1,
      family: inferFamilyFromBoardId(firstBoard.id),
      boardId: firstBoard.id,
      variant: firstBoard.variants?.[0]?.id || "a",
      deviceRole: "microcontroller",
      macropadUserId: mpEligibleInit[0]?.id ? String(mpEligibleInit[0].id) : "",
      name: "",
      groupId: defaultGid,
      secondaryGroupId: "",
      connectionType: firstBoard.connection_types?.[0] || "usb",
      address: "/dev/ttyUSB0",
      host: "",
      portNum: "81",
      baudRate: "115200",
      mqttTopic: "",
      mac: "",
      wifiSsid: "",
      wifiPass: "",
      selectedBin: "",
      usbSessionId: null,
      webSerialInfo: null,
      ports: [],
      portsReason: "",
      probeInfo: null,
      toolchain: null,
      firmwareBins: [],
      firmwareVariants: [],
      serverWifiConfigured: false,
      busy: false,
      cancelling: false,
      activeFlashJobId: null,
      flashAbortController: null,
      flashProgress: 0,
      flashStatusText: "",
      createdResult: null,
      firmwareCodeResult: null,
    };

    function triggerTextDownload(filename, content) {
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function currentBoard() {
      return profiles.boards.find((b) => b.id === wiz.boardId) || profiles.boards[0];
    }

    function syncBoardSelection(boardId) {
      const b = profiles.boards.find((x) => x.id === boardId);
      if (!b) return;
      wiz.boardId = b.id;
      wiz.family = boardFamily(b);
      if (!b.variants?.some((v) => v.id === wiz.variant)) {
        wiz.variant = b.variants?.[0]?.id || "a";
      }
      const conns = b.connection_types || ["usb", "serial"];
      if (!conns.includes(wiz.connectionType)) {
        wiz.connectionType = conns[0];
      }
    }

    async function loadHardwareEnvironment() {
      try {
        const [portsRes, fwRes, binsRes, wifiRes] = await Promise.all([
          api("/api/ports").catch(() => null),
          api("/api/admin/firmware").catch(() => null),
          api("/api/admin/firmware/bins").catch(() => null),
          api("/api/admin/settings/wifi").catch(() => null),
        ]);
        if (portsRes) {
          wiz.ports = portsRes.ports || [];
          wiz.portsReason = portsRes.reason || "";
          if (portsRes.toolchain) wiz.toolchain = portsRes.toolchain;
          if (wiz.ports.length && (wiz.address === "/dev/ttyUSB0" || !wiz.address)) {
            const p0 = wiz.ports[0];
            wiz.address = p0.port;
            if (p0.board_id) syncBoardSelection(p0.board_id);
          }
        }
        if (fwRes) {
          wiz.firmwareVariants = fwRes.variants || [];
          if (fwRes.toolchain) wiz.toolchain = fwRes.toolchain;
        }
        if (binsRes) {
          wiz.firmwareBins = binsRes.bins || [];
          if (wiz.firmwareBins.length && !wiz.selectedBin) {
            wiz.selectedBin = wiz.firmwareBins[0].name;
          }
        }
        if (wifiRes) {
          wiz.serverWifiConfigured = Boolean(wifiRes.configured);
        }
      } catch {
        // handled individually
      }
    }

    function matchFirmwareVariant() {
      const b = currentBoard();
      if (!wiz.firmwareVariants.length || !b) return "";
      const byBoard = wiz.firmwareVariants.find((v) => v.board_id === b.id);
      if (byBoard) return byBoard.name;
      const chipLow = String(b.chip || "").toLowerCase();
      const byChip = wiz.firmwareVariants.find((v) => chipLow.includes(String(v.chip || "").toLowerCase()));
      return byChip?.name || wiz.firmwareVariants[0]?.name || "";
    }

    async function registerDeviceRecordOnly() {
      const b = currentBoard();
      const effectiveName = wiz.name.trim() || `${b?.name || "Controller"}`;
      const effectiveAddr =
        wiz.connectionType === "usb" || wiz.connectionType === "serial"
          ? wiz.address.trim() || "WebSerial"
          : wiz.host.trim() || wiz.address.trim() || "auto";
      const res = await api("/api/devices/microcontroller", "POST", {
        name: effectiveName,
        board_id: wiz.boardId,
        variant: wiz.variant,
        device_role: wiz.deviceRole,
        macropad_user_id: wiz.deviceRole === "macropad" ? Number(wiz.macropadUserId) || null : null,
        group_id: +wiz.groupId,
        secondary_group_id: wiz.secondaryGroupId ? +wiz.secondaryGroupId : null,
        connection_type: wiz.connectionType,
        address: effectiveAddr,
        mac: wiz.mac || undefined,
        connection: {
          host: wiz.host.trim() || undefined,
          port: wiz.portNum ? +wiz.portNum : undefined,
          serial_port: wiz.address.trim() || undefined,
          baud_rate: +wiz.baudRate || 115200,
          mqtt_topic: wiz.mqttTopic.trim() || undefined,
        },
      });
      wiz.createdResult = res;
      if (res.device?.id) {
        wiz.firmwareCodeResult = await api(`/api/admin/devices/${res.device.id}/firmware`).catch(() => null);
      }
      await refreshDevices();
      return res;
    }

    function renderStepper() {
      const labels = [
        [1, "Controller"],
        [2, "Modell & Name"],
        [3, "Port & Prüfen"],
        [4, "Firmware & Flash"],
        [5, "Abschluss"],
      ];
      return h(
        "div",
        { class: "wizard-steps", role: "navigation", "aria-label": "Einrichtungsschritte" },
        labels.map(([num, label]) =>
          h(
            "button",
            {
              type: "button",
              class: `wizard-step${wiz.step === num ? " active" : wiz.step > num ? " done" : ""}`,
              disabled: num === 5 && !wiz.createdResult,
              onclick: () => {
                if (num < 5 || wiz.createdResult) {
                  wiz.step = num;
                  renderWizard();
                }
              },
            },
            h("span", { class: "ws-num" }, wiz.step > num ? "✓" : String(num)),
            h("span", { class: "ws-lbl" }, label),
          ),
        ),
      );
    }

    function renderWizard() {
      const b = currentBoard();
      let stepContent = null;

      if (wiz.step === 1) {
        const famBoards = profiles.boards.filter((x) => boardFamily(x) === wiz.family);
        stepContent = h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Schritt 1: Controller-Familie wählen"),
          h(
            "div",
            { class: "wizard-family-grid" },
            FAMILIES.map((f) => {
              const count = profiles.boards.filter((x) => boardFamily(x) === f.id).length;
              return h(
                "button",
                {
                  type: "button",
                  class: `wizard-family-card${wiz.family === f.id ? " selected" : ""}`,
                  onclick: () => {
                    wiz.family = f.id;
                    const firstInFam = profiles.boards.find((x) => boardFamily(x) === f.id);
                    if (firstInFam) syncBoardSelection(firstInFam.id);
                    renderWizard();
                  },
                },
                h("strong", {}, `${f.title} (${count})`),
                h("span", { class: "small muted" }, f.desc),
              );
            }),
          ),
          h(
            "div",
            { class: "notice-box" },
            `${famBoards.length} Board-Profil(e) in der gewählten Familie verfügbar. Falls der Controller bereits per USB angesteckt ist, kannst du ihn im dritten Schritt auch direkt auslesen.`,
          ),
          h(
            "div",
            { class: "btns", style: "justify-content:flex-end" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: () => {
                  wiz.step = 2;
                  renderWizard();
                },
              },
              "Weiter zu Modell & Variante",
            ),
          ),
        );
      } else if (wiz.step === 2) {
        const famBoards = profiles.boards.filter((x) => boardFamily(x) === wiz.family);
        const list = famBoards.length ? famBoards : profiles.boards;
        const boardSel = sel(
          list.map((x) => [x.id, `${x.name} (${x.chip || x.architecture})${x.verified ? " · Verifiziert" : ""}`]),
          wiz.boardId,
          (id) => {
            syncBoardSelection(id);
            renderWizard();
          },
        );
        const varSel = sel(
          (b?.variants || [{ id: "a", name: "Standard" }]).map((v) => [v.id, `${v.id}: ${v.name}`]),
          wiz.variant,
          (val) => {
            wiz.variant = val;
          },
        );
        const nameIn = h("input", {
          value: wiz.name,
          placeholder: `z. B. Wohnzimmer ${b?.chip || "Controller"}`,
          maxlength: 60,
          oninput: (e) => {
            wiz.name = e.target.value;
          },
        });
        const grpSel = sel(groupOptions(false), wiz.groupId, (val) => {
          wiz.groupId = +val;
        });
        const secSel = sel(groupOptions(true), wiz.secondaryGroupId, (val) => {
          wiz.secondaryGroupId = val;
        });
        const mpUsers = eligibleMacropadUsers(users);
        const roleSel = sel(
          [
            ["microcontroller", "Normaler Microcontroller (Standardfunktion)"],
            ["macropad", "Macropad (Befehle als Server-Benutzer ausführen)"],
          ],
          wiz.deviceRole,
          (val) => {
            wiz.deviceRole = val;
            if (val === "macropad" && !wiz.macropadUserId && mpUsers[0]?.id) {
              wiz.macropadUserId = String(mpUsers[0].id);
            }
            renderWizard();
          },
        );
        const mpUserSel = sel(
          mpUsers.length
            ? mpUsers.map((u) => [String(u.id), `${u.name} (${formatUserPermSummary(u, groups)})`])
            : [["", "Kein aktiver Benutzer (role: user) vorhanden"]],
          wiz.macropadUserId,
          (val) => {
            wiz.macropadUserId = val;
            renderWizard();
          },
        );
        const missingNote =
          b && !b.supported_protocols.includes("wifi") && !b.supported_protocols.includes("ble")
            ? " Hinweis: Kein natives WLAN/BLE — nur USB/Seriell."
            : b && !b.supported_protocols.includes("ble")
              ? " Hinweis: Kein integriertes BLE."
              : "";

        stepContent = h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Schritt 2: Gerätetyp, Modell, Name & Gruppe festlegen"),
          h(
            "div",
            { class: "cfg-grid" },
            field("Gerätetyp", roleSel),
            wiz.deviceRole === "macropad" ? field("Ausführender Server-Benutzer", mpUserSel) : null,
          ),
          wiz.deviceRole === "macropad"
            ? h(
                "div",
                { class: "notice-box" + (!mpUsers.length ? " warn" : "") },
                mpUsers.length
                  ? "Macropad-Modus: Befehle dieses Geräts werden direkt mit den Berechtigungen des gewählten Server-Benutzers ausgeführt (ohne Administrator- oder Root-Rechte)."
                  : "Kein aktiver Standard-Benutzer vorhanden. Bitte lege zuerst unter Verwaltung → Benutzer einen normalen Benutzer (keinen Admin) an.",
              )
            : null,
          h("div", { class: "cfg-grid" }, field("Platine / Modell", boardSel), field("Variante", varSel)),
          b
            ? h("div", { class: "notice-box" }, `Architektur: ${b.architecture} · Protokolle: ${(b.supported_protocols || []).join(", ").toUpperCase()}.${missingNote}`)
            : null,
          h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
          h(
            "div",
            { class: "btns", style: "justify-content:space-between" },
            h("button", { type: "button", onclick: () => { wiz.step = 1; renderWizard(); } }, "Zurück"),
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: async () => {
                  msgCenter.clear();
                  if (wiz.deviceRole === "macropad" && !wiz.macropadUserId) {
                    msgCenter.add("error", "Für ein Macropad muss ein aktiver Server-Benutzer ausgewählt werden.");
                    return;
                  }
                  wiz.step = 3;
                  await loadHardwareEnvironment();
                  renderWizard();
                },
              },
              "Weiter zu Verbindung & Port",
            ),
          ),
        );
      } else if (wiz.step === 3) {
        const connTypes = b?.connection_types || ["usb", "serial"];
        const connSel = sel(
          connTypes.map((c) => [c, c.toUpperCase()]),
          wiz.connectionType,
          (c) => {
            wiz.connectionType = c;
            renderWizard();
          },
        );
        const portOpts = wiz.ports.map((p) => [p.port, p.label || `${p.port} (${p.chip})`]);
        const portSel = wiz.ports.length
          ? sel(
              portOpts,
              wiz.ports.some((p) => p.port === wiz.address) ? wiz.address : wiz.ports[0].port,
              (val) => {
                wiz.address = val;
                const matched = wiz.ports.find((p) => p.port === val);
                if (matched?.board_id) syncBoardSelection(matched.board_id);
                renderWizard();
              },
            )
          : null;
        const addrIn = h("input", {
          class: "mono",
          value: wiz.address,
          placeholder: "/dev/ttyUSB0 oder COM3",
          oninput: (e) => {
            wiz.address = e.target.value;
          },
        });
        const hostIn = h("input", {
          class: "mono",
          value: wiz.host,
          placeholder: "192.168.1.50",
          oninput: (e) => {
            wiz.host = e.target.value;
          },
        });
        const portNumIn = h("input", {
          type: "number",
          value: wiz.portNum,
          oninput: (e) => {
            wiz.portNum = e.target.value;
          },
        });
        const baudIn = h("input", {
          type: "number",
          value: wiz.baudRate,
          oninput: (e) => {
            wiz.baudRate = e.target.value;
          },
        });
        const mqttIn = h("input", {
          class: "mono",
          value: wiz.mqttTopic,
          placeholder: "smarthome/mcu1",
          oninput: (e) => {
            wiz.mqttTopic = e.target.value;
          },
        });

        stepContent = h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Schritt 3: Verbindung & USB-Port prüfen"),
          h("div", { class: "cfg-grid" }, field("Verbindungsart", connSel), portSel ? field("Erkannter Server-Port", portSel) : null, field("Port / Geräteadresse", addrIn)),
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  msgCenter.clear();
                  await loadHardwareEnvironment();
                  msgCenter.add(wiz.ports.length ? "success" : "info", wiz.portsReason || `${wiz.ports.length} Port(s) gefunden.`);
                  renderWizard();
                }),
              },
              svgIcon("refresh", 14),
              "Ports neu scannen",
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: act(async () => {
                  msgCenter.clear();
                  const r = await api("/api/ports/probe", "POST", { port: wiz.address.trim() });
                  wiz.probeInfo = r;
                  if (r.reachable) {
                    if (r.smarthome_info?.board_id) syncBoardSelection(r.smarthome_info.board_id);
                    if (r.smarthome_info?.mac) wiz.mac = r.smarthome_info.mac;
                    msgCenter.add("success", `Controller am Port ${r.port} erkannt (${r.detected_chip}${r.smarthome_info?.fw ? `, FW ${r.smarthome_info.fw}` : ""}).`);
                  } else {
                    msgCenter.add("error", r.error?.detail || "Controller konnte am Port nicht angesprochen werden.", r.error);
                  }
                  renderWizard();
                }),
              },
              "Port prüfen (SMARTHOME_INFO)",
            ),
            window.SHWebSerial?.isSupported()
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: act(async () => {
                      msgCenter.clear();
                      const det = await window.SHWebSerial.detectUsbMcu();
                      wiz.webSerialInfo = det;
                      wiz.usbSessionId = det.sessionId;
                      if (det.board_id) syncBoardSelection(det.board_id);
                      if (det.mac) wiz.mac = det.mac;
                      if (!wiz.name) wiz.name = det.chip || "";
                      msgCenter.add("success", `Browser-WebSerial erkannt: ${det.chip} (${det.manufacturer})${det.mac ? ` · MAC ${det.mac}` : ""}`);
                      renderWizard();
                    }),
                  },
                  "Browser WebSerial erkennen",
                )
              : null,
          ),
          wiz.portsReason ? h("div", { class: "notice-box" + (wiz.ports.length ? "" : " warn") }, wiz.portsReason) : null,
          wiz.webSerialInfo
            ? h("div", { class: "notice-box" }, `WebSerial aktiv: ${wiz.webSerialInfo.chip} (${wiz.webSerialInfo.board_id})${wiz.webSerialInfo.fw_version ? ` · Firmware ${wiz.webSerialInfo.fw_version}` : ""}`)
            : null,
          h("div", { class: "cfg-grid" }, field("Host / IP (für WLAN/HTTP/WS)", hostIn), field("Netzwerk-Port", portNumIn), field("Baudrate", baudIn), field("MQTT-Topic (optional)", mqttIn)),
          h(
            "div",
            { class: "btns", style: "justify-content:space-between" },
            h("button", { type: "button", onclick: () => { wiz.step = 2; renderWizard(); } }, "Zurück"),
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: () => {
                  wiz.step = 4;
                  renderWizard();
                },
              },
              "Weiter zu Firmware & Flashen",
            ),
          ),
        );
      } else if (wiz.step === 4) {
        const ssidIn = h("input", {
          value: wiz.wifiSsid,
          placeholder: "WLAN-Name (SSID)",
          oninput: (e) => {
            wiz.wifiSsid = e.target.value;
          },
        });
        const passIn = h("input", {
          type: "password",
          value: wiz.wifiPass,
          placeholder: "WLAN-Passwort",
          oninput: (e) => {
            wiz.wifiPass = e.target.value;
          },
        });
        const binSel = wiz.firmwareBins.length
          ? sel(
              wiz.firmwareBins.map((bin) => [bin.name, `${bin.name} (${bin.chip}, ${Math.round(bin.size / 1024)} KB)`]),
              wiz.selectedBin,
              (val) => {
                wiz.selectedBin = val;
              },
            )
          : null;

        const tc = wiz.toolchain;
        const activeTools = tc
          ? tc.tools ||
            [tc.arduino_cli ? "arduino-cli" : null, tc.platformio ? "platformio" : null, tc.esptool ? "esptool" : null].filter(Boolean)
          : [];
        const tcText = tc
          ? tc.available
            ? `Aktive Server-Toolchains: ${activeTools.join(", ") || tc.preferred || "verfügbar"}`
            : tc.reason || `Keine Server-Flash-Toolchain installiert (${tc.missing_hint || "arduino-cli / pio / esptool fehlen"}).`
          : "Toolchain-Status wird geladen…";

        const ssidLabel = wiz.serverWifiConfigured
          ? "WLAN SSID (gespeichert – optional überschreiben)"
          : "WLAN SSID (erforderlich für Wi-Fi-Firmware)";

        const cancelWarningText =
          "Ein Abbruch während des Uploads kann das Gerät in einem unfertigen Zustand lassen. Ggf. BOOT-Taste halten und neu flashen.";

        stepContent = h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, "Schritt 4: Firmware bereitstellen oder flashen"),
          h("div", { class: "notice-box" + (tc && !tc.available ? " warn" : "") }, tcText),
          h("div", { class: "cfg-grid" }, field(ssidLabel, ssidIn), field("WLAN Passwort", passIn)),
          binSel ? field("Vorkompilierte .bin-Datei (für WebSerial Flash)", binSel) : null,
          wiz.busy
            ? h(
                "div",
                { style: "display:grid;gap:8px;" },
                h(
                  "div",
                  { style: "display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;" },
                  h("div", { class: "small" }, wiz.flashStatusText || "Vorgang läuft…"),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm danger",
                      disabled: wiz.cancelling || (!wiz.activeFlashJobId && !wiz.flashAbortController),
                      onclick: act(async () => {
                        wiz.cancelling = true;
                        wiz.flashStatusText = "Breche Flash-Vorgang ab…";
                        renderWizard();
                        if (wiz.activeFlashJobId) {
                          await api(`/api/admin/flash/${encodeURIComponent(wiz.activeFlashJobId)}/cancel`, "POST", {});
                        } else if (wiz.flashAbortController) {
                          wiz.flashAbortController.abort();
                        }
                      }),
                    },
                    wiz.cancelling ? "Bricht ab…" : "Abbrechen",
                  ),
                ),
                h("div", { class: "wizard-progress-bar" }, h("div", { class: "wizard-progress-fill", style: `width:${wiz.flashProgress}%` })),
                h("div", { class: "small muted" }, cancelWarningText),
              )
            : null,
          h(
            "div",
            { class: "btns", style: "flex-wrap:wrap;" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                disabled: wiz.busy || (tc && !tc.available),
                onclick: act(async () => {
                  msgCenter.clear();
                  wiz.busy = true;
                  wiz.cancelling = false;
                  wiz.activeFlashJobId = null;
                  wiz.flashAbortController = null;
                  wiz.flashProgress = 5;
                  wiz.flashStatusText = "Starte Flash-Vorgang auf dem Server…";
                  renderWizard();
                  try {
                    const variant = matchFirmwareVariant() || wiz.boardId;
                    const r = await api("/api/admin/flash", "POST", {
                      port: wiz.address.trim(),
                      variant,
                      board_id: wiz.boardId,
                      device_role: wiz.deviceRole,
                      macropad_user_id: wiz.deviceRole === "macropad" ? Number(wiz.macropadUserId) || null : null,
                      name: wiz.name.trim() || undefined,
                      group_id: +wiz.groupId,
                      wifi_ssid: wiz.wifiSsid.trim() || undefined,
                      wifi_pass: wiz.wifiPass,
                    });
                    if (r.job) {
                      wiz.activeFlashJobId = r.job;
                      wiz.flashProgress = 8;
                      wiz.flashStatusText = "Flash-Job aktiv…";
                      renderWizard();
                      let doneJob = null;
                      const deadline = Date.now() + 18 * 60 * 1000;
                      while (Date.now() < deadline) {
                        await new Promise((res) => setTimeout(res, 500));
                        const st = await api(`/api/admin/flash/${encodeURIComponent(r.job)}`);
                        if (Number.isFinite(st.pct)) wiz.flashProgress = st.pct;
                        if (st.msg) wiz.flashStatusText = st.msg;
                        renderWizard();
                        if (st.state === "done" || st.state === "error" || st.state === "cancelled") {
                          doneJob = st;
                          break;
                        }
                      }
                      if (!doneJob) {
                        throw new Error("Flash-Job hat das Zeitlimit (18 Minuten) überschritten.");
                      }
                      if (doneJob.state === "cancelled") {
                        msgCenter.add("info", `Flash-Vorgang abgebrochen. ${cancelWarningText}`);
                        return;
                      }
                      if (doneJob.state !== "done") {
                        const jobErr = new Error(doneJob.msg || "Flash-Vorgang fehlgeschlagen.");
                        jobErr.error_details = {
                          code: doneJob.error_code || "FLASH_FAILED",
                          cause: doneJob.msg,
                          address: doneJob.port,
                          raw_log: doneJob.raw_log || undefined,
                        };
                        throw jobErr;
                      }
                      await refreshDevices();
                      const createdDev = devices.find((x) => x.id === doneJob.device) || { id: doneJob.device, name: wiz.name || wiz.boardId };
                      if (doneJob.device) {
                        wiz.firmwareCodeResult = await api(`/api/admin/devices/${doneJob.device}/firmware`).catch(() => null);
                      }
                      wiz.createdResult = { device: createdDev, token: doneJob.token };
                    } else {
                      await refreshDevices();
                      wiz.createdResult = { device: r.device, token: r.token, serial_provisioning: r.serial_provisioning };
                    }
                    wiz.flashProgress = 100;
                    wiz.step = 5;
                  } catch (err) {
                    msgCenter.add("error", err.message, err.error_details);
                  } finally {
                    wiz.busy = false;
                    wiz.cancelling = false;
                    wiz.activeFlashJobId = null;
                    renderWizard();
                  }
                }),
              },
              "Direkt über Server flashen",
            ),
            window.SHWebSerial?.isSupported() && wiz.usbSessionId && wiz.selectedBin
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "primary",
                    disabled: wiz.busy,
                    onclick: act(async () => {
                      msgCenter.clear();
                      wiz.busy = true;
                      wiz.cancelling = false;
                      wiz.activeFlashJobId = null;
                      wiz.flashAbortController = new AbortController();
                      wiz.flashProgress = 5;
                      wiz.flashStatusText = "Lade .bin-Firmware vom Server…";
                      renderWizard();
                      try {
                        const binUrl = `/api/admin/firmware/bins/${encodeURIComponent(wiz.selectedBin)}`;
                        const binResp = await fetch(binUrl, {
                          credentials: "same-origin",
                          signal: wiz.flashAbortController.signal,
                        });
                        if (!binResp.ok) {
                          throw new Error(`Firmware-Download fehlgeschlagen (HTTP ${binResp.status}).`);
                        }
                        const binBuf = await binResp.arrayBuffer();
                        wiz.flashProgress = 10;
                        wiz.flashStatusText = "Übertrage Firmware per WebSerial…";
                        renderWizard();
                        await window.SHWebSerial.flashFirmwareBin(wiz.usbSessionId, binBuf, {
                          signal: wiz.flashAbortController.signal,
                          onProgress: (pct) => {
                            wiz.flashProgress = pct;
                            wiz.flashStatusText = `Übertrage Firmware per WebSerial (${pct}%)…`;
                            renderWizard();
                          },
                        });
                        const regRes = await registerDeviceRecordOnly();
                        if (wiz.firmwareCodeResult?.serial_provisioning && wiz.usbSessionId) {
                          await window.SHWebSerial.provisionSerialConfig(wiz.usbSessionId, wiz.firmwareCodeResult.serial_provisioning).catch(() => {});
                        }
                        wiz.createdResult = regRes;
                        wiz.flashProgress = 100;
                        wiz.step = 5;
                      } catch (err) {
                        if (err?.name === "AbortError") {
                          msgCenter.add("info", `WebSerial-Flash abgebrochen. ${cancelWarningText}`);
                        } else {
                          msgCenter.add("error", err.message || "WebSerial-Flash fehlgeschlagen.", err.error_details);
                        }
                      } finally {
                        wiz.busy = false;
                        wiz.cancelling = false;
                        wiz.flashAbortController = null;
                        renderWizard();
                      }
                    }),
                  },
                  "Per Browser-WebSerial (.bin) flashen",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                disabled: wiz.busy,
                onclick: act(async () => {
                  msgCenter.clear();
                  wiz.busy = true;
                  renderWizard();
                  try {
                    await registerDeviceRecordOnly();
                    wiz.step = 5;
                  } catch (err) {
                    msgCenter.add("error", err.message, err.error_details);
                  } finally {
                    wiz.busy = false;
                    renderWizard();
                  }
                }),
              },
              "Gerät anlegen & Firmware (.ino) herunterladen",
            ),
          ),
          h(
            "div",
            { class: "btns", style: "justify-content:flex-start" },
            h("button", { type: "button", disabled: wiz.busy, onclick: () => { wiz.step = 3; renderWizard(); } }, "Zurück"),
          ),
        );
      } else {
        const res = wiz.createdResult;
        const dev = res?.device;
        const fw = wiz.firmwareCodeResult;
        stepContent = h(
          "div",
          { class: "cfg-section" },
          h("h3", {}, `Schritt 5: Controller „${dev?.name || "Unbekannt"}“ eingerichtet`),
          res?.token
            ? [
                h(
                  "div",
                  { class: "modal-msg-item success", role: "status" },
                  h("div", { class: "modal-msg-head" }, "Erfolg"),
                  h("div", { class: "modal-msg-text" }, "Controller gespeichert. Geräte-Token für /ws/device:"),
                ),
                h("pre", { class: "modal-tech-pre", style: "font-size:13px" }, res.token),
              ]
            : h("div", { class: "notice-box" }, "Controller wurde erfolgreich gespeichert."),
          fw?.code
            ? h(
                "div",
                { class: "btns" },
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: () => triggerTextDownload(fw.filename || "smarthome-controller.ino", fw.code),
                  },
                  `${fw.filename || "Firmware (.ino)"} herunterladen`,
                ),
                fw.platformio_ini
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm",
                        onclick: () => triggerTextDownload("platformio.ini", fw.platformio_ini),
                      },
                      "platformio.ini herunterladen",
                    )
                  : null,
              )
            : null,
          h(
            "div",
            { class: "btns", style: "justify-content:flex-end" },
            h(
              "button",
              {
                type: "button",
                onclick: () => dlg.close(),
              },
              "Fertig",
            ),
            dev?.id
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "primary",
                    onclick: () => {
                      dlg.close();
                      go({ type: "boards", deviceId: dev.id });
                    },
                  },
                  "Platinen-Editor & Pins öffnen",
                )
              : null,
          ),
        );
      }

      setChildren(
        body,
        h(
          "div",
          { class: "dlg-head" },
          h("h2", {}, "Makrocontroller einrichten (5 Schritte)"),
          h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18)),
        ),
        renderStepper(),
        msgCenter.el,
        stepContent,
      );
    }

    setChildren(dlg, body);
    renderWizard();
    dlg.showModal();
  }

  // --- Einheitliche Geräte-Konfigurationsansicht (BLE & Microcontroller) ---
  async function openDeviceConfigModal(did) {
    const dlg = $("#dlg");
    dlg.className = "dlg-wide";
    const msgCenter = createModalMessageCenter();
    msgCenter.bindAsActiveSink();
    let devLogsError = null;
    const [detail, ovNow, logRes] = await Promise.all([
      api(`/api/admin/devices/${did}`),
      api("/api/admin/overview"),
      api(`/api/admin/devices/${did}/logs?limit=10&offset=0`).catch((err) => {
        devLogsError = err?.detail || err?.message || "Gerätehistorie konnte nicht geladen werden.";
        return { logs: [], total: 0, has_more: false, max_per_device: 100 };
      }),
    ]);
    groups = ovNow.groups || groups;
    users = ovNow.users || users;
    const dev = detail.device;
    const devBundles = detail.bundles || [];
    let devLogs = Array.isArray(logRes?.logs) ? logRes.logs.slice() : [];
    let devLogsTotal = Number.isFinite(Number(logRes?.total)) ? Number(logRes.total) : devLogs.length;
    let devLogsHasMore = Boolean(logRes?.has_more);
    const devLogsMax = Number.isFinite(Number(logRes?.max_per_device)) ? Number(logRes.max_per_device) : 100;
    let devLogsLoading = false;

    if (dev.last_error_details) {
      msgCenter.add(dev.online ? "warning" : "error", dev.last_error_details.cause || dev.error_message, dev.last_error_details);
    }

    const nameIn = h("input", { value: dev.name, maxlength: 60, required: true });
    const grpSel = sel(groupOptions(false), dev.group_id, () => {});
    const secSel = sel(groupOptions(true), dev.secondary_group_id || "", () => {});
    const mpUsers = eligibleMacropadUsers(users);
    const curRole = dev.kind === "microcontroller" ? dev.device_role || "microcontroller" : "ble";
    const curMpUid = dev.macropad_user_id ? String(dev.macropad_user_id) : mpUsers[0]?.id ? String(mpUsers[0].id) : "";
    const mpUserOpts = mpUsers.map((u) => [String(u.id), `${u.name} (${formatUserPermSummary(u, groups)})`]);
    if (dev.macropad_user_id && !mpUsers.some((u) => u.id === dev.macropad_user_id)) {
      mpUserOpts.unshift([
        String(dev.macropad_user_id),
        `${dev.macropad_user_name || "Benutzer #" + dev.macropad_user_id} (ungültig/inaktiv — bitte ändern)`,
      ]);
    }
    if (mpUserOpts.length === 0) {
      mpUserOpts.push(["", "Kein aktiver Benutzer (role: user) vorhanden"]);
    }
    const roleSel =
      dev.kind === "microcontroller"
        ? sel(
            [
              ["microcontroller", "Normaler Microcontroller (Standard)"],
              ["macropad", "Macropad (Benutzer-Berechtigung)"],
            ],
            curRole,
            () => syncRoleSection(),
          )
        : null;
    const mpUserSel = dev.kind === "microcontroller" ? sel(mpUserOpts, curMpUid, () => syncRoleSection()) : null;
    const mpUserFieldWrap = mpUserSel ? field("Ausführender Server-Benutzer", mpUserSel) : null;
    const roleNoticeEl = dev.kind === "microcontroller" ? h("div", { class: "notice-box" }) : null;
    function syncRoleSection() {
      if (!roleSel || !mpUserSel || !mpUserFieldWrap || !roleNoticeEl) return;
      const isMp = roleSel.value === "macropad";
      mpUserFieldWrap.hidden = !isMp;
      if (!isMp) {
        roleNoticeEl.className = "notice-box";
        roleNoticeEl.textContent = "Standard-Microcontroller: liefert Sensordaten und steuert seine eigenen Pins/Ausgänge.";
      } else if (!mpUsers.length) {
        roleNoticeEl.className = "notice-box warn";
        roleNoticeEl.textContent = "Kein aktiver Standard-Benutzer (role: user) verfügbar. Bitte unter Verwaltung → Benutzer einen Benutzer anlegen.";
      } else {
        const picked = mpUsers.find((u) => String(u.id) === mpUserSel.value);
        roleNoticeEl.className = picked ? "notice-box" : "notice-box warn";
        roleNoticeEl.textContent = picked
          ? `Macropad-Befehle dieses Geräts werden automatisch auf die Berechtigungen von „${picked.name}“ beschränkt (keine Admin-/Root-Rechte).`
          : "Der aktuell ausgewählte Benutzer ist inaktiv oder ungültig. Bitte einen aktiven Standard-Benutzer auswählen.";
      }
    }
    syncRoleSection();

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
              if (dev.kind === "microcontroller" && roleSel && mpUserSel) {
                if (roleSel.value === "macropad" && !mpUserSel.value) {
                  msgCenter.add("error", "Für ein Macropad muss ein aktiver Server-Benutzer ausgewählt werden.");
                  return;
                }
                payload.device_role = roleSel.value;
                payload.macropad_user_id = roleSel.value === "macropad" ? Number(mpUserSel.value) : null;
              }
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
          h("h3", {}, "Allgemein, Gerätetyp & Gruppen"),
          h(
            "div",
            { class: "small muted" },
            `${dev.manufacturer} · ${dev.model} · Typ: ${dev.device_type} · UID: ${dev.device_uid} · Verpasste Heartbeats: ${dev.missed_heartbeats || 0}${dev.last_seen_at ? ` · Letzter Kontakt: ${new Date(dev.last_seen_at).toLocaleString("de-DE")}` : ""}`,
          ),
          h("div", { class: "cfg-grid" }, field("Gerätename", nameIn), field("Primäre Gruppe (Pflicht)", grpSel), field("Sekundäre Gruppe (optional)", secSel)),
          roleSel ? h("div", { class: "cfg-grid" }, field("Gerätetyp", roleSel), mpUserFieldWrap) : null,
          roleNoticeEl,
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
              (() => {
                const bundlesHost = h("div", { class: "mcu-bundle-list" }, h("span", { class: "small muted" }, "Bundles werden geladen …"));
                const fmtSel = sel([["ino", "Arduino Sketch (.ino)"], ["json", "Konfigurations-Bundle (.json)"]], "ino", () => {});
                const verIn = h("input", { value: dev.firmware_version || "1.0.0", maxlength: 32, placeholder: "1.0.0", style: "width:110px" });
                const loadSavedBundles = async () => {
                  try {
                    const res = await api(`/api/admin/devices/${did}/bundles`);
                    const list = Array.isArray(res?.bundles) ? res.bundles : [];
                    if (!list.length) {
                      setChildren(bundlesHost, h("p", { class: "small muted", style: "margin:4px 0" }, "Noch keine Bundles für diesen Mikrocontroller gespeichert."));
                      return;
                    }
                    setChildren(
                      bundlesHost,
                      list.map((b) =>
                        h(
                          "div",
                          { class: "mcu-bundle-row" },
                          h(
                            "div",
                            { class: "mcu-bundle-meta" },
                            h("strong", { class: "small" }, b.name),
                            h("span", { class: "small muted tabular" }, `v${b.version || "1.0.0"} · ${String(b.format || "ino").toUpperCase()} · ${String(b.created_at || "").slice(0, 16).replace("T", " ")} · ${b.status || "ready"}`),
                          ),
                          h(
                            "div",
                            { class: "btns" },
                            h(
                              "a",
                              {
                                class: "btn-link sm",
                                href: `/api/admin/devices/${did}/bundles/${encodeURIComponent(b.id)}/download`,
                                download: b.filename || `bundle.${b.format || "ino"}`,
                              },
                              svgIcon("download", 13),
                              "Download",
                            ),
                            h(
                              "button",
                              {
                                type: "button",
                                class: "sm danger",
                                onclick: act(async () => {
                                  await api(`/api/admin/devices/${did}/bundles/${encodeURIComponent(b.id)}`, "DELETE");
                                  toast("Bundle gelöscht.");
                                  await loadSavedBundles();
                                }),
                              },
                              "Löschen",
                            ),
                          ),
                        ),
                      ),
                    );
                  } catch {
                    setChildren(bundlesHost, h("p", { class: "small muted" }, "Bundles konnten nicht geladen werden."));
                  }
                };
                loadSavedBundles();
                return h(
                  "div",
                  { class: "mcu-bundles-section" },
                  h("h4", { class: "small", style: "margin:10px 0 4px" }, "Gespeicherte Mikrocontroller-Bundles"),
                  bundlesHost,
                  h(
                    "div",
                    { class: "btns", style: "margin-top:8px;align-items:center;flex-wrap:wrap" },
                    fmtSel,
                    verIn,
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm primary",
                        onclick: act(async () => {
                          await api(`/api/admin/devices/${did}/bundles`, "POST", {
                            format: fmtSel.value,
                            version: verIn.value.trim() || "1.0.0",
                          });
                          toast("Neues Bundle gespeichert.", "success");
                          await loadSavedBundles();
                        }),
                      },
                      svgIcon("plus", 13),
                      "Bundle erstellen & speichern",
                    ),
                  ),
                );
              })(),
            ),
        (() => {
          if (!devLogs.length && !devLogsError) return null;
          const logsSummaryEl = h("summary", { style: "cursor:pointer;font-weight:600;font-size:13.5px" }, "");
          const logsListBox = h("div", { class: "dev-logs-box" });
          const renderDevLogs = () => {
            logsSummaryEl.textContent = devLogsError
              ? "Kommunikationsprotokoll (Fehler beim Laden)"
              : `Kommunikationsprotokoll (${devLogs.length} von ${devLogsTotal} Einträgen)`;
            if (devLogsError) {
              setChildren(
                logsListBox,
                h("div", { class: "dh-error-notice", role: "alert" }, `Protokoll konnte nicht geladen werden: ${devLogsError}`),
              );
              return;
            }
            const items = h(
              "div",
              { class: "modal-msg-center" },
              devLogs.map((l) => {
                const ts = String(l.at || "");
                const hhmmss = ts.length >= 19 ? ts.slice(11, 19) : ts;
                return h(
                  "div",
                  { class: `modal-msg-item ${l.level === "ok" ? "success" : l.level === "warn" ? "warning" : l.level === "error" ? "error" : "info"}` },
                  `${hhmmss} · ${String(l.protocol || "SYS").toUpperCase()} · ${l.message || ""}`,
                );
              }),
            );
            const metaRow = h(
              "div",
              { class: "dev-logs-meta" },
              h("span", { class: "small muted" }, `${devLogs.length} von ${devLogsTotal} · max. ${devLogsMax} Einträge gespeichert`),
              devLogsHasMore
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      disabled: devLogsLoading ? true : undefined,
                      onclick: async () => {
                        if (devLogsLoading) return;
                        devLogsLoading = true;
                        renderDevLogs();
                        try {
                          const next = await api(`/api/admin/devices/${did}/logs?limit=20&offset=${devLogs.length}`);
                          const extra = Array.isArray(next?.logs) ? next.logs : [];
                          devLogs = devLogs.concat(extra);
                          devLogsTotal = Number.isFinite(Number(next?.total)) ? Number(next.total) : devLogs.length;
                          devLogsHasMore = Boolean(next?.has_more);
                        } catch (err) {
                          devLogsError = err?.detail || err?.message || "Ältere Einträge konnten nicht geladen werden.";
                        } finally {
                          devLogsLoading = false;
                          renderDevLogs();
                        }
                      },
                    },
                    devLogsLoading ? "Lade…" : "Ältere Einträge laden",
                  )
                : null,
            );
            setChildren(logsListBox, items, metaRow);
          };
          renderDevLogs();
          return h(
            "details",
            { class: "cfg-section", open: modOn("device_extended_history") || Boolean(devLogsError) ? undefined : null },
            logsSummaryEl,
            logsListBox,
          );
        })(),
        h(
          "div",
          { class: "btns", style: "justify-content:space-between;flex-wrap:wrap" },
          h(
            "div",
            { class: "btns" },
            h(
              "button",
              {
                type: "button",
                onclick: act(async () => {
                  const res = await api(`/api/admin/devices/${did}/duplicate`, "POST");
                  dlg.close();
                  toast(`Gerät als „${res?.device?.name || "Kopie"}“ dupliziert.`, "success");
                  await refreshDevices();
                }),
              },
              svgIcon("copy", 14),
              "Duplizieren",
            ),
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
        h("button", { type: "button", onclick: (e) => refreshDevicesActive(e.currentTarget) }, svgIcon("refresh", 15), "Aktualisieren"),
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

// --- Anpassbares Dashboard-Hub (#/dashboard) ---
const loadDashboardHubView = act(async () => {
  if (!modOn("custom_dashboard")) {
    setChildren($("#view"), h("p", { class: "empty" }, "Das Dashboard-Modul ist deaktiviert. Aktiviere es in den Einstellungen unter „Module und Funktionen“."));
    return;
  }
  if (!window.SHDashboardHub?.renderDashboardHub) {
    setChildren($("#view"), h("p", { class: "empty" }, "Dashboard-Modul konnte nicht geladen werden."));
    return;
  }
  await window.SHDashboardHub.renderDashboardHub({
    root: $("#view"),
    h,
    setChildren,
    api,
    svgIcon,
    toast,
    go,
    openSettingsTab: (tab) => {
      adminTab = tab;
      go({ type: "admin" });
    },
    isAdmin: me.role === "admin",
    modules: me.modules || {},
  });
  renderOptionsDock();
});

// --- Visueller Flow-Editor (#/flows) ---
const loadFlowEditorView = act(async () => {
  if (me.role !== "admin") {
    setChildren($("#view"), h("p", { class: "empty" }, "Der visuelle Flow-Editor ist nur für Administratoren verfügbar."));
    return;
  }
  if (!modOn("visual_flow_editor")) {
    setChildren($("#view"), h("p", { class: "empty" }, "Der visuelle Flow-Editor ist deaktiviert. Aktiviere ihn unter „Einstellungen → Module und Funktionen“."));
    return;
  }
  if (!window.SHFlowEditor?.renderFlowEditorView) {
    setChildren($("#view"), h("p", { class: "empty" }, "Flow-Editor-Modul konnte nicht geladen werden."));
    return;
  }
  await window.SHFlowEditor.renderFlowEditorView({
    root: $("#view"),
    h,
    setChildren,
    api,
    svgIcon,
    toast,
    kindDefault: view.flowKind || "automation",
    modules: me.modules || {},
  });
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
      withBusyButton,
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
