import type { Express, Request, Response } from "express";
import type { AutomationEngine } from "../automations.js";
import type { Group, Store, User } from "../store.js";

export interface SceneRepository {
  createScene: Store["db"]["createScene"];
  getScene: Store["db"]["getScene"];
  updateScene: Store["db"]["updateScene"];
  deleteScene: Store["db"]["deleteScene"];
}

export interface SceneRouteDeps {
  requireAuth: (req: Request, res: Response) => User | null;
  requireAdmin: (req: Request, res: Response) => User | null;
  automations: AutomationEngine;
  validateActions: (raw: unknown) => { ok: true; actions: any[] } | { ok: false; error: string };
  scenes: SceneRepository;
  macropads: Store["macropads"];
  groups: Map<number, Group>;
  getLevel: (user: User, groupId: number) => number;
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

export function registerSceneRoutes(app: Express, deps: SceneRouteDeps): void {
  const {
    requireAuth,
    requireAdmin,
    automations,
    validateActions,
    scenes,
    macropads,
    groups,
    getLevel,
    saveStore,
    appendAudit,
  } = deps;

  app.get("/api/scenes", (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const list = automations.listScenes().filter((sc) => automations.canUserViewScene(user, sc));
    res.json({ scenes: list });
  });

  app.post("/api/scenes", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const name = String(req.body?.name ?? "").trim().slice(0, 60);
    if (!name) {
      res.status(400).json({ detail: "Szenenname erforderlich." });
      return;
    }
    const rawActions = req.body?.actions !== undefined ? req.body.actions : [];
    const actionsCheck = validateActions(rawActions);
    if (!actionsCheck.ok) {
      res.status(400).json({ detail: actionsCheck.error });
      return;
    }
    if (automations.wouldCreateSceneCycle(null, actionsCheck.actions)) {
      res.status(400).json({ detail: "Zyklische Szenenreferenz erkannt." });
      return;
    }
    const created = scenes.createScene({
      name,
      icon: req.body?.icon ? String(req.body.icon).slice(0, 32) : null,
      description: req.body?.description ? String(req.body.description).slice(0, 200) : null,
      actions_json: JSON.stringify(actionsCheck.actions),
    });
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "scene.created",
      target_type: "scene",
      target_id: String(created.id),
      ip: req.ip || null,
    });
    res.status(201).json({ scene: automations.parseSceneRow(created) });
  });

  app.patch("/api/scenes/:id", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Szenen-ID." });
      return;
    }
    if (!scenes.getScene(id)) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    let nextName: string | undefined;
    if (req.body?.name !== undefined) {
      nextName = String(req.body.name).trim().slice(0, 60);
      if (!nextName) {
        res.status(400).json({ detail: "Szenenname darf nicht leer sein." });
        return;
      }
    }
    let nextActionsJson: string | undefined;
    if (req.body?.actions !== undefined) {
      const actionsCheck = validateActions(req.body.actions);
      if (!actionsCheck.ok) {
        res.status(400).json({ detail: actionsCheck.error });
        return;
      }
      if (automations.wouldCreateSceneCycle(id, actionsCheck.actions)) {
        res.status(400).json({ detail: "Zyklische Szenenreferenz verhindert (Selbst-/Ringverweis)." });
        return;
      }
      nextActionsJson = JSON.stringify(actionsCheck.actions);
    }
    const updated = scenes.updateScene(id, {
      name: nextName,
      icon: req.body?.icon !== undefined ? (req.body.icon ? String(req.body.icon).slice(0, 32) : null) : undefined,
      description:
        req.body?.description !== undefined ? (req.body.description ? String(req.body.description).slice(0, 200) : null) : undefined,
      actions_json: nextActionsJson,
    });
    if (!updated) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "scene.updated",
      target_type: "scene",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json({ scene: automations.parseSceneRow(updated) });
  });

  app.delete("/api/scenes/:id", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Szenen-ID." });
      return;
    }
    if (!scenes.getScene(id)) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    scenes.deleteScene(id);
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "scene.deleted",
      target_type: "scene",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json({ ok: true });
  });

  app.post("/api/scenes/:id/activate", async (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Szenen-ID." });
      return;
    }
    const row = scenes.getScene(id);
    if (!row) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    let scene;
    try {
      scene = automations.parseSceneRow(row);
    } catch {
      res.status(500).json({ detail: "Szene enthält ungültige Aktionsdaten." });
      return;
    }
    const perm = automations.canUserExecuteActions(user, scene.actions, new Set([id]));
    if (!perm.ok) {
      res.status(403).json({ detail: perm.error });
      return;
    }
    const result = await automations.activateScene(id);
    appendAudit({
      user_id: user.id,
      username: user.name,
      action: "scene.activated",
      target_type: "scene",
      target_id: String(id),
      ip: req.ip || null,
    });
    res.json(result);
  });

  app.post("/api/scenes/:id/duplicate", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ detail: "Ungültige Szenen-ID." });
      return;
    }
    const row = scenes.getScene(id);
    if (!row) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    const baseName = `${row.name} (Kopie)`.slice(0, 60);
    const created = scenes.createScene({
      name: typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 60) : baseName,
      icon: row.icon,
      description: row.description,
      actions_json: row.actions_json,
    });
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "scene.duplicated",
      target_type: "scene",
      target_id: String(created.id),
      details: { source_id: id },
      ip: req.ip || null,
    });
    res.status(201).json({ scene: automations.parseSceneRow(created) });
  });

  app.post("/api/scenes/preview", async (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const rawActions = req.body?.actions;
    const actionsCheck = validateActions(rawActions);
    if (!actionsCheck.ok) {
      res.status(400).json({ detail: actionsCheck.error });
      return;
    }
    if (automations.wouldCreateSceneCycle(null, actionsCheck.actions)) {
      res.status(400).json({ detail: "Zyklische Szenenreferenz erkannt." });
      return;
    }
    const perm = automations.canUserExecuteActions(user, actionsCheck.actions, new Set());
    if (!perm.ok) {
      res.status(403).json({ detail: perm.error });
      return;
    }
    const result = await automations.runActions(actionsCheck.actions);
    appendAudit({
      user_id: user.id,
      username: user.name,
      action: "scene.previewed",
      target_type: "scene",
      target_id: "preview",
      ip: req.ip || null,
    });
    res.json(result);
  });

  app.get("/api/macropad-controllers", (req: Request, res: Response) => {
    const user = requireAuth(req, res);
    if (!user) return;
    const controllers = Array.from(macropads.values()).map((c) => ({
      id: c.id,
      name: c.name,
      all_targets_mode: c.all_targets_mode === "connected" ? "connected" : "all",
      profiles: (c.profiles || []).map((p) => ({ id: p.id, index: p.index, name: p.name, mode: p.mode })),
      controls: (c.controls || []).map((ctrl) => ({ id: ctrl.id, label: ctrl.label, type: ctrl.kind })),
    }));
    const visibleGroups = Array.from(groups.values())
      .filter((g) => getLevel(user, g.id) >= 1)
      .map((g) => ({ id: g.id, name: g.name }));
    res.json({ controllers, groups: visibleGroups });
  });

  app.post("/api/scenes/:id/bind-macropad", (req: Request, res: Response) => {
    const admin = requireAdmin(req, res);
    if (!admin) return;
    const sceneId = Number(req.params.id);
    const sceneRow = scenes.getScene(sceneId);
    if (!sceneRow) {
      res.status(404).json({ detail: "Szene nicht gefunden." });
      return;
    }
    const controllerId = String(req.body?.controller_id || "").trim();
    const controlId = String(req.body?.control_id || "").trim();
    const trigger = String(req.body?.trigger || "click").trim();
    const profileId = req.body?.profile_id ? String(req.body.profile_id).trim() : null;
    const allowedTriggers = new Set(["click", "double_click", "long_press", "press", "enc_press"]);
    if (!allowedTriggers.has(trigger)) {
      res.status(400).json({ detail: "Ungültiger Auslöser (Trigger)." });
      return;
    }
    const ctrl = macropads.get(controllerId);
    if (!ctrl) {
      res.status(404).json({ detail: "Makropad-Controller nicht gefunden." });
      return;
    }
    const control = (ctrl.controls || []).find((c) => c.id === controlId);
    if (!control) {
      res.status(404).json({ detail: "Taste/Element auf diesem Makropad nicht gefunden." });
      return;
    }
    let profileIndex: number | null = null;
    if (profileId) {
      const matchedProf = (ctrl.profiles || []).find((p) => p.id === profileId || String(p.index) === profileId);
      if (matchedProf && Number.isFinite(matchedProf.index)) {
        profileIndex = Math.max(0, Math.trunc(matchedProf.index));
      }
    }
    if (!Array.isArray(control.bindings)) control.bindings = [];
    const bindingId = `scene_${sceneId}_${controlId}_${trigger}${profileIndex !== null ? `_p${profileIndex}` : ""}`;
    const existingIdx = control.bindings.findIndex(
      (b) => b.id === bindingId || (b.trigger === trigger && (b.profile_index ?? null) === profileIndex),
    );
    const nextBinding = {
      id: bindingId,
      label: `Szene: ${sceneRow.name}`,
      profile_index: profileIndex,
      trigger: trigger as "click",
      mode: "single" as const,
      steps: [
        {
          action: "scene_activate" as unknown as "toggle",
          scene_id: sceneId,
        } as Record<string, unknown>,
      ],
    };
    if (existingIdx >= 0) {
      control.bindings[existingIdx] = nextBinding as unknown as (typeof control.bindings)[number];
    } else {
      control.bindings.push(nextBinding as unknown as (typeof control.bindings)[number]);
    }
    ctrl.updated_at = new Date().toISOString();
    macropads.set(ctrl.id, ctrl);
    saveStore();
    appendAudit({
      user_id: admin.id,
      username: admin.name,
      action: "scene.bound_macropad",
      target_type: "scene",
      target_id: String(sceneId),
      details: { controller_id: ctrl.id, control_id: controlId, trigger, profile_id: profileId, profile_index: profileIndex },
      ip: req.ip || null,
    });
    res.json({ ok: true, controller_id: ctrl.id, control_id: controlId, trigger, profile_index: profileIndex, binding: nextBinding });
  });
}
