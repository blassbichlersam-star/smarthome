const $ = (s, el = document) => el.querySelector(s);

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, String(v));
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k);
  return e;
}

function setChildren(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

async function api(url, method = "GET", body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(typeof data.detail === "string" ? data.detail : `Fehler ${res.status}`);
    err.status = res.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

// Theme
try {
  const savedTheme = localStorage.getItem("macropad_theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
} catch {
  // ignore
}

function isDark() {
  return document.documentElement.dataset.theme === "dark";
}
function syncThemeBtn() {
  $("#themeToggleBtn").textContent = isDark() ? "Hellmodus aktivieren" : "Dunkelmodus aktivieren";
}
$("#themeToggleBtn").addEventListener("click", () => {
  const next = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("macropad_theme", next);
  } catch {
    // ignore
  }
  syncThemeBtn();
});

// State
let boards = [];
let projects = [];
let activeId = null;
let selectedControlId = null;
let activeTab = "hardware";
let activeLayer = "0";
let dirty = false;
let lastValidation = null;
let firmwareOut = null;
let simLedHealth = "ok"; // "ok" | "connecting" | "tx" | "error"
let simLedErrorReason = "BLE / WLAN Kommunikationsfehler";

const bleScanState = {
  scanning: false,
  available: true,
  reason: null,
  items: [],
  duration: 5,
};

const serialState = {
  scanning: false,
  available: false,
  reason: null,
  ports: [],
  toolchain: { arduino_cli: false, platformio: false },
  selectedPort: "",
  uploading: false,
  uploadLog: "",
  uploadError: "",
};

const shConn = {
  url: localStorage.getItem("mp_sh_url") || "http://127.0.0.1:3000",
  pluginKey: localStorage.getItem("mp_sh_key") || "",
  connected: false,
  statusMsg: "",
  statusKind: "info",
  targets: { groups: [], bundles: [] },
  lastSyncResult: null,
};

function ensureStatusLeds(p) {
  if (!p.status_leds || typeof p.status_leds !== "object") {
    p.status_leds = {
      mode: "triple_ws2812",
      ws2812_pin: p.status_led_pin ?? 4,
      pins: [p.status_led_pin ?? 4, 22, 23],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    };
  }
  if (!Array.isArray(p.status_leds.pins)) p.status_leds.pins = [4, 22, 23];
  return p.status_leds;
}

function ensureProfiles(p) {
  if (!Array.isArray(p.profiles) || p.profiles.length === 0) {
    p.profiles = [
      { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
      { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
    ];
  }
  if (p.active_profile == null || !Number.isFinite(Number(p.active_profile))) {
    p.active_profile = Math.max(0, Math.min(p.profiles.length - 1, Number(p.active_layer) || 0));
  }
  return p.profiles;
}

function ensureDirectTargets(p) {
  if (!Array.isArray(p.direct_targets)) p.direct_targets = [];
  return p.direct_targets;
}

function currentProj() {
  const p = projects.find((x) => x.id === activeId) || null;
  if (p) {
    ensureStatusLeds(p);
    ensureProfiles(p);
    ensureDirectTargets(p);
  }
  return p;
}

function currentBoard() {
  const p = currentProj();
  return boards.find((b) => b.id === p?.board_id) || boards[0] || null;
}

function boardPins() {
  const p = currentProj();
  const b = currentBoard();
  if (!b || !p) return [];
  return b.pins_by_variant?.[p.variant] || Object.values(b.pins_by_variant || {})[0] || [];
}

function markDirty(flag = true) {
  dirty = flag;
  $("#dirtyHint").hidden = !flag;
}

function selectOpt(options, cur, onChange) {
  return h(
    "select",
    { onchange: (e) => onChange(e.target.value) },
    options.map(([v, l]) => h("option", { value: v, selected: String(v) === String(cur) }, l)),
  );
}

function field(label, control) {
  return h("label", { class: "field" }, h("span", {}, label), control);
}

function pinOptions(includeNone = false, needCap = null) {
  const pins = boardPins().filter((p) => !needCap || (p.capabilities || []).includes(needCap));
  const opts = pins.map((p) => {
    const warn = (p.flags || []).length ? ` [${p.flags.join(",")}]` : "";
    return [p.gpio, `${p.label || "GPIO " + p.gpio} (GPIO ${p.gpio})${warn}`];
  });
  return includeNone ? [["", "Nicht belegt"], ...opts] : opts;
}

function collectUsedGpios(p) {
  const used = new Set();
  if (!p) return used;
  const sled = p.status_leds;
  if (sled && sled.mode !== "none") {
    if (sled.mode === "triple_ws2812" && sled.ws2812_pin != null) used.add(sled.ws2812_pin);
    else if (sled.mode === "triple_gpio") (sled.pins || []).forEach((pin) => pin != null && used.add(pin));
    else if (sled.mode === "single" && sled.pins?.[0] != null) used.add(sled.pins[0]);
  }
  for (const dt of p.direct_targets || []) {
    if (dt.transport === "gpio_pwm") {
      [dt.gpio_r, dt.gpio_g, dt.gpio_b, dt.gpio_w].forEach((pin) => pin != null && used.add(pin));
    } else if (dt.transport === "neopixel" && dt.neopixel_pin != null) {
      used.add(dt.neopixel_pin);
    }
  }
  if (p.wiring_mode === "matrix") {
    [...(p.matrix_row_pins || []), ...(p.matrix_col_pins || [])].forEach((pin) => used.add(pin));
  }
  for (const c of p.controls || []) {
    [c.pin, c.pin_a, c.pin_b, c.pin_sw].forEach((pin) => pin != null && used.add(pin));
  }
  return used;
}

function nextFreeGpio(needCap = "digital_in") {
  const p = currentProj();
  const used = collectUsedGpios(p);
  const clean = boardPins().find(
    (pin) => (pin.capabilities || []).includes(needCap) && !(pin.flags || []).length && !used.has(pin.gpio),
  );
  if (clean) return clean.gpio;
  const any = boardPins().find((pin) => (pin.capabilities || []).includes(needCap) && !used.has(pin.gpio));
  return any ? any.gpio : boardPins()[0]?.gpio ?? 4;
}

function computeClientStatusLedPreview(p, health = "ok", errorReason = "Kommunikations-/Hardwarefehler") {
  const cfg = ensureStatusLeds(p);
  const profiles = ensureProfiles(p);
  const activeIdx = Math.max(0, Math.min(profiles.length - 1, Math.trunc(Number(p.active_profile) || 0)));
  const activeProfile = profiles[activeIdx] || profiles[0];
  const activeSlot = Math.max(0, Math.min(2, Math.trunc(Number(activeProfile?.led_slot ?? activeIdx) || 0)));

  if (health === "error") {
    if (cfg.mode === "triple_gpio" || cfg.error_behavior === "led3_red_blink" || cfg.error_behavior === "led3_steady") {
      return [0, 1, 2].map((i) => {
        if (i === 2) {
          return {
            index: i,
            active: true,
            color: cfg.error_color || "#ef4444",
            blink: cfg.error_behavior !== "led3_steady",
            roleLabel: "LED 3 · Fehler (Rot)",
            stateLabel: errorReason,
          };
        }
        const prof = profiles.find((x) => x.led_slot === i);
        const isProfActive = i === activeSlot;
        return {
          index: i,
          active: isProfActive,
          color: prof?.color || "#0284c7",
          blink: false,
          roleLabel: `LED ${i + 1} · ${prof?.name || `Profil ${i + 1}`}`,
          stateLabel: isProfActive ? "Aktiv (Profil)" : "Aus",
        };
      });
    }
    return [0, 1, 2].map((i) => ({
      index: i,
      active: true,
      color: cfg.error_color || "#ef4444",
      blink: true,
      roleLabel: `LED ${i + 1}`,
      stateLabel: `Fehler: ${errorReason}`,
    }));
  }

  if (health === "connecting") {
    return [0, 1, 2].map((i) => ({
      index: i,
      active: i === activeSlot || i === 2,
      color: cfg.connecting_color || "#f59e0b",
      blink: true,
      roleLabel: `LED ${i + 1}`,
      stateLabel: "Verbindungsaufbau…",
    }));
  }

  if (health === "tx") {
    return [0, 1, 2].map((i) => {
      const prof = profiles.find((x) => x.led_slot === i);
      const isSlot = i === activeSlot;
      return {
        index: i,
        active: isSlot || i === 2,
        color: i === 2 ? cfg.ok_flash_color || "#22c55e" : prof?.color || "#0284c7",
        blink: false,
        roleLabel: i === 2 && !prof ? "LED 3 · Rückmeldung" : `LED ${i + 1} · ${prof?.name || `Profil ${i + 1}`}`,
        stateLabel: i === 2 ? "Befehl bestätigt" : isSlot ? "Aktiv" : "Bereit",
      };
    });
  }

  return [0, 1, 2].map((i) => {
    const prof = profiles.find((x) => x.led_slot === i);
    const isSlot = i === activeSlot;
    return {
      index: i,
      active: isSlot,
      color: isSlot ? activeProfile?.color || "#0284c7" : "#475569",
      blink: false,
      roleLabel: prof ? `LED ${i + 1} · ${prof.name}` : `LED ${i + 1} · Fehler / Status`,
      stateLabel: isSlot ? `Aktiv (${activeProfile?.name})` : prof ? "Inaktiv" : "Bereit (Rot bei Fehler)",
    };
  });
}

function switchProfileLocal(p, nextIdx) {
  const profiles = ensureProfiles(p);
  const count = profiles.length;
  const target =
    nextIdx === undefined || nextIdx === null
      ? ((Math.trunc(Number(p.active_profile) || 0) + 1) % count)
      : Math.max(0, Math.min(count - 1, Math.trunc(Number(nextIdx) || 0)));
  p.active_profile = target;
  p.active_layer = target;
  activeLayer = String(target);
  simLedHealth = "ok";
  renderCanvas();
  renderInspector();
}

async function autoAssignPinsForController(ctrlObj) {
  const res = await api(`/api/macropads/${encodeURIComponent(ctrlObj.id || "new")}/auto-pins`, "POST", {
    controller: ctrlObj,
  });
  return res;
}

async function runBleScan() {
  bleScanState.scanning = true;
  renderAll();
  if (wizardState.open) renderSetupWizard();
  try {
    const res = await api("/api/ble/scan", "POST", { duration_s: bleScanState.duration || 5 });
    bleScanState.available = Boolean(res.available);
    bleScanState.reason = res.reason || null;
    bleScanState.items = Array.isArray(res.items) ? res.items : [];
    if (bleScanState.items.length > 0) {
      toast(`${bleScanState.items.length} BLE-Gerät(e) gefunden.`);
    } else if (!bleScanState.available) {
      toast(bleScanState.reason || "Kein Bluetooth-Adapter auf diesem Host.");
    } else {
      toast("Keine BLE-Geräte in Reichweite gefunden.");
    }
  } catch (err) {
    bleScanState.available = false;
    bleScanState.reason = err.message;
    toast(err.message);
  } finally {
    bleScanState.scanning = false;
    renderAll();
    if (wizardState.open) renderSetupWizard();
  }
}

async function scanWebBluetoothDevice(onFound) {
  if (!navigator.bluetooth?.requestDevice) {
    toast("Browser Web-Bluetooth wird in diesem Fenster nicht unterstützt. Nutze den BLE-Scan oder gib die MAC direkt ein.");
    return;
  }
  try {
    const dev = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        "00010203-0405-0607-0809-0a0b0c0d1910",
        "0000fff0-0000-1000-8000-00805f9b34fb",
        "0000ffe0-0000-1000-8000-00805f9b34fb",
        "00001815-0000-1000-8000-00805f9b34fb",
      ],
    });
    const name = dev.name || "Bluetooth-LED";
    const upper = name.toUpperCase();
    const proto =
      upper.includes("GOVEE") || upper.includes("H61") || upper.includes("H60") || upper.includes("H167") || upper.includes("IHOMENT")
        ? "govee_h617a"
        : upper.includes("ELK") || upper.includes("BLEDOM") || upper.includes("DUOCO") || upper.includes("MELK")
          ? "duoco_strip"
          : upper.includes("SWITCHBOT")
            ? "switchbot_relay"
            : "generic_gatt";
    onFound({
      address: "",
      name,
      ble_protocol: proto,
      plugin_label: `Web-Bluetooth (${proto})`,
    });
  } catch (err) {
    if (err?.name !== "NotFoundError") toast(err.message || "Web-Bluetooth abgebrochen.");
  }
}

async function refreshSerialPorts() {
  serialState.scanning = true;
  if (activeTab === "firmware") renderInspector();
  if (wizardState.open) renderSetupWizard();
  try {
    const res = await api("/api/serial/ports");
    serialState.available = Boolean(res.available);
    serialState.reason = res.reason || null;
    serialState.ports = Array.isArray(res.ports) ? res.ports : [];
    serialState.toolchain = res.toolchain || { arduino_cli: false, platformio: false };
    if (!serialState.selectedPort && serialState.ports[0]?.path) {
      serialState.selectedPort = serialState.ports[0].path;
    }
  } catch (err) {
    serialState.reason = err.message;
  } finally {
    serialState.scanning = false;
    if (activeTab === "firmware") renderInspector();
    if (wizardState.open) renderSetupWizard();
  }
}

async function sendConfigViaWebSerial(configLine) {
  if (!navigator.serial?.requestPort) {
    toast("WebSerial wird nur in Chromium/Edge über HTTPS oder localhost unterstützt.");
    return;
  }
  let port;
  try {
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    const writer = port.writable.getWriter();
    await writer.write(new TextEncoder().encode(`${configLine}\n`));
    writer.releaseLock();
    toast("Konfiguration (WLAN/Profil) per USB-Serial an ESP32 gesendet.");
  } catch (err) {
    if (err?.name !== "NotFoundError") toast(err.message || "WebSerial fehlgeschlagen.");
  } finally {
    if (port?.readable || port?.writable) {
      await port.close().catch(() => {});
    }
  }
}

function bleProtoLabel(proto) {
  if (proto === "govee_h617a") return "Govee H617A / H167";
  if (proto === "duoco_strip") return "ELK-BLEDOM / duoCo Strip";
  if (proto === "switchbot_relay") return "SwitchBot / Relais";
  return "Generisches GATT";
}

function addBleItemToController(p, item) {
  const targets = ensureDirectTargets(p);
  const normMac = String(item.address || "").trim().toUpperCase();
  if (normMac && targets.some((t) => String(t.ble_mac || "").toUpperCase() === normMac)) {
    toast(`„${item.name}“ (${normMac}) ist bereits als Direkt-LED-Ziel hinzugefügt.`);
    return false;
  }
  targets.push({
    id: `d_ble_${Date.now().toString(36)}_${targets.length + 1}`,
    name: item.name && item.name !== normMac ? item.name : `BLE-LED (${bleProtoLabel(item.ble_protocol)})`,
    transport: "ble_gatt",
    ble_mac: normMac || "AA:BB:CC:DD:EE:FF",
    ble_protocol: item.ble_protocol || "govee_h617a",
    ble_service_uuid: item.ble_service_uuid || undefined,
    ble_char_uuid: item.ble_char_uuid || undefined,
  });
  return true;
}

function switchToProject(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) return;
  activeId = p.id;
  selectedControlId = p.controls?.[0]?.id || null;
  activeLayer = String(p.active_profile || 0);
  firmwareOut = null;
  simLedHealth = "ok";
  markDirty(false);
  renderAll();
}

