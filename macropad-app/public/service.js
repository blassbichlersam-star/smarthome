(() => {
  "use strict";

  const THEME_KEY = "macropad_studio_theme";
  const DEFAULT_ENCODER_PRESETS = [
    {
      id: "bright_color_toggle",
      label: "Helligkeit ↔ Farbe wechseln",
      description: "Drücken wechselt Modus · Drehen ändert Helligkeit oder Farbe",
      group: "led",
      requiresService: false,
    },
    {
      id: "bright_toggle",
      label: "Helligkeit & An/Aus",
      description: "Drücken schaltet LED um · Drehen regelt Helligkeit",
      group: "led",
      requiresService: false,
    },
    {
      id: "volume",
      label: "PC-Lautstärke (+ / − / Stumm)",
      description: "Drehen ändert Lautstärke · Drücken schaltet stumm",
      group: "pc",
      requiresService: false,
    },
    {
      id: "media",
      label: "Mediensteuerung",
      description: "Drehen: Nächster/Zurück · Drücken: Play/Pause",
      group: "pc",
      requiresService: false,
    },
    {
      id: "app_volume",
      label: "App-Lautstärke (z. B. Spotify)",
      description: "Steuert nur eine bestimmte App über den Hintergrundservice",
      group: "service",
      requiresService: true,
    },
    {
      id: "scroll",
      label: "Scrollen (Hoch / Runter)",
      description: "Sendet Scroll- bzw. Pfeiltasten an das aktive Fenster",
      group: "pc",
      requiresService: false,
    },
  ];

  const ACTION_OPTIONS = [
    {
      group: "Tastatur & Medien",
      items: [
        ["none", "Keine Aktion"],
        ["hotkey", "Tastenkombination (Hotkey)"],
        ["media", "Mediensteuerung (Play/Pause/Nächster)"],
        ["text", "Text einfügen"],
      ],
    },
    {
      group: "LED & SmartHome",
      items: [
        ["toggle", "LED / Gerät An/Aus"],
        ["set_color", "LED-Farbe setzen"],
        ["step_brightness", "Helligkeit ändern (±)"],
        ["scene", "SmartHome-Szene starten"],
      ],
    },
    {
      group: "Hintergrundservice (PC & Apps)",
      items: [
        ["app_volume", "App-Lautstärke (benötigt Service)"],
        ["program", "Programm / URL öffnen (benötigt Service)"],
      ],
    },
    {
      group: "Profile",
      items: [["next_profile", "Nächstes Profil"]],
    },
  ];

  const SERVICE_REQUIRED_ACTIONS = new Set(["app_volume", "program", "open_app", "system_action"]);

  const state = {
    projects: [],
    project: null,
    selectedControlId: null,
    serviceRunning: true,
    serverTransferEnabled: true,
    encoderPresets: DEFAULT_ENCODER_PRESETS,
    knownApps: ["Spotify", "Discord", "Chrome", "Firefox", "VLC", "Teams"],
    dirty: false,
    saving: false,
    modalResolver: null,
  };

  const $ = (sel) => document.querySelector(sel);

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = String(v);
      else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const c of list) {
      if (c === null || c === undefined || c === false) continue;
      if (typeof c === "string" || typeof c === "number") {
        node.appendChild(document.createTextNode(String(c)));
      } else {
        node.appendChild(c);
      }
    }
    return node;
  }

  function applyTheme(theme) {
    const next = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore storage errors
    }
  }

  function initTheme() {
    let saved = "";
    try {
      saved = localStorage.getItem(THEME_KEY) || "";
    } catch {
      saved = "";
    }
    if (saved === "dark" || saved === "light") {
      applyTheme(saved);
    } else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
      applyTheme("dark");
    } else {
      applyTheme("light");
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const t = $("#svcToast");
    if (!t) return;
    t.textContent = String(msg || "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.hidden = true;
    }, 2800);
  }

  async function api(url, method = "GET", body) {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.message || `HTTP ${res.status}`);
    return data;
  }

  function activeProfileIndex() {
    const p = state.project;
    if (!p) return 0;
    const len = Array.isArray(p.profiles) ? p.profiles.length : 1;
    const idx = Number(p.active_profile) || 0;
    return Math.max(0, Math.min(len - 1, idx));
  }

  function activeProfile() {
    const p = state.project;
    if (!p || !Array.isArray(p.profiles)) return null;
    return p.profiles[activeProfileIndex()] || p.profiles[0] || null;
  }

  function effectiveProfileMode(prof) {
    if (!prof) return state.project?.execution_mode === "raw_events" ? "raw_events" : "mcu_local";
    if (
      prof.execution_mode === "mcu_local" ||
      prof.execution_mode === "server_direct" ||
      prof.execution_mode === "raw_events"
    ) {
      return prof.execution_mode;
    }
    if (state.project?.execution_mode === "raw_events") return "raw_events";
    return prof.mode === "macro" ? "raw_events" : "mcu_local";
  }

  function modeDescription(mode) {
    if (mode === "server_direct") {
      return "Dieses Profil spricht direkt mit dem SmartHome-Server (ideal für reine LED-Steuerung ohne Laptop-Service).";
    }
    if (mode === "raw_events") {
      return "Dieses Profil läuft live über den Hintergrundservice – neue Belegungen wirken sofort ohne Neu-Flashen.";
    }
    return "Option 1: Läuft direkt/hardcoded auf dem Microcontroller. Der Hintergrundservice wird nur bei PC-/App-Funktionen angefragt.";
  }

  function shortModeLabel(mode) {
    if (mode === "server_direct") return "Direkt zum Server";
    if (mode === "raw_events") return "Hintergrundservice";
    return "Fest / MCU";
  }

  function setDirty(flag) {
    state.dirty = Boolean(flag);
    const label = $("#svcSaveState");
    const discard = $("#svcDiscardBtn");
    if (label) {
      if (state.dirty) {
        label.textContent = "● Ungespeicherte Änderungen";
        label.classList.add("dirty");
      } else {
        label.textContent = state.serviceRunning ? "✓ Im Service aktiv" : "Gespeichert · Service pausiert";
        label.classList.remove("dirty");
      }
    }
    if (discard) discard.hidden = !state.dirty;
  }

  function askEnableService(reasonText) {
    return new Promise((resolve) => {
      const root = $("#svcModalRoot");
      const desc = $("#svcModalDesc");
      const acceptBtn = $("#svcModalAccept");
      const declineBtn = $("#svcModalDecline");
      if (!root || !desc || !acceptBtn || !declineBtn) {
        resolve(false);
        return;
      }
      desc.textContent =
        reasonText ||
        "Diese Funktion benötigt den Laptop-Hintergrundservice. Möchtest du ihn aktivieren und dieses Profil umstellen?";
      root.hidden = false;
      acceptBtn.focus();

      const cleanup = (answer) => {
        root.hidden = true;
        acceptBtn.removeEventListener("click", onAccept);
        declineBtn.removeEventListener("click", onDecline);
        document.removeEventListener("keydown", onKey);
        resolve(answer);
      };
      const onAccept = async () => {
        try {
          const st = await api("/api/service/start", "POST");
          state.serviceRunning = Boolean(st?.running ?? true);
          const prof = activeProfile();
          if (prof) {
            prof.execution_mode = "raw_events";
            prof.hardcoded = false;
          }
          renderHeader();
          setDirty(true);
          cleanup(true);
        } catch (err) {
          showToast(err.message || "Service konnte nicht gestartet werden.");
          cleanup(false);
        }
      };
      const onDecline = () => cleanup(false);
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onDecline();
        }
      };
      acceptBtn.addEventListener("click", onAccept);
      declineBtn.addEventListener("click", onDecline);
      document.addEventListener("keydown", onKey);
    });
  }

  async function ensureServiceIfNeeded(action, encoderFn) {
    const needsSvc =
      SERVICE_REQUIRED_ACTIONS.has(String(action || "")) ||
      String(encoderFn || "") === "app_volume";
    if (!needsSvc) return true;
    const prof = activeProfile();
    const mode = effectiveProfileMode(prof);
    if (mode === "raw_events" && state.serviceRunning) return true;
    const reason =
      mode !== "raw_events"
        ? `Diese Funktion benötigt den Laptop-Hintergrundservice. Dieses Profil nutzt aktuell „${shortModeLabel(mode)}“. Möchtest du den Service einschalten und dieses Profil auf „Hintergrundservice“ umstellen?`
        : "Diese Funktion benötigt den Laptop-Hintergrundservice, der aktuell pausiert ist. Möchtest du ihn jetzt starten?";
    return askEnableService(reason);
  }

  function detectEncoderPreset(ctrl, profIdx) {
    const list = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) === profIdx);
    if (!list.length) return "custom";
    const encFn = list.find((b) => b.action === "encoder_function")?.encoder_config?.fn;
    if (encFn === "pc_volume") return "volume";
    if (encFn === "pc_media") return "media";
    if (encFn === "app_volume") return "app_volume";
    if (encFn === "pc_scroll") return "scroll";
    if (list.some((b) => b.action === "mode_step") && list.some((b) => b.action === "cycle_mode")) {
      return "bright_color_toggle";
    }
    if (list.some((b) => b.action === "step_brightness") && list.some((b) => b.action === "toggle")) {
      return "bright_toggle";
    }
    return "custom";
  }

  function applyEncoderPreset(ctrl, profIdx, presetId) {
    const others = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) !== profIdx);
    const defaultTgt = state.project?.direct_targets?.[0]?.id || null;
    const prefix = `b_${ctrl.id}_p${profIdx}`;
    const existingCfg = (ctrl.bindings || []).find(
      (b) => (b.profile_index ?? 0) === profIdx && b.action === "encoder_function",
    )?.encoder_config;
    const step = Math.max(1, Math.min(25, Number(existingCfg?.step) || 5));
    const appName = existingCfg?.app_name || "Spotify";

    let next = [];
    if (presetId === "bright_color_toggle") {
      next = [
        { id: `${prefix}_cw`, trigger: "cw", action: "mode_step", target_kind: "direct_led", direct_target_id: defaultTgt, step, profile_index: profIdx },
        { id: `${prefix}_ccw`, trigger: "ccw", action: "mode_step", target_kind: "direct_led", direct_target_id: defaultTgt, step: -step, profile_index: profIdx },
        { id: `${prefix}_pr`, trigger: "enc_press", action: "cycle_mode", modes: ["brightness", "hue"], target_kind: "direct_led", direct_target_id: defaultTgt, profile_index: profIdx },
      ];
    } else if (presetId === "bright_toggle") {
      next = [
        { id: `${prefix}_cw`, trigger: "cw", action: "step_brightness", target_kind: "direct_led", direct_target_id: defaultTgt, step, profile_index: profIdx },
        { id: `${prefix}_ccw`, trigger: "ccw", action: "step_brightness", target_kind: "direct_led", direct_target_id: defaultTgt, step: -step, profile_index: profIdx },
        { id: `${prefix}_pr`, trigger: "enc_press", action: "toggle", target_kind: "direct_led", direct_target_id: defaultTgt, profile_index: profIdx },
      ];
    } else {
      const map = {
        volume: { fn: "pc_volume", press: "mute" },
        media: { fn: "pc_media", press: "play_pause" },
        app_volume: { fn: "app_volume", press: "mute" },
        scroll: { fn: "pc_scroll", press: "none" },
      };
      const spec = map[presetId] || map.volume;
      next = [
        {
          id: `${prefix}_cw`,
          trigger: "cw",
          action: "encoder_function",
          target_kind: "hid",
          profile_index: profIdx,
          encoder_config: {
            fn: spec.fn,
            step,
            press_action: spec.press,
            ...(spec.fn === "app_volume" ? { app_name: appName } : {}),
            ...(spec.fn === "pc_scroll" ? { scroll_mode: "arrows_ud" } : {}),
          },
        },
      ];
    }
    ctrl.bindings = [...others, ...next];
  }

  function primaryBindingFor(ctrl, profIdx) {
    const list = (ctrl.bindings || []).filter((b) => (b.profile_index ?? 0) === profIdx);
    return list.find((b) => b.trigger === "click") || list[0] || null;
  }

  function summarizeControl(ctrl, profIdx) {
    if (ctrl.kind === "encoder") {
      const pid = detectEncoderPreset(ctrl, profIdx);
      const found = state.encoderPresets.find((p) => p.id === pid);
      if (found) {
        if (pid === "app_volume") {
          const b = (ctrl.bindings || []).find(
            (x) => (x.profile_index ?? 0) === profIdx && x.action === "encoder_function",
          );
          return b?.encoder_config?.app_name ? `App: ${b.encoder_config.app_name}` : found.label;
        }
        return found.label;
      }
      return "Benutzerdefiniert";
    }
    const b = primaryBindingFor(ctrl, profIdx);
    if (!b || b.action === "none") return "Nicht belegt";
    if (b.action === "hotkey") return (b.keys || []).join("+") || "Hotkey";
    if (b.action === "media") return `Medien: ${b.media_command || "play_pause"}`;
    if (b.action === "text") return b.text ? `Text: ${b.text.slice(0, 18)}` : "Text einfügen";
    if (b.action === "toggle") return "LED An/Aus";
    if (b.action === "set_color") return `Farbe ${b.color || "#0284c7"}`;
    if (b.action === "step_brightness") return `Helligkeit ${Number(b.step) >= 0 ? "+" : ""}${b.step || 10}%`;
    if (b.action === "scene") return `Szene #${b.scene_id || 1}`;
    if (b.action === "app_volume") return `${b.app_name || "App"} ${Number(b.volume_delta) >= 0 ? "+" : ""}${b.volume_delta ?? 5}%`;
    if (b.action === "program") return `Start: ${b.program_preset || "Programm"}`;
    if (b.action === "next_profile") return "Nächstes Profil";
    return b.action;
  }

  function renderHeader() {
    const toggle = $("#svcToggleBtn");
    const sub = $("#svcSubtitle");
    if (toggle) {
      toggle.setAttribute("aria-pressed", state.serviceRunning ? "true" : "false");
      toggle.textContent = state.serviceRunning ? "Service aktiv" : "Service pausiert";
    }
    if (sub && state.project) {
      sub.textContent = `${state.project.name || "Macropad"} · ${state.project.controls?.length || 0} Elemente`;
    }
    const transferToggle = $("#svcServerTransferToggle");
    if (transferToggle) {
      transferToggle.checked = state.serverTransferEnabled !== false;
    }
  }

  function renderProjectSelector() {
    const row = $("#svcProjectRow");
    const sel = $("#svcProjectSelect");
    if (!row || !sel) return;
    if (state.projects.length <= 1) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    sel.innerHTML = "";
    state.projects.forEach((p) => {
      const opt = el("option", { value: p.id, text: p.name || p.id });
      if (state.project?.id === p.id) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function renderProfiles() {
    const tabs = $("#svcProfileTabs");
    const modeSel = $("#svcProfileModeSelect");
    const modeHint = $("#svcModeHint");
    const modeNote = $("#svcProfileModeNote");
    if (!tabs || !state.project) return;

    const profIdx = activeProfileIndex();
    tabs.innerHTML = "";
    (state.project.profiles || []).forEach((prof, idx) => {
      const active = idx === profIdx;
      const btn = el(
        "button",
        {
          type: "button",
          role: "tab",
          class: "svc-profile-tab",
          "aria-selected": active ? "true" : "false",
          onclick: () => {
            state.project.active_profile = idx;
            renderAll();
          },
        },
        [
          el("span", { class: "svc-profile-swatch", style: `background:${prof.color || "#0284c7"}` }),
          el("span", { class: "svc-profile-tab-label", text: prof.name || `Profil ${idx + 1}` }),
        ],
      );
      tabs.appendChild(btn);
    });

    const cur = activeProfile();
    const effMode = effectiveProfileMode(cur);
    if (modeSel) modeSel.value = effMode;
    if (modeHint) modeHint.textContent = shortModeLabel(effMode);
    if (modeNote) modeNote.textContent = modeDescription(effMode);
  }

  function renderPadGrid() {
    const grid = $("#svcPadGrid");
    if (!grid || !state.project) return;
    const cols = Math.max(1, Math.min(6, Number(state.project.cols) || 3));
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    grid.innerHTML = "";

    const profIdx = activeProfileIndex();
    const controls = [...(state.project.controls || [])].sort(
      (a, b) => (Number(a.row) || 0) - (Number(b.row) || 0) || (Number(a.col) || 0) - (Number(b.col) || 0),
    );
    if (!controls.some((c) => c.id === state.selectedControlId) && controls[0]) {
      state.selectedControlId = controls[0].id;
    }

    controls.forEach((ctrl) => {
      const isEnc = ctrl.kind === "encoder";
      const isSelected = ctrl.id === state.selectedControlId;
      const btn = el(
        "button",
        {
          type: "button",
          class: `svc-key${isEnc ? " is-encoder" : ""}${isSelected ? " selected" : ""}`,
          "aria-label": `${ctrl.label || ctrl.id}: ${summarizeControl(ctrl, profIdx)}`,
          "aria-pressed": isSelected ? "true" : "false",
          onclick: () => {
            state.selectedControlId = ctrl.id;
            renderPadGrid();
            renderEditor();
          },
        },
        [
          el("div", { class: "svc-key-top" }, [
            el("span", { class: "svc-key-label", text: ctrl.label || ctrl.id }),
          ]),
          el("span", { class: "svc-key-sub", text: summarizeControl(ctrl, profIdx) }),
        ],
      );
      grid.appendChild(btn);
    });
  }

  function renderEncoderEditor(body, ctrl, profIdx) {
    const currentPreset = detectEncoderPreset(ctrl, profIdx);
    const encBinding = (ctrl.bindings || []).find(
      (b) => (b.profile_index ?? 0) === profIdx && b.action === "encoder_function",
    );
    const currentStep = Number(encBinding?.encoder_config?.step || (ctrl.bindings || [])[0]?.step || 5);
    const currentApp = encBinding?.encoder_config?.app_name || "Spotify";

    const list = el("div", { class: "svc-preset-list", role: "group", "aria-label": "Drehgeber-Presets" });
    state.encoderPresets.forEach((preset) => {
      const btn = el(
        "button",
        {
          type: "button",
          class: `svc-preset-btn${currentPreset === preset.id ? " active" : ""}`,
          "aria-pressed": currentPreset === preset.id ? "true" : "false",
          onclick: async () => {
            if (preset.requiresService) {
              const ok = await ensureServiceIfNeeded("encoder_function", "app_volume");
              if (!ok) return;
            }
            applyEncoderPreset(ctrl, profIdx, preset.id);
            setDirty(true);
            renderProfiles();
            renderPadGrid();
            renderEditor();
          },
        },
        [
          el("span", { class: "svc-preset-title", text: preset.label }),
          el("span", { class: "svc-preset-desc", text: preset.description }),
        ],
      );
      list.appendChild(btn);
    });

    body.appendChild(
      el("div", { class: "svc-field" }, [el("span", { text: "Drehgeber-Preset" }), list]),
    );

    const extraRow = el("div", { class: "svc-grid-2" });
    const stepInput = el("input", {
      type: "number",
      min: "1",
      max: "25",
      value: String(Math.abs(currentStep) || 5),
      oninput: (e) => {
        const val = Math.max(1, Math.min(25, Number(e.target.value) || 5));
        (ctrl.bindings || []).forEach((b) => {
          if ((b.profile_index ?? 0) !== profIdx) return;
          if (b.encoder_config) b.encoder_config.step = val;
          if (typeof b.step === "number") b.step = b.step < 0 ? -val : val;
        });
        setDirty(true);
      },
    });
    extraRow.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Schrittweite" }), stepInput]));

    if (currentPreset === "app_volume") {
      const appInput = el("input", {
        type: "text",
        value: currentApp,
        list: "svcKnownApps",
        placeholder: "z. B. Spotify",
        oninput: (e) => {
          const val = String(e.target.value || "").trim() || "Spotify";
          (ctrl.bindings || []).forEach((b) => {
            if ((b.profile_index ?? 0) === profIdx && b.encoder_config) {
              b.encoder_config.app_name = val;
            }
          });
          setDirty(true);
          renderPadGrid();
        },
      });
      const datalist = el("datalist", { id: "svcKnownApps" });
      state.knownApps.forEach((a) => datalist.appendChild(el("option", { value: a })));
      extraRow.appendChild(
        el("label", { class: "svc-field" }, [el("span", { text: "Ziel-App" }), appInput, datalist]),
      );
    }

    body.appendChild(extraRow);
  }

  function ensurePrimaryBinding(ctrl, profIdx) {
    if (!Array.isArray(ctrl.bindings)) ctrl.bindings = [];
    let b = primaryBindingFor(ctrl, profIdx);
    if (!b) {
      b = {
        id: `b_${ctrl.id}_p${profIdx}_${Date.now().toString(36)}`,
        trigger: "click",
        action: "hotkey",
        target_kind: "hid",
        keys: ["Ctrl", "C"],
        profile_index: profIdx,
      };
      ctrl.bindings.push(b);
    }
    return b;
  }

  function renderKeyEditor(body, ctrl, profIdx) {
    const b = primaryBindingFor(ctrl, profIdx);
    const currentAction = b?.action || "none";

    const selectEl = el("select", { "aria-label": "Funktion der Taste" });
    ACTION_OPTIONS.forEach((grp) => {
      const og = el("optgroup", { label: grp.group });
      grp.items.forEach(([val, lbl]) => {
        const opt = el("option", { value: val, text: lbl });
        if (val === currentAction) opt.selected = true;
        og.appendChild(opt);
      });
      selectEl.appendChild(og);
    });

    selectEl.addEventListener("change", async (e) => {
      const nextAct = e.target.value;
      if (SERVICE_REQUIRED_ACTIONS.has(nextAct)) {
        const ok = await ensureServiceIfNeeded(nextAct, null);
        if (!ok) {
          selectEl.value = currentAction;
          return;
        }
      }
      if (nextAct === "none") {
        ctrl.bindings = (ctrl.bindings || []).filter((x) => (x.profile_index ?? 0) !== profIdx);
      } else {
        const target = ensurePrimaryBinding(ctrl, profIdx);
        target.action = nextAct;
        target.trigger = "click";
        if (nextAct === "hotkey") {
          target.target_kind = "hid";
          if (!Array.isArray(target.keys) || !target.keys.length) target.keys = ["Ctrl", "C"];
        } else if (nextAct === "media") {
          target.target_kind = "hid";
          target.media_command = target.media_command || "play_pause";
        } else if (nextAct === "text") {
          target.target_kind = "hid";
          target.text = target.text || "";
        } else if (["toggle", "set_color", "step_brightness"].includes(nextAct)) {
          target.target_kind = "direct_led";
          target.direct_target_id = target.direct_target_id || state.project?.direct_targets?.[0]?.id || null;
          if (nextAct === "set_color") target.color = target.color || "#0284c7";
          if (nextAct === "step_brightness") target.step = Number(target.step) || 10;
        } else if (nextAct === "scene") {
          target.target_kind = "smarthome";
          target.scene_id = Number(target.scene_id) || 1;
        } else if (nextAct === "app_volume") {
          target.target_kind = "hid";
          target.app_name = target.app_name || "Spotify";
          target.volume_delta = Number(target.volume_delta) || 5;
        } else if (nextAct === "program") {
          target.target_kind = "hid";
          target.program_preset = target.program_preset || "calculator";
        }
      }
      setDirty(true);
      renderProfiles();
      renderPadGrid();
      renderEditor();
    });

    body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Funktion" }), selectEl]));

    if (!b || currentAction === "none") return;

    if (currentAction === "hotkey") {
      const inp = el("input", {
        type: "text",
        value: (b.keys || []).join("+"),
        placeholder: "z. B. Ctrl+Shift+M",
        oninput: (e) => {
          b.keys = String(e.target.value || "")
            .split("+")
            .map((s) => s.trim())
            .filter(Boolean);
          setDirty(true);
          renderPadGrid();
        },
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Tastenkombination (mit + trennen)" }), inp]));
    } else if (currentAction === "media") {
      const sel = el("select", {
        onchange: (e) => {
          b.media_command = e.target.value;
          setDirty(true);
          renderPadGrid();
        },
      });
      [
        ["play_pause", "Play / Pause"],
        ["next", "Nächster Titel"],
        ["prev", "Vorheriger Titel"],
        ["vol_up", "Lauter"],
        ["vol_down", "Leiser"],
        ["mute", "Stumm"],
      ].forEach(([v, l]) => {
        const opt = el("option", { value: v, text: l });
        if ((b.media_command || "play_pause") === v) opt.selected = true;
        sel.appendChild(opt);
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Medienbefehl" }), sel]));
    } else if (currentAction === "text") {
      const inp = el("input", {
        type: "text",
        value: b.text || "",
        placeholder: "Text, der getippt wird",
        oninput: (e) => {
          b.text = e.target.value;
          setDirty(true);
          renderPadGrid();
        },
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Text" }), inp]));
    } else if (currentAction === "set_color") {
      const inp = el("input", {
        type: "color",
        value: b.color || "#0284c7",
        oninput: (e) => {
          b.color = e.target.value;
          setDirty(true);
          renderPadGrid();
        },
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "LED-Farbe" }), inp]));
    } else if (currentAction === "step_brightness") {
      const inp = el("input", {
        type: "number",
        min: "-50",
        max: "50",
        value: String(b.step ?? 10),
        oninput: (e) => {
          b.step = Number(e.target.value) || 10;
          setDirty(true);
          renderPadGrid();
        },
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Helligkeitsänderung (%)" }), inp]));
    } else if (currentAction === "scene") {
      const inp = el("input", {
        type: "number",
        min: "1",
        value: String(b.scene_id || 1),
        oninput: (e) => {
          b.scene_id = Math.max(1, Number(e.target.value) || 1);
          setDirty(true);
          renderPadGrid();
        },
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "SmartHome-Szene ID" }), inp]));
    } else if (currentAction === "app_volume") {
      const row = el("div", { class: "svc-grid-2" });
      const appInp = el("input", {
        type: "text",
        value: b.app_name || "Spotify",
        list: "svcKeyApps",
        oninput: (e) => {
          b.app_name = e.target.value;
          setDirty(true);
          renderPadGrid();
        },
      });
      const dl = el("datalist", { id: "svcKeyApps" });
      state.knownApps.forEach((a) => dl.appendChild(el("option", { value: a })));
      const deltaInp = el("input", {
        type: "number",
        min: "-50",
        max: "50",
        value: String(b.volume_delta ?? 5),
        oninput: (e) => {
          b.volume_delta = Number(e.target.value) || 5;
          setDirty(true);
          renderPadGrid();
        },
      });
      row.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "App-Name" }), appInp, dl]));
      row.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Änderung (%)" }), deltaInp]));
      body.appendChild(row);
    } else if (currentAction === "program") {
      const sel = el("select", {
        onchange: (e) => {
          b.program_preset = e.target.value;
          setDirty(true);
          renderPadGrid();
        },
      });
      [
        ["calculator", "Taschenrechner öffnen"],
        ["notepad", "Editor / Notizen öffnen"],
        ["data_folder", "Macropad-Datenordner öffnen"],
        ["browser_smarthome", "SmartHome Web-Oberfläche öffnen"],
      ].forEach(([v, l]) => {
        const opt = el("option", { value: v, text: l });
        if ((b.program_preset || "calculator") === v) opt.selected = true;
        sel.appendChild(opt);
      });
      body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Programm / Ziel" }), sel]));
    }
  }

  function renderEditor() {
    const title = $("#svcEditorTitle");
    const kind = $("#svcEditorKind");
    const body = $("#svcEditorBody");
    if (!body || !state.project) return;
    body.innerHTML = "";
    const ctrl = (state.project.controls || []).find((c) => c.id === state.selectedControlId);
    if (!ctrl) {
      if (title) title.textContent = "Keine Taste ausgewählt";
      return;
    }
    const profIdx = activeProfileIndex();
    if (title) title.textContent = ctrl.label || ctrl.id;
    if (kind) kind.textContent = ctrl.kind === "encoder" ? "Drehgeber" : "Taste";

    const labelInput = el("input", {
      type: "text",
      maxlength: "32",
      value: ctrl.label || "",
      oninput: (e) => {
        ctrl.label = e.target.value;
        if (title) title.textContent = ctrl.label || ctrl.id;
        setDirty(true);
        renderPadGrid();
      },
    });
    body.appendChild(el("label", { class: "svc-field" }, [el("span", { text: "Beschriftung" }), labelInput]));

    if (ctrl.kind === "encoder") {
      renderEncoderEditor(body, ctrl, profIdx);
    } else {
      renderKeyEditor(body, ctrl, profIdx);
    }
  }

  function renderAll() {
    renderHeader();
    renderProjectSelector();
    renderProfiles();
    renderPadGrid();
    renderEditor();
    setDirty(state.dirty);
  }

  async function saveChanges() {
    if (!state.project || state.saving) return;
    state.saving = true;
    const btn = $("#svcSaveBtn");
    if (btn) btn.disabled = true;
    try {
      const updated = await api(`/api/macropads/${encodeURIComponent(state.project.id)}`, "PUT", state.project);
      state.project = updated;
      const idx = state.projects.findIndex((p) => p.id === updated.id);
      if (idx >= 0) state.projects[idx] = updated;
      await api("/api/service/sync", "POST").catch(() => {});
      setDirty(false);
      renderAll();
      showToast("Gespeichert & sofort im Service aktiv.");
    } catch (err) {
      showToast(err.message || "Speichern fehlgeschlagen.");
    } finally {
      state.saving = false;
      if (btn) btn.disabled = false;
    }
  }

  async function loadAll(preferredId) {
    const [list, svc, presets] = await Promise.all([
      api("/api/macropads"),
      api("/api/service/status").catch(() => ({ running: true })),
      api("/api/service/presets").catch(() => ({ encoder_presets: DEFAULT_ENCODER_PRESETS, known_apps: state.knownApps })),
    ]);
    state.projects = Array.isArray(list) ? list : [];
    state.serviceRunning = Boolean(svc?.running);
    state.serverTransferEnabled = svc?.server_transfer_enabled !== false;
    if (Array.isArray(presets?.encoder_presets) && presets.encoder_presets.length) {
      state.encoderPresets = presets.encoder_presets;
    }
    if (Array.isArray(presets?.known_apps) && presets.known_apps.length) {
      state.knownApps = presets.known_apps;
    }
    const pick =
      (preferredId && state.projects.find((p) => p.id === preferredId)) ||
      state.projects[0] ||
      null;
    state.project = pick ? JSON.parse(JSON.stringify(pick)) : null;
    state.dirty = false;
    renderAll();
  }

  function wireStaticControls() {
    $("#svcThemeBtn")?.addEventListener("click", () => {
      applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
    });

    $("#svcToggleBtn")?.addEventListener("click", async () => {
      try {
        const endpoint = state.serviceRunning ? "/api/service/stop" : "/api/service/start";
        const st = await api(endpoint, "POST");
        state.serviceRunning = Boolean(st?.running);
        renderHeader();
        setDirty(state.dirty);
        showToast(state.serviceRunning ? "Hintergrundservice gestartet." : "Hintergrundservice pausiert.");
      } catch (err) {
        showToast(err.message || "Service-Status konnte nicht geändert werden.");
      }
    });

    $("#svcServerTransferToggle")?.addEventListener("change", async (e) => {
      const enabled = Boolean(e.target.checked);
      state.serverTransferEnabled = enabled;
      try {
        const res = await api("/api/settings", "PUT", { server_transfer_enabled: enabled });
        state.serverTransferEnabled = res?.server_transfer_enabled !== false;
        renderHeader();
        showToast(
          state.serverTransferEnabled
            ? "Datenübertragung zum Server aktiviert."
            : "Datenübertragung zum Server deaktiviert.",
        );
      } catch (err) {
        state.serverTransferEnabled = !enabled;
        renderHeader();
        showToast(err.message || "Einstellung konnte nicht gespeichert werden.");
      }
    });

    $("#svcProjectSelect")?.addEventListener("change", (e) => {
      const next = state.projects.find((p) => p.id === e.target.value);
      if (next) {
        state.project = JSON.parse(JSON.stringify(next));
        state.selectedControlId = null;
        state.dirty = false;
        renderAll();
      }
    });

    $("#svcProfileModeSelect")?.addEventListener("change", async (e) => {
      const prof = activeProfile();
      if (!prof) return;
      const nextMode = e.target.value;
      const prevMode = effectiveProfileMode(prof);
      if (nextMode === "raw_events" && !state.serviceRunning) {
        const ok = await askEnableService(
          "Dieses Profil soll über den Laptop-Hintergrundservice laufen. Möchtest du den Service jetzt einschalten?",
        );
        if (!ok) {
          e.target.value = prevMode;
          return;
        }
      }
      prof.execution_mode = nextMode;
      prof.hardcoded = nextMode === "mcu_local";
      setDirty(true);
      renderProfiles();
    });

    $("#svcSaveBtn")?.addEventListener("click", saveChanges);

    $("#svcDiscardBtn")?.addEventListener("click", () => {
      if (!state.project) return;
      const orig = state.projects.find((p) => p.id === state.project.id);
      if (orig) {
        state.project = JSON.parse(JSON.stringify(orig));
        state.dirty = false;
        renderAll();
        showToast("Änderungen verworfen.");
      }
    });
  }

  function connectLiveSync() {
    if (typeof EventSource === "undefined") return;
    try {
      const es = new EventSource("/api/runtime/stream");
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "service_status") {
            state.serviceRunning = Boolean(msg.running);
            renderHeader();
            setDirty(state.dirty);
          } else if (msg.type === "settings_updated") {
            if (typeof msg.server_transfer_enabled === "boolean") {
              state.serverTransferEnabled = msg.server_transfer_enabled;
            }
            if (typeof msg.background_service_enabled === "boolean") {
              state.serviceRunning = msg.background_service_enabled;
            }
            renderHeader();
            setDirty(state.dirty);
          } else if (msg.type === "config_updated" && !state.dirty && msg.controller_id === state.project?.id) {
            loadAll(state.project.id).catch(() => {});
          }
        } catch {
          // ignore malformed SSE
        }
      };
    } catch {
      // ignore SSE error
    }
  }

  initTheme();
  wireStaticControls();
  loadAll()
    .then(connectLiveSync)
    .catch((err) => {
      const sub = $("#svcSubtitle");
      if (sub) sub.textContent = err.message || "Fehler beim Laden";
    });
})();
