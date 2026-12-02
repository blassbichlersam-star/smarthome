let state = null;
let presetsList = [];

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
  return data;
}

function setFeedback(msg, isErr = false) {
  const el = $("connFeedback");
  el.textContent = msg;
  el.className = "feedback " + (isErr ? "err" : "ok");
}

function populateSelects() {
  if (!state) return;
  const bleSel = $("bleTemplate");
  if (!bleSel.options.length) {
    bleSel.innerHTML = state.ble_templates
      .map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`)
      .join("");
  }
  const boardSel = $("mcuBoard");
  if (!boardSel.options.length) {
    boardSel.innerHTML = state.mcu_boards
      .map((b) => `<option value="${esc(b.id)}">${esc(b.name)} (${esc(b.manufacturer)})</option>`)
      .join("");
    boardSel.onchange = updateMcuProtoOptions;
    updateMcuProtoOptions();
  }
}

function updateMcuProtoOptions() {
  if (!state) return;
  const b = state.mcu_boards.find((x) => x.id === $("mcuBoard").value);
  const allowed = (b?.supported_protocols || ["usb", "serial"]).filter((p) =>
    ["usb", "serial", "websocket", "wifi", "mqtt", "http"].includes(p),
  );
  $("mcuProto").innerHTML = allowed.map((p) => `<option value="${esc(p)}">${esc(p.toUpperCase())}</option>`).join("");
}

function renderStatusHeader() {
  const pill = $("connStatus");
  const link = $("openTestUiLink");
  const startBtn = $("startManagedBtn");
  const stopBtn = $("stopManagedBtn");

  if (document.activeElement !== $("targetUrl")) $("targetUrl").value = state.target_url || "";
  if (state.verified && state.health) {
    pill.textContent = `Verbunden: Test-Instanz (Port ${state.health.port}, ${state.health.devices} Geräte)`;
    pill.className = "status-pill ok";
    link.href = state.target_url;
    link.classList.remove("hidden");
  } else {
    pill.textContent = state.connection_error ? "Nicht verbunden" : "Getrennt";
    pill.className = "status-pill warn";
    link.classList.add("hidden");
  }

  if (state.managed_running) {
    startBtn.classList.add("hidden");
    stopBtn.classList.remove("hidden");
  } else {
    startBtn.classList.remove("hidden");
    stopBtn.classList.add("hidden");
  }
}

function renderBleDevices() {
  const box = $("bleList");
  const list = state?.ble_devices || [];
  if (!list.length) {
    box.innerHTML = `<p class="muted">Noch keine virtuellen BLE-Geräte angelegt.</p>`;
    return;
  }
  box.innerHTML = list
    .map((d) => {
      const svc = d.services?.[0];
      const ch = svc?.characteristics?.[0];
      const streamActive = Boolean(d.auto_stream?.enabled);
      return `
      <article class="sim-card" data-ble="${esc(d.address)}">
        <div class="sim-card-head">
          <div>
            <div class="sim-title">${esc(d.name)}</div>
            <div class="sim-meta">${esc(d.address)} · ${esc(d.manufacturer)} · RSSI ${d.rssi} dBm · Status: ${d.connected ? d.fault_mode : "disconnected"}</div>
          </div>
          <div class="row-actions">
            <button class="btn small" data-ble-toggle="${esc(d.address)}">${d.connected ? "Trennen" : "Verbinden"}</button>
            <button class="btn small danger" data-ble-del="${esc(d.address)}">Entfernen</button>
          </div>
        </div>
        <div class="sim-controls">
          <label style="min-width:130px">
            <span>RSSI</span>
            <input type="range" min="-95" max="-25" value="${d.rssi}" data-ble-rssi="${esc(d.address)}" />
          </label>
          <label>
            <span>Fehler-Simulation</span>
            <select data-ble-fault="${esc(d.address)}">
              <option value="none"${d.fault_mode === "none" ? " selected" : ""}>Normal</option>
              <option value="disconnect"${d.fault_mode === "disconnect" ? " selected" : ""}>Verbindungsabbruch</option>
              <option value="timeout"${d.fault_mode === "timeout" ? " selected" : ""}>Timeout</option>
              <option value="corrupt"${d.fault_mode === "corrupt" ? " selected" : ""}>Fehlerhafte Daten</option>
            </select>
          </label>
          <label>
            <span>Wert senden (${esc(ch?.data_format || "utf8")})</span>
            <input data-ble-val="${esc(d.address)}" placeholder="z. B. 2250 oder OK" />
          </label>
          <button class="btn small primary" data-ble-send="${esc(d.address)}">Senden</button>
          <button class="btn small ${streamActive ? "warn" : ""}" data-ble-stream="${esc(d.address)}">${streamActive ? "Stream stoppen" : "Auto-Stream"}</button>
        </div>
        <div class="sim-meta">
          GATT: ${(d.services || []).map((s) => `${s.label || s.uuid} (${(s.characteristics || []).map((c) => `${c.uuid.slice(0, 8)}[${c.data_format}]`).join(", ")})`).join(" | ")}
        </div>
      </article>`;
    })
    .join("");

  box.querySelectorAll("[data-ble-toggle]").forEach((btn) => {
    btn.onclick = async () => {
      const addr = btn.dataset.bleToggle;
      const d = list.find((x) => x.address === addr);
      await api(`/api/sim/ble/${encodeURIComponent(addr)}`, {
        method: "PATCH",
        body: JSON.stringify({ connected: !d.connected }),
      });
      await refresh();
    };
  });
  box.querySelectorAll("[data-ble-del]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/ble/${encodeURIComponent(btn.dataset.bleDel)}`, { method: "DELETE" });
      await refresh();
    };
  });
  box.querySelectorAll("[data-ble-rssi]").forEach((inp) => {
    inp.onchange = async () => {
      await api(`/api/sim/ble/${encodeURIComponent(inp.dataset.bleRssi)}`, {
        method: "PATCH",
        body: JSON.stringify({ rssi: Number(inp.value) }),
      });
      await refresh();
    };
  });
  box.querySelectorAll("[data-ble-fault]").forEach((sel) => {
    sel.onchange = async () => {
      await api(`/api/sim/ble/${encodeURIComponent(sel.dataset.bleFault)}`, {
        method: "PATCH",
        body: JSON.stringify({ fault_mode: sel.value }),
      });
      await refresh();
    };
  });
  box.querySelectorAll("[data-ble-send]").forEach((btn) => {
    btn.onclick = async () => {
      const addr = btn.dataset.bleSend;
      const val = box.querySelector(`[data-ble-val="${CSS.escape(addr)}"]`).value;
      try {
        await api(`/api/sim/ble/${encodeURIComponent(addr)}/notify`, {
          method: "POST",
          body: JSON.stringify({ value: val }),
        });
        await refresh();
      } catch (err) {
        setFeedback(err.message, true);
      }
    };
  });
  box.querySelectorAll("[data-ble-stream]").forEach((btn) => {
    btn.onclick = async () => {
      const addr = btn.dataset.bleStream;
      const d = list.find((x) => x.address === addr);
      await api(`/api/sim/ble/${encodeURIComponent(addr)}/stream`, {
        method: "POST",
        body: JSON.stringify({ enabled: !d.auto_stream?.enabled, interval_ms: 2500, min: 19, max: 25 }),
      });
      await refresh();
    };
  });
}

