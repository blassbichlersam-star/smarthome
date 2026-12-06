const $ = (s) => document.querySelector(s);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "string") el.setAttribute("style", v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  add(children);
  return el;
}

function setChildren(el, ...children) {
  el.replaceChildren();
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  add(children);
}

let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  $("#a11yLive").textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

async function api(url, method = "GET", body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.detail || data.message || r.statusText || "Fehler");
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

// --- Inline Crisp SVG Symbols ---
function svgIcon(kind, size = 22) {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("fill", "none");
  el.setAttribute("stroke", "currentColor");
  el.setAttribute("stroke-width", "1.9");
  el.setAttribute("stroke-linecap", "round");
  el.setAttribute("stroke-linejoin", "round");
  el.setAttribute("aria-hidden", "true");

  const paths = {
    encoder:
      '<circle cx="12" cy="12" r="8"/><path d="M12 12l4-4"/><path d="M5 4a9 9 0 0 0-2 5"/><path d="M19 4a9 9 0 0 1 2 5"/>',
    bulb:
      '<path d="M9 18h6"/><path d="M10 22h4"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/>',
    power: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>',
    palette:
      '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2v-.5c0-.5.4-1 1-1h1.5a4.5 4.5 0 0 0 0-9H12z"/>',
    mode: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    profile: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/><path d="M7 10h2"/><path d="M15 14h2"/>',
    keyboard:
      '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01"/><path d="M10 9h.01"/><path d="M14 9h.01"/><path d="M18 9h.01"/><path d="M7 15h10"/>',
    media: '<polygon points="5 3 19 12 5 21 5 3"/>',
    key: '<rect x="4" y="4" width="16" height="16" rx="3"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
  };
  el.innerHTML = paths[kind] || paths.key;
  return el;
}

// --- State ---
let allBoards = [];
let espBoards = [];
let project = null;
let selectedControlId = null;
let validationState = { valid: true, errors: [], warnings: [], usedPins: [] };
let smarthomeTargets = { bundles: [], groups: [] };
let dirty = false;
let isDesktopMode = false;

let activeModal = null; // null | "flash" | "hardware" | "wizard"
let hardwareTab = "pins"; // "pins" | "leds" | "smarthome"

let bleScanResults = [];
let bleScanLoading = false;
let bleScanError = "";
let serialPorts = [];
let serialToolchain = { arduino_cli: false, platformio: false, managed_ready: false };
let serialScanMsg = "";
let flashRunning = false;
let flashLogText = "";
let flashErrorText = "";
let wizardState = null;

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("macropad_theme", theme);
}
applyTheme(localStorage.getItem("macropad_theme") || (matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light"));

function currentBoard() {
  return espBoards.find((b) => b.id === project?.board_id) || espBoards[0] || allBoards[0];
}

function getPinsForBoard(boardId, variantId) {
  const b = allBoards.find((x) => x.id === boardId) || espBoards[0];
  if (!b) return [];
  const v = variantId || b.variants?.[0]?.id || "a";
  return (b.pins_by_variant?.[v] || Object.values(b.pins_by_variant || {})[0] || []).filter((p) => p.gpio !== null);
}

function markDirty() {
  dirty = true;
  $("#dirtyHint").hidden = false;
  refreshValidation();
}

function activeProfileIndex() {
  return Number(project?.active_profile ?? 0);
}

function ensureDefaultProfiles(ctrl) {
  if (!ctrl) return;
  if (!Array.isArray(ctrl.profiles) || ctrl.profiles.length === 0) {
    ctrl.profiles = [
      { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
      { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
    ];
  }
  ctrl.active_profile = Math.max(0, Math.min(ctrl.profiles.length - 1, Number(ctrl.active_profile || 0)));
  ctrl.active_layer = ctrl.active_profile;
}

function getProfileBinding(ctrl, trigger, profIdx = activeProfileIndex()) {
  return (ctrl.bindings || []).find(
    (b) => b.trigger === trigger && (b.profile_index === null || b.profile_index === undefined || Number(b.profile_index) === profIdx),
  );
}

function upsertProfileBinding(ctrl, trigger, patch, profIdx = activeProfileIndex()) {
  ctrl.bindings = (ctrl.bindings || []).filter(
    (b) => !(b.trigger === trigger && (b.profile_index === null || b.profile_index === undefined || Number(b.profile_index) === profIdx)),
  );
  if (patch) {
    ctrl.bindings.push({
      id: `b_${ctrl.id}_${profIdx}_${trigger}_${Math.random().toString(36).slice(2, 6)}`,
      trigger,
      profile_index: profIdx,
      ...patch,
    });
  }
}

function getLayerMacro(ctrl, trigger = null, profIdx = activeProfileIndex()) {
  if (!ctrl.layers) ctrl.layers = {};
  const k = String(profIdx);
  if (!ctrl.layers[k]) ctrl.layers[k] = { macro: { kind: "none" } };
  if (trigger && ctrl.kind === "encoder") {
    return ctrl.layers[k].triggers?.[trigger] || ctrl.layers[k].macro || { kind: "none" };
  }
  return ctrl.layers[k].macro || { kind: "none" };
}

function setLayerMacro(ctrl, macroObj, trigger = null, profIdx = activeProfileIndex()) {
  if (!ctrl.layers) ctrl.layers = {};
  const k = String(profIdx);
  if (!ctrl.layers[k]) ctrl.layers[k] = { macro: { kind: "none" } };
  if (trigger && ctrl.kind === "encoder") {
    if (!ctrl.layers[k].triggers) ctrl.layers[k].triggers = {};
    ctrl.layers[k].triggers[trigger] = macroObj;
    if (trigger === "enc_press") ctrl.layers[k].macro = macroObj;
  } else {
    ctrl.layers[k].macro = macroObj;
  }
}

function defaultDirectTargetId() {
  return project?.direct_targets?.[0]?.id || "";
}

function formatMacroShort(m) {
  if (!m || m.kind === "none") return "Keine Aktion";
  if (m.kind === "hotkey") return `⌨️ ${(m.keys || []).join("+") || "Hotkey"}`;
  if (m.kind === "text") return `📝 „${(m.text || "").slice(0, 14)}“`;
  if (m.kind === "media") {
    const names = { play_pause: "Play/Pause", vol_up: "Vol +", vol_down: "Vol −", mute: "Stumm", next: "Nächster", prev: "Vorheriger" };
    return `🎵 ${names[m.media] || m.media}`;
  }
  return m.kind;
}

function controlSymbolInfo(ctrl) {
  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const isMacroProf = prof?.mode === "macro";

  const profBind = getProfileBinding(ctrl, ctrl.kind === "encoder" ? "enc_press" : "click", pIdx);
  if (profBind && (profBind.action === "next_profile" || profBind.action === "set_profile")) {
    return { icon: "profile", summary: "Profil 1 ↔ Profil 2" };
  }

  if (ctrl.kind === "encoder") {
    if (isMacroProf) {
      const cw = getLayerMacro(ctrl, "cw", pIdx);
      const pr = getLayerMacro(ctrl, "enc_press", pIdx);
      if (cw?.media === "vol_up") return { icon: "encoder", summary: "Vol ± · Klick: Stumm" };
      if (cw?.media === "next") return { icon: "encoder", summary: "Titel ± · Klick: Play" };
      if (cw?.kind === "hotkey") return { icon: "encoder", summary: `${(cw.keys || []).join("+")} · Klick: ${formatMacroShort(pr)}` };
      return { icon: "encoder", summary: `${formatMacroShort(cw)}` };
    }
    const cwBind = getProfileBinding(ctrl, "cw", pIdx);
    const prBind = getProfileBinding(ctrl, "enc_press", pIdx);
    if (cwBind?.action === "mode_step" || prBind?.action === "cycle_mode") {
      return { icon: "encoder", summary: "Klick: Helligkeit ↔ Farbe" };
    }
    if (cwBind?.action === "step_hue") return { icon: "encoder", summary: "Drehen: Farbe · Klick: An/Aus" };
    if (cwBind?.action === "step_brightness") return { icon: "encoder", summary: "Drehen: Helligkeit · Klick: An/Aus" };
    return { icon: "encoder", summary: "Drehgeber einrichten" };
  }

  if (isMacroProf) {
    const m = getLayerMacro(ctrl, null, pIdx);
    if (!m || m.kind === "none") return { icon: "key", summary: "Nicht belegt" };
    return { icon: m.kind === "media" ? "media" : "keyboard", summary: formatMacroShort(m) };
  }

  const b = getProfileBinding(ctrl, "click", pIdx);
  if (!b) return { icon: "key", summary: "Nicht belegt" };
  if (b.action === "cycle_mode") return { icon: "mode", summary: "Modus: Hell ↔ Farbe" };
  if (b.action === "toggle") return { icon: "bulb", summary: "LED An / Aus" };
  if (b.action === "turn_on") return { icon: "power", summary: "LED Einschalten" };
  if (b.action === "turn_off") return { icon: "power", summary: "LED Ausschalten" };
  if (b.action === "set_color") return { icon: "palette", summary: `Farbe ${b.color || ""}` };
  return { icon: "bulb", summary: b.action };
}

async function refreshValidation() {
  if (!project) return;
  try {
    validationState = await api(`/api/macropads/${encodeURIComponent(project.id)}/validate`, "POST", { controller: project });
  } catch {
    validationState = { valid: false, errors: ["Validierung fehlgeschlagen."], warnings: [], usedPins: [] };
  }
  renderValidationStrip();
}

async function saveProject(silent = false) {
  if (!project) return;
  const saved = await api(`/api/macropads/${encodeURIComponent(project.id)}`, "PUT", project);
  project = saved;
  ensureDefaultProfiles(project);
  dirty = false;
  $("#dirtyHint").hidden = true;
  if (!silent) toast("Macropad gespeichert.");
  renderAll();
}

async function autoAssignPinsForController(ctrl) {
  const res = await api(`/api/macropads/${encodeURIComponent(ctrl.id)}/auto-pins`, "POST", { controller: ctrl });
  return res;
}

function ensureMatrixArrays(ctrl) {
  if (!ctrl) return;
  const rows = Math.max(1, Math.min(6, Number(ctrl.rows) || 2));
  const cols = Math.max(1, Math.min(8, Number(ctrl.cols) || 3));
  if (ctrl.wiring_mode !== "matrix") return;

  const prevRows = Array.isArray(ctrl.matrix_row_pins) ? ctrl.matrix_row_pins : [];
  const prevCols = Array.isArray(ctrl.matrix_col_pins) ? ctrl.matrix_col_pins : [];
  ctrl.matrix_row_pins = Array.from({ length: rows }, (_, i) => (Number.isInteger(prevRows[i]) ? prevRows[i] : null));
  ctrl.matrix_col_pins = Array.from({ length: cols }, (_, i) => (Number.isInteger(prevCols[i]) ? prevCols[i] : null));

  for (const c of ctrl.controls || []) {
    if (c.kind === "button") {
      if (!Number.isInteger(c.matrix_row) || c.matrix_row < 0 || c.matrix_row >= rows) {
        c.matrix_row = Math.max(0, Math.min(rows - 1, Number(c.row) || 0));
      }
      if (!Number.isInteger(c.matrix_col) || c.matrix_col < 0 || c.matrix_col >= cols) {
        c.matrix_col = Math.max(0, Math.min(cols - 1, Number(c.col) || 0));
      }
    }
  }
}

function rebuildControllerGrid(ctrl, cols, rows) {
  const prev = ctrl.controls || [];
  const next = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const old = prev.find((x) => Number(x.row) === r && Number(x.col) === c);
      if (old) {
        next.push(old);
      } else {
        const idx = r * cols + c + 1;
        next.push({
          id: `btn_${r}_${c}`,
          label: `Taste ${idx}`,
          kind: "button",
          row: r,
          col: c,
          matrix_row: r,
          matrix_col: c,
          layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "hotkey", keys: ["Ctrl", String(idx)] } } },
          bindings: [],
        });
      }
    }
  }
  ctrl.cols = cols;
  ctrl.rows = rows;
  ctrl.controls = next;
  ensureMatrixArrays(ctrl);
}

