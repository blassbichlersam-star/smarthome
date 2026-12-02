"use strict";
const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const MARGIN = 150; // Platz links/rechts vom Board für die Belegungs-Schilder
const RISKY = ["strapping", "flash", "usb"];
const FN_COLOR = { digital_out: "#10b981", pwm_out: "#0ea5e9", digital_in: "#3b82f6", adc: "#f59e0b",
  button: "#6366f1", i2c: "#ec4899", spi: "#84cc16", uart: "#f97316" };
const FN_SHORT = { digital_out: "Aus", pwm_out: "PWM", digital_in: "Ein", adc: "ADC", button: "Taster",
  i2c: "I²C", spi: "SPI", uart: "UART" };
const CAP_NAME = { digital_in: "Digital ein", digital_out: "Digital aus", pwm: "PWM", adc: "ADC", touch: "Touch",
  i2c: "I²C", spi: "SPI", uart: "UART" };
const FLAG_NAME = { strapping: "Strapping-Pin", input_only: "Nur Eingang", flash: "Flash-Pin", usb: "USB/Konsole",
  onboard_led: "Onboard-LED", onboard_button: "Onboard-Taster" };

const state = { fns: [], boards: [], devices: [], boardCache: {}, dev: null, board: null, pins: {}, sel: null, armed: null };
const view = { x: 0, y: 0, w: 1, h: 1 };
let full = { w: 1, h: 1 };

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fnById = (id) => state.fns.find((f) => f.id === id);
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.append(e);
  return e;
}
function say(msg, bad = false) { const s = $("#status"); s.textContent = msg; s.className = bad ? "bad" : ""; }

let memTok = "";
function getTok() {
  if (memTok) return memTok;
  try { return sessionStorage.getItem("sh_tok") || ""; } catch { return ""; }
}
function setTok(t) {
  memTok = t || "";
  try { if (t) sessionStorage.setItem("sh_tok", t); else sessionStorage.removeItem("sh_tok"); } catch {}
}

async function api(method, url, body) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const tok = getTok();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401 && url !== "/api/login") { setTok(""); showLogin(); throw Object.assign(new Error("401"), { errors: ["Bitte neu anmelden."] }); }
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) {
    const d = data && data.detail;
    throw Object.assign(new Error(String(r.status)), { errors: (d && d.errors) || [typeof d === "string" ? d : "Fehler " + r.status] });
  }
  return data;
}

/* ---------- Theme / Login ---------- */
function applyTheme(t) { if (t) document.documentElement.dataset.theme = t; }
try { applyTheme(localStorage.getItem("theme")); } catch (e) { /* ohne Speicher weiter */ }
$("#theme").onclick = () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  const t = dark ? "light" : "dark";
  applyTheme(t);
  try { localStorage.setItem("theme", t); } catch (e) { /* egal */ }
};
function showLogin() { $("#login").hidden = false; $("#app").hidden = true; $("#logout").hidden = true; $("#who").textContent = ""; }
$("#loginForm").onsubmit = async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  try {
    const res = await api("POST", "/api/login", { name: f.get("name"), password: f.get("password") });
    if (res && res.token) setTok(res.token);
    ev.target.reset(); $("#loginErr").textContent = ""; await start();
  }
  catch (e) { $("#loginErr").textContent = e.errors[0]; }
};
$("#logout").onclick = async () => { await api("POST", "/api/logout").catch(() => {}); setTok(""); showLogin(); };

async function start() {
  let me;
  try { me = await api("GET", "/api/me"); } catch (e) { return showLogin(); }
  $("#who").textContent = `${me.name} (${me.role === "admin" ? "Admin" : "Benutzer"})`;
  $("#logout").hidden = false; $("#login").hidden = true;
  if (me.role !== "admin") { // Pin-Konfiguration ist Admin-Sache; die Oberfläche blendet nur aus, der Server prüft ohnehin
    $("#app").hidden = false; $("#app").innerHTML = '<div class="card">Die Board-Konfiguration ist nur für Admins verfügbar.</div>'; return;
  }
  $("#app").hidden = false;
  [state.fns, state.boards, state.devices] = await Promise.all([api("GET", "/api/pin-functions"), api("GET", "/api/boards"), api("GET", "/api/devices")]);
  buildPalette(); buildLegend(); fillBoardSelect(); renderDevices();
  if (state.devices.length) selectDevice(state.devices[0].id);
}