function renderMcuDevices() {
  const box = $("mcuList");
  const list = state?.mcu_devices || [];
  if (!list.length) {
    box.innerHTML = `<p class="muted">Noch keine virtuellen Microcontroller angelegt.</p>`;
    return;
  }
  box.innerHTML = list
    .map((m) => {
      const pinsHtml = Object.entries(m.pin_states || {})
        .map(([p, v]) => `<span class="pin-chip">GPIO ${p} = ${v}</span>`)
        .join("");
      return `
      <article class="sim-card" data-mcu="${esc(m.id)}">
        <div class="sim-card-head">
          <div>
            <div class="sim-title">${esc(m.name)}</div>
            <div class="sim-meta">${esc(m.board_id)} · ${esc(m.connection_type.toUpperCase())} ${esc(m.address)} · MAC ${esc(m.mac)}</div>
            <div class="sim-meta">Protokolle: ${esc(m.supported_protocols.join(", "))}</div>
          </div>
          <div class="row-actions">
            <span class="status-pill ${m.ws_connected || m.online ? "ok" : "warn"}">${m.ws_connected ? "WS Aktiv" : m.online ? "Bereit" : "Offline"}</span>
            <button class="btn small danger" data-mcu-del="${esc(m.id)}">Entfernen</button>
          </div>
        </div>
        <div class="sim-controls">
          <input data-mcu-did="${esc(m.id)}" placeholder="SmartHome Device-ID" value="${esc(m.smarthome_device_id || "")}" style="width:130px" />
          <input data-mcu-tok="${esc(m.id)}" placeholder="Device-Token (id.secret)" value="${esc(m.device_token || "")}" style="flex:1;min-width:170px" />
          ${
            m.ws_connected
              ? `<button class="btn small warn" data-mcu-ws-disc="${esc(m.id)}">WS Trennen</button>`
              : `<button class="btn small primary" data-mcu-ws-conn="${esc(m.id)}">WS Verbinden</button>`
          }
        </div>
        <div class="sim-controls">
          <input data-mcu-pin="${esc(m.id)}" type="number" placeholder="Pin" value="4" style="width:74px" />
          <input data-mcu-val="${esc(m.id)}" placeholder="Sensor-/Tasterwert" value="23.4" style="width:130px" />
          <button class="btn small" data-mcu-evt="${esc(m.id)}">Pin-Event senden</button>
          <button class="btn small warn" data-mcu-off="${esc(m.id)}">Offline simulieren</button>
          <button class="btn small" data-mcu-on="${esc(m.id)}">Online setzen</button>
        </div>
        ${pinsHtml ? `<div class="pin-grid">${pinsHtml}</div>` : ""}
      </article>`;
    })
    .join("");

  box.querySelectorAll("[data-mcu-del]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/mcu/${encodeURIComponent(btn.dataset.mcuDel)}`, { method: "DELETE" });
      await refresh();
    };
  });
  box.querySelectorAll("[data-mcu-ws-conn]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.mcuWsConn;
      const did = box.querySelector(`[data-mcu-did="${CSS.escape(id)}"]`).value;
      const tok = box.querySelector(`[data-mcu-tok="${CSS.escape(id)}"]`).value;
      try {
        await api(`/api/sim/mcu/${encodeURIComponent(id)}/ws/connect`, {
          method: "POST",
          body: JSON.stringify({ device_id: did ? Number(did) : undefined, token: tok }),
        });
        await refresh();
      } catch (err) {
        setFeedback(err.message, true);
      }
    };
  });
  box.querySelectorAll("[data-mcu-ws-disc]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/mcu/${encodeURIComponent(btn.dataset.mcuWsDisc)}/ws/disconnect`, { method: "POST" });
      await refresh();
    };
  });
  box.querySelectorAll("[data-mcu-evt]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.mcuEvt;
      const pin = Number(box.querySelector(`[data-mcu-pin="${CSS.escape(id)}"]`).value);
      const raw = box.querySelector(`[data-mcu-val="${CSS.escape(id)}"]`).value;
      const val = raw === "true" ? true : raw === "false" ? false : Number.isNaN(Number(raw)) ? raw : Number(raw);
      try {
        await api(`/api/sim/mcu/${encodeURIComponent(id)}/event`, {
          method: "POST",
          body: JSON.stringify({ pin, value: val }),
        });
        await refresh();
      } catch (err) {
        setFeedback(err.message, true);
      }
    };
  });
  box.querySelectorAll("[data-mcu-off]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/mcu/${encodeURIComponent(btn.dataset.mcuOff)}/fault`, {
        method: "POST",
        body: JSON.stringify({ online: false, error_message: "Simulierter Verbindungsabbruch" }),
      });
      await refresh();
    };
  });
  box.querySelectorAll("[data-mcu-on]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/mcu/${encodeURIComponent(btn.dataset.mcuOn)}/fault`, {
        method: "POST",
        body: JSON.stringify({ online: true }),
      });
      await refresh();
    };
  });
}

