(function () {
  window.SHExtra = function initSHExtra(ctx) {
    const {
      $,
      h,
      setChildren,
      api,
      act,
      toast,
      withBusyButton = (btn, _lbl, fn) => fn(),
      confirmDialog,
      openDialog,
      svgIcon,
      getMe,
      go,
      field,
      sel,
      bundleViewControl,
      t,
    } = ctx;

    // --- Reusable Responsive SVG Line Chart ---
    function renderSvgLineChart(points, opts = {}) {
      const width = 680;
      const height = 210;
      const padL = 48;
      const padR = 16;
      const padT = 16;
      const padB = 28;
      const plotW = width - padL - padR;
      const plotH = height - padT - padB;
      const clean = (points || []).filter((p) => typeof p.y === "number" && Number.isFinite(p.y));
      if (!clean.length) {
        return h("p", { class: "muted small" }, opts.emptyText || "Noch keine historischen Messwerte vorhanden.");
      }

      let minY = Math.min(...clean.map((p) => p.y));
      let maxY = Math.max(...clean.map((p) => p.y));
      if (minY === maxY) {
        minY -= 1;
        maxY += 1;
      }
      const spanY = maxY - minY;
      const n = clean.length;

      const toX = (i) => padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
      const toY = (v) => padT + plotH - ((v - minY) / spanY) * plotH;

      const svgNS = "http://www.w3.org/2000/svg";
      const sEl = (tag, attrs = {}, kids = []) => {
        const el = document.createElementNS(svgNS, tag);
        for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
        for (const k of kids) el.append(k);
        return el;
      };

      const gridNodes = [];
      for (let step = 0; step <= 4; step++) {
        const val = minY + (spanY * step) / 4;
        const y = toY(val);
        gridNodes.push(sEl("line", { x1: padL, y1: y, x2: width - padR, y2: y, class: "chart-grid-line" }));
        const lbl = sEl("text", { x: padL - 6, y: y + 4, "text-anchor": "end", class: "chart-label" });
        lbl.textContent = `${val.toFixed(Math.abs(val) >= 100 ? 0 : 1)}${opts.unit ? " " + opts.unit : ""}`;
        gridNodes.push(lbl);
      }

      const polyPts = clean.map((p, i) => `${toX(i).toFixed(1)},${toY(p.y).toFixed(1)}`).join(" ");
      const strokeColor = opts.color || "var(--acc)";
      const dots = clean.length <= 45
        ? clean.map((p, i) =>
            sEl("circle", {
              cx: toX(i).toFixed(1),
              cy: toY(p.y).toFixed(1),
              r: 3,
              fill: strokeColor,
            }),
          )
        : [];

      const firstLbl = sEl("text", { x: padL, y: height - 6, "text-anchor": "start", class: "chart-label" });
      firstLbl.textContent = clean[0].label || "";
      const lastLbl = sEl("text", { x: width - padR, y: height - 6, "text-anchor": "end", class: "chart-label" });
      lastLbl.textContent = clean[clean.length - 1].label || "";

      const svg = sEl(
        "svg",
        {
          class: "chart-svg",
          viewBox: `0 0 ${width} ${height}`,
          role: "img",
          "aria-label": opts.title || "Verlaufsdiagramm",
        },
        [
          ...gridNodes,
          sEl("line", { x1: padL, y1: padT, x2: padL, y2: height - padB, class: "chart-axis" }),
          sEl("line", { x1: padL, y1: height - padB, x2: width - padR, y2: height - padB, class: "chart-axis" }),
          sEl("polyline", { fill: "none", stroke: strokeColor, "stroke-width": 2.4, "stroke-linejoin": "round", "stroke-linecap": "round", points: polyPts }),
          ...dots,
          firstLbl,
          lastLbl,
        ],
      );

      return h(
        "div",
        { class: "chart-box" },
        opts.title ? h("div", { class: "small", style: "font-weight:600" }, opts.title) : null,
        svg,
      );
    }

    // --- Sensor History Modal ---
    async function openSensorHistoryModal(bundle) {
      const dlg = $("#dlg");
      dlg.className = "dlg-wide";
      const data = await api(`/api/sensors/history?bundle_id=${bundle.id}&limit=160`);
      const rows = (data.readings || []).slice().reverse();
      const metrics = Array.from(new Set(rows.map((r) => r.metric)));
      let activeMetric = metrics[0] || "value";

      const chartHost = h("div");
      const selEl = metrics.length
        ? sel(
            metrics.map((m) => [m, m]),
            activeMetric,
            (v) => {
              activeMetric = v;
              drawChart();
            },
          )
        : null;

      function drawChart() {
        const filtered = rows.filter((r) => r.metric === activeMetric);
        const pts = filtered.map((r) => ({
          y: Number(r.value_num),
          label: String(r.recorded_at || "").slice(11, 16),
        }));
        const unit = filtered.find((r) => r.unit)?.unit || "";
        setChildren(
          chartHost,
          renderSvgLineChart(pts, {
            title: `${bundle.name} · ${activeMetric}`,
            unit,
            emptyText: "Für diesen Messwert liegen noch keine Verlaufsdaten vor.",
          }),
        );
      }
      drawChart();

      setChildren(
        dlg,
        h(
          "div",
          { style: "display:grid;gap:14px" },
          h(
            "div",
            { class: "dlg-head" },
            h("h2", {}, `Sensorverlauf: ${bundle.name}`),
            h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18)),
          ),
          selEl ? field("Messgröße", selEl) : null,
          chartHost,
        ),
      );
      dlg.showModal();
    }

    // --- Favorites View ---
    const loadFavoritesView = act(async () => {
      const me = getMe();
      const [favRes, scenesRes] = await Promise.all([
        api("/api/favorites"),
        api("/api/scenes").catch(() => ({ scenes: [] })),
      ]);
      const favs = favRes.favorites || [];
      const scenes = new Map((scenesRes.scenes || []).map((s) => [s.id, s]));

      const favBundles = [];
      const favScenes = [];
      for (const f of favs) {
        if (f.item_type === "bundle") {
          const b = ctx.store.get(f.item_id);
          if (b) favBundles.push(b);
        } else if (f.item_type === "scene") {
          const s = scenes.get(f.item_id);
          if (s) favScenes.push(s);
        }
      }

      setChildren(
        $("#view"),
        h(
          "div",
          { class: "bar" },
          h(
            "div",
            { class: "bar-title" },
            h("h1", {}, t("nav_favorites")),
            h("span", { class: "bar-meta" }, `${favBundles.length} Bündel · ${favScenes.length} Szenen`),
          ),
          h(
            "div",
            { class: "bar-actions" },
            h(
              "button",
              {
                type: "button",
                onclick: (e) =>
                  withBusyButton(
                    e.currentTarget,
                    "Wird aktualisiert …",
                    async () => {
                      await loadFavoritesView();
                      toast("Favoriten aktualisiert.", "success");
                    },
                    { okLabel: "Aktuell", flashMs: 1200 },
                  ),
              },
              svgIcon("refresh", 15),
              "Aktualisieren",
            ),
          ),
        ),
        !favBundles.length && !favScenes.length
          ? h("p", { class: "empty" }, t("favorites_empty"))
          : null,
        favScenes.length
          ? h(
              "section",
              { class: "panel" },
              h("h2", {}, "Favorisierte Szenen"),
              h(
                "div",
                { class: "fav-strip" },
                favScenes.map((sc) =>
                  h(
                    "div",
                    { class: "fav-card" },
                    h("div", {}, h("strong", {}, sc.name), h("div", { class: "small muted" }, `${(sc.actions || []).length} Aktion(en)`)),
                    h(
                      "div",
                      { class: "btns" },
                      h(
                        "button",
                        {
                          type: "button",
                          class: "primary sm",
                          onclick: act(async () => {
                            await api(`/api/scenes/${sc.id}/activate`, "POST");
                            toast(`Szene „${sc.name}“ aktiviert.`);
                          }),
                        },
                        svgIcon("play", 14),
                        "Aktivieren",
                      ),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "ghost sm",
                          "aria-label": "Aus Favoriten entfernen",
                          onclick: act(async () => {
                            await api(`/api/favorites/scene/${sc.id}`, "DELETE");
                            await ctx.refreshFavorites();
                            loadFavoritesView();
                          }),
                        },
                        svgIcon("starFilled", 15),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : null,
        favBundles.length
          ? h(
              "section",
              { class: "panel" },
              h("h2", {}, "Favorisierte Geräte & Bündel"),
              h(
                "div",
                { class: "scene-grid" },
                favBundles.map((b) =>
                  h(
                    "article",
                    { class: "scene-card" },
                    h(
                      "div",
                      { class: "card-head" },
                      h("strong", {}, b.name),
                      h(
                        "button",
                        {
                          type: "button",
                          class: "fav-star-btn is-fav",
                          "aria-label": "Aus Favoriten entfernen",
                          onclick: act(async () => {
                            await api(`/api/favorites/bundle/${b.id}`, "DELETE");
                            await ctx.refreshFavorites();
                            loadFavoritesView();
                          }),
                        },
                        svgIcon("starFilled", 16),
                      ),
                    ),
                    bundleViewControl(b),
                  ),
                ),
              ),
            )
          : null,
      );
      if (me) ctx.renderOptionsDock();
    });

    // --- Global Scenes View ---
    const SCENE_EFFECTS = [
      ["", "Kein Effekt / unverändert"],
      ["none", "Aus (statisch)"],
      ["pulse", "Pulsieren"],
      ["rainbow", "Regenbogen"],
      ["candle", "Kerzenlicht"],
      ["wave", "Welle"],
      ["strobe", "Stroboskop"],
      ["fade", "Sanfter Wechsel"],
      ["warm_glow", "Warmes Glühen"],
    ];

    function hexToRgbObj(hex) {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || "#ffffff").trim());
      if (!m) return { r: 255, g: 255, b: 255 };
      return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
    }

    function rgbToHexStr(r, g, b) {
      const p = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))).toString(16).padStart(2, "0");
      return `#${p(r)}${p(g)}${p(b)}`;
    }

    const loadScenesView = act(async () => {
      const me = getMe();
      const isAdmin = me?.role === "admin";
      const [scRes, ov, mpRes] = await Promise.all([
        api("/api/scenes"),
        isAdmin ? api("/api/admin/overview").catch(() => ({ bundles: [], groups: [] })) : Promise.resolve({ bundles: Array.from(ctx.store.values()), groups: [] }),
        api("/api/macropad-controllers").catch(() => ({ controllers: [], groups: [] })),
      ]);
      const scenes = scRes.scenes || [];
      const allBundles = ov.bundles || Array.from(ctx.store.values());
      const allGroups = (mpRes.groups && mpRes.groups.length ? mpRes.groups : ov.groups) || [];
      const controllers = mpRes.controllers || [];

      function summarizeSceneAction(a) {
        if (a.type === "group_bulk") {
          const gName = allGroups.find((g) => g.id === a.group_id)?.name || `Gruppe #${a.group_id}`;
          const v = a.value || (typeof a.on === "boolean" ? { on: a.on } : {});
          return `Gruppe „${gName}“ → ${summarizeValue(v)}`;
        }
        if (a.type === "bundle_control") {
          const bName = allBundles.find((x) => x.id === a.bundle_id)?.name || `Bündel #${a.bundle_id}`;
          return `${bName} → ${summarizeValue(a.value || {})}`;
        }
        return `${a.type}: ${JSON.stringify(a)}`;
      }

      function summarizeValue(v) {
        const parts = [];
        if (typeof v.on === "boolean") parts.push(v.on ? "Ein" : "Aus");
        if (v.brightness !== undefined) parts.push(`${v.brightness}% Helligkeit`);
        if (v.color) parts.push(`Farbe ${v.color}`);
        if (v.white !== undefined) parts.push(`${v.white}% Weiß`);
        if (v.effect) parts.push(`Effekt: ${v.effect}`);
        if (v.transition_ms) parts.push(`${v.transition_ms} ms`);
        if (v.mode) parts.push(`Modus: ${v.mode}`);
        return parts.length ? parts.join(" · ") : JSON.stringify(v);
      }

      function openBindMacropadDialog(scene) {
        if (!controllers.length) {
          toast("Kein Makropad-Controller verbunden oder eingerichtet.", "warn");
          return;
        }
        const ctrlSel = sel(controllers.map((c) => [c.id, c.name]), controllers[0].id, () => refreshControls());
        const profSel = h("select", {});
        const keySel = h("select", {});
        const trigSel = sel(
          [
            ["click", "Einfachklick"],
            ["double_click", "Doppelklick"],
            ["long_press", "Langer Druck"],
            ["press", "Beim Drücken"],
            ["enc_press", "Drehgeber drücken"],
          ],
          "click",
          () => {},
        );
        function refreshControls() {
          const c = controllers.find((x) => x.id === ctrlSel.value) || controllers[0];
          setChildren(
            profSel,
            h("option", { value: "" }, "Alle Profile"),
            ...(c?.profiles || []).map((p) => h("option", { value: p.id }, `${p.name} (${p.mode})`)),
          );
          setChildren(
            keySel,
            ...(c?.controls || []).map((k) => h("option", { value: k.id }, `${k.label} (${k.type})`)),
          );
        }
        refreshControls();
        openDialog(
          `Szene „${scene.name}“ auf Makropad legen`,
          [
            h("p", { class: "small muted" }, "Bindet die Szene direkt über das bestehende Makropad-Profil- und Tastensystem."),
            field("Makropad-Controller", ctrlSel),
            field("Profil", profSel),
            field("Taste / Element", keySel),
            field("Auslöser", trigSel),
          ],
          "Auf Taste binden",
          async () => {
            if (!keySel.value) throw new Error("Bitte eine Taste auswählen.");
            await api(`/api/scenes/${scene.id}/bind-macropad`, "POST", {
              controller_id: ctrlSel.value,
              profile_id: profSel.value || null,
              control_id: keySel.value,
              trigger: trigSel.value,
            });
            toast(`Szene „${scene.name}“ erfolgreich auf Makropad gebunden.`, "success");
          },
        );
      }

      function openSceneEditor(existing) {
        const nameIn = h("input", { value: existing?.name || "", placeholder: "z. B. Kinoabend oder Nachtmodus", maxlength: 60, required: true });
        const descIn = h("input", { value: existing?.description || "", placeholder: "Kurze Beschreibung", maxlength: 200 });
        const actions = JSON.parse(JSON.stringify(existing?.actions || []));
        const listHost = h("div", { style: "display:grid;gap:8px" });

        const targetKindSel = sel(
          [
            ["bundle", "Einzelne LED / Bündel"],
            ["group", "Gruppe (fähigkeitsbasiert)"],
          ],
          "bundle",
          () => syncTargetVisibility(),
        );
        const targetBundleSel = sel(
          allBundles.map((b) => [b.id, `${b.name} (${b.type})`]),
          allBundles[0]?.id || "",
          () => {},
        );
        const targetGroupSel = sel(
          allGroups.map((g) => [g.id, g.name]),
          allGroups[0]?.id || "",
          () => {},
        );
        const bundleField = field("Ziel-LED / Bündel", targetBundleSel);
        const groupField = field("Ziel-Gruppe", targetGroupSel);
        function syncTargetVisibility() {
          const isGrp = targetKindSel.value === "group";
          bundleField.style.display = isGrp ? "none" : "";
          groupField.style.display = isGrp ? "" : "none";
        }
        syncTargetVisibility();

        const powerSel = sel(
          [
            ["on", "Einschalten"],
            ["off", "Ausschalten"],
            ["keep", "Power unverändert"],
          ],
          "on",
          () => {},
        );
        const useBriChk = h("input", { type: "checkbox", checked: true });
        const briRange = h("input", { type: "range", min: 0, max: 100, value: 80 });
        const briValLbl = h("span", { class: "small muted" }, "80 %");
        briRange.addEventListener("input", () => { briValLbl.textContent = `${briRange.value} %`; });

        const useColorChk = h("input", { type: "checkbox", checked: false });
        const colorPicker = h("input", { type: "color", value: "#ff9b42", style: "width:48px;height:38px;padding:2px;cursor:pointer" });
        const colorHexIn = h("input", { value: "#ff9b42", placeholder: "#rrggbb", maxlength: 7, style: "width:100px" });
        const rgbR = h("input", { type: "number", min: 0, max: 255, value: 255, style: "width:68px", "aria-label": "Rot (R)" });
        const rgbG = h("input", { type: "number", min: 0, max: 255, value: 155, style: "width:68px", "aria-label": "Grün (G)" });
        const rgbB = h("input", { type: "number", min: 0, max: 255, value: 66, style: "width:68px", "aria-label": "Blau (B)" });
        function syncFromHex(hex) {
          if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
          colorPicker.value = hex.toLowerCase();
          colorHexIn.value = hex.toLowerCase();
          const { r, g, b } = hexToRgbObj(hex);
          rgbR.value = r; rgbG.value = g; rgbB.value = b;
          useColorChk.checked = true;
        }
        function syncFromRgb() {
          const hex = rgbToHexStr(rgbR.value, rgbG.value, rgbB.value);
          colorPicker.value = hex;
          colorHexIn.value = hex;
          useColorChk.checked = true;
        }
        colorPicker.addEventListener("input", () => syncFromHex(colorPicker.value));
        colorHexIn.addEventListener("change", () => syncFromHex(colorHexIn.value.trim()));
        rgbR.addEventListener("input", syncFromRgb);
        rgbG.addEventListener("input", syncFromRgb);
        rgbB.addEventListener("input", syncFromRgb);

        const useWhiteChk = h("input", { type: "checkbox", checked: false });
        const whiteIn = h("input", { type: "number", min: 0, max: 100, value: 0, style: "width:84px" });
        const effectSel = sel(SCENE_EFFECTS, "", () => {});
        const transIn = h("input", { type: "number", min: 0, max: 30000, step: 100, value: 500, placeholder: "ms" });

        function paintActions() {
          setChildren(
            listHost,
            actions.length
              ? actions.map((a, idx) =>
                  h(
                    "div",
                    { class: "scan-item", style: "flex-wrap:wrap;gap:8px" },
                    h("span", { class: "small" }, summarizeSceneAction(a)),
                    h(
                      "button",
                      {
                        type: "button",
                        class: "sm danger",
                        onclick: () => {
                          actions.splice(idx, 1);
                          paintActions();
                        },
                      },
                      "Entfernen",
                    ),
                  ),
                )
              : h("p", { class: "small muted" }, "Noch keine Aktionen in dieser Szene."),
          );
        }
        paintActions();

        const previewBtn = h(
          "button",
          {
            type: "button",
            class: "sm",
            onclick: async () => {
              if (!actions.length) {
                toast("Bitte zuerst mindestens eine Aktion hinzufügen.", "warn");
                return;
              }
              await (ctx.withBusyButton
                ? ctx.withBusyButton(previewBtn, "Teste …", async () => {
                    const r = await api("/api/scenes/preview", "POST", { actions });
                    toast(r.ok ? "Szenen-Vorschau ausgeführt." : `Vorschau mit Hinweisen: ${(r.summary || []).join(", ")}`, r.ok ? "success" : "warn");
                  })
                : api("/api/scenes/preview", "POST", { actions }).then(() => toast("Szenen-Vorschau ausgeführt.", "success")));
            },
          },
          svgIcon("play", 14),
          "Testen (vor dem Speichern)",
        );

        const addActionBtn = h(
          "button",
          {
            type: "button",
            class: "sm primary",
            onclick: () => {
              const value = {};
              if (powerSel.value === "on") value.on = true;
              else if (powerSel.value === "off") value.on = false;
              if (powerSel.value !== "off") {
                if (useBriChk.checked) value.brightness = Math.max(0, Math.min(100, Number(briRange.value) || 0));
                if (useColorChk.checked && /^#[0-9a-f]{6}$/i.test(colorHexIn.value.trim())) value.color = colorHexIn.value.trim().toLowerCase();
                if (useWhiteChk.checked) value.white = Math.max(0, Math.min(100, Number(whiteIn.value) || 0));
                if (effectSel.value) value.effect = effectSel.value;
              }
              const tr = Number(transIn.value);
              if (Number.isFinite(tr) && tr > 0) value.transition_ms = Math.min(30000, Math.round(tr));
              if (Object.keys(value).length === 0) {
                toast("Bitte mindestens einen Parameter (z. B. Power, Helligkeit oder Farbe) aktivieren.", "warn");
                return;
              }
              if (targetKindSel.value === "group") {
                const gid = Number(targetGroupSel.value);
                if (!gid) return;
                actions.push({ type: "group_bulk", group_id: gid, ...(typeof value.on === "boolean" ? { on: value.on } : {}), value });
              } else {
                const bid = Number(targetBundleSel.value);
                if (!bid) return;
                actions.push({ type: "bundle_control", bundle_id: bid, value });
              }
              paintActions();
            },
          },
          "+ Aktion hinzufügen",
        );

        openDialog(
          existing ? `Szene „${existing.name}“ bearbeiten` : "Neue Szene anlegen",
          [
            field("Szenenname", nameIn),
            field("Beschreibung", descIn),
            h("div", { class: "row-between", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap" }, h("strong", { class: "small" }, "Aktionen (pro LED individuell einstellbar)"), previewBtn),
            listHost,
            allBundles.length || allGroups.length
              ? h(
                  "div",
                  { class: "scene-editor-box" },
                  h("div", { class: "cfg-grid" }, field("Zielart", targetKindSel), bundleField, groupField, field("Power", powerSel)),
                  h(
                    "div",
                    { class: "cfg-grid", style: "margin-top:8px" },
                    h("div", { class: "field" }, h("label", { style: "display:flex;align-items:center;gap:6px" }, useBriChk, "Helligkeit ", briValLbl), briRange),
                    h("div", { class: "field" }, h("label", { style: "display:flex;align-items:center;gap:6px" }, useWhiteChk, "Weiß (%)"), whiteIn),
                    field("Effekt / Animation", effectSel),
                    field("Übergangszeit (ms)", transIn),
                  ),
                  h(
                    "div",
                    { class: "field", style: "margin-top:8px" },
                    h("label", { style: "display:flex;align-items:center;gap:6px" }, useColorChk, "Farbe (Picker / HEX / RGB)"),
                    h(
                      "div",
                      { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
                      colorPicker,
                      colorHexIn,
                      h("span", { class: "small muted" }, "R"), rgbR,
                      h("span", { class: "small muted" }, "G"), rgbG,
                      h("span", { class: "small muted" }, "B"), rgbB,
                    ),
                  ),
                  h("div", { style: "margin-top:10px" }, addActionBtn),
                )
              : null,
          ],
          "Szene speichern",
          async () => {
            if (existing) {
              await api(`/api/scenes/${existing.id}`, "PATCH", {
                name: nameIn.value.trim(),
                description: descIn.value.trim() || null,
                actions,
              });
            } else {
              await api("/api/scenes", "POST", {
                name: nameIn.value.trim(),
                description: descIn.value.trim() || null,
                actions,
              });
            }
            toast("Szene gespeichert.", "success");
            loadScenesView();
          },
        );
      }

      setChildren(
        $("#view"),
        h(
          "div",
          { class: "bar" },
          h("div", { class: "bar-title" }, h("h1", {}, t("scenes_title")), h("span", { class: "bar-meta" }, t("scenes_sub"))),
          h(
            "div",
            { class: "bar-actions" },
            h("button", { type: "button", onclick: (e) => ctx.withBusyButton ? ctx.withBusyButton(e.currentTarget, "Lädt …", () => loadScenesView()) : loadScenesView() }, svgIcon("refresh", 15), "Aktualisieren"),
            isAdmin ? h("button", { type: "button", class: "primary", onclick: () => openSceneEditor(null) }, svgIcon("plus", 15), t("scenes_new")) : null,
          ),
        ),
        scenes.length
          ? h(
              "div",
              { class: "scene-grid" },
              scenes.map((sc) => {
                const isFav = ctx.isFavorite("scene", sc.id);
                const runBtn = h(
                  "button",
                  {
                    type: "button",
                    class: "primary sm",
                    onclick: async () => {
                      const exec = async () => {
                        const r = await api(`/api/scenes/${sc.id}/activate`, "POST");
                        toast(
                          r.ok ? `Szene „${sc.name}“ ausgeführt.` : `Szene „${sc.name}“ mit Fehlern: ${(r.summary || []).join(", ")}`,
                          r.ok ? "success" : "warn",
                        );
                      };
                      await (ctx.withBusyButton ? ctx.withBusyButton(runBtn, "Läuft …", exec) : exec());
                    },
                  },
                  svgIcon("play", 14),
                  t("scenes_activate"),
                );
                return h(
                  "article",
                  { class: "scene-card" },
                  h(
                    "div",
                    { class: "card-head" },
                    h("div", {}, h("h2", {}, sc.name), sc.description ? h("p", { class: "small muted" }, sc.description) : null),
                    h(
                      "button",
                      {
                        type: "button",
                        class: "fav-star-btn" + (isFav ? " is-fav" : ""),
                        "aria-label": isFav ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen",
                        onclick: act(async () => {
                          if (isFav) await api(`/api/favorites/scene/${sc.id}`, "DELETE");
                          else await api("/api/favorites", "POST", { item_type: "scene", item_id: sc.id });
                          await ctx.refreshFavorites();
                          loadScenesView();
                        }),
                      },
                      svgIcon(isFav ? "starFilled" : "star", 16),
                    ),
                  ),
                  h(
                    "div",
                    { class: "card-meta-line", style: "display:flex;flex-direction:column;align-items:flex-start;gap:2px" },
                    h("span", {}, `${(sc.actions || []).length} Aktion(en)`),
                    ...(sc.actions || []).slice(0, 3).map((a) => h("span", { class: "small muted" }, summarizeSceneAction(a))),
                  ),
                  h(
                    "div",
                    { class: "btns", style: "flex-wrap:wrap" },
                    runBtn,
                    isAdmin ? h("button", { type: "button", class: "sm", onclick: () => openSceneEditor(sc) }, "Bearbeiten") : null,
                    isAdmin
                      ? h(
                          "button",
                          {
                            type: "button",
                            class: "sm",
                            onclick: async (e) => {
                              const btn = e.currentTarget;
                              const run = async () => {
                                await api(`/api/scenes/${sc.id}/duplicate`, "POST", {});
                                toast(`Szene „${sc.name}“ dupliziert.`, "success");
                                await loadScenesView();
                              };
                              await (ctx.withBusyButton ? ctx.withBusyButton(btn, "Kopiere …", run) : run());
                            },
                          },
                          "Duplizieren",
                        )
                      : null,
                    isAdmin ? h("button", { type: "button", class: "sm", onclick: () => openBindMacropadDialog(sc) }, "Auf Makropad") : null,
                    isAdmin
                      ? h(
                          "button",
                          {
                            type: "button",
                            class: "sm danger",
                            onclick: act(async () => {
                              const ok = await confirmDialog(`Szene „${sc.name}“ löschen?`, "Die Szene wird dauerhaft entfernt.", "Szene löschen", true);
                              if (!ok) return;
                              await api(`/api/scenes/${sc.id}`, "DELETE");
                              toast("Szene gelöscht.", "success");
                              loadScenesView();
                            }),
                          },
                          "Löschen",
                        )
                      : null,
                  ),
                );
              }),
            )
          : h("p", { class: "empty" }, "Noch keine globalen Szenen angelegt. Klicke auf „Neue Szene“, um Farben, Helligkeiten, Effekte oder Gruppen zu kombinieren."),
      );
      ctx.renderOptionsDock();
    });

    // --- Automations & Solar View ---
    const loadAutomationsView = act(async () => {
      const me = getMe();
      const isAdmin = me?.role === "admin";
      const [autoRes, runsRes, ov] = await Promise.all([
        api("/api/automations"),
        isAdmin ? api("/api/automations/runs?limit=25").catch(() => ({ runs: [] })) : Promise.resolve({ runs: [] }),
        isAdmin ? api("/api/admin/overview").catch(() => ({ bundles: [], scenes: [] })) : Promise.resolve({ bundles: Array.from(ctx.store.values()) }),
      ]);
      const rules = autoRes.automations || [];
      const solar = autoRes.solar || {};
      const runs = runsRes.runs || [];
      const allBundles = ov.bundles || Array.from(ctx.store.values());

      function openAutomationEditor() {
        const nameIn = h("input", { placeholder: "z. B. Lüfter bei > 28 °C einschalten", maxlength: 80, required: true });
        const trigTypeSel = sel(
          [
            ["sensor_threshold", "Sensorgrenzwert"],
            ["schedule", "Zeitplan (HH:MM)"],
            ["solar", "Sonnenauf-/untergang"],
            ["event", "Geräte-Ereignis"],
          ],
          "sensor_threshold",
          () => syncTrigFields(),
        );
        const sensorBundleSel = sel(
          allBundles.map((b) => [b.id, `${b.name} (${b.type})`]),
          allBundles[0]?.id || "",
          () => {},
        );
        const metricIn = h("input", { value: "temperature", placeholder: "temperature / humidity / co2 / power_w" });
        const opSel = sel([["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="], ["eq", "=="]], "gt", () => {});
        const threshIn = h("input", { type: "number", step: "0.1", value: "28" });
        const timeIn = h("input", { value: "07:30", class: "mono", placeholder: "HH:MM" });
        const solarEventSel = sel([["sunrise", "Sonnenaufgang"], ["sunset", "Sonnenuntergang"]], "sunset", () => {});
        const solarOffsetIn = h("input", { type: "number", value: "0", placeholder: "Offset Minuten" });
        const eventTypeSel = sel(
          [
            ["device.offline", "Gerät offline"],
            ["device.online", "Gerät online"],
            ["water_leak", "Wasserleck erkannt"],
            ["alarm.triggered", "Alarm ausgelöst"],
            ["button.pressed", "Taster gedrückt"],
          ],
          "water_leak",
          () => {},
        );

        const targetSel = sel(
          allBundles.map((b) => [b.id, `${b.name} (${b.type})`]),
          allBundles[0]?.id || "",
          () => {},
        );
        const targetActionSel = sel(
          [
            ["on", "Einschalten"],
            ["off", "Ausschalten"],
            ["notify", "Nur Benachrichtigung senden"],
          ],
          "on",
          () => {},
        );
        const cooldownIn = h("input", { type: "number", min: 0, max: 86400, value: "60" });
        const trigBox = h("div", { class: "cfg-grid" });

        function syncTrigFields() {
          const tt = trigTypeSel.value;
          if (tt === "sensor_threshold") {
            setChildren(trigBox, field("Sensor-Bündel", sensorBundleSel), field("Messgröße", metricIn), field("Vergleich", opSel), field("Grenzwert", threshIn));
          } else if (tt === "schedule") {
            setChildren(trigBox, field("Uhrzeit (UTC/Lokal HH:MM)", timeIn));
          } else if (tt === "solar") {
            setChildren(trigBox, field("Sonnenereignis", solarEventSel), field("Versatz (Minuten)", solarOffsetIn));
          } else {
            setChildren(trigBox, field("Ereignis", eventTypeSel));
          }
        }
        syncTrigFields();

        openDialog(
          "Neue Automation anlegen",
          [
            field("Regelname", nameIn),
            field("Auslöser-Typ", trigTypeSel),
            trigBox,
            h("div", { class: "cfg-grid" }, field("Aktion", targetActionSel), field("Ziel-Bündel", targetSel), field("Cooldown (s)", cooldownIn)),
          ],
          "Regel speichern",
          async () => {
            const tt = trigTypeSel.value;
            let trigger;
            if (tt === "sensor_threshold") {
              trigger = { type: "sensor_threshold", bundle_id: Number(sensorBundleSel.value), metric: metricIn.value.trim(), op: opSel.value, value: Number(threshIn.value) };
            } else if (tt === "schedule") {
              trigger = { type: "schedule", time_hhmm: timeIn.value.trim(), weekdays: [0, 1, 2, 3, 4, 5, 6] };
            } else if (tt === "solar") {
              trigger = { type: "solar", solar_event: solarEventSel.value, offset_min: Number(solarOffsetIn.value || 0) };
            } else {
              trigger = { type: "event", event_type: eventTypeSel.value };
            }

            const actions =
              targetActionSel.value === "notify"
                ? [{ type: "notify", title: nameIn.value.trim(), message: `Automation „${nameIn.value.trim()}“ ausgelöst.` }]
                : [{ type: "bundle_control", bundle_id: Number(targetSel.value), value: { on: targetActionSel.value === "on" } }];

            await api("/api/automations", "POST", {
              name: nameIn.value.trim(),
              enabled: true,
              trigger,
              conditions: [],
              actions,
              cooldown_s: Number(cooldownIn.value || 60),
            });
            toast("Automation angelegt.");
            loadAutomationsView();
          },
        );
      }

      const latIn = h("input", { type: "number", step: "0.0001", value: String(solar.lat ?? 52.52) });
      const lonIn = h("input", { type: "number", step: "0.0001", value: String(solar.lon ?? 13.405) });
      const tzIn = h("input", {
        type: "text",
        value: String(solar.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Berlin"),
        placeholder: "Europe/Berlin",
        list: "smarthome-tz-list",
      });
      const tzList = h(
        "datalist",
        { id: "smarthome-tz-list" },
        ["Europe/Berlin", "Europe/Vienna", "Europe/Zurich", "UTC", "Europe/London", "America/New_York"].map((tz) =>
          h("option", { value: tz }),
        ),
      );

      setChildren(
        $("#view"),
        h(
          "div",
          { class: "bar" },
          h("div", { class: "bar-title" }, h("h1", {}, t("automations_title")), h("span", { class: "bar-meta" }, t("automations_sub"))),
          h(
            "div",
            { class: "bar-actions" },
            h(
              "button",
              {
                type: "button",
                onclick: (e) =>
                  withBusyButton(
                    e.currentTarget,
                    "Wird aktualisiert …",
                    async () => {
                      await loadAutomationsView();
                      toast("Automationen aktualisiert.", "success");
                    },
                    { okLabel: "Aktuell", flashMs: 1200 },
                  ),
              },
              svgIcon("refresh", 15),
              "Aktualisieren",
            ),
            isAdmin ? h("button", { type: "button", class: "primary", onclick: () => openAutomationEditor() }, svgIcon("plus", 15), "Neue Regel") : null,
          ),
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, t("solar_title")),
          h(
            "div",
            { class: "kpi-grid" },
            h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, t("sunrise")), h("span", { class: "kpi-value" }, solar.sunrise_hhmm || solar.sunrise || "–")),
            h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, t("sunset")), h("span", { class: "kpi-value" }, solar.sunset_hhmm || solar.sunset || "–")),
            h(
              "div",
              { class: "kpi-card" },
              h("span", { class: "kpi-label" }, "Standort & Zeitzone"),
              h("span", { class: "kpi-value" }, `${Number(solar.lat ?? 0).toFixed(2)}, ${Number(solar.lon ?? 0).toFixed(2)}`),
              h("span", { class: "small muted mono" }, solar.timezone || "UTC"),
            ),
          ),
          isAdmin
            ? h(
                "form",
                {
                  class: "inline",
                  onsubmit: act(async (e) => {
                    e.preventDefault();
                    await api("/api/admin/solar", "PUT", {
                      lat: Number(latIn.value),
                      lon: Number(lonIn.value),
                      timezone: tzIn.value.trim(),
                    });
                    toast("Standortkoordinaten & Zeitzone aktualisiert.");
                    loadAutomationsView();
                  }),
                },
                field("Breitengrad", latIn),
                field("Längengrad", lonIn),
                field("Zeitzone (IANA)", tzIn),
                tzList,
                h("button", { type: "submit", class: "sm" }, "Speichern"),
              )
            : null,
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Automationsregeln"),
          rules.length
            ? h(
                "div",
                { class: "auto-grid" },
                rules.map((r) =>
                  h(
                    "article",
                    { class: "auto-card" },
                    h(
                      "div",
                      { class: "card-head" },
                      h("strong", {}, r.name),
                      h("span", { class: r.enabled ? "meta-ok" : "meta-inline" }, r.enabled ? "Aktiv" : "Pausiert"),
                    ),
                    h("div", { class: "mono small muted" }, JSON.stringify(r.trigger)),
                    h("div", { class: "card-meta-line" }, h("span", {}, `${(r.actions || []).length} Aktion(en)`), h("span", {}, `· Cooldown ${r.cooldown_s}s`)),
                    isAdmin
                      ? h(
                          "div",
                          { class: "btns" },
                          h(
                            "button",
                            {
                              type: "button",
                              class: "sm primary",
                              onclick: act(async () => {
                                await api(`/api/automations/${r.id}/run`, "POST");
                                toast(`Regel „${r.name}“ ausgeführt.`);
                                loadAutomationsView();
                              }),
                            },
                            svgIcon("play", 13),
                            "Jetzt ausführen",
                          ),
                          h(
                            "button",
                            {
                              type: "button",
                              class: "sm",
                              onclick: act(async () => {
                                await api(`/api/automations/${r.id}`, "PATCH", { enabled: !r.enabled });
                                loadAutomationsView();
                              }),
                            },
                            r.enabled ? "Deaktivieren" : "Aktivieren",
                          ),
                          h(
                            "button",
                            {
                              type: "button",
                              class: "sm danger",
                              onclick: act(async () => {
                                await api(`/api/automations/${r.id}`, "DELETE");
                                toast("Regel gelöscht.");
                                loadAutomationsView();
                              }),
                            },
                            "Löschen",
                          ),
                        )
                      : null,
                  ),
                ),
              )
            : h("p", { class: "empty" }, "Noch keine Automationsregeln definiert."),
        ),
        runs.length
          ? h(
              "section",
              { class: "panel" },
              h("h2", {}, "Letzte Ausführungen"),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Zeit"), h("th", {}, "Regel"), h("th", {}, "Status"), h("th", {}, "Ergebnis")),
                  runs.slice(0, 20).map((run) =>
                    h(
                      "tr",
                      {},
                      h("td", { class: "mono small" }, String(run.ran_at || "").slice(0, 19).replace("T", " ")),
                      h("td", {}, `#${run.automation_id}`),
                      h("td", {}, run.status),
                      h("td", { class: "small" }, run.summary),
                    ),
                  ),
                ),
              ),
            )
          : null,
      );
      ctx.renderOptionsDock();
    });

    // --- Energy Dashboard View ---
    const loadEnergyView = act(async () => {
      const data = await api("/api/energy/history?limit=180");
      const meters = data.meters || [];
      const readings = (data.readings || []).slice().reverse();
      const energyCfg = data.energy_config || { price_per_kwh: 0.32, currency: "EUR", co2_g_per_kwh: 380, monthly_goal_kwh: 0 };
      const pricePerKwh = Number(energyCfg.price_per_kwh ?? 0.32);
      const co2GPerKwh = Number(energyCfg.co2_g_per_kwh ?? 380);
      const monthlyGoal = Number(energyCfg.monthly_goal_kwh ?? 0);
      const currency = String(energyCfg.currency || "EUR").toUpperCase();
      const isAdmin = getMe()?.role === "admin";

      const totalPower = meters.reduce((acc, m) => acc + Number(m.state?.power_w || 0), 0);
      const totalKwh = meters.reduce((acc, m) => acc + Number(m.state?.energy_kwh || 0), 0);
      const estCost = totalKwh * pricePerKwh;
      const estCo2Kg = (totalKwh * co2GPerKwh) / 1000;
      const goalPct = monthlyGoal > 0 ? Math.min(100, Math.round((totalKwh / monthlyGoal) * 100)) : null;
      const avgVolt = meters.length
        ? meters.reduce((acc, m) => acc + Number(m.state?.voltage_v || 230), 0) / meters.length
        : 0;

      const pts = readings.map((r) => ({
        y: Number(r.power_w || 0),
        label: String(r.recorded_at || "").slice(11, 16),
      }));

      const priceIn = h("input", { type: "number", step: "0.001", min: "0", max: "20", value: String(pricePerKwh) });
      const curIn = h("input", { maxlength: "6", value: currency, placeholder: "EUR" });
      const co2In = h("input", { type: "number", step: "1", min: "0", max: "2000", value: String(co2GPerKwh) });
      const goalIn = h("input", { type: "number", step: "1", min: "0", max: "100000", value: String(monthlyGoal) });

      setChildren(
        $("#view"),
        h(
          "div",
          { class: "bar" },
          h("div", { class: "bar-title" }, h("h1", {}, t("energy_title")), h("span", { class: "bar-meta" }, t("energy_sub"))),
          h(
            "div",
            { class: "bar-actions" },
            h(
              "button",
              {
                type: "button",
                onclick: (e) =>
                  withBusyButton(
                    e.currentTarget,
                    "Wird aktualisiert …",
                    async () => {
                      await loadEnergyView();
                      toast("Energiedaten aktualisiert.", "success");
                    },
                    { okLabel: "Aktuell", flashMs: 1200 },
                  ),
              },
              svgIcon("refresh", 15),
              "Aktualisieren",
            ),
          ),
        ),
        h(
          "div",
          { class: "kpi-grid" },
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "Aktive Leistung gesamt"), h("span", { class: "kpi-value" }, `${totalPower.toFixed(1)} W`)),
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "Gesamtenergie"), h("span", { class: "kpi-value" }, `${totalKwh.toFixed(3)} kWh`)),
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "Geschätzte Kosten"), h("span", { class: "kpi-value" }, `${estCost.toFixed(2)} ${currency}`), h("span", { class: "small muted" }, `${pricePerKwh.toFixed(3)} ${currency}/kWh`)),
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "CO₂-Schätzung"), h("span", { class: "kpi-value" }, `${estCo2Kg.toFixed(2)} kg`), h("span", { class: "small muted" }, `${co2GPerKwh} g/kWh`)),
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "Netzspannung"), h("span", { class: "kpi-value" }, meters.length ? `${avgVolt.toFixed(1)} V` : "–")),
          h("div", { class: "kpi-card" }, h("span", { class: "kpi-label" }, "Zähler"), h("span", { class: "kpi-value" }, String(meters.length))),
        ),
        goalPct !== null
          ? h(
              "section",
              { class: "panel", style: "margin-top:12px" },
              h("div", { class: "inline", style: "justify-content:space-between;align-items:center" },
                h("strong", {}, "Monatsziel"),
                h("span", { class: goalPct >= 95 ? "meta-warn" : goalPct >= 75 ? "meta-amber" : "meta-ok" },
                  svgIcon(goalPct >= 95 ? "warn" : "check", 14),
                  `${totalKwh.toFixed(2)} / ${monthlyGoal.toFixed(0)} kWh (${goalPct} %)`,
                ),
              ),
              h("div", { class: `sys-bar ${goalPct >= 95 ? "is-err" : goalPct >= 75 ? "is-warn" : "is-ok"}`, style: "margin-top:8px" },
                h("span", { style: `width:${goalPct}%` }),
              ),
            )
          : null,
        renderSvgLineChart(pts, { title: "Leistungsverlauf (Watt)", unit: "W", emptyText: "Noch keine Stromzähler-Messdaten aufgezeichnet." }),
        meters.length
          ? h(
              "section",
              { class: "panel", style: "margin-top:16px" },
              h("h2", {}, "Stromzähler & Messstellen"),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Name"), h("th", {}, "Status"), h("th", {}, "Leistung"), h("th", {}, "Spannung"), h("th", {}, "Strom"), h("th", {}, "Energie")),
                  meters.map((m) =>
                    h(
                      "tr",
                      {},
                      h("td", {}, m.name),
                      h("td", {}, m.online ? "Online" : "Offline"),
                      h("td", { class: "mono" }, `${Number(m.state?.power_w ?? 0).toFixed(1)} W`),
                      h("td", { class: "mono" }, `${Number(m.state?.voltage_v ?? 0).toFixed(1)} V`),
                      h("td", { class: "mono" }, `${Number(m.state?.current_a ?? 0).toFixed(2)} A`),
                      h("td", { class: "mono" }, `${Number(m.state?.energy_kwh ?? 0).toFixed(3)} kWh`),
                    ),
                  ),
                ),
              ),
            )
          : null,
        isAdmin
          ? h(
              "section",
              { class: "panel", style: "margin-top:16px" },
              h("h2", {}, "Tarif, CO₂-Faktor & Monatsziel"),
              h(
                "form",
                {
                  style: "display:grid;gap:10px",
                  onsubmit: async (e) => {
                    e.preventDefault();
                    const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                    await withBusyButton(submitBtn, "Speichert …", async () => {
                      await api("/api/admin/energy/config", "PUT", {
                        price_per_kwh: Number(priceIn.value),
                        currency: curIn.value.trim().toUpperCase() || "EUR",
                        co2_g_per_kwh: Number(co2In.value),
                        monthly_goal_kwh: Number(goalIn.value),
                      });
                      toast("Energietarif gespeichert.", "success");
                      await loadEnergyView();
                    });
                  },
                },
                h("div", { class: "cfg-grid" },
                  field("Strompreis pro kWh", priceIn),
                  field("Währung", curIn),
                  field("CO₂-Faktor (g/kWh)", co2In),
                  field("Monatsziel (kWh, 0 = aus)", goalIn),
                ),
                h("div", { class: "btns" }, h("button", { type: "submit", class: "primary" }, "Tarif speichern")),
              ),
            )
          : null,
      );
      ctx.renderOptionsDock();
    });

    // --- Admin Extra Tabs ---
    async function renderAdminMqtt(body) {
      const [cfg, disc] = await Promise.all([api("/api/admin/mqtt"), api("/api/mqtt/discovered")]);
      const enabledChk = h("input", { type: "checkbox", checked: Boolean(cfg.enabled) });
      const brokerIn = h("input", { class: "mono", value: cfg.broker_url || "", placeholder: "mqtt://192.168.1.10:1883 oder mqtts://..." });
      const userIn = h("input", { value: cfg.username || "", placeholder: "MQTT-Benutzer" });
      const passIn = h("input", { type: "password", placeholder: cfg.has_password ? "Gespeichert (leer lassen zum Behalten)" : "MQTT-Passwort" });
      const tlsChk = h("input", { type: "checkbox", checked: Boolean(cfg.tls_insecure) });
      const prefixIn = h("input", { class: "mono", value: cfg.discovery_prefix || "homeassistant" });
      const baseIn = h("input", { class: "mono", value: cfg.base_topic || "smarthome" });

      setChildren(
        body,
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "MQTT Broker & Home-Assistant Discovery"),
          h(
            "div",
            { class: "card-meta-line", style: "margin-bottom:10px" },
            h("span", { class: cfg.connected ? "meta-ok" : "meta-warn" }, cfg.connected ? "Verbunden" : "Nicht verbunden"),
            cfg.last_error ? h("span", { class: "muted" }, `· ${cfg.last_error}`) : null,
          ),
          h(
            "form",
            {
              style: "display:grid;gap:12px",
              onsubmit: async (e) => {
                e.preventDefault();
                const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                await withBusyButton(submitBtn, "Speichert …", async () => {
                  await api("/api/admin/mqtt", "PUT", {
                    enabled: enabledChk.checked,
                    broker_url: brokerIn.value.trim(),
                    username: userIn.value.trim(),
                    password: passIn.value,
                    tls_insecure: tlsChk.checked,
                    discovery_prefix: prefixIn.value.trim() || "homeassistant",
                    base_topic: baseIn.value.trim() || "smarthome",
                  });
                  toast("MQTT-Konfiguration gespeichert.", "success");
                  await renderAdminMqtt(body);
                });
              },
            },
            h("label", { class: "check" }, enabledChk, "MQTT-Client aktivieren"),
            h("div", { class: "cfg-grid" }, field("Broker-URL", brokerIn), field("Benutzername", userIn), field("Passwort", passIn)),
            h("div", { class: "cfg-grid" }, field("HA Discovery-Präfix", prefixIn), field("Basis-Topic", baseIn)),
            h("label", { class: "check" }, tlsChk, "Selbstsignierte TLS-Zertifikate akzeptieren"),
            h("div", { class: "btns" }, h("button", { type: "submit", class: "primary" }, "MQTT speichern & verbinden")),
          ),
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, `Erkannte MQTT- / HA-Geräte (${(disc.devices || []).length})`),
          (disc.devices || []).length
            ? h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Name"), h("th", {}, "Komponente"), h("th", {}, "Command-Topic"), h("th", {}, "State-Topic")),
                  disc.devices.map((d) =>
                    h(
                      "tr",
                      {},
                      h("td", {}, d.name),
                      h("td", { class: "mono small" }, d.component),
                      h("td", { class: "mono small" }, d.command_topic || "–"),
                      h("td", { class: "mono small" }, d.state_topic || "–"),
                    ),
                  ),
                ),
              )
            : h("p", { class: "muted small" }, "Noch keine MQTT-Discovery-Meldungen empfangen."),
        ),
      );
    }

    async function renderAdminNotifications(body) {
      const [cfg, logsRes] = await Promise.all([api("/api/admin/notifications"), api("/api/admin/notifications/logs?limit=50")]);
      const pushChk = h("input", { type: "checkbox", checked: Boolean(cfg.push_enabled) });
      const vapidSubIn = h("input", { value: cfg.vapid_subject || "mailto:admin@smarthome.local" });
      const tgChk = h("input", { type: "checkbox", checked: Boolean(cfg.telegram_enabled) });
      const tgTokIn = h("input", { type: "password", placeholder: cfg.has_telegram_token ? "Token gespeichert (leer lassen zum Behalten)" : "Bot-Token" });
      const tgChatIn = h("input", { class: "mono", value: cfg.telegram_chat_id || "", placeholder: "Chat-ID" });
      const emChk = h("input", { type: "checkbox", checked: Boolean(cfg.email_enabled) });
      const smtpHostIn = h("input", { class: "mono", value: cfg.smtp_host || "", placeholder: "smtp.example.org" });
      const smtpPortIn = h("input", { type: "number", value: String(cfg.smtp_port || 587) });
      const smtpTlsChk = h("input", { type: "checkbox", checked: Boolean(cfg.smtp_secure) });
      const smtpUserIn = h("input", { value: cfg.smtp_user || "" });
      const smtpPassIn = h("input", { type: "password", placeholder: cfg.has_smtp_pass ? "Gespeichert (leer lassen zum Behalten)" : "SMTP-Passwort" });
      const smtpFromIn = h("input", { value: cfg.smtp_from || "" });
      const smtpToIn = h("input", { value: cfg.smtp_to || "" });

      setChildren(
        body,
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Benachrichtigungskanäle (Web Push, Telegram, E-Mail)"),
          h(
            "form",
            {
              style: "display:grid;gap:14px",
              onsubmit: async (e) => {
                e.preventDefault();
                const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                await withBusyButton(submitBtn, "Speichert …", async () => {
                  await api("/api/admin/notifications", "PUT", {
                    push_enabled: pushChk.checked,
                    vapid_subject: vapidSubIn.value.trim(),
                    telegram_enabled: tgChk.checked,
                    telegram_bot_token: tgTokIn.value,
                    telegram_chat_id: tgChatIn.value.trim(),
                    email_enabled: emChk.checked,
                    smtp_host: smtpHostIn.value.trim(),
                    smtp_port: Number(smtpPortIn.value || 587),
                    smtp_secure: smtpTlsChk.checked,
                    smtp_user: smtpUserIn.value.trim(),
                    smtp_pass: smtpPassIn.value,
                    smtp_from: smtpFromIn.value.trim(),
                    smtp_to: smtpToIn.value.trim(),
                  });
                  toast("Benachrichtigungseinstellungen gespeichert.", "success");
                  await renderAdminNotifications(body);
                });
              },
            },
            h("div", { class: "cfg-section" }, h("h3", {}, "Web Push (VAPID)"), h("label", { class: "check" }, pushChk, "Web Push aktivieren"), field("VAPID Subject", vapidSubIn), h("button", { type: "button", class: "sm", onclick: () => ctx.enableWebPushOnThisBrowser() }, svgIcon("bell", 14), "Dieses Gerät für Push-Meldungen registrieren")),
            h("div", { class: "cfg-section" }, h("h3", {}, "Telegram Bot API"), h("label", { class: "check" }, tgChk, "Telegram aktivieren"), h("div", { class: "cfg-grid" }, field("Bot-Token", tgTokIn), field("Chat-ID", tgChatIn))),
            h(
              "div",
              { class: "cfg-section" },
              h("h3", {}, "SMTP E-Mail"),
              h("label", { class: "check" }, emChk, "E-Mail-Versand aktivieren"),
              h("div", { class: "cfg-grid" }, field("SMTP Host", smtpHostIn), field("Port", smtpPortIn), field("Benutzer", smtpUserIn), field("Passwort", smtpPassIn), field("Absender", smtpFromIn), field("Empfänger", smtpToIn)),
              h("label", { class: "check" }, smtpTlsChk, "Direktes TLS (Port 465)"),
            ),
            h(
              "div",
              { class: "btns" },
              h("button", { type: "submit", class: "primary" }, "Speichern"),
              h(
                "button",
                {
                  type: "button",
                  onclick: (e) =>
                    withBusyButton(
                      e.currentTarget,
                      "Wird gesendet …",
                      async () => {
                        const r = await api("/api/admin/notifications/test", "POST", { channel: "all" });
                        toast(r.ok ? "Testbenachrichtigung gesendet." : "Mindestens ein Kanal schlug fehl.", r.ok ? "success" : "warn");
                        await renderAdminNotifications(body);
                      },
                      { okLabel: "Gesendet", flashMs: 1400 },
                    ),
                },
                "Testnachricht senden",
              ),
            ),
          ),
        ),
        (logsRes.logs || []).length
          ? h(
              "section",
              { class: "panel" },
              h("h2", {}, "Versandprotokoll"),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Zeit"), h("th", {}, "Kanal"), h("th", {}, "Titel"), h("th", {}, "Status")),
                  logsRes.logs.slice(0, 25).map((l) =>
                    h("tr", {}, h("td", { class: "mono small" }, String(l.sent_at || "").slice(0, 19)), h("td", { class: "mono small" }, l.channel), h("td", {}, l.title), h("td", {}, l.ok ? "OK" : l.error || "Fehler")),
                  ),
                ),
              ),
            )
          : null,
      );
    }

    async function renderAdminOta(body) {
      const [relRes, jobRes] = await Promise.all([api("/api/admin/ota/releases"), api("/api/admin/ota/jobs")]);
      const verIn = h("input", { placeholder: "2.1.0", required: true });
      const chipIn = h("input", { value: "ESP32", required: true });
      const notesIn = h("input", { placeholder: "Änderungshinweise (optional)" });
      const fileIn = h("input", { type: "file", accept: ".bin", required: true });

      setChildren(
        body,
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "OTA Firmware-Releases (.bin + SHA-256)"),
          h(
            "form",
            {
              style: "display:grid;gap:12px;margin-bottom:14px",
              onsubmit: async (e) => {
                e.preventDefault();
                const file = fileIn.files?.[0];
                if (!file) return;
                const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                await withBusyButton(submitBtn, "Lädt hoch …", async () => {
                  const buf = await file.arrayBuffer();
                  const bytes = new Uint8Array(buf);
                  let binStr = "";
                  for (let i = 0; i < bytes.length; i++) binStr += String.fromCharCode(bytes[i]);
                  await api("/api/admin/ota/releases", "POST", {
                    version: verIn.value.trim(),
                    chip: chipIn.value.trim(),
                    filename: file.name,
                    binary_base64: btoa(binStr),
                    release_notes: notesIn.value.trim() || null,
                  });
                  toast("OTA-Release hochgeladen.", "success");
                  await renderAdminOta(body);
                });
              },
            },
            h("div", { class: "cfg-grid" }, field("Version", verIn), field("Ziel-Chip (z. B. ESP32 / ESP8266)", chipIn), field("Release Notes", notesIn), field("Binärdatei (.bin)", fileIn)),
            h("button", { type: "submit", class: "primary" }, svgIcon("upload", 15), "Release hochladen"),
          ),
          (relRes.releases || []).length
            ? h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Version"), h("th", {}, "Chip"), h("th", {}, "Datei"), h("th", {}, "SHA-256"), h("th", {}, "Aktion")),
                  relRes.releases.map((r) =>
                    h(
                      "tr",
                      {},
                      h("td", { class: "mono" }, r.version),
                      h("td", {}, r.chip),
                      h("td", { class: "mono small" }, `${r.filename} (${Math.round((r.size_bytes || 0) / 1024)} KB)`),
                      h("td", { class: "mono small" }, String(r.sha256 || "").slice(0, 16) + "…"),
                      h(
                        "td",
                        {},
                        h(
                          "button",
                          {
                            type: "button",
                            class: "sm danger",
                            onclick: (e) =>
                              withBusyButton(e.currentTarget, "Löscht …", async () => {
                                await api(`/api/admin/ota/releases/${r.id}`, "DELETE");
                                toast("OTA-Release gelöscht.", "success");
                                await renderAdminOta(body);
                              }),
                          },
                          "Löschen",
                        ),
                      ),
                    ),
                  ),
                ),
              )
            : h("p", { class: "muted small" }, "Noch keine OTA-Releases hochgeladen."),
        ),
        (jobRes.jobs || []).length
          ? h(
              "section",
              { class: "panel" },
              h("h2", {}, "OTA-Verteilungsaufträge"),
              h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  {},
                  h("tr", {}, h("th", {}, "Job"), h("th", {}, "Gerät"), h("th", {}, "Status"), h("th", {}, "Fortschritt")),
                  jobRes.jobs.map((j) =>
                    h("tr", {}, h("td", { class: "mono" }, `#${j.id}`), h("td", {}, `Gerät #${j.device_id}`), h("td", {}, j.status), h("td", { class: "mono" }, `${j.progress}%`)),
                  ),
                ),
              ),
            )
          : null,
      );
    }

    async function renderAdminSecurity(body) {
      const [auditRes, wifiCfg] = await Promise.all([
        api("/api/admin/audit-logs?limit=60"),
        api("/api/admin/settings/wifi").catch(() => ({ configured: false })),
      ]);
      const restoreFileIn = h("input", { type: "file", accept: ".json,application/json" });
      const ssidIn = h("input", { value: wifiCfg.ssid || "", placeholder: "WLAN SSID" });
      const wifiPwIn = h("input", { type: "password", placeholder: wifiCfg.configured ? "Verschlüsselt gespeichert (leer zum Behalten)" : "WLAN-Passwort" });

      setChildren(
        body,
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "WLAN-Zugangsdaten (AES-256-GCM verschlüsselt)"),
          h(
            "form",
            {
              class: "inline",
              onsubmit: async (e) => {
                e.preventDefault();
                const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                await withBusyButton(submitBtn, "Speichert …", async () => {
                  await api("/api/admin/settings/wifi", "PUT", { ssid: ssidIn.value.trim(), password: wifiPwIn.value });
                  toast("WLAN-Zugangsdaten verschlüsselt gespeichert.", "success");
                  await renderAdminSecurity(body);
                });
              },
            },
            field("SSID", ssidIn),
            field("WLAN-Passwort", wifiPwIn),
            h("button", { type: "submit", class: "primary" }, "Speichern"),
          ),
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Backup & Wiederherstellung"),
          h("p", { class: "muted small" }, "Exportiert Konfiguration, Geräte, Gruppen, Bündel, Automationen und Szenen mit SHA-256-Prüfsumme."),
          h(
            "div",
            { class: "btns", style: "margin-bottom:12px" },
            h("a", { class: "btn-link primary", href: "/api/admin/backup", download: "" }, svgIcon("download", 15), "Backup herunterladen (.json)"),
          ),
          h(
            "form",
            {
              class: "inline",
              onsubmit: async (e) => {
                e.preventDefault();
                const file = restoreFileIn.files?.[0];
                if (!file) return;
                const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
                const ok = await confirmDialog("Backup wiederherstellen?", "Aktuelle Einstellungen, Geräte und Regeln werden durch das Backup ersetzt.", "Wiederherstellen", true);
                if (!ok) return;
                await withBusyButton(submitBtn, "Stellt wieder her …", async () => {
                  const parsed = JSON.parse(await file.text());
                  await api("/api/admin/restore", "POST", parsed);
                  toast("Backup erfolgreich wiederhergestellt.", "success");
                  await renderAdminSecurity(body);
                });
              },
            },
            field("Backup-Datei (.json)", restoreFileIn),
            h("button", { type: "submit" }, svgIcon("upload", 15), "Backup einspielen"),
          ),
        ),
        h(
          "section",
          { class: "panel" },
          h("h2", {}, "Sicherheits-Audit-Log"),
          h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Zeit"), h("th", {}, "Benutzer"), h("th", {}, "Aktion"), h("th", {}, "Ziel")),
              (auditRes.logs || []).map((a) =>
                h("tr", {}, h("td", { class: "mono small" }, String(a.ts || a.created_at || "").slice(0, 19).replace("T", " ")), h("td", {}, a.username || "–"), h("td", { class: "mono small" }, a.action), h("td", { class: "mono small" }, a.target_id ? `${a.target_type}:${a.target_id}` : "–")),
              ),
            ),
          ),
        ),
      );
    }

    // --- Third-Party Smart-Home Integrations Modal ---
    async function openIntegrationsWizard(groups, onImported) {
      const dlg = $("#dlg");
      dlg.className = "dlg-wide";
      const catRes = await api("/api/integrations/catalog");
      const catalog = catRes.catalog || [];
      let selected = catalog[0];
      let probeRes = null;
      let zigbeeScan = null;

      const body = h("div", { style: "display:grid;gap:14px" });
      const msgCenter = ctx.createModalMessageCenter();
      msgCenter.bindAsActiveSink();

      function renderWizard() {
        const ecoSel = sel(catalog.map((c) => [c.id, `${c.name} (${c.manufacturer})`]), selected?.id, (id) => {
          selected = catalog.find((c) => c.id === id) || catalog[0];
          probeRes = null;
          renderWizard();
        });
        const hostIn = h("input", { class: "mono", value: probeRes?.endpoint || "", placeholder: selected?.connection_type === "mqtt" ? "zigbee2mqtt/wohnzimmer oder cmnd/tasmota/POWER" : "http://192.168.1.80" });
        const nameIn = h("input", { value: probeRes?.name || selected?.name || "", maxlength: 60, required: true });
        const grpSel = sel(groups.map((g) => [g.id, g.name]), groups[0]?.id || 1, () => {});

        setChildren(
          body,
          h("div", { class: "dlg-head" }, h("h2", {}, "Drittanbieter-Gerät verbinden"), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          msgCenter.el,
          field("Plattform / Gerätetyp", ecoSel),
          selected ? h("div", { class: "notice-box" }, selected.description) : null,
          h("div", { class: "cfg-grid" }, field(selected?.connection_type === "mqtt" ? "MQTT-Topic" : "IP-Adresse / URL", hostIn), field("Gerätename", nameIn), field("Gruppe", grpSel)),
          h(
            "div",
            { class: "btns" },
            selected?.connection_type !== "mqtt"
              ? h(
                  "button",
                  {
                    type: "button",
                    onclick: act(async () => {
                      probeRes = await api("/api/admin/integrations/probe", "POST", { ecosystem: selected.ecosystem, target: hostIn.value.trim() });
                      msgCenter.add("success", `Gerät erkannt: ${probeRes.name} (${probeRes.model || selected.ecosystem})`);
                      renderWizard();
                    }),
                  },
                  "Gerät abfragen (HTTP Probe)",
                )
              : h(
                  "button",
                  {
                    type: "button",
                    onclick: act(async () => {
                      zigbeeScan = await api("/api/admin/integrations/zigbee/scan", "POST");
                      const dongles = zigbeeScan.coordinators || [];
                      msgCenter.add("info", `${dongles.length} USB-Zigbee-Dongle(s), ${(zigbeeScan.mqtt_discovered || []).length} MQTT-Discovery-Geräte gefunden.`);
                      renderWizard();
                    }),
                  },
                  "Zigbee / MQTT scannen",
                ),
            h(
              "button",
              {
                type: "button",
                class: "primary",
                onclick: act(async () => {
                  await api("/api/admin/integrations/import", "POST", {
                    name: nameIn.value.trim(),
                    ecosystem: selected.ecosystem,
                    connection_type: selected.connection_type,
                    address: hostIn.value.trim(),
                    bundle_type: probeRes?.bundle_type || selected.bundle_type,
                    manufacturer: probeRes?.manufacturer || selected.manufacturer,
                    model: probeRes?.model || selected.model,
                    mac: probeRes?.mac,
                    group_id: Number(grpSel.value),
                  });
                  dlg.close();
                  toast(`„${nameIn.value.trim()}“ integriert.`);
                  await onImported();
                }),
              },
              "Gerät importieren",
            ),
          ),
          zigbeeScan && (zigbeeScan.coordinators || []).length
            ? h("div", { class: "notice-box" }, "Erkannte Zigbee-USB-Koordinatoren: " + zigbeeScan.coordinators.map((c) => `${c.port} (${c.label})`).join(", "))
            : null,
        );
      }

      setChildren(dlg, body);
      renderWizard();
      dlg.showModal();
    }

    // --- Firmware Download & OTA Modal for MCU ---
    async function openFirmwareModal(dev) {
      const dlg = $("#dlg");
      dlg.className = "dlg-wide";
      const [fw, relRes] = await Promise.all([
        api(`/api/admin/devices/${dev.id}/firmware`),
        api("/api/admin/ota/releases").catch(() => ({ releases: [] })),
      ]);
      const matchingReleases = (relRes.releases || []).filter((r) => !dev.chip || r.chip.toUpperCase() === dev.chip.toUpperCase() || r.board_id === dev.board_id);
      const relSel = matchingReleases.length ? sel(matchingReleases.map((r) => [r.id, `${r.version} (${r.filename})`]), matchingReleases[0].id, () => {}) : null;

      function downloadText(filename, content) {
        const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }

      const sketchCode = fw.code || fw.ino || "";
      const sketchFile = fw.filename || `${dev.name.replace(/\W+/g, "_")}.ino`;
      const boardLabel = fw.platformio_board || fw.board_id || dev.board_id || "";
      const fwVer = fw.firmware_version || "2.0.0";
      const wsInfo = fw.ws_url ? ` · Ziel: ${fw.ws_url}` : "";

      setChildren(
        dlg,
        h(
          "div",
          { style: "display:grid;gap:14px" },
          h("div", { class: "dlg-head" }, h("h2", {}, `Firmware & OTA: ${dev.name}`), h("button", { type: "button", class: "ghost sm", "aria-label": "Dialog schließen", onclick: () => dlg.close() }, svgIcon("close", 18))),
          h("div", { class: "notice-box" }, `Board: ${dev.model} (${boardLabel}) · Firmware-Version: ${fwVer}${wsInfo} · Protokolle: WS + MQTT + OTA + Sensor-Treiber`),
          h(
            "div",
            { class: "btns" },
            h("button", { type: "button", class: "primary", onclick: () => downloadText(sketchFile, sketchCode) }, svgIcon("download", 15), "Sketch (.ino) herunterladen"),
            h("button", { type: "button", onclick: () => downloadText("platformio.ini", fw.platformio_ini || "") }, svgIcon("download", 15), "platformio.ini herunterladen"),
          ),
          h("details", { class: "cfg-section" }, h("summary", { style: "cursor:pointer;font-weight:600" }, "Quellcode-Vorschau (.ino)"), h("pre", { class: "modal-tech-pre", style: "max-height:240px;overflow:auto" }, sketchCode)),
          relSel
            ? h(
                "div",
                { class: "cfg-section" },
                h("h3", {}, "OTA-Update auf Gerät verteilen"),
                field("Verfügbares Release", relSel),
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary sm",
                    onclick: act(async () => {
                      const r = await api(`/api/admin/devices/${dev.id}/ota`, "POST", { release_id: Number(relSel.value) });
                      toast(r.dispatched_ws ? "OTA-Befehl direkt per WebSocket gesendet." : "OTA-Auftrag vorgemerkt (Gerät fragt beim Check nach).");
                    }),
                  },
                  "OTA jetzt starten",
                ),
              )
            : h("p", { class: "small muted" }, "Für diesen Chip sind noch keine OTA-.bin-Releases unter Verwaltung → Firmware & OTA hochgeladen."),
        ),
      );
      dlg.showModal();
    }

    return {
      renderSvgLineChart,
      openSensorHistoryModal,
      loadFavoritesView,
      loadScenesView,
      loadAutomationsView,
      loadEnergyView,
      renderAdminMqtt,
      renderAdminNotifications,
      renderAdminOta,
      renderAdminSecurity,
      openIntegrationsWizard,
      openFirmwareModal,
    };
  };
})();