async function deleteProjectById(id) {
  if (projects.length <= 1) {
    toast("Mindestens ein Macropad-Projekt muss vorhanden bleiben.");
    return;
  }
  try {
    await api(`/api/macropads/${encodeURIComponent(id)}`, "DELETE");
    projects = projects.filter((x) => x.id !== id);
    if (activeId === id) {
      activeId = projects[0]?.id || null;
      selectedControlId = projects[0]?.controls?.[0]?.id || null;
      firmwareOut = null;
      markDirty(false);
    }
    renderAll();
    toast("Macropad gelöscht.");
  } catch (err) {
    toast(err.message);
  }
}

async function runValidation() {
  const p = currentProj();
  const box = $("#validationBox");
  if (!p) {
    box.className = "validation-box";
    box.textContent = "";
    return;
  }
  try {
    lastValidation = await api(`/api/macropads/${encodeURIComponent(p.id)}/validate`, "POST", { controller: p });
    const autoBtn = h(
      "button",
      {
        type: "button",
        id: "autoPinsBtn",
        class: "sm",
        onclick: async () => {
          try {
            const fixed = await autoAssignPinsForController(p);
            Object.assign(p, fixed.controller);
            markDirty();
            renderAll();
            toast(
              fixed.validation.valid
                ? "Alle benötigten Pins wurden konfliktfrei vergeben."
                : "Pins aktualisiert – bitte Konflikte prüfen.",
            );
          } catch (err) {
            toast(err.message);
          }
        },
      },
      "Alle freien Pins automatisch vergeben",
    );
    if (lastValidation.valid) {
      box.className = "validation-box ok";
      setChildren(
        box,
        h(
          "div",
          { class: "profile-card-head" },
          h("strong", {}, `Hardware-Prüfung bestanden · ${lastValidation.usedPins.length} GPIO-Pin(s) vergeben`),
          autoBtn,
        ),
        lastValidation.warnings?.length
          ? h("div", { class: "small" }, `Hinweise: ${lastValidation.warnings.join(" · ")}`)
          : null,
      );
    } else {
      box.className = "validation-box err";
      setChildren(
        box,
        h(
          "div",
          { class: "profile-card-head" },
          h("strong", {}, "Pin-Konflikt oder fehlende Pin-Belegung:"),
          autoBtn,
        ),
        lastValidation.errors.map((e) => h("div", {}, `• ${e}`)),
      );
    }
  } catch (err) {
    box.className = "validation-box err";
    box.textContent = err.message;
  }
}

function renderMacropadTabs() {
  const bar = $("#macropadTabsBar");
  if (!bar) return;
  setChildren(
    bar,
    projects.map((p) => {
      const brd = boards.find((b) => b.id === p.board_id);
      const isAct = p.id === activeId;
      return h(
        "div",
        { class: `mp-tab-wrap ${isAct ? "active" : ""}` },
        h(
          "button",
          {
            type: "button",
            class: "mp-tab-btn",
            role: "tab",
            "aria-selected": String(isAct),
            onclick: () => switchToProject(p.id),
          },
          h("span", {}, p.name),
          isAct && dirty ? h("span", { title: "Ungespeichert", style: "color:var(--amber)" }, "●") : null,
          h("span", { class: "mp-tab-chip" }, (brd?.chip || "ESP32").toUpperCase()),
        ),
        projects.length > 1
          ? h(
              "button",
              {
                type: "button",
                class: "mp-tab-close",
                title: "Macropad-Tab schließen/löschen",
                onclick: (e) => {
                  e.stopPropagation();
                  deleteProjectById(p.id);
                },
              },
              "×",
            )
          : null,
      );
    }),
    h(
      "button",
      {
        type: "button",
        id: "addTabBtn",
        class: "mp-tab-add",
        onclick: () => openSetupWizard(),
      },
      "+ Neues Macropad",
    ),
  );
}

function renderSidebar() {
  setChildren(
    $("#projectList"),
    projects.map((p) =>
      h(
        "button",
        {
          type: "button",
          class: "project-btn",
          role: "listitem",
          "aria-current": p.id === activeId ? "true" : null,
          onclick: () => switchToProject(p.id),
        },
        h("span", { class: "p-name" }, p.name),
        h(
          "span",
          { class: "p-meta" },
          `${p.cols}×${p.rows} · ${(p.profiles || []).length || 2} Profile · ${
            p.plugin_connected ? "SmartHome-Plugin" : (p.direct_targets || []).length ? "Direkt-LED" : "Stand-Alone"
          }`,
        ),
      ),
    ),
  );
}

function renderTopbar() {
  const p = currentProj();
  if (!p) return;
  $("#projNameInput").value = p.name;

  setChildren(
    $("#boardSelect"),
    boards.map((b) => h("option", { value: b.id, selected: b.id === p.board_id }, `${b.name} (${b.chip})`)),
  );

  const brd = currentBoard();
  setChildren(
    $("#variantSelect"),
    (brd?.variants || [{ id: "a", name: "Standard" }]).map((v) =>
      h("option", { value: v.id, selected: v.id === p.variant }, v.name || v.id),
    ),
  );

  $("#colsInput").value = String(p.cols);
  $("#rowsInput").value = String(p.rows);
  $("#wiringSelect").value = p.wiring_mode || "direct";
  $("#statusLedModeSelect").value = ensureStatusLeds(p).mode || "triple_ws2812";

  for (const btn of document.querySelectorAll(".mode-tabs button")) {
    btn.setAttribute("aria-selected", String(btn.dataset.tab === activeTab));
  }
}

function renderStatusLedPinsBar(p) {
  const bar = $("#statusLedPinsBar");
  const sled = ensureStatusLeds(p);
  if (sled.mode === "none") {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const outOpts = pinOptions(false, "digital_out");
  const errBehaviorOpts = [
    ["all_red", "Alle 3 LEDs blinken Rot bei Fehler"],
    ["led3_red_blink", "LED 3 blinkt Rot · Profil-LED bleibt sichtbar"],
    ["led3_steady", "LED 3 leuchtet dauerhaft Rot bei Fehler"],
  ];

  const items = [];
  if (sled.mode === "triple_ws2812") {
    items.push(
      h(
        "label",
        {},
        "WS2812 / NeoPixel Daten-GPIO (3 Status-LEDs)",
        selectOpt(outOpts, sled.ws2812_pin ?? 4, (v) => {
          sled.ws2812_pin = Number(v);
          p.status_led_pin = sled.ws2812_pin;
          markDirty();
          renderCanvas();
        }),
      ),
    );
  } else if (sled.mode === "triple_gpio") {
    ["LED 1 GPIO (Profil 1)", "LED 2 GPIO (Profil 2)", "LED 3 GPIO (Fehler Rot / Profil 3)"].forEach((lbl, idx) => {
      items.push(
        h(
          "label",
          {},
          lbl,
          selectOpt(outOpts, sled.pins[idx] ?? [4, 22, 23][idx], (v) => {
            sled.pins[idx] = Number(v);
            if (idx === 0) p.status_led_pin = Number(v);
            markDirty();
            renderCanvas();
          }),
        ),
      );
    });
  } else if (sled.mode === "single") {
    items.push(
      h(
        "label",
        {},
        "Einzel-Status-LED GPIO",
        selectOpt(pinOptions(true, "digital_out"), sled.pins[0] ?? "", (v) => {
          const pin = v === "" ? null : Number(v);
          sled.pins[0] = pin;
          p.status_led_pin = pin;
          markDirty();
          renderCanvas();
        }),
      ),
    );
  }

  items.push(
    h(
      "label",
      {},
      "Fehler-Signalisierung",
      selectOpt(errBehaviorOpts, sled.error_behavior || "all_red", (v) => {
        sled.error_behavior = v;
        markDirty();
        renderStatusLedPreviewBar(p);
      }),
    ),
  );

  setChildren(bar, items);
}

function renderStatusLedPreviewBar(p) {
  const bar = $("#statusLedPreviewBar");
  const profiles = ensureProfiles(p);
  const items = computeClientStatusLedPreview(p, simLedHealth, simLedErrorReason);

  setChildren(
    bar,
    h(
      "div",
      { class: "status-led-strip-head" },
      h(
        "div",
        { class: "row-inline" },
        h("strong", {}, "3 Status-LEDs & Profil-Vorschau"),
        profiles.map((prof, idx) =>
          h(
            "button",
            {
              type: "button",
              class: `sm ${Number(p.active_profile) === idx ? "primary" : ""}`,
              onclick: () => switchProfileLocal(p, idx),
            },
            h("span", { class: "swatch-dot", style: `background:${prof.color || "#0284c7"}` }),
            prof.name,
          ),
        ),
        h(
          "button",
          {
            type: "button",
            id: "nextProfileSimBtn",
            class: "sm",
            onclick: () => switchProfileLocal(p),
          },
          "Nächstes Profil",
        ),
      ),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            id: "simOkBtn",
            class: `sm ${simLedHealth === "ok" ? "primary" : ""}`,
            onclick: () => {
              simLedHealth = "ok";
              renderStatusLedPreviewBar(p);
            },
          },
          "Status OK",
        ),
        h(
          "button",
          {
            type: "button",
            id: "simConnectBtn",
            class: `sm ${simLedHealth === "connecting" ? "primary" : ""}`,
            onclick: () => {
              simLedHealth = "connecting";
              renderStatusLedPreviewBar(p);
            },
          },
          "Verbinden",
        ),
        h(
          "button",
          {
            type: "button",
            id: "simTxBtn",
            class: `sm ${simLedHealth === "tx" ? "primary" : ""}`,
            onclick: () => {
              simLedHealth = "tx";
              renderStatusLedPreviewBar(p);
            },
          },
          "Befehl OK",
        ),
        h(
          "button",
          {
            type: "button",
            id: "simErrBtn",
            class: `sm danger`,
            onclick: () => {
              simLedHealth = "error";
              renderStatusLedPreviewBar(p);
            },
          },
          "Fehler simulieren (Rot)",
        ),
      ),
    ),
    h(
      "div",
      { class: "status-led-slots" },
      items.map((led) =>
        h(
          "div",
          { class: `led-slot ${simLedHealth === "error" && (led.color === "#ef4444" || led.index === 2) ? "is-error" : ""}` },
          h("span", {
            class: `led-bulb ${led.active ? "on" : ""} ${led.blink ? "blink" : ""}`,
            style: `background-color:${led.active ? led.color : "#475569"};color:${led.color}`,
            "aria-hidden": "true",
          }),
          h(
            "div",
            { class: "led-slot-meta" },
            h("span", { class: "led-slot-role" }, led.roleLabel),
            h("span", { class: "led-slot-state" }, led.stateLabel),
          ),
        ),
      ),
    ),
  );
}