function renderPresets() {
  const box = $("presetList");
  if (!presetsList.length) {
    box.innerHTML = `<p class="muted">Keine Presets gespeichert.</p>`;
    return;
  }
  box.innerHTML = presetsList
    .map(
      (p) => `
    <div class="preset-item">
      <div>
        <div class="sim-title">${esc(p.name)} ${p.builtin ? '<span class="muted">(Standard)</span>' : ""}</div>
        <div class="muted">${esc(p.description || "")} · ${p.bleDevices.length} BLE, ${p.mcuDevices.length} MCU</div>
      </div>
      <div class="row-actions">
        <button class="btn small primary" data-preset-load="${esc(p.id)}">Laden</button>
        ${!p.builtin ? `<button class="btn small danger" data-preset-del="${esc(p.id)}">Löschen</button>` : ""}
      </div>
    </div>`,
    )
    .join("");

  box.querySelectorAll("[data-preset-load]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/presets/${encodeURIComponent(btn.dataset.presetLoad)}/load`, { method: "POST" });
      await refresh();
    };
  });
  box.querySelectorAll("[data-preset-del]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/sim/presets/${encodeURIComponent(btn.dataset.presetDel)}`, { method: "DELETE" });
      await refresh();
    };
  });
}

function renderLogs() {
  $("bleWriteLog").innerHTML =
    (state.ble_writes || [])
      .map((w) => `<div class="log-row">[${esc(w.at.slice(11, 19))}] <b>${esc(w.address)}</b> ${esc(w.charUuid.slice(0, 8))} &larr; <code>${esc(w.hex)}</code></div>`)
      .join("") || '<span class="muted">Noch keine GATT-Schreibzugriffe.</span>';

  $("simLog").innerHTML =
    (state.logs || [])
      .map((l) => `<div class="log-row">[${esc(l.at.slice(11, 19))}] <b>${esc(l.source)}</b> ${esc(l.message)}</div>`)
      .join("") || '<span class="muted">Keine Ereignisse.</span>';
}

