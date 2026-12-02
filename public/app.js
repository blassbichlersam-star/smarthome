const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "class") e.className = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}

let toastT;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("show"), 3200);
}

let memTok = "";
function getTok() {
  if (memTok) return memTok;
  try { return sessionStorage.getItem("sh_tok") || ""; } catch { return ""; }
}
function setTok(t) {
  memTok = t || "";
  try { if (t) sessionStorage.setItem("sh_tok", t); else sessionStorage.removeItem("sh_tok"); } catch {}
}

async function api(path, method = "GET", body) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const tok = getTok();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  const r = await fetch(path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login") {
    setTok("");
    showLogin();
    throw new Error("Bitte anmelden.");
  }
  if (!r.ok) {
    const err = new Error(typeof d.detail === "string" ? d.detail : d.detail?.message || "Fehler " + r.status);
    err.status = r.status;
    err.detail = d.detail;
    throw err;
  }
  return d;
}

const act = (fn) => async (...a) => {
  try {
    await fn(...a);
  } catch (e) {
    toast(e.message);
  }
};

// --- Theme (M1/M2) ---
try {
  const savedTheme = localStorage.getItem("theme");
  if (savedTheme) document.documentElement.dataset.theme = savedTheme;
} catch {
  // ignore
}
function toggleTheme() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  const next = dark ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("theme", next);
  } catch {
    // ignore
  }
}
$("#loginTheme")?.addEventListener("click", toggleTheme);

// --- Modal Helper ---
function openDialog(title, fields, submitLabel, onSubmit) {
  const dlg = $("#dlg");
  const err = h("p", { class: "err", role: "alert" });
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = "";
        try {
          await onSubmit();
          dlg.close();
        } catch (x) {
          err.textContent = x.message;
        }
      },
    },
    h("h2", {}, title),
    ...fields,
    err,
    h(
      "div",
      { class: "btns", style: "justify-content:flex-end" },
      h("button", { type: "button", onclick: () => dlg.close() }, "Abbrechen"),
      h("button", { class: "primary", type: "submit" }, submitLabel),
    ),
  );
  dlg.replaceChildren(form);
  dlg.showModal();
}

// --- Zustand ---
let me, ws, sse, retry = 1000;
let adminTab = "users";
const store = new Map();
const view = { type: "group", gid: null, layout: [], items: [], editing: false };

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
  ws?.close();
  sse?.close();
  sse = null;
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const res = await api("/api/login", "POST", { name: f.get("name"), password: f.get("password") });
    if (res.token) setTok(res.token);
    $("#loginErr").textContent = "";
    e.target.reset();
    await boot();
  } catch (err) {
    $("#loginErr").textContent = err.message;
  }
});

async function boot() {
  try {
    me = await api("/api/me");
  } catch {
    showLogin();
    return;
  }
  $("#login").hidden = true;
  $("#app").hidden = false;
  connect();
  go(
    me.groups[0]
      ? { type: "group", gid: me.groups[0].id }
      : me.role === "admin"
        ? { type: "admin" }
        : { type: "none" },
  );
}

