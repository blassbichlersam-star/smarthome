(function () {
  "use strict";

  async function renderModulesSettingsPanel(body, ctx) {
    const { h, setChildren, api, svgIcon, toast, onModulesChanged } = ctx;
    let data = await api("/api/admin/modules");
    let weatherCfg = await api("/api/admin/weather").catch(() => ({ enabled: false, label: "", lat: "", lon: "", greeting: "", status_note: "" }));
    let localNet = await api("/api/network/local-info").catch(() => null);

    async function saveToggle(modId, enabled) {
      try {
        const res = await api("/api/admin/modules", "PUT", { modules: { [modId]: enabled } });
        data = { categories: res.categories, modules: res.modules, state: res.state };
        const notes = [];
        if (res.auto_enabled?.length) notes.push(`Abhängigkeit aktiviert: ${res.auto_enabled.join(", ")}`);
        if (res.auto_disabled?.length) notes.push(`Abhängige Module pausiert: ${res.auto_disabled.join(", ")}`);
        toast(notes.length ? notes.join(" · ") : "Moduleinstellung gespeichert.", "success");
        onModulesChanged?.(res.state);
        paint();
      } catch (err) {
        toast(err.message || "Fehler beim Speichern.", "error");
        paint();
      }
    }

    function paint() {
      const cats = data.categories || [];
      const mods = data.modules || [];

      const catSections = cats.map((cat) => {
        const items = mods.filter((m) => m.category === cat.id);
        return h(
          "section",
          { class: "panel mod-cat-panel" },
          h("h2", {}, cat.label),
          h(
            "div",
            { class: "mod-list" },
            items.map((m) => {
              const reqNames = (m.requires || []).map((rid) => mods.find((x) => x.id === rid)?.label || rid);
              const depNames = (m.active_dependents || []).map((did) => mods.find((x) => x.id === did)?.label || did);
              return h(
                "label",
                { class: "mod-row" },
                h(
                  "div",
                  { class: "mod-info" },
                  h(
                    "div",
                    { class: "mod-title" },
                    h("strong", {}, m.label),
                    m.cloudOptional
                      ? h("span", { class: "small meta-info" }, "Cloud optional")
                      : h("span", { class: "small muted" }, "Lokal"),
                  ),
                  h("p", { class: "small muted", style: "margin:2px 0 0" }, m.description),
                  reqNames.length
                    ? h("div", { class: "small muted" }, `Benötigt: ${reqNames.join(", ")}`)
                    : null,
                  depNames.length
                    ? h("div", { class: "small meta-amber" }, `Wird genutzt von: ${depNames.join(", ")}`)
                    : null,
                  m.cloudNote
                    ? h("div", { class: "small muted" }, m.cloudNote)
                    : null,
                ),
                h("input", {
                  type: "checkbox",
                  class: "mod-toggle",
                  checked: Boolean(m.enabled),
                  onchange: (e) => saveToggle(m.id, e.target.checked),
                }),
              );
            }),
          ),
        );
      });

      const wEnabled = h("input", { type: "checkbox", checked: Boolean(weatherCfg.enabled) });
      const wLabel = h("input", { value: weatherCfg.label || "", placeholder: "z. B. Zuhause / München", maxlength: 60 });
      const wLat = h("input", { type: "number", step: "0.0001", value: weatherCfg.lat ?? "", placeholder: "48.1351" });
      const wLon = h("input", { type: "number", step: "0.0001", value: weatherCfg.lon ?? "", placeholder: "11.5820" });
      const wGreet = h("input", { value: weatherCfg.greeting || "", placeholder: "Optional: Eigene Begrüßung", maxlength: 120 });
      const wNote = h("input", { value: weatherCfg.status_note || "", placeholder: "Optional: Statusmeldung auf dem Dashboard", maxlength: 160 });

      const weatherForm = h(
        "form",
        {
          class: "panel",
          style: "display:grid;gap:12px",
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              weatherCfg = await api("/api/admin/weather", "PUT", {
                enabled: wEnabled.checked,
                label: wLabel.value.trim(),
                lat: wLat.value === "" ? null : Number(wLat.value),
                lon: wLon.value === "" ? null : Number(wLon.value),
                greeting: wGreet.value.trim(),
                status_note: wNote.value.trim(),
              });
              toast("Wetter- und Dashboard-Einstellungen gespeichert.", "success");
            } catch (err) {
              toast(err.message || "Ungültige Eingaben.", "error");
            }
          },
        },
        h("h2", {}, "Dashboard-Begrüßung & optionales Wetter"),
        h("p", { class: "small muted" }, "Das System benötigt keine Cloud oder öffentliche Domain. Wetterdaten (Open-Meteo) sind rein optional."),
        h("label", { class: "check" }, wEnabled, "Externen Wetterabruf aktivieren (optional)"),
        h("div", { class: "cfg-grid" },
          h("label", {}, "Standort-Name", wLabel),
          h("label", {}, "Breitengrad", wLat),
          h("label", {}, "Längengrad", wLon),
        ),
        h("div", { class: "cfg-grid" },
          h("label", {}, "Eigene Begrüßung", wGreet),
          h("label", {}, "Statusmeldung", wNote),
        ),
        h("div", { class: "btns" }, h("button", { type: "submit", class: "primary sm" }, "Speichern")),
      );

      const localCard = localNet
        ? h(
            "section",
            { class: "panel" },
            h("h2", {}, "Lokaler Betrieb (ohne Domain & Cloud)"),
            h("p", { class: "small muted" }, "Erreichbar im lokalen Netzwerk über folgende Adressen:"),
            h(
              "div",
              { class: "mod-url-list" },
              (localNet.suggested_urls || []).length
                ? localNet.suggested_urls.map((u) => h("code", { class: "mono small" }, u))
                : h("code", { class: "mono small" }, `http://${localNet.hostname}:${localNet.port}`),
            ),
            h("p", { class: "small muted", style: "margin-top:8px" }, `Hostname: ${localNet.hostname} · Cloud erforderlich: Nein`),
          )
        : null;

      setChildren(
        body,
        h(
          "div",
          { class: "notice-box" },
          svgIcon("info", 15),
          " Beim Deaktivieren eines Moduls werden keine Geräte, Szenen oder Automationen gelöscht. Deaktivierte Bereiche werden lediglich aus der Navigation ausgeblendet.",
        ),
        localCard,
        weatherForm,
        catSections,
      );
    }

    paint();
  }

  window.SHModulesSettings = { renderModulesSettingsPanel };
})();
