(function () {
  "use strict";

  const CAT_LABELS = {
    input: "Eingänge",
    logic: "Logik",
    time: "Zeit",
    output: "Ausgänge",
  };

  async function renderFlowEditorView(ctx) {
    const { root, h, setChildren, api, svgIcon, toast, kindDefault = "automation" } = ctx;
    let catalog = [];
    let flows = [];
    let activeFlow = null;
    let devices = [];
    let bundles = [];
    let scenes = [];
    let automationsList = [];
    let pinCache = new Map();

    let selectedNodeId = null;
    let connectFromId = null;
    let searchQuery = "";
    let viewport = { x: 20, y: 20, zoom: 1 };
    let history = [];
    let historyIdx = -1;
    let saveTimer = null;
    let saveStatus = "Gespeichert";
    let validationIssues = [];
    let lastTrace = new Map();

    const saveStatusEl = h("span", { class: "small muted" }, saveStatus);

    function setSaveStatus(txt) {
      saveStatus = txt;
      saveStatusEl.textContent = txt;
    }

    async function loadMeta() {
      const [catRes, flowRes, devRes, scRes, auRes] = await Promise.all([
        api("/api/flows/catalog"),
        api("/api/flows"),
        api("/api/admin/devices").catch(() => ({ devices: [] })),
        api("/api/scenes").catch(() => ({ scenes: [] })),
        api("/api/automations").catch(() => ({ automations: [] })),
      ]);
      catalog = catRes.nodes || [];
      flows = flowRes.flows || [];
      devices = (devRes.devices || []).filter((d) => d.kind === "microcontroller");
      scenes = scRes.scenes || [];
      automationsList = auRes.automations || [];
      // Gather bundles across accessible devices via admin overview fallback
      const ov = await api("/api/admin/overview").catch(() => ({ bundles: [] }));
      bundles = ov.bundles || [];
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
    }

    function pushHistory() {
      const s = snapshot();
      if (!s) return;
      if (history[historyIdx] === s) return;
      history = history.slice(0, historyIdx + 1);
      history.push(s);
      if (history.length > 40) history.shift();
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
      setSaveStatus("Ungespeichert …");
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => persistFlow(true), 650);
    }

    async function persistFlow(silent = true) {
      if (!activeFlow) return;
      try {
        setSaveStatus("Speichert …");
        const res = await api(`/api/flows/${activeFlow.id}`, "PUT", {
          name: activeFlow.name,
          enabled: activeFlow.enabled,
          nodes: activeFlow.nodes,
          edges: activeFlow.edges,
          viewport,
        });
        validationIssues = res.validation?.issues || [];
        if (res.flow) {
          flows = flows.map((f) => (f.id === res.flow.id ? res.flow : f));
        }
        setSaveStatus(res.validation?.ok === false ? "Fehler prüfen" : "Gespeichert");
        paintStatusBanner();
        if (!silent) toast("Flow gespeichert.", "success");
      } catch (err) {
        setSaveStatus("Speicherfehler");
        toast(err.message || "Speichern fehlgeschlagen.", "error");
      }
    }

    async function createFlow(kind = kindDefault) {
      const label = kind === "scene" ? "Neuer Szenen-Flow" : "Neuer Automations-Flow";
      const name = window.prompt("Name für den neuen Flow:", label);
      if (!name || !name.trim()) return;
      const res = await api("/api/flows", "POST", {
        kind,
        name: name.trim(),
        nodes: [],
        edges: [],
      });
      if (res.flow) {
        flows.unshift(res.flow);
        activeFlow = res.flow;
        selectedNodeId = null;
        lastTrace.clear();
        validationIssues = res.validation?.issues || [];
        viewport = { x: 20, y: 20, zoom: 1 };
        resetHistory();
        toast(`Flow „${res.flow.name}“ erstellt.`, "success");
        paint();
      }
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

    const canvasStage = h("div", { class: "fe-stage" });
    const wireSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    wireSvg.setAttribute("class", "fe-wires");
    const inspectorHost = h("aside", { class: "fe-inspector" });
    const bannerHost = h("div", { class: "fe-banner-host" });
    const paletteListHost = h("div", { class: "fe-palette-list" });

    function paintStatusBanner() {
      const errs = validationIssues.filter((i) => i.level === "error");
      const warns = validationIssues.filter((i) => i.level === "warning");
      if (!errs.length && !warns.length) {
        setChildren(bannerHost);
        return;
      }
      setChildren(
        bannerHost,
        h(
          "div",
          { class: "notice-box " + (errs.length ? "warn" : "") },
          `${errs.length} Fehler · ${warns.length} Hinweise: ${[...errs, ...warns].slice(0, 3).map((i) => i.message).join(" | ")}`,
        ),
      );
    }

    function drawWires() {
      while (wireSvg.firstChild) wireSvg.removeChild(wireSvg.firstChild);
      if (!activeFlow) return;
      const nodeMap = new Map(activeFlow.nodes.map((n) => [n.id, n]));
      for (const edge of activeFlow.edges || []) {
        const from = nodeMap.get(edge.from);
        const to = nodeMap.get(edge.to);
        if (!from || !to) continue;
        const x1 = from.x + 196;
        const y1 = from.y + 34;
        const x2 = to.x;
        const y2 = to.y + 34;
        const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`);
        path.setAttribute("class", "fe-wire");
        path.setAttribute("title", "Klicken zum Entfernen der Verbindung");
        path.addEventListener("click", (e) => {
          e.stopPropagation();
          activeFlow.edges = activeFlow.edges.filter((x) => x.id !== edge.id);
          pushHistory();
          drawWires();
        });
        wireSvg.appendChild(path);
      }
    }

    function paintCanvas() {
      canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
      setChildren(canvasStage, wireSvg);
      if (!activeFlow) {
        canvasStage.appendChild(h("p", { class: "empty", style: "position:absolute;left:40px;top:40px" }, "Erstelle oder wähle oben einen Flow."));
        return;
      }

      const nodes = activeFlow.nodes || [];
      for (const node of nodes) {
        const def = nodeDef(node.type);
        const cat = def?.category || "logic";
        const issue = validationIssues.find((i) => i.nodeId === node.id);
        const trace = lastTrace.get(node.id);
        const el = h(
          "div",
          {
            class:
              `fe-node fe-cat-${cat}` +
              (selectedNodeId === node.id ? " is-selected" : "") +
              (connectFromId === node.id ? " is-connecting" : "") +
              (issue?.level === "error" ? " has-error" : ""),
            style: `left:${node.x}px;top:${node.y}px`,
            tabindex: "0",
            role: "button",
            "aria-label": `${node.label || def?.label || node.type} (Entf zum Löschen)`,
            onclick: (e) => {
              e.stopPropagation();
              selectedNodeId = node.id;
              paintCanvas();
              paintInspector();
            },
          },
          def && def.inputs > 0
            ? h("button", {
                type: "button",
                class: "fe-port fe-port-in",
                title: "Eingang verbinden",
                onclick: (e) => {
                  e.stopPropagation();
                  if (connectFromId && connectFromId !== node.id) {
                    const exists = activeFlow.edges.some((ed) => ed.from === connectFromId && ed.to === node.id);
                    if (!exists) {
                      activeFlow.edges.push({
                        id: `e_${Date.now().toString(36)}`,
                        from: connectFromId,
                        to: node.id,
                      });
                      pushHistory();
                    }
                    connectFromId = null;
                    paintCanvas();
                  }
                },
              })
            : null,
          h("div", { class: "fe-node-cat" }, CAT_LABELS[cat] || cat),
          h("div", { class: "fe-node-title" }, node.label || def?.label || node.type),
          node.type === "in_pin" && node.config?.pin != null
            ? h("div", { class: "fe-node-sub tabular" }, `MCU #${node.config.device_id || "?"} · Pin ${node.config.pin} · ${node.config.mode || "change"}`)
            : null,
          trace
            ? h("div", { class: "fe-node-trace " + (trace.ok ? (trace.active ? "meta-ok" : "muted") : "meta-warn") }, trace.message)
            : null,
          def && def.outputs > 0
            ? h("button", {
                type: "button",
                class: "fe-port fe-port-out",
                title: "Ausgang verbinden (danach Ziel-Eingang klicken)",
                onclick: (e) => {
                  e.stopPropagation();
                  connectFromId = connectFromId === node.id ? null : node.id;
                  paintCanvas();
                },
              })
            : null,
        );

        // Smooth node drag
        el.addEventListener("pointerdown", (ev) => {
          if (ev.target.closest(".fe-port")) return;
          const startX = ev.clientX;
          const startY = ev.clientY;
          const origX = node.x;
          const origY = node.y;
          let moved = false;
          const onMove = (me) => {
            const dx = (me.clientX - startX) / viewport.zoom;
            const dy = (me.clientY - startY) / viewport.zoom;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
            node.x = Math.max(0, Math.round(origX + dx));
            node.y = Math.max(0, Math.round(origY + dy));
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
            drawWires();
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            if (moved) pushHistory();
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        });

        canvasStage.appendChild(el);
      }
      drawWires();
    }

    async function paintInspector() {
      const node = activeFlow?.nodes?.find((n) => n.id === selectedNodeId);
      if (!node) {
        setChildren(inspectorHost, h("h3", {}, "Eigenschaften"), h("p", { class: "small muted" }, "Wähle einen Block auf der Arbeitsfläche aus, um ihn zu konfigurieren."));
        return;
      }
      const def = nodeDef(node.type);
      const cfg = node.config || (node.config = {});
      const fields = [];

      const lblIn = h("input", {
        value: node.label,
        maxlength: 80,
        oninput: (e) => {
          node.label = e.target.value;
          pushHistory();
          paintCanvas();
        },
      });
      fields.push(h("label", {}, "Bezeichnung", lblIn));

      const upd = (k, v, rerender = false) => {
        cfg[k] = v;
        pushHistory();
        paintCanvas();
        if (rerender) paintInspector();
      };

      if (node.type === "in_pin" || node.type === "out_pin_set" || node.type === "out_pin_reset") {
        const devSel = h(
          "select",
          { onchange: (e) => upd("device_id", e.target.value ? Number(e.target.value) : null, true) },
          h("option", { value: "" }, "— Microcontroller wählen —"),
          devices.map((d) => h("option", { value: String(d.id), selected: Number(cfg.device_id) === d.id }, `${d.name} (${d.board_id})`)),
        );
        fields.push(h("label", {}, "Microcontroller", devSel));

        const pins = await getPinsForDevice(Number(cfg.device_id));
        const pinSel = h(
          "select",
          { onchange: (e) => upd("pin", e.target.value === "" ? null : Number(e.target.value), true) },
          h("option", { value: "" }, pins.length ? "— Pin wählen —" : "Erst Microcontroller wählen"),
          pins.map((p) =>
            h(
              "option",
              { value: String(p.pin), selected: Number(cfg.pin) === p.pin },
              `Pin ${p.pin} · ${p.label} [${p.kind}]${p.assigned_bundle ? ` (${p.assigned_bundle})` : ""}`,
            ),
          ),
        );
        fields.push(h("label", {}, "Pin", pinSel));

        if (node.type === "in_pin") {
          const modeSel = h(
            "select",
            { onchange: (e) => upd("mode", e.target.value, true) },
            [
              ["high", "HIGH / TRUE"],
              ["low", "LOW / FALSE"],
              ["change", "Zustandswechsel"],
              ["rising", "Steigende Flanke"],
              ["falling", "Fallende Flanke"],
              ["analog_threshold", "Analog-Grenzwert"],
            ].map(([v, l]) => h("option", { value: v, selected: (cfg.mode || "rising") === v }, l)),
          );
          fields.push(h("label", {}, "Auslöser-Modus", modeSel));
          if (cfg.mode === "analog_threshold") {
            fields.push(
              h("label", {}, "Vergleich", h("select", { onchange: (e) => upd("op", e.target.value) },
                [["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"], ["eq", "="], ["neq", "≠"]].map(([v, l]) => h("option", { value: v, selected: (cfg.op || "gt") === v }, l)),
              )),
              h("label", {}, "Grenzwert", h("input", { type: "number", value: cfg.value ?? 512, oninput: (e) => upd("value", Number(e.target.value)) })),
            );
          }
        } else if (node.type === "out_pin_set") {
          fields.push(h("label", {}, "Wert (0/1 oder PWM)", h("input", { type: "number", value: cfg.value ?? 1, oninput: (e) => upd("value", Number(e.target.value)) })));
        }
      }

      if (node.type === "in_sensor" || node.type === "in_device_state" || node.type === "logic_condition" || node.type === "out_device_on" || node.type === "out_device_off" || node.type === "out_set_value") {
        fields.push(
          h("label", {}, "Geräte-Bundle", h("select", { onchange: (e) => upd("bundle_id", e.target.value ? Number(e.target.value) : null) },
            h("option", { value: "" }, "— Bundle wählen —"),
            bundles.map((b) => h("option", { value: String(b.id), selected: Number(cfg.bundle_id) === b.id }, `${b.name} (${b.type})`)),
          )),
        );
      }

      if (node.type === "in_sensor") {
        fields.push(
          h("label", {}, "Messgröße", h("input", { value: cfg.metric || "temperature", oninput: (e) => upd("metric", e.target.value) })),
          h("label", {}, "Vergleich", h("select", { onchange: (e) => upd("op", e.target.value) },
            [["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"], ["eq", "="], ["neq", "≠"]].map(([v, l]) => h("option", { value: v, selected: (cfg.op || "gt") === v }, l)),
          )),
          h("label", {}, "Grenzwert", h("input", { type: "number", step: "0.1", value: cfg.value ?? 24, oninput: (e) => upd("value", Number(e.target.value)) })),
        );
      }
      if (node.type === "in_device_state" || node.type === "logic_condition" || node.type === "out_set_value") {
        fields.push(
          h("label", {}, "Feld", h("input", { value: cfg.field || (node.type === "out_set_value" ? "brightness" : "on"), oninput: (e) => upd("field", e.target.value) })),
          h("label", {}, "Wert", h("input", { value: String(cfg.value ?? ""), oninput: (e) => {
            const raw = e.target.value;
            const parsed = raw === "true" ? true : raw === "false" ? false : raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
            upd("value", parsed);
          } })),
        );
      }
      if (node.type === "in_network") {
        fields.push(
          h("label", {}, "Gerät", h("select", { onchange: (e) => upd("device_id", e.target.value ? Number(e.target.value) : null) },
            h("option", { value: "" }, "— Gerät wählen —"),
            devices.map((d) => h("option", { value: String(d.id), selected: Number(cfg.device_id) === d.id }, d.name)),
          )),
        );
      }
      if (node.type === "in_mqtt" || node.type === "out_mqtt") {
        fields.push(h("label", {}, "MQTT-Topic", h("input", { value: cfg.topic || "", oninput: (e) => upd("topic", e.target.value) })));
        if (node.type === "out_mqtt") {
          fields.push(h("label", {}, "Payload", h("input", { value: String(cfg.payload ?? ""), oninput: (e) => upd("payload", e.target.value) })));
        }
      }
      if (node.type === "out_scene") {
        fields.push(
          h("label", {}, "Szene", h("select", { onchange: (e) => upd("scene_id", e.target.value ? Number(e.target.value) : null) },
            h("option", { value: "" }, "— Szene wählen —"),
            scenes.map((s) => h("option", { value: String(s.id), selected: Number(cfg.scene_id) === s.id }, s.name)),
          )),
        );
      }
      if (node.type === "out_automation") {
        fields.push(
          h("label", {}, "Automation", h("select", { onchange: (e) => upd("automation_id", e.target.value ? Number(e.target.value) : null) },
            h("option", { value: "" }, "— Automation wählen —"),
            automationsList.map((a) => h("option", { value: String(a.id), selected: Number(cfg.automation_id) === a.id }, a.name)),
          )),
        );
      }
      if (node.type === "time_timer") {
        fields.push(h("label", {}, "Sekunden", h("input", { type: "number", min: 0, max: 300, value: cfg.seconds ?? 5, oninput: (e) => upd("seconds", Number(e.target.value)) })));
      }
      if (node.type === "time_delay") {
        fields.push(h("label", {}, "Verzögerung (ms)", h("input", { type: "number", min: 0, max: 300000, value: cfg.delay_ms ?? 2000, oninput: (e) => upd("delay_ms", Number(e.target.value)) })));
      }
      if (node.type === "time_interval") {
        fields.push(h("label", {}, "Mindestabstand (s)", h("input", { type: "number", min: 0, value: cfg.interval_s ?? 60, oninput: (e) => upd("interval_s", Number(e.target.value)) })));
      }
      if (node.type === "time_clock") {
        fields.push(
          h("label", {}, "Von (HH:MM)", h("input", { value: cfg.after_hhmm || "07:00", oninput: (e) => upd("after_hhmm", e.target.value) })),
          h("label", {}, "Bis (HH:MM)", h("input", { value: cfg.before_hhmm || "22:00", oninput: (e) => upd("before_hhmm", e.target.value) })),
        );
      }

      setChildren(
        inspectorHost,
        h("h3", {}, def?.label || node.type),
        h("p", { class: "small muted" }, def?.description || ""),
        h("div", { class: "fe-insp-fields" }, fields),
        h(
          "button",
          {
            type: "button",
            class: "danger sm",
            style: "margin-top:8px",
            onclick: () => deleteSelectedNode(),
          },
          "Block löschen",
        ),
      );
    }

    function deleteSelectedNode() {
      if (!activeFlow || !selectedNodeId) return false;
      const exists = (activeFlow.nodes || []).some((n) => n.id === selectedNodeId);
      if (!exists) return false;
      const delId = selectedNodeId;
      activeFlow.nodes = activeFlow.nodes.filter((n) => n.id !== delId);
      activeFlow.edges = (activeFlow.edges || []).filter((e) => e.from !== delId && e.to !== delId);
      selectedNodeId = null;
      if (connectFromId === delId) connectFromId = null;
      pushHistory();
      paintCanvas();
      paintInspector();
      toast("Block gelöscht.", "info");
      return true;
    }

    const onFlowKeydown = (e) => {
      if (!root.isConnected) {
        window.removeEventListener("keydown", onFlowKeydown);
        return;
      }
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const t = e.target;
      if (t) {
        const tag = String(t.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || t.isContentEditable) return;
      }
      if (selectedNodeId && deleteSelectedNode()) {
        e.preventDefault();
      }
    };
    if (window.__shFlowEditorKeyHandler) {
      window.removeEventListener("keydown", window.__shFlowEditorKeyHandler);
    }
    window.__shFlowEditorKeyHandler = onFlowKeydown;
    window.addEventListener("keydown", onFlowKeydown);

    function paintPalette() {
      const q = searchQuery.trim().toLowerCase();
      const filtered = catalog.filter((c) => !q || c.label.toLowerCase().includes(q) || c.description.toLowerCase().includes(q));
      const groups = ["input", "logic", "time", "output"].map((cat) => {
        const items = filtered.filter((c) => c.category === cat);
        if (!items.length) return null;
        return h(
          "div",
          { class: "fe-pal-group" },
          h("div", { class: "fe-pal-head" }, CAT_LABELS[cat]),
          items.map((item) =>
            h(
              "button",
              {
                type: "button",
                class: `fe-pal-item fe-cat-${cat}`,
                title: item.description,
                onclick: () => {
                  if (!activeFlow) return;
                  const n = {
                    id: `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                    type: item.type,
                    label: item.label,
                    x: Math.round(60 + (activeFlow.nodes.length % 4) * 50),
                    y: Math.round(60 + (activeFlow.nodes.length % 5) * 45),
                    config: JSON.parse(JSON.stringify(item.defaultConfig || {})),
                  };
                  activeFlow.nodes.push(n);
                  selectedNodeId = n.id;
                  pushHistory();
                  paintCanvas();
                  paintInspector();
                },
              },
              item.label,
            ),
          ),
        );
      });
      setChildren(paletteListHost, groups);
    }

    function paint() {
      const canvasViewport = h(
        "div",
        {
          class: "fe-viewport",
          onclick: () => {
            connectFromId = null;
            selectedNodeId = null;
            paintCanvas();
            paintInspector();
          },
        },
        canvasStage,
      );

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
          canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });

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
              h("h1", {}, "Visueller Flow-Editor"),
              h(
                "select",
                {
                  class: "sm",
                  "aria-label": "Flow wählen",
                  onchange: (e) => {
                    const id = Number(e.target.value);
                    activeFlow = flows.find((f) => f.id === id) || null;
                    selectedNodeId = null;
                    connectFromId = null;
                    lastTrace.clear();
                    viewport = activeFlow?.viewport?.zoom ? { ...activeFlow.viewport } : { x: 20, y: 20, zoom: 1 };
                    resetHistory();
                    paint();
                  },
                },
                flows.length
                  ? flows.map((f) => h("option", { value: String(f.id), selected: activeFlow?.id === f.id }, `${f.name} (${f.kind === "scene" ? "Szene" : "Automation"})`))
                  : h("option", { value: "" }, "Kein Flow vorhanden"),
              ),
              h("button", { type: "button", class: "sm", onclick: () => createFlow("automation") }, "+ Automation"),
              h("button", { type: "button", class: "sm", onclick: () => createFlow("scene") }, "+ Szene"),
              saveStatusEl,
            ),
            h(
              "div",
              { class: "bar-actions", style: "flex-wrap:wrap" },
              h("button", { type: "button", class: "sm ghost", title: "Rückgängig", onclick: undo }, "↶ Undo"),
              h("button", { type: "button", class: "sm ghost", title: "Wiederholen", onclick: redo }, "↷ Redo"),
              h("button", { type: "button", class: "sm ghost", onclick: () => { viewport.zoom = Math.max(0.5, Math.round((viewport.zoom - 0.1) * 10) / 10); canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`; } }, "−"),
              h("button", { type: "button", class: "sm ghost", onclick: () => { viewport = { x: 20, y: 20, zoom: 1 }; canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`; } }, "100%"),
              h("button", { type: "button", class: "sm ghost", onclick: () => { viewport.zoom = Math.min(1.6, Math.round((viewport.zoom + 0.1) * 10) / 10); canvasStage.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`; } }, "+"),
              activeFlow
                ? h("button", {
                    type: "button",
                    class: "sm",
                    onclick: async () => {
                      await persistFlow(true);
                      const res = await api(`/api/flows/${activeFlow.id}/run`, "POST", { dry_run: true });
                      lastTrace = new Map((res.trace || []).map((t) => [t.node_id, t]));
                      toast("Testlauf (Simulation) abgeschlossen.", "success");
                      paintCanvas();
                    },
                  }, "Testen")
                : null,
              activeFlow
                ? h("button", {
                    type: "button",
                    class: "sm primary",
                    onclick: async () => {
                      await persistFlow(false);
                      const res = await api(`/api/flows/${activeFlow.id}/run`, "POST", { dry_run: false });
                      lastTrace = new Map((res.trace || []).map((t) => [t.node_id, t]));
                      toast(res.ok ? `Flow ausgeführt (${res.executed_outputs} Ausgang/Ausgänge).` : "Flow mit Fehlern ausgeführt.", res.ok ? "success" : "error");
                      paintCanvas();
                    },
                  }, svgIcon("play", 14), "Ausführen")
                : null,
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
                oninput: (e) => {
                  searchQuery = e.target.value;
                  paintPalette();
                },
              }),
              paletteListHost,
            ),
            canvasViewport,
            inspectorHost,
          ),
        ),
      );
      paintStatusBanner();
      paintPalette();
      paintCanvas();
      paintInspector();
    }

    await loadMeta();
    paint();
  }

  window.SHFlowEditor = { renderFlowEditorView };
})();