async function refresh() {
  const [st, pr] = await Promise.all([api("/api/sim/status"), api("/api/sim/presets")]);
  state = st;
  presetsList = pr;
  populateSelects();
  renderStatusHeader();
  renderBleDevices();
  renderMcuDevices();
  renderPresets();
  renderLogs();
}

$("refreshBtn").onclick = () => refresh().catch((e) => setFeedback(e.message, true));

$("targetForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/sim/target", {
      method: "POST",
      body: JSON.stringify({ target_url: $("targetUrl").value, api_key: $("targetKey").value }),
    });
    setFeedback("Erfolgreich mit isolierter SmartHome Test-Instanz verbunden.");
    await refresh();
  } catch (err) {
    setFeedback(err.message, true);
  }
};

$("startManagedBtn").onclick = async () => {
  setFeedback("Starte isolierte Test-Instanz auf Port 3001…");
  try {
    const res = await api("/api/sim/instance/start", {
      method: "POST",
      body: JSON.stringify({ port: 3001, api_key: $("targetKey").value || "smarthome-local-test-key" }),
    });
    setFeedback(`Test-Instanz läuft auf ${res.url} (Test-Admin: admin / TestAdminPass!2026).`);
    await refresh();
  } catch (err) {
    setFeedback(err.message, true);
  }
};

$("stopManagedBtn").onclick = async () => {
  await api("/api/sim/instance/stop", { method: "POST" });
  setFeedback("Test-Instanz gestoppt.");
  await refresh();
};

$("bleCreateForm").onsubmit = async (e) => {
  e.preventDefault();
  const svcUuid = $("bleCustomSvc").value.trim();
  const charUuid = $("bleCustomChar").value.trim();
  const fmt = $("bleCustomFmt").value;
  const services =
    svcUuid && charUuid
      ? [
          {
            uuid: svcUuid,
            label: "Custom GATT",
            characteristics: [{ uuid: charUuid, label: "Custom Value", properties: ["read", "write", "notify"], data_format: fmt }],
          },
        ]
      : undefined;
  try {
    await api("/api/sim/ble", {
      method: "POST",
      body: JSON.stringify({
        template_id: $("bleTemplate").value,
        name: $("bleName").value.trim() || undefined,
        address: $("bleAddr").value.trim() || undefined,
        rssi: Number($("bleRssi").value),
        services,
      }),
    });
    $("bleName").value = "";
    $("bleAddr").value = "";
    await refresh();
  } catch (err) {
    setFeedback(err.message, true);
  }
};

$("mcuCreateForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/sim/mcu", {
      method: "POST",
      body: JSON.stringify({
        board_id: $("mcuBoard").value,
        connection_type: $("mcuProto").value,
        name: $("mcuName").value.trim() || undefined,
        address: $("mcuAddr").value.trim() || undefined,
      }),
    });
    $("mcuName").value = "";
    $("mcuAddr").value = "";
    await refresh();
  } catch (err) {
    setFeedback(err.message, true);
  }
};

$("presetForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/sim/presets", {
      method: "POST",
      body: JSON.stringify({ name: $("presetName").value, description: $("presetDesc").value }),
    });
    $("presetName").value = "";
    $("presetDesc").value = "";
    await refresh();
  } catch (err) {
    setFeedback(err.message, true);
  }
};

refresh().catch((e) => setFeedback(e.message, true));
setInterval(() => {
  if (document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "SELECT") {
    refresh().catch(() => {});
  }
}, 4000);
