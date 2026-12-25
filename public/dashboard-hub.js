(function () {
  "use strict";

  const WIDGET_CATALOG = [
    { type: "clock_greeting", title: "Uhrzeit, Datum & Begrüßung", defaultW: 6, defaultH: 2, module: "custom_dashboard" },
    { type: "weather", title: "Wetter & Außentemperatur", defaultW: 6, defaultH: 2, module: "weather_widgets" },
    { type: "devices_summary", title: "Geräte-Status", defaultW: 4, defaultH: 2, module: "custom_dashboard" },
    { type: "climate_overview", title: "Raumklima & Thermostate", defaultW: 4, defaultH: 3, module: "climate_widgets" },
    { type: "automations_status", title: "Automationen-Status", defaultW: 4, defaultH: 3, module: "custom_dashboard" },
    { type: "rooms_overview", title: "Raumübersicht", defaultW: 6, defaultH: 3, module: "room_management" },
    { type: "quick_scenes", title: "Schnellzugriff Szenen", defaultW: 6, defaultH: 3, module: "advanced_scenes" },
    { type: "favorites", title: "Favorisierte Geräte", defaultW: 6, defaultH: 3, module: "favorites" },
    { type: "open_contacts", title: "Offene Fenster & Türen", defaultW: 4, defaultH: 2, module: "advanced_sensors" },
    { type: "warnings", title: "Warnungen & Offline-Geräte", defaultW: 4, defaultH: 2, module: "custom_dashboard" },
    { type: "activity_feed", title: "Aktivitätsfeed", defaultW: 6, defaultH: 3, module: "event_log" },
    { type: "microcontrollers", title: "Microcontroller-Status", defaultW: 6, defaultH: 3, module: "mcu_management" },
    { type: "recent_devices", title: "Zuletzt verwendet", defaultW: 4, defaultH: 2, module: "custom_dashboard" },
    { type: "schedule_calendar", title: "Geplante Automationen", defaultW: 6, defaultH: 2, module: "schedules" },
    { type: "active_timers", title: "Aktive Timer & Läufe", defaultW: 4, defaultH: 2, module: "custom_dashboard" },
    { type: "network_health", title: "Lokales Netzwerk", defaultW: 6, defaultH: 2, module: "network_overview" },
    { type: "system_health", title: "Systemgesundheit", defaultW: 6, defaultH: 2, module: "system_info" },
    { type: "sensor_history", title: "Sensorverläufe", defaultW: 6, defaultH: 3, module: "dashboard_extended_widgets" },
    { type: "notifications_center", title: "Benachrichtigungen", defaultW: 4, defaultH: 3, module: "dashboard_extended_widgets" },
    { type: "online_offline_changes", title: "Online-/Offline-Wechsel", defaultW: 4, defaultH: 3, module: "dashboard_extended_widgets" },
    { type: "failed_automations", title: "Fehlgeschlagene Automationen", defaultW: 4, defaultH: 2, module: "dashboard_extended_widgets" },
    { type: "discovered_devices", title: "Neu erkannte Geräte", defaultW: 6, defaultH: 2, module: "dashboard_extended_widgets" },
    { type: "energy_overview", title: "Energieübersicht", defaultW: 4, defaultH: 2, module: "energy_management" },
  ];

  const SIZE_PRESETS = [
    ["S", 3],
    ["M", 6],
    ["L", 9],
    ["Voll", 12],
  ];

  const LIST_WIDGET_TYPES = new Set([
    "automations_status",
    "quick_scenes",
    "favorites",
    "activity_feed",
    "microcontrollers",
    "recent_devices",
    "schedule_calendar",
    "sensor_history",
    "notifications_center",
    "online_offline_changes",
    "failed_automations",
    "discovered_devices",
  ]);

  function widgetTitle(type) {
    return WIDGET_CATALOG.find((w) => w.type === type)?.title || type;
  }

  function widgetDisplayTitle(w) {
    const custom = typeof w?.config?.custom_title === "string" ? w.config.custom_title.trim() : "";
    return custom || widgetTitle(w.type);
  }

  function widgetMaxItems(w, fallback) {
    const n = Number(w?.config?.max_items);
    return Number.isFinite(n) && n >= 1 && n <= 30 ? Math.floor(n) : fallback;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const hr = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d} T ${hr} Std`;
    if (hr > 0) return `${hr} Std ${m} Min`;
    return `${m} Min`;
  }

  function formatShortTime(ts) {
    if (!ts) return "—";
    try {
      return new Date(ts).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "—";
    }
  }

  function weatherLabel(code) {
    if (code === 0) return "Klar";
    if (code === 1 || code === 2 || code === 3) return "Leicht bewölkt";
    if (code === 45 || code === 48) return "Nebel";
    if (code >= 51 && code <= 67) return "Regen";
    if (code >= 71 && code <= 77) return "Schnee";
    if (code >= 80 && code <= 82) return "Schauer";
    if (code >= 95) return "Gewitter";
    return "Wetter";
  }

  function buildSparklineSvg(points, h, unit = "°C") {
    if (!Array.isArray(points) || points.length < 2) return null;
    const vals = points.map((p) => Number(p.value)).filter((v) => Number.isFinite(v));
    if (vals.length < 2) return null;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const w = 180;
    const ht = 36;
    const coords = vals
      .map((v, i) => {
        const x = (i / (vals.length - 1)) * w;
        const y = ht - 4 - ((v - min) / span) * (ht - 8);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${w} ${ht}`);
    svg.setAttribute("class", "dh-sparkline");
    svg.setAttribute("aria-hidden", "true");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("fill", "none");
    poly.setAttribute("stroke", "currentColor");
    poly.setAttribute("stroke-width", "2");
    poly.setAttribute("stroke-linecap", "round");
    poly.setAttribute("stroke-linejoin", "round");
    poly.setAttribute("points", coords);
    svg.appendChild(poly);
    const suffix = unit ? ` ${unit}` : "";
    return h("div", { class: "dh-spark-wrap" }, svg, h("span", { class: "small muted tabular" }, `${min.toFixed(1)}–${max.toFixed(1)}${suffix}`));
  }

  function autoAlignWidgets(widgets) {
    const arr = Array.isArray(widgets) ? widgets : [];
    let col = 0;
    let rowY = 0;
    let rowMaxH = 0;
    const out = arr.map((w) => {
      const width = Math.max(3, Math.min(12, Number(w.w) || 4));
      const height = Math.max(2, Math.min(8, Number(w.h) || 2));
      const snappedW = width <= 3 ? 3 : width <= 4 ? 4 : width <= 6 ? 6 : width <= 8 ? 8 : width <= 9 ? 9 : 12;
      if (w.visible === false) {
        return { ...w, w: snappedW, h: height };
      }
      if (col > 0 && col + snappedW > 12) {
        rowY += rowMaxH || 2;
        col = 0;
        rowMaxH = 0;
      }
      const next = { ...w, x: col, y: rowY, w: snappedW, h: height };
      col += snappedW;
      rowMaxH = Math.max(rowMaxH, height);
      if (col >= 12) {
        rowY += rowMaxH;
        col = 0;
        rowMaxH = 0;
      }
      return next;
    });
    return out;
  }

  async function renderDashboardHub(ctx) {
    const { root, h, setChildren, api, svgIcon, toast, go, openSettingsTab, isAdmin, modules } = ctx;
    let editMode = false;
    let clockTimer = null;
    let summary = null;
    let layouts = [];
    let activeLayout = null;
    let dragState = null;

    function modEnabled(id) {
      if (!modules) return id !== "energy_management";
      if (id in modules) return modules[id] !== false;
      return id !== "energy_management";
    }

    async function loadAll() {
      const [sumRes, layRes] = await Promise.all([
        api("/api/dashboard/summary"),
        api("/api/dashboard/layouts"),
      ]);
      summary = sumRes;
      layouts = layRes.layouts || [];
      if (!activeLayout || !layouts.some((l) => l.id === activeLayout.id)) {
        activeLayout = layouts.find((l) => l.is_default) || layouts[0] || null;
      } else {
        activeLayout = layouts.find((l) => l.id === activeLayout.id) || activeLayout;
      }
      paint();
    }

    async function saveActiveLayout(silent = true) {
      if (!activeLayout) return;
      const res = await api(`/api/dashboard/layouts/${activeLayout.id}`, "PUT", {
        name: activeLayout.name,
        widgets: activeLayout.widgets,
        settings: activeLayout.settings || {},
      });
      if (res.layout) {
        activeLayout = res.layout;
        layouts = layouts.map((l) => (l.id === res.layout.id ? res.layout : l));
      }
      if (!silent) toast("Dashboard-Layout gespeichert.", "success");
    }

    function openTextDialog(title, label, initialValue, submitLabel, onSubmit) {
      const dlg = document.querySelector("#dlg");
      if (!dlg) return;
      dlg.className = "";
      const input = h("input", { type: "text", value: initialValue || "", maxlength: 60, required: true });
      setChildren(
        dlg,
        h(
          "form",
          {
            class: "dlg-body",
            style: "display:grid;gap:12px",
            onsubmit: async (e) => {
              e.preventDefault();
              const val = input.value.trim();
              if (!val) return;
              try {
                await onSubmit(val);
                dlg.close();
              } catch (err) {
                toast(err.message || "Speichern fehlgeschlagen.", "error");
              }
            },
          },
          h("div", { class: "dlg-head" }, h("h2", {}, title), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 16))),
          h("label", { class: "field" }, h("span", { class: "small muted" }, label), input),
          h(
            "div",
            { class: "btns", style: "justify-content:flex-end" },
            h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
            h("button", { type: "submit", class: "primary" }, submitLabel),
          ),
        ),
      );
      dlg.showModal();
      input.focus();
      input.select();
    }

    function openAddWidgetDialog() {
      const available = WIDGET_CATALOG.filter((wc) => modEnabled(wc.module));
      const dlg = document.querySelector("#dlg");
      if (!dlg) return;
      dlg.className = "";
      const list = available.map((wc) =>
        h(
          "div",
          { class: "dh-picker-row" },
          h("div", {}, h("strong", {}, wc.title), h("div", { class: "small muted" }, `${wc.defaultW} × ${wc.defaultH} Rastereinheiten`)),
          h(
            "button",
            {
              type: "button",
              class: "sm primary",
              onclick: async () => {
                if (!activeLayout) return;
                const widgets = Array.isArray(activeLayout.widgets) ? [...activeLayout.widgets] : [];
                const maxY = widgets.reduce((m, w) => Math.max(m, (Number(w.y) || 0) + (Number(w.h) || 2)), 0);
                widgets.push({
                  id: `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                  type: wc.type,
                  x: 0,
                  y: maxY,
                  w: wc.defaultW,
                  h: wc.defaultH,
                  visible: true,
                  config: {},
                });
                activeLayout.widgets = widgets;
                await saveActiveLayout(false);
                dlg.close();
                paint();
              },
            },
            "Hinzufügen",
          ),
        ),
      );
      setChildren(
        dlg,
        h(
          "div",
          { class: "dlg-body", style: "display:grid;gap:12px" },
          h("div", { class: "dlg-head" }, h("h2", {}, "Widget hinzufügen"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 16))),
          h("div", { class: "dh-picker-list" }, list),
        ),
      );
      dlg.showModal();
    }

    function openWidgetConfigDialog(w) {
      const dlg = document.querySelector("#dlg");
      if (!dlg) return;
      dlg.className = "";
      const titleIn = h("input", {
        type: "text",
        value: w.config?.custom_title || "",
        placeholder: widgetTitle(w.type),
        maxlength: 60,
      });
      const maxIn = LIST_WIDGET_TYPES.has(w.type)
        ? h("input", {
            type: "number",
            min: 1,
            max: 30,
            value: w.config?.max_items ?? "",
            placeholder: "Standard",
          })
        : null;
      const compactChk = h("input", {
        type: "checkbox",
        checked: Boolean(w.config?.compact),
      });
      const widthSel = h(
        "select",
        {},
        [
          ["3", "S (3/12 – Viertel)"],
          ["4", "Kompakt (4/12 – Drittel)"],
          ["6", "M (6/12 – Halb)"],
          ["8", "Breit (8/12 – Zweidrittel)"],
          ["9", "L (9/12 – Dreiviertel)"],
          ["12", "Voll (12/12 – Ganze Breite)"],
        ].map(([val, lbl]) => h("option", { value: val, selected: String(w.w) === val }, lbl)),
      );
      setChildren(
        dlg,
        h(
          "form",
          {
            class: "dlg-body",
            style: "display:grid;gap:12px",
            onsubmit: async (e) => {
              e.preventDefault();
              const nextCfg = { ...(w.config || {}) };
              const tVal = titleIn.value.trim();
              if (tVal) nextCfg.custom_title = tVal;
              else delete nextCfg.custom_title;
              if (maxIn) {
                const n = Number(maxIn.value);
                if (Number.isFinite(n) && n >= 1 && n <= 30) nextCfg.max_items = Math.floor(n);
                else delete nextCfg.max_items;
              }
              nextCfg.compact = compactChk.checked;
              w.config = nextCfg;
              w.w = Math.max(3, Math.min(12, Number(widthSel.value) || w.w || 4));
              await saveActiveLayout(false);
              dlg.close();
              paint();
            },
          },
          h("div", { class: "dlg-head" }, h("h2", {}, "Widget konfigurieren"), h("button", { type: "button", class: "ghost sm", onclick: () => dlg.close() }, svgIcon("close", 16))),
          h("div", { class: "small muted" }, `Typ: ${widgetTitle(w.type)}`),
          h("label", { class: "field" }, h("span", { class: "small muted" }, "Eigener Titel (optional)"), titleIn),
          h("label", { class: "field" }, h("span", { class: "small muted" }, "Größenstufe"), widthSel),
          maxIn ? h("label", { class: "field" }, h("span", { class: "small muted" }, "Max. Einträge"), maxIn) : null,
          h("label", { class: "check" }, compactChk, "Kompakte Widget-Darstellung"),
          h(
            "div",
            { class: "btns", style: "justify-content:flex-end" },
            h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
            h("button", { type: "submit", class: "primary" }, "Speichern"),
          ),
        ),
      );
      dlg.showModal();
    }

    function createNewLayout() {
      openTextDialog("Neues Dashboard-Layout", "Layoutname", `Dashboard ${layouts.length + 1}`, "Anlegen", async (name) => {
        const res = await api("/api/dashboard/layouts", "POST", {
          name,
          widgets: activeLayout ? JSON.parse(JSON.stringify(activeLayout.widgets)) : [],
        });
        if (res.layout) {
          layouts.push(res.layout);
          activeLayout = res.layout;
          toast(`Layout „${res.layout.name}“ angelegt.`, "success");
          paint();
        }
      });
    }

    function renameActiveLayout() {
      if (!activeLayout) return;
      openTextDialog("Layout umbenennen", "Neuer Name", activeLayout.name, "Umbenennen", async (name) => {
        activeLayout.name = name;
        await saveActiveLayout(false);
        paint();
      });
    }

    async function duplicateActiveLayout() {
      if (!activeLayout) return;
      try {
        const res = await api(`/api/dashboard/layouts/${activeLayout.id}/duplicate`, "POST", {
          name: `${activeLayout.name} (Kopie)`,
        });
        if (res.layout) {
          layouts.push(res.layout);
          activeLayout = res.layout;
          toast(`Layout „${res.layout.name}“ dupliziert.`, "success");
          paint();
        }
      } catch (err) {
        toast(err.message || "Layout konnte nicht dupliziert werden.", "error");
      }
    }

    function renderWidgetBody(w) {
      if (!summary) return h("p", { class: "small muted" }, "Lädt …");
      switch (w.type) {
        case "clock_greeting": {
          const now = new Date();
          const hr = now.getHours();
          const autoGreet = hr < 11 ? "Guten Morgen" : hr < 18 ? "Guten Tag" : "Guten Abend";
          const greet = summary.greeting || `${autoGreet}, ${summary.user?.name || ""}`;
          const timeEl = h("div", { class: "dh-clock tabular" }, now.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }));
          const dateEl = h("div", { class: "small muted" }, now.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "long", year: "numeric" }));
          if (clockTimer) clearInterval(clockTimer);
          clockTimer = setInterval(() => {
            if (!document.body.contains(timeEl)) {
              clearInterval(clockTimer);
              clockTimer = null;
              return;
            }
            const d = new Date();
            timeEl.textContent = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
            dateEl.textContent = d.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
          }, 15_000);
          return h(
            "div",
            { class: "dh-hero-widget" },
            h("div", { class: "dh-greet" }, greet),
            timeEl,
            dateEl,
            summary.status_note ? h("div", { class: "small dh-status-note" }, summary.status_note) : null,
          );
        }
        case "weather": {
          const wt = summary.weather || {};
          if (wt.disabled) {
            return h("p", { class: "small muted" }, "Wetter-Widgets sind unter Module und Funktionen deaktiviert.");
          }
          if (!wt.configured) {
            return h(
              "div",
              { class: "dh-empty-inline" },
              h("p", { class: "small muted" }, "Keine Wetterquelle konfiguriert. Das System läuft vollständig lokal ohne Internet."),
              isAdmin ? h("button", { type: "button", class: "sm", onclick: () => openSettingsTab?.("modules") }, "Wetter optional einrichten") : null,
            );
          }
          if (wt.offline) {
            return h("p", { class: "small muted" }, `Wetterdienst für „${wt.label || "Standort"}“ aktuell nicht erreichbar (${wt.error || "offline"}).`);
          }
          return h(
            "div",
            { class: "dh-weather" },
            h("div", { class: "dh-weather-main" },
              h("strong", { class: "dh-kpi-lg tabular" }, wt.temperature_c != null ? `${Number(wt.temperature_c).toFixed(1)} °C` : "—"),
              h("div", {}, h("div", { style: "font-weight:600" }, wt.label || "Außenbereich"), h("div", { class: "small muted" }, `${weatherLabel(wt.weather_code)} · Extern optional`)),
            ),
            h("div", { class: "dh-meta-line small muted tabular" },
              `Luftfeuchte ${wt.humidity_pct ?? "—"}%`,
              " · ",
              `Wind ${wt.wind_kmh ?? "—"} km/h`,
            ),
          );
        }
        case "devices_summary": {
          const d = summary.devices;
          return h(
            "div",
            { class: "dh-kpi-grid" },
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Verbunden"), h("strong", { class: "tabular meta-ok" }, String(d.online))),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Offline"), h("strong", { class: "tabular" + (d.offline > 0 ? " meta-warn" : "") }, String(d.offline))),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Warnungen"), h("strong", { class: "tabular" + (d.warnings.length > 0 ? " meta-amber" : "") }, String(d.warnings.length))),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Gesamt"), h("strong", { class: "tabular" }, String(d.total))),
          );
        }
        case "climate_overview": {
          const thermos = summary.thermostats || [];
          const sensors = summary.climate_sensors || [];
          if (!thermos.length && !sensors.length) {
            return h("p", { class: "small muted" }, "Noch keine Thermostate oder Klimasensoren verbunden.");
          }
          const selIds = Array.isArray(w.config?.selected_thermostats) ? w.config.selected_thermostats : null;
          const shownThermos = selIds ? thermos.filter((t) => selIds.includes(t.bundle_id)) : thermos;

          return h(
            "div",
            { class: "dh-list" },
            thermos.length > 1
              ? h(
                  "div",
                  { class: "small muted dh-thermo-filter" },
                  "Thermostate wählen: ",
                  thermos.map((t) =>
                    h(
                      "button",
                      {
                        type: "button",
                        class: "ghost sm" + (!selIds || selIds.includes(t.bundle_id) ? " is-active" : ""),
                        onclick: async () => {
                          const cur = selIds ? new Set(selIds) : new Set(thermos.map((x) => x.bundle_id));
                          if (cur.has(t.bundle_id)) cur.delete(t.bundle_id);
                          else cur.add(t.bundle_id);
                          w.config = { ...(w.config || {}), selected_thermostats: Array.from(cur) };
                          await saveActiveLayout(true);
                          paint();
                        },
                      },
                      t.name,
                    ),
                  ),
                )
              : null,
            shownThermos.map((t) =>
              h(
                "div",
                { class: "dh-climate-row" },
                h(
                  "div",
                  { class: "dh-climate-top" },
                  h("div", {}, h("strong", {}, t.name), h("div", { class: "small muted" }, `${t.group_name || "Raum"} · ${t.online ? "Online" : "Offline"}`)),
                  h("strong", { class: "tabular" }, t.current_temp != null ? `${t.current_temp.toFixed(1)} °C` : "—"),
                ),
                t.target_temp != null && t.can_control
                  ? h(
                      "div",
                      { class: "dh-thermo-ctrl" },
                      h("span", { class: "small muted tabular" }, `Soll: ${t.target_temp.toFixed(1)} °C`),
                      h("div", { class: "btns" },
                        h("button", {
                          type: "button",
                          class: "sm",
                          "aria-label": "Solltemperatur senken",
                          onclick: async () => {
                            await api(`/api/bundles/${t.bundle_id}/control`, "POST", { target_temp: Math.max(5, Math.round((t.target_temp - 0.5) * 2) / 2) });
                            await loadAll();
                          },
                        }, "−"),
                        h("button", {
                          type: "button",
                          class: "sm",
                          "aria-label": "Solltemperatur erhöhen",
                          onclick: async () => {
                            await api(`/api/bundles/${t.bundle_id}/control`, "POST", { target_temp: Math.min(35, Math.round((t.target_temp + 0.5) * 2) / 2) });
                            await loadAll();
                          },
                        }, "+"),
                        t.mode != null
                          ? h(
                              "select",
                              {
                                class: "sm",
                                "aria-label": "Betriebsmodus",
                                onchange: async (e) => {
                                  await api(`/api/bundles/${t.bundle_id}/control`, "POST", { mode: e.target.value });
                                  await loadAll();
                                },
                              },
                              (t.modes || ["off", "heat", "cool", "auto"]).map((m) =>
                                h("option", { value: m, selected: t.mode === m }, m),
                              ),
                            )
                          : null,
                      ),
                    )
                  : null,
                buildSparklineSvg(t.history, h, "°C"),
              ),
            ),
            sensors.slice(0, 4).map((s) =>
              h(
                "div",
                { class: "dh-climate-row" },
                h(
                  "div",
                  { class: "dh-climate-top" },
                  h("div", {}, h("strong", {}, s.name), h("div", { class: "small muted" }, `${s.group_name || "Sensor"} · ${s.online ? "Online" : "Offline"}`)),
                  h("span", { class: "tabular small" }, `${s.temperature != null ? `${s.temperature.toFixed(1)} °C` : "—"}${s.humidity != null ? ` · ${Math.round(s.humidity)} %` : ""}`),
                ),
                buildSparklineSvg(s.history, h, "°C"),
              ),
            ),
          );
        }
        case "automations_status": {
          const a = summary.automations;
          const limit = widgetMaxItems(w, 4);
          return h(
            "div",
            { class: "dh-list" },
            h(
              "div",
              { class: "dh-kpi-grid", style: "grid-template-columns:repeat(3,1fr)" },
              h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Aktiv"), h("strong", { class: "tabular" }, `${a.enabled}/${a.total}`)),
              h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Laufend"), h("strong", { class: "tabular" }, String(a.running.length))),
              h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Fehler"), h("strong", { class: "tabular" + (a.failed_runs.length ? " meta-warn" : "") }, String(a.failed_runs.length))),
            ),
            a.list.slice(0, limit).map((rule) =>
              h(
                "div",
                { class: "dh-row" },
                h("span", { class: "small", style: "font-weight:500" }, rule.name),
                isAdmin
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm ghost",
                        onclick: async () => {
                          await api(`/api/automations/${rule.id}`, "PATCH", { enabled: !rule.enabled });
                          await loadAll();
                        },
                      },
                      rule.enabled ? "Deaktivieren" : "Aktivieren",
                    )
                  : h("span", { class: "small muted" }, rule.enabled ? "Aktiv" : "Pausiert"),
              ),
            ),
          );
        }
        case "rooms_overview": {
          const rooms = summary.rooms || [];
          if (!rooms.length) return h("p", { class: "small muted" }, "Keine Räume angelegt.");
          return h(
            "div",
            { class: "dh-rooms-grid" },
            rooms.map((r) =>
              h(
                "button",
                { type: "button", class: "dh-room-tile", onclick: () => go?.({ type: "group", gid: r.id }) },
                h("strong", {}, r.name),
                h("span", { class: "small muted tabular" }, `${r.on_count} aktiv · ${r.online_bundles}/${r.total_bundles} online`),
                r.avg_temp != null || r.avg_humidity != null
                  ? h("span", { class: "small tabular" }, `${r.avg_temp != null ? `${r.avg_temp.toFixed(1)} °C` : ""}${r.avg_humidity != null ? ` · ${r.avg_humidity}%` : ""}`)
                  : null,
              ),
            ),
          );
        }
        case "quick_scenes": {
          const scenes = summary.scenes || [];
          const limit = widgetMaxItems(w, 8);
          if (!scenes.length) return h("p", { class: "small muted" }, "Noch keine Szenen erstellt.");
          return h(
            "div",
            { class: "dh-scene-grid" },
            scenes.slice(0, limit).map((s) =>
              h(
                "button",
                {
                  type: "button",
                  class: "dh-scene-btn",
                  onclick: async () => {
                    await api(`/api/scenes/${s.id}/activate`, "POST");
                    toast(`Szene „${s.name}“ gestartet.`, "success");
                  },
                },
                svgIcon("play", 14),
                h("span", {}, s.name),
              ),
            ),
          );
        }
        case "favorites": {
          const favs = summary.favorites || [];
          const limit = widgetMaxItems(w, 8);
          if (!favs.length) return h("p", { class: "small muted" }, "Noch keine Favoriten markiert.");
          return h(
            "div",
            { class: "dh-list" },
            favs.slice(0, limit).map((f) =>
              h(
                "div",
                { class: "dh-row" },
                h("div", {}, h("strong", { class: "small" }, f.name), h("div", { class: "small muted" }, `${f.group_name || "Raum"} · ${f.online ? "Online" : "Offline"}`)),
                f.can_control && f.type !== "sensor"
                  ? h(
                      "button",
                      {
                        type: "button",
                        class: "sm" + (f.value?.on ? " primary" : ""),
                        onclick: async () => {
                          await api(`/api/bundles/${f.bundle_id}/control`, "POST", { on: !f.value?.on });
                          await loadAll();
                        },
                      },
                      f.value?.on ? "Ein" : "Aus",
                    )
                  : null,
              ),
            ),
          );
        }
        case "open_contacts": {
          const list = summary.open_contacts || [];
          if (!list.length) return h("p", { class: "small muted" }, "Keine Fenster- oder Türkontakte eingerichtet.");
          const openCount = list.filter((x) => x.open).length;
          return h(
            "div",
            { class: "dh-list" },
            h("div", { class: "small", style: "font-weight:600" }, openCount === 0 ? "Alle Kontakte geschlossen" : `${openCount} geöffnet`),
            list.map((c) =>
              h("div", { class: "dh-row" }, h("span", { class: "small" }, `${c.name}${c.group_name ? ` (${c.group_name})` : ""}`), h("span", { class: "small " + (c.open ? "meta-amber" : "meta-ok") }, c.open ? "Offen" : "Geschlossen")),
            ),
          );
        }
        case "warnings": {
          const warns = summary.devices.warnings || [];
          const offline = summary.devices.offline_list || [];
          if (!warns.length && !offline.length) return h("p", { class: "small meta-ok" }, "Alle Geräte arbeiten normal.");
          return h(
            "div",
            { class: "dh-list" },
            warns.map((x) => h("div", { class: "dh-row" }, h("strong", { class: "small meta-amber" }, x.name), h("span", { class: "small muted" }, x.reason))),
            offline.map((x) => h("div", { class: "dh-row" }, h("span", { class: "small meta-warn" }, x.name), h("span", { class: "small muted" }, "Offline"))),
          );
        }
        case "activity_feed": {
          const feed = summary.activity || [];
          const limit = widgetMaxItems(w, 12);
          if (!feed.length) return h("p", { class: "small muted" }, "Noch keine Ereignisse protokolliert.");
          return h(
            "div",
            { class: "dh-list dh-scroll" },
            feed.slice(0, limit).map((e) =>
              h(
                "div",
                { class: "dh-row" },
                h("div", {}, h("strong", { class: "small" }, e.title), h("div", { class: "small muted" }, e.detail)),
                h("span", { class: "small muted tabular" }, formatShortTime(e.ts)),
              ),
            ),
          );
        }
        case "microcontrollers": {
          const mcus = summary.microcontrollers || [];
          const limit = widgetMaxItems(w, 8);
          if (!mcus.length) return h("p", { class: "small muted" }, "Keine Microcontroller verbunden.");
          return h(
            "div",
            { class: "dh-list" },
            mcus.slice(0, limit).map((m) =>
              h(
                "div",
                { class: "dh-row" },
                h(
                  "div",
                  {},
                  h("strong", { class: "small" }, m.name),
                  h("div", { class: "small muted tabular" }, `FW ${m.fw_version} · ${m.active_pins} Pins · ${m.bundle_count} Bundles`),
                ),
                h("span", { class: "small " + (m.online ? "meta-ok" : "meta-warn") }, m.online ? "Online" : "Offline"),
              ),
            ),
          );
        }
        case "recent_devices": {
          const list = summary.recent_devices || [];
          const limit = widgetMaxItems(w, 6);
          if (!list.length) return h("p", { class: "small muted" }, "Noch keine Gerätebefehle vorhanden.");
          return h(
            "div",
            { class: "dh-list" },
            list.slice(0, limit).map((r) =>
              h("div", { class: "dh-row" }, h("span", { class: "small" }, r.name), h("span", { class: "small muted tabular" }, formatShortTime(r.ts))),
            ),
          );
        }
        case "schedule_calendar": {
          const scheds = summary.automations.schedules || [];
          const limit = widgetMaxItems(w, 8);
          if (!scheds.length) return h("p", { class: "small muted" }, "Keine Zeitpläne aktiv.");
          return h(
            "div",
            { class: "dh-list" },
            scheds.slice(0, limit).map((s) =>
              h(
                "div",
                { class: "dh-row" },
                h("span", { class: "small" }, s.name),
                h("span", { class: "small muted tabular" }, s.trigger.type === "solar" ? `${s.trigger.solar_event}` : s.trigger.time_hhmm),
              ),
            ),
          );
        }
        case "active_timers": {
          const running = summary.automations.running || [];
          const recent = summary.automations.recent_runs || [];
          return h(
            "div",
            { class: "dh-list" },
            running.length
              ? running.map((r) => h("div", { class: "dh-row" }, h("strong", { class: "small" }, r.name), h("span", { class: "small meta-ok" }, "Läuft")))
              : h("p", { class: "small muted" }, "Aktuell keine laufenden Timer oder Automationen."),
            recent.slice(0, 3).map((r) => h("div", { class: "dh-row" }, h("span", { class: "small muted" }, r.summary || r.status), h("span", { class: "small muted tabular" }, formatShortTime(r.ts)))),
          );
        }
        case "network_health": {
          const sys = summary.system;
          const nodes = summary.devices.nodes || [];
          return h(
            "div",
            { class: "dh-list" },
            h("div", { class: "small muted" }, `Lokal aktiv · ${sys.hostname} · ${(sys.local_urls || []).join(" · ") || "localhost"}`),
            h("div", { class: "dh-meta-line small tabular" }, `MQTT: ${sys.mqtt_connected ? "Verbunden" : "Getrennt"} · UI-Clients: ${sys.ws_ui_clients} · Geräte-WS: ${sys.ws_device_clients}`),
            h(
              "div",
              { class: "dh-net-nodes" },
              nodes.slice(0, 10).map((n) =>
                h("span", { class: "dh-net-node " + (n.online ? "is-on" : "is-off") }, n.name),
              ),
            ),
          );
        }
        case "system_health": {
          const sys = summary.system;
          return h(
            "div",
            { class: "dh-kpi-grid", style: "grid-template-columns:repeat(3,1fr)" },
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Laufzeit"), h("strong", { class: "tabular" }, formatUptime(sys.uptime_s))),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Speicher"), h("strong", { class: "tabular" }, `${sys.mem_rss_mb} MB`)),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Datenbank"), h("strong", { class: "small" }, sys.db_mode)),
          );
        }
        case "sensor_history": {
          const series = Array.isArray(summary.sensor_history) ? summary.sensor_history : [];
          const limit = widgetMaxItems(w, 4);
          if (!series.length) return h("p", { class: "small muted" }, "Noch keine historischen Messreihen gespeichert.");
          return h(
            "div",
            { class: "dh-list" },
            series.slice(0, limit).map((s) => {
              const latest = s.points?.[s.points.length - 1];
              return h(
                "div",
                { class: "dh-history-row" },
                h(
                  "div",
                  { class: "dh-climate-top" },
                  h("div", {}, h("strong", { class: "small" }, s.label), h("div", { class: "small muted" }, s.metric || "Messwert")),
                  h("strong", { class: "small tabular" }, latest ? `${Number(latest.value).toFixed(1)} ${s.unit || ""}`.trim() : "—"),
                ),
                buildSparklineSvg(s.points, h, s.unit || ""),
              );
            }),
          );
        }
        case "notifications_center": {
          const logs = Array.isArray(summary.notifications) ? summary.notifications : [];
          const limit = widgetMaxItems(w, 6);
          if (!logs.length) return h("p", { class: "small muted" }, "Keine aktuellen Benachrichtigungen.");
          return h(
            "div",
            { class: "dh-list dh-scroll" },
            logs.slice(0, limit).map((n) =>
              h(
                "div",
                { class: "dh-row" },
                h(
                  "div",
                  {},
                  h("strong", { class: "small" }, n.title || n.channel || "Meldung"),
                  h("div", { class: "small muted" }, n.message || n.body || n.status || ""),
                ),
                h("span", { class: "small muted tabular" }, formatShortTime(n.created_at || n.ts)),
              ),
            ),
          );
        }
        case "online_offline_changes": {
          const events = Array.isArray(summary.online_offline_changes) ? summary.online_offline_changes : [];
          const limit = widgetMaxItems(w, 6);
          if (!events.length) return h("p", { class: "small muted" }, "Keine Statuswechsel seit Serverstart.");
          return h(
            "div",
            { class: "dh-list dh-scroll" },
            events.slice(0, limit).map((ev) => {
              const cls = ev.status === "reconnected" ? "meta-amber" : ev.status === "online" ? "meta-ok" : "meta-warn";
              const label = ev.status === "reconnected" ? "Wiederverbunden" : ev.status === "online" ? "Online" : "Offline";
              return h(
                "div",
                { class: "dh-row" },
                h(
                  "div",
                  {},
                  h("strong", { class: "small" }, ev.name || `Gerät #${ev.device_id}`),
                  h("div", { class: "small muted" }, ev.protocol ? `${String(ev.protocol).toUpperCase()} · ${ev.reason || label}` : ev.reason || label),
                ),
                h(
                  "div",
                  { style: "text-align:right" },
                  h("div", { class: `small ${cls}` }, label),
                  h("div", { class: "small muted tabular" }, formatShortTime(ev.at || ev.ts)),
                ),
              );
            }),
          );
        }
        case "failed_automations": {
          const failed = summary.automations?.failed_runs || [];
          const limit = widgetMaxItems(w, 5);
          if (!failed.length) return h("p", { class: "small meta-ok" }, "Keine fehlgeschlagenen Automationen.");
          return h(
            "div",
            { class: "dh-list" },
            failed.slice(0, limit).map((r) =>
              h(
                "div",
                { class: "dh-row" },
                h(
                  "div",
                  {},
                  h("strong", { class: "small meta-warn" }, r.automation_name || r.name || `Automation #${r.automation_id || "?"}`),
                  h("div", { class: "small muted" }, r.error || r.summary || "Ausführung fehlgeschlagen"),
                ),
                h("span", { class: "small muted tabular" }, formatShortTime(r.ts || r.created_at)),
              ),
            ),
          );
        }
        case "discovered_devices": {
          const found = Array.isArray(summary.discovered_devices) ? summary.discovered_devices : [];
          const discErr = summary.discovered_devices_error ? String(summary.discovered_devices_error) : null;
          const limit = widgetMaxItems(w, 5);
          if (!isAdmin) return h("p", { class: "small muted" }, "Nur für Administratoren sichtbar.");
          if (discErr) {
            return h(
              "div",
              { class: "dh-empty-inline" },
              h("div", { class: "dh-error-notice", role: "alert" }, `Erkennung fehlgeschlagen: ${discErr}`),
              h("div", { class: "btns" },
                h("button", { type: "button", class: "sm", onclick: () => loadAll().catch(() => {}) }, "Erneut prüfen"),
                h("button", { type: "button", class: "sm", onclick: () => go?.({ type: "devices" }) }, "Geräteverwaltung öffnen"),
              ),
            );
          }
          if (!found.length) {
            return h(
              "div",
              { class: "dh-empty-inline" },
              h("p", { class: "small muted" }, "Derzeit keine unbestätigten neuen Geräte erkannt."),
              h("div", { class: "btns" },
                h("button", { type: "button", class: "sm", onclick: () => loadAll().catch(() => {}) }, "Erneut prüfen"),
                h("button", { type: "button", class: "sm", onclick: () => go?.({ type: "devices" }) }, "Geräteverwaltung öffnen"),
              ),
            );
          }
          return h(
            "div",
            { class: "dh-list" },
            found.slice(0, limit).map((d) =>
              h(
                "div",
                { class: "dh-discovered-row" },
                h(
                  "div",
                  {},
                  h(
                    "strong",
                    { class: "small" },
                    h("span", { class: "dh-proto-tag" }, String(d.source || "Netzwerk").toUpperCase()),
                    d.name || d.identifier || "Unbekanntes Gerät",
                  ),
                  h("div", { class: "small muted" }, d.detail || d.address || "Einrichtung ausstehend"),
                ),
                h("button", { type: "button", class: "sm primary", onclick: () => go?.({ type: "devices" }) }, "Einrichten"),
              ),
            ),
          );
        }
        case "energy_overview": {
          const e = summary.energy || {};
          if (e.disabled) {
            return h("p", { class: "small muted" }, "Energiemanagement ist unter Module und Funktionen deaktiviert.");
          }
          return h(
            "div",
            { class: "dh-kpi-grid", style: "grid-template-columns:repeat(3,1fr)" },
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Ø Leistung"), h("strong", { class: "tabular" }, `${e.avg_power_w ?? 0} W`)),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Gesamt"), h("strong", { class: "tabular" }, `${e.energy_kwh ?? 0} kWh`)),
            h("div", { class: "dh-kpi" }, h("span", { class: "small muted" }, "Messpunkte"), h("strong", { class: "tabular" }, String(e.readings_count ?? 0))),
          );
        }
        default:
          return h("p", { class: "small muted" }, "Widget bereit.");
      }
    }

    function paint() {
      const widgets = Array.isArray(activeLayout?.widgets) ? activeLayout.widgets : [];
      const visibleWidgets = widgets.filter((w) => {
        const wc = WIDGET_CATALOG.find((c) => c.type === w.type);
        if (wc && !modEnabled(wc.module)) return false;
        return editMode || w.visible !== false;
      });

      const layoutSel = h(
        "select",
        {
          class: "sm",
          "aria-label": "Dashboard-Layout wählen",
          onchange: (e) => {
            const id = Number(e.target.value);
            activeLayout = layouts.find((l) => l.id === id) || activeLayout;
            paint();
          },
        },
        layouts.map((l) =>
          h("option", { value: String(l.id), selected: activeLayout?.id === l.id }, `${l.name}${l.is_default ? " (Standard)" : ""}`),
        ),
      );

      const gridEl = h(
        "div",
        { class: "dh-grid" + (editMode ? " is-editing" : "") },
        visibleWidgets.map((w) => {
          const card = h(
            "section",
            {
              class: "dh-card" + (w.visible === false ? " is-hidden-widget" : "") + (w.config?.compact ? " is-compact" : ""),
              style: `grid-column: span ${Math.max(3, Math.min(12, Number(w.w) || 4))};`,
              draggable: editMode ? "true" : null,
              ondragstart: editMode
                ? (e) => {
                    dragState = w.id;
                    e.dataTransfer.effectAllowed = "move";
                    card.classList.add("is-dragging");
                  }
                : null,
              ondragend: editMode
                ? () => {
                    dragState = null;
                    card.classList.remove("is-dragging");
                  }
                : null,
              ondragover: editMode
                ? (e) => {
                    e.preventDefault();
                    card.classList.add("is-drop-over");
                  }
                : null,
              ondragleave: editMode ? () => card.classList.remove("is-drop-over") : null,
              ondrop: editMode
                ? async (e) => {
                    e.preventDefault();
                    card.classList.remove("is-drop-over");
                    if (!dragState || dragState === w.id) return;
                    const arr = activeLayout.widgets;
                    const fromIdx = arr.findIndex((x) => x.id === dragState);
                    const toIdx = arr.findIndex((x) => x.id === w.id);
                    if (fromIdx < 0 || toIdx < 0) return;
                    const [moved] = arr.splice(fromIdx, 1);
                    arr.splice(toIdx, 0, moved);
                    await saveActiveLayout(true);
                    paint();
                  }
                : null,
            },
            h(
              "header",
              { class: "dh-card-head" },
              h("h2", {}, widgetDisplayTitle(w)),
              editMode
                ? h(
                    "div",
                    { class: "dh-card-tools" },
                    h(
                      "div",
                      { class: "dh-size-presets", role: "group", "aria-label": "Größenpreset" },
                      SIZE_PRESETS.map(([lbl, val]) =>
                        h(
                          "button",
                          {
                            type: "button",
                            class: "ghost sm" + (Number(w.w) === val ? " is-active" : ""),
                            title: `Breite ${val}/12`,
                            onclick: async () => {
                              w.w = val;
                              await saveActiveLayout(true);
                              paint();
                            },
                          },
                          lbl,
                        ),
                      ),
                    ),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: "Schmaler",
                      onclick: async () => {
                        w.w = Math.max(3, (Number(w.w) || 4) - 1);
                        await saveActiveLayout(true);
                        paint();
                      },
                    }, "−"),
                    h("span", { class: "small muted tabular" }, `${w.w}/12`),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: "Breiter",
                      onclick: async () => {
                        w.w = Math.min(12, (Number(w.w) || 4) + 1);
                        await saveActiveLayout(true);
                        paint();
                      },
                    }, "+"),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: "Konfigurieren",
                      onclick: () => openWidgetConfigDialog(w),
                    }, svgIcon("sliders", 14)),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: "Duplizieren",
                      onclick: async () => {
                        const copy = {
                          ...JSON.parse(JSON.stringify(w)),
                          id: `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
                        };
                        const idx = activeLayout.widgets.findIndex((x) => x.id === w.id);
                        activeLayout.widgets.splice(idx + 1, 0, copy);
                        await saveActiveLayout(false);
                        paint();
                      },
                    }, svgIcon("copy", 14)),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: w.visible === false ? "Einblenden" : "Ausblenden",
                      onclick: async () => {
                        w.visible = w.visible === false;
                        await saveActiveLayout(true);
                        paint();
                      },
                    }, svgIcon(w.visible === false ? "eyeOff" : "eye", 14)),
                    h("button", {
                      type: "button",
                      class: "ghost sm",
                      title: "Entfernen",
                      onclick: async () => {
                        activeLayout.widgets = activeLayout.widgets.filter((x) => x.id !== w.id);
                        await saveActiveLayout(true);
                        paint();
                      },
                    }, svgIcon("close", 14)),
                  )
                : null,
            ),
            h("div", { class: "dh-card-body" }, renderWidgetBody(w)),
          );
          return card;
        }),
      );

      setChildren(
        root,
        h(
          "div",
          { class: "dh-wrap" },
          h(
            "div",
            { class: "bar dh-toolbar" },
            h("div", {}, h("h1", {}, "SmartHome-Zentrale"), h("p", { class: "small muted" }, "Individuell anpassbares Dashboard · Lokaler Betrieb")),
            h(
              "div",
              { class: "bar-actions", style: "flex-wrap:wrap" },
              layoutSel,
              h("button", { type: "button", class: "sm", onclick: () => loadAll() }, svgIcon("refresh", 14), "Aktualisieren"),
              h("button", {
                type: "button",
                class: "sm" + (editMode ? " primary" : ""),
                onclick: () => {
                  editMode = !editMode;
                  paint();
                },
              }, svgIcon("sliders", 14), editMode ? "Fertig" : "Anpassen"),
              editMode ? h("button", { type: "button", class: "sm", onclick: openAddWidgetDialog }, svgIcon("plus", 14), "Widget") : null,
              editMode
                ? h("button", {
                    type: "button",
                    class: "sm",
                    title: "Widgets automatisch im 12-Spalten-Raster ausrichten",
                    onclick: async () => {
                      if (!activeLayout) return;
                      activeLayout.widgets = autoAlignWidgets(activeLayout.widgets);
                      await saveActiveLayout(false);
                      paint();
                    },
                  }, "Ausrichten")
                : null,
              editMode ? h("button", { type: "button", class: "sm", onclick: createNewLayout }, "Neues Layout") : null,
              editMode && activeLayout ? h("button", { type: "button", class: "sm", onclick: renameActiveLayout }, "Umbenennen") : null,
              editMode && activeLayout ? h("button", { type: "button", class: "sm", onclick: duplicateActiveLayout }, "Duplizieren") : null,
              editMode && activeLayout && !activeLayout.is_default
                ? h("button", {
                    type: "button",
                    class: "sm",
                    onclick: async () => {
                      await api(`/api/dashboard/layouts/${activeLayout.id}/default`, "POST");
                      toast("Als Standard-Dashboard gesetzt.", "success");
                      await loadAll();
                    },
                  }, "Als Standard")
                : null,
              editMode && activeLayout && layouts.length > 1
                ? h("button", {
                    type: "button",
                    class: "sm danger",
                    onclick: async () => {
                      await api(`/api/dashboard/layouts/${activeLayout.id}`, "DELETE");
                      activeLayout = null;
                      toast("Layout gelöscht.");
                      await loadAll();
                    },
                  }, "Layout löschen")
                : null,
            ),
          ),
          visibleWidgets.length ? gridEl : h("p", { class: "empty" }, "Keine Widgets sichtbar. Klicke auf „Anpassen“, um Widgets hinzuzufügen."),
        ),
      );
    }

    await loadAll();
  }

  window.SHDashboardHub = { renderDashboardHub, WIDGET_CATALOG, autoAlignWidgets };
})();
