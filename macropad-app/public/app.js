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
  toastTimer = setTimeout(() => t.classList.remove("show"), 3400);
}

function formatStudioError(rawMsg, status = 0) {
  const msg = String(rawMsg || "").trim();
  if (!msg || msg === "Failed to fetch" || msg === "Load failed" || msg === "NetworkError when attempting to fetch resource.") {
    return "Keine Verbindung zum Macropad-Dienst. Bitte prüfen, ob Macropad Studio läuft, und erneut versuchen.";
  }
  if (/unbekannt|unknown error/i.test(msg)) {
    return status ? `Aktion fehlgeschlagen (Status ${status}). Bitte Eingaben prüfen und erneut versuchen.` : "Aktion konnte nicht ausgeführt werden. Bitte Eingaben prüfen und erneut versuchen.";
  }
  return msg;
}

async function api(url, method = "GET", body, extraOpts = null) {
  const opts = { method, headers: {}, ...(extraOpts || {}) };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  let r;
  try {
    r = await fetch(url, opts);
  } catch (netErr) {
    const err = new Error(formatStudioError(netErr?.message, 0));
    err.status = 0;
    throw err;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(formatStudioError(data.detail || data.message || r.statusText, r.status));
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

const HOTKEY_MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"]);

const HOTKEY_SPECIAL_KEY_MAP = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Esc",
  " ": "Space",
  Spacebar: "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Insert: "Insert",
};

function formatHotkeyModifierPreview(e) {
  const mods = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.shiftKey) mods.push("Shift");
  if (e.altKey) mods.push("Alt");
  if (e.metaKey) mods.push("Win");
  return mods;
}

function normalizeHotkeyFromKeyboardEvent(e) {
  const key = String(e.key || "");
  if (!key || HOTKEY_MODIFIER_KEYS.has(key) || key === "Unidentified") return null;

  const mods = formatHotkeyModifierPreview(e);
  let main = "";
  const code = String(e.code || "");

  if (HOTKEY_SPECIAL_KEY_MAP[key]) {
    main = HOTKEY_SPECIAL_KEY_MAP[key];
  } else if (code === "Space") {
    main = "Space";
  } else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    main = key.toUpperCase();
  } else if (/^Digit[0-9]$/.test(code) && (mods.length > 0 || e.shiftKey)) {
    main = code.slice(5);
  } else if (/^Numpad[0-9]$/.test(code)) {
    main = code.slice(6);
  } else if (/^[a-zA-Z]$/.test(key)) {
    main = key.toUpperCase();
  } else if ((key === "Dead" || key.length > 1) && /^Key[A-Z]$/.test(code)) {
    main = code.slice(3);
  } else if ((key === "Dead" || key.length > 1) && /^Digit[0-9]$/.test(code)) {
    main = code.slice(5);
  } else if (key.length === 1) {
    main = key.toUpperCase();
  } else {
    return null;
  }

  return [...mods, main];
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
    macro: '<path d="M4 17l6-6-6-6"/><path d="M12 19h8"/>',
    home: '<path d="M3 10l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
    key: '<rect x="4" y="4" width="16" height="16" rx="3"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
    eye: '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>',
  };
  el.innerHTML = paths[kind] || paths.key;
  return el;
}

function createPasswordField({ value = "", placeholder = "", ariaLabel = "Passwort", showLabel = "Passwort anzeigen", hideLabel = "Passwort verbergen", oninput }) {
  const input = h("input", {
    type: "password",
    value,
    placeholder,
    "aria-label": ariaLabel,
    oninput,
  });
  const btn = h(
    "button",
    {
      type: "button",
      class: "pw-toggle",
      "aria-label": showLabel,
      "aria-pressed": "false",
      title: showLabel,
    },
    svgIcon("eye", 17),
  );
  btn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.setAttribute("aria-pressed", showing ? "false" : "true");
    btn.setAttribute("aria-label", showing ? showLabel : hideLabel);
    btn.title = showing ? showLabel : hideLabel;
    btn.replaceChildren(svgIcon(showing ? "eye" : "eyeOff", 17));
  });
  return h("div", { class: "pw-wrap" }, input, btn);
}

// --- Constants & Metadata ---
const BUTTON_TRIGGERS = [
  ["click", "Einzelklick"],
  ["double_click", "Doppelklick"],
  ["triple_click", "Dreifachklick"],
  ["short_press", "Kurzer Tastendruck (nur wenn kein Halten)"],
  ["long_press", "Langer Tastendruck (Gedrückt halten)"],
  ["hold_repeat", "Wiederholen beim Halten"],
  ["press", "Sofort beim Drücken"],
  ["release", "Beim Loslassen"],
  ["chord", "Tastenkombination (Multi-Taste)"],
];

const ENCODER_TRIGGERS = [
  ["cw", "Rechts drehen (CW)"],
  ["ccw", "Links drehen (CCW)"],
  ["enc_press", "Drücken · Einzelklick"],
  ["enc_double", "Drücken · Doppelklick"],
  ["enc_triple", "Drücken · Dreifachklick"],
  ["enc_long", "Drücken · Gedrückt halten"],
  ["enc_hold_repeat", "Drücken · Wiederholen beim Halten"],
  ["enc_release", "Drücken · Loslassen"],
];

const ENCODER_FUNCTION_GROUPS = [
  {
    label: "PC-Funktionen (Lokal / Hintergrund-Service / USB-HID)",
    items: [
      ["pc_volume", "PC-Systemlautstärke (Lauter / Leiser)"],
      ["app_volume", "Einzelne App-Lautstärke (z. B. Spotify, Discord)"],
      ["pc_media", "PC-Mediensteuerung (Nächster / Vorheriger Titel)"],
      ["pc_scroll", "PC-Navigation / Scroll / Zoom"],
      ["pc_hotkey", "Benutzerdefinierte Tastenkombination (CW / CCW)"],
    ],
  },
  {
    label: "SmartHome-Geräte (per Server)",
    items: [
      ["smarthome_brightness", "SmartHome-Lampe · Helligkeit (%)"],
      ["smarthome_temp", "SmartHome-Thermostat · Temperatur (°C)"],
      ["smarthome_volume", "SmartHome-Gerät · Lautstärke (%)"],
      ["smarthome_hue", "SmartHome-Lampe · Farbton (0–360°)"],
      ["smarthome_white", "SmartHome-Lampe · Weiß-Anteil (%)"],
      ["smarthome_speed", "SmartHome-Lüfter · Drehzahl (%)"],
      ["smarthome_position", "SmartHome-Rollladen · Position (%)"],
    ],
  },
  {
    label: "Direkt-LEDs (BLE / GPIO / NeoPixel ohne Server)",
    items: [
      ["direct_led_brightness", "Direkt-LED · Helligkeit (%)"],
      ["direct_led_hue", "Direkt-LED · Farbton (0–360°)"],
      ["direct_led_white", "Direkt-LED · Weiß-Anteil (%)"],
    ],
  },
  {
    label: "Erweitert",
    items: [["variable", "Variable / Zähler steuern"]],
  },
];

const ENCODER_SCROLL_MODES = [
  ["arrows_ud", "Hoch / Runter (Pfeiltasten ↑ / ↓)"],
  ["arrows_lr", "Links / Rechts (Pfeiltasten ← / →)"],
  ["zoom", "Zoom rein / raus (Strg + / Strg −)"],
  ["page_ud", "Seite hoch / runter (Bild ↑ / Bild ↓)"],
  ["tabs", "Tabs wechseln (Strg+Tab / Strg+Umschalt+Tab)"],
  ["undo_redo", "Rückgängig / Wiederholen (Strg+Z / Strg+Umschalt+Z)"],
];

const ENCODER_PRESS_LABELS = {
  none: "Keine automatische Druck-Aktion (separat regelbar)",
  mute: "Stumm schalten (Mute)",
  play_pause: "Play / Pause",
  toggle: "Ziel Ein / Aus schalten",
  reset: "Auf Standardwert zurücksetzen",
  hotkey: "Tastenkombination senden",
  next_profile: "Nächstes Geräte-Profil",
};