function renderMatrixPinsSection(ctrl, pinOptsFn, onChanged) {
  ensureMatrixArrays(ctrl);
  return h(
    "div",
    { class: "card-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h("strong", {}, "Schalter-Matrix Pins (Zeilen × Spalten)"),
      h("span", { class: "meta-line" }, `${ctrl.rows} Zeilen (Outputs) × ${ctrl.cols} Spalten (Inputs)`),
    ),
    h("div", { class: "meta-line" }, "Zeilen-Pins brauchen Ausgangs-GPIOs (keine reinen Input-Pins 34–39). Drehgeber nutzen eigene GPIOs."),
    h(
      "div",
      { class: "grid-2" },
      h(
        "div",
        { class: "card-box" },
        h("strong", {}, "Matrix-Zeilen (Outputs)"),
        (ctrl.matrix_row_pins || []).map((pin, rIdx) =>
          h(
            "label",
            { class: "field" },
            `Zeile R${rIdx}`,
            h(
              "select",
              {
                onchange: (e) => {
                  ctrl.matrix_row_pins[rIdx] = e.target.value === "" ? null : Number(e.target.value);
                  onChanged();
                },
              },
              pinOptsFn("digital_out", pin),
            ),
          ),
        ),
      ),
      h(
        "div",
        { class: "card-box" },
        h("strong", {}, "Matrix-Spalten (Inputs)"),
        (ctrl.matrix_col_pins || []).map((pin, cIdx) =>
          h(
            "label",
            { class: "field" },
            `Spalte C${cIdx}`,
            h(
              "select",
              {
                onchange: (e) => {
                  ctrl.matrix_col_pins[cIdx] = e.target.value === "" ? null : Number(e.target.value);
                  onChanged();
                },
              },
              pinOptsFn("digital_in", pin),
            ),
          ),
        ),
      ),
    ),
  );
}

// --- Topbar & Profile Switcher ---
function renderTopbar() {
  if (!project) return;
  $("#projNameInput").value = project.name || "Mein ESP32 Macropad";
  const b = currentBoard();
  $("#boardChipBadge").textContent = b ? b.name : project.board_id;

  const pIdx = activeProfileIndex();
  setChildren(
    $("#profileSwitchBar"),
    (project.profiles || []).map((prof, idx) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          class: "prof-pill",
          "aria-selected": idx === pIdx ? "true" : "false",
          onclick: () => {
            project.active_profile = idx;
            project.active_layer = idx;
            markDirty();
            renderAll();
          },
        },
        h("span", { class: "swatch-dot", style: `background:${prof.color || "#0284c7"}` }),
        prof.name,
      ),
    ),
  );
}

// --- Status-LED Bezel ---
function renderStatusLedBezel() {
  if (!project) return;
  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const color = prof?.color || "#0284c7";
  const sledDisabled = project.status_leds?.mode === "none";
  const leds = [
    { label: "Profil 1", active: !sledDisabled && pIdx === 0, color: project.profiles?.[0]?.color || "#0284c7" },
    { label: "Profil 2", active: !sledDisabled && pIdx === 1, color: project.profiles?.[1]?.color || "#10b981" },
    { label: "Status", active: !sledDisabled, color: "#22c55e" },
  ];

  setChildren(
    $("#statusLedBezel"),
    h(
      "div",
      { class: "bezel-leds" },
      leds.map((l) =>
        h(
          "div",
          { class: "bezel-led-item" },
          h("span", {
            class: `led-bulb${l.active ? " on" : ""}`,
            style: l.active ? `background:${l.color}; color:${l.color}` : "",
          }),
          h("span", {}, l.label),
        ),
      ),
    ),
    h(
      "div",
      { class: "row-inline" },
      h("span", { class: "meta-line" }, `Aktiv: ${prof?.name || "Profil 1"}`),
      h(
        "button",
        {
          type: "button",
          class: "sm ghost",
          onclick: () => {
            project.active_profile = (pIdx + 1) % (project.profiles?.length || 2);
            project.active_layer = project.active_profile;
            markDirty();
            renderAll();
          },
        },
        "Profil wechseln",
      ),
    ),
  );
}

