(function () {
  "use strict";

  const CAT_LABELS = {
    input: "Eingänge",
    logic: "Logik",
    time: "Zeit",
    output: "Ausgänge",
  };

  const OP_SYMBOLS = {
    gt: ">",
    gte: "≥",
    lt: "<",
    lte: "≤",
    eq: "=",
    neq: "≠",
    contains: "enthält",
  };

  const WEEKDAY_SHORT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  const COLOR_OPTIONS = [
    ["", "Standard (Kategorie)"],
    ["blue", "Blau"],
    ["amber", "Gelb / Bernstein"],
    ["violet", "Violett"],
    ["green", "Grün"],
    ["red", "Rot"],
    ["slate", "Grau"],
  ];

  const NODE_W = 196;
  const SUMMARY_HIDE_ZOOM = 0.65;
  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const PRESET_HEX = {
    blue: "#3b82f6",
    amber: "#d97706",
    violet: "#8b5cf6",
    purple: "#a855f7",
    green: "#16a34a",
    red: "#dc2626",
    teal: "#0d9488",
    slate: "#64748b",
  };

  function resolveGroupHex(color) {
    if (typeof color === "string" && HEX_COLOR_RE.test(color.trim())) return color.trim().toLowerCase();
    return PRESET_HEX[color] || PRESET_HEX.blue;
  }

  function contrastInkForHex(hex) {
    const clean = resolveGroupHex(hex).slice(1);
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const toLin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const lum = 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    return lum > 0.48 ? "#0f172a" : "#f8fafc";
  }

  function snapCoord(v, enabled) {
    return enabled ? Math.round(v / 20) * 20 : Math.round(v);
  }

  function summarizeNode(node, allDevices, bundles, scenes, automationsList) {
    const cfg = node.config || {};
    const devName = (id) => {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) return "Kein Gerät";
      return allDevices.find((d) => d.id === n)?.name || `Gerät #${n}`;
    };
    const bundleName = (id) => {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) return "Kein Bundle";
      return bundles.find((b) => b.id === n)?.name || `Bundle #${n}`;
    };
    const sceneName = (id) => {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) return "Keine Szene";
      return scenes.find((s) => s.id === n)?.name || `Szene #${n}`;
    };
    const autoName = (id) => {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) return "Keine Automation";
      return automationsList.find((a) => a.id === n)?.name || `Automation #${n}`;
    };
    const op = (v) => OP_SYMBOLS[String(v || "eq")] || String(v || "=");

    const base = (() => {
    switch (node.type) {
      case "in_manual": return "Start per Klick / API";
      case "in_pin": return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} · ${cfg.mode || "rising"}`;
      case "in_sensor": {
        const m = String(cfg.metric || "temperature");
        const lbl = m === "temperature" ? "Temperatur" : m === "humidity" ? "Luftfeuchte" : m === "power_w" ? "Leistung" : m;
        const unit = m === "temperature" ? " °C" : m === "humidity" ? " %" : m === "power_w" ? " W" : "";
        return `${lbl} ${op(cfg.op || "gt")} ${cfg.value ?? ""}${unit}`;
      }
      case "in_sensor_change": return `${bundleName(cfg.bundle_id)} · ${cfg.metric || "temperature"} (Δ ≥ ${cfg.min_delta ?? 0.1})`;
      case "in_device_state": return `${bundleName(cfg.bundle_id)} · ${cfg.field || "on"} ${op(cfg.op)} ${cfg.value ?? ""}`;
      case "in_device_online": return `${devName(cfg.device_id)} online${cfg.include_reconnect === false ? " (ohne Reconnect)" : ""}`;
      case "in_device_offline": return `${devName(cfg.device_id)} offline`;
      case "in_device_reconnected": return `${devName(cfg.device_id)} wiederverbunden`;
      case "in_device_discovered": return `Erkennung: ${cfg.protocol || "alle"}`;
      case "in_battery_low": return `${cfg.bundle_id ? bundleName(cfg.bundle_id) : devName(cfg.device_id)} < ${cfg.threshold ?? 20} %`;
      case "in_wifi_rssi": return `${devName(cfg.device_id)} · RSSI ${op(cfg.op || "lt")} ${cfg.value ?? -75} dBm`;
      case "in_contact": return `${bundleName(cfg.bundle_id)} · ${cfg.expect === "closed" ? "geschlossen" : "geöffnet"}`;
      case "in_motion": return `${bundleName(cfg.bundle_id)} · ${cfg.expect === false ? "frei" : "Bewegung"}`;
      case "in_mqtt": return `MQTT ${cfg.topic || "—"}${cfg.match ? ` (${cfg.match})` : ""}`;
      case "in_network": return `${devName(cfg.device_id)} · ${cfg.expect_online === false ? "offline" : "online"}`;
      case "in_schedule":
        if (cfg.mode === "solar") {
          const off = Number(cfg.offset_min || 0);
          return `${cfg.solar_event === "sunrise" ? "Sonnenaufgang" : "Sonnenuntergang"}${off ? ` ${off > 0 ? "+" : ""}${off} min` : ""}`;
        }
        return `Uhrzeit: ${cfg.time_hhmm || "07:00"}`;
      case "logic_and": return "Alle Eingänge wahr";
      case "logic_or": return "Mind. 1 Eingang wahr";
      case "logic_not": return "Signal invertieren";
      case "logic_nand": return "Nicht alle Eingänge wahr";
      case "logic_nor": return "Kein Eingang wahr";
      case "logic_xor": return "Genau 1 Eingang wahr";
      case "logic_xnor": return "Eingänge gleich";
      case "logic_if_else": return `Wenn ${op(cfg.op)} ${String(cfg.value ?? true)} → Ja / Nein`;
      case "logic_multi_condition": return `${Array.isArray(cfg.rules) ? cfg.rules.length : 0} Regel(n) · ${cfg.match === "any" ? "ODER" : "UND"}`;
      case "logic_condition": return `${bundleName(cfg.bundle_id)} · ${cfg.field || "on"} ${op(cfg.op)} ${cfg.value ?? ""}`;
      case "logic_compare": return `Wert ${op(cfg.op || "gt")} ${cfg.value ?? 0}`;
      case "logic_between": return `Bereich: ${cfg.min ?? 0}–${cfg.max ?? 100}`;
      case "logic_store_var": return `Setze $${cfg.name || "status"}${cfg.use_input === false ? ` = ${cfg.value ?? ""}` : " = Eingang"}`;
      case "logic_read_var": return `Lese $${cfg.name || "status"}`;
      case "logic_random": return `Zufall: ${cfg.min ?? 0}–${cfg.max ?? 100}`;
      case "logic_counter": return `Zähler „${cfg.key || "counter_1"}“ (${cfg.action || "inc"})`;
      case "logic_switch": return Array.isArray(cfg.cases) && cfg.cases.length ? `Fälle: ${cfg.cases.slice(0, 3).join(", ")}` : "Mehrfachauswahl";
      case "logic_debounce": return `Entprellen: ${cfg.window_ms ?? 1000} ms`;
      case "logic_r_trig": return "Steigende Flanke (CLK: 0→1)";
      case "logic_f_trig": return "Fallende Flanke (CLK: 1→0)";
      case "logic_sr": return "Bistabil · Setzen dominant";
      case "logic_rs": return "Bistabil · Reset dominant";
      case "logic_ctu": return `Vorwärtszähler · PV=${cfg.pv ?? 5}`;
      case "logic_ctd": return `Rückwärtszähler · PV=${cfg.pv ?? 5}`;
      case "logic_ctud": return `Auf/Ab-Zähler · PV=${cfg.pv ?? 5}`;
      case "time_ton": return `Einschaltverz. · PT=${cfg.pt_ms ?? 5000} ms`;
      case "time_tof": return `Ausschaltverz. · PT=${cfg.pt_ms ?? 5000} ms`;
      case "time_tp": return `Impuls · PT=${cfg.pt_ms ?? 5000} ms`;
      case "time_timer": return `Timer: ${cfg.seconds ?? 5} s`;
      case "time_delay": return `Verzögerung: ${cfg.delay_ms ?? 2000} ms`;
      case "time_interval": return `Abstand: ${cfg.interval_s ?? 60} s`;
      case "time_clock": return `Uhrzeit: ${cfg.after_hhmm || "07:00"}–${cfg.before_hhmm || "22:00"}`;
      case "time_weekdays": {
        const ds = Array.isArray(cfg.weekdays) ? cfg.weekdays.map((d) => WEEKDAY_SHORT[Number(d)]).filter(Boolean) : [];
        return ds.length ? `Tage: ${ds.join(", ")}` : "Alle Tage";
      }
      case "time_stopwatch": return `Stoppuhr „${cfg.key || "sw_1"}“ (${cfg.action || "toggle"})`;
      case "time_countdown": return `Countdown: ${cfg.seconds ?? 10} s`;
      case "time_repeat": return `${cfg.count ?? 2}× alle ${cfg.interval_ms ?? 500} ms`;
      case "time_wait_event": return `Warte: ${cfg.event_type || "sensor"} (${cfg.timeout_s ?? 5} s)`;
      case "time_timeout": return `Timeout: ${cfg.max_ms ?? 5000} ms`;
      case "out_device_on": return `${bundleName(cfg.bundle_id)} → EIN`;
      case "out_device_off": return `${bundleName(cfg.bundle_id)} → AUS`;
      case "out_brightness": return `${bundleName(cfg.bundle_id)} → ${cfg.brightness ?? 80} %`;
      case "out_color": return `${bundleName(cfg.bundle_id)} → ${cfg.color || "#ff8800"}`;
      case "out_pin_set": return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} → ${cfg.value ?? 1}`;
      case "out_pin_reset": return `${devName(cfg.device_id)} · Pin ${cfg.pin ?? "?"} → LOW`;
      case "out_scene": return `Szene: ${sceneName(cfg.scene_id)}`;
      case "out_automation": return `Automation: ${autoName(cfg.automation_id)}`;
      case "out_mqtt": return `${cfg.topic || "—"} = ${cfg.payload ?? ""}`;
      case "out_notify": return `Hinweis: ${cfg.title || "Flow-Hinweis"}`;
      case "out_push_notify": return `Push: ${cfg.title || "SmartHome Push"}`;
      case "out_store_var": return `Merke $${cfg.name || "letzter_wert"}`;
      case "out_multi_action": return `${Array.isArray(cfg.actions) ? cfg.actions.length : 0} Teilaktion(en)`;
      case "out_set_value": return `${bundleName(cfg.bundle_id)} · ${cfg.field || "brightness"} = ${cfg.value ?? ""}`;
      default: return "";
    }
    })();
    return base;
  }

  const BLOCK_PIN_HELP = {
    logic_r_trig: ["CLK: Eingangssignal", "Q: Kurzer Impuls (1× WAHR) bei Wechsel 0 → 1"],
    logic_f_trig: ["CLK: Eingangssignal", "Q: Kurzer Impuls (1× WAHR) bei Wechsel 1 → 0"],
    logic_sr: ["SET1: Setzt Ausgang Q1 auf 1 (hat Vorrang)", "RESET: Setzt Ausgang Q1 auf 0", "Q1: Gespeicherter Zustand"],
    logic_rs: ["SET: Setzt Ausgang Q1 auf 1", "RESET1: Setzt Ausgang Q1 auf 0 (hat Vorrang)", "Q1: Gespeicherter Zustand"],
    logic_ctu: ["CU: Zählt bei 0 → 1 um +1 hoch", "RESET: Setzt Zählerstand CV auf 0", "Q: WAHR sobald CV ≥ PV"],
    logic_ctd: ["CD: Zählt bei 0 → 1 um −1 runter", "LOAD: Lädt Sollwert PV in CV", "Q: WAHR sobald CV ≤ 0"],
    logic_ctud: ["CU: Hochzählen (+1)", "CD: Runterzählen (−1)", "RESET: CV auf 0", "LOAD: CV auf PV", "QU: CV ≥ PV · QD: CV ≤ 0"],
    time_ton: ["IN: Startet die Zeit PT solange 1", "Q: Wird erst nach Ablauf von PT auf 1 geschaltet"],
    time_tof: ["IN: Schaltet Q sofort auf 1", "Q: Bleibt nach 1 → 0 noch für PT lang auf 1"],
    time_tp: ["IN: Startet bei 0 → 1 einen Impuls", "Q: Bleibt genau PT lang auf 1"],
    logic_if_else: ["Ja: Ausgang wenn Bedingung erfüllt", "Nein: Ausgang wenn nicht erfüllt"],
  };

  function clientAutoLayout(nodes, edges, catalog) {
    if (!nodes.length) return nodes;
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const indeg = new Map();
    const out = new Map();
    for (const n of nodes) { indeg.set(n.id, 0); out.set(n.id, []); }
    for (const e of edges) {
      if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
      out.get(e.from).push(e.to);
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
    }
    const catRank = (n) => {
      const cat = catalog.find((c) => c.type === n.type)?.category;
      return cat === "input" ? 0 : cat === "logic" ? 1 : cat === "time" ? 2 : 3;
    };
    const rank = new Map();
    const q = [];
    for (const n of nodes) {
      if ((indeg.get(n.id) || 0) === 0) { rank.set(n.id, 0); q.push(n.id); }
    }
    let guard = 0;
    while (q.length && guard < nodes.length * 6) {
      guard++;
      const u = q.shift();
      const ru = rank.get(u) || 0;
      for (const v of out.get(u) || []) {
        rank.set(v, Math.max(rank.get(v) || 0, ru + 1));
        indeg.set(v, (indeg.get(v) || 1) - 1);
        if (indeg.get(v) === 0) q.push(v);
      }
    }
    for (const n of nodes) if (!rank.has(n.id)) rank.set(n.id, catRank(n));
    const layers = new Map();
    for (const n of nodes) {
      const r = rank.get(n.id) || 0;
      if (!layers.has(r)) layers.set(r, []);
      layers.get(r).push(n);
    }
    const sorted = Array.from(layers.keys()).sort((a, b) => a - b);
    sorted.forEach((r, col) => {
      const list = layers.get(r);
      list.sort((a, b) => a.y - b.y);
      list.forEach((n, row) => {
        if (!n.locked) {
          n.x = 48 + col * 290;
          n.y = 48 + row * 124;
        }
      });
    });
    return nodes;
  }

  async function renderFlowEditorView(ctx) {
    const { root, h, setChildren, api, svgIcon, toast, kindDefault = "automation", modules = {} } = ctx;
    const modOn = (id) => (modules && id in modules ? Boolean(modules[id]) : true);

    let catalog = [];
    let templates = [];
    let flows = [];
    let activeFlow = null;
    let allDevices = [];
    let mcuDevices = [];
    let bundles = [];
    let scenes = [];
    let automationsList = [];
    let pinCache = new Map();

    let selectedIds = new Set();
    let selectedEdgeId = null;
    let connectFrom = null; // { nodeId, port }
    let searchQuery = "";
    let catFilter = "all";
    let viewport = { x: 20, y: 20, zoom: 1 };
    let showGrid = true;
    let snapGrid = true;
    let showSummariesManual = (() => {
      try {
        return localStorage.getItem("sh_fe_show_summaries") !== "0";
      } catch {
        return true;
      }
    })();
    let showIssuesExpanded = false;
    let showTraceDrawer = false;
    let expandedDetailIds = new Set();
    let clipboard = null;
    let lastTriggeredNodeId = null;
    let history = [];
    let historyIdx = -1;
    let saveTimer = null;
    let isDirty = false;
    let saveStatus = "Gespeichert";
    let validationIssues = [];
    let lastTrace = new Map();
    let lastTraceList = [];

    const saveStatusEl = h("span", { class: "small muted fe-save-status" }, saveStatus);

    function primarySelectedId() {
      return selectedIds.size > 0 ? Array.from(selectedIds)[selectedIds.size - 1] : null;
    }

    function setSaveStatus(txt, cls = "muted") {
      saveStatus = txt;
      saveStatusEl.textContent = txt;
      saveStatusEl.className = `small fe-save-status ${cls}`;
    }

    async function loadMeta() {
      const [catRes, tplRes, flowRes, devRes, scRes, auRes, ovRes] = await Promise.all([
        api("/api/flows/catalog"),
        api("/api/flows/templates").catch(() => ({ templates: [] })),
        api("/api/flows"),
        api("/api/admin/devices").catch(() => []),
        api("/api/scenes").catch(() => ({ scenes: [] })),
        api("/api/automations").catch(() => ({ automations: [] })),
        api("/api/admin/overview").catch(() => ({ bundles: [] })),
      ]);
      catalog = catRes.nodes || [];
      templates = tplRes.templates || [];
      flows = flowRes.flows || [];
      // BUGFIX: /api/admin/devices returns an array directly (support legacy { devices } too)
      const devList = Array.isArray(devRes) ? devRes : Array.isArray(devRes?.devices) ? devRes.devices : [];
      allDevices = devList;
      mcuDevices = devList.filter((d) => d.kind === "microcontroller");
      scenes = scRes.scenes || [];
      automationsList = auRes.automations || [];
      bundles = ovRes.bundles || [];
      if (!activeFlow && flows.length > 0) {
        activeFlow = flows[0];
        viewport = activeFlow.viewport && activeFlow.viewport.zoom ? { ...activeFlow.viewport } : { x: 20, y: 20, zoom: 1 };
        resetHistory();
      }
    }

    function snapshot() {
      if (!activeFlow) return null;
      return JSON.stringify({ nodes: activeFlow.nodes || [], edges: activeFlow.edges || [] });
    }

    function resetHistory() {
      const s = snapshot();
      history = s ? [s] : [];
      historyIdx = history.length - 1;
      isDirty = false;
      setSaveStatus("Gespeichert", "meta-ok");
    }

    function pushHistory() {
      const s = snapshot();
      if (!s) return;
      if (history[historyIdx] === s) return;
      history = history.slice(0, historyIdx + 1);
      history.push(s);
      if (history.length > 50) history.shift();
      historyIdx = history.length - 1;
      scheduleAutoSave();
    }

    function undo() {
      if (historyIdx <= 0 || !activeFlow) return;
      historyIdx -= 1;
      const parsed = JSON.parse(history[historyIdx]);
      activeFlow.nodes = parsed.nodes;
      activeFlow.edges = parsed.edges;
      scheduleAutoSave();
      paintCanvas();
      paintInspector();
    }

    function redo() {
      if (historyIdx >= history.length - 1 || !activeFlow) return;
      historyIdx += 1;
      const parsed = JSON.parse(history[historyIdx]);
      activeFlow.nodes = parsed.nodes;
      activeFlow.edges = parsed.edges;
      scheduleAutoSave();
      paintCanvas();
      paintInspector();
    }

    function scheduleAutoSave() {
      if (!activeFlow) return;
      isDirty = true;
      setSaveStatus("Ungespeichert …", "meta-amber");
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        persistFlow(true);
      }, 650);
    }

    async function persistFlow(silent = true) {
      if (!activeFlow) return false;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      try {
        setSaveStatus("Speichert …", "muted");
        const res = await api(`/api/flows/${activeFlow.id}`, "PUT", {
          name: activeFlow.name,
          enabled: activeFlow.enabled,
          nodes: activeFlow.nodes,
          edges: activeFlow.edges,
          viewport,
        });
        validationIssues = res.validation?.issues || [];
        isDirty = false;
        if (res.flow) {
          flows = flows.map((f) => (f.id === res.flow.id ? res.flow : f));
        }
        const hasErrors = res.validation?.ok === false;
        setSaveStatus(hasErrors ? "Fehler prüfen" : "Gespeichert", hasErrors ? "meta-warn" : "meta-ok");
        paintStatusBanner();
        if (!silent) toast(hasErrors ? "Flow gespeichert (bitte Fehler prüfen)." : "Flow gespeichert.", hasErrors ? "warn" : "success");
        return !hasErrors || silent;
      } catch (err) {
        setSaveStatus("Speicherfehler", "meta-warn");
        toast(err.message || "Speichern fehlgeschlagen.", "error");
        return false;
      }
    }

    async function switchFlow(nextId) {
      if (activeFlow && isDirty) {
        await persistFlow(true);
      }
      activeFlow = flows.find((f) => f.id === nextId) || null;
      selectedIds.clear();
      selectedEdgeId = null;
      connectFrom = null;
      lastTrace.clear();
      lastTraceList = [];
      lastTriggeredNodeId = null;
      validationIssues = [];
      viewport = activeFlow?.viewport?.zoom ? { ...activeFlow.viewport } : { x: 20, y: 20, zoom: 1 };
      resetHistory();
      paint();
    }

    async function createFlow(kind = kindDefault, seed = null) {
      if (activeFlow && isDirty) await persistFlow(true);
      const label = seed?.name || (kind === "scene" ? "Neuer Szenen-Flow" : "Neuer Automations-Flow");
      const name = seed ? label : window.prompt("Name für den neuen Flow:", label);
      if (!name || !name.trim()) return;
      const res = await api("/api/flows", "POST", {
        kind: seed?.kind || kind,
        name: name.trim(),
        nodes: seed?.nodes || [],
        edges: seed?.edges || [],
      });
      if (res.flow) {
        flows.unshift(res.flow);
        activeFlow = res.flow;
        selectedIds.clear();
        selectedEdgeId = null;
        lastTrace.clear();
        lastTraceList = [];
        validationIssues = res.validation?.issues || [];
        viewport = { x: 20, y: 20, zoom: 1 };
        resetHistory();
        toast(`Flow „${res.flow.name}“ erstellt.`, "success");
        paint();
      }
    }

    async function duplicateActiveFlow() {
      if (!activeFlow) return;
      if (isDirty) await persistFlow(true);
      try {
        const res = await api(`/api/flows/${activeFlow.id}/duplicate`, "POST", { name: `${activeFlow.name} (Kopie)` });
        if (res.flow) {
          flows.unshift(res.flow);
          activeFlow = res.flow;
          selectedIds.clear();
          resetHistory();
          toast(`Kopie „${res.flow.name}“ erstellt (pausiert).`, "success");
          paint();
        }
      } catch (err) {
        toast(err.message || "Duplizieren fehlgeschlagen.", "error");
      }
    }

    async function deleteActiveFlow() {
      if (!activeFlow) return;
      const ok = window.confirm(`Flow „${activeFlow.name}“ wirklich löschen?`);
      if (!ok) return;
      try {
        await api(`/api/flows/${activeFlow.id}`, "DELETE");
        flows = flows.filter((f) => f.id !== activeFlow.id);
        activeFlow = flows[0] || null;
        selectedIds.clear();
        lastTrace.clear();
        lastTraceList = [];
        resetHistory();
        toast("Flow gelöscht.", "info");
        paint();
      } catch (err) {
        toast(err.message || "Löschen fehlgeschlagen.", "error");
      }
    }

    function exportActiveFlow() {
      if (!activeFlow) return;
      const payload = {
        name: activeFlow.name,
        kind: activeFlow.kind,
        nodes: activeFlow.nodes,
        edges: activeFlow.edges,
        viewport,
        exported_at: new Date().toISOString(),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `flow-${activeFlow.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || activeFlow.id}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("Flow als JSON exportiert.", "success");
    }

    function openImportDialog() {
      const dlg = document.querySelector("#dlg");
      if (!dlg) return;
      dlg.className = "";
      const area = h("textarea", {
        rows: 10,
        class: "mono small",
        placeholder: '{"name": "Mein Flow", "nodes": [...], "edges": [...]}',
      });
      const fileIn = h("input", {
        type: "file",
        accept: ".json,application/json",
        onchange: async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          area.value = await f.text();
        },
      });
      setChildren(
        dlg,
        h(
          "div",
          { class: "dlg-body", style: "display:grid;gap:10px" },
          h("div", { class: "dlg-head" }, h("h2", {}, "Flow importieren"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 16))),
          h("p", { class: "small muted" }, "Importierte Flows werden zur Sicherheit zunächst pausiert angelegt."),
          fileIn,
          area,
          h("div", { class: "btns" },
            h("button", {
              type: "button",
              class: "primary sm",
              onclick: async () => {
                try {
                  const parsed = JSON.parse(area.value);
                  const res = await api("/api/flows/import", "POST", parsed);
                  if (res.flow) {
                    flows.unshift(res.flow);
                    activeFlow = res.flow;
                    validationIssues = res.validation?.issues || [];
                    selectedIds.clear();
                    resetHistory();
                    dlg.close();
                    toast(`Flow „${res.flow.name}“ importiert.`, "success");
                    paint();
                  }
                } catch (err) {
                  toast(err.message || "Ungültige JSON-Datei.", "error");
                }
              },
            }, "Importieren"),
            h("button", { type: "button", class: "sm", onclick: () => dlg.close() }, "Abbrechen"),
          ),
        ),
      );
      dlg.showModal();
    }

    function openTemplatesDialog() {
      const dlg = document.querySelector("#dlg");
      if (!dlg) return;
      dlg.className = "";
      setChildren(
        dlg,
        h(
          "div",
          { class: "dlg-body", style: "display:grid;gap:12px" },
          h("div", { class: "dlg-head" }, h("h2", {}, "Flow-Vorlagen"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 16))),
          templates.length
            ? h("div", { class: "dh-picker-list" }, templates.map((t) =>
                h("div", { class: "dh-picker-row" },
                  h("div", {}, h("strong", {}, t.name), h("div", { class: "small muted" }, t.description)),
                  h("button", {
                    type: "button",
                    class: "sm primary",
                    onclick: async () => {
                      dlg.close();
                      await createFlow(t.kind, t);
                    },
                  }, "Verwenden"),
                ),
              ))
            : h("p", { class: "small muted" }, "Keine Vorlagen verfügbar."),
        ),
      );
      dlg.showModal();
    }

    async function getPinsForDevice(did) {
      if (!did) return [];
      if (pinCache.has(did)) return pinCache.get(did);
      try {
        const res = await api(`/api/devices/${did}/eligible-pins`);
        const pins = res.pins || [];
        pinCache.set(did, pins);
        return pins;
      } catch {
        return [];
      }
    }

    function nodeDef(type) {
      return catalog.find((c) => c.type === type);
    }

    function copySelected() {
      if (!activeFlow || !selectedIds.size) return;
      const nodes = activeFlow.nodes.filter((n) => selectedIds.has(n.id));
      const edges = activeFlow.edges.filter((e) => selectedIds.has(e.from) && selectedIds.has(e.to));
      clipboard = JSON.parse(JSON.stringify({ nodes, edges }));
      toast(`${nodes.length} Block/Blöcke kopiert.`, "info");
    }

    function pasteClipboard() {
      if (!activeFlow || !clipboard?.nodes?.length) return;
      const idMap = new Map();
      const newIds = new Set();
      for (const orig of clipboard.nodes) {
        const nid = `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        idMap.set(orig.id, nid);
        const clone = JSON.parse(JSON.stringify(orig));
        clone.id = nid;
        clone.x = snapCoord((clone.x || 60) + 40, snapGrid);
        clone.y = snapCoord((clone.y || 60) + 40, snapGrid);
        clone.locked = false;
        activeFlow.nodes.push(clone);
        newIds.add(nid);
      }
      for (const e of clipboard.edges || []) {
        const f = idMap.get(e.from);
        const t = idMap.get(e.to);
        if (f && t) {
          const clonedEdge = {
            id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            from: f,
            to: t,
            fromPort: e.fromPort || "out",
            toPort: e.toPort || "in",
          };
          if (e.negated === true) clonedEdge.negated = true;
          activeFlow.edges.push(clonedEdge);
        }
      }
      selectedIds = newIds;
      pushHistory();
      paintCanvas();
      paintInspector();
      toast(`${newIds.size} Block/Blöcke eingefügt.`, "success");
    }

    function duplicateSelected() {
      copySelected();
      pasteClipboard();
    }

    function groupSelected() {
      if (!activeFlow || selectedIds.size < 2) {
        toast("Bitte mindestens 2 Blöcke markieren (Shift+Klick).", "warn");
        return;
      }
      const label = window.prompt("Gruppenname:", "Gruppe");
      if (!label || !label.trim()) return;
      const gid = `grp_${Date.now().toString(36)}`;
      for (const n of activeFlow.nodes) {
        if (selectedIds.has(n.id)) {
          n.groupId = gid;
          n.groupLabel = label.trim().slice(0, 60);
          n.groupColor = "blue";
        }
      }
      pushHistory();
      paintCanvas();
      paintInspector();
      toast(`Gruppe „${label.trim()}“ erstellt.`, "success");
    }

    function ungroupSelected() {
      if (!activeFlow || !selectedIds.size) return;
      for (const n of activeFlow.nodes) {
        if (selectedIds.has(n.id)) {
          delete n.groupId;
          delete n.groupLabel;
          delete n.groupColor;
        }
      }
      pushHistory();
      paintCanvas();
      paintInspector();
      toast("Gruppierung aufgehoben.", "info");
    }

    function deleteSelected() {
      if (!activeFlow) return false;
      if (selectedEdgeId) {
        activeFlow.edges = activeFlow.edges.filter((e) => e.id !== selectedEdgeId);
        selectedEdgeId = null;
        pushHistory();
        paintCanvas();
        toast("Verbindung gelöscht.", "info");
        return true;
      }
      if (!selectedIds.size) return false;
      const unlockedIds = new Set(
        activeFlow.nodes.filter((n) => selectedIds.has(n.id) && !n.locked).map((n) => n.id),
      );
      if (!unlockedIds.size) {
        toast("Ausgewählte Blöcke sind gesperrt.", "warn");
        return false;
      }
      activeFlow.nodes = activeFlow.nodes.filter((n) => !unlockedIds.has(n.id));
      activeFlow.edges = (activeFlow.edges || []).filter((e) => !unlockedIds.has(e.from) && !unlockedIds.has(e.to));
      for (const id of unlockedIds) selectedIds.delete(id);
      if (connectFrom && unlockedIds.has(connectFrom.nodeId)) connectFrom = null;
      pushHistory();
      paintCanvas();
      paintInspector();
      toast(`${unlockedIds.size} Block/Blöcke gelöscht.`, "info");
      return true;
    }

    function zoomToFit() {
      if (!activeFlow?.nodes?.length || !viewportHostEl) {
        viewport = { x: 20, y: 20, zoom: 1 };
        applyViewportTransform();
        return;
      }
      const xs = activeFlow.nodes.map((n) => n.x);
      const ys = activeFlow.nodes.map((n) => n.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      const maxX = Math.max(...xs) + NODE_W + 40;
      const maxY = Math.max(...ys) + 120;
      const vw = viewportHostEl.clientWidth || 720;
      const vh = viewportHostEl.clientHeight || 500;
      const z = Math.max(0.35, Math.min(1.25, Math.min(vw / (maxX - minX + 60), vh / (maxY - minY + 60))));
      viewport = {
        zoom: Math.round(z * 100) / 100,
        x: Math.round((vw - (maxX - minX) * z) / 2 - minX * z),
        y: Math.round((vh - (maxY - minY) * z) / 2 - minY * z),
      };
      applyViewportTransform();
    }

    const canvasStage = h("div", { class: "fe-stage" });
    const wireSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    wireSvg.setAttribute("class", "fe-wires");
    const wireOverlay = h("div", { class: "fe-wire-overlay" });
    const inspectorHost = h("aside", { class: "fe-inspector" });
    const bannerHost = h("div", { class: "fe-banner-host" });
    const paletteListHost = h("div", { class: "fe-palette-list" });
    const traceDrawerHost = h("div", { class: "fe-trace-host" });
    let viewportHostEl = null;

    function applyViewportTransform() {
      canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
      if (viewportHostEl) {
        viewportHostEl.classList.toggle("is-zoomed-out", viewport.zoom < SUMMARY_HIDE_ZOOM);
      }
    }

    function paintStatusBanner() {
      const errs = validationIssues.filter((i) => i.level === "error");
      const warns = validationIssues.filter((i) => i.level === "warning");
      if (!errs.length && !warns.length) {
        setChildren(bannerHost);
        return;
      }
      const toggleBtn = h(
        "button",
        {
          type: "button",
          class: "ghost sm",
          onclick: () => {
            showIssuesExpanded = !showIssuesExpanded;
            paintStatusBanner();
          },
        },
        showIssuesExpanded ? "Details ausblenden" : `Alle ${errs.length + warns.length} anzeigen`,
      );
      setChildren(
        bannerHost,
        h(
          "div",
          { class: "fe-issues-box " + (errs.length ? "is-err" : "is-warn") },
          h(
            "div",
            { class: "fe-issues-head" },
            h("strong", { class: "small" }, `${errs.length} Fehler · ${warns.length} Hinweise`),
            toggleBtn,
          ),
          showIssuesExpanded
            ? h(
                "ul",
                { class: "fe-issues-list" },
                [...errs, ...warns].map((iss) =>
                  h(
                    "li",
                    {},
                    h("span", { class: iss.level === "error" ? "meta-warn" : "meta-amber" }, iss.level === "error" ? "Fehler: " : "Hinweis: "),
                    iss.message,
                    iss.nodeId
                      ? h("button", {
                          type: "button",
                          class: "ghost sm",
                          onclick: () => {
                            selectedIds = new Set([iss.nodeId]);
                            paintCanvas();
                            paintInspector();
                          },
                        }, "Block zeigen")
                      : null,
                  ),
                ),
              )
            : h("div", { class: "small muted" }, [...errs, ...warns].slice(0, 2).map((i) => i.message).join(" · ")),
        ),
      );
    }

    function paintTraceDrawer() {
      if (!showTraceDrawer || !lastTraceList.length) {
        setChildren(traceDrawerHost);
        return;
      }
      setChildren(
        traceDrawerHost,
        h(
          "section",
          { class: "panel fe-trace-panel" },
          h(
            "div",
            { class: "fe-issues-head" },
            h("strong", { class: "small" }, `Ausführungsprotokoll (${lastTraceList.length} Schritte)`),
            h("button", {
              type: "button",
              class: "ghost sm",
              onclick: () => { showTraceDrawer = false; paintTraceDrawer(); },
            }, "Schließen"),
          ),
          h(
            "div",
            { class: "fe-trace-list" },
            lastTraceList.map((t) =>
              h(
                "button",
                {
                  type: "button",
                  class: "fe-trace-row" + (!t.ok ? " is-err" : t.active ? " is-ok" : ""),
                  onclick: () => {
                    selectedIds = new Set([t.node_id]);
                    lastTriggeredNodeId = t.node_id;
                    paintCanvas();
                    paintInspector();
                  },
                },
                h("span", { class: "small", style: "font-weight:600" }, t.label),
                h("span", { class: "small muted" }, t.message),
                h("span", { class: "small muted tabular" }, `${t.duration_ms ?? 0} ms`),
              ),
            ),
          ),
        ),
      );
    }

    function portOffsetY(def, portName, nodeHeight) {
      if (!def?.outputPorts || def.outputPorts.length <= 1) return Math.round(nodeHeight / 2);
      const idx = Math.max(0, def.outputPorts.indexOf(portName));
      return Math.round(((idx + 1) / (def.outputPorts.length + 1)) * nodeHeight);
    }

    function toggleEdgeNegation(edge) {
      if (!edge) return;
      edge.negated = edge.negated ? undefined : true;
      selectedEdgeId = edge.id;
      selectedIds.clear();
      pushHistory();
      paintCanvas();
      paintInspector();
      toast(edge.negated ? "Verbindung negiert (NICHT)." : "Negation entfernt.", "info");
    }

    function getPortCoords(node, kind, portName, fallbackDef, fallbackH, stageRect, zoom) {
      const nodeEl = canvasStage.querySelector(`[data-node-id="${node.id}"]`);
      if (nodeEl && stageRect && stageRect.width > 0) {
        const selector =
          kind === "in"
            ? `.fe-port-in[data-port="${portName || "in"}"]`
            : `.fe-port-out[data-port="${portName || "out"}"]`;
        const fallbackSel = kind === "in" ? ".fe-port-in" : ".fe-port-out";
        const portEl = nodeEl.querySelector(selector) || nodeEl.querySelector(fallbackSel);
        if (portEl) {
          const pr = portEl.getBoundingClientRect();
          if (pr.width > 0 || pr.height > 0) {
            return {
              x: (pr.left + pr.width / 2 - stageRect.left) / zoom,
              y: (pr.top + pr.height / 2 - stageRect.top) / zoom,
            };
          }
        }
      }
      if (kind === "in") {
        return { x: node.x, y: node.y + Math.round(fallbackH / 2) };
      }
      return { x: node.x + NODE_W, y: node.y + portOffsetY(fallbackDef, portName || "out", fallbackH) };
    }

    function drawWires() {
      while (wireSvg.firstChild) wireSvg.removeChild(wireSvg.firstChild);
      while (wireOverlay.firstChild) wireOverlay.removeChild(wireOverlay.firstChild);
      if (!activeFlow) return;
      const nodeMap = new Map(activeFlow.nodes.map((n) => [n.id, n]));
      const stageRect = canvasStage.getBoundingClientRect();
      const zoom = viewport.zoom || 1;
      for (const edge of activeFlow.edges || []) {
        const from = nodeMap.get(edge.from);
        const to = nodeMap.get(edge.to);
        if (!from || !to) continue;
        const fromDef = nodeDef(from.type);
        const toDef = nodeDef(to.type);
        const h1 = from.collapsed ? 46 : 86;
        const h2 = to.collapsed ? 46 : 86;
        const p1 = getPortCoords(from, "out", edge.fromPort || "out", fromDef, h1, stageRect, zoom);
        const p2 = getPortCoords(to, "in", edge.toPort || "in", toDef, h2, stageRect, zoom);
        const x1 = p1.x;
        const y1 = p1.y;
        const x2 = p2.x;
        const y2 = p2.y;
        const showOuterBubble = Boolean(edge.negated) && x2 - x1 > 34;
        const endX = showOuterBubble ? x2 - 17 : x2;
        const dx = Math.max(40, Math.abs(endX - x1) * 0.45);
        const dAttr = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${endX - dx} ${y2}, ${endX} ${y2}`;
        const midX = Math.round((x1 + endX) / 2);
        const midY = Math.round((y1 + y2) / 2);

        const grp = document.createElementNS("http://www.w3.org/2000/svg", "g");
        let grpCls = "fe-wire-group";
        if (edge.id === selectedEdgeId) grpCls += " is-selected";
        if (edge.negated) grpCls += " is-negated";
        grp.setAttribute("class", grpCls);

        const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
        hit.setAttribute("d", dAttr);
        hit.setAttribute("class", "fe-wire-hit");
        hit.setAttribute("title", "Klicken: Auswählen · Doppelklick / Rechtsklick: Negation (NICHT) umschalten · Entf: Löschen");
        const onSelect = (e) => {
          e.stopPropagation();
          selectedEdgeId = selectedEdgeId === edge.id ? null : edge.id;
          if (selectedEdgeId) selectedIds.clear();
          paintCanvas();
          paintInspector();
        };
        const onToggleNeg = (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleEdgeNegation(edge);
        };
        hit.addEventListener("click", onSelect);
        hit.addEventListener("dblclick", onToggleNeg);
        hit.addEventListener("contextmenu", onToggleNeg);
        grp.appendChild(hit);

        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", dAttr);
        let cls = "fe-wire";
        if (edge.id === selectedEdgeId) cls += " is-selected";
        if (edge.fromPort === "true") cls += " is-port-true";
        if (edge.fromPort === "false") cls += " is-port-false";
        if (edge.negated) cls += " is-negated";
        path.setAttribute("class", cls);
        grp.appendChild(path);

        if (showOuterBubble) {
          const bubble = document.createElementNS("http://www.w3.org/2000/svg", "circle");
          bubble.setAttribute("cx", String(x2 - 12));
          bubble.setAttribute("cy", String(y2));
          bubble.setAttribute("r", "5");
          bubble.setAttribute("class", "fe-wire-neg-bubble");
          bubble.setAttribute("title", "Negation entfernen");
          bubble.addEventListener("click", onToggleNeg);
          grp.appendChild(bubble);
        }

        wireSvg.appendChild(grp);

        // Always-visible clickable chip on every connection to toggle negation directly
        const basePortLabel = edge.fromPort && edge.fromPort !== "out"
          ? (edge.fromPort === "true" ? "Ja" : edge.fromPort === "false" ? "Nein" : edge.fromPort)
          : "";
        const chipText = edge.negated
          ? (basePortLabel ? `NICHT ${basePortLabel}` : "NICHT")
          : (basePortLabel ? `${basePortLabel} · ¬` : "¬");
        const chip = h(
          "button",
          {
            type: "button",
            class:
              "fe-wire-chip" +
              (edge.negated ? " is-negated" : "") +
              (edge.id === selectedEdgeId ? " is-selected" : "") +
              (edge.fromPort === "true" ? " is-port-true" : edge.fromPort === "false" ? " is-port-false" : ""),
            style: `left:${midX}px;top:${midY}px`,
            title: edge.negated
              ? "Negation (NICHT) aufheben — klicken"
              : "Verbindung negieren (NICHT) — klicken",
            "aria-pressed": edge.negated ? "true" : "false",
            onclick: onToggleNeg,
            oncontextmenu: onToggleNeg,
          },
          chipText,
        );
        wireOverlay.appendChild(chip);
      }
    }

    function paintCanvas() {
      applyViewportTransform();
      setChildren(canvasStage, wireSvg, wireOverlay);
      if (!activeFlow) {
        canvasStage.appendChild(h("p", { class: "empty", style: "position:absolute;left:40px;top:40px" }, "Erstelle oder wähle oben einen Flow."));
        return;
      }
      const nodes = activeFlow.nodes || [];
      const showSummaries = modOn("flow_node_summaries") && showSummariesManual;
      const showAdv = modOn("flow_advanced_tools");
      const showBadges = modOn("ui_extra_status_badges");

      // Draw group backdrop rectangles
      if (showAdv) {
        const groups = new Map();
        for (const n of nodes) {
          if (!n.groupId) continue;
          if (!groups.has(n.groupId)) groups.set(n.groupId, { label: n.groupLabel || "Gruppe", color: n.groupColor || "blue", nodes: [] });
          groups.get(n.groupId).nodes.push(n);
        }
        for (const [gid, grp] of groups.entries()) {
          const minX = Math.min(...grp.nodes.map((n) => n.x)) - 16;
          const minY = Math.min(...grp.nodes.map((n) => n.y)) - 30;
          const maxX = Math.max(...grp.nodes.map((n) => n.x)) + NODE_W + 16;
          const maxY = Math.max(...grp.nodes.map((n) => n.y)) + 104;
          const isHex = typeof grp.color === "string" && HEX_COLOR_RE.test(grp.color);
          const hex = resolveGroupHex(grp.color);
          const labelInk = contrastInkForHex(hex);
          const box = h(
            "div",
            {
              class: `fe-group-box${isHex ? "" : ` fe-tint-${grp.color}`}`,
              style: `left:${minX}px;top:${minY}px;width:${maxX - minX}px;height:${maxY - minY}px;--grp-color:${hex};--grp-ink:${labelInk}`,
              onclick: (e) => {
                e.stopPropagation();
                selectedIds = new Set(grp.nodes.map((n) => n.id));
                paintCanvas();
                paintInspector();
              },
            },
            h("span", { class: "fe-group-label is-contrast" }, grp.label),
          );
          canvasStage.appendChild(box);
        }
      }

      for (const node of nodes) {
        const def = nodeDef(node.type);
        const cat = def?.category || "logic";
        const issue = validationIssues.find((i) => i.nodeId === node.id);
        const trace = lastTrace.get(node.id);
        const summaryText = showSummaries ? summarizeNode(node, allDevices, bundles, scenes, automationsList) : "";
        const isSel = selectedIds.has(node.id);
        const isExpanded = expandedDetailIds.has(node.id);
        const nodeH = node.collapsed ? 46 : 86;

        const inPorts = def?.inputPorts?.length ? def.inputPorts : def && def.inputs > 0 ? ["in"] : [];
        const outPorts = def?.outputPorts?.length ? def.outputPorts : def && def.outputs > 0 ? ["out"] : [];
        const hasMultiIn = inPorts.length > 1;
        const hasNamedPorts = inPorts.length > 1 || (outPorts.length > 1 && !outPorts.includes("true"));

        const el = h(
          "div",
          {
            class:
              `fe-node fe-cat-${cat}` +
              (node.color ? ` fe-tint-${node.color}` : "") +
              (isSel ? " is-selected" : "") +
              (node.locked ? " is-locked" : "") +
              (node.collapsed ? " is-collapsed" : "") +
              (inPorts.length > 2 ? " has-multi-in" : hasMultiIn ? " has-dual-in" : "") +
              (hasNamedPorts ? " has-port-labels" : "") +
              (lastTriggeredNodeId === node.id ? " is-last-triggered" : "") +
              (connectFrom?.nodeId === node.id ? " is-connecting" : "") +
              (issue?.level === "error" ? " is-err" : issue?.level === "warning" ? " has-warn" : "") +
              (trace ? (trace.ok ? (trace.active ? " is-ok" : "") : " is-err") : ""),
            style: `left:${node.x}px;top:${node.y}px`,
            tabindex: "0",
            role: "button",
            "data-node-id": node.id,
            "aria-label": `${node.label || def?.label || node.type}`,
            onclick: (e) => {
              e.stopPropagation();
              selectedEdgeId = null;
              if (e.shiftKey || e.metaKey || e.ctrlKey) {
                if (selectedIds.has(node.id)) selectedIds.delete(node.id);
                else selectedIds.add(node.id);
              } else {
                selectedIds = new Set([node.id]);
              }
              paintCanvas();
              paintInspector();
            },
          },
          inPorts.map((inPortName, inIdx) => {
            const topPct = Math.round(((inIdx + 1) / (inPorts.length + 1)) * 100);
            const inLabel = inPortName === "in" ? "" : inPortName.toUpperCase();
            return h("button", {
              type: "button",
              "data-port": inPortName,
              class: "fe-port fe-port-in",
              style: inPorts.length > 1 ? `top:${topPct}%` : "",
              title: inLabel ? `Eingang „${inLabel}“ verbinden` : "Eingang verbinden",
              onclick: (e) => {
                e.stopPropagation();
                if (connectFrom && connectFrom.nodeId !== node.id) {
                  const targetPort = inPortName || "in";
                  const exists = activeFlow.edges.some(
                    (ed) =>
                      ed.from === connectFrom.nodeId &&
                      ed.to === node.id &&
                      (ed.fromPort || "out") === (connectFrom.port || "out") &&
                      (ed.toPort || "in") === targetPort,
                  );
                  if (!exists) {
                    activeFlow.edges.push({
                      id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                      from: connectFrom.nodeId,
                      to: node.id,
                      fromPort: connectFrom.port || "out",
                      toPort: targetPort,
                    });
                    pushHistory();
                  }
                  connectFrom = null;
                  paintCanvas();
                }
              },
            });
          }),
          hasMultiIn
            ? inPorts.map((inPortName, inIdx) => {
                const topPct = Math.round(((inIdx + 1) / (inPorts.length + 1)) * 100);
                return h("span", { class: "fe-port-lbl is-in", style: `top:${topPct}%` }, inPortName.toUpperCase());
              })
            : null,
          h(
            "div",
            { class: "fe-node-head" },
            h("span", { class: "fe-node-cat" }, CAT_LABELS[cat] || cat),
            h(
              "span",
              { class: "fe-node-badges" },
              node.locked ? h("span", { class: "fe-mini-badge", title: "Gesperrt" }, "Fix") : null,
              showBadges && trace ? h("span", { class: "fe-mini-badge " + (trace.ok ? (trace.active ? "ok" : "") : "err") }, trace.ok ? (trace.active ? "OK" : "Aus") : "Fehler") : null,
              showAdv
                ? h("button", {
                    type: "button",
                    class: "fe-collapse-btn",
                    title: node.collapsed ? "Ausklappen" : "Einklappen",
                    onclick: (e) => {
                      e.stopPropagation();
                      node.collapsed = !node.collapsed;
                      pushHistory();
                      paintCanvas();
                    },
                  }, node.collapsed ? "▸" : "▾")
                : null,
            ),
          ),
          h("div", { class: "fe-node-title" }, node.label || def?.label || node.type),
          !node.collapsed && summaryText
            ? h("div", { class: "fe-node-sub tabular", title: summaryText }, summaryText)
            : null,
          !node.collapsed && node.comment
            ? h("div", { class: "fe-node-comment" }, node.comment)
            : null,
          !node.collapsed && isExpanded
            ? h("pre", { class: "fe-node-detail mono" }, JSON.stringify(node.config || {}, null, 2))
            : null,
          !node.collapsed && (node.type === "logic_multi_condition" || node.type === "out_multi_action")
            ? h("button", {
                type: "button",
                class: "fe-detail-toggle",
                onclick: (e) => {
                  e.stopPropagation();
                  if (expandedDetailIds.has(node.id)) expandedDetailIds.delete(node.id);
                  else expandedDetailIds.add(node.id);
                  paintCanvas();
                },
              }, isExpanded ? "Details schließen" : "Konfig-Details")
            : null,
          !node.collapsed && trace
            ? h("div", { class: "fe-node-trace " + (trace.ok ? (trace.active ? "meta-ok" : "muted") : "meta-warn") }, trace.message)
            : null,
          outPorts.map((portName, portIdx) => {
            const topPct = Math.round(((portIdx + 1) / (outPorts.length + 1)) * 100);
            const pLabel =
              portName === "true"
                ? "Ja"
                : portName === "false"
                  ? "Nein"
                  : portName === "default"
                    ? "Sonst"
                    : portName.startsWith("case_")
                      ? `F${Number(portName.slice(5)) + 1}`
                      : portName === "out"
                        ? ""
                        : portName.toUpperCase();
            return h("button", {
              type: "button",
              "data-port": portName,
              class:
                "fe-port fe-port-out" +
                (portName === "true" ? " is-true" : portName === "false" ? " is-false" : "") +
                (connectFrom?.nodeId === node.id && connectFrom.port === portName ? " is-active" : ""),
              style: outPorts.length > 1 ? `top:${topPct}%` : "",
              title: pLabel ? `Ausgang „${pLabel}“ verbinden` : "Ausgang verbinden",
              onclick: (e) => {
                e.stopPropagation();
                if (connectFrom?.nodeId === node.id && connectFrom.port === portName) connectFrom = null;
                else connectFrom = { nodeId: node.id, port: portName };
                paintCanvas();
              },
            });
          }),
          outPorts.length > 1 && !outPorts.includes("true") && !outPorts.includes("default")
            ? outPorts.map((portName, portIdx) => {
                const topPct = Math.round(((portIdx + 1) / (outPorts.length + 1)) * 100);
                return h("span", { class: "fe-port-lbl is-out", style: `top:${topPct}%` }, portName.toUpperCase());
              })
            : null,
        );

        // Smooth single or multi-block drag (respecting lock + snap-to-grid)
        el.addEventListener("pointerdown", (ev) => {
          if (ev.target.closest(".fe-port,.fe-collapse-btn,.fe-detail-toggle")) return;
          if (node.locked) return;
          const startX = ev.clientX;
          const startY = ev.clientY;
          const dragIds = selectedIds.has(node.id) ? Array.from(selectedIds) : [node.id];
          const origins = dragIds
            .map((id) => activeFlow.nodes.find((n) => n.id === id))
            .filter((n) => n && !n.locked)
            .map((n) => ({ node: n, x: n.x, y: n.y }));
          let moved = false;
          const onMove = (me) => {
            const dx = (me.clientX - startX) / viewport.zoom;
            const dy = (me.clientY - startY) / viewport.zoom;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
            for (const o of origins) {
              o.node.x = Math.max(0, snapCoord(o.x + dx, snapGrid));
              o.node.y = Math.max(0, snapCoord(o.y + dy, snapGrid));
              const nodeEl = canvasStage.querySelector(`[data-node-id="${o.node.id}"]`);
              if (nodeEl) {
                nodeEl.style.left = `${o.node.x}px`;
                nodeEl.style.top = `${o.node.y}px`;
              }
            }
            drawWires();
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (moved) {
              pushHistory();
              paintCanvas();
            }
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });

        canvasStage.appendChild(el);
      }
      drawWires();
      requestAnimationFrame(() => drawWires());
    }

    async function paintInspector() {
      const selNodeId = primarySelectedId();
      if (selectedEdgeId && !selNodeId) {
        const edge = activeFlow?.edges?.find((e) => e.id === selectedEdgeId);
        setChildren(
          inspectorHost,
          h("h3", {}, "Verbindung"),
          edge
            ? h("div", { class: "btns", style: "margin:6px 0 8px;flex-wrap:wrap" },
                h("button", {
                  type: "button",
                  class: edge.negated ? "primary sm" : "sm",
                  onclick: () => toggleEdgeNegation(edge),
                }, edge.negated ? "¬ Negation aufheben" : "¬ Verbindung negieren"),
              )
            : null,
          edge
            ? h("label", { class: "check", style: "margin:4px 0 8px" },
                h("input", {
                  type: "checkbox",
                  checked: Boolean(edge.negated),
                  onchange: () => toggleEdgeNegation(edge),
                }),
                "Verbindung negieren (NICHT)",
              )
            : null,
          edge
            ? h("p", { class: "small muted" }, "Kehrt das Signal auf dieser Verbindung um (wahr ↔ falsch). Schnellzugriff: Klick auf „¬“ auf der Linie, Doppelklick, Rechtsklick oder Taste N.")
            : h("p", { class: "small muted" }, "Verbindung ausgewählt."),
          h("button", { type: "button", class: "danger sm", onclick: deleteSelected }, "Verbindung löschen"),
        );
        return;
      }
      const node = activeFlow?.nodes?.find((n) => n.id === selNodeId);
      if (!node) {
        setChildren(
          inspectorHost,
          h("h3", {}, "Eigenschaften"),
          h("p", { class: "small muted" }, selectedIds.size > 1 ? `${selectedIds.size} Blöcke ausgewählt.` : "Wähle einen Block auf der Arbeitsfläche aus."),
          selectedIds.size >= 2 && modOn("flow_advanced_tools")
            ? h("div", { class: "btns", style: "flex-wrap:wrap" },
                h("button", { type: "button", class: "sm", onclick: duplicateSelected }, "Duplizieren"),
                h("button", { type: "button", class: "sm", onclick: groupSelected }, "Gruppieren"),
                h("button", { type: "button", class: "sm", onclick: ungroupSelected }, "Gruppe lösen"),
                h("button", { type: "button", class: "danger sm", onclick: deleteSelected }, "Löschen"),
              )
            : null,
        );
        return;
      }

      const def = nodeDef(node.type);
      const cfg = node.config || (node.config = {});
      const fields = [];
      const upd = (k, v, rerender = false) => {
        cfg[k] = v;
        pushHistory();
        paintCanvas();
        if (rerender) paintInspector();
      };
      const opSelect = (key, defOp = "eq") =>
        h("select", { onchange: (e) => upd(key, e.target.value) },
          [["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"], ["eq", "="], ["neq", "≠"], ["contains", "enthält"]].map(([v, l]) =>
            h("option", { value: v, selected: (cfg[key] || defOp) === v }, l),
          ),
        );
      const deviceSelect = (key, list, label = "Gerät") =>
        h("label", {}, label,
          h("select", { onchange: (e) => upd(key, e.target.value ? Number(e.target.value) : null, true) },
            h("option", { value: "" }, "— wählen —"),
            list.map((d) => h("option", { value: String(d.id), selected: Number(cfg[key]) === d.id }, d.board_id ? `${d.name} (${d.board_id})` : d.name)),
          ),
        );
      const bundleSelect = (key = "bundle_id", label = "Geräte-Bundle") =>
        h("label", {}, label,
          h("select", { onchange: (e) => upd(key, e.target.value ? Number(e.target.value) : null) },
            h("option", { value: "" }, "— Bundle wählen —"),
            bundles.map((b) => h("option", { value: String(b.id), selected: Number(cfg[key]) === b.id }, `${b.name} (${b.type})`)),
          ),
        );
      const parseLoose = (raw) =>
        raw === "true" ? true : raw === "false" ? false : raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;

      fields.push(h("label", {}, "Bezeichnung", h("input", {
        value: node.label,
        maxlength: 80,
        oninput: (e) => { node.label = e.target.value; pushHistory(); paintCanvas(); },
      })));

      if (node.type === "in_pin" || node.type === "out_pin_set" || node.type === "out_pin_reset") {
        fields.push(deviceSelect("device_id", mcuDevices, "Microcontroller"));
        const pins = await getPinsForDevice(Number(cfg.device_id));
        fields.push(h("label", {}, "Pin", h("select", {
          onchange: (e) => upd("pin", e.target.value === "" ? null : Number(e.target.value), true),
        },
          h("option", { value: "" }, pins.length ? "— Pin wählen —" : "Erst Microcontroller wählen"),
          pins.map((p) => h("option", { value: String(p.pin), selected: Number(cfg.pin) === p.pin }, `Pin ${p.pin} · ${p.label} [${p.kind}]`)),
        )));
        if (node.type === "in_pin") {
          fields.push(h("label", {}, "Modus", h("select", { onchange: (e) => upd("mode", e.target.value, true) },
            [["high", "HIGH"], ["low", "LOW"], ["change", "Wechsel"], ["rising", "Steigende Flanke"], ["falling", "Fallende Flanke"], ["analog_threshold", "Analog-Grenzwert"]].map(([v, l]) =>
              h("option", { value: v, selected: (cfg.mode || "rising") === v }, l),
            ),
          )));
          if (cfg.mode === "analog_threshold") {
            fields.push(h("label", {}, "Vergleich", opSelect("op", "gt")), h("label", {}, "Grenzwert", h("input", { type: "number", value: cfg.value ?? 512, oninput: (e) => upd("value", Number(e.target.value)) })));
          }
        } else if (node.type === "out_pin_set") {
          fields.push(h("label", {}, "Wert (0/1 oder PWM)", h("input", { type: "number", value: cfg.value ?? 1, oninput: (e) => upd("value", Number(e.target.value)) })));
        }
      }

      if (["in_sensor", "in_sensor_change", "in_device_state", "in_contact", "in_motion", "logic_condition", "out_device_on", "out_device_off", "out_brightness", "out_color", "out_set_value"].includes(node.type)) {
        fields.push(bundleSelect("bundle_id"));
      }
      if (node.type === "in_sensor" || node.type === "in_sensor_change") {
        fields.push(h("label", {}, "Messgröße", h("input", { value: cfg.metric || "temperature", oninput: (e) => upd("metric", e.target.value) })));
      }
      if (node.type === "in_sensor") {
        fields.push(h("label", {}, "Vergleich", opSelect("op", "gt")));
        fields.push(h("label", {}, "Grenzwert", h("input", { type: "number", step: "0.1", value: cfg.value ?? 24, oninput: (e) => upd("value", Number(e.target.value)) })));
      }
      if (node.type === "in_sensor_change") {
        fields.push(h("label", {}, "Mindeständerung (Δ)", h("input", { type: "number", step: "0.1", min: 0, value: cfg.min_delta ?? 0.1, oninput: (e) => upd("min_delta", Number(e.target.value)) })));
      }
      if (node.type === "in_battery_low") {
        fields.push(bundleSelect("bundle_id", "Sensor-Bundle (optional)"));
        fields.push(deviceSelect("device_id", allDevices, "Oder Gerät"));
        fields.push(h("label", {}, "Schwelle (%)", h("input", { type: "number", min: 1, max: 99, value: cfg.threshold ?? 20, oninput: (e) => upd("threshold", Number(e.target.value)) })));
      }
      if (["in_network", "in_device_online", "in_device_offline", "in_device_reconnected", "in_wifi_rssi"].includes(node.type)) {
        fields.push(deviceSelect("device_id", allDevices));
      }
      if (node.type === "in_device_online") {
        fields.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: cfg.include_reconnect !== false, onchange: (e) => upd("include_reconnect", e.target.checked) }), "Auch bei Reconnect auslösen"));
      }
      if (node.type === "in_wifi_rssi") {
        fields.push(h("label", {}, "Vergleich", opSelect("op", "lt")));
        fields.push(h("label", {}, "RSSI (dBm)", h("input", { type: "number", value: cfg.value ?? -75, oninput: (e) => upd("value", Number(e.target.value)) })));
      }
      if (node.type === "in_device_discovered") {
        fields.push(h("label", {}, "Protokoll", h("select", { onchange: (e) => upd("protocol", e.target.value) },
          [["any", "Alle"], ["mqtt", "MQTT"], ["ble", "BLE"], ["wifi", "WLAN"]].map(([v, l]) => h("option", { value: v, selected: (cfg.protocol || "any") === v }, l)),
        )));
      }
      if (node.type === "in_contact") {
        fields.push(h("label", {}, "Zustand", h("select", { onchange: (e) => upd("expect", e.target.value) },
          h("option", { value: "open", selected: cfg.expect !== "closed" }, "Geöffnet"),
          h("option", { value: "closed", selected: cfg.expect === "closed" }, "Geschlossen"),
        )));
      }
      if (node.type === "in_motion") {
        fields.push(h("label", {}, "Zustand", h("select", { onchange: (e) => upd("expect", e.target.value === "true") },
          h("option", { value: "true", selected: cfg.expect !== false }, "Bewegung erkannt"),
          h("option", { value: "false", selected: cfg.expect === false }, "Keine Bewegung"),
        )));
      }
      if (node.type === "in_schedule") {
        fields.push(h("label", {}, "Art", h("select", { onchange: (e) => upd("mode", e.target.value, true) },
          h("option", { value: "clock", selected: cfg.mode !== "solar" }, "Uhrzeit"),
          h("option", { value: "solar", selected: cfg.mode === "solar" }, "Sonnenauf-/untergang"),
        )));
        if (cfg.mode === "solar") {
          fields.push(h("label", {}, "Ereignis", h("select", { onchange: (e) => upd("solar_event", e.target.value) },
            h("option", { value: "sunrise", selected: cfg.solar_event === "sunrise" }, "Sonnenaufgang"),
            h("option", { value: "sunset", selected: cfg.solar_event !== "sunrise" }, "Sonnenuntergang"),
          )));
          fields.push(h("label", {}, "Versatz (Minuten)", h("input", { type: "number", value: cfg.offset_min ?? 0, oninput: (e) => upd("offset_min", Number(e.target.value)) })));
        } else {
          fields.push(h("label", {}, "Uhrzeit (HH:MM)", h("input", { value: cfg.time_hhmm || "07:00", oninput: (e) => upd("time_hhmm", e.target.value) })));
        }
      }
      if (["in_device_state", "logic_condition", "out_set_value"].includes(node.type)) {
        fields.push(h("label", {}, "Feld", h("input", { value: cfg.field || (node.type === "out_set_value" ? "brightness" : "on"), oninput: (e) => upd("field", e.target.value) })));
        fields.push(h("label", {}, "Wert", h("input", { value: String(cfg.value ?? ""), oninput: (e) => upd("value", parseLoose(e.target.value)) })));
      }
      if (node.type === "logic_if_else" || node.type === "logic_compare") {
        fields.push(h("label", {}, "Vergleich", opSelect("op", node.type === "logic_compare" ? "gt" : "eq")));
        fields.push(h("label", {}, "Vergleichswert", h("input", { value: String(cfg.value ?? ""), oninput: (e) => upd("value", parseLoose(e.target.value)) })));
      }
      if (node.type === "logic_between" || node.type === "logic_random") {
        fields.push(h("label", {}, "Minimum", h("input", { type: "number", value: cfg.min ?? 0, oninput: (e) => upd("min", Number(e.target.value)) })));
        fields.push(h("label", {}, "Maximum", h("input", { type: "number", value: cfg.max ?? 100, oninput: (e) => upd("max", Number(e.target.value)) })));
      }
      if (node.type === "logic_store_var" || node.type === "out_store_var" || node.type === "logic_read_var") {
        fields.push(h("label", {}, "Variablenname", h("input", { value: cfg.name || "status", oninput: (e) => upd("name", e.target.value) })));
        if (node.type !== "logic_read_var") {
          fields.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: cfg.use_input !== false, onchange: (e) => upd("use_input", e.target.checked, true) }), "Eingangswert übernehmen"));
          if (cfg.use_input === false) {
            fields.push(h("label", {}, "Festwert", h("input", { value: String(cfg.value ?? ""), oninput: (e) => upd("value", parseLoose(e.target.value)) })));
          }
        } else {
          fields.push(h("label", {}, "Standardwert", h("input", { value: String(cfg.default_value ?? ""), oninput: (e) => upd("default_value", parseLoose(e.target.value)) })));
        }
      }
      if (node.type === "logic_counter") {
        fields.push(h("label", {}, "Zähler-Name", h("input", { value: cfg.key || "counter_1", oninput: (e) => upd("key", e.target.value) })));
        fields.push(h("label", {}, "Aktion", h("select", { onchange: (e) => upd("action", e.target.value) },
          [["inc", "Hochzählen"], ["dec", "Runterzählen"], ["reset", "Zurücksetzen"]].map(([v, l]) => h("option", { value: v, selected: (cfg.action || "inc") === v }, l)),
        )));
        fields.push(h("label", {}, "Schrittweite", h("input", { type: "number", value: cfg.step ?? 1, oninput: (e) => upd("step", Number(e.target.value)) })));
        fields.push(h("label", {}, "Max-Wert (0 = aus)", h("input", { type: "number", min: 0, value: cfg.max ?? 0, oninput: (e) => upd("max", Number(e.target.value)) })));
      }
      if (node.type === "logic_switch") {
        const casesStr = Array.isArray(cfg.cases) ? cfg.cases.join(", ") : "on, off";
        fields.push(h("label", {}, "Fälle (kommagetrennt)", h("input", { value: casesStr, oninput: (e) => upd("cases", e.target.value.split(",").map((s) => s.trim()).filter(Boolean)) })));
      }
      if (node.type === "logic_debounce") {
        fields.push(h("label", {}, "Zeitfenster (ms)", h("input", { type: "number", min: 0, value: cfg.window_ms ?? 1000, oninput: (e) => upd("window_ms", Number(e.target.value)) })));
      }
      if (node.type === "logic_r_trig" || node.type === "logic_f_trig") {
        fields.push(h("label", { class: "check" },
          h("input", {
            type: "checkbox",
            checked: Boolean(cfg.init_high),
            onchange: (e) => upd("init_high", e.target.checked ? true : false),
          }),
          "Startwert M (vorheriger CLK) = 1",
        ));
      }
      if (node.type === "logic_sr" || node.type === "logic_rs") {
        fields.push(h("label", { class: "check" },
          h("input", {
            type: "checkbox",
            checked: Boolean(cfg.init_q),
            onchange: (e) => upd("init_q", e.target.checked ? true : false),
          }),
          "Startwert Q1 = 1",
        ));
      }
      if (node.type === "logic_ctu" || node.type === "logic_ctd" || node.type === "logic_ctud") {
        fields.push(h("label", {}, "Sollwert PV", h("input", { type: "number", step: 1, value: cfg.pv ?? 5, oninput: (e) => upd("pv", Number(e.target.value)) })));
      }
      if (node.type === "time_ton" || node.type === "time_tof" || node.type === "time_tp") {
        fields.push(h("label", {}, "Vorgabezeit PT (ms)", h("input", { type: "number", min: 0, step: 100, value: cfg.pt_ms ?? 5000, oninput: (e) => upd("pt_ms", Math.max(0, Number(e.target.value))) })));
      }
      if (node.type === "in_mqtt" || node.type === "out_mqtt") {
        fields.push(h("label", {}, "MQTT-Topic", h("input", { value: cfg.topic || "", oninput: (e) => upd("topic", e.target.value) })));
        if (node.type === "in_mqtt") fields.push(h("label", {}, "Textfilter (optional)", h("input", { value: cfg.match || "", oninput: (e) => upd("match", e.target.value) })));
        if (node.type === "out_mqtt") fields.push(h("label", {}, "Payload", h("input", { value: String(cfg.payload ?? ""), oninput: (e) => upd("payload", e.target.value) })));
      }
      if (node.type === "out_brightness") {
        fields.push(h("label", {}, "Helligkeit (%)", h("input", { type: "number", min: 0, max: 100, value: cfg.brightness ?? 80, oninput: (e) => upd("brightness", Number(e.target.value)) })));
      }
      if (node.type === "out_color") {
        fields.push(h("label", {}, "Farbe (HEX)", h("input", { type: "color", value: /^#[0-9a-f]{6}$/i.test(String(cfg.color || "")) ? cfg.color : "#ff8800", oninput: (e) => upd("color", e.target.value) })));
      }
      if (node.type === "out_notify" || node.type === "out_push_notify") {
        fields.push(h("label", {}, "Titel", h("input", { value: cfg.title || "", oninput: (e) => upd("title", e.target.value) })));
        fields.push(h("label", {}, "Nachricht", h("textarea", { rows: 3, value: cfg.message || "", oninput: (e) => upd("message", e.target.value) })));
        if (node.type === "out_notify") {
          fields.push(h("label", {}, "Kanal", h("select", { onchange: (e) => upd("channel", e.target.value) },
            [["all", "Alle"], ["push", "Push"], ["telegram", "Telegram"], ["email", "E-Mail"]].map(([v, l]) => h("option", { value: v, selected: (cfg.channel || "all") === v }, l)),
          )));
        }
      }
      if (node.type === "out_scene") {
        fields.push(h("label", {}, "Szene", h("select", { onchange: (e) => upd("scene_id", e.target.value ? Number(e.target.value) : null) },
          h("option", { value: "" }, "— Szene wählen —"),
          scenes.map((s) => h("option", { value: String(s.id), selected: Number(cfg.scene_id) === s.id }, s.name)),
        )));
      }
      if (node.type === "out_automation") {
        fields.push(h("label", {}, "Automation", h("select", { onchange: (e) => upd("automation_id", e.target.value ? Number(e.target.value) : null) },
          h("option", { value: "" }, "— Automation wählen —"),
          automationsList.map((a) => h("option", { value: String(a.id), selected: Number(cfg.automation_id) === a.id }, a.name)),
        )));
      }
      if (node.type === "time_timer" || node.type === "time_countdown") {
        fields.push(h("label", {}, "Sekunden", h("input", { type: "number", min: 0, max: node.type === "time_countdown" ? 86400 : 300, value: cfg.seconds ?? 5, oninput: (e) => upd("seconds", Number(e.target.value)) })));
      }
      if (node.type === "time_countdown") {
        fields.push(h("label", {}, "Countdown-Name (optional, persistent)", h("input", { value: cfg.key || "", maxlength: 48, placeholder: "z. B. Flurlicht", oninput: (e) => upd("key", e.target.value.trim()) })));
        fields.push(h("label", {}, "Modus", h("select", { onchange: (e) => upd("action", e.target.value) },
          [["", "Sofort herunterzählen"], ["start", "Starten & merken (neustartfest)"], ["status", "Restzeit / Ablauf prüfen"], ["cancel", "Abbrechen"]].map(([v, l]) =>
            h("option", { value: v, selected: (cfg.action || "") === v }, l),
          ),
        )));
      }
      if (node.type === "time_delay") {
        fields.push(h("label", {}, "Verzögerung (ms)", h("input", { type: "number", min: 0, max: 300000, value: cfg.delay_ms ?? 2000, oninput: (e) => upd("delay_ms", Number(e.target.value)) })));
      }
      if (node.type === "time_interval") {
        fields.push(h("label", {}, "Mindestabstand (s)", h("input", { type: "number", min: 0, value: cfg.interval_s ?? 60, oninput: (e) => upd("interval_s", Number(e.target.value)) })));
      }
      if (node.type === "time_clock") {
        fields.push(h("label", {}, "Von (HH:MM)", h("input", { value: cfg.after_hhmm || "07:00", oninput: (e) => upd("after_hhmm", e.target.value) })));
        fields.push(h("label", {}, "Bis (HH:MM)", h("input", { value: cfg.before_hhmm || "22:00", oninput: (e) => upd("before_hhmm", e.target.value) })));
      }
      if (node.type === "time_weekdays") {
        const curDays = new Set(Array.isArray(cfg.weekdays) ? cfg.weekdays.map(Number) : [1, 2, 3, 4, 5]);
        fields.push(h("div", { class: "fe-weekdays-row" }, WEEKDAY_SHORT.map((lbl, idx) =>
          h("button", {
            type: "button",
            class: "sm " + (curDays.has(idx) ? "primary" : "ghost"),
            onclick: () => {
              if (curDays.has(idx)) curDays.delete(idx);
              else curDays.add(idx);
              upd("weekdays", Array.from(curDays).sort(), true);
            },
          }, lbl),
        )));
      }
      if (node.type === "time_stopwatch") {
        fields.push(h("label", {}, "Stoppuhr-Name", h("input", { value: cfg.key || "sw_1", oninput: (e) => upd("key", e.target.value) })));
        fields.push(h("label", {}, "Aktion", h("select", { onchange: (e) => upd("action", e.target.value) },
          [["toggle", "Start/Stop"], ["start", "Starten"], ["stop", "Stoppen"], ["read", "Ablesen"]].map(([v, l]) => h("option", { value: v, selected: (cfg.action || "toggle") === v }, l)),
        )));
      }
      if (node.type === "time_repeat") {
        fields.push(h("label", {}, "Wiederholungen", h("input", { type: "number", min: 1, max: 10, value: cfg.count ?? 2, oninput: (e) => upd("count", Number(e.target.value)) })));
        fields.push(h("label", {}, "Abstand (ms)", h("input", { type: "number", min: 0, max: 10000, value: cfg.interval_ms ?? 500, oninput: (e) => upd("interval_ms", Number(e.target.value)) })));
      }
      if (node.type === "time_wait_event") {
        fields.push(h("label", {}, "Ereignistyp", h("select", { onchange: (e) => upd("event_type", e.target.value) },
          [["sensor", "Sensor"], ["pin", "Pin"], ["mqtt", "MQTT"], ["device", "Gerät"]].map(([v, l]) => h("option", { value: v, selected: (cfg.event_type || "sensor") === v }, l)),
        )));
        fields.push(h("label", {}, "Timeout (s)", h("input", { type: "number", min: 1, max: 60, value: cfg.timeout_s ?? 5, oninput: (e) => upd("timeout_s", Number(e.target.value)) })));
      }
      if (node.type === "time_timeout") {
        fields.push(h("label", {}, "Max. Laufzeit (ms)", h("input", { type: "number", min: 50, value: cfg.max_ms ?? 5000, oninput: (e) => upd("max_ms", Number(e.target.value)) })));
      }

      // Advanced metadata controls (comment, color, lock)
      const applyGroupMeta = (patch) => {
        if (!node.groupId || !activeFlow) return;
        for (const n of activeFlow.nodes) {
          if (n.groupId === node.groupId) {
            if ("groupLabel" in patch) n.groupLabel = patch.groupLabel;
            if ("groupColor" in patch) n.groupColor = patch.groupColor;
          }
        }
        pushHistory();
        paintCanvas();
      };

      const advFields = modOn("flow_advanced_tools")
        ? [
            h("hr", { class: "fe-sep" }),
            h("label", {}, "Farbkategorie", h("select", {
              onchange: (e) => { node.color = e.target.value || undefined; pushHistory(); paintCanvas(); },
            }, COLOR_OPTIONS.map(([v, l]) => h("option", { value: v, selected: (node.color || "") === v }, l)))),
            node.groupId
              ? h("label", {}, "Gruppenname", h("input", {
                  value: node.groupLabel || "",
                  maxlength: 60,
                  placeholder: "Gruppe",
                  oninput: (e) => applyGroupMeta({ groupLabel: e.target.value.trim() || "Gruppe" }),
                }))
              : null,
            node.groupId
              ? h("label", {}, "Gruppenfarbe (Preset)", h("select", {
                  onchange: (e) => {
                    if (e.target.value) applyGroupMeta({ groupColor: e.target.value });
                  },
                }, COLOR_OPTIONS.filter(([v]) => v !== "").map(([v, l]) => h("option", { value: v, selected: (node.groupColor || "blue") === v }, l))))
              : null,
            node.groupId && modOn("flow_custom_group_colors")
              ? h("label", { class: "fe-color-row" },
                  h("span", {}, "Freie Gruppenfarbe"),
                  h("input", {
                    type: "color",
                    "aria-label": "Freie Gruppenfarbe wählen",
                    value: resolveGroupHex(node.groupColor || "blue"),
                    oninput: (e) => applyGroupMeta({ groupColor: e.target.value }),
                  }),
                )
              : null,
            h("label", {}, "Kommentar / Notiz", h("input", {
              value: node.comment || "",
              maxlength: 200,
              placeholder: "Kurze Notiz direkt am Block …",
              oninput: (e) => { node.comment = e.target.value || undefined; pushHistory(); paintCanvas(); },
            })),
            h("label", { class: "check" }, h("input", {
              type: "checkbox",
              checked: Boolean(node.locked),
              onchange: (e) => { node.locked = e.target.checked || undefined; pushHistory(); paintCanvas(); },
            }), "Block sperren (Verschieben/Löschen verhindern)"),
          ]
        : [];

      const pinHints = BLOCK_PIN_HELP[node.type] || null;
      const helpBox = h(
        "div",
        { class: "fe-block-help" },
        h("div", { class: "fe-block-help-title" }, "So funktioniert dieser Block"),
        h("p", { class: "fe-block-help-desc" }, def?.description || "Kein Hilfetext hinterlegt."),
        pinHints
          ? h(
              "ul",
              { class: "fe-block-help-pins" },
              pinHints.map((line) => h("li", {}, line)),
            )
          : null,
      );

      setChildren(
        inspectorHost,
        h("h3", {}, def?.label || node.type),
        helpBox,
        h("div", { class: "fe-insp-fields" }, fields, advFields),
        h("div", { class: "btns", style: "margin-top:10px;flex-wrap:wrap" },
          h("button", { type: "button", class: "sm", onclick: duplicateSelected }, "Duplizieren"),
          node.groupId ? h("button", { type: "button", class: "sm", onclick: ungroupSelected }, "Gruppe lösen") : null,
          h("button", { type: "button", class: "danger sm", onclick: deleteSelected }, "Löschen"),
        ),
      );
    }

    const onFlowKeydown = (e) => {
      if (!root.isConnected) {
        window.removeEventListener("keydown", onFlowKeydown);
        return;
      }
      const t = e.target;
      if (t) {
        const tag = String(t.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || t.isContentEditable) return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); copySelected(); return; }
      if (mod && e.key.toLowerCase() === "v") { e.preventDefault(); pasteClipboard(); return; }
      if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); duplicateSelected(); return; }
      if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); persistFlow(false); return; }
      if (!mod && e.key.toLowerCase() === "n" && selectedEdgeId) {
        const edge = activeFlow?.edges?.find((ed) => ed.id === selectedEdgeId);
        if (edge) { e.preventDefault(); toggleEdgeNegation(edge); return; }
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (deleteSelected()) e.preventDefault();
      }
    };
    if (window.__shFlowEditorKeyHandler) window.removeEventListener("keydown", window.__shFlowEditorKeyHandler);
    window.__shFlowEditorKeyHandler = onFlowKeydown;
    window.addEventListener("keydown", onFlowKeydown);

    function addNodeFromCatalog(item, x, y) {
      if (!activeFlow || !item) return;
      const n = {
        id: `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        type: item.type,
        label: item.label,
        x: Math.max(0, snapCoord(x, snapGrid)),
        y: Math.max(0, snapCoord(y, snapGrid)),
        config: JSON.parse(JSON.stringify(item.defaultConfig || {})),
      };
      activeFlow.nodes.push(n);
      selectedIds = new Set([n.id]);
      selectedEdgeId = null;
      pushHistory();
      paintCanvas();
      paintInspector();
    }

    function paintPalette() {
      root.querySelectorAll(".fe-cat-filters button[data-cat]").forEach((btn) => {
        const active = btn.getAttribute("data-cat") === catFilter;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
      const q = searchQuery.trim().toLowerCase();
      const filtered = catalog.filter((c) => {
        if (catFilter !== "all" && c.category !== catFilter) return false;
        return !q || c.label.toLowerCase().includes(q) || c.description.toLowerCase().includes(q);
      });
      const groups = ["input", "logic", "time", "output"].map((cat) => {
        const items = filtered.filter((c) => c.category === cat);
        if (!items.length) return null;
        return h(
          "div",
          { class: "fe-pal-group" },
          h("div", { class: "fe-pal-head" }, `${CAT_LABELS[cat]} (${items.length})`),
          items.map((item) =>
            h("button", {
              type: "button",
              draggable: "true",
              class: `fe-pal-item fe-cat-${cat}`,
              title: `${item.description} (Ziehen oder klicken zum Hinzufügen)`,
              ondragstart: (e) => {
                if (e.dataTransfer) {
                  e.dataTransfer.setData("application/x-sh-flow-node", item.type);
                  e.dataTransfer.setData("text/plain", item.type);
                  e.dataTransfer.effectAllowed = "copy";
                }
              },
              onclick: () => {
                if (!activeFlow) return;
                addNodeFromCatalog(
                  item,
                  60 + (activeFlow.nodes.length % 4) * 60,
                  60 + (activeFlow.nodes.length % 5) * 50,
                );
              },
            }, item.label),
          ),
        );
      });
      setChildren(paletteListHost, groups);
    }

    function paint() {
      const canvasViewport = h(
        "div",
        {
          class: "fe-viewport" + (showGrid ? "" : " no-grid"),
          onclick: () => {
            connectFrom = null;
            selectedIds.clear();
            selectedEdgeId = null;
            paintCanvas();
            paintInspector();
          },
        },
        canvasStage,
      );
      viewportHostEl = canvasViewport;

      // Drag & drop blocks from side menu onto the canvas
      canvasViewport.addEventListener("dragover", (ev) => {
        if (!activeFlow) return;
        const dt = ev.dataTransfer;
        const hasType =
          dt &&
          (Array.from(dt.types || []).includes("application/x-sh-flow-node") ||
            Array.from(dt.types || []).includes("text/plain"));
        if (!hasType) return;
        ev.preventDefault();
        dt.dropEffect = "copy";
        canvasViewport.classList.add("is-drop-target");
      });
      canvasViewport.addEventListener("dragleave", (ev) => {
        if (!canvasViewport.contains(ev.relatedTarget)) {
          canvasViewport.classList.remove("is-drop-target");
        }
      });
      canvasViewport.addEventListener("drop", (ev) => {
        canvasViewport.classList.remove("is-drop-target");
        if (!activeFlow) return;
        const dt = ev.dataTransfer;
        const nodeType = dt ? dt.getData("application/x-sh-flow-node") || dt.getData("text/plain") : "";
        const item = catalog.find((c) => c.type === nodeType);
        if (!item) return;
        ev.preventDefault();
        const stageRect = canvasStage.getBoundingClientRect();
        const zoom = viewport.zoom || 1;
        const x = (ev.clientX - stageRect.left) / zoom - NODE_W / 2;
        const y = (ev.clientY - stageRect.top) / zoom - 36;
        addNodeFromCatalog(item, x, y);
      });

      // Mouse wheel zoom
      canvasViewport.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.08 : 0.92;
        viewport.zoom = Math.max(0.35, Math.min(1.8, Math.round(viewport.zoom * factor * 100) / 100));
        applyViewportTransform();
      }, { passive: false });

      // Pan canvas on drag
      canvasViewport.addEventListener("pointerdown", (ev) => {
        if (ev.target !== canvasViewport && ev.target !== wireSvg) return;
        const sx = ev.clientX;
        const sy = ev.clientY;
        const ox = viewport.x;
        const oy = viewport.y;
        const onMove = (me) => {
          viewport.x = ox + (me.clientX - sx);
          viewport.y = oy + (me.clientY - sy);
          applyViewportTransform();
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });

      const showAdv = modOn("flow_advanced_tools");
      const showAutoLayout = modOn("flow_auto_layout");

      setChildren(
        root,
        h(
          "div",
          { class: "fe-shell" },
          h(
            "div",
            { class: "bar fe-toolbar" },
            h(
              "div",
              { class: "bar-actions", style: "flex-wrap:wrap" },
              h("h1", {}, "Flow-Editor"),
              h("select", {
                class: "sm",
                "aria-label": "Flow wählen",
                onchange: (e) => switchFlow(Number(e.target.value)),
              }, flows.length
                ? flows.map((f) => h("option", { value: String(f.id), selected: activeFlow?.id === f.id }, `${f.name}${f.enabled === false ? " [Pausiert]" : ""} (${f.kind === "scene" ? "Szene" : "Auto"})`))
                : h("option", { value: "" }, "Kein Flow vorhanden")),
              h("button", { type: "button", class: "sm", onclick: () => createFlow("automation") }, "+ Automation"),
              h("button", { type: "button", class: "sm", onclick: () => createFlow("scene") }, "+ Szene"),
              showAdv ? h("button", { type: "button", class: "sm", onclick: openTemplatesDialog }, "Vorlagen") : null,
              saveStatusEl,
            ),
            h(
              "div",
              { class: "bar-actions", style: "flex-wrap:wrap" },
              h("button", { type: "button", class: "sm ghost", title: "Rückgängig (Strg+Z)", onclick: undo }, "↶"),
              h("button", { type: "button", class: "sm ghost", title: "Wiederholen (Strg+Umschalt+Z)", onclick: redo }, "↷"),
              h("button", { type: "button", class: "sm ghost", title: "Raster umschalten", onclick: () => { showGrid = !showGrid; canvasViewport.classList.toggle("no-grid", !showGrid); } }, "Raster"),
              h("button", { type: "button", class: "sm ghost" + (snapGrid ? " is-active" : ""), title: "Am Raster einrasten", onclick: () => { snapGrid = !snapGrid; paint(); } }, "Snap"),
              modOn("flow_node_summaries")
                ? h("button", {
                    type: "button",
                    class: "sm ghost" + (showSummariesManual ? " is-active" : ""),
                    title: "Konfigurationsübersicht auf Blöcken ein-/ausblenden (blendet beim Herauszoomen automatisch aus)",
                    "aria-pressed": String(showSummariesManual),
                    onclick: () => {
                      showSummariesManual = !showSummariesManual;
                      try {
                        localStorage.setItem("sh_fe_show_summaries", showSummariesManual ? "1" : "0");
                      } catch {
                        // ignore storage quota errors
                      }
                      paint();
                    },
                  }, "Infos")
                : null,
              showAutoLayout ? h("button", { type: "button", class: "sm ghost", title: "Blöcke automatisch anordnen", onclick: () => {
                if (!activeFlow) return;
                clientAutoLayout(activeFlow.nodes, activeFlow.edges, catalog);
                pushHistory();
                paintCanvas();
                zoomToFit();
                toast("Blöcke ausgerichtet.", "success");
              } }, "Anordnen") : null,
              showAutoLayout ? h("button", { type: "button", class: "sm ghost", title: "Alle Blöcke einpassen", onclick: zoomToFit }, "Einpassen") : null,
              showAdv && activeFlow ? h("button", { type: "button", class: "sm ghost", title: "Flow duplizieren", onclick: duplicateActiveFlow }, "Kopie") : null,
              showAdv && activeFlow ? h("button", { type: "button", class: "sm ghost", title: "Exportieren", onclick: exportActiveFlow }, "Export") : null,
              showAdv ? h("button", { type: "button", class: "sm ghost", title: "Importieren", onclick: openImportDialog }, "Import") : null,
              showAdv && activeFlow ? h("button", { type: "button", class: "sm ghost danger", title: "Flow löschen", onclick: deleteActiveFlow }, "Löschen") : null,
              activeFlow ? h("button", {
                type: "button",
                class: "sm",
                onclick: async () => {
                  const saved = await persistFlow(true);
                  if (!saved) {
                    toast("Bitte erst Speicherfehler beheben.", "error");
                    return;
                  }
                  const res = await api(`/api/flows/${activeFlow.id}/run`, "POST", { dry_run: true });
                  lastTraceList = res.trace || [];
                  lastTrace = new Map(lastTraceList.map((t) => [t.node_id, t]));
                  const lastActive = [...lastTraceList].reverse().find((t) => t.active);
                  lastTriggeredNodeId = lastActive?.node_id || null;
                  showTraceDrawer = true;
                  toast("Testlauf (Simulation) abgeschlossen.", "success");
                  paintCanvas();
                  paintTraceDrawer();
                },
              }, "Testen") : null,
              activeFlow ? h("button", {
                type: "button",
                class: "sm primary",
                onclick: async () => {
                  const saved = await persistFlow(false);
                  if (!saved) return;
                  const res = await api(`/api/flows/${activeFlow.id}/run`, "POST", { dry_run: false });
                  lastTraceList = res.trace || [];
                  lastTrace = new Map(lastTraceList.map((t) => [t.node_id, t]));
                  const lastActive = [...lastTraceList].reverse().find((t) => t.active);
                  lastTriggeredNodeId = lastActive?.node_id || null;
                  showTraceDrawer = true;
                  toast(res.ok ? `Flow ausgeführt (${res.executed_outputs} Ausgang/Ausgänge).` : "Flow mit Fehlern ausgeführt.", res.ok ? "success" : "error");
                  paintCanvas();
                  paintTraceDrawer();
                },
              }, svgIcon("play", 14), "Ausführen") : null,
            ),
          ),
          bannerHost,
          h(
            "div",
            { class: "fe-workspace" },
            h(
              "aside",
              { class: "fe-palette" },
              h("input", {
                type: "search",
                class: "sm",
                placeholder: "Blöcke suchen …",
                value: searchQuery,
                oninput: (e) => { searchQuery = e.target.value; paintPalette(); },
              }),
              h("div", { class: "fe-cat-filters" },
                [["all", "Alle"], ["input", "Ein"], ["logic", "Logik"], ["time", "Zeit"], ["output", "Aus"]].map(([id, lbl]) =>
                  h("button", {
                    type: "button",
                    "data-cat": id,
                    "aria-pressed": catFilter === id ? "true" : "false",
                    class: "sm ghost" + (catFilter === id ? " is-active" : ""),
                    onclick: () => { catFilter = id; paintPalette(); },
                  }, lbl),
                ),
              ),
              paletteListHost,
            ),
            canvasViewport,
            inspectorHost,
          ),
          traceDrawerHost,
        ),
      );
      paintStatusBanner();
      paintPalette();
      paintCanvas();
      paintInspector();
      paintTraceDrawer();
    }

    await loadMeta();
    paint();
    if (activeFlow && Array.isArray(activeFlow.nodes) && activeFlow.nodes.length) {
      requestAnimationFrame(() => zoomToFit());
    }
  }

  window.SHFlowEditor = { renderFlowEditorView };
})();