function encoderFnDefaults(fn) {
  switch (fn) {
    case "pc_volume":
      return { target_kind: "hid", step: 2, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "mute" };
    case "app_volume":
      return { target_kind: "hid", app_name: "", step: 5, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "mute" };
    case "pc_media":
      return { target_kind: "hid", step: 1, min: 0, max: 100, bounds: "clamp", press_action: "play_pause" };
    case "pc_scroll":
      return { target_kind: "hid", step: 1, scroll_mode: "arrows_ud", press_action: "none" };
    case "pc_hotkey":
      return { target_kind: "hid", step: 1, cw_keys: ["RIGHT"], ccw_keys: ["LEFT"], press_keys: ["ENTER"], press_action: "none" };
    case "smarthome_brightness":
      return { target_kind: "smarthome", step: 8, min: 0, max: 100, bounds: "clamp", reset_value: 80, press_action: "toggle" };
    case "smarthome_temp":
      return { target_kind: "smarthome", step: 0.5, min: 15, max: 30, bounds: "clamp", reset_value: 21, press_action: "toggle" };
    case "smarthome_volume":
      return { target_kind: "smarthome", step: 5, min: 0, max: 100, bounds: "clamp", reset_value: 40, press_action: "mute" };
    case "smarthome_hue":
      return { target_kind: "smarthome", step: 18, min: 0, max: 360, bounds: "wrap", reset_value: 0, press_action: "toggle" };
    case "smarthome_white":
      return { target_kind: "smarthome", step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "smarthome_speed":
      return { target_kind: "smarthome", step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "smarthome_position":
      return { target_kind: "smarthome", step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "direct_led_brightness":
      return { target_kind: "direct_led", step: 8, min: 0, max: 100, bounds: "clamp", reset_value: 80, press_action: "toggle" };
    case "direct_led_hue":
      return { target_kind: "direct_led", step: 18, min: 0, max: 360, bounds: "wrap", reset_value: 0, press_action: "toggle" };
    case "direct_led_white":
      return { target_kind: "direct_led", step: 10, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "toggle" };
    case "variable":
      return { target_kind: "variable", step: 1, min: 0, max: 100, bounds: "clamp", reset_value: 0, press_action: "reset" };
    default:
      return { target_kind: "hid", step: 2, min: 0, max: 100, bounds: "clamp", reset_value: 50, press_action: "mute" };
  }
}

function pickCompatibleSmartHomeBundleId(fn) {
  const bundles = smarthomeTargets?.bundles || [];
  if (!bundles.length) return null;
  let match = null;
  if (fn === "smarthome_temp") match = bundles.find((b) => b.type === "thermostat");
  else if (fn === "smarthome_speed") match = bundles.find((b) => b.type === "fan");
  else if (fn === "smarthome_position") match = bundles.find((b) => b.type === "cover");
  else if (fn === "smarthome_hue") match = bundles.find((b) => b.type === "rgb" || b.type === "rgbw");
  else if (fn === "smarthome_white") match = bundles.find((b) => b.type === "rgbw");
  else if (fn === "smarthome_brightness") match = bundles.find((b) => ["dimmer", "rgb", "rgbw"].includes(b.type));
  return (match || bundles[0]).id;
}

function createDefaultEncoderConfig(prof) {
  const hasBundles = (smarthomeTargets?.bundles || []).length > 0 && project?.plugin_connected;
  const hasDirect = (project?.direct_targets || []).length > 0;
  const fn = prof?.mode === "macro" ? "pc_volume" : hasBundles ? "smarthome_brightness" : hasDirect ? "direct_led_brightness" : "pc_volume";
  const defs = encoderFnDefaults(fn);
  return {
    fn,
    bundle_id: fn.startsWith("smarthome_") ? pickCompatibleSmartHomeBundleId(fn) : null,
    direct_target_id: fn.startsWith("direct_led_") ? (defaultDirectTargetId() || null) : null,
    step: defs.step,
    min: defs.min,
    max: defs.max,
    bounds: defs.bounds || "clamp",
    reset_value: defs.reset_value,
    scroll_mode: defs.scroll_mode || "arrows_ud",
    cw_keys: defs.cw_keys,
    ccw_keys: defs.ccw_keys,
    press_keys: defs.press_keys,
    press_action: defs.press_action || "none",
  };
}

const ACTION_GROUPS = [
  {
    label: "Drehgeber-Funktion (Zentral · je Profil konfigurierbar)",
    encoderOnly: true,
    items: [["encoder:encoder_function", "Drehgeber-Funktion (PC-Lautstärke / SmartHome / LED / Custom)"]],
  },
  {
    label: "Direkt-LED / BLE / PWM / WLAN",
    items: [
      ["direct_led:toggle", "LED Ein / Aus (Toggle)"],
      ["direct_led:turn_on", "LED Einschalten (+ opt. Helligkeit)"],
      ["direct_led:turn_off", "LED Ausschalten"],
      ["direct_led:set_color", "Bestimmte Farbe setzen"],
      ["direct_led:step_brightness", "Helligkeit erhöhen / verringern"],
      ["direct_led:step_hue", "Farbton drehen (± Grad)"],
      ["direct_led:step_white", "Weiß-Anteil anpassen (± %)"],
      ["direct_led:value_change", "Flexible Wertänderung (Min/Max/Step/Bounds)"],
      ["direct_led:cycle_mode", "Drehgeber-Modus wechseln (Hell ↔ Farbe ↔ Weiß)"],
      ["direct_led:mode_step", "Drehgeber-Modus-Schritt ausführen"],
      ["direct_led:cycle_target", "Aktive LED wechseln (LED 1 / LED 2 / Alle)"],
      ["direct_led:select_target", "Bestimmte LED / Alle LEDs auswählen"],
      ["ble:ble_command", "Benutzerdefinierter BLE-GATT Hex-Befehl"],
    ],
  },
  {
    label: "SmartHome-Server (Plugin erforderlich)",
    items: [
      ["smarthome:toggle", "SmartHome-Gerät Ein / Aus"],
      ["smarthome:turn_on", "SmartHome-Gerät Einschalten"],
      ["smarthome:turn_off", "SmartHome-Gerät Ausschalten"],
      ["smarthome:set_color", "SmartHome-Gerät Farbe setzen"],
      ["smarthome:step_brightness", "SmartHome-Gerät Helligkeit ±"],
      ["smarthome:step_hue", "SmartHome-Gerät Farbton ±"],
      ["smarthome:value_change", "SmartHome Wertänderung (Min/Max/Step/Bounds)"],
      ["smarthome:set_bundle", "SmartHome-Gerät Wert (JSON) setzen"],
      ["smarthome:cycle_target", "Aktives SmartHome-Licht wechseln (+ Alle)"],
      ["smarthome:select_target", "Bestimmtes SmartHome-Licht / Alle wählen"],
      ["smarthome:group_toggle", "SmartHome-Gruppe Ein / Aus"],
      ["smarthome:group_brightness", "SmartHome-Gruppe Helligkeit ±"],
      ["smarthome:scene", "SmartHome-Szene (mehrere Geräte)"],
    ],
  },
  {
    label: "Tastatur, Medien & Hintergrund-Service",
    items: [
      ["hid:hotkey", "Tastenkombination (Hotkey)"],
      ["hid:text", "Textbaustein tippen"],
      ["hid:media", "Medientaste (Play / Vol / Mute)"],
      ["hid:app_volume", "App-Lautstärke steuern (Spotify / Discord / …)"],
    ],
  },
  {
    label: "Flows, Makros, Variablen & Timer",
    items: [
      ["system:flow", "Visueller Flow (Verzweigungen, Schleifen, Parallel, Fehler)"],
      ["system:sequence", "Sequenz / Makro (mehrere Schritte + Pausen)"],
      ["system:multi_toggle", "Mehrstufen-Toggle (Zustände durchschalten)"],
      ["variable:variable_set", "Variable setzen / zählen / umschalten"],
      ["variable:value_change", "Variablen-Wert schrittweise ändern"],
      ["variable:timer_control", "Timer starten / stoppen / zurücksetzen"],
      ["system:toggle_flag", "Zustands-Merker (Flag 1–8) umschalten/setzen"],
      ["system:stop_repeat", "Wiederholungen/Timer stoppen (ideal bei Loslassen)"],
    ],
  },
  {
    label: "Ebenen, LED-Gruppen & Effekte",
    items: [
      ["layer:layer_switch", "Ebene aktivieren (Umschalten)"],
      ["layer:layer_toggle", "Ebene ein-/ausschalten (Toggle)"],
      ["layer:layer_hold", "Momentane Ebene aktivieren (Hold)"],
      ["layer:layer_pop", "Momentane Ebene deaktivieren (Release)"],
      ["led_group:led_group_set", "LED-Gruppe schalten / einfärben"],
      ["led_group:led_effect_start", "LED-Effekt starten (Pulse / Rainbow / Chase)"],
      ["led_group:led_effect_stop", "LED-Effekt stoppen"],
    ],
  },
  {
    label: "Geräte-Profil, Multi-Pad & Desktop-System",
    items: [
      ["profile:next_profile", "Nächstes Geräte-Profil auf ESP32"],
      ["profile:set_profile", "Bestimmtes Geräte-Profil auf ESP32 wählen"],
      ["system:cross_pad_action", "Anderes Macropad / Cross-Controller steuern"],
      ["system:open_program", "Sichere Desktop-Aktion (Taschenrechner / Editor / Ordner)"],
      ["system:led_feedback", "Status-LED Bestätigung (Grün)"],
      ["system:esp_restart", "ESP32 neu starten"],
    ],
  },
];

const BUILTIN_TEMPLATES = [
  {
    id: "tpl_led_full",
    kind: "button",
    name: "Taste: Klick Ein · Doppel Aus · Halten Dimmen · Loslassen Stopp",
    rules: (tgtId) => [
      { trigger: "click", action: "turn_on", target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "double_click", action: "turn_off", target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "hold_repeat", action: "step_brightness", step: 10, hold_ms: 450, repeat_ms: 180, target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "release", action: "stop_repeat", target_kind: "system" },
    ],
  },
  {
    id: "tpl_dimmer_levels",
    kind: "button",
    name: "Dimmer-Zyklus (25% → 65% → 100% → Aus)",
    rules: (tgtId) => [
      {
        trigger: "click",
        action: "multi_toggle",
        target_kind: "system",
        sequence_steps: [
          { action: "turn_on", target_kind: "direct_led", direct_target_id: tgtId, brightness: 25, delay_ms: 0 },
          { action: "turn_on", target_kind: "direct_led", direct_target_id: tgtId, brightness: 65, delay_ms: 0 },
          { action: "turn_on", target_kind: "direct_led", direct_target_id: tgtId, brightness: 100, delay_ms: 0 },
          { action: "turn_off", target_kind: "direct_led", direct_target_id: tgtId, delay_ms: 0 },
        ],
      },
    ],
  },
  {
    id: "tpl_color_cycle",
    kind: "button",
    name: "Farb-Wechsel (Warmweiß → Tageslicht → Blau → Aus)",
    rules: (tgtId) => [
      {
        trigger: "click",
        action: "multi_toggle",
        target_kind: "system",
        sequence_steps: [
          { action: "set_color", target_kind: "direct_led", direct_target_id: tgtId, color: "#ff9b3d", brightness: 85, delay_ms: 0 },
          { action: "set_color", target_kind: "direct_led", direct_target_id: tgtId, color: "#f8fafc", brightness: 100, delay_ms: 0 },
          { action: "set_color", target_kind: "direct_led", direct_target_id: tgtId, color: "#3b82f6", brightness: 70, delay_ms: 0 },
          { action: "turn_off", target_kind: "direct_led", direct_target_id: tgtId, delay_ms: 0 },
        ],
      },
    ],
  },
  {
    id: "tpl_conf_macro",
    kind: "button",
    name: "Konferenz-Makro (Klick: Mikro Stumm · Doppel: Kamera)",
    rules: () => [
      { trigger: "click", action: "hotkey", target_kind: "hid", keys: ["Ctrl", "Shift", "M"] },
      { trigger: "double_click", action: "hotkey", target_kind: "hid", keys: ["Ctrl", "Shift", "O"] },
    ],
  },
  {
    id: "tpl_enc_led_mode",
    kind: "encoder",
    name: "Drehgeber: Drehen = Modus-Schritt · Druck = Helligkeit ↔ Farbe · Doppel = An/Aus",
    rules: (tgtId) => [
      { trigger: "cw", action: "mode_step", step: 15, target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "ccw", action: "mode_step", step: -15, target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue", "white"], target_kind: "direct_led", direct_target_id: tgtId },
      { trigger: "enc_double", action: "toggle", target_kind: "direct_led", direct_target_id: tgtId },
    ],
  },
  {
    id: "tpl_enc_selected_led",
    kind: "encoder",
    name: "Drehgeber: Steuert „Aktive LED-Auswahl“ (Drehen = Hell/Farbe · Druck = Modus · Doppel = LED wechseln)",
    rules: () => [
      { trigger: "cw", action: "mode_step", step: 15, target_kind: "direct_led", direct_target_id: "__selected__" },
      { trigger: "ccw", action: "mode_step", step: -15, target_kind: "direct_led", direct_target_id: "__selected__" },
      { trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue", "white"], target_kind: "direct_led" },
      { trigger: "enc_double", action: "cycle_target", target_kind: "direct_led", include_all_target: true },
    ],
  },
  {
    id: "tpl_cycle_target",
    kind: "button",
    name: "Taste: Aktive LED wechseln (LED 1 → LED 2 → Alle LEDs)",
    rules: () => [
      { trigger: "click", action: "cycle_target", target_kind: "direct_led", include_all_target: true, step: 1 },
      { trigger: "double_click", action: "select_target", target_kind: "direct_led", direct_target_id: "__all__" },
    ],
  },
  {
    id: "tpl_enc_central_fn",
    kind: "encoder",
    name: "Drehgeber: Zentrale Funktion (PC-Lautstärke / SmartHome-Gerät / LED pro Profil)",
    rules: () => [
      {
        trigger: "cw",
        action: "encoder_function",
        target_kind: "hid",
        encoder_config: createDefaultEncoderConfig(project?.profiles?.[activeProfileIndex()]),
      },
    ],
  },
  {
    id: "tpl_all_leds_toggle",
    kind: "button",
    name: "Taste: Alle LEDs gleichzeitig Ein / Aus",
    rules: () => [{ trigger: "click", action: "toggle", target_kind: "direct_led", direct_target_id: "__all__" }],
  },
];

// --- State ---
let allBoards = [];
let espBoards = [];
let allProjects = [];
let project = null;
let selectedControlId = null;
let multiSelectedIds = new Set();
let validationState = { valid: true, errors: [], warnings: [], usedPins: [], pinIssues: {} };
let smarthomeTargets = { bundles: [], groups: [], scenes: [] };
let systemPresets = [];
let onboardingState = { first_run: false, completed: true, capabilities: {} };
let dirty = false;
let lastSavedAtLabel = "";
let isDesktopMode = false;

let editingRuleId = null;
let clipboardRules = null;
let clipboardSourceLabel = "";
let dragRuleId = null;
let inspectorShowAllProfiles = false;

let activeModal = null; // null | "flash" | "hardware" | "wizard" | "confirm"
let confirmDialogData = null;
let hardwareTab = "pins"; // "pins" | "leds" | "smarthome"
let hwFeedbackMsg = "";

let bleScanResults = [];
let bleScanLoading = false;
let bleScanError = "";
let pairedBleList = [];
let bleReconnectCheckLoading = false;
const webBleSessions = new Map();
let serialPorts = [];
let serialToolchain = { arduino_cli: false, platformio: false, managed_ready: false };
let serialScanMsg = "";
let webSerialDeviceInfo = null;
let flashRunning = false;
let flashCancelling = false;
let activeFlashJobId = null;
let flashAbortController = null;
let flashLogText = "";
let flashErrorText = "";
let flashSuccessText = "";
let flashCancelledText = "";
let wizardState = null;
let appCapabilities = {};
let flashWifiSsid = "";
let flashWifiPass = "";
let flashServerHost = "";
let flashServerPort = "3000";
let serialBridgeStatus = { supported: false, running: false, port: null, events_count: 0, last_event: "", error: "" };

function hasWebSerial() {
  return typeof navigator !== "undefined" && Boolean(navigator.serial && typeof navigator.serial.requestPort === "function");
}

function hasWebBluetooth() {
  return typeof navigator !== "undefined" && Boolean(navigator.bluetooth && typeof navigator.bluetooth.requestDevice === "function");
}

function syncThemeToggleUi(theme = document.documentElement.dataset.theme || "light") {
  const btn = $("#themeToggleBtn");
  if (!btn) return;
  const isDark = theme === "dark";
  const lbl = isDark ? "Helles Design aktivieren" : "Dunkles Design aktivieren";
  btn.setAttribute("aria-pressed", isDark ? "true" : "false");
  btn.setAttribute("aria-label", lbl);
  btn.title = lbl;
  btn.replaceChildren(svgIcon(isDark ? "sun" : "moon", 18));
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("macropad_theme", theme);
  syncThemeToggleUi(theme);
}
applyTheme(localStorage.getItem("macropad_theme") || (matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light"));

function currentBoard() {
  return allBoards.find((b) => b.id === project?.board_id) || espBoards[0] || allBoards[0];
}

function boardSupportsUsbHid(boardObj = currentBoard()) {
  const b = boardObj;
  if (b?.capabilities_summary) return Boolean(b.capabilities_summary.supports_usb_hid);
  const chip = String(b?.chip || "").toLowerCase();
  return chip === "esp32s2" || chip === "esp32s3";
}

function boardSupportsBle(boardObj = currentBoard()) {
  const b = boardObj;
  if (b?.capabilities_summary) return Boolean(b.capabilities_summary.supports_ble);
  const chip = String(b?.chip || "").toLowerCase();
  return chip.startsWith("esp32");
}

function isPlaceholderBleMac(mac) {
  const clean = String(mac || "").trim().toUpperCase();
  return !clean || clean === "A4:C1:38:00:11:22";
}

function targetUsesAutoNameDiscovery(t) {
  if (!t || t.transport !== "ble_gatt") return false;
  const mac = String(t.ble_mac || "").trim();
  const name = String(t.name || "").trim().toLowerCase();
  return !mac && Boolean(name) && name !== "neue ble-led" && name !== "bluetooth led";
}

function controllerHasPlaceholderBleTarget(ctrl = project) {
  return (ctrl?.direct_targets || []).some(
    (t) => t.transport === "ble_gatt" && isPlaceholderBleMac(t.ble_mac) && !targetUsesAutoNameDiscovery(t),
  );
}

function controllerHasMacroBindings(ctrl = project) {
  if (!ctrl) return false;
  return (ctrl.controls || []).some((c) => {
    const hasLegacy = Object.values(c.layers || {}).some((l) => l?.macro && ["hotkey", "text", "media"].includes(l.macro.kind));
    const hasBind = (c.bindings || []).some((b) => ["hotkey", "text", "media"].includes(b.action));
    return hasLegacy || hasBind;
  });
}

function controllerNeedsWifiConfig(ctrl = project) {
  return Boolean(ctrl?.plugin_connected || (ctrl?.direct_targets || []).some((t) => t.transport === "http_json"));
}

function initFlashConfigFromProject(ctrl = project, caps = appCapabilities) {
  if (!flashWifiSsid && caps?.wifi?.last_ssid) {
    flashWifiSsid = caps.wifi.last_ssid;
  }
  let parsedHost = "";
  let parsedPort = "3000";
  try {
    if (ctrl?.smarthome_url) {
      const u = new URL(ctrl.smarthome_url);
      parsedHost = u.hostname || "";
      parsedPort = u.port || (u.protocol === "https:" ? "443" : "80");
    }
  } catch {
    // ignore invalid URL
  }
  const lan = caps?.smarthome?.lan_ipv4 || "";
  if (!parsedHost || parsedHost === "127.0.0.1" || parsedHost.toLowerCase() === "localhost") {
    flashServerHost = lan || "";
  } else {
    flashServerHost = parsedHost;
  }
  flashServerPort = parsedPort || "3000";
}

function getPinsForBoard(boardId, variantId) {
  const b = allBoards.find((x) => x.id === boardId) || espBoards[0];
  if (!b) return [];
  const v = variantId || b.variants?.[0]?.id || "a";
  return (b.pins_by_variant?.[v] || Object.values(b.pins_by_variant || {})[0] || []).filter((p) => p.gpio !== null);
}

function formatPinLabel(p, requiredCap) {
  const gpioStr = `GPIO ${p.gpio}`;
  const rawLabel = String(p.label || "").trim();
  const normalizedGpio = `gpio${p.gpio}`;
  const isRedundant =
    !rawLabel ||
    rawLabel.toLowerCase().replace(/\s+/g, "") === normalizedGpio ||
    rawLabel.toLowerCase() === `io${p.gpio}` ||
    rawLabel === String(p.gpio);

  const notes = [];
  if (!isRedundant) notes.push(rawLabel);
  const flags = Array.isArray(p.flags) ? p.flags : [];
  if (flags.includes("flash")) notes.push("Flash/PSRAM – gesperrt");
  else if (flags.includes("input_only") && requiredCap === "digital_in") notes.push("Nur Eingang – ext. Pull-Up nötig");
  else if (flags.includes("strapping")) notes.push("Boot-Pin");
  else if (flags.includes("usb")) notes.push("USB");

  return notes.length ? `${gpioStr} (${notes.join(" · ")})` : gpioStr;
}

function getPinIssuesForPin(pinNum, validationObj = validationState) {
  if (!Number.isInteger(pinNum)) return [];
  return validationObj?.pinIssues?.[pinNum] || validationObj?.pinIssues?.[String(pinNum)] || [];
}

function pinFieldStatusClass(pinNum, validationObj = validationState) {
  const list = getPinIssuesForPin(pinNum, validationObj);
  if (list.some((x) => x.level === "error")) return "pin-error";
  if (list.some((x) => x.level === "warning")) return "pin-warning";
  return "";
}

function updateSaveStatusUi() {
  const el = $("#saveStatus");
  if (!el) return;
  if (dirty) {
    el.className = "save-status dirty";
    el.textContent = "● Ungespeicherte Änderungen";
  } else {
    el.className = "save-status saved";
    el.textContent = lastSavedAtLabel ? `✓ Gespeichert (${lastSavedAtLabel})` : "✓ Gespeichert";
  }
}

function updateProjectNameWidth() {
  const inp = $("#projNameInput");
  if (!inp) return;
  const len = Math.max(14, Math.min(44, (inp.value || "").length + 4));
  inp.style.width = `${len}ch`;
}

function markDirty() {
  dirty = true;
  updateSaveStatusUi();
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

function uid(prefix = "r") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

// Promote legacy ctrl.layers[p] macros into unified ctrl.bindings[] cleanly without double-execution
function promoteLegacyLayerMacros(ctrl) {
  if (!ctrl || !ctrl.layers) return false;
  let changed = false;
  if (!Array.isArray(ctrl.bindings)) ctrl.bindings = [];

  for (const [layerKey, layerVal] of Object.entries(ctrl.layers)) {
    const pIdx = Number.parseInt(layerKey, 10);
    if (!Number.isFinite(pIdx)) continue;
    const trigMap = layerVal?.triggers;
    if (trigMap && typeof trigMap === "object") {
      for (const [trigName, tm] of Object.entries(trigMap)) {
        if (!tm || tm.kind === "none") continue;
        const already = ctrl.bindings.some(
          (b) => b.trigger === trigName && Number(b.profile_index) === pIdx && b.action === tm.kind,
        );
        if (!already) {
          ctrl.bindings.push({
            id: uid("b"),
            trigger: trigName,
            action: tm.kind,
            target_kind: "hid",
            profile_index: pIdx,
            keys: tm.keys,
            text: tm.text,
            media: tm.media,
            order: ctrl.bindings.length,
          });
        }
        delete trigMap[trigName];
        changed = true;
      }
    }
    const m = layerVal?.macro;
    if (m && m.kind && m.kind !== "none") {
      const defTrig = ctrl.kind === "encoder" ? "enc_press" : "click";
      const already = ctrl.bindings.some(
        (b) => b.trigger === defTrig && Number(b.profile_index) === pIdx && b.action === m.kind,
      );
      if (!already) {
        ctrl.bindings.push({
          id: uid("b"),
          trigger: defTrig,
          action: m.kind,
          target_kind: "hid",
          profile_index: pIdx,
          keys: m.keys,
          text: m.text,
          media: m.media,
          order: ctrl.bindings.length,
        });
      }
      layerVal.macro = { kind: "none" };
      changed = true;
    }
  }
  return changed;
}

function getEffectiveRulesForControl(ctrl, profIdx = activeProfileIndex(), includeAllProfiles = false) {
  const list = [...(ctrl.bindings || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (includeAllProfiles) return list;
  return list.filter((b) => {
    if (b.profile_index === null || b.profile_index === undefined || Number(b.profile_index) === profIdx) {
      return true;
    }
    if (b.action === "next_profile") {
      const hasSibling = list.some(
        (o) =>
          o.id !== b.id &&
          !o.disabled &&
          o.trigger === b.trigger &&
          o.profile_index !== null &&
          o.profile_index !== undefined &&
          Number(o.profile_index) !== Number(b.profile_index),
      );
      return !hasSibling;
    }
    return false;
  });
}

function triggerLabel(trig) {
  const all = [...BUTTON_TRIGGERS, ...ENCODER_TRIGGERS];
  return all.find(([k]) => k === trig)?.[1] || trig;
}

function triggerShort(trig) {
  const map = {
    click: "Klick",
    double_click: "2× Klick",
    triple_click: "3× Klick",
    short_press: "Kurz",
    long_press: "Halten",
    hold_repeat: "Halten ↻",
    press: "Drücken",
    release: "Loslassen",
    chord: "Kombi",
    cw: "Drehen →",
    ccw: "Drehen ←",
    enc_press: "Druck",
    enc_double: "2× Druck",
    enc_triple: "3× Druck",
    enc_long: "Druck Halten",
    enc_hold_repeat: "Druck ↻",
    enc_release: "Druck Losl.",
  };
  return map[trig] || trig;
}

function formatRuleActionSummary(b) {
  if (!b) return "Keine Aktion";
  switch (b.action) {
    case "encoder_function": {
      const cfg = b.encoder_config || { fn: "pc_volume" };
      const fnNames = {
        pc_volume: "PC-Lautstärke",
        app_volume: `App-Lautstärke${cfg.app_name ? ` „${cfg.app_name}“` : ""}`,
        pc_media: "PC-Medien (Titel)",
        pc_scroll: `PC-Navigation (${ENCODER_SCROLL_MODES.find(([k]) => k === cfg.scroll_mode)?.[1]?.split(" (")[0] || "Scroll"})`,
        pc_hotkey: `PC-Hotkeys (${(cfg.cw_keys || []).join("+")} / ${(cfg.ccw_keys || []).join("+")})`,
        smarthome_brightness: "SmartHome Helligkeit",
        smarthome_temp: "SmartHome Temperatur",
        smarthome_volume: "SmartHome Lautstärke",
        smarthome_hue: "SmartHome Farbton",
        smarthome_white: "SmartHome Weiß",
        smarthome_speed: "SmartHome Lüfter",
        smarthome_position: "SmartHome Rollladen",
        direct_led_brightness: "Direkt-LED Helligkeit",
        direct_led_hue: "Direkt-LED Farbton",
        direct_led_white: "Direkt-LED Weiß",
        variable: `Variable „${cfg.variable_name || "encoder_val"}“`,
      };
      let targetStr = "";
      if (cfg.fn?.startsWith("smarthome_")) {
        if (Number(cfg.bundle_id) === -1) targetStr = " · Alle";
        else if (Number(cfg.bundle_id) === -2) targetStr = " · Aktiv";
        else {
          const fb = (smarthomeTargets.bundles || []).find((x) => x.id === Number(cfg.bundle_id));
          if (fb) targetStr = ` · ${fb.name}`;
        }
      } else if (cfg.fn?.startsWith("direct_led_")) {
        if (cfg.direct_target_id === "__all__") targetStr = " · Alle LEDs";
        else if (cfg.direct_target_id === "__selected__") targetStr = " · Aktive LED";
        else {
          const fd = (project?.direct_targets || []).find((x) => x.id === cfg.direct_target_id);
          if (fd) targetStr = ` · ${fd.name}`;
        }
      }
      const unit = cfg.fn === "smarthome_temp" ? " °C" : cfg.fn?.endsWith("_hue") ? "°" : cfg.fn?.startsWith("pc_") ? "" : "%";
      const stepHint = !cfg.fn?.startsWith("pc_") && cfg.step ? ` (±${cfg.step}${unit})` : "";
      const pressHint = cfg.press_action && cfg.press_action !== "none" ? ` · Druck: ${ENCODER_PRESS_LABELS[cfg.press_action]?.split(" (")[0] || cfg.press_action}` : "";
      return `${fnNames[cfg.fn] || cfg.fn}${targetStr}${stepHint}${pressHint}`;
    }
    case "toggle":
      return b.target_kind === "smarthome" ? "SmartHome Ein/Aus" : "LED Ein/Aus";
    case "turn_on":
      return `Einschalten${b.brightness !== undefined ? ` (${b.brightness}%)` : ""}${targetSuffix(b)}`;
    case "turn_off":
      return `Ausschalten${targetSuffix(b)}`;
    case "set_color":
      return `Farbe ${b.color || "#ffffff"}${b.brightness !== undefined ? ` (${b.brightness}%)` : ""}${targetSuffix(b)}`;
    case "step_brightness":
      return `Helligkeit ${(b.step ?? 15) >= 0 ? "+" : ""}${b.step ?? 15}%${targetSuffix(b)}`;
    case "step_hue":
      return `Farbton ${(b.step ?? 24) >= 0 ? "+" : ""}${b.step ?? 24}°${targetSuffix(b)}`;
    case "step_white":
      return `Weiß ${(b.step ?? 15) >= 0 ? "+" : ""}${b.step ?? 15}%${targetSuffix(b)}`;
    case "value_change": {
      const vc = b.value_change || {};
      const propDe = { brightness: "Helligkeit", hue: "Farbton", saturation: "Sättigung", color_temp: "Farbtemperatur", white: "Weiß", volume: "Lautstärke", effect_speed: "Effekt-Tempo", value: "Wert" }[vc.property || "brightness"] || vc.property;
      const boundsDe = { clamp: "Stoppen", wrap: "Umlauf", bounce: "Umkehren" }[vc.bounds || "clamp"] || vc.bounds;
      return `Wert (${propDe}: ${(vc.direction ?? 1) < 0 ? "−" : "+"}${vc.step ?? 5}, ${boundsDe})`;
    }
    case "flow":
      return `Visueller Flow (${b.flow_blocks?.length || 0} Blöcke)`;
    case "variable_set": {
      const opDe = { set: "Setzen", add: "Addieren", sub: "Subtrahieren", toggle: "Umschalten", reset: "Zurücksetzen" }[b.variable_op?.op || "set"] || b.variable_op?.op;
      return `Variable „${b.variable_op?.name || "?"}“ (${opDe})`;
    }
    case "timer_control": {
      const opDe = { start: "Starten", stop: "Stoppen", toggle: "Umschalten", reset: "Zurücksetzen" }[b.timer_op?.op || "start"] || b.timer_op?.op;
      return `Timer „${b.timer_op?.timer_id || "?"}“ (${opDe})`;
    }
    case "layer_switch":
    case "layer_toggle":
    case "layer_hold":
    case "layer_pop": {
      const layDe = { layer_switch: "Aktivieren", layer_toggle: "Umschalten", layer_hold: "Halten", layer_pop: "Deaktivieren" }[b.action] || b.action;
      return `Ebene ${b.target_layer_id || "?"} (${layDe})`;
    }
    case "led_group_set": {
      const modeDe = { on: "Ein", off: "Aus", toggle: "Umschalten", color: "Farbe", effect: "Effekt", stop_effect: "Effekt stoppen" }[b.led_group_op?.mode || "color"] || b.led_group_op?.mode;
      return `LED-Gruppe (${modeDe})`;
    }
    case "led_effect_start": {
      const fxDe = { static: "Statisch", blink: "Blinken", pulse: "Pulsieren", fade: "Weicher Übergang", rainbow: "Regenbogen", chase: "Lauflicht", gradient: "Farbverlauf" }[b.led_group_op?.effect_kind || "pulse"] || b.led_group_op?.effect_kind;
      return `LED-Effekt „${fxDe}“`;
    }
    case "led_effect_stop":
      return "LED-Effekt stoppen";
    case "open_program": {
      const prDe = { calculator: "Taschenrechner", notepad: "Editor / Notizen", data_folder: "Datenordner", browser_smarthome: "SmartHome Web-UI" }[b.program_preset] || b.program_preset || "Preset";
      return `System: ${prDe}`;
    }
    case "cross_pad_action":
      return `Multi-Pad → ${b.target_controller_id || "Pad"}`;
    case "cycle_mode":
      return "Modus: Helligkeit ↔ Farbe";
    case "mode_step":
      return `Modus-Schritt (${(b.step ?? 15) >= 0 ? "+" : ""}${b.step ?? 15})${targetSuffix(b)}`;
    case "cycle_target":
      return `${b.target_kind === "smarthome" ? "SmartHome-Licht" : "LED"} wechseln${b.include_all_target !== false ? " (+ Alle)" : ""}`;
    case "select_target":
      return `Ziel wählen: ${formatRuleTargetName(b)}`;
    case "set_bundle":
      return `SmartHome-Wert setzen${targetSuffix(b)}`;
    case "group_toggle":
      return "Gruppe Ein/Aus";
    case "group_brightness":
      return `Gruppe Helligkeit ${(b.step ?? 10) >= 0 ? "+" : ""}${b.step ?? 10}%`;
    case "app_volume": {
      const target = b.app_name ? `„${b.app_name}“` : "App wählen";
      const valTxt = b.volume_mute
        ? "Stumm"
        : b.volume_percent !== undefined
          ? `${b.volume_percent}%`
          : `${(b.volume_delta ?? b.step ?? 5) >= 0 ? "+" : ""}${b.volume_delta ?? b.step ?? 5}%`;
      return `App-Lautstärke ${target}: ${valTxt}`;
    }
    case "scene": {
      const sid = Number(b.scene_id || 0);
      const found = sid > 0 ? (smarthomeTargets.scenes || []).find((s) => Number(s.id) === sid) : null;
      if (found) return `Server-Szene: ${found.name} (#${found.id})`;
      if (sid > 0) return `Server-Szene #${sid}`;
      return `Szene (${b.steps?.length || 0} Alt-Schritte)`;
    }
    case "next_profile":
      return Number(b.step) < 0 ? "Vorheriges Geräte-Profil (−1)" : "Nächstes Geräte-Profil (+1)";
    case "set_profile": {
      const tgtIdx = Math.max(0, Math.trunc(Number(b.target_profile_index) || 0));
      const pName = project?.profiles?.[tgtIdx]?.name;
      return `Geräte-Profil → ${pName || `#${tgtIdx + 1}`}`;
    }
    case "hotkey":
      return `Hotkey ${(b.keys || []).join("+") || "–"}`;
    case "text":
      return `Text „${(b.text || "").slice(0, 18)}“`;
    case "media": {
      const names = { play_pause: "Play/Pause", vol_up: "Lauter +", vol_down: "Leiser −", mute: "Stumm", next: "Nächster", prev: "Zurück" };
      return `Medien: ${names[b.media] || b.media || "Play"}`;
    }
    case "ble_command":
      return `BLE Hex (${(b.ble_hex || "").slice(0, 12) || "–"})`;
    case "sequence":
      return `Sequenz (${b.sequence_steps?.length || 0} Schritte)`;
    case "multi_toggle":
      return `Mehrstufen-Toggle (${b.sequence_steps?.length || 0} Zustände)`;
    case "toggle_flag":
      return `Merker #${(b.flag_index ?? 0) + 1} ${b.flag_value === true ? "Ein" : b.flag_value === false ? "Aus" : "umschalten"}`;
    case "stop_repeat":
      return "Wiederholung stoppen";
    case "led_feedback":
      return "LED-Bestätigung (Grün)";
    case "esp_restart":
      return "ESP32 neu starten";
    default:
      return b.action;
  }
}

function formatRuleTargetName(b) {
  if (b.target_kind === "smarthome") {
    if (Number(b.bundle_id) === -1) return "Alle Lichter";
    if (Number(b.bundle_id) === -2) return "Aktives Licht";
    const found = (smarthomeTargets.bundles || []).find((x) => x.id === Number(b.bundle_id));
    return found ? found.name : b.bundle_id ? `Bündel #${b.bundle_id}` : "–";
  }
  if (b.direct_target_id === "__all__") return "Alle LEDs";
  if (b.direct_target_id === "__selected__") return "Aktive LED";
  const dt = (project?.direct_targets || []).find((x) => x.id === b.direct_target_id);
  return dt ? dt.name : "LED 1";
}

function targetSuffix(b) {
  if (b.target_kind === "smarthome") {
    if (Number(b.bundle_id) === -1) return " · Alle";
    if (Number(b.bundle_id) === -2) return " · Aktive";
    return "";
  }
  if (b.direct_target_id === "__all__") return " · Alle LEDs";
  if (b.direct_target_id === "__selected__") return " · Aktive LED";
  return "";
}

function formatConditionShort(cond, compound) {
  if (compound && Array.isArray(compound.clauses) && compound.clauses.length > 0) {
    return `${compound.operator === "OR" ? "ODER" : "UND"} (${compound.clauses.length} Prüfungen)`;
  }
  if (!cond || cond.kind === "always") return "";
  if (cond.kind === "target_on") return "Wenn Ziel Ein";
  if (cond.kind === "target_off") return "Wenn Ziel Aus";
  if (cond.kind === "encoder_mode_is") {
    const mDe = { brightness: "Helligkeit", hue: "Farbton", white: "Weiß" }[cond.encoder_mode || "brightness"] || cond.encoder_mode;
    return `Wenn Modus=${mDe}`;
  }
  if (cond.kind === "flag_on") return `Wenn Merker #${(cond.flag_index ?? 0) + 1} Ein`;
  if (cond.kind === "flag_off") return `Wenn Merker #${(cond.flag_index ?? 0) + 1} Aus`;
  if (cond.kind === "layer_active") return `Wenn Ebene=${cond.layer_id || "?"}`;
  if (cond.kind === "profile_is") return `Wenn Profil #${(cond.profile_index ?? 0) + 1}`;
  if (cond.kind === "variable_cmp") return `Wenn ${cond.variable_name || "?"} ${cond.op || "=="} ${cond.compare_value ?? ""}`;
  if (cond.kind === "smarthome_connected") return "Wenn SmartHome verbunden";
  return "";
}

function defaultDirectTargetId() {
  return project?.direct_targets?.[0]?.id || "";
}

function controlHasPinIssue(ctrl) {
  const pins = ctrl.kind === "encoder" ? [ctrl.pin_a, ctrl.pin_b, ctrl.pin_sw] : [ctrl.pin];
  for (const p of pins) {
    if (getPinIssuesForPin(p).some((x) => x.level === "error")) return true;
  }
  if (project?.wiring_mode === "matrix" && ctrl.kind === "button") {
    const rp = project.matrix_row_pins?.[ctrl.matrix_row ?? ctrl.row ?? 0];
    const cp = project.matrix_col_pins?.[ctrl.matrix_col ?? ctrl.col ?? 0];
    if (getPinIssuesForPin(rp).some((x) => x.level === "error") || getPinIssuesForPin(cp).some((x) => x.level === "error")) {
      return true;
    }
  }
  return false;
}

function controlSymbolInfo(ctrl) {
  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const isMacroProf = prof?.mode === "macro";

  // Check active bindings in this profile first
  const rules = getEffectiveRulesForControl(ctrl, pIdx, false).filter((b) => !b.disabled && b.action !== "none");
  const legacyTrigMap = ctrl.layers?.[String(pIdx)]?.triggers || {};
  const legacyMacro = ctrl.layers?.[String(pIdx)]?.macro;

  const isProfile = rules.some((r) => r.action === "next_profile" || r.action === "set_profile");
  const isModeKey = rules.some((r) => r.action === "cycle_mode") && ctrl.kind === "button";

  if (isProfile) {
    return { icon: "profile", summary: "Geräte-Profil wechseln", role: "profile", ruleCount: rules.length };
  }
  if (isModeKey) {
    return { icon: "mode", summary: "Modus: Hell ↔ Farbe", role: "mode", ruleCount: rules.length };
  }

  if (rules.length > 0) {
    let icon = ctrl.kind === "encoder" ? "encoder" : "key";
    const first = rules[0];
    if (ctrl.kind !== "encoder") {
      if (first.target_kind === "smarthome") icon = "home";
      else if (first.action === "cycle_target" || first.action === "select_target") icon = "mode";
      else if (first.action === "sequence" || first.action === "multi_toggle") icon = "macro";
      else if (first.action === "hotkey" || first.action === "text") icon = "keyboard";
      else if (first.action === "media") icon = "media";
      else if (first.action === "set_color") icon = "palette";
      else if (first.action === "turn_on" || first.action === "turn_off") icon = "power";
      else icon = "bulb";
    }
    const summary =
      rules.length === 1 && first.action === "encoder_function"
        ? formatRuleActionSummary(first)
        : rules.length === 1
          ? `${triggerShort(first.trigger)}: ${formatRuleActionSummary(first)}`
          : rules
              .slice(0, 2)
              .map((r) => (r.action === "encoder_function" ? formatRuleActionSummary(r) : `${triggerShort(r.trigger)}: ${formatRuleActionSummary(r)}`))
              .join(" · ");
    return { icon, summary, role: ctrl.kind, ruleCount: rules.length };
  }

  if (isMacroProf) {
    if (ctrl.kind === "encoder") {
      const cw = legacyTrigMap.cw;
      const pr = legacyTrigMap.enc_press || legacyMacro;
      if (cw?.kind === "media" || pr?.kind === "media") {
        return { icon: "encoder", summary: "Medien / Lautstärke", role: "encoder", ruleCount: Object.keys(legacyTrigMap).length || 1 };
      }
    }
    if (legacyMacro && legacyMacro.kind !== "none") {
      const lbl =
        legacyMacro.kind === "hotkey"
          ? (legacyMacro.keys || []).join("+")
          : legacyMacro.kind === "text"
            ? `„${(legacyMacro.text || "").slice(0, 12)}“`
            : legacyMacro.media || "Makro";
      return { icon: legacyMacro.kind === "media" ? "media" : "keyboard", summary: lbl, role: ctrl.kind, ruleCount: 1 };
    }
  }

  return {
    icon: ctrl.kind === "encoder" ? "encoder" : "key",
    summary: "Nicht belegt – Klicken zum Einrichten",
    role: ctrl.kind,
    ruleCount: 0,
  };
}

async function refreshValidation() {
  if (!project) return;
  try {
    validationState = await api(`/api/macropads/${encodeURIComponent(project.id)}/validate`, "POST", { controller: project });
  } catch {
    validationState = { valid: false, errors: ["Validierung fehlgeschlagen."], warnings: [], usedPins: [], pinIssues: {} };
  }
  renderValidationStrip();
  updateFlashCtaState();
}

function updateFlashCtaState() {
  const btn = $("#flashBtn");
  if (!btn) return;
  if (!validationState.valid) {
    btn.disabled = true;
    const reason = validationState.errors?.[0] || "Konfiguration enthält Pin-Fehler.";
    btn.title = `Flashen deaktiviert: ${reason}`;
    btn.setAttribute("aria-disabled", "true");
  } else {
    btn.disabled = false;
    btn.title = "Konfiguration und Firmware direkt per USB auf den ESP32 übertragen";
    btn.removeAttribute("aria-disabled");
  }
}

async function saveProject(silent = false) {
  if (!project) return;
  const saved = await api(`/api/macropads/${encodeURIComponent(project.id)}`, "PUT", project);
  project = saved;
  ensureDefaultProfiles(project);
  dirty = false;
  lastSavedAtLabel = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  updateSaveStatusUi();
  if (!silent) toast("Macropad erfolgreich gespeichert.");
  renderAll();
}

function confirmUnsavedGuard(actionTitle, actionDescription, onProceed) {
  if (!dirty) {
    onProceed();
    return;
  }
  confirmDialogData = {
    title: actionTitle,
    description: actionDescription,
    onSaveAndProceed: async () => {
      await saveProject(true);
      closeModal();
      onProceed();
    },
    onDiscardAndProceed: () => {
      closeModal();
      onProceed();
    },
  };
  activeModal = "confirm";
  renderModal();
}

async function autoAssignPinsForController(ctrl) {
  return api(`/api/macropads/${encodeURIComponent(ctrl.id)}/auto-pins`, "POST", { controller: ctrl });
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
          layers: {},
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

function renderMatrixPinsSection(ctrl, pinOptsFn, validationObj, onChanged) {
  ensureMatrixArrays(ctrl);
  const scanDir = ctrl.matrix_scan_direction === "cols_out_rows_in" ? "cols_out_rows_in" : "rows_out_cols_in";
  const rowsAreOutputs = scanDir === "rows_out_cols_in";
  const rowCap = rowsAreOutputs ? "digital_out" : "digital_in";
  const colCap = rowsAreOutputs ? "digital_in" : "digital_out";
  const rowRole = rowsAreOutputs ? "Outputs" : "Inputs";
  const colRole = rowsAreOutputs ? "Inputs" : "Outputs";

  return h(
    "div",
    { class: "card-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h("strong", {}, "Schalter-Matrix Pins (Zeilen × Spalten)"),
      h("span", { class: "meta-line" }, `${ctrl.rows} Zeilen (${rowRole}) × ${ctrl.cols} Spalten (${colRole})`),
    ),
    h(
      "label",
      { class: "field" },
      "Scan-Richtung (Output → Input)",
      h(
        "select",
        {
          "aria-label": "Matrix Scan-Richtung",
          onchange: (e) => {
            ctrl.matrix_scan_direction = e.target.value === "cols_out_rows_in" ? "cols_out_rows_in" : "rows_out_cols_in";
            onChanged();
          },
        },
        [
          ["rows_out_cols_in", "Zeilen = Outputs · Spalten = Inputs (Standard)"],
          ["cols_out_rows_in", "Spalten = Outputs · Zeilen = Inputs (Umgekehrt)"],
        ].map(([v, l]) => h("option", { value: v, selected: scanDir === v }, l)),
      ),
    ),
    h(
      "div",
      { class: "meta-line" },
      rowsAreOutputs
        ? "Zeilen-Pins arbeiten als Ausgang (Output), Spalten-Pins als Eingang (INPUT_PULLUP). Ausgangs-Pins dürfen keine reinen Eingänge (z. B. GPIO 34–39 auf klassischem ESP32) sein."
        : "Spalten-Pins arbeiten als Ausgang (Output), Zeilen-Pins als Eingang (INPUT_PULLUP). Ausgangs-Pins dürfen keine reinen Eingänge (z. B. GPIO 34–39 auf klassischem ESP32) sein.",
    ),
    h(
      "div",
      { class: "grid-2" },
      h(
        "div",
        { class: "card-box" },
        h("strong", {}, `Matrix-Zeilen (${rowRole})`),
        (ctrl.matrix_row_pins || []).map((pin, rIdx) => {
          const issues = getPinIssuesForPin(pin, validationObj);
          const cls = pinFieldStatusClass(pin, validationObj);
          return h(
            "label",
            { class: `field ${cls}` },
            `Zeile R${rIdx}`,
            h(
              "select",
              {
                "aria-label": `Matrix-Zeile R${rIdx} GPIO`,
                onchange: (e) => {
                  ctrl.matrix_row_pins[rIdx] = e.target.value === "" ? null : Number(e.target.value);
                  onChanged();
                },
              },
              pinOptsFn(rowCap, pin),
            ),
            issues.map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
          );
        }),
      ),
      h(
        "div",
        { class: "card-box" },
        h("strong", {}, `Matrix-Spalten (${colRole})`),
        (ctrl.matrix_col_pins || []).map((pin, cIdx) => {
          const issues = getPinIssuesForPin(pin, validationObj);
          const cls = pinFieldStatusClass(pin, validationObj);
          return h(
            "label",
            { class: `field ${cls}` },
            `Spalte C${cIdx}`,
            h(
              "select",
              {
                "aria-label": `Matrix-Spalte C${cIdx} GPIO`,
                onchange: (e) => {
                  ctrl.matrix_col_pins[cIdx] = e.target.value === "" ? null : Number(e.target.value);
                  onChanged();
                },
              },
              pinOptsFn(colCap, pin),
            ),
            issues.map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
          );
        }),
      ),
    ),
  );
}

// --- Topbar & Editor Profile Switcher ---
function renderTopbar() {
  if (!project) return;
  const inp = $("#projNameInput");
  inp.value = project.name || "Mein ESP32 Macropad";
  updateProjectNameWidth();

  const b = currentBoard();
  const hidText = boardSupportsUsbHid() ? "USB-HID + BLE" : "BLE / WLAN (ohne USB-HID)";
  $("#boardChipBadge").textContent = `${b ? b.name : project.board_id} · ${hidText}`;
  updateSaveStatusUi();

  const pIdx = activeProfileIndex();
  const profiles = project.profiles || [];
  const switchEditorProfile = (nextIdx) => {
    const clamped = Math.max(0, Math.min(Math.max(0, profiles.length - 1), nextIdx));
    project.active_profile = clamped;
    project.active_layer = clamped;
    if (Array.isArray(project.layers_config)) {
      project.layers_config.forEach((l) => {
        if (l && (l.mode === "permanent" || /^layer_\d+$/.test(String(l.id || "")))) {
          l.active = l.index === clamped;
        }
      });
    }
    editingRuleId = null;
    markDirty();
    renderAll();
    window.StudioModules?.onProfileSwitched?.(clamped);
    if (project.id) {
      api(`/api/macropads/${encodeURIComponent(project.id)}/active-profile`, "POST", {
        profile_index: clamped,
      }).catch(() => {});
    }
  };

  setChildren(
    $("#profileSwitchBar"),
    [
      ...profiles.map((prof, idx) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: "prof-pill",
            tabindex: idx === pIdx ? "0" : "-1",
            "aria-selected": idx === pIdx ? "true" : "false",
            title: `Zu „${prof.name}“ wechseln`,
            onclick: () => switchEditorProfile(idx),
            onkeydown: (e) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) || profiles.length < 2) return;
              e.preventDefault();
              let next = idx;
              if (e.key === "ArrowRight") next = (idx + 1) % profiles.length;
              else if (e.key === "ArrowLeft") next = (idx - 1 + profiles.length) % profiles.length;
              else if (e.key === "Home") next = 0;
              else if (e.key === "End") next = profiles.length - 1;
              switchEditorProfile(next);
              const btns = $("#profileSwitchBar")?.querySelectorAll('[role="tab"]');
              if (btns && btns[next]) btns[next].focus();
            },
          },
          h("span", { class: "swatch-dot", style: `background:${prof.color || "#0284c7"}` }),
          prof.name,
        ),
      ),
      h(
        "button",
        {
          type: "button",
          class: "sm ghost",
          title: "Profile hinzufügen, umbenennen, Farben & LED-Slots festlegen",
          "aria-label": "Profile verwalten",
          onclick: () => window.StudioModules?.switchView?.("layers"),
        },
        "⚙ Profile",
      ),
    ],
  );
}

function ensureStatusLedConfig(ctrl) {
  if (!ctrl) return null;
  if (!ctrl.status_leds || typeof ctrl.status_leds !== "object") {
    const fb = Number.isInteger(ctrl.status_led_pin) ? Number(ctrl.status_led_pin) : 4;
    ctrl.status_leds = {
      mode: "triple_ws2812",
      ws2812_pin: fb,
      pins: [fb, 22, 23],
      error_behavior: "all_red",
      error_color: "#ef4444",
      connecting_color: "#f59e0b",
      ok_flash_color: "#22c55e",
    };
  }
  const s = ctrl.status_leds;
  if (!["triple_ws2812", "triple_gpio", "single", "none"].includes(s.mode)) {
    s.mode = "triple_ws2812";
  }
  if (!Array.isArray(s.pins)) {
    s.pins = [Number.isInteger(ctrl.status_led_pin) ? Number(ctrl.status_led_pin) : 4, 22, 23];
  }
  while (s.pins.length < 3) s.pins.push(null);
  if (s.ws2812_pin === undefined) {
    s.ws2812_pin = Number.isInteger(s.pins[0]) ? s.pins[0] : 4;
  }
  if (!s.error_behavior) s.error_behavior = "all_red";
  if (!s.error_color) s.error_color = "#ef4444";
  if (!s.connecting_color) s.connecting_color = "#f59e0b";
  if (!s.ok_flash_color) s.ok_flash_color = "#22c55e";
  return s;
}

function collectUsedControlAndTargetPins(ctrl) {
  const used = new Set();
  for (const t of ctrl.direct_targets || []) {
    if (t.transport === "gpio_pwm") {
      [t.gpio_r, t.gpio_g, t.gpio_b, t.gpio_w].forEach((p) => Number.isInteger(p) && used.add(p));
    } else if (t.transport === "neopixel" && Number.isInteger(t.neopixel_pin)) {
      used.add(t.neopixel_pin);
    }
  }
  for (const xl of ctrl.extra_leds || []) {
    if (Number.isInteger(xl.pin)) used.add(xl.pin);
  }
  if (ctrl.wiring_mode === "matrix") {
    (ctrl.matrix_row_pins || []).forEach((p) => Number.isInteger(p) && used.add(p));
    (ctrl.matrix_col_pins || []).forEach((p) => Number.isInteger(p) && used.add(p));
  }
  for (const c of ctrl.controls || []) {
    if (c.kind === "encoder") {
      [c.pin_a, c.pin_b, c.pin_sw].forEach((p) => Number.isInteger(p) && used.add(p));
    } else if (ctrl.wiring_mode !== "matrix" && Number.isInteger(c.pin)) {
      used.add(c.pin);
    }
  }
  return used;
}

function pickPreferredFreeOutputPin(ctrl, usedSet) {
  const pins = getPinsForBoard(ctrl.board_id, ctrl.variant)
    .filter((p) => p.gpio !== null && p.capabilities?.includes("digital_out") && !(p.flags || []).includes("flash"))
    .slice()
    .sort((a, b) => {
      const score = (p) => {
        const f = p.flags || [];
        let s = 0;
        if (f.includes("usb")) s += 200;
        if (f.includes("strapping")) s += 50;
        if (f.includes("onboard_led")) s += 10;
        return s;
      };
      const diff = score(a) - score(b);
      return diff !== 0 ? diff : a.gpio - b.gpio;
    });
  const free = pins.find((p) => !usedSet.has(p.gpio));
  if (!free) return null;
  usedSet.add(free.gpio);
  return free.gpio;
}

function isBoardPinCapable(ctrl, gpio, cap) {
  if (!Number.isInteger(gpio)) return false;
  const def = getPinsForBoard(ctrl.board_id, ctrl.variant).find((p) => p.gpio === gpio);
  return Boolean(def && !(def.flags || []).includes("flash") && (!cap || def.capabilities?.includes(cap)));
}

function syncStatusLedModeChange(ctrl, nextMode) {
  const sled = ensureStatusLedConfig(ctrl);
  sled.mode = nextMode;
  const used = collectUsedControlAndTargetPins(ctrl);

  if (nextMode === "triple_ws2812") {
    if (!isBoardPinCapable(ctrl, sled.ws2812_pin, "digital_out") || used.has(sled.ws2812_pin)) {
      if (isBoardPinCapable(ctrl, sled.pins?.[0], "digital_out") && !used.has(sled.pins[0])) {
        sled.ws2812_pin = sled.pins[0];
      } else {
        sled.ws2812_pin = pickPreferredFreeOutputPin(ctrl, used);
      }
    }
    ctrl.status_led_pin = sled.ws2812_pin ?? null;
  } else if (nextMode === "single") {
    if (!isBoardPinCapable(ctrl, sled.pins[0], "digital_out") || used.has(sled.pins[0])) {
      if (isBoardPinCapable(ctrl, sled.ws2812_pin, "digital_out") && !used.has(sled.ws2812_pin)) {
        sled.pins[0] = sled.ws2812_pin;
      } else {
        sled.pins[0] = pickPreferredFreeOutputPin(ctrl, used);
      }
    }
    ctrl.status_led_pin = sled.pins[0] ?? null;
  } else if (nextMode === "triple_gpio") {
    for (let i = 0; i < 3; i++) {
      const cur = sled.pins[i];
      if (isBoardPinCapable(ctrl, cur, "digital_out") && !used.has(cur)) {
        used.add(cur);
      } else {
        sled.pins[i] = pickPreferredFreeOutputPin(ctrl, used);
      }
    }
    ctrl.status_led_pin = sled.pins[0] ?? null;
  } else {
    ctrl.status_led_pin = null;
  }
}

function formatStatusLedPinSummary(ctrl) {
  const sled = ctrl?.status_leds;
  if (!sled || sled.mode === "none") return "Status-LEDs: Aus";
  if (sled.mode === "triple_ws2812") {
    return Number.isInteger(sled.ws2812_pin)
      ? `3× WS2812 · GPIO ${sled.ws2812_pin}`
      : "3× WS2812 · kein GPIO gewählt";
  }
  if (sled.mode === "triple_gpio") {
    const p = (sled.pins || []).slice(0, 3).map((x) => (Number.isInteger(x) ? `G${x}` : "–"));
    return `3× Einzel-LEDs · ${p.join(" / ")}`;
  }
  if (sled.mode === "single") {
    const p0 = sled.pins?.[0] ?? ctrl.status_led_pin;
    return Number.isInteger(p0) ? `1× Status-LED · GPIO ${p0}` : "1× Status-LED · kein GPIO gewählt";
  }
  return "Status-LEDs";
}

function renderStatusLedConfigBox(ctrl, opts = {}) {
  const sled = ensureStatusLedConfig(ctrl);
  const vObj = opts.validationObj || validationState;
  const boardPins = getPinsForBoard(ctrl.board_id, ctrl.variant);
  const outPinOptions = (currentPin) => [
    h("option", { value: "", selected: currentPin === null || currentPin === undefined }, "– Kein Pin –"),
    ...boardPins
      .filter((p) => p.capabilities?.includes("digital_out") || (Array.isArray(p.flags) && p.flags.includes("flash")))
      .map((p) => {
        const isFlash = Array.isArray(p.flags) && p.flags.includes("flash");
        return h(
          "option",
          {
            value: String(p.gpio),
            selected: Number(currentPin) === p.gpio,
            disabled: isFlash,
          },
          formatPinLabel(p, "digital_out"),
        );
      }),
  ];

  const notify = async (msg) => {
    if (opts.onChange) await opts.onChange(msg);
  };

  const singlePin = sled.pins?.[0] ?? ctrl.status_led_pin ?? null;

  return h(
    "div",
    { class: "card-box", "data-testid": "status-led-config-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h(
        "div",
        { class: "row-inline" },
        h("strong", {}, opts.title || "Status-LED Pins & Modus"),
        h("span", { class: "meta-line mono", "data-testid": "status-led-pin-summary" }, formatStatusLedPinSummary(ctrl)),
      ),
      opts.onAutoAssign
        ? h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => opts.onAutoAssign(),
            },
            "Pins automatisch vergeben",
          )
        : null,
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
            "aria-label": "Status-LED Modus",
            onchange: async (e) => {
              syncStatusLedModeChange(ctrl, e.target.value);
              await notify("Status-LED-Modus und Pins aktualisiert.");
            },
          },
          [
            ["triple_ws2812", "3× RGB-LEDs (WS2812 Data-GPIO)"],
            ["triple_gpio", "3× Einzel-LEDs (3 GPIO-Pins)"],
            ["single", "1× Status-LED (1 GPIO-Pin)"],
            ["none", "Keine Status-LED"],
          ].map(([v, l]) => h("option", { value: v, selected: sled.mode === v }, l)),
        ),
      ),
      sled.mode === "triple_ws2812"
        ? h(
            "label",
            { class: `field ${pinFieldStatusClass(sled.ws2812_pin, vObj)}` },
            "WS2812 Data GPIO",
            h(
              "select",
              {
                "aria-label": "Status-LED WS2812 Data GPIO",
                onchange: async (e) => {
                  const p = e.target.value === "" ? null : Number(e.target.value);
                  sled.ws2812_pin = p;
                  ctrl.status_led_pin = p;
                  await notify("WS2812 Status-LED Pin aktualisiert.");
                },
              },
              outPinOptions(sled.ws2812_pin),
            ),
            getPinIssuesForPin(sled.ws2812_pin, vObj).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
          )
        : sled.mode === "single"
          ? h(
              "label",
              { class: `field ${pinFieldStatusClass(singlePin, vObj)}` },
              "Status-LED GPIO",
              h(
                "select",
                {
                  "aria-label": "Status-LED Einzel GPIO",
                  onchange: async (e) => {
                    const p = e.target.value === "" ? null : Number(e.target.value);
                    sled.pins[0] = p;
                    ctrl.status_led_pin = p;
                    await notify("Status-LED Pin aktualisiert.");
                  },
                },
                outPinOptions(singlePin),
              ),
              getPinIssuesForPin(singlePin, vObj).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
            )
          : sled.mode === "none"
            ? h("div", { class: "meta-line", style: "align-self:end; padding-bottom:8px;" }, "Keine GPIO-Pins für Status-LEDs belegt.")
            : h("div", { class: "meta-line", style: "align-self:end; padding-bottom:8px;" }, "Jede der 3 Status-LEDs nutzt einen eigenen GPIO-Ausgang:"),
    ),
    sled.mode === "triple_gpio"
      ? h(
          "div",
          { class: "status-led-triple-grid" },
          [0, 1, 2].map((idx) => {
            const gp = sled.pins?.[idx] ?? null;
            const roleName =
              idx === 0
                ? "LED 1 GPIO (Profil 1)"
                : idx === 1
                  ? "LED 2 GPIO (Profil 2)"
                  : "LED 3 GPIO (Fehler Rot / Status)";
            return h(
              "label",
              { class: `field ${pinFieldStatusClass(gp, vObj)}` },
              roleName,
              h(
                "select",
                {
                  "aria-label": roleName,
                  onchange: async (e) => {
                    const p = e.target.value === "" ? null : Number(e.target.value);
                    sled.pins[idx] = p;
                    if (idx === 0) ctrl.status_led_pin = p;
                    await notify(`Status-LED ${idx + 1} Pin aktualisiert.`);
                  },
                },
                outPinOptions(gp),
              ),
              getPinIssuesForPin(gp, vObj).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
            );
          }),
        )
      : null,
    sled.mode !== "none" && opts.showBehavior !== false
      ? h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Fehler-Verhalten der Status-LEDs",
            h(
              "select",
              {
                "aria-label": "Status-LED Fehler-Verhalten",
                onchange: async (e) => {
                  sled.error_behavior = e.target.value;
                  await notify("Fehler-Verhalten der Status-LEDs übernommen.");
                },
              },
              [
                ["all_red", "Alle LEDs blinken Rot bei Fehler"],
                ["led3_red_blink", "LED 3 blinkt Rot (Profil-LED bleibt)"],
                ["led3_steady", "LED 3 leuchtet Rot (Profil-LED bleibt)"],
              ].map(([v, l]) => h("option", { value: v, selected: (sled.error_behavior || "all_red") === v }, l)),
            ),
          ),
          opts.showColors && sled.mode === "triple_ws2812"
            ? h(
                "div",
                { class: "row-inline", style: "align-items:flex-end;" },
                [
                  ["Fehler", "error_color", "#ef4444"],
                  ["Verbinden", "connecting_color", "#f59e0b"],
                  ["OK-Blitz", "ok_flash_color", "#22c55e"],
                ].map(([lbl, prop, defHex]) =>
                  h(
                    "label",
                    { class: "field", style: "flex:1;" },
                    lbl,
                    h("input", {
                      type: "color",
                      value: sled[prop] || defHex,
                      "aria-label": `Status-LED Farbe: ${lbl}`,
                      onchange: async (e) => {
                        sled[prop] = e.target.value;
                        await notify("Status-LED Farbe gespeichert.");
                      },
                    }),
                  ),
                ),
              )
            : null,
        )
      : null,
  );
}