function renderMatrixBar() {
  const p = currentProj();
  const bar = $("#matrixPinsBar");
  if (!p || p.wiring_mode !== "matrix") {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const rowIn = h("input", {
    class: "mono",
    value: (p.matrix_row_pins || []).join(", "),
    placeholder: "z. B. 16, 17",
    onchange: (e) => {
      p.matrix_row_pins = e.target.value
        .split(",")
        .map((x) => parseInt(x.trim(), 10))
        .filter(Number.isInteger);
      markDirty();
      renderCanvas();
    },
  });
  const colIn = h("input", {
    class: "mono",
    value: (p.matrix_col_pins || []).join(", "),
    placeholder: "z. B. 18, 19, 21",
    onchange: (e) => {
      p.matrix_col_pins = e.target.value
        .split(",")
        .map((x) => parseInt(x.trim(), 10))
        .filter(Number.isInteger);
      markDirty();
      renderCanvas();
    },
  });
  setChildren(
    bar,
    h("label", {}, "Matrix-Zeilenpins (Outputs, Komma-getrennt)", rowIn),
    h("label", {}, "Matrix-Spaltenpins (Inputs, Komma-getrennt)", colIn),
  );
}

function controlPinSummary(p, ctrl) {
  if (ctrl.kind === "encoder") {
    return `GPIO ${ctrl.pin_a ?? "?"}/${ctrl.pin_b ?? "?"}${ctrl.pin_sw != null ? `/${ctrl.pin_sw}` : ""}`;
  }
  if (p.wiring_mode === "matrix") {
    return `R${ctrl.matrix_row ?? "?"} / C${ctrl.matrix_col ?? "?"}`;
  }
  return `GPIO ${ctrl.pin ?? "?"}`;
}

function activeProfileIdx(p) {
  return Math.max(0, Math.min((p.profiles?.length || 1) - 1, Math.trunc(Number(p.active_profile) || 0)));
}

function formatMacroShort(m) {
  if (!m || m.kind === "none") return "–";
  if (m.kind === "hotkey") return (m.keys || []).join("+") || "Hotkey";
  if (m.kind === "text") return `„${(m.text || "").slice(0, 12)}“`;
  if (m.kind === "media") return m.media;
  if (m.kind === "serial_msg") return m.serial_msg || "Seriell";
  return m.kind;
}

function controlActionSummary(p, ctrl) {
  const profIdx = activeProfileIdx(p);
  const binds = ctrl.bindings || [];

  const profSwitch = binds.find((b) => b.action === "next_profile" || b.action === "set_profile");
  if (profSwitch) {
    if (profSwitch.action === "set_profile" && profSwitch.target_profile_index != null) {
      const targetProf = (p.profiles || [])[profSwitch.target_profile_index];
      return `Profil-Taste → ${targetProf?.name || `Profil ${profSwitch.target_profile_index + 1}`}`;
    }
    return "Profil wechseln (1 ↔ 2)";
  }

  const activeBinds = binds.filter(
    (b) => b.profile_index === null || b.profile_index === undefined || Number(b.profile_index) === profIdx,
  );
  const directBinds = activeBinds.filter((b) => b.target_kind === "direct_led");
  if (directBinds.length > 0) {
    const dt = (p.direct_targets || []).find((t) => t.id === directBinds[0].direct_target_id);
    const label = dt ? dt.name.split(" (")[0] : "Direkt-LED";
    if (ctrl.kind === "encoder") {
      return `Direkt-LED (${label}): ${directBinds.map((b) => `${b.trigger}→${b.action}`).join(", ")}`;
    }
    return `Direkt-LED: ${label} (${directBinds[0].action})`;
  }

  const shBinds = activeBinds.filter((b) => b.target_kind !== "direct_led");
  if (p.plugin_connected && shBinds.length > 0) {
    return `SmartHome: ${shBinds.map((b) => `${b.trigger}→${b.action}`).join(", ")}`;
  }

  const layerKey = String(profIdx);
  const layer = ctrl.layers?.[layerKey] || ctrl.layers?.["0"];
  if (ctrl.kind === "encoder" && layer?.triggers) {
    const parts = Object.entries(layer.triggers)
      .filter(([, tm]) => tm && tm.kind !== "none")
      .map(([tr, tm]) => `${tr}:${formatMacroShort(tm)}`);
    if (parts.length > 0) return parts.join(" · ");
  }
  const m = layer?.macro;
  if (!m || m.kind === "none") return "Unbelegt in diesem Profil";
  if (m.kind === "hotkey") return `Hotkey: ${(m.keys || []).join("+")}`;
  if (m.kind === "text") return `Text: ${m.text || ""}`;
  if (m.kind === "media") return `Media: ${m.media}`;
  if (m.kind === "serial_msg") return `Seriell: ${m.serial_msg || ""}`;
  return "Lokal";
}

function addControlAt(row, col, kind) {
  const p = currentProj();
  if (!p) return;
  const idx = (p.controls?.length || 0) + 1;
  const id = `${kind === "encoder" ? "enc" : "btn"}_${Date.now().toString(36)}_${idx}`;
  let ctrl;
  if (kind === "encoder") {
    const pinA = nextFreeGpio("digital_in");
    p.controls.push({
      id,
      label: `Drehgeber ${idx}`,
      kind: "encoder",
      row,
      col,
      pin_a: pinA,
      pin_b: null,
      pin_sw: null,
      layers: { "0": { macro: { kind: "none" } } },
      bindings: [],
    });
    p.controls[p.controls.length - 1].pin_b = nextFreeGpio("digital_in");
    p.controls[p.controls.length - 1].pin_sw = nextFreeGpio("digital_in");
    ctrl = p.controls[p.controls.length - 1];
  } else {
    ctrl = {
      id,
      label: `Taste ${idx}`,
      kind: "button",
      row,
      col,
      pin: p.wiring_mode === "direct" ? nextFreeGpio("digital_in") : null,
      matrix_row: p.wiring_mode === "matrix" ? Math.min(row, Math.max(0, (p.matrix_row_pins?.length || 1) - 1)) : null,
      matrix_col: p.wiring_mode === "matrix" ? Math.min(col, Math.max(0, (p.matrix_col_pins?.length || 1) - 1)) : null,
      debounce_ms: 25,
      layers: { "0": { macro: { kind: "none" } } },
      bindings: [],
    };
    p.controls.push(ctrl);
  }
  selectedControlId = ctrl.id;
  markDirty();
  renderAll();
}

function renderCanvas() {
  const p = currentProj();
  const grid = $("#padGrid");
  if (!p) return;

  renderStatusLedPinsBar(p);
  renderMatrixBar();
  renderStatusLedPreviewBar(p);
  grid.style.gridTemplateColumns = `repeat(${p.cols}, minmax(112px, 1fr))`;

  const occupied = new Map();
  for (const ctrl of p.controls || []) {
    const w = Math.max(1, ctrl.w || 1);
    const hSpan = Math.max(1, ctrl.h || 1);
    for (let r = ctrl.row; r < ctrl.row + hSpan; r++) {
      for (let c = ctrl.col; c < ctrl.col + w; c++) {
        occupied.set(`${r}:${c}`, { ctrl, anchor: r === ctrl.row && c === ctrl.col });
      }
    }
  }

  const cells = [];
  for (let r = 0; r < p.rows; r++) {
    for (let c = 0; c < p.cols; c++) {
      const hit = occupied.get(`${r}:${c}`);
      if (hit) {
        if (!hit.anchor) continue;
        const ctrl = hit.ctrl;
        const isProfKey = (ctrl.bindings || []).some((b) => b.action === "next_profile" || b.action === "set_profile");
        cells.push(
          h(
            "button",
            {
              type: "button",
              class: `pad-key ${ctrl.kind === "encoder" ? "encoder" : ""}${isProfKey ? " is-profile-key" : ""}${
                ctrl.id === selectedControlId ? " selected" : ""
              }`,
              style: `grid-column: ${ctrl.col + 1} / span ${ctrl.w || 1}; grid-row: ${ctrl.row + 1} / span ${ctrl.h || 1}`,
              onclick: () => {
                selectedControlId = ctrl.id;
                renderCanvas();
                renderInspector();
              },
            },
            h(
              "div",
              { class: "pad-key-top" },
              h("span", { class: "pad-key-label" }, ctrl.label),
              h("span", { class: "pad-key-pin" }, controlPinSummary(p, ctrl)),
            ),
            ctrl.kind === "encoder"
              ? h("div", { class: "pad-key-mid" }, h("div", { class: "encoder-dial", "aria-hidden": "true" }))
              : null,
            h("div", { class: "pad-key-foot" }, controlActionSummary(p, ctrl)),
          ),
        );
      } else {
        cells.push(
          h(
            "div",
            { class: "pad-cell-empty", style: `grid-column: ${c + 1}; grid-row: ${r + 1}` },
            h("span", { class: "mono" }, `Feld ${c + 1}/${r + 1}`),
            h(
              "div",
              { class: "row-inline" },
              h("button", { type: "button", class: "sm", onclick: () => addControlAt(r, c, "button") }, "+ Taster"),
              h("button", { type: "button", class: "sm", onclick: () => addControlAt(r, c, "encoder") }, "+ Drehgeber"),
            ),
          ),
        );
      }
    }
  }

  setChildren(grid, cells);
  void runValidation();
}

function renderInspectorHardware(pane, p, ctrl) {
  if (!ctrl) {
    setChildren(
      pane,
      h("h2", {}, "Hardware & GPIO-Pins"),
      h("p", { class: "meta-line" }, "Wähle ein Feld auf dem Macropad-Raster oder füge über „+ Taster“ bzw. „+ Drehgeber“ ein Steuerelement hinzu."),
    );
    return;
  }

  const labelIn = h("input", {
    value: ctrl.label,
    maxlength: 48,
    oninput: (e) => {
      ctrl.label = e.target.value;
      markDirty();
      renderCanvas();
    },
  });

  const kindSel = selectOpt(
    [
      ["button", "Taster / Switch"],
      ["encoder", "Drehgeber (Rotary Encoder)"],
    ],
    ctrl.kind,
    (v) => {
      ctrl.kind = v;
      if (v === "encoder") {
        if (ctrl.pin_a == null) ctrl.pin_a = ctrl.pin ?? nextFreeGpio("digital_in");
        if (ctrl.pin_b == null) ctrl.pin_b = nextFreeGpio("digital_in");
      } else if (ctrl.pin == null) {
        ctrl.pin = ctrl.pin_a ?? nextFreeGpio("digital_in");
      }
      markDirty();
      renderAll();
    },
  );

  const wIn = h("input", {
    type: "number",
    min: 1,
    max: Math.max(1, p.cols - ctrl.col),
    value: ctrl.w || 1,
    onchange: (e) => {
      ctrl.w = Math.max(1, Math.min(p.cols - ctrl.col, +e.target.value || 1));
      markDirty();
      renderCanvas();
    },
  });

  const hIn = h("input", {
    type: "number",
    min: 1,
    max: Math.max(1, p.rows - ctrl.row),
    value: ctrl.h || 1,
    onchange: (e) => {
      ctrl.h = Math.max(1, Math.min(p.rows - ctrl.row, +e.target.value || 1));
      markDirty();
      renderCanvas();
    },
  });

  let pinSection;
  if (ctrl.kind === "encoder") {
    const opts = pinOptions(false, "digital_in");
    const optSw = pinOptions(true, "digital_in");
    pinSection = h(
      "div",
      { class: "sec" },
      h("h3", {}, "Drehgeber-Anschlüsse (Quadratur)"),
      field(
        "Pin A (CLK)",
        selectOpt(opts, ctrl.pin_a ?? "", (v) => {
          ctrl.pin_a = Number(v);
          markDirty();
          renderCanvas();
        }),
      ),
      field(
        "Pin B (DT)",
        selectOpt(opts, ctrl.pin_b ?? "", (v) => {
          ctrl.pin_b = Number(v);
          markDirty();
          renderCanvas();
        }),
      ),
      field(
        "Drucktaster SW (Optional)",
        selectOpt(optSw, ctrl.pin_sw ?? "", (v) => {
          ctrl.pin_sw = v === "" ? null : Number(v);
          markDirty();
          renderCanvas();
        }),
      ),
    );
  } else if (p.wiring_mode === "matrix") {
    const rOpts = (p.matrix_row_pins || []).map((gpio, i) => [i, `Reihe R${i} (GPIO ${gpio})`]);
    const cOpts = (p.matrix_col_pins || []).map((gpio, i) => [i, `Spalte C${i} (GPIO ${gpio})`]);
    pinSection = h(
      "div",
      { class: "sec" },
      h("h3", {}, "Matrix-Position"),
      h(
        "div",
        { class: "grid-2" },
        field(
          "Matrix-Zeile",
          selectOpt(rOpts, ctrl.matrix_row ?? 0, (v) => {
            ctrl.matrix_row = Number(v);
            markDirty();
            renderCanvas();
          }),
        ),
        field(
          "Matrix-Spalte",
          selectOpt(cOpts, ctrl.matrix_col ?? 0, (v) => {
            ctrl.matrix_col = Number(v);
            markDirty();
            renderCanvas();
          }),
        ),
      ),
    );
  } else {
    pinSection = h(
      "div",
      { class: "sec" },
      h("h3", {}, "Direkte GPIO-Zuweisung"),
      field(
        "Taster-GPIO (INPUT_PULLUP gegen GND)",
        selectOpt(pinOptions(false, "digital_in"), ctrl.pin ?? "", (v) => {
          ctrl.pin = Number(v);
          markDirty();
          renderCanvas();
        }),
      ),
      field(
        "Entprellzeit (ms)",
        h("input", {
          type: "number",
          min: 5,
          max: 200,
          value: ctrl.debounce_ms ?? 25,
          onchange: (e) => {
            ctrl.debounce_ms = Math.max(5, Math.min(200, +e.target.value || 25));
            markDirty();
          },
        }),
      ),
    );
  }

  const isProfSwitch = (ctrl.bindings || []).some((b) => b.action === "next_profile" || b.action === "set_profile");
  const profSwitchChk = h("input", {
    type: "checkbox",
    checked: isProfSwitch,
    onchange: (e) => {
      if (!ctrl.bindings) ctrl.bindings = [];
      if (e.target.checked) {
        ctrl.bindings.push({
          id: `b_prof_${Date.now().toString(36)}`,
          trigger: ctrl.kind === "encoder" ? "enc_press" : "click",
          action: "next_profile",
          target_kind: "profile",
        });
      } else {
        ctrl.bindings = ctrl.bindings.filter((b) => b.action !== "next_profile" && b.action !== "set_profile");
      }
      markDirty();
      renderAll();
    },
  });

  setChildren(
    pane,
    h(
      "div",
      { class: "sec" },
      h("h2", {}, `Ausgewählt: ${ctrl.label}`),
      field("Beschriftung", labelIn),
      field("Komponententyp", kindSel),
      h("div", { class: "grid-2" }, field("Breite (Spalten)", wIn), field("Höhe (Zeilen)", hIn)),
      h(
        "label",
        { class: "check-row" },
        profSwitchChk,
        "Als Profil-Umschalt-Taste verwenden (Profil 1 ↔ 2)",
      ),
    ),
    pinSection,
    h(
      "div",
      { class: "sec" },
      h(
        "button",
        {
          type: "button",
          class: "danger",
          onclick: () => {
            p.controls = p.controls.filter((c) => c.id !== ctrl.id);
            selectedControlId = p.controls[0]?.id || null;
            markDirty();
            renderAll();
          },
        },
        "Steuerelement entfernen",
      ),
    ),
  );
}

function renderInspectorMacros(pane, p, ctrl) {
  const profiles = ensureProfiles(p);
  const curProfIdx = activeProfileIdx(p);
  const layerKey = String(curProfIdx);

  const profilesSection = h(
    "div",
    { class: "sec" },
    h("h2", {}, "Profile verwalten"),
    h("p", { class: "meta-line" }, "Wechsle per Taste zwischen z. B. LED-Steuerung und Makros. Die 3 Status-LEDs zeigen das aktive Profil und leuchten bei Fehlern Rot."),
    profiles.map((prof, idx) =>
      h(
        "div",
        { class: `profile-card ${idx === curProfIdx ? "active" : ""}` },
        h(
          "div",
          { class: "profile-card-head" },
          h(
            "div",
            { class: "row-inline" },
            h("span", { class: "swatch-dot", style: `background:${prof.color || "#0284c7"}` }),
            h("strong", {}, `Profil ${idx + 1}`),
          ),
          h(
            "div",
            { class: "row-inline" },
            h(
              "button",
              {
                type: "button",
                class: `sm ${idx === curProfIdx ? "primary" : ""}`,
                onclick: () => switchProfileLocal(p, idx),
              },
              idx === curProfIdx ? "Aktiv" : "Aktivieren",
            ),
            profiles.length > 1
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger",
                    onclick: () => {
                      profiles.splice(idx, 1);
                      profiles.forEach((pr, k) => (pr.index = k));
                      if (p.active_profile >= profiles.length) p.active_profile = profiles.length - 1;
                      markDirty();
                      renderAll();
                    },
                  },
                  "×",
                )
              : null,
          ),
        ),
        field(
          "Profilname",
          h("input", {
            value: prof.name,
            maxlength: 48,
            oninput: (e) => {
              prof.name = e.target.value;
              markDirty();
              renderStatusLedPreviewBar(p);
            },
          }),
        ),
        h(
          "div",
          { class: "grid-2" },
          field(
            "Profil-Schwerpunkt",
            selectOpt(
              [
                ["led", "LED-Steuerung"],
                ["macro", "Makros & Hotkeys"],
                ["mixed", "Gemischt (LED + Makro)"],
              ],
              prof.mode || "led",
              (v) => {
                prof.mode = v;
                markDirty();
              },
            ),
          ),
          field(
            "Status-LED Zuordnung",
            selectOpt(
              [
                ["0", "LED 1"],
                ["1", "LED 2"],
                ["2", "LED 3"],
              ],
              String(prof.led_slot ?? idx),
              (v) => {
                prof.led_slot = Number(v);
                markDirty();
                renderStatusLedPreviewBar(p);
              },
            ),
          ),
        ),
        h(
          "div",
          { class: "row-inline" },
          h("span", { class: "meta-line" }, "Status-LED Farbe:"),
          h("input", {
            type: "color",
            value: prof.color || "#0284c7",
            onchange: (e) => {
              prof.color = e.target.value;
              markDirty();
              renderStatusLedPreviewBar(p);
            },
          }),
        ),
      ),
    ),
    profiles.length < 4
      ? h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              const idx = profiles.length;
              profiles.push({
                id: `prof_${Date.now().toString(36)}`,
                index: idx,
                name: `Profil ${idx + 1}`,
                mode: idx === 1 ? "macro" : "mixed",
                color: ["#0284c7", "#10b981", "#7c3aed", "#0ea5e9"][idx] || "#0284c7",
                led_slot: Math.min(2, idx),
              });
              markDirty();
              renderAll();
            },
          },
          "+ Profil hinzufügen",
        )
      : null,
  );

  if (!ctrl) {
    setChildren(pane, profilesSection, h("p", { class: "meta-line" }, "Wähle ein Steuerelement im Raster, um Profil-Umschaltung oder lokale Makros zuzuweisen."));
    return;
  }

  if (!ctrl.layers) ctrl.layers = {};
  if (!ctrl.layers[layerKey]) ctrl.layers[layerKey] = { macro: { kind: "none" } };
  const macro = ctrl.layers[layerKey].macro || (ctrl.layers[layerKey].macro = { kind: "none" });
  const profSwitchBind = (ctrl.bindings || []).find((b) => b.action === "next_profile" || b.action === "set_profile");

  function renderMacroFieldsFor(targetMacro, onChanged) {
    return h(
      "div",
      { style: "display:grid;gap:6px" },
      field(
        "Aktionstyp",
        selectOpt(
          [
            ["none", "Keine Aktion"],
            ["hotkey", "Tastenkombination (USB HID)"],
            ["text", "Textbaustein tippen"],
            ["media", "Medien-Steuerung (Vol/Mute/Play)"],
            ["serial_msg", "USB-Seriell-Kommando"],
          ],
          targetMacro.kind || "none",
          (v) => {
            targetMacro.kind = v;
            if (v === "media" && !targetMacro.media) targetMacro.media = "play_pause";
            if (v === "hotkey" && !Array.isArray(targetMacro.keys)) targetMacro.keys = ["Ctrl", "C"];
            onChanged();
          },
        ),
      ),
      targetMacro.kind === "hotkey"
        ? field(
            "Tasten (Komma-getrennt, z. B. Ctrl, Shift, M)",
            h("input", {
              class: "mono",
              value: (targetMacro.keys || []).join(", "),
              oninput: (e) => {
                targetMacro.keys = e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean);
                markDirty();
                renderCanvas();
              },
            }),
          )
        : null,
      targetMacro.kind === "text"
        ? field(
            "Texteingabe",
            h("input", {
              value: targetMacro.text || "",
              oninput: (e) => {
                targetMacro.text = e.target.value;
                markDirty();
                renderCanvas();
              },
            }),
          )
        : null,
      targetMacro.kind === "media"
        ? field(
            "Medienbefehl",
            selectOpt(
              [
                ["play_pause", "Play / Pause"],
                ["next", "Nächster Titel"],
                ["prev", "Vorheriger Titel"],
                ["vol_up", "Lauter (Vol +)"],
                ["vol_down", "Leiser (Vol -)"],
                ["mute", "Stumm (Mute)"],
              ],
              targetMacro.media || "play_pause",
              (v) => {
                targetMacro.media = v;
                markDirty();
                renderCanvas();
              },
            ),
          )
        : null,
      targetMacro.kind === "serial_msg"
        ? field(
            "Serielle Nachricht",
            h("input", {
              class: "mono",
              value: targetMacro.serial_msg || "",
              oninput: (e) => {
                targetMacro.serial_msg = e.target.value;
                markDirty();
                renderCanvas();
              },
            }),
          )
        : null,
    );
  }

  let macroFieldsBlock;
  if (ctrl.kind === "encoder") {
    if (!ctrl.layers[layerKey].triggers || typeof ctrl.layers[layerKey].triggers !== "object") {
      ctrl.layers[layerKey].triggers = {};
    }
    const trigMap = ctrl.layers[layerKey].triggers;
    const encDefs = [
      ["cw", "Rechts drehen (CW)"],
      ["ccw", "Links drehen (CCW)"],
      ["enc_press", "Drehgeber drücken"],
      ["enc_double", "Doppelklick"],
      ["enc_long", "Gedrückt halten"],
    ];
    macroFieldsBlock = h(
      "div",
      { style: "display:grid;gap:8px" },
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              trigMap.cw = { kind: "media", media: "vol_up" };
              trigMap.ccw = { kind: "media", media: "vol_down" };
              trigMap.enc_press = { kind: "media", media: "mute" };
              markDirty();
              renderAll();
            },
          },
          "Vorlage: Lautstärke (Vol +/- / Mute)",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              trigMap.cw = { kind: "media", media: "next" };
              trigMap.ccw = { kind: "media", media: "prev" };
              trigMap.enc_press = { kind: "media", media: "play_pause" };
              markDirty();
              renderAll();
            },
          },
          "Vorlage: Medien (Vor/Zurück/Play)",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              trigMap.cw = { kind: "hotkey", keys: ["Ctrl", "+"] };
              trigMap.ccw = { kind: "hotkey", keys: ["Ctrl", "-"] };
              trigMap.enc_press = { kind: "hotkey", keys: ["Ctrl", "0"] };
              markDirty();
              renderAll();
            },
          },
          "Vorlage: Zoom (Ctrl +/- / Reset)",
        ),
      ),
      encDefs.map(([trigKey, trigLabel]) => {
        if (!trigMap[trigKey]) trigMap[trigKey] = { kind: "none" };
        return h(
          "div",
          { class: "enc-trigger-card" },
          h("strong", { style: "font-size:12.5px" }, trigLabel),
          renderMacroFieldsFor(trigMap[trigKey], () => {
            markDirty();
            renderAll();
          }),
        );
      }),
    );
  } else {
    macroFieldsBlock = renderMacroFieldsFor(macro, () => {
      markDirty();
      renderAll();
    });
  }

  const macroSection = h(
    "div",
    { class: "sec" },
    h("h3", {}, `${ctrl.kind === "encoder" ? "Drehgeber" : "Taste"} „${ctrl.label}“ in ${profiles[curProfIdx]?.name || `Profil ${curProfIdx + 1}`}`),
    h(
      "div",
      { class: "binding-card" },
      h(
        "label",
        { class: "check-row" },
        h("input", {
          type: "checkbox",
          checked: Boolean(profSwitchBind),
          onchange: (e) => {
            if (!ctrl.bindings) ctrl.bindings = [];
            if (e.target.checked) {
              ctrl.bindings.push({
                id: `b_prof_${Date.now().toString(36)}`,
                trigger: ctrl.kind === "encoder" ? "enc_press" : "click",
                action: "next_profile",
                target_kind: "profile",
              });
            } else {
              ctrl.bindings = ctrl.bindings.filter((b) => b.action !== "next_profile" && b.action !== "set_profile");
            }
            markDirty();
            renderAll();
          },
        }),
        "Dieses Element wechselt zwischen den Profilen",
      ),
      profSwitchBind
        ? h(
            "div",
            { class: "grid-2" },
            field(
              "Wechsel-Modus",
              selectOpt(
                [
                  ["next_profile", "Nächstes Profil (Durchschalten)"],
                  ["set_profile", "Festes Profil aktivieren"],
                ],
                profSwitchBind.action,
                (v) => {
                  profSwitchBind.action = v;
                  if (v === "set_profile" && profSwitchBind.target_profile_index == null) {
                    profSwitchBind.target_profile_index = curProfIdx === 0 && profiles.length > 1 ? 1 : 0;
                  }
                  markDirty();
                  renderAll();
                },
              ),
            ),
            profSwitchBind.action === "set_profile"
              ? field(
                  "Ziel-Profil",
                  selectOpt(
                    profiles.map((pr, k) => [String(k), pr.name]),
                    String(profSwitchBind.target_profile_index ?? 0),
                    (v) => {
                      profSwitchBind.target_profile_index = Number(v);
                      markDirty();
                      renderCanvas();
                    },
                  ),
                )
              : null,
          )
        : null,
    ),
    macroFieldsBlock,
  );

  setChildren(pane, profilesSection, macroSection);
}