/* ---------- Geräte ---------- */
function fillBoardSelect() {
  $("#boardSel").innerHTML = state.boards.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}${b.verified ? "" : " (unverifiziert)"}</option>`).join("");
  fillVariants();
}
function fillVariants() {
  const b = state.boards.find((x) => x.id === $("#boardSel").value);
  $("#variantSel").innerHTML = b.variants.map((v) => `<option value="${v.id}">${esc(v.id)} · ${esc(v.name)}</option>`).join("");
  showDiff();
}
function showDiff() {
  const b = state.boards.find((x) => x.id === $("#boardSel").value);
  const v = b.variants.find((x) => x.id === $("#variantSel").value);
  $("#variantDiff").textContent = v ? v.diff : "";
}
$("#boardSel").onchange = fillVariants;
$("#variantSel").onchange = showDiff;
$("#newDev").onsubmit = async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  try {
    const d = await api("POST", "/api/devices", { name: f.get("name"), board_id: f.get("board"), variant: f.get("variant") });
    state.devices.push(d); renderDevices(); selectDevice(d.id);
  } catch (e) { say(e.errors.join(" "), true); }
};
function renderDevices() {
  const ul = $("#devices"); ul.innerHTML = "";
  $("#noDevices").hidden = state.devices.length > 0;
  for (const d of state.devices) {
    const b = state.boards.find((x) => x.id === d.board_id);
    const li = document.createElement("li");
    if (state.dev && state.dev.id === d.id) li.className = "sel";
    li.innerHTML = `<button class="item" type="button">${esc(d.name)}<br><span class="muted small">${esc(b ? b.name : d.board_id)} · ${esc(d.variant)}</span></button>
      <button class="ghost" type="button" aria-label="${esc(d.name)} löschen">✕</button>`;
    li.children[0].onclick = () => selectDevice(d.id);
    li.children[1].onclick = async () => {
      if (!confirm(`„${d.name}“ löschen?`)) return;
      await api("DELETE", `/api/devices/${d.id}`);
      state.devices = state.devices.filter((x) => x.id !== d.id);
      if (state.dev && state.dev.id === d.id) { state.dev = null; $("#editor").hidden = true; $("#empty").hidden = false; }
      renderDevices(); renderPanel(); renderAssigned();
    };
    ul.append(li);
  }
}

async function selectDevice(id) {
  const d = state.devices.find((x) => x.id === id);
  if (!state.boardCache[d.board_id]) state.boardCache[d.board_id] = await api("GET", `/api/boards/${d.board_id}`);
  state.dev = d; state.board = state.boardCache[d.board_id]; state.sel = null; state.armed = null;
  state.pins = effPins(state.board, d.variant);
  $("#empty").hidden = true; $("#editor").hidden = false;
  $("#devName").textContent = d.name;
  const v = state.board.variants.find((x) => x.id === d.variant);
  $("#devBoard").textContent = `${state.board.name} · Variante ${d.variant} (${v ? v.name : ""})`;
  $("#unverified").hidden = state.board.verified;
  const note = $("#boardNote");
  note.hidden = !state.board.notes && state.board.verified;
  note.textContent = (state.board.verified ? "" : "Pinout nicht verifiziert. ") + (state.board.notes || "");
  note.hidden = !note.textContent;
  say("");
  renderDevices(); markArmed(); drawBoard(); fit(); renderPanel(); renderAssigned();
}

function effPins(board, variant) {
  const m = {};
  for (const p of board.pins) {
    if (p.gpio === null || (p.variants && !p.variants.includes(variant))) continue;
    m[p.gpio] = { ...p, flags: [...new Set([...p.flags, ...((p.variant_flags || {})[variant] || [])])] };
  }
  return m;
}

/* ---------- Regeln (Spiegel der Server-Prüfung; der Server entscheidet) ---------- */
function whyNot(p, f) {
  if (p.capabilities.includes(f.cap)) return null;
  if (p.flags.includes("input_only")) return `GPIO ${p.gpio} ist ein reiner Eingang und kann nicht als „${f.label}“ dienen.`;
  if (f.cap === "adc" && /ADC2/.test(p.notes)) return `GPIO ${p.gpio} liegt an ADC2, der bei aktivem WLAN nicht nutzbar ist.`;
  return `GPIO ${p.gpio} unterstützt „${f.label}“ nicht.`;
}
const riskOf = (p) => p.flags.filter((x) => RISKY.includes(x));
const assignmentOf = (g) => state.dev.pins.find((x) => x.gpio === g);

function confirmRisky(p, risky) {
  const dlg = $("#dlg");
  $("#dlgTitle").textContent = `GPIO ${p.gpio} ist riskant`;
  $("#dlgText").textContent = `${risky.map((r) => FLAG_NAME[r]).join(", ")}. ${p.notes || ""} Das Gerät kann beim Start nicht booten oder die Konsole verlieren.`;
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((res) => dlg.addEventListener("close", () => res(dlg.returnValue === "ok"), { once: true }));
}

async function assign(gpio, fn, extra = {}) {
  const p = state.pins[gpio], f = fnById(fn), cur = assignmentOf(gpio);
  const why = whyNot(p, f);
  if (why) { say(why, true); return false; }
  let ack = cur ? !!cur.risky_ack : false;
  const risky = riskOf(p);
  if (risky.length && !ack) { ack = await confirmRisky(p, risky); if (!ack) return false; }
  let role = null;
  if (f.roles.length) {
    role = extra.role || f.roles.find((r) => !state.dev.pins.some((x) => x.function === fn && x.role === r && x.gpio !== gpio));
    if (!role) { say(`Alle Rollen von „${f.label}“ sind schon vergeben.`, true); return false; }
  }
  const label = extra.label !== undefined ? extra.label : (cur ? cur.label : null);
  const ok = await save([...state.dev.pins.filter((x) => x.gpio !== gpio), { gpio, function: fn, role, label: label || null, risky_ack: ack }]);
  if (ok) say(`GPIO ${gpio}: ${f.label}${role ? " (" + role.toUpperCase() + ")" : ""} zugewiesen.`);
  return ok;
}
async function removePin(gpio) { if (await save(state.dev.pins.filter((x) => x.gpio !== gpio))) say(`GPIO ${gpio} ist wieder frei.`); }
async function save(list) {
  try {
    const d = await api("PUT", `/api/devices/${state.dev.id}/pins`, { pins: list });
    state.dev.pins = d.pins;
    drawBoard(); renderPanel(); renderAssigned();
    return true;
  } catch (e) { say(e.errors.join(" "), true); return false; }
}

/* ---------- Palette (Drag & Drop per Pointer-Events: Maus und Touch) ---------- */
function buildPalette() {
  const pal = $("#palette"); pal.innerHTML = "";
  for (const f of state.fns) {
    const c = document.createElement("div");
    c.className = "chip"; c.dataset.fn = f.id; c.tabIndex = 0; c.setAttribute("role", "button");
    c.innerHTML = `<span class="dot" style="background:${FN_COLOR[f.id]}"></span>${esc(f.label)}`;
    c.addEventListener("pointerdown", (ev) => startDrag(ev, c, f.id));
    c.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleArm(f.id); } });
    pal.append(c);
  }
}
function toggleArm(fn) {
  state.armed = state.armed === fn ? null : fn;
  markArmed();
  say(state.armed ? `„${fnById(fn).label}“ gewählt. Tippe jetzt einen Pin an.` : "");
}
function markArmed() { document.querySelectorAll(".chip").forEach((c) => c.classList.toggle("armed", c.dataset.fn === state.armed)); }
const pinAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".pin[data-gpio]:not(.nogpio)") || null;
function setOver(node, fn) {
  document.querySelectorAll(".drop-ok,.drop-bad").forEach((n) => n.classList.remove("drop-ok", "drop-bad"));
  if (node) node.classList.add(whyNot(state.pins[+node.dataset.gpio], fnById(fn)) ? "drop-bad" : "drop-ok");
}
function startDrag(ev, chip, fn) {
  if (ev.button > 0 || !state.dev) return;
  ev.preventDefault();
  const sx = ev.clientX, sy = ev.clientY;
  let ghost = null;
  const move = (e) => {
    if (!ghost) {
      if (Math.hypot(e.clientX - sx, e.clientY - sy) < 6) return;
      ghost = chip.cloneNode(true); ghost.classList.add("ghostchip"); document.body.append(ghost);
    }
    ghost.style.left = e.clientX + "px"; ghost.style.top = e.clientY + "px";
    setOver(pinAt(e), fn);
  };
  const end = async (e) => {
    window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", cancel);
    setOver(null, fn);
    if (!ghost) return toggleArm(fn); // kurzer Tipp: Funktion vormerken
    ghost.remove();
    const node = pinAt(e);
    if (node) await assign(+node.dataset.gpio, fn);
    else say("Abgebrochen: nicht auf einem Pin abgelegt.");
  };
  const cancel = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", cancel); setOver(null, fn); ghost && ghost.remove(); };
  window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", cancel);
}

/* ---------- SVG-Board ---------- */
function drawBoard() {
  const svg = $("#board"), b = state.board, { w, h } = b.size;
  svg.innerHTML = "";
  full = { w: w + MARGIN * 2, h: h + 40 };
  const root = el("g", { transform: `translate(${MARGIN},20)` }, svg);
  el("rect", { class: "pcb", x: 0, y: 0, width: w, height: h, rx: 10 }, root);
  const top = b.usb_edge !== "bottom";
  el("rect", { x: w / 2 - 22, y: top ? -6 : h - 12, width: 44, height: 18, rx: 3, fill: "#b9c2cb", stroke: "#0006" }, root);
  const mh = Math.min(h * 0.42, 130), mw = Math.max(40, w - 150);
  el("rect", { x: (w - mw) / 2, y: top ? h - mh - 14 : 14, width: mw, height: mh, rx: 4, fill: "#0003", stroke: "var(--silk)", "stroke-dasharray": "4 3", opacity: 0.6 }, root);
  const t = el("text", { class: "silk", x: w / 2, y: top ? 40 : h - 30, "text-anchor": "middle" }, root);
  t.textContent = b.name;
  for (const p of b.pins) {
    if (p.variants && !p.variants.includes(state.dev.variant)) continue;
    drawPin(root, p.gpio === null ? p : state.pins[p.gpio], w);
  }
}
function drawPin(root, p, w) {
  const left = p.side === "left", dir = left ? 1 : -1;
  const g = el("g", { class: "pin" + (p.gpio === null ? " nogpio" : "") + (state.sel === p.gpio && p.gpio !== null ? " sel" : ""), transform: `translate(${p.x},${p.y})`, "data-gpio": p.gpio ?? "" }, root);
  const a = p.gpio === null ? null : assignmentOf(p.gpio);
  const ringAttr = { class: "ring", r: 10, fill: "none", stroke: "transparent", "stroke-width": 2 };
  if (p.flags.includes("flash")) ringAttr.stroke = "#ff5d4f";
  else if (p.flags.includes("strapping")) Object.assign(ringAttr, { stroke: "#f5a623", "stroke-dasharray": "3 2" });
  else if (p.flags.includes("usb")) Object.assign(ringAttr, { stroke: "#b48cff", "stroke-dasharray": "1 3" });
  if (p.gpio !== null) el("circle", ringAttr, g);
  const fill = a ? FN_COLOR[a.function] : p.gpio === null ? "#8a97a6" : "var(--gold)";
  if (p.gpio === null) el("circle", { r: 4, fill }, g);
  else if (p.flags.includes("input_only")) el("rect", { class: "pinbody", x: -6, y: -6, width: 12, height: 12, fill }, g);
  else el("circle", { class: "pinbody", r: 6, fill }, g);
  el("circle", { r: 15, fill: "transparent" }, g); // große Trefferfläche für Touch
  const tx = el("text", { class: "silk", x: 15 * dir, y: 4, "text-anchor": left ? "start" : "end" }, g);
  const num = p.gpio === null ? p.label : String(p.gpio);
  const b = el("tspan", { "font-weight": 700 }, tx); b.textContent = num;
  if (p.gpio !== null && p.label !== `GPIO${p.gpio}`) { const l = el("tspan", { dx: 4 }, tx); l.textContent = p.label; }
  if (p.gpio !== null && p.capabilities.includes("adc")) el("circle", { cx: 56 * dir, r: 3, fill: "#f2a43a" }, g);
  if (p.gpio !== null && p.capabilities.includes("touch")) el("circle", { cx: 65 * dir, r: 3, fill: "#f06fb0" }, g);
  if (a) { // Schild außerhalb des Boards
    let txt = FN_SHORT[a.function] + (a.role ? " " + a.role.toUpperCase() : "") + (a.label ? " · " + a.label : "");
    if (txt.length > 18) txt = txt.slice(0, 17) + "…";
    const bw = txt.length * 6.6 + 14, bx = left ? -(18 + bw + 10) : 18 + 10;
    const box = el("g", { class: "tagbox" }, g);
    el("line", { x1: 8 * -dir, y1: 0, x2: (18 + 10) * -dir, y2: 0, stroke: FN_COLOR[a.function], "stroke-width": 2 }, box);
    el("rect", { x: bx, y: -10, width: bw, height: 20, rx: 5, fill: FN_COLOR[a.function] }, box);
    const t = el("text", { x: bx + 7, y: 4, fill: "#fff", "font-size": 11.5, "font-weight": 600, "font-family": "'Plus Jakarta Sans',system-ui,sans-serif" }, box);
    t.textContent = txt;
  }
}

/* Zoom/Pan: Mausrad, Pinch, Ziehen auf dem Hintergrund */
const svg = $("#board");
function setView() { svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`); }
function fit() { Object.assign(view, { x: 0, y: 0, w: full.w, h: full.h }); setView(); }
function toSvg(cx, cy) { const pt = svg.createSVGPoint(); pt.x = cx; pt.y = cy; return pt.matrixTransform(svg.getScreenCTM().inverse()); }
function zoomAt(f, px, py) {
  const nw = Math.min(Math.max(view.w * f, full.w / 6), full.w * 1.3), k = nw / view.w;
  view.x = px - (px - view.x) * k; view.y = py - (py - view.y) * k; view.w *= k; view.h *= k; setView();
}
svg.addEventListener("wheel", (e) => { e.preventDefault(); const p = toSvg(e.clientX, e.clientY); zoomAt(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.x, p.y); }, { passive: false });
$("#zIn").onclick = () => zoomAt(0.8, view.x + view.w / 2, view.y + view.h / 2);
$("#zOut").onclick = () => zoomAt(1.25, view.x + view.w / 2, view.y + view.h / 2);
$("#zReset").onclick = fit;
const ptrs = new Map();
let panMoved = false, lastDist = 0;
svg.addEventListener("pointerdown", (e) => {
  if (e.target.closest(".pin")) return;
  svg.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); panMoved = false;
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; lastDist = Math.hypot(a.x - b.x, a.y - b.y); }
});
svg.addEventListener("pointermove", (e) => {
  const prev = ptrs.get(e.pointerId);
  if (!prev) return;
  const r = svg.getBoundingClientRect(), s = Math.max(view.w / r.width, view.h / r.height);
  if (ptrs.size === 1) { view.x -= (e.clientX - prev.x) * s; view.y -= (e.clientY - prev.y) * s; setView(); panMoved = true; }
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), c = toSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
    if (lastDist) zoomAt(lastDist / d, c.x, c.y);
    lastDist = d;
  }
});
const endPtr = (e) => { ptrs.delete(e.pointerId); lastDist = 0; };
svg.addEventListener("pointerup", endPtr); svg.addEventListener("pointercancel", endPtr);

