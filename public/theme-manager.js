(function () {
  const STORAGE_KEY = "sh_theme_prefs";
  const DEFAULT_PREFS = {
    preset: "slate-teal", // "classic" | "slate-teal" | "midnight" | "system" | "custom"
    mode: "system",       // "light" | "dark" | "system"
    customAccent: "#0F766E",
    fontScale: "normal",  // "compact" | "normal" | "large"
    radius: "standard",   // "sharp" | "standard" | "soft"
    compact: false,
    reducedMotion: false,
  };

  const PRESETS = [
    {
      id: "slate-teal",
      name: "Slate + Teal",
      description: "Neue empfohlene Farbpalette mit ruhigem Schiefergrau und Petrol-Akzenten.",
      swatchesLight: ["#F3F6F8", "#FFFFFF", "#0F766E", "#14212B"],
      swatchesDark: ["#0B1217", "#111D24", "#2DD4BF", "#E8F1F3"],
    },
    {
      id: "classic",
      name: "Original Slate + Azure",
      description: "Das bisherige Smarthome-Design mit kühlem Blau im Hellmodus und Cyan im Dunkelmodus.",
      swatchesLight: ["#EFF3F8", "#FFFFFF", "#0369A1", "#0D1526"],
      swatchesDark: ["#090D14", "#111722", "#38BDF8", "#EDF2F7"],
    },
    {
      id: "midnight",
      name: "Midnight",
      description: "Besonders dunkles Design für wenig Umgebungslicht und OLED-Displays.",
      swatchesLight: ["#0D1117", "#161B22", "#38BDF8", "#F0F6FC"],
      swatchesDark: ["#05070A", "#0C1016", "#60A5FA", "#F1F5F9"],
    },
    {
      id: "system",
      name: "Systemdesign",
      description: "Übernimmt automatisch Hell- oder Dunkelmodus aus den Betriebssystem-Einstellungen.",
      swatchesLight: ["#F3F6F8", "#FFFFFF", "#0F766E", "#14212B"],
      swatchesDark: ["#0B1217", "#111D24", "#2DD4BF", "#E8F1F3"],
    },
    {
      id: "custom",
      name: "Eigene Farben",
      description: "Wähle deine persönliche Akzentfarbe mit automatischer Kontrastprüfung (WCAG 2.2 AA).",
      swatchesLight: ["#F3F6F8", "#FFFFFF", "#0F766E", "#14212B"],
      swatchesDark: ["#0B1217", "#111D24", "#2DD4BF", "#E8F1F3"],
    },
  ];

  function parseHex(hex) {
    const clean = String(hex || "").trim().replace(/^#/, "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
      hex: "#" + full.toLowerCase(),
    };
  }

  function relLum(rgb) {
    const ch = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * ch(rgb.r) + 0.7152 * ch(rgb.g) + 0.0722 * ch(rgb.b);
  }

  function contrastRatio(hexA, hexB) {
    const a = parseHex(hexA);
    const b = parseHex(hexB);
    if (!a || !b) return 1;
    const la = relLum(a);
    const lb = relLum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function darkenHex(hex, factor) {
    const p = parseHex(hex);
    if (!p) return hex;
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    const r = clamp(p.r * (1 - factor));
    const g = clamp(p.g * (1 - factor));
    const b = clamp(p.b * (1 - factor));
    return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  function lightenHex(hex, factor) {
    const p = parseHex(hex);
    if (!p) return hex;
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    const r = clamp(p.r + (255 - p.r) * factor);
    const g = clamp(p.g + (255 - p.g) * factor);
    const b = clamp(p.b + (255 - p.b) * factor);
    return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
  }

  function loadPrefs() {
    let prefs = { ...DEFAULT_PREFS };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (PRESETS.some((p) => p.id === parsed.preset)) prefs.preset = parsed.preset;
          if (parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system") prefs.mode = parsed.mode;
          if (parseHex(parsed.customAccent)) prefs.customAccent = parseHex(parsed.customAccent).hex;
          if (["compact", "normal", "large"].includes(parsed.fontScale)) prefs.fontScale = parsed.fontScale;
          if (["sharp", "standard", "soft"].includes(parsed.radius)) prefs.radius = parsed.radius;
          prefs.compact = Boolean(parsed.compact);
          prefs.reducedMotion = Boolean(parsed.reducedMotion);
        }
      } else {
        const legacy = localStorage.getItem("theme");
        if (legacy === "light" || legacy === "dark") prefs.mode = legacy;
      }
    } catch {
      // ignore storage errors
    }
    return prefs;
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      localStorage.setItem("theme", resolveMode(prefs));
    } catch {
      // ignore storage errors
    }
  }

  function resolveMode(prefs) {
    if (prefs.preset === "midnight") return "dark";
    if (prefs.preset === "system") {
      return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    if (prefs.mode === "light" || prefs.mode === "dark") return prefs.mode;
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyPrefs(prefsInput, persist = false) {
    const prefs = { ...DEFAULT_PREFS, ...(prefsInput || loadPrefs()) };
    const root = document.documentElement;
    const mode = resolveMode(prefs);
    const effectivePalette = prefs.preset === "system" ? "slate-teal" : prefs.preset;

    root.dataset.theme = mode;
    root.dataset.palette = effectivePalette;
    root.dataset.fontScale = prefs.fontScale;
    root.dataset.radius = prefs.radius;
    root.dataset.compact = prefs.compact ? "1" : "0";
    root.dataset.reducedMotion = prefs.reducedMotion ? "1" : "0";

    if (effectivePalette === "custom") {
      const base = parseHex(prefs.customAccent) || parseHex(DEFAULT_PREFS.customAccent);
      const isDark = mode === "dark";
      const bgHex = isDark ? "#0B1217" : "#F3F6F8";
      const acc = isDark && contrastRatio(base.hex, bgHex) < 4.5 ? lightenHex(base.hex, 0.35) : base.hex;
      const hover = isDark ? lightenHex(acc, 0.14) : darkenHex(acc, 0.16);
      const accRgb = parseHex(acc) || base;
      const onWhite = contrastRatio(acc, "#FFFFFF");
      const onDark = contrastRatio(acc, "#0B1217");
      const accInk = onDark >= onWhite ? "#0B1217" : "#FFFFFF";
      root.style.setProperty("--acc", acc);
      root.style.setProperty("--acc-hover", hover);
      root.style.setProperty("--acc-soft", `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, ${isDark ? 0.16 : 0.12})`);
      root.style.setProperty("--accink", accInk);
    } else {
      root.style.removeProperty("--acc");
      root.style.removeProperty("--acc-hover");
      root.style.removeProperty("--acc-soft");
      root.style.removeProperty("--accink");
    }

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute(
        "content",
        mode === "dark"
          ? effectivePalette === "midnight"
            ? "#05070A"
            : effectivePalette === "classic"
              ? "#090D14"
              : "#0B1217"
          : effectivePalette === "classic"
            ? "#EFF3F8"
            : "#F3F6F8",
      );
    }

    if (persist) savePrefs(prefs);
    try {
      window.dispatchEvent(new CustomEvent("sh:themechange", { detail: prefs }));
    } catch {
      // ignore
    }
    return prefs;
  }

  // Apply immediately on script load
  const initialPrefs = applyPrefs(loadPrefs(), false);

  // Follow OS scheme changes when mode or preset is "system"
  try {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener?.("change", () => {
      const p = loadPrefs();
      if (p.preset === "system" || p.mode === "system") {
        applyPrefs(p, false);
        window.dispatchEvent(new CustomEvent("sh:themechange", { detail: p }));
      }
    });
  } catch {
    // ignore
  }

  function renderAppearancePanel(body, ctx) {
    const { h, setChildren, svgIcon, toast, announce } = ctx;
    let draft = loadPrefs();

    const previewHost = h("div", { class: "theme-live-preview", "aria-label": "Live-Vorschau des gewählten Designs" });
    const contrastBox = h("div", { class: "small muted" });

    function updatePreview() {
      const mode = resolveMode(draft);
      const isDark = mode === "dark";
      const accentInput = draft.preset === "custom" ? draft.customAccent : draft.preset === "classic" ? (isDark ? "#38BDF8" : "#0369A1") : draft.preset === "midnight" ? "#60A5FA" : isDark ? "#2DD4BF" : "#0F766E";
      const surfBg = draft.preset === "midnight" ? "#0C1016" : isDark ? (draft.preset === "classic" ? "#111722" : "#111D24") : "#FFFFFF";
      const inkCol = isDark ? "#E8F1F3" : "#14212B";
      const ratioInk = contrastRatio(inkCol, surfBg).toFixed(1);
      const ratioBtn = Math.max(contrastRatio(accentInput, "#FFFFFF"), contrastRatio(accentInput, "#0B1217")).toFixed(1);
      const okTxt = Number(ratioInk) >= 4.5 && Number(ratioBtn) >= 4.5 ? "WCAG 2.2 AA erfüllt" : "Kontrast beachten";

      contrastBox.textContent = `Textkontrast: ${ratioInk}:1 · Akzent-Button: ${ratioBtn}:1 · ${okTxt}`;

      setChildren(
        previewHost,
        h(
          "div",
          { class: "theme-preview-card" },
          h(
            "div",
            { class: "theme-preview-head" },
            h("strong", {}, "Live-Vorschau"),
            h("span", { class: "small muted" }, `${PRESETS.find((p) => p.id === draft.preset)?.name || draft.preset} · ${isDark ? "Dunkelmodus" : "Hellmodus"}`),
          ),
          h(
            "div",
            { class: "theme-preview-body" },
            h("div", { class: "theme-preview-kpi" }, h("span", { class: "small muted" }, "Wohnzimmer"), h("strong", {}, "21,4 °C")),
            h("div", { class: "theme-preview-status-row" },
              h("span", { class: "meta-ok" }, svgIcon("check", 14), "Online"),
              h("span", { class: "meta-amber" }, svgIcon("warn", 14), "Warnung"),
              h("span", { class: "meta-warn" }, svgIcon("alert", 14), "Fehler"),
              h("span", { class: "meta-info" }, svgIcon("info", 14), "Info"),
            ),
            h(
              "div",
              { class: "btns" },
              h("button", { type: "button", class: "primary sm", tabindex: "-1" }, "Primäre Aktion"),
              h("button", { type: "button", class: "sm", tabindex: "-1" }, "Sekundär"),
              h("button", { type: "button", class: "danger sm", tabindex: "-1" }, "Löschen"),
            ),
          ),
        ),
      );
    }

    function applyAndSync(msg) {
      applyPrefs(draft, true);
      ctx.syncThemeButtons?.();
      updatePreview();
      if (msg) {
        toast?.(msg, "success");
        announce?.(msg);
      }
      render();
    }

    function render() {
      const modeBtns = [
        ["light", "Hellmodus", "sun"],
        ["dark", "Dunkelmodus", "moon"],
        ["system", "System", "sliders"],
      ].map(([val, lbl, ico]) =>
        h(
          "button",
          {
            type: "button",
            class: "sm seg-btn" + (draft.mode === val ? " is-active" : ""),
            "aria-pressed": String(draft.mode === val),
            disabled: draft.preset === "midnight" || draft.preset === "system",
            onclick: () => {
              draft.mode = val;
              applyAndSync(`Ansicht auf ${lbl} umgestellt.`);
            },
          },
          svgIcon(ico, 14),
          lbl,
        ),
      );

      const accentPicker = h("input", {
        type: "color",
        value: draft.customAccent,
        "aria-label": "Eigene Akzentfarbe wählen",
        oninput: (e) => {
          draft.customAccent = e.target.value;
          draft.preset = "custom";
          applyPrefs(draft, true);
          ctx.syncThemeButtons?.();
          updatePreview();
        },
        onchange: () => {
          toast?.("Eigene Akzentfarbe gespeichert.", "success");
          render();
        },
      });

      const presetCards = PRESETS.map((p) => {
        const isActive = draft.preset === p.id;
        const swatches = resolveMode({ ...draft, preset: p.id }) === "dark" ? p.swatchesDark : p.swatchesLight;
        return h(
          "button",
          {
            type: "button",
            class: "theme-preset-card" + (isActive ? " is-active" : ""),
            "aria-pressed": String(isActive),
            onclick: () => {
              draft.preset = p.id;
              if (p.id === "midnight") draft.mode = "dark";
              applyAndSync(`Theme „${p.name}“ aktiviert.`);
            },
          },
          h(
            "div",
            { class: "theme-swatch-row", "aria-hidden": "true" },
            swatches.map((hex) => h("span", { class: "theme-swatch", style: `background:${hex}` })),
          ),
          h("div", { class: "theme-preset-title" }, p.name, isActive ? h("span", { class: "meta-ok small" }, svgIcon("check", 13), "Aktiv") : null),
          h("div", { class: "small muted", style: "text-align:left" }, p.description),
        );
      });

      const fontSel = h(
        "select",
        {
          "aria-label": "Schriftgröße",
          onchange: (e) => {
            draft.fontScale = e.target.value;
            applyAndSync("Schriftgröße aktualisiert.");
          },
        },
        [
          ["compact", "Kompakt (14 px)"],
          ["normal", "Standard (15 px)"],
          ["large", "Groß (16,5 px)"],
        ].map(([v, l]) => h("option", { value: v, selected: draft.fontScale === v }, l)),
      );

      const radiusSel = h(
        "select",
        {
          "aria-label": "Kartenradius",
          onchange: (e) => {
            draft.radius = e.target.value;
            applyAndSync("Eckenradius aktualisiert.");
          },
        },
        [
          ["sharp", "Kantig (4 px / 6 px)"],
          ["standard", "Standard (8 px / 12 px)"],
          ["soft", "Weich (12 px / 16 px)"],
        ].map(([v, l]) => h("option", { value: v, selected: draft.radius === v }, l)),
      );

      const compactChk = h("input", {
        type: "checkbox",
        checked: draft.compact,
        onchange: (e) => {
          draft.compact = e.target.checked;
          applyAndSync(draft.compact ? "Kompaktmodus aktiviert." : "Kompaktmodus deaktiviert.");
        },
      });

      const motionChk = h("input", {
        type: "checkbox",
        checked: draft.reducedMotion,
        onchange: (e) => {
          draft.reducedMotion = e.target.checked;
          applyAndSync(draft.reducedMotion ? "Animationen reduziert." : "Animationen aktiviert.");
        },
      });

      updatePreview();

      setChildren(
        body,
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Farbdesign & Themes"),
          h("p", { class: "small muted" }, "Alle Änderungen werden sofort live angewendet und dauerhaft im Browser gespeichert."),
          h("div", { class: "theme-preset-grid" }, presetCards),
          h(
            "div",
            { class: "theme-controls-grid" },
            h(
              "div",
              { class: "field-group" },
              h("span", { class: "small", style: "font-weight:600" }, "Modus"),
              h("div", { class: "seg-group", role: "group", "aria-label": "Hell- oder Dunkelmodus" }, modeBtns),
            ),
            h(
              "div",
              { class: "field-group" },
              h("label", {}, "Eigene Akzentfarbe"),
              h(
                "div",
                { class: "inline", style: "align-items:center" },
                accentPicker,
                h("span", { class: "mono small" }, draft.customAccent.toUpperCase()),
              ),
            ),
          ),
          contrastBox,
          previewHost,
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Lesbarkeit & Abstände"),
          h(
            "div",
            { class: "cfg-grid" },
            h("label", {}, "Schriftgröße", fontSel),
            h("label", {}, "Kartenradius", radiusSel),
          ),
          h(
            "div",
            { class: "inline", style: "flex-wrap:wrap;gap:16px" },
            h("label", { class: "check" }, compactChk, "Kompaktmodus (engere Abstände)"),
            h("label", { class: "check" }, motionChk, "Bewegungen & Animationen reduzieren"),
          ),
          h(
            "div",
            { class: "btns", style: "margin-top:8px" },
            h(
              "button",
              {
                type: "button",
                onclick: () => {
                  draft = { ...DEFAULT_PREFS };
                  applyAndSync("Standardfarben und Darstellung wiederhergestellt.");
                },
              },
              svgIcon("refresh", 14),
              "Standardfarben wiederherstellen",
            ),
          ),
        ),
      );
    }

    render();
  }

  window.SHTheme = {
    DEFAULT_PREFS,
    PRESETS,
    loadPrefs,
    savePrefs,
    applyPrefs,
    resolveMode,
    contrastRatio,
    toggleMode: () => {
      const p = loadPrefs();
      const cur = resolveMode(p);
      const nextMode = cur === "dark" ? "light" : "dark";
      const next = {
        ...p,
        preset: p.preset === "midnight" ? "slate-teal" : p.preset === "system" ? "slate-teal" : p.preset,
        mode: nextMode,
      };
      applyPrefs(next, true);
      return nextMode;
    },
    isDark: () => document.documentElement.dataset.theme === "dark",
    renderAppearancePanel,
    initialPrefs,
  };
})();
