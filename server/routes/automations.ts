import type { Express, Request, Response } from "express";
import {
  isValidIanaTimeZone,
  validateActions,
  validateConditions,
  validateTrigger,
  type AutomationEngine,
} from "../automations.js";
import type { Store, User } from "../store.js";

export interface AutomationRepository {
  listAutomationRuns: Store["db"]["listAutomationRuns"];
  createAutomation: Store["db"]["createAutomation"];
  getAutomation: Store["db"]["getAutomation"];
  updateAutomation: Store["db"]["updateAutomation"];
  deleteAutomation: Store["db"]["deleteAutomation"];
}

export interface AutomationRouteDeps {
  requireAuth: (req: Request, res: Response) => User | null;
  requireAdmin: (req: Request, res: Response) => User | null;
  automations: Pick<
    AutomationEngine,
    | "getSolarInfo"
    | "getConfiguredTimeZone"
    | "listAutomations"
    | "canUserViewAutomation"
    | "parseAutomationRow"
    | "triggerAutomationNow"
  >;
  repository: AutomationRepository;
  settings: Pick<Map<string, string>, "set" | "delete">;
  saveStore: () => void;
  appendAudit: (entry: {
    user_id: number;
    username: string;
    action: string;
    target_type?: string;
    target_id?: string;
    details?: Record<string, unknown>;
    ip?: string | null;
  }) => void;
}