/* Klick, Hover-Info */
svg.addEventListener("click", (e) => {
  const n = e.target.closest(".pin[data-gpio]:not(.nogpio)");
  if (!n) return;
  const gpio = +n.dataset.gpio;
  if (state.armed) { const fn = state.armed; state.armed = null; markArmed(); assign(gpio, fn); return; }
  state.sel = gpio; drawBoard(); renderPanel();
  if (matchMedia("(max-width:1000px)").matches) $("#panel").scrollIntoView({ behavior: "smooth", block: "start" });
});
const tip = $("#tip");
svg.addEventListener("pointermove", (e) => {
  const n = e.pointerType === "mouse" ? e.target.closest(".pin") : null;
  if (!n) { tip.hidden = true; return; }
  const p = n.dataset.gpio === "" ? state.board.pins.find((x) => x.gpio === null && x.label) : state.pins[+n.dataset.gpio];
  tip.innerHTML = pinSummary(n.dataset.gpio === "" ? null : p, n);
  tip.hidden = false;
  const r = $("#canvas").getBoundingClientRect();
  tip.style.left = Math.min(e.clientX - r.left + 14, r.width - 270) + "px";
  tip.style.top = Math.min(e.clientY - r.top + 14, r.height - tip.offsetHeight - 4) + "px";
});
svg.addEventListener("pointerleave", () => { tip.hidden = true; });
function pinSummary(p, node) {
  if (!p) return "<b>Versorgungs-/Systempin</b><br>Nicht zuweisbar.";
  const a = assignmentOf(p.gpio);
  return `<b>GPIO ${p.gpio}</b> ${p.label !== "GPIO" + p.gpio ? "· " + esc(p.label) : ""}<br>
    ${p.capabilities.map((c) => CAP_NAME[c]).join(", ") || "keine"}<br>
    ${p.flags.map((f) => FLAG_NAME[f]).join(", ")}
    ${p.notes ? "<br><span class='muted'>" + esc(p.notes) + "</span>" : ""}
    ${a ? `<br>Belegt: ${esc(fnById(a.function).label)}${a.role ? " " + esc(a.role) : ""}${a.label ? " · " + esc(a.label) : ""}` : ""}`;
}