async function exportProjectConfigJson(ctrl) {
  if (!ctrl) return;
  try {
    const data = await api(`/api/macropads/${encodeURIComponent(ctrl.id)}/export`);
    const slug = String(ctrl.name || ctrl.id || "macropad")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "macropad";
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug}.macropad.json`;
    a.click();
    toast(`Konfiguration „${ctrl.name || ctrl.id}“ exportiert.`);
  } catch (err) {
    toast(err.message);
  }
}

async function importProjectConfigFromObject(rawObj, opts = {}) {
  const res = await api("/api/macropads/import", "POST", {
    controller: rawObj,
    replace_existing: Boolean(opts.replaceExisting),
  });
  const imported = res.controller;
  if (opts.replaceExisting) {
    allProjects = [imported];
  } else {
    const idx = allProjects.findIndex((p) => p.id === imported.id);
    if (idx >= 0) allProjects[idx] = imported;
    else allProjects.push(imported);
  }
  project = imported;
  ensureDefaultProfiles(project);
  selectedControlId = project.controls?.[0]?.id || null;
  multiSelectedIds.clear();
  editingRuleId = null;
  dirty = false;
  onboardingState.first_run = false;
  onboardingState.completed = true;
  lastSavedAtLabel = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  updateSaveStatusUi();
  await refreshValidation();
  renderAll();
  return res;
}

function renderExtraLedsSection(ctrl, pinOptsFn, validationObj, onChanged) {
  if (!Array.isArray(ctrl.extra_leds)) ctrl.extra_leds = [];
  const list = ctrl.extra_leds;
  return h(
    "div",
    { class: "card-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h(
        "div",
        { class: "row-inline" },
        h("strong", {}, `Zusatz- & RGB-LEDs am Controller (${list.length})`),
        h("span", { class: "meta-line" }, "Optionale einzelne Status-/Tasten-LEDs oder WS2812-Streifen per GPIO"),
      ),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => {
            list.push({
              id: `xled_${Date.now().toString(36)}`,
              name: `LED ${list.length + 1}`,
              kind: "rgb_ws2812",
              pin: null,
              count: 1,
              color: "#38bdf8",
            });
            onChanged("Zusatz-LED hinzugefügt.");
          },
        },
        "+ Zusatz-LED / RGB",
      ),
    ),
    list.length === 0
      ? h("div", { class: "meta-line" }, "Keine zusätzlichen Einzel- oder RGB-LEDs am GPIO definiert.")
      : list.map((xl, idx) =>
          h(
            "div",
            { class: "ctrl-config-card" },
            h(
              "div",
              { class: "ctrl-config-head" },
              h("input", {
                type: "text",
                value: xl.name || `LED ${idx + 1}`,
                "aria-label": `Bezeichnung Zusatz-LED ${idx + 1}`,
                oninput: (e) => {
                  xl.name = e.target.value;
                },
              }),
              h(
                "button",
                {
                  type: "button",
                  class: "sm danger btn-icon-sq",
                  "aria-label": `Zusatz-LED ${xl.name || idx + 1} entfernen`,
                  onclick: () => {
                    list.splice(idx, 1);
                    onChanged("Zusatz-LED entfernt.");
                  },
                },
                "×",
              ),
            ),
            h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                "LED-Typ",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      xl.kind = e.target.value;
                      onChanged();
                    },
                  },
                  [
                    ["rgb_ws2812", "RGB-LED / WS2812 (Data-GPIO)"],
                    ["single", "Einzel-LED (GPIO / PWM)"],
                  ].map(([v, l]) => h("option", { value: v, selected: (xl.kind || "rgb_ws2812") === v }, l)),
                ),
              ),
              h(
                "label",
                { class: `field ${pinFieldStatusClass(xl.pin, validationObj)}` },
                "GPIO-Pin",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      xl.pin = e.target.value === "" ? null : Number(e.target.value);
                      onChanged();
                    },
                  },
                  pinOptsFn("digital_out", xl.pin),
                ),
                getPinIssuesForPin(xl.pin, validationObj).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
              ),
            ),
          ),
        ),
  );
}

function classifyBleRssiLocal(rssi, status) {
  if (status === "out_of_range") {
    return { rssi: null, bars: 0, tier: "none", label: "Außer Reichweite", dbmText: "– dBm", percent: 0 };
  }
  const n = rssi === null || rssi === undefined ? NaN : Math.round(Number(rssi));
  if (!Number.isFinite(n) || n >= 0 || n < -127) {
    return { rssi: null, bars: 0, tier: "none", label: "Kein Signal", dbmText: "– dBm", percent: 0 };
  }
  const dbmText = `${n} dBm`;
  const percent = Math.max(5, Math.min(100, Math.round(((n + 100) / 60) * 100)));
  if (n >= -60) return { rssi: n, bars: 4, tier: "excellent", label: "Sehr stark", dbmText, percent };
  if (n >= -72) return { rssi: n, bars: 3, tier: "good", label: "Gut", dbmText, percent };
  if (n >= -84) return { rssi: n, bars: 2, tier: "fair", label: "Mäßig", dbmText, percent };
  return { rssi: n, bars: 1, tier: "weak", label: "Schwach", dbmText, percent };
}

function renderBleRssiMeter(recOrInput, opts = {}) {
  const sig = recOrInput?.signal && typeof recOrInput.signal.bars === "number"
    ? recOrInput.signal
    : classifyBleRssiLocal(recOrInput?.lastRssi ?? recOrInput?.rssi ?? null, recOrInput?.status || null);
  return h(
    "div",
    {
      class: `ble-rssi-meter tier-${sig.tier}${opts.compact ? " compact" : ""}`,
      role: "img",
      "aria-label": `Signalstärke: ${sig.label} (${sig.dbmText})`,
      "data-testid": opts.testId || "ble-rssi-meter",
      "data-rssi": sig.rssi !== null ? String(sig.rssi) : "",
      "data-bars": String(sig.bars),
      title: sig.rssi !== null ? `${sig.dbmText} · ${sig.label} (${sig.percent}%)` : sig.label,
    },
    h(
      "span",
      { class: "ble-rssi-bars", "aria-hidden": "true" },
      [1, 2, 3, 4].map((idx) =>
        h("span", { class: `ble-rssi-bar b${idx}${sig.bars >= idx ? " active" : ""}` }),
      ),
    ),
    h("span", { class: "ble-rssi-dbm" }, sig.dbmText),
    !opts.hideLabel ? h("span", { class: "ble-rssi-label" }, sig.label) : null,
  );
}

function confirmActionDialog({ title, description, confirmLabel = "Bestätigen", danger = false, onConfirm }) {
  confirmDialogData = {
    mode: "action",
    title,
    description,
    confirmLabel,
    danger,
    onConfirm: async () => {
      closeModal();
      if (onConfirm) await onConfirm();
    },
  };
  activeModal = "confirm";
  renderModal();
}

window.MacropadShared = {
  ensureStatusLedConfig,
  formatStatusLedPinSummary,
  renderStatusLedConfigBox,
  getPinsForBoard,
  formatPinLabel,
  getPinIssuesForPin,
  pinFieldStatusClass,
  exportProjectConfigJson,
  importProjectConfigFromObject,
  hasWebSerial,
  hasWebBluetooth,
  classifyBleRssi: classifyBleRssiLocal,
  renderBleRssiMeter,
  refreshPairedBleStatus,
  runBleReconnectCheck,
  getPairedBleList: () => pairedBleList,
  getPairedBleStatusBadge,
  findPairedBleRecordForTarget,
  confirmAction: confirmActionDialog,
};

// --- Status-LED Bezel ---
function renderStatusLedBezel() {
  if (!project) return;
  ensureStatusLedConfig(project);
  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const sled = project.status_leds;
  const sledDisabled = sled?.mode === "none";
  const statusPinsToCheck =
    sled?.mode === "triple_ws2812"
      ? [sled.ws2812_pin]
      : sled?.mode === "triple_gpio"
        ? sled.pins || []
        : sled?.mode === "single"
          ? [sled.pins?.[0] ?? project.status_led_pin]
          : [];
  const hasSledError =
    !sledDisabled &&
    statusPinsToCheck.some(
      (p) => !Number.isInteger(p) || getPinIssuesForPin(p).some((x) => x.level === "error"),
    );

  const profiles = project.profiles || [];
  const activeSlot = Math.max(0, Math.min(2, Math.trunc(Number(prof?.led_slot ?? pIdx) || 0)));
  const slotProf0 = profiles.find((p) => Number(p.led_slot ?? p.index) === 0) || profiles[0];
  const slotProf1 = profiles.find((p) => Number(p.led_slot ?? p.index) === 1) || profiles[1];
  const leds = [
    {
      label: activeSlot === 0 ? prof?.name || "LED 1" : slotProf0?.name || "LED 1",
      active: !sledDisabled && activeSlot === 0,
      color: (activeSlot === 0 ? prof?.color : slotProf0?.color) || "#0284c7",
    },
    {
      label: activeSlot === 1 ? prof?.name || "LED 2" : slotProf1?.name || "LED 2",
      active: !sledDisabled && activeSlot === 1,
      color: (activeSlot === 1 ? prof?.color : slotProf1?.color) || "#10b981",
    },
    {
      label: hasSledError ? "Status · Pin fehlt" : activeSlot === 2 ? prof?.name || "Status" : "Status",
      active: !sledDisabled,
      color: hasSledError ? "#ef4444" : activeSlot === 2 ? prof?.color || "#22c55e" : "#22c55e",
    },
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
      h("span", { class: "meta-line" }, `Editor-Ansicht: ${prof?.name || "Profil 1"}`),
      h(
        "span",
        {
          class: `bezel-pin-pill mono${hasSledError ? " has-error" : ""}`,
          "data-testid": "bezel-status-led-pins",
        },
        formatStatusLedPinSummary(project),
      ),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          "aria-label": "Status-LED Pins ändern",
          onclick: () => openHardwareModal("pins"),
        },
        "Status-LED Pins ändern",
      ),
    ),
  );
}

// --- Symbolic Layout Grid + Free Layout + Legend ---
function getControlLedPreviewColor(ctrl) {
  if (!project) return null;
  const grp = (project.led_groups || []).find((g) => {
    if (g.selector === "all") return true;
    if (g.selector === "row") return g.row === ctrl.row;
    if (g.selector === "col") return g.col === ctrl.col;
    if (g.selector === "manual") return (g.led_ids || []).includes(ctrl.id);
    if (g.selector === "range") {
      const idx = ctrl.led_index ?? 0;
      return idx >= (g.from_index ?? 0) && idx <= (g.to_index ?? 99);
    }
    return false;
  });
  return grp?.color || project.profiles?.[activeProfileIndex()]?.color || null;
}

function renderPadGrid() {
  if (!project) return;
  const grid = $("#padGrid");
  const isFree = project.layout_mode === "free";
  grid.classList.toggle("free-mode", isFree);

  if (isFree) {
    grid.style.gridTemplateColumns = "";
    const unitPx = 148;
    let maxW = 500;
    let maxH = 340;
    const freeItems = (project.controls || []).map((ctrl, idx) => {
      const x = Number(ctrl.x ?? ctrl.col ?? 0);
      const y = Number(ctrl.y ?? ctrl.row ?? 0);
      const wu = Number(ctrl.w_units ?? ctrl.w ?? 1);
      const hu = Number(ctrl.h_units ?? ctrl.h ?? 1);
      const leftPx = Math.round(x * unitPx + 14);
      const topPx = Math.round(y * unitPx + 14);
      const widthPx = Math.round(wu * unitPx - 10);
      const heightPx = Math.round(hu * unitPx - 10);
      maxW = Math.max(maxW, leftPx + widthPx + 20);
      maxH = Math.max(maxH, topPx + heightPx + 20);

      const info = controlSymbolInfo(ctrl);
      const isSelected = ctrl.id === selectedControlId;
      const isMulti = multiSelectedIds.has(ctrl.id);
      const hasErr = controlHasPinIssue(ctrl);
      const ledColor = getControlLedPreviewColor(ctrl);
      const shapeCls = ctrl.shape ? ` shape-${ctrl.shape}` : "";
      const roleTag =
        info.role === "profile" ? "Profil" : info.role === "mode" ? "Modus" : ctrl.kind === "encoder" ? "Drehgeber" : "Taste";

      return h(
        "button",
        {
          type: "button",
          role: "gridcell",
          "data-control-id": ctrl.id,
          "data-row": String(ctrl.row ?? 0),
          "data-col": String(ctrl.col ?? 0),
          "aria-pressed": isSelected ? "true" : "false",
          "aria-label": `${ctrl.label} (${roleTag}): ${info.summary}`,
          style: `left:${leftPx}px; top:${topPx}px; width:${widthPx}px; height:${heightPx}px;${ledColor ? ` --key-led:${ledColor};` : ""}`,
          class: `sym-key free-placed${shapeCls}${ctrl.kind === "encoder" ? " encoder" : ""}${isSelected ? " selected" : ""}${isMulti ? " multi-selected" : ""}${info.role === "profile" ? " is-profile-key" : ""}${info.role === "mode" ? " is-mode-key" : ""}${hasErr ? " has-pin-error" : ""}`,
          onclick: (e) => {
            if (e.shiftKey || e.ctrlKey || e.metaKey) {
              if (multiSelectedIds.has(ctrl.id)) multiSelectedIds.delete(ctrl.id);
              else multiSelectedIds.add(ctrl.id);
            } else {
              multiSelectedIds.clear();
            }
            selectedControlId = ctrl.id;
            editingRuleId = null;
            renderPadGrid();
            renderInspector();
            window.StudioModules?.renderLayoutToolbar?.();
          },
        },
        h(
          "div",
          { class: "sym-key-badges" },
          hasErr
            ? h("span", { class: "sym-issue-dot", title: "Pin-Konflikt oder fehlende Belegung" }, "!")
            : info.ruleCount > 1
              ? h("span", { class: "sym-count-tag multi", title: `${info.ruleCount} Aktionen` }, `${info.ruleCount}×`)
              : null,
        ),
        h("div", { class: "sym-icon-wrap" }, svgIcon(info.icon, 22)),
        h("div", { class: "sym-key-title" }, ctrl.label),
        h("div", { class: "sym-key-action" }, info.summary),
        ledColor ? h("span", { class: "sym-key-led-bar", style: `background:${ledColor}` }) : null,
      );
    });
    grid.style.minHeight = `${maxH}px`;
    grid.style.minWidth = `${maxW}px`;
    setChildren(grid, freeItems);
  } else {
    grid.style.minHeight = "";
    grid.style.minWidth = "";
    const cols = Number(project.cols) || 3;
    const rows = Number(project.rows) || 2;
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(130px, 1fr))`;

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
                "aria-label": `Leere Position Zeile ${r + 1} Spalte ${c + 1} – Taste hinzufügen`,
                onclick: async () => {
                  window.StudioModules?.pushUndoSnapshot?.();
                  const newCtrl = {
                    id: `btn_${r}_${c}_${Date.now().toString(36)}`,
                    label: `Taste ${r * cols + c + 1}`,
                    kind: "button",
                    row: r,
                    col: c,
                    x: c,
                    y: r,
                    w_units: 1,
                    h_units: 1,
                    shape: "rect",
                    pin: null,
                    layers: {},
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
              "+ Taste hinzufügen",
            ),
          );
          continue;
        }

        const info = controlSymbolInfo(ctrl);
        const isSelected = ctrl.id === selectedControlId;
        const isMulti = multiSelectedIds.has(ctrl.id);
        const hasErr = controlHasPinIssue(ctrl);
        const ledColor = getControlLedPreviewColor(ctrl);
        const roleTag =
          info.role === "profile"
            ? "Geräte-Profil"
            : info.role === "mode"
              ? "Modus"
              : ctrl.kind === "encoder"
                ? "Drehgeber"
                : "Taste";

        cells.push(
          h(
            "button",
            {
              type: "button",
              role: "gridcell",
              "data-control-id": ctrl.id,
              "data-row": String(r),
              "data-col": String(c),
              "aria-pressed": isSelected ? "true" : "false",
              "aria-label": `${ctrl.label} (${roleTag}): ${info.summary}`,
              style: ledColor ? `--key-led:${ledColor};` : "",
              class: `sym-key${ctrl.shape ? ` shape-${ctrl.shape}` : ""}${ctrl.kind === "encoder" ? " encoder" : ""}${isSelected ? " selected" : ""}${isMulti ? " multi-selected" : ""}${info.role === "profile" ? " is-profile-key" : ""}${info.role === "mode" ? " is-mode-key" : ""}${hasErr ? " has-pin-error" : ""}`,
              onclick: (e) => {
                if (e.shiftKey || e.ctrlKey || e.metaKey) {
                  if (multiSelectedIds.has(ctrl.id)) multiSelectedIds.delete(ctrl.id);
                  else multiSelectedIds.add(ctrl.id);
                } else {
                  multiSelectedIds.clear();
                }
                selectedControlId = ctrl.id;
                editingRuleId = null;
                renderPadGrid();
                renderInspector();
                window.StudioModules?.renderLayoutToolbar?.();
              },
            },
            h(
              "div",
              { class: "sym-key-badges" },
              hasErr
                ? h("span", { class: "sym-issue-dot", title: "Pin-Konflikt oder fehlende Belegung" }, "!")
                : info.ruleCount > 1
                  ? h("span", { class: "sym-count-tag multi", title: `${info.ruleCount} Aktionen` }, `${info.ruleCount}×`)
                  : null,
            ),
            h("div", { class: "sym-icon-wrap" }, svgIcon(info.icon, 24)),
            h("div", { class: "sym-key-title" }, ctrl.label),
            h("div", { class: "sym-key-action" }, info.summary),
            ledColor ? h("span", { class: "sym-key-led-bar", style: `background:${ledColor}` }) : null,
          ),
        );
      }
    }
    setChildren(grid, cells);
  }

  setChildren(
    $("#padLegend"),
    h("span", { class: "legend-item" }, h("span", { class: "legend-swatch" }), "Standard-Taste"),
    h("span", { class: "legend-item" }, h("span", { class: "legend-swatch encoder" }), "Drehgeber (Drehen + Druck)"),
    h("span", { class: "legend-item" }, h("span", { class: "legend-swatch profile" }), "Geräte-Profil-Taste (auf ESP32)"),
    h("span", { class: "legend-item" }, h("span", { class: "legend-swatch mode" }), "Modus-Taste (Helligkeit ↔ Farbe)"),
    h("span", { class: "legend-item" }, h("span", { class: "legend-swatch conflict" }), "Pin-Konflikt"),
  );
}

function renderValidationStrip() {
  const strip = $("#validationStrip");
  if (!project) return;
  const unconf = validationState.unconfiguredControls?.length || 0;
  const broken = validationState.brokenReferences?.length || 0;
  if (validationState.valid) {
    strip.className = "validation-strip ok";
    const modeNote = project.wiring_mode === "matrix" ? `Matrix ${project.rows}×${project.cols} · ` : "";
    const diagParts = [];
    if (unconf > 0) diagParts.push(`${unconf} unkonfigurierte Taste(n)`);
    if (broken > 0) diagParts.push(`⚠ ${broken} ungültige Ziel-Referenz(en)`);
    const warnNote = validationState.warnings?.length ? ` · Hinweis: ${validationState.warnings[0]}` : "";
    const extraDiag = diagParts.length ? ` · ${diagParts.join(" · ")}` : "";
    setChildren(
      strip,
      h("span", {}, `✓ Alle ESP32-Pins gültig (${modeNote}${validationState.usedPins?.length || 0} GPIOs)${extraDiag}${warnNote}`),
      h(
        "button",
        {
          type: "button",
          class: "sm ghost",
          onclick: () => openHardwareModal("pins"),
        },
        "Pins bearbeiten",
      ),
    );
  } else {
    strip.className = "validation-strip err";
    setChildren(
      strip,
      h("span", {}, `⚠ Flashen gesperrt: ${validationState.errors?.[0] || "Pin-Konfiguration ungültig"}`),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => openHardwareModal("pins"),
          },
          "Pins prüfen",
        ),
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
      ),
    );
  }
  updateFlashCtaState();
}

// --- Action Editor Helpers ---
function actionCapabilityNotice(rule) {
  const notes = [];
  const encFn = rule.action === "encoder_function" ? rule.encoder_config?.fn || "pc_volume" : null;
  const needsPcHid =
    rule.action === "hotkey" ||
    rule.action === "text" ||
    rule.action === "media" ||
    (encFn !== null && encFn.startsWith("pc_"));
  if (needsPcHid && !boardSupportsUsbHid()) {
    if (boardSupportsBle()) {
      notes.push({
        warn: false,
        text: `Hinweis (${currentBoard()?.name || "ESP32"}): Wird kabellos per Bluetooth-Tastatur (BLE HID) an deinen PC gesendet (1× koppeln unter Windows → Bluetooth → „${project?.name || "Macropad"}“). Alternativ per USB-Live-Brücke im Flash-Dialog.`,
      });
    } else {
      notes.push({
        warn: true,
        text: `Hinweis: ${currentBoard()?.name || "Dieses Board"} hat kein natives USB-HID. Makro wird als serieller JSON-Befehl gesendet (für echtes USB-HID: ESP32-S2/S3).`,
      });
    }
  }
  if (
    rule.target_kind === "smarthome" ||
    (encFn !== null && encFn.startsWith("smarthome_")) ||
    ["set_bundle", "group_toggle", "group_brightness", "scene"].includes(rule.action)
  ) {
    if (!project.plugin_connected) {
      notes.push({
        warn: true,
        text: "SmartHome-Server noch nicht verbunden (Pins & LEDs → SmartHome).",
      });
    }
  }
  if (rule.action === "ble_command" && !(project.direct_targets || []).some((t) => t.transport === "ble_gatt")) {
    notes.push({
      warn: true,
      text: "Kein BLE-Zielgerät eingerichtet (Pins & LEDs → BLE-LEDs & Scan).",
    });
  }
  return notes;
}