function renderInspectorDirectLed(pane, p, ctrl) {
  const targets = ensureDirectTargets(p);
  const profiles = ensureProfiles(p);
  const pwmOpts = pinOptions(true, "pwm");
  const outOpts = pinOptions(false, "digital_out");

  const targetsSection = h(
    "div",
    { class: "sec" },
    h("h2", {}, "Direkt-LED Ziele (ohne Server)"),
    h(
      "p",
      { class: "meta-line" },
      "Der ESP32 steuert LEDs direkt per Bluetooth (BLE GATT), WLAN-HTTP (WLED) oder über lokale GPIO-PWM-/NeoPixel-Pins.",
    ),
    targets.length === 0
      ? h("p", { class: "meta-line" }, "Noch kein Direkt-LED-Ziel angelegt.")
      : targets.map((t, idx) =>
          h(
            "div",
            { class: "binding-card" },
            h(
              "div",
              { class: "profile-card-head" },
              h("strong", {}, t.name || `Direkt-LED ${idx + 1}`),
              h(
                "button",
                {
                  type: "button",
                  class: "sm danger",
                  onclick: () => {
                    targets.splice(idx, 1);
                    markDirty();
                    renderAll();
                  },
                },
                "Entfernen",
              ),
            ),
            h(
              "div",
              { class: "grid-2" },
              field(
                "Bezeichnung",
                h("input", {
                  value: t.name || "",
                  maxlength: 48,
                  oninput: (e) => {
                    t.name = e.target.value;
                    markDirty();
                    renderCanvas();
                  },
                }),
              ),
              field(
                "Protokoll / Verbindung",
                selectOpt(
                  [
                    ["ble_gatt", "BLE GATT (Direkt Bluetooth)"],
                    ["http_json", "WLAN HTTP / WLED JSON"],
                    ["gpio_pwm", "ESP32 GPIO PWM (RGB/RGBW)"],
                    ["neopixel", "ESP32 NeoPixel / WS2812"],
                  ],
                  t.transport || "ble_gatt",
                  (v) => {
                    t.transport = v;
                    if (v === "neopixel" && t.neopixel_pin == null) t.neopixel_pin = nextFreeGpio("digital_out");
                    if (v === "gpio_pwm" && t.gpio_r == null) t.gpio_r = nextFreeGpio("pwm");
                    markDirty();
                    renderAll();
                  },
                ),
              ),
            ),
            t.transport === "ble_gatt"
              ? h(
                  "div",
                  { style: "display:grid;gap:8px" },
                  h(
                    "div",
                    { class: "grid-2" },
                    field(
                      "BLE MAC-Adresse",
                      h("input", {
                        class: "mono",
                        value: t.ble_mac || "",
                        placeholder: "A4:C1:38:00:11:22",
                        oninput: (e) => {
                          t.ble_mac = e.target.value.toUpperCase();
                          markDirty();
                        },
                      }),
                    ),
                    field(
                      "LED-Protokoll",
                      selectOpt(
                        [
                          ["govee_h617a", "Govee BLE (H617A / H61xx)"],
                          ["duoco_strip", "ELK-BLEDOM / duoCo Strip"],
                          ["switchbot_relay", "SwitchBot / Relais"],
                          ["generic_gatt", "Generisches GATT Write"],
                        ],
                        t.ble_protocol || "govee_h617a",
                        (v) => {
                          t.ble_protocol = v;
                          markDirty();
                        },
                      ),
                    ),
                  ),
                  h(
                    "div",
                    { class: "grid-2" },
                    field(
                      "Service UUID (Optional)",
                      h("input", {
                        class: "mono",
                        value: t.ble_service_uuid || "",
                        placeholder: "Automatisch nach Protokoll",
                        oninput: (e) => {
                          t.ble_service_uuid = e.target.value.trim();
                          markDirty();
                        },
                      }),
                    ),
                    field(
                      "Characteristic UUID (Optional)",
                      h("input", {
                        class: "mono",
                        value: t.ble_char_uuid || "",
                        placeholder: "Automatisch nach Protokoll",
                        oninput: (e) => {
                          t.ble_char_uuid = e.target.value.trim();
                          markDirty();
                        },
                      }),
                    ),
                  ),
                )
              : null,
            t.transport === "http_json"
              ? field(
                  "WLED / HTTP JSON Endpoint URL",
                  h("input", {
                    class: "mono",
                    value: t.http_url || "",
                    placeholder: "http://192.168.178.45/json/state",
                    oninput: (e) => {
                      t.http_url = e.target.value.trim();
                      markDirty();
                    },
                  }),
                )
              : null,
            t.transport === "gpio_pwm"
              ? h(
                  "div",
                  { class: "grid-2" },
                  field(
                    "Rot PWM GPIO",
                    selectOpt(pwmOpts, t.gpio_r ?? "", (v) => {
                      t.gpio_r = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    }),
                  ),
                  field(
                    "Grün PWM GPIO",
                    selectOpt(pwmOpts, t.gpio_g ?? "", (v) => {
                      t.gpio_g = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    }),
                  ),
                  field(
                    "Blau PWM GPIO",
                    selectOpt(pwmOpts, t.gpio_b ?? "", (v) => {
                      t.gpio_b = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    }),
                  ),
                  field(
                    "Weiß PWM GPIO",
                    selectOpt(pwmOpts, t.gpio_w ?? "", (v) => {
                      t.gpio_w = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    }),
                  ),
                )
              : null,
            t.transport === "neopixel"
              ? h(
                  "div",
                  { class: "grid-2" },
                  field(
                    "NeoPixel Daten-GPIO",
                    selectOpt(outOpts, t.neopixel_pin ?? "", (v) => {
                      t.neopixel_pin = Number(v);
                      markDirty();
                      renderCanvas();
                    }),
                  ),
                  field(
                    "Anzahl LEDs",
                    h("input", {
                      type: "number",
                      min: 1,
                      max: 300,
                      value: t.neopixel_count ?? 12,
                      onchange: (e) => {
                        t.neopixel_count = Math.max(1, Math.min(300, +e.target.value || 12));
                        markDirty();
                      },
                    }),
                  ),
                )
              : null,
          ),
        ),
    h(
      "div",
      { class: "row-inline" },
      h(
        "button",
        {
          type: "button",
          id: "bleScanBtn",
          class: "sm primary",
          disabled: bleScanState.scanning,
          onclick: runBleScan,
        },
        bleScanState.scanning ? "BLE-Scan läuft…" : "Nach BLE-LEDs scannen",
      ),
      navigator.bluetooth?.requestDevice
        ? h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () =>
                scanWebBluetoothDevice((item) => {
                  addBleItemToController(p, item);
                  markDirty();
                  renderAll();
                }),
            },
            "Browser-Bluetooth",
          )
        : null,
      h(
        "button",
        {
          type: "button",
          id: "addDirectTargetBtn",
          class: "sm",
          onclick: () => {
            targets.push({
              id: `d_led_${Date.now().toString(36)}`,
              name: `Direkt-LED ${targets.length + 1}`,
              transport: "ble_gatt",
              ble_mac: "A4:C1:38:11:22:33",
              ble_protocol: "govee_h617a",
            });
            markDirty();
            renderAll();
          },
        },
        "+ Manuelles LED-Ziel",
      ),
      shConn.connected && (shConn.targets.bundles || []).some((b) => b.address)
        ? h(
            "button",
            {
              type: "button",
              id: "importBleFromShBtn",
              class: "sm",
              onclick: () => {
                const bleBundle = (shConn.targets.bundles || []).find(
                  (b) =>
                    (b.device_kind === "ble" || String(b.address || "").includes(":")) &&
                    !targets.some((t) => t.source_bundle_id === b.id),
                );
                if (!bleBundle) {
                  toast("Alle SmartHome-BLE-LEDs wurden bereits übernommen.");
                  return;
                }
                const proto =
                  bleBundle.ble_plugin === "duoco_strip" ||
                  bleBundle.ble_plugin === "switchbot_relay" ||
                  bleBundle.ble_plugin === "govee_h617a"
                    ? bleBundle.ble_plugin
                    : "generic_gatt";
                targets.push({
                  id: `d_sh_${bleBundle.id}`,
                  name: `${bleBundle.name} (Direkt)`,
                  transport: "ble_gatt",
                  ble_mac: String(bleBundle.address || "").toUpperCase(),
                  ble_protocol: proto,
                  ble_service_uuid: bleBundle.ble_service_uuid || undefined,
                  ble_char_uuid: bleBundle.ble_char_uuid || undefined,
                  source_bundle_id: bleBundle.id,
                });
                markDirty();
                toast(`„${bleBundle.name}“ als ESP32-Direktziel übernommen.`);
                renderAll();
              },
            },
            "BLE-LED aus SmartHome übernehmen",
          )
        : null,
    ),
    !bleScanState.available && bleScanState.reason
      ? h("div", { class: "status-banner err" }, bleScanState.reason)
      : null,
    bleScanState.items.length > 0
      ? h(
          "div",
          { class: "ble-scan-list" },
          bleScanState.items.map((item) => {
            const added = targets.some((t) => String(t.ble_mac || "").toUpperCase() === String(item.address || "").toUpperCase());
            return h(
              "div",
              { class: `ble-scan-item ${added ? "selected" : ""}` },
              h(
                "div",
                { style: "min-width:0" },
                h("div", { style: "font-weight:600;font-size:13px" }, item.name || item.address),
                h(
                  "div",
                  { class: "meta-line mono" },
                  `${item.address} · ${bleProtoLabel(item.ble_protocol)} · ${item.rssi ?? "?"} dBm`,
                ),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: `sm ${added ? "" : "primary"}`,
                  disabled: added,
                  onclick: () => {
                    if (addBleItemToController(p, item)) {
                      markDirty();
                      toast(`„${item.name}“ übernommen.`);
                      renderAll();
                    }
                  },
                },
                added ? "Übernommen" : "Auswählen",
              ),
            );
          }),
        )
      : null,
  );

  if (!ctrl) {
    setChildren(pane, targetsSection);
    return;
  }

  const triggerOpts =
    ctrl.kind === "encoder"
      ? [
          ["cw", "Rechts drehen (CW)"],
          ["ccw", "Links drehen (CCW)"],
          ["enc_press", "Drehgeber drücken"],
          ["enc_double", "Drehgeber Doppelklick"],
          ["enc_long", "Drehgeber gedrückt halten"],
        ]
      : [
          ["click", "Einfachklick"],
          ["double_click", "Doppelklick"],
          ["long_press", "Gedrückt halten"],
          ["release", "Loslassen"],
        ];

  const directActionOpts = [
    ["toggle", "Ein/Aus umschalten"],
    ["turn_on", "Einschalten"],
    ["turn_off", "Ausschalten"],
    ["step_brightness", "Helligkeit anpassen (+/- %)"],
    ["step_hue", "Farbton drehen (+/- Grad)"],
    ["set_color", "Feste Farbe setzen"],
    ["step_white", "Weißanteil anpassen (+/- %)"],
  ];

  const targetOpts = targets.map((t) => [t.id, `${t.name} (${t.transport})`]);
  const profScopeOpts = [["", "In jedem Profil aktiv"], ...profiles.map((pr, k) => [String(k), `Nur in: ${pr.name}`])];

  const directBindings = (ctrl.bindings || []).filter((b) => b.target_kind === "direct_led");

  const bindSection = h(
    "div",
    { class: "sec" },
    h("h3", {}, `Direkt-LED Aktionen · ${ctrl.label}`),
    directBindings.map((bind) =>
      h(
        "div",
        { class: "binding-card" },
        h(
          "div",
          { class: "grid-2" },
          field(
            "Auslöser",
            selectOpt(triggerOpts, bind.trigger, (v) => {
              bind.trigger = v;
              markDirty();
              renderCanvas();
            }),
          ),
          field(
            "Direkt-Aktion",
            selectOpt(directActionOpts, bind.action, (v) => {
              bind.action = v;
              markDirty();
              renderAll();
            }),
          ),
        ),
        field(
          "Ziel-LED (Direkt am ESP32)",
          targetOpts.length
            ? selectOpt([["", "Bitte wählen…"], ...targetOpts], bind.direct_target_id || "", (v) => {
                bind.direct_target_id = v || null;
                markDirty();
                renderCanvas();
              })
            : h("span", { class: "meta-line" }, "Zuerst oben ein Direkt-LED-Ziel anlegen."),
        ),
        field(
          "Profil-Filter",
          selectOpt(profScopeOpts, bind.profile_index ?? "", (v) => {
            bind.profile_index = v === "" ? null : Number(v);
            markDirty();
            renderCanvas();
          }),
        ),
        bind.action === "step_brightness" || bind.action === "step_hue" || bind.action === "step_white"
          ? field(
              "Schrittweite (+ / -)",
              h("input", {
                type: "number",
                value: bind.step ?? (bind.trigger === "ccw" ? -15 : 15),
                onchange: (e) => {
                  bind.step = Number(e.target.value);
                  markDirty();
                },
              }),
            )
          : null,
        bind.action === "set_color"
          ? field(
              "Farbe",
              h("input", {
                type: "color",
                value: bind.color || "#3b82f6",
                onchange: (e) => {
                  bind.color = e.target.value;
                  markDirty();
                },
              }),
            )
          : null,
        h(
          "button",
          {
            type: "button",
            class: "sm danger",
            onclick: () => {
              ctrl.bindings = (ctrl.bindings || []).filter((x) => x !== bind);
              markDirty();
              renderAll();
            },
          },
          "Direkt-Aktion entfernen",
        ),
      ),
    ),
    h(
      "button",
      {
        type: "button",
        class: "sm",
        disabled: targets.length === 0,
        onclick: () => {
          if (!ctrl.bindings) ctrl.bindings = [];
          ctrl.bindings.push({
            id: `b_dir_${Date.now().toString(36)}`,
            trigger: ctrl.kind === "encoder" ? "cw" : "click",
            action: ctrl.kind === "encoder" ? "step_brightness" : "toggle",
            target_kind: "direct_led",
            direct_target_id: targets[0]?.id || null,
            profile_index: activeProfileIdx(p),
            step: ctrl.kind === "encoder" ? 15 : undefined,
          });
          markDirty();
          renderAll();
        },
      },
      "+ Direkt-LED-Aktion hinzufügen",
    ),
  );

  setChildren(pane, targetsSection, bindSection);
}