function buildLegend() {
  const i = (css, t) => `<span><i style="display:inline-block;${css}"></i>${t}</span>`;
  $("#legend").innerHTML = [
    i("width:11px;height:11px;border-radius:50%;background:var(--gold)", "Ein-/Ausgang"),
    i("width:11px;height:11px;background:var(--gold)", "nur Eingang"),
    i("width:7px;height:7px;border-radius:50%;background:#f2a43a", "ADC"),
    i("width:7px;height:7px;border-radius:50%;background:#f06fb0", "Touch"),
    i("width:12px;height:12px;border-radius:50%;border:2px dashed #f5a623", "Strapping"),
    i("width:12px;height:12px;border-radius:50%;border:2px solid #ff5d4f", "Flash (gesperrt)"),
    i("width:12px;height:12px;border-radius:50%;border:2px dotted #b48cff", "USB/Konsole"),
  ].join("");
}

/* ---------- Seitenleiste rechts ---------- */
function renderPanel() {
  const box = $("#pinInfo");
  if (!state.dev || state.sel === null || !state.pins[state.sel]) { box.innerHTML = "<h2>Pin</h2><p class='muted'>Noch kein Pin gewählt. Tippe einen Pin im Board an.</p>"; return; }
  const p = state.pins[state.sel], a = assignmentOf(p.gpio);
  const opts = state.fns.map((f) => { const w = whyNot(p, f); return `<option value="${f.id}" ${w ? "disabled" : ""} ${a && a.function === f.id ? "selected" : ""}>${esc(f.label)}${w ? " (nicht möglich)" : ""}</option>`; }).join("");
  box.innerHTML = `<h2>GPIO ${p.gpio}${p.label !== "GPIO" + p.gpio ? " · " + esc(p.label) : ""}</h2>
    <div class="tags">${p.capabilities.map((c) => `<span class="tag">${CAP_NAME[c]}</span>`).join("")}${p.flags.map((f) => `<span class="tag ${RISKY.includes(f) ? "risk" : ""}">${FLAG_NAME[f]}</span>`).join("")}</div>
    ${p.notes ? `<p class="small muted">${esc(p.notes)}</p>` : ""}
    ${p.verified ? "" : `<p class="small" style="color:var(--warn)">Dieser Pin ist nicht gegen die offizielle Doku verifiziert.</p>`}
    <form id="pinForm">
      <label>Funktion <select name="fn"><option value="">– keine –</option>${opts}</select></label>
      <label id="roleWrap" hidden>Rolle <select name="role"></select></label>
      <label>Bezeichnung (z. B. „Rot“) <input name="label" maxlength="40" value="${esc(a ? a.label : "")}"></label>
      <div class="row">${a ? '<button type="button" id="rm" class="ghost">Entfernen</button>' : ""}<button class="primary">Übernehmen</button></div>
    </form>`;
  const form = $("#pinForm");
  const syncRole = () => {
    const f = fnById(form.fn.value), rw = $("#roleWrap");
    rw.hidden = !f || !f.roles.length;
    if (!rw.hidden) form.role.innerHTML = f.roles.map((r) => `<option value="${r}" ${a && a.role === r ? "selected" : ""}>${r.toUpperCase()}</option>`).join("");
  };
  form.fn.onchange = syncRole; syncRole();
  form.onsubmit = (ev) => {
    ev.preventDefault();
    if (!form.fn.value) return say("Wähle eine Funktion, oder nutze „Entfernen“.", true);
    assign(p.gpio, form.fn.value, { role: form.role.value || undefined, label: form.label.value.trim() });
  };
  if (a) $("#rm").onclick = () => removePin(p.gpio);
}
function renderAssigned() {
  const ul = $("#assigned"); ul.innerHTML = "";
  if (!state.dev || !state.dev.pins.length) { ul.innerHTML = "<li class='muted'>Noch nichts belegt.</li>"; return; }
  for (const a of [...state.dev.pins].sort((x, y) => x.gpio - y.gpio)) {
    const li = document.createElement("li");
    li.innerHTML = `<input type="checkbox" class="bpick" value="${a.gpio}" style="width:auto;margin:0" aria-label="GPIO ${a.gpio} für Bundle wählen"><span class="dot" style="background:${FN_COLOR[a.function]}"></span><button class="item" type="button">GPIO ${a.gpio} · ${esc(fnById(a.function).label)}${a.role ? " " + esc(a.role.toUpperCase()) : ""}${a.label ? " · " + esc(a.label) : ""}</button>`;
    li.children[2].onclick = () => { state.sel = a.gpio; drawBoard(); renderPanel(); };
    ul.append(li);
  }
}

$("#bundleForm").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.dev) return say("Bitte zuerst ein Gerät auswählen.", true);
  const pins = [...document.querySelectorAll(".bpick:checked")].map((c) => Number(c.value));
  if (!pins.length) return say("Bitte mindestens einen belegten Pin anhaken.", true);
  const f = ev.target;
  try {
    await api("POST", "/api/admin/bundles", {
      device_id: state.dev.id,
      name: f.name.value.trim(),
      type: f.type.value,
      pins,
      options: { order: f.order.value, invert: f.invert.checked },
    });
    f.reset();
    document.querySelectorAll(".bpick:checked").forEach((c) => { c.checked = false; });
    say("Bundle angelegt und im Dashboard verfügbar.");
  } catch (e) {
    say(e.errors ? e.errors.join(" ") : e.message, true);
  }
};

start();