function renderDynamicStepFields(stepObj, onMutate, isSubStep = false) {
  const act = stepObj.action;
  const targets = project.direct_targets || [];
  const shBundles = smarthomeTargets.bundles || [];
  const shGroups = smarthomeTargets.groups || [];
  const isSmartHome =
    stepObj.target_kind === "smarthome" ||
    ["set_bundle", "group_toggle", "group_brightness", "scene"].includes(act);

  const fields = [];

  if (act === "encoder_function") {
    if (!stepObj.encoder_config) {
      stepObj.encoder_config = createDefaultEncoderConfig(project?.profiles?.[activeProfileIndex()]);
    }
    const cfg = stepObj.encoder_config;
    const fn = cfg.fn || "pc_volume";
    const isSh = fn.startsWith("smarthome_");
    const isDl = fn.startsWith("direct_led_");
    const isVar = fn === "variable";
    const isPc = !isSh && !isDl && !isVar;

    const compatibleBundles = shBundles.filter((b) => {
      if (fn === "smarthome_temp") return b.type === "thermostat";
      if (fn === "smarthome_speed") return b.type === "fan";
      if (fn === "smarthome_position") return b.type === "cover";
      if (fn === "smarthome_hue") return b.type === "rgb" || b.type === "rgbw";
      if (fn === "smarthome_white") return b.type === "rgbw";
      if (fn === "smarthome_brightness") return ["dimmer", "rgb", "rgbw", "switch"].includes(b.type);
      return true;
    });
    const listBundles = compatibleBundles.length > 0 ? compatibleBundles : shBundles;

    const allowedPressOptions = ["none"];
    if (fn === "pc_volume" || fn === "app_volume" || fn === "smarthome_volume") allowedPressOptions.push("mute");
    if (isPc) allowedPressOptions.push("play_pause");
    if (isSh || isDl || isVar) allowedPressOptions.push("toggle", "reset");
    allowedPressOptions.push("hotkey", "next_profile");

    const unitLabel = fn === "smarthome_temp" ? "°C" : fn.endsWith("_hue") ? "°" : "%";

    fields.push(
      h(
        "div",
        { class: "card-box" },
        h(
          "label",
          { class: "field" },
          "Was soll der Drehgeber in diesem Profil steuern?",
          h(
            "select",
            {
              onchange: (e) => {
                const nextFn = e.target.value;
                const defs = encoderFnDefaults(nextFn);
                cfg.fn = nextFn;
                stepObj.target_kind = defs.target_kind;
                cfg.step = defs.step;
                cfg.min = defs.min;
                cfg.max = defs.max;
                cfg.bounds = defs.bounds || "clamp";
                cfg.reset_value = defs.reset_value;
                cfg.press_action = defs.press_action || "none";
                if (defs.scroll_mode) cfg.scroll_mode = defs.scroll_mode;
                if (defs.cw_keys) cfg.cw_keys = [...defs.cw_keys];
                if (defs.ccw_keys) cfg.ccw_keys = [...defs.ccw_keys];
                if (defs.press_keys) cfg.press_keys = [...defs.press_keys];
                if (nextFn.startsWith("smarthome_")) {
                  cfg.bundle_id = pickCompatibleSmartHomeBundleId(nextFn);
                  stepObj.bundle_id = cfg.bundle_id;
                  cfg.direct_target_id = null;
                  stepObj.direct_target_id = null;
                } else if (nextFn.startsWith("direct_led_")) {
                  cfg.direct_target_id = defaultDirectTargetId() || null;
                  stepObj.direct_target_id = cfg.direct_target_id;
                  cfg.bundle_id = null;
                  stepObj.bundle_id = null;
                } else {
                  cfg.bundle_id = null;
                  stepObj.bundle_id = null;
                  cfg.direct_target_id = null;
                  stepObj.direct_target_id = null;
                }
                onMutate(true);
              },
            },
            ENCODER_FUNCTION_GROUPS.map((grp) =>
              h(
                "optgroup",
                { label: grp.label },
                grp.items.map(([val, lbl]) => h("option", { value: val, selected: fn === val }, lbl)),
              ),
            ),
          ),
        ),

        isSh
          ? shBundles.length
            ? h(
                "label",
                { class: "field" },
                "SmartHome-Zielgerät",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      const v = e.target.value !== "" ? Number(e.target.value) : null;
                      cfg.bundle_id = v;
                      stepObj.bundle_id = v;
                      onMutate(true);
                    },
                  },
                  [
                    h("option", { value: "", selected: cfg.bundle_id === null || cfg.bundle_id === undefined }, "– SmartHome-Gerät wählen –"),
                    h("option", { value: "-2", selected: Number(cfg.bundle_id) === -2 }, "★ Aktive Auswahl (über Auswahl-Taste)"),
                    fn !== "smarthome_temp"
                      ? h("option", { value: "-1", selected: Number(cfg.bundle_id) === -1 }, `✦ Alle passenden Geräte (${listBundles.length})`)
                      : null,
                    ...listBundles.map((b) =>
                      h("option", { value: String(b.id), selected: Number(cfg.bundle_id) === b.id }, `${b.name} (${b.type})`),
                    ),
                  ],
                ),
              )
            : h(
                "div",
                { class: "status-banner warn" },
                "Keine SmartHome-Geräte geladen. ",
                h("button", { type: "button", class: "sm", onclick: () => openHardwareModal("smarthome") }, "SmartHome verbinden"),
              )
          : null,

        isDl
          ? targets.length
            ? h(
                "label",
                { class: "field" },
                "Direkt-LED-Ziel",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      cfg.direct_target_id = e.target.value || null;
                      stepObj.direct_target_id = cfg.direct_target_id;
                      onMutate(true);
                    },
                  },
                  [
                    h("option", { value: "__selected__", selected: cfg.direct_target_id === "__selected__" }, "★ Aktive LED-Auswahl"),
                    h("option", { value: "__all__", selected: cfg.direct_target_id === "__all__" }, `✦ Alle Direkt-LEDs (${targets.length})`),
                    ...targets.map((t) => h("option", { value: t.id, selected: (cfg.direct_target_id || targets[0]?.id) === t.id }, t.name)),
                  ],
                ),
              )
            : h(
                "div",
                { class: "status-banner info" },
                "Noch keine Direkt-LED eingerichtet. ",
                h("button", { type: "button", class: "sm", onclick: () => openHardwareModal("leds") }, "Direkt-LED hinzufügen"),
              )
          : null,

        isVar
          ? h(
              "label",
              { class: "field" },
              "Variablenname",
              h("input", {
                type: "text",
                value: cfg.variable_name || "",
                placeholder: "z. B. encoder_val",
                onchange: (e) => {
                  cfg.variable_name = e.target.value.trim();
                  onMutate(true);
                },
              }),
            )
          : null,

        fn === "app_volume"
          ? h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                "Programm / App-Name (Hintergrund-Service)",
                h("input", {
                  type: "text",
                  list: "mpAudioAppSuggestions",
                  placeholder: "z. B. Spotify, Discord, Chrome",
                  value: cfg.app_name || "",
                  onchange: (e) => {
                    cfg.app_name = e.target.value.trim();
                    onMutate(true);
                  },
                }),
                h(
                  "datalist",
                  { id: "mpAudioAppSuggestions" },
                  ["Spotify", "Discord", "Chrome", "Firefox", "Edge", "VLC", "Steam", "OBS", "Zoom", "Teams"].map((n) =>
                    h("option", { value: n }),
                  ),
                ),
              ),
              h(
                "label",
                { class: "field" },
                "Schrittweite je Rastung (%)",
                h("input", {
                  type: "number",
                  min: "1",
                  max: "50",
                  value: String(cfg.step ?? 5),
                  onchange: (e) => {
                    cfg.step = Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 5)));
                    onMutate(true);
                  },
                }),
              ),
            )
          : null,

        fn === "pc_scroll"
          ? h(
              "label",
              { class: "field" },
              "Scroll- / Navigations-Funktion",
              h(
                "select",
                {
                  onchange: (e) => {
                    cfg.scroll_mode = e.target.value;
                    onMutate(true);
                  },
                },
                ENCODER_SCROLL_MODES.map(([v, l]) => h("option", { value: v, selected: (cfg.scroll_mode || "arrows_ud") === v }, l)),
              ),
            )
          : null,

        fn === "pc_hotkey"
          ? h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                "Rechts drehen (CW) · Tasten (+)",
                h("input", {
                  type: "text",
                  class: "mono",
                  placeholder: "z. B. CTRL+RIGHT",
                  value: (cfg.cw_keys || ["RIGHT"]).join("+"),
                  onchange: (e) => {
                    cfg.cw_keys = e.target.value.split("+").map((s) => s.trim()).filter(Boolean);
                    onMutate(true);
                  },
                }),
              ),
              h(
                "label",
                { class: "field" },
                "Links drehen (CCW) · Tasten (+)",
                h("input", {
                  type: "text",
                  class: "mono",
                  placeholder: "z. B. CTRL+LEFT",
                  value: (cfg.ccw_keys || ["LEFT"]).join("+"),
                  onchange: (e) => {
                    cfg.ccw_keys = e.target.value.split("+").map((s) => s.trim()).filter(Boolean);
                    onMutate(true);
                  },
                }),
              ),
            )
          : null,

        !isPc
          ? h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                `Schrittweite pro Rastung (${isVar ? "Stufen" : unitLabel})`,
                h("input", {
                  type: "number",
                  step: fn === "smarthome_temp" ? "0.5" : "1",
                  min: fn === "smarthome_temp" ? "0.5" : "1",
                  max: "180",
                  value: String(cfg.step ?? encoderFnDefaults(fn).step ?? 5),
                  onchange: (e) => {
                    const num = Number(e.target.value);
                    cfg.step = Number.isFinite(num) && num > 0 ? num : (encoderFnDefaults(fn).step ?? 5);
                    onMutate(true);
                  },
                }),
              ),
              h(
                "label",
                { class: "field" },
                "Verhalten an Grenzen",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      cfg.bounds = e.target.value;
                      onMutate(true);
                    },
                  },
                  [
                    ["clamp", "Bei Min/Max stoppen (Clamp)"],
                    ["wrap", "Umlauf (0 ↔ Max)"],
                    ["bounce", "Richtung umkehren (Bounce)"],
                  ].map(([v, l]) => h("option", { value: v, selected: (cfg.bounds || "clamp") === v }, l)),
                ),
              ),
              h(
                "label",
                { class: "field" },
                `Minimum${isVar ? "" : ` (${unitLabel})`}`,
                h("input", {
                  type: "number",
                  step: fn === "smarthome_temp" ? "0.5" : "1",
                  value: String(cfg.min ?? encoderFnDefaults(fn).min ?? 0),
                  onchange: (e) => {
                    cfg.min = Number(e.target.value);
                    onMutate(true);
                  },
                }),
              ),
              h(
                "label",
                { class: "field" },
                `Maximum${isVar ? "" : ` (${unitLabel})`}`,
                h("input", {
                  type: "number",
                  step: fn === "smarthome_temp" ? "0.5" : "1",
                  value: String(cfg.max ?? encoderFnDefaults(fn).max ?? 100),
                  onchange: (e) => {
                    cfg.max = Number(e.target.value);
                    onMutate(true);
                  },
                }),
              ),
            )
          : null,

        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Drehgeber drücken (Optional)",
            h(
              "select",
              {
                onchange: (e) => {
                  cfg.press_action = e.target.value;
                  onMutate(true);
                },
              },
              allowedPressOptions.map((k) =>
                h("option", { value: k, selected: (cfg.press_action || "none") === k }, ENCODER_PRESS_LABELS[k] || k),
              ),
            ),
          ),
          cfg.press_action === "hotkey"
            ? h(
                "label",
                { class: "field" },
                "Druck-Hotkey (+)",
                h("input", {
                  type: "text",
                  class: "mono",
                  placeholder: "z. B. ENTER oder CTRL+M",
                  value: (cfg.press_keys || ["ENTER"]).join("+"),
                  onchange: (e) => {
                    cfg.press_keys = e.target.value.split("+").map((s) => s.trim()).filter(Boolean);
                    onMutate(true);
                  },
                }),
              )
            : cfg.press_action === "reset" && !isPc
              ? h(
                  "label",
                  { class: "field" },
                  `Standard- / Reset-Wert${isVar ? "" : ` (${unitLabel})`}`,
                  h("input", {
                    type: "number",
                    step: fn === "smarthome_temp" ? "0.5" : "1",
                    value: String(cfg.reset_value ?? encoderFnDefaults(fn).reset_value ?? 50),
                    onchange: (e) => {
                      cfg.reset_value = Number(e.target.value);
                      onMutate(true);
                    },
                  }),
                )
              : null,
        ),
      ),
    );
    return fields;
  }

  if (act === "cycle_target") {
    const names = isSmartHome
      ? shBundles.map((b) => b.name)
      : targets.map((t) => t.name || t.id);
    const previewList = stepObj.include_all_target !== false && names.length > 1 ? [...names, "Alle LEDs"] : names;
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Richtung",
          h(
            "select",
            {
              onchange: (e) => {
                stepObj.step = Number(e.target.value) || 1;
                onMutate();
              },
            },
            [
              h("option", { value: "1", selected: Number(stepObj.step ?? 1) >= 0 }, "Nächste LED (+1)"),
              h("option", { value: "-1", selected: Number(stepObj.step ?? 1) < 0 }, "Vorherige LED (−1)"),
            ],
          ),
        ),
        h(
          "label",
          { class: "row-inline", style: "align-self:end; min-height:40px; cursor:pointer; font-size:13px;" },
          h("input", {
            type: "checkbox",
            checked: stepObj.include_all_target !== false,
            onchange: (e) => {
              stepObj.include_all_target = e.target.checked;
              onMutate();
            },
          }),
          "„Alle LEDs“ im Wechsel einschließen",
        ),
        h(
          "div",
          { class: "field", style: "grid-column:1 / -1" },
          h("label", {}, "Bedeutung von „Alle auswählen“"),
          h(
            "select",
            {
              onchange: (e) => {
                if (state?.active) {
                  state.active.all_targets_mode = e.target.value === "connected" ? "connected" : "all";
                }
                onMutate();
              },
            },
            [
              h("option", { value: "all", selected: state?.active?.all_targets_mode !== "connected" }, "Option B: Alle konfigurierten LEDs (auch offline)"),
              h("option", { value: "connected", selected: state?.active?.all_targets_mode === "connected" }, "Option A: Nur aktuell verbundene LEDs"),
            ],
          ),
        ),
      ),
      h(
        "div",
        { class: "status-banner info" },
        previewList.length
          ? `Wechsel-Reihenfolge: ${previewList.join(" → ")}`
          : isSmartHome
            ? "SmartHome-Geräte verbinden, um zwischen ihnen zu wechseln."
            : "Mindestens 2 Direkt-LEDs unter „Pins & LEDs → BLE-LEDs“ anlegen.",
      ),
    );
  }

  if (["toggle", "turn_on", "turn_off", "set_color", "step_brightness", "step_hue", "step_white", "mode_step", "ble_command", "select_target"].includes(act)) {
    const allowSelectedOpt = act !== "select_target";
    if (isSmartHome && !isSubStep) {
      fields.push(
        shBundles.length
          ? h(
              "label",
              { class: "field" },
              act === "select_target" ? "SmartHome-Licht auswählen" : "SmartHome-Bündel / Gerät",
              h(
                "select",
                {
                  onchange: (e) => {
                    stepObj.bundle_id = e.target.value !== "" ? Number(e.target.value) : null;
                    onMutate();
                  },
                },
                [
                  h("option", { value: "", selected: stepObj.bundle_id === null || stepObj.bundle_id === undefined }, "– SmartHome-Gerät wählen –"),
                  allowSelectedOpt
                    ? h("option", { value: "-2", selected: Number(stepObj.bundle_id) === -2 }, "★ Aktive Auswahl (über Auswahl-Taste)")
                    : null,
                  h("option", { value: "-1", selected: Number(stepObj.bundle_id) === -1 }, `✦ Alle steuerbaren Lichter (${shBundles.length})`),
                  ...shBundles.map((b) => h("option", { value: String(b.id), selected: Number(stepObj.bundle_id) === b.id }, b.name)),
                ],
              ),
            )
          : h(
              "div",
              { class: "status-banner warn" },
              "Keine SmartHome-Geräte geladen. ",
              h("button", { type: "button", class: "sm", onclick: () => openHardwareModal("smarthome") }, "SmartHome verbinden"),
            ),
      );
    } else if (isSmartHome && isSubStep) {
      fields.push(
        h(
          "label",
          { class: "field" },
          "SmartHome-Bündel-ID",
          shBundles.length
            ? h(
                "select",
                {
                  onchange: (e) => {
                    stepObj.bundle_id = e.target.value !== "" ? Number(e.target.value) : null;
                    onMutate();
                  },
                },
                [
                  h("option", { value: "", selected: stepObj.bundle_id === null || stepObj.bundle_id === undefined }, "– Gerät wählen –"),
                  allowSelectedOpt
                    ? h("option", { value: "-2", selected: Number(stepObj.bundle_id) === -2 }, "★ Aktive Auswahl")
                    : null,
                  h("option", { value: "-1", selected: Number(stepObj.bundle_id) === -1 }, `✦ Alle Lichter (${shBundles.length})`),
                  ...shBundles.map((b) => h("option", { value: String(b.id), selected: Number(stepObj.bundle_id) === b.id }, b.name)),
                ],
              )
            : h("input", {
                type: "number",
                placeholder: "Bündel-ID (-1 = Alle)",
                value: stepObj.bundle_id !== null && stepObj.bundle_id !== undefined ? String(stepObj.bundle_id) : "",
                onchange: (e) => {
                  stepObj.bundle_id = e.target.value !== "" ? Number(e.target.value) : null;
                  onMutate();
                },
              }),
        ),
      );
    } else if (targets.length) {
      const selectedTargetVal =
        stepObj.direct_target_id || (act === "select_target" ? "__all__" : targets[0]?.id || "");
      fields.push(
        h(
          "label",
          { class: "field" },
          act === "select_target" ? "Zu wählende LED (oder Alle)" : "Ziel-LED / BLE-Gerät",
          h(
            "select",
            {
              onchange: (e) => {
                stepObj.direct_target_id = e.target.value || null;
                onMutate();
              },
            },
            [
              allowSelectedOpt
                ? h(
                    "option",
                    { value: "__selected__", selected: selectedTargetVal === "__selected__" },
                    "★ Aktive Auswahl (folgt Auswahl-Taste)",
                  )
                : null,
              h(
                "option",
                { value: "__all__", selected: selectedTargetVal === "__all__" },
                `✦ Alle LEDs gleichzeitig (${targets.length})`,
              ),
              ...targets.map((t) => {
                const tLabel = { ble_gatt: "Bluetooth LE", gpio_pwm: "GPIO / PWM", neopixel: "WS2812", http_json: "WLAN / HTTP" }[t.transport] || t.transport;
                return h("option", { value: t.id, selected: selectedTargetVal === t.id }, `${t.name} (${tLabel})`);
              }),
            ],
          ),
        ),
      );
    } else {
      fields.push(
        h(
          "div",
          { class: "status-banner info" },
          "Noch keine Direkt-LED eingerichtet. ",
          h("button", { type: "button", class: "sm", onclick: () => openHardwareModal("leds") }, "BLE-LEDs scannen / hinzufügen"),
        ),
      );
    }
  }

  const selectedBundleObj = isSmartHome ? shBundles.find((b) => b.id === Number(stepObj.bundle_id)) : null;
  const bundleCaps = selectedBundleObj?.capabilities || { on: true, brightness: true, color: true, white: true };

  if (act === "turn_on" || act === "set_color") {
    const showColor = act === "set_color" && (!isSmartHome || !selectedBundleObj || bundleCaps.color !== false);
    const showBr = !isSmartHome || !selectedBundleObj || bundleCaps.brightness !== false;
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        showColor
          ? h(
              "label",
              { class: "field" },
              "Farbe",
              h("input", {
                type: "color",
                value: stepObj.color || "#ff9b3d",
                oninput: (e) => {
                  stepObj.color = e.target.value;
                  onMutate(false);
                },
              }),
            )
          : null,
        showBr
          ? h(
              "label",
              { class: "field" },
              "Helligkeit (% optional)",
              h("input", {
                type: "number",
                min: "0",
                max: "100",
                placeholder: "Unverändert",
                value: stepObj.brightness !== undefined && stepObj.brightness !== null ? String(stepObj.brightness) : "",
                onchange: (e) => {
                  stepObj.brightness = e.target.value === "" ? undefined : Math.max(0, Math.min(100, Number(e.target.value)));
                  onMutate();
                },
              }),
            )
          : h("div", { class: "status-banner info" }, "Dieses SmartHome-Gerät unterstützt nur Ein / Aus (Switch)."),
      ),
    );
  }

  if (act === "step_brightness" || act === "step_hue" || act === "step_white" || act === "mode_step" || act === "group_brightness") {
    fields.push(
      h(
        "label",
        { class: "field" },
        act === "step_hue" ? "Farbton-Schritt (°)" : "Schrittweite (% / Stufen, negativ = verringern)",
        h("input", {
          type: "number",
          min: "-100",
          max: "100",
          value: String(stepObj.step ?? (act === "step_hue" ? 24 : 15)),
          onchange: (e) => {
            stepObj.step = Number(e.target.value) || 0;
            onMutate();
          },
        }),
      ),
    );
  }

  if (act === "value_change") {
    if (!stepObj.value_change) {
      stepObj.value_change = {
        target_type: isSmartHome ? "smarthome" : stepObj.target_kind === "variable" ? "variable" : "direct_led",
        target_id: defaultDirectTargetId() || null,
        bundle_id: stepObj.bundle_id ?? null,
        property: "brightness",
        mode: "relative",
        start_value: 50,
        min: 0,
        max: 100,
        step: 10,
        direction: 1,
        bounds: "clamp",
      };
    }
    const vc = stepObj.value_change;
    fields.push(
      h(
        "div",
        { class: "card-box" },
        h("strong", {}, "Wertänderungs-Konfiguration"),
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Eigenschaft",
            h(
              "select",
              {
                onchange: (e) => {
                  vc.property = e.target.value;
                  onMutate();
                },
              },
              [
                ["brightness", "Helligkeit"],
                ["hue", "Farbton (0–360°)"],
                ["saturation", "Sättigung"],
                ["color_temp", "Farbtemperatur (K)"],
                ["white", "Weiß-Anteil"],
                ["volume", "Lautstärke"],
                ["effect_speed", "Effekt-Tempo"],
                ["value", "Variablen-Wert"],
              ].map(([v, l]) => h("option", { value: v, selected: vc.property === v }, l)),
            ),
          ),
          h(
            "label",
            { class: "field" },
            "Modus",
            h(
              "select",
              {
                onchange: (e) => {
                  vc.mode = e.target.value;
                  onMutate();
                },
              },
              [
                ["relative", "Relativ (± Schritt)"],
                ["absolute", "Absoluter Wert"],
                ["toggle", "Min ↔ Max Umschalten"],
                ["reset", "Auf Startwert zurücksetzen"],
              ].map(([v, l]) => h("option", { value: v, selected: vc.mode === v }, l)),
            ),
          ),
          vc.target_type === "variable"
            ? h(
                "label",
                { class: "field" },
                "Variablenname",
                h("input", {
                  type: "text",
                  value: vc.variable_name || "",
                  placeholder: "z. B. dim_level",
                  onchange: (e) => {
                    vc.variable_name = e.target.value.trim();
                    onMutate();
                  },
                }),
              )
            : vc.target_type === "smarthome"
              ? h(
                  "label",
                  { class: "field" },
                  "SmartHome-Bündel",
                  h(
                    "select",
                    {
                      onchange: (e) => {
                        vc.bundle_id = e.target.value ? Number(e.target.value) : null;
                        onMutate();
                      },
                    },
                    [
                      h("option", { value: "", selected: !vc.bundle_id }, "– wählen –"),
                      ...shBundles.map((b) => h("option", { value: String(b.id), selected: Number(vc.bundle_id) === b.id }, b.name)),
                    ],
                  ),
                )
              : null,
          h(
            "label",
            { class: "field" },
            "Grenzen (Bounds)",
            h(
              "select",
              {
                onchange: (e) => {
                  vc.bounds = e.target.value;
                  onMutate();
                },
              },
              [
                ["clamp", "Bei Min/Max stoppen"],
                ["wrap", "Umlauf (Wrap)"],
                ["bounce", "Richtung umkehren"],
              ].map(([v, l]) => h("option", { value: v, selected: (vc.bounds || "clamp") === v }, l)),
            ),
          ),
          h(
            "label",
            { class: "field" },
            "Min",
            h("input", {
              type: "number",
              value: String(vc.min ?? 0),
              onchange: (e) => {
                vc.min = Number(e.target.value) || 0;
                onMutate();
              },
            }),
          ),
          h(
            "label",
            { class: "field" },
            "Max",
            h("input", {
              type: "number",
              value: String(vc.max ?? 100),
              onchange: (e) => {
                vc.max = Number(e.target.value) || 100;
                onMutate();
              },
            }),
          ),
          h(
            "label",
            { class: "field" },
            "Schrittweite (Step)",
            h("input", {
              type: "number",
              value: String(vc.step ?? 10),
              onchange: (e) => {
                vc.step = Number(e.target.value) || 1;
                onMutate();
              },
            }),
          ),
          h(
            "label",
            { class: "field" },
            "Richtung",
            h(
              "select",
              {
                onchange: (e) => {
                  vc.direction = Number(e.target.value) < 0 ? -1 : 1;
                  onMutate();
                },
              },
              [
                h("option", { value: "1", selected: (vc.direction ?? 1) >= 0 }, "Erhöhen (+1)"),
                h("option", { value: "-1", selected: (vc.direction ?? 1) < 0 }, "Verringern (−1)"),
              ],
            ),
          ),
        ),
      ),
    );
  }

  if (act === "set_bundle") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "SmartHome JSON-Wert",
        h("input", {
          type: "text",
          class: "mono",
          value: JSON.stringify(stepObj.value || { on: true, brightness: 80 }),
          onchange: (e) => {
            try {
              stepObj.value = JSON.parse(e.target.value);
              onMutate();
            } catch {
              toast("Ungültiges JSON-Format für SmartHome-Wert.");
            }
          },
        }),
      ),
    );
  }

  if (act === "group_toggle" || act === "group_brightness") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "SmartHome-Gruppe",
        shGroups.length
          ? h(
              "select",
              {
                onchange: (e) => {
                  stepObj.group_id = e.target.value ? Number(e.target.value) : null;
                  onMutate();
                },
              },
              [
                h("option", { value: "", selected: !stepObj.group_id }, "– Gruppe wählen –"),
                ...shGroups.map((g) => h("option", { value: String(g.id), selected: Number(stepObj.group_id) === g.id }, g.name)),
              ],
            )
          : h("input", {
              type: "number",
              placeholder: "Gruppen-ID (nach SmartHome-Verbindung verfügbar)",
              value: stepObj.group_id ? String(stepObj.group_id) : "",
              onchange: (e) => {
                stepObj.group_id = e.target.value ? Number(e.target.value) : null;
                onMutate();
              },
            }),
      ),
    );
  }

  if (act === "hotkey") {
    let isManualMode = false;
    let isRecording = false;

    const hintEl = h(
      "span",
      { class: "hotkey-recorder-hint" },
      "Auf das Feld klicken und gewünschte Tastenkombination auf der Tastatur drücken – wird sofort übernommen.",
    );

    const recorderInput = h("input", {
      type: "text",
      class: "mono hotkey-recorder-input",
      "data-hotkey-recorder": "1",
      readonly: "true",
      value: (stepObj.keys || []).join("+"),
      placeholder: "Klicken & Tastenkombination ausführen…",
      "aria-label": "Tastenkombination aufnehmen oder bearbeiten",
    });

    const manualBtn = h(
      "button",
      {
        type: "button",
        class: "sm ghost",
        title: "Tastenkombination manuell als Text eintippen (z. B. für F13–F24 oder Win+L)",
        "aria-pressed": "false",
      },
      "Manuell",
    );

    const wrap = h(
      "div",
      { class: "hotkey-recorder-wrap" },
      h(
        "div",
        { class: "hotkey-recorder-row" },
        recorderInput,
        (stepObj.keys || []).length
          ? h(
              "button",
              {
                type: "button",
                class: "sm ghost",
                title: "Aktuelle Tastenkombination löschen",
                onclick: () => {
                  stepObj.keys = [];
                  onMutate();
                },
              },
              "Leeren",
            )
          : null,
        manualBtn,
      ),
      hintEl,
    );

    const setRecordingUi = (active) => {
      isRecording = active && !isManualMode;
      wrap.classList.toggle("is-recording", isRecording);
      wrap.classList.toggle("is-manual", isManualMode);
      if (isManualMode) {
        recorderInput.removeAttribute("readonly");
        recorderInput.value = (stepObj.keys || []).join("+");
        hintEl.textContent = "Manuelle Eingabe aktiv (Tasten mit + trennen, z. B. Ctrl+Shift+M oder F13).";
      } else {
        recorderInput.setAttribute("readonly", "true");
        if (isRecording) {
          recorderInput.value = "";
          recorderInput.placeholder = "Jetzt Tastenkombination drücken…";
          hintEl.textContent = "● Aufnahme aktiv – jetzt gewünschte Tastenkombination auf der Tastatur drücken…";
        } else {
          recorderInput.value = (stepObj.keys || []).join("+");
          recorderInput.placeholder = "Klicken & Tastenkombination ausführen…";
          hintEl.textContent =
            "Auf das Feld klicken und gewünschte Tastenkombination auf der Tastatur drücken – wird sofort übernommen.";
        }
      }
    };

    recorderInput.addEventListener("focus", () => {
      if (!isManualMode && !isRecording) setRecordingUi(true);
    });
    recorderInput.addEventListener("click", () => {
      if (!isManualMode && !isRecording) setRecordingUi(true);
    });
    recorderInput.addEventListener("blur", () => {
      if (!isManualMode) setRecordingUi(false);
    });
    recorderInput.addEventListener("keydown", (e) => {
      if (isManualMode) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;

      const captured = normalizeHotkeyFromKeyboardEvent(e);
      if (!captured) {
        const modPreview = formatHotkeyModifierPreview(e);
        if (modPreview.length > 0) {
          recorderInput.value = `${modPreview.join("+")}+…`;
        }
        return;
      }

      stepObj.keys = captured;
      isRecording = false;
      wrap.classList.remove("is-recording");
      recorderInput.value = captured.join("+");
      recorderInput.blur();
      onMutate();
      saveProject(true).catch(() => {});
      toast(`Tastenkombination „${captured.join("+")}“ gespeichert.`);
    });
    recorderInput.addEventListener("keyup", (e) => {
      if (isManualMode || !isRecording) return;
      const modPreview = formatHotkeyModifierPreview(e);
      recorderInput.value = modPreview.length > 0 ? `${modPreview.join("+")}+…` : "";
    });
    recorderInput.addEventListener("change", (e) => {
      if (!isManualMode) return;
      stepObj.keys = e.target.value
        .split("+")
        .map((x) => x.trim())
        .filter(Boolean);
      onMutate();
    });

    manualBtn.addEventListener("click", () => {
      isManualMode = !isManualMode;
      manualBtn.setAttribute("aria-pressed", isManualMode ? "true" : "false");
      manualBtn.textContent = isManualMode ? "Aufnehmen" : "Manuell";
      setRecordingUi(!isManualMode);
      recorderInput.focus();
      if (isManualMode) recorderInput.select();
    });

    fields.push(
      h(
        "div",
        { class: "grid-2", style: "grid-template-columns:1fr;" },
        h("div", { class: "field" }, h("span", {}, "Tastenkombination (klicken & ausführen)"), wrap),
        h(
          "div",
          { class: "row-inline" },
          [
            ["Strg+C", ["Ctrl", "C"]],
            ["Strg+V", ["Ctrl", "V"]],
            ["Alt+Tab", ["Alt", "Tab"]],
            ["Mute", ["Ctrl", "Shift", "M"]],
            ["F13", ["F13"]],
          ].map(([lbl, keys]) =>
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: () => {
                  stepObj.keys = [...keys];
                  onMutate();
                },
              },
              lbl,
            ),
          ),
        ),
      ),
    );
  }

  if (act === "text") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "Textbaustein",
        h("input", {
          type: "text",
          value: stepObj.text || "",
          placeholder: "Text, der getippt werden soll…",
          onchange: (e) => {
            stepObj.text = e.target.value;
            onMutate();
          },
        }),
      ),
    );
  }

  if (act === "media") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "Medientaste",
        h(
          "select",
          {
            onchange: (e) => {
              stepObj.media = e.target.value;
              onMutate();
            },
          },
          [
            ["play_pause", "Play / Pause"],
            ["vol_up", "Lauter (+)"],
            ["vol_down", "Leiser (−)"],
            ["mute", "Stumm"],
            ["next", "Nächster Titel"],
            ["prev", "Vorheriger Titel"],
          ].map(([val, lbl]) => h("option", { value: val, selected: (stepObj.media || "play_pause") === val }, lbl)),
        ),
      ),
    );
  }

  if (act === "ble_command") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "BLE-GATT Hex-Payload (ohne 0x, z. B. 330101...)",
        h("input", {
          type: "text",
          class: "mono",
          placeholder: "3301010000000000000000000000000000000033",
          value: stepObj.ble_hex || "",
          onchange: (e) => {
            stepObj.ble_hex = e.target.value.trim();
            onMutate();
          },
        }),
      ),
    );
  }

  if (act === "next_profile") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "Wechsel-Richtung auf dem ESP32",
        h(
          "select",
          {
            onchange: (e) => {
              stepObj.step = Number(e.target.value) < 0 ? -1 : 1;
              onMutate();
            },
          },
          [
            h("option", { value: "1", selected: Number(stepObj.step ?? 1) >= 0 }, "Nächstes Profil (+1, zyklisch)"),
            h("option", { value: "-1", selected: Number(stepObj.step ?? 1) < 0 }, "Vorheriges Profil (−1, zyklisch)"),
          ],
        ),
      ),
    );
  }

  if (act === "set_profile") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "Ziel-Profil auf dem ESP32",
        h(
          "select",
          {
            onchange: (e) => {
              stepObj.target_profile_index = Number(e.target.value) || 0;
              onMutate();
            },
          },
          (project.profiles || []).map((pr, idx) =>
            h("option", { value: String(idx), selected: Number(stepObj.target_profile_index ?? 0) === idx }, `${idx + 1}. ${pr.name}`),
          ),
        ),
      ),
    );
  }

  if (act === "toggle_flag") {
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Merker (Flag 1–8)",
          h(
            "select",
            {
              onchange: (e) => {
                stepObj.flag_index = Number(e.target.value) || 0;
                onMutate();
              },
            },
            Array.from({ length: 8 }, (_, i) =>
              h("option", { value: String(i), selected: Number(stepObj.flag_index ?? 0) === i }, `Merker #${i + 1}`),
            ),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Zustand",
          h(
            "select",
            {
              onchange: (e) => {
                const v = e.target.value;
                stepObj.flag_value = v === "true" ? true : v === "false" ? false : null;
                onMutate();
              },
            },
            [
              ["toggle", "Umschalten (Ein ↔ Aus)"],
              ["true", "Auf Ein setzen"],
              ["false", "Auf Aus setzen"],
            ].map(([v, l]) =>
              h(
                "option",
                {
                  value: v,
                  selected:
                    (v === "true" && stepObj.flag_value === true) ||
                    (v === "false" && stepObj.flag_value === false) ||
                    (v === "toggle" && (stepObj.flag_value === null || stepObj.flag_value === undefined)),
                },
                l,
              ),
            ),
          ),
        ),
      ),
    );
  }

  if (act === "variable_set") {
    if (!stepObj.variable_op) stepObj.variable_op = { name: "counter_1", op: "add", value: 1 };
    const vo = stepObj.variable_op;
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Variablenname",
          h("input", {
            type: "text",
            value: vo.name || "",
            onchange: (e) => {
              vo.name = e.target.value.trim();
              onMutate();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Operation",
          h(
            "select",
            {
              onchange: (e) => {
                vo.op = e.target.value;
                onMutate();
              },
            },
            [
              ["set", "Wert setzen"],
              ["add", "Addieren (+)"],
              ["sub", "Subtrahieren (−)"],
              ["toggle", "Boolean umschalten"],
              ["reset", "Zurücksetzen"],
            ].map(([v, l]) => h("option", { value: v, selected: vo.op === v }, l)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Wert",
          h("input", {
            type: "text",
            value: vo.value !== undefined ? String(vo.value) : "",
            onchange: (e) => {
              const raw = e.target.value.trim();
              vo.value = raw === "true" ? true : raw === "false" ? false : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
              onMutate();
            },
          }),
        ),
      ),
    );
  }

  if (act === "timer_control") {
    if (!stepObj.timer_op) stepObj.timer_op = { timer_id: "timer_1", op: "start", interval_ms: 1000, repeat: true };
    const to = stepObj.timer_op;
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Timer-ID",
          h("input", {
            type: "text",
            value: to.timer_id || "timer_1",
            onchange: (e) => {
              to.timer_id = e.target.value.trim();
              onMutate();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Timer-Befehl",
          h(
            "select",
            {
              onchange: (e) => {
                to.op = e.target.value;
                onMutate();
              },
            },
            [
              ["start", "Starten"],
              ["stop", "Stoppen"],
              ["toggle", "Start / Stopp umschalten"],
              ["reset", "Zurücksetzen"],
            ].map(([v, l]) => h("option", { value: v, selected: to.op === v }, l)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Intervall (ms)",
          h("input", {
            type: "number",
            min: "100",
            value: String(to.interval_ms || 1000),
            onchange: (e) => {
              to.interval_ms = Math.max(100, Number(e.target.value) || 1000);
              onMutate();
            },
          }),
        ),
      ),
    );
  }

  if (act === "layer_switch" || act === "layer_toggle" || act === "layer_hold" || act === "layer_pop") {
    const layers = project.layers_config || [];
    fields.push(
      h(
        "label",
        { class: "field" },
        "Ziel-Ebene",
        layers.length
          ? h(
              "select",
              {
                onchange: (e) => {
                  stepObj.target_layer_id = e.target.value;
                  onMutate();
                },
              },
              layers.map((l) => h("option", { value: l.id, selected: stepObj.target_layer_id === l.id }, `${l.name} (${l.mode})`)),
            )
          : h("input", {
              type: "text",
              value: stepObj.target_layer_id || "layer_0",
              onchange: (e) => {
                stepObj.target_layer_id = e.target.value.trim();
                onMutate();
              },
            }),
      ),
    );
  }

  if (act === "led_group_set" || act === "led_effect_start" || act === "led_effect_stop") {
    if (!stepObj.led_group_op) stepObj.led_group_op = { group_id: project.led_groups?.[0]?.id || "grp_all", mode: "color", color: "#0284c7", brightness: 85, effect_kind: "pulse", speed_ms: 1200 };
    const lg = stepObj.led_group_op;
    fields.push(
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "LED-Gruppe",
          h(
            "select",
            {
              onchange: (e) => {
                lg.group_id = e.target.value;
                onMutate();
              },
            },
            [
              h("option", { value: "__all__", selected: lg.group_id === "__all__" }, "Alle LEDs"),
              ...(project.led_groups || []).map((g) => h("option", { value: g.id, selected: lg.group_id === g.id }, g.name)),
            ],
          ),
        ),
        act === "led_effect_start"
          ? h(
              "label",
              { class: "field" },
              "Effekt-Typ",
              h(
                "select",
                {
                  onchange: (e) => {
                    lg.effect_kind = e.target.value;
                    onMutate();
                  },
                },
                [
                  ["static", "Statisch"],
                  ["blink", "Blinken"],
                  ["pulse", "Pulsieren"],
                  ["fade", "Weicher Übergang"],
                  ["rainbow", "Regenbogen"],
                  ["chase", "Lauflicht (Chase)"],
                  ["gradient", "Farbverlauf"],
                ].map(([k, lbl]) =>
                  h("option", { value: k, selected: (lg.effect_kind || "pulse") === k }, lbl),
                ),
              ),
            )
          : null,
        act !== "led_effect_stop"
          ? h(
              "label",
              { class: "field" },
              "Farbe",
              h("input", {
                type: "color",
                value: lg.color || "#0284c7",
                onchange: (e) => {
                  lg.color = e.target.value;
                  onMutate();
                },
              }),
            )
          : null,
      ),
    );
  }

  if (act === "open_program") {
    const presets = systemPresets.length
      ? systemPresets
      : [
          { id: "calculator", label: "Taschenrechner öffnen" },
          { id: "notepad", label: "Editor / Notizen öffnen" },
          { id: "data_folder", label: "Macropad-Datenordner öffnen" },
          { id: "browser_smarthome", label: "SmartHome Web-Oberfläche öffnen" },
        ];
    fields.push(
      h(
        "label",
        { class: "field" },
        "Erlaubtes System-Preset (Desktop-App)",
        h(
          "select",
          {
            onchange: (e) => {
              stepObj.program_preset = e.target.value;
              onMutate();
            },
          },
          [
            h("option", { value: "", selected: !stepObj.program_preset }, "– Aktion wählen –"),
            ...presets.map((p) => h("option", { value: p.id, selected: stepObj.program_preset === p.id }, p.label)),
          ],
        ),
      ),
    );
  }

  if (act === "app_volume") {
    const mode = stepObj.volume_mute ? "mute" : stepObj.volume_percent !== undefined ? "set" : "delta";
    fields.push(
      h(
        "div",
        { class: "card-box" },
        h(
          "label",
          { class: "field" },
          "Programm / App-Name (über Laptop-Hintergrundservice)",
          h("input", {
            type: "text",
            list: "mpAudioAppSuggestionsBtn",
            placeholder: "z. B. Spotify, Discord, Chrome",
            value: stepObj.app_name || "",
            onchange: (e) => {
              stepObj.app_name = e.target.value.trim();
              onMutate();
            },
          }),
          h(
            "datalist",
            { id: "mpAudioAppSuggestionsBtn" },
            ["Spotify", "Discord", "Chrome", "Firefox", "Edge", "VLC", "Steam", "OBS", "Zoom", "Teams"].map((n) =>
              h("option", { value: n }),
            ),
          ),
        ),
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Modus",
            h(
              "select",
              {
                onchange: (e) => {
                  const m = e.target.value;
                  if (m === "mute") {
                    stepObj.volume_mute = true;
                    delete stepObj.volume_percent;
                    delete stepObj.volume_delta;
                  } else if (m === "set") {
                    delete stepObj.volume_mute;
                    stepObj.volume_percent = 50;
                    delete stepObj.volume_delta;
                  } else {
                    delete stepObj.volume_mute;
                    delete stepObj.volume_percent;
                    stepObj.volume_delta = stepObj.volume_delta ?? 5;
                  }
                  onMutate(true);
                },
              },
              [
                ["delta", "Lauter / Leiser (± %)"],
                ["set", "Fester Wert (%)"],
                ["mute", "Stumm umschalten"],
              ].map(([v, l]) => h("option", { value: v, selected: mode === v }, l)),
            ),
          ),
          mode === "delta"
            ? h(
                "label",
                { class: "field" },
                "Änderung (% · z. B. +5 oder -5)",
                h("input", {
                  type: "number",
                  min: "-100",
                  max: "100",
                  value: String(stepObj.volume_delta ?? 5),
                  onchange: (e) => {
                    stepObj.volume_delta = Math.max(-100, Math.min(100, Math.round(Number(e.target.value) || 0)));
                    onMutate();
                  },
                }),
              )
            : mode === "set"
              ? h(
                  "label",
                  { class: "field" },
                  "Ziel-Lautstärke (%)",
                  h("input", {
                    type: "number",
                    min: "0",
                    max: "100",
                    value: String(stepObj.volume_percent ?? 50),
                    onchange: (e) => {
                      stepObj.volume_percent = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
                      onMutate();
                    },
                  }),
                )
              : h("div", { class: "small muted" }, "Schaltet den Ton der App beim Drücken stumm / aktiv."),
        ),
      ),
    );
  }

  if (act === "cross_pad_action") {
    fields.push(
      h(
        "label",
        { class: "field" },
        "Ziel-Macropad (Cross-Controller)",
        h(
          "select",
          {
            onchange: (e) => {
              stepObj.target_controller_id = e.target.value || null;
              onMutate();
            },
          },
          [
            h("option", { value: "", selected: !stepObj.target_controller_id }, "– Controller wählen –"),
            ...allProjects.map((mp) => h("option", { value: mp.id, selected: stepObj.target_controller_id === mp.id }, mp.name)),
          ],
        ),
      ),
    );
  }

  if (act === "flow" && !isSubStep) {
    fields.push(
      h(
        "div",
        { class: "status-banner info row-inline", style: "justify-content:space-between;" },
        h("span", {}, `Visueller Flow (${stepObj.flow_blocks?.length || 0} Blöcke)`),
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: () => window.StudioModules?.openFlowForBinding?.(stepObj),
          },
          "Im Flow-Editor öffnen →",
        ),
      ),
    );
  }

  return fields;
}

function renderSequenceOrToggleBuilder(rule, onMutate) {
  if (!Array.isArray(rule.sequence_steps)) rule.sequence_steps = [];
  const isMulti = rule.action === "multi_toggle";

  return h(
    "div",
    { class: "card-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h("strong", {}, isMulti ? "Zustände (werden bei jedem Auslösen weitergeschaltet)" : "Schritte der Sequenz / des Makros"),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => {
            rule.sequence_steps.push({
              id: uid("st"),
              action: "turn_on",
              target_kind: "direct_led",
              direct_target_id: defaultDirectTargetId() || null,
              delay_ms: isMulti ? 0 : 150,
            });
            onMutate();
          },
        },
        isMulti ? "+ Zustand" : "+ Schritt",
      ),
    ),
    rule.sequence_steps.length === 0
      ? h("div", { class: "meta-line" }, "Noch keine Schritte angelegt. Klicke oben auf „+“.")
      : rule.sequence_steps.map((st, sIdx) =>
          h(
            "div",
            { class: "step-item" },
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;" },
              h("strong", {}, isMulti ? `Zustand ${sIdx + 1}` : `Schritt ${sIdx + 1}`),
              h(
                "div",
                { class: "row-inline" },
                sIdx > 0
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm ghost",
                        title: "Nach oben",
                        onclick: () => {
                          const tmp = rule.sequence_steps[sIdx - 1];
                          rule.sequence_steps[sIdx - 1] = st;
                          rule.sequence_steps[sIdx] = tmp;
                          onMutate();
                        },
                      },
                      "↑",
                    )
                  : null,
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger ghost",
                    title: "Schritt entfernen",
                    onclick: () => {
                      rule.sequence_steps.splice(sIdx, 1);
                      onMutate();
                    },
                  },
                  "Entfernen",
                ),
              ),
            ),
            h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                "Aktion",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      const [tk, act] = e.target.value.split(":");
                      st.target_kind = tk;
                      st.action = act;
                      if (tk === "direct_led" && !st.direct_target_id) st.direct_target_id = defaultDirectTargetId() || null;
                      onMutate();
                    },
                  },
                  [
                    ["direct_led:turn_on", "LED Einschalten"],
                    ["direct_led:turn_off", "LED Ausschalten"],
                    ["direct_led:toggle", "LED Ein/Aus"],
                    ["direct_led:set_color", "LED Farbe setzen"],
                    ["direct_led:step_brightness", "LED Helligkeit ±"],
                    ["direct_led:cycle_target", "Aktive LED wechseln"],
                    ["direct_led:select_target", "Bestimmte LED / Alle wählen"],
                    ["smarthome:toggle", "SmartHome Ein/Aus"],
                    ["smarthome:turn_on", "SmartHome Einschalten"],
                    ["smarthome:turn_off", "SmartHome Ausschalten"],
                    ["smarthome:set_color", "SmartHome Farbe setzen"],
                    ["hid:hotkey", "Hotkey senden"],
                    ["hid:text", "Text tippen"],
                    ["hid:media", "Medientaste"],
                    ["ble:ble_command", "BLE Hex-Befehl"],
                    ["profile:next_profile", "Geräte-Profil wechseln"],
                    ["system:toggle_flag", "Merker umschalten"],
                    ["system:led_feedback", "Status-LED Bestätigung"],
                  ].map(([val, lbl]) => {
                    const curKey = `${st.target_kind || "direct_led"}:${st.action}`;
                    return h("option", { value: val, selected: curKey === val }, lbl);
                  }),
                ),
              ),
              !isMulti
                ? h(
                    "label",
                    { class: "field" },
                    "Pause davor (ms)",
                    h("input", {
                      type: "number",
                      min: "0",
                      max: "60000",
                      step: "50",
                      value: String(st.delay_ms || 0),
                      onchange: (e) => {
                        st.delay_ms = Math.max(0, Math.min(60000, Number(e.target.value) || 0));
                        onMutate();
                      },
                    }),
                  )
                : null,
            ),
            ...renderDynamicStepFields(st, onMutate, true),
          ),
        ),
  );
}

function renderSceneBuilder(rule, onMutate) {
  const shScenes = smarthomeTargets.scenes || [];
  const hasLegacySteps = Array.isArray(rule.steps) && rule.steps.length > 0;
  const currentSceneId = Number(rule.scene_id || 0);

  return h(
    "div",
    { class: "card-box" },
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h("strong", {}, "SmartHome-Server-Szene"),
      h("span", { class: "small muted" }, "Wird auf dem Server ausgeführt"),
    ),
    shScenes.length
      ? h(
          "label",
          { class: "field" },
          "Szene auf dem SmartHome-Server",
          h(
            "select",
            {
              onchange: (e) => {
                const sid = Number(e.target.value);
                rule.scene_id = Number.isInteger(sid) && sid > 0 ? sid : null;
                rule.target_kind = "smarthome";
                onMutate(true);
              },
            },
            [
              h("option", { value: "", selected: currentSceneId <= 0 }, "– Server-Szene auswählen –"),
              ...shScenes.map((sc) =>
                h(
                  "option",
                  { value: String(sc.id), selected: currentSceneId === Number(sc.id) },
                  `${sc.name} (#${sc.id}${sc.action_count ? ` · ${sc.action_count} Aktionen` : ""}${sc.enabled === false ? " · pausiert" : ""})`,
                ),
              ),
            ],
          ),
        )
      : h(
          "div",
          {},
          h(
            "label",
            { class: "field" },
            "Server-Szenen-ID",
            h("input", {
              type: "number",
              min: "1",
              placeholder: "z. B. 1",
              value: currentSceneId > 0 ? String(currentSceneId) : "",
              onchange: (e) => {
                const sid = Math.trunc(Number(e.target.value) || 0);
                rule.scene_id = sid > 0 ? sid : null;
                rule.target_kind = "smarthome";
                onMutate(true);
              },
            }),
          ),
          h(
            "p",
            { class: "small muted" },
            "Verbinde dich mit dem SmartHome-Server, um alle dort gespeicherten Szenen per Dropdown auszuwählen.",
          ),
        ),
    h(
      "label",
      { class: "row-inline", style: "font-size:12.5px; cursor:pointer; margin-top:6px;" },
      h("input", {
        type: "checkbox",
        checked: rule.wait_for_scene !== false,
        onchange: (e) => {
          rule.wait_for_scene = e.target.checked;
          onMutate(false);
        },
      }),
      "Auf Abschluss der Szene auf dem Server warten",
    ),
    hasLegacySteps
      ? h(
          "div",
          { class: "status-banner warn", style: "margin-top:8px;" },
          `Hinweis: Dieses Profil enthält noch ${rule.steps.length} alte lokale Szenen-Schritte. Bitte wähle oben eine Server-Szene.`,
          h(
            "button",
            {
              type: "button",
              class: "sm ghost",
              style: "margin-left:8px;",
              onclick: () => {
                delete rule.steps;
                onMutate(true);
              },
            },
            "Alte Schritte entfernen",
          ),
        )
      : null,
  );
}