export function registerAutomationRoutes(app: Express, deps: AutomationRouteDeps): void {
  const { requireAuth, requireAdmin, automations, repository, settings, saveStore, appendAudit } = deps;

  app.get("/api/solar", (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    res.json(automations.getSolarInfo());
  });

  app.put("/api/admin/solar", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const lat = Number(req.body?.lat);
    const lon = Number(req.body?.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      res.status(400).json({ detail: "Ungültige Koordinaten (lat: -90..90, lon: -180..180)." });
      return;
    }
    let timezone: string | undefined;
    if (req.body?.timezone !== undefined) {
      const rawTz = String(req.body.timezone ?? "").trim();
      if (rawTz.length > 0) {
        if (!isValidIanaTimeZone(rawTz)) {
          res.status(400).json({ detail: `Ungültige IANA-Zeitzone: '${rawTz}'. Beispiel: Europe/Berlin.` });
          return;
        }
        timezone = rawTz;
        settings.set("location_timezone", timezone);
      } else {
        settings.delete("location_timezone");
      }
    }
    settings.set("location_lat", String(lat));
    settings.set("location_lon", String(lon));
    saveStore();
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "solar.config_updated",
      details: { lat, lon, timezone: timezone || automations.getConfiguredTimeZone() },
      ip: req.ip || null,
    });
    res.json({ ok: true, ...automations.getSolarInfo() });
  });

  app.get("/api/automations", (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const list = automations.listAutomations().filter((a) => automations.canUserViewAutomation(user, a));
    res.json({ automations: list, solar: automations.getSolarInfo() });
  });

  app.get("/api/automations/runs", (req: Request, res: Response) => {
    if (!requireAdmin(req, res)) return;
    const rows = repository.listAutomationRuns(Number(req.query?.limit || 60));
    const runs = rows.map((r) => {
      let steps: Array<{ ok?: boolean; skipped?: boolean }> = [];
      if (r.steps_json) {
        try {
          const parsed = JSON.parse(r.steps_json);
          if (Array.isArray(parsed)) steps = parsed;
        } catch {
          steps = [];
        }
      }
      const hasOk = steps.some((s) => s && s.ok === true && !s.skipped);
      const hasFail = steps.some((s) => s && s.ok === false && !s.skipped);
      const status = r.status === "error" && hasOk && hasFail ? "partial" : r.status;
      return {
        ...r,
        status,
        raw_status: r.status,
        ran_at: r.ts,
        steps,
      };
    });
    res.json({ runs });
  });

  app.post("/api/automations", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name ?? "").trim().slice(0, 80);
    if (!name || !req.body?.trigger) {
      res.status(400).json({ detail: "Name und Auslöser (Trigger) sind erforderlich." });
      return;
    }
    const trigCheck = validateTrigger(req.body.trigger);
    if (!trigCheck.ok) {
      res.status(400).json({ detail: trigCheck.error });
      return;
    }
    const condCheck = validateConditions(req.body?.conditions !== undefined ? req.body.conditions : []);
    if (!condCheck.ok) {
      res.status(400).json({ detail: condCheck.error });
      return;
    }
    const actCheck = validateActions(req.body?.actions !== undefined ? req.body.actions : []);
    if (!actCheck.ok) {
      res.status(400).json({ detail: actCheck.error });
      return;
    }
    let executionMode: "sequential" | "parallel" = "sequential";
    if (req.body?.execution_mode !== undefined) {
      if (req.body.execution_mode !== "sequential" && req.body.execution_mode !== "parallel") {
        res.status(400).json({ detail: "execution_mode muss 'sequential' oder 'parallel' sein." });
        return;
      }
      executionMode = req.body.execution_mode;
    }
    const stopOnError = Boolean(req.body?.stop_on_error);
    let cooldownS = 60;
    if (req.body?.cooldown_s !== undefined && req.body.cooldown_s !== "") {
      const parsedCooldown = Number(req.body.cooldown_s);
      if (!Number.isFinite(parsedCooldown) || parsedCooldown < 0 || parsedCooldown > 86400) {
        res.status(400).json({ detail: "Abkühlzeit (cooldown_s) muss eine Zahl zwischen 0 und 86400 sein." });
        return;
      }
      cooldownS = Math.round(parsedCooldown);
    }
    const created = repository.createAutomation({
      name,
      enabled: req.body?.enabled !== false,
      trigger_json: JSON.stringify(trigCheck.trigger),
      conditions_json: JSON.stringify(condCheck.conditions),
      actions_json: JSON.stringify(actCheck.actions),
      execution_mode: executionMode,
      stop_on_error: stopOnError,
      cooldown_s: cooldownS,
    });
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "automation.created",
      target_type: "automation",
      target_id: String(created.id),
      ip: req.ip || null,
    });
    res.status(201).json({ automation: automations.parseAutomationRow(created) });
  });

  app.patch("/api/automations/:id", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Automations-ID." });
      return;
    }
    if (!repository.getAutomation(id)) {
      res.status(404).json({ detail: "Automation nicht gefunden." });
      return;
    }
    let nextName: string | undefined;
    if (req.body?.name !== undefined) {
      nextName = String(req.body.name).trim().slice(0, 80);
      if (!nextName) {
        res.status(400).json({ detail: "Automationsname darf nicht leer sein." });
        return;
      }
    }
    let nextTriggerJson: string | undefined;
    if (req.body?.trigger !== undefined) {
      const trigCheck = validateTrigger(req.body.trigger);
      if (!trigCheck.ok) {
        res.status(400).json({ detail: trigCheck.error });
        return;
      }
      nextTriggerJson = JSON.stringify(trigCheck.trigger);
    }
    let nextConditionsJson: string | undefined;
    if (req.body?.conditions !== undefined) {
      const condCheck = validateConditions(req.body.conditions);
      if (!condCheck.ok) {
        res.status(400).json({ detail: condCheck.error });
        return;
      }
      nextConditionsJson = JSON.stringify(condCheck.conditions);
    }
    let nextActionsJson: string | undefined;
    if (req.body?.actions !== undefined) {
      const actCheck = validateActions(req.body.actions);
      if (!actCheck.ok) {
        res.status(400).json({ detail: actCheck.error });
        return;
      }
      nextActionsJson = JSON.stringify(actCheck.actions);
    }
    let nextExecMode: "sequential" | "parallel" | undefined;
    if (req.body?.execution_mode !== undefined) {
      if (req.body.execution_mode !== "sequential" && req.body.execution_mode !== "parallel") {
        res.status(400).json({ detail: "execution_mode muss 'sequential' oder 'parallel' sein." });
        return;
      }
      nextExecMode = req.body.execution_mode;
    }
    let nextCooldown: number | undefined;
    if (req.body?.cooldown_s !== undefined) {
      const parsedCooldown = Number(req.body.cooldown_s);
      if (!Number.isFinite(parsedCooldown) || parsedCooldown < 0 || parsedCooldown > 86400) {
        res.status(400).json({ detail: "Abkühlzeit (cooldown_s) muss eine Zahl zwischen 0 und 86400 sein." });
        return;
      }
      nextCooldown = Math.round(parsedCooldown);
    }
    const updated = repository.updateAutomation(id, {
      name: nextName,
      enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : undefined,
      trigger_json: nextTriggerJson,
      conditions_json: nextConditionsJson,
      actions_json: nextActionsJson,
      execution_mode: nextExecMode,
      stop_on_error: req.body?.stop_on_error !== undefined ? Boolean(req.body.stop_on_error) : undefined,
      cooldown_s: nextCooldown,
    });
    if (!updated) {
      res.status(404).json({ detail: "Automation nicht gefunden." });
      return;
    }
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "automation.updated",
      target_type: "automation",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json({ automation: automations.parseAutomationRow(updated) });
  });

  app.post("/api/automations/:id/duplicate", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Automations-ID." });
      return;
    }
    const row = repository.getAutomation(id);
    if (!row) {
      res.status(404).json({ detail: "Automation nicht gefunden." });
      return;
    }
    const baseName = `${row.name} (Kopie)`.slice(0, 80);
    const created = repository.createAutomation({
      name: typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : baseName,
      enabled: false,
      trigger_json: row.trigger_json,
      conditions_json: row.conditions_json,
      actions_json: row.actions_json,
      execution_mode: row.execution_mode === "parallel" ? "parallel" : "sequential",
      stop_on_error: Boolean(row.stop_on_error),
      cooldown_s: row.cooldown_s,
    });
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "automation.duplicated",
      target_type: "automation",
      target_id: String(created.id),
      details: { source_id: id },
      ip: req.ip || null,
    });
    res.status(201).json({ automation: automations.parseAutomationRow(created) });
  });

  app.delete("/api/automations/:id", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Automations-ID." });
      return;
    }
    if (!repository.getAutomation(id)) {
      res.status(404).json({ detail: "Automation nicht gefunden." });
      return;
    }
    repository.deleteAutomation(id);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "automation.deleted",
      target_type: "automation",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json({ ok: true });
  });

  app.post("/api/automations/:id/run", async (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Automations-ID." });
      return;
    }
    if (!repository.getAutomation(id)) {
      res.status(404).json({ detail: "Automation nicht gefunden." });
      return;
    }
    const resRun = await automations.triggerAutomationNow(id);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "automation.manual_run",
      target_type: "automation",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json(resRun);
  });
}
