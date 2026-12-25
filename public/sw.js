const CACHE_NAME = "smarthome-shell-v11";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/style.css",
  "/tokens.css",
  "/theme-manager.js",
  "/dashboard-layout.js",
  "/dashboard-hub.js",
  "/modules-settings.js",
  "/flow-editor.js",
  "/icons.js",
  "/i18n.js",
  "/board-editor.js",
  "/views-extra.js",
  "/app.js",
  "/icon.svg",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
  "/pwa-192x192.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((asset) =>
            fetch(new Request(asset, { cache: "no-store" }))
              .then((resp) => (resp.ok ? cache.put(asset, resp) : undefined))
              .catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/") || url.pathname === "/install.sh") {
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req, { cache: "no-store" })
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put("/index.html", clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match("/index.html")),
    );
    return;
  }

  // Network-first for JS, CSS, JSON/manifest so updates appear immediately while offline fallback still works
  const isCodeOrManifest = /\.(js|css|html|webmanifest)$/i.test(url.pathname) || url.pathname === "/";
  if (isCodeOrManifest) {
    event.respondWith(
      fetch(req, { cache: "no-store" })
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }

  // Stale-while-revalidate for static icons/images
  event.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      if (cached) {
        event.waitUntil(net.catch(() => {}));
        return cached;
      }
      return net;
    }),
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "Smarthome", body: "Neue Systemmeldung", url: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    const txt = event.data ? event.data.text() : "";
    if (txt) data.body = txt;
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Smarthome", {
      body: data.body || "",
      icon: "/pwa-192x192.png",
      badge: "/pwa-192x192.png",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let safeUrl = `${self.location.origin}/`;
  try {
    const raw = event.notification.data?.url || "/";
    const parsed = new URL(String(raw), self.location.origin);
    if (parsed.origin === self.location.origin) {
      safeUrl = parsed.toString();
    }
  } catch {
    safeUrl = `${self.location.origin}/`;
  }
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if (c.url === safeUrl && "focus" in c) {
          return c.focus();
        }
        if ("navigate" in c) {
          return c.navigate(safeUrl).then((navigated) => (navigated && "focus" in navigated ? navigated.focus() : undefined));
        }
        if ("focus" in c) {
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(safeUrl);
    }),
  );
});
