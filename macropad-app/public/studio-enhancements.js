(function initStudioEnhancements() {
  "use strict";

  const STORAGE_KEYS = {
    locale: "mp_studio_locale",
    density: "mp_studio_density",
    themeStyle: "mp_studio_theme_style",
    sidebarCollapsed: "mp_studio_sidebar_collapsed",
    recentFns: "mp_studio_recent_fns",
    favoriteFns: "mp_studio_favorite_fns",
    draftPrefix: "mp_studio_draft_v1_",
  };

  const DEFAULT_ERROR_COLOR = "#ef4444";
  const COLOR_SIMILARITY_THRESHOLD = 18;
  const MAX_DRAFT_BYTES = 350_000;

  const SAFE_PROFILE_PALETTE = [
    { name: "Ozeanblau", hex: "#0284c7" },
    { name: "Smaragdgrün", hex: "#10b981" },
    { name: "Bernstein", hex: "#f59e0b" },
    { name: "Violett", hex: "#8b5cf6" },
    { name: "Cyan", hex: "#06b6d4" },
    { name: "Indigo", hex: "#6366f1" },
    { name: "Limette", hex: "#84cc16" },
    { name: "Türkis", hex: "#14b8a6" },
  ];

  // Single Source of Truth: every id maps to a verified handler in server/macropad-engine.ts
  const FUNCTION_CATALOG = [
    // LED & Licht
    { id: "toggle", category: "led", icon: "power", label: "Ein / Aus umschalten", label_en: "Toggle On / Off", desc: "Schaltet LED-Ziel oder SmartHome-Licht um.", desc_en: "Toggles the target LED or SmartHome light.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "turn_on", category: "led", icon: "sun", label: "Einschalten", label_en: "Turn On", desc: "Schaltet das gewählte Licht direkt ein.", desc_en: "Turns the selected light on.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "turn_off", category: "led", icon: "moon", label: "Ausschalten", label_en: "Turn Off", desc: "Schaltet das gewählte Licht direkt aus.", desc_en: "Turns the selected light off.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "set_color", category: "led", icon: "palette", label: "Farbe setzen", label_en: "Set Color", desc: "Setzt eine feste RGB-Farbe am LED-Ziel.", desc_en: "Applies a fixed RGB color to the LED target.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "step_brightness", category: "led", icon: "brightness", label: "Helligkeit ±", label_en: "Brightness ±", desc: "Erhöht oder senkt die Helligkeit stufenweise.", desc_en: "Increases or decreases brightness by step.", inputKinds: ["button", "enc_turn", "enc_press"], implemented: true },
    { id: "step_hue", category: "led", icon: "droplet", label: "Farbton ±", label_en: "Hue ±", desc: "Dreht den Farbton im Farbkreis weiter.", desc_en: "Steps the hue around the color wheel.", inputKinds: ["button", "enc_turn"], implemented: true },
    { id: "step_white", category: "led", icon: "thermometer", label: "Weißton ±", label_en: "White Temp ±", desc: "Verändert Warmweiß / Kaltweiß stufenweise.", desc_en: "Adjusts warm/cool white temperature.", inputKinds: ["button", "enc_turn"], implemented: true },
    { id: "led_group_set", category: "led", icon: "layers", label: "LED-Gruppe steuern", label_en: "Control LED Group", desc: "Wendet eine Aktion auf eine LED-Gruppe an.", desc_en: "Applies an action to an LED group.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "led_effect_start", category: "led", icon: "sparkles", label: "LED-Effekt starten", label_en: "Start LED Effect", desc: "Startet eine gespeicherte Lichtanimation.", desc_en: "Starts a saved LED effect.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "led_effect_stop", category: "led", icon: "stop", label: "LED-Effekt stoppen", label_en: "Stop LED Effect", desc: "Beendet laufende Effekte auf der LED.", desc_en: "Stops active LED effects.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "led_feedback", category: "led", icon: "bolt", label: "LED-Feedback auslösen", label_en: "LED Feedback Flash", desc: "Kurzes visuelles Signal auf Status-/Tasten-LED.", desc_en: "Triggers a short visual LED feedback pulse.", inputKinds: ["button", "enc_press"], implemented: true },

    // Szenen & Ziele
    { id: "scene", category: "smarthome", icon: "scene", label: "Szene ausführen", label_en: "Run Scene", desc: "Startet eine SmartHome-Szene (optional ohne Warten).", desc_en: "Runs a SmartHome scene (with optional background start).", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "set_bundle", category: "smarthome", icon: "home", label: "SmartHome-Bündel setzen", label_en: "Set SmartHome Bundle", desc: "Setzt ein SmartHome-Gerätebündel gezielt.", desc_en: "Sets a SmartHome device bundle state.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "select_target", category: "smarthome", icon: "target", label: "Ziel auswählen", label_en: "Select Target", desc: "Wählt ein aktives LED- oder SmartHome-Ziel.", desc_en: "Selects an active LED or SmartHome target.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "cycle_target", category: "smarthome", icon: "shuffle", label: "Nächstes Ziel", label_en: "Cycle Target", desc: "Wechselt reihum zum nächsten Zielgerät.", desc_en: "Cycles through available targets.", inputKinds: ["button", "enc_turn", "enc_press"], implemented: true },

    // Tastatur, Media & PC
    { id: "hotkey", category: "pc", icon: "keyboard", label: "Tastenkombination", label_en: "Hotkey", desc: "Sendet eine Tastenkombination (z. B. Strg+C).", desc_en: "Sends a keyboard shortcut.", inputKinds: ["button", "enc_press"], hardwareReqs: ["usb_hid_or_ble"], implemented: true },
    { id: "media", category: "pc", icon: "music", label: "Medientaste", label_en: "Media Key", desc: "Play/Pause, Weiter, Zurück, Lauter, Leiser, Mute.", desc_en: "Play/Pause, Next, Prev, Volume, Mute.", inputKinds: ["button", "enc_turn", "enc_press"], hardwareReqs: ["usb_hid_or_ble"], implemented: true },
    { id: "text", category: "pc", label: "Text tippen", icon: "type", label_en: "Type Text", desc: "Tippt einen festgelegten Text automatisch ein.", desc_en: "Types a fixed text snippet.", inputKinds: ["button", "enc_press"], hardwareReqs: ["usb_hid_or_ble"], implemented: true },
    { id: "open_program", category: "pc", icon: "app", label: "Programm starten", label_en: "Launch Program", desc: "Öffnet eine erlaubte Desktop-Anwendung.", desc_en: "Launches an allowed desktop preset.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "app_volume", category: "pc", icon: "volume", label: "App-Lautstärke steuern", label_en: "Per-App Volume", desc: "Regelt die Lautstärke einzelner Apps (z. B. Spotify, Discord) über den Hintergrund-Service.", desc_en: "Adjusts individual app volume via the laptop background service.", inputKinds: ["button", "enc_turn", "enc_press"], implemented: true },

    // Drehgeber & Werte
    { id: "encoder_function", category: "encoder", icon: "knob", label: "Drehgeber-Funktion", label_en: "Encoder Function", desc: "Konfigurierbare Dreh-/Druck-Funktion (Dimmer/Lautstärke).", desc_en: "Configurable turn/press encoder function.", inputKinds: ["enc_turn", "enc_press"], implemented: true },
    { id: "mode_step", category: "encoder", icon: "sliders", label: "Aktiven Modus ändern ±", label_en: "Step Active Mode ±", desc: "Steuert den gerade gewählten Drehgeber-Modus.", desc_en: "Steps the active encoder mode.", inputKinds: ["button", "enc_turn"], implemented: true },
    { id: "cycle_mode", category: "encoder", icon: "refresh", label: "Drehgeber-Modus wechseln", label_en: "Cycle Encoder Mode", desc: "Schaltet z. B. zwischen Helligkeit und Farbton.", desc_en: "Cycles between encoder modes.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "value_change", category: "encoder", icon: "gauge", label: "Wert schrittweise ändern", label_en: "Change Value", desc: "Ändert Helligkeit, Farbe oder Variable dynamisch.", desc_en: "Changes a target value incrementally.", inputKinds: ["button", "enc_turn", "enc_press"], implemented: true },

    // Flows, Profile & Ebenen
    { id: "flow", category: "logic", icon: "flow", label: "Flow / Ablauf", label_en: "Flow / Automation", desc: "Verkettet Pausen, Bedingungen, Schleifen & Aktionen.", desc_en: "Chains delays, conditions, loops & actions.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "sequence", category: "logic", icon: "list", label: "Sequenz (Schrittfolge)", label_en: "Sequence", desc: "Führt mehrere Schritte hintereinander aus.", desc_en: "Runs multiple steps sequentially.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "multi_toggle", category: "logic", icon: "repeat", label: "Multi-Toggle (Reihum)", label_en: "Multi-Toggle", desc: "Führt bei jedem Druck den nächsten Schritt aus.", desc_en: "Cycles through steps on each press.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "variable_set", category: "logic", icon: "code", label: "Variable ändern", label_en: "Set Variable", desc: "Setzt, erhöht, verringert oder kippt eine Variable.", desc_en: "Sets, increments, decrements or toggles a variable.", inputKinds: ["button", "enc_turn", "enc_press"], implemented: true },
    { id: "timer_control", category: "logic", icon: "timer", label: "Timer steuern", label_en: "Control Timer", desc: "Startet, stoppt oder resettet einen Studio-Timer.", desc_en: "Starts, stops or resets a timer.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "toggle_flag", category: "logic", icon: "flag", label: "Schaltzustand (Flag)", label_en: "Toggle Flag", desc: "Schaltet einen internen Merker zwischen 0 und 1.", desc_en: "Toggles an internal boolean flag.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "stop_repeat", category: "logic", icon: "pause", label: "Wiederholung stoppen", label_en: "Stop Repeat", desc: "Stoppt aktive Dauer-/Wiederholungs-Aktionen.", desc_en: "Stops active repeat actions.", inputKinds: ["button", "enc_press"], implemented: true },

    // Profile & Ebenen
    { id: "next_profile", category: "profile", icon: "profile", label: "Nächstes Profil", label_en: "Next Profile", desc: "Wechselt zum nächsten Geräte-Profil.", desc_en: "Switches to the next device profile.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "set_profile", category: "profile", icon: "bookmark", label: "Bestimmtes Profil wählen", label_en: "Select Profile", desc: "Aktiviert ein festes Profil per Index.", desc_en: "Activates a specific profile.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "layer_switch", category: "profile", icon: "stack", label: "Ebene wechseln", label_en: "Switch Layer", desc: "Wechselt dauerhaft auf eine Ebene.", desc_en: "Switches permanently to a layer.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "layer_toggle", category: "profile", icon: "toggle", label: "Ebene umschalten", label_en: "Toggle Layer", desc: "Aktiviert oder deaktiviert eine Ebene.", desc_en: "Toggles a layer on/off.", inputKinds: ["button", "enc_press"], implemented: true },
    { id: "layer_hold", category: "profile", icon: "hand", label: "Ebene halten (Shift)", label_en: "Hold Layer", desc: "Ebene aktiv, solange Taste gedrückt bleibt.", desc_en: "Layer stays active while held.", inputKinds: ["button"], implemented: true },
    { id: "layer_pop", category: "profile", icon: "back", label: "Vorherige Ebene", label_en: "Previous Layer", desc: "Kehrt zur vorherigen Ebene zurück.", desc_en: "Returns to the previous layer.", inputKinds: ["button", "enc_press"], implemented: true },

    // Gerät & System
    { id: "ble_command", category: "system", icon: "bluetooth", label: "Direkt-BLE-Befehl", label_en: "Direct BLE Command", desc: "Sendet ein Rohkommando an gekoppeltes BLE-Gerät.", desc_en: "Sends a raw command to a paired BLE device.", inputKinds: ["button", "enc_press"], hardwareReqs: ["ble"], implemented: true },
    { id: "esp_restart", category: "system", icon: "reboot", label: "Controller neu starten", label_en: "Restart Controller", desc: "Führt einen Software-Neustart des ESP32 aus.", desc_en: "Performs a soft reboot of the ESP32.", inputKinds: ["button", "enc_press"], implemented: true },
  ];

  const CATEGORY_META = {
    led: { de: "LED & Licht", en: "LED & Light", icon: "💡" },
    smarthome: { de: "Szenen & Ziele", en: "Scenes & Targets", icon: "🏠" },
    pc: { de: "Tastatur & Media", en: "Keyboard & Media", icon: "⌨️" },
    encoder: { de: "Drehgeber & Werte", en: "Encoder & Values", icon: "🎛️" },
    logic: { de: "Flows & Logik", en: "Flows & Logic", icon: "⚡" },
    profile: { de: "Profile & Ebenen", en: "Profiles & Layers", icon: "📑" },
    system: { de: "Gerät & System", en: "Device & System", icon: "🔧" },
  };

  const I18N = {
    de: {
      searchPlaceholder: "Funktionen, Tasten, Profile, Szenen suchen…",
      paletteTitle: "Befehlspalette",
      pickerTitle: "Funktion hinzufügen",
      favorites: "Favoriten",
      recent: "Zuletzt genutzt",
      allCategories: "Alle Kategorien",
      filterForControl: "Nur kompatible Funktionen anzeigen",
      noResults: "Keine passenden Einträge gefunden.",
      shortcutsTitle: "Tastenkürzel",
      draftFound: "Lokaler Entwurf gefunden",
      draftRestore: "Wiederherstellen",
      draftDiscard: "Verwerfen",
      problems: "Probleme",
      errors: "Fehler",
      warnings: "Warnungen",
      noProblems: "Keine Probleme",
      legend: "Legende",
      densityCompact: "Kompakt",
      densityComfortable: "Bequem",
      themeStandard: "Standard",
      themeGaming: "RGB / Gaming",
      liveConnected: "Live verbunden",
      liveFallback: "Polling aktiv",
      flowBehavior: "Bei erneutem Tastendruck",
      modeIgnore: "Ignorieren (wenn aktiv)",
      modeCancelRestart: "Abbrechen & neu starten",
      modeParallel: "Parallel ausführen",
      varScope: "Variablen-Bereich",
      scopeShared: "Geteilt (Standard)",
      scopeLocal: "Lokal pro Lauf",
      waitForScene: "Auf Abschluss der Szene warten",
      waitForSceneHint: "Aktiv: Nächster Schritt wartet auf die SmartHome-Antwort. Aus: Szene startet im Hintergrund.",
      errorColor: "Fehlerfarbe (global)",
      colorLockedWarn: "Zu ähnlich zur Fehlerfarbe",
      applySuggestion: "Vorschlag übernehmen",
      moreMenu: "Weitere Aktionen",
      navLogs: "Protokoll & Live",
      langLabel: "Sprache",
    },
    en: {
      searchPlaceholder: "Search functions, keys, profiles, scenes…",
      paletteTitle: "Command Palette",
      pickerTitle: "Add Function",
      favorites: "Favorites",
      recent: "Recently used",
      allCategories: "All categories",
      filterForControl: "Show only compatible functions",
      noResults: "No matching entries found.",
      shortcutsTitle: "Keyboard Shortcuts",
      draftFound: "Unsaved local draft found",
      draftRestore: "Restore",
      draftDiscard: "Discard",
      problems: "Problems",
      errors: "Errors",
      warnings: "Warnings",
      noProblems: "No issues",
      legend: "Legend",
      densityCompact: "Compact",
      densityComfortable: "Comfortable",
      themeStandard: "Standard",
      themeGaming: "RGB / Gaming",
      liveConnected: "Live connected",
      liveFallback: "Polling active",
      flowBehavior: "On repeated key press",
      modeIgnore: "Ignore while running",
      modeCancelRestart: "Cancel & restart",
      modeParallel: "Run in parallel",
      varScope: "Variable scope",
      scopeShared: "Shared (default)",
      scopeLocal: "Local per run",
      waitForScene: "Wait for scene completion",
      waitForSceneHint: "On: next step waits for SmartHome response. Off: scene starts in background.",
      errorColor: "Error color (global)",
      colorLockedWarn: "Too similar to error color",
      applySuggestion: "Use suggestion",
      moreMenu: "More actions",
      navLogs: "Logs & Live",
      langLabel: "Language",
    },
  };

  function detectInitialLocale() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.locale);
      if (saved === "de" || saved === "en") return saved;
    } catch {}
    return "de";
  }

  let currentLocale = detectInitialLocale();
  let currentDensity = (() => {
    try { return localStorage.getItem(STORAGE_KEYS.density) === "compact" ? "compact" : "comfortable"; } catch { return "comfortable"; }
  })();
  let currentThemeStyle = (() => {
    try { return localStorage.getItem(STORAGE_KEYS.themeStyle) === "gaming" ? "gaming" : "standard"; } catch { return "standard"; }
  })();
  let sidebarCollapsed = (() => {
    try { return localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === "1"; } catch { return false; }
  })();

  let sseSource = null;
  let sseStatus = "connecting"; // "live" | "fallback" | "connecting"
  let errorBadgeCount = 0;
  let draftTimer = null;
  let dismissedDraftIds = new Set();
  let paletteOpen = false;
  let pickerState = null; // { trigger, inputKind, onSelect, returnFocusEl }
  let lastFocusedBeforeOverlay = null;
  let legendOpen = false;
  let moreMenuOpen = false;
  let svcRunning = true;
  let svcEventsCount = 0;
  let svcBridgeRunning = false;
  let svcBridgeSupported = false;
  let svcBridgePort = "";
  let svcBridgeError = "";
  let svcBridgeAuthenticated = false;
  let svcBridgeAuthRequired = false;
  let svcBridgeAuthAttempts = 0;
  let svcBridgeLinesSeen = 0;
  let svcBridgeLastEvent = "";
  let svcBridgePollTimer = null;
  let svcLastRawText = "";
  let svcStatusLoaded = false;

  function t(key) {
    return I18N[currentLocale]?.[key] || I18N.de[key] || key;
  }

  function formatTime(isoOrDate) {
    try {
      const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
      return new Intl.DateTimeFormat(currentLocale === "en" ? "en-US" : "de-DE", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }).format(d);
    } catch {
      return String(isoOrDate || "");
    }
  }

  function formatNumber(n) {
    try {
      return new Intl.NumberFormat(currentLocale === "en" ? "en-US" : "de-DE").format(Number(n) || 0);
    } catch {
      return String(n ?? 0);
    }
  }

  // --- CIEDE2000 Perceptual Color Lock (matches server/macropad.ts) ---
  function parseHexRgb(hex) {
    if (typeof hex !== "string") return null;
    const clean = hex.trim().replace(/^#/, "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
    };
  }

  function rgbToLab(rgb) {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const r = lin(rgb.r), g = lin(rgb.g), b = lin(rgb.b);
    let x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
    let y = r * 0.2126729 + g * 0.7151522 + b * 0.0721750;
    let z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883;
    const f = (v) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
    x = f(x); y = f(y); z = f(z);
    return { L: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
  }

  function deltaECiede2000(hex1, hex2) {
    const rgb1 = parseHexRgb(hex1), rgb2 = parseHexRgb(hex2);
    if (!rgb1 || !rgb2) return 100;
    const l1 = rgbToLab(rgb1), l2 = rgbToLab(rgb2);
    const kL = 1, kC = 1, kH = 1;
    const rad = Math.PI / 180;
    const deg = 180 / Math.PI;
    const C1 = Math.hypot(l1.a, l1.b);
    const C2 = Math.hypot(l2.a, l2.b);
    const Cbar = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(Math.pow(Cbar, 7) / (Math.pow(Cbar, 7) + Math.pow(25, 7))));
    const a1p = (1 + G) * l1.a, a2p = (1 + G) * l2.a;
    const C1p = Math.hypot(a1p, l1.b), C2p = Math.hypot(a2p, l2.b);
    const hAngle = (bVal, ap) => (ap === 0 && bVal === 0 ? 0 : ((Math.atan2(bVal, ap) * deg) + 360) % 360);
    const h1p = hAngle(l1.b, a1p), h2p = hAngle(l2.b, a2p);
    const dLp = l2.L - l1.L;
    const dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) {
      const diff = h2p - h1p;
      if (Math.abs(diff) <= 180) dhp = diff;
      else if (diff > 180) dhp = diff - 360;
      else dhp = diff + 360;
    }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
    const Lbarp = (l1.L + l2.L) / 2;
    const Cbarp = (C1p + C2p) / 2;
    let hbarp = h1p + h2p;
    if (C1p * C2p !== 0) {
      if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
      else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
      else hbarp = (h1p + h2p - 360) / 2;
    }
    const T =
      1 -
      0.17 * Math.cos((hbarp - 30) * rad) +
      0.24 * Math.cos(2 * hbarp * rad) +
      0.32 * Math.cos((3 * hbarp + 6) * rad) -
      0.20 * Math.cos((4 * hbarp - 63) * rad);
    const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
    const RC = 2 * Math.sqrt(Math.pow(Cbarp, 7) / (Math.pow(Cbarp, 7) + Math.pow(25, 7)));
    const SL = 1 + (0.015 * Math.pow(Lbarp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbarp - 50, 2));
    const SC = 1 + 0.045 * Cbarp;
    const SH = 1 + 0.015 * Cbarp * T;
    const RT = -Math.sin(2 * dTheta * rad) * RC;
    return Math.sqrt(
      Math.pow(dLp / (kL * SL), 2) +
        Math.pow(dCp / (kC * SC), 2) +
        Math.pow(dHp / (kH * SH), 2) +
        RT * (dCp / (kC * SC)) * (dHp / (kH * SH)),
    );
  }

  function relativeLuminance(hex) {
    const rgb = parseHexRgb(hex);
    if (!rgb) return 0;
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
  }

  function wcagContrastRatio(a, b) {
    const l1 = relativeLuminance(a), l2 = relativeLuminance(b);
    return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
  }

  function checkProfileColorSafety(candidateHex, errorHex) {
    const err = errorHex || DEFAULT_ERROR_COLOR;
    const dE = Math.round(deltaECiede2000(candidateHex, err) * 10) / 10;
    const tooSimilar = dE < COLOR_SIMILARITY_THRESHOLD;
    let suggestion = SAFE_PROFILE_PALETTE[0].hex;
    for (const p of SAFE_PROFILE_PALETTE) {
      if (deltaECiede2000(p.hex, err) >= COLOR_SIMILARITY_THRESHOLD) {
        suggestion = p.hex;
        break;
      }
    }
    return { tooSimilar, deltaE: dE, suggestion, contrastOnDark: wcagContrastRatio(candidateHex, "#0f172a") };
  }

  // --- Recents & Favorites ---
  function readJsonArray(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  function writeJsonArray(key, arr) {
    try {
      localStorage.setItem(key, JSON.stringify(arr.slice(0, 20)));
    } catch {}
  }
  function recordRecentFn(id) {
    const cur = readJsonArray(STORAGE_KEYS.recentFns).filter((x) => x !== id);
    cur.unshift(id);
    writeJsonArray(STORAGE_KEYS.recentFns, cur.slice(0, 8));
  }
  function toggleFavoriteFn(id) {
    const cur = readJsonArray(STORAGE_KEYS.favoriteFns);
    const idx = cur.indexOf(id);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.unshift(id);
    writeJsonArray(STORAGE_KEYS.favoriteFns, cur);
  }

  // --- Local Auto-Draft (2s debounce, try/catch, size cap) ---
  function draftKey(ctrlId) {
    return `${STORAGE_KEYS.draftPrefix}${ctrlId || "default"}`;
  }
  function scheduleAutoDraftSave() {
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      try {
        if (!project || !dirty) return;
        const payload = JSON.stringify({ savedAt: new Date().toISOString(), controller: project });
        if (payload.length > MAX_DRAFT_BYTES) return;
        localStorage.setItem(draftKey(project.id), payload);
      } catch {
        // Ignore quota / privacy mode errors
      }
    }, 2000);
  }
  function clearAutoDraft(ctrlId) {
    try {
      localStorage.removeItem(draftKey(ctrlId));
    } catch {}
    const banner = document.getElementById("mpDraftBanner");
    if (banner) banner.remove();
  }
  function checkDraftBanner() {
    if (!project || dismissedDraftIds.has(project.id)) return;
    let draft = null;
    try {
      const raw = localStorage.getItem(draftKey(project.id));
      if (raw) draft = JSON.parse(raw);
    } catch {}
    const existing = document.getElementById("mpDraftBanner");
    if (!draft?.controller || !draft.savedAt) {
      existing?.remove();
      return;
    }
    // Skip if identical timestamp or clean match
    if (draft.controller.updated_at && project.updated_at && draft.controller.updated_at < project.updated_at) {
      return;
    }
    if (JSON.stringify(draft.controller.controls || []) === JSON.stringify(project.controls || [])) {
      clearAutoDraft(project.id);
      return;
    }
    if (existing) return;
    const host = document.querySelector(".studio-body") || document.body;
    const bar = document.createElement("div");
    bar.id = "mpDraftBanner";
    bar.className = "mp-draft-banner";
    bar.setAttribute("role", "status");
    bar.innerHTML = `
      <span>💾 ${t("draftFound")} (${formatTime(draft.savedAt)})</span>
      <div class="mp-draft-actions">
        <button type="button" class="sm primary" data-draft-restore="1">${t("draftRestore")}</button>
        <button type="button" class="sm ghost" data-draft-discard="1">${t("draftDiscard")}</button>
      </div>
    `;
    bar.querySelector("[data-draft-restore]").addEventListener("click", () => {
      window.StudioModules?.pushUndoSnapshot?.();
      project = draft.controller;
      markDirty();
      bar.remove();
      renderAll();
      toast(currentLocale === "en" ? "Local draft restored." : "Lokaler Entwurf wiederhergestellt.");
    });
    bar.querySelector("[data-draft-discard]").addEventListener("click", () => {
      dismissedDraftIds.add(project.id);
      clearAutoDraft(project.id);
    });
    host.insertBefore(bar, host.firstChild);
  }

  // --- Theme Style, Density & Sidebar Rail ---
  function applyUiPrefs() {
    document.documentElement.dataset.mpDensity = currentDensity;
    document.documentElement.dataset.mpThemeStyle = currentThemeStyle;
    document.documentElement.lang = currentLocale;
    const nav = document.getElementById("studioNav");
    if (nav) nav.classList.toggle("collapsed", sidebarCollapsed);
    updateStatusBar();
  }

  function setLocale(next) {
    if (next !== "de" && next !== "en") return;
    currentLocale = next;
    try { localStorage.setItem(STORAGE_KEYS.locale, next); } catch {}
    if (project) {
      project.ui_prefs = { ...(project.ui_prefs || {}), locale: next };
    }
    applyUiPrefs();
    renderHeaderEnhancements();
    renderMobileTabBar();
    toast(next === "en" ? "Language switched to English." : "Sprache auf Deutsch umgestellt.");
  }

  function setDensity(next) {
    currentDensity = next === "compact" ? "compact" : "comfortable";
    try { localStorage.setItem(STORAGE_KEYS.density, currentDensity); } catch {}
    if (project) project.ui_prefs = { ...(project.ui_prefs || {}), density: currentDensity };
    applyUiPrefs();
  }

  function setThemeStyle(next) {
    currentThemeStyle = next === "gaming" ? "gaming" : "standard";
    try { localStorage.setItem(STORAGE_KEYS.themeStyle, currentThemeStyle); } catch {}
    if (project) project.ui_prefs = { ...(project.ui_prefs || {}), theme_style: currentThemeStyle };
    applyUiPrefs();
  }

  // --- A11y Focus Trap helper ---
  function trapFocus(container) {
    const focusables = container.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    container.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });
    first.focus();
  }

  function closeOverlays() {
    paletteOpen = false;
    pickerState = null;
    legendOpen = false;
    moreMenuOpen = false;
    document.getElementById("mpOverlayRoot")?.remove();
    document.getElementById("mpMoreMenu")?.remove();
    document.getElementById("mpLegendPopover")?.remove();
    if (lastFocusedBeforeOverlay && typeof lastFocusedBeforeOverlay.focus === "function") {
      try { lastFocusedBeforeOverlay.focus(); } catch {}
      lastFocusedBeforeOverlay = null;
    }
  }

  // --- Category Function Picker ---
  function openFunctionPicker({ controlKind = "button", trigger = "click", onSelect, title } = {}) {
    lastFocusedBeforeOverlay = document.activeElement;
    closeOverlays();
    pickerState = { controlKind, trigger, onSelect };
    const inputKind = controlKind === "encoder" ? (trigger === "enc_press" ? "enc_press" : "enc_turn") : "button";
    let searchQuery = "";
    let activeCat = "all";
    let filterMatching = true;

    const root = document.createElement("div");
    root.id = "mpOverlayRoot";
    root.className = "mp-overlay-backdrop";
    root.addEventListener("click", (e) => {
      if (e.target === root) closeOverlays();
    });

    const dialog = document.createElement("div");
    dialog.className = "mp-picker-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", title || t("pickerTitle"));

    const renderPickerBody = () => {
      const recents = readJsonArray(STORAGE_KEYS.recentFns);
      const favs = new Set(readJsonArray(STORAGE_KEYS.favoriteFns));
      const q = searchQuery.trim().toLowerCase();

      const filtered = FUNCTION_CATALOG.filter((fn) => {
        if (filterMatching) {
          if (!fn.implemented) return false;
          if (!fn.inputKinds.includes(inputKind)) return false;
          if (Array.isArray(fn.hardwareReqs) && fn.hardwareReqs.includes("ble")) {
            const hasBle = Array.isArray(project?.direct_targets) && project.direct_targets.some((t) => t.transport === "ble_gatt");
            if (project && !hasBle && activeCat === "all") return false;
          }
        }
        if (activeCat === "fav" && !favs.has(fn.id)) return false;
        if (activeCat === "recent" && !recents.includes(fn.id)) return false;
        if (activeCat !== "all" && activeCat !== "fav" && activeCat !== "recent" && fn.category !== activeCat) return false;
        if (!q) return true;
        return (
          fn.label.toLowerCase().includes(q) ||
          fn.label_en.toLowerCase().includes(q) ||
          fn.desc.toLowerCase().includes(q) ||
          fn.id.toLowerCase().includes(q)
        );
      });

      const listEl = dialog.querySelector("[data-picker-list]");
      if (!listEl) return;
      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="mp-empty-state">${t("noResults")}</div>`;
        return;
      }
      listEl.innerHTML = "";
      filtered.forEach((fn) => {
        const isFav = favs.has(fn.id);
        const cat = CATEGORY_META[fn.category] || { icon: "•", de: fn.category, en: fn.category };
        const row = document.createElement("div");
        row.className = "mp-picker-item";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mp-picker-item-btn";
        btn.innerHTML = `
          <span class="mp-picker-icon" aria-hidden="true">${cat.icon}</span>
          <span class="mp-picker-text">
            <strong>${currentLocale === "en" ? fn.label_en : fn.label}</strong>
            <small>${currentLocale === "en" ? fn.desc_en : fn.desc}</small>
          </span>
          <span class="mp-picker-cat">${currentLocale === "en" ? cat.en : cat.de}</span>
        `;
        btn.addEventListener("click", async () => {
          const needsService =
            fn.action === "app_volume" ||
            fn.action === "program" ||
            fn.action === "open_app" ||
            fn.action === "system_action" ||
            fn.id === "app_volume" ||
            fn.encoder_fn === "app_volume";
          if (needsService) {
            const profIdx = project?.active_profile ?? 0;
            const prof = (project?.profiles || [])[profIdx];
            const effMode = getEffectiveProfileMode(prof);
            let svcRunning = true;
            try {
              const st = await fetch("/api/service/status").then((r) => (r.ok ? r.json() : null));
              if (st) svcRunning = Boolean(st.running);
            } catch {}
            if (effMode !== "raw_events" || !svcRunning) {
              const reason =
                effMode !== "raw_events"
                  ? `„${currentLocale === "en" ? fn.label_en : fn.label}“ benötigt den Laptop-Hintergrundservice. Dieses Profil nutzt aktuell „${effMode === "server_direct" ? "Direkt zum Server" : "Code auf Microcontroller (Option 1)"}“.`
                  : `„${currentLocale === "en" ? fn.label_en : fn.label}“ benötigt den Laptop-Hintergrundservice, der aktuell pausiert ist.`;
              const allowed = await promptEnableBackgroundService(reason);
              if (!allowed) return;
            }
          }
          recordRecentFn(fn.id);
          const cb = pickerState?.onSelect;
          closeOverlays();
          if (typeof cb === "function") cb(fn);
        });

        const favBtn = document.createElement("button");
        favBtn.type = "button";
        favBtn.className = `mp-fav-btn${isFav ? " active" : ""}`;
        favBtn.setAttribute("aria-label", isFav ? "Favorit entfernen" : "Als Favorit merken");
        favBtn.textContent = isFav ? "★" : "☆";
        favBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleFavoriteFn(fn.id);
          renderPickerBody();
        });

        row.appendChild(btn);
        row.appendChild(favBtn);
        listEl.appendChild(row);
      });
    };

    const catButtonsHtml = [
      `<button type="button" class="mp-cat-chip active" data-cat="all">${t("allCategories")}</button>`,
      `<button type="button" class="mp-cat-chip" data-cat="fav">★ ${t("favorites")}</button>`,
      `<button type="button" class="mp-cat-chip" data-cat="recent">↺ ${t("recent")}</button>`,
      ...Object.entries(CATEGORY_META).map(
        ([cid, cm]) => `<button type="button" class="mp-cat-chip" data-cat="${cid}">${cm.icon} ${currentLocale === "en" ? cm.en : cm.de}</button>`,
      ),
    ].join("");

    dialog.innerHTML = `
      <div class="mp-picker-head">
        <h3>${title || t("pickerTitle")}</h3>
        <button type="button" class="ghost sm" data-close="1" aria-label="Schließen">✕</button>
      </div>
      <div class="mp-picker-search-row">
        <input type="search" class="mp-picker-search" placeholder="${t("searchPlaceholder")}" aria-label="${t("searchPlaceholder")}" />
        <label class="mp-picker-filter-toggle">
          <input type="checkbox" checked data-filter-matching="1" />
          <span>${t("filterForControl")}</span>
        </label>
      </div>
      <div class="mp-cat-row" role="tablist">${catButtonsHtml}</div>
      <div class="mp-picker-list" data-picker-list="1"></div>
    `;

    dialog.querySelector("[data-close]").addEventListener("click", closeOverlays);
    dialog.querySelector(".mp-picker-search").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      renderPickerBody();
    });
    dialog.querySelector("[data-filter-matching]").addEventListener("change", (e) => {
      filterMatching = e.target.checked;
      renderPickerBody();
    });
    dialog.querySelectorAll(".mp-cat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        activeCat = chip.dataset.cat;
        dialog.querySelectorAll(".mp-cat-chip").forEach((c) => c.classList.toggle("active", c === chip));
        renderPickerBody();
      });
    });

    root.appendChild(dialog);
    document.body.appendChild(root);
    renderPickerBody();
    trapFocus(dialog);
    dialog.querySelector(".mp-picker-search").focus();
  }

  // --- Command Palette (Strg+K / Cmd+K) ---
  function fuzzyMatch(text, query) {
    if (!query) return true;
    const tLow = String(text || "").toLowerCase();
    const qLow = query.toLowerCase();
    if (tLow.includes(qLow)) return true;
    let qi = 0;
    for (let i = 0; i < tLow.length && qi < qLow.length; i++) {
      if (tLow[i] === qLow[qi]) qi++;
    }
    return qi === qLow.length;
  }

  function buildPaletteItems() {
    const items = [];
    // Views
    [
      { id: "overview", label: currentLocale === "en" ? "Overview & Pads" : "Übersicht & Pads", icon: "▤" },
      { id: "editor", label: currentLocale === "en" ? "Keys & Layout" : "Tasten & Layout", icon: "⌨" },
      { id: "flows", label: currentLocale === "en" ? "Flow & Macro Editor" : "Flow- & Makro-Editor", icon: "⚡" },
      { id: "leds", label: currentLocale === "en" ? "LED Groups & Effects" : "LED-Gruppen & Effekte", icon: "💡" },
      { id: "layers", label: currentLocale === "en" ? "Profiles, Layers & Versions" : "Profile, Ebenen & Versionen", icon: "📑" },
      { id: "automation", label: currentLocale === "en" ? "Variables & Automation" : "Variablen & Automation", icon: "⚙" },
      { id: "simulator", label: currentLocale === "en" ? "Simulation, Logs & Live" : "Simulation, Protokoll & Live", icon: "▶" },
    ].forEach((v) => {
      items.push({
        group: currentLocale === "en" ? "Views" : "Bereiche",
        icon: v.icon,
        title: v.label,
        subtitle: v.id,
        run: () => window.StudioModules?.switchView?.(v.id),
      });
    });

    // Controls
    if (project && Array.isArray(project.controls)) {
      project.controls.forEach((c) => {
        items.push({
          group: currentLocale === "en" ? "Keys & Controls" : "Tasten & Drehgeber",
          icon: c.kind === "encoder" ? "🎛" : "◉",
          title: c.label || c.id,
          subtitle: c.kind === "encoder" ? "Drehgeber" : `Taste (${c.row + 1}/${c.col + 1})`,
          run: () => {
            window.StudioModules?.switchView?.("editor");
            selectedControlId = c.id;
            renderPadGrid();
            renderInspector();
            document.querySelector(`[data-control-id="${CSS.escape(c.id)}"]`)?.scrollIntoView({ block: "nearest" });
          },
        });
      });

      // Profiles
      (project.profiles || []).forEach((p, idx) => {
        items.push({
          group: currentLocale === "en" ? "Profiles" : "Profile",
          icon: "●",
          title: p.name || `Profil ${idx + 1}`,
          subtitle: p.mode || "",
          run: () => {
            project.active_profile = idx;
            window.StudioModules?.onProfileSwitched?.(idx);
            renderAll();
          },
        });
      });
    }

    // Commands
    items.push(
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "💾", title: currentLocale === "en" ? "Save project" : "Projekt speichern", subtitle: "Strg+S", run: () => saveProject?.() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "⇪", title: currentLocale === "en" ? "Flash firmware" : "Firmware flashen", subtitle: "USB", run: () => openFlashModal?.() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "🔧", title: currentLocale === "en" ? "Pins, LEDs & Hardware" : "Pins, LEDs & Hardware", subtitle: "Modal", run: () => openHardwareModal?.("pins") },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "🧭", title: currentLocale === "en" ? "Open Setup Wizard" : "Setup-Assistent öffnen", subtitle: "Wizard", run: () => openSetupWizard?.() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "↺", title: currentLocale === "en" ? "Undo" : "Rückgängig", subtitle: "Strg+Z", run: () => window.StudioModules?.undo?.() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "↻", title: currentLocale === "en" ? "Redo" : "Wiederherstellen", subtitle: "Strg+Y", run: () => window.StudioModules?.redo?.() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "⌨", title: t("shortcutsTitle"), subtitle: "?", run: () => openShortcutsModal() },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "🌐", title: currentLocale === "en" ? "Switch to German (DE)" : "Zu Englisch wechseln (EN)", subtitle: "i18n", run: () => setLocale(currentLocale === "en" ? "de" : "en") },
      { group: currentLocale === "en" ? "Commands" : "Befehle", icon: "✨", title: currentThemeStyle === "gaming" ? t("themeStandard") : t("themeGaming"), subtitle: "Theme", run: () => setThemeStyle(currentThemeStyle === "gaming" ? "standard" : "gaming") },
    );

    // Function Catalog (adds to selected control via clean confirm)
    FUNCTION_CATALOG.forEach((fn) => {
      items.push({
        group: currentLocale === "en" ? "Functions" : "Funktionen",
        icon: CATEGORY_META[fn.category]?.icon || "•",
        title: currentLocale === "en" ? fn.label_en : fn.label,
        subtitle: currentLocale === "en" ? fn.desc_en : fn.desc,
        run: () => assignFunctionToSelectedControl(fn),
      });
    });

    return items;
  }

  function assignFunctionToSelectedControl(fn) {
    if (!project) return;
    const ctrl = (project.controls || []).find((c) => c.id === selectedControlId) || project.controls?.[0];
    if (!ctrl) return;
    window.StudioModules?.pushUndoSnapshot?.();
    if (!Array.isArray(ctrl.bindings)) ctrl.bindings = [];
    const firstScene = typeof smarthomeTargets !== "undefined" ? smarthomeTargets?.scenes?.[0] : null;
    const newBinding = {
      id: `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      trigger: ctrl.kind === "encoder" && fn.inputKinds.includes("enc_turn") ? "cw" : "click",
      action: fn.id,
      target_kind: fn.id === "scene" ? "smarthome" : fn.id === "app_volume" ? "hid" : undefined,
      profile_index: project.active_profile ?? 0,
      ...(fn.id === "scene" ? { wait_for_scene: true, scene_id: firstScene ? Number(firstScene.id) : null } : {}),
      ...(fn.id === "app_volume" ? { app_name: "", volume_delta: 5 } : {}),
      ...(fn.id === "flow" ? { flow_blocks: [] } : {}),
    };
    ctrl.bindings.push(newBinding);
    recordRecentFn(fn.id);
    markDirty();
    refreshValidation();
    renderAll();
    toast(`${ctrl.label}: ${currentLocale === "en" ? fn.label_en : fn.label} hinzugefügt`);
  }

  function openCommandPalette() {
    lastFocusedBeforeOverlay = document.activeElement;
    closeOverlays();
    paletteOpen = true;
    const allItems = buildPaletteItems();
    let query = "";
    let activeIdx = 0;

    const root = document.createElement("div");
    root.id = "mpOverlayRoot";
    root.className = "mp-overlay-backdrop mp-palette-backdrop";
    root.addEventListener("click", (e) => {
      if (e.target === root) closeOverlays();
    });

    const dialog = document.createElement("div");
    dialog.className = "mp-palette-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", t("paletteTitle"));
    dialog.innerHTML = `
      <input type="search" class="mp-palette-input" placeholder="${t("searchPlaceholder")}" aria-label="${t("paletteTitle")}" />
      <div class="mp-palette-list" data-palette-list="1"></div>
    `;

    const input = dialog.querySelector(".mp-palette-input");
    const listEl = dialog.querySelector("[data-palette-list]");

    const renderList = () => {
      const matched = allItems.filter((it) => fuzzyMatch(`${it.title} ${it.subtitle} ${it.group}`, query)).slice(0, 35);
      if (activeIdx >= matched.length) activeIdx = Math.max(0, matched.length - 1);
      if (matched.length === 0) {
        listEl.innerHTML = `<div class="mp-empty-state">${t("noResults")}</div>`;
        return matched;
      }
      listEl.innerHTML = "";
      matched.forEach((it, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `mp-palette-item${idx === activeIdx ? " active" : ""}`;
        btn.innerHTML = `
          <span class="mp-palette-ico" aria-hidden="true">${it.icon}</span>
          <span class="mp-palette-txt">
            <strong>${it.title}</strong>
            <small>${it.group}${it.subtitle ? ` · ${it.subtitle}` : ""}</small>
          </span>
        `;
        btn.addEventListener("click", () => {
          closeOverlays();
          it.run();
        });
        listEl.appendChild(btn);
      });
      return matched;
    };

    let currentMatches = renderList();
    input.addEventListener("input", () => {
      query = input.value;
      activeIdx = 0;
      currentMatches = renderList();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIdx = Math.min(currentMatches.length - 1, activeIdx + 1);
        currentMatches = renderList();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIdx = Math.max(0, activeIdx - 1);
        currentMatches = renderList();
      } else if (e.key === "Enter" && currentMatches[activeIdx]) {
        e.preventDefault();
        const item = currentMatches[activeIdx];
        closeOverlays();
        item.run();
      }
    });

    root.appendChild(dialog);
    document.body.appendChild(root);
    input.focus();
  }

  function openShortcutsModal() {
    lastFocusedBeforeOverlay = document.activeElement;
    closeOverlays();
    const root = document.createElement("div");
    root.id = "mpOverlayRoot";
    root.className = "mp-overlay-backdrop";
    root.addEventListener("click", (e) => {
      if (e.target === root) closeOverlays();
    });
    const rows = [
      ["Strg / Cmd + K", t("paletteTitle")],
      ["Strg / Cmd + S", currentLocale === "en" ? "Save project" : "Projekt speichern"],
      ["Strg / Cmd + Z", currentLocale === "en" ? "Undo" : "Rückgängig"],
      ["Strg + Y / Shift+Z", currentLocale === "en" ? "Redo" : "Wiederherstellen"],
      ["Strg / Cmd + D", currentLocale === "en" ? "Duplicate selected key" : "Ausgewählte Taste duplizieren"],
      ["Entf / Delete", currentLocale === "en" ? "Delete selected key (with confirm)" : "Ausgewählte Taste löschen (mit Rückfrage)"],
      ["Pfeiltasten", currentLocale === "en" ? "Move selection across keys" : "Auswahl auf dem Pad verschieben"],
      ["?", currentLocale === "en" ? "Open this shortcuts list" : "Diese Tastenkürzel-Übersicht öffnen"],
      ["Esc", currentLocale === "en" ? "Close modal / dialog" : "Dialog schließen"],
    ];
    const dialog = document.createElement("div");
    dialog.className = "mp-picker-dialog mp-shortcuts-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", t("shortcutsTitle"));
    dialog.innerHTML = `
      <div class="mp-picker-head">
        <h3>${t("shortcutsTitle")}</h3>
        <button type="button" class="ghost sm" data-close="1" aria-label="Schließen">✕</button>
      </div>
      <div class="mp-shortcuts-grid">
        ${rows.map(([k, d]) => `<div class="mp-sc-row"><kbd>${k}</kbd><span>${d}</span></div>`).join("")}
      </div>
    `;
    dialog.querySelector("[data-close]").addEventListener("click", closeOverlays);
    root.appendChild(dialog);
    document.body.appendChild(root);
    trapFocus(dialog);
  }

  // --- Global Keyboard Shortcuts (suppressed inside inputs & hotkey recorder) ---
  function isEditableTarget(el) {
    if (!el) return false;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return true;
    if (el.isContentEditable) return true;
    if (el.closest?.(".hotkey-recorder.recording, [data-recording='true']")) return true;
    return false;
  }

  function handleGlobalKeydown(e) {
    if (e.key === "Escape" && (paletteOpen || pickerState || legendOpen || moreMenuOpen || document.getElementById("mpOverlayRoot"))) {
      e.preventDefault();
      closeOverlays();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openCommandPalette();
      return;
    }

    if (isEditableTarget(e.target)) return;
    if (activeModal) return;

    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      saveProject?.();
      if (project?.id) clearAutoDraft(project.id);
      return;
    }
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      window.StudioModules?.undo?.();
      return;
    }
    if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
      e.preventDefault();
      window.StudioModules?.redo?.();
      return;
    }
    if (mod && e.key.toLowerCase() === "d") {
      const sel = (project?.controls || []).find((c) => c.id === selectedControlId);
      if (sel) {
        e.preventDefault();
        window.StudioModules?.pushUndoSnapshot?.();
        const copy = JSON.parse(JSON.stringify(sel));
        copy.id = `${sel.kind === "encoder" ? "enc" : "btn"}_${Date.now().toString(36)}`;
        copy.label = `${sel.label} (Kopie)`;
        copy.pin = null;
        copy.pin_a = null;
        copy.pin_b = null;
        copy.pin_sw = null;
        // find next free cell
        const cols = Number(project.cols) || 3;
        outer: for (let r = 0; r < 6; r++) {
          for (let c = 0; c < cols; c++) {
            if (!project.controls.some((x) => x.row === r && x.col === c)) {
              copy.row = r;
              copy.col = c;
              copy.x = c;
              copy.y = r;
              if (r >= (project.rows || 3)) project.rows = r + 1;
              break outer;
            }
          }
        }
        project.controls.push(copy);
        selectedControlId = copy.id;
        markDirty();
        refreshValidation();
        renderAll();
        toast(`${copy.label} erstellt`);
      }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      const sel = (project?.controls || []).find((c) => c.id === selectedControlId);
      if (sel && project.controls.length > 1) {
        e.preventDefault();
        openConfirmDeleteControl(sel);
      }
      return;
    }
    if (e.key === "?") {
      e.preventDefault();
      openShortcutsModal();
      return;
    }
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key) && project?.controls?.length) {
      const cur = project.controls.find((c) => c.id === selectedControlId) || project.controls[0];
      if (!cur) return;
      const dCol = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      const dRow = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      const next = project.controls.find((c) => Number(c.row) === Number(cur.row) + dRow && Number(c.col) === Number(cur.col) + dCol);
      if (next) {
        e.preventDefault();
        selectedControlId = next.id;
        renderPadGrid();
        renderInspector();
      }
    }
  }

  function openConfirmDeleteControl(ctrl) {
    lastFocusedBeforeOverlay = document.activeElement;
    closeOverlays();
    const root = document.createElement("div");
    root.id = "mpOverlayRoot";
    root.className = "mp-overlay-backdrop";
    const dialog = document.createElement("div");
    dialog.className = "mp-picker-dialog mp-confirm-dialog";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = `
      <div class="mp-picker-head"><h3>${currentLocale === "en" ? "Delete control?" : "Taste wirklich löschen?"}</h3></div>
      <p class="meta-line" style="margin:8px 0 16px;">„${ctrl.label || ctrl.id}“ ${currentLocale === "en" ? "will be removed from the layout." : "wird aus dem Layout entfernt."}</p>
      <div class="row-inline" style="justify-content:flex-end; gap:8px;">
        <button type="button" class="ghost" data-cancel="1">${currentLocale === "en" ? "Cancel" : "Abbrechen"}</button>
        <button type="button" class="danger" data-confirm="1">${currentLocale === "en" ? "Delete" : "Löschen"}</button>
      </div>
    `;
    dialog.querySelector("[data-cancel]").addEventListener("click", closeOverlays);
    dialog.querySelector("[data-confirm]").addEventListener("click", () => {
      window.StudioModules?.pushUndoSnapshot?.();
      project.controls = project.controls.filter((c) => c.id !== ctrl.id);
      selectedControlId = project.controls[0]?.id || null;
      closeOverlays();
      markDirty();
      refreshValidation();
      renderAll();
    });
    root.appendChild(dialog);
    document.body.appendChild(root);
    trapFocus(dialog);
  }

  // --- SSE Live Stream (/api/runtime/stream) with polling fallback ---
  function flashKeyGlow(controlId, kind = "active") {
    if (!controlId) return;
    const el = document.querySelector(`[data-control-id="${CSS.escape(controlId)}"]`);
    if (!el) return;
    const cls = kind === "error" ? "mp-live-error" : "mp-live-pulse";
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 650);
  }

  function updateNavErrorBadge() {
    const simBtn = document.querySelector('#studioNav button[data-view="simulator"], #studioNav button:last-of-type');
    if (!simBtn) return;
    let badge = simBtn.querySelector(".mp-nav-err-badge");
    if (errorBadgeCount > 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "mp-nav-err-badge";
        simBtn.appendChild(badge);
      }
      badge.textContent = errorBadgeCount > 99 ? "99+" : String(errorBadgeCount);
    } else if (badge) {
      badge.remove();
    }
  }

  function connectSseStream() {
    if (sseSource) {
      try { sseSource.close(); } catch {}
      sseSource = null;
    }
    if (typeof EventSource === "undefined") {
      sseStatus = "fallback";
      updateStatusBar();
      return;
    }
    try {
      const es = new EventSource("/api/runtime/stream");
      sseSource = es;
      es.onopen = () => {
        sseStatus = "live";
        updateStatusBar();
      };
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "input" || msg.type === "run_start") {
            flashKeyGlow(msg.control_id, "active");
          } else if (msg.type === "error") {
            errorBadgeCount += 1;
            updateNavErrorBadge();
            flashKeyGlow(msg.control_id, "error");
          } else if (msg.type === "run_end" && msg.status === "failed") {
            errorBadgeCount += 1;
            updateNavErrorBadge();
            flashKeyGlow(msg.control_id, "error");
          } else if (msg.type === "raw_event") {
            flashKeyGlow(msg.control_id, msg.ok === false ? "error" : "active");
            if (typeof msg.events_processed === "number") svcEventsCount = msg.events_processed;
            else svcEventsCount += 1;
            const clicks = Number(msg.click_count || 1);
            const dur = Number(msg.duration_ms || 0);
            svcLastRawText = `${msg.control_id || "?"} · ${msg.trigger || "click"}${clicks > 1 ? ` ×${clicks}` : ""}${dur > 0 ? ` (${dur} ms)` : ""}`;
            updateModeBarServiceReadout();
          } else if (msg.type === "service_status") {
            svcRunning = Boolean(msg.running);
            updateModeBarServiceReadout();
          } else if (msg.type === "settings_updated") {
            if (typeof msg.server_transfer_enabled === "boolean") {
              window.__mpServerTransferEnabled = msg.server_transfer_enabled;
              const cb = document.querySelector("[data-server-transfer-toggle]");
              if (cb) cb.checked = msg.server_transfer_enabled;
            }
            if (typeof msg.background_service_enabled === "boolean") {
              svcRunning = msg.background_service_enabled;
              updateModeBarServiceReadout();
            }
          }
        } catch {}
      };
      es.onerror = () => {
        sseStatus = "fallback";
        updateStatusBar();
      };
    } catch {
      sseStatus = "fallback";
      updateStatusBar();
    }
  }

  // --- Clickable Problems Panel + Pad Issue Highlights ---
  function enhanceValidationStrip() {
    const strip = document.getElementById("validationStrip");
    if (!strip || !validationState) return;
    const issues = Array.isArray(validationState.issues) ? validationState.issues : [];
    const errors = validationState.errors || [];
    const warnings = validationState.warnings || [];

    // Clear previous issue classes
    document.querySelectorAll(".sym-key.mp-has-warn, .sym-key.mp-has-err").forEach((el) => {
      el.classList.remove("mp-has-warn", "mp-has-err");
    });

    issues.forEach((iss) => {
      if (!iss.control_id) return;
      const el = document.querySelector(`[data-control-id="${CSS.escape(iss.control_id)}"]`);
      if (el) el.classList.add(iss.level === "error" ? "mp-has-err" : "mp-has-warn");
    });

    // Render clickable issues list below existing strip text if there are issues
    let panel = document.getElementById("mpProblemsPanel");
    if (issues.length === 0 && errors.length === 0 && warnings.length === 0) {
      panel?.remove();
      return;
    }
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "mpProblemsPanel";
      panel.className = "mp-problems-panel";
      strip.parentNode?.insertBefore(panel, strip.nextSibling);
    }
    panel.innerHTML = "";
    const head = document.createElement("div");
    head.className = "mp-problems-head";
    head.innerHTML = `<strong>${t("problems")}</strong><span>${errors.length} ${t("errors")} · ${warnings.length} ${t("warnings")}</span>`;
    panel.appendChild(head);

    const list = document.createElement("div");
    list.className = "mp-problems-list";
    issues.slice(0, 12).forEach((iss) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mp-problem-item ${iss.level === "error" ? "err" : "warn"}`;
      btn.innerHTML = `<span>${iss.level === "error" ? "⛔" : "⚠"}</span><span>${iss.message}</span>`;
      btn.addEventListener("click", () => {
        if (iss.control_id) {
          window.StudioModules?.switchView?.("editor");
          selectedControlId = iss.control_id;
          renderPadGrid();
          renderInspector();
          flashKeyGlow(iss.control_id, iss.level === "error" ? "error" : "active");
        } else if (iss.code === "profile_color_similar_error") {
          openHardwareModal?.("leds");
        }
      });
      list.appendChild(btn);
    });
    panel.appendChild(list);
  }

  function getEffectiveProfileMode(prof) {
    if (prof?.execution_mode === "mcu_local" || prof?.execution_mode === "server_direct" || prof?.execution_mode === "raw_events") {
      return prof.execution_mode;
    }
    if (project?.execution_mode === "raw_events") return "raw_events";
    return prof?.mode === "macro" ? "raw_events" : "mcu_local";
  }

  function promptEnableBackgroundService(reasonText) {
    return new Promise((resolve) => {
      const existing = document.getElementById("mpSvcPromptRoot");
      if (existing) existing.remove();
      const root = document.createElement("div");
      root.id = "mpSvcPromptRoot";
      root.className = "mp-overlay-backdrop";
      const dialog = document.createElement("div");
      dialog.className = "mp-picker-dialog mp-confirm-dialog";
      dialog.setAttribute("role", "alertdialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.innerHTML = `
        <div class="mp-picker-head"><h3>${currentLocale === "en" ? "Background service required" : "Hintergrundservice benötigt"}</h3></div>
        <p class="meta-line" data-svc-reason="1" style="margin:8px 0 16px;line-height:1.5;"></p>
        <div class="row-inline" style="justify-content:flex-end; gap:8px;">
          <button type="button" class="ghost" data-svc-decline="1">${currentLocale === "en" ? "Decline" : "Ablehnen"}</button>
          <button type="button" class="primary" data-svc-accept="1">${currentLocale === "en" ? "Enable service" : "Hintergrundservice aktivieren"}</button>
        </div>
      `;
      const reasonEl = dialog.querySelector("[data-svc-reason]");
      if (reasonEl) reasonEl.textContent = String(reasonText || "Diese Funktion benötigt den Laptop-Hintergrundservice.");
      const cleanup = (ok) => {
        root.remove();
        resolve(ok);
      };
      dialog.querySelector("[data-svc-decline]").addEventListener("click", () => cleanup(false));
      dialog.querySelector("[data-svc-accept]").addEventListener("click", async () => {
        try {
          await fetch("/api/service/start", { method: "POST" });
          svcRunning = true;
          const prof = (project?.profiles || [])[project?.active_profile ?? 0];
          if (prof) {
            prof.execution_mode = "raw_events";
            prof.hardcoded = false;
          }
          markDirty();
          renderModeBar();
          refreshServiceStatus();
          toast("Hintergrundservice aktiviert.");
          cleanup(true);
        } catch {
          toast("Hintergrundservice konnte nicht gestartet werden.");
          cleanup(false);
        }
      });
      root.appendChild(dialog);
      document.body.appendChild(root);
      trapFocus(dialog);
    });
  }

  function applyServiceStatusPayload(st) {
    if (!st) return;
    svcStatusLoaded = true;
    svcRunning = Boolean(st.running);
    svcEventsCount = Number(st.events_processed || 0);
    svcBridgeRunning = Boolean(st.bridge_running);
    svcBridgeSupported = Boolean(st.bridge_supported);
    svcBridgePort = String(st.bridge_port || "");
    svcBridgeError = String(st.bridge_error || "");
    svcBridgeAuthenticated = Boolean(st.bridge_authenticated);
    svcBridgeAuthRequired = Boolean(st.bridge_auth_required);
    svcBridgeAuthAttempts = Number(st.bridge_auth_attempts || 0);
    svcBridgeLinesSeen = Number(st.bridge_lines_seen || 0);
    svcBridgeLastEvent = String(st.bridge_last_event || "");
    if (st.last_event) svcLastRawText = String(st.last_event);
    if (svcBridgeRunning && svcBridgeAuthRequired && !svcBridgeAuthenticated) {
      if (!svcBridgePollTimer) {
        svcBridgePollTimer = setInterval(refreshServiceStatus, 2000);
      }
    } else if (svcBridgePollTimer) {
      clearInterval(svcBridgePollTimer);
      svcBridgePollTimer = null;
    }
    updateModeBarServiceReadout();
  }

  function refreshServiceStatus() {
    if (typeof fetch !== "function") return;
    fetch("/api/service/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => { if (st) applyServiceStatusPayload(st); })
      .catch(() => {
        const lbl = document.querySelector("#mpModeBar [data-svc-label]");
        if (lbl) lbl.textContent = currentLocale === "en" ? "Service offline" : "Service nicht erreichbar";
      });
  }

  function updateModeBarServiceReadout() {
    const bar = document.getElementById("mpModeBar");
    if (!bar) return;
    const isEn = currentLocale === "en";
    const lbl = bar.querySelector("[data-svc-label]");
    const btn = bar.querySelector("[data-svc-toggle]");
    const dot = bar.querySelector("[data-svc-dot]");
    const rawEl = bar.querySelector("[data-svc-last-raw]");
    const bridgeBtn = bar.querySelector("[data-bridge-connect]");
    if (lbl) {
      lbl.textContent = isEn
        ? `Service: ${svcRunning ? "Active" : "Paused"} · ${svcEventsCount}`
        : `Service: ${svcRunning ? "Aktiv" : "Pausiert"} · ${svcEventsCount}`;
    }
    if (dot) {
      dot.className = `mp-dot ${svcRunning ? "ok" : "warn"}`;
    }
    if (btn) {
      btn.textContent = svcRunning ? (isEn ? "Pause" : "Pausieren") : (isEn ? "Start" : "Starten");
    }
    if (rawEl) {
      if (svcLastRawText) {
        rawEl.textContent = isEn ? `Last key: ${svcLastRawText}` : `Letzter Druck: ${svcLastRawText}`;
        rawEl.hidden = false;
      } else {
        rawEl.hidden = true;
      }
    }
    if (bridgeBtn) {
      const execMode = project?.execution_mode === "raw_events" ? "raw_events" : "mcu_local";
      const activeProf = (project?.profiles || [])[project?.active_profile ?? 0];
      const wantsRaw = execMode === "raw_events" || getEffectiveProfileMode(activeProf) === "raw_events";
      if (svcBridgeSupported && wantsRaw) {
        bridgeBtn.hidden = false;
        if (svcBridgeRunning) {
          if (svcBridgeAuthRequired && !svcBridgeAuthenticated) {
            if (svcBridgeAuthAttempts > 0) {
              bridgeBtn.textContent = isEn
                ? `USB auth rejected (${svcBridgePort})`
                : `USB Auth abgelehnt (${svcBridgePort})`;
            } else if (svcBridgeLinesSeen > 0) {
              bridgeBtn.textContent = isEn
                ? `USB missing auth (${svcBridgePort})`
                : `USB ohne Auth-Handshake (${svcBridgePort})`;
            } else {
              bridgeBtn.textContent = isEn
                ? `USB waiting for auth (${svcBridgePort})`
                : `USB wartet auf Auth (${svcBridgePort})`;
            }
          } else if (svcBridgeAuthRequired && svcBridgeAuthenticated) {
            bridgeBtn.textContent = isEn
              ? `USB authenticated (${svcBridgePort})`
              : `USB authentifiziert (${svcBridgePort})`;
          } else {
            bridgeBtn.textContent = `USB aktiv (${svcBridgePort})`;
          }
        } else {
          bridgeBtn.textContent = isEn ? "Connect USB bridge" : "USB-Brücke verbinden";
        }
        bridgeBtn.title = svcBridgeError || svcBridgeLastEvent || "";
      } else {
        bridgeBtn.hidden = true;
      }
    }
  }

  function renderModeBar() {
    const canvasPane = document.querySelector("#editorWorkspace .canvas-pane");
    if (!canvasPane || !project) return;
    let bar = document.getElementById("mpModeBar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "mpModeBar";
      bar.className = "mp-mode-bar";
      bar.setAttribute("data-laptop-svc-box", "1");
      const toolbar = document.getElementById("layoutToolbar");
      if (toolbar && toolbar.parentElement === canvasPane) {
        toolbar.insertAdjacentElement("afterend", bar);
      } else {
        canvasPane.prepend(bar);
      }
    }
    const isEn = currentLocale === "en";
    const execMode = project.execution_mode === "raw_events" ? "raw_events" : "mcu_local";
    const activeProfIdx = project.active_profile ?? 0;
    const activeProf = (project.profiles || [])[activeProfIdx];
    const profExecMode = getEffectiveProfileMode(activeProf);
    const profName = activeProf?.name || (isEn ? `Profile ${activeProfIdx + 1}` : `Profil ${activeProfIdx + 1}`);

    bar.innerHTML = `
      <div class="mp-mode-bar-row">
        <label class="mp-mode-field">
          <span>${isEn ? "Mode" : "Modus"}</span>
          <select data-exec-mode="1" aria-label="${isEn ? "Execution mode" : "Ausführungsmodus"}">
            <option value="mcu_local"${execMode === "mcu_local" ? " selected" : ""}>${isEn ? "Option 1: Microcontroller" : "Option 1: Auf Microcontroller"}</option>
            <option value="raw_events"${execMode === "raw_events" ? " selected" : ""}>${isEn ? "Option 2: Raw clicks & duration" : "Option 2: Nur Klicks & Dauer"}</option>
          </select>
        </label>
        ${activeProf ? `
        <label class="mp-mode-field">
          <span title="${profName}">${isEn ? "Profile" : "Profil"}</span>
          <select data-profile-exec-mode="1" aria-label="${isEn ? `Profile mode for ${profName}` : `Profil-Modus für ${profName}`}">
            <option value="mcu_local"${profExecMode === "mcu_local" ? " selected" : ""}>${isEn ? "Hardcoded (MCU)" : "Fest auf MCU"}</option>
            <option value="server_direct"${profExecMode === "server_direct" ? " selected" : ""}>${isEn ? "Direct to server" : "Direkt zum Server"}</option>
            <option value="raw_events"${profExecMode === "raw_events" ? " selected" : ""}>${isEn ? "Background service" : "Hintergrundservice"}</option>
          </select>
        </label>` : ""}
        <label class="mp-mode-field" style="flex-direction:row;align-items:center;gap:6px;cursor:pointer;" title="${isEn ? "Disable to block all outbound requests to the SmartHome server" : "Deaktivieren, um jede Datenübertragung zum SmartHome-Server vollständig zu stoppen"}">
          <input type="checkbox" data-server-transfer-toggle="1"${window.__mpServerTransferEnabled !== false ? " checked" : ""} />
          <span>${isEn ? "Send data to server" : "Daten an Server senden"}</span>
        </label>
      </div>
      <div class="mp-mode-meta">
        <div class="mp-mode-svc">
          <span class="mp-dot ${svcRunning ? "ok" : "warn"}" data-svc-dot="1"></span>
          <span class="mp-mode-svc-lbl" data-svc-label="1">${isEn ? "Service: checking…" : "Service: prüft …"}</span>
          <button type="button" class="sm" data-svc-toggle="1">${svcRunning ? (isEn ? "Pause" : "Pausieren") : (isEn ? "Start" : "Starten")}</button>
          <button type="button" class="sm" data-bridge-connect="1" hidden>${isEn ? "Connect USB bridge" : "USB-Brücke verbinden"}</button>
          <button type="button" class="sm ghost" data-clear-cache-btn="1">${isEn ? "Clear build cache" : "Build-Cache leeren"}</button>
        </div>
        <span class="mp-mode-last-raw" data-svc-last-raw="1" hidden></span>
      </div>
    `;

    bar.querySelector("[data-exec-mode]").addEventListener("change", (e) => {
      window.StudioModules?.pushUndoSnapshot?.();
      project.execution_mode = e.target.value === "raw_events" ? "raw_events" : "mcu_local";
      markDirty();
      refreshValidation();
      renderModeBar();
      enhanceInspector();
    });

    const transferToggle = bar.querySelector("[data-server-transfer-toggle]");
    if (transferToggle) {
      transferToggle.addEventListener("change", (e) => {
        const enabled = Boolean(e.target.checked);
        window.__mpServerTransferEnabled = enabled;
        fetch("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ server_transfer_enabled: enabled }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((res) => {
            if (res) {
              window.__mpServerTransferEnabled = res.server_transfer_enabled !== false;
              toast(
                window.__mpServerTransferEnabled
                  ? "Datenübertragung zum Server aktiviert."
                  : "Datenübertragung zum Server vollständig deaktiviert.",
              );
            }
          })
          .catch(() => toast("Einstellung konnte nicht gespeichert werden."));
      });
    }

    bar.querySelector("[data-clear-cache-btn]")?.addEventListener("click", () => {
      fetch("/api/esp32/clear-cache", { method: "POST" })
        .then((r) => (r.ok ? r.json() : null))
        .then((out) => {
          const mb = ((Number(out?.bytes_freed) || 0) / (1024 * 1024)).toFixed(1);
          toast(out?.removed?.length ? `Build-Cache geleert (${mb} MB).` : "Build-Cache ist bereits leer.");
        })
        .catch(() => toast("Build-Cache konnte nicht geleert werden."));
    });

    const profModeSel = bar.querySelector("[data-profile-exec-mode]");
    if (profModeSel && activeProf) {
      profModeSel.addEventListener("change", async (e) => {
        const nextVal = e.target.value;
        const prevVal = getEffectiveProfileMode(activeProf);
        if (nextVal === "raw_events" && !svcRunning) {
          const ok = await promptEnableBackgroundService(
            "Dieses Profil soll über den Laptop-Hintergrundservice laufen. Möchtest du ihn jetzt aktivieren?",
          );
          if (!ok) {
            e.target.value = prevVal;
            return;
          }
        }
        window.StudioModules?.pushUndoSnapshot?.();
        activeProf.execution_mode = nextVal;
        activeProf.hardcoded = nextVal === "mcu_local";
        markDirty();
        refreshValidation();
        renderModeBar();
        enhanceInspector();
      });
    }

    bar.querySelector("[data-svc-toggle]")?.addEventListener("click", () => {
      const endpoint = svcRunning ? "/api/service/stop" : "/api/service/start";
      fetch(endpoint, { method: "POST" })
        .then((r) => (r.ok ? r.json() : null))
        .then((st) => {
          if (st) {
            applyServiceStatusPayload(st);
            toast(st.running ? "Hintergrundservice gestartet." : "Hintergrundservice pausiert.");
          }
        })
        .catch(() => toast("Status konnte nicht geändert werden."));
    });

    bar.querySelector("[data-bridge-connect]")?.addEventListener("click", async () => {
      if (svcBridgeRunning) {
        await fetch("/api/serial/bridge/stop", { method: "POST" }).catch(() => {});
        refreshServiceStatus();
        toast("USB-Brücke getrennt.");
        return;
      }
      try {
        const pRes = await fetch("/api/serial/ports").then((r) => r.json());
        const ports = Array.isArray(pRes?.ports) ? pRes.ports : [];
        if (!ports.length) {
          toast("Kein USB/COM-Port gefunden. Bitte Macropad anschließen.");
          return;
        }
        const chosen = ports[0].address;
        const sRes = await fetch("/api/serial/bridge/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            port: chosen,
            smarthome_url: project?.smarthome_url || "",
            plugin_key: project?.smarthome_plugin_key || "",
          }),
        });
        const sData = await sRes.json().catch(() => ({}));
        if (!sRes.ok) {
          toast(sData?.error || sData?.detail || "USB-Brücke konnte nicht gestartet werden.");
        } else {
          toast(`USB-Brücke mit ${chosen} verbunden.`);
        }
        refreshServiceStatus();
      } catch {
        toast("USB-Brücke konnte nicht gestartet werden.");
      }
    });

    if (!svcStatusLoaded) {
      refreshServiceStatus();
    } else {
      updateModeBarServiceReadout();
    }
  }

  // --- Inspector Enhancement: Function Picker Button + Flow/Scene/Color Controls ---
  function enhanceInspector() {
    const pane = document.getElementById("inspectorPane");
    if (!pane || !project) return;
    const ctrl = (project.controls || []).find((c) => c.id === selectedControlId);
    if (!ctrl) return;

    let enhBox = pane.querySelector("#mpInspectorEnhBox");
    if (!enhBox) {
      enhBox = document.createElement("div");
      enhBox.id = "mpInspectorEnhBox";
      enhBox.className = "mp-inspector-enh";
      pane.appendChild(enhBox);
    }

    const errColor = project.status_leds?.error_color || DEFAULT_ERROR_COLOR;
    const activeProfIdx = project.active_profile ?? 0;
    const activeProf = (project.profiles || [])[activeProfIdx];
    const profColor = activeProf?.color || "#0284c7";
    const safety = checkProfileColorSafety(profColor, errColor);
    const flowMode = project.flow_restart_mode || "parallel";
    const varScope = project.flow_variable_scope || "shared";
    const isEn = currentLocale === "en";

    const isEncoderCtrl = ctrl.kind === "encoder";
    const encPresetOptions = [
      ["bright_color_toggle", "Helligkeit ↔ Farbe wechseln"],
      ["bright_toggle", "Helligkeit & An/Aus"],
      ["volume", "PC-Lautstärke (+ / − / Stumm)"],
      ["media", "Mediensteuerung"],
      ["app_volume", "App-Lautstärke (Hintergrundservice)"],
      ["scroll", "Scrollen (Hoch / Runter)"],
    ];
    const detectCurEncPreset = () => {
      const list = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) === activeProfIdx);
      const efn = list.find((b) => b.action === "encoder_function")?.encoder_config?.fn;
      if (efn === "pc_volume") return "volume";
      if (efn === "pc_media") return "media";
      if (efn === "app_volume") return "app_volume";
      if (efn === "pc_scroll") return "scroll";
      if (list.some((b) => b.action === "mode_step") && list.some((b) => b.action === "cycle_mode")) return "bright_color_toggle";
      if (list.some((b) => b.action === "step_brightness") && list.some((b) => b.action === "toggle")) return "bright_toggle";
      return "";
    };
    const curEncPreset = isEncoderCtrl ? detectCurEncPreset() : "";

    enhBox.innerHTML = `
      ${isEncoderCtrl ? `
      <div class="mp-enh-section">
        <label class="mp-enh-field">
          <span>${isEn ? "Encoder preset" : "Drehgeber-Preset"}</span>
          <select data-encoder-preset="1">
            <option value=""${curEncPreset === "" ? " selected" : ""}>${isEn ? "Custom" : "Benutzerdefiniert"}</option>
            ${encPresetOptions.map(([val, lbl]) => `<option value="${val}"${curEncPreset === val ? " selected" : ""}>${lbl}</option>`).join("")}
          </select>
        </label>
      </div>` : ""}
      <div class="mp-enh-grid">
        <label class="mp-enh-field">
          <span>${t("flowBehavior")}</span>
          <select data-flow-restart="1">
            <option value="parallel"${flowMode === "parallel" ? " selected" : ""}>${t("modeParallel")}</option>
            <option value="ignore"${flowMode === "ignore" ? " selected" : ""}>${t("modeIgnore")}</option>
            <option value="cancel_restart"${flowMode === "cancel_restart" ? " selected" : ""}>${t("modeCancelRestart")}</option>
          </select>
        </label>
        <label class="mp-enh-field">
          <span>${t("varScope")}</span>
          <select data-var-scope="1">
            <option value="shared"${varScope === "shared" ? " selected" : ""}>${t("scopeShared")}</option>
            <option value="local"${varScope === "local" ? " selected" : ""}>${t("scopeLocal")}</option>
          </select>
        </label>
      </div>
      <div class="mp-enh-section mp-color-section">
        <div class="mp-color-row">
          <label class="mp-color-chip-label">
            <span>${t("errorColor")}</span>
            <input type="color" value="${errColor}" data-error-color="1" aria-label="${t("errorColor")}" />
          </label>
          ${activeProf ? `
          <label class="mp-color-chip-label">
            <span>${activeProf.name || "Profilfarbe"}</span>
            <input type="color" value="${profColor}" data-profile-color="1" aria-label="Profilfarbe" />
          </label>` : ""}
        </div>
        ${activeProf && safety.tooSimilar ? `
        <div class="mp-color-warn" role="alert">
          <span>🔒 ${t("colorLockedWarn")} (ΔE₀₀=${safety.deltaE})</span>
          <button type="button" class="sm" data-apply-suggestion="${safety.suggestion}">${t("applySuggestion")}</button>
        </div>` : ""}
        <div class="mp-palette-swatches" aria-label="Sichere Profilfarben">
          ${SAFE_PROFILE_PALETTE.map((sw) => {
            const s = checkProfileColorSafety(sw.hex, errColor);
            return `<button type="button" class="mp-swatch${s.tooSimilar ? " locked" : ""}${activeProf && profColor.toLowerCase() === sw.hex.toLowerCase() ? " active" : ""}" style="background:${sw.hex}" title="${sw.name}${s.tooSimilar ? ` — 🔒 ${t("colorLockedWarn")} (ΔE₀₀=${s.deltaE})` : ""}" data-swatch="${sw.hex}" ${s.tooSimilar ? 'aria-disabled="true"' : ""}></button>`;
          }).join("")}
        </div>
      </div>
    `;

    // Bind scene wait_for_scene controls inline if any scene binding exists
    const sceneBindings = (ctrl.bindings || []).filter((b) => b.action === "scene");
    if (sceneBindings.length > 0) {
      const scBox = document.createElement("div");
      scBox.className = "mp-enh-section";
      sceneBindings.forEach((sb) => {
        const lbl = document.createElement("label");
        lbl.className = "mp-scene-wait-row";
        lbl.title = t("waitForSceneHint");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = sb.wait_for_scene !== false;
        cb.addEventListener("change", () => {
          window.StudioModules?.pushUndoSnapshot?.();
          sb.wait_for_scene = cb.checked;
          markDirty();
        });
        lbl.appendChild(cb);
        const span = document.createElement("span");
        span.textContent = `${t("waitForScene")} (Szene #${sb.scene_id || "?"})`;
        lbl.appendChild(span);
        scBox.appendChild(lbl);
      });
      enhBox.appendChild(scBox);
    }

    const encPresetSel = enhBox.querySelector("[data-encoder-preset]");
    if (encPresetSel && isEncoderCtrl) {
      encPresetSel.addEventListener("change", async (e) => {
        const pid = e.target.value;
        if (!pid) return;
        if (pid === "app_volume" && (getEffectiveProfileMode(activeProf) !== "raw_events" || !svcRunning)) {
          const ok = await promptEnableBackgroundService(
            "Das Drehgeber-Preset „App-Lautstärke“ benötigt den Laptop-Hintergrundservice. Möchtest du ihn aktivieren und dieses Profil umstellen?",
          );
          if (!ok) {
            e.target.value = curEncPreset;
            return;
          }
        }
        window.StudioModules?.pushUndoSnapshot?.();
        const others = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) !== activeProfIdx);
        const tgt = project.direct_targets?.[0]?.id || null;
        const pfx = `b_${ctrl.id}_p${activeProfIdx}`;
        let next = [];
        if (pid === "bright_color_toggle") {
          next = [
            { id: `${pfx}_cw`, trigger: "cw", action: "mode_step", target_kind: "direct_led", direct_target_id: tgt, step: 5, profile_index: activeProfIdx },
            { id: `${pfx}_ccw`, trigger: "ccw", action: "mode_step", target_kind: "direct_led", direct_target_id: tgt, step: -5, profile_index: activeProfIdx },
            { id: `${pfx}_pr`, trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: tgt, profile_index: activeProfIdx },
          ];
        } else if (pid === "bright_toggle") {
          next = [
            { id: `${pfx}_cw`, trigger: "cw", action: "step_brightness", target_kind: "direct_led", direct_target_id: tgt, step: 5, profile_index: activeProfIdx },
            { id: `${pfx}_ccw`, trigger: "ccw", action: "step_brightness", target_kind: "direct_led", direct_target_id: tgt, step: -5, profile_index: activeProfIdx },
            { id: `${pfx}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: tgt, profile_index: activeProfIdx },
          ];
        } else {
          const fnMap = {
            volume: { fn: "pc_volume", press: "mute" },
            media: { fn: "pc_media", press: "play_pause" },
            app_volume: { fn: "app_volume", press: "mute" },
            scroll: { fn: "pc_scroll", press: "none" },
          };
          const spec = fnMap[pid] || fnMap.volume;
          next = [{
            id: `${pfx}_cw`,
            trigger: "cw",
            action: "encoder_function",
            target_kind: "hid",
            profile_index: activeProfIdx,
            encoder_config: {
              fn: spec.fn,
              step: 5,
              press_action: spec.press,
              ...(spec.fn === "app_volume" ? { app_name: "Spotify" } : {}),
              ...(spec.fn === "pc_scroll" ? { scroll_mode: "arrows_ud" } : {}),
            },
          }];
        }
        ctrl.bindings = [...others, ...next];
        markDirty();
        refreshValidation();
        renderAll();
        toast("Drehgeber-Preset übernommen.");
      });
    }

    enhBox.querySelector("[data-flow-restart]").addEventListener("change", (e) => {
      window.StudioModules?.pushUndoSnapshot?.();
      project.flow_restart_mode = e.target.value;
      markDirty();
    });
    enhBox.querySelector("[data-var-scope]").addEventListener("change", (e) => {
      window.StudioModules?.pushUndoSnapshot?.();
      project.flow_variable_scope = e.target.value;
      markDirty();
    });
    enhBox.querySelector("[data-error-color]").addEventListener("input", (e) => {
      if (!project.status_leds) project.status_leds = {};
      project.status_leds.error_color = e.target.value;
      markDirty();
      refreshValidation();
      enhanceInspector();
    });
    const profColorInput = enhBox.querySelector("[data-profile-color]");
    if (profColorInput && activeProf) {
      profColorInput.addEventListener("input", (e) => {
        activeProf.color = e.target.value;
        markDirty();
        refreshValidation();
        enhanceInspector();
        renderTopbar?.();
      });
    }
    const sugBtn = enhBox.querySelector("[data-apply-suggestion]");
    if (sugBtn && activeProf) {
      sugBtn.addEventListener("click", () => {
        window.StudioModules?.pushUndoSnapshot?.();
        activeProf.color = sugBtn.dataset.applySuggestion;
        markDirty();
        refreshValidation();
        renderAll();
      });
    }
    enhBox.querySelectorAll("[data-swatch]").forEach((swBtn) => {
      swBtn.addEventListener("click", () => {
        if (!activeProf) return;
        const hex = swBtn.dataset.swatch;
        const s = checkProfileColorSafety(hex, project.status_leds?.error_color || DEFAULT_ERROR_COLOR);
        if (s.tooSimilar) {
          toast(`${t("colorLockedWarn")} (ΔE₀₀=${s.deltaE})`);
          return;
        }
        window.StudioModules?.pushUndoSnapshot?.();
        activeProf.color = hex;
        markDirty();
        refreshValidation();
        renderAll();
      });
    });
  }

  // --- Legend ⓘ Popover (replaces cluttered legend strip) ---
  function enhanceLegendPopover() {
    const legend = document.getElementById("padLegend");
    if (!legend) return;
    if (legend.querySelector("[data-legend-trigger]")) return;
    const origItems = legend.innerHTML;
    legend.innerHTML = "";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost sm mp-legend-btn";
    btn.setAttribute("data-legend-trigger", "1");
    btn.setAttribute("aria-label", t("legend"));
    btn.textContent = `ⓘ ${t("legend")}`;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const existing = document.getElementById("mpLegendPopover");
      if (existing) {
        existing.remove();
        legendOpen = false;
        return;
      }
      legendOpen = true;
      const pop = document.createElement("div");
      pop.id = "mpLegendPopover";
      pop.className = "mp-legend-popover";
      pop.innerHTML = origItems || `<span>● Taste</span><span>◎ Drehgeber</span><span>● LED-Status</span>`;
      legend.appendChild(pop);
    });
    legend.appendChild(btn);
  }

  // --- Compact Header Enhancements: Strg+K button + ⋯ More Menu (DE/EN, Density, Theme, Shortcuts, Sidebar) ---
  function renderHeaderEnhancements() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions) return;

    let cmdBtn = document.getElementById("mpCmdPaletteBtn");
    if (!cmdBtn) {
      cmdBtn = document.createElement("button");
      cmdBtn.type = "button";
      cmdBtn.id = "mpCmdPaletteBtn";
      cmdBtn.className = "ghost icon-btn mp-cmd-btn";
      cmdBtn.addEventListener("click", () => openCommandPalette());
      actions.insertBefore(cmdBtn, actions.firstChild);
    }
    cmdBtn.title = `${t("paletteTitle")} (Strg+K)`;
    cmdBtn.setAttribute("aria-label", t("paletteTitle"));
    cmdBtn.innerHTML = `⌘K`;

    let moreBtn = document.getElementById("mpMoreBtn");
    if (!moreBtn) {
      moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.id = "mpMoreBtn";
      moreBtn.className = "ghost icon-btn";
      moreBtn.textContent = "⋯";
      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const old = document.getElementById("mpMoreMenu");
        if (old) { old.remove(); moreMenuOpen = false; return; }
        moreMenuOpen = true;
        const menu = document.createElement("div");
        menu.id = "mpMoreMenu";
        menu.className = "mp-more-menu";
        menu.setAttribute("role", "menu");
        menu.innerHTML = `
          <button type="button" data-act="shortcuts">⌨ ${t("shortcutsTitle")} (?)</button>
          <button type="button" data-act="sidebar">${sidebarCollapsed ? "⇥ Navigation ausklappen" : "⇤ Navigation einklappen"}</button>
          <button type="button" data-act="density">▤ ${currentDensity === "compact" ? t("densityComfortable") : t("densityCompact")}</button>
          <button type="button" data-act="themeStyle">✨ ${currentThemeStyle === "gaming" ? t("themeStandard") : t("themeGaming")}</button>
          <button type="button" data-act="locale">🌐 ${currentLocale === "en" ? "Deutsch (DE)" : "English (EN)"}</button>
        `;
        menu.querySelector('[data-act="shortcuts"]').addEventListener("click", () => { menu.remove(); openShortcutsModal(); });
        menu.querySelector('[data-act="sidebar"]').addEventListener("click", () => {
          sidebarCollapsed = !sidebarCollapsed;
          try { localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, sidebarCollapsed ? "1" : "0"); } catch {}
          applyUiPrefs();
          menu.remove();
        });
        menu.querySelector('[data-act="density"]').addEventListener("click", () => { setDensity(currentDensity === "compact" ? "comfortable" : "compact"); menu.remove(); });
        menu.querySelector('[data-act="themeStyle"]').addEventListener("click", () => { setThemeStyle(currentThemeStyle === "gaming" ? "standard" : "gaming"); menu.remove(); });
        menu.querySelector('[data-act="locale"]').addEventListener("click", () => { setLocale(currentLocale === "en" ? "de" : "en"); menu.remove(); });
        const rect = moreBtn.getBoundingClientRect();
        menu.style.top = `${Math.round(rect.bottom + 6)}px`;
        menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
        document.body.appendChild(menu);
      });
      actions.appendChild(moreBtn);
    }
    moreBtn.title = t("moreMenu");
    moreBtn.setAttribute("aria-label", t("moreMenu"));
  }

  // --- Bottom Status Strip ---
  function updateStatusBar() {
    let bar = document.getElementById("mpStatusBar");
    if (!bar) {
      bar = document.createElement("footer");
      bar.id = "mpStatusBar";
      bar.className = "mp-status-bar";
      document.querySelector(".app-frame")?.appendChild(bar);
    }
    const ctrlCount = project?.controls?.length || 0;
    const errCount = validationState?.errors?.length || 0;
    const warnCount = validationState?.warnings?.length || 0;
    const boardName = currentBoard?.()?.name || project?.board_id || "—";
    bar.innerHTML = `
      <span class="mp-sb-item"><span class="mp-dot ${sseStatus === "live" ? "ok" : "warn"}"></span>${sseStatus === "live" ? t("liveConnected") : t("liveFallback")}</span>
      <span class="mp-sb-item">${boardName} · ${formatNumber(ctrlCount)} ${currentLocale === "en" ? "controls" : "Elemente"}</span>
      <span class="mp-sb-item">${errCount > 0 ? `⛔ ${errCount} ${t("errors")}` : warnCount > 0 ? `⚠ ${warnCount} ${t("warnings")}` : `✓ ${t("noProblems")}`}</span>
      <span class="mp-sb-item mp-sb-right">${currentLocale.toUpperCase()} · ${currentDensity === "compact" ? t("densityCompact") : t("densityComfortable")}</span>
    `;
  }

  // --- Mobile Bottom Tab Bar (<= 680px, >=44px touch targets) ---
  function renderMobileTabBar() {
    let tab = document.getElementById("mpMobileTabBar");
    if (!tab) {
      tab = document.createElement("nav");
      tab.id = "mpMobileTabBar";
      tab.className = "mp-mobile-tabbar";
      tab.setAttribute("aria-label", "Mobile Navigation");
      document.body.appendChild(tab);
    }
    const tabs = [
      { id: "editor", icon: "⌨", label: currentLocale === "en" ? "Pad" : "Pad" },
      { id: "flows", icon: "⚡", label: currentLocale === "en" ? "Flows" : "Flows" },
      { id: "leds", icon: "💡", label: "LEDs" },
      { id: "simulator", icon: "▶", label: currentLocale === "en" ? "Logs" : "Live" },
    ];
    tab.innerHTML = "";
    tabs.forEach((tb) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.innerHTML = `<span aria-hidden="true">${tb.icon}</span><small>${tb.label}</small>`;
      btn.addEventListener("click", () => {
        window.StudioModules?.switchView?.(tb.id);
        tab.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
      });
      tab.appendChild(btn);
    });
  }

  // Close popovers when clicking outside
  document.addEventListener("click", (e) => {
    if (moreMenuOpen && !e.target.closest?.("#mpMoreMenu, #mpMoreBtn")) {
      document.getElementById("mpMoreMenu")?.remove();
      moreMenuOpen = false;
    }
    if (legendOpen && !e.target.closest?.("#mpLegendPopover, [data-legend-trigger]")) {
      document.getElementById("mpLegendPopover")?.remove();
      legendOpen = false;
    }
  });

  // Track explicit save to clear local draft
  const saveBtn = document.getElementById("saveProjectBtn");
  if (saveBtn) {
    saveBtn.addEventListener("click", () => {
      if (project?.id) clearAutoDraft(project.id);
    });
  }

  // Global keyboard listener
  window.addEventListener("keydown", handleGlobalKeydown);

  // Clean up SSE on unload
  window.addEventListener("beforeunload", () => {
    if (sseSource) {
      try { sseSource.close(); } catch {}
      sseSource = null;
    }
  });

  function onRenderAll() {
    applyUiPrefs();
    renderHeaderEnhancements();
    renderModeBar();
    enhanceLegendPopover();
    enhanceValidationStrip();
    enhanceInspector();
    renderMobileTabBar();
    updateStatusBar();
    if (dirty) scheduleAutoDraftSave();
    else checkDraftBanner();
  }

  // Initial mount
  setTimeout(() => {
    applyUiPrefs();
    renderHeaderEnhancements();
    renderModeBar();
    renderMobileTabBar();
    connectSseStream();
    updateStatusBar();
  }, 80);

  window.StudioEnhancements = {
    FUNCTION_CATALOG,
    CATEGORY_META,
    onRenderAll,
    openCommandPalette,
    openFunctionPicker,
    openShortcutsModal,
    checkProfileColorSafety,
    deltaECiede2000,
    wcagContrastRatio,
    setLocale,
    setDensity,
    setThemeStyle,
    formatTime,
    formatNumber,
  };
})();