async function connectSmartHome() {
  try {
    localStorage.setItem("mp_sh_url", shConn.url);
    localStorage.setItem("mp_sh_key", shConn.pluginKey);
  } catch {
    // ignore
  }
  try {
    const res = await api("/api/smarthome/connect", "POST", {
      url: shConn.url,
      pluginKey: shConn.pluginKey,
    });
    shConn.connected = true;
    shConn.targets = res.targets || { groups: [], bundles: [] };
    shConn.statusKind = "ok";
    shConn.statusMsg = `Verbunden mit SmartHome · ${(shConn.targets.bundles || []).length} steuerbare LEDs/Geräte verfügbar.`;
    toast("Mit SmartHome-Plugin verbunden.");
  } catch (err) {
    shConn.connected = false;
    shConn.statusKind = "err";
    shConn.statusMsg = err.message;
    toast(err.message);
  }
  renderInspector();
}

function renderInspectorPlugin(pane, p, ctrl) {
  const profiles = ensureProfiles(p);
  const enableChk = h("input", {
    type: "checkbox",
    id: "pluginModeToggle",
    checked: Boolean(p.plugin_connected),
    onchange: (e) => {
      p.plugin_connected = Boolean(e.target.checked);
      markDirty();
      renderAll();
    },
  });

  const urlIn = h("input", {
    id: "shUrlInput",
    value: p.smarthome_url || shConn.url,
    placeholder: "http://127.0.0.1:3000",
    oninput: (e) => {
      shConn.url = e.target.value.trim();
      p.smarthome_url = shConn.url;
      markDirty();
    },
  });

  const keyIn = h("input", {
    id: "shKeyInput",
    type: "password",
    value: shConn.pluginKey,
    placeholder: "Aus SmartHome → Verwaltung → Einstellungen",
    oninput: (e) => {
      shConn.pluginKey = e.target.value.trim();
    },
  });

  const statusBox = shConn.statusMsg
    ? h("div", { class: `status-banner ${shConn.statusKind}` }, shConn.statusMsg)
    : null;

  let bindingSection = null;
  if (p.plugin_connected && ctrl) {
    const bundleOpts = (shConn.targets.bundles || []).map((b) => [
      b.id,
      `${b.name} (${b.type} · ${b.group_name})`,
    ]);
    const groupOpts = (shConn.targets.groups || []).map((g) => [g.id, g.name]);
    const profScopeOpts = [["", "In jedem Profil aktiv"], ...profiles.map((pr, k) => [String(k), `Nur in: ${pr.name}`])];

    const triggerOpts =
      ctrl.kind === "encoder"
        ? [
            ["cw", "Rechts drehen (CW)"],
            ["ccw", "Links drehen (CCW)"],
            ["enc_press", "Drehgeber drücken"],
            ["enc_double", "Drehgeber Doppelklick"],
            ["enc_long", "Drehgeber gedrückt halten"],
          ]
        : [
            ["click", "Einfachklick"],
            ["double_click", "Doppelklick"],
            ["long_press", "Gedrückt halten (Long-Press)"],
            ["release", "Loslassen"],
          ];

    const actionOpts = [
      ["toggle", "Ein/Aus umschalten"],
      ["turn_on", "Einschalten"],
      ["turn_off", "Ausschalten"],
      ["step_brightness", "Helligkeit anpassen (+/- %)"],
      ["step_hue", "LED-Farbton drehen (+/- Grad)"],
      ["set_color", "Feste LED-Farbe setzen"],
      ["step_white", "Weißanteil anpassen (+/- %)"],
      ["cycle_mode", "Drehgeber-Modus umschalten (Helligkeit/Farbe/Weiß)"],
      ["mode_step", "Nach aktuellem Drehgeber-Modus steuern"],
      ["group_toggle", "Ganze Gruppe Ein/Aus"],
      ["group_brightness", "Ganze Gruppe Helligkeit (+/- %)"],
      ["next_profile", "Profil wechseln (Nächstes Profil)"],
    ];

    const shBindings = (ctrl.bindings || []).filter((b) => b.target_kind !== "direct_led");

    bindingSection = h(
      "div",
      { class: "sec" },
      h("h3", {}, `SmartHome-Zuweisung · ${ctrl.label}`),
      shBindings.map((bind) => {
        const needsGroup = bind.action === "group_toggle" || bind.action === "group_brightness";
        const needsBundle =
          !needsGroup &&
          bind.action !== "cycle_mode" &&
          bind.action !== "next_profile" &&
          bind.action !== "set_profile" &&
          bind.action !== "none";
        const needsStep =
          bind.action === "step_brightness" ||
          bind.action === "step_hue" ||
          bind.action === "step_white" ||
          bind.action === "group_brightness" ||
          bind.action === "mode_step";

        return h(
          "div",
          { class: "binding-card" },
          h(
            "div",
            { class: "grid-2" },
            field(
              "Auslöser",
              selectOpt(triggerOpts, bind.trigger, (v) => {
                bind.trigger = v;
                markDirty();
                renderCanvas();
              }),
            ),
            field(
              "Aktion",
              selectOpt(actionOpts, bind.action, (v) => {
                bind.action = v;
                if (v === "next_profile") bind.target_kind = "profile";
                if (v === "step_hue" && bind.step == null) bind.step = bind.trigger === "ccw" ? -24 : 24;
                if ((v === "step_brightness" || v === "step_white" || v === "group_brightness") && bind.step == null) {
                  bind.step = bind.trigger === "ccw" ? -10 : 10;
                }
                markDirty();
                renderAll();
              }),
            ),
          ),
          field(
            "Profil-Filter",
            selectOpt(profScopeOpts, bind.profile_index ?? "", (v) => {
              bind.profile_index = v === "" ? null : Number(v);
              markDirty();
              renderCanvas();
            }),
          ),
          needsBundle
            ? field(
                "Ziel-Gerät / LED-Bündel",
                bundleOpts.length
                  ? selectOpt([["", "Bitte wählen…"], ...bundleOpts], bind.bundle_id ?? "", (v) => {
                      bind.bundle_id = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    })
                  : h("input", {
                      type: "number",
                      placeholder: "Bündel-ID",
                      value: bind.bundle_id ?? "",
                      oninput: (e) => {
                        bind.bundle_id = e.target.value ? Number(e.target.value) : null;
                        markDirty();
                      },
                    }),
              )
            : null,
          needsGroup
            ? field(
                "Ziel-Gruppe",
                groupOpts.length
                  ? selectOpt([["", "Bitte wählen…"], ...groupOpts], bind.group_id ?? "", (v) => {
                      bind.group_id = v === "" ? null : Number(v);
                      markDirty();
                      renderCanvas();
                    })
                  : h("input", {
                      type: "number",
                      placeholder: "Gruppen-ID",
                      value: bind.group_id ?? "",
                      oninput: (e) => {
                        bind.group_id = e.target.value ? Number(e.target.value) : null;
                        markDirty();
                      },
                    }),
              )
            : null,
          needsStep
            ? field(
                "Schrittweite (+ / -)",
                h("input", {
                  type: "number",
                  value: bind.step ?? (bind.trigger === "ccw" ? -10 : 10),
                  onchange: (e) => {
                    bind.step = Number(e.target.value);
                    markDirty();
                  },
                }),
              )
            : null,
          bind.action === "set_color"
            ? field(
                "LED-Farbe",
                h("input", {
                  type: "color",
                  value: bind.color || "#3b82f6",
                  onchange: (e) => {
                    bind.color = e.target.value;
                    markDirty();
                  },
                }),
              )
            : null,
          h(
            "div",
            { class: "row-inline" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                disabled: !shConn.connected,
                onclick: async () => {
                  try {
                    const r = await api("/api/smarthome/trigger", "POST", {
                      url: shConn.url,
                      pluginKey: shConn.pluginKey,
                      controller_id: p.id,
                      control_id: ctrl.id,
                      trigger: bind.trigger,
                      steps: 1,
                    });
                    if (r.active_profile != null) p.active_profile = Number(r.active_profile);
                    simLedHealth = r.ok ? "tx" : "error";
                    renderCanvas();
                    toast(r.message || "SmartHome-Befehl ausgelöst.");
                  } catch (err) {
                    simLedHealth = "error";
                    simLedErrorReason = err.message;
                    renderCanvas();
                    toast(err.message);
                  }
                },
              },
              "Live testen",
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm danger",
                onclick: () => {
                  ctrl.bindings = (ctrl.bindings || []).filter((x) => x !== bind);
                  markDirty();
                  renderAll();
                },
              },
              "Entfernen",
            ),
          ),
        );
      }),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => {
            if (!ctrl.bindings) ctrl.bindings = [];
            ctrl.bindings.push({
              id: `b_${Date.now().toString(36)}`,
              trigger: ctrl.kind === "encoder" ? "cw" : "click",
              action: ctrl.kind === "encoder" ? "step_brightness" : "toggle",
              target_kind: "smarthome",
              bundle_id: shConn.targets.bundles[0]?.id ?? null,
              profile_index: null,
              step: ctrl.kind === "encoder" ? 10 : undefined,
            });
            markDirty();
            renderAll();
          },
        },
        "+ SmartHome-Aktion hinzufügen",
      ),
    );
  }

  setChildren(
    pane,
    h(
      "div",
      { class: "sec" },
      h("h2", {}, "SmartHome-Plugin (Optional)"),
      h(
        "label",
        { class: "check-row" },
        enableChk,
        "Als SmartHome-Plugin verbinden (ESP32 spricht mit Server & steuert LEDs)",
      ),
      field("SmartHome Server-URL", urlIn),
      field("Plugin-Verbindungsschlüssel", keyIn),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            id: "connectShBtn",
            class: "primary",
            onclick: connectSmartHome,
          },
          "Mit SmartHome verbinden",
        ),
        p.plugin_connected
          ? h(
              "button",
              {
                type: "button",
                id: "syncShBtn",
                onclick: async () => {
                  try {
                    const synced = await api("/api/smarthome/sync", "POST", {
                      url: shConn.url,
                      pluginKey: shConn.pluginKey,
                      controller: p,
                    });
                    if (synced.local_controller) {
                      const idx = projects.findIndex((x) => x.id === p.id);
                      if (idx >= 0) projects[idx] = synced.local_controller;
                    }
                    shConn.lastSyncResult = synced;
                    markDirty(false);
                    toast("Macropad erfolgreich auf SmartHome synchronisiert.");
                    renderAll();
                  } catch (err) {
                    toast(err.message);
                  }
                },
              },
              "Auf SmartHome synchronisieren",
            )
          : null,
      ),
      statusBox,
      p.device_token
        ? h(
            "div",
            { class: "status-banner ok mono" },
            `ESP32 /ws/device Token erhalten (Geräte-ID #${p.smarthome_device_id})`,
          )
        : null,
    ),
    bindingSection,
  );
}