function renderRuleEditorCard(ctrl, rule, idxInVisible, totalVisible) {
  const isExpanded = editingRuleId === rule.id;
  const pIdx = activeProfileIndex();
  const isGlobal = rule.profile_index === null || rule.profile_index === undefined;
  const triggers = ctrl.kind === "encoder" ? ENCODER_TRIGGERS : BUTTON_TRIGGERS;
  const condStr = formatConditionShort(rule.condition);
  const notes = actionCapabilityNotice(rule);

  const onMutate = (rerenderFull = true) => {
    markDirty();
    renderPadGrid();
    if (rerenderFull) renderInspector();
  };

  const card = h(
    "div",
    {
      class: `rule-card${rule.disabled ? " is-disabled" : ""}`,
      draggable: "true",
      ondragstart: (e) => {
        dragRuleId = rule.id;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", rule.id);
      },
      ondragover: (e) => {
        e.preventDefault();
        card.classList.add("drag-over");
      },
      ondragleave: () => card.classList.remove("drag-over"),
      ondrop: (e) => {
        e.preventDefault();
        card.classList.remove("drag-over");
        if (!dragRuleId || dragRuleId === rule.id) return;
        const fromIdx = ctrl.bindings.findIndex((x) => x.id === dragRuleId);
        const toIdx = ctrl.bindings.findIndex((x) => x.id === rule.id);
        if (fromIdx >= 0 && toIdx >= 0) {
          const [moved] = ctrl.bindings.splice(fromIdx, 1);
          ctrl.bindings.splice(toIdx, 0, moved);
          ctrl.bindings.forEach((b, i) => {
            b.order = i;
          });
          dragRuleId = null;
          onMutate(true);
        }
      },
    },
    h(
      "div",
      { class: "rule-card-head" },
      h(
        "div",
        { class: "row-inline" },
        h("span", { class: "rule-drag-handle", title: "Zum Sortieren ziehen", "aria-label": "Reihenfolge per Ziehen ändern" }, "⋮⋮"),
        h(
          "input",
          {
            type: "checkbox",
            checked: !rule.disabled,
            title: "Regel aktivieren / deaktivieren",
            "aria-label": `Regel ${triggerLabel(rule.trigger)} aktiv`,
            onchange: (e) => {
              rule.disabled = !e.target.checked;
              onMutate(true);
            },
          },
        ),
        h("span", { class: "rule-trigger-title" }, rule.action === "encoder_function" ? "Drehgeber (↻/↺ + opt. Druck)" : triggerLabel(rule.trigger)),
      ),
      h(
        "div",
        { class: "row-inline" },
        idxInVisible > 0
          ? h(
              "button",
              {
                type: "button",
                class: "sm ghost btn-icon-sq",
                title: "Regel nach oben",
                "aria-label": "Regel nach oben verschieben",
                onclick: () => {
                  const pos = ctrl.bindings.findIndex((x) => x.id === rule.id);
                  if (pos > 0) {
                    const tmp = ctrl.bindings[pos - 1];
                    ctrl.bindings[pos - 1] = ctrl.bindings[pos];
                    ctrl.bindings[pos] = tmp;
                    ctrl.bindings.forEach((b, i) => (b.order = i));
                    onMutate(true);
                  }
                },
              },
              "↑",
            )
          : null,
        idxInVisible < totalVisible - 1
          ? h(
              "button",
              {
                type: "button",
                class: "sm ghost btn-icon-sq",
                title: "Regel nach unten",
                "aria-label": "Regel nach unten verschieben",
                onclick: () => {
                  const pos = ctrl.bindings.findIndex((x) => x.id === rule.id);
                  if (pos >= 0 && pos < ctrl.bindings.length - 1) {
                    const tmp = ctrl.bindings[pos + 1];
                    ctrl.bindings[pos + 1] = ctrl.bindings[pos];
                    ctrl.bindings[pos] = tmp;
                    ctrl.bindings.forEach((b, i) => (b.order = i));
                    onMutate(true);
                  }
                },
              },
              "↓",
            )
          : null,
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              editingRuleId = isExpanded ? null : rule.id;
              renderInspector();
            },
          },
          isExpanded ? "Fertig" : "Bearbeiten",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm danger ghost btn-icon-sq",
            title: "Regel löschen",
            "aria-label": "Regel löschen",
            onclick: () => {
              ctrl.bindings = ctrl.bindings.filter((x) => x.id !== rule.id);
              ctrl.bindings.forEach((b, i) => (b.order = i));
              if (editingRuleId === rule.id) editingRuleId = null;
              onMutate(true);
            },
          },
          "×",
        ),
      ),
    ),
    h("div", { class: "rule-summary-line" }, formatRuleActionSummary(rule)),
    h(
      "div",
      { class: "rule-meta-notes" },
      h("span", { class: "rule-note" }, isGlobal ? "Alle Profile" : project.profiles?.[rule.profile_index ?? pIdx]?.name || `Profil ${(rule.profile_index ?? pIdx) + 1}`),
      rule.delay_ms > 0 ? h("span", { class: "rule-note" }, `Verzögert: ${rule.delay_ms} ms`) : null,
      (rule.trigger === "long_press" || rule.trigger === "hold_repeat" || rule.trigger === "enc_long" || rule.trigger === "enc_hold_repeat")
        ? h("span", { class: "rule-note" }, `Haltezeit: ${rule.hold_ms || 650} ms`)
        : null,
      condStr ? h("span", { class: "rule-note" }, condStr) : null,
      notes.map((n) => h("span", { class: `rule-note${n.warn ? " warn" : ""}` }, n.text)),
    ),
  );

  if (isExpanded) {
    const currentGroupKey =
      rule.action === "encoder_function"
        ? "encoder:encoder_function"
        : `${rule.target_kind || (rule.action === "next_profile" || rule.action === "set_profile" ? "profile" : "direct_led")}:${rule.action}`;
    const showHold = ["long_press", "hold_repeat", "enc_long", "enc_hold_repeat"].includes(rule.trigger);
    const showRepeat = ["hold_repeat", "enc_hold_repeat"].includes(rule.trigger);
    const visibleActionGroups = ACTION_GROUPS.filter((grp) => !grp.encoderOnly || ctrl.kind === "encoder");

    card.append(
      h(
        "div",
        { class: "card-box", style: "background:var(--surf);" },
        h(
          "div",
          { class: "grid-2" },
          rule.action === "encoder_function"
            ? h(
                "div",
                { class: "field" },
                "Auslöser",
                h("div", { class: "meta-line", style: "padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);" }, "Rechts (↻) / Links (↺) + opt. Druck"),
              )
            : h(
                "label",
                { class: "field" },
                "Auslöser",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      rule.trigger = e.target.value;
                      onMutate(true);
                    },
                  },
                  triggers.map(([v, l]) => h("option", { value: v, selected: rule.trigger === v }, l)),
                ),
              ),
          h(
            "label",
            { class: "field" },
            "Profil-Gültigkeit",
            h(
              "select",
              {
                onchange: (e) => {
                  rule.profile_index = e.target.value === "global" ? null : Number(e.target.value);
                  onMutate(true);
                },
              },
              [
                h("option", { value: "global", selected: rule.profile_index === null || rule.profile_index === undefined }, "Alle Profile (Global)"),
                ...(project.profiles || []).map((pr, idx) =>
                  h("option", { value: String(idx), selected: Number(rule.profile_index) === idx }, `Nur ${pr.name}`),
                ),
              ],
            ),
          ),
        ),
        rule.trigger === "chord"
          ? h(
              "label",
              { class: "field" },
              "Kombinations-Tasten (IDs mit Komma getrennt, z. B. btn_1,btn_2)",
              h("input", {
                type: "text",
                class: "mono",
                value: (rule.combo_keys || [ctrl.id]).join(","),
                onchange: (e) => {
                  rule.combo_keys = e.target.value.split(",").map((s) => s.trim()).filter(Boolean);
                  onMutate(true);
                },
              }),
            )
          : null,
        h(
          "label",
          { class: "field" },
          "Aktionstyp",
          h(
            "select",
            {
              onchange: (e) => {
                const [tk, act] = e.target.value.split(":");
                rule.action = act;
                if (act === "encoder_function") {
                  rule.trigger = "cw";
                  rule.encoder_config = rule.encoder_config || createDefaultEncoderConfig(project.profiles?.[pIdx]);
                  const defs = encoderFnDefaults(rule.encoder_config.fn);
                  rule.target_kind = defs.target_kind;
                  rule.bundle_id = rule.encoder_config.bundle_id ?? null;
                  rule.direct_target_id = rule.encoder_config.direct_target_id ?? null;
                } else {
                  rule.target_kind = tk;
                }
                if (rule.target_kind === "direct_led" && !rule.direct_target_id && act !== "encoder_function") {
                  rule.direct_target_id = defaultDirectTargetId() || null;
                }
                if (act === "next_profile") {
                  rule.profile_index = null;
                  if (rule.step === undefined) rule.step = 1;
                }
                if (act === "set_profile") {
                  if (rule.target_profile_index === null || rule.target_profile_index === undefined) {
                    rule.target_profile_index = 0;
                  }
                  rule.profile_index = null;
                }
                if (act === "flow" && (!rule.flow_blocks || !rule.flow_blocks.length)) {
                  rule.flow_blocks = [
                    { id: uid("blk"), kind: "action", label: "Schritt 1", step: { action: "toggle", target_kind: "direct_led", direct_target_id: defaultDirectTargetId() || null } },
                  ];
                }
                if (act === "sequence" && (!rule.sequence_steps || !rule.sequence_steps.length)) {
                  rule.sequence_steps = [
                    { id: uid("st"), action: "turn_on", target_kind: "direct_led", direct_target_id: defaultDirectTargetId() || null, delay_ms: 0 },
                  ];
                }
                if (act === "multi_toggle" && (!rule.sequence_steps || !rule.sequence_steps.length)) {
                  rule.sequence_steps = [
                    { id: uid("st"), action: "turn_on", target_kind: "direct_led", direct_target_id: defaultDirectTargetId() || null, brightness: 40, delay_ms: 0 },
                    { id: uid("st"), action: "turn_on", target_kind: "direct_led", direct_target_id: defaultDirectTargetId() || null, brightness: 100, delay_ms: 0 },
                    { id: uid("st"), action: "turn_off", target_kind: "direct_led", direct_target_id: defaultDirectTargetId() || null, delay_ms: 0 },
                  ];
                }
                if (act === "scene" && (!rule.scene_id || Number(rule.scene_id) <= 0)) {
                  const firstScene = smarthomeTargets.scenes?.[0];
                  rule.scene_id = firstScene ? Number(firstScene.id) : null;
                  rule.wait_for_scene = rule.wait_for_scene !== false;
                }
                if (act === "app_volume") {
                  rule.app_name = rule.app_name || "";
                  if (rule.volume_delta === undefined && rule.volume_percent === undefined && !rule.volume_mute) {
                    rule.volume_delta = 5;
                  }
                }
                onMutate(true);
              },
            },
            visibleActionGroups.map((grp) =>
              h(
                "optgroup",
                { label: grp.label },
                grp.items.map(([val, lbl]) => h("option", { value: val, selected: currentGroupKey === val }, lbl)),
              ),
            ),
          ),
        ),
        ...(rule.action === "sequence" || rule.action === "multi_toggle"
          ? [renderSequenceOrToggleBuilder(rule, () => onMutate(true))]
          : rule.action === "scene"
            ? [renderSceneBuilder(rule, () => onMutate(true))]
            : renderDynamicStepFields(rule, (full = true) => onMutate(full), false)),
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Verzögerung vor Ausführung (ms)",
            h("input", {
              type: "number",
              min: "0",
              max: "60000",
              step: "50",
              value: String(rule.delay_ms || 0),
              onchange: (e) => {
                rule.delay_ms = Math.max(0, Math.min(60000, Number(e.target.value) || 0));
                onMutate(true);
              },
            }),
          ),
          showHold
            ? h(
                "label",
                { class: "field" },
                "Haltezeit bis Auslösung (ms)",
                h("input", {
                  type: "number",
                  min: "150",
                  max: "5000",
                  step: "50",
                  value: String(rule.hold_ms || 650),
                  onchange: (e) => {
                    rule.hold_ms = Math.max(150, Math.min(5000, Number(e.target.value) || 650));
                    onMutate(true);
                  },
                }),
              )
            : null,
          showRepeat
            ? h(
                "label",
                { class: "field" },
                "Wiederhol-Intervall (ms)",
                h("input", {
                  type: "number",
                  min: "80",
                  max: "5000",
                  step: "20",
                  value: String(rule.repeat_ms || 180),
                  onchange: (e) => {
                    rule.repeat_ms = Math.max(80, Math.min(5000, Number(e.target.value) || 180));
                    onMutate(true);
                  },
                }),
              )
            : null,
        ),
        h(
          "div",
          { class: "card-box" },
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;" },
            h("strong", {}, "Ausführungsbedingung"),
            h(
              "button",
              {
                type: "button",
                class: "sm ghost",
                onclick: () => {
                  if (!rule.compound_condition) {
                    rule.compound_condition = {
                      operator: "AND",
                      clauses: [rule.condition && rule.condition.kind !== "always" ? { ...rule.condition } : { kind: "always" }],
                    };
                  } else {
                    rule.compound_condition.clauses.push({ kind: "always" });
                  }
                  onMutate(true);
                },
              },
              "+ UND/ODER-Prüfung",
            ),
          ),
          rule.compound_condition && Array.isArray(rule.compound_condition.clauses)
            ? h(
                "div",
                { class: "grid-2", style: "grid-template-columns:1fr; gap:8px;" },
                h(
                  "select",
                  {
                    onchange: (e) => {
                      rule.compound_condition.operator = e.target.value;
                      onMutate(true);
                    },
                  },
                  [
                    h("option", { value: "AND", selected: rule.compound_condition.operator === "AND" }, "Alle Bedingungen müssen wahr sein (UND)"),
                    h("option", { value: "OR", selected: rule.compound_condition.operator === "OR" }, "Mindestens eine Bedingung wahr (ODER)"),
                  ],
                ),
                ...rule.compound_condition.clauses.map((cl, cIdx) =>
                  h(
                    "div",
                    { class: "row-inline" },
                    h(
                      "select",
                      {
                        style: "flex:1;",
                        onchange: (e) => {
                          cl.kind = e.target.value;
                          onMutate(true);
                        },
                      },
                      [
                        ["always", "Immer wahr"],
                        ["target_on", "Ziel Ein"],
                        ["target_off", "Ziel Aus"],
                        ["layer_active", "Ebene aktiv"],
                        ["profile_is", "Profil aktiv"],
                        ["variable_cmp", "Variable vergleichen"],
                        ["flag_on", "Merker Ein"],
                        ["flag_off", "Merker Aus"],
                      ].map(([v, l]) => h("option", { value: v, selected: cl.kind === v }, l)),
                    ),
                    cl.kind === "variable_cmp"
                      ? h("input", {
                          type: "text",
                          style: "width:90px;",
                          placeholder: "Variable",
                          value: cl.variable_name || "",
                          onchange: (e) => {
                            cl.variable_name = e.target.value.trim();
                            onMutate(true);
                          },
                        })
                      : null,
                    cl.kind === "variable_cmp"
                      ? h("input", {
                          type: "text",
                          style: "width:70px;",
                          placeholder: "Wert",
                          value: cl.compare_value !== undefined ? String(cl.compare_value) : "",
                          onchange: (e) => {
                            cl.compare_value = e.target.value;
                            onMutate(true);
                          },
                        })
                      : null,
                    cl.kind === "layer_active"
                      ? h("input", {
                          type: "text",
                          style: "width:90px;",
                          placeholder: "layer_0",
                          value: cl.layer_id || "",
                          onchange: (e) => {
                            cl.layer_id = e.target.value.trim();
                            onMutate(true);
                          },
                        })
                      : null,
                    cl.kind === "profile_is"
                      ? h(
                          "select",
                          {
                            style: "width:130px;",
                            onchange: (e) => {
                              cl.profile_index = Number(e.target.value) || 0;
                              onMutate(true);
                            },
                          },
                          (project.profiles || []).map((pr, prIdx) =>
                            h("option", { value: String(prIdx), selected: Number(cl.profile_index ?? 0) === prIdx }, `${prIdx + 1}. ${pr.name}`),
                          ),
                        )
                      : null,
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger ghost btn-icon-sq",
                        "aria-label": "Bedingung entfernen",
                        title: "Bedingung entfernen",
                        onclick: () => {
                          rule.compound_condition.clauses.splice(cIdx, 1);
                          if (!rule.compound_condition.clauses.length) delete rule.compound_condition;
                          onMutate(true);
                        },
                      },
                      "×",
                    ),
                  ),
                ),
              )
            : h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "Bedingung",
                  h(
                    "select",
                    {
                      onchange: (e) => {
                        if (!rule.condition) rule.condition = { kind: "always" };
                        rule.condition.kind = e.target.value;
                        if ((e.target.value === "target_on" || e.target.value === "target_off") && !rule.condition.target_id) {
                          rule.condition.target_id = defaultDirectTargetId() || null;
                        }
                        if (e.target.value === "profile_is" && rule.condition.profile_index === undefined) {
                          rule.condition.profile_index = 0;
                        }
                        onMutate(true);
                      },
                    },
                    [
                      ["always", "Immer ausführen"],
                      ["target_on", "Nur wenn Ziel-LED Ein ist"],
                      ["target_off", "Nur wenn Ziel-LED Aus ist"],
                      ["profile_is", "Nur wenn bestimmtes Profil aktiv ist"],
                      ["encoder_mode_is", "Nur bei bestimmtem Drehgeber-Modus"],
                      ["layer_active", "Nur wenn Ebene aktiv ist"],
                      ["flag_on", "Nur wenn Merker Ein ist"],
                      ["flag_off", "Nur wenn Merker Aus ist"],
                      ["smarthome_connected", "Nur wenn SmartHome verbunden ist"],
                    ].map(([v, l]) => h("option", { value: v, selected: (rule.condition?.kind || "always") === v }, l)),
                  ),
                ),
                (rule.condition?.kind === "target_on" || rule.condition?.kind === "target_off")
                  ? h(
                      "label",
                      { class: "field" },
                      "Prüf-Ziel",
                      h(
                        "select",
                        {
                          onchange: (e) => {
                            rule.condition.target_id = e.target.value || null;
                            onMutate(true);
                          },
                        },
                        [
                          h("option", { value: "__selected__", selected: rule.condition?.target_id === "__selected__" }, "★ Aktive LED-Auswahl"),
                          h("option", { value: "__all__", selected: rule.condition?.target_id === "__all__" }, "✦ Alle LEDs (mind. eine)"),
                          ...(project.direct_targets || []).map((t) =>
                            h("option", { value: t.id, selected: rule.condition?.target_id === t.id }, t.name),
                          ),
                        ],
                      ),
                    )
                  : rule.condition?.kind === "profile_is"
                    ? h(
                        "label",
                        { class: "field" },
                        "Aktives Profil",
                        h(
                          "select",
                          {
                            onchange: (e) => {
                              rule.condition.profile_index = Number(e.target.value) || 0;
                              onMutate(true);
                            },
                          },
                          (project.profiles || []).map((pr, prIdx) =>
                            h("option", { value: String(prIdx), selected: Number(rule.condition?.profile_index ?? 0) === prIdx }, `${prIdx + 1}. ${pr.name}`),
                          ),
                        ),
                      )
                  : rule.condition?.kind === "encoder_mode_is"
                    ? h(
                        "label",
                        { class: "field" },
                        "Drehgeber-Modus",
                        h(
                          "select",
                          {
                            onchange: (e) => {
                              rule.condition.encoder_mode = e.target.value;
                              onMutate(true);
                            },
                          },
                          [
                            ["brightness", "Helligkeit"],
                            ["hue", "Farbe (Hue)"],
                            ["white", "Weiß"],
                          ].map(([v, l]) => h("option", { value: v, selected: (rule.condition?.encoder_mode || "brightness") === v }, l)),
                        ),
                      )
                    : (rule.condition?.kind === "flag_on" || rule.condition?.kind === "flag_off")
                      ? h(
                          "label",
                          { class: "field" },
                          "Merker-Nummer",
                          h(
                            "select",
                            {
                              onchange: (e) => {
                                rule.condition.flag_index = Number(e.target.value) || 0;
                                onMutate(true);
                              },
                            },
                            Array.from({ length: 8 }, (_, i) =>
                              h("option", { value: String(i), selected: Number(rule.condition?.flag_index ?? 0) === i }, `Merker #${i + 1}`),
                            ),
                          ),
                        )
                      : null,
              ),
        ),
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between; flex-wrap:wrap;" },
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              onclick: () => window.StudioModules?.testBindingDirect?.(ctrl.id, rule),
            },
            "▶ Direkt testen",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                if (!Array.isArray(project.saved_macros)) project.saved_macros = [];
                const cloned = JSON.parse(JSON.stringify(rule));
                delete cloned.id;
                const autoName = `${ctrl.label} · ${triggerLabel(rule.trigger)}`;
                project.saved_macros.push({ id: uid("macro"), name: autoName, binding: cloned });
                markDirty();
                renderInspector();
                toast(`Vorlage „${autoName}“ gespeichert.`);
              },
            },
            "Als Vorlage speichern",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                const cloned = JSON.parse(JSON.stringify(rule));
                cloned.id = uid("b");
                cloned.order = ctrl.bindings.length;
                ctrl.bindings.push(cloned);
                editingRuleId = cloned.id;
                onMutate(true);
              },
            },
            "Regel duplizieren",
          ),
        ),
      ),
    );
  }

  return card;
}

