import type { Express, Request, Response } from "express";
import type { NotificationManager } from "../notifications.js";
import { resolveAndValidateOutboundUrl } from "../protocols/net-guard.js";
import type { User } from "../store.js";

export interface NotificationRouteDeps {
  notifications: NotificationManager;
  requireAuth: (req: Request, res: Response) => User | null;
  requireAdmin: (req: Request, res: Response) => User | null;
  upsertPushSubscription: (userId: number, endpoint: string, keysJson: string) => void;
  removePushSubscription: (endpoint: string) => void;
  listNotificationLogs: (limit: number) => unknown[];
  appendAudit: (entry: { user_id: number; username: string; action: string }) => void;
}

export function registerNotificationRoutes(app: Express, deps: NotificationRouteDeps): void {
  const {
    notifications,
    requireAuth,
    requireAdmin,
    upsertPushSubscription,
    removePushSubscription,
    listNotificationLogs,
    appendAudit,
  } = deps;

  app.get("/api/notifications/vapid-public-key", (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    const keys = notifications.ensureVapidKeys();
    res.json({ public_key: keys.publicKeyB64Url });
  });

  app.post("/api/notifications/subscribe", async (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const endpoint = String(req.body?.endpoint || "").trim();
    const keys = req.body?.keys;
    const check = await resolveAndValidateOutboundUrl(endpoint, { allowLan: false, allowedProtocols: ["https:"] });
    if (!check.ok || !keys || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") {
      res.status(400).json({ detail: check.ok ? "Ungültige Web-Push-Schlüssel." : check.error });
      return;
    }
    upsertPushSubscription(user.id, endpoint, JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth }));
    res.status(201).json({ ok: true });
  });

  app.delete("/api/notifications/subscribe", (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    const endpoint = String(req.body?.endpoint || "").trim();
    if (endpoint) removePushSubscription(endpoint);
    res.json({ ok: true });
  });

  app.get("/api/admin/notifications", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json(notifications.getSettings());
  });

  app.put("/api/admin/notifications", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    notifications.updateSettings((req.body || {}) as Record<string, unknown>);
    appendAudit({ user_id: admin.id, username: admin.name, action: "notifications.config_updated" });
    res.json({ ok: true, settings: notifications.getSettings() });
  });

  app.post("/api/admin/notifications/test", async (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const channel = (req.body?.channel || "all") as "all" | "push" | "telegram" | "email";
    const results = await notifications.dispatch({
      eventType: "test",
      title: "Smarthome Testbenachrichtigung",
      message: "Dies ist eine Testnachricht deines Smarthome-Servers.",
      channel,
      force: true,
    });
    res.json({ ok: results.some((r) => r.ok) || results.length === 0, results });
  });

  app.get("/api/admin/notifications/logs", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    res.json({ logs: listNotificationLogs(Number(req.query?.limit || 100)) });
  });
}
