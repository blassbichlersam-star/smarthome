(function () {
  const NS = "http://www.w3.org/2000/svg";
  const MARGIN = 154;
  const RISKY = ["strapping", "flash", "usb"];
  const FN_COLOR = {
    digital_out: "#09695f",
    pwm_out: "#0369a1",
    digital_in: "#2563eb",
    adc: "#d97706",
    button: "#6366f1",
    i2c: "#db2777",
    spi: "#65a30d",
    uart: "#ea580c",
  };
  const FN_SHORT = {
    digital_out: "Aus",
    pwm_out: "PWM",
    digital_in: "Ein",
    adc: "ADC",
    button: "Taster",
    i2c: "I²C",
    spi: "SPI",
    uart: "UART",
  };
  const CAP_NAME = {
    digital_in: "Digital ein",
    digital_out: "Digital aus",
    pwm: "PWM",
    adc: "ADC",
    touch: "Touch",
    i2c: "I²C",
    spi: "SPI",
    uart: "UART",
  };
  const FLAG_NAME = {
    strapping: "Strapping-Pin",
    input_only: "Nur Eingang",
    flash: "Flash-Pin",
    usb: "USB/Konsole",
    onboard_led: "Onboard-LED",
    onboard_button: "Onboard-Taster",
  };

  function svgEl(tag, attrs = {}, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, String(attrs[k]));
    if (parent) parent.append(e);
    return e;
  }

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  window.mountBoardEditor = async function mountBoardEditor(rootEl, ctx) {
    const { api, toast, announce, confirmDialog, svgIcon, onStateChange, initialDeviceId, onBackToDevices } = ctx;
    const state = {
      fns: [],
      boards: [],
      devices: [],
      boardCache: {},
      dev: null,
      board: null,
      pins: {},
      savedPins: [],
      dirty: false,
      sel: null,
      armed: null,
    };
    const view = { x: 0, y: 0, w: 1, h: 1 };
    let full = { w: 1, h: 1 };

    rootEl.innerHTML = `
      <div class="bar">
        <div class="bar-title">
          <h1>Platinen-Editor</h1>
          <span id="beSubMeta" class="bar-meta">Anschlüsse per Ziehen oder Tastatur konfigurieren und gesammelt auf dem Mikrocontroller speichern</span>
        </div>
        <div class="bar-actions">
          <button id="beDiscardBtn" type="button" hidden>Verwerfen</button>
          <button id="beSaveDeviceBtn" type="button" class="primary" disabled>Änderungen auf Gerät speichern</button>
          <button id="beBackDevices" type="button"></button>
        </div>
      </div>

      <div id="beEmpty" class="empty-state" hidden>
        <p>Kein Mikrocontroller ausgewählt oder vorhanden.</p>
        <button id="beEmptyGoDevices" class="primary" type="button">Zu den Geräten</button>
      </div>

      <div id="beGrid" class="be-grid-clean" hidden>
        <section class="be-stage">
          <div class="be-devbar">
            <strong id="beDevName"></strong>
            <span id="beDevBoard" class="muted"></span>
            <span id="beUnverified" class="meta-warn" hidden></span>
            <span class="sp"></span>
            <div class="zoom-grp" role="group" aria-label="Platinen-Ansicht vergrößern oder verkleinern">
              <button id="beZOut" class="ghost" type="button" aria-label="Ansicht verkleinern"></button>
              <button id="beZReset" class="ghost" type="button" aria-label="Ansicht einpassen"></button>
              <button id="beZIn" class="ghost" type="button" aria-label="Ansicht vergrößern"></button>
            </div>
          </div>
          <div id="beDraftBar" class="be-draft-bar" hidden>
            <span class="be-dirty-badge">Ungespeicherte Pin-Änderungen (noch nicht an ESP32/Mikrocontroller gesendet)</span>
            <div class="btns">
              <button id="beDraftDiscard" type="button" class="sm">Verwerfen</button>
              <button id="beDraftSave" type="button" class="primary sm">Änderungen auf Gerät speichern</button>
            </div>
          </div>
          <p id="beBoardNote" class="be-note" hidden></p>
          <div id="bePalette" class="be-palette" aria-label="Pin-Funktionen"></div>
          <p class="muted small" id="beHint">Funktion auf einen Pin ziehen oder zuerst Funktion auswählen und anschließend Pin aktivieren. Änderungen werden erst beim Klick auf „Änderungen auf Gerät speichern“ an das Gerät gesendet.</p>
          <div id="beCanvas" class="be-canvas">
            <svg id="beBoard" class="be-svg" role="group" aria-label="Platine in der Draufsicht"></svg>
            <div id="beTip" class="be-tip" hidden></div>
          </div>
          <div id="beLegend" class="legend"></div>
          <p id="beStatus" class="be-status" role="status" aria-live="polite"></p>
        </section>

        <aside class="be-col">
          <section id="bePinInfo" class="be-card">
            <h2>Pin-Details</h2>
            <p class="muted">Noch kein Pin gewählt.</p>
          </section>
          <section class="be-card">
            <h2>Aktuelle Pin-Belegung</h2>
            <ul id="beAssigned" class="be-list"></ul>
          </section>
          <section class="be-card">
            <h2>Bündel aus Pins erstellen</h2>
            <p class="muted small">Belegte Pins oben anhaken und als steuerbares Bündel im Dashboard speichern.</p>
            <form id="beBundleForm">
              <label>Name <input name="name" placeholder="Deckenstreifen" maxlength="60" required></label>
              <label>Typ <select name="type">
                <option value="rgb">RGB (3 Pins)</option>
                <option value="rgbw">RGBW (4 Pins)</option>
                <option value="dimmer">Dimmer (1 Pin)</option>
                <option value="switch">Schalter (1 Pin)</option>
                <option value="sensor">Sensor (1 Pin)</option>
                <option value="button">Taster (1 Pin)</option>
              </select></label>
              <label>Kanalreihenfolge (RGB/RGBW) <input name="order" value="RGB" class="mono"></label>
              <label class="check"><input type="checkbox" name="invert"> Ausgänge invertieren</label>
              <button class="primary full" type="submit">Bündel anlegen</button>
            </form>
          </section>
        </aside>
      </div>
    `;

    const q = (id) => rootEl.querySelector("#" + id);
    const zOut = q("beZOut");
    const zReset = q("beZReset");
    const zIn = q("beZIn");
    zOut.replaceChildren(svgIcon("minus", 17));
    zReset.replaceChildren(svgIcon("fit", 17), document.createTextNode(" Einpassen"));
    zIn.replaceChildren(svgIcon("plus", 17));

    const backBtn = q("beBackDevices");
    backBtn.replaceChildren(svgIcon("back", 16), document.createTextNode(" Alle Geräte"));
    backBtn.onclick = () => onBackToDevices?.();
    q("beEmptyGoDevices").onclick = () => onBackToDevices?.();

    const unv = q("beUnverified");
    unv.replaceChildren(svgIcon("warn", 15), document.createTextNode(" Pinbelegung unverifiziert"));

    const fnById = (id) => state.fns.find((f) => f.id === id);
    const assignmentOf = (g) => state.dev?.pins.find((x) => x.gpio === g);
    const riskOf = (p) => p.flags.filter((x) => RISKY.includes(x));

    function say(msg, bad = false) {
      const s = q("beStatus");
      if (!s) return;
      s.textContent = msg;
      s.className = bad ? "be-status bad" : "be-status";
      if (msg) announce(msg);
    }

    function effPins(board, variant) {
      const m = {};
      for (const p of board.pins) {
        if (p.gpio === null || (p.variants && !p.variants.includes(variant))) continue;
        m[p.gpio] = { ...p, flags: [...new Set([...p.flags, ...((p.variant_flags || {})[variant] || [])])] };
      }
      return m;
    }

    function whyNot(p, f) {
      if (p.capabilities.includes(f.cap)) return null;
      if (p.flags.includes("input_only")) return `GPIO ${p.gpio} ist ein reiner Eingang und kann nicht als „${f.label}“ dienen.`;
      if (f.cap === "adc" && /ADC2/.test(p.notes)) return `GPIO ${p.gpio} liegt an ADC2, der bei aktivem WLAN nicht nutzbar ist.`;
      return `GPIO ${p.gpio} unterstützt „${f.label}“ nicht.`;
    }

    async function confirmRisky(p, risky) {
      return confirmDialog(
        `GPIO ${p.gpio} ist riskant`,
        `${risky.map((r) => FLAG_NAME[r]).join(", ")}. ${p.notes || ""} Das Gerät kann beim Start nicht booten oder die Konsole verlieren.`,
        "Trotzdem zuweisen",
        true,
      );
    }

    function syncDraftUi() {
      const saveBtn = q("beSaveDeviceBtn");
      const discBtn = q("beDiscardBtn");
      const draftBar = q("beDraftBar");
      if (saveBtn) saveBtn.disabled = !state.dev || !state.dirty;
      if (discBtn) discBtn.hidden = !state.dev || !state.dirty;
      if (draftBar) draftBar.hidden = !state.dev || !state.dirty;
      onStateChange?.(state.dev);
    }

    async function commitDraftPins() {
      if (!state.dev) return false;
      try {
        const d = await api(`/api/devices/${state.dev.id}/pins`, "PUT", { pins: state.dev.pins });
        state.dev.pins = JSON.parse(JSON.stringify(d.pins));
        state.savedPins = JSON.parse(JSON.stringify(d.pins));
        state.dirty = false;
        drawBoard();
        renderPanel();
        renderAssigned();
        syncDraftUi();
        say("Pin-Konfiguration gespeichert und an Gerät gesendet.");
        toast("Änderungen auf Gerät gespeichert.");
        return true;
      } catch (e) {
        const errs = e.detail?.errors || [e.message];
        say(errs.join(" "), true);
        return false;
      }
    }

    function discardDraftPins() {
      if (!state.dev) return;
      state.dev.pins = JSON.parse(JSON.stringify(state.savedPins || []));
      state.dirty = false;
      drawBoard();
      renderPanel();
      renderAssigned();
      syncDraftUi();
      say("Ungespeicherte Pin-Änderungen verworfen.");
    }

    q("beSaveDeviceBtn").onclick = commitDraftPins;
    q("beDraftSave").onclick = commitDraftPins;
    q("beDiscardBtn").onclick = discardDraftPins;
    q("beDraftDiscard").onclick = discardDraftPins;

    async function assign(gpio, fn, extra = {}) {
      const p = state.pins[gpio];
      const f = fnById(fn);
      const cur = assignmentOf(gpio);
      const why = whyNot(p, f);
      if (why) {
        say(why, true);
        return false;
      }
      let ack = cur ? !!cur.risky_ack : false;
      const risky = riskOf(p);
      if (risky.length && !ack) {
        ack = await confirmRisky(p, risky);
        if (!ack) return false;
      }
      let role = null;
      if (f.roles.length) {
        role = extra.role || f.roles.find((r) => !state.dev.pins.some((x) => x.function === fn && x.role === r && x.gpio !== gpio));
        if (!role) {
          say(`Alle Rollen von „${f.label}“ sind schon vergeben.`, true);
          return false;
        }
      }
      const label = extra.label !== undefined ? extra.label : cur ? cur.label : null;
      state.dev.pins = [
        ...state.dev.pins.filter((x) => x.gpio !== gpio),
        { gpio, function: fn, role, label: label || null, risky_ack: ack },
      ];
      state.dirty = true;
      drawBoard();
      renderPanel();
      renderAssigned();
      syncDraftUi();
      say(`GPIO ${gpio}: ${f.label}${role ? " (" + role.toUpperCase() + ")" : ""} vorgemerkt. Zum Anwenden „Änderungen auf Gerät speichern“ klicken.`);
      return true;
    }

    async function removePin(gpio) {
      state.dev.pins = state.dev.pins.filter((x) => x.gpio !== gpio);
      state.dirty = true;
      drawBoard();
      renderPanel();
      renderAssigned();
      syncDraftUi();
      say(`GPIO ${gpio} im Entwurf entfernt (noch nicht auf Gerät gespeichert).`);
    }

    function markArmed() {
      rootEl.querySelectorAll(".chip").forEach((c) => {
        const armed = c.dataset.fn === state.armed;
        c.classList.toggle("armed", armed);
        c.setAttribute("aria-pressed", String(armed));
      });
    }

    function toggleArm(fn) {
      state.armed = state.armed === fn ? null : fn;
      markArmed();
      say(state.armed ? `„${fnById(fn).label}“ ausgewählt. Wähle jetzt einen Pin aus.` : "Auswahl aufgehoben.");
    }

    const pinAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".pin[data-gpio]:not(.nogpio)") || null;
    function setOver(node, fn) {
      rootEl.querySelectorAll(".drop-ok,.drop-bad").forEach((n) => n.classList.remove("drop-ok", "drop-bad"));
      if (node) node.classList.add(whyNot(state.pins[+node.dataset.gpio], fnById(fn)) ? "drop-bad" : "drop-ok");
    }

    function startDrag(ev, chip, fn) {
      if (ev.button > 0 || !state.dev) return;
      ev.preventDefault();
      const sx = ev.clientX;
      const sy = ev.clientY;
      let ghost = null;
      const move = (e) => {
        if (!ghost) {
          if (Math.hypot(e.clientX - sx, e.clientY - sy) < 6) return;
          ghost = chip.cloneNode(true);
          ghost.classList.add("ghostchip");
          document.body.append(ghost);
        }
        ghost.style.left = e.clientX + "px";
        ghost.style.top = e.clientY + "px";
        setOver(pinAt(e), fn);
      };
      const end = async (e) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", cancel);
        setOver(null, fn);
        if (!ghost) return toggleArm(fn);
        ghost.remove();
        const node = pinAt(e);
        if (node) await assign(+node.dataset.gpio, fn);
        else say("Abgebrochen: nicht auf einem Pin abgelegt.");
      };
      const cancel = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", cancel);
        setOver(null, fn);
        ghost && ghost.remove();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", cancel);
    }

    function buildPalette() {
      const pal = q("bePalette");
      pal.innerHTML = "";
      for (const f of state.fns) {
        const c = document.createElement("button");
        c.type = "button";
        c.className = "chip";
        c.dataset.fn = f.id;
        c.setAttribute("aria-pressed", "false");
        c.innerHTML = `<span class="fn-dot" style="background:${FN_COLOR[f.id]}"></span>${esc(f.label)}`;
        c.addEventListener("pointerdown", (ev) => startDrag(ev, c, f.id));
        c.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            toggleArm(f.id);
          }
        });
        pal.append(c);
      }
    }

    function buildLegend() {
      const i = (css, t) => `<span><i style="display:inline-block;${css}"></i>${t}</span>`;
      q("beLegend").innerHTML = [
        i("width:11px;height:11px;border-radius:50%;background:var(--gold)", "Ein-/Ausgang"),
        i("width:11px;height:11px;background:var(--gold)", "Nur Eingang"),
        i("width:8px;height:8px;border-radius:50%;background:#f59e0b", "ADC"),
        i("width:8px;height:8px;border-radius:50%;background:#ec4899", "Touch"),
        i("width:12px;height:12px;border-radius:50%;border:2px dashed #f59e0b", "Strapping"),
        i("width:12px;height:12px;border-radius:50%;border:2px solid #fb7185", "Flash (gesperrt)"),
        i("width:12px;height:12px;border-radius:50%;border:2px dotted #a855f7", "USB/Konsole"),
      ].join("");
    }

    const svg = q("beBoard");
    function setView() {
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    }
    function fit() {
      Object.assign(view, { x: 0, y: 0, w: full.w, h: full.h });
      setView();
    }
    function toSvg(cx, cy) {
      const pt = svg.createSVGPoint();
      pt.x = cx;
      pt.y = cy;
      return pt.matrixTransform(svg.getScreenCTM().inverse());
    }
    function zoomAt(f, px, py) {
      const nw = Math.min(Math.max(view.w * f, full.w / 6), full.w * 1.3);
      const k = nw / view.w;
      view.x = px - (px - view.x) * k;
      view.y = py - (py - view.y) * k;
      view.w *= k;
      view.h *= k;
      setView();
    }

    svg.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const p = toSvg(e.clientX, e.clientY);
        zoomAt(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.x, p.y);
      },
      { passive: false },
    );
    zIn.onclick = () => zoomAt(0.8, view.x + view.w / 2, view.y + view.h / 2);
    zOut.onclick = () => zoomAt(1.25, view.x + view.w / 2, view.y + view.h / 2);
    zReset.onclick = fit;

    const ptrs = new Map();
    let lastDist = 0;
    svg.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".pin")) return;
      svg.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        lastDist = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    svg.addEventListener("pointermove", (e) => {
      const prev = ptrs.get(e.pointerId);
      if (!prev) return;
      const r = svg.getBoundingClientRect();
      const s = Math.max(view.w / r.width, view.h / r.height);
      if (ptrs.size === 1) {
        view.x -= (e.clientX - prev.x) * s;
        view.y -= (e.clientY - prev.y) * s;
        setView();
      }
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const c = toSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
        if (lastDist) zoomAt(lastDist / d, c.x, c.y);
        lastDist = d;
      }
    });
    const endPtr = (e) => {
      ptrs.delete(e.pointerId);
      lastDist = 0;
    };
    svg.addEventListener("pointerup", endPtr);
    svg.addEventListener("pointercancel", endPtr);

    function activatePin(gpio) {
      if (state.armed) {
        const fn = state.armed;
        state.armed = null;
        markArmed();
        assign(gpio, fn);
        return;
      }
      state.sel = gpio;
      drawBoard();
      renderPanel();
      announce(`GPIO ${gpio} ausgewählt`);
      if (matchMedia("(max-width:1080px)").matches) {
        q("bePinInfo").scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    svg.addEventListener("click", (e) => {
      const n = e.target.closest(".pin[data-gpio]:not(.nogpio)");
      if (!n) return;
      activatePin(+n.dataset.gpio);
    });
    svg.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const n = e.target.closest(".pin[data-gpio]:not(.nogpio)");
      if (!n) return;
      e.preventDefault();
      activatePin(+n.dataset.gpio);
    });

    const tip = q("beTip");
    function pinSummary(p) {
      if (!p) return "<b>Versorgungs-/Systempin</b><br>Nicht zuweisbar.";
      const a = assignmentOf(p.gpio);
      return `<b>GPIO ${p.gpio}</b> ${p.label !== "GPIO" + p.gpio ? "· " + esc(p.label) : ""}<br>
        ${p.capabilities.map((c) => CAP_NAME[c]).join(", ") || "keine"}<br>
        ${p.flags.map((f) => FLAG_NAME[f]).join(", ")}
        ${p.notes ? "<br><span class='muted'>" + esc(p.notes) + "</span>" : ""}
        ${a ? `<br>Belegt: ${esc(fnById(a.function).label)}${a.role ? " " + esc(a.role) : ""}${a.label ? " · " + esc(a.label) : ""}` : ""}`;
    }

    svg.addEventListener("pointermove", (e) => {
      const n = e.pointerType === "mouse" ? e.target.closest(".pin") : null;
      if (!n) {
        tip.hidden = true;
        return;
      }
      const p = n.dataset.gpio === "" ? null : state.pins[+n.dataset.gpio];
      tip.innerHTML = pinSummary(p);
      tip.hidden = false;
      const r = q("beCanvas").getBoundingClientRect();
      tip.style.left = Math.min(e.clientX - r.left + 14, r.width - 276) + "px";
      tip.style.top = Math.min(e.clientY - r.top + 14, r.height - tip.offsetHeight - 6) + "px";
    });
    svg.addEventListener("pointerleave", () => {
      tip.hidden = true;
    });

    function drawPin(root, p) {
      const left = p.side === "left";
      const dir = left ? 1 : -1;
      const assignable = p.gpio !== null;
      const a = assignable ? assignmentOf(p.gpio) : null;
      const risky = assignable ? riskOf(p) : [];

      const gAttrs = {
        class: "pin" + (!assignable ? " nogpio" : "") + (state.sel === p.gpio && assignable ? " sel" : ""),
        transform: `translate(${p.x},${p.y})`,
        "data-gpio": p.gpio ?? "",
      };
      if (assignable) {
        const labelExtra = p.label && p.label !== `GPIO${p.gpio}` ? `, ${p.label}` : "";
        const assignedTxt = a ? `, belegt als ${fnById(a.function)?.label || a.function}${a.label ? " " + a.label : ""}` : ", frei";
        const riskTxt = risky.length ? `, Hinweis: ${risky.map((r) => FLAG_NAME[r]).join(", ")}` : "";
        gAttrs.tabindex = "0";
        gAttrs.role = "button";
        gAttrs["aria-label"] = `GPIO ${p.gpio}${labelExtra}${assignedTxt}${riskTxt}`;
        gAttrs["aria-pressed"] = String(state.sel === p.gpio);
      }

      const g = svgEl("g", gAttrs, root);
      const ringAttr = { class: "ring", r: 10.5, fill: "none", stroke: "transparent", "stroke-width": 2 };
      if (p.flags.includes("flash")) ringAttr.stroke = "#fb7185";
      else if (p.flags.includes("strapping")) Object.assign(ringAttr, { stroke: "#f59e0b", "stroke-dasharray": "3 2" });
      else if (p.flags.includes("usb")) Object.assign(ringAttr, { stroke: "#a855f7", "stroke-dasharray": "1 3" });
      if (assignable) svgEl("circle", ringAttr, g);

      const fill = a ? FN_COLOR[a.function] : !assignable ? "#8a97a6" : "var(--gold)";
      if (!assignable) svgEl("circle", { r: 4, fill }, g);
      else if (p.flags.includes("input_only")) svgEl("rect", { class: "pinbody", x: -6, y: -6, width: 12, height: 12, fill }, g);
      else svgEl("circle", { class: "pinbody", r: 6, fill }, g);

      svgEl("circle", { r: 15, fill: "transparent" }, g);
      const tx = svgEl("text", { class: "silk", x: 15 * dir, y: 4, "text-anchor": left ? "start" : "end" }, g);
      const num = !assignable ? p.label : String(p.gpio);
      const b = svgEl("tspan", { "font-weight": 700 }, tx);
      b.textContent = num;
      if (assignable && p.label !== `GPIO${p.gpio}`) {
        const l = svgEl("tspan", { dx: 4 }, tx);
        l.textContent = p.label;
      }
      if (assignable && p.capabilities.includes("adc")) svgEl("circle", { cx: 60 * dir, r: 3, fill: "#f59e0b" }, g);
      if (assignable && p.capabilities.includes("touch")) svgEl("circle", { cx: 69 * dir, r: 3, fill: "#ec4899" }, g);

      if (a) {
        let txt = FN_SHORT[a.function] + (a.role ? " " + a.role.toUpperCase() : "") + (a.label ? " · " + a.label : "");
        if (txt.length > 18) txt = txt.slice(0, 17) + "…";
        const bw = txt.length * 7.2 + 16;
        const bx = left ? -(18 + bw + 10) : 18 + 10;
        const box = svgEl("g", { class: "tagbox" }, g);
        svgEl("line", { x1: 8 * -dir, y1: 0, x2: (18 + 10) * -dir, y2: 0, stroke: FN_COLOR[a.function], "stroke-width": 2 }, box);
        svgEl("rect", { x: bx, y: -11, width: bw, height: 22, rx: 5, fill: FN_COLOR[a.function] }, box);
        const t = svgEl(
          "text",
          { x: bx + 8, y: 4, fill: "#fff", "font-size": 12.5, "font-weight": 600, "font-family": "'Plus Jakarta Sans',system-ui,sans-serif" },
          box,
        );
        t.textContent = txt;
      }
    }

    function drawBoard() {
      const b = state.board;
      const { w, h } = b.size;
      svg.innerHTML = "";
      full = { w: w + MARGIN * 2, h: h + 40 };
      const root = svgEl("g", { transform: `translate(${MARGIN},20)` }, svg);
      svgEl("rect", { class: "pcb", x: 0, y: 0, width: w, height: h, rx: 10 }, root);
      const top = b.usb_edge !== "bottom";
      svgEl("rect", { x: w / 2 - 22, y: top ? -6 : h - 12, width: 44, height: 18, rx: 3, fill: "#b9c2cb", stroke: "#0006" }, root);
      const mh = Math.min(h * 0.42, 130);
      const mw = Math.max(40, w - 150);
      svgEl(
        "rect",
        { x: (w - mw) / 2, y: top ? h - mh - 14 : 14, width: mw, height: mh, rx: 4, fill: "#0003", stroke: "var(--silk)", "stroke-dasharray": "4 3", opacity: 0.65 },
        root,
      );
      const t = svgEl("text", { class: "silk", x: w / 2, y: top ? 40 : h - 30, "text-anchor": "middle" }, root);
      t.textContent = b.name;
      for (const p of b.pins) {
        if (p.variants && !p.variants.includes(state.dev.variant)) continue;
        drawPin(root, p.gpio === null ? p : state.pins[p.gpio]);
      }
    }

    function renderPanel() {
      const box = q("bePinInfo");
      if (!state.dev || state.sel === null || !state.pins[state.sel]) {
        box.innerHTML = "<h2>Pin-Details</h2><p class='muted'>Noch kein Pin gewählt. Wähle einen Pin auf der Platine aus.</p>";
        return;
      }
      const p = state.pins[state.sel];
      const a = assignmentOf(p.gpio);
      const opts = state.fns
        .map((f) => {
          const w = whyNot(p, f);
          return `<option value="${f.id}" ${w ? "disabled" : ""} ${a && a.function === f.id ? "selected" : ""}>${esc(f.label)}${w ? " (nicht möglich)" : ""}</option>`;
        })
        .join("");

      box.innerHTML = `<h2>GPIO ${p.gpio}${p.label !== "GPIO" + p.gpio ? " · " + esc(p.label) : ""}</h2>
        <div class="tags">${p.capabilities.map((c) => `<span class="tag">${CAP_NAME[c]}</span>`).join("")}${p.flags.map((f) => `<span class="tag ${RISKY.includes(f) ? "risk" : ""}">${FLAG_NAME[f]}</span>`).join("")}</div>
        ${p.notes ? `<p class="small muted">${esc(p.notes)}</p>` : ""}
        ${p.verified ? "" : `<p class="small meta-warn">Dieser Pin ist nicht gegen die offizielle Doku verifiziert.</p>`}
        <form id="bePinForm">
          <label>Funktion <select name="fn"><option value="">– keine –</option>${opts}</select></label>
          <label id="beRoleWrap" hidden>Rolle <select name="role"></select></label>
          <label>Bezeichnung (z. B. „Rot“) <input name="label" maxlength="40" value="${esc(a ? a.label : "")}"></label>
          <div class="btns" style="justify-content:flex-end">${a ? '<button type="button" id="beRmPin" class="ghost">Entfernen</button>' : ""}<button class="primary" type="submit">Übernehmen</button></div>
        </form>`;

      const form = q("bePinForm");
      const syncRole = () => {
        const f = fnById(form.fn.value);
        const rw = q("beRoleWrap");
        rw.hidden = !f || !f.roles.length;
        if (!rw.hidden) {
          form.role.innerHTML = f.roles.map((r) => `<option value="${r}" ${a && a.role === r ? "selected" : ""}>${r.toUpperCase()}</option>`).join("");
        }
      };
      form.fn.onchange = syncRole;
      syncRole();
      form.onsubmit = (ev) => {
        ev.preventDefault();
        if (!form.fn.value) return say("Wähle eine Funktion oder nutze „Entfernen“.", true);
        assign(p.gpio, form.fn.value, { role: form.role.value || undefined, label: form.label.value.trim() });
      };
      if (a) q("beRmPin").onclick = () => removePin(p.gpio);
    }

    function renderAssigned() {
      const ul = q("beAssigned");
      ul.innerHTML = "";
      if (!state.dev || !state.dev.pins.length) {
        ul.innerHTML = "<li class='muted'>Noch nichts belegt.</li>";
        return;
      }
      for (const a of [...state.dev.pins].sort((x, y) => x.gpio - y.gpio)) {
        const li = document.createElement("li");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "bpick";
        cb.value = String(a.gpio);
        cb.setAttribute("aria-label", `GPIO ${a.gpio} für Bündel auswählen`);
        cb.style.width = "17px";
        cb.style.height = "17px";

        const dot = document.createElement("span");
        dot.className = "fn-dot";
        dot.style.background = FN_COLOR[a.function];

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "item";
        btn.textContent = `GPIO ${a.gpio} · ${fnById(a.function)?.label || a.function}${a.role ? " " + a.role.toUpperCase() : ""}${a.label ? " · " + a.label : ""}`;
        btn.onclick = () => {
          state.sel = a.gpio;
          drawBoard();
          renderPanel();
        };

        li.append(cb, dot, btn);
        ul.append(li);
      }
    }

    async function selectDevice(id) {
      const d = state.devices.find((x) => x.id === id);
      if (!d) return false;
      if (!state.boardCache[d.board_id]) state.boardCache[d.board_id] = await api(`/api/boards/${d.board_id}`);
      state.dev = d;
      state.savedPins = JSON.parse(JSON.stringify(d.pins || []));
      state.dirty = false;
      state.board = state.boardCache[d.board_id];
      state.sel = null;
      state.armed = null;
      state.pins = effPins(state.board, d.variant);
      q("beEmpty").hidden = true;
      q("beGrid").hidden = false;
      q("beDevName").textContent = d.name;
      q("beSubMeta").textContent = `Aktiver Mikrocontroller: ${d.name}`;
      const v = state.board.variants.find((x) => x.id === d.variant);
      q("beDevBoard").textContent = `${state.board.name} · Variante ${d.variant} (${v ? v.name : ""})`;
      q("beUnverified").hidden = state.board.verified;
      const note = q("beBoardNote");
      note.textContent = (state.board.verified ? "" : "Pinbelegung nicht verifiziert. ") + (state.board.notes || "");
      note.hidden = !note.textContent;
      say("");
      markArmed();
      drawBoard();
      fit();
      renderPanel();
      renderAssigned();
      syncDraftUi();
      return true;
    }

    q("beBundleForm").onsubmit = async (ev) => {
      ev.preventDefault();
      if (!state.dev) return say("Bitte zuerst ein Gerät auswählen.", true);
      if (state.dirty) {
        const savedOk = await commitDraftPins();
        if (!savedOk) return;
      }
      const pins = [...rootEl.querySelectorAll(".bpick:checked")].map((c) => Number(c.value));
      if (!pins.length) return say("Bitte mindestens einen belegten Pin anhaken.", true);
      const f = ev.target;
      try {
        await api("/api/admin/bundles", "POST", {
          device_id: state.dev.id,
          name: f.name.value.trim(),
          type: f.type.value,
          pins,
          options: { order: f.order.value, invert: f.invert.checked },
        });
        f.reset();
        rootEl.querySelectorAll(".bpick:checked").forEach((c) => {
          c.checked = false;
        });
        say("Bündel angelegt und im Dashboard verfügbar.");
        toast("Bündel angelegt.");
      } catch (e) {
        const errs = e.detail?.errors || [e.message];
        say(errs.join(" "), true);
      }
    };

    [state.fns, state.boards, state.devices] = await Promise.all([
      api("/api/pin-functions"),
      api("/api/boards"),
      api("/api/devices"),
    ]);
    buildPalette();
    buildLegend();

    const targetId =
      initialDeviceId && state.devices.some((d) => d.id === initialDeviceId)
        ? initialDeviceId
        : state.devices[0]?.id;

    if (targetId) {
      await selectDevice(targetId);
    } else {
      q("beEmpty").hidden = false;
      q("beGrid").hidden = true;
      syncDraftUi();
    }

    return {
      fit: () => state.dev && fit(),
      zoomIn: () => state.dev && zoomAt(0.8, view.x + view.w / 2, view.y + view.h / 2),
      zoomOut: () => state.dev && zoomAt(1.25, view.x + view.w / 2, view.y + view.h / 2),
      hasDevice: () => Boolean(state.dev),
      deviceName: () => state.dev?.name || "",
      isDirty: () => Boolean(state.dirty),
      saveDraft: commitDraftPins,
    };
  };
})();