// --- Symbolic Layout Grid ---
function renderPadGrid() {
  if (!project) return;
  const grid = $("#padGrid");
  const cols = Number(project.cols) || 3;
  const rows = Number(project.rows) || 2;
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(120px, 1fr))`;

  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ctrl = (project.controls || []).find((x) => Number(x.row) === r && Number(x.col) === c);
      if (!ctrl) {
        cells.push(
          h(
            "button",
            {
              type: "button",
              class: "sym-cell-empty",
              onclick: async () => {
                const newCtrl = {
                  id: `btn_${r}_${c}_${Date.now().toString(36)}`,
                  label: `Taste ${r * cols + c + 1}`,
                  kind: "button",
                  row: r,
                  col: c,
                  pin: null,
                  layers: { "0": { macro: { kind: "none" } }, "1": { macro: { kind: "none" } } },
                  bindings: [],
                };
                project.controls.push(newCtrl);
                const autoRes = await autoAssignPinsForController(project);
                project = autoRes.controller;
                selectedControlId = newCtrl.id;
                markDirty();
                renderAll();
              },
            },
            "+ Taste",
          ),
        );
        continue;
      }

      const info = controlSymbolInfo(ctrl);
      const isSelected = ctrl.id === selectedControlId;
      const isProfile = info.icon === "profile";
      cells.push(
        h(
          "button",
          {
            type: "button",
            class: `sym-key${ctrl.kind === "encoder" ? " encoder" : ""}${isSelected ? " selected" : ""}${isProfile ? " is-profile-key" : ""}`,
            onclick: () => {
              selectedControlId = ctrl.id;
              renderPadGrid();
              renderInspector();
            },
          },
          h("div", { class: "sym-icon-wrap" }, svgIcon(info.icon, 24)),
          h("div", { class: "sym-key-title" }, ctrl.label),
          h("div", { class: "sym-key-action" }, info.summary),
        ),
      );
    }
  }
  setChildren(grid, cells);
}

function renderValidationStrip() {
  const strip = $("#validationStrip");
  if (!project) return;
  if (validationState.valid) {
    strip.className = "validation-strip ok";
    const modeNote = project.wiring_mode === "matrix" ? `Matrix ${project.rows}×${project.cols} · ` : "";
    setChildren(
      strip,
      h("span", {}, `✓ Alle ESP32-Pins gültig (${modeNote}${validationState.usedPins?.length || 0} GPIOs vergeben)`),
      h(
        "button",
        {
          type: "button",
          class: "sm ghost",
          onclick: () => openHardwareModal("pins"),
        },
        "Pins anzeigen",
      ),
    );
  } else {
    strip.className = "validation-strip err";
    setChildren(
      strip,
      h("span", {}, `⚠ ${validationState.errors?.[0] || "Pin-Konfiguration unvollständig"}`),
      h(
        "button",
        {
          type: "button",
          class: "sm primary",
          onclick: async () => {
            const res = await autoAssignPinsForController(project);
            project = res.controller;
            validationState = res.validation;
            markDirty();
            renderAll();
            toast("Freie ESP32-Pins automatisch vergeben.");
          },
        },
        "Pins automatisch korrigieren",
      ),
    );
  }
}

// --- Click-a-Symbol Contextual Action Picker (Right Drawer) ---
function applyLedButtonChoice(ctrl, choice, targetId, colorHex) {
  const pIdx = activeProfileIndex();
  if (choice === "none") {
    upsertProfileBinding(ctrl, "click", null, pIdx);
  } else if (choice === "next_profile") {
    upsertProfileBinding(ctrl, "click", { action: "next_profile", target_kind: "profile", profile_index: null }, pIdx);
  } else if (choice === "cycle_mode") {
    upsertProfileBinding(
      ctrl,
      "click",
      { action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: targetId || null },
      pIdx,
    );
  } else {
    const tgt = targetId || defaultDirectTargetId();
    const bindObj = {
      action: choice,
      target_kind: "direct_led",
      direct_target_id: tgt,
    };
    if (choice === "set_color") bindObj.color = colorHex || "#ff9b3d";
    upsertProfileBinding(ctrl, "click", bindObj, pIdx);
  }
  markDirty();
  renderAll();
}

function applyEncoderLedPreset(ctrl, preset, targetId) {
  const pIdx = activeProfileIndex();
  const tgt = targetId || defaultDirectTargetId();
  if (preset === "bright_color_toggle") {
    upsertProfileBinding(ctrl, "cw", { action: "mode_step", step: 15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "ccw", { action: "mode_step", step: -15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "enc_press", { action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: tgt }, pIdx);
  } else if (preset === "bright_toggle") {
    upsertProfileBinding(ctrl, "cw", { action: "step_brightness", step: 15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "ccw", { action: "step_brightness", step: -15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "enc_press", { action: "toggle", target_kind: "direct_led", direct_target_id: tgt }, pIdx);
  } else if (preset === "hue_toggle") {
    upsertProfileBinding(ctrl, "cw", { action: "step_hue", step: 24, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "ccw", { action: "step_hue", step: -24, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "enc_press", { action: "toggle", target_kind: "direct_led", direct_target_id: tgt }, pIdx);
  } else if (preset === "bright_only_no_press") {
    upsertProfileBinding(ctrl, "cw", { action: "mode_step", step: 15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "ccw", { action: "mode_step", step: -15, target_kind: "direct_led", direct_target_id: tgt }, pIdx);
    upsertProfileBinding(ctrl, "enc_press", { action: "toggle", target_kind: "direct_led", direct_target_id: tgt }, pIdx);
  }
  markDirty();
  renderAll();
}

function applyEncoderMacroPreset(ctrl, preset) {
  const pIdx = activeProfileIndex();
  if (preset === "volume") {
    setLayerMacro(ctrl, { kind: "media", media: "vol_up" }, "cw", pIdx);
    setLayerMacro(ctrl, { kind: "media", media: "vol_down" }, "ccw", pIdx);
    setLayerMacro(ctrl, { kind: "media", media: "mute" }, "enc_press", pIdx);
  } else if (preset === "media") {
    setLayerMacro(ctrl, { kind: "media", media: "next" }, "cw", pIdx);
    setLayerMacro(ctrl, { kind: "media", media: "prev" }, "ccw", pIdx);
    setLayerMacro(ctrl, { kind: "media", media: "play_pause" }, "enc_press", pIdx);
  } else if (preset === "zoom") {
    setLayerMacro(ctrl, { kind: "hotkey", keys: ["Ctrl", "="] }, "cw", pIdx);
    setLayerMacro(ctrl, { kind: "hotkey", keys: ["Ctrl", "-"] }, "ccw", pIdx);
    setLayerMacro(ctrl, { kind: "hotkey", keys: ["Ctrl", "0"] }, "enc_press", pIdx);
  }
  markDirty();
  renderAll();
}

function renderInspector() {
  const pane = $("#inspectorPane");
  if (!project) return;
  const ctrl = (project.controls || []).find((c) => c.id === selectedControlId) || project.controls?.[0];
  if (!ctrl) {
    setChildren(pane, h("p", { class: "meta-line" }, "Klicke links auf ein Symbol auf dem Macropad, um seine Funktion auszuwählen."));
    return;
  }
  selectedControlId = ctrl.id;

  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const isMacroProf = prof?.mode === "macro";
  const pinSummary =
    ctrl.kind === "encoder"
      ? `GPIO ${ctrl.pin_a ?? "?"}/${ctrl.pin_b ?? "?"}/SW ${ctrl.pin_sw ?? "?"}`
      : project.wiring_mode === "matrix"
        ? `Matrix R${ctrl.matrix_row ?? 0}×C${ctrl.matrix_col ?? 0}`
        : `GPIO ${ctrl.pin ?? "?"}`;

  const sections = [];

  // Header + Name
  sections.push(
    h(
      "div",
      { class: "insp-head" },
      h(
        "div",
        {},
        h("h2", {}, ctrl.kind === "encoder" ? "Drehgeber" : "Taste"),
        h("div", { class: "meta-line" }, `Konfiguration für ${prof?.name || "Profil"}`),
      ),
      h("span", { class: "insp-chip mono" }, pinSummary),
    ),
    h(
      "label",
      { class: "field" },
      "Beschriftung",
      h("input", {
        type: "text",
        maxlength: "40",
        value: ctrl.label || "",
        oninput: (e) => {
          ctrl.label = e.target.value;
          markDirty();
          renderPadGrid();
        },
      }),
    ),
  );

  // Contextual Action Picker
  if (ctrl.kind === "encoder") {
    if (!isMacroProf) {
      const targets = project.direct_targets || [];
      const cwBind = getProfileBinding(ctrl, "cw", pIdx);
      const prBind = getProfileBinding(ctrl, "enc_press", pIdx);
      const currentTargetId = cwBind?.direct_target_id || prBind?.direct_target_id || defaultDirectTargetId();

      const activePreset =
        cwBind?.action === "mode_step" && prBind?.action === "cycle_mode"
          ? "bright_color_toggle"
          : cwBind?.action === "mode_step"
            ? "bright_only_no_press"
            : cwBind?.action === "step_brightness"
              ? "bright_toggle"
              : cwBind?.action === "step_hue"
                ? "hue_toggle"
                : "custom";

      sections.push(
        targets.length
          ? h(
              "label",
              { class: "field" },
              "Gesteuerte LED",
              h(
                "select",
                {
                  onchange: (e) => {
                    const tid = e.target.value;
                    if (cwBind) cwBind.direct_target_id = tid;
                    const ccwBind = getProfileBinding(ctrl, "ccw", pIdx);
                    if (ccwBind) ccwBind.direct_target_id = tid;
                    if (prBind) prBind.direct_target_id = tid;
                    markDirty();
                    renderAll();
                  },
                },
                targets.map((t) => h("option", { value: t.id, selected: t.id === currentTargetId }, `${t.name}`)),
              ),
            )
          : h(
              "div",
              { class: "status-banner info" },
              "Noch keine LED ausgewählt. ",
              h(
                "button",
                { type: "button", class: "sm", onclick: () => openHardwareModal("leds") },
                "LED per Bluetooth suchen",
              ),
            ),
        h(
          "div",
          { class: "preset-grid" },
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activePreset === "bright_color_toggle" ? " active" : ""}`,
              onclick: () => applyEncoderLedPreset(ctrl, "bright_color_toggle", currentTargetId),
            },
            h("strong", {}, "Drücken: Helligkeit ↔ Farbe wechseln"),
            h("span", {}, "Drehen ändert je nach Modus Helligkeit oder Farbe."),
          ),
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activePreset === "bright_toggle" ? " active" : ""}`,
              onclick: () => applyEncoderLedPreset(ctrl, "bright_toggle", currentTargetId),
            },
            h("strong", {}, "Drehen: Helligkeit · Drücken: LED An/Aus"),
            h("span", {}, "Falls der Modus lieber über eine separate Taste umgeschaltet wird."),
          ),
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activePreset === "bright_only_no_press" ? " active" : ""}`,
              onclick: () => applyEncoderLedPreset(ctrl, "bright_only_no_press", currentTargetId),
            },
            h("strong", {}, "Drehen: Modus (Hell/Farbe) · Drücken: LED An/Aus"),
            h("span", {}, "Umschaltung Helligkeit ↔ Farbe per separater Taste."),
          ),
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activePreset === "hue_toggle" ? " active" : ""}`,
              onclick: () => applyEncoderLedPreset(ctrl, "hue_toggle", currentTargetId),
            },
            h("strong", {}, "Drehen: Farbe wechseln · Drücken: LED An/Aus"),
            h("span", {}, "Dreht direkt durch den Farbkreis."),
          ),
        ),
      );
    } else {
      const cwM = getLayerMacro(ctrl, "cw", pIdx);
      const prM = getLayerMacro(ctrl, "enc_press", pIdx);
      const activeMacroPreset =
        cwM?.media === "vol_up" ? "volume" : cwM?.media === "next" ? "media" : cwM?.kind === "hotkey" ? "zoom" : "custom";

      sections.push(
        h(
          "div",
          { class: "preset-grid" },
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activeMacroPreset === "volume" ? " active" : ""}`,
              onclick: () => applyEncoderMacroPreset(ctrl, "volume"),
            },
            h("strong", {}, "Lautstärke (+ / − / Stumm)"),
            h("span", {}, "Rechts = Lauter · Links = Leiser · Druck = Stumm"),
          ),
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activeMacroPreset === "media" ? " active" : ""}`,
              onclick: () => applyEncoderMacroPreset(ctrl, "media"),
            },
            h("strong", {}, "Medien-Steuerung"),
            h("span", {}, "Rechts = Nächster Titel · Links = Zurück · Druck = Play/Pause"),
          ),
          h(
            "button",
            {
              type: "button",
              class: `preset-btn${activeMacroPreset === "zoom" ? " active" : ""}`,
              onclick: () => applyEncoderMacroPreset(ctrl, "zoom"),
            },
            h("strong", {}, "Zoom / Timeline"),
            h("span", {}, "Rechts = Strg + · Links = Strg − · Druck = Strg 0"),
          ),
        ),
        h(
          "div",
          { class: "card-box" },
          h("div", { class: "meta-line" }, "Oder eigene Hotkeys festlegen:"),
          h(
            "label",
            { class: "field" },
            "Rechts drehen",
            h("input", {
              type: "text",
              class: "mono",
              value: cwM.kind === "hotkey" ? (cwM.keys || []).join("+") : formatMacroShort(cwM),
              placeholder: "z. B. Ctrl+Right",
              onchange: (e) => {
                const raw = e.target.value.trim();
                if (!raw) return;
                setLayerMacro(ctrl, { kind: "hotkey", keys: raw.split("+").map((x) => x.trim()).filter(Boolean) }, "cw", pIdx);
                markDirty();
                renderAll();
              },
            }),
          ),
          h(
            "label",
            { class: "field" },
            "Drücken",
            h("input", {
              type: "text",
              class: "mono",
              value: prM.kind === "hotkey" ? (prM.keys || []).join("+") : formatMacroShort(prM),
              placeholder: "z. B. Ctrl+M",
              onchange: (e) => {
                const raw = e.target.value.trim();
                if (!raw) return;
                setLayerMacro(ctrl, { kind: "hotkey", keys: raw.split("+").map((x) => x.trim()).filter(Boolean) }, "enc_press", pIdx);
                markDirty();
                renderAll();
              },
            }),
          ),
        ),
      );
    }
  } else {
    // Button Action Picker
    if (!isMacroProf) {
      const b = getProfileBinding(ctrl, "click", pIdx);
      const currentAction = b ? b.action : "none";
      const currentTarget = b?.direct_target_id || defaultDirectTargetId();
      const targets = project.direct_targets || [];

      sections.push(
        h(
          "label",
          { class: "field" },
          "Was soll beim Drücken passieren?",
          h(
            "select",
            {
              onchange: (e) => applyLedButtonChoice(ctrl, e.target.value, currentTarget, b?.color),
            },
            [
              ["toggle", "LED An / Aus (Umschalten)"],
              ["turn_on", "LED Einschalten"],
              ["turn_off", "LED Ausschalten"],
              ["set_color", "Bestimmte Farbe setzen"],
              ["cycle_mode", "Drehgeber-Modus wechseln (Helligkeit ↔ Farbe)"],
              ["next_profile", "Profil wechseln (LED ↔ Macropad)"],
              ["none", "Keine Aktion"],
            ].map(([val, lbl]) => h("option", { value: val, selected: currentAction === val }, lbl)),
          ),
        ),
        currentAction === "set_color"
          ? h(
              "label",
              { class: "field" },
              "Farbe auswählen",
              h("input", {
                type: "color",
                value: b?.color || "#ff9b3d",
                oninput: (e) => applyLedButtonChoice(ctrl, "set_color", currentTarget, e.target.value),
              }),
            )
          : null,
        targets.length && currentAction !== "none" && currentAction !== "next_profile"
          ? h(
              "label",
              { class: "field" },
              "Ziel-LED",
              h(
                "select",
                {
                  onchange: (e) => applyLedButtonChoice(ctrl, currentAction, e.target.value, b?.color),
                },
                targets.map((t) => h("option", { value: t.id, selected: t.id === currentTarget }, t.name)),
              ),
            )
          : null,
      );
    } else {
      const profBind = getProfileBinding(ctrl, "click", pIdx);
      const m = getLayerMacro(ctrl, null, pIdx);
      const modeVal = profBind?.action === "next_profile" ? "next_profile" : m?.kind || "none";

      sections.push(
        h(
          "label",
          { class: "field" },
          "Tasten-Funktion (Profil 2)",
          h(
            "select",
            {
              onchange: (e) => {
                const v = e.target.value;
                if (v === "next_profile") {
                  upsertProfileBinding(ctrl, "click", { action: "next_profile", target_kind: "profile", profile_index: null }, pIdx);
                  setLayerMacro(ctrl, { kind: "none" }, null, pIdx);
                } else {
                  upsertProfileBinding(ctrl, "click", null, pIdx);
                  if (v === "hotkey") setLayerMacro(ctrl, { kind: "hotkey", keys: ["Ctrl", "C"] }, null, pIdx);
                  else if (v === "text") setLayerMacro(ctrl, { kind: "text", text: "Hallo" }, null, pIdx);
                  else if (v === "media") setLayerMacro(ctrl, { kind: "media", media: "play_pause" }, null, pIdx);
                  else setLayerMacro(ctrl, { kind: "none" }, null, pIdx);
                }
                markDirty();
                renderAll();
              },
            },
            [
              ["hotkey", "Tastenkombination (Hotkey)"],
              ["media", "Medientaste (Play / Vol / Mute)"],
              ["text", "Text schreiben"],
              ["next_profile", "Profil wechseln (LED ↔ Macropad)"],
              ["none", "Keine Aktion"],
            ].map(([val, lbl]) => h("option", { value: val, selected: modeVal === val }, lbl)),
          ),
        ),
        modeVal === "hotkey"
          ? h(
              "div",
              { class: "card-box" },
              h(
                "label",
                { class: "field" },
                "Tastenkombination",
                h("input", {
                  type: "text",
                  class: "mono",
                  value: (m.keys || []).join("+"),
                  placeholder: "Ctrl+Shift+M",
                  oninput: (e) => {
                    setLayerMacro(
                      ctrl,
                      { kind: "hotkey", keys: e.target.value.split("+").map((x) => x.trim()).filter(Boolean) },
                      null,
                      pIdx,
                    );
                    markDirty();
                    renderPadGrid();
                  },
                }),
              ),
              h(
                "div",
                { class: "row-inline" },
                [
                  ["Strg+C", ["Ctrl", "C"]],
                  ["Strg+V", ["Ctrl", "V"]],
                  ["Mute", ["Ctrl", "Shift", "M"]],
                  ["Alt+Tab", ["Alt", "Tab"]],
                ].map(([lbl, keys]) =>
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        setLayerMacro(ctrl, { kind: "hotkey", keys }, null, pIdx);
                        markDirty();
                        renderAll();
                      },
                    },
                    lbl,
                  ),
                ),
              ),
            )
          : null,
        modeVal === "text"
          ? h(
              "label",
              { class: "field" },
              "Text",
              h("input", {
                type: "text",
                value: m.text || "",
                oninput: (e) => {
                  setLayerMacro(ctrl, { kind: "text", text: e.target.value }, null, pIdx);
                  markDirty();
                  renderPadGrid();
                },
              }),
            )
          : null,
        modeVal === "media"
          ? h(
              "label",
              { class: "field" },
              "Medientaste",
              h(
                "select",
                {
                  onchange: (e) => {
                    setLayerMacro(ctrl, { kind: "media", media: e.target.value }, null, pIdx);
                    markDirty();
                    renderAll();
                  },
                },
                [
                  ["play_pause", "Play / Pause"],
                  ["vol_up", "Lauter (+)"],
                  ["vol_down", "Leiser (−)"],
                  ["mute", "Stumm"],
                  ["next", "Nächster Titel"],
                  ["prev", "Vorheriger Titel"],
                ].map(([val, lbl]) => h("option", { value: val, selected: m.media === val }, lbl)),
              ),
            )
          : null,
      );
    }
  }

  // Quiet bottom hardware link
  sections.push(
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between; padding-top:8px; border-top:1px solid var(--line);" },
      h("span", { class: "meta-line" }, `Typ: ${ctrl.kind === "encoder" ? "Drehgeber" : "Taste"}`),
      h(
        "button",
        {
          type: "button",
          class: "sm ghost",
          onclick: () => openHardwareModal("pins"),
        },
        "Pins & LEDs bearbeiten",
      ),
    ),
  );

  setChildren(pane, sections);
}

// --- Hardware BLE Scan & Serial Ports ---
async function runBleScan() {
  bleScanLoading = true;
  bleScanError = "";
  renderModal();
  try {
    const res = await api("/api/ble/scan", "POST", { duration_s: 5 });
    bleScanResults = res.items || [];
    if (!res.available) {
      bleScanError = res.reason || "Bluetooth-Scan auf diesem System nicht aktiv. Gerät kann unten manuell per MAC hinzugefügt werden.";
    }
  } catch (err) {
    bleScanError = err.message;
  } finally {
    bleScanLoading = false;
    renderModal();
  }
}

async function scanWebBluetoothDevice(onTargetAdded) {
  if (!navigator.bluetooth?.requestDevice) {
    toast("Web-Bluetooth wird in diesem Browser nicht unterstützt (Chrome/Edge nutzen).");
    return;
  }
  try {
    const dev = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: ["00010203-0405-0607-0809-0a0b0c0d1910", "0000fff0-0000-1000-8000-00805f9b34fb", "cba20d00-224d-11e6-9fb8-0002a5d5c51b"],
    });
    const label = dev.name || "Bluetooth LED";
    const lower = label.toLowerCase();
    const proto = lower.includes("govee") || lower.includes("ihoment") || lower.includes("h61")
      ? "govee_h617a"
      : lower.includes("elk") || lower.includes("bledom") || lower.includes("duoco")
        ? "duoco_strip"
        : lower.includes("switchbot")
          ? "switchbot_relay"
          : "generic_gatt";
    await onTargetAdded({
      name: label,
      address: "",
      ble_protocol: proto,
    });
    toast(`Bluetooth-Gerät „${label}“ übernommen. Bitte ggf. MAC-Adresse prüfen.`);
  } catch (err) {
    if (err.name !== "NotFoundError") toast(err.message);
  }
}

async function refreshSerialPorts() {
  try {
    const res = await api("/api/serial/ports");
    serialPorts = res.ports || [];
    serialToolchain = res.toolchain || { arduino_cli: false, platformio: false, managed_ready: false };
    serialScanMsg = serialPorts.length ? `${serialPorts.length} USB/COM-Port(s) gefunden.` : res.reason || "Kein ESP32-USB-Port erkannt.";
  } catch (err) {
    serialScanMsg = err.message;
  }
  renderModal();
}

// --- Modals ---
function closeModal() {
  activeModal = null;
  $("#modalRoot").hidden = true;
  setChildren($("#modalRoot"));
}

function openFlashModal() {
  activeModal = "flash";
  flashLogText = "";
  flashErrorText = "";
  renderModal();
  refreshSerialPorts();
}

function openHardwareModal(tab = "pins") {
  activeModal = "hardware";
  hardwareTab = tab;
  renderModal();
}

function openSetupWizard() {
  const b0 = currentBoard();
  const baseBoardId = b0?.id || "esp32-devkit-30";
  const baseVariant = b0?.variants?.[0]?.id || "a";
  const cols = 3;
  const rows = 2;

  const controls = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === cols - 1) {
        controls.push({
          id: "enc_1",
          label: "Drehgeber",
          kind: "encoder",
          row: r,
          col: c,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": {
              macro: { kind: "media", media: "mute" },
              triggers: { cw: { kind: "media", media: "vol_up" }, ccw: { kind: "media", media: "vol_down" }, enc_press: { kind: "media", media: "mute" } },
            },
          },
          bindings: [],
        });
      } else {
        const idx = r * cols + c + 1;
        const isProf = r === rows - 1 && c === cols - 1;
        controls.push({
          id: `btn_${r}_${c}`,
          label: isProf ? "Profil 1/2" : `Taste ${idx}`,
          kind: "button",
          row: r,
          col: c,
          isProfileSwitch: isProf,
          layers: {
            "0": { macro: { kind: "none" } },
            "1": { macro: isProf ? { kind: "none" } : { kind: "hotkey", keys: ["Ctrl", String(idx)] } },
          },
          bindings: isProf ? [{ id: "bp", trigger: "click", action: "next_profile", target_kind: "profile" }] : [],
        });
      }
    }
  }

  wizardState = {
    step: 1,
    draft: {
      id: "mp_studio_1",
      name: project?.name || "Mein ESP32 Macropad",
      board_id: baseBoardId,
      variant: baseVariant,
      cols,
      rows,
      wiring_mode: "direct",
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
      direct_targets: project?.direct_targets ? JSON.parse(JSON.stringify(project.direct_targets)) : [],
      plugin_connected: false,
      controls,
    },
    encoderLedPreset: "bright_color_toggle",
    encoderMacroPreset: "volume",
    validation: { valid: false, errors: [] },
    selectedPort: "",
  };

  activeModal = "wizard";
  refreshWizardAutoPins().then(() => renderModal());
  refreshSerialPorts();
}

async function refreshWizardAutoPins() {
  if (!wizardState) return;
  const res = await autoAssignPinsForController(wizardState.draft);
  wizardState.draft = res.controller;
  wizardState.validation = res.validation;
}

function rebuildWizardGrid(cols, rows) {
  rebuildControllerGrid(wizardState.draft, cols, rows);
}

function applyWizardDefaultsToDraft() {
  const d = wizardState.draft;
  const targets = d.direct_targets || [];
  const mainTgtId = targets[0]?.id || "";
  let ledActionIdx = 0;

  for (const c of d.controls) {
    if (c.kind === "encoder") {
      if (wizardState.encoderLedPreset === "bright_color_toggle") {
        c.bindings = [
          { id: `b_${c.id}_cw`, trigger: "cw", action: "mode_step", step: 15, target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
          { id: `b_${c.id}_ccw`, trigger: "ccw", action: "mode_step", step: -15, target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
          { id: `b_${c.id}_pr`, trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
        ];
      } else {
        c.bindings = [
          { id: `b_${c.id}_cw`, trigger: "cw", action: "step_brightness", step: 15, target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
          { id: `b_${c.id}_ccw`, trigger: "ccw", action: "step_brightness", step: -15, target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
          { id: `b_${c.id}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
        ];
      }

      if (wizardState.encoderMacroPreset === "media") {
        c.layers["1"] = {
          macro: { kind: "media", media: "play_pause" },
          triggers: { cw: { kind: "media", media: "next" }, ccw: { kind: "media", media: "prev" }, enc_press: { kind: "media", media: "play_pause" } },
        };
      } else {
        c.layers["1"] = {
          macro: { kind: "media", media: "mute" },
          triggers: { cw: { kind: "media", media: "vol_up" }, ccw: { kind: "media", media: "vol_down" }, enc_press: { kind: "media", media: "mute" } },
        };
      }
    } else if (c.bindings?.some((b) => b.action === "next_profile")) {
      // keep profile switch key
    } else if (c.bindings?.some((b) => b.action === "cycle_mode")) {
      // keep dedicated mode switch key
    } else if (mainTgtId) {
      const actions = [
        { action: "toggle" },
        { action: "set_color", color: "#ff9b3d" },
        { action: "set_color", color: "#3b82f6" },
        { action: "turn_off" },
      ];
      const pick = actions[ledActionIdx % actions.length];
      ledActionIdx++;
      c.bindings = [
        {
          id: `b_${c.id}_0`,
          trigger: "click",
          action: pick.action,
          color: pick.color,
          target_kind: "direct_led",
          direct_target_id: mainTgtId,
          profile_index: 0,
        },
      ];
    }
  }
}

