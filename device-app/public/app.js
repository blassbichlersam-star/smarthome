"use strict";

(function () {
  var state = {
    catalog: { boards: [], ble_plugins: [] },
    ble: [],
    mcu: [],
    filter: "all",
    wsConnected: false,
  };

  var ws = null;
  var reconnectTimer = null;
  var toastTimer = null;

  var $ = function (id) {
    return document.getElementById(id);
  };

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === "class") node.className = attrs[k];
        else if (k === "text") node.textContent = attrs[k];
        else if (k === "style" && typeof attrs[k] === "object") {
          Object.assign(node.style, attrs[k]);
        } else if (k.indexOf("on") === 0 && typeof attrs[k] === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        } else {
          node.setAttribute(k, String(attrs[k]));
        }
      });
    }
    if (Array.isArray(children)) {
      children.forEach(function (ch) {
        if (ch == null) return;
        node.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
      });
    }
    return node;
  }

  function showToast(msg) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.remove("show");
    }, 2600);
  }

  function setFeedback(msg, isErr) {
    var fb = $("createFeedback");
    if (!fb) return;
    fb.textContent = msg || "";
    fb.className = "feedback " + (msg ? (isErr ? "err" : "ok") : "");
  }

  function apiJson(url, opts) {
    var init = Object.assign({ headers: { "Content-Type": "application/json" } }, opts || {});
    return fetch(url, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          throw new Error(data.detail || "Anfrage fehlgeschlagen (" + res.status + ")");
        }
        return data;
      });
    });
  }

  function initTheme() {
    var saved = localStorage.getItem("device-app-theme");
    var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var theme = saved || (prefersDark ? "dark" : "light");
    applyTheme(theme);
    $("themeBtn").addEventListener("click", function () {
      var cur = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      applyTheme(cur === "dark" ? "light" : "dark");
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("device-app-theme", theme);
    var btn = $("themeBtn");
    if (btn) {
      btn.textContent = theme === "dark" ? "Hell" : "Dunkel";
      btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
    }
  }

  function populateCatalog() {
    var bleSel = $("blePlugin");
    bleSel.innerHTML = "";
    state.catalog.ble_plugins.forEach(function (p) {
      var opt = el("option", {
        value: p.id,
        text: p.label + " — " + p.manufacturer + " (" + p.bundle.toUpperCase() + ")",
      });
      bleSel.appendChild(opt);
    });
    updateBleHint();

    var mcuSel = $("mcuBoard");
    mcuSel.innerHTML = "";
    state.catalog.boards.forEach(function (b) {
      var opt = el("option", {
        value: b.id,
        text: b.name + " (" + b.manufacturer + " · " + b.chip + ")",
      });
      mcuSel.appendChild(opt);
    });
    updateMcuBoardOptions();
  }

  function updateBleHint() {
    var id = $("blePlugin").value;
    var found = state.catalog.ble_plugins.find(function (p) { return p.id === id; });
    $("blePluginHint").textContent = found
      ? "Typ: " + found.device_type + " · Bundle: " + found.bundle + " · Funktionen: " + found.capabilities.join(", ")
      : "";
  }

  function updateMcuBoardOptions() {
    var boardId = $("mcuBoard").value;
    var board = state.catalog.boards.find(function (b) { return b.id === boardId; });
    var protoSel = $("mcuProto");
    var prevProto = protoSel.value;
    protoSel.innerHTML = "";
    if (!board) return;

    var protoLabels = {
      websocket: "WLAN / WebSocket (Echtzeit)",
      wifi: "WLAN (Wi-Fi)",
      mqtt: "MQTT Broker",
      http: "HTTP REST",
      usb: "USB / Seriell",
      serial: "UART / Seriell",
      ble: "Bluetooth Low Energy",
    };

    (board.connection_types || ["usb", "serial"]).forEach(function (ct) {
      protoSel.appendChild(el("option", { value: ct, text: protoLabels[ct] || ct.toUpperCase() }));
    });
    if ((board.connection_types || []).indexOf(prevProto) >= 0) {
      protoSel.value = prevProto;
    } else if ((board.connection_types || []).indexOf("websocket") >= 0) {
      protoSel.value = "websocket";
    }

    $("mcuBoardHint").textContent =
      "Architektur: " + board.architecture +
      " · " + board.pin_count + " GPIOs" +
      " · Protokolle: " + (board.supported_protocols || []).join(", ");
  }

  function formatColorAlpha(hex, brightness) {
    var clean = /^#[0-9a-fA-F]{6}$/.test(hex || "") ? hex : "#ffaa22";
    var r = parseInt(clean.slice(1, 3), 16);
    var g = parseInt(clean.slice(3, 5), 16);
    var b = parseInt(clean.slice(5, 7), 16);
    var br = Math.max(0, Math.min(100, Number(brightness) || 0));
    var alpha = br <= 0 ? 0.2 : Math.max(0.28, br / 100);
    return {
      color: clean,
      alpha: alpha.toFixed(2),
      glow: "rgba(" + r + "," + g + "," + b + "," + (alpha * 0.65).toFixed(2) + ")",
    };
  }

  function buildLedStripVisual(opts) {
    var isLit = Boolean(opts.isOn);
    var br = opts.brightness != null ? Number(opts.brightness) : 100;
    var colorHex = opts.color || "#ffdd99";
    var ca = formatColorAlpha(colorHex, br);

    var stripBox = el("div", {
      class: "led-strip-box" + (isLit ? " lit" : ""),
    });
    if (isLit) {
      stripBox.style.setProperty("--led-color", ca.color);
      stripBox.style.setProperty("--led-alpha", ca.alpha);
      stripBox.style.setProperty("--led-glow", ca.glow);
    }

    var rail = el("div", { class: "led-strip-rail", "aria-hidden": "true" });
    for (var i = 0; i < 16; i++) {
      rail.appendChild(el("span", { class: "led-diode" }));
    }
    stripBox.appendChild(rail);

    var infoParts = [];
    infoParts.push(el("span", { text: "Zustand: " + (isLit ? "EIN (leuchtet)" : "AUS") }));
    if (opts.showColor) {
      var swatch = el("span", { class: "color-swatch" });
      swatch.style.background = colorHex;
      var colorWrap = el("span", {}, [swatch, colorHex.toUpperCase()]);
      infoParts.push(colorWrap);
    }
    infoParts.push(el("span", { text: "Helligkeit: " + br + " %" }));
    if (opts.showWhite) {
      infoParts.push(el("span", { text: "Weiß: " + (opts.white || 0) + " %" }));
    }
    if (opts.lastHex) {
      infoParts.push(el("span", { text: "GATT: " + opts.lastHex }));
    }

    stripBox.appendChild(el("div", { class: "led-strip-info" }, infoParts));
    return stripBox;
  }

  function renderStats() {
    var all = state.ble.concat(state.mcu);
    var onCount = all.filter(function (d) { return Boolean(d.is_on); }).length;
    var pairedCount = all.filter(function (d) { return Boolean(d.paired); }).length;
    var strip = $("statsStrip");
    strip.innerHTML = "";
    strip.appendChild(el("span", { class: "stat-chip", text: all.length + " Geräte" }));
    strip.appendChild(el("span", { class: "stat-chip" + (onCount > 0 ? " on" : ""), text: onCount + " EIN" }));
    strip.appendChild(el("span", { class: "stat-chip", text: pairedCount + " gekoppelt" }));
  }

  function buildLogsSection(logs) {
    var list = Array.isArray(logs) ? logs : [];
    var details = el("details", { class: "log-details" });
    details.appendChild(el("summary", { text: "Protokoll & Pakete (" + list.length + ")" }));
    var ul = el("ul", { class: "log-list" });
    list.slice(0, 12).forEach(function (entry) {
      var ts = entry.at ? new Date(entry.at).toLocaleTimeString("de-DE") : "";
      var line = "[" + ts + "] " + entry.summary + (entry.hex ? " [" + entry.hex + "]" : "");
      ul.appendChild(el("li", { class: "log-item", text: line }));
    });
    details.appendChild(ul);
    return details;
  }

  function renderBleCard(dev) {
    var isLightOrActuator = ["rgb", "rgbw", "dimmer", "switch"].indexOf(dev.bundle_type) >= 0;
    var isStripLike = ["rgb", "rgbw", "dimmer"].indexOf(dev.bundle_type) >= 0;

    var card = el("article", {
      class:
        "device-card" +
        (isLightOrActuator && dev.is_on ? " is-on" : "") +
        (!dev.online ? " is-offline" : ""),
    });

    var powerBadge;
    if (dev.bundle_type === "sensor") {
      powerBadge = el("span", {
        class: "power-badge sensor",
        text: dev.sensor_value != null ? String(dev.sensor_value) : "SENSOR",
      });
    } else if (dev.bundle_type === "button") {
      powerBadge = el("span", {
        class: "power-badge" + (dev.pressed ? " on" : ""),
      }, [el("span", { class: "dot" }), dev.pressed ? "GEDRÜCKT" : "BEREIT"]);
    } else {
      powerBadge = el("span", {
        class: "power-badge" + (dev.is_on ? " on" : ""),
      }, [el("span", { class: "dot" }), dev.is_on ? "EIN" : "AUS"]);
    }

    card.appendChild(
      el("div", { class: "card-head" }, [
        el("div", { class: "card-title-wrap" }, [
          el("h3", { class: "card-title", text: dev.name }),
          el("p", {
            class: "card-sub",
            text: "BLE · " + dev.plugin_label + " · " + dev.address + " · " + dev.rssi + " dBm",
          }),
        ]),
        powerBadge,
      ]),
    );

    var badges = [
      el("span", {
        class: "meta-badge " + (dev.paired ? "paired" : "unpaired"),
        text: dev.paired
          ? "Smarthome: " + (dev.paired_group || "Gekoppelt")
          : "Bereit für BLE-Scan in Smarthome",
      }),
      el("span", {
        class: "meta-badge" + (dev.online ? "" : " offline"),
        text: dev.online ? "Online" : "Offline",
      }),
      el("span", { class: "meta-badge", text: dev.manufacturer }),
    ];
    card.appendChild(el("div", { class: "badge-row" }, badges));

    if (isStripLike) {
      card.appendChild(
        buildLedStripVisual({
          isOn: dev.is_on && dev.online,
          color: dev.bundle_type === "dimmer" ? "#ffd27d" : dev.color,
          brightness: dev.brightness,
          white: dev.white,
          showColor: dev.bundle_type === "rgb" || dev.bundle_type === "rgbw",
          showWhite: dev.bundle_type === "rgbw",
          lastHex: dev.last_hex,
        }),
      );
    } else if (dev.bundle_type === "switch") {
      card.appendChild(
        el("div", { class: "bundle-row" }, [
          el("span", { text: "Schalter / Aktor Zustand" }),
          el("strong", { text: dev.is_on ? "EIN (aktiv)" : "AUS" }),
        ]),
      );
    }

    var leftControls = [];
    if (dev.bundle_type === "sensor") {
      var valInput = el("input", {
        type: "number",
        step: "0.1",
        value: dev.sensor_value != null ? String(dev.sensor_value) : "22.5",
        "aria-label": "Neuer Sensorwert",
      });
      var sendBtn = el("button", {
        type: "button",
        class: "btn sm",
        text: "Wert senden",
        onClick: function () {
          apiJson("/api/device-app/ble/" + encodeURIComponent(dev.id), {
            method: "PATCH",
            body: JSON.stringify({ value: Number(valInput.value) }),
          }).catch(function (err) { showToast(err.message); });
        },
      });
      leftControls.push(el("div", { class: "sensor-push" }, [valInput, sendBtn]));
    } else if (dev.bundle_type === "button") {
      leftControls.push(
        el("button", {
          type: "button",
          class: "btn sm",
          text: "Taster drücken",
          onClick: function () {
            apiJson("/api/device-app/ble/" + encodeURIComponent(dev.id), {
              method: "PATCH",
              body: JSON.stringify({ pressed: true, value: true }),
            })
              .then(function () {
                setTimeout(function () {
                  apiJson("/api/device-app/ble/" + encodeURIComponent(dev.id), {
                    method: "PATCH",
                    body: JSON.stringify({ pressed: false, value: false }),
                  }).catch(function () {});
                }, 650);
              })
              .catch(function (err) { showToast(err.message); });
          },
        }),
      );
    } else {
      leftControls.push(
        el("span", {
          class: "muted",
          text: dev.paired ? "Steuerung über Smarthome" : "Noch nicht gekoppelt",
        }),
      );
    }

    var rightControls = [
      el("button", {
        type: "button",
        class: "btn sm",
        text: dev.online ? "Offline" : "Online",
        onClick: function () {
          apiJson("/api/device-app/ble/" + encodeURIComponent(dev.id), {
            method: "PATCH",
            body: JSON.stringify({ online: !dev.online }),
          }).catch(function (err) { showToast(err.message); });
        },
      }),
      el("button", {
        type: "button",
        class: "btn sm danger",
        text: "Entfernen",
        onClick: function () {
          apiJson("/api/device-app/ble/" + encodeURIComponent(dev.id), {
            method: "DELETE",
          }).catch(function (err) { showToast(err.message); });
        },
      }),
    ];

    card.appendChild(
      el("div", { class: "card-controls" }, [
        el("div", {}, leftControls),
        el("div", { style: { display: "flex", gap: "6px" } }, rightControls),
      ]),
    );

    card.appendChild(buildLogsSection(dev.logs));
    return card;
  }

  function renderMcuCard(dev) {
    var hasStrip =
      dev.attachment_kind === "led_strip_rgb" ||
      dev.attachment_kind === "led_strip_rgbw" ||
      dev.attachment_kind === "led_single" ||
      (dev.attached_bundles || []).some(function (b) {
        return b.type === "rgb" || b.type === "rgbw" || b.type === "dimmer";
      });
    var hasRgbw =
      dev.attachment_kind === "led_strip_rgbw" ||
      (dev.attached_bundles || []).some(function (b) { return b.type === "rgbw"; });

    var card = el("article", {
      class:
        "device-card" +
        (dev.is_on ? " is-on" : "") +
        (!dev.online ? " is-offline" : ""),
    });

    var powerBadge;
    if (dev.attachment_kind === "sensor" && (!dev.attached_bundles || dev.attached_bundles.length === 0)) {
      powerBadge = el("span", {
        class: "power-badge sensor",
        text: dev.sensor_value != null ? String(dev.sensor_value) : "SENSOR",
      });
    } else if (dev.attachment_kind === "button" && (!dev.attached_bundles || dev.attached_bundles.length === 0)) {
      powerBadge = el("span", {
        class: "power-badge" + (dev.pressed ? " on" : ""),
      }, [el("span", { class: "dot" }), dev.pressed ? "GEDRÜCKT" : "BEREIT"]);
    } else {
      powerBadge = el("span", {
        class: "power-badge" + (dev.is_on ? " on" : ""),
      }, [el("span", { class: "dot" }), dev.is_on ? "EIN" : "AUS"]);
    }

    card.appendChild(
      el("div", { class: "card-head" }, [
        el("div", { class: "card-title-wrap" }, [
          el("h3", { class: "card-title", text: dev.name }),
          el("p", {
            class: "card-sub",
            text: "MCU · " + dev.board_name + " (" + dev.chip + ") · " + dev.connection_type.toUpperCase() + " · " + dev.address,
          }),
        ]),
        powerBadge,
      ]),
    );

    card.appendChild(
      el("div", { class: "badge-row" }, [
        el("span", {
          class: "meta-badge " + (dev.paired ? "paired" : "unpaired"),
          text: dev.paired
            ? "Smarthome: " + (dev.paired_group || "Gekoppelt")
            : "Bereit für MCU-Scan in Smarthome",
        }),
        el("span", {
          class: "meta-badge" + (dev.online ? "" : " offline"),
          text: dev.online ? "Online" : "Offline",
        }),
        el("span", { class: "meta-badge", text: dev.manufacturer + " · " + dev.architecture }),
      ]),
    );

    if (hasStrip) {
      var isSingle = dev.attachment_kind === "led_single" && !(dev.attached_bundles || []).some(function (b) {
        return b.type === "rgb" || b.type === "rgbw";
      });
      card.appendChild(
        buildLedStripVisual({
          isOn: dev.is_on && dev.online,
          color: isSingle ? "#ffd27d" : dev.color,
          brightness: dev.brightness,
          white: dev.white,
          showColor: !isSingle,
          showWhite: hasRgbw,
        }),
      );
    }

    if (dev.attached_bundles && dev.attached_bundles.length > 0) {
      var bList = el("div", { class: "bundle-list" });
      dev.attached_bundles.forEach(function (b) {
        var bStateText =
          b.type === "sensor"
            ? String(b.value != null ? b.value : "—")
            : b.type === "button"
              ? (b.pressed ? "GEDRÜCKT" : "BEREIT")
              : (b.is_on ? "EIN" : "AUS");
        bList.appendChild(
          el("div", { class: "bundle-row" }, [
            el("span", { text: b.name + " (" + b.type + " · Pins: " + b.pins.join(",") + ")" }),
            el("strong", {
              style: { color: b.is_on ? "var(--ok)" : "var(--mute)" },
              text: bStateText,
            }),
          ]),
        );
      });
      card.appendChild(bList);
    }

    var pinEntries = Object.entries(dev.pin_states || {});
    if (pinEntries.length > 0) {
      var pinWrap = el("div", { class: "pin-grid" });
      pinEntries.forEach(function (pair) {
        var val = Number(pair[1]);
        pinWrap.appendChild(
          el("span", {
            class: "pin-chip" + (val > 0 ? " active" : ""),
            text: "GPIO" + pair[0] + ": " + val,
          }),
        );
      });
      card.appendChild(pinWrap);
    }

    var leftControls = [];
    if (dev.attachment_kind === "sensor") {
      var mcuVal = el("input", {
        type: "number",
        step: "0.1",
        value: dev.sensor_value != null ? String(dev.sensor_value) : "21.8",
        "aria-label": "Sensorwert",
      });
      leftControls.push(
        el("div", { class: "sensor-push" }, [
          mcuVal,
          el("button", {
            type: "button",
            class: "btn sm",
            text: "Wert senden",
            onClick: function () {
              apiJson("/api/device-app/mcu/" + encodeURIComponent(dev.id), {
                method: "PATCH",
                body: JSON.stringify({ event_value: Number(mcuVal.value) }),
              }).catch(function (err) { showToast(err.message); });
            },
          }),
        ]),
      );
    } else if (dev.attachment_kind === "button") {
      leftControls.push(
        el("button", {
          type: "button",
          class: "btn sm",
          text: "Taster drücken",
          onClick: function () {
            apiJson("/api/device-app/mcu/" + encodeURIComponent(dev.id), {
              method: "PATCH",
              body: JSON.stringify({ event_value: true }),
            })
              .then(function () {
                setTimeout(function () {
                  apiJson("/api/device-app/mcu/" + encodeURIComponent(dev.id), {
                    method: "PATCH",
                    body: JSON.stringify({ event_value: false }),
                  }).catch(function () {});
                }, 650);
              })
              .catch(function (err) { showToast(err.message); });
          },
        }),
      );
    } else {
      leftControls.push(
        el("span", {
          class: "muted",
          text: dev.paired ? "Steuerung über Smarthome" : "Noch nicht gekoppelt",
        }),
      );
    }

    card.appendChild(
      el("div", { class: "card-controls" }, [
        el("div", {}, leftControls),
        el("div", { style: { display: "flex", gap: "6px" } }, [
          el("button", {
            type: "button",
            class: "btn sm",
            text: dev.online ? "Offline" : "Online",
            onClick: function () {
              apiJson("/api/device-app/mcu/" + encodeURIComponent(dev.id), {
                method: "PATCH",
                body: JSON.stringify({ online: !dev.online }),
              }).catch(function (err) { showToast(err.message); });
            },
          }),
          el("button", {
            type: "button",
            class: "btn sm danger",
            text: "Entfernen",
            onClick: function () {
              apiJson("/api/device-app/mcu/" + encodeURIComponent(dev.id), {
                method: "DELETE",
              }).catch(function (err) { showToast(err.message); });
            },
          }),
        ]),
      ]),
    );

    card.appendChild(buildLogsSection(dev.logs));
    return card;
  }

  function renderDevices() {
    renderStats();
    var container = $("deviceList");
    container.innerHTML = "";

    var items = [];
    if (state.filter === "all" || state.filter === "ble" || state.filter === "on") {
      state.ble.forEach(function (d) {
        if (state.filter === "on" && !d.is_on) return;
        items.push({ kind: "ble", data: d });
      });
    }
    if (state.filter === "all" || state.filter === "mcu" || state.filter === "on") {
      state.mcu.forEach(function (d) {
        if (state.filter === "on" && !d.is_on) return;
        items.push({ kind: "mcu", data: d });
      });
    }

    if (items.length === 0) {
      container.appendChild(
        el("div", {
          class: "empty-state",
          text:
            state.filter === "on"
              ? "Aktuell ist kein virtuelles Gerät eingeschaltet (EIN)."
              : "Noch keine virtuellen Geräte angelegt. Klicke oben z. B. auf „+ BLE RGB LED-Streifen“.",
        }),
      );
      return;
    }

    items.forEach(function (entry) {
      container.appendChild(
        entry.kind === "ble" ? renderBleCard(entry.data) : renderMcuCard(entry.data),
      );
    });
  }

  function applySnapshot(snap) {
    if (!snap) return;
    state.ble = Array.isArray(snap.ble) ? snap.ble : [];
    state.mcu = Array.isArray(snap.mcu) ? snap.mcu : [];
    renderDevices();
  }

  function connectWs() {
    clearTimeout(reconnectTimer);
    var proto = location.protocol === "https:" ? "wss:" : "ws:";
    var url = proto + "//" + location.host + "/ws/device-app";
    var pill = $("wsStatus");
    pill.textContent = "Verbinde…";
    pill.className = "conn-pill warn";

    try {
      ws = new WebSocket(url);
    } catch (_e) {
      scheduleReconnect();
      return;
    }

    ws.addEventListener("open", function () {
      state.wsConnected = true;
      pill.textContent = "Live verbunden";
      pill.className = "conn-pill ok";
    });

    ws.addEventListener("message", function (ev) {
      try {
        var msg = JSON.parse(ev.data);
        if (msg && msg.type === "snapshot") {
          applySnapshot(msg);
        }
      } catch (_e) {
        // ignore invalid json
      }
    });

    ws.addEventListener("close", function () {
      state.wsConnected = false;
      pill.textContent = "Getrennt (verbinde neu…)";
      pill.className = "conn-pill err";
      scheduleReconnect();
    });

    ws.addEventListener("error", function () {
      try { ws.close(); } catch (_e) {}
    });
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(function () {
      fetchState();
      connectWs();
    }, 1500);
  }

  function fetchState() {
    return apiJson("/api/device-app/state")
      .then(applySnapshot)
      .catch(function () {});
  }

  function bindEvents() {
    $("blePlugin").addEventListener("change", updateBleHint);
    $("mcuBoard").addEventListener("change", updateMcuBoardOptions);

    document.querySelectorAll(".tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var target = btn.getAttribute("data-tab");
        document.querySelectorAll(".tab-btn").forEach(function (b) {
          var active = b.getAttribute("data-tab") === target;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.querySelectorAll(".create-form").forEach(function (form) {
          form.classList.toggle("hidden", form.getAttribute("data-pane") !== target);
        });
      });
    });

    document.querySelectorAll(".filter-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.filter = btn.getAttribute("data-filter") || "all";
        document.querySelectorAll(".filter-btn").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        renderDevices();
      });
    });

    document.querySelectorAll(".quick-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var spec = (btn.getAttribute("data-quick") || "").split(":");
        setFeedback("", false);
        if (spec[0] === "ble") {
          apiJson("/api/device-app/ble", {
            method: "POST",
            body: JSON.stringify({ plugin_id: spec[1] }),
          })
            .then(function (r) {
              setFeedback("„" + r.device.name + "“ erstellt – jetzt in Smarthome scannen & hinzufügen.", false);
              showToast(r.device.name + " erstellt");
            })
            .catch(function (err) { setFeedback(err.message, true); });
        } else if (spec[0] === "mcu") {
          apiJson("/api/device-app/mcu", {
            method: "POST",
            body: JSON.stringify({
              board_id: spec[1],
              connection_type: spec[2],
              attachment_kind: spec[3],
            }),
          })
            .then(function (r) {
              setFeedback("„" + r.device.name + "“ erstellt – jetzt in Smarthome unter Geräte scannen.", false);
              showToast(r.device.name + " erstellt");
            })
            .catch(function (err) { setFeedback(err.message, true); });
        }
      });
    });

    $("bleForm").addEventListener("submit", function (e) {
      e.preventDefault();
      setFeedback("", false);
      apiJson("/api/device-app/ble", {
        method: "POST",
        body: JSON.stringify({
          plugin_id: $("blePlugin").value,
          name: $("bleName").value.trim() || undefined,
          address: $("bleAddr").value.trim() || undefined,
          rssi: Number($("bleRssi").value || -54),
        }),
      })
        .then(function (r) {
          $("bleName").value = "";
          $("bleAddr").value = "";
          setFeedback("BLE-Gerät „" + r.device.name + "“ angelegt.", false);
          showToast(r.device.name + " angelegt");
        })
        .catch(function (err) { setFeedback(err.message, true); });
    });

    $("mcuForm").addEventListener("submit", function (e) {
      e.preventDefault();
      setFeedback("", false);
      apiJson("/api/device-app/mcu", {
        method: "POST",
        body: JSON.stringify({
          board_id: $("mcuBoard").value,
          connection_type: $("mcuProto").value,
          attachment_kind: $("mcuAttachment").value,
          name: $("mcuName").value.trim() || undefined,
          address: $("mcuAddr").value.trim() || undefined,
        }),
      })
        .then(function (r) {
          $("mcuName").value = "";
          $("mcuAddr").value = "";
          setFeedback("Mikrocontroller „" + r.device.name + "“ angelegt.", false);
          showToast(r.device.name + " angelegt");
        })
        .catch(function (err) { setFeedback(err.message, true); });
    });
  }

  initTheme();
  bindEvents();
  Promise.all([apiJson("/api/device-app/catalog"), fetchState()])
    .then(function (results) {
      state.catalog = results[0] || { boards: [], ble_plugins: [] };
      populateCatalog();
      connectWs();
    })
    .catch(function (err) {
      setFeedback("Katalog konnte nicht geladen werden: " + err.message, true);
    });
})();