function downloadText(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function renderInspectorFirmware(pane, p) {
  const ssidIn = h("input", { id: "fwWifiSsid", placeholder: "MeinWLAN", value: firmwareOut?._ssid || "" });
  const passIn = h("input", { id: "fwWifiPass", type: "password", placeholder: "WLAN-Passwort", value: firmwareOut?._pass || "" });

  let parsedHost = "192.168.178.10";
  let parsedPort = 3000;
  try {
    const u = new URL(p.smarthome_url || shConn.url);
    parsedHost = u.hostname;
    parsedPort = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    // fallback
  }

  const hostIn = h("input", { id: "fwHost", value: parsedHost });
  const portIn = h("input", { id: "fwPort", type: "number", value: parsedPort });
  const needsWifi = p.plugin_connected || (p.direct_targets || []).some((t) => t.transport === "http_json");
  const hasBleDirect = (p.direct_targets || []).some((t) => t.transport === "ble_gatt");
  const sled = ensureStatusLeds(p);

  const buildUploadSection = () => {
    const portOpts = serialState.ports.length
      ? serialState.ports.map((pt) => [pt.path, `${pt.path}${pt.label ? ` (${pt.label})` : ""}`])
      : [["", "Kein USB-ESP32 erkannt"]];
    return h(
      "div",
      { class: "sec" },
      h("h3", {}, "Direkt auf ESP32 laden"),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            disabled: serialState.scanning,
            onclick: refreshSerialPorts,
          },
          serialState.scanning ? "Suche USB-Ports…" : "USB-Ports scannen",
        ),
        serialState.toolchain.platformio || serialState.toolchain.arduino_cli
          ? h(
              "span",
              { class: "meta-line" },
              `Toolchain bereit (${serialState.toolchain.platformio ? "PlatformIO" : "arduino-cli"})`,
            )
          : h("span", { class: "meta-line" }, "Kein lokales PlatformIO/arduino-cli – Sketch-Download oder WebSerial nutzen"),
      ),
      serialState.ports.length > 0
        ? field(
            "USB-Port (ESP32)",
            selectOpt(portOpts, serialState.selectedPort || serialState.ports[0]?.path || "", (v) => {
              serialState.selectedPort = v;
            }),
          )
        : null,
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            disabled: serialState.uploading || !serialState.ports.length,
            onclick: async () => {
              serialState.uploading = true;
              serialState.uploadLog = "";
              serialState.uploadError = "";
              renderInspector();
              try {
                const res = await api(`/api/macropads/${encodeURIComponent(p.id)}/upload`, "POST", {
                  controller: p,
                  port: serialState.selectedPort || serialState.ports[0]?.path || "",
                  wifi_ssid: ssidIn.value,
                  wifi_pass: passIn.value,
                  server_host: hostIn.value,
                  server_port: Number(portIn.value) || 3000,
                });
                serialState.uploadLog = res.log || `Upload über ${res.tool} an ${res.port} abgeschlossen.`;
                toast("Firmware erfolgreich auf ESP32 geladen!");
              } catch (err) {
                serialState.uploadError = err.message;
                toast(err.message);
              } finally {
                serialState.uploading = false;
                renderInspector();
              }
            },
          },
          serialState.uploading ? "Kompiliere & Flashe ESP32…" : "Auf ESP32 flashen",
        ),
        firmwareOut?.configLine && navigator.serial?.requestPort
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () => sendConfigViaWebSerial(firmwareOut.configLine),
              },
              "WLAN/Profil per WebSerial senden",
            )
          : null,
      ),
      serialState.uploadError ? h("div", { class: "status-banner err" }, serialState.uploadError) : null,
      serialState.uploadLog ? h("pre", { class: "flash-log" }, serialState.uploadLog) : null,
    );
  };

  setChildren(
    pane,
    h(
      "div",
      { class: "sec" },
      h("h2", {}, "ESP32-Firmware & Export"),
      h(
        "p",
        { class: "meta-line" },
        [
          `${(p.profiles || []).length} Profil(e)`,
          sled.mode === "triple_ws2812"
            ? `3× WS2812 Status-LEDs (GPIO ${sled.ws2812_pin ?? 4})`
            : sled.mode === "triple_gpio"
              ? `3× Einzel-Status-LEDs (GPIO ${sled.pins.join("/")})`
              : "Status-LED",
          hasBleDirect ? "Direkt-BLE-GATT" : null,
          p.plugin_connected ? "SmartHome-/ws/device Plugin" : "Eigenständig ohne Server",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
      needsWifi
        ? h(
            "div",
            { style: "display:grid;gap:8px" },
            h("div", { class: "grid-2" }, field("WLAN SSID", ssidIn), field("WLAN Passwort", passIn)),
            p.plugin_connected
              ? h("div", { class: "grid-2" }, field("SmartHome Host / IP", hostIn), field("Port", portIn))
              : null,
          )
        : null,
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            id: "genFirmwareBtn",
            class: "primary",
            onclick: async () => {
              try {
                const res = await api(`/api/macropads/${encodeURIComponent(p.id)}/firmware`, "POST", {
                  controller: p,
                  wifi_ssid: ssidIn.value,
                  wifi_pass: passIn.value,
                  server_host: hostIn.value,
                  server_port: Number(portIn.value) || 3000,
                });
                res._ssid = ssidIn.value;
                res._pass = passIn.value;
                firmwareOut = res;
                toast("Firmware passend zu gewählten LEDs & Profilen generiert.");
                renderInspector();
              } catch (err) {
                toast(err.message);
              }
            },
          },
          "Firmware generieren",
        ),
        firmwareOut
          ? h(
              "button",
              {
                type: "button",
                onclick: () => downloadText(`${p.id}.ino`, firmwareOut.sketchIno),
              },
              "Sketch (.ino) laden",
            )
          : null,
        firmwareOut
          ? h(
              "button",
              {
                type: "button",
                onclick: () => downloadText("platformio.ini", firmwareOut.platformioIni),
              },
              "platformio.ini laden",
            )
          : null,
      ),
    ),
    firmwareOut?.includedModules?.length
      ? h(
          "div",
          { class: "sec" },
          h("h3", {}, "Gebündelte ESP32-Treiber & Module"),
          h(
            "div",
            { class: "module-badges" },
            firmwareOut.includedModules.map((m) => h("span", { class: "module-badge" }, m)),
          ),
        )
      : null,
    buildUploadSection(),
    firmwareOut
      ? h(
          "div",
          { class: "sec" },
          h("h3", {}, "Generierter Arduino / ESP32 Sketch"),
          h("textarea", { class: "code-box", readonly: true }, firmwareOut.sketchIno),
          h("h3", {}, "Serielle Provisionierungszeile (SMARTHOME_CFG)"),
          h("input", { class: "mono", readonly: true, value: firmwareOut.configLine }),
        )
      : null,
  );
}

// --- Geführter 5-Schritte Setup-Assistent ---
const wizardState = {
  open: false,
  isNew: true,
  step: 1, // 1..5
  encoderCount: 1,
  ctrl: null,
  validation: null,
  firmware: null,
  wifiSsid: "",
  wifiPass: "",
};

function wizardBuildInitialGrid(ctrl, encoderCount) {
  const cols = Math.max(1, Math.min(8, Math.round(ctrl.cols || 3)));
  const rows = Math.max(1, Math.min(6, Math.round(ctrl.rows || 2)));
  const total = cols * rows;
  const encCount = Math.max(0, Math.min(Math.min(2, total), Math.round(encoderCount || 0)));
  const controls = [];

  for (let i = 0; i < total; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const isEncoder = encCount > 0 && ((c === cols - 1 && r < encCount) || (cols === 1 && r < encCount));
    const isLastBtn = i === total - 1 && !isEncoder;
    if (isEncoder) {
      const eNum = controls.filter((x) => x.kind === "encoder").length + 1;
      controls.push({
        id: `enc_${eNum}`,
        label: eNum === 1 ? "Drehgeber 1" : `Drehgeber ${eNum}`,
        kind: "encoder",
        row: r,
        col: c,
        pin_a: null,
        pin_b: null,
        pin_sw: null,
        layers: {
          "0": { macro: { kind: "none" } },
          "1": {
            macro: { kind: "media", media: "mute" },
            triggers: {
              cw: { kind: "media", media: "vol_up" },
              ccw: { kind: "media", media: "vol_down" },
              enc_press: { kind: "media", media: "mute" },
            },
          },
        },
        bindings: [],
      });
    } else if (isLastBtn || (encCount >= total && i === total - 1)) {
      controls.push({
        id: "btn_profile",
        label: "Profil 1 / 2",
        kind: "button",
        row: r,
        col: c,
        pin: null,
        debounce_ms: 25,
        layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "none" } } },
        bindings: [{ id: `b_prof_${i}`, trigger: "click", action: "next_profile", target_kind: "profile" }],
      });
    } else {
      const bNum = controls.filter((x) => x.kind === "button").length + 1;
      controls.push({
        id: `btn_${bNum}`,
        label: `Taste ${bNum}`,
        kind: "button",
        row: r,
        col: c,
        pin: null,
        debounce_ms: 25,
        layers: {
          "0": { macro: { kind: "none" } },
          "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", String(bNum)] } },
        },
        bindings: [],
      });
    }
  }
  ctrl.controls = controls;
}