function connect() {
  ws?.close();
  const tok = getTok();
  const q = tok ? `?token=${encodeURIComponent(tok)}` : "";
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/ui${q}`);
  ws.onopen = () => {
    retry = 1000;
  };
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (e.code === 4401) return showLogin();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 10000);
  };
}

async function onMsg(m) {
  if (m.type === "snapshot") {
    store.clear();
    m.bundles.forEach((b) => store.set(b.id, b));
    me = await api("/api/me");
    renderNav();
    if (view.type === "group" && !me.groups.some((g) => g.id === view.gid)) {
      go(me.groups[0] ? { type: "group", gid: me.groups[0].id } : { type: "none" });
    } else if (view.type === "group" && !view.editing) {
      view.items = items();
      draw();
    }
  } else if (m.type === "state") {
    store.set(m.bundle.id, m.bundle);
    paint(m.bundle.id);
  } else if (m.type === "error") {
    toast(m.message);
  }
}

// --- Navigation ---
function go(v) {
  Object.assign(view, { type: "group", gid: null, editing: false }, v);
  if (v.type !== "admin" && sse) {
    sse.close();
    sse = null;
  }
  renderNav();
  if (v.type === "group") loadGroup();
  else if (v.type === "admin") loadAdmin();
  else {
    $("#view").replaceChildren(
      h("p", { class: "empty" }, "Für dich ist noch keine Gruppe freigegeben. Bitte einen Administrator um Zugriff."),
    );
  }
}

function passwordDialog() {
  const cur = h("input", { type: "password", autocomplete: "current-password", required: true });
  const nw = h("input", { type: "password", minlength: 10, required: true });
  const rep = h("input", { type: "password", minlength: 10, required: true });
  openDialog(
    "Passwort ändern",
    [
      h("label", {}, "Aktuelles Passwort", cur),
      h("label", {}, "Neues Passwort (mind. 10 Zeichen)", nw),
      h("label", {}, "Wiederholen", rep),
    ],
    "Passwort ändern",
    async () => {
      if (nw.value !== rep.value) throw new Error("Die Passwörter stimmen nicht überein.");
      await api("/api/auth/password", "POST", { current_password: cur.value, new_password: nw.value });
      toast("Passwort geändert. Bitte neu anmelden.");
      showLogin();
    },
  );
}

function renderNav() {
  $("#nav").replaceChildren(
    h(
      "div",
      { class: "nav-brand" },
      h("span", { class: "brand-mark", "aria-hidden": "true" }, "◈"),
      h(
        "div",
        { class: "nav-brand-text" },
        h("span", { class: "nav-brand-title" }, "Smarthome"),
        h("span", { class: "nav-brand-who" }, `${me.name} · ${me.role === "admin" ? "Admin" : "Benutzer"}`),
      ),
    ),
    me.groups.length ? h("div", { class: "nav-sec" }, "Gruppen") : null,
    me.groups.map((g) =>
      h(
        "button",
        {
          "aria-current": view.type === "group" && view.gid === g.id ? "page" : null,
          onclick: () => go({ type: "group", gid: g.id }),
        },
        g.name,
      ),
    ),
    h("div", { class: "sp" }),
    me.role === "admin" ? h("div", { class: "nav-sec" }, "System") : null,
    me.role === "admin"
      ? h(
          "button",
          {
            "aria-current": view.type === "admin" ? "page" : null,
            onclick: () => go({ type: "admin" }),
          },
          "Verwaltung",
        )
      : null,
    me.role === "admin"
      ? h("button", { onclick: () => { location.href = "/boards/"; } }, "Board-Editor & Pins")
      : null,
    h(
      "div",
      { class: "nav-foot" },
      h("button", { onclick: passwordDialog }, "Passwort ändern"),
      h("button", { onclick: toggleTheme }, "Hell / Dunkel"),
      h(
        "button",
        {
          onclick: async () => {
            await api("/api/logout", "POST").catch(() => {});
            setTok("");
            showLogin();
          },
        },
        "Abmelden",
      ),
    ),
  );
}

// --- Dashboard (M4) ---
const hit = (a, c) => a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;
function fit(it, others) {
  for (let y = 0; ; y++) {
    for (let x = 0; x + it.w <= 12; x++) {
      const t = { ...it, x, y };
      if (!others.some((o) => hit(t, o))) return t;
    }
  }
}
function items() {
  const out = view.layout.filter((i) => store.get(i.bundle_id)?.group_id === view.gid);
  const have = new Set(out.map((i) => i.bundle_id));
  for (const b of store.values()) {
    if (b.group_id === view.gid && !have.has(b.id)) {
      out.push(fit({ bundle_id: b.id, x: 0, y: 0, w: 3, h: 2, label: "" }, out));
    }
  }
  return out;
}
const place = (el, it) => {
  el.style.gridColumn = `${it.x + 1} / span ${it.w}`;
  el.style.gridRow = `${it.y + 1} / span ${it.h}`;
};

const loadGroup = act(async () => {
  const d = await api(`/api/groups/${view.gid}/dashboard`);
  d.bundles.forEach((b) => store.set(b.id, b));
  view.layout = d.layout;
  view.level = d.group.level;
  view.name = d.group.name;
  view.items = items();
  draw();
});

function draw() {
  const canEdit = me.role === "admin";
  const ed = view.editing;
  const count = view.items.length;
  $("#view").replaceChildren(
    h(
      "div",
      { class: "bar" },
      h(
        "div",
        { class: "bar-title" },
        h("h1", {}, view.name || ""),
        h("span", { class: "bar-meta" }, `${count} ${count === 1 ? "Bundle" : "Bundles"} · ${view.level === "steuern" ? "Steuern" : "Ansehen"}`),
      ),
      canEdit
        ? h(
            "div",
            { class: "bar-actions" },
            ed
              ? [
                  h("button", { onclick: () => { view.editing = false; loadGroup(); } }, "Abbrechen"),
                  h("button", { class: "primary", onclick: saveLayout }, "Layout speichern"),
                ]
              : h("button", { id: "editBtn", onclick: () => { view.editing = true; draw(); } }, "Layout bearbeiten"),
          )
        : null,
    ),
    count
      ? h("div", { class: "grid" + (ed ? " edit" : "") }, view.items.map(widget))
      : h("p", { class: "empty" }, "In dieser Gruppe gibt es noch keine Bundles."),
  );
}

const saveLayout = act(async () => {
  await api(`/api/groups/${view.gid}/layout`, "PUT", { widgets: view.items });
  view.editing = false;
  toast("Layout gespeichert.");
  await loadGroup();
});

function widget(it) {
  const b = store.get(it.bundle_id);
  const ed = view.editing;
  const el = h("article", { class: "w" + (b.online ? "" : " off"), "data-b": b.id });
  place(el, it);
  const size = (k, max) =>
    h(
      "label",
      {},
      k === "w" ? "Breite" : "Höhe",
      h("input", {
        type: "number",
        min: 1,
        max,
        value: it[k],
        onchange: (e) => resize(it, k, +e.target.value, max),
      }),
    );
  el.append(
    h(
      "header",
      {},
      ed ? h("span", { class: "grip", title: "Verschieben", onpointerdown: (e) => drag(e, it, el) }, "⠿") : null,
      ed
        ? h("input", {
            class: "lbl",
            value: it.label || b.name,
            "aria-label": "Beschriftung",
            oninput: (e) => {
              it.label = e.target.value;
            },
          })
        : h("h3", {}, it.label || b.name),
      !ed && b.assumed ? h("span", { class: "meta-inline", title: b.last_hex || "Angenommener Zustand" }, "angenommen") : null,
      h(
        "span",
        { class: "w-state", title: b.online ? "Verbunden" : "Nicht erreichbar" },
        h("span", { class: "dot", "aria-hidden": "true" }),
        b.online ? "online" : "offline",
      ),
    ),
    ed ? h("div", { class: "size" }, size("w", 12), size("h", 6)) : controls(b),
  );
  return el;
}

function resize(it, k, v, max) {
  const n = { ...it, [k]: Math.max(1, Math.min(max, v || 1)) };
  n.x = Math.min(n.x, 12 - n.w);
  Object.assign(
    it,
    view.items.some((o) => o !== it && hit(n, o)) ? fit(n, view.items.filter((o) => o !== it)) : n,
  );
  draw();
}

function drag(ev, it, el) {
  const r = el.parentElement.getBoundingClientRect();
  const cw = r.width / 12;
  const s = { x: it.x, y: it.y, px: ev.clientX, py: ev.clientY };
  el.setPointerCapture(ev.pointerId);
  const mv = (e) => {
    const n = {
      ...it,
      x: Math.max(0, Math.min(12 - it.w, s.x + Math.round((e.clientX - s.px) / cw))),
      y: Math.max(0, s.y + Math.round((e.clientY - s.py) / 96)),
    };
    if (!view.items.some((o) => o !== it && hit(n, o))) {
      it.x = n.x;
      it.y = n.y;
      place(el, it);
    }
  };
  const up = () => {
    el.removeEventListener("pointermove", mv);
    el.removeEventListener("pointerup", up);
  };
  el.addEventListener("pointermove", mv);
  el.addEventListener("pointerup", up);
}

function controls(b) {
  const s = b.state;
  const t = b.type;
  const ro = !b.can_control;
  if (t === "sensor") return h("div", { class: "val" }, s.value == null ? "–" : String(s.value));
  if (t === "button") return h("div", { class: "val" }, s.pressed ? "Gedrückt" : "Losgelassen");
  const range = (key, label) =>
    h(
      "label",
      { class: "row" },
      label,
      h("input", {
        type: "range",
        min: 0,
        max: 100,
        value: s[key],
        disabled: ro,
        oninput: (e) => push(b.id, { [key]: +e.target.value }),
      }),
    );
  return h(
    "div",
    { class: "ctl" },
    t === "rgb" || t === "rgbw"
      ? h("input", {
          type: "color",
          value: s.color,
          disabled: ro,
          "aria-label": "Farbe",
          oninput: (e) => push(b.id, { color: e.target.value }),
        })
      : null,
    h(
      "button",
      {
        class: "tog" + (s.on ? " on" : ""),
        disabled: ro,
        "aria-pressed": String(!!s.on),
        onclick: () => {
          push(b.id, { on: !s.on });
          paint(b.id);
        },
      },
      s.on ? "An" : "Aus",
    ),
    t !== "switch" ? range("brightness", "Helligkeit") : null,
    t === "rgbw" ? range("white", "Weißanteil") : null,
  );
}

function paint(id) {
  const el = $(`[data-b="${id}"]`);
  const b = store.get(id);
  if (!el || view.editing || (el.contains(document.activeElement) && document.activeElement.tagName === "INPUT")) return;
  el.classList.toggle("off", !b.online);
  const st = el.querySelector(".w-state");
  if (st) {
    st.title = b.online ? "Verbunden" : "Nicht erreichbar";
    st.lastChild.textContent = b.online ? "online" : "offline";
  }
  el.replaceChild(controls(b), el.lastElementChild);
}

const pend = new Map();
function push(id, value) {
  const b = store.get(id);
  b.state = { ...b.state, ...value };
  let p = pend.get(id);
  if (!p) pend.set(id, (p = { value: null, timer: 0 }));
  p.value = { ...p.value, ...value };
  if (!p.timer) flush(id);
}
function flush(id) {
  const p = pend.get(id);
  const v = p.value;
  p.value = null;
  if (ws?.readyState === 1) ws.send(JSON.stringify({ type: "set", bundle_id: id, value: v }));
  else toast("Keine Verbindung zum Server.");
  p.timer = setTimeout(() => {
    p.timer = 0;
    if (p.value) flush(id);
  }, 80);
}

// --- Verwaltung (M1 + M3 + M4 + M5) ---
const LV = ["keine", "ansehen", "steuern"];
const UNASSIGNED_ID = 1;

const sel = (opts, cur, on) =>
  h(
    "select",
    { onchange: (e) => on(e.target.value) },
    opts.map(([v, l]) => h("option", { value: v, selected: String(v) === String(cur) }, l)),
  );
const field = (label, el) => h("label", {}, label, el);

const loadAdmin = act(async () => {
  const tabs = [
    ["users", "Benutzer & Gruppen"],
    ["devices", "Geräte, USB & Flashen"],
    ["bundles", "Bundles & Simulation"],
    ["ble", "BLE-Scanner"],
  ];
  const body = h("div");
  $("#view").replaceChildren(
    h(
      "div",
      { class: "bar" },
      h("div", { class: "bar-title" }, h("h1", {}, "Verwaltung")),
      h("div", { class: "bar-actions" }, h("button", { class: "primary", onclick: () => { location.href = "/boards/"; } }, "Board-Editor öffnen")),
    ),
    h(
      "div",
      { class: "tabs", role: "tablist" },
      tabs.map(([id, label]) =>
        h(
          "button",
          {
            role: "tab",
            "aria-selected": String(adminTab === id),
            onclick: () => {
              adminTab = id;
              loadAdmin();
            },
          },
          label,
        ),
      ),
    ),
    body,
  );

  if (adminTab !== "devices" && sse) {
    sse.close();
    sse = null;
  }

  if (adminTab === "users") await renderAdminUsersGroups(body);
  else if (adminTab === "devices") await renderAdminDevicesUsb(body);
  else if (adminTab === "bundles") await renderAdminBundles(body);
  else if (adminTab === "ble") await renderAdminBle(body);
});

async function renderAdminUsersGroups(body) {
  const d = await api("/api/admin/overview");
  const reload = act(async (fn) => {
    await fn();
    await loadAdmin();
  });

  const nu = h("input", { required: true });
  const np = h("input", { type: "password", minlength: 10, required: true });
  const nr = sel(
    [
      ["user", "Benutzer"],
      ["admin", "Administrator"],
    ],
    "user",
    () => {},
  );
  const ng = h("input", { required: true });

  const matrixGroups = d.groups.filter((g) => g.id !== UNASSIGNED_ID);

  body.replaceChildren(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Benutzer"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h("tr", {}, h("th", {}, "Name"), h("th", {}, "Rolle"), h("th", {}, "Status"), h("th", {}, "Aktionen")),
          d.users.map((u) =>
            h(
              "tr",
              {},
              h("td", {}, u.name),
              h("td", {}, u.role === "admin" ? "Administrator" : "Benutzer"),
              h("td", {}, u.active ? h("span", { class: "meta-ok" }, "Aktiv") : h("span", { class: "meta-warn" }, "Deaktiviert")),
            h(
              "td",
              {},
              h(
                "div",
                { class: "btns" },
                h(
                  "button",
                  {
                    onclick: () => {
                      const n = h("input", { value: u.name, maxlength: 40, required: true });
                      const r = sel(
                        [
                          ["user", "Benutzer"],
                          ["admin", "Administrator"],
                        ],
                        u.role,
                        () => {},
                      );
                      openDialog(
                        `Benutzer „${u.name}“ bearbeiten`,
                        [field("Name", n), field("Rolle", r)],
                        "Speichern",
                        async () => {
                          await api(`/api/admin/users/${u.id}`, "PATCH", { name: n.value, role: r.value });
                          toast("Benutzer aktualisiert.");
                          await loadAdmin();
                        },
                      );
                    },
                  },
                  "Bearbeiten",
                ),
                h(
                  "button",
                  {
                    onclick: () => {
                      const pw = h("input", { type: "password", minlength: 10, required: true });
                      openDialog(
                        `Passwort für „${u.name}“ setzen`,
                        [field("Neues Passwort (mind. 10 Zeichen)", pw)],
                        "Passwort setzen",
                        async () => {
                          await api(`/api/admin/users/${u.id}/password`, "POST", { password: pw.value });
                          toast("Passwort gesetzt, Sitzungen beendet.");
                          await loadAdmin();
                        },
                      );
                    },
                  },
                  "Passwort setzen",
                ),
                h(
                  "button",
                  {
                    onclick: () =>
                      reload(async () => {
                        await api(`/api/admin/users/${u.id}`, "PATCH", { active: !u.active });
                        toast(u.active ? "Benutzer deaktiviert." : "Benutzer aktiviert.");
                      }),
                  },
                  u.active ? "Deaktivieren" : "Aktivieren",
                ),
                h(
                  "button",
                  {
                    class: "danger",
                    onclick: () =>
                      reload(async () => {
                        await api(`/api/admin/users/${u.id}`, "DELETE");
                        toast("Benutzer gelöscht.");
                      }),
                  },
                  "Löschen",
                ),
              ),
            ),
          ),
        ),
      ),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            reload(() => api("/api/admin/users", "POST", { name: nu.value, password: np.value, role: nr.value }));
          },
        },
        field("Neuer Benutzer", nu),
        field("Passwort (mind. 10 Zeichen)", np),
        field("Rolle", nr),
        h("button", { class: "primary" }, "Benutzer anlegen"),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Gruppen & Berechtigungsmatrix"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h("tr", {}, h("th", {}, "Gruppe"), h("th", {}, "Aktionen")),
          d.groups.map((g) =>
            h(
              "tr",
              {},
              h(
                "td",
                {},
                g.name,
                g.id === UNASSIGNED_ID ? h("span", { class: "meta-inline" }, " · Standardgruppe (nur Admins)") : null,
              ),
            h(
              "td",
              {},
              g.id !== UNASSIGNED_ID
                ? h(
                    "div",
                    { class: "btns" },
                    h(
                      "button",
                      {
                        onclick: () => {
                          const rn = h("input", { value: g.name, maxlength: 40, required: true });
                          openDialog(
                            "Gruppe umbenennen",
                            [field("Neuer Name", rn)],
                            "Speichern",
                            async () => {
                              await api(`/api/admin/groups/${g.id}`, "PATCH", { name: rn.value });
                              toast("Gruppe umbenannt.");
                              await loadAdmin();
                            },
                          );
                        },
                      },
                      "Umbenennen",
                    ),
                    h(
                      "button",
                      {
                        class: "danger",
                        onclick: () =>
                          reload(async () => {
                            await api(`/api/admin/groups/${g.id}`, "DELETE");
                            toast("Gruppe gelöscht; Geräte nach „Unzugeordnet“ verschoben.");
                          }),
                      },
                      "Löschen",
                    ),
                  )
                : h("span", { class: "muted" }, "–"),
            ),
          ),
        ),
      ),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            reload(() => api("/api/admin/groups", "POST", { name: ng.value }));
          },
        },
        field("Neue Gruppe", ng),
        h("button", {}, "Gruppe anlegen"),
      ),
      matrixGroups.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Benutzer"), matrixGroups.map((g) => h("th", {}, g.name))),
              d.users.map((u) =>
                h(
                  "tr",
                  {},
                  h("td", {}, u.name + (u.role === "admin" ? " (Admin)" : "")),
                  matrixGroups.map((g) =>
                    h(
                      "td",
                      {},
                      u.role === "admin"
                        ? h("span", { class: "meta-ok" }, "steuern")
                        : sel(
                            LV.map((l) => [l, l]),
                            LV[u.levels[g.id] || 0],
                            act(async (v) => {
                              await api(`/api/admin/users/${u.id}/permissions`, "PUT", { levels: { [g.id]: v } });
                              toast("Rechte gespeichert.");
                            }),
                          ),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
    ),
  );
}

async function renderAdminDevicesUsb(body) {
  const [u, fw, wifi, devList, ov] = await Promise.all([
    api("/api/admin/usb"),
    api("/api/admin/firmware"),
    api("/api/admin/settings/wifi"),
    api("/api/admin/devices"),
    api("/api/admin/overview"),
  ]);
  const gopts = ov.groups.map((g) => [g.id, g.name]);
  let detected = u.detected || [];
  let flashJobId = null;

  const usbList = h("ul", { class: "usb-list" });
  const usbEmpty = h("p", { class: "muted" }, "Kein ESP32 erkannt. Per USB anschließen oder Demo-ESP32 simulieren.");
  const devTableBody = h("tbody");

  function openFlashDialog(d) {
    flashJobId = null;
    const varSel = h(
      "select",
      {},
      fw.variants.filter((v) => v.chip === d.chip).map((v) => h("option", { value: v.name }, v.label)),
    );
    const wifiSsid = h("input", { value: wifi.ssid || "", autocomplete: "off" });
    const wifiPass = h("input", { type: "password", autocomplete: "off" });
    const wifiWrap = h("div", { hidden: wifi.configured }, h("p", { class: "muted" }, "WLAN-Daten für die Provisionierung (einmalig gespeichert):"), field("SSID", wifiSsid), field("Passwort", wifiPass));
    const bar = h("progress", { max: 100, value: 0, hidden: true });
    const msg = h("p", { class: "muted", role: "status" });
    const tokOut = h("p", { style: "word-break:break-all;font-family:monospace;font-size:12px" });
    const goBtn = h(
      "button",
      {
        class: "primary",
        type: "button",
        onclick: async () => {
          const payload = { port: d.port, variant: varSel.value };
          if (!wifiWrap.hidden || !wifi.configured) {
            payload.wifi_ssid = wifiSsid.value;
            payload.wifi_pass = wifiPass.value;
          }
          try {
            const res = await api("/api/admin/flash", "POST", payload);
            flashJobId = res.job;
            bar.hidden = false;
            goBtn.disabled = true;
            msg.textContent = "Flash-Job gestartet...";
          } catch (err) {
            if (err.status === 409) {
              wifiWrap.hidden = false;
              msg.textContent = "Bitte WLAN-Zugangsdaten eingeben.";
            } else {
              msg.textContent = err.message;
            }
          }
        },
      },
      "Flashen",
    );

    const dlg = $("#dlg");
    dlg.replaceChildren(
      h(
        "form",
        { method: "dialog", onsubmit: (e) => e.preventDefault() },
        h("h2", {}, `${d.chip} (${d.mac}) flashen`),
        field("Firmware-Variante", varSel),
        wifiWrap,
        bar,
        msg,
        tokOut,
        h(
          "div",
          { class: "btns", style: "justify-content:flex-end" },
          h("button", { type: "button", onclick: () => dlg.close() }, "Schließen"),
          goBtn,
        ),
      ),
    );
    dlg._onFlash = (j) => {
      if (j.id !== flashJobId) return;
      bar.value = j.pct;
      msg.textContent = j.msg;
      if (j.token) tokOut.textContent = `Geräte-Token (/ws/device): ${j.token}`;
      if (j.state !== "running") {
        goBtn.disabled = false;
        refreshDevicesTable();
      }
    };
    dlg.showModal();
  }

  function paintUsb() {
    usbEmpty.hidden = detected.length > 0;
    usbList.replaceChildren(
      ...detected.map((d) =>
        h(
          "li",
          {},
          `ESP32 erkannt: ${d.chip} · ${d.mac} · ${d.port}${d.device ? " (bekannt)" : ""} `,
          h("button", { onclick: () => openFlashDialog(d) }, d.device ? "Neu flashen" : "Flashen"),
        ),
      ),
    );
  }

  async function refreshDevicesTable() {
    const latest = await api("/api/admin/devices");
    const ovNow = await api("/api/admin/overview");
    const byId = new Map(ovNow.devices.map((x) => [x.id, x]));
    devTableBody.replaceChildren(
      ...latest.map((d) => {
        const meta = byId.get(d.id);
        return h(
          "tr",
          {},
          h("td", {}, d.name, h("span", { class: "meta-inline mono" }, ` · ${d.kind.toUpperCase()}`)),
          h("td", { class: "mono" }, d.chip || "–"),
          h(
            "td",
            {},
            sel(gopts, meta?.group_id ?? 1, act(async (gid) => {
              await api(`/api/admin/devices/${d.id}/group`, "PUT", { group_id: +gid });
              toast("Gruppe geändert.");
            })),
          ),
          h(
            "td",
            {},
            d.token_revoked
              ? h("span", { class: "meta-warn" }, "Token widerrufen")
              : d.online
                ? h("span", { class: "meta-ok" }, "online")
                : h("span", { class: "meta-warn" }, "offline"),
          ),
          h(
            "td",
            {},
            h(
              "div",
              { class: "btns" },
              d.kind === "esp32"
                ? h(
                    "button",
                    {
                      onclick: act(async () => {
                        const r = await api(`/api/admin/devices/${d.id}/token`, "POST");
                        openDialog(
                          `Token für „${d.name}“`,
                          [h("p", { style: "word-break:break-all;font-family:monospace" }, r.token)],
                          "OK",
                          async () => {},
                        );
                      }),
                    },
                    "Token erzeugen",
                  )
                : null,
              d.kind === "esp32" && !d.token_revoked
                ? h(
                    "button",
                    {
                      onclick: act(async () => {
                        await api(`/api/admin/devices/${d.id}/revoke`, "POST");
                        toast("Token widerrufen.");
                        refreshDevicesTable();
                      }),
                    },
                    "Token widerrufen",
                  )
                : null,
              h(
                "button",
                {
                  onclick: act(async () => {
                    await api(`/api/admin/sim/devices/${d.id}/online`, "POST", { online: !d.online });
                    refreshDevicesTable();
                  }),
                },
                d.online ? "Offline setzen" : "Online setzen",
              ),
              h(
                "button",
                {
                  class: "danger",
                  onclick: act(async () => {
                    await api(`/api/admin/devices/${d.id}`, "DELETE");
                    toast("Gerät gelöscht.");
                    refreshDevicesTable();
                  }),
                },
                "Löschen",
              ),
            ),
          ),
        );
      }),
    );
  }

  const simChip = sel(
    [
      ["ESP32-C3", "ESP32-C3 Super Mini"],
      ["ESP32-C6", "ESP32-C6 DevKit"],
      ["ESP32", "ESP32 DevKit"],
      ["ESP32-S3", "ESP32-S3 DevKit"],
    ],
    "ESP32-C3",
    () => {},
  );
  const ssidIn = h("input", { value: wifi.ssid || "", placeholder: "MeinWLAN" });
  const passIn = h("input", { type: "password", placeholder: wifi.configured ? "•••••• (gespeichert)" : "WLAN-Passwort" });

  body.replaceChildren(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "USB-Erkennung & Flashen"),
      h(
        "div",
        { class: "inline" },
        h(
          "label",
          { class: "check" },
          h("input", {
            type: "checkbox",
            checked: u.enabled,
            onchange: act(async (e) => {
              await api("/api/admin/settings/usb-detect", "PUT", { enabled: e.target.checked });
              if (!e.target.checked) {
                detected = [];
                paintUsb();
              }
            }),
          }),
          "USB-Erkennung aktiv",
        ),
        field("Demo-Chip", simChip),
        h(
          "button",
          {
            onclick: act(async () => {
              const info = await api("/api/admin/usb/simulate", "POST", { chip: simChip.value });
              detected = detected.filter((x) => x.port !== info.port).concat(info);
              paintUsb();
              toast(`ESP32 erkannt (${info.chip})`);
            }),
          },
          "Virtuellen ESP32 per USB anschließen (Demo)",
        ),
      ),
      usbList,
      usbEmpty,
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            act(async () => {
              await api("/api/admin/settings/wifi", "PUT", { ssid: ssidIn.value, password: passIn.value });
              toast("WLAN-Daten gespeichert.");
            })();
          },
        },
        field("WLAN SSID", ssidIn),
        field("WLAN Passwort", passIn),
        h("button", {}, "WLAN speichern"),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Alle Geräte"),
      h(
        "div",
        { class: "table-wrap" },
        h(
          "table",
          {},
          h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Chip"), h("th", {}, "Gruppe"), h("th", {}, "Status"), h("th", {}, "Aktionen"))),
          devTableBody,
        ),
      ),
    ),
  );

  paintUsb();
  await refreshDevicesTable();

  sse?.close();
  const tok = getTok();
  sse = new EventSource(`/api/admin/stream${tok ? `?token=${encodeURIComponent(tok)}` : ""}`);
  sse.addEventListener("usb.found", (e) => {
    const info = JSON.parse(e.data);
    detected = detected.filter((x) => x.port !== info.port).concat(info);
    paintUsb();
  });
  sse.addEventListener("usb.lost", (e) => {
    const info = JSON.parse(e.data);
    detected = detected.filter((x) => x.port !== info.port);
    paintUsb();
  });
  sse.addEventListener("device.online", () => refreshDevicesTable());
  sse.addEventListener("device.offline", () => refreshDevicesTable());
  sse.addEventListener("flash", (e) => {
    const j = JSON.parse(e.data);
    const dlg = $("#dlg");
    if (dlg._onFlash) dlg._onFlash(j);
  });
}

async function renderAdminBundles(body) {
  const d = await api("/api/admin/overview");
  const reload = act(async (fn) => {
    await fn();
    await loadAdmin();
  });
  const gopts = d.groups.map((g) => [g.id, g.name]);
  const dv = sel(d.devices.map((x) => [x.id, x.name]), d.devices[0]?.id, () => {});
  const bn = h("input", { placeholder: "Deckenstreifen" });
  const bt = sel(
    [
      ["rgb", "RGB (3 Pins)"],
      ["rgbw", "RGBW (4 Pins)"],
      ["dimmer", "Dimmer (1 Pin)"],
      ["switch", "Schalter (1 Pin)"],
      ["sensor", "Sensor (1 Pin)"],
      ["button", "Taster (1 Pin)"],
    ],
    "rgb",
    () => {},
  );
  const bp = h("input", { placeholder: "4, 5, 6", required: true });
  const bo = h("input", { placeholder: "RGB", size: 6 });
  const bi = h("input", { type: "checkbox" });
  const bg = h("input", { placeholder: "2.2", size: 4 });
  const bf = h("input", { placeholder: "0", size: 4 });

  body.replaceChildren(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Geräte und Bundles"),
      d.devices.map((x) =>
        h(
          "div",
          { class: "dev-group-block" },
          h(
            "div",
            { class: "inline" },
            h("strong", {}, x.name),
            sel(gopts, x.group_id, (v) => reload(() => api(`/api/admin/devices/${x.id}/group`, "PUT", { group_id: +v }))),
            h(
              "label",
              { class: "check" },
              h("input", {
                type: "checkbox",
                checked: x.online,
                onchange: (e) => reload(() => api(`/api/admin/sim/devices/${x.id}/online`, "POST", { online: e.target.checked })),
              }),
              "online (Simulation)",
            ),
          ),
          h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              d.bundles
                .filter((b) => b.device_id === x.id)
                .map((b) =>
                  h(
                    "tr",
                    {},
                    h("td", {}, b.name, b.assumed ? h("span", { class: "meta-inline" }, " · angenommen") : null),
                    h("td", { class: "mono" }, b.type),
                    h("td", { class: "mono" }, x.kind === "ble" ? "BLE" : "Pin " + b.pins.join(", ")),
                    h("td", {}, sel(gopts, b.group_id, (v) => reload(() => api(`/api/admin/bundles/${b.id}/group`, "PUT", { group_id: +v })))),
                    h(
                      "td",
                      {},
                      h(
                        "div",
                        { class: "btns" },
                        b.type === "sensor" || b.type === "button"
                          ? sel(
                              b.type === "sensor"
                                ? [
                                    ["", "Wert senden…"],
                                    ["21.5", "21,5"],
                                    ["23", "23"],
                                    ["26.4", "26,4"],
                                  ]
                                : [
                                    ["", "Taster…"],
                                    ["true", "gedrückt"],
                                    ["false", "losgelassen"],
                                  ],
                              "",
                              (v) =>
                                v &&
                                act(() =>
                                  api(`/api/admin/sim/bundles/${b.id}/value`, "POST", {
                                    value: b.type === "sensor" ? +v : v === "true",
                                  }),
                                )(),
                            )
                          : null,
                        h(
                          "button",
                          {
                            class: "danger",
                            onclick: () => reload(() => api(`/api/admin/bundles/${b.id}`, "DELETE")),
                          },
                          "Entfernen",
                        ),
                      ),
                    ),
                  ),
                ),
            ),
          ),
        ),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            reload(() =>
              api("/api/admin/bundles", "POST", {
                device_id: +dv.value,
                name: bn.value,
                type: bt.value,
                pins: bp.value.split(",").map((p) => parseInt(p, 10)),
                options: { order: bo.value, invert: bi.checked, gamma: bg.value, fade_ms: bf.value },
              }),
            );
          },
        },
        field("Gerät", dv),
        field("Name", bn),
        field("Typ", bt),
        field("Pins", bp),
        field("Kanalreihenfolge", bo),
        field("Gamma", bg),
        field("Fade (ms)", bf),
        h("label", { class: "check" }, bi, "Ausgänge invertieren"),
        h("button", { class: "primary" }, "Bundle anlegen"),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Offline-Puffer"),
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          checked: d.settings.buffer_offline,
          onchange: (e) => act(() => api("/api/admin/settings", "PUT", { buffer_offline: e.target.checked }))(),
        }),
        "Befehle für Offline-Geräte speichern und beim Verbinden anwenden",
      ),
    ),
  );
}

async function renderAdminBle(body) {
  const [cfg, st, disc, ov] = await Promise.all([
    api("/api/ble/config"),
    api("/api/ble/status"),
    api("/api/ble/discovered"),
    api("/api/admin/overview"),
  ]);
  const gopts = ov.groups.map((g) => [g.id, g.name]);
  const en = h("input", { type: "checkbox", checked: cfg.enabled });
  const iv = h("input", { type: "number", min: 5, value: cfg.interval_s, style: "width:80px" });
  const du = h("input", { type: "number", min: 1, value: cfg.duration_s, style: "width:80px" });
  const ad = h("input", { value: cfg.adapter || "", placeholder: "hci0" });

  body.replaceChildren(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "BLE-Autoscan & Plugins"),
      h(
        "div",
        { class: "inline" },
        h("span", {}, "Scanner-Status: ", h("span", { class: "meta-ok mono" }, st.status)),
        h("span", { class: "muted" }, `· Geladene Plugins: ${st.plugins.map((p) => p.label).join(", ")}`),
      ),
      h(
        "form",
        {
          class: "inline",
          onsubmit: (e) => {
            e.preventDefault();
            act(async () => {
              await api("/api/ble/config", "PUT", {
                enabled: en.checked,
                interval_s: +iv.value,
                duration_s: +du.value,
                adapter: ad.value,
              });
              toast("BLE-Konfiguration gespeichert.");
            })();
          },
        },
        h("label", { class: "check" }, en, "Periodischer Scan aktiv"),
        field("Intervall (s)", iv),
        field("Dauer (s)", du),
        field("Adapter", ad),
        h("button", {}, "Speichern"),
      ),
      h(
        "div",
        { class: "btns" },
        h(
          "button",
          {
            onclick: act(async () => {
              const r = await api("/api/ble/scan", "POST", { simulate: false });
              toast(r.message || `Status: ${r.status}`);
              await loadAdmin();
            }),
          },
          "Hardware-Scan prüfen",
        ),
        h(
          "button",
          {
            class: "primary",
            onclick: act(async () => {
              await api("/api/ble/scan", "POST", { simulate: true });
              toast("Demo-BLE-Geräte (Govee H617A, duoCo Strip) entdeckt.");
              await loadAdmin();
            }),
          },
          "Demo-BLE-Scan ausführen",
        ),
      ),
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Neu entdeckt"),
      disc.length
        ? h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              {},
              h("tr", {}, h("th", {}, "Gerät"), h("th", {}, "Adresse"), h("th", {}, "RSSI"), h("th", {}, "Plugin"), h("th", {}, "Name & Gruppe"), h("th", {}, "Aktionen")),
              disc.map((item) => {
                const nameIn = h("input", { value: item.name, maxlength: 60 });
                const grpSel = sel(gopts, ov.groups.find((g) => g.name === "Home")?.id ?? 1, () => {});
                return h(
                  "tr",
                  {},
                  h("td", {}, item.name),
                  h("td", { class: "mono" }, item.address),
                  h("td", { class: "mono" }, `${item.rssi} dBm`),
                  h("td", {}, item.plugin_label),
                  h("td", {}, h("div", { class: "inline" }, nameIn, grpSel)),
                  h(
                    "td",
                    {},
                    h(
                      "div",
                      { class: "btns" },
                      h(
                        "button",
                        {
                          class: "primary",
                          onclick: act(async () => {
                            await api(`/api/ble/discovered/${encodeURIComponent(item.address)}/add`, "POST", {
                              name: nameIn.value,
                              group_id: +grpSel.value,
                            });
                            toast(`BLE-Gerät „${nameIn.value}“ hinzugefügt.`);
                            await loadAdmin();
                          }),
                        },
                        "Hinzufügen",
                      ),
                      h(
                        "button",
                        {
                          onclick: act(async () => {
                            await api(`/api/ble/discovered/${encodeURIComponent(item.address)}/ignore`, "POST");
                            toast("Adresse ignoriert.");
                            await loadAdmin();
                          }),
                        },
                        "Ignorieren",
                      ),
                    ),
                  ),
                );
              }),
            ),
          )
        : h("p", { class: "muted" }, "Keine neuen BLE-Geräte entdeckt."),
    ),
  );
}

boot();
