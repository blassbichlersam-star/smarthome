(function initStudioModules() {
  let activeView = "editor"; // "editor" | "overview" | "flows" | "leds" | "layers" | "automation" | "simulator"
  const undoStack = [];
  const redoStack = [];
  let selectedFlowRef = null; // { controlId, bindingId }
  let dragFlowBlockId = null;
  let simDryRun = true;
  let simChordSelection = [];
  let lastSimResult = null;
  let lastFlowRun = null;
  let runtimeSnapshot = { controllers: [], runs: [], history: [], errors: [], commands: [] };
  let liveLedFrame = null;
  let ledPreviewTimer = null;
  let runtimePollTimer = null;
  let bleRssiPollTimer = null;
  let simTickTimer = null;
  let simInputQueue = Promise.resolve();
  let activeHoldControlId = null;
  let versionsList = [];
  let logicalJsonBuffer = "";
  let importLogicalStatus = "";

  let simActiveProfile = null;

  const NAV_ITEMS = [
    { section: "Konfiguration" },
    { id: "overview", label: "Übersicht & Pads" },
    { id: "editor", label: "Tasten & Layout" },
    { id: "flows", label: "Flow- & Makro-Editor" },
    { id: "leds", label: "LED-Gruppen & Effekte" },
    { id: "layers", label: "Profile, Ebenen & Versionen" },
    { section: "Logik & Betrieb" },
    { id: "automation", label: "Variablen & Automation" },
    { id: "simulator", label: "Simulation & Diagnose" },
  ];

  function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pushUndoSnapshot() {
    if (!project) return;
    undoStack.push(cloneJson(project));
    if (undoStack.length > 30) undoStack.shift();
    redoStack.length = 0;
  }

  async function undo() {
    if (!undoStack.length || !project) return;
    redoStack.push(cloneJson(project));
    project = undoStack.pop();
    markDirty();
    await refreshValidation();
    renderAll();
    toast("Änderung rückgängig gemacht.");
  }

  async function redo() {
    if (!redoStack.length || !project) return;
    undoStack.push(cloneJson(project));
    project = redoStack.pop();
    markDirty();
    await refreshValidation();
    renderAll();
    toast("Änderung wiederhergestellt.");
  }

  function ensureStudioArrays(ctrl) {
    if (!ctrl) return;
    if (!Array.isArray(ctrl.layers_config)) {
      ctrl.layers_config = (ctrl.profiles || []).map((p, idx) => ({
        id: `layer_${idx}`,
        index: idx,
        name: p.name || `Ebene ${idx + 1}`,
        mode: "permanent",
        color: p.color || "#0284c7",
        priority: idx,
        active: idx === (ctrl.active_profile || 0),
      }));
    }
    if (!Array.isArray(ctrl.led_groups)) ctrl.led_groups = [];
    if (!Array.isArray(ctrl.led_effects)) ctrl.led_effects = [];
    if (!Array.isArray(ctrl.extra_leds)) ctrl.extra_leds = [];
    if (!Array.isArray(ctrl.variables)) ctrl.variables = [];
    if (!Array.isArray(ctrl.automations)) ctrl.automations = [];
    if (!Array.isArray(ctrl.profile_versions)) ctrl.profile_versions = [];
    if (!ctrl.timing) {
      ctrl.timing = {
        debounce_ms: 15,
        double_click_ms: 400,
        triple_click_ms: 460,
        long_press_ms: 550,
        hold_repeat_ms: 160,
        chord_window_ms: 120,
      };
    }
  }

  function stopBackgroundPollers() {
    if (ledPreviewTimer) {
      clearInterval(ledPreviewTimer);
      ledPreviewTimer = null;
    }
    if (runtimePollTimer) {
      clearInterval(runtimePollTimer);
      runtimePollTimer = null;
    }
    if (bleRssiPollTimer) {
      clearInterval(bleRssiPollTimer);
      bleRssiPollTimer = null;
    }
    if (simTickTimer) {
      clearTimeout(simTickTimer);
      simTickTimer = null;
    }
    activeHoldControlId = null;
  }

  async function syncControllerSwitcher() {
    const sel = $("#controllerSwitchSelect");
    if (!sel || !project) return;
    if (!allProjects.some((p) => p.id === project.id)) {
      allProjects.unshift(project);
    }
    sel.hidden = allProjects.length <= 1;
    setChildren(
      sel,
      allProjects.map((mp) => h("option", { value: mp.id, selected: mp.id === project.id }, mp.name || mp.id)),
    );
    if (!sel.dataset.wired) {
      sel.dataset.wired = "1";
      sel.addEventListener("change", async (e) => {
        const nextId = e.target.value;
        const found = allProjects.find((p) => p.id === nextId);
        if (!found || found.id === project?.id) return;
        if (dirty) {
          await saveProject(true).catch(() => {});
        }
        project = found;
        selectedControlId = project.controls?.[0]?.id || null;
        multiSelectedIds.clear();
        editingRuleId = null;
        dirty = false;
        await refreshValidation();
        renderAll();
        toast(`Aktives Pad gewechselt: ${project.name}`);
      });
    }
  }

  function renderStudioNav() {
    const nav = $("#studioNav");
    if (!nav) return;
    const issueCount =
      (validationState?.errors?.length || 0) + (validationState?.brokenReferences?.length || 0);
    const activeRunCount = (runtimeSnapshot.runs || []).filter(
      (r) => r.status === "running" || r.status === "paused",
    ).length;

    setChildren(
      nav,
      NAV_ITEMS.map((item) => {
        if (item.section) {
          return h("div", { class: "nav-section-label" }, item.section);
        }
        let badge = null;
        if (item.id === "overview" && allProjects.length > 1) {
          badge = h("span", { class: "nav-badge" }, String(allProjects.length));
        } else if (item.id === "editor" && issueCount > 0) {
          badge = h("span", { class: "nav-badge warn" }, `${issueCount}!`);
        } else if (item.id === "simulator" && activeRunCount > 0) {
          badge = h("span", { class: "nav-badge" }, `${activeRunCount} aktiv`);
        } else if (item.id === "automation" && (project?.automations?.length || 0) > 0) {
          badge = h("span", { class: "nav-badge" }, String(project.automations.length));
        }

        return h(
          "button",
          {
            type: "button",
            class: "nav-item",
            "aria-current": activeView === item.id ? "page" : null,
            onclick: () => switchView(item.id),
          },
          h("span", {}, item.label),
          badge,
        );
      }),
    );
  }

  function switchView(viewId) {
    activeView = viewId;
    stopBackgroundPollers();
    renderStudioNav();
    const editorWs = $("#editorWorkspace");
    const viewPane = $("#studioViewPane");
    if (!editorWs || !viewPane) return;

    if (viewId === "editor") {
      editorWs.hidden = false;
      viewPane.hidden = true;
      renderLayoutToolbar();
    } else {
      editorWs.hidden = true;
      viewPane.hidden = false;
      if (viewId === "overview") {
        window.MacropadShared?.refreshPairedBleStatus?.();
      }
      renderActiveStudioView();
    }
  }

  function renderLayoutToolbar() {
    const bar = $("#layoutToolbar");
    if (!bar || !project) return;
    const isFree = project.layout_mode === "free";
    const selected = (project.controls || []).find((c) => c.id === selectedControlId);
    const multiCount = multiSelectedIds.size;

    const addControl = async (kind) => {
      pushUndoSnapshot();
      const cols = Math.max(1, Number(project.cols) || 3);
      const count = project.controls?.length || 0;
      let row = Math.floor(count / cols);
      let col = count % cols;
      outer: for (let r = 0; r < Math.max(Number(project.rows) || 2, 6); r++) {
        for (let c = 0; c < cols; c++) {
          if (!(project.controls || []).some((k) => Number(k.row) === r && Number(k.col) === c)) {
            row = r;
            col = c;
            break outer;
          }
        }
      }
      if (row >= (Number(project.rows) || 2)) project.rows = row + 1;
      const newCtrl =
        kind === "encoder"
          ? {
              id: `enc_${Date.now().toString(36)}`,
              label: `Drehgeber ${count + 1}`,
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
              encoder_settings: { accel_enabled: true, accel_fast_ms: 65, accel_multiplier: 4 },
              layers: {},
              bindings: [],
            }
          : {
              id: `btn_${Date.now().toString(36)}`,
              label: `Taste ${count + 1}`,
              kind: "button",
              row,
              col,
              x: col,
              y: row,
              w_units: 1,
              h_units: 1,
              shape: "rect",
              pin: null,
              layers: {},
              bindings: [],
            };
      project.controls.push(newCtrl);
      const autoRes = await autoAssignPinsForController(project).catch(() => null);
      if (autoRes?.controller) project = autoRes.controller;
      selectedControlId = newCtrl.id;
      multiSelectedIds.clear();
      markDirty();
      await refreshValidation();
      renderAll();
    };

    const duplicateSelected = async () => {
      if (!selected) return;
      pushUndoSnapshot();
      const copy = cloneJson(selected);
      copy.id = `${selected.kind === "encoder" ? "enc" : "btn"}_${Date.now().toString(36)}`;
      copy.label = `${selected.label} (Kopie)`;
      copy.pin = null;
      copy.pin_a = null;
      copy.pin_b = null;
      copy.pin_sw = null;
      copy.bindings = (copy.bindings || []).map((b) => ({ ...b, id: uid("b") }));
      copy.x = Number(copy.x ?? copy.col ?? 0) + 1;
      copy.col = Number(copy.col ?? 0) + 1;
      if (copy.col >= (Number(project.cols) || 3)) {
        copy.col = 0;
        copy.row = Number(copy.row ?? 0) + 1;
        copy.y = copy.row;
        copy.x = 0;
      }
      if (copy.row >= (Number(project.rows) || 2)) project.rows = copy.row + 1;
      project.controls.push(copy);
      const autoRes = await autoAssignPinsForController(project).catch(() => null);
      if (autoRes?.controller) project = autoRes.controller;
      selectedControlId = copy.id;
      markDirty();
      await refreshValidation();
      renderAll();
    };

    const deleteSelected = async () => {
      const targets = multiCount > 1 ? Array.from(multiSelectedIds) : selected ? [selected.id] : [];
      if (!targets.length) return;
      pushUndoSnapshot();
      project.controls = (project.controls || []).filter((c) => !targets.includes(c.id));
      multiSelectedIds.clear();
      selectedControlId = project.controls[0]?.id || null;
      markDirty();
      await refreshValidation();
      renderAll();
    };

    const batchApplyShape = (shape) => {
      if (multiSelectedIds.size < 2) return;
      pushUndoSnapshot();
      for (const c of project.controls || []) {
        if (multiSelectedIds.has(c.id)) {
          c.shape = shape;
          if (shape === "wide") c.w_units = Math.max(1.5, Number(c.w_units || 1));
          if (shape === "tall") c.h_units = Math.max(1.5, Number(c.h_units || 1));
        }
      }
      markDirty();
      renderAll();
      toast(`Form „${shape}“ auf ${multiSelectedIds.size} Elemente angewendet.`);
    };

    const batchClearBindings = () => {
      if (multiSelectedIds.size < 2) return;
      pushUndoSnapshot();
      for (const c of project.controls || []) {
        if (multiSelectedIds.has(c.id)) c.bindings = [];
      }
      markDirty();
      renderAll();
      toast(`Regeln auf ${multiSelectedIds.size} Elementen geleert.`);
    };

    setChildren(
      bar,
      h(
        "div",
        { class: "toolbar-group" },
        h(
          "button",
          {
            type: "button",
            class: "sm",
            disabled: undoStack.length === 0,
            title: "Rückgängig",
            onclick: undo,
          },
          "↶ Rückgängig",
        ),
        h(
          "button",
          {
            type: "button",
            class: "sm",
            disabled: redoStack.length === 0,
            title: "Wiederholen",
            onclick: redo,
          },
          "↷ Wiederholen",
        ),
        h(
          "button",
          {
            type: "button",
            class: `sm${!isFree ? " primary" : ""}`,
            onclick: () => {
              pushUndoSnapshot();
              project.layout_mode = "grid";
              markDirty();
              renderAll();
            },
          },
          "Raster-Layout",
        ),
        h(
          "button",
          {
            type: "button",
            class: `sm${isFree ? " primary" : ""}`,
            onclick: () => {
              pushUndoSnapshot();
              project.layout_mode = "free";
              for (const c of project.controls || []) {
                if (c.x === undefined) c.x = c.col || 0;
                if (c.y === undefined) c.y = c.row || 0;
                if (c.w_units === undefined) c.w_units = 1;
                if (c.h_units === undefined) c.h_units = 1;
              }
              markDirty();
              renderAll();
            },
          },
          "Freies Layout",
        ),
      ),
      h(
        "div",
        { class: "toolbar-group" },
        h("button", { type: "button", class: "sm", onclick: () => addControl("button") }, "+ Taste"),
        h("button", { type: "button", class: "sm", onclick: () => addControl("encoder") }, "+ Drehgeber"),
        h(
          "button",
          { type: "button", class: "sm", disabled: !selected, onclick: duplicateSelected },
          "Duplizieren",
        ),
        h(
          "button",
          { type: "button", class: "sm danger", disabled: !selected && multiCount === 0, onclick: deleteSelected },
          multiCount > 1 ? `${multiCount} löschen` : "Löschen",
        ),
      ),
      multiCount > 1
        ? h(
            "div",
            { class: "toolbar-group", style: "width:100%;padding-top:6px;border-top:1px solid var(--line);" },
            h("span", { class: "diag-tag sim" }, `${multiCount} Elemente gewählt (Shift/Strg+Klick)`),
            h("button", { type: "button", class: "sm", onclick: () => batchApplyShape("rect") }, "Alle 1×1"),
            h("button", { type: "button", class: "sm", onclick: () => batchApplyShape("wide") }, "Alle Breit (2U)"),
            h("button", { type: "button", class: "sm", onclick: () => batchApplyShape("circle") }, "Alle Rund"),
            h(
              "button",
              {
                type: "button",
                class: "sm",
                disabled: !selected,
                onclick: () => {
                  if (!selected) return;
                  pushUndoSnapshot();
                  for (const c of project.controls || []) {
                    if (multiSelectedIds.has(c.id) && c.id !== selected.id) {
                      c.bindings = (selected.bindings || []).map((b) => ({ ...cloneJson(b), id: uid("b") }));
                    }
                  }
                  markDirty();
                  renderAll();
                  toast(`Regeln von „${selected.label}“ auf alle gewählten Elemente kopiert.`);
                },
              },
              "Regeln auf Auswahl übertragen",
            ),
            h("button", { type: "button", class: "sm danger", onclick: batchClearBindings }, "Regeln leeren"),
          )
        : null,
    );
  }

  // --- View 1: Multi-Controller Übersicht & Diagnose ---
  function renderOverviewView(pane) {
    ensureStudioArrays(project);
    const totalBindings = (project.controls || []).reduce((acc, c) => acc + (c.bindings?.length || 0), 0);
    const errCount = (validationState?.errors?.length || 0) + (validationState?.brokenReferences?.length || 0);
    const unconfCount = validationState?.unconfiguredControls?.length || 0;

    const padCards = allProjects.map((mp) => {
      const isCurrent = mp.id === project.id;
      const bName = allBoards.find((b) => b.id === mp.board_id)?.name || mp.board_id;
      return h(
        "div",
        { class: "studio-card", style: isCurrent ? "border-color:var(--acc);" : "" },
        h(
          "div",
          { class: "studio-card-head" },
          h("strong", {}, mp.name || mp.id),
          h("span", { class: `diag-tag${isCurrent ? " sim" : ""}` }, isCurrent ? "Aktiv" : "Bereit"),
        ),
        h("div", { class: "meta-line" }, `${bName} · ${(mp.controls || []).length} Elemente · ${mp.cols}×${mp.rows}`),
        h(
          "div",
          { class: "meta-line" },
          `Verdrahtung: ${mp.wiring_mode === "matrix" ? "Matrix" : "Direkte GPIOs"} · SmartHome: ${mp.plugin_connected ? "Verbunden" : "Lokal"}`,
        ),
        h(
          "div",
          { class: "row-inline" },
          !isCurrent
            ? h(
                "button",
                {
                  type: "button",
                  class: "sm primary",
                  onclick: async () => {
                    if (dirty) await saveProject(true).catch(() => {});
                    project = mp;
                    selectedControlId = project.controls?.[0]?.id || null;
                    multiSelectedIds.clear();
                    await refreshValidation();
                    renderAll();
                    switchView("editor");
                  },
                },
                "Auswählen & Bearbeiten",
              )
            : h(
                "button",
                { type: "button", class: "sm", onclick: () => switchView("editor") },
                "Zum Tasten-Editor",
              ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => window.MacropadShared?.exportProjectConfigJson?.(mp),
            },
            "Export (.json)",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                try {
                  const cloned = await api(`/api/macropads/${encodeURIComponent(mp.id)}/clone`, "POST", {
                    name: `${mp.name} (Kopie)`,
                  });
                  allProjects.push(cloned);
                  project = cloned;
                  selectedControlId = project.controls?.[0]?.id || null;
                  await refreshValidation();
                  renderAll();
                  toast(`Macropad geklont: ${cloned.name}`);
                } catch (err) {
                  toast(err.message);
                }
              },
            },
            "Klonen",
          ),
          allProjects.length > 1
            ? h(
                "button",
                {
                  type: "button",
                  class: "sm danger",
                  onclick: () => {
                    const doDelete = async () => {
                      try {
                        await api(`/api/macropads/${encodeURIComponent(mp.id)}`, "DELETE");
                        allProjects = allProjects.filter((x) => x.id !== mp.id);
                        if (project.id === mp.id) {
                          project = allProjects[0];
                          selectedControlId = project?.controls?.[0]?.id || null;
                        }
                        await refreshValidation();
                        renderAll();
                        toast("Controller entfernt.");
                      } catch (err) {
                        toast(err.message);
                      }
                    };
                    if (window.MacropadShared?.confirmAction) {
                      window.MacropadShared.confirmAction({
                        title: "Controller löschen",
                        description: `Möchtest du den Controller „${mp.name || mp.id}“ wirklich unwiderruflich entfernen?`,
                        confirmLabel: "Controller löschen",
                        danger: true,
                        onConfirm: doDelete,
                      });
                    } else {
                      doDelete();
                    }
                  },
                },
                "Löschen",
              )
            : null,
        ),
      );
    });

    let overviewFileInput = null;
    overviewFileInput = h("input", {
      type: "file",
      accept: ".json,application/json",
      style: "display:none",
      onchange: async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          await window.MacropadShared?.importProjectConfigFromObject?.(parsed, { replaceExisting: false });
          toast("Konfiguration als Macropad importiert.");
        } catch (err) {
          toast(err.message || "Ungültige JSON-Konfigurationsdatei.");
        }
      },
    });

    if (!bleRssiPollTimer) {
      bleRssiPollTimer = setInterval(() => {
        if (activeView === "overview") {
          window.MacropadShared?.refreshPairedBleStatus?.();
        }
      }, 5000);
    }

    const shared = window.MacropadShared || {};
    const pairedBleItems = Array.isArray(shared.getPairedBleList?.()) ? shared.getPairedBleList() : [];
    const bleStatusBadgeForRec = (rec) => {
      if (rec.status === "connected") return { text: "✓ Verbunden", cls: "diag-tag ok" };
      if (rec.status === "reconnecting") return { text: "↻ Verbindet…", cls: "diag-tag sim" };
      if (rec.status === "out_of_range") return { text: "Außer Reichweite", cls: "diag-tag err" };
      return { text: "Gekoppelt", cls: "diag-tag" };
    };
    const formatRelativeSeen = (iso) => {
      if (!iso) return "Noch kein Signal";
      const diffSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
      if (!Number.isFinite(diffSec)) return "–";
      if (diffSec < 10) return "Gerade eben";
      if (diffSec < 60) return `vor ${diffSec} s`;
      if (diffSec < 3600) return `vor ${Math.round(diffSec / 60)} min`;
      return `vor ${Math.round(diffSec / 3600)} h`;
    };
    const activeRssiReadings = pairedBleItems
      .filter((r) => r.status !== "out_of_range" && typeof r.lastRssi === "number" && r.lastRssi < 0)
      .map((r) => r.lastRssi);
    const bestRssi = activeRssiReadings.length ? Math.max(...activeRssiReadings) : null;
    const connectedBleCount = pairedBleItems.filter((r) => r.status === "connected").length;

    const bleRssiPanel = h(
      "div",
      { class: "studio-card", "data-testid": "dashboard-ble-rssi-panel" },
      h(
        "div",
        { class: "studio-card-head" },
        h(
          "div",
          { class: "row-inline" },
          h("strong", {}, `Gekoppelte BLE-Geräte & Signalstatus (${pairedBleItems.length})`),
          activeRssiReadings.length > 0 ? h("span", { class: "diag-tag ok" }, "Live · RSSI") : null,
        ),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              onclick: () => shared.runBleReconnectCheck?.(),
            },
            "Live-Signal prüfen",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => shared.refreshPairedBleStatus?.(),
            },
            "Aktualisieren",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => openHardwareModal("leds"),
            },
            "BLE-LEDs verwalten",
          ),
        ),
      ),
      pairedBleItems.length === 0
        ? h(
            "div",
            { class: "status-banner info row-inline", style: "justify-content:space-between;" },
            h("span", {}, "Noch keine gekoppelten Bluetooth-LE-Geräte vorhanden."),
            h(
              "button",
              { type: "button", class: "sm", onclick: () => openHardwareModal("leds") },
              "BLE-LEDs einrichten",
            ),
          )
        : h(
            "div",
            { class: "ble-rssi-grid" },
            pairedBleItems.map((rec) => {
              const hasLiveRssi =
                rec.status !== "out_of_range" && typeof rec.lastRssi === "number" && rec.lastRssi < 0;
              const sig = rec.signal || shared.classifyBleRssi?.(rec.lastRssi, rec.status) || {
                bars: 0,
                tier: "none",
                label: "Kein Signal",
                dbmText: "– dBm",
                percent: 0,
              };
              const st = bleStatusBadgeForRec(rec);
              return h(
                "div",
                { class: "ble-rssi-card", "data-testid": `ble-rssi-card-${rec.targetId || rec.key}` },
                h(
                  "div",
                  { class: "ble-rssi-card-head" },
                  h(
                    "div",
                    {},
                    h("div", { class: "ble-rssi-card-title" }, rec.name || rec.bleMac || "Bluetooth-Gerät"),
                    h(
                      "div",
                      { class: "ble-rssi-card-meta" },
                      h("span", { class: rec.bleMac ? "mono" : "" }, rec.bleMac || "Auto-Erkennung per Name"),
                      rec.bleProtocol ? h("span", {}, rec.bleProtocol) : null,
                    ),
                  ),
                  h("span", { class: st.cls }, st.text),
                ),
                hasLiveRssi
                  ? [
                      shared.renderBleRssiMeter
                        ? shared.renderBleRssiMeter(rec, { testId: `dashboard-rssi-meter-${rec.targetId || rec.key}` })
                        : h("div", { class: "mono" }, sig.dbmText),
                      h(
                        "div",
                        { class: "ble-rssi-track", "aria-hidden": "true" },
                        h("div", { class: `ble-rssi-fill tier-${sig.tier}`, style: `width:${sig.percent}%` }),
                      ),
                    ]
                  : h(
                      "div",
                      { class: "meta-line" },
                      rec.status === "out_of_range"
                        ? "Außer Reichweite – aktuell kein BLE-Signal."
                        : "Noch kein Live-Signal gemessen – klicke oben auf „Live-Signal prüfen“.",
                    ),
                h(
                  "div",
                  { class: "ble-rssi-card-meta" },
                  h("span", {}, `Zuletzt gesehen: ${formatRelativeSeen(rec.lastSeenAt)}`),
                  h("span", {}, rec.autoReconnect ? "Auto-Reconnect aktiv" : "Manuell"),
                  rec.status === "out_of_range" && rec.lastError ? h("span", {}, rec.lastError) : null,
                ),
              );
            }),
          ),
    );

    setChildren(
      pane,
      h(
        "div",
        { class: "studio-card" },
        h(
          "div",
          { class: "studio-card-head" },
          h("h2", { style: "margin:0;font-size:18px;" }, "Macropad-Übersicht & Systemdiagnose"),
          h(
            "div",
            { class: "row-inline" },
            overviewFileInput,
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: async () => {
                  try {
                    const created = await api("/api/macropads", "POST", {
                      name: `Macropad ${allProjects.length + 1}`,
                      board_id: allBoards[0]?.id || "esp32-devkit-30",
                      cols: 3,
                      rows: 2,
                    });
                    allProjects.push(created);
                    project = created;
                    selectedControlId = project.controls?.[0]?.id || null;
                    await refreshValidation();
                    renderAll();
                    toast("Neuer Controller angelegt.");
                  } catch (err) {
                    toast(err.message);
                  }
                },
              },
              "+ Weiteren Controller hinzufügen",
            ),
            h("button", { type: "button", class: "sm", onclick: () => overviewFileInput?.click() }, "Import (.json)"),
          ),
        ),
        h(
          "div",
          { class: "studio-grid-3" },
          h(
            "div",
            { class: "card-box" },
            h("strong", {}, "Aktives Pad"),
            h("div", { class: "meta-line" }, `${project.name} · ${(project.controls || []).length} Steuerelemente · ${totalBindings} Regeln`),
          ),
          h(
            "div",
            { class: "card-box" },
            h("strong", {}, "Pin- & Referenzprüfung"),
            h(
              "div",
              { class: "meta-line" },
              errCount === 0
                ? `✓ Keine Konflikte · ${unconfCount} unkonfigurierte Elemente`
                : `⚠ ${errCount} Fehler / ungültige Ziel-Referenz(en)`,
            ),
          ),
          h(
            "div",
            { class: "card-box" },
            h("strong", {}, "Aktive Ebenen & Ziele"),
            h(
              "div",
              { class: "meta-line" },
              `${(project.layers_config || []).length} Ebenen · ${(project.direct_targets || []).length} Direkt-LEDs · ${(project.led_groups || []).length} LED-Gruppen`,
            ),
          ),
          h(
            "div",
            { class: "card-box", "data-testid": "dashboard-ble-kpi" },
            h("strong", {}, bestRssi !== null ? "Bluetooth-Signal (RSSI)" : "Bluetooth-LE-Geräte"),
            h(
              "div",
              { class: "meta-line" },
              pairedBleItems.length === 0
                ? "Keine BLE-Geräte gekoppelt"
                : bestRssi !== null
                  ? `${connectedBleCount}/${pairedBleItems.length} verbunden · Stärkstes: ${bestRssi} dBm`
                  : `${pairedBleItems.length} gekoppelt · Noch keine Live-Messung`,
            ),
          ),
        ),
        (validationState?.errors?.length || 0) > 0 || (validationState?.brokenReferences?.length || 0) > 0
          ? h(
              "div",
              { class: "status-banner err" },
              `Diagnose-Hinweis: ${[...(validationState.errors || []), ...(validationState.brokenReferences || [])].slice(0, 3).join(" | ")}`,
            )
          : null,
      ),
      bleRssiPanel,
      h("div", { class: "studio-grid-3" }, padCards),
    );
  }

  // --- View 2: Visual Flow & Macro Builder ---
  function findFlowBindings() {
    const out = [];
    for (const ctrl of project?.controls || []) {
      for (const b of ctrl.bindings || []) {
        if (b.action === "flow" || b.action === "sequence" || Array.isArray(b.flow_blocks)) {
          out.push({ ctrl, binding: b });
        }
      }
    }
    return out;
  }

  function makeFlowBlock(kind) {
    const id = uid("blk");
    if (kind === "delay") return { id, kind: "delay", label: "Pause", delay_ms: 400 };
    if (kind === "condition") {
      return {
        id,
        kind: "condition",
        label: "Wenn Bedingung erfüllt",
        condition: { operator: "AND", clauses: [{ kind: "flag_on", flag_index: 0 }] },
        children: [{ id: uid("blk"), kind: "action", label: "Dann-Aktion", step: { action: "toggle_flag", target_kind: "system", flag_index: 1, flag_value: null } }],
        else_children: [],
      };
    }
    if (kind === "loop") {
      return {
        id,
        kind: "loop",
        label: "Schleife wiederholen",
        repeat_count: 3,
        interval_ms: 150,
        children: [{ id: uid("blk"), kind: "action", label: "Schritt in Schleife", step: { action: "toggle_flag", target_kind: "system", flag_index: 0, flag_value: null } }],
      };
    }
    if (kind === "parallel") {
      return {
        id,
        kind: "parallel",
        label: "Parallel ausführen",
        children: [
          { id: uid("blk"), kind: "variable", label: "Zweig A", variable_op: { name: "zaehler", op: "add", value: 1 } },
          { id: uid("blk"), kind: "led", label: "Zweig B", led_group_op: { group_id: project?.led_groups?.[0]?.id || "grp_all", mode: "on", color: "#38bdf8" } },
        ],
      };
    }
    if (kind === "value_change") {
      return {
        id,
        kind: "value_change",
        label: "Wert ändern (Clamping/Wrap)",
        value_change: {
          target_type: "direct_led",
          target_id: project?.direct_targets?.[0]?.id || null,
          property: "brightness",
          mode: "relative",
          min: 0,
          max: 100,
          step: 15,
          direction: 1,
          bounds: "clamp",
        },
      };
    }
    if (kind === "variable") {
      return {
        id,
        kind: "variable",
        label: "Variable ändern",
        variable_op: { name: project?.variables?.[0]?.name || "modus_wert", op: "add", value: 1 },
      };
    }
    if (kind === "led") {
      return {
        id,
        kind: "led",
        label: "LED-Gruppe / Effekt",
        led_group_op: { group_id: project?.led_groups?.[0]?.id || "grp_all", mode: "color", color: "#22c55e" },
      };
    }
    if (kind === "error_handler") {
      return {
        id,
        kind: "error_handler",
        label: "Try / Fehlerbehandlung",
        children: [{ id: uid("blk"), kind: "action", label: "Aktion ausführen", step: { action: "toggle", target_kind: "direct_led", direct_target_id: project?.direct_targets?.[0]?.id || null } }],
        on_error: [{ id: uid("blk"), kind: "variable", label: "Fehler zählen", variable_op: { name: "fehler_count", op: "add", value: 1 } }],
      };
    }
    return {
      id,
      kind: "action",
      label: "Einzelschritt",
      step: {
        action: "toggle",
        target_kind: project?.direct_targets?.[0] ? "direct_led" : "system",
        direct_target_id: project?.direct_targets?.[0]?.id || null,
        flag_index: 0,
        flag_value: null,
      },
    };
  }

  function flowKindLabel(kind) {
    const map = {
      action: "Aktion",
      condition: "Bedingung",
      delay: "Pause",
      loop: "Schleife",
      repeat: "Schleife",
      parallel: "Parallel",
      value_change: "Wertänderung",
      variable: "Variable",
      led: "LED",
      error_handler: "Fehlerbehandlung",
      smarthome: "SmartHome",
      event: "Ereignis",
      profile_layer: "Ebene/Profil",
    };
    return map[kind] || kind || "Schritt";
  }

  function renderConditionClauseRow(clause, onChange, onRemove) {
    return h(
      "div",
      { class: "row-inline", style: "flex-wrap:wrap;padding:6px;border:1px solid var(--line);border-radius:6px;background:var(--surf);" },
      h(
        "select",
        {
          onchange: (e) => {
            clause.kind = e.target.value;
            onChange();
          },
        },
        [
          ["flag_on", "Merker ist Ein"],
          ["flag_off", "Merker ist Aus"],
          ["variable_cmp", "Variable vergleichen"],
          ["target_on", "Ziel ist Ein"],
          ["target_off", "Ziel ist Aus"],
          ["layer_active", "Ebene aktiv"],
          ["profile_is", "Profil aktiv"],
          ["encoder_mode_is", "Drehgeber-Modus ist"],
          ["smarthome_connected", "SmartHome verbunden"],
        ].map(([v, l]) => h("option", { value: v, selected: clause.kind === v }, l)),
      ),
      clause.kind === "flag_on" || clause.kind === "flag_off"
        ? h(
            "select",
            {
              onchange: (e) => {
                clause.flag_index = Number(e.target.value);
                onChange();
              },
            },
            [0, 1, 2, 3, 4, 5, 6, 7].map((i) => h("option", { value: String(i), selected: Number(clause.flag_index || 0) === i }, `Merker ${i + 1}`)),
          )
        : null,
      clause.kind === "variable_cmp"
        ? [
            h("input", {
              type: "text",
              placeholder: "Variablenname",
              value: clause.variable_name || "",
              style: "width:120px;",
              oninput: (e) => {
                clause.variable_name = e.target.value;
                markDirty();
              },
            }),
            h(
              "select",
              {
                onchange: (e) => {
                  clause.op = e.target.value;
                  markDirty();
                },
              },
              ["==", "!=", ">", ">=", "<", "<=", "contains"].map((op) =>
                h("option", { value: op, selected: (clause.op || "==") === op }, op === "contains" ? "enthält" : op),
              ),
            ),
            h("input", {
              type: "text",
              placeholder: "Wert",
              value: clause.compare_value ?? "",
              style: "width:90px;",
              oninput: (e) => {
                clause.compare_value = e.target.value;
                markDirty();
              },
            }),
          ]
        : null,
      clause.kind === "layer_active"
        ? h("input", {
            type: "text",
            placeholder: "Ebenen-ID (z. B. layer_1)",
            value: clause.layer_id || "",
            style: "width:120px;",
            oninput: (e) => {
              clause.layer_id = e.target.value;
              markDirty();
            },
          })
        : null,
      clause.kind === "profile_is"
        ? h("input", {
            type: "number",
            min: "0",
            value: String(clause.profile_index ?? 0),
            style: "width:70px;",
            oninput: (e) => {
              clause.profile_index = Number(e.target.value) || 0;
              markDirty();
            },
          })
        : null,
      clause.kind === "target_on" || clause.kind === "target_off"
        ? h("input", {
            type: "text",
            placeholder: "Ziel-ID oder __selected__",
            value: clause.target_id || "__selected__",
            style: "width:140px;",
            oninput: (e) => {
              clause.target_id = e.target.value;
              markDirty();
            },
          })
        : null,
      h(
        "button",
        {
          type: "button",
          class: "sm danger btn-icon-sq",
          "aria-label": "Bedingung entfernen",
          title: "Bedingung entfernen",
          onclick: onRemove,
        },
        "×",
      ),
    );
  }

  function renderFlowBlockList(list, onMutate) {
    return h(
      "div",
      { class: "flow-canvas" },
      list.map((blk, idx) => {
        const cls =
          blk.kind === "condition"
            ? "is-condition"
            : blk.kind === "loop" || blk.kind === "repeat"
              ? "is-loop"
              : blk.kind === "parallel"
                ? "is-parallel"
                : blk.kind === "error_handler"
                  ? "is-error"
                  : "";

        return h(
          "div",
          {
            class: `flow-block-card ${cls}`,
            draggable: "true",
            ondragstart: (e) => {
              dragFlowBlockId = blk.id;
              e.stopPropagation();
            },
            ondragover: (e) => {
              e.preventDefault();
              e.stopPropagation();
            },
            ondrop: (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!dragFlowBlockId || dragFlowBlockId === blk.id) return;
              const fromIdx = list.findIndex((x) => x.id === dragFlowBlockId);
              if (fromIdx < 0) return;
              const [moved] = list.splice(fromIdx, 1);
              list.splice(idx, 0, moved);
              dragFlowBlockId = null;
              markDirty();
              onMutate();
            },
          },
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;" },
            h(
              "div",
              { class: "row-inline" },
              h("span", { class: "diag-tag" }, flowKindLabel(blk.kind)),
              h("input", {
                type: "text",
                value: blk.label || flowKindLabel(blk.kind),
                style: "width:210px;font-weight:600;",
                oninput: (e) => {
                  blk.label = e.target.value;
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
                  class: "sm",
                  "aria-label": "Baustein nach oben verschieben",
                  title: "Nach oben",
                  disabled: idx === 0,
                  onclick: () => {
                    [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
                    markDirty();
                    onMutate();
                  },
                },
                "↑",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  "aria-label": "Baustein nach unten verschieben",
                  title: "Nach unten",
                  disabled: idx === list.length - 1,
                  onclick: () => {
                    [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
                    markDirty();
                    onMutate();
                  },
                },
                "↓",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm danger",
                  onclick: () => {
                    list.splice(idx, 1);
                    markDirty();
                    onMutate();
                  },
                },
                "Entfernen",
              ),
            ),
          ),

          blk.kind === "delay"
            ? h(
                "label",
                { class: "field" },
                "Wartezeit (ms)",
                h("input", {
                  type: "number",
                  min: "10",
                  max: "60000",
                  value: String(blk.delay_ms ?? 300),
                  oninput: (e) => {
                    blk.delay_ms = Math.max(10, Number(e.target.value) || 100);
                    markDirty();
                  },
                }),
              )
            : null,

          blk.kind === "variable"
            ? h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "Variablenname",
                  h("input", {
                    type: "text",
                    value: blk.variable_op?.name || "",
                    oninput: (e) => {
                      blk.variable_op = blk.variable_op || { name: "", op: "set", value: 1 };
                      blk.variable_op.name = e.target.value;
                      markDirty();
                    },
                  }),
                ),
                h(
                  "label",
                  { class: "field" },
                  "Operation & Wert",
                  h(
                    "div",
                    { class: "row-inline" },
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          blk.variable_op = blk.variable_op || { name: "", op: "set", value: 1 };
                          blk.variable_op.op = e.target.value;
                          markDirty();
                        },
                      },
                      [
                        ["set", "Setzen (=)"],
                        ["add", "Addieren (+)"],
                        ["sub", "Subtrahieren (−)"],
                        ["toggle", "Umschalten"],
                        ["reset", "Zurücksetzen"],
                      ].map(([op, lbl]) =>
                        h("option", { value: op, selected: (blk.variable_op?.op || "set") === op }, lbl),
                      ),
                    ),
                    h("input", {
                      type: "text",
                      value: blk.variable_op?.value ?? "",
                      placeholder: "Wert",
                      oninput: (e) => {
                        blk.variable_op = blk.variable_op || { name: "", op: "set", value: 1 };
                        blk.variable_op.value = e.target.value;
                        markDirty();
                      },
                    }),
                  ),
                ),
              )
            : null,

          blk.kind === "value_change"
            ? h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "Eigenschaft & Modus",
                  h(
                    "div",
                    { class: "row-inline" },
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          blk.value_change = blk.value_change || { target_type: "direct_led", property: "brightness", mode: "relative", step: 10 };
                          blk.value_change.property = e.target.value;
                          markDirty();
                        },
                      },
                      [
                        ["brightness", "Helligkeit"],
                        ["hue", "Farbton"],
                        ["white", "Weiß"],
                        ["saturation", "Sättigung"],
                        ["color_temp", "Farbtemperatur"],
                        ["volume", "Lautstärke"],
                        ["value", "Wert"],
                      ].map(([p, lbl]) =>
                        h("option", { value: p, selected: (blk.value_change?.property || "brightness") === p }, lbl),
                      ),
                    ),
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          blk.value_change = blk.value_change || { target_type: "direct_led", property: "brightness", mode: "relative", step: 10 };
                          blk.value_change.bounds = e.target.value;
                          markDirty();
                        },
                      },
                      [["clamp", "Bei Min/Max stoppen"], ["wrap", "Umlauf (Wrap)"], ["bounce", "Umkehren (Bounce)"]].map(([v, l]) =>
                        h("option", { value: v, selected: (blk.value_change?.bounds || "clamp") === v }, l),
                      ),
                    ),
                  ),
                ),
                h(
                  "label",
                  { class: "field" },
                  "Min / Max / Schritt",
                  h(
                    "div",
                    { class: "row-inline" },
                    h("input", {
                      type: "number",
                      style: "width:70px;",
                      value: String(blk.value_change?.min ?? 0),
                      oninput: (e) => {
                        blk.value_change.min = Number(e.target.value);
                        markDirty();
                      },
                    }),
                    h("input", {
                      type: "number",
                      style: "width:70px;",
                      value: String(blk.value_change?.max ?? 100),
                      oninput: (e) => {
                        blk.value_change.max = Number(e.target.value);
                        markDirty();
                      },
                    }),
                    h("input", {
                      type: "number",
                      style: "width:70px;",
                      value: String(blk.value_change?.step ?? 10),
                      oninput: (e) => {
                        blk.value_change.step = Number(e.target.value);
                        markDirty();
                      },
                    }),
                  ),
                ),
              )
            : null,

          blk.kind === "led"
            ? h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "LED-Gruppe & Modus",
                  h(
                    "div",
                    { class: "row-inline" },
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          blk.led_group_op = blk.led_group_op || { group_id: "", mode: "on" };
                          blk.led_group_op.group_id = e.target.value;
                          markDirty();
                        },
                      },
                      [
                        h("option", { value: "grp_all" }, "Alle LEDs"),
                        ...(project.led_groups || []).map((g) =>
                          h("option", { value: g.id, selected: blk.led_group_op?.group_id === g.id }, g.name),
                        ),
                      ],
                    ),
                    h(
                      "select",
                      {
                        onchange: (e) => {
                          blk.led_group_op = blk.led_group_op || { group_id: "", mode: "on" };
                          blk.led_group_op.mode = e.target.value;
                          markDirty();
                        },
                      },
                      [
                        ["on", "Einschalten"],
                        ["off", "Ausschalten"],
                        ["toggle", "Umschalten"],
                        ["color", "Farbe setzen"],
                        ["effect", "Effekt starten"],
                        ["stop_effect", "Effekt stoppen"],
                      ].map(([m, lbl]) =>
                        h("option", { value: m, selected: (blk.led_group_op?.mode || "color") === m }, lbl),
                      ),
                    ),
                  ),
                ),
                h(
                  "label",
                  { class: "field" },
                  "Farbe",
                  h("input", {
                    type: "color",
                    value: blk.led_group_op?.color || "#38bdf8",
                    oninput: (e) => {
                      blk.led_group_op = blk.led_group_op || { group_id: "grp_all", mode: "color" };
                      blk.led_group_op.color = e.target.value;
                      markDirty();
                    },
                  }),
                ),
              )
            : null,

          (blk.kind === "action" || blk.kind === "smarthome" || blk.kind === "event" || blk.kind === "profile_layer")
            ? (() => {
                blk.step = blk.step || { action: "toggle", target_kind: "system", flag_index: 0 };
                return typeof renderDynamicStepFields === "function"
                  ? renderDynamicStepFields(blk.step, onMutate, true)
                  : h("div", { class: "meta-line" }, `Aktion: ${blk.step.action}`);
              })()
            : null,

          blk.kind === "condition"
            ? [
                h(
                  "div",
                  { class: "row-inline" },
                  h("span", { class: "meta-line" }, "Verknüpfung:"),
                  h(
                    "select",
                    {
                      onchange: (e) => {
                        blk.condition = blk.condition || { operator: "AND", clauses: [] };
                        blk.condition.operator = e.target.value;
                        markDirty();
                        onMutate();
                      },
                    },
                    [
                      ["AND", "UND (alle wahr)"],
                      ["OR", "ODER (mind. eine wahr)"],
                    ].map(([v, l]) => h("option", { value: v, selected: (blk.condition?.operator || "AND") === v }, l)),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.condition = blk.condition || { operator: "AND", clauses: [] };
                        blk.condition.clauses.push({ kind: "flag_on", flag_index: 0 });
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Klausel",
                  ),
                ),
                ...(blk.condition?.clauses || []).map((cl, cIdx) =>
                  renderConditionClauseRow(
                    cl,
                    () => {
                      markDirty();
                      onMutate();
                    },
                    () => {
                      blk.condition.clauses.splice(cIdx, 1);
                      markDirty();
                      onMutate();
                    },
                  ),
                ),
                h("strong", { class: "meta-line" }, "Dann-Zweig:"),
                h(
                  "div",
                  { class: "flow-nested" },
                  renderFlowBlockList((blk.children = blk.children || []), onMutate),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.children.push(makeFlowBlock("action"));
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Dann-Schritt",
                  ),
                ),
                h("strong", { class: "meta-line" }, "Sonst-Zweig:"),
                h(
                  "div",
                  { class: "flow-nested" },
                  renderFlowBlockList((blk.else_children = blk.else_children || []), onMutate),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.else_children.push(makeFlowBlock("action"));
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Sonst-Schritt",
                  ),
                ),
              ]
            : null,

          blk.kind === "loop" || blk.kind === "repeat"
            ? [
                h(
                  "div",
                  { class: "grid-2" },
                  h(
                    "label",
                    { class: "field" },
                    "Wiederholungen",
                    h("input", {
                      type: "number",
                      min: "1",
                      max: "50",
                      value: String(blk.repeat_count ?? 3),
                      oninput: (e) => {
                        blk.repeat_count = Math.max(1, Number(e.target.value) || 1);
                        markDirty();
                      },
                    }),
                  ),
                  h(
                    "label",
                    { class: "field" },
                    "Intervall (ms)",
                    h("input", {
                      type: "number",
                      min: "0",
                      max: "10000",
                      value: String(blk.interval_ms ?? 100),
                      oninput: (e) => {
                        blk.interval_ms = Math.max(0, Number(e.target.value) || 0);
                        markDirty();
                      },
                    }),
                  ),
                ),
                h(
                  "div",
                  { class: "flow-nested" },
                  renderFlowBlockList((blk.children = blk.children || []), onMutate),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.children.push(makeFlowBlock("action"));
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Schleifen-Schritt",
                  ),
                ),
              ]
            : null,

          blk.kind === "parallel"
            ? h(
                "div",
                { class: "flow-nested" },
                renderFlowBlockList((blk.children = blk.children || []), onMutate),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: () => {
                      blk.children.push(makeFlowBlock("action"));
                      markDirty();
                      onMutate();
                    },
                  },
                  "+ Parallelen Zweig",
                ),
              )
            : null,

          blk.kind === "error_handler"
            ? [
                h("strong", { class: "meta-line" }, "Standard-Ablauf:"),
                h(
                  "div",
                  { class: "flow-nested" },
                  renderFlowBlockList((blk.children = blk.children || []), onMutate),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.children.push(makeFlowBlock("action"));
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Ablaufschritt",
                  ),
                ),
                h("strong", { class: "meta-line" }, "Bei Fehler (Fallback):"),
                h(
                  "div",
                  { class: "flow-nested" },
                  renderFlowBlockList((blk.on_error = blk.on_error || []), onMutate),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      onclick: () => {
                        blk.on_error.push(makeFlowBlock("variable"));
                        markDirty();
                        onMutate();
                      },
                    },
                    "+ Ausweich-Schritt",
                  ),
                ),
              ]
            : null,
        );
      }),
    );
  }

  function renderFlowsView(pane) {
    ensureStudioArrays(project);
    const allFlows = findFlowBindings();
    if (!selectedFlowRef && allFlows.length) {
      selectedFlowRef = { controlId: allFlows[0].ctrl.id, bindingId: allFlows[0].binding.id };
    }
    const activeEntry =
      allFlows.find((x) => x.ctrl.id === selectedFlowRef?.controlId && x.binding.id === selectedFlowRef?.bindingId) ||
      allFlows[0] ||
      null;

    if (activeEntry && !Array.isArray(activeEntry.binding.flow_blocks)) {
      activeEntry.binding.flow_blocks = (activeEntry.binding.sequence_steps || []).map((st, idx) => ({
        id: st.id || uid("blk"),
        kind: "action",
        label: st.label || `Schritt ${idx + 1}`,
        step: cloneJson(st),
      }));
    }

    const createFlowOnSelectedControl = () => {
      const targetCtrl =
        (project.controls || []).find((c) => c.id === selectedControlId) || project.controls?.[0];
      if (!targetCtrl) {
        toast("Bitte zuerst eine Taste anlegen.");
        return;
      }
      const newBinding = {
        id: uid("flow"),
        trigger: targetCtrl.kind === "encoder" ? "enc_press" : "click",
        action: "flow",
        target_kind: "system",
        label: `Flow (${targetCtrl.label})`,
        flow_blocks: [makeFlowBlock("condition"), makeFlowBlock("delay"), makeFlowBlock("led")],
      };
      targetCtrl.bindings = targetCtrl.bindings || [];
      targetCtrl.bindings.push(newBinding);
      selectedFlowRef = { controlId: targetCtrl.id, bindingId: newBinding.id };
      markDirty();
      renderActiveStudioView();
      toast("Neuer visueller Flow erstellt.");
    };

    const runDirectFlowTest = async () => {
      if (!activeEntry) return;
      try {
        const res = await api(
          `/api/macropads/${encodeURIComponent(project.id)}/macros/${encodeURIComponent(activeEntry.binding.id)}/test`,
          "POST",
          {
            controller: project,
            control_id: activeEntry.ctrl.id,
            binding: activeEntry.binding,
            dry_run: simDryRun,
          },
        );
        lastFlowRun = res.run;
        renderActiveStudioView();
        toast(simDryRun ? "Flow-Simulation abgeschlossen." : "Flow live ausgeführt.");
      } catch (err) {
        toast(err.message);
      }
    };

    setChildren(
      pane,
      h(
        "div",
        { class: `sim-banner ${simDryRun ? "is-dryrun" : "is-live"}` },
        h(
          "div",
          {},
          h("strong", {}, simDryRun ? "Simulationsmodus (ohne Hardware-Ausführung)" : "Live-Ausführung aktiv"),
          h(
            "div",
            { class: "meta-line" },
            simDryRun
              ? "Makros und Flows testen, ohne echte SmartHome- oder System-Aktionen auszulösen."
              : "Achtung: Tests lösen echte verknüpfte Aktionen aus.",
          ),
        ),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                simDryRun = !simDryRun;
                renderActiveStudioView();
              },
            },
            simDryRun ? "Auf Live-Modus umschalten" : "Auf Simulation umschalten",
          ),
          h("button", { type: "button", class: "sm primary", onclick: createFlowOnSelectedControl }, "+ Neuer Flow auf gewählter Taste"),
        ),
      ),

      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h("div", { class: "studio-card-head" }, h("strong", {}, "Vorhandene Flows & Sequenzen")),
          allFlows.length === 0
            ? h("div", { class: "meta-line" }, "Noch kein Flow angelegt. Klicke oben auf „+ Neuer Flow“.")
            : allFlows.map(({ ctrl, binding }) => {
                const isActive = activeEntry?.binding.id === binding.id;
                return h(
                  "button",
                  {
                    type: "button",
                    class: `nav-item${isActive ? " primary" : ""}`,
                    "aria-current": isActive ? "page" : null,
                    onclick: () => {
                      selectedFlowRef = { controlId: ctrl.id, bindingId: binding.id };
                      renderActiveStudioView();
                    },
                  },
                  h("span", {}, `${ctrl.label} · ${binding.label || binding.action}`),
                  h("span", { class: "nav-badge" }, `${binding.flow_blocks?.length || binding.sequence_steps?.length || 0} Blöcke`),
                );
              }),
        ),

        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, activeEntry ? `Flow-Bausteine (${activeEntry.ctrl.label})` : "Flow-Ausführung"),
            activeEntry
              ? h(
                  "div",
                  { class: "row-inline" },
                  h("button", { type: "button", class: "sm primary", onclick: runDirectFlowTest }, simDryRun ? "▶ Flow simulieren" : "▶ Flow live testen"),
                )
              : null,
          ),
          activeEntry
            ? [
                h(
                  "div",
                  { class: "row-inline" },
                  [
                    ["action", "+ Aktion"],
                    ["condition", "+ Wenn/Dann"],
                    ["delay", "+ Pause"],
                    ["loop", "+ Schleife"],
                    ["parallel", "+ Parallel"],
                    ["value_change", "+ Wert"],
                    ["variable", "+ Variable"],
                    ["led", "+ LED"],
                    ["error_handler", "+ Fehlerbehandlung"],
                  ].map(([k, lbl]) =>
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm",
                        onclick: () => {
                          activeEntry.binding.action = "flow";
                          activeEntry.binding.flow_blocks = activeEntry.binding.flow_blocks || [];
                          activeEntry.binding.flow_blocks.push(makeFlowBlock(k));
                          markDirty();
                          renderActiveStudioView();
                        },
                      },
                      lbl,
                    ),
                  ),
                ),
                renderFlowBlockList(activeEntry.binding.flow_blocks || [], () => renderActiveStudioView()),
              ]
            : h("div", { class: "meta-line" }, "Wähle links einen Flow aus oder erstelle einen neuen."),
          lastFlowRun
            ? h(
                "div",
                { class: "card-box" },
                h(
                  "div",
                  { class: "row-inline", style: "justify-content:space-between;" },
                  h("strong", {}, `Letzter Lauf: ${lastFlowRun.status} (${lastFlowRun.simulated ? "Simulation" : "Live"})`),
                  h("span", { class: "meta-line mono" }, `${lastFlowRun.steps_executed} Schritte`),
                ),
                (lastFlowRun.trace || []).map((t) =>
                  h(
                    "div",
                    { class: "row-inline", style: "justify-content:space-between;font-size:12px;" },
                    h("span", {}, `${t.ok ? "✓" : "✗"} [${t.kind}] ${t.label}`),
                    h("span", { class: "meta-line" }, `${t.message} (${t.duration_ms}ms)`),
                  ),
                ),
              )
            : null,
        ),
      ),
    );
  }

  // --- View 3: LED-Gruppen, Zusatz-LEDs & Effekte ---
  async function refreshLedPreview(pane) {
    if (!project) return;
    try {
      liveLedFrame = await api(`/api/macropads/${encodeURIComponent(project.id)}/led-frame`);
      const box = pane.querySelector("#ledLivePreviewBox");
      if (box) renderLedFramePreviewBox(box);
    } catch {
      // ignore transient poll error
    }
  }

  function renderLedFramePreviewBox(box) {
    if (!liveLedFrame) {
      setChildren(box, h("div", { class: "meta-line" }, "Lade LED-Frame…"));
      return;
    }
    setChildren(
      box,
      h(
        "div",
        { class: "row-inline", style: "flex-wrap:wrap;gap:10px;" },
        (liveLedFrame.status_leds || []).map((sl) =>
          h(
            "div",
            { class: "card-box", style: "min-width:130px;padding:8px;" },
            h(
              "div",
              { class: "row-inline" },
              h("span", {
                style: `width:14px;height:14px;border-radius:50%;display:inline-block;background:${sl.active ? sl.color : "#334155"};border:1px solid var(--line);`,
              }),
              h("strong", {}, sl.roleLabel),
            ),
            h("div", { class: "meta-line" }, sl.stateLabel),
          ),
        ),
      ),
      h(
        "div",
        { class: "row-inline", style: "flex-wrap:wrap;gap:8px;margin-top:8px;" },
        (liveLedFrame.pixels || [])
          .filter((px) => px.kind !== "status")
          .map((px) =>
            h(
              "div",
              { class: "card-box", style: "min-width:110px;padding:8px;" },
              h(
                "div",
                { class: "row-inline" },
                h("span", {
                  style: `width:16px;height:16px;border-radius:4px;display:inline-block;background:${px.active ? px.color : "#1e293b"};opacity:${px.active ? Math.max(0.25, (px.brightness || 100) / 100) : 0.35};`,
                }),
                h("strong", {}, px.label),
              ),
              h("div", { class: "meta-line mono" }, `${px.color} · ${px.brightness}%`),
            ),
          ),
      ),
    );
  }

  function renderLedsView(pane) {
    ensureStudioArrays(project);
    window.MacropadShared?.ensureStatusLedConfig?.(project);
    if (!ledPreviewTimer) {
      refreshLedPreview(pane);
      ledPreviewTimer = setInterval(() => {
        if (activeView === "leds") refreshLedPreview(pane);
      }, 450);
    }

    const outPins = (window.MacropadShared?.getPinsForBoard?.(project.board_id, project.variant) || []).filter(
      (p) => (p.roles || []).includes("digital_out"),
    );

    setChildren(
      pane,
      h(
        "div",
        { class: "studio-card" },
        h(
          "div",
          { class: "studio-card-head" },
          h("strong", {}, "Live LED-Monitor (inkl. Status-LEDs & Effekte)"),
          h("button", { type: "button", class: "sm", onclick: () => refreshLedPreview(pane) }, "Frame aktualisieren"),
        ),
        h("div", { id: "ledLivePreviewBox" }),
      ),

      window.MacropadShared?.renderStatusLedConfigBox
        ? h(
            "div",
            { class: "studio-card" },
            window.MacropadShared.renderStatusLedConfigBox(project, {
              title: "Status-LED Pins & Hardware-Modus",
              showBehavior: true,
              showColors: true,
              validationObj: validationState,
              onAutoAssign: async () => {
                const res = await autoAssignPinsForController(project);
                if (res?.controller) project = res.controller;
                if (res?.validation) validationState = res.validation;
                markDirty();
                await refreshValidation();
                renderAll();
                toast("Status-LED Pins automatisch vergeben.");
              },
              onChange: async (msg) => {
                markDirty();
                await refreshValidation();
                renderAll();
                refreshLedPreview(pane);
                if (msg) toast(msg);
              },
            }),
          )
        : null,

      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, `LED-Gruppen (${project.led_groups.length})`),
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: () => {
                  project.led_groups.push({
                    id: uid("grp"),
                    name: `Gruppe ${project.led_groups.length + 1}`,
                    selector: "all",
                    color: "#38bdf8",
                    brightness: 80,
                  });
                  markDirty();
                  renderAll();
                },
              },
              "+ Gruppe",
            ),
          ),
          project.led_groups.map((grp, idx) =>
            h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: grp.name,
                  oninput: (e) => {
                    grp.name = e.target.value;
                    markDirty();
                  },
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger btn-icon-sq",
                    "aria-label": `LED-Gruppe ${grp.name || idx + 1} entfernen`,
                    title: "LED-Gruppe entfernen",
                    onclick: () => {
                      project.led_groups.splice(idx, 1);
                      markDirty();
                      renderAll();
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
                  "Auswahlmodus",
                  h(
                    "select",
                    {
                      onchange: (e) => {
                        grp.selector = e.target.value;
                        markDirty();
                        renderActiveStudioView();
                      },
                    },
                    [
                      ["all", "Alle LEDs"],
                      ["row", "Ganze Zeile"],
                      ["col", "Ganze Spalte"],
                      ["range", "Index-Bereich"],
                      ["manual", "Manuelle IDs"],
                      ["cross_pad", "Anderer Controller"],
                    ].map(([v, l]) => h("option", { value: v, selected: grp.selector === v }, l)),
                  ),
                ),
                h(
                  "label",
                  { class: "field" },
                  "Standard-Farbe",
                  h("input", {
                    type: "color",
                    value: grp.color || "#38bdf8",
                    oninput: (e) => {
                      grp.color = e.target.value;
                      markDirty();
                      renderPadGrid();
                    },
                  }),
                ),
              ),
              grp.selector === "row"
                ? h(
                    "label",
                    { class: "field" },
                    "Zeilen-Index (0-basiert)",
                    h("input", {
                      type: "number",
                      min: "0",
                      value: String(grp.row ?? 0),
                      oninput: (e) => {
                        grp.row = Number(e.target.value) || 0;
                        markDirty();
                      },
                    }),
                  )
                : null,
              grp.selector === "col"
                ? h(
                    "label",
                    { class: "field" },
                    "Spalten-Index (0-basiert)",
                    h("input", {
                      type: "number",
                      min: "0",
                      value: String(grp.col ?? 0),
                      oninput: (e) => {
                        grp.col = Number(e.target.value) || 0;
                        markDirty();
                      },
                    }),
                  )
                : null,
              grp.selector === "range"
                ? h(
                    "div",
                    { class: "grid-2" },
                    h("input", {
                      type: "number",
                      value: String(grp.from_index ?? 0),
                      oninput: (e) => {
                        grp.from_index = Number(e.target.value) || 0;
                        markDirty();
                      },
                    }),
                    h("input", {
                      type: "number",
                      value: String(grp.to_index ?? 5),
                      oninput: (e) => {
                        grp.to_index = Number(e.target.value) || 0;
                        markDirty();
                      },
                    }),
                  )
                : null,
              grp.selector === "cross_pad"
                ? h(
                    "select",
                    {
                      onchange: (e) => {
                        grp.target_controller_id = e.target.value;
                        markDirty();
                      },
                    },
                    allProjects.map((mp) => h("option", { value: mp.id, selected: grp.target_controller_id === mp.id }, mp.name)),
                  )
                : null,
            ),
          ),
        ),

        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, `LED-Effekte (${project.led_effects.length}) & Zusatz-LEDs (${project.extra_leds.length})`),
            h(
              "div",
              { class: "row-inline" },
              h(
                "button",
                {
                  type: "button",
                  class: "sm primary",
                  onclick: () => {
                    project.led_effects.push({
                      id: uid("fx"),
                      name: `Effekt ${project.led_effects.length + 1}`,
                      group_id: project.led_groups[0]?.id || "grp_all",
                      kind: "pulse",
                      color: "#38bdf8",
                      secondary_color: "#f43f5e",
                      speed_ms: 900,
                      brightness: 90,
                      active: true,
                    });
                    markDirty();
                    renderActiveStudioView();
                  },
                },
                "+ Effekt",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: () => {
                    project.extra_leds.push({
                      id: uid("xled"),
                      label: `Zusatz-LED ${project.extra_leds.length + 1}`,
                      led_index: (project.controls?.length || 0) + project.extra_leds.length,
                      pin: null,
                      default_color: "#22c55e",
                    });
                    markDirty();
                    renderActiveStudioView();
                  },
                },
                "+ Zusatz-LED",
              ),
            ),
          ),
          project.led_effects.map((fx, idx) =>
            h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: fx.name,
                  oninput: (e) => {
                    fx.name = e.target.value;
                    markDirty();
                  },
                }),
                h(
                  "label",
                  { class: "row-inline" },
                  h("input", {
                    type: "checkbox",
                    checked: fx.active,
                    onchange: (e) => {
                      fx.active = e.target.checked;
                      markDirty();
                      saveProject(true);
                    },
                  }),
                  "Aktiv",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger btn-icon-sq",
                    "aria-label": `LED-Effekt ${fx.name || idx + 1} entfernen`,
                    title: "LED-Effekt entfernen",
                    onclick: () => {
                      project.led_effects.splice(idx, 1);
                      markDirty();
                      renderActiveStudioView();
                    },
                  },
                  "×",
                ),
              ),
              h(
                "div",
                { class: "grid-2" },
                h(
                  "select",
                  {
                    onchange: (e) => {
                      fx.kind = e.target.value;
                      markDirty();
                      saveProject(true);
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
                  ].map(([v, l]) => h("option", { value: v, selected: fx.kind === v }, l)),
                ),
                h(
                  "div",
                  { class: "row-inline" },
                  h("input", {
                    type: "color",
                    value: fx.color || "#38bdf8",
                    oninput: (e) => {
                      fx.color = e.target.value;
                      markDirty();
                    },
                  }),
                  h("input", {
                    type: "number",
                    min: "100",
                    max: "10000",
                    style: "width:90px;",
                    value: String(fx.speed_ms ?? 900),
                    oninput: (e) => {
                      fx.speed_ms = Math.max(100, Number(e.target.value) || 900);
                      markDirty();
                    },
                  }),
                ),
              ),
            ),
          ),
          project.extra_leds.map((xl, idx) => {
            const pinCls = window.MacropadShared?.pinFieldStatusClass?.(xl.pin, validationState) || "";
            const pinIssues = window.MacropadShared?.getPinIssuesForPin?.(xl.pin, validationState) || [];
            return h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: xl.label,
                  oninput: (e) => {
                    xl.label = e.target.value;
                    markDirty();
                  },
                }),
                h("input", {
                  type: "color",
                  value: xl.default_color || "#22c55e",
                  oninput: (e) => {
                    xl.default_color = e.target.value;
                    markDirty();
                  },
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger btn-icon-sq",
                    "aria-label": `Zusatz-LED ${xl.label || idx + 1} entfernen`,
                    title: "Zusatz-LED entfernen",
                    onclick: async () => {
                      project.extra_leds.splice(idx, 1);
                      markDirty();
                      await refreshValidation();
                      renderAll();
                    },
                  },
                  "×",
                ),
              ),
              h(
                "label",
                { class: `field ${pinCls}` },
                "GPIO Pin (optional für eigene Status-/Zusatz-LED)",
                h(
                  "select",
                  {
                    "aria-label": `GPIO Pin für ${xl.label || "Zusatz-LED"}`,
                    onchange: async (e) => {
                      xl.pin = e.target.value === "" ? null : Number(e.target.value);
                      markDirty();
                      await refreshValidation();
                      renderAll();
                      toast("Zusatz-LED Pin aktualisiert.");
                    },
                  },
                  h("option", { value: "", selected: xl.pin == null }, "– Kein Pin –"),
                  outPins.map((p) =>
                    h(
                      "option",
                      {
                        value: String(p.gpio),
                        selected: Number(xl.pin) === p.gpio,
                        disabled: Boolean(p.flash_reserved),
                      },
                      window.MacropadShared?.formatPinLabel?.(p) || `GPIO ${p.gpio}`,
                    ),
                  ),
                ),
                pinIssues.map((iss) => h("span", { class: `pin-issue-msg ${iss.level}` }, iss.message)),
              ),
            );
          }),
        ),
      ),
    );
    const box = pane.querySelector("#ledLivePreviewBox");
    if (box) renderLedFramePreviewBox(box);
  }

  // --- View 4: Ebenen, Profile, Versionierung & Logischer Export/Import ---
  async function refreshVersions() {
    if (!project) return;
    try {
      const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/versions`);
      versionsList = res.versions || [];
    } catch {
      versionsList = project.profile_versions || [];
    }
  }

  function renderLayersView(pane) {
    ensureStudioArrays(project);
    let snapNoteInput = null;
    if (!Array.isArray(project.profiles) || project.profiles.length === 0) {
      project.profiles = [
        { id: "prof_1", index: 0, name: "Profil 1 · LED & SmartHome", mode: "led", color: "#0284c7", led_slot: 0 },
        { id: "prof_2", index: 1, name: "Profil 2 · Makros", mode: "macro", color: "#10b981", led_slot: 1 },
      ];
    }
    const palette = ["#0284c7", "#10b981", "#7c3aed", "#f59e0b", "#ec4899", "#06b6d4"];
    const pIdx = Math.max(0, Math.min(project.profiles.length - 1, Number(project.active_profile || 0)));

    const activateProfileInEditor = (idx) => {
      project.active_profile = idx;
      project.active_layer = idx;
      simActiveProfile = idx;
      (project.layers_config || []).forEach((l) => {
        if (l && (l.mode === "permanent" || /^layer_\d+$/.test(String(l.id || "")))) {
          l.active = l.index === idx;
        }
      });
      markDirty();
      renderAll();
      if (project.id) {
        api(`/api/macropads/${encodeURIComponent(project.id)}/active-profile`, "POST", { profile_index: idx }).catch(() => {});
      }
    };

    setChildren(
      pane,
      h(
        "div",
        { class: "studio-card", style: "margin-bottom:14px;" },
        h(
          "div",
          { class: "studio-card-head" },
          h("strong", {}, `Geräte-Profile (${project.profiles.length} / 6)`),
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              disabled: project.profiles.length >= 6,
              onclick: () => {
                if (project.profiles.length >= 6) return;
                pushUndoSnapshot();
                const idx = project.profiles.length;
                const nextColor = palette[idx % palette.length];
                project.profiles.push({
                  id: `prof_${Date.now().toString(36)}`,
                  index: idx,
                  name: `Profil ${idx + 1}`,
                  mode: "mixed",
                  color: nextColor,
                  led_slot: idx % 3,
                });
                if (!project.layers_config.some((l) => l.index === idx)) {
                  project.layers_config.push({
                    id: `layer_${idx}`,
                    index: idx,
                    name: `Profil ${idx + 1}`,
                    mode: "permanent",
                    color: nextColor,
                    priority: idx,
                    active: false,
                  });
                }
                markDirty();
                renderAll();
                toast(`Profil ${idx + 1} hinzugefügt.`);
              },
            },
            "+ Profil hinzufügen",
          ),
        ),
        h(
          "div",
          { class: "studio-grid-3" },
          project.profiles.map((prof, idx) => {
            const isActive = idx === pIdx;
            return h(
              "div",
              { class: "card-box", style: isActive ? `border-color:${prof.color || "#0284c7"};box-shadow:0 0 0 1px ${prof.color || "#0284c7"} inset;` : "" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h(
                  "div",
                  { class: "row-inline" },
                  h("span", { class: "swatch-dot", style: `background:${prof.color || "#0284c7"}` }),
                  h("strong", {}, `Profil ${idx + 1}`),
                  isActive ? h("span", { class: "diag-tag sim" }, "Aktiv") : null,
                ),
                h(
                  "div",
                  { class: "row-inline" },
                  !isActive
                    ? h(
                        "button",
                        {
                          type: "button",
                          class: "sm primary",
                          onclick: () => activateProfileInEditor(idx),
                        },
                        "Aktivieren",
                      )
                    : null,
                  project.profiles.length > 1
                    ? h(
                        "button",
                        {
                          type: "button",
                          class: "sm danger btn-icon-sq",
                          "aria-label": `Profil ${prof.name || idx + 1} entfernen`,
                          title: "Profil entfernen",
                          onclick: () => {
                            pushUndoSnapshot();
                            project.profiles.splice(idx, 1);
                            project.profiles.forEach((p, i) => (p.index = i));
                            for (const c of project.controls || []) {
                              for (const b of c.bindings || []) {
                                if (b.profile_index !== null && b.profile_index !== undefined) {
                                  if (Number(b.profile_index) === idx) b.profile_index = null;
                                  else if (Number(b.profile_index) > idx) b.profile_index = Number(b.profile_index) - 1;
                                }
                                if (b.target_profile_index !== null && b.target_profile_index !== undefined) {
                                  if (Number(b.target_profile_index) === idx) b.target_profile_index = 0;
                                  else if (Number(b.target_profile_index) > idx) b.target_profile_index = Number(b.target_profile_index) - 1;
                                }
                              }
                            }
                            const nextActive = Math.max(0, Math.min(project.profiles.length - 1, pIdx >= idx ? pIdx - 1 : pIdx));
                            activateProfileInEditor(nextActive);
                          },
                        },
                        "×",
                      )
                    : null,
                ),
              ),
              h(
                "label",
                { class: "field" },
                "Profilname",
                h("input", {
                  type: "text",
                  maxlength: "48",
                  value: prof.name || "",
                  oninput: (e) => {
                    prof.name = e.target.value;
                    markDirty();
                    renderAll();
                  },
                }),
              ),
              h(
                "div",
                { class: "grid-2" },
                h(
                  "label",
                  { class: "field" },
                  "Profil-Modus",
                  h(
                    "select",
                    {
                      onchange: (e) => {
                        prof.mode = e.target.value;
                        markDirty();
                        renderAll();
                      },
                    },
                    [
                      ["led", "LED & SmartHome"],
                      ["macro", "Makros & Hotkeys"],
                      ["mixed", "Gemischt (LED + Makros)"],
                    ].map(([v, l]) => h("option", { value: v, selected: (prof.mode || "led") === v }, l)),
                  ),
                ),
                h(
                  "label",
                  { class: "field" },
                  "Status-LED & Farbe",
                  h(
                    "div",
                    { class: "row-inline" },
                    h("input", {
                      type: "color",
                      value: prof.color || "#0284c7",
                      oninput: (e) => {
                        prof.color = e.target.value;
                        markDirty();
                        renderAll();
                      },
                    }),
                    h(
                      "select",
                      {
                        style: "flex:1;",
                        onchange: (e) => {
                          prof.led_slot = Number(e.target.value) || 0;
                          markDirty();
                          renderAll();
                        },
                      },
                      [
                        ["0", "LED 1"],
                        ["1", "LED 2"],
                        ["2", "LED 3"],
                      ].map(([v, l]) => h("option", { value: v, selected: Number(prof.led_slot ?? idx % 3) === Number(v) }, l)),
                    ),
                  ),
                ),
              ),
            );
          }),
        ),
      ),

      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, `Ebenen (Layers: ${project.layers_config.length})`),
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: () => {
                  const idx = project.layers_config.length;
                  project.layers_config.push({
                    id: `layer_${idx}`,
                    index: idx,
                    name: `Ebene ${idx + 1}`,
                    mode: "toggle",
                    color: "#8b5cf6",
                    priority: idx,
                    active: false,
                  });
                  markDirty();
                  renderActiveStudioView();
                },
              },
              "+ Ebene hinzufügen",
            ),
          ),
          project.layers_config.map((lay, idx) =>
            h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: lay.name,
                  oninput: (e) => {
                    lay.name = e.target.value;
                    markDirty();
                  },
                }),
                h("span", { class: "diag-tag mono" }, lay.id),
                idx > 0
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger btn-icon-sq",
                        "aria-label": `Ebene ${lay.name || idx + 1} entfernen`,
                        title: "Ebene entfernen",
                        onclick: () => {
                          project.layers_config.splice(idx, 1);
                          markDirty();
                          renderActiveStudioView();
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
                  "select",
                  {
                    onchange: (e) => {
                      lay.mode = e.target.value;
                      markDirty();
                    },
                  },
                  [
                    ["permanent", "Dauerhaft (Permanent)"],
                    ["momentary", "Momentan (Hold)"],
                    ["toggle", "Umschaltbar (Toggle)"],
                    ["conditional", "Bedingt (Conditional)"],
                  ].map(([v, l]) => h("option", { value: v, selected: lay.mode === v }, l)),
                ),
                h(
                  "div",
                  { class: "row-inline" },
                  h("input", {
                    type: "color",
                    value: lay.color || "#0284c7",
                    oninput: (e) => {
                      lay.color = e.target.value;
                      markDirty();
                    },
                  }),
                  h("input", {
                    type: "number",
                    style: "width:70px;",
                    title: "Priorität",
                    value: String(lay.priority ?? idx),
                    oninput: (e) => {
                      lay.priority = Number(e.target.value) || 0;
                      markDirty();
                    },
                  }),
                ),
              ),
            ),
          ),
        ),

        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, "Profil-Versionierung & Schnappschüsse"),
          ),
          h(
            "div",
            { class: "row-inline" },
            (() => {
              snapNoteInput = h("input", { type: "text", placeholder: "Notiz für Version (z. B. Vor Umbau)" });
              return snapNoteInput;
            })(),
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: async () => {
                  try {
                    await saveProject(true);
                    const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/versions`, "POST", {
                      note: snapNoteInput?.value || "Manueller Schnappschuss",
                    });
                    versionsList = res.versions || [];
                    project.profile_versions = versionsList;
                    renderActiveStudioView();
                    toast("Versions-Schnappschuss gespeichert.");
                  } catch (err) {
                    toast(err.message);
                  }
                },
              },
              "Schnappschuss erstellen",
            ),
          ),
          (versionsList.length ? versionsList : project.profile_versions || []).map((v) =>
            h(
              "div",
              { class: "row-inline", style: "justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);" },
              h(
                "div",
                {},
                h("strong", {}, `v${v.version} · ${v.note}`),
                h("div", { class: "meta-line mono" }, v.created_at),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "sm",
                  onclick: async () => {
                    try {
                      const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/versions/restore`, "POST", {
                        version_id: v.id,
                      });
                      if (res.controller) {
                        project = res.controller;
                        const idx = allProjects.findIndex((p) => p.id === project.id);
                        if (idx >= 0) allProjects[idx] = project;
                      }
                      await refreshValidation();
                      renderAll();
                      toast(`Version v${v.version} wiederhergestellt.`);
                    } catch (err) {
                      toast(err.message);
                    }
                  },
                },
                "Wiederherstellen",
              ),
            ),
          ),
        ),
      ),

      h(
        "div",
        { class: "studio-card" },
        h(
          "div",
          { class: "studio-card-head" },
          h("strong", {}, "Logische Profil-Portabilität (Hardware-unabhängiger Export / Import)"),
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
                    await saveProject(true);
                    const data = await api(`/api/macropads/${encodeURIComponent(project.id)}/export-logical`);
                    logicalJsonBuffer = JSON.stringify(data, null, 2);
                    importLogicalStatus = `Export bereit (${data.logical_controls?.length || 0} logische Tasten). GPIO-Pins werden beim Import auf Ziel-Hardware bewahrt.`;
                    renderActiveStudioView();
                  } catch (err) {
                    toast(err.message);
                  }
                },
              },
              "Logisches Profil exportieren",
            ),
            h(
              "button",
              {
                type: "button",
                class: "sm",
                onclick: async () => {
                  try {
                    const parsed = JSON.parse(logicalJsonBuffer || "{}");
                    const updated = await api(`/api/macropads/${encodeURIComponent(project.id)}/import-logical`, "POST", parsed);
                    project = updated;
                    const idx = allProjects.findIndex((p) => p.id === project.id);
                    if (idx >= 0) allProjects[idx] = project;
                    importLogicalStatus = "✓ Logisches Profil auf dieses Board übertragen (Ziel-GPIOs blieben erhalten).";
                    await refreshValidation();
                    renderAll();
                    toast("Logisches Profil importiert.");
                  } catch (err) {
                    importLogicalStatus = `Fehler: ${err.message}`;
                    renderActiveStudioView();
                  }
                },
              },
              "Auf aktuelles Pad importieren",
            ),
          ),
        ),
        importLogicalStatus ? h("div", { class: "status-banner info" }, importLogicalStatus) : null,
        h("textarea", {
          rows: "7",
          class: "mono",
          placeholder: "Exportiertes JSON hier einfügen oder oben auf Export klicken...",
          value: logicalJsonBuffer,
          oninput: (e) => {
            logicalJsonBuffer = e.target.value;
          },
        }),
      ),
    );
  }

  // --- View 5: Variablen, Timer & Ereignis-Automationen ---
  function renderAutomationView(pane) {
    ensureStudioArrays(project);

    setChildren(
      pane,
      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, `Variablen & Zähler (${project.variables.length})`),
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: () => {
                  project.variables.push({
                    id: uid("var"),
                    name: `var_${project.variables.length + 1}`,
                    scope: "controller",
                    type: "number",
                    value: 0,
                    default_value: 0,
                    min: 0,
                    max: 100,
                    step: 1,
                  });
                  markDirty();
                  renderActiveStudioView();
                },
              },
              "+ Variable",
            ),
          ),
          project.variables.map((v, idx) =>
            h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: v.name,
                  class: "mono",
                  oninput: (e) => {
                    v.name = e.target.value;
                    markDirty();
                  },
                }),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger btn-icon-sq",
                    "aria-label": `Variable ${v.name || idx + 1} entfernen`,
                    title: "Variable entfernen",
                    onclick: () => {
                      project.variables.splice(idx, 1);
                      markDirty();
                      renderActiveStudioView();
                    },
                  },
                  "×",
                ),
              ),
              h(
                "div",
                { class: "grid-2" },
                h(
                  "select",
                  {
                    onchange: (e) => {
                      v.scope = e.target.value;
                      markDirty();
                    },
                  },
                  [
                    ["controller", "Bereich: Controller"],
                    ["global", "Bereich: Global (alle Pads)"],
                    ["profile", "Bereich: Profil"],
                  ].map(([val, lbl]) => h("option", { value: val, selected: v.scope === val }, lbl)),
                ),
                h(
                  "select",
                  {
                    onchange: (e) => {
                      v.type = e.target.value;
                      markDirty();
                    },
                  },
                  [
                    ["number", "Typ: Zahl"],
                    ["counter", "Typ: Zähler"],
                    ["boolean", "Typ: Schalter (Ein/Aus)"],
                    ["string", "Typ: Text"],
                    ["timer", "Typ: Timer"],
                    ["state", "Typ: Zustand"],
                  ].map(([t, lbl]) => h("option", { value: t, selected: v.type === t }, lbl)),
                ),
              ),
              h(
                "div",
                { class: "row-inline" },
                h("input", {
                  type: "text",
                  placeholder: "Startwert",
                  value: String(v.default_value ?? v.value ?? 0),
                  oninput: (e) => {
                    v.default_value = e.target.value;
                    v.value = e.target.value;
                    markDirty();
                  },
                }),
                h("input", {
                  type: "number",
                  placeholder: "Min",
                  style: "width:70px;",
                  value: v.min !== undefined ? String(v.min) : "",
                  oninput: (e) => {
                    v.min = e.target.value === "" ? undefined : Number(e.target.value);
                    markDirty();
                  },
                }),
                h("input", {
                  type: "number",
                  placeholder: "Max",
                  style: "width:70px;",
                  value: v.max !== undefined ? String(v.max) : "",
                  oninput: (e) => {
                    v.max = e.target.value === "" ? undefined : Number(e.target.value);
                    markDirty();
                  },
                }),
              ),
            ),
          ),
        ),

        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, `Ereignis-Automationen (${project.automations.length})`),
            h(
              "button",
              {
                type: "button",
                class: "sm primary",
                onclick: () => {
                  project.automations.push({
                    id: uid("auto"),
                    name: `Automation ${project.automations.length + 1}`,
                    enabled: true,
                    event: "key_press",
                    condition: { operator: "AND", clauses: [] },
                    actions: [makeFlowBlock("variable")],
                  });
                  markDirty();
                  renderActiveStudioView();
                },
              },
              "+ Automation",
            ),
          ),
          project.automations.map((rule, idx) =>
            h(
              "div",
              { class: "card-box" },
              h(
                "div",
                { class: "row-inline", style: "justify-content:space-between;" },
                h("input", {
                  type: "text",
                  value: rule.name,
                  oninput: (e) => {
                    rule.name = e.target.value;
                    markDirty();
                  },
                }),
                h(
                  "label",
                  { class: "row-inline" },
                  h("input", {
                    type: "checkbox",
                    checked: rule.enabled,
                    onchange: (e) => {
                      rule.enabled = e.target.checked;
                      markDirty();
                    },
                  }),
                  "Aktiv",
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm danger btn-icon-sq",
                    "aria-label": `Automation ${rule.name || idx + 1} entfernen`,
                    title: "Automation entfernen",
                    onclick: () => {
                      project.automations.splice(idx, 1);
                      markDirty();
                      renderActiveStudioView();
                    },
                  },
                  "×",
                ),
              ),
              h(
                "div",
                { class: "grid-2" },
                h(
                  "select",
                  {
                    onchange: (e) => {
                      rule.event = e.target.value;
                      markDirty();
                    },
                  },
                  [
                    ["key_press", "Wenn Taste gedrückt"],
                    ["key_release", "Wenn Taste losgelassen"],
                    ["key_combo", "Bei Multi-Tastenkombination"],
                    ["encoder_turn", "Wenn Drehgeber gedreht"],
                    ["profile_change", "Bei Profilwechsel"],
                    ["layer_change", "Bei Ebenenwechsel"],
                    ["device_online", "Wenn Gerät online"],
                    ["device_offline", "Wenn Gerät offline"],
                    ["device_value_change", "Wenn Gerätewert geändert"],
                    ["variable_change", "Wenn Variable geändert"],
                    ["timer_tick", "Bei Timer-Tick"],
                    ["action_error", "Bei Ausführungsfehler"],
                  ].map(([v, l]) => h("option", { value: v, selected: rule.event === v }, l)),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "sm",
                    onclick: () => {
                      rule.actions = rule.actions || [];
                      rule.actions.push(makeFlowBlock("action"));
                      markDirty();
                      renderActiveStudioView();
                    },
                  },
                  "+ Flow-Aktion anfügen",
                ),
              ),
              renderFlowBlockList((rule.actions = rule.actions || []), () => renderActiveStudioView()),
            ),
          ),
        ),
      ),
    );
  }

  // --- View 6: Virtueller Simulator, Befehls-Lebenszyklus & Diagnose ---
  async function refreshRuntimeSnapshot() {
    if (!project) return;
    try {
      runtimeSnapshot = await api("/api/runtime/state");
      const activeCtrl = (runtimeSnapshot.controllers || []).find((c) => c.id === project.id);
      if (activeCtrl && Number.isFinite(Number(activeCtrl.active_profile))) {
        simActiveProfile = Number(activeCtrl.active_profile);
      }
      liveLedFrame = await api(`/api/macropads/${encodeURIComponent(project.id)}/led-frame`);
    } catch {
      // ignore poll errors
    }
  }

  function scheduleSimTick(delayMs) {
    if (simTickTimer) {
      clearTimeout(simTickTimer);
      simTickTimer = null;
    }
    simTickTimer = setTimeout(() => {
      simTickTimer = null;
      simInputQueue = simInputQueue.then(async () => {
        if (!project) return;
        try {
          const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/simulate/tick`, "POST", {
            controller: project,
            preserve_runtime_state: true,
            dry_run: simDryRun,
          });
          if (res.active_profile !== undefined) {
            simActiveProfile = Number(res.active_profile);
            if (!simDryRun) {
              project.active_profile = simActiveProfile;
              project.active_layer = simActiveProfile;
              if (typeof renderTopbar === "function") renderTopbar();
            }
          }
          if (res.detected?.length || res.results?.length) {
            lastSimResult = res;
            liveLedFrame = res.led_frame || liveLedFrame;
            await refreshRuntimeSnapshot();
            renderActiveStudioView();
          }
        } catch {
          // ignore poll errors
        }
      });
    }, Math.max(20, delayMs));
  }

  function triggerSimInput(controlId, kind, nowMsOverride) {
    if (!project) return Promise.resolve();
    if (simTickTimer) {
      clearTimeout(simTickTimer);
      simTickTimer = null;
    }
    simInputQueue = simInputQueue.then(async () => {
      if (!project) return;
      try {
        const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/simulate/input`, "POST", {
          controller: project,
          preserve_runtime_state: true,
          control_id: controlId,
          kind,
          dry_run: simDryRun,
          now_ms: nowMsOverride,
        });
        if (res.active_profile !== undefined) {
          simActiveProfile = Number(res.active_profile);
          if (!simDryRun) {
            project.active_profile = simActiveProfile;
            project.active_layer = simActiveProfile;
            if (typeof renderTopbar === "function") renderTopbar();
          }
        }
        lastSimResult = res;
        liveLedFrame = res.led_frame || liveLedFrame;
        await refreshRuntimeSnapshot();
        renderActiveStudioView();

        const ctrl = (project.controls || []).find((c) => c.id === controlId);
        const dblMs = Number(ctrl?.double_click_ms ?? project.timing?.double_click_ms ?? 400);
        const trpMs = Number(ctrl?.triple_click_ms ?? project.timing?.triple_click_ms ?? 460);
        const longMs = Number(ctrl?.long_press_ms ?? project.timing?.long_press_ms ?? 650);
        const detectedTrigs = (res.detected || []).map((d) => d.trigger);

        if (kind === "press") {
          scheduleSimTick(longMs + 40);
        } else if (kind === "release") {
          const resolvedAlready = detectedTrigs.some((t) =>
            ["click", "double_click", "triple_click", "long_press", "enc_press", "enc_double", "enc_triple", "enc_long"].includes(t),
          );
          if (!resolvedAlready) {
            scheduleSimTick(Math.max(dblMs, trpMs) + 45);
          }
        }
      } catch (err) {
        toast(err.message);
      }
    });
    return simInputQueue;
  }

  function renderSimulatorView(pane) {
    ensureStudioArrays(project);
    if (!runtimePollTimer) {
      refreshRuntimeSnapshot().then(() => {
        if (activeView === "simulator") renderSimulatorBody(pane);
      });
      runtimePollTimer = setInterval(async () => {
        if (activeView === "simulator") {
          await refreshRuntimeSnapshot();
          renderSimulatorBody(pane);
        }
      }, 1500);
    }
    renderSimulatorBody(pane);
  }

  function renderSimulatorBody(pane) {
    const activeCtrlState = (runtimeSnapshot.controllers || []).find((c) => c.id === project.id);
    const virtualTargets = lastSimResult?.dry_run_targets || activeCtrlState?.dry_run_targets || {};
    const fastNow = Date.now();
    const simProfIdx = Math.max(
      0,
      Math.min(
        Math.max(0, (project.profiles?.length || 1) - 1),
        Number(activeCtrlState?.active_profile ?? simActiveProfile ?? project.active_profile ?? 0),
      ),
    );
    const simProf = project.profiles?.[simProfIdx] || project.profiles?.[0];

    const switchSimProfile = async (targetIdx, stepDelta) => {
      try {
        const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/active-profile`, "POST", {
          profile_index: targetIdx,
          step: stepDelta,
        });
        simActiveProfile = Number(res.active_profile ?? 0);
        project.active_profile = simActiveProfile;
        project.active_layer = simActiveProfile;
        liveLedFrame = res.led_frame || liveLedFrame;
        await refreshRuntimeSnapshot();
        if (typeof renderTopbar === "function") renderTopbar();
        renderSimulatorBody(pane);
      } catch (err) {
        toast(err.message);
      }
    };

    setChildren(
      pane,
      h(
        "div",
        { class: `sim-banner ${simDryRun ? "is-dryrun" : "is-live"}` },
        h(
          "div",
          {},
          h(
            "strong",
            {},
            simDryRun ? "Simulationsmodus aktiv (ohne Hardware-Ausführung)" : "Live-Modus aktiv",
          ),
          h(
            "div",
            { class: "meta-line" },
            simDryRun
              ? "Eingaben werden gegen isolierte virtuelle Zustände getestet — keine echten Geräte oder System-Programme werden verändert."
              : "Eingaben werden an verknüpfte SmartHome-Ziele und Laufzeit-Handler weitergeleitet.",
          ),
        ),
        h(
          "div",
          { class: "row-inline" },
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: () => {
                simDryRun = !simDryRun;
                renderSimulatorBody(pane);
              },
            },
            simDryRun ? "Auf Live-Modus umschalten" : "Auf Simulation umschalten",
          ),
          h(
            "button",
            {
              type: "button",
              class: "sm",
              onclick: async () => {
                const res = await api(`/api/macropads/${encodeURIComponent(project.id)}/simulate/reset`, "POST");
                lastSimResult = null;
                simChordSelection = [];
                simActiveProfile = res.active_profile ?? project.active_profile ?? 0;
                liveLedFrame = res.led_frame || liveLedFrame;
                await refreshRuntimeSnapshot();
                renderSimulatorBody(pane);
                toast("Simulation zurückgesetzt.");
              },
            },
            "Simulation zurücksetzen",
          ),
        ),
      ),

      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h(
            "div",
            { class: "studio-card-head" },
            h("strong", {}, "Virtuelles Macropad testen"),
            h(
              "div",
              { class: "row-inline" },
              h("span", { class: "swatch-dot", style: `background:${simProf?.color || "#0284c7"}` }),
              h(
                "span",
                { class: "meta-line" },
                `Profil ${simProfIdx + 1}: ${simProf?.name || `Profil ${simProfIdx + 1}`} · Modus: ${activeCtrlState?.active_encoder_mode ?? project.active_encoder_mode}`,
              ),
            ),
          ),
          h(
            "div",
            { class: "row-inline", style: "justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;" },
            h(
              "div",
              { class: "row-inline", style: "flex-wrap:wrap;" },
              (project.profiles || []).map((pr, prIdx) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: `sm${prIdx === simProfIdx ? " primary" : ""}`,
                    onclick: () => switchSimProfile(prIdx, undefined),
                  },
                  h("span", { class: "swatch-dot", style: `background:${pr.color || "#0284c7"};margin-right:4px;` }),
                  pr.name,
                ),
              ),
              (project.profiles || []).length > 1
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "sm",
                      title: "Nächstes Profil testen",
                      onclick: () => switchSimProfile(undefined, 1),
                    },
                    "↻ +1",
                  )
                : null,
            ),
            liveLedFrame?.status_leds?.length
              ? h(
                  "div",
                  { class: "row-inline" },
                  liveLedFrame.status_leds.map((sl) =>
                    h(
                      "span",
                      { class: "row-inline", title: `${sl.roleLabel}: ${sl.stateLabel}`, style: "font-size:11px;gap:4px;" },
                      h("span", {
                        class: `led-bulb${sl.active ? " on" : ""}`,
                        style: `width:10px;height:10px;${sl.active ? `background:${sl.color};color:${sl.color}` : ""}`,
                      }),
                      `LED ${sl.index + 1}`,
                    ),
                  ),
                )
              : null,
          ),
          h(
            "div",
            { class: "studio-grid-3" },
            (project.controls || []).map((ctrl) =>
              h(
                "div",
                { class: "card-box" },
                h("strong", {}, ctrl.label),
                h("div", { class: "meta-line" }, `${ctrl.kind === "encoder" ? "Drehgeber" : "Taste"} · ${(ctrl.bindings || []).length} Regeln`),
                  ctrl.kind === "encoder"
                    ? h(
                        "div",
                        { class: "row-inline" },
                        h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "ccw", fastNow) }, "↺ CCW"),
                        h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "cw", fastNow) }, "↻ CW"),
                        h("button", { type: "button", class: "sm primary", onclick: () => triggerSimInput(ctrl.id, "cw", fastNow + 20) }, "↻ Schnell (Accel)"),
                        ctrl.encoder_settings?.has_switch !== false
                          ? [
                              h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "enc_press") }, "Drücken"),
                              h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "enc_double") }, "2× Druck"),
                              h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "enc_triple") }, "3× Druck"),
                              h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "enc_long") }, "Lang"),
                              h(
                                "button",
                                {
                                  type: "button",
                                  class: "sm",
                                  title: "Realistischer Tastendruck mit echter Doppelklick- & Halte-Erkennung",
                                  onpointerdown: (e) => {
                                    e.preventDefault();
                                    activeHoldControlId = ctrl.id;
                                    triggerSimInput(ctrl.id, "press");
                                  },
                                  onpointerup: () => {
                                    if (activeHoldControlId === ctrl.id) {
                                      activeHoldControlId = null;
                                      triggerSimInput(ctrl.id, "release");
                                    }
                                  },
                                  onpointercancel: () => {
                                    if (activeHoldControlId === ctrl.id) {
                                      activeHoldControlId = null;
                                      triggerSimInput(ctrl.id, "release");
                                    }
                                  },
                                },
                                "Halten / Loslassen",
                              ),
                            ]
                          : null,
                      )
                    : h(
                        "div",
                        { class: "row-inline" },
                        h("button", { type: "button", class: "sm primary", onclick: () => triggerSimInput(ctrl.id, "click") }, "Klick"),
                        h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "double_click") }, "2× Klick"),
                        h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "triple_click") }, "3× Klick"),
                        h("button", { type: "button", class: "sm", onclick: () => triggerSimInput(ctrl.id, "long_press") }, "Lang"),
                        h(
                          "button",
                          {
                            type: "button",
                            class: "sm",
                            title: "Realistischer Tastendruck (einmal/zweimal tippen testet die echte Doppelklick-Erkennung)",
                            onpointerdown: (e) => {
                              e.preventDefault();
                              activeHoldControlId = ctrl.id;
                              triggerSimInput(ctrl.id, "press");
                            },
                            onpointerup: () => {
                              if (activeHoldControlId === ctrl.id) {
                                activeHoldControlId = null;
                                triggerSimInput(ctrl.id, "release");
                              }
                            },
                            onpointercancel: () => {
                              if (activeHoldControlId === ctrl.id) {
                                activeHoldControlId = null;
                                triggerSimInput(ctrl.id, "release");
                              }
                            },
                          },
                          "Halten / Loslassen",
                        ),
                      ),
              ),
            ),
          ),
          lastSimResult?.detected?.length || lastSimResult?.results?.length
            ? h(
                "div",
                { class: "status-banner ok" },
                `${
                  (lastSimResult.detected || []).length
                    ? `[${lastSimResult.detected.map((d) => d.trigger).join(", ")}] `
                    : ""
                }${
                  (lastSimResult.results || []).length
                    ? lastSimResult.results.map((r) => r.message).join(" | ")
                    : "Eingabe erkannt – warte auf Bestätigung..."
                }`,
              )
            : null,
        ),

        h(
          "div",
          { class: "studio-card" },
          h("div", { class: "studio-card-head" }, h("strong", {}, "Virtueller Geräte- & LED-Zustand")),
          h(
            "div",
            { id: "simLedInline" },
            (() => {
              const wrap = h("div");
              renderLedFramePreviewBox(wrap);
              return wrap;
            })(),
          ),
          Object.keys(virtualTargets).length
            ? h(
                "table",
                { class: "diag-table" },
                h("thead", {}, h("tr", {}, h("th", {}, "Ziel"), h("th", {}, "Status"), h("th", {}, "Werte"), h("th", {}, "Farbe"))),
                h(
                  "tbody",
                  {},
                  Object.entries(virtualTargets).map(([tid, st]) => {
                    const extras = [];
                    if (st.brightness !== undefined) extras.push(`Hell ${st.brightness}%`);
                    if (st.target_temp !== undefined) extras.push(`${Number(st.target_temp).toFixed(1)} °C`);
                    if (st.volume !== undefined && st.volume !== 50) extras.push(`Vol ${st.volume}%`);
                    if (st.speed !== undefined && st.speed !== 50) extras.push(`Lüfter ${st.speed}%`);
                    if (st.position !== undefined && st.position !== 0) extras.push(`Pos ${st.position}%`);
                    return h(
                      "tr",
                      {},
                      h("td", {}, st.name || tid),
                      h("td", {}, st.on ? "Ein" : "Aus"),
                      h("td", {}, extras.join(" · ") || `${st.brightness ?? 0}%`),
                      h("td", { class: "mono" }, st.color || "–"),
                    );
                  }),
                ),
              )
            : h("div", { class: "meta-line" }, "Noch keine simulierten Ziel-Änderungen."),
        ),
      ),

      (runtimeSnapshot.runs || []).length
        ? h(
            "div",
            { class: "studio-card" },
            h("div", { class: "studio-card-head" }, h("strong", {}, "Makro-Läufe (Steuerung: Pause / Fortsetzen / Stopp)")),
            h(
              "table",
              { class: "diag-table" },
              h("thead", {}, h("tr", {}, h("th", {}, "Lauf"), h("th", {}, "Modus"), h("th", {}, "Status"), h("th", {}, "Schritte"), h("th", {}, "Steuerung"))),
              h(
                "tbody",
                {},
                (runtimeSnapshot.runs || []).slice(0, 8).map((r) =>
                  h(
                    "tr",
                    {},
                    h("td", {}, r.label),
                    h("td", {}, h("span", { class: `diag-tag ${r.simulated ? "sim" : "live"}` }, r.simulated ? "Simulation" : "Live")),
                    h("td", {}, { running: "Läuft", paused: "Pausiert", completed: "Abgeschlossen", stopped: "Gestoppt", failed: "Fehlgeschlagen" }[r.status] || r.status),
                    h("td", { class: "mono" }, String(r.steps_executed)),
                    h(
                      "td",
                      {},
                      r.status === "running" || r.status === "paused"
                        ? h(
                            "div",
                            { class: "row-inline" },
                            r.status === "running"
                              ? h(
                                  "button",
                                  {
                                    type: "button",
                                    class: "sm",
                                    onclick: async () => {
                                      await api(`/api/runtime/macro/${encodeURIComponent(r.run_id)}/control`, "POST", { command: "pause" });
                                      await refreshRuntimeSnapshot();
                                      renderSimulatorBody(pane);
                                    },
                                  },
                                  "Pause",
                                )
                              : h(
                                  "button",
                                  {
                                    type: "button",
                                    class: "sm primary",
                                    onclick: async () => {
                                      await api(`/api/runtime/macro/${encodeURIComponent(r.run_id)}/control`, "POST", { command: "resume" });
                                      await refreshRuntimeSnapshot();
                                      renderSimulatorBody(pane);
                                    },
                                  },
                                  "Fortsetzen",
                                )
                            ,
                            h(
                              "button",
                              {
                                type: "button",
                                class: "sm danger",
                                onclick: async () => {
                                  await api(`/api/runtime/macro/${encodeURIComponent(r.run_id)}/control`, "POST", { command: "stop" });
                                  await refreshRuntimeSnapshot();
                                  renderSimulatorBody(pane);
                                },
                              },
                              "Stopp",
                            ),
                          )
                        : h("span", { class: "meta-line" }, "Beendet"),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,

      h(
        "div",
        { class: "studio-grid-2" },
        h(
          "div",
          { class: "studio-card" },
          h("div", { class: "studio-card-head" }, h("strong", {}, "Befehls-Lebenszyklus")),
          h(
            "table",
            { class: "diag-table" },
            h("thead", {}, h("tr", {}, h("th", {}, "Quelle"), h("th", {}, "Modus"), h("th", {}, "Phase"), h("th", {}, "Zusammenfassung"))),
            h(
              "tbody",
              {},
              (runtimeSnapshot.commands || []).slice(0, 12).map((c) => {
                const stageMap = {
                  created: "Erstellt",
                  processed: "Verarbeitet",
                  executed: "Ausgeführt",
                  failed: "Fehlgeschlagen",
                };
                return h(
                  "tr",
                  {},
                  h("td", { class: "mono" }, `${c.control_id}:${c.trigger}`),
                  h("td", {}, h("span", { class: `diag-tag ${c.simulated ? "sim" : "live"}` }, c.simulated ? "Simulation" : "Live")),
                  h("td", {}, h("span", { class: `diag-tag ${c.stage === "failed" ? "err" : "ok"}` }, stageMap[c.stage] || c.stage)),
                  h("td", {}, c.error || c.summary || "–"),
                );
              }),
            ),
          ),
        ),

        h(
          "div",
          { class: "studio-card" },
          h("div", { class: "studio-card-head" }, h("strong", {}, "Aktionsverlauf & Fehlerprotokoll")),
          (runtimeSnapshot.errors || []).slice(0, 5).map((e) =>
            h("div", { class: "status-banner err" }, `[${e.source}] ${e.message}`),
          ),
          h(
            "table",
            { class: "diag-table" },
            h("thead", {}, h("tr", {}, h("th", {}, "Aktion"), h("th", {}, "Modus"), h("th", {}, "Ergebnis"))),
            h(
              "tbody",
              {},
              (runtimeSnapshot.history || []).slice(0, 10).map((item) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "mono" }, `${item.control_id} · ${item.action}`),
                  h("td", {}, h("span", { class: `diag-tag ${item.simulated ? "sim" : "live"}` }, item.simulated ? "Simulation" : "Live")),
                  h("td", {}, `${item.ok ? "✓" : "✗"} ${item.summary}`),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderActiveStudioView() {
    const pane = $("#studioViewPane");
    if (!pane || !project) return;
    if (activeView === "overview") {
      renderOverviewView(pane);
    } else if (activeView === "flows") {
      renderFlowsView(pane);
    } else if (activeView === "leds") {
      renderLedsView(pane);
    } else if (activeView === "layers") {
      refreshVersions().then(() => renderLayersView(pane));
      renderLayersView(pane);
    } else if (activeView === "automation") {
      renderAutomationView(pane);
    } else if (activeView === "simulator") {
      renderSimulatorView(pane);
    }
  }

  function openFlowForBinding(binding) {
    const ctrl =
      (project?.controls || []).find((c) => (c.bindings || []).some((b) => b.id === binding.id)) ||
      (project?.controls || []).find((c) => c.id === selectedControlId);
    if (ctrl && binding) {
      selectedFlowRef = { controlId: ctrl.id, bindingId: binding.id };
    }
    switchView("flows");
  }

  async function testBindingDirect(controlId, binding) {
    if (!project || !binding) return;
    try {
      const res = await api(
        `/api/macropads/${encodeURIComponent(project.id)}/macros/${encodeURIComponent(binding.id)}/test`,
        "POST",
        {
          controller: project,
          control_id: controlId,
          binding,
          dry_run: simDryRun,
        },
      );
      lastFlowRun = res.run;
      const summary = res.run?.trace?.[0]?.message || res.run?.status || "Ausgeführt";
      toast(`${simDryRun ? "Simulation" : "Live-Test"}: ${summary}`);
      if (activeView === "flows" || activeView === "simulator") {
        renderActiveStudioView();
      }
    } catch (err) {
      toast(err.message);
    }
  }

  window.StudioModules = {
    onRenderAll: () => {
      if (!project) return;
      ensureStudioArrays(project);
      syncControllerSwitcher();
      renderStudioNav();
      renderLayoutToolbar();
      if (activeView !== "editor") {
        renderActiveStudioView();
      }
    },
    onBleStatusUpdated: () => {
      if (activeView === "overview") {
        renderActiveStudioView();
      }
    },
    onProfileSwitched: (idx) => {
      simActiveProfile = idx;
    },
    renderLayoutToolbar,
    pushUndoSnapshot,
    undo,
    redo,
    switchView,
    openFlowForBinding,
    testBindingDirect,
  };
})();