function applyEncoderPreset(ctrl, enc, profileIdx, preset) {
  const targets = ctrl.direct_targets || [];
  const mainTargetId = targets[0]?.id || null;
  if (profileIdx === 0) {
    enc.bindings = (enc.bindings || []).filter((b) => Number(b.profile_index ?? 0) !== 0 || b.action === "next_profile");
    if (!mainTargetId || preset === "none") return;
    if (preset === "brightness") {
      enc.bindings.push(
        { id: `b_${enc.id}_cw`, trigger: "cw", action: "step_brightness", step: 15, target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
        { id: `b_${enc.id}_ccw`, trigger: "ccw", action: "step_brightness", step: -15, target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
        { id: `b_${enc.id}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
      );
    } else if (preset === "hue") {
      enc.bindings.push(
        { id: `b_${enc.id}_cw`, trigger: "cw", action: "step_hue", step: 25, target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
        { id: `b_${enc.id}_ccw`, trigger: "ccw", action: "step_hue", step: -25, target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
        { id: `b_${enc.id}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: mainTargetId, profile_index: 0 },
      );
    } else if (preset === "profile_switch") {
      enc.bindings.push({ id: `b_${enc.id}_prof`, trigger: "enc_press", action: "next_profile", target_kind: "profile" });
    }
  } else {
    if (!enc.layers) enc.layers = {};
    if (!enc.layers["1"]) enc.layers["1"] = { macro: { kind: "none" }, triggers: {} };
    if (preset === "volume") {
      enc.layers["1"].triggers = {
        cw: { kind: "media", media: "vol_up" },
        ccw: { kind: "media", media: "vol_down" },
        enc_press: { kind: "media", media: "mute" },
      };
    } else if (preset === "media") {
      enc.layers["1"].triggers = {
        cw: { kind: "media", media: "next" },
        ccw: { kind: "media", media: "prev" },
        enc_press: { kind: "media", media: "play_pause" },
      };
    } else if (preset === "zoom") {
      enc.layers["1"].triggers = {
        cw: { kind: "hotkey", keys: ["Ctrl", "+"] },
        ccw: { kind: "hotkey", keys: ["Ctrl", "-"] },
        enc_press: { kind: "hotkey", keys: ["Ctrl", "0"] },
      };
    }
  }
}

function applyDefaultButtonLedBindings(ctrl) {
  const targets = ctrl.direct_targets || [];
  const mainTargetId = targets[0]?.id || null;
  if (!mainTargetId) return;
  const actions = [
    { action: "toggle", label: "LED Ein/Aus" },
    { action: "set_color", color: "#ff9b3d", label: "Warmweiß" },
    { action: "set_color", color: "#3b82f6", label: "Blau" },
    { action: "turn_off", label: "LED Aus" },
  ];
  let idx = 0;
  for (const c of ctrl.controls || []) {
    if (c.kind !== "button") continue;
    const isProf = (c.bindings || []).some((b) => b.action === "next_profile" || b.action === "set_profile");
    if (isProf) continue;
    const hasLed = (c.bindings || []).some((b) => b.target_kind === "direct_led" && Number(b.profile_index ?? 0) === 0);
    if (!hasLed) {
      const preset = actions[idx % actions.length];
      if (!c.bindings) c.bindings = [];
      c.bindings.push({
        id: `b_wiz_${c.id}`,
        trigger: "click",
        action: preset.action,
        color: preset.color,
        target_kind: "direct_led",
        direct_target_id: mainTargetId,
        profile_index: 0,
      });
      if (c.label.startsWith("Taste ")) c.label = preset.label;
    }
    idx++;
  }
}

async function openSetupWizard(existing = null) {
  wizardState.open = true;
  wizardState.step = 1;
  wizardState.validation = null;
  wizardState.firmware = null;
  if (existing) {
    wizardState.isNew = false;
    wizardState.ctrl = JSON.parse(JSON.stringify(existing));
    wizardState.encoderCount = (wizardState.ctrl.controls || []).filter((c) => c.kind === "encoder").length;
  } else {
    wizardState.isNew = true;
    const defBoard = boards.find((b) => b.id === "esp32-devkit-30") || boards[0];
    wizardState.encoderCount = 1;
    wizardState.ctrl = {
      id: `mp_${Date.now().toString(36)}`,
      name: `Macropad ${projects.length + 1}`,
      board_id: defBoard?.id || "esp32-devkit-30",
      variant: defBoard?.variants?.[0]?.id || "a",
      cols: 3,
      rows: 2,
      wiring_mode: "direct",
      matrix_row_pins: [],
      matrix_col_pins: [],
      status_leds: {
        mode: "triple_ws2812",
        ws2812_pin: 4,
        pins: [4, 22, 23],
        error_behavior: "all_red",
        error_color: "#ef4444",
        connecting_color: "#f59e0b",
        ok_flash_color: "#22c55e",
      },
      profiles: [
        { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
        { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
      ],
      active_profile: 0,
      direct_targets: [],
      plugin_connected: false,
      controls: [],
    };
    wizardBuildInitialGrid(wizardState.ctrl, 1);
    try {
      const fixed = await autoAssignPinsForController(wizardState.ctrl);
      wizardState.ctrl = fixed.controller;
      wizardState.validation = fixed.validation;
    } catch {
      // keep initial
    }
  }
  renderSetupWizard();
}

function closeSetupWizard() {
  wizardState.open = false;
  $("#setupModalRoot").hidden = true;
  setChildren($("#setupModalRoot"));
}

async function wizardSaveAndFinish() {
  const c = wizardState.ctrl;
  if (!c) return;
  try {
    let saved;
    if (wizardState.isNew) {
      saved = await api("/api/macropads", "POST", c);
      projects.push(saved);
    } else {
      saved = await api(`/api/macropads/${encodeURIComponent(c.id)}`, "PUT", c);
      const idx = projects.findIndex((x) => x.id === saved.id);
      if (idx >= 0) projects[idx] = saved;
    }
    activeId = saved.id;
    selectedControlId = saved.controls?.[0]?.id || null;
    activeLayer = String(saved.active_profile || 0);
    firmwareOut = wizardState.firmware || null;
    markDirty(false);
    closeSetupWizard();
    renderAll();
    toast(`Macropad „${saved.name}“ als Tab angelegt und gespeichert.`);
  } catch (err) {
    toast(err.message);
  }
}

async function wizardRevalidatePins() {
  if (!wizardState.ctrl) return;
  try {
    wizardState.validation = await api(`/api/macropads/${encodeURIComponent(wizardState.ctrl.id)}/validate`, "POST", {
      controller: wizardState.ctrl,
    });
  } catch {
    // ignore
  }
  renderSetupWizard();
}

async function wizardGenerateFirmware() {
  const c = wizardState.ctrl;
  if (!c) return;
  let parsedHost = "192.168.178.10";
  let parsedPort = 3000;
  try {
    const u = new URL(c.smarthome_url || shConn.url);
    parsedHost = u.hostname;
    parsedPort = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {
    // fallback
  }
  try {
    wizardState.firmware = await api(`/api/macropads/${encodeURIComponent(c.id)}/firmware`, "POST", {
      controller: c,
      wifi_ssid: wizardState.wifiSsid,
      wifi_pass: wizardState.wifiPass,
      server_host: parsedHost,
      server_port: parsedPort,
    });
  } catch (err) {
    toast(err.message);
  }
  renderSetupWizard();
}

function renderSetupWizard() {
  const root = $("#setupModalRoot");
  if (!wizardState.open || !wizardState.ctrl) {
    root.hidden = true;
    setChildren(root);
    return;
  }
  root.hidden = false;
  const c = wizardState.ctrl;
  const brd = boards.find((b) => b.id === c.board_id) || boards[0];
  const brdPins = (brd?.pins_by_variant?.[c.variant] || Object.values(brd?.pins_by_variant || {})[0] || []).slice();
  const pinSelectOpts = (includeNone, cap) => {
    const filtered = brdPins.filter((p) => !cap || (p.capabilities || []).includes(cap));
    const list = filtered.map((p) => [p.gpio, `${p.label || "GPIO " + p.gpio} (GPIO ${p.gpio})${(p.flags || []).length ? ` [${p.flags.join(",")}]` : ""}`]);
    return includeNone ? [["", "Nicht belegt"], ...list] : [["", "Pin wählen…"], ...list];
  };

  const steps = [
    [1, "1. Board & Raster"],
    [2, "2. Wo ist was & Alle Pins"],
    [3, "3. BLE-Scan & LEDs"],
    [4, "4. 2 Profile & Drehgeber"],
    [5, "5. Auf ESP32 laden"],
  ];

  let bodyEl;
  if (wizardState.step === 1) {
    bodyEl = h(
      "div",
      { style: "display:grid;gap:12px" },
      h("p", { class: "meta-line" }, "Lege Board, Rastergröße, Verdrahtung und die Anzahl der Drehgeber für dein neues Macropad fest."),
      h(
        "div",
        { class: "grid-2" },
        field(
          "Macropad-Name (Tab-Titel)",
          h("input", {
            id: "wizNameInput",
            value: c.name,
            maxlength: 60,
            oninput: (e) => {
              c.name = e.target.value;
            },
          }),
        ),
        field(
          "ESP32 / Board-Typ",
          selectOpt(
            boards.map((b) => [b.id, `${b.name} (${b.chip}${String(b.chip).includes("s2") || String(b.chip).includes("s3") ? " · USB-HID" : ""})`]),
            c.board_id,
            async (v) => {
              c.board_id = v;
              const nb = boards.find((b) => b.id === v);
              c.variant = nb?.variants?.[0]?.id || "a";
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          ),
        ),
        field(
          "Variante",
          selectOpt(
            (brd?.variants || [{ id: "a", name: "Standard" }]).map((v) => [v.id, v.name || v.id]),
            c.variant,
            async (v) => {
              c.variant = v;
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          ),
        ),
        field(
          "Verdrahtung",
          selectOpt(
            [
              ["direct", "Direkte GPIOs (1 Pin pro Taster)"],
              ["matrix", "Schalter-Matrix (Zeilen × Spalten)"],
            ],
            c.wiring_mode,
            async (v) => {
              c.wiring_mode = v;
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          ),
        ),
      ),
      h(
        "div",
        { class: "grid-2" },
        field(
          "Spalten (1–8)",
          h("input", {
            type: "number",
            min: 1,
            max: 8,
            value: c.cols,
            onchange: async (e) => {
              c.cols = Math.max(1, Math.min(8, +e.target.value || 1));
              wizardBuildInitialGrid(c, wizardState.encoderCount);
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          }),
        ),
        field(
          "Zeilen (1–6)",
          h("input", {
            type: "number",
            min: 1,
            max: 6,
            value: c.rows,
            onchange: async (e) => {
              c.rows = Math.max(1, Math.min(6, +e.target.value || 1));
              wizardBuildInitialGrid(c, wizardState.encoderCount);
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          }),
        ),
        field(
          "Anzahl Drehgeber (Encoder)",
          selectOpt(
            [
              ["0", "Kein Drehgeber"],
              ["1", "1× Drehgeber (mit Drucktaster)"],
              ["2", "2× Drehgeber"],
            ],
            String(wizardState.encoderCount),
            async (v) => {
              wizardState.encoderCount = Number(v);
              wizardBuildInitialGrid(c, wizardState.encoderCount);
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          ),
        ),
        field(
          "3 Status-LEDs Hardware",
          selectOpt(
            [
              ["triple_ws2812", "3× RGB-LEDs (WS2812, 1 GPIO)"],
              ["triple_gpio", "3× Einzel-LEDs (3 GPIOs)"],
              ["single", "1× Einzel-Status-LED"],
              ["none", "Keine Status-LED"],
            ],
            c.status_leds?.mode || "triple_ws2812",
            async (v) => {
              c.status_leds.mode = v;
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
            },
          ),
        ),
      ),
    );
  } else if (wizardState.step === 2) {
    const cellMap = new Map();
    for (const item of c.controls || []) {
      cellMap.set(`${item.row}:${item.col}`, item);
    }
    const inOpts = pinSelectOpts(false, "digital_in");
    const swOpts = pinSelectOpts(true, "digital_in");
    const outOpts = pinSelectOpts(false, "digital_out");
    const sled = c.status_leds;

    bodyEl = h(
      "div",
      { style: "display:grid;gap:12px" },
      h(
        "div",
        { class: "profile-card-head" },
        h("div", {}, h("strong", {}, "Wo sitzt welches Element? Alle Pins vollständig vergeben")),
        h(
          "button",
          {
            type: "button",
            id: "wizAutoPinsBtn",
            class: "sm primary",
            onclick: async () => {
              const fixed = await autoAssignPinsForController(c);
              wizardState.ctrl = fixed.controller;
              wizardState.validation = fixed.validation;
              renderSetupWizard();
              toast("Alle freien Pins automatisch und konfliktfrei vergeben.");
            },
          },
          "Alle Pins automatisch vergeben",
        ),
      ),
      sled.mode !== "none"
        ? h(
            "div",
            { class: "matrix-bar" },
            sled.mode === "triple_ws2812"
              ? h(
                  "label",
                  {},
                  "WS2812 Status-LEDs GPIO",
                  selectOpt(outOpts, sled.ws2812_pin ?? "", (v) => {
                    sled.ws2812_pin = v === "" ? null : Number(v);
                    c.status_led_pin = sled.ws2812_pin;
                    void wizardRevalidatePins();
                  }),
                )
              : sled.mode === "triple_gpio"
                ? [0, 1, 2].map((i) =>
                    h(
                      "label",
                      {},
                      `Status-LED ${i + 1} GPIO`,
                      selectOpt(outOpts, sled.pins[i] ?? "", (v) => {
                        sled.pins[i] = v === "" ? null : Number(v);
                        void wizardRevalidatePins();
                      }),
                    ),
                  )
                : h(
                    "label",
                    {},
                    "Status-LED GPIO",
                    selectOpt(outOpts, sled.pins[0] ?? "", (v) => {
                      sled.pins[0] = v === "" ? null : Number(v);
                      c.status_led_pin = sled.pins[0];
                      void wizardRevalidatePins();
                    }),
                  ),
          )
        : null,
      h(
        "div",
        { class: "setup-grid", style: `grid-template-columns: repeat(${c.cols}, minmax(170px, 1fr))` },
        Array.from({ length: c.rows * c.cols }, (_, idx) => {
          const r = Math.floor(idx / c.cols);
          const colIdx = idx % c.cols;
          const item = cellMap.get(`${r}:${colIdx}`) || null;
          const isProf = item && (item.bindings || []).some((b) => b.action === "next_profile" || b.action === "set_profile");
          const cellRole = !item ? "empty" : item.kind === "encoder" ? "encoder" : isProf ? "profile" : "button";

          return h(
            "div",
            { class: `setup-cell ${cellRole === "encoder" ? "is-encoder" : cellRole === "profile" ? "is-profile" : ""}` },
            h("div", { class: "meta-line mono" }, `Position Spalte ${colIdx + 1} / Zeile ${r + 1}`),
            selectOpt(
              [
                ["button", "Taster"],
                ["encoder", "Drehgeber (Encoder)"],
                ["profile", "Profil-Taste (1 ↔ 2)"],
                ["empty", "Leer / Unbelegt"],
              ],
              cellRole,
              async (roleVal) => {
                c.controls = (c.controls || []).filter((x) => !(x.row === r && x.col === colIdx));
                if (roleVal !== "empty") {
                  const newCtrl =
                    roleVal === "encoder"
                      ? {
                          id: `enc_${r}_${colIdx}`,
                          label: `Drehgeber ${colIdx + 1}`,
                          kind: "encoder",
                          row: r,
                          col: colIdx,
                          pin_a: null,
                          pin_b: null,
                          pin_sw: null,
                          layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "media", media: "mute" }, triggers: { cw: { kind: "media", media: "vol_up" }, ccw: { kind: "media", media: "vol_down" }, enc_press: { kind: "media", media: "mute" } } } },
                          bindings: [],
                        }
                      : {
                          id: `btn_${r}_${colIdx}`,
                          label: roleVal === "profile" ? "Profil 1 / 2" : `Taste ${idx + 1}`,
                          kind: "button",
                          row: r,
                          col: colIdx,
                          pin: null,
                          debounce_ms: 25,
                          layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "hotkey", keys: ["Ctrl", "Alt", String(idx + 1)] } } },
                          bindings: roleVal === "profile" ? [{ id: `bp_${idx}`, trigger: "click", action: "next_profile", target_kind: "profile" }] : [],
                        };
                  c.controls.push(newCtrl);
                }
                const fixed = await autoAssignPinsForController(c);
                wizardState.ctrl = fixed.controller;
                wizardState.validation = fixed.validation;
                renderSetupWizard();
              },
            ),
            item
              ? h("input", {
                  value: item.label,
                  maxlength: 48,
                  oninput: (e) => {
                    item.label = e.target.value;
                  },
                })
              : null,
            item && item.kind === "encoder"
              ? h(
                  "div",
                  { style: "display:grid;gap:4px" },
                  field(
                    "Pin A (CLK)",
                    selectOpt(inOpts, item.pin_a ?? "", (v) => {
                      item.pin_a = v === "" ? null : Number(v);
                      void wizardRevalidatePins();
                    }),
                  ),
                  field(
                    "Pin B (DT)",
                    selectOpt(inOpts, item.pin_b ?? "", (v) => {
                      item.pin_b = v === "" ? null : Number(v);
                      void wizardRevalidatePins();
                    }),
                  ),
                  field(
                    "Taster SW",
                    selectOpt(swOpts, item.pin_sw ?? "", (v) => {
                      item.pin_sw = v === "" ? null : Number(v);
                      void wizardRevalidatePins();
                    }),
                  ),
                )
              : item && c.wiring_mode === "direct"
                ? field(
                    "GPIO-Pin",
                    selectOpt(inOpts, item.pin ?? "", (v) => {
                      item.pin = v === "" ? null : Number(v);
                      void wizardRevalidatePins();
                    }),
                  )
                : item && c.wiring_mode === "matrix"
                  ? h("div", { class: "meta-line mono" }, `Matrix R${item.matrix_row ?? 0} / C${item.matrix_col ?? 0}`)
                  : null,
          );
        }),
      ),
      wizardState.validation
        ? wizardState.validation.valid
          ? h("div", { class: "validation-box ok" }, `Alle Pins vollständig & konfliktfrei vergeben (${wizardState.validation.usedPins.length} GPIOs).`)
          : h(
              "div",
              { class: "validation-box err" },
              h("strong", {}, "Pin-Prüfung fehlgeschlagen:"),
              wizardState.validation.errors.map((e) => h("div", {}, `• ${e}`)),
            )
        : null,
    );
  } else if (wizardState.step === 3) {
    const targets = ensureDirectTargets(c);
    bodyEl = h(
      "div",
      { style: "display:grid;gap:12px" },
      h(
        "p",
        { class: "meta-line" },
        "Scanne nach Bluetooth-LEDs (z. B. Govee H617/H167, ELK-BLEDOM/duoCo) oder wähle WLED/GPIO-LEDs. Nur die hier gewählten LED-Protokolle werden später auf deinen ESP32 geladen!",
      ),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            id: "wizBleScanBtn",
            class: "sm primary",
            disabled: bleScanState.scanning,
            onclick: runBleScan,
          },
          bleScanState.scanning ? "BLE-Scan läuft…" : "BLE-Scan nach LEDs starten",
        ),
        navigator.bluetooth?.requestDevice
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () =>
                  scanWebBluetoothDevice((item) => {
                    addBleItemToController(c, item);
                    renderSetupWizard();
                  }),
              },
              "Browser-Bluetooth",
            )
          : null,
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              targets.push({
                id: `d_man_${Date.now().toString(36)}`,
                name: `Govee / BLE-LED ${targets.length + 1}`,
                transport: "ble_gatt",
                ble_mac: "A4:C1:38:11:22:33",
                ble_protocol: "govee_h617a",
              });
              renderSetupWizard();
            },
          },
          "+ BLE-LED manuell",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              targets.push({
                id: `d_http_${Date.now().toString(36)}`,
                name: `WLED HTTP ${targets.length + 1}`,
                transport: "http_json",
                http_url: "http://192.168.178.45/json/state",
              });
              renderSetupWizard();
            },
          },
          "+ WLED (HTTP)",
        ),
      ),
      !bleScanState.available && bleScanState.reason
        ? h("div", { class: "status-banner err" }, bleScanState.reason)
        : null,
      bleScanState.items.length > 0
        ? h(
            "div",
            { class: "ble-scan-list" },
            bleScanState.items.map((item) => {
              const chosen = targets.some((t) => String(t.ble_mac || "").toUpperCase() === String(item.address || "").toUpperCase());
              return h(
                "div",
                { class: `ble-scan-item ${chosen ? "selected" : ""}` },
                h(
                  "div",
                  {},
                  h("strong", {}, item.name || item.address),
                  h("div", { class: "meta-line mono" }, `${item.address} · Protokoll: ${bleProtoLabel(item.ble_protocol)} · ${item.rssi ?? "?"} dBm`),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: `sm ${chosen ? "" : "primary"}`,
                    onclick: () => {
                      if (chosen) {
                        c.direct_targets = targets.filter((t) => String(t.ble_mac || "").toUpperCase() !== String(item.address || "").toUpperCase());
                      } else {
                        addBleItemToController(c, item);
                      }
                      renderSetupWizard();
                    },
                  },
                  chosen ? "Abwählen" : "Auf ESP32 laden",
                ),
              );
            }),
          )
        : h("div", { class: "meta-line" }, "Noch keine gescannten BLE-Geräte angezeigt. Starte oben den Scan oder füge ein Ziel manuell hinzu."),
      targets.length > 0
        ? h(
            "div",
            { class: "sec" },
            h("h3", {}, `Ausgewählte LEDs für ESP32 (${targets.length})`),
            targets.map((t, idx) =>
              h(
                "div",
                { class: "ble-scan-item" },
                h(
                  "div",
                  { class: "grid-2", style: "flex:1" },
                  h("input", {
                    value: t.name,
                    oninput: (e) => {
                      t.name = e.target.value;
                    },
                  }),
                  t.transport === "ble_gatt"
                    ? selectOpt(
                        [
                          ["govee_h617a", "Govee H617A / H167"],
                          ["duoco_strip", "ELK-BLEDOM / duoCo"],
                          ["switchbot_relay", "SwitchBot / Relais"],
                          ["generic_gatt", "Generisches GATT"],
                        ],
                        t.ble_protocol || "govee_h617a",
                        (v) => {
                          t.ble_protocol = v;
                        },
                      )
                    : h("input", {
                        class: "mono",
                        value: t.http_url || "",
                        oninput: (e) => {
                          t.http_url = e.target.value;
                        },
                      }),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger",
                    onclick: () => {
                      targets.splice(idx, 1);
                      renderSetupWizard();
                    },
                  },
                  "×",
                ),
              ),
            ),
          )
        : null,
    );
  } else if (wizardState.step === 4) {
    applyDefaultButtonLedBindings(c);
    const profiles = ensureProfiles(c);
    const encoders = (c.controls || []).filter((x) => x.kind === "encoder");
    bodyEl = h(
      "div",
      { style: "display:grid;gap:12px" },
      h(
        "p",
        { class: "meta-line" },
        "Dein Macropad erhält standardmäßig 2 Profile (Profil 1: LED/Geräte, Profil 2: Normales Macropad). Lege hier fest, was deine Drehgeber jeweils machen.",
      ),
      h(
        "div",
        { class: "grid-2" },
        profiles.slice(0, 2).map((pr, idx) =>
          h(
            "div",
            { class: "profile-card active" },
            h("strong", {}, `Standard-Profil ${idx + 1}`),
            field(
              "Profilname",
              h("input", {
                value: pr.name,
                oninput: (e) => {
                  pr.name = e.target.value;
                },
              }),
            ),
            h("div", { class: "meta-line" }, pr.mode === "macro" ? "Modus: USB-HID Makros & Mediensteuerung" : "Modus: Direkt-LEDs & SmartHome-Geräte"),
          ),
        ),
      ),
      encoders.length === 0
        ? h("div", { class: "meta-line" }, "Kein Drehgeber im Layout gewählt – Taster sind in Profil 1 (LEDs) & Profil 2 (Makros) vorbelegt.")
        : encoders.map((enc) => {
            const curLedPreset = (enc.bindings || []).some((b) => b.action === "step_hue" && Number(b.profile_index ?? 0) === 0)
              ? "hue"
              : (enc.bindings || []).some((b) => b.action === "step_brightness" && Number(b.profile_index ?? 0) === 0)
                ? "brightness"
                : (enc.bindings || []).some((b) => b.action === "next_profile")
                  ? "profile_switch"
                  : c.direct_targets?.length
                    ? "brightness"
                    : "none";
            if (curLedPreset === "brightness" && !(enc.bindings || []).length && c.direct_targets?.length) {
              applyEncoderPreset(c, enc, 0, "brightness");
            }
            const t1 = enc.layers?.["1"]?.triggers || {};
            const curMacroPreset =
              t1.cw?.media === "next" ? "media" : t1.cw?.kind === "hotkey" ? "zoom" : "volume";

            return h(
              "div",
              { class: "binding-card" },
              h("h3", {}, `Drehgeber „${enc.label}“ konfigurieren`),
              h(
                "div",
                { class: "grid-2" },
                field(
                  "In Profil 1 (LED & Geräte)",
                  selectOpt(
                    [
                      ["brightness", "Drehen = Helligkeit +/- · Druck = LED Ein/Aus"],
                      ["hue", "Drehen = Farbe / Farbton · Druck = LED Ein/Aus"],
                      ["profile_switch", "Druck = Profil wechseln (1 ↔ 2)"],
                      ["none", "Keine LED-Aktion"],
                    ],
                    curLedPreset,
                    (v) => {
                      applyEncoderPreset(c, enc, 0, v);
                      renderSetupWizard();
                    },
                  ),
                ),
                field(
                  "In Profil 2 (Normales Macropad)",
                  selectOpt(
                    [
                      ["volume", "Drehen = Lautstärke +/- · Druck = Stumm (Mute)"],
                      ["media", "Drehen = Nächster/Vorh. Titel · Druck = Play/Pause"],
                      ["zoom", "Drehen = Zoom (Ctrl +/-) · Druck = Reset (Ctrl+0)"],
                    ],
                    curMacroPreset,
                    (v) => {
                      applyEncoderPreset(c, enc, 1, v);
                      renderSetupWizard();
                    },
                  ),
                ),
              ),
            );
          }),
    );
  } else {
    const fw = wizardState.firmware;
    const portOpts = serialState.ports.length
      ? serialState.ports.map((pt) => [pt.path, `${pt.path}${pt.label ? ` (${pt.label})` : ""}`])
      : [["", "Kein USB-Port erkannt"]];
    bodyEl = h(
      "div",
      { style: "display:grid;gap:12px" },
      h(
        "p",
        { class: "meta-line" },
        "Firmware wird exakt mit den gewählten LED-Protokollen & beiden Profilen erzeugt und kann direkt auf den ESP32 übertragen werden.",
      ),
      fw?.includedModules?.length
        ? h(
            "div",
            { class: "sec" },
            h("h3", {}, "Für diesen ESP32 gebündelte Module"),
            h("div", { class: "module-badges" }, fw.includedModules.map((m) => h("span", { class: "module-badge" }, m))),
          )
        : null,
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            disabled: serialState.scanning,
            onclick: refreshSerialPorts,
          },
          serialState.scanning ? "Suche USB-ESP32…" : "USB-Ports scannen",
        ),
        fw
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () => downloadText(`${c.id}.ino`, fw.sketchIno),
              },
              "Sketch (.ino) laden",
            )
          : null,
        fw
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () => downloadText("platformio.ini", fw.platformioIni),
              },
              "platformio.ini laden",
            )
          : null,
        fw?.configLine && navigator.serial?.requestPort
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () => sendConfigViaWebSerial(fw.configLine),
              },
              "Per WebSerial senden",
            )
          : null,
      ),
      serialState.ports.length > 0
        ? h(
            "div",
            { class: "grid-2" },
            field(
              "ESP32 USB-Port",
              selectOpt(portOpts, serialState.selectedPort || serialState.ports[0]?.path || "", (v) => {
                serialState.selectedPort = v;
              }),
            ),
            h(
              "div",
              { style: "display:flex;align-items:end" },
              h(
                "button",
                {
                  type: "button",
                  class: "primary",
                  disabled: serialState.uploading,
                  onclick: async () => {
                    serialState.uploading = true;
                    serialState.uploadError = "";
                    serialState.uploadLog = "";
                    renderSetupWizard();
                    try {
                      const res = await api(`/api/macropads/${encodeURIComponent(c.id)}/upload`, "POST", {
                        controller: c,
                        port: serialState.selectedPort || serialState.ports[0]?.path || "",
                        wifi_ssid: wizardState.wifiSsid,
                        wifi_pass: wizardState.wifiPass,
                      });
                      serialState.uploadLog = res.log || "Upload abgeschlossen.";
                      toast("Auf ESP32 geladen!");
                    } catch (err) {
                      serialState.uploadError = err.message;
                      toast(err.message);
                    } finally {
                      serialState.uploading = false;
                      renderSetupWizard();
                    }
                  },
                },
                serialState.uploading ? "Lade auf ESP32…" : "Jetzt auf ESP32 laden",
              ),
            ),
          )
        : null,
      serialState.uploadError ? h("div", { class: "status-banner err" }, serialState.uploadError) : null,
      serialState.uploadLog ? h("pre", { class: "flash-log" }, serialState.uploadLog) : null,
    );
  }

  setChildren(
    root,
    h(
      "div",
      { class: "setup-backdrop", role: "dialog", "aria-modal": "true", "aria-label": "Macropad Setup-Assistent" },
      h(
        "div",
        { class: "setup-dialog" },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, wizardState.isNew ? "Neues Macropad einrichten (Setup)" : `Setup: ${c.name}`),
          h("button", { type: "button", class: "ghost sm", onclick: closeSetupWizard }, "× Abbrechen"),
        ),
        h(
          "div",
          { class: "setup-steps" },
          steps.map(([num, label]) =>
            h(
              "button",
              {
                type: "button",
                class: `setup-step-pill ${wizardState.step === num ? "active" : wizardState.step > num ? "done" : ""}`,
                onclick: async () => {
                  if (num === 5) await wizardGenerateFirmware();
                  wizardState.step = num;
                  renderSetupWizard();
                },
              },
              label,
            ),
          ),
        ),
        h("div", { class: "setup-body" }, bodyEl),
        h(
          "div",
          { class: "setup-foot" },
          h(
            "button",
            {
              type: "button",
              disabled: wizardState.step <= 1,
              onclick: () => {
                wizardState.step = Math.max(1, wizardState.step - 1);
                renderSetupWizard();
              },
            },
            "← Zurück",
          ),
          h(
            "div",
            { class: "row-inline" },
            wizardState.step < 5
              ? h(
                  "button",
                  {
                    type: "button",
                    id: "wizNextBtn",
                    class: "primary",
                    onclick: async () => {
                      if (wizardState.step === 2) {
                        await wizardRevalidatePins();
                        if (wizardState.validation && !wizardState.validation.valid) {
                          toast("Bitte zuerst alle Pins vollständig und ohne Konflikte vergeben.");
                          return;
                        }
                      }
                      const nextStep = wizardState.step + 1;
                      wizardState.step = nextStep;
                      if (nextStep === 5) {
                        await wizardGenerateFirmware();
                        void refreshSerialPorts();
                      } else {
                        renderSetupWizard();
                      }
                    },
                  },
                  "Weiter →",
                )
              : h(
                  "button",
                  {
                    type: "button",
                    id: "wizFinishBtn",
                    class: "primary",
                    onclick: wizardSaveAndFinish,
                  },
                  "Macropad als Tab speichern & fertigstellen",
                ),
          ),
        ),
      ),
    ),
  );
}