// --- Inspector & Full Action Editor ---
function renderInspector() {
  const pane = $("#inspectorPane");
  if (!project) return;
  const ctrl = (project.controls || []).find((c) => c.id === selectedControlId) || project.controls?.[0];
  if (!ctrl) {
    setChildren(pane, h("p", { class: "meta-line" }, "Klicke links auf ein Symbol auf dem Macropad, um Aktionen zuzuweisen."));
    return;
  }
  selectedControlId = ctrl.id;
  if (promoteLegacyLayerMacros(ctrl)) {
    // Promoted seamlessly so all rules appear in the unified editor without duplicate execution
  }

  const pIdx = activeProfileIndex();
  const prof = project.profiles?.[pIdx];
  const pinSummary =
    ctrl.kind === "encoder"
      ? `GPIO ${ctrl.pin_a ?? "?"}/${ctrl.pin_b ?? "?"}/SW ${ctrl.pin_sw ?? "?"}`
      : project.wiring_mode === "matrix"
        ? `Matrix R${ctrl.matrix_row ?? 0}×C${ctrl.matrix_col ?? 0}`
        : `GPIO ${ctrl.pin ?? "?"}`;

  const visibleRules = getEffectiveRulesForControl(ctrl, pIdx, inspectorShowAllProfiles);
  const activeProfileRules = visibleRules.filter((r) => !r.disabled && r.action !== "none");
  const hasDblOrTrpRule = activeProfileRules.some((r) =>
    ["double_click", "triple_click", "enc_double", "enc_triple"].includes(r.trigger),
  );
  const hasRawPressRule = activeProfileRules.some((r) =>
    ["press", "release", "enc_release"].includes(r.trigger),
  );
  const hasBothClickAndShort =
    activeProfileRules.some((r) => r.trigger === "click") &&
    activeProfileRules.some((r) => r.trigger === "short_press");
  const triggerConflictWarning =
    hasDblOrTrpRule && hasRawPressRule
      ? "Hinweis: „Sofort beim Drücken“ / „Beim Loslassen“ löst bei jedem Tippen sofort aus – also auch beim Doppelklick. Verwende stattdessen „Einzelklick“, damit beim Doppelklick nur eine Aktion ausgeführt wird."
      : hasBothClickAndShort
        ? "Hinweis: „Einzelklick“ und „Kurzer Tastendruck“ lösen beide beim einfachen Tippen aus (2 Aktionen gleichzeitig)."
        : "";
  const matchingTemplates = BUILTIN_TEMPLATES.filter((t) => t.kind === ctrl.kind);
  const savedMacros = project.saved_macros || [];
  const otherControls = (project.controls || []).filter((c) => c.id !== ctrl.id);

  let templateSel = null;
  let transferSel = null;

  const sections = [
    h(
      "div",
      { class: "insp-head" },
      h(
        "div",
        {},
        h("h2", {}, ctrl.label || (ctrl.kind === "encoder" ? "Drehgeber" : "Taste")),
        h("div", { class: "meta-line" }, `${ctrl.kind === "encoder" ? "Drehgeber" : "Taste"} · Bearbeitungsprofil: ${prof?.name || "Profil 1"}`),
      ),
      h("span", { class: "insp-chip mono" }, pinSummary),
    ),
    h(
      "label",
      { class: "field" },
      "Bezeichnung der Taste / des Drehgebers",
      h("input", {
        type: "text",
        maxlength: "40",
        value: ctrl.label || "",
        oninput: (e) => {
          ctrl.label = e.target.value;
          markDirty();
          renderPadGrid();
          const h2 = pane.querySelector(".insp-head h2");
          if (h2) h2.textContent = ctrl.label || (ctrl.kind === "encoder" ? "Drehgeber" : "Taste");
        },
      }),
    ),
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h("strong", {}, `Aktions-Regeln (${visibleRules.length})`),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: () => {
              if (window.StudioEnhancements?.openFunctionPicker) {
                window.StudioEnhancements.openFunctionPicker({
                  controlKind: ctrl.kind,
                  trigger: ctrl.kind === "encoder" ? "cw" : "click",
                  onSelect: (fn) => {
                    window.StudioModules?.pushUndoSnapshot?.();
                    if (!Array.isArray(ctrl.bindings)) ctrl.bindings = [];
                    const isScene = fn.id === "scene";
                    const isAppVol = fn.id === "app_volume";
                    const isEncFn = fn.id === "encoder_function";
                    const firstScene = smarthomeTargets.scenes?.[0];
                    const encCfg = isEncFn ? createDefaultEncoderConfig(prof) : undefined;
                    const newRule = {
                      id: uid("b"),
                      trigger: ctrl.kind === "encoder" && fn.inputKinds?.includes("enc_turn") ? "cw" : "click",
                      action: fn.id,
                      target_kind: isScene
                        ? "smarthome"
                        : isEncFn
                          ? encoderFnDefaults(encCfg.fn).target_kind
                          : fn.category === "smarthome"
                            ? "smarthome"
                            : fn.category === "pc"
                              ? "hid"
                              : fn.category === "led"
                                ? "direct_led"
                                : "system",
                      profile_index: pIdx,
                      delay_ms: 0,
                      condition: { kind: "always" },
                      order: ctrl.bindings.length,
                      ...(isEncFn ? { encoder_config: encCfg, bundle_id: encCfg.bundle_id ?? null, direct_target_id: encCfg.direct_target_id ?? null } : {}),
                      ...(isScene ? { scene_id: firstScene ? Number(firstScene.id) : null, wait_for_scene: true } : {}),
                      ...(isAppVol ? { app_name: "", volume_delta: 5 } : {}),
                      ...(fn.id === "flow" ? { flow_blocks: [] } : {}),
                    };
                    ctrl.bindings.push(newRule);
                    editingRuleId = newRule.id;
                    markDirty();
                    renderAll();
                  },
                });
              }
            },
          },
          "+ Funktion hinzufügen",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              const isEnc = ctrl.kind === "encoder";
              const hasEncFnInProf = isEnc && activeProfileRules.some((r) => r.action === "encoder_function");
              let newRule;
              if (isEnc && !hasEncFnInProf) {
                const encCfg = createDefaultEncoderConfig(prof);
                const defs = encoderFnDefaults(encCfg.fn);
                newRule = {
                  id: uid("b"),
                  trigger: "cw",
                  action: "encoder_function",
                  target_kind: defs.target_kind,
                  bundle_id: encCfg.bundle_id ?? null,
                  direct_target_id: encCfg.direct_target_id ?? null,
                  encoder_config: encCfg,
                  profile_index: pIdx,
                  delay_ms: 0,
                  condition: { kind: "always" },
                  order: (ctrl.bindings || []).length,
                };
              } else {
                newRule = {
                  id: uid("b"),
                  trigger: isEnc ? "cw" : "click",
                  action: prof?.mode === "macro" ? "hotkey" : "toggle",
                  target_kind: prof?.mode === "macro" ? "hid" : "direct_led",
                  direct_target_id: prof?.mode === "macro" ? null : defaultDirectTargetId() || null,
                  keys: prof?.mode === "macro" ? ["Ctrl", "C"] : undefined,
                  profile_index: pIdx,
                  delay_ms: 0,
                  condition: { kind: "always" },
                  order: (ctrl.bindings || []).length,
                };
              }
              if (!Array.isArray(ctrl.bindings)) ctrl.bindings = [];
              ctrl.bindings.push(newRule);
              editingRuleId = newRule.id;
              markDirty();
              renderAll();
            },
          },
          "+ Weitere Aktion",
        ),
      ),
    ),
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between;" },
      h(
        "label",
        { class: "row-inline", style: "font-size:12.5px; color:var(--mute); cursor:pointer;" },
        h("input", {
          type: "checkbox",
          checked: inspectorShowAllProfiles,
          onchange: (e) => {
            inspectorShowAllProfiles = e.target.checked;
            renderInspector();
          },
        }),
        "Alle Profile anzeigen",
      ),
      h(
        "div",
        { class: "row-inline" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            title: "Regeln dieser Taste kopieren",
            onclick: () => {
              clipboardRules = JSON.parse(JSON.stringify(getEffectiveRulesForControl(ctrl, pIdx, false)));
              clipboardSourceLabel = ctrl.label;
              toast(`${clipboardRules.length} Aktion(en) von „${ctrl.label}“ kopiert.`);
              renderInspector();
            },
          },
          "Kopieren",
        ),
        clipboardRules
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                title: `Kopierte Regeln von ${clipboardSourceLabel} hier einfügen`,
                onclick: () => {
                  const copies = JSON.parse(JSON.stringify(clipboardRules)).map((r, i) => ({
                    ...r,
                    id: uid("b"),
                    profile_index: r.profile_index === null ? null : pIdx,
                    order: (ctrl.bindings?.length || 0) + i,
                  }));
                  ctrl.bindings.push(...copies);
                  markDirty();
                  renderAll();
                  toast(`${copies.length} Aktion(en) eingefügt.`);
                },
              },
              "Einfügen",
            )
          : null,
      ),
    ),
    triggerConflictWarning
      ? h("div", { class: "status-banner warn" }, triggerConflictWarning)
      : null,
    visibleRules.length === 0
      ? h(
          "div",
          { class: "status-banner info" },
          "Für diese Taste sind in diesem Profil noch keine Aktionen festgelegt. Klicke auf „+ Aktion hinzufügen“ oder wähle unten eine Vorlage.",
        )
      : h(
          "div",
          { class: "rule-list" },
          visibleRules.map((r, i) => renderRuleEditorCard(ctrl, r, i, visibleRules.length)),
        ),
    h(
      "details",
      { class: "card-box" },
      h("summary", { style: "cursor:pointer; font-weight:600; font-size:13px;" }, "Vorlagen, eigene Makros & Übertragen"),
      h(
        "div",
        { class: "grid-2", style: "grid-template-columns:1fr; margin-top:8px;" },
        h(
          "label",
          { class: "field" },
          "Vorlage anwenden",
          (() => {
            templateSel = h(
              "select",
              {},
              [
                ...matchingTemplates.map((t) => h("option", { value: `builtin:${t.id}` }, t.name)),
                ...savedMacros.map((m) => h("option", { value: `saved:${m.id}` }, `★ ${m.name}`)),
              ],
            );
            return templateSel;
          })(),
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              const val = templateSel?.value || "";
              if (val.startsWith("builtin:")) {
                const tpl = matchingTemplates.find((t) => t.id === val.slice(8));
                if (!tpl) return;
                const tgtId = defaultDirectTargetId() || null;
                const newOnes = tpl.rules(tgtId).map((r, i) => ({
                  ...r,
                  id: uid("b"),
                  profile_index: pIdx,
                  condition: r.condition || { kind: "always" },
                  order: (ctrl.bindings?.length || 0) + i,
                }));
                ctrl.bindings.push(...newOnes);
                markDirty();
                renderAll();
                toast("Vorlage hinzugefügt.");
              } else if (val.startsWith("saved:")) {
                const sm = savedMacros.find((m) => m.id === val.slice(6));
                if (!sm) return;
                const clone = JSON.parse(JSON.stringify(sm.binding));
                clone.id = uid("b");
                clone.profile_index = clone.profile_index === null ? null : pIdx;
                clone.order = ctrl.bindings?.length || 0;
                ctrl.bindings.push(clone);
                markDirty();
                renderAll();
                toast(`Gespeichertes Makro „${sm.name}“ hinzugefügt.`);
              }
            },
          },
          "Vorlage zur Taste hinzufügen",
        ),
        otherControls.length
          ? h(
              "div",
              { class: "row-inline", style: "margin-top:4px;" },
              (() => {
                transferSel = h(
                  "select",
                  { style: "flex:1;" },
                  otherControls.map((oc) => h("option", { value: oc.id }, oc.label)),
                );
                return transferSel;
              })(),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () => {
                    const target = (project.controls || []).find((c) => c.id === transferSel?.value);
                    if (!target) return;
                    const srcRules = getEffectiveRulesForControl(ctrl, pIdx, false);
                    if (!srcRules.length) {
                      toast("Diese Taste hat keine Aktionen zum Übertragen.");
                      return;
                    }
                    const copies = JSON.parse(JSON.stringify(srcRules)).map((r, i) => ({
                      ...r,
                      id: uid("b"),
                      order: (target.bindings?.length || 0) + i,
                    }));
                    target.bindings.push(...copies);
                    markDirty();
                    renderAll();
                    toast(`${copies.length} Aktion(en) auf „${target.label}“ übertragen.`);
                  },
                },
                "Auf Taste übertragen",
              ),
            )
          : null,
      ),
    ),
    h(
      "details",
      { class: "card-box" },
      h("summary", { style: "cursor:pointer; font-weight:600; font-size:13px;" }, "Timing, Geometrie & Drehgeber-Feintuning"),
      h(
        "div",
        { class: "grid-2", style: "margin-top:8px;" },
        h(
          "label",
          { class: "field" },
          "Entprellzeit (ms)",
          h("input", {
            type: "number",
            min: "5",
            max: "200",
            value: String(ctrl.debounce_ms ?? project.timing?.debounce_ms ?? 25),
            onchange: (e) => {
              ctrl.debounce_ms = Math.max(5, Math.min(200, Number(e.target.value) || 25));
              markDirty();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Lange Haltezeit (ms)",
          h("input", {
            type: "number",
            min: "150",
            max: "5000",
            value: String(ctrl.long_press_ms ?? project.timing?.long_press_ms ?? 650),
            onchange: (e) => {
              ctrl.long_press_ms = Math.max(150, Math.min(5000, Number(e.target.value) || 650));
              markDirty();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Doppelklick-Zeitfenster (ms)",
          h("input", {
            type: "number",
            min: "120",
            max: "1000",
            step: "20",
            value: String(ctrl.double_click_ms ?? project.timing?.double_click_ms ?? 400),
            onchange: (e) => {
              ctrl.double_click_ms = Math.max(120, Math.min(1000, Number(e.target.value) || 400));
              markDirty();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Dreifachklick-Zeitfenster (ms)",
          h("input", {
            type: "number",
            min: "150",
            max: "1200",
            step: "20",
            value: String(ctrl.triple_click_ms ?? project.timing?.triple_click_ms ?? 460),
            onchange: (e) => {
              ctrl.triple_click_ms = Math.max(150, Math.min(1200, Number(e.target.value) || 460));
              markDirty();
            },
          }),
        ),
        h(
          "label",
          { class: "field" },
          "Form",
          h(
            "select",
            {
              onchange: (e) => {
                ctrl.shape = e.target.value;
                markDirty();
                renderPadGrid();
              },
            },
            [
              ["rect", "Standard (Rechteck)"],
              ["wide", "Breit (2u)"],
              ["tall", "Hoch (2u)"],
              ["circle", "Rund"],
              ["knob", "Drehregler-Knopf"],
            ].map(([v, l]) => h("option", { value: v, selected: (ctrl.shape || "rect") === v }, l)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Breite / Höhe (Einheiten)",
          h(
            "div",
            { class: "row-inline" },
            h("input", {
              type: "number",
              min: "0.5",
              max: "4",
              step: "0.25",
              value: String(ctrl.w_units ?? 1),
              onchange: (e) => {
                ctrl.w_units = Math.max(0.5, Math.min(4, Number(e.target.value) || 1));
                markDirty();
                renderPadGrid();
              },
            }),
            h("input", {
              type: "number",
              min: "0.5",
              max: "4",
              step: "0.25",
              value: String(ctrl.h_units ?? 1),
              onchange: (e) => {
                ctrl.h_units = Math.max(0.5, Math.min(4, Number(e.target.value) || 1));
                markDirty();
                renderPadGrid();
              },
            }),
          ),
        ),
        ...(project.layout_mode === "free"
          ? [
              h(
                "label",
                { class: "field" },
                "Freie X-Position",
                h("input", {
                  type: "number",
                  step: "0.25",
                  value: String(ctrl.x ?? ctrl.col ?? 0),
                  onchange: (e) => {
                    ctrl.x = Math.max(0, Number(e.target.value) || 0);
                    markDirty();
                    renderPadGrid();
                  },
                }),
              ),
              h(
                "label",
                { class: "field" },
                "Freie Y-Position",
                h("input", {
                  type: "number",
                  step: "0.25",
                  value: String(ctrl.y ?? ctrl.row ?? 0),
                  onchange: (e) => {
                    ctrl.y = Math.max(0, Number(e.target.value) || 0);
                    markDirty();
                    renderPadGrid();
                  },
                }),
              ),
            ]
          : []),
        ...(ctrl.kind === "encoder"
          ? [
              h(
                "label",
                { class: "row-inline", style: "font-size:12.5px;" },
                h("input", {
                  type: "checkbox",
                  checked: ctrl.encoder_settings?.accel_enabled !== false,
                  onchange: (e) => {
                    if (!ctrl.encoder_settings) ctrl.encoder_settings = {};
                    ctrl.encoder_settings.accel_enabled = e.target.checked;
                    markDirty();
                  },
                }),
                "Dreh-Beschleunigung aktiv",
              ),
              h(
                "label",
                { class: "row-inline", style: "font-size:12.5px;" },
                h("input", {
                  type: "checkbox",
                  checked: Boolean(ctrl.encoder_settings?.invert),
                  onchange: (e) => {
                    if (!ctrl.encoder_settings) ctrl.encoder_settings = {};
                    ctrl.encoder_settings.invert = e.target.checked;
                    markDirty();
                  },
                }),
                "Drehrichtung invertieren",
              ),
              h(
                "label",
                { class: "field" },
                "Beschleunigungs-Faktor",
                h("input", {
                  type: "number",
                  min: "1",
                  max: "10",
                  value: String(ctrl.encoder_settings?.accel_multiplier ?? 4),
                  onchange: (e) => {
                    if (!ctrl.encoder_settings) ctrl.encoder_settings = {};
                    ctrl.encoder_settings.accel_multiplier = Math.max(1, Math.min(10, Number(e.target.value) || 4));
                    markDirty();
                  },
                }),
              ),
            ]
          : []),
      ),
    ),
    h(
      "div",
      { class: "row-inline", style: "justify-content:space-between; padding-top:8px; border-top:1px solid var(--line);" },
      h("span", { class: "meta-line" }, `Typ: ${ctrl.kind === "encoder" ? "Drehgeber" : "Taste"}`),
      h(
        "button",
        {
          type: "button",
          class: "sm",
          onclick: () => openHardwareModal("pins"),
        },
        "Pins & LEDs bearbeiten",
      ),
    ),
  ];

  setChildren(pane, sections);
}

function findPairedBleRecordForTarget(t) {
  if (!t || !Array.isArray(pairedBleList)) return null;
  const mac = String(t.ble_mac || "").trim().toUpperCase();
  const name = String(t.name || "").trim().toLowerCase();
  return (
    pairedBleList.find((r) => (t.id && r.targetId === t.id) || (t.web_device_id && r.webDeviceId === t.web_device_id)) ||
    (mac && mac !== "A4:C1:38:00:11:22" ? pairedBleList.find((r) => String(r.bleMac || "").toUpperCase() === mac) : null) ||
    (name ? pairedBleList.find((r) => String(r.name || "").trim().toLowerCase() === name) : null) ||
    null
  );
}

function getPairedBleStatusBadge(t) {
  const rec = findPairedBleRecordForTarget(t);
  if (!rec) {
    return t.auto_reconnect === false
      ? { text: "Auto-Reconnect aus", cls: "save-status" }
      : { text: "Auto-Reconnect aktiv", cls: "save-status saved" };
  }
  if (rec.status === "connected") return { text: "✓ Verbunden", cls: "save-status saved" };
  if (rec.status === "reconnecting") return { text: "↻ Verbinde erneut...", cls: "save-status dirty" };
  if (rec.status === "out_of_range") {
    return { text: t.auto_reconnect === false ? "Außer Reichweite" : "Außer Reichweite · Auto-Reconnect", cls: "save-status dirty" };
  }
  return t.auto_reconnect === false
    ? { text: "Gekoppelt (manuell)", cls: "save-status" }
    : { text: "Gekoppelt · Auto-Reconnect", cls: "save-status saved" };
}

async function refreshPairedBleStatus() {
  try {
    const res = await api("/api/ble/paired");
    pairedBleList = Array.isArray(res?.items) ? res.items : [];
    if (activeModal === "hardware" && hardwareTab === "leds") renderModal();
    window.StudioModules?.onBleStatusUpdated?.();
  } catch {
    // ignore background fetch failure
  }
}

async function reportPairedBleStatus(keyOrId, status, extra = {}) {
  if (!keyOrId) return;
  try {
    await api(`/api/ble/paired/${encodeURIComponent(keyOrId)}/status`, "POST", { status, ...extra });
    await refreshPairedBleStatus();
  } catch {
    // ignore if target not yet registered
  }
}

async function runBleReconnectCheck(opts = {}) {
  const silent = Boolean(opts?.silent);
  if (bleReconnectCheckLoading) return;
  bleReconnectCheckLoading = true;
  if (!silent && activeModal === "hardware" && hardwareTab === "leds") renderModal();
  window.StudioModules?.onBleStatusUpdated?.();
  try {
    const res = await api("/api/ble/reconnect/check", "POST", { duration_s: 3 });
    pairedBleList = Array.isArray(res?.items) ? res.items : pairedBleList;
    if (Array.isArray(res?.resolved_macs) && res.resolved_macs.length > 0 && project) {
      const updated = await api(`/api/macropads`).catch(() => null);
      const fresh = Array.isArray(updated) ? updated.find((p) => p.id === project.id) : null;
      if (fresh) project = fresh;
    }
    const backCount = (res?.returned_in_range || []).length;
    if (backCount > 0) {
      toast(`✓ ${backCount} BLE-Gerät(e) wieder in Reichweite erkannt!`);
    } else if (!silent && !res?.available) {
      bleScanError = res?.reason || "Lokaler Bluetooth-Adapter nicht aktiv.";
    } else if (!silent) {
      toast("Reichweiten- & RSSI-Prüfung abgeschlossen.");
    }
  } catch (err) {
    if (!silent) bleScanError = err.message;
  } finally {
    bleReconnectCheckLoading = false;
    if (activeModal === "hardware" && hardwareTab === "leds") renderModal();
    window.StudioModules?.onBleStatusUpdated?.();
  }
}

function stopWebBleWatcher(deviceId) {
  const sess = webBleSessions.get(deviceId);
  if (!sess) return;
  if (sess.retryTimer) clearTimeout(sess.retryTimer);
  if (sess.abortCtrl) {
    try {
      sess.abortCtrl.abort();
    } catch {
      // ignore
    }
  }
  sess.retryTimer = null;
  sess.abortCtrl = null;
}

function scheduleWebBleReconnect(device, meta) {
  if (!device || meta?.auto_reconnect === false) return;
  let sess = webBleSessions.get(device.id);
  if (!sess) {
    sess = { device, meta, attempts: 0, retryTimer: null, abortCtrl: null, connecting: false, listenersBound: false };
    webBleSessions.set(device.id, sess);
  }
  sess.meta = meta;
  if (sess.retryTimer) clearTimeout(sess.retryTimer);

  const delayMs = Math.min(30_000, 2000 * Math.pow(2, Math.min(4, sess.attempts)));
  sess.attempts += 1;

  // Also watch BLE advertisements so returning devices reconnect immediately without waiting for timer
  if (typeof device.watchAdvertisements === "function" && !sess.abortCtrl) {
    try {
      const abortCtrl = new AbortController();
      sess.abortCtrl = abortCtrl;
      if (!sess.advBound) {
        sess.advBound = true;
        device.addEventListener("advertisementreceived", (ev) => {
          const liveRssi = typeof ev?.rssi === "number" && ev.rssi < 0 ? ev.rssi : undefined;
          const targetKey = sess.meta?.target_id || `web:${device.id}`;
          if (liveRssi !== undefined) {
            sess.meta = { ...sess.meta, rssi: liveRssi };
            reportPairedBleStatus(targetKey, device.gatt?.connected ? "connected" : "reconnecting", { rssi: liveRssi });
          }
          if (sess.meta?.auto_reconnect === false || device.gatt?.connected || sess.connecting) return;
          connectAndWatchWebBluetoothDevice(device, sess.meta, { isReconnect: true, rssi: liveRssi });
        });
      }
      device.watchAdvertisements({ signal: abortCtrl.signal }).catch(() => {
        sess.abortCtrl = null;
      });
    } catch {
      sess.abortCtrl = null;
    }
  }

  sess.retryTimer = setTimeout(() => {
    sess.retryTimer = null;
    if (sess.meta?.auto_reconnect === false || device.gatt?.connected) return;
    connectAndWatchWebBluetoothDevice(device, sess.meta, { isReconnect: true });
  }, delayMs);
}

async function connectAndWatchWebBluetoothDevice(device, meta, opts = {}) {
  if (!device) return false;
  let sess = webBleSessions.get(device.id);
  if (!sess) {
    sess = { device, meta, attempts: 0, retryTimer: null, abortCtrl: null, connecting: false, listenersBound: false, advBound: false };
    webBleSessions.set(device.id, sess);
  }
  sess.meta = { ...sess.meta, ...meta };
  if (!sess.listenersBound) {
    sess.listenersBound = true;
    device.addEventListener("gattserverdisconnected", () => {
      const targetKey = sess.meta?.target_id || `web:${device.id}`;
      reportPairedBleStatus(targetKey, "out_of_range", {
        auto_reconnect: sess.meta?.auto_reconnect !== false,
        error: "Web-Bluetooth-Verbindung getrennt (außer Reichweite)",
      });
      if (sess.meta?.auto_reconnect !== false) {
        scheduleWebBleReconnect(device, sess.meta);
      }
    });
  }

  if (sess.connecting) return false;
  sess.connecting = true;
  const targetKey = sess.meta?.target_id || `web:${device.id}`;
  try {
    if (opts.isReconnect) {
      await reportPairedBleStatus(targetKey, "reconnecting", opts.rssi !== undefined ? { rssi: opts.rssi } : {});
    }
    if (device.gatt && typeof device.gatt.connect === "function") {
      await device.gatt.connect();
    }
    sess.attempts = 0;
    stopWebBleWatcher(device.id);
    const liveRssi = opts.rssi !== undefined ? opts.rssi : sess.meta?.rssi;
    await reportPairedBleStatus(targetKey, "connected", {
      auto_reconnect: sess.meta?.auto_reconnect !== false,
      ...(typeof liveRssi === "number" && liveRssi < 0 ? { rssi: liveRssi } : {}),
    });
    if (opts.isReconnect) {
      toast(`✓ Bluetooth-LED „${device.name || sess.meta?.name || "Gerät"}“ automatisch wiederverbunden!`);
    }
    return true;
  } catch {
    await reportPairedBleStatus(targetKey, "out_of_range", {
      auto_reconnect: sess.meta?.auto_reconnect !== false,
      error: "Wartet auf Rückkehr in BLE-Reichweite",
    });
    if (sess.meta?.auto_reconnect !== false) {
      scheduleWebBleReconnect(device, sess.meta);
    }
    return false;
  } finally {
    sess.connecting = false;
  }
}

async function restorePreviouslyPairedWebBluetoothDevices() {
  if (typeof navigator === "undefined" || typeof navigator.bluetooth?.getDevices !== "function") return;
  try {
    const permitted = await navigator.bluetooth.getDevices();
    if (!Array.isArray(permitted) || !permitted.length) return;
    const targets = (project?.direct_targets || []).filter((t) => t.transport === "ble_gatt");
    for (const dev of permitted) {
      const devName = String(dev.name || "").trim().toLowerCase();
      const matchedTarget = targets.find(
        (t) =>
          (t.web_device_id && t.web_device_id === dev.id) ||
          (devName && String(t.name || "").trim().toLowerCase() === devName),
      );
      if (!matchedTarget || matchedTarget.auto_reconnect === false) continue;
      if (!matchedTarget.web_device_id) matchedTarget.web_device_id = dev.id;
      connectAndWatchWebBluetoothDevice(
        dev,
        {
          target_id: matchedTarget.id,
          name: matchedTarget.name || dev.name,
          auto_reconnect: matchedTarget.auto_reconnect !== false,
        },
        { isReconnect: true },
      );
    }
  } catch {
    // getDevices permission or unsupported environment
  }
}

// --- Hardware BLE Scan & Serial Ports ---
async function runBleScan() {
  bleScanLoading = true;
  bleScanError = "";
  renderModal();
  try {
    const res = await api("/api/ble/scan", "POST", { duration_s: 5 });
    bleScanResults = res.items || [];
    await refreshPairedBleStatus();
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
  const protoDefaults = {
    govee_h617a: { svc: "00010203-0405-0607-0809-0a0b0c0d1910", chr: "00010203-0405-0607-0809-0a0b0c0d2b11" },
    duoco_strip: { svc: "0000fff0-0000-1000-8000-00805f9b34fb", chr: "0000fff3-0000-1000-8000-00805f9b34fb" },
    magic_lantern: { svc: "0000fff0-0000-1000-8000-00805f9b34fb", chr: "0000fff3-0000-1000-8000-00805f9b34fb" },
    switchbot_relay: { svc: "00001815-0000-1000-8000-00805f9b34fb", chr: "00002a56-0000-1000-8000-00805f9b34fb" },
    generic_gatt: { svc: "0000ffe0-0000-1000-8000-00805f9b34fb", chr: "0000ffe1-0000-1000-8000-00805f9b34fb" },
  };
  try {
    const dev = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        "00010203-0405-0607-0809-0a0b0c0d1910",
        "0000fff0-0000-1000-8000-00805f9b34fb",
        "cba20d00-224d-11e6-9fb8-0002a5d5c51b",
        "0000ffe0-0000-1000-8000-00805f9b34fb",
      ],
    });
    const label = dev.name || "Bluetooth LED";
    const lower = label.toLowerCase();
    let proto = lower.includes("govee") || lower.includes("ihoment") || lower.includes("h61")
      ? "govee_h617a"
      : lower.includes("melk") || lower.includes("magic lantern")
        ? "magic_lantern"
        : lower.includes("elk") || lower.includes("bledom") || lower.includes("duoco") || lower.includes("shy-")
          ? "duoco_strip"
          : lower.includes("switchbot")
            ? "switchbot_relay"
            : "generic_gatt";

    let resolvedMac = "";
    let resolvedSvc = protoDefaults[proto].svc;
    let resolvedChr = protoDefaults[proto].chr;

    // Browser Web Bluetooth does not expose MAC addresses; try matching via local backend BLE scan
    try {
      const scanRes = await api("/api/ble/scan", "POST", { duration_s: 3 });
      const items = scanRes?.items || [];
      if (items.length) {
        bleScanResults = items;
        const match = items.find((it) => {
          const itName = String(it.name || "").trim().toLowerCase();
          return itName && (itName === lower || itName.startsWith(lower) || lower.startsWith(itName));
        });
        if (match?.address) {
          resolvedMac = match.address;
          if (match.ble_protocol) proto = match.ble_protocol;
          if (match.ble_service_uuid) resolvedSvc = match.ble_service_uuid;
          if (match.ble_char_uuid) resolvedChr = match.ble_char_uuid;
        }
      }
    } catch {
      // ESP32 firmware can also auto-discover by name / Service-UUID without MAC
    }

    await api("/api/ble/paired", "POST", {
      name: label,
      ble_mac: resolvedMac,
      ble_protocol: proto,
      ble_service_uuid: resolvedSvc,
      ble_char_uuid: resolvedChr,
      web_device_id: dev.id || null,
      controller_id: project?.id || null,
      auto_reconnect: true,
      status: "paired_idle",
    }).catch(() => {});

    await onTargetAdded({
      name: label,
      address: resolvedMac,
      ble_protocol: proto,
      ble_service_uuid: resolvedSvc,
      ble_char_uuid: resolvedChr,
      web_device_id: dev.id || null,
      auto_reconnect: true,
    });
    connectAndWatchWebBluetoothDevice(dev, {
      name: label,
      auto_reconnect: true,
    });
    await refreshPairedBleStatus();
    toast(
      resolvedMac
        ? `✓ Bluetooth-LED „${label}“ mit MAC (${resolvedMac}) & Auto-Reconnect übernommen!`
        : `Bluetooth-LED „${label}“ übernommen – ESP32 & Browser verbinden sich automatisch per Name/UUID.`,
    );
  } catch (err) {
    if (err.name !== "NotFoundError") toast(err.message);
  }
}

async function refreshSerialPorts() {
  try {
    const res = await api("/api/serial/ports");
    serialPorts = res.ports || [];
    serialToolchain = res.toolchain || { arduino_cli: false, platformio: false, managed_ready: false };
    if (res.bridge) serialBridgeStatus = res.bridge;
    serialScanMsg = serialPorts.length ? `${serialPorts.length} USB/COM-Port(s) gefunden.` : res.reason || "Kein ESP32-USB-Port erkannt.";
  } catch (err) {
    serialScanMsg = err.message;
  }
  renderModal();
}

// --- Modals ---
function closeModal() {
  activeModal = null;
  confirmDialogData = null;
  $("#modalRoot").hidden = true;
  setChildren($("#modalRoot"));
}

function hasValidDeviceToken(token) {
  const t = String(token || "").trim();
  if (!t || t === "DEVICE_ID.SECRET_HIER_EINSETZEN") return false;
  const dot = t.indexOf(".");
  return dot > 0 && dot < t.length - 1;
}

async function waitForSmartHomeStudioApproval({ url, requestId, pairingSecret, timeoutMs = 120000 }) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = await api("/api/smarthome/pairing-status", "POST", {
      url,
      request_id: requestId,
      pairing_secret: pairingSecret,
    });
    if (st?.status === "approved" && st.plugin_key) {
      return st.plugin_key;
    }
    if (st?.status === "rejected") {
      throw new Error(st.message || "Verbindung wurde vom Administrator auf der SmartHome-Website abgelehnt.");
    }
  }
  throw new Error("Zeitüberschreitung beim Warten auf die Administrator-Freigabe auf der SmartHome-Website.");
}

async function syncControllerWithSmartHome(ctrl, { rotateToken = false, persist = true, onStatus } = {}) {
  if (!ctrl) throw new Error("Kein Controller ausgewählt.");
  const url = ctrl.smarthome_url || "http://127.0.0.1:3000";
  let pluginKey = ctrl.smarthome_plugin_key || "";
  let conn = await api("/api/smarthome/connect", "POST", {
    url,
    pluginKey,
    name: ctrl.name || "Macropad Studio",
    controller_id: ctrl.id || "",
    board_id: ctrl.board_id || "",
  });
  if (conn?.pending_approval && conn.request_id && conn.pairing_secret) {
    const msg = conn.detail || "Warte auf Bestätigung durch Administrator auf der SmartHome-Website…";
    toast(msg);
    if (typeof onStatus === "function") onStatus(msg);
    pluginKey = await waitForSmartHomeStudioApproval({
      url: conn.url || url,
      requestId: conn.request_id,
      pairingSecret: conn.pairing_secret,
    });
    ctrl.smarthome_plugin_key = pluginKey;
    conn = await api("/api/smarthome/connect", "POST", {
      url: conn.url || url,
      pluginKey,
      allowPairingRequest: false,
    });
  }
  smarthomeTargets = { bundles: [], groups: [], scenes: [], ...(conn.targets || {}) };
  const res = await api("/api/smarthome/sync", "POST", {
    url,
    pluginKey,
    controller: ctrl,
    rotate_token: rotateToken || !hasValidDeviceToken(ctrl.device_token),
    persist,
  });
  ctrl.plugin_connected = true;
  ctrl.smarthome_url = conn.url || res.local_controller?.smarthome_url || url;
  if (res.local_controller?.smarthome_device_id) {
    ctrl.smarthome_device_id = res.local_controller.smarthome_device_id;
  } else if (res.controller?.smarthome_device_id) {
    ctrl.smarthome_device_id = res.controller.smarthome_device_id;
  } else if (res.device?.id) {
    ctrl.smarthome_device_id = res.device.id;
  }
  if (res.device_token) {
    ctrl.device_token = res.device_token;
  } else if (res.local_controller?.device_token) {
    ctrl.device_token = res.local_controller.device_token;
  }
  if (res.local_controller?.last_sync_at) {
    ctrl.last_sync_at = res.local_controller.last_sync_at;
  }
  if (persist && project && ctrl.id === project.id) {
    await saveProject(true);
  }
  return res;
}

let flashPreviewMeta = null;

function openFlashModal() {
  if (!validationState.valid) {
    toast(validationState.errors?.[0] || "Bitte zuerst alle Pin-Konflikte beheben.");
    return;
  }
  activeModal = "flash";
  flashLogText = "";
  flashErrorText = "";
  flashSuccessText = "";
  flashCancelledText = "";
  flashPreviewMeta = null;
  initFlashConfigFromProject(project, appCapabilities);
  renderModal();
  refreshSerialPorts();
  api("/api/capabilities")
    .then((caps) => {
      appCapabilities = caps || appCapabilities;
      if (caps?.usb_serial) {
        serialBridgeStatus = {
          ...serialBridgeStatus,
          supported: Boolean(caps.usb_serial.bridge_supported),
          running: Boolean(caps.usb_serial.bridge_running),
          port: caps.usb_serial.bridge_port || serialBridgeStatus.port,
        };
      }
      initFlashConfigFromProject(project, appCapabilities);
      if (activeModal === "flash") renderModal();
    })
    .catch(() => {});
  api(`/api/macropads/${encodeURIComponent(project.id)}/firmware`, "POST", {
    controller: project,
    wifi_ssid: flashWifiSsid,
    wifi_pass: flashWifiPass,
    server_host: flashServerHost,
    server_port: Number(flashServerPort) || 3000,
  })
    .then((meta) => {
      if (activeModal === "flash") {
        flashPreviewMeta = meta;
        if (!flashServerHost && meta?.resolvedServerHost) flashServerHost = meta.resolvedServerHost;
        renderModal();
      }
    })
    .catch(() => {});
}

function openHardwareModal(tab = "pins") {
  activeModal = "hardware";
  hardwareTab = tab;
  hwFeedbackMsg = "";
  renderModal();
  if (tab === "leds") {
    refreshPairedBleStatus();
  }
}

async function scanWebSerialDevice(onSelected) {
  if (!hasWebSerial()) {
    toast("Web Serial wird in diesem Browser nicht unterstützt (Chrome/Edge über HTTPS oder localhost).");
    return;
  }
  try {
    const port = await navigator.serial.requestPort();
    const info = typeof port.getInfo === "function" ? port.getInfo() : {};
    const vid = info.usbVendorId ? `0x${info.usbVendorId.toString(16).padStart(4, "0")}` : "unbekannt";
    const pid = info.usbProductId ? `0x${info.usbProductId.toString(16).padStart(4, "0")}` : "unbekannt";
    let suggestedBoardId = null;
    if (info.usbVendorId === 0x2e8a) suggestedBoardId = "rpi-pico-w";
    else if (info.usbVendorId === 0x303a) suggestedBoardId = "esp32s3-devkitc-1";
    else if (info.usbVendorId === 0x2341) suggestedBoardId = "arduino-uno-r4-wifi";
    webSerialDeviceInfo = {
      vid,
      pid,
      suggestedBoardId,
      label: `USB-Seriell (VID ${vid} · PID ${pid})`,
    };
    if (onSelected) onSelected(webSerialDeviceInfo);
    toast(`Web-Serial-Gerät ausgewählt (${vid}:${pid}).`);
  } catch (err) {
    if (err.name !== "NotFoundError") toast(err.message);
  }
}

function formatBoardCapabilityText(b, variantId) {
  if (!b) return "Keine Board-Daten";
  const caps = [];
  if (b.capabilities_summary?.supports_usb_hid) caps.push("USB-HID");
  if (b.capabilities_summary?.supports_ble) caps.push("Bluetooth LE");
  if (b.capabilities_summary?.supports_wifi) caps.push("WLAN");
  if (!caps.length) caps.push("Seriell / GPIO");
  const vId = variantId || b.variants?.[0]?.id || "a";
  const vPins = (b.pins_by_variant?.[vId] || Object.values(b.pins_by_variant || {})[0] || []).filter((p) => p.gpio !== null);
  const freePins = vPins.filter((p) => !Array.isArray(p.flags) || !p.flags.includes("flash"));
  const lockedPins = vPins.filter((p) => Array.isArray(p.flags) && p.flags.includes("flash"));
  const lockText = lockedPins.length ? ` · ${lockedPins.length} Flash/PSRAM gesperrt` : "";
  return `${b.architecture || b.chip} · ${caps.join(" · ")} · ${freePins.length} freie GPIOs${lockText}`;
}

function buildBoardPinAvailabilityNote(b, variantId) {
  if (!b) return "";
  const vId = variantId || b.variants?.[0]?.id || "a";
  const vPins = (b.pins_by_variant?.[vId] || Object.values(b.pins_by_variant || {})[0] || []).filter((p) => p.gpio !== null);
  const usable = vPins.filter((p) => !p.flags?.includes("flash")).map((p) => p.gpio);
  const flashLocked = vPins.filter((p) => p.flags?.includes("flash")).map((p) => p.gpio);
  const chip = String(b.chip || "").toLowerCase();
  const hasGpio7 = usable.includes(7);
  const parts = [];

  if (chip === "esp32s3") {
    if (hasGpio7) {
      parts.push("GPIO 7 ist wählbar.");
    } else if (b.id === "lilygo-t-display-s3") {
      parts.push("GPIO 7 (sowie 5, 6, 8, 9, 15, 38–42) sind intern durch das ST7789-Display belegt. Tipp: Für freie S3-Header-Pins „ESP32-S3-DevKitC-1“ wählen.");
    } else if (b.id === "adafruit-feather-esp32-s3") {
      parts.push("GPIO 7 ist auf dem Feather-Header nicht herausgeführt. Tipp: Für alle S3-Header-Pins „ESP32-S3-DevKitC-1“ wählen.");
    } else {
      parts.push("GPIO 7 ist auf dieser Bauform nicht herausgeführt.");
    }
    const lockedExtra = flashLocked.length ? ` · Variante ${vId}: GPIO ${flashLocked.join(", ")} (Octal-PSRAM) gesperrt` : "";
    parts.push(`Chip-Aufbau ESP32-S3: GPIO 22–25 existieren nicht, GPIO 26–32 sind interner SPI-Flash${b.id === "esp32s3-devkitc-1" ? ", GPIO 33–34 fehlen auf den DevKitC-1-Leisten" : ""}${lockedExtra}.`);
  } else if (chip === "esp32") {
    parts.push("Klassischer ESP32: GPIO 6–11 (inkl. GPIO 7) sind intern mit dem SPI-Flash verbunden und gesperrt; GPIO 34–39 sind reine Eingänge. (Für GPIO 7 z. B. ESP32-S3-DevKitC-1 wählen.)");
  } else if (flashLocked.length) {
    parts.push(`Gesperrte Flash-/PSRAM-Pins: GPIO ${flashLocked.join(", ")}.`);
  }
  return parts.join(" ");
}

function renderBoardPinSummaryBar(b, variantId) {
  const note = buildBoardPinAvailabilityNote(b, variantId);
  return h(
    "div",
    { class: "board-spec-bar", style: "flex-direction:column; align-items:flex-start; gap:4px;" },
    h("span", {}, formatBoardCapabilityText(b, variantId)),
    note ? h("span", { class: "meta-line" }, note) : null,
  );
}

function addDynamicControlToController(ctrl, kind, options = {}) {
  if (!ctrl) return null;
  if (!Array.isArray(ctrl.controls)) ctrl.controls = [];
  const cols = Math.max(1, Number(ctrl.cols) || 3);
  const count = ctrl.controls.length;
  let row = Math.floor(count / cols);
  let col = count % cols;
  outer: for (let r = 0; r < Math.max(Number(ctrl.rows) || 2, 8); r++) {
    for (let c = 0; c < cols; c++) {
      if (!ctrl.controls.some((k) => Number(k.row) === r && Number(k.col) === c)) {
        row = r;
        col = c;
        break outer;
      }
    }
  }
  if (row >= (Number(ctrl.rows) || 2)) ctrl.rows = Math.min(6, row + 1);
  const isEnc = kind === "encoder";
  const hasSwitch = options.hasSwitch !== false;
  const nextCtrl = isEnc
    ? {
        id: `enc_${Date.now().toString(36)}_${count}`,
        label: hasSwitch ? `Drehgeber ${count + 1}` : `Drehgeber (ohne Druck) ${count + 1}`,
        kind: "encoder",
        row,
        col,
        x: col,
        y: row,
        w_units: 1,
        h_units: 1,
        shape: "knob",
        pin_a: null,
        pin_b: null,
        pin_sw: null,
        encoder_settings: { accel_enabled: true, accel_fast_ms: 65, accel_multiplier: 4, has_switch: hasSwitch },
        layers: {},
        bindings: [],
      }
    : {
        id: `btn_${Date.now().toString(36)}_${count}`,
        label: `Taste ${count + 1}`,
        kind: "button",
        row,
        col,
        matrix_row: row,
        matrix_col: col,
        x: col,
        y: row,
        w_units: 1,
        h_units: 1,
        shape: "rect",
        pin: null,
        layers: {},
        bindings: [],
      };
  ctrl.controls.push(nextCtrl);
  return nextCtrl;
}

function openSetupWizard(opts = {}) {
  const b0 = currentBoard() || allBoards[0];
  const baseBoardId = b0?.id || "esp32-devkit-30";
  const baseVariant = b0?.variants?.[0]?.id || "a";
  const cols = 3;
  const rows = 3;
  const controls = [];
  const keyPositions = [
    { keyNum: 1, row: 0, col: 0 },
    { keyNum: 2, row: 0, col: 1 },
    { keyNum: 3, row: 1, col: 0 },
    { keyNum: 4, row: 1, col: 1 },
    { keyNum: 5, row: 1, col: 2 },
    { keyNum: 6, row: 2, col: 0 },
    { keyNum: 7, row: 2, col: 1 },
    { keyNum: 8, row: 2, col: 2 },
  ];
  for (const pos of keyPositions) {
    const isProf = pos.keyNum === 8;
    controls.push({
      id: `btn_${pos.keyNum}`,
      label: isProf ? "Key 8 (Profil)" : `Key ${pos.keyNum}`,
      kind: "button",
      row: pos.row,
      col: pos.col,
      x: pos.col,
      y: pos.row,
      w_units: 1,
      h_units: 1,
      shape: "circle",
      layers: {},
      bindings: isProf ? [{ id: "bp", trigger: "click", action: "next_profile", target_kind: "profile" }] : [],
    });
  }
  controls.push({
    id: "enc_1",
    label: "Drehgeber",
    kind: "encoder",
    row: 0,
    col: 2,
    x: 2,
    y: 0,
    w_units: 1,
    h_units: 1,
    shape: "knob",
    encoder_settings: { accel_enabled: true, accel_fast_ms: 65, accel_multiplier: 4, has_switch: true },
    layers: {},
    bindings: [],
  });

  const isOnboarding = Boolean(opts.isOnboarding);
  wizardState = {
    isOnboarding,
    step: 1,
    connectionMode: opts.startMode || "virtual",
    replaceExisting: isOnboarding || allProjects.length <= 1,
    showImportBox: false,
    importJsonText: "",
    importError: "",
    discoveryRunning: false,
    discoveryDone: false,
    shTestStatus: "",
    shTestError: "",
    capabilities: onboardingState.capabilities || {},
    draft: {
      id: isOnboarding || allProjects.length <= 1 ? "mp_studio_1" : `mp_${Date.now().toString(36)}`,
      name: isOnboarding ? "Mein erstes Macropad" : `Macropad ${allProjects.length + 1}`,
      board_id: baseBoardId,
      variant: baseVariant,
      cols,
      rows,
      layout_mode: "grid",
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
      extra_leds: [],
      profiles: [
        { id: "prof_led", index: 0, name: "Profil 1 · LED & Geräte", mode: "led", color: "#0284c7", led_slot: 0 },
        { id: "prof_macro", index: 1, name: "Profil 2 · Normales Macropad", mode: "macro", color: "#10b981", led_slot: 1 },
      ],
      active_profile: 0,
      smarthome_url: project?.smarthome_url || "http://127.0.0.1:3000",
      smarthome_plugin_key: project?.smarthome_plugin_key || "",
      direct_targets: project?.direct_targets ? JSON.parse(JSON.stringify(project.direct_targets)) : [],
      plugin_connected: false,
      controls,
    },
    encoderLedPreset: "bright_color_toggle",
    encoderMacroPreset: "volume",
    validation: { valid: true, errors: [], warnings: [], pinIssues: {} },
    selectedPort: "",
  };

  activeModal = "wizard";
  renderModal();
  api("/api/capabilities")
    .then((caps) => {
      if (wizardState) {
        wizardState.capabilities = caps;
        renderModal();
      }
    })
    .catch(() => {});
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
  const multiTargets = targets.length > 1;
  const mainTgtId = multiTargets ? "__selected__" : (targets[0]?.id || "");
  let ledActionIdx = 0;

  for (const c of d.controls) {
    if (c.kind === "encoder") {
      const hasSwitch = c.encoder_settings?.has_switch !== false;
      const p0 = [
        {
          id: `b_${c.id}_cw`,
          trigger: "cw",
          action: wizardState.encoderLedPreset === "bright_color_toggle" ? "mode_step" : "step_brightness",
          step: 15,
          target_kind: "direct_led",
          direct_target_id: mainTgtId,
          profile_index: 0,
        },
        {
          id: `b_${c.id}_ccw`,
          trigger: "ccw",
          action: wizardState.encoderLedPreset === "bright_color_toggle" ? "mode_step" : "step_brightness",
          step: -15,
          target_kind: "direct_led",
          direct_target_id: mainTgtId,
          profile_index: 0,
        },
      ];
      if (hasSwitch) {
        p0.push(
          wizardState.encoderLedPreset === "bright_color_toggle"
            ? { id: `b_${c.id}_pr`, trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 }
            : { id: `b_${c.id}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: mainTgtId, profile_index: 0 },
        );
        if (multiTargets) {
          p0.push({
            id: `b_${c.id}_dbl`,
            trigger: "enc_double",
            action: "cycle_target",
            target_kind: "direct_led",
            include_all_target: true,
            step: 1,
            profile_index: 0,
          });
        }
      }
      const p1 = [
        { id: `b_${c.id}_m_cw`, trigger: "cw", action: "media", media: wizardState.encoderMacroPreset === "media" ? "next" : "vol_up", target_kind: "hid", profile_index: 1 },
        { id: `b_${c.id}_m_ccw`, trigger: "ccw", action: "media", media: wizardState.encoderMacroPreset === "media" ? "prev" : "vol_down", target_kind: "hid", profile_index: 1 },
      ];
      if (hasSwitch) {
        p1.push({
          id: `b_${c.id}_m_pr`,
          trigger: "enc_press",
          action: "media",
          media: wizardState.encoderMacroPreset === "media" ? "play_pause" : "mute",
          target_kind: "hid",
          profile_index: 1,
        });
      }
      c.bindings = [...p0, ...p1];
    } else if (c.bindings?.some((b) => b.action === "next_profile" || b.action === "cycle_mode" || b.action === "cycle_target" || b.action === "select_target")) {
      // keep dedicated profile / mode / LED-target switch key
    } else if (mainTgtId || wizardState.connectionMode === "virtual") {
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
          direct_target_id: mainTgtId || "__all__",
          profile_index: 0,
        },
        {
          id: `b_${c.id}_1`,
          trigger: "click",
          action: "hotkey",
          keys: ["Ctrl", String(ledActionIdx)],
          target_kind: "hid",
          profile_index: 1,
        },
      ];
    }
  }
}

let lastModalScrollKey = "";

function renderModal() {
  const root = $("#modalRoot");
  if (!activeModal) {
    lastModalScrollKey = "";
    root.hidden = true;
    setChildren(root);
    return;
  }
  const modalKey = `${activeModal}:${activeModal === "wizard" ? wizardState?.step : activeModal === "hardware" ? hardwareTab : ""}`;
  const preserveScroll = modalKey === lastModalScrollKey;
  const prevBodyScroll = preserveScroll ? (root.querySelector(".setup-body")?.scrollTop || 0) : 0;
  const prevDialogScroll = preserveScroll ? (root.querySelector(".setup-dialog")?.scrollTop || 0) : 0;
  const prevBackdropScroll = preserveScroll ? (root.querySelector(".setup-backdrop")?.scrollTop || 0) : 0;
  lastModalScrollKey = modalKey;

  root.hidden = false;

  if (activeModal === "flash") renderFlashModal(root);
  else if (activeModal === "hardware") renderHardwareModal(root);
  else if (activeModal === "wizard") renderWizardModal(root);
  else if (activeModal === "confirm") renderConfirmModal(root);

  const restoreScrollPositions = () => {
    const bodyEl = root.querySelector(".setup-body");
    const dialogEl = root.querySelector(".setup-dialog");
    const backdropEl = root.querySelector(".setup-backdrop");
    if (bodyEl) bodyEl.scrollTop = prevBodyScroll;
    if (dialogEl) dialogEl.scrollTop = prevDialogScroll;
    if (backdropEl) backdropEl.scrollTop = prevBackdropScroll;
  };
  restoreScrollPositions();
  if (preserveScroll && (prevBodyScroll > 0 || prevDialogScroll > 0 || prevBackdropScroll > 0)) {
    requestAnimationFrame(restoreScrollPositions);
  }
}

function renderConfirmModal(root) {
  if (!confirmDialogData) return;
  const isAction = confirmDialogData.mode === "action";
  setChildren(
    root,
    h(
      "div",
      { class: "setup-backdrop" },
      h(
        "div",
        { class: "setup-dialog compact", role: "alertdialog", "aria-modal": "true", "aria-label": confirmDialogData.title },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, confirmDialogData.title),
          h("button", { type: "button", class: "sm ghost", "aria-label": "Dialog schließen", onclick: closeModal }, "Abbrechen"),
        ),
        h(
          "div",
          { class: "setup-body" },
          h("div", { class: `status-banner ${confirmDialogData.danger ? "err" : "warn"}` }, confirmDialogData.description),
        ),
        h(
          "div",
          { class: "setup-foot" },
          h("button", { type: "button", class: "sm ghost", onclick: closeModal }, "Abbrechen"),
          isAction
            ? h(
                "button",
                {
                  type: "button",
                  class: `sm ${confirmDialogData.danger ? "danger" : "primary"}`,
                  onclick: confirmDialogData.onConfirm,
                },
                confirmDialogData.confirmLabel || "Bestätigen",
              )
            : h(
                "div",
                { class: "row-inline" },
                h("button", { type: "button", class: "sm danger", onclick: confirmDialogData.onDiscardAndProceed }, "Ohne Speichern fortfahren"),
                h("button", { type: "button", class: "sm primary", onclick: confirmDialogData.onSaveAndProceed }, "Speichern & fortfahren"),
              ),
        ),
      ),
    ),
  );
}

function renderFlashModal(root) {
  let fwPreview = null;
  let portSelectEl = null;
  const usesBleHid = !boardSupportsUsbHid() && boardSupportsBle() && (flashPreviewMeta?.bleHidEnabled || controllerHasMacroBindings(project));
  const hasPlaceholderBle = controllerHasPlaceholderBleTarget(project);
  const needsWifi = controllerNeedsWifiConfig(project);
  const bridgeSupported = Boolean(serialBridgeStatus.supported || appCapabilities.usb_serial?.bridge_supported);

  const buildFirmwarePayload = (extra = {}) => ({
    controller: project,
    wifi_ssid: flashWifiSsid.trim(),
    wifi_pass: flashWifiPass,
    server_host: flashServerHost.trim(),
    server_port: Number(flashServerPort) || 3000,
    ...extra,
  });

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
        h("button", { type: "button", class: "sm ghost", "aria-label": "Dialog schließen", onclick: closeModal }, "Schließen"),
      ),
      h(
        "div",
        { class: "setup-body" },
        !validationState.valid
          ? h("div", { class: "status-banner err" }, `Pin-Fehler: ${validationState.errors?.[0] || "Bitte Pins korrigieren."}`)
          : null,
        project?.plugin_connected && (!hasValidDeviceToken(project?.device_token) || flashPreviewMeta?.missingDeviceToken)
          ? h(
              "div",
              { class: "status-banner info row-inline", style: "justify-content:space-between;" },
              h(
                "span",
                {},
                "Kein Geräte-Token gespeichert – beim ersten Verbinden erscheint automatisch eine Freigabe-Meldung auf der SmartHome-Website für den Administrator (optional vorab synchronisierbar).",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm primary",
                  onclick: async () => {
                    try {
                      await syncControllerWithSmartHome(project, { rotateToken: true, persist: true });
                      flashPreviewMeta = await api(
                        `/api/macropads/${encodeURIComponent(project.id)}/firmware`,
                        "POST",
                        buildFirmwarePayload(),
                      );
                      renderModal();
                      toast("Mit SmartHome synchronisiert & Geräte-Token gespeichert.");
                    } catch (err) {
                      toast(err.message);
                    }
                  },
                },
                "Optional: Jetzt synchronisieren",
              ),
            )
          : null,
        usesBleHid
          ? h(
              "div",
              { class: "status-banner info" },
              `Bluetooth-Tastatur (BLE HID) aktiv: Nach dem Flashen unter Windows einmalig Bluetooth → Gerät hinzufügen → „${project?.name || "Macropad"}“ koppeln, damit Hotkeys & Medien direkt funktionieren.`,
            )
          : null,
        hasPlaceholderBle
          ? h(
              "div",
              { class: "status-banner warn row-inline", style: "justify-content:space-between;" },
              h(
                "span",
                {},
                "Mindestens ein BLE-LED-Ziel nutzt noch die Beispiel-MAC (A4:C1:38:00:11:22) oder hat keine MAC-Adresse.",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () => openHardwareModal("leds"),
                },
                "BLE-LEDs prüfen →",
              ),
            )
          : null,
        needsWifi
          ? h(
              "div",
              { class: "card-box" },
              h("strong", {}, "WLAN & SmartHome-Verbindung (für ESP32)"),
              h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "WLAN-Name (2,4 GHz SSID)",
                  h("input", {
                    type: "text",
                    value: flashWifiSsid,
                    placeholder: appCapabilities.wifi?.last_ssid || "MeinWLAN",
                    oninput: (e) => {
                      flashWifiSsid = e.target.value;
                    },
                  }),
                ),
                h(
                  "div",
                  { class: "field" },
                  h("span", {}, "WLAN-Passwort"),
                  createPasswordField({
                    value: flashWifiPass,
                    placeholder: "WLAN-Passwort",
                    ariaLabel: "WLAN-Passwort",
                    showLabel: "WLAN-Passwort anzeigen",
                    hideLabel: "WLAN-Passwort verbergen",
                    oninput: (e) => {
                      flashWifiPass = e.target.value;
                    },
                  }),
                ),
              ),
              project?.plugin_connected
                ? h(
                    "div",
                    { class: "grid-2" },
                    h(
                      "label",
                      { class: "field" },
                      "SmartHome-Server IP (LAN-IP)",
                      h("input", {
                        type: "text",
                        class: "mono",
                        value: flashServerHost,
                        placeholder: appCapabilities.smarthome?.lan_ipv4 || "192.168.178.10",
                        oninput: (e) => {
                          flashServerHost = e.target.value;
                        },
                      }),
                    ),
                    h(
                      "label",
                      { class: "field" },
                      "Server-Port",
                      h("input", {
                        type: "number",
                        min: "1",
                        max: "65535",
                        value: flashServerPort,
                        oninput: (e) => {
                          flashServerPort = e.target.value;
                        },
                      }),
                    ),
                  )
                : null,
              project?.plugin_connected
                ? h(
                    "div",
                    { class: "meta-line" },
                    "Hinweis: Der ESP32 im WLAN benötigt die lokale LAN-IP deines PCs/Servers (nicht 127.0.0.1).",
                  )
                : null,
            )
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
              { "aria-label": "ESP32 USB-Port" },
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
                  flashCancelling = false;
                  activeFlashJobId = null;
                  flashAbortController = new AbortController();
                  flashErrorText = "";
                  flashSuccessText = "";
                  flashCancelledText = "";
                  flashLogText = "Prüfe ESP32-Flash-Toolchain & kompiliere Firmware (beim ersten Mal ggf. einige Minuten)...";
                  renderModal();
                  try {
                    if (project?.plugin_connected && !hasValidDeviceToken(project?.device_token)) {
                      await syncControllerWithSmartHome(project, { rotateToken: true, persist: true }).catch(() => {});
                    }
                    await saveProject(true);
                    const startRes = await fetch(`/api/macropads/${encodeURIComponent(project.id)}/upload`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      signal: flashAbortController.signal,
                      body: JSON.stringify(buildFirmwarePayload({ port: chosenPort, auto_install: true, async: true })),
                    });
                    const startData = await startRes.json().catch(() => ({}));
                    if (!startRes.ok) {
                      const err = new Error(formatStudioError(startData.detail || startData.message || startRes.statusText, startRes.status));
                      err.data = startData;
                      throw err;
                    }
                    if (startData.job) {
                      activeFlashJobId = startData.job;
                      renderModal();
                      const deadline = Date.now() + 25 * 60 * 1000;
                      let finalJob = null;
                      let pollFailures = 0;
                      while (Date.now() < deadline) {
                        await new Promise((r) => setTimeout(r, 450));
                        let st;
                        try {
                          st = await api(`/api/macropads/flash-jobs/${encodeURIComponent(startData.job)}`, "GET", undefined, { cache: "no-store" });
                          pollFailures = 0;
                        } catch (pollErr) {
                          pollFailures++;
                          if (pollFailures >= 6 || pollErr?.status === 404) throw pollErr;
                          continue;
                        }
                        if (st.log) flashLogText = st.log;
                        else if (st.msg) flashLogText = st.msg;
                        // In-place update preserves scroll position & keyboard focus during polling
                        const liveLogEl = document.querySelector("#modalRoot pre.flash-log");
                        if (liveLogEl) {
                          const wasNearBottom = liveLogEl.scrollHeight - liveLogEl.scrollTop - liveLogEl.clientHeight < 64;
                          liveLogEl.textContent = flashLogText;
                          if (wasNearBottom) liveLogEl.scrollTop = liveLogEl.scrollHeight;
                        }
                        const livePctEl = document.querySelector("#modalRoot [data-flash-pct]");
                        if (livePctEl && typeof st.pct === "number") {
                          const clamped = Math.max(4, Math.min(100, Math.round(st.pct)));
                          livePctEl.style.width = `${clamped}%`;
                          livePctEl.setAttribute("aria-valuenow", String(clamped));
                        }
                        const liveMsgEl = document.querySelector("#modalRoot [data-flash-msg]");
                        if (liveMsgEl && st.msg) {
                          liveMsgEl.textContent = `${st.msg}${typeof st.pct === "number" ? ` (${Math.round(st.pct)}%)` : ""}`;
                        }
                        if (st.state === "done" || st.state === "error" || st.state === "cancelled") {
                          finalJob = st;
                          break;
                        }
                      }
                      if (!finalJob) {
                        throw new Error("Zeitüberschreitung bei der Flash-Statusabfrage.");
                      }
                      if (finalJob.state === "cancelled") {
                        flashCancelledText = finalJob.msg || "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                        toast("Vorgang abgebrochen (Exit-Code 0).");
                      } else if (finalJob.state !== "done") {
                        const err = new Error(finalJob.detail || finalJob.msg || "Upload auf ESP32 fehlgeschlagen.");
                        err.data = { raw_log: finalJob.log };
                        throw err;
                      } else {
                        flashSuccessText = `✓ Firmware erfolgreich auf ${chosenPort} geflasht! Der ESP32 startet jetzt neu.`;
                        flashLogText = finalJob.log || "ESP32 erfolgreich geflasht!";
                        toast("ESP32 erfolgreich geflasht!");
                        refreshSerialPorts();
                      }
                    } else if (startData.cancelled) {
                      flashCancelledText = startData.detail || "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                      toast("Vorgang abgebrochen (Exit-Code 0).");
                    } else {
                      flashSuccessText = `✓ Firmware erfolgreich auf ${chosenPort} geflasht! Der ESP32 startet jetzt neu.`;
                      flashLogText = startData.log || "ESP32 erfolgreich geflasht!";
                      toast("ESP32 erfolgreich geflasht!");
                      refreshSerialPorts();
                    }
                  } catch (err) {
                    if (err?.name === "AbortError") {
                      flashCancelledText = "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                      toast("Vorgang abgebrochen (Exit-Code 0).");
                    } else {
                      flashErrorText = err.message;
                      flashLogText = err.data?.raw_log || err.message;
                    }
                  } finally {
                    flashRunning = false;
                    flashCancelling = false;
                    activeFlashJobId = null;
                    flashAbortController = null;
                    renderModal();
                  }
                },
              },
              flashRunning ? "Flashe auf ESP32..." : "Direkt auf ESP32 flashen",
            ),
            flashRunning
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger",
                    disabled: flashCancelling,
                    title: "Laufenden Kompilier-/Flash-Vorgang sauber mit Exit-Code 0 abbrechen",
                    onclick: async () => {
                      flashCancelling = true;
                      flashLogText = flashLogText ? `${flashLogText}\nBreche Vorgang ab (Exit-Code 0)...` : "Breche Vorgang ab (Exit-Code 0)...";
                      renderModal();
                      try {
                        if (activeFlashJobId) {
                          await api(`/api/macropads/flash-jobs/${encodeURIComponent(activeFlashJobId)}/cancel`, "POST", {});
                        } else if (flashAbortController) {
                          flashAbortController.abort();
                        }
                      } catch {
                        // poll loop or abort handles completion
                      }
                    },
                  },
                  flashCancelling ? "Bricht ab..." : "Abbrechen (Exit 0)",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                class: "sm ghost",
                disabled: flashRunning,
                title: "Löscht zwischengespeicherte Arduino-/PlatformIO-Build-Dateien bei Problemen",
                onclick: async () => {
                  try {
                    const out = await api("/api/esp32/clear-cache", "POST", {});
                    const mb = ((Number(out?.bytes_freed) || 0) / (1024 * 1024)).toFixed(1);
                    toast(
                      out?.removed?.length
                        ? `Build-Cache geleert (${mb} MB freigegeben).`
                        : "Build-Cache ist bereits leer.",
                    );
                  } catch (err) {
                    toast(err.message || "Build-Cache konnte nicht geleert werden.");
                  }
                },
              },
              "Build-Cache leeren",
            ),
            h(
              "span",
              { class: "meta-line" },
              serialToolchain.arduino_cli || serialToolchain.platformio
                ? "Flash-Tool bereit"
                : "Richtet beim ersten Klick automatisch arduino-cli + ESP32-Core ein",
            ),
          ),
          flashSuccessText ? h("div", { class: "status-banner ok" }, flashSuccessText) : null,
          flashCancelledText ? h("div", { class: "status-banner info" }, flashCancelledText) : null,
          flashErrorText ? h("div", { class: "status-banner err" }, flashErrorText) : null,
          flashRunning
            ? h(
                "div",
                { class: "mp-flash-progress-wrap", "aria-live": "polite" },
                h("div", { class: "mp-flash-progress-bar" }, h("div", { class: "mp-flash-progress-fill", "data-flash-pct": "1", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "10", style: "width:10%;" })),
                h("div", { class: "meta-line", "data-flash-msg": "1" }, "Vorbereitung..."),
              )
            : null,
          flashLogText
            ? flashSuccessText
              ? h(
                  "details",
                  { class: "meta-line" },
                  h("summary", { style: "cursor:pointer;" }, "Technisches Upload-Protokoll anzeigen"),
                  h("pre", { class: "flash-log", style: "margin-top:6px;" }, flashLogText),
                )
              : h("pre", { class: "flash-log" }, flashLogText)
            : null,
        ),
        bridgeSupported
          ? h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("strong", {}, "2. Optional: USB-Live-Brücke (Hotkeys per USB-Kabel)"),
                h(
                  "span",
                  { class: `save-status ${serialBridgeStatus.running ? "saved" : ""}` },
                  serialBridgeStatus.running ? `✓ Aktiv (${serialBridgeStatus.port})` : "Inaktiv",
                ),
              ),
              h(
                "div",
                { class: "meta-line" },
                "Führt Hotkeys, Textbausteine und Medien direkt über das USB-Kabel auf diesem Windows-PC aus – auch ohne Bluetooth-Kopplung. Beim erneuten Flashen wird der Port automatisch freigegeben.",
              ),
              h(
                "div",
                { class: "row-inline" },
                serialBridgeStatus.running
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger",
                        onclick: async () => {
                          try {
                            serialBridgeStatus = await api("/api/serial/bridge/stop", "POST");
                            toast("USB-Live-Brücke gestoppt.");
                          } catch (err) {
                            toast(err.message);
                          }
                          renderModal();
                        },
                      },
                      "USB-Live-Brücke stoppen",
                    )
                  : h(
                      "button",
                      {
                        type: "button",
                        class: "sm primary",
                        disabled: flashRunning,
                        onclick: async () => {
                          const chosenPort = portSelectEl?.value || serialPorts[0]?.address || "";
                          if (!chosenPort) {
                            toast("Bitte zuerst einen USB/COM-Port auswählen.");
                            return;
                          }
                          try {
                            serialBridgeStatus = await api("/api/serial/bridge/start", "POST", {
                              port: chosenPort,
                              smarthome_url: project.plugin_connected ? project.smarthome_url || "" : "",
                              plugin_key: project.smarthome_plugin_key || "",
                            });
                            toast(`USB-Live-Brücke auf ${chosenPort} gestartet.`);
                          } catch (err) {
                            toast(err.message);
                          }
                          renderModal();
                        },
                      },
                      "USB-Live-Brücke starten",
                    ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: async () => {
                      try {
                        serialBridgeStatus = await api("/api/serial/bridge/status");
                      } catch {
                        // ignore
                      }
                      renderModal();
                    },
                  },
                  "Status prüfen",
                ),
              ),
              serialBridgeStatus.last_event
                ? h(
                    "div",
                    { class: "meta-line mono" },
                    `Letztes Signal: ${serialBridgeStatus.last_event}${serialBridgeStatus.events_count ? ` (${serialBridgeStatus.events_count}×)` : ""}${serialBridgeStatus.lines_seen ? ` · Zeilen: ${serialBridgeStatus.lines_seen}` : ""}`,
                  )
                : null,
              serialBridgeStatus.error ? h("div", { class: "status-banner err" }, serialBridgeStatus.error) : null,
            )
          : null,
        h(
          "details",
          { class: "card-box" },
          h("summary", { style: "cursor:pointer; font-weight:600;" }, "Manueller Sketch (.ino) / PlatformIO Export"),
          h(
            "div",
            { class: "meta-line", style: "margin-top:8px;" },
            "Für die Arduino IDE erforderlich: Board-Paket ",
            h("strong", {}, flashPreviewMeta?.requiredCore || "esp32:esp32 (3.x)"),
            " (nicht 4.0+, da dort BLEDevice.h entfernt wurde).",
          ),
          flashPreviewMeta?.requiredLibraries?.length
            ? h(
                "div",
                { class: "status-banner info", style: "margin-top:6px;" },
                h("strong", {}, "Benötigte Arduino-Bibliotheken (Bibliotheksverwalter): "),
                flashPreviewMeta.requiredLibraries.map((l) => `${l.name} (${l.authorHint})`).join(" · "),
              )
            : h(
                "div",
                { class: "meta-line", style: "margin-top:4px;" },
                "Hinweis: Beim direkten Flash oben werden Board-Paket (3.x) und alle Bibliotheken automatisch installiert.",
              ),
          h(
            "div",
            { class: "row-inline", style: "margin-top:8px;" },
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: async () => {
                  fwPreview = await api(`/api/macropads/${encodeURIComponent(project.id)}/firmware`, "POST", buildFirmwarePayload());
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
                  fwPreview = await api(`/api/macropads/${encodeURIComponent(project.id)}/firmware`, "POST", buildFirmwarePayload());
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
      .filter((p) => !cap || p.capabilities?.includes(cap) || (Array.isArray(p.flags) && p.flags.includes("flash")))
      .map((p) => {
        const isFlash = Array.isArray(p.flags) && p.flags.includes("flash");
        return h(
          "option",
          {
            value: String(p.gpio),
            selected: Number(currentPin) === p.gpio,
            disabled: isFlash,
          },
          formatPinLabel(p, cap),
        );
      }),
  ];

  const notifyPinChanged = async (msg = "✓ Pin-Änderung übernommen.") => {
    hwFeedbackMsg = msg;
    markDirty();
    await refreshValidation();
    renderAll();
    renderModal();
  };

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
      !validationState.valid
        ? h("div", { class: "status-banner err" }, `⚠ ${validationState.errors.join(" | ")}`)
        : validationState.warnings?.length
          ? h("div", { class: "status-banner warn" }, `Hinweis: ${validationState.warnings.join(" | ")}`)
          : hwFeedbackMsg
            ? h("div", { class: "status-banner ok" }, hwFeedbackMsg)
            : null,
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Mikrocontroller / Board",
          h(
            "select",
            {
              onchange: async (e) => {
                project.board_id = e.target.value;
                const nb = currentBoard();
                project.variant = nb?.variants?.[0]?.id || "a";
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                await notifyPinChanged(`Board geändert auf ${nb?.name || project.board_id} – Pins angepasst.`);
              },
            },
            allBoards.map((x) => h("option", { value: x.id, selected: x.id === project.board_id }, `${x.name} (${x.chip})`)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Board-Variante",
          h(
            "select",
            {
              onchange: async (e) => {
                project.variant = e.target.value;
                await notifyPinChanged("Board-Variante übernommen.");
              },
            },
            (b?.variants || [{ id: "a", name: "Standard" }]).map((v) =>
              h("option", { value: v.id, selected: v.id === project.variant }, v.name),
            ),
          ),
        ),
      ),
      renderBoardPinSummaryBar(b, project.variant),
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
                await notifyPinChanged("Verdrahtungsart umgestellt & Pins vergeben.");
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
                await notifyPinChanged(`Raster auf ${cols}×${project.rows} angepasst.`);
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
                await notifyPinChanged(`Raster auf ${project.cols}×${rows} angepasst.`);
              },
            }),
          ),
        ),
      ),
      renderStatusLedConfigBox(project, {
        title: "Status-LEDs & Pins",
        showBehavior: true,
        showColors: true,
        validationObj: validationState,
        onAutoAssign: async () => {
          const res = await autoAssignPinsForController(project);
          project = res.controller;
          validationState = res.validation;
          hwFeedbackMsg = "✓ Alle Controller-Pins (inkl. Status-LEDs) automatisch & konfliktfrei vergeben.";
          markDirty();
          renderAll();
          renderModal();
          toast("Alle Pins automatisch vergeben.");
        },
        onChange: async (msg) => {
          await notifyPinChanged(msg || "Status-LED-Pins übernommen.");
        },
      }),
      renderExtraLedsSection(project, pinOptions, validationState, (msg) => notifyPinChanged(msg || "Zusatz-LEDs aktualisiert.")),
      isMatrix
        ? renderMatrixPinsSection(project, pinOptions, validationState, () => notifyPinChanged())
        : null,
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("strong", {}, `Tasten & Drehgeber (${(project.controls || []).length})`),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                addDynamicControlToController(project, "button");
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                await notifyPinChanged("Taste hinzugefügt.");
              },
            },
            "+ Taste",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                addDynamicControlToController(project, "encoder", { hasSwitch: true });
                const res = await autoAssignPinsForController(project);
                project = res.controller;
                validationState = res.validation;
                await notifyPinChanged("Drehgeber hinzugefügt.");
              },
            },
            "+ Drehgeber",
          ),
        ),
      ),
      h(
        "div",
        { class: "setup-grid", style: `grid-template-columns: repeat(${Math.min(3, Number(project.cols) || 3)}, minmax(0, 1fr))` },
        (project.controls || []).map((c, ctrlIdx) => {
          const encHasSwitch = c.kind === "encoder" && c.encoder_settings?.has_switch !== false;
          const encPinProps = encHasSwitch
            ? [
                ["CLK", "pin_a"],
                ["DT", "pin_b"],
                ["SW (Drucktaste)", "pin_sw"],
              ]
            : [
                ["CLK", "pin_a"],
                ["DT", "pin_b"],
              ];
          return h(
            "div",
            { class: `setup-cell${c.kind === "encoder" ? " is-encoder" : ""}` },
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;" },
              h("strong", {}, c.label),
              h(
                "div",
                { class: "row-inline" },
                h(
                  "select",
                  {
                    style: "width:auto; min-height:32px; padding:4px 8px; font-size:12.5px;",
                    "aria-label": `Bauteil-Typ für ${c.label}`,
                    onchange: async (e) => {
                      c.kind = e.target.value;
                      if (c.kind === "encoder") {
                        c.pin = null;
                        c.encoder_settings = { ...(c.encoder_settings || {}), has_switch: true };
                      } else {
                        c.pin_a = null;
                        c.pin_b = null;
                        c.pin_sw = null;
                      }
                      const res = await autoAssignPinsForController(project);
                      project = res.controller;
                      validationState = res.validation;
                      await notifyPinChanged(`Typ von „${c.label}“ geändert.`);
                    },
                  },
                  [
                    ["button", "Taste"],
                    ["encoder", "Drehgeber"],
                  ].map(([v, l]) => h("option", { value: v, selected: c.kind === v }, l)),
                ),
                (project.controls || []).length > 1
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger",
                        "aria-label": `${c.label} entfernen`,
                        onclick: async () => {
                          project.controls.splice(ctrlIdx, 1);
                          if (selectedControlId === c.id) selectedControlId = project.controls[0]?.id || null;
                          await notifyPinChanged(`„${c.label}“ entfernt.`);
                        },
                      },
                      "×",
                    )
                  : null,
              ),
            ),
            c.kind === "encoder"
              ? h(
                  "label",
                  { class: "ctrl-checkbox-row" },
                  h("input", {
                    type: "checkbox",
                    checked: encHasSwitch,
                    onchange: async (e) => {
                      if (!c.encoder_settings) c.encoder_settings = {};
                      c.encoder_settings.has_switch = e.target.checked;
                      if (!e.target.checked) {
                        c.pin_sw = null;
                      } else {
                        const res = await autoAssignPinsForController(project);
                        project = res.controller;
                        validationState = res.validation;
                      }
                      await notifyPinChanged(e.target.checked ? "Drucktaste aktiviert." : "Drucktaste (SW-Pin) deaktiviert.");
                    },
                  }),
                  "Integrierte Drucktaste (SW-Pin)",
                )
              : null,
            c.kind === "encoder"
              ? h(
                  "div",
                  { class: "grid-2" },
                  encPinProps.map(([lbl, prop]) =>
                    h(
                      "label",
                      { class: `field ${pinFieldStatusClass(c[prop])}` },
                      lbl,
                      h(
                        "select",
                        {
                          onchange: async (e) => {
                            c[prop] = e.target.value === "" ? null : Number(e.target.value);
                            await notifyPinChanged();
                          },
                        },
                        pinOptions("digital_in", c[prop]),
                      ),
                      getPinIssuesForPin(c[prop]).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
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
                          onchange: async (e) => {
                            c.matrix_row = Number(e.target.value);
                            await notifyPinChanged();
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
                          onchange: async (e) => {
                            c.matrix_col = Number(e.target.value);
                            await notifyPinChanged();
                          },
                        },
                        colOptions(c.matrix_col ?? c.col ?? 0),
                      ),
                    ),
                  )
                : h(
                    "label",
                    { class: `field ${pinFieldStatusClass(c.pin)}` },
                    "GPIO",
                    h(
                      "select",
                      {
                        onchange: async (e) => {
                          c.pin = e.target.value === "" ? null : Number(e.target.value);
                          await notifyPinChanged();
                        },
                      },
                      pinOptions("digital_in", c.pin),
                    ),
                    getPinIssuesForPin(c.pin).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
                  ),
          );
        }),
      ),
    );
  } else if (hardwareTab === "leds") {
    tabBody = h(
      "div",
      { class: "card-box" },
      h(
        "div",
        { class: "status-banner info row-inline", style: "justify-content:space-between;" },
        h("span", {}, `Status-LEDs: ${formatStatusLedPinSummary(project)}`),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: () => {
              hardwareTab = "pins";
              renderModal();
            },
          },
          "Status-LED Pins ändern →",
        ),
      ),
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("strong", {}, "Direkte LED-Geräte (Bluetooth / WLAN / PWM)"),
        h(
          "div",
          { class: "row-inline" },
          h("button", { type: "button", class: "sm primary", disabled: bleScanLoading, onclick: runBleScan }, bleScanLoading ? "Scanne BLE..." : "BLE-LEDs scannen"),
          h(
            "button",
            { type: "button", class: "sm", disabled: bleReconnectCheckLoading, onclick: runBleReconnectCheck },
            bleReconnectCheckLoading ? "Prüfe Reichweite..." : "Reichweite prüfen",
          ),
          hasWebBluetooth()
            ? h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () =>
                    scanWebBluetoothDevice((dev) => {
                      const newTarget = {
                        id: `led_${Date.now().toString(36)}`,
                        name: dev.name,
                        transport: "ble_gatt",
                        ble_mac: dev.address,
                        ble_protocol: dev.ble_protocol,
                        ble_service_uuid: dev.ble_service_uuid,
                        ble_char_uuid: dev.ble_char_uuid,
                        web_device_id: dev.web_device_id || null,
                        auto_reconnect: true,
                      };
                      project.direct_targets.push(newTarget);
                      markDirty();
                      renderAll();
                      renderModal();
                    }),
                },
                "Browser-Bluetooth",
              )
            : null,
        ),
      ),
      bleScanError ? h("div", { class: "meta-line" }, bleScanError) : null,
      bleScanResults.length
        ? h(
            "div",
            { class: "ble-scan-list" },
            bleScanResults.map((item) => {
              const exists = (project.direct_targets || []).some(
                (t) =>
                  ((t.ble_mac || "").toUpperCase() === (item.address || "").toUpperCase()) ||
                  (item.name && t.name && t.name.trim().toLowerCase() === item.name.trim().toLowerCase() && t.ble_protocol === item.ble_protocol),
              );
              return h(
                "div",
                { class: `ble-scan-item${exists ? " selected" : ""}` },
                h(
                  "div",
                  {},
                  h("strong", {}, item.name),
                  h(
                    "div",
                    { class: "meta-line mono" },
                    `${item.address} · ${item.plugin_label || item.ble_protocol}${item.confidence ? ` · ${item.confidence}` : ""}`,
                  ),
                  item.ambiguous && item.ambiguity_reason
                    ? h("div", { class: "meta-line", style: "color:var(--amber, #d97706);" }, `Hinweis: ${item.ambiguity_reason}`)
                    : null,
                ),
                h(
                  "div",
                  { class: "row-inline" },
                  typeof item.rssi === "number" ? renderBleRssiMeter({ lastRssi: item.rssi, status: "paired_idle" }, { compact: true }) : null,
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
                            auto_reconnect: true,
                          });
                          markDirty();
                          renderAll();
                          renderModal();
                        }
                      },
                    },
                    exists ? "✓ Aktiv" : "Übernehmen",
                  ),
                ),
              );
            }),
          )
        : null,
      (project.direct_targets || []).map((t, idx) => {
        const pairedRec = t.transport === "ble_gatt" ? findPairedBleRecordForTarget(t) : null;
        const bleBadge = t.transport === "ble_gatt" ? getPairedBleStatusBadge(t) : null;
        return h(
          "div",
          { class: "setup-cell" },
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;" },
            h(
              "div",
              { class: "row-inline" },
              h("strong", {}, t.name),
              bleBadge ? h("span", { class: bleBadge.cls }, bleBadge.text) : null,
              t.transport === "ble_gatt" &&
              pairedRec &&
              pairedRec.status !== "out_of_range" &&
              typeof pairedRec.lastRssi === "number" &&
              pairedRec.lastRssi < 0
                ? renderBleRssiMeter(pairedRec, { compact: true })
                : null,
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm danger",
                onclick: () => {
                  const removed = project.direct_targets.splice(idx, 1)[0];
                  if (removed?.web_device_id) stopWebBleWatcher(removed.web_device_id);
                  if (removed?.id) api(`/api/ble/paired/${encodeURIComponent(removed.id)}`, "DELETE").catch(() => {});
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
                  ["duoco_strip", "duoCo Strip (ELK-BLEDOM · RGB)"],
                  ["magic_lantern", "Magic Lantern (MELK-OA21 · GRB)"],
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
          t.transport === "ble_gatt"
            ? h(
                "label",
                { class: "check-row", style: "margin-top:6px;" },
                h("input", {
                  type: "checkbox",
                  checked: t.auto_reconnect !== false,
                  onchange: (e) => {
                    t.auto_reconnect = e.target.checked;
                    if (!t.auto_reconnect && t.web_device_id) stopWebBleWatcher(t.web_device_id);
                    api("/api/ble/paired", "POST", {
                      target_id: t.id,
                      name: t.name,
                      ble_mac: t.ble_mac || "",
                      ble_protocol: t.ble_protocol,
                      auto_reconnect: t.auto_reconnect,
                    })
                      .then(() => refreshPairedBleStatus())
                      .catch(() => {});
                    markDirty();
                  },
                }),
                h("span", {}, "Automatisch wiederverbinden (sobald wieder in Reichweite)"),
              )
            : null,
          targetUsesAutoNameDiscovery(t)
            ? h(
                "div",
                { class: "status-banner info", style: "margin-top:6px;" },
                `Browser-Bluetooth-Ziel ohne feste MAC – der ESP32 merkt sich „${t.name}“ und verbindet sich automatisch neu, sobald die LED wieder in Reichweite ist.`,
              )
            : t.transport === "ble_gatt" && isPlaceholderBleMac(t.ble_mac)
              ? h(
                  "div",
                  { class: "status-banner warn", style: "margin-top:6px;" },
                  "Beispiel- oder leere MAC-Adresse – klicke oben auf „BLE-LEDs scannen“ oder trage die echte MAC deiner LED-Leiste ein.",
                )
              : null,
        );
      }),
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
              auto_reconnect: true,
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
      project.plugin_connected
        ? h(
            "div",
            { class: hasValidDeviceToken(project.device_token) ? "status-banner ok" : "status-banner info" },
            hasValidDeviceToken(project.device_token)
              ? `✓ Mit SmartHome verbunden & Geräte-Token gespeichert (${smarthomeTargets.bundles?.length || 0} Geräte, ${smarthomeTargets.groups?.length || 0} Gruppen).`
              : "ℹ Mit SmartHome verbunden (kein Token erforderlich) – bei der ersten Verbindung auf der SmartHome-Website einfach als Administrator auf „Annehmen“ klicken.",
          )
        : h("div", { class: "status-banner info" }, "Verbinde dich mit deinem SmartHome-Server, um Geräte, Gruppen & Szenen auf Tasten zu legen."),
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
        "div",
        { class: "field" },
        h("span", {}, "Plugin-Schlüssel"),
        createPasswordField({
          value: project.smarthome_plugin_key || "",
          placeholder: "Plugin-Schlüssel (optional)",
          ariaLabel: "Plugin-Schlüssel",
          showLabel: "Plugin-Schlüssel anzeigen",
          hideLabel: "Plugin-Schlüssel verbergen",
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
              try {
                await syncControllerWithSmartHome(project, {
                  rotateToken: !hasValidDeviceToken(project.device_token),
                  persist: true,
                });
                renderModal();
                toast("Mit SmartHome-Server verbunden & synchronisiert.");
              } catch (err) {
                toast(err.message);
              }
            },
          },
          "Verbinden & synchronisieren",
        ),
        project.plugin_connected
          ? h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: async () => {
                  try {
                    await syncControllerWithSmartHome(project, { rotateToken: true, persist: true });
                    renderModal();
                    toast("Neues SmartHome-Geräte-Token erzeugt & gespeichert.");
                  } catch (err) {
                    toast(err.message);
                  }
                },
              },
              "Neues Geräte-Token erzeugen",
            )
          : null,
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
        { class: "setup-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Hardware-Pins & LED-Ziele" },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, "Hardware-Pins & LED-Ziele"),
          h("button", { type: "button", class: "sm ghost", "aria-label": "Dialog schließen", onclick: closeModal }, "Schließen"),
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

// --- Guided First-Start Onboarding & Setup Wizard ---
function buildWizardConnectionOptions(w) {
  const caps = w.capabilities || {};
  const serialCount = serialPorts.length;
  const opts = [
    {
      id: "auto_discovery",
      title: "Automatische Geräteerkennung",
      desc: "Sucht gleichzeitig nach angeschlossenen USB-Ports und lokalen Bluetooth-Geräten.",
      meta: serialCount ? `${serialCount} USB-Port(s) erkannt` : "Aktive Hardware-Suche",
    },
    {
      id: "usb_serial",
      title: "USB-Verbindung (Seriell / COM)",
      desc: "Direkte Verbindung über USB-Datenkabel zum Programmieren & Flashen.",
      meta: serialCount ? `${serialCount} Port(s) bereit` : "Kabelverbindung / COM-Port",
    },
  ];
  if (hasWebSerial()) {
    opts.push({
      id: "web_serial",
      title: "Web Serial (Browser)",
      desc: "Direkter USB-Port-Zugriff über die Web-Serial-Schnittstelle dieses Browsers.",
      meta: webSerialDeviceInfo ? webSerialDeviceInfo.label : "Browser unterstützt Web Serial",
    });
  }
  if (hasWebBluetooth()) {
    opts.push({
      id: "web_bluetooth",
      title: "Web Bluetooth (Browser)",
      desc: "Bluetooth-Low-Energy-Geräte direkt über das Browser-Gerätefenster koppeln.",
      meta: "Browser unterstützt Web Bluetooth",
    });
  }
  opts.push(
    {
      id: "smarthome",
      title: "SmartHome-Plattform",
      desc: "Verbindet das Macropad mit dem bestehenden SmartHome-Server für Geräte & Szenen.",
      meta: w.draft.plugin_connected ? "Mit SmartHome verbunden" : caps.smarthome?.default_url || "http://127.0.0.1:3000",
    },
    {
      id: "manual",
      title: "Manuelle Einrichtung",
      desc: "Mikrocontroller, GPIOs, Tasten-Matrix und LEDs offline vorbereiten und exportieren.",
      meta: `${allBoards.length} Mikrocontroller verfügbar`,
    },
    {
      id: "virtual",
      title: "Virtuelles Makropad zum Testen",
      desc: "Ohne angeschlossene Hardware sofort im integrierten Simulator testen & belegen.",
      meta: "Sofort testbar (Dry-Run)",
    },
  );
  return opts;
}

function renderWizardModal(root) {
  const w = wizardState;
  if (!w) return;
  const d = w.draft;
  const b = allBoards.find((x) => x.id === d.board_id) || allBoards[0];
  const stepNames = [
    [1, "1. Willkommen"],
    [2, "2. Macropad & Verbindung"],
    [3, "3. Hardware & Layout"],
    [4, "4. LEDs & Profile"],
    [5, "5. Fertigstellen"],
  ];

  const completeOnboardingAndClose = async (mode = "skipped") => {
    await api("/api/onboarding/complete", "POST", { completed: true, connection_mode: mode }).catch(() => {});
    onboardingState.first_run = false;
    onboardingState.completed = true;
    closeModal();
  };

  let bodyEl = null;
  if (w.step === 1) {
    let fileInputEl = null;
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "wizard-hero" },
        h("span", { class: "wizard-hero-kicker" }, "Erste Einrichtung"),
        h("h3", {}, "Willkommen im Macropad Studio"),
        h(
          "p",
          {},
          "Richte dein erstes physisches oder virtuelles Makropad Schritt für Schritt ein – von Mikrocontroller und Pin-Layout bis zu LED-Steuerung, Makros und SmartHome-Anbindung.",
        ),
      ),
      h(
        "div",
        { class: "wizard-explain-grid" },
        h(
          "div",
          { class: "wizard-explain-card" },
          h("h4", {}, "Was ist das Macro Studio?"),
          h("p", {}, "Eine eigenständige Studio-Anwendung zur Konfiguration von frei belegbaren Tasten, Drehgebern, Status-LEDs, Ebenen und Automations-Flows."),
        ),
        h(
          "div",
          { class: "wizard-explain-card" },
          h("h4", {}, "Was kann man damit machen?"),
          h("p", {}, "Steuere LEDs direkt per Bluetooth/GPIO, sende USB-Tastenkürzel & Medienbefehle an den PC oder löse mehrstufige SmartHome-Szenen aus."),
        ),
        h(
          "div",
          { class: "wizard-explain-card" },
          h("h4", {}, "Was wird benötigt?"),
          h("p", {}, "Ein unterstützter Mikrocontroller (z. B. ESP32, RP2040/Pico, Arduino) per USB oder Bluetooth – oder starte ohne Hardware direkt mit dem virtuellen Makropad."),
        ),
        h(
          "div",
          { class: "wizard-explain-card" },
          h("h4", {}, "Verbindung zur SmartHome-Plattform"),
          h("p", {}, "Optional synchronisierst du dein Makropad direkt mit dem bestehenden SmartHome-Server, um dessen Geräte, Gruppen und Szenen auf Tasten zu legen."),
        ),
      ),
      h(
        "div",
        { class: "wizard-welcome-actions" },
        h(
          "button",
          {
            type: "button",
            class: "primary",
            onclick: () => {
              w.step = 2;
              renderModal();
            },
          },
          "Neues Macropad einrichten",
        ),
        h(
          "button",
          {
            type: "button",
            onclick: () => {
              w.showImportBox = !w.showImportBox;
              renderModal();
            },
          },
          "Konfiguration importieren (.json)",
        ),
      ),
      w.showImportBox
        ? h(
            "div",
            { class: "import-panel" },
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;" },
              h("strong", {}, "Bestehende Macropad-Konfiguration (.json) importieren"),
              (() => {
                fileInputEl = h("input", {
                  type: "file",
                  accept: ".json,application/json",
                  style: "display:none",
                  onchange: async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    w.importJsonText = await file.text();
                    w.importError = "";
                    renderModal();
                  },
                });
                return h(
                  "div",
                  { class: "row-inline" },
                  fileInputEl,
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => fileInputEl?.click(),
                    },
                    "JSON-Datei wählen",
                  ),
                );
              })(),
            ),
            h("textarea", {
              placeholder: 'Macropad-JSON hier einfügen oder oben eine .json-Datei wählen...',
              value: w.importJsonText || "",
              oninput: (e) => {
                w.importJsonText = e.target.value;
              },
            }),
            w.importError ? h("div", { class: "status-banner err" }, w.importError) : null,
            h(
              "div",
              { class: "row-inline" },
              h(
                "button",
                {
                  type: "button",
                  class: "sm primary",
                  onclick: async () => {
                    try {
                      const parsed = JSON.parse(w.importJsonText || "");
                      await importProjectConfigFromObject(parsed, { replaceExisting: w.replaceExisting });
                      await completeOnboardingAndClose("import");
                      toast("Konfiguration erfolgreich importiert.");
                    } catch (err) {
                      w.importError = err.message || "Ungültiges JSON-Format.";
                      renderModal();
                    }
                  },
                },
                "Importieren & Studio öffnen",
              ),
            ),
          )
        : null,
    );
  } else if (w.step === 2) {
    const connOpts = buildWizardConnectionOptions(w);
    if (!connOpts.some((o) => o.id === w.connectionMode)) {
      w.connectionMode = "virtual";
    }
    const mode = w.connectionMode;

    let detailPanel = null;
    if (mode === "auto_discovery") {
      detailPanel = h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, "Automatische Hardware-Erkennung"),
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              disabled: w.discoveryRunning,
              onclick: async () => {
                w.discoveryRunning = true;
                renderModal();
                await refreshSerialPorts();
                if (w.capabilities?.ble_scan?.available) {
                  await runBleScan();
                }
                w.discoveryRunning = false;
                w.discoveryDone = true;
                renderModal();
              },
            },
            w.discoveryRunning ? "Suche läuft..." : "Jetzt nach Geräten suchen",
          ),
        ),
        serialPorts.length
          ? h(
              "div",
              { class: "status-banner ok" },
              `${serialPorts.length} USB/COM-Port(s) gefunden: ${serialPorts.map((p) => `${p.address} (${p.name})`).join(", ")}`,
            )
          : h("div", { class: "meta-line" }, serialScanMsg || "Noch kein USB-Controller gefunden. Kabel prüfen oder unten manuell/virtuell fortfahren."),
        bleScanResults.length
          ? h("div", { class: "status-banner info" }, `${bleScanResults.length} Bluetooth-LED-Gerät(e) entdeckt – in Schritt 4 direkt übernehmbar.`)
          : null,
      );
    } else if (mode === "usb_serial") {
      detailPanel = h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, "USB-Port (Seriell / COM)"),
          h("button", { type: "button", class: "sm", onclick: refreshSerialPorts }, "USB-Ports aktualisieren"),
        ),
        h(
          "select",
          {
            "aria-label": "USB-Port auswählen",
            onchange: (e) => {
              w.selectedPort = e.target.value;
            },
          },
          serialPorts.length
            ? serialPorts.map((p) => h("option", { value: p.address, selected: w.selectedPort === p.address }, `${p.address} – ${p.name}`))
            : [h("option", { value: "" }, "Kein USB-Port erkannt – Hardware anschließen oder später flashen")],
        ),
        h("div", { class: "meta-line" }, serialScanMsg || "Firmware kann im letzten Schritt direkt über diesen Port übertragen werden."),
      );
    } else if (mode === "web_serial") {
      detailPanel = h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, "Web Serial Port (Browser)"),
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              onclick: () =>
                scanWebSerialDevice((info) => {
                  if (info.suggestedBoardId && allBoards.some((x) => x.id === info.suggestedBoardId)) {
                    d.board_id = info.suggestedBoardId;
                    const nb = allBoards.find((x) => x.id === d.board_id);
                    d.variant = nb?.variants?.[0]?.id || "a";
                    refreshWizardAutoPins().then(() => renderModal());
                  } else {
                    renderModal();
                  }
                }),
            },
            "Browser-USB-Port wählen",
          ),
        ),
        webSerialDeviceInfo
          ? h("div", { class: "status-banner ok" }, `Erkannt: ${webSerialDeviceInfo.label}`)
          : h("div", { class: "meta-line" }, "Klicke auf „Browser-USB-Port wählen“, um dein Gerät im Browser freizugeben."),
      );
    } else if (mode === "web_bluetooth") {
      detailPanel = h(
        "div",
        { class: "card-box" },
        h(
          "div",
          { class: "row-inline", style: "justify-content:space-between;" },
          h("strong", {}, "Web Bluetooth Gerät koppeln"),
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              onclick: () =>
                scanWebBluetoothDevice((dev) => {
                  d.direct_targets.push({
                    id: `led_${Date.now().toString(36)}`,
                    name: dev.name,
                    transport: "ble_gatt",
                    ble_mac: dev.address,
                    ble_protocol: dev.ble_protocol,
                    ble_service_uuid: dev.ble_service_uuid,
                    ble_char_uuid: dev.ble_char_uuid,
                    web_device_id: dev.web_device_id || null,
                    auto_reconnect: true,
                  });
                  renderModal();
                }),
            },
            "Bluetooth-Gerät wählen",
          ),
        ),
        h("div", { class: "meta-line" }, `${d.direct_targets.length} Bluetooth-Ziel(e) in diesem Setup vorgemerkt.`),
      );
    } else if (mode === "smarthome") {
      detailPanel = h(
        "div",
        { class: "card-box" },
        h("strong", {}, "SmartHome-Plattform verbinden"),
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Server-URL",
            h("input", {
              type: "url",
              value: d.smarthome_url || "http://127.0.0.1:3000",
              oninput: (e) => {
                d.smarthome_url = e.target.value;
              },
            }),
          ),
          h(
            "div",
            { class: "field" },
            h("span", {}, "Plugin-Schlüssel (optional)"),
            createPasswordField({
              value: d.smarthome_plugin_key || "",
              placeholder: "Plugin-Schlüssel eingeben",
              ariaLabel: "Plugin-Schlüssel",
              showLabel: "Plugin-Schlüssel anzeigen",
              hideLabel: "Plugin-Schlüssel verbergen",
              oninput: (e) => {
                d.smarthome_plugin_key = e.target.value;
              },
            }),
          ),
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
                w.shTestError = "";
                w.shTestStatus = "Verbinde mit SmartHome-Server…";
                renderModal();
                try {
                  await syncControllerWithSmartHome(d, {
                    rotateToken: !hasValidDeviceToken(d.device_token),
                    persist: false,
                    onStatus: (msg) => {
                      w.shTestStatus = msg;
                      renderModal();
                    },
                  });
                  w.shTestStatus = `Verbunden & synchronisiert (${smarthomeTargets.bundles?.length || 0} Geräte, ${smarthomeTargets.groups?.length || 0} Gruppen${hasValidDeviceToken(d.device_token) ? ", Geräte-Token aktiv" : ""}).`;
                } catch (err) {
                  w.shTestStatus = "";
                  w.shTestError = err.message;
                }
                renderModal();
              },
            },
            "Verbinden, synchronisieren & Ziele laden",
          ),
        ),
        w.shTestStatus ? h("div", { class: "status-banner ok" }, w.shTestStatus) : null,
        w.shTestError ? h("div", { class: "status-banner err" }, w.shTestError) : null,
      );
    } else if (mode === "virtual") {
      detailPanel = h(
        "div",
        { class: "status-banner info" },
        "Virtuelles Makropad aktiv: Alle Tasten, Drehgeber, Ebenen, Status-LEDs und Makro-Abläufe lassen sich direkt im eingebauten Simulator ohne Hardware testen.",
      );
    } else {
      detailPanel = h(
        "div",
        { class: "status-banner info" },
        "Manuelle Einrichtung: Konfiguriere Mikrocontroller, Tasten-Layout, Drehgeber und Pins frei und exportiere anschließend Konfiguration oder Firmware.",
      );
    }

    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Name deines Makropads",
          h("input", {
            type: "text",
            value: d.name,
            oninput: (e) => {
              d.name = e.target.value;
            },
          }),
        ),
        !w.isOnboarding && allProjects.length > 0
          ? h(
              "label",
              { class: "field" },
              "Speicherziel",
              h(
                "select",
                {
                  onchange: (e) => {
                    w.replaceExisting = e.target.value === "replace";
                    d.id = w.replaceExisting ? "mp_studio_1" : `mp_${Date.now().toString(36)}`;
                  },
                },
                [
                  h("option", { value: "replace", selected: w.replaceExisting }, "Aktives Setup ersetzen"),
                  h("option", { value: "add", selected: !w.replaceExisting }, "Als zusätzliches Macropad anlegen"),
                ],
              ),
            )
          : h(
              "div",
              { class: "field" },
              "Verfügbare Boards & Ziel",
              h("div", { class: "board-spec-bar" }, `${allBoards.length} Mikrocontroller · Erstes Macropad`),
            ),
      ),
      h("strong", {}, "Verbindungsart auswählen"),
      h(
        "div",
        { class: "conn-grid" },
        connOpts.map((opt) =>
          h(
            "button",
            {
              type: "button",
              class: "conn-card",
              "aria-pressed": w.connectionMode === opt.id ? "true" : "false",
              onclick: () => {
                w.connectionMode = opt.id;
                renderModal();
              },
            },
            h("span", { class: "conn-card-title" }, opt.title),
            h("span", { class: "conn-card-desc" }, opt.desc),
            h("span", { class: "conn-card-meta" }, opt.meta),
          ),
        ),
      ),
      detailPanel,
    );
  } else if (w.step === 3) {
    const pins = getPinsForBoard(d.board_id, d.variant);
    const isMatrix = d.wiring_mode === "matrix";
    const isFree = d.layout_mode === "free";
    ensureMatrixArrays(d);
    const pinOpts = (cap, cur) => [
      h("option", { value: "", selected: cur === null || cur === undefined }, "– Kein Pin –"),
      ...pins
        .filter((p) => !cap || p.capabilities?.includes(cap) || (Array.isArray(p.flags) && p.flags.includes("flash")))
        .map((p) => {
          const isFlash = Array.isArray(p.flags) && p.flags.includes("flash");
          return h("option", { value: String(p.gpio), selected: Number(cur) === p.gpio, disabled: isFlash }, formatPinLabel(p, cap));
        }),
    ];
    const wizRowOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.rows) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `Zeile ${idx + 1}`),
      );
    const wizColOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.cols) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `Spalte ${idx + 1}`),
      );
    const wizMatrixRowOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.rows) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `R${idx}`),
      );
    const wizMatrixColOpts = (cur) =>
      Array.from({ length: Math.max(1, Number(d.cols) || 1) }, (_, idx) =>
        h("option", { value: String(idx), selected: Number(cur) === idx }, `C${idx}`),
      );

    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "grid-2" },
        h(
          "label",
          { class: "field" },
          "Mikrocontroller",
          h(
            "select",
            {
              "aria-label": "Mikrocontroller auswählen",
              onchange: async (e) => {
                d.board_id = e.target.value;
                const nb = allBoards.find((x) => x.id === d.board_id);
                d.variant = nb?.variants?.[0]?.id || "a";
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            allBoards.map((x) => h("option", { value: x.id, selected: x.id === d.board_id }, `${x.name} (${x.chip})`)),
          ),
        ),
        h(
          "label",
          { class: "field" },
          "Variante",
          h(
            "select",
            {
              onchange: async (e) => {
                d.variant = e.target.value;
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            (b?.variants || [{ id: "a", name: "Standard" }]).map((v) =>
              h("option", { value: v.id, selected: v.id === d.variant }, v.name),
            ),
          ),
        ),
      ),
      renderBoardPinSummaryBar(b, d.variant),
      h(
        "div",
        { class: "grid-2" },
        h(
          "div",
          { class: "grid-2" },
          h(
            "label",
            { class: "field" },
            "Positionierung",
            h(
              "select",
              {
                "aria-label": "Positionierungs-Modus",
                onchange: (e) => {
                  d.layout_mode = e.target.value === "free" ? "free" : "grid";
                  for (const c of d.controls || []) {
                    if (c.x === undefined) c.x = c.col || 0;
                    if (c.y === undefined) c.y = c.row || 0;
                    if (c.w_units === undefined) c.w_units = 1;
                    if (c.h_units === undefined) c.h_units = 1;
                  }
                  renderModal();
                },
              },
              [
                ["grid", "Raster (Zeilen × Spalten)"],
                ["free", "Freie Positionierung (X / Y / Größe)"],
              ].map(([v, l]) => h("option", { value: v, selected: (d.layout_mode || "grid") === v }, l)),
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
                ["direct", "Direkte GPIOs"],
                ["matrix", "Schalter-Matrix"],
              ].map(([v, l]) => h("option", { value: v, selected: (d.wiring_mode || "direct") === v }, l)),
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
      ),
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("strong", {}, `Bauteile konfigurieren (${(d.controls || []).length} Elemente)`),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                addDynamicControlToController(d, "button");
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            "+ Taste",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                addDynamicControlToController(d, "encoder", { hasSwitch: true });
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            "+ Drehgeber",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                addDynamicControlToController(d, "encoder", { hasSwitch: false });
                await refreshWizardAutoPins();
                renderModal();
              },
            },
            "+ Drehgeber ohne Drucktaste",
          ),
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
            "Pins automatisch vergeben",
          ),
        ),
      ),
      h(
        "div",
        { class: "ctrl-config-list" },
        (d.controls || []).map((c, ctrlIdx) => {
          const role =
            c.kind === "encoder"
              ? "encoder"
              : c.bindings?.some((x) => x.action === "next_profile")
                ? "profile"
                : c.bindings?.some((x) => x.action === "cycle_mode")
                  ? "mode"
                  : "button";
          const encHasSwitch = c.kind === "encoder" && c.encoder_settings?.has_switch !== false;
          const encPinProps = encHasSwitch
            ? [
                ["CLK", "pin_a"],
                ["DT", "pin_b"],
                ["SW (Drucktaste)", "pin_sw"],
              ]
            : [
                ["CLK", "pin_a"],
                ["DT", "pin_b"],
              ];

          return h(
            "div",
            { class: `ctrl-config-card${role === "encoder" ? " is-encoder" : ""}` },
            h(
              "div",
              { class: "ctrl-config-head" },
              h("input", {
                type: "text",
                value: c.label,
                "aria-label": `Bezeichnung Element ${ctrlIdx + 1}`,
                oninput: (e) => {
                  c.label = e.target.value;
                },
              }),
              (d.controls || []).length > 1
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "sm danger",
                      "aria-label": `${c.label} entfernen`,
                      onclick: async () => {
                        d.controls.splice(ctrlIdx, 1);
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                        renderModal();
                      },
                    },
                    "×",
                  )
                : null,
            ),
            h(
              "div",
              { class: "grid-2" },
              h(
                "label",
                { class: "field" },
                "Typ / Funktion",
                h(
                  "select",
                  {
                    "aria-label": `Bauteil-Rolle für ${c.label}`,
                    onchange: async (e) => {
                      const v = e.target.value;
                      if (v === "encoder") {
                        c.kind = "encoder";
                        c.pin = null;
                        c.shape = "knob";
                        c.encoder_settings = { ...(c.encoder_settings || {}), has_switch: c.encoder_settings?.has_switch !== false };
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
                        c.shape = "rect";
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
                    ["button", "Taste"],
                    ["encoder", "Drehgeber"],
                    ["mode", "Taste: Hell ↔ Farbe"],
                    ["profile", "Taste: Profil 1/2"],
                  ].map(([v, l]) => h("option", { value: v, selected: role === v }, l)),
                ),
              ),
              h(
                "label",
                { class: "field" },
                "Form",
                h(
                  "select",
                  {
                    onchange: (e) => {
                      c.shape = e.target.value;
                    },
                  },
                  [
                    ["rect", "Standard (1×1)"],
                    ["wide", "Breit (2u)"],
                    ["tall", "Hoch (2u)"],
                    ["circle", "Rund"],
                    ["knob", "Drehknopf"],
                  ].map(([v, l]) => h("option", { value: v, selected: (c.shape || (c.kind === "encoder" ? "knob" : "rect")) === v }, l)),
                ),
              ),
            ),
            isFree
              ? h(
                  "div",
                  { class: "grid-2" },
                  h(
                    "label",
                    { class: "field" },
                    "Position X / Y",
                    h(
                      "div",
                      { class: "row-inline" },
                      h("input", {
                        type: "number",
                        step: "0.25",
                        value: String(c.x ?? c.col ?? 0),
                        "aria-label": `${c.label} X-Position`,
                        onchange: (e) => {
                          c.x = Math.max(0, Number(e.target.value) || 0);
                        },
                      }),
                      h("input", {
                        type: "number",
                        step: "0.25",
                        value: String(c.y ?? c.row ?? 0),
                        "aria-label": `${c.label} Y-Position`,
                        onchange: (e) => {
                          c.y = Math.max(0, Number(e.target.value) || 0);
                        },
                      }),
                    ),
                  ),
                  h(
                    "label",
                    { class: "field" },
                    "Größe B / H (U)",
                    h(
                      "div",
                      { class: "row-inline" },
                      h("input", {
                        type: "number",
                        min: "0.5",
                        max: "4",
                        step: "0.25",
                        value: String(c.w_units ?? 1),
                        onchange: (e) => {
                          c.w_units = Math.max(0.5, Math.min(4, Number(e.target.value) || 1));
                        },
                      }),
                      h("input", {
                        type: "number",
                        min: "0.5",
                        max: "4",
                        step: "0.25",
                        value: String(c.h_units ?? 1),
                        onchange: (e) => {
                          c.h_units = Math.max(0.5, Math.min(4, Number(e.target.value) || 1));
                        },
                      }),
                    ),
                  ),
                )
              : h(
                  "div",
                  { class: "grid-2" },
                  h(
                    "label",
                    { class: "field" },
                    "Position Zeile",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.row = Number(e.target.value);
                          c.y = c.row;
                        },
                      },
                      wizRowOpts(c.row ?? 0),
                    ),
                  ),
                  h(
                    "label",
                    { class: "field" },
                    "Position Spalte",
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          c.col = Number(e.target.value);
                          c.x = c.col;
                        },
                      },
                      wizColOpts(c.col ?? 0),
                    ),
                  ),
                ),
            c.kind === "encoder"
              ? h(
                  "label",
                  { class: "ctrl-checkbox-row" },
                  h("input", {
                    type: "checkbox",
                    checked: encHasSwitch,
                    onchange: async (e) => {
                      if (!c.encoder_settings) c.encoder_settings = {};
                      c.encoder_settings.has_switch = e.target.checked;
                      if (!e.target.checked) {
                        c.pin_sw = null;
                        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                      } else {
                        await refreshWizardAutoPins();
                      }
                      renderModal();
                    },
                  }),
                  "Integrierte Drucktaste (SW-Pin)",
                )
              : null,
            c.kind === "encoder"
              ? h(
                  "div",
                  { class: "grid-2" },
                  encPinProps.map(([lbl, prop]) =>
                    h(
                      "label",
                      { class: `field ${pinFieldStatusClass(c[prop], w.validation)}` },
                      lbl,
                      h(
                        "select",
                        {
                          "aria-label": `${c.label} ${lbl}`,
                          onchange: async (e) => {
                            c[prop] = e.target.value === "" ? null : Number(e.target.value);
                            w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
                            renderModal();
                          },
                        },
                        pinOpts("digital_in", c[prop]),
                      ),
                    ),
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
                      wizMatrixRowOpts(c.matrix_row ?? c.row ?? 0),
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
                      wizMatrixColOpts(c.matrix_col ?? c.col ?? 0),
                    ),
                  )
                : h(
                    "label",
                    { class: `field ${pinFieldStatusClass(c.pin, w.validation)}` },
                    "GPIO",
                    h(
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
                    getPinIssuesForPin(c.pin, w.validation).map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
                  ),
          );
        }),
      ),
      isMatrix
        ? renderMatrixPinsSection(d, pinOpts, w.validation, async () => {
            w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
            renderModal();
          })
        : null,
      renderStatusLedConfigBox(d, {
        title: "Status-LEDs & RGB-Konfiguration",
        showBehavior: true,
        showColors: true,
        validationObj: w.validation,
        onChange: async () => {
          w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
          renderModal();
        },
      }),
      renderExtraLedsSection(d, pinOpts, w.validation, async () => {
        w.validation = await api(`/api/macropads/${d.id}/validate`, "POST", { controller: d });
        renderModal();
      }),
      w.validation.valid
        ? h("div", { class: "status-banner ok" }, `Alle Pins gültig & konfliktfrei (${w.validation.usedPins?.length || 0} GPIOs).`)
        : h("div", { class: "status-banner err" }, w.validation.errors?.[0] || "Bitte offene Pins vergeben."),
    );
  } else if (w.step === 4) {
    bodyEl = h(
      "div",
      { class: "setup-body" },
      h(
        "div",
        { class: "row-inline", style: "justify-content:space-between;" },
        h("div", { class: "meta-line" }, "Optional: BLE-LED-Streifen hinzufügen & Standardfunktionen der beiden Profile wählen."),
        h(
          "div",
          { class: "row-inline" },
          h("button", { type: "button", class: "sm primary", disabled: bleScanLoading, onclick: runBleScan }, bleScanLoading ? "Scanne..." : "BLE-LEDs scannen"),
          hasWebBluetooth()
            ? h(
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
                        ble_service_uuid: dev.ble_service_uuid,
                        ble_char_uuid: dev.ble_char_uuid,
                        web_device_id: dev.web_device_id || null,
                        auto_reconnect: true,
                      });
                      renderModal();
                    }),
                },
                "Browser-Bluetooth",
              )
            : null,
        ),
      ),
      bleScanError ? h("div", { class: "meta-line" }, bleScanError) : null,
      bleScanResults.length
        ? h(
            "div",
            { class: "ble-scan-list" },
            bleScanResults.map((item) => {
              const exists = d.direct_targets.some(
                (t) =>
                  ((t.ble_mac || "").toUpperCase() === (item.address || "").toUpperCase()) ||
                  (item.name && t.name && t.name.trim().toLowerCase() === item.name.trim().toLowerCase() && t.ble_protocol === item.ble_protocol),
              );
              return h(
                "div",
                { class: `ble-scan-item${exists ? " selected" : ""}` },
                h(
                  "div",
                  {},
                  h("strong", {}, item.name),
                  h(
                    "div",
                    { class: "meta-line mono" },
                    `${item.address} · ${item.plugin_label || item.ble_protocol}${item.confidence ? ` · ${item.confidence}` : ""}`,
                  ),
                  item.ambiguous && item.ambiguity_reason
                    ? h("div", { class: "meta-line", style: "color:var(--amber, #d97706);" }, `Hinweis: ${item.ambiguity_reason}`)
                    : null,
                ),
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
                          auto_reconnect: true,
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
          h("strong", {}, `Direkte LED-Ziele (${d.direct_targets.length})`),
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
            "+ LED-Ziel hinzufügen",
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
                  ["duoco_strip", "duoCo Strip (ELK-BLEDOM · RGB)"],
                  ["magic_lantern", "Magic Lantern (MELK-OA21 · GRB)"],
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
                  class: "sm danger btn-icon-sq",
                  "aria-label": `LED-Ziel ${t.name || idx + 1} entfernen`,
                  title: "LED-Ziel entfernen",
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
      h(
        "div",
        { class: "grid-2" },
        h(
          "div",
          { class: "card-box" },
          h("strong", {}, "Profil 1 · LED & Geräte"),
          h("p", { class: "meta-line" }, "Steuert deine ausgewählten LEDs oder SmartHome-Ziele."),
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
          h("p", { class: "meta-line" }, "Sendet Tastenkombinationen & Medien-Steuerung an den PC."),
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
    const isEsp32Board = String(b?.chip || "").toLowerCase().startsWith("esp32");
    const btnCount = (d.controls || []).filter((c) => c.kind !== "encoder").length;
    const encCount = (d.controls || []).filter((c) => c.kind === "encoder").length;
    const connLabel = buildWizardConnectionOptions(w).find((o) => o.id === w.connectionMode)?.title || w.connectionMode;

    bodyEl = h(
      "div",
      { class: "setup-body" },
      h("div", { class: "status-banner ok" }, `Bereit zum Start! „${d.name}“ ist vollständig konfiguriert.`),
      h(
        "div",
        { class: "summary-kv-grid" },
        [
          ["Mikrocontroller", `${b?.name || d.board_id} (${b?.chip || "?"})`],
          ["Verbindungsart", connLabel],
          ["Elemente", `${btnCount} Taste(n) · ${encCount} Drehgeber`],
          ["Layout & Pins", `${d.layout_mode === "free" ? "Freie Positionierung" : `${d.cols}×${d.rows} Raster`} · ${w.validation.usedPins?.length || 0} GPIOs`],
          ["Status-LEDs", formatStatusLedPinSummary(d)],
          ["SmartHome & Ziele", `${d.direct_targets.length} LED-Ziel(e) · ${d.plugin_connected ? "SmartHome verbunden" : "Lokal / Offline"}`],
        ].map(([lbl, val]) =>
          h(
            "div",
            { class: "summary-kv-item" },
            h("span", { class: "summary-kv-label" }, lbl),
            h("span", { class: "summary-kv-value" }, val),
          ),
        ),
      ),
      isEsp32Board && w.connectionMode !== "virtual"
        ? h(
            "div",
            { class: "card-box" },
            !boardSupportsUsbHid(b) && boardSupportsBle(b) && controllerHasMacroBindings(d)
              ? h(
                  "div",
                  { class: "status-banner info" },
                  `Bluetooth-Tastatur (BLE HID) aktiv: Nach dem Flashen unter Windows 1× Bluetooth → „${d.name}“ koppeln.`,
                )
              : null,
            controllerHasPlaceholderBleTarget(d)
              ? h(
                  "div",
                  { class: "status-banner warn" },
                  "Hinweis: Eine BLE-LED nutzt noch die Beispiel-MAC (A4:C1:38:00:11:22) – bitte in Schritt 4 oder unter „Pins & LEDs“ durch den Scan ersetzen.",
                )
              : null,
            controllerNeedsWifiConfig(d)
              ? h(
                  "div",
                  { class: "grid-2" },
                  h(
                    "label",
                    { class: "field" },
                    "WLAN-Name (SSID)",
                    h("input", {
                      type: "text",
                      value: flashWifiSsid,
                      placeholder: appCapabilities.wifi?.last_ssid || "MeinWLAN",
                      oninput: (e) => {
                        flashWifiSsid = e.target.value;
                      },
                    }),
                  ),
                  h(
                    "div",
                    { class: "field" },
                    h("span", {}, "WLAN-Passwort"),
                    createPasswordField({
                      value: flashWifiPass,
                      placeholder: "WLAN-Passwort",
                      ariaLabel: "WLAN-Passwort",
                      showLabel: "WLAN-Passwort anzeigen",
                      hideLabel: "WLAN-Passwort verbergen",
                      oninput: (e) => {
                        flashWifiPass = e.target.value;
                      },
                    }),
                  ),
                )
              : null,
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;" },
              h("strong", {}, "Optional: Firmware direkt per USB übertragen"),
              h("button", { type: "button", class: "sm", onclick: refreshSerialPorts }, "USB-Ports suchen"),
            ),
            (() => {
              wizPortSel = h(
                "select",
                {},
                serialPorts.length
                  ? serialPorts.map((p) => h("option", { value: p.address, selected: w.selectedPort === p.address }, `${p.address} – ${p.name}`))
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
                    flashCancelling = false;
                    activeFlashJobId = null;
                    flashAbortController = new AbortController();
                    flashErrorText = "";
                    flashSuccessText = "";
                    flashCancelledText = "";
                    flashLogText = "Richte Flash-Toolchain ein & kompiliere Firmware...";
                    renderModal();
                    try {
                      if (d.plugin_connected && !hasValidDeviceToken(d.device_token)) {
                        await syncControllerWithSmartHome(d, { rotateToken: true, persist: false }).catch(() => {});
                      }
                      const startRes = await fetch(`/api/macropads/${encodeURIComponent(d.id)}/upload`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        signal: flashAbortController.signal,
                        body: JSON.stringify({
                          controller: d,
                          port: chosen,
                          auto_install: true,
                          async: true,
                          wifi_ssid: flashWifiSsid.trim(),
                          wifi_pass: flashWifiPass,
                          server_host: flashServerHost.trim() || appCapabilities.smarthome?.lan_ipv4 || "",
                          server_port: Number(flashServerPort) || 3000,
                        }),
                      });
                      const startData = await startRes.json().catch(() => ({}));
                      if (!startRes.ok) {
                        const err = new Error(formatStudioError(startData.detail || startData.message || startRes.statusText, startRes.status));
                        err.data = startData;
                        throw err;
                      }
                      if (startData.job) {
                        activeFlashJobId = startData.job;
                        renderModal();
                        const deadline = Date.now() + 25 * 60 * 1000;
                        let finalJob = null;
                        let pollFailures = 0;
                        while (Date.now() < deadline) {
                          await new Promise((r) => setTimeout(r, 450));
                          let st;
                          try {
                            st = await api(`/api/macropads/flash-jobs/${encodeURIComponent(startData.job)}`, "GET", undefined, { cache: "no-store" });
                            pollFailures = 0;
                          } catch (pollErr) {
                            pollFailures++;
                            if (pollFailures >= 6 || pollErr?.status === 404) throw pollErr;
                            continue;
                          }
                          if (st.log) flashLogText = st.log;
                          else if (st.msg) flashLogText = `${st.msg}${typeof st.pct === "number" ? ` (${Math.round(st.pct)}%)` : ""}`;
                          const liveLogEl = document.querySelector("#modalRoot pre.flash-log");
                          if (liveLogEl) {
                            const wasNearBottom = liveLogEl.scrollHeight - liveLogEl.scrollTop - liveLogEl.clientHeight < 64;
                            liveLogEl.textContent = flashLogText;
                            if (wasNearBottom) liveLogEl.scrollTop = liveLogEl.scrollHeight;
                          } else {
                            renderModal();
                          }
                          const livePctEl = document.querySelector("#modalRoot [data-flash-pct]");
                          if (livePctEl && typeof st.pct === "number") {
                            const clamped = Math.max(4, Math.min(100, Math.round(st.pct)));
                            livePctEl.style.width = `${clamped}%`;
                            livePctEl.setAttribute("aria-valuenow", String(clamped));
                          }
                          const liveMsgEl = document.querySelector("#modalRoot [data-flash-msg]");
                          if (liveMsgEl && st.msg) {
                            liveMsgEl.textContent = `${st.msg}${typeof st.pct === "number" ? ` (${Math.round(st.pct)}%)` : ""}`;
                          }
                          if (st.state === "done" || st.state === "error" || st.state === "cancelled") {
                            finalJob = st;
                            break;
                          }
                        }
                        if (!finalJob) {
                          throw new Error("Zeitüberschreitung bei der Flash-Statusabfrage.");
                        }
                        if (finalJob.state === "cancelled") {
                          flashCancelledText = finalJob.msg || "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                          toast("Vorgang abgebrochen (Exit-Code 0).");
                        } else if (finalJob.state !== "done") {
                          const err = new Error(finalJob.detail || finalJob.msg || "Upload auf ESP32 fehlgeschlagen.");
                          err.data = { raw_log: finalJob.log };
                          throw err;
                        } else {
                          flashSuccessText = `✓ Firmware erfolgreich auf ${chosen} geflasht! Der ESP32 startet jetzt neu.`;
                          flashLogText = finalJob.log || "Firmware erfolgreich übertragen!";
                          toast("Firmware erfolgreich geflasht!");
                        }
                      } else if (startData.cancelled) {
                        flashCancelledText = startData.detail || "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                        toast("Vorgang abgebrochen (Exit-Code 0).");
                      } else {
                        flashSuccessText = `✓ Firmware erfolgreich auf ${chosen} geflasht! Der ESP32 startet jetzt neu.`;
                        flashLogText = startData.log || "Firmware erfolgreich übertragen!";
                        toast("Firmware erfolgreich geflasht!");
                      }
                    } catch (err) {
                      if (err?.name === "AbortError") {
                        flashCancelledText = "Kompilier-/Flash-Vorgang abgebrochen (Exit-Code 0).";
                        toast("Vorgang abgebrochen (Exit-Code 0).");
                      } else {
                        flashErrorText = err.message;
                        flashLogText = err.data?.raw_log || err.message;
                      }
                    } finally {
                      flashRunning = false;
                      flashCancelling = false;
                      activeFlashJobId = null;
                      flashAbortController = null;
                      renderModal();
                    }
                  },
                },
                flashRunning ? "Flashe..." : "Jetzt auf Controller flashen",
              ),
              flashRunning
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "sm danger",
                      disabled: flashCancelling,
                      title: "Laufenden Kompilier-/Flash-Vorgang sauber mit Exit-Code 0 abbrechen",
                      onclick: async () => {
                        flashCancelling = true;
                        flashLogText = flashLogText ? `${flashLogText}\nBreche Vorgang ab (Exit-Code 0)...` : "Breche Vorgang ab (Exit-Code 0)...";
                        renderModal();
                        try {
                          if (activeFlashJobId) {
                            await api(`/api/macropads/flash-jobs/${encodeURIComponent(activeFlashJobId)}/cancel`, "POST", {});
                          } else if (flashAbortController) {
                            flashAbortController.abort();
                          }
                        } catch {
                          // poll loop handles completion
                        }
                      },
                    },
                    flashCancelling ? "Bricht ab..." : "Abbrechen (Exit 0)",
                  )
                : null,
            ),
            flashSuccessText ? h("div", { class: "status-banner ok" }, flashSuccessText) : null,
            flashCancelledText ? h("div", { class: "status-banner info" }, flashCancelledText) : null,
            flashErrorText ? h("div", { class: "status-banner err" }, flashErrorText) : null,
            flashRunning
              ? h(
                  "div",
                  { class: "mp-flash-progress-wrap", "aria-live": "polite" },
                  h("div", { class: "mp-flash-progress-bar" }, h("div", { class: "mp-flash-progress-fill", "data-flash-pct": "1", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "10", style: "width:10%;" })),
                  h("div", { class: "meta-line", "data-flash-msg": "1" }, "Vorbereitung..."),
                )
              : null,
            flashLogText
              ? flashSuccessText
                ? h(
                    "details",
                    { class: "meta-line" },
                    h("summary", { style: "cursor:pointer;" }, "Technisches Upload-Protokoll anzeigen"),
                    h("pre", { class: "flash-log", style: "margin-top:6px;" }, flashLogText),
                  )
                : h("pre", { class: "flash-log" }, flashLogText)
              : null,
          )
        : null,
    );
  }

  const finishWizard = async (openSimulator = false) => {
    applyWizardDefaultsToDraft();
    let savedCtrl = null;
    if (w.replaceExisting) {
      savedCtrl = await api("/api/macropads/replace", "POST", w.draft);
      allProjects = [savedCtrl];
    } else {
      savedCtrl = await api("/api/macropads", "POST", w.draft);
      allProjects.push(savedCtrl);
    }
    project = savedCtrl;
    if (project.plugin_connected) {
      await syncControllerWithSmartHome(project, {
        rotateToken: !hasValidDeviceToken(project.device_token),
        persist: true,
      }).catch(() => {});
    }
    ensureDefaultProfiles(project);
    selectedControlId = project.controls?.[0]?.id || null;
    editingRuleId = null;
    dirty = false;
    lastSavedAtLabel = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    updateSaveStatusUi();
    await completeOnboardingAndClose(w.connectionMode);
    await refreshValidation();
    renderAll();
    if (openSimulator) {
      window.StudioModules?.switchView?.("simulator");
    }
    toast("Macropad erfolgreich eingerichtet.");
  };

  const footEl = h(
    "div",
    { class: "setup-foot" },
    h(
      "div",
      { class: "row-inline" },
      w.step > 1
        ? h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                w.step = Math.max(1, w.step - 1);
                renderModal();
              },
            },
            "Zurück",
          )
        : null,
      w.isOnboarding
        ? h(
            "button",
            {
              type: "button",
              class: "sm ghost",
              onclick: async () => {
                await completeOnboardingAndClose("skipped");
                renderAll();
              },
            },
            "Einrichtung überspringen",
          )
        : null,
    ),
    w.step === 1
      ? h("span", { class: "meta-line" }, "Schritt 1 von 5")
      : w.step < 5
        ? h(
            "button",
            {
              type: "button",
              class: "sm primary",
              disabled: w.step === 3 && !w.validation.valid,
              onclick: () => {
                if (w.step === 4) applyWizardDefaultsToDraft();
                w.step += 1;
                renderModal();
              },
            },
            "Weiter",
          )
        : h(
            "div",
            { class: "row-inline" },
            w.connectionMode === "virtual"
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "primary",
                    onclick: () => finishWizard(true),
                  },
                  "Speichern & Virtuellen Tester starten",
                )
              : null,
            h(
              "button",
              {
                type: "button",
                class: w.connectionMode === "virtual" ? "" : "primary",
                onclick: () => finishWizard(false),
              },
              "Fertigstellen & Studio öffnen",
            ),
          ),
  );

  setChildren(
    root,
    h(
      "div",
      { class: "setup-backdrop" },
      h(
        "div",
        { class: "setup-dialog wizard-wide", role: "dialog", "aria-modal": "true", "aria-label": "Macropad Setup-Assistent" },
        h(
          "div",
          { class: "setup-head" },
          h("h2", {}, w.isOnboarding ? "Macropad Studio – Ersteinrichtung" : "Setup-Assistent: Macropad einrichten"),
          h(
            "button",
            {
              type: "button",
              class: "sm ghost",
              onclick: () => (w.isOnboarding ? completeOnboardingAndClose("skipped") : closeModal()),
            },
            w.isOnboarding ? "Überspringen" : "Abbrechen",
          ),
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
  window.StudioModules?.onRenderAll?.();
  window.StudioEnhancements?.onRenderAll?.();
}

// --- Static Wireups & Guards ---
window.addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activeModal && !(wizardState && wizardState.isOnboarding && activeModal === "wizard")) {
    closeModal();
    return;
  }
  if (e.target && e.target.dataset && e.target.dataset.hotkeyRecorder === "1") return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveProject(false).catch((err) => toast(err.message));
  }
});

{
  const saveBtn = $("#saveProjectBtn");
  if (saveBtn) {
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
    saveBtn.title = isMac ? "Änderungen lokal speichern (⌘+S)" : "Änderungen lokal speichern (Strg+S)";
  }
}

$("#projNameInput").addEventListener("input", (e) => {
  if (!project) return;
  project.name = e.target.value;
  updateProjectNameWidth();
  markDirty();
});
$("#hardwareBtn").addEventListener("click", () => openHardwareModal("pins"));
$("#openWizardBtn").addEventListener("click", () =>
  confirmUnsavedGuard(
    "Neues Macropad einrichten",
    "Du hast ungespeicherte Änderungen am aktuellen Macropad. Möchtest du vor dem Einrichten speichern?",
    () => openSetupWizard(),
  ),
);
$("#flashBtn").addEventListener("click", () => openFlashModal());
$("#saveProjectBtn").addEventListener("click", () => saveProject(false).catch((err) => toast(err.message)));
$("#themeToggleBtn").addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
syncThemeToggleUi();

async function init() {
  const [health, boards, list, presetsRes, onboardingRes] = await Promise.all([
    api("/api/health").catch(() => ({ desktop: false })),
    api("/api/boards"),
    api("/api/macropads"),
    api("/api/system/presets").catch(() => ({ presets: [] })),
    api("/api/onboarding").catch(() => ({ first_run: false, completed: true, capabilities: {} })),
  ]);
  isDesktopMode = Boolean(health.desktop);
  systemPresets = presetsRes?.presets || [];
  onboardingState = onboardingRes || { first_run: false, completed: true, capabilities: {} };
  appCapabilities = onboardingState?.capabilities || {};
  if (appCapabilities.wifi?.last_ssid && !flashWifiSsid) flashWifiSsid = appCapabilities.wifi.last_ssid;
  if (appCapabilities.usb_serial) {
    serialBridgeStatus = {
      ...serialBridgeStatus,
      supported: Boolean(appCapabilities.usb_serial.bridge_supported),
      running: Boolean(appCapabilities.usb_serial.bridge_running),
      port: appCapabilities.usb_serial.bridge_port || null,
    };
  }

  allBoards = boards;
  espBoards = boards.filter((b) => String(b.chip || "").toLowerCase().startsWith("esp32"));
  if (!espBoards.length) espBoards = boards;

  const preferredDefaultBoardId =
    espBoards.find((b) => b.id === "esp32s3-devkitc-1")?.id ||
    espBoards.find((b) => b.id === "esp32-devkit-30")?.id ||
    espBoards[0]?.id ||
    allBoards[0]?.id ||
    "esp32-devkit-30";

  if (!list.length) {
    const created = await api("/api/macropads", "POST", {
      name: "Mein Macropad",
      board_id: preferredDefaultBoardId,
      cols: 3,
      rows: 3,
    });
    allProjects = [created];
    project = created;
  } else {
    allProjects = list;
    project = list[0];
  }
  ensureDefaultProfiles(project);
  if (!allBoards.some((b) => b.id === project.board_id)) {
    project.board_id = preferredDefaultBoardId;
  }
  const studioSettings = await api("/api/settings").catch(() => ({ server_transfer_enabled: true }));
  window.__mpServerTransferEnabled = studioSettings?.server_transfer_enabled !== false;

  if (window.__mpServerTransferEnabled && project.plugin_connected && project.smarthome_url) {
    api("/api/smarthome/connect", "POST", {
      url: project.smarthome_url,
      pluginKey: project.smarthome_plugin_key || "",
    })
      .then((res) => {
        if (res?.targets) smarthomeTargets = res.targets;
      })
      .catch(() => {});
  }
  selectedControlId = project.controls?.[0]?.id || null;
  await refreshValidation();
  await refreshPairedBleStatus();
  restorePreviouslyPairedWebBluetoothDevices();
  renderAll();

  if (!window.__mpReconnectSweepTimer) {
    window.__mpReconnectSweepTimer = setInterval(() => {
      const hasDisconnectedBle =
        pairedBleList.some((r) => r.autoReconnect !== false && r.status !== "connected") ||
        (project?.direct_targets || []).some((t) => {
          if (t.transport !== "ble_gatt" || t.auto_reconnect === false) return false;
          const rec = findPairedBleRecordForTarget(t);
          return !rec || rec.status !== "connected";
        });
      if (hasDisconnectedBle) {
        restorePreviouslyPairedWebBluetoothDevices();
        runBleReconnectCheck({ silent: true });
      }
      if (window.__mpServerTransferEnabled !== false && project?.plugin_connected && project?.smarthome_url) {
        api("/api/smarthome/connect", "POST", {
          url: project.smarthome_url,
          pluginKey: project.smarthome_plugin_key || "",
        })
          .then((res) => {
            if (res?.targets) smarthomeTargets = res.targets;
          })
          .catch(() => {});
      }
    }, 30_000);
  }

  const skipAutoOnboarding = new URLSearchParams(window.location.search).get("autostart") === "1";
  if (onboardingState.first_run && !skipAutoOnboarding) {
    openSetupWizard({ isOnboarding: true });
  }
}

init().catch((err) => toast(err.message));

