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
      { id: "prof_led", index: 0, name: "Profil 1 · LED-Steuerung", mode: "led", color: "#0284c7", led_slot: 0 },
      { id: "prof_macro", index: 1, name: "Profil 2 · Makros", mode: "macro", color: "#10b981", led_slot: 1 },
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
    if (lastValidation.valid) {
      box.className = "validation-box ok";
      setChildren(
        box,
        h("strong", {}, `Hardware-Prüfung bestanden · ${lastValidation.usedPins.length} GPIO-Pin(s) belegt`),
        lastValidation.warnings?.length
          ? h("div", { class: "small" }, `Hinweise: ${lastValidation.warnings.join(" · ")}`)
          : null,
      );
    } else {
      box.className = "validation-box err";
      setChildren(
        box,
        h("strong", {}, "Pin-Konflikt oder fehlende Belegung:"),
        lastValidation.errors.map((e) => h("div", {}, `• ${e}`)),
      );
    }
  } catch (err) {
    box.className = "validation-box err";
    box.textContent = err.message;
  }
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
          onclick: () => {
            activeId = p.id;
            selectedControlId = p.controls?.[0]?.id || null;
            activeLayer = String(p.active_profile || 0);
            firmwareOut = null;
            simLedHealth = "ok";
            markDirty(false);
            renderAll();
          },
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
    return `Direkt-LED: ${label} (${directBinds[0].action})`;
  }

  const shBinds = activeBinds.filter((b) => b.target_kind !== "direct_led");
  if (p.plugin_connected && shBinds.length > 0) {
    return `SmartHome: ${shBinds.map((b) => `${b.trigger}→${b.action}`).join(", ")}`;
  }

  const layerKey = String(profIdx);
  const m = ctrl.layers?.[layerKey]?.macro || ctrl.layers?.["0"]?.macro;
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

  const macroSection = h(
    "div",
    { class: "sec" },
    h("h3", {}, `Taste „${ctrl.label}“ in ${profiles[curProfIdx]?.name || `Profil ${curProfIdx + 1}`}`),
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
        "Diese Taste wechselt zwischen den Profilen",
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
    field(
      `Lokales Makro in diesem Profil (Ebene ${curProfIdx + 1})`,
      selectOpt(
        [
          ["none", "Kein lokales Makro"],
          ["hotkey", "Tastenkombination (USB HID)"],
          ["text", "Textbaustein tippen"],
          ["media", "Medien-Steuerung"],
          ["serial_msg", "USB-Seriell-Kommando"],
        ],
        macro.kind || "none",
        (v) => {
          macro.kind = v;
          markDirty();
          renderAll();
        },
      ),
    ),
    macro.kind === "hotkey"
      ? field(
          "Tasten (Komma-getrennt, z. B. Ctrl, Shift, M)",
          h("input", {
            class: "mono",
            value: (macro.keys || []).join(", "),
            oninput: (e) => {
              macro.keys = e.target.value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              markDirty();
              renderCanvas();
            },
          }),
        )
      : null,
    macro.kind === "text"
      ? field(
          "Texteingabe",
          h("input", {
            value: macro.text || "",
            oninput: (e) => {
              macro.text = e.target.value;
              markDirty();
              renderCanvas();
            },
          }),
        )
      : null,
    macro.kind === "media"
      ? field(
          "Medienbefehl",
          selectOpt(
            [
              ["play_pause", "Play / Pause"],
              ["next", "Nächster Titel"],
              ["prev", "Vorheriger Titel"],
              ["vol_up", "Lauter"],
              ["vol_down", "Leiser"],
              ["mute", "Stumm"],
            ],
            macro.media || "play_pause",
            (v) => {
              macro.media = v;
              markDirty();
              renderCanvas();
            },
          ),
        )
      : null,
    macro.kind === "serial_msg"
      ? field(
          "Serielle Nachricht",
          h("input", {
            class: "mono",
            value: macro.serial_msg || "",
            oninput: (e) => {
              macro.serial_msg = e.target.value;
              markDirty();
              renderCanvas();
            },
          }),
        )
      : null,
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
          id: "addDirectTargetBtn",
          class: "sm primary",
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
        "+ Direkt-LED-Ziel hinzufügen",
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
  const ssidIn = h("input", { id: "fwWifiSsid", placeholder: "MeinWLAN" });
  const passIn = h("input", { id: "fwWifiPass", type: "password", placeholder: "WLAN-Passwort" });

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
                firmwareOut = await api(`/api/macropads/${encodeURIComponent(p.id)}/firmware`, "POST", {
                  controller: p,
                  wifi_ssid: ssidIn.value,
                  wifi_pass: passIn.value,
                  server_host: hostIn.value,
                  server_port: Number(portIn.value) || 3000,
                });
                toast("Firmware-Code generiert.");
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

$("#newProjectBtn").addEventListener("click", async () => {
  try {
    const created = await api("/api/macropads", "POST", {
      name: `Macropad ${projects.length + 1}`,
      board_id: boards[0]?.id || "esp32-devkit-30",
      variant: boards[0]?.variants?.[0]?.id || "a",
      cols: 3,
      rows: 2,
      wiring_mode: "direct",
      matrix_row_pins: [16, 17],
      matrix_col_pins: [18, 19, 21],
      controls: [
        {
          id: "btn_1",
          label: "Taste 1",
          kind: "button",
          row: 0,
          col: 0,
          pin: 13,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [],
        },
        {
          id: "btn_prof",
          label: "Profil 1 / 2",
          kind: "button",
          row: 1,
          col: 2,
          pin: 18,
          layers: { "0": { macro: { kind: "none" } } },
          bindings: [{ id: "b_prof_new", trigger: "click", action: "next_profile", target_kind: "profile" }],
        },
      ],
    });
    projects.push(created);
    activeId = created.id;
    selectedControlId = created.controls?.[0]?.id || null;
    activeLayer = String(created.active_profile || 0);
    markDirty(false);
    renderAll();
    toast("Neues Macropad angelegt.");
  } catch (err) {
    toast(err.message);
  }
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

$("#deleteProjectBtn").addEventListener("click", async () => {
  const p = currentProj();
  if (!p || projects.length <= 1) {
    toast("Mindestens ein Macropad-Projekt muss vorhanden bleiben.");
    return;
  }
  try {
    await api(`/api/macropads/${encodeURIComponent(p.id)}`, "DELETE");
    projects = projects.filter((x) => x.id !== p.id);
    activeId = projects[0]?.id || null;
    selectedControlId = projects[0]?.controls?.[0]?.id || null;
    markDirty(false);
    renderAll();
    toast("Macropad gelöscht.");
  } catch (err) {
    toast(err.message);
  }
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