function renderInspector() {
  const pane = $("#inspectorPane");
  const p = currentProj();
  if (!p) {
    setChildren(pane, h("p", { class: "meta-line" }, "Kein Projekt ausgewählt."));
    return;
  }
  const ctrl = (p.controls || []).find((c) => c.id === selectedControlId) || null;
  if (activeTab === "hardware") renderInspectorHardware(pane, p, ctrl);
  else if (activeTab === "macros") renderInspectorMacros(pane, p, ctrl);
  else if (activeTab === "direct") renderInspectorDirectLed(pane, p, ctrl);
  else if (activeTab === "plugin") renderInspectorPlugin(pane, p, ctrl);
  else if (activeTab === "firmware") renderInspectorFirmware(pane, p);
}

function renderAll() {
  renderMacropadTabs();
  renderSidebar();
  renderTopbar();
  renderCanvas();
  renderInspector();
}

// Event Listeners
$("#projNameInput").addEventListener("input", (e) => {
  const p = currentProj();
  if (!p) return;
  p.name = e.target.value;
  markDirty();
  renderMacropadTabs();
  renderSidebar();
});

$("#boardSelect").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  p.board_id = e.target.value;
  const brd = currentBoard();
  p.variant = brd?.variants?.[0]?.id || "a";
  markDirty();
  renderAll();
});

$("#variantSelect").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  p.variant = e.target.value;
  markDirty();
  renderCanvas();
});

$("#colsInput").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  p.cols = Math.max(1, Math.min(8, +e.target.value || 1));
  markDirty();
  renderAll();
});

$("#rowsInput").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  p.rows = Math.max(1, Math.min(6, +e.target.value || 1));
  markDirty();
  renderAll();
});

$("#wiringSelect").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  p.wiring_mode = e.target.value === "matrix" ? "matrix" : "direct";
  markDirty();
  renderAll();
});

$("#statusLedModeSelect").addEventListener("change", (e) => {
  const p = currentProj();
  if (!p) return;
  const sled = ensureStatusLeds(p);
  sled.mode = e.target.value;
  if (sled.mode === "triple_ws2812") p.status_led_pin = sled.ws2812_pin;
  else if (sled.mode === "triple_gpio" || sled.mode === "single") p.status_led_pin = sled.pins[0];
  else p.status_led_pin = null;
  markDirty();
  renderCanvas();
});

for (const btn of document.querySelectorAll(".mode-tabs button")) {
  btn.addEventListener("click", () => {
    activeTab = btn.dataset.tab;
    renderTopbar();
    renderInspector();
  });
}

$("#newProjectBtn").addEventListener("click", () => {
  void openSetupWizard();
});

$("#openWizardBtn")?.addEventListener("click", () => {
  const p = currentProj();
  void openSetupWizard(p);
});

$("#saveProjectBtn").addEventListener("click", async () => {
  const p = currentProj();
  if (!p) return;
  try {
    const updated = await api(`/api/macropads/${encodeURIComponent(p.id)}`, "PUT", p);
    const idx = projects.findIndex((x) => x.id === p.id);
    if (idx >= 0) projects[idx] = updated;
    markDirty(false);
    renderAll();
    toast("Macropad gespeichert.");
  } catch (err) {
    toast(err.message);
  }
});

$("#deleteProjectBtn").addEventListener("click", () => {
  const p = currentProj();
  if (p) void deleteProjectById(p.id);
});

async function init() {
  syncThemeBtn();
  const [health, loadedBoards, loadedProjects] = await Promise.all([
    api("/api/health").catch(() => ({ desktop: false })),
    api("/api/boards"),
    api("/api/macropads"),
  ]);
  const exitBtn = $("#exitAppBtn");
  if (exitBtn && health?.desktop) {
    exitBtn.hidden = false;
    exitBtn.addEventListener("click", async () => {
      try {
        await api("/api/app/shutdown", "POST");
      } catch {
        // server may close immediately
      }
      setChildren(
        document.body,
        h(
          "div",
          { class: "app-closed-screen" },
          h(
            "div",
            {},
            h("h2", {}, "Macropad Studio wurde beendet"),
            h("p", {}, "Dieses Fenster kann jetzt geschlossen werden."),
          ),
        ),
      );
      window.close();
    });
  }
  boards = loadedBoards;
  projects = loadedProjects;
  activeId = projects[0]?.id || null;
  selectedControlId = projects[0]?.controls?.[0]?.id || null;
  activeLayer = String(projects[0]?.active_profile || 0);
  renderAll();
}

init().catch((err) => toast(err.message));