function renderModal() {
  const root = $("#modalRoot");
  if (!activeModal) {
    root.hidden = true;
    setChildren(root);
    return;
  }
  root.hidden = false;

  if (activeModal === "flash") {
    renderFlashModal(root);
  } else if (activeModal === "hardware") {
    renderHardwareModal(root);
  } else if (activeModal === "wizard") {
    renderWizardModal(root);
  }
}

function renderFlashModal(root) {
  let fwPreview = null;
  let portSelectEl = null;

  const box = h(
    "div",
    { class: "setup-backdrop" },
    h(
      "div",
      { class: "setup-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Auf ESP32 flashen" },
      h(
        "div",
        { class: "setup-head" },
        h("h2", {}, "Firmware direkt auf den ESP32 flashen"),
        h("button", { type: "button", class: "sm ghost", onclick: closeModal }, "Schließen"),
      ),
      h(
        "div",
        { class: "setup-body" },
        !validationState.valid
          ? h("div", { class: "status-banner err" }, `Pin-Fehler: ${validationState.errors?.[0] || "Bitte Pins korrigieren."}`)
          : null,
        h(
          "div",
          { class: "card-box" },
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;" },
            h("strong", {}, "1. ESP32 USB-Port wählen"),
            h("button", { type: "button", class: "sm", onclick: refreshSerialPorts }, "USB-Ports neu suchen"),
          ),
          (() => {
            portSelectEl = h(
              "select",
              {},
              serialPorts.length
                ? serialPorts.map((p) => h("option", { value: p.address }, `${p.address} – ${p.name}`))
                : [h("option", { value: "" }, "Kein USB/COM-Port gefunden – ESP32 per Datenkabel anstecken")],
            );
            return portSelectEl;
          })(),
          serialScanMsg ? h("div", { class: "meta-line" }, serialScanMsg) : null,
          h(
            "div",
            { class: "row-inline" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                disabled: flashRunning || !validationState.valid,
                onclick: async () => {
                  const chosenPort = portSelectEl?.value || "";
                  if (!chosenPort) {
                    toast("Bitte zuerst einen USB/COM-Port auswählen (oder USB-Ports neu suchen).");
                    return;
                  }
                  flashRunning = true;
                  flashErrorText = "";
                  flashLogText = "Prüfe ESP32-Flash-Toolchain & kompiliere Firmware (beim ersten Mal ggf. 1–2 Min.)...";
                  renderModal();
                  try {
                    await saveProject(true);
                    const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/upload`, "POST", {
                      controller: project,
                      port: chosenPort,
                      auto_install: true,
                    });
                    flashLogText = res.log || "ESP32 erfolgreich geflasht!";
                    toast("ESP32 erfolgreich geflasht!");
                  } catch (err) {
                    flashErrorText = err.message;
                    flashLogText = err.data?.raw_log || err.message;
                  } finally {
                    flashRunning = false;
                    renderModal();
                  }
                },
              },
              flashRunning ? "Flashe auf ESP32..." : "Direkt auf ESP32 flashen",
            ),
            h(
              "span",
              { class: "meta-line" },
              serialToolchain.arduino_cli || serialToolchain.platformio
                ? "Flash-Tool bereit"
                : "Richtet beim ersten Klick automatisch arduino-cli + ESP32-Core ein",
            ),
          ),
          flashErrorText ? h("div", { class: "status-banner err" }, flashErrorText) : null,
          flashLogText ? h("pre", { class: "flash-log" }, flashLogText) : null,
        ),
        h(
          "details",
          { class: "card-box" },
          h("summary", { style: "cursor:pointer; font-weight:600;" }, "Manueller Sketch (.ino) / PlatformIO Export"),
          h(
            "div",
            { class: "row-inline", style: "margin-top:8px;" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: async () => {
                  fwPreview = await api(`/api/macropads/${encodeURIComponent(project.id)}/firmware`, "POST", { controller: project });
                  const blob = new Blob([fwPreview.sketchIno], { type: "text/plain;charset=utf-8" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = "macropad_fw.ino";
                  a.click();
                },
              },
              "Sketch (.ino) herunterladen",
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: async () => {
                  fwPreview = await api(`/api/macropads/${encodeURIComponent(project.id)}/firmware`, "POST", { controller: project });
                  const blob = new Blob([fwPreview.platformioIni], { type: "text/plain;charset=utf-8" });
                  const a = document.createElement("a");
                  a.href = URL.createObjectURL(blob);
                  a.download = "platformio.ini";
                  a.click();
                },
              },
              "platformio.ini herunterladen",
            ),
          ),
        ),
      ),
    ),
  );
  setChildren(root, box);
}

function renderHardwareModal(root) {
  const b = currentBoard();
  const pins = getPinsForBoard(project.board_id, project.variant);
  const pinOptions = (cap, currentPin) => [
    h("option", { value: "", selected: currentPin === null || currentPin === undefined }, "– Kein Pin –"),
    ...pins
      .filter((p) => !cap || p.capabilities?.includes(cap))
      .map((p) =>
        h(
          "option",
          { value: String(p.gpio), selected: Number(currentPin) === p.gpio },
          `GPIO ${p.gpio} (${p.label})${p.flags?.length ? " [!]" : ""}`,
        ),
      ),
  ];

  let tabBody = null;
  if (hardwareTab === "pins") {
    ensureMatrixArrays(project);
    const isMatrix = project.wiring_mode === "matrix";
    const rowOptions = (cur) =>
      Array.from({ length: Math.max(1, Number(project.rows) || 1) }, (_, idx) => {
        const gp = project.matrix_row_pins?.[idx];
        return h("option", { value: String(idx), selected: Number(cur) === idx }, `R${idx}${Number.isInteger(gp) ? ` (GPIO ${gp})` : ""}`);
      });
    const colOptions = (cur) =>
      Array.from({ length: Math.max(1, Number(project.cols) || 1) }, (_, idx) => {
        const gp = project.matrix_col_pins?.[idx];
        return h("option", { value: String(idx), selected: Number(cur) === idx }, `C${idx}${Number.isInteger(gp) ? ` (GPIO ${gp})` : ""}`);
      });

    tabBody = h(
      "div",
      { class: "card-box" },
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "ESP32 Board",
          h(
            "select",
            {
              onchange: (e) => {
                project.board_id = e.target.value;
                const nb = currentBoard();
                project.variant = nb?.variants?.[0]?.id || "a";
                markDirty();
                renderModal();
                renderTopbar();
              },
            },
            espBoards.map((x) => h("option", { value: x.id, selected: x.id === project.board_id }, x.name)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Board-Variante",
          h(
            "select",
            {
              onchange: (e) => {
                project.variant = e.target.value;
                markDirty();
                renderModal();
              },
            },
            (b?.variants || [{ id: "a", name: "Standard" }]).map((v) =>
              h("option", { value: v.id, selected: v.id === project.variant }, v.name),
            ),
          ),
        ),
      ),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Verdrahtung",
          h(
            "select",
            {
              onchange: async (e) => {
                project.wiring_mode = e.target.value === "matrix" ? "matrix" : "direct";
                ensureMatrixArrays(project);
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                markDirty();
                renderAll();
                renderModal();
              },
            },
            [
              ["direct", "Direkte GPIOs (1 Pin pro Taste)"],
              ["matrix", "Schalter-Matrix (Zeilen × Spalten)"],
            ].map(([v, l]) => h("option", { value: v, selected: (project.wiring_mode || "direct") === v }, l)),
          ),
        ),
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Spalten",
            h("input", {
              type: "number",
              min: "1",
              max: "8",
              value: String(project.cols || 3),
              onchange: async (e) => {
                const cols = Math.max(1, Math.min(8, Number(e.target.value) || 3));
                rebuildControllerGrid(project, cols, Number(project.rows) || 2);
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                markDirty();
                renderAll();
                renderModal();
              },
            }),
          ),
          h(
            "label",
            { class: "field" },
            "Zeilen",
            h("input", {
              type: "number",
              min: "1",
              max: "6",
              value: String(project.rows || 2),
              onchange: async (e) => {
                const rows = Math.max(1, Math.min(6, Number(e.target.value) || 2));
                rebuildControllerGrid(project, Number(project.cols) || 3, rows);
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                markDirty();
                renderAll();
                renderModal();
              },
            }),
          ),
        ),
      ),
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("strong", {}, "Status-LEDs & Steuerelement-Pins"),
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: async () => {
              const res = await autoAssignPinsForController(project);
              project = res.controller;
              validationState = res.validation;
              markDirty();
              renderAll();
              renderModal();
              toast("Alle ESP32-Pins automatisch & konfliktfrei vergeben.");
            },
          },
          "Alle Pins automatisch vergeben",
        ),
      ),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Status-LEDs",
          h(
            "select",
            {
              onchange: (e) => {
                project.status_leds.mode = e.target.value;
                markDirty();
                renderAll();
                renderModal();
              },
            },
            [
              ["triple_ws2812", "3× RGB-LEDs (WS2812)"],
              ["triple_gpio", "3× Einzel-LEDs (3 GPIOs)"],
              ["single", "1× Status-LED"],
              ["none", "Keine Status-LED"],
            ].map(([v, l]) => h("option", { value: v, selected: project.status_leds?.mode === v }, l)),
          ),
        ),
        project.status_leds?.mode === "triple_ws2812"
          ? h(
              "label",
              { class: "field" },
              "WS2812 Data GPIO",
              h(
                "select",
                {
                  onchange: (e) => {
                    const p = e.target.value === "" ? null : Number(e.target.value);
                    project.status_leds.ws2812_pin = p;
                    project.status_led_pin = p;
                    markDirty();
                    renderAll();
                  },
                },
                pinOptions("digital_out", project.status_leds.ws2812_pin),
              ),
            )
          : project.status_leds?.mode === "single"
            ? h(
                "label",
                { class: "field" },
                "Status-LED GPIO",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      const p = e.target.value === "" ? null : Number(e.target.value);
                      if (!Array.isArray(project.status_leds.pins)) project.status_leds.pins = [p];
                      else project.status_leds.pins[0] = p;
                      project.status_led_pin = p;
                      markDirty();
                      renderAll();
                    },
                  },
                  pinOptions("digital_out", project.status_leds.pins?.[0] ?? project.status_led_pin),
                ),
              )
            : null,
      ),
      project.status_leds?.mode === "triple_gpio"
        ? h(
            "div",
            { class: "grid-2" },
            [0, 1, 2].map((idx) =>
              h(
                "label",
                { class: "field" },
                idx === 0 ? "LED 1 (Profil 1)" : idx === 1 ? "LED 2 (Profil 2)" : "LED 3 (Fehler Rot)",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      const p = e.target.value === "" ? null : Number(e.target.value);
                      if (!Array.isArray(project.status_leds.pins)) project.status_leds.pins = [4, 22, 23];
                      project.status_leds.pins[idx] = p;
                      if (idx === 0) project.status_led_pin = p;
                      markDirty();
                      renderAll();
                    },
                  },
                  pinOptions("digital_out", project.status_leds.pins?.[idx]),
                ),
              ),
            ),
          )
        : null,
      isMatrix
        ? renderMatrixPinsSection(project, pinOptions, () => {
            markDirty();
            renderAll();
            renderModal();
          })
        : null,
      h(
        "div",
        { class: "setup-grid", style: `grid-template-columns: repeat(${Math.min(3, Number(project.cols) || 3)}, minmax(0, 1fr))` },
        (project.controls || []).map((c) =>
          h(
            "div",
            { class: `setup-cell${c.kind === "encoder" ? " is-encoder" : ""}` },
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;" },
              h("strong", {}, c.label),
              h(
                "select",
                {
                  style: "width:auto; min-height:28px; padding:2px 6px; font-size:11.5px;",
                  onchange: async (e) => {
                    c.kind = e.target.value;
                    if (c.kind === "encoder") {
                      c.pin = null;
                    } else {
                      c.pin_a = null;
                      c.pin_b = null;
                      c.pin_sw = null;
                    }
                    const res = await autoAssignPinsForController(project);
                    project = res.controller;
                    validationState = res.validation;
                    markDirty();
                    renderAll();
                    renderModal();
                  },
                },
                [
                  ["button", "Taster"],
                  ["encoder", "Drehgeber"],
                ].map(([v, l]) => h("option", { value: v, selected: c.kind === v }, l)),
              ),
            ),
            c.kind === "encoder"
              ? h(
                  "div",
                  { class: "grid-2" },
                  h(
                    "label",
                    { class: "field" },
                    "CLK",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.pin_a = e.target.value === "" ? null : Number(e.target.value);
                          markDirty();
                          renderAll();
                        },
                      },
                      pinOptions("digital_in", c.pin_a),
                    ),
                  ),
                  h(
                    "label",
                    { class: "field" },
                    "DT",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.pin_b = e.target.value === "" ? null : Number(e.target.value);
                          markDirty();
                          renderAll();
                        },
                      },
                      pinOptions("digital_in", c.pin_b),
                    ),
                  ),
                  h(
                    "label",
                    { class: "field" },
                    "SW",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.pin_sw = e.target.value === "" ? null : Number(e.target.value);
                          markDirty();
                          renderAll();
                        },
                      },
                      pinOptions("digital_in", c.pin_sw),
                    ),
                  ),
                )
              : isMatrix
                ? h(
                    "div",
                    { class: "grid-2" },
                    h(
                      "label",
                      { class: "field" },
                      "Zeile (R)",
                      h(
                        "select",
                        {
                          onchange: (e) => {
                            c.matrix_row = Number(e.target.value);
                            markDirty();
                            renderAll();
                          },
                        },
                        rowOptions(c.matrix_row ?? c.row ?? 0),
                      ),
                    ),
                    h(
                      "label",
                      { class: "field" },
                      "Spalte (C)",
                      h(
                        "select",
                        {
                          onchange: (e) => {
                            c.matrix_col = Number(e.target.value);
                            markDirty();
                            renderAll();
                          },
                        },
                        colOptions(c.matrix_col ?? c.col ?? 0),
                      ),
                    ),
                  )
                : h(
                    "label",
                    { class: "field" },
                    "GPIO",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.pin = e.target.value === "" ? null : Number(e.target.value);
                          markDirty();
                          renderAll();
                        },
                      },
                      pinOptions("digital_in", c.pin),
                    ),
                  ),
          ),
        ),
      ),
    );
  } else if (hardwareTab === "leds") {
    tabBody = h(
      "div",
      { class: "card-box" },
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("strong", {}, "Direkte LED-Geräte (Bluetooth / WLAN)"),
        h(
          "div",
          { class: "row-inline" },
          h("button", { type: "button", class: "sm primary", disabled: bleScanLoading, onclick: runBleScan }, bleScanLoading ? "Scanne BLE..." : "BLE-LEDs scannen"),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () =>
                scanWebBluetoothDevice((dev) => {
                  project.direct_targets.push({
                    id: `led_${Date.now().toString(36)}`,
                    name: dev.name,
                    transport: "ble_gatt",
                    ble_mac: dev.address,
                    ble_protocol: dev.ble_protocol,
                  });
                  markDirty();
                  renderAll();
                  renderModal();
                }),
            },
            "Browser-Bluetooth",
          ),
        ),
      ),
      bleScanError ? h("div", { class: "meta-line" }, bleScanError) : null,
      bleScanResults.length
        ? h(
            "div",
            { class: "ble-scan-list" },
            bleScanResults.map((item) => {
              const exists = (project.direct_targets || []).some((t) => (t.ble_mac || "").toUpperCase() === item.address.toUpperCase());
              return h(
                "div",
                { class: `ble-scan-item${exists ? " selected" : ""}` },
                h("div", {}, h("strong", {}, item.name), h("div", { class: "meta-line mono" }, `${item.address} · ${item.plugin_label}`)),
                h(
                  "button",
                  {
                    type: "button",
                    class: exists ? "sm" : "sm primary",
                    onclick: () => {
                      if (!exists) {
                        project.direct_targets.push({
                          id: `led_${Date.now().toString(36)}`,
                          name: item.name,
                          transport: "ble_gatt",
                          ble_mac: item.address,
                          ble_protocol: item.ble_protocol,
                          ble_service_uuid: item.ble_service_uuid,
                          ble_char_uuid: item.ble_char_uuid,
                        });
                        markDirty();
                        renderAll();
                        renderModal();
                      }
                    },
                  },
                  exists ? "✓ Aktiv" : "Übernehmen",
                ),
              );
            }),
          )
        : null,
      (project.direct_targets || []).map((t, idx) =>
        h(
          "div",
          { class: "setup-cell" },
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;" },
            h("strong", {}, t.name),
            h(
              "button",
              {
                type: "button",
                class: "sm danger",
                onclick: () => {
                  project.direct_targets.splice(idx, 1);
                  markDirty();
                  renderAll();
                  renderModal();
                },
              },
              "Entfernen",
            ),
          ),
          h(
            "div",
            { class: "grid-2" },
            h(
              "label",
              { class: "field" },
              "BLE-Protokoll",
              h(
                "select",
                {
                  onchange: (e) => {
                    t.ble_protocol = e.target.value;
                    markDirty();
                  },
                },
                [
                  ["govee_h617a", "Govee H617A / H167"],
                  ["duoco_strip", "ELK-BLEDOM / duoCo Strip"],
                  ["switchbot_relay", "SwitchBot / Relais"],
                  ["generic_gatt", "Generisches BLE GATT"],
                ].map(([v, l]) => h("option", { value: v, selected: t.ble_protocol === v }, l)),
              ),
            ),
            h(
              "label",
              { class: "field" },
              "MAC-Adresse",
              h("input", {
                type: "text",
                class: "mono",
                value: t.ble_mac || "",
                placeholder: "A4:C1:38:00:11:22",
                oninput: (e) => {
                  t.ble_mac = e.target.value;
                  markDirty();
                },
              }),
            ),
          ),
        ),
      ),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => {
            project.direct_targets.push({
              id: `led_${Date.now().toString(36)}`,
              name: "Neue BLE-LED",
              transport: "ble_gatt",
              ble_mac: "",
              ble_protocol: "govee_h617a",
            });
            markDirty();
            renderAll();
            renderModal();
          },
        },
        "+ LED manuell hinzufügen",
      ),
    );
  } else {
    tabBody = h(
      "div",
      { class: "card-box" },
      h("strong", {}, "Optional: Mit SmartHome-Server verbinden"),
      h(
        "label",
        { class: "field" },
        "Server-URL",
        h("input", {
          type: "url",
          value: project.smarthome_url || "http://127.0.0.1:3000",
          oninput: (e) => {
            project.smarthome_url = e.target.value;
            markDirty();
          },
        }),
      ),
      h(
        "label",
        { class: "field" },
        "Plugin-Schlüssel",
        h("input", {
          type: "password",
          value: project.smarthome_plugin_key || "",
          oninput: (e) => {
            project.smarthome_plugin_key = e.target.value;
            markDirty();
          },
        }),
      ),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: async () => {
              const res = await api("/api/smarthome/sync", "POST", {
                url: project.smarthome_url,
                pluginKey: project.smarthome_plugin_key || "",
                controller: project,
              });
              project.plugin_connected = true;
              if (res.device_token) project.device_token = res.device_token;
              smarthomeTargets = res.targets || smarthomeTargets;
              await saveProject(true);
              toast("Mit SmartHome-Server synchronisiert.");
            },
          },
          "Verbinden & synchronisieren",
        ),
      ),
    );
  }

  setChildren(
    root,
    h(
      "div",
      { class: "setup-backdrop" },
      h(
        "div",
        { class: "setup-dialog", role: "dialog", "aria-modal": "true" },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, "Hardware-Pins & LED-Ziele"),
          h("button", { type: "button", class: "sm ghost", onclick: closeModal }, "Schließen"),
        ),
        h(
          "div",
          { class: "setup-steps" },
          [
            ["pins", "1. ESP32 & Pins"],
            ["leds", "2. BLE-LEDs & Scan"],
            ["smarthome", "3. SmartHome (Optional)"],
          ].map(([id, lbl]) =>
            h(
              "button",
              {
                type: "button",
                class: `setup-step-pill${hardwareTab === id ? " active" : ""}`,
                onclick: () => {
                  hardwareTab = id;
                  renderModal();
                },
              },
              lbl,
            ),
          ),
        ),
        h("div", { class: "setup-body" }, tabBody),
      ),
    ),
  );
}

// --- Guided Setup Wizard ("Neues Macropad einrichten") ---
function renderWizardModal(root) {
  const w = wizardState;
  if (!w) return;
  const d = w.draft;
  const b = espBoards.find((x) => x.id === d.board_id) || espBoards[0];
  const stepNames = [
    [1, "1. ESP32 & Größe"],
    [2, "2. Wo ist was & Pins"],
    [3, "3. BLE-LEDs scannen"],
    [4, "4. 2 Profile & Drehgeber"],
    [5, "5. Übernehmen & Flashen"],
  ];

  let bodyEl = null;
  if (w.step === 1) {
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "status-banner info" },
        "Hinweis: Diese App verwaltet genau ein aktives Macropad. Beim Übernehmen wird dein bisheriges Setup durch dieses neue Macropad ersetzt.",
      ),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Name",
          h("input", {
            type: "text",
            value: d.name,
            oninput: (e) => {
              d.name = e.target.value;
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "ESP32-Platine",
          h(
            "select",
            {
              onchange: async (e) => {
                d.board_id = e.target.value;
                const nb = espBoards.find((x) => x.id === d.board_id);
                d.variant = nb?.variants?.[0]?.id || "a";
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            espBoards.map((x) => h("option", { value: x.id, selected: x.id === d.board_id }, x.name)),
          ),
        ),
      ),
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Spalten",
          h("input", {
            type: "number",
            min: "1",
            max: "8",
            value: String(d.cols),
            onchange: async (e) => {
              rebuildWizardGrid(Math.max(1, Math.min(8, Number(e.target.value) || 3)), d.rows);
              await refreshWizardAutoPins();
              renderModal();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Zeilen",
          h("input", {
            type: "number",
            min: "1",
            max: "6",
            value: String(d.rows),
            onchange: async (e) => {
              rebuildWizardGrid(d.cols, Math.max(1, Math.min(6, Number(e.target.value) || 2)));
              await refreshWizardAutoPins();
              renderModal();
            },
          }),
        ),
      ),
      h(
        "label",
        { class: "field" },
        "Verdrahtung",
        h(
          "select",
          {
            onchange: async (e) => {
              d.wiring_mode = e.target.value === "matrix" ? "matrix" : "direct";
              ensureMatrixArrays(d);
              await refreshWizardAutoPins();
              renderModal();
            },
          },
          [
            ["direct", "Direkte GPIOs (1 Pin pro Taste)"],
            ["matrix", "Schalter-Matrix (Zeilen × Spalten)"],
          ].map(([v, l]) => h("option", { value: v, selected: (d.wiring_mode || "direct") === v }, l)),
        ),
      ),
    );
  } else if (w.step === 2) {
    const pins = getPinsForBoard(d.board_id, d.variant);
    const isMatrix = d.wiring_mode === "matrix";
    ensureMatrixArrays(d);
    const pinOpts = (cap, cur) => [
      h("option", { value: "", selected: cur === null || cur === undefined }, "– Kein Pin –"),
      ...pins
        .filter((p) => !cap || p.capabilities?.includes(cap))
        .map((p) => h("option", { value: String(p.gpio), selected: Number(cur) === p.gpio }, `GPIO ${p.gpio}`)),
    ];
    const wizRowOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.rows) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `R${idx}`),
      );
    const wizColOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.cols) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `C${idx}`),
      );

    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("div", { class: "meta-line" }, "Lege fest, wo Taster, Drehgeber oder Profil-/Modus-Taste sitzen. Alle Pins werden automatisch vergeben."),
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: async () => {
              await refreshWizardAutoPins();
              renderModal();
            },
          },
          "Pins automatisch zuweisen",
        ),
      ),
      isMatrix
        ? renderMatrixPinsSection(d, pinOpts, async () => {
            w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
            renderModal();
          })
        : null,
      h(
        "div",
        { class: "setup-grid", style: `grid-template-columns: repeat(${d.cols}, minmax(0, 1fr))` },
        (d.controls || []).map((c) => {
          const role =
            c.kind === "encoder"
              ? "encoder"
              : c.bindings?.some((x) => x.action === "next_profile")
                ? "profile"
                : c.bindings?.some((x) => x.action === "cycle_mode")
                  ? "mode"
                  : "button";
          return h(
            "div",
            { class: `setup-cell${role === "encoder" ? " is-encoder" : role === "profile" ? " is-profile" : ""}` },
            h(
              "select",
              {
                onchange: async (e) => {
                  const v = e.target.value;
                  if (v === "encoder") {
                    c.kind = "encoder";
                    c.label = "Drehgeber";
                    c.pin = null;
                    c.bindings = [];
                  } else if (v === "profile") {
                    c.kind = "button";
                    c.label = "Profil 1/2";
                    c.pin_a = null;
                    c.pin_b = null;
                    c.pin_sw = null;
                    c.bindings = [{ id: `bp_${c.id}`, trigger: "click", action: "next_profile", target_kind: "profile" }];
                  } else if (v === "mode") {
                    c.kind = "button";
                    c.label = "Hell ↔ Farbe";
                    c.pin_a = null;
                    c.pin_b = null;
                    c.pin_sw = null;
                    c.bindings = [{ id: `bm_${c.id}`, trigger: "click", action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led" }];
                  } else {
                    c.kind = "button";
                    c.pin_a = null;
                    c.pin_b = null;
                    c.pin_sw = null;
                    c.bindings = [];
                  }
                  await refreshWizardAutoPins();
                  renderModal();
                },
              },
              [
                ["button", "Taster"],
                ["encoder", "Drehgeber"],
                ["mode", "Taste: Hell ↔ Farbe"],
                ["profile", "Taste: Profil 1/2"],
              ].map(([v, l]) => h("option", { value: v, selected: role === v }, l)),
            ),
            c.kind === "encoder"
              ? h(
                  "div",
                  { class: "row-inline" },
                  h(
                    "select",
                    {
                      "aria-label": "CLK",
                      onchange: async (e) => {
                        c.pin_a = e.target.value === "" ? null : Number(e.target.value);
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                        renderModal();
                      },
                    },
                    pinOpts("digital_in", c.pin_a),
                  ),
                  h(
                    "select",
                    {
                      "aria-label": "DT",
                      onchange: async (e) => {
                        c.pin_b = e.target.value === "" ? null : Number(e.target.value);
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                        renderModal();
                      },
                    },
                    pinOpts("digital_in", c.pin_b),
                  ),
                  h(
                    "select",
                    {
                      "aria-label": "SW",
                      onchange: async (e) => {
                        c.pin_sw = e.target.value === "" ? null : Number(e.target.value);
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                        renderModal();
                      },
                    },
                    pinOpts("digital_in", c.pin_sw),
                  ),
                )
              : isMatrix
                ? h(
                    "div",
                    { class: "grid-2" },
                    h(
                      "select",
                      {
                        "aria-label": "Matrix-Zeile",
                        onchange: async (e) => {
                          c.matrix_row = Number(e.target.value);
                          w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                          renderModal();
                        },
                      },
                      wizRowOpts(c.matrix_row ?? c.row ?? 0),
                    ),
                    h(
                      "select",
                      {
                        "aria-label": "Matrix-Spalte",
                        onchange: async (e) => {
                          c.matrix_col = Number(e.target.value);
                          w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                          renderModal();
                        },
                      },
                      wizColOpts(c.matrix_col ?? c.col ?? 0),
                    ),
                  )
                : h(
                    "select",
                    {
                      onchange: async (e) => {
                        c.pin = e.target.value === "" ? null : Number(e.target.value);
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                        renderModal();
                      },
                    },
                    pinOpts("digital_in", c.pin),
                  ),
          );
        }),
      ),
      w.validation.valid
        ? h("div", { class: "status-banner ok" }, `Alle Pins gültig & konfliktfrei (${w.validation.usedPins?.length || 0} GPIOs).`)
        : h("div", { class: "status-banner err" }, w.validation.errors?.[0] || "Bitte offene Pins vergeben."),
    );
  } else if (w.step === 3) {
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("div", { class: "meta-line" }, "Scanne deine BLE-LED-Streifen. Nur passende Treiber landen auf dem ESP32."),
        h(
          "div",
          { class: "row-inline" },
          h("button", { type: "button", class: "sm primary", disabled: bleScanLoading, onclick: runBleScan }, bleScanLoading ? "Scanne..." : "BLE-LEDs scannen"),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () =>
                scanWebBluetoothDevice((dev) => {
                  d.direct_targets.push({
                    id: `led_${Date.now().toString(36)}`,
                    name: dev.name,
                    transport: "ble_gatt",
                    ble_mac: dev.address,
                    ble_protocol: dev.ble_protocol,
                  });
                  renderModal();
                }),
            },
            "Browser-Bluetooth",
          ),
        ),
      ),
      bleScanError ? h("div", { class: "meta-line" }, bleScanError) : null,
      bleScanResults.length
        ? h(
            "div",
            { class: "ble-scan-list" },
            bleScanResults.map((item) => {
              const exists = d.direct_targets.some((t) => (t.ble_mac || "").toUpperCase() === item.address.toUpperCase());
              return h(
                "div",
                { class: `ble-scan-item${exists ? " selected" : ""}` },
                h("div", {}, h("strong", {}, item.name), h("div", { class: "meta-line mono" }, `${item.address} · ${item.plugin_label}`)),
                h(
                  "button",
                  {
                    type: "button",
                    class: exists ? "sm" : "sm primary",
                    onclick: () => {
                      if (!exists) {
                        d.direct_targets.push({
                          id: `led_${Date.now().toString(36)}`,
                          name: item.name,
                          transport: "ble_gatt",
                          ble_mac: item.address,
                          ble_protocol: item.ble_protocol,
                          ble_service_uuid: item.ble_service_uuid,
                          ble_char_uuid: item.ble_char_uuid,
                        });
                      }
                      renderModal();
                    },
                  },
                  exists ? "✓ Ausgewählt" : "Auswählen",
                ),
              );
            }),
          )
        : null,
      h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, `Ausgewählte LEDs (${d.direct_targets.length})`),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                d.direct_targets.push({
                  id: `led_${Date.now().toString(36)}`,
                  name: "Govee H617A",
                  transport: "ble_gatt",
                  ble_mac: "",
                  ble_protocol: "govee_h617a",
                });
                renderModal();
              },
            },
            "+ Manuell hinzufügen",
          ),
        ),
        d.direct_targets.map((t, idx) =>
          h(
            "div",
            { class: "grid-2" },
            h("input", {
              type: "text",
              value: t.name,
              oninput: (e) => {
                t.name = e.target.value;
              },
            }),
            h(
              "div",
              { class: "row-inline" },
              h(
                "select",
                {
                  onchange: (e) => {
                    t.ble_protocol = e.target.value;
                  },
                },
                [
                  ["govee_h617a", "Govee H617A / H167"],
                  ["duoco_strip", "ELK-BLEDOM / duoCo"],
                  ["switchbot_relay", "SwitchBot"],
                  ["generic_gatt", "Generisch"],
                ].map(([v, l]) => h("option", { value: v, selected: t.ble_protocol === v }, l)),
              ),
              h("input", {
                type: "text",
                class: "mono",
                placeholder: "MAC A4:C1:38:...",
                value: t.ble_mac || "",
                oninput: (e) => {
                  t.ble_mac = e.target.value;
                },
              }),
              h(
                "button",
                {
                  type: "button",
                  class: "sm danger",
                  onclick: () => {
                    d.direct_targets.splice(idx, 1);
                    renderModal();
                  },
                },
                "×",
              ),
            ),
          ),
        ),
      ),
    );
  } else if (w.step === 4) {
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "grid-2" },
        h(
          "div",
          { class: "card-box" },
          h("strong", {}, "Profil 1 · LED & Geräte"),
          h("p", { class: "meta-line" }, "Steuert deine ausgewählten LEDs direkt über den ESP32."),
          h(
            "label",
            { class: "field" },
            "Drehgeber in Profil 1",
            h(
              "select",
              {
                onchange: (e) => {
                  w.encoderLedPreset = e.target.value;
                },
              },
              [
                ["bright_color_toggle", "Drücken: Helligkeit ↔ Farbe wechseln · Drehen: Ändern"],
                ["bright_toggle", "Drücken: LED An/Aus · Drehen: Helligkeit"],
              ].map(([v, l]) => h("option", { value: v, selected: w.encoderLedPreset === v }, l)),
            ),
          ),
        ),
        h(
          "div",
          { class: "card-box" },
          h("strong", {}, "Profil 2 · Normales Macropad"),
          h("p", { class: "meta-line" }, "Sendet klassische USB-Hotkeys & Medien-Steuerung an den PC."),
          h(
            "label",
            { class: "field" },
            "Drehgeber in Profil 2",
            h(
              "select",
              {
                onchange: (e) => {
                  w.encoderMacroPreset = e.target.value;
                },
              },
              [
                ["volume", "Lautstärke (+ / − / Stumm)"],
                ["media", "Medien (Nächster / Zurück / Play-Pause)"],
              ].map(([v, l]) => h("option", { value: v, selected: w.encoderMacroPreset === v }, l)),
            ),
          ),
        ),
      ),
    );
  } else {
    let wizPortSel = null;
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "status-banner ok" },
        `Bereit! ${d.name} (${b?.name || d.board_id}) · 2 Standard-Profile · ${d.direct_targets.length} LED-Ziel(e).`,
      ),
      h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, "Optional: Gleich auf den ESP32 flashen"),
          h("button", { type: "button", class: "sm", onclick: refreshSerialPorts }, "USB-Ports suchen"),
        ),
        (() => {
          wizPortSel = h(
            "select",
            {},
            serialPorts.length
              ? serialPorts.map((p) => h("option", { value: p.address }, `${p.address} – ${p.name}`))
              : [h("option", { value: "" }, "Kein USB-Port gewählt")],
          );
          return wizPortSel;
        })(),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              disabled: flashRunning,
              onclick: async () => {
                const chosen = wizPortSel?.value || "";
                if (!chosen) {
                  toast("Bitte USB-Port auswählen.");
                  return;
                }
                applyWizardDefaultsToDraft();
                flashRunning = true;
                flashErrorText = "";
                flashLogText = "Richte ESP32-Flasher ein & übertrage Firmware...";
                renderModal();
                try {
                  const res = await api(`/api/macropads/${encodeURIComponent(d.id)}/upload`, "POST", {
                    controller: d,
                    port: chosen,
                    auto_install: true,
                  });
                  flashLogText = res.log || "ESP32 erfolgreich geflasht!";
                  toast("ESP32 erfolgreich geflasht!");
                } catch (err) {
                  flashErrorText = err.message;
                  flashLogText = err.data?.raw_log || err.message;
                } finally {
                  flashRunning = false;
                  renderModal();
                }
              },
            },
            flashRunning ? "Flashe..." : "Jetzt auf ESP32 flashen",
          ),
        ),
        flashErrorText ? h("div", { class: "status-banner err" }, flashErrorText) : null,
        flashLogText ? h("pre", { class: "flash-log" }, flashLogText) : null,
      ),
    );
  }

  const footEl = h(
    "div",
    { class: "setup-foot" },
    h(
      "button",
      {
        type: "button",
        class: "sm",
        disabled: w.step === 1,
        onclick: () => {
          w.step = Math.max(1, w.step - 1);
          renderModal();
        },
      },
      "Zurück",
    ),
    w.step < 5
      ? h(
          "button",
          {
            type: "button",
            class: "sm primary",
            disabled: w.step === 2 && !w.validation.valid,
            onclick: () => {
              if (w.step === 4) applyWizardDefaultsToDraft();
              w.step += 1;
              renderModal();
            },
          },
          "Weiter",
        )
      : h(
          "button",
          {
            type: "button",
            class: "primary",
            onclick: async () => {
              applyWizardDefaultsToDraft();
              const replaced = await api("/api/macropads/replace", "POST", w.draft);
              project = replaced;
              ensureDefaultProfiles(project);
              selectedControlId = project.controls?.[0]?.id || null;
              dirty = false;
              $("#dirtyHint").hidden = true;
              closeModal();
              await refreshValidation();
              renderAll();
              toast("Neues Macropad übernommen (altes Setup ersetzt).");
            },
          },
          "Fertigstellen & altes Setup ersetzen",
        ),
  );

  setChildren(
    root,
    h(
      "div",
      { class: "setup-backdrop" },
      h(
        "div",
        { class: "setup-dialog", role: "dialog", "aria-modal": "true" },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, "Neues Macropad einrichten (ESP32)"),
          h("button", { type: "button", class: "sm ghost", onclick: closeModal }, "Abbrechen"),
        ),
        h(
          "div",
          { class: "setup-steps" },
          stepNames.map(([num, lbl]) =>
            h(
              "span",
              { class: `setup-step-pill${w.step === num ? " active" : w.step > num ? " done" : ""}` },
              lbl,
            ),
          ),
        ),
        bodyEl,
        footEl,
      ),
    ),
  );
}

function renderAll() {
  renderTopbar();
  renderStatusLedBezel();
  renderPadGrid();
  renderValidationStrip();
  renderInspector();
}

// --- Static Wireups ---
$("#projNameInput").addEventListener("input", (e) => {
  if (!project) return;
  project.name = e.target.value;
  markDirty();
});
$("#hardwareBtn").addEventListener("click", () => openHardwareModal("pins"));
$("#openWizardBtn").addEventListener("click", () => openSetupWizard());
$("#flashBtn").addEventListener("click", () => openFlashModal());
$("#saveProjectBtn").addEventListener("click", () => saveProject(false));
$("#themeToggleBtn").addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
$("#exitAppBtn").addEventListener("click", async () => {
  try {
    await api("/api/app/shutdown", "POST");
  } catch {
    // closing
  }
  setChildren(
    document.body,
    h(
      "main",
      { class: "app-closed-screen" },
      h("div", {}, h("h2", {}, "Macropad Studio beendet"), h("p", {}, "Du kannst dieses Fenster jetzt schließen.")),
    ),
  );
});

async function init() {
  const [health, boards, list] = await Promise.all([
    api("/api/health").catch(() => ({ desktop: false })),
    api("/api/boards"),
    api("/api/macropads"),
  ]);
  isDesktopMode = Boolean(health.desktop);
  $("#exitAppBtn").hidden = !isDesktopMode;

  allBoards = boards;
  espBoards = boards.filter((b) => String(b.chip || "").toLowerCase().startsWith("esp32"));
  if (!espBoards.length) espBoards = boards;

  if (!list.length) {
    project = await api("/api/macropads", "POST", {
      name: "Mein ESP32 Macropad",
      board_id: espBoards[0]?.id || "esp32-devkit-30",
      cols: 3,
      rows: 2,
    });
  } else {
    project = list[0];
  }
  ensureDefaultProfiles(project);
  if (!espBoards.some((b) => b.id === project.board_id)) {
    project.board_id = espBoards[0]?.id || project.board_id;
  }
  selectedControlId = project.controls?.[0]?.id || null;
  await refreshValidation();
  renderAll();
}

init().catch((err) => toast(err.message));
