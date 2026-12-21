import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface PersistedSessionRow {
  token_hash: string;
  user_id: number;
  expires_at: number;
  csrf_token: string;
  created_at: string;
  user_agent: string | null;
  ip: string | null;
}

export interface SensorHistoryRow {
  id: number;
  device_id: number;
  bundle_id: number | null;
  metric: string;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  recorded_at: string;
}

export interface EnergyReadingRow {
  id: number;
  device_id: number;
  bundle_id: number | null;
  power_w: number | null;
  voltage_v: number | null;
  current_a: number | null;
  energy_kwh: number | null;
  recorded_at: string;
}

export interface AuditLogRow {
  id: number;
  ts: string;
  user_id: number | null;
  username: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  details_json: string | null;
}

export interface AutomationRow {
  id: number;
  name: string;
  enabled: number;
  trigger_json: string;
  conditions_json: string;
  actions_json: string;
  execution_mode: string;
  stop_on_error: number;
  cooldown_s: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AutomationRunRow {
  id: number;
  automation_id: number;
  ts: string;
  status: string;
  summary: string | null;
  steps_json: string | null;
}

export interface SceneRow {
  id: number;
  name: string;
  icon: string | null;
  description: string | null;
  actions_json: string;
  created_at: string;
  updated_at: string;
}

export interface FavoriteRow {
  user_id: number;
  item_type: "bundle" | "scene" | "device" | "group";
  item_id: number;
  sort_order: number;
}

export interface PushSubscriptionRow {
  id: number;
  user_id: number;
  endpoint: string;
  keys_json: string;
  created_at: string;
}

export interface NotificationLogRow {
  id: number;
  ts: string;
  channel: string;
  event_type: string;
  title: string;
  message: string;
  ok: number;
  error: string | null;
}

export interface FirmwareReleaseRow {
  id: number;
  version: string;
  chip: string;
  board_id: string | null;
  filename: string;
  sha256: string;
  size_bytes: number;
  release_notes: string | null;
  created_at: string;
}

export interface OtaJobRow {
  id: number;
  device_id: number;
  release_id: number;
  status: string;
  progress: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface CommandHistoryRow {
  id: number;
  ts: string;
  user_id: number | null;
  username: string | null;
  device_id: number | null;
  device_name: string | null;
  bundle_id: number | null;
  bundle_name: string | null;
  group_id: number | null;
  source: string;
  command_summary: string;
  payload_json: string | null;
  status: string;
  ok: number;
  error_message: string | null;
  duration_ms: number | null;
}

export interface ModuleSettingRow {
  id: string;
  enabled: number;
  updated_at: string;
}

export interface DashboardLayoutRow {
  id: number;
  user_id: number;
  name: string;
  is_default: number;
  widgets_json: string;
  settings_json: string;
  created_at: string;
  updated_at: string;
}

export interface FlowGraphRow {
  id: number;
  kind: "automation" | "scene";
  target_id: number | null;
  name: string;
  enabled: number;
  nodes_json: string;
  edges_json: string;
  viewport_json: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface McuBundleRow {
  id: number;
  device_id: number;
  name: string;
  version: string;
  format: string;
  filename: string;
  content: string;
  meta_json: string;
  status: string;
  created_at: string;
}

export interface PinEventRow {
  id: number;
  device_id: number;
  pin: number;
  prev_value: string | null;
  new_value: string;
  edge: string;
  ts: string;
}

export interface FlowRuntimeStateRow {
  kind: string;
  key: string;
  value_json: string;
  updated_at: string;
}

export interface DeviceStatusEventRow {
  id: number;
  device_id: number;
  name: string;
  status: "online" | "offline" | "reconnected";
  reconnected: number;
  protocol: string | null;
  reason: string | null;
  ts: string;
}

export interface DeviceLogRow {
  id: number;
  device_id: number;
  protocol: string;
  level: string;
  message: string;
  at: string;
}

export const MAX_DEVICE_LOGS_PER_DEVICE = 100;

export class SmarthomeDatabase {
  readonly db: DatabaseSync;
  readonly sqlitePath: string;
  private readonly lockPath: string | null = null;
  private lockOwned = false;

  constructor(sqlitePath: string | null) {
    if (sqlitePath) {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
      this.sqlitePath = sqlitePath;
      this.lockPath = `${sqlitePath}.lock`;
      this.acquireLock();
    } else {
      this.sqlitePath = ":memory:";
    }
    try {
      this.db = new DatabaseSync(this.sqlitePath);
      if (this.sqlitePath !== ":memory:") {
        this.db.exec("PRAGMA journal_mode = WAL;");
        this.db.exec("PRAGMA synchronous = NORMAL;");
      }
    } catch (err) {
      this.releaseLock();
      throw err;
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        user_agent TEXT,
        ip TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS sensor_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        bundle_id INTEGER,
        metric TEXT NOT NULL,
        value_num REAL,
        value_text TEXT,
        unit TEXT,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sensor_hist_dev ON sensor_history(device_id, metric, recorded_at);
      CREATE INDEX IF NOT EXISTS idx_sensor_hist_bnd ON sensor_history(bundle_id, recorded_at);

      CREATE TABLE IF NOT EXISTS energy_readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        bundle_id INTEGER,
        power_w REAL,
        voltage_v REAL,
        current_a REAL,
        energy_kwh REAL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_energy_dev ON energy_readings(device_id, recorded_at);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        user_id INTEGER,
        username TEXT,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        ip TEXT,
        details_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts);

      CREATE TABLE IF NOT EXISTS automations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        trigger_json TEXT NOT NULL,
        conditions_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        execution_mode TEXT NOT NULL DEFAULT 'sequential',
        stop_on_error INTEGER NOT NULL DEFAULT 0,
        cooldown_s INTEGER NOT NULL DEFAULT 60,
        last_triggered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        automation_id INTEGER NOT NULL,
        ts TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT,
        steps_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_auto_runs_aid ON automation_runs(automation_id, ts);

      CREATE TABLE IF NOT EXISTS scenes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        icon TEXT,
        description TEXT,
        actions_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS favorites (
        user_id INTEGER NOT NULL,
        item_type TEXT NOT NULL,
        item_id INTEGER NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, item_type, item_id)
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        endpoint TEXT UNIQUE NOT NULL,
        keys_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        channel TEXT NOT NULL,
        event_type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        ok INTEGER NOT NULL,
        error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_notif_ts ON notifications_log(ts);

      CREATE TABLE IF NOT EXISTS firmware_releases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version TEXT NOT NULL,
        chip TEXT NOT NULL,
        board_id TEXT,
        filename TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        release_notes TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ota_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        release_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ota_jobs_dev ON ota_jobs(device_id, started_at);

      CREATE TABLE IF NOT EXISTS command_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        user_id INTEGER,
        username TEXT,
        device_id INTEGER,
        device_name TEXT,
        bundle_id INTEGER,
        bundle_name TEXT,
        group_id INTEGER,
        source TEXT NOT NULL,
        command_summary TEXT NOT NULL,
        payload_json TEXT,
        status TEXT NOT NULL,
        ok INTEGER NOT NULL,
        error_message TEXT,
        duration_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_cmd_hist_ts ON command_history(ts);
      CREATE INDEX IF NOT EXISTS idx_cmd_hist_bundle ON command_history(bundle_id, ts);
      CREATE INDEX IF NOT EXISTS idx_cmd_hist_device ON command_history(device_id, ts);

      CREATE TABLE IF NOT EXISTS module_settings (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dashboard_layouts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        widgets_json TEXT NOT NULL,
        settings_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dash_layouts_user ON dashboard_layouts(user_id);

      CREATE TABLE IF NOT EXISTS flow_graphs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL DEFAULT 'automation',
        target_id INTEGER,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        nodes_json TEXT NOT NULL,
        edges_json TEXT NOT NULL,
        viewport_json TEXT NOT NULL DEFAULT '{}',
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_flows_kind ON flow_graphs(kind, enabled);

      CREATE TABLE IF NOT EXISTS mcu_bundles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        format TEXT NOT NULL,
        filename TEXT NOT NULL,
        content TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'ready',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mcu_bundles_dev ON mcu_bundles(device_id, created_at);

      CREATE TABLE IF NOT EXISTS pin_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        pin INTEGER NOT NULL,
        prev_value TEXT,
        new_value TEXT NOT NULL,
        edge TEXT NOT NULL,
        ts TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pin_events_dev ON pin_events(device_id, pin, ts);

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS flow_runtime_state (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, key)
      );
      CREATE INDEX IF NOT EXISTS idx_flow_runtime_kind ON flow_runtime_state(kind);

      CREATE TABLE IF NOT EXISTS device_status_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        reconnected INTEGER NOT NULL DEFAULT 0,
        protocol TEXT,
        reason TEXT,
        ts TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dev_status_ev_ts ON device_status_events(ts);
      CREATE INDEX IF NOT EXISTS idx_dev_status_ev_dev ON device_status_events(device_id, ts);

      CREATE TABLE IF NOT EXISTS device_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id INTEGER NOT NULL,
        protocol TEXT NOT NULL,
        level TEXT NOT NULL,
        message TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_device_logs_dev_id ON device_logs(device_id, id DESC);
    `);

    // Idempotent additive migrations for existing SQLite databases
    this.ensureColumn("automations", "execution_mode", "TEXT NOT NULL DEFAULT 'sequential'");
    this.ensureColumn("automations", "stop_on_error", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("automation_runs", "steps_json", "TEXT");
    this.recordMigration(2, "v2_flow_runtime_and_device_history");
  }

  private recordMigration(version: number, name: string) {
    this.db
      .prepare(`INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`)
      .run(version, name, new Date().toISOString());
  }

  listSchemaMigrations(): Array<{ version: number; name: string; applied_at: string }> {
    return this.db
      .prepare(`SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC`)
      .all() as unknown as Array<{ version: number; name: string; applied_at: string }>;
  }

  private ensureColumn(table: string, column: string, definition: string) {
    if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) return;
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  // --- Sessions ---
  saveSession(row: PersistedSessionRow) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at, csrf_token, created_at, user_agent, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.token_hash,
        row.user_id,
        row.expires_at,
        row.csrf_token,
        row.created_at,
        row.user_agent,
        row.ip,
      );
  }

  getSession(tokenHash: string): PersistedSessionRow | undefined {
    const row = this.db
      .prepare(`SELECT token_hash, user_id, expires_at, csrf_token, created_at, user_agent, ip FROM sessions WHERE token_hash = ?`)
      .get(tokenHash) as PersistedSessionRow | undefined;
    return row;
  }

  deleteSession(tokenHash: string) {
    this.db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
  }

  deleteSessionsForUser(userId: number) {
    this.db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  }

  deleteOtherSessionsForUser(userId: number, keepTokenHash: string): number {
    const info = this.db
      .prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?`)
      .run(userId, keepTokenHash);
    return Number(info?.changes || 0);
  }

  pruneExpiredSessions(nowSec: number) {
    this.db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(nowSec);
  }

  listSessions(): PersistedSessionRow[] {
    return this.db
      .prepare(`SELECT token_hash, user_id, expires_at, csrf_token, created_at, user_agent, ip FROM sessions`)
      .all() as unknown as PersistedSessionRow[];
  }

  getTableStats(): { size_bytes: number; tables: Record<string, number> } {
    let sizeBytes = 0;
    if (this.sqlitePath !== ":memory:") {
      try {
        sizeBytes = fs.statSync(this.sqlitePath).size;
      } catch {
        sizeBytes = 0;
      }
    }
    const allowedTables = [
      "sessions",
      "sensor_history",
      "energy_readings",
      "automations",
      "automation_runs",
      "scenes",
      "favorites",
      "notifications_log",
      "firmware_releases",
      "ota_jobs",
      "audit_logs",
      "command_history",
    ];
    const tables: Record<string, number> = {};
    for (const tbl of allowedTables) {
      try {
        const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${tbl}`).get() as { cnt?: number } | undefined;
        tables[tbl] = Number(row?.cnt || 0);
      } catch {
        tables[tbl] = 0;
      }
    }
    return { size_bytes: sizeBytes, tables };
  }

  // --- Sensor History & Energy ---
  insertSensorReading(input: {
    device_id: number;
    bundle_id?: number | null;
    metric: string;
    value_num?: number | null;
    value_text?: string | null;
    unit?: string | null;
    recorded_at?: string;
  }) {
    const ts = input.recorded_at || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sensor_history (device_id, bundle_id, metric, value_num, value_text, unit, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.device_id,
        input.bundle_id ?? null,
        input.metric,
        input.value_num ?? null,
        input.value_text ?? null,
        input.unit ?? null,
        ts,
      );
  }

  querySensorHistoryPaged(opts: {
    device_id?: number;
    bundle_id?: number;
    metric?: string;
    since?: string;
    limit?: number;
    offset?: number;
    restrict_to_allowed?: boolean;
    allowed_bundle_ids?: number[];
    allowed_device_ids?: number[];
  }): { rows: SensorHistoryRow[]; total: number; limit: number; offset: number; has_more: boolean } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.device_id !== undefined) {
      clauses.push("device_id = ?");
      params.push(opts.device_id);
    }
    if (opts.bundle_id !== undefined) {
      clauses.push("bundle_id = ?");
      params.push(opts.bundle_id);
    }
    if (opts.metric) {
      clauses.push("metric = ?");
      params.push(opts.metric);
    }
    if (opts.since) {
      clauses.push("recorded_at >= ?");
      params.push(opts.since);
    }
    if (opts.restrict_to_allowed) {
      const bIds = (opts.allowed_bundle_ids || []).filter((id) => Number.isInteger(id));
      const dIds = (opts.allowed_device_ids || []).filter((id) => Number.isInteger(id));
      const permParts: string[] = [];
      if (bIds.length > 0) {
        permParts.push(`(bundle_id IS NOT NULL AND bundle_id IN (${bIds.map(() => "?").join(",")}))`);
        params.push(...bIds);
      }
      if (dIds.length > 0) {
        permParts.push(`(bundle_id IS NULL AND device_id IN (${dIds.map(() => "?").join(",")}))`);
        params.push(...dIds);
      }
      if (permParts.length === 0) {
        return {
          rows: [],
          total: 0,
          limit: Math.max(1, Math.min(2000, Number(opts.limit || 240))),
          offset: Math.max(0, Number(opts.offset || 0)),
          has_more: false,
        };
      }
      clauses.push(`(${permParts.join(" OR ")})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(2000, Math.floor(Number(opts.limit || 240))));
    const offset = Math.max(0, Math.floor(Number(opts.offset || 0)));
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM sensor_history ${where}`)
      .get(...params) as { total?: number } | undefined;
    const total = Number(countRow?.total || 0);
    const rows = this.db
      .prepare(
        `SELECT id, device_id, bundle_id, metric, value_num, value_text, unit, recorded_at
         FROM sensor_history ${where} ORDER BY recorded_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as SensorHistoryRow[];
    return {
      rows: rows.reverse(),
      total,
      limit,
      offset,
      has_more: offset + rows.length < total,
    };
  }

  querySensorHistory(opts: {
    device_id?: number;
    bundle_id?: number;
    metric?: string;
    since?: string;
    limit?: number;
  }): SensorHistoryRow[] {
    return this.querySensorHistoryPaged(opts).rows;
  }

  insertEnergyReading(input: {
    device_id: number;
    bundle_id?: number | null;
    power_w?: number | null;
    voltage_v?: number | null;
    current_a?: number | null;
    energy_kwh?: number | null;
    recorded_at?: string;
  }) {
    const ts = input.recorded_at || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO energy_readings (device_id, bundle_id, power_w, voltage_v, current_a, energy_kwh, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.device_id,
        input.bundle_id ?? null,
        input.power_w ?? null,
        input.voltage_v ?? null,
        input.current_a ?? null,
        input.energy_kwh ?? null,
        ts,
      );
  }

  queryEnergyReadingsPaged(opts: {
    device_id?: number;
    bundle_id?: number;
    since?: string;
    limit?: number;
    offset?: number;
    restrict_to_allowed?: boolean;
    allowed_bundle_ids?: number[];
    allowed_device_ids?: number[];
  }): { rows: EnergyReadingRow[]; total: number; limit: number; offset: number; has_more: boolean } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.device_id !== undefined) {
      clauses.push("device_id = ?");
      params.push(opts.device_id);
    }
    if (opts.bundle_id !== undefined) {
      clauses.push("bundle_id = ?");
      params.push(opts.bundle_id);
    }
    if (opts.since) {
      clauses.push("recorded_at >= ?");
      params.push(opts.since);
    }
    if (opts.restrict_to_allowed) {
      const bIds = (opts.allowed_bundle_ids || []).filter((id) => Number.isInteger(id));
      const dIds = (opts.allowed_device_ids || []).filter((id) => Number.isInteger(id));
      const permParts: string[] = [];
      if (bIds.length > 0) {
        permParts.push(`(bundle_id IS NOT NULL AND bundle_id IN (${bIds.map(() => "?").join(",")}))`);
        params.push(...bIds);
      }
      if (dIds.length > 0) {
        permParts.push(`(bundle_id IS NULL AND device_id IN (${dIds.map(() => "?").join(",")}))`);
        params.push(...dIds);
      }
      if (permParts.length === 0) {
        return {
          rows: [],
          total: 0,
          limit: Math.max(1, Math.min(2000, Number(opts.limit || 240))),
          offset: Math.max(0, Number(opts.offset || 0)),
          has_more: false,
        };
      }
      clauses.push(`(${permParts.join(" OR ")})`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(2000, Math.floor(Number(opts.limit || 240))));
    const offset = Math.max(0, Math.floor(Number(opts.offset || 0)));
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM energy_readings ${where}`)
      .get(...params) as { total?: number } | undefined;
    const total = Number(countRow?.total || 0);
    const rows = this.db
      .prepare(
        `SELECT id, device_id, bundle_id, power_w, voltage_v, current_a, energy_kwh, recorded_at
         FROM energy_readings ${where} ORDER BY recorded_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as EnergyReadingRow[];
    return {
      rows: rows.reverse(),
      total,
      limit,
      offset,
      has_more: offset + rows.length < total,
    };
  }

  queryEnergyReadings(opts: { device_id?: number; bundle_id?: number; since?: string; limit?: number }): EnergyReadingRow[] {
    return this.queryEnergyReadingsPaged(opts).rows;
  }

  // --- Audit Logs ---
  appendAudit(entry: {
    user_id?: number | null;
    username?: string | null;
    action: string;
    target_type?: string | null;
    target_id?: string | null;
    ip?: string | null;
    details?: unknown;
  }) {
    this.db
      .prepare(
        `INSERT INTO audit_logs (ts, user_id, username, action, target_type, target_id, ip, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        entry.user_id ?? null,
        entry.username ?? null,
        entry.action,
        entry.target_type ?? null,
        entry.target_id ?? null,
        entry.ip ?? null,
        entry.details !== undefined ? JSON.stringify(entry.details) : null,
      );
  }

  listAuditLogs(limit = 200): AuditLogRow[] {
    const clamped = Math.max(1, Math.min(1000, Number(limit || 200)));
    return this.db
      .prepare(
        `SELECT id, ts, user_id, username, action, target_type, target_id, ip, details_json
         FROM audit_logs ORDER BY id DESC LIMIT ?`,
      )
      .all(clamped) as unknown as AuditLogRow[];
  }

  // --- Automations ---
  listAutomations(): AutomationRow[] {
    return this.db
      .prepare(
        `SELECT id, name, enabled, trigger_json, conditions_json, actions_json, execution_mode, stop_on_error, cooldown_s, last_triggered_at, created_at, updated_at
         FROM automations ORDER BY id ASC`,
      )
      .all() as unknown as AutomationRow[];
  }

  getAutomation(id: number): AutomationRow | undefined {
    return this.db
      .prepare(
        `SELECT id, name, enabled, trigger_json, conditions_json, actions_json, execution_mode, stop_on_error, cooldown_s, last_triggered_at, created_at, updated_at
         FROM automations WHERE id = ?`,
      )
      .get(id) as AutomationRow | undefined;
  }

  createAutomation(input: {
    name: string;
    enabled: boolean;
    trigger_json: string;
    conditions_json: string;
    actions_json: string;
    execution_mode?: string;
    stop_on_error?: boolean;
    cooldown_s: number;
  }): AutomationRow {
    const now = new Date().toISOString();
    const execMode = input.execution_mode === "parallel" ? "parallel" : "sequential";
    const stopOnErr = input.stop_on_error ? 1 : 0;
    const res = this.db
      .prepare(
        `INSERT INTO automations (name, enabled, trigger_json, conditions_json, actions_json, execution_mode, stop_on_error, cooldown_s, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.name,
        input.enabled ? 1 : 0,
        input.trigger_json,
        input.conditions_json,
        input.actions_json,
        execMode,
        stopOnErr,
        input.cooldown_s,
        now,
        now,
      );
    return this.getAutomation(Number(res.lastInsertRowid))!;
  }

  updateAutomation(
    id: number,
    patch: Partial<{
      name: string;
      enabled: boolean;
      trigger_json: string;
      conditions_json: string;
      actions_json: string;
      execution_mode: string;
      stop_on_error: boolean;
      cooldown_s: number;
      last_triggered_at: string | null;
    }>,
  ): AutomationRow | undefined {
    const cur = this.getAutomation(id);
    if (!cur) return undefined;
    const now = new Date().toISOString();
    const nextMode =
      patch.execution_mode !== undefined
        ? patch.execution_mode === "parallel"
          ? "parallel"
          : "sequential"
        : cur.execution_mode || "sequential";
    const nextStop = patch.stop_on_error === undefined ? Number(cur.stop_on_error || 0) : patch.stop_on_error ? 1 : 0;
    this.db
      .prepare(
        `UPDATE automations
         SET name = ?, enabled = ?, trigger_json = ?, conditions_json = ?, actions_json = ?, execution_mode = ?, stop_on_error = ?, cooldown_s = ?, last_triggered_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? cur.name,
        patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0,
        patch.trigger_json ?? cur.trigger_json,
        patch.conditions_json ?? cur.conditions_json,
        patch.actions_json ?? cur.actions_json,
        nextMode,
        nextStop,
        patch.cooldown_s ?? cur.cooldown_s,
        patch.last_triggered_at === undefined ? cur.last_triggered_at : patch.last_triggered_at,
        now,
        id,
      );
    return this.getAutomation(id);
  }

  deleteAutomation(id: number) {
    this.db.prepare(`DELETE FROM automations WHERE id = ?`).run(id);
    this.db.prepare(`DELETE FROM automation_runs WHERE automation_id = ?`).run(id);
  }

  recordAutomationRun(automationId: number, status: string, summary: string, stepsJson?: string | null) {
    this.db
      .prepare(`INSERT INTO automation_runs (automation_id, ts, status, summary, steps_json) VALUES (?, ?, ?, ?, ?)`)
      .run(automationId, new Date().toISOString(), status, summary, stepsJson ?? null);
  }

  listAutomationRuns(limit = 50): AutomationRunRow[] {
    return this.db
      .prepare(`SELECT id, automation_id, ts, status, summary, steps_json FROM automation_runs ORDER BY id DESC LIMIT ?`)
      .all(Math.max(1, Math.min(500, limit))) as unknown as AutomationRunRow[];
  }

  // --- Scenes ---
  listScenes(): SceneRow[] {
    return this.db
      .prepare(`SELECT id, name, icon, description, actions_json, created_at, updated_at FROM scenes ORDER BY id ASC`)
      .all() as unknown as SceneRow[];
  }

  getScene(id: number): SceneRow | undefined {
    return this.db
      .prepare(`SELECT id, name, icon, description, actions_json, created_at, updated_at FROM scenes WHERE id = ?`)
      .get(id) as SceneRow | undefined;
  }

  createScene(input: { name: string; icon?: string | null; description?: string | null; actions_json: string }): SceneRow {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(`INSERT INTO scenes (name, icon, description, actions_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(input.name, input.icon ?? null, input.description ?? null, input.actions_json, now, now);
    return this.getScene(Number(res.lastInsertRowid))!;
  }

  updateScene(
    id: number,
    patch: Partial<{ name: string; icon: string | null; description: string | null; actions_json: string }>,
  ): SceneRow | undefined {
    const cur = this.getScene(id);
    if (!cur) return undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE scenes SET name = ?, icon = ?, description = ?, actions_json = ?, updated_at = ? WHERE id = ?`)
      .run(
        patch.name ?? cur.name,
        patch.icon === undefined ? cur.icon : patch.icon,
        patch.description === undefined ? cur.description : patch.description,
        patch.actions_json ?? cur.actions_json,
        now,
        id,
      );
    return this.getScene(id);
  }

  deleteScene(id: number) {
    this.db.prepare(`DELETE FROM scenes WHERE id = ?`).run(id);
  }

  // --- Favorites ---
  listFavorites(userId: number): FavoriteRow[] {
    return this.db
      .prepare(`SELECT user_id, item_type, item_id, sort_order FROM favorites WHERE user_id = ? ORDER BY sort_order ASC, item_id ASC`)
      .all(userId) as unknown as FavoriteRow[];
  }

  addFavorite(userId: number, itemType: FavoriteRow["item_type"], itemId: number, sortOrder = 0) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO favorites (user_id, item_type, item_id, sort_order) VALUES (?, ?, ?, ?)`,
      )
      .run(userId, itemType, itemId, sortOrder);
  }

  removeFavorite(userId: number, itemType: FavoriteRow["item_type"], itemId: number) {
    this.db
      .prepare(`DELETE FROM favorites WHERE user_id = ? AND item_type = ? AND item_id = ?`)
      .run(userId, itemType, itemId);
  }

  // --- Push & Notifications ---
  upsertPushSubscription(userId: number, endpoint: string, keysJson: string) {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (user_id, endpoint, keys_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys_json = excluded.keys_json`,
      )
      .run(userId, endpoint, keysJson, new Date().toISOString());
  }

  removePushSubscription(endpoint: string) {
    this.db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint);
  }

  listPushSubscriptions(userId?: number): PushSubscriptionRow[] {
    if (userId !== undefined) {
      return this.db
        .prepare(`SELECT id, user_id, endpoint, keys_json, created_at FROM push_subscriptions WHERE user_id = ?`)
        .all(userId) as unknown as PushSubscriptionRow[];
    }
    return this.db
      .prepare(`SELECT id, user_id, endpoint, keys_json, created_at FROM push_subscriptions`)
      .all() as unknown as PushSubscriptionRow[];
  }

  logNotification(entry: { channel: string; event_type: string; title: string; message: string; ok: boolean; error?: string | null }) {
    this.db
      .prepare(
        `INSERT INTO notifications_log (ts, channel, event_type, title, message, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(new Date().toISOString(), entry.channel, entry.event_type, entry.title, entry.message, entry.ok ? 1 : 0, entry.error ?? null);
  }

  listNotificationLogs(limit = 100): NotificationLogRow[] {
    return this.db
      .prepare(`SELECT id, ts, channel, event_type, title, message, ok, error FROM notifications_log ORDER BY id DESC LIMIT ?`)
      .all(Math.max(1, Math.min(500, limit))) as unknown as NotificationLogRow[];
  }

  // --- Firmware Releases & OTA ---
  createFirmwareRelease(input: {
    version: string;
    chip: string;
    board_id?: string | null;
    filename: string;
    sha256: string;
    size_bytes: number;
    release_notes?: string | null;
  }): FirmwareReleaseRow {
    const res = this.db
      .prepare(
        `INSERT INTO firmware_releases (version, chip, board_id, filename, sha256, size_bytes, release_notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.version,
        input.chip,
        input.board_id ?? null,
        input.filename,
        input.sha256,
        input.size_bytes,
        input.release_notes ?? null,
        new Date().toISOString(),
      );
    return this.getFirmwareRelease(Number(res.lastInsertRowid))!;
  }

  getFirmwareRelease(id: number): FirmwareReleaseRow | undefined {
    return this.db
      .prepare(
        `SELECT id, version, chip, board_id, filename, sha256, size_bytes, release_notes, created_at
         FROM firmware_releases WHERE id = ?`,
      )
      .get(id) as FirmwareReleaseRow | undefined;
  }

  listFirmwareReleases(): FirmwareReleaseRow[] {
    return this.db
      .prepare(
        `SELECT id, version, chip, board_id, filename, sha256, size_bytes, release_notes, created_at
         FROM firmware_releases ORDER BY id DESC`,
      )
      .all() as unknown as FirmwareReleaseRow[];
  }

  deleteFirmwareRelease(id: number) {
    this.db.prepare(`DELETE FROM firmware_releases WHERE id = ?`).run(id);
  }

  createOtaJob(deviceId: number, releaseId: number): OtaJobRow {
    const res = this.db
      .prepare(`INSERT INTO ota_jobs (device_id, release_id, status, progress, started_at) VALUES (?, ?, 'queued', 0, ?)`)
      .run(deviceId, releaseId, new Date().toISOString());
    return this.getOtaJob(Number(res.lastInsertRowid))!;
  }

  getOtaJob(id: number): OtaJobRow | undefined {
    return this.db
      .prepare(`SELECT id, device_id, release_id, status, progress, error, started_at, finished_at FROM ota_jobs WHERE id = ?`)
      .get(id) as OtaJobRow | undefined;
  }

  updateOtaJob(id: number, patch: Partial<{ status: string; progress: number; error: string | null; finished_at: string | null }>) {
    const cur = this.getOtaJob(id);
    if (!cur) return;
    this.db
      .prepare(`UPDATE ota_jobs SET status = ?, progress = ?, error = ?, finished_at = ? WHERE id = ?`)
      .run(
        patch.status ?? cur.status,
        patch.progress ?? cur.progress,
        patch.error === undefined ? cur.error : patch.error,
        patch.finished_at === undefined ? cur.finished_at : patch.finished_at,
        id,
      );
  }

  listOtaJobs(deviceId?: number, limit = 50): OtaJobRow[] {
    if (deviceId !== undefined) {
      return this.db
        .prepare(`SELECT id, device_id, release_id, status, progress, error, started_at, finished_at FROM ota_jobs WHERE device_id = ? ORDER BY id DESC LIMIT ?`)
        .all(deviceId, Math.max(1, Math.min(200, limit))) as unknown as OtaJobRow[];
    }
    return this.db
      .prepare(`SELECT id, device_id, release_id, status, progress, error, started_at, finished_at FROM ota_jobs ORDER BY id DESC LIMIT ?`)
      .all(Math.max(1, Math.min(200, limit))) as unknown as OtaJobRow[];
  }

  exportSqliteTables() {
    return {
      automations: this.listAutomations(),
      automation_runs: this.db
        .prepare(`SELECT id, automation_id, ts, status, summary, steps_json FROM automation_runs ORDER BY id ASC`)
        .all() as unknown as AutomationRunRow[],
      scenes: this.listScenes(),
      favorites: this.db
        .prepare(`SELECT user_id, item_type, item_id, sort_order FROM favorites ORDER BY user_id ASC, sort_order ASC`)
        .all() as unknown as FavoriteRow[],
      push_subscriptions: this.db
        .prepare(`SELECT id, user_id, endpoint, keys_json, created_at FROM push_subscriptions ORDER BY id ASC`)
        .all() as unknown as PushSubscriptionRow[],
      notifications_log: this.db
        .prepare(`SELECT id, ts, channel, event_type, title, message, ok, error FROM notifications_log ORDER BY id ASC`)
        .all() as unknown as NotificationLogRow[],
      firmware_releases: this.listFirmwareReleases(),
      ota_jobs: this.db
        .prepare(`SELECT id, device_id, release_id, status, progress, error, started_at, finished_at FROM ota_jobs ORDER BY id ASC`)
        .all() as unknown as OtaJobRow[],
      sensor_history: this.db
        .prepare(`SELECT id, device_id, bundle_id, metric, value_num, value_text, unit, recorded_at FROM sensor_history ORDER BY id ASC`)
        .all() as unknown as SensorHistoryRow[],
      energy_readings: this.db
        .prepare(`SELECT id, device_id, bundle_id, power_w, voltage_v, current_a, energy_kwh, recorded_at FROM energy_readings ORDER BY id ASC`)
        .all() as unknown as EnergyReadingRow[],
      audit_logs: this.db
        .prepare(`SELECT id, ts, user_id, username, action, target_type, target_id, ip, details_json FROM audit_logs ORDER BY id ASC`)
        .all() as unknown as AuditLogRow[],
      command_history: this.db
        .prepare(`SELECT id, ts, user_id, username, device_id, device_name, bundle_id, bundle_name, group_id, source, command_summary, payload_json, status, ok, error_message, duration_ms FROM command_history ORDER BY id ASC`)
        .all() as unknown as CommandHistoryRow[],
      module_settings: this.listModuleSettings(),
      dashboard_layouts: this.db
        .prepare(`SELECT id, user_id, name, is_default, widgets_json, settings_json, created_at, updated_at FROM dashboard_layouts ORDER BY id ASC`)
        .all() as unknown as DashboardLayoutRow[],
      flow_graphs: this.listFlowGraphs(),
      mcu_bundles: this.db
        .prepare(`SELECT id, device_id, name, version, format, filename, content, meta_json, status, created_at FROM mcu_bundles ORDER BY id ASC`)
        .all() as unknown as McuBundleRow[],
      pin_events: this.db
        .prepare(`SELECT id, device_id, pin, prev_value, new_value, edge, ts FROM pin_events ORDER BY id ASC LIMIT 1000`)
        .all() as unknown as PinEventRow[],
    };
  }

  // --- Command History ---
  appendCommandHistory(entry: {
    ts?: string;
    user_id?: number | null;
    username?: string | null;
    device_id?: number | null;
    device_name?: string | null;
    bundle_id?: number | null;
    bundle_name?: string | null;
    group_id?: number | null;
    source: string;
    command_summary: string;
    payload?: unknown;
    status: string;
    ok: boolean;
    error_message?: string | null;
    duration_ms?: number | null;
  }) {
    const ts = entry.ts || new Date().toISOString();
    const payloadJson = entry.payload !== undefined ? JSON.stringify(entry.payload).slice(0, 1000) : null;
    this.db
      .prepare(
        `INSERT INTO command_history (ts, user_id, username, device_id, device_name, bundle_id, bundle_name, group_id, source, command_summary, payload_json, status, ok, error_message, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ts,
        entry.user_id ?? null,
        entry.username ? String(entry.username).slice(0, 80) : null,
        entry.device_id ?? null,
        entry.device_name ? String(entry.device_name).slice(0, 80) : null,
        entry.bundle_id ?? null,
        entry.bundle_name ? String(entry.bundle_name).slice(0, 80) : null,
        entry.group_id ?? null,
        String(entry.source || "api").slice(0, 40),
        String(entry.command_summary || "").slice(0, 200),
        payloadJson,
        String(entry.status || (entry.ok ? "ok" : "failed")).slice(0, 32),
        entry.ok ? 1 : 0,
        entry.error_message ? String(entry.error_message).slice(0, 400) : null,
        entry.duration_ms !== undefined && entry.duration_ms !== null && Number.isFinite(entry.duration_ms)
          ? Math.max(0, Math.round(entry.duration_ms))
          : null,
      );
    this.pruneCommandHistory(2000, 30);
  }

  pruneCommandHistory(maxRows = 2000, maxAgeDays = 30) {
    const cutoff = new Date(Date.now() - Math.max(1, maxAgeDays) * 86_400_000).toISOString();
    this.db.prepare(`DELETE FROM command_history WHERE ts < ?`).run(cutoff);
    const keep = Math.max(1, Math.min(10000, Math.trunc(maxRows)));
    this.db
      .prepare(
        `DELETE FROM command_history WHERE id NOT IN (SELECT id FROM command_history ORDER BY id DESC LIMIT ?)`,
      )
      .run(keep);
  }

  queryCommandHistory(opts?: {
    limit?: number;
    offset?: number;
    ok?: boolean;
    device_id?: number;
    bundle_id?: number;
    group_id?: number;
    source?: string;
    restrict_to_allowed?: boolean;
    allowed_bundle_ids?: number[];
    allowed_device_ids?: number[];
    allowed_group_ids?: number[];
  }): { rows: CommandHistoryRow[]; total: number; limit: number; offset: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts?.ok !== undefined) {
      where.push("ok = ?");
      params.push(opts.ok ? 1 : 0);
    }
    if (opts?.device_id !== undefined && Number.isInteger(opts.device_id)) {
      where.push("device_id = ?");
      params.push(opts.device_id);
    }
    if (opts?.bundle_id !== undefined && Number.isInteger(opts.bundle_id)) {
      where.push("bundle_id = ?");
      params.push(opts.bundle_id);
    }
    if (opts?.group_id !== undefined && Number.isInteger(opts.group_id)) {
      where.push("group_id = ?");
      params.push(opts.group_id);
    }
    if (opts?.source) {
      where.push("source = ?");
      params.push(String(opts.source).slice(0, 40));
    }
    if (opts?.restrict_to_allowed) {
      const clauses: string[] = [];
      const bIds = (opts.allowed_bundle_ids || []).filter((n) => Number.isInteger(n));
      const dIds = (opts.allowed_device_ids || []).filter((n) => Number.isInteger(n));
      const gIds = (opts.allowed_group_ids || []).filter((n) => Number.isInteger(n));
      if (bIds.length > 0) {
        clauses.push(`bundle_id IN (${bIds.map(() => "?").join(",")})`);
        params.push(...bIds);
      }
      if (dIds.length > 0) {
        clauses.push(`device_id IN (${dIds.map(() => "?").join(",")})`);
        params.push(...dIds);
      }
      if (gIds.length > 0) {
        clauses.push(`group_id IN (${gIds.map(() => "?").join(",")})`);
        params.push(...gIds);
      }
      if (clauses.length === 0) {
        return { rows: [], total: 0, limit: Math.max(1, Math.min(200, opts?.limit ?? 50)), offset: Math.max(0, opts?.offset ?? 0) };
      }
      where.push(`(${clauses.join(" OR ")})`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(opts?.offset ?? 0));
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM command_history ${whereSql}`)
      .get(...params) as { cnt?: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    const rows = this.db
      .prepare(
        `SELECT id, ts, user_id, username, device_id, device_name, bundle_id, bundle_name, group_id, source, command_summary, payload_json, status, ok, error_message, duration_ms
         FROM command_history ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as CommandHistoryRow[];
    return { rows, total, limit, offset };
  }

  clearCommandHistory(olderThanDays?: number): number {
    if (olderThanDays !== undefined && Number.isFinite(olderThanDays) && olderThanDays > 0) {
      const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
      const res = this.db.prepare(`DELETE FROM command_history WHERE ts < ?`).run(cutoff);
      return Number(res.changes ?? 0);
    }
    const res = this.db.prepare(`DELETE FROM command_history`).run();
    return Number(res.changes ?? 0);
  }

  importSqliteTables(data: {
    automations?: AutomationRow[];
    automation_runs?: AutomationRunRow[];
    scenes?: SceneRow[];
    favorites?: FavoriteRow[];
    push_subscriptions?: PushSubscriptionRow[];
    notifications_log?: NotificationLogRow[];
    firmware_releases?: FirmwareReleaseRow[];
    ota_jobs?: OtaJobRow[];
    sensor_history?: SensorHistoryRow[];
    energy_readings?: EnergyReadingRow[];
    audit_logs?: AuditLogRow[];
    command_history?: CommandHistoryRow[];
    module_settings?: ModuleSettingRow[];
    dashboard_layouts?: DashboardLayoutRow[];
    flow_graphs?: FlowGraphRow[];
    mcu_bundles?: McuBundleRow[];
    pin_events?: PinEventRow[];
  }) {
    if (!data || typeof data !== "object") {
      throw new Error("Ungültige SQLite-Backupdaten.");
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (Array.isArray(data.automations)) {
        this.db.exec("DELETE FROM automations;");
        const stmt = this.db.prepare(
          `INSERT INTO automations (id, name, enabled, trigger_json, conditions_json, actions_json, execution_mode, stop_on_error, cooldown_s, last_triggered_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const a of data.automations) {
          stmt.run(
            a.id,
            a.name,
            a.enabled,
            a.trigger_json,
            a.conditions_json,
            a.actions_json,
            a.execution_mode === "parallel" ? "parallel" : "sequential",
            a.stop_on_error ? 1 : 0,
            a.cooldown_s,
            a.last_triggered_at ?? null,
            a.created_at,
            a.updated_at,
          );
        }
      }
      if (Array.isArray(data.automation_runs)) {
        this.db.exec("DELETE FROM automation_runs;");
        const stmt = this.db.prepare(
          `INSERT INTO automation_runs (id, automation_id, ts, status, summary, steps_json) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const r of data.automation_runs) {
          stmt.run(r.id, r.automation_id, r.ts, r.status, r.summary ?? null, r.steps_json ?? null);
        }
      }
      if (Array.isArray(data.scenes)) {
        this.db.exec("DELETE FROM scenes;");
        const stmt = this.db.prepare(
          `INSERT INTO scenes (id, name, icon, description, actions_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const s of data.scenes) {
          stmt.run(s.id, s.name, s.icon ?? null, s.description ?? null, s.actions_json, s.created_at, s.updated_at);
        }
      }
      if (Array.isArray(data.favorites)) {
        this.db.exec("DELETE FROM favorites;");
        const stmt = this.db.prepare(
          `INSERT INTO favorites (user_id, item_type, item_id, sort_order) VALUES (?, ?, ?, ?)`,
        );
        for (const f of data.favorites) {
          stmt.run(f.user_id, f.item_type, f.item_id, f.sort_order ?? 0);
        }
      }
      if (Array.isArray(data.push_subscriptions)) {
        this.db.exec("DELETE FROM push_subscriptions;");
        const stmt = this.db.prepare(
          `INSERT INTO push_subscriptions (id, user_id, endpoint, keys_json, created_at) VALUES (?, ?, ?, ?, ?)`,
        );
        for (const p of data.push_subscriptions) {
          stmt.run(p.id, p.user_id, p.endpoint, p.keys_json, p.created_at);
        }
      }
      if (Array.isArray(data.notifications_log)) {
        this.db.exec("DELETE FROM notifications_log;");
        const stmt = this.db.prepare(
          `INSERT INTO notifications_log (id, ts, channel, event_type, title, message, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const n of data.notifications_log) {
          stmt.run(n.id, n.ts, n.channel, n.event_type, n.title, n.message, n.ok ? 1 : 0, n.error ?? null);
        }
      }
      if (Array.isArray(data.firmware_releases)) {
        this.db.exec("DELETE FROM firmware_releases;");
        const stmt = this.db.prepare(
          `INSERT INTO firmware_releases (id, version, chip, board_id, filename, sha256, size_bytes, release_notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const fw of data.firmware_releases) {
          stmt.run(fw.id, fw.version, fw.chip, fw.board_id ?? null, fw.filename, fw.sha256, fw.size_bytes, fw.release_notes ?? null, fw.created_at);
        }
      }
      if (Array.isArray(data.ota_jobs)) {
        this.db.exec("DELETE FROM ota_jobs;");
        const stmt = this.db.prepare(
          `INSERT INTO ota_jobs (id, device_id, release_id, status, progress, error, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const j of data.ota_jobs) {
          stmt.run(j.id, j.device_id, j.release_id, j.status, j.progress ?? 0, j.error ?? null, j.started_at, j.finished_at ?? null);
        }
      }
      if (Array.isArray(data.sensor_history)) {
        this.db.exec("DELETE FROM sensor_history;");
        const stmt = this.db.prepare(
          `INSERT INTO sensor_history (id, device_id, bundle_id, metric, value_num, value_text, unit, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const s of data.sensor_history) {
          stmt.run(s.id, s.device_id, s.bundle_id ?? null, s.metric, s.value_num ?? null, s.value_text ?? null, s.unit ?? null, s.recorded_at);
        }
      }
      if (Array.isArray(data.energy_readings)) {
        this.db.exec("DELETE FROM energy_readings;");
        const stmt = this.db.prepare(
          `INSERT INTO energy_readings (id, device_id, bundle_id, power_w, voltage_v, current_a, energy_kwh, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const e of data.energy_readings) {
          stmt.run(e.id, e.device_id, e.bundle_id ?? null, e.power_w ?? null, e.voltage_v ?? null, e.current_a ?? null, e.energy_kwh ?? null, e.recorded_at);
        }
      }
      if (Array.isArray(data.audit_logs)) {
        this.db.exec("DELETE FROM audit_logs;");
        const stmt = this.db.prepare(
          `INSERT INTO audit_logs (id, ts, user_id, username, action, target_type, target_id, ip, details_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const a of data.audit_logs) {
          stmt.run(a.id, a.ts, a.user_id ?? null, a.username ?? null, a.action, a.target_type ?? null, a.target_id ?? null, a.ip ?? null, a.details_json ?? null);
        }
      }
      if (Array.isArray(data.command_history)) {
        this.db.exec("DELETE FROM command_history;");
        const stmt = this.db.prepare(
          `INSERT INTO command_history (id, ts, user_id, username, device_id, device_name, bundle_id, bundle_name, group_id, source, command_summary, payload_json, status, ok, error_message, duration_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const c of data.command_history) {
          stmt.run(
            c.id,
            c.ts,
            c.user_id ?? null,
            c.username ?? null,
            c.device_id ?? null,
            c.device_name ?? null,
            c.bundle_id ?? null,
            c.bundle_name ?? null,
            c.group_id ?? null,
            c.source,
            c.command_summary,
            c.payload_json ?? null,
            c.status,
            c.ok ? 1 : 0,
            c.error_message ?? null,
            c.duration_ms ?? null,
          );
        }
      }

      if (Array.isArray(data.module_settings)) {
        this.db.exec("DELETE FROM module_settings;");
        const stmt = this.db.prepare(`INSERT INTO module_settings (id, enabled, updated_at) VALUES (?, ?, ?)`);
        for (const m of data.module_settings) {
          stmt.run(m.id, m.enabled ? 1 : 0, m.updated_at || new Date().toISOString());
        }
      }
      if (Array.isArray(data.dashboard_layouts)) {
        this.db.exec("DELETE FROM dashboard_layouts;");
        const stmt = this.db.prepare(
          `INSERT INTO dashboard_layouts (id, user_id, name, is_default, widgets_json, settings_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const dl of data.dashboard_layouts) {
          stmt.run(dl.id, dl.user_id, dl.name, dl.is_default ? 1 : 0, dl.widgets_json, dl.settings_json || "{}", dl.created_at, dl.updated_at);
        }
      }
      if (Array.isArray(data.flow_graphs)) {
        this.db.exec("DELETE FROM flow_graphs;");
        const stmt = this.db.prepare(
          `INSERT INTO flow_graphs (id, kind, target_id, name, enabled, nodes_json, edges_json, viewport_json, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const fg of data.flow_graphs) {
          stmt.run(fg.id, fg.kind || "automation", fg.target_id ?? null, fg.name, fg.enabled ? 1 : 0, fg.nodes_json, fg.edges_json, fg.viewport_json || "{}", fg.last_error ?? null, fg.created_at, fg.updated_at);
        }
      }
      if (Array.isArray(data.mcu_bundles)) {
        this.db.exec("DELETE FROM mcu_bundles;");
        const stmt = this.db.prepare(
          `INSERT INTO mcu_bundles (id, device_id, name, version, format, filename, content, meta_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const mb of data.mcu_bundles) {
          stmt.run(mb.id, mb.device_id, mb.name, mb.version, mb.format, mb.filename, mb.content, mb.meta_json || "{}", mb.status || "ready", mb.created_at);
        }
      }
      if (Array.isArray(data.pin_events)) {
        this.db.exec("DELETE FROM pin_events;");
        const stmt = this.db.prepare(
          `INSERT INTO pin_events (id, device_id, pin, prev_value, new_value, edge, ts) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const pe of data.pin_events) {
          stmt.run(pe.id, pe.device_id, pe.pin, pe.prev_value ?? null, pe.new_value, pe.edge, pe.ts);
        }
      }

      const integrityRow = this.db.prepare("PRAGMA integrity_check;").get() as { integrity_check?: string } | undefined;
      if (integrityRow?.integrity_check !== "ok") {
        throw new Error(`SQLite Integritätsprüfung fehlgeschlagen: ${integrityRow?.integrity_check || "unbekannt"}`);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback error if transaction wasn't active
      }
      throw err;
    }
  }

  // --- Optional Module Settings ---
  listModuleSettings(): ModuleSettingRow[] {
    return this.db
      .prepare(`SELECT id, enabled, updated_at FROM module_settings ORDER BY id ASC`)
      .all() as unknown as ModuleSettingRow[];
  }

  getModuleSettingsMap(): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const r of this.listModuleSettings()) {
      out[r.id] = Boolean(r.enabled);
    }
    return out;
  }

  setModuleSettings(updates: Record<string, boolean>) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO module_settings (id, enabled, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
    );
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      for (const [id, enabled] of Object.entries(updates)) {
        stmt.run(id, enabled ? 1 : 0, now);
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  // --- Customizable Dashboard Layouts ---
  listDashboardLayouts(userId: number): DashboardLayoutRow[] {
    return this.db
      .prepare(`SELECT id, user_id, name, is_default, widgets_json, settings_json, created_at, updated_at FROM dashboard_layouts WHERE user_id = ? ORDER BY is_default DESC, id ASC`)
      .all(userId) as unknown as DashboardLayoutRow[];
  }

  getDashboardLayout(id: number): DashboardLayoutRow | null {
    const row = this.db
      .prepare(`SELECT id, user_id, name, is_default, widgets_json, settings_json, created_at, updated_at FROM dashboard_layouts WHERE id = ?`)
      .get(id) as unknown as DashboardLayoutRow | undefined;
    return row || null;
  }

  createDashboardLayout(input: {
    user_id: number;
    name: string;
    is_default?: boolean;
    widgets_json: string;
    settings_json?: string;
  }): DashboardLayoutRow {
    const now = new Date().toISOString();
    if (input.is_default) {
      this.db.prepare(`UPDATE dashboard_layouts SET is_default = 0 WHERE user_id = ?`).run(input.user_id);
    }
    const res = this.db
      .prepare(
        `INSERT INTO dashboard_layouts (user_id, name, is_default, widgets_json, settings_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.user_id,
        input.name.slice(0, 80),
        input.is_default ? 1 : 0,
        input.widgets_json,
        input.settings_json || "{}",
        now,
        now,
      );
    return this.getDashboardLayout(Number(res.lastInsertRowid))!;
  }

  updateDashboardLayout(
    id: number,
    patch: { name?: string; is_default?: boolean; widgets_json?: string; settings_json?: string },
  ): DashboardLayoutRow | null {
    const cur = this.getDashboardLayout(id);
    if (!cur) return null;
    if (patch.is_default) {
      this.db.prepare(`UPDATE dashboard_layouts SET is_default = 0 WHERE user_id = ?`).run(cur.user_id);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE dashboard_layouts SET name = ?, is_default = ?, widgets_json = ?, settings_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name.slice(0, 80) : cur.name,
        patch.is_default !== undefined ? (patch.is_default ? 1 : 0) : cur.is_default,
        patch.widgets_json !== undefined ? patch.widgets_json : cur.widgets_json,
        patch.settings_json !== undefined ? patch.settings_json : cur.settings_json,
        now,
        id,
      );
    return this.getDashboardLayout(id);
  }

  deleteDashboardLayout(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM dashboard_layouts WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // --- Visual Flow Graphs ---
  listFlowGraphs(kind?: "automation" | "scene"): FlowGraphRow[] {
    if (kind) {
      return this.db
        .prepare(`SELECT id, kind, target_id, name, enabled, nodes_json, edges_json, viewport_json, last_error, created_at, updated_at FROM flow_graphs WHERE kind = ? ORDER BY id DESC`)
        .all(kind) as unknown as FlowGraphRow[];
    }
    return this.db
      .prepare(`SELECT id, kind, target_id, name, enabled, nodes_json, edges_json, viewport_json, last_error, created_at, updated_at FROM flow_graphs ORDER BY id DESC`)
      .all() as unknown as FlowGraphRow[];
  }

  getFlowGraph(id: number): FlowGraphRow | null {
    const row = this.db
      .prepare(`SELECT id, kind, target_id, name, enabled, nodes_json, edges_json, viewport_json, last_error, created_at, updated_at FROM flow_graphs WHERE id = ?`)
      .get(id) as unknown as FlowGraphRow | undefined;
    return row || null;
  }

  createFlowGraph(input: {
    kind: "automation" | "scene";
    target_id?: number | null;
    name: string;
    enabled?: boolean;
    nodes_json: string;
    edges_json: string;
    viewport_json?: string;
    last_error?: string | null;
  }): FlowGraphRow {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO flow_graphs (kind, target_id, name, enabled, nodes_json, edges_json, viewport_json, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.kind,
        input.target_id ?? null,
        input.name.slice(0, 80),
        input.enabled === false ? 0 : 1,
        input.nodes_json,
        input.edges_json,
        input.viewport_json || "{}",
        input.last_error ?? null,
        now,
        now,
      );
    return this.getFlowGraph(Number(res.lastInsertRowid))!;
  }

  updateFlowGraph(
    id: number,
    patch: {
      name?: string;
      enabled?: boolean;
      target_id?: number | null;
      nodes_json?: string;
      edges_json?: string;
      viewport_json?: string;
      last_error?: string | null;
    },
  ): FlowGraphRow | null {
    const cur = this.getFlowGraph(id);
    if (!cur) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE flow_graphs SET name = ?, enabled = ?, target_id = ?, nodes_json = ?, edges_json = ?, viewport_json = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name.slice(0, 80) : cur.name,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled,
        patch.target_id !== undefined ? patch.target_id : cur.target_id,
        patch.nodes_json !== undefined ? patch.nodes_json : cur.nodes_json,
        patch.edges_json !== undefined ? patch.edges_json : cur.edges_json,
        patch.viewport_json !== undefined ? patch.viewport_json : cur.viewport_json,
        patch.last_error !== undefined ? patch.last_error : cur.last_error,
        now,
        id,
      );
    return this.getFlowGraph(id);
  }

  deleteFlowGraph(id: number): boolean {
    const res = this.db.prepare(`DELETE FROM flow_graphs WHERE id = ?`).run(id);
    return Number(res.changes || 0) > 0;
  }

  // --- Microcontroller Saved Bundles ---
  listMcuBundles(deviceId: number): McuBundleRow[] {
    return this.db
      .prepare(`SELECT id, device_id, name, version, format, filename, content, meta_json, status, created_at FROM mcu_bundles WHERE device_id = ? ORDER BY id DESC`)
      .all(deviceId) as unknown as McuBundleRow[];
  }

  listAllMcuBundleCounts(): Record<number, number> {
    const rows = this.db
      .prepare(`SELECT device_id, COUNT(*) AS cnt FROM mcu_bundles GROUP BY device_id`)
      .all() as Array<{ device_id: number; cnt: number }>;
    const out: Record<number, number> = {};
    for (const r of rows) out[r.device_id] = Number(r.cnt || 0);
    return out;
  }

  getMcuBundle(id: number): McuBundleRow | null {
    const row = this.db
      .prepare(`SELECT id, device_id, name, version, format, filename, content, meta_json, status, created_at FROM mcu_bundles WHERE id = ?`)
      .get(id) as unknown as McuBundleRow | undefined;
    return row || null;
  }

  createMcuBundle(input: {
    device_id: number;
    name: string;
    version: string;
    format: string;
    filename: string;
    content: string;
    meta_json?: string;
    status?: string;
  }): McuBundleRow {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO mcu_bundles (device_id, name, version, format, filename, content, meta_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.device_id,
        input.name.slice(0, 80),
        input.version.slice(0, 32),
        input.format.slice(0, 24),
        input.filename.slice(0, 120),
        input.content,
        input.meta_json || "{}",
        input.status || "ready",
        now,
      );
    return this.getMcuBundle(Number(res.lastInsertRowid))!;
  }

  deleteMcuBundle(id: number, deviceId: number): boolean {
    const res = this.db.prepare(`DELETE FROM mcu_bundles WHERE id = ? AND device_id = ?`).run(id, deviceId);
    return Number(res.changes || 0) > 0;
  }

  // --- Pin Events ---
  recordPinEvent(input: { device_id: number; pin: number; prev_value: string | null; new_value: string; edge: string }) {
    const ts = new Date().toISOString();
    this.db
      .prepare(`INSERT INTO pin_events (device_id, pin, prev_value, new_value, edge, ts) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(input.device_id, input.pin, input.prev_value, input.new_value.slice(0, 64), input.edge.slice(0, 16), ts);
    // Keep last 2000 pin events
    this.db
      .prepare(`DELETE FROM pin_events WHERE id NOT IN (SELECT id FROM pin_events ORDER BY id DESC LIMIT 2000)`)
      .run();
  }

  listPinEvents(opts: { device_id?: number; limit?: number } = {}): PinEventRow[] {
    const limit = Math.max(1, Math.min(200, opts.limit || 50));
    if (opts.device_id !== undefined) {
      return this.db
        .prepare(`SELECT id, device_id, pin, prev_value, new_value, edge, ts FROM pin_events WHERE device_id = ? ORDER BY id DESC LIMIT ?`)
        .all(opts.device_id, limit) as unknown as PinEventRow[];
    }
    return this.db
      .prepare(`SELECT id, device_id, pin, prev_value, new_value, edge, ts FROM pin_events ORDER BY id DESC LIMIT ?`)
      .all(limit) as unknown as PinEventRow[];
  }

  // --- Persistent Flow Runtime State (vars, counters, stopwatches, countdowns, device_status) ---
  listFlowRuntimeState(kind?: string): FlowRuntimeStateRow[] {
    if (kind) {
      return this.db
        .prepare(`SELECT kind, key, value_json, updated_at FROM flow_runtime_state WHERE kind = ? ORDER BY key ASC`)
        .all(kind) as unknown as FlowRuntimeStateRow[];
    }
    return this.db
      .prepare(`SELECT kind, key, value_json, updated_at FROM flow_runtime_state ORDER BY kind ASC, key ASC`)
      .all() as unknown as FlowRuntimeStateRow[];
  }

  upsertFlowRuntimeState(kind: string, key: string, valueJson: string): void {
    const safeKind = String(kind).slice(0, 32);
    const safeKey = String(key).slice(0, 96);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO flow_runtime_state (kind, key, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(safeKind, safeKey, valueJson, now);
  }

  deleteFlowRuntimeState(kind: string, key: string): void {
    this.db.prepare(`DELETE FROM flow_runtime_state WHERE kind = ? AND key = ?`).run(kind, key);
  }

  // --- Persistent Device Online/Offline/Reconnected Event History ---
  recordDeviceStatusEvent(input: {
    device_id: number;
    name: string;
    status: "online" | "offline" | "reconnected";
    reconnected: boolean;
    protocol?: string | null;
    reason?: string | null;
    ts?: string;
  }) {
    const ts = input.ts || new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO device_status_events (device_id, name, status, reconnected, protocol, reason, ts)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.device_id,
        String(input.name).slice(0, 100),
        input.status,
        input.reconnected ? 1 : 0,
        input.protocol ? String(input.protocol).slice(0, 32) : null,
        input.reason ? String(input.reason).slice(0, 240) : null,
        ts,
      );
    // Cap history cleanly at last 500 events
    this.db
      .prepare(`DELETE FROM device_status_events WHERE id NOT IN (SELECT id FROM device_status_events ORDER BY id DESC LIMIT 500)`)
      .run();
    return {
      id: Number(res.lastInsertRowid || 0),
      device_id: input.device_id,
      name: String(input.name).slice(0, 100),
      status: input.status,
      reconnected: Boolean(input.reconnected),
      protocol: input.protocol || null,
      reason: input.reason || null,
      ts,
    };
  }

  listDeviceStatusEvents(limit = 40) {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = this.db
      .prepare(
        `SELECT id, device_id, name, status, reconnected, protocol, reason, ts
         FROM device_status_events ORDER BY id DESC LIMIT ?`,
      )
      .all(safeLimit) as unknown as DeviceStatusEventRow[];
    return rows.map((r) => ({
      id: r.id,
      device_id: r.device_id,
      name: r.name,
      status: r.status,
      reconnected: Boolean(r.reconnected),
      protocol: r.protocol,
      reason: r.reason,
      ts: r.ts,
    }));
  }

  // --- Persistent Device Logs (strict server-side cap: MAX_DEVICE_LOGS_PER_DEVICE per device) ---
  recordDeviceLog(input: {
    device_id: number;
    protocol: string;
    level: string;
    message: string;
    at?: string;
  }): DeviceLogRow {
    const at = input.at || new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO device_logs (device_id, protocol, level, message, at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        input.device_id,
        String(input.protocol || "system").slice(0, 32),
        String(input.level || "info").slice(0, 16),
        String(input.message || "").slice(0, 500),
        at,
      );
    // Strict server-side retention: keep newest 100 rows per device
    this.db
      .prepare(
        `DELETE FROM device_logs WHERE device_id = ? AND id NOT IN (
           SELECT id FROM device_logs WHERE device_id = ? ORDER BY id DESC LIMIT ?
         )`,
      )
      .run(input.device_id, input.device_id, MAX_DEVICE_LOGS_PER_DEVICE);
    return {
      id: Number(res.lastInsertRowid || 0),
      device_id: input.device_id,
      protocol: String(input.protocol || "system").slice(0, 32),
      level: String(input.level || "info").slice(0, 16),
      message: String(input.message || "").slice(0, 500),
      at,
    };
  }

  listDeviceLogs(deviceId: number, opts: { limit?: number; offset?: number } = {}): {
    logs: DeviceLogRow[];
    total: number;
    limit: number;
    offset: number;
    has_more: boolean;
  } {
    const limit = Math.max(1, Math.min(MAX_DEVICE_LOGS_PER_DEVICE, Number(opts.limit) || 10));
    const offset = Math.max(0, Number(opts.offset) || 0);
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM device_logs WHERE device_id = ?`)
      .get(deviceId) as { cnt?: number } | undefined;
    const total = Number(totalRow?.cnt || 0);
    const logs = this.db
      .prepare(
        `SELECT id, device_id, protocol, level, message, at
         FROM device_logs WHERE device_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .all(deviceId, limit, offset) as unknown as DeviceLogRow[];
    return {
      logs,
      total,
      limit,
      offset,
      has_more: offset + logs.length < total,
    };
  }

  private isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === "EPERM";
    }
  }

  private acquireLock() {
    if (!this.lockPath) return;
    const payload = JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(this.lockPath, "wx", 0o600);
        try {
          fs.writeFileSync(fd, payload, "utf8");
        } finally {
          fs.closeSync(fd);
        }
        this.lockOwned = true;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
        let ownerPid: number | null = null;
        try {
          const parsed = JSON.parse(fs.readFileSync(this.lockPath, "utf8")) as { pid?: unknown };
          if (typeof parsed.pid === "number") ownerPid = parsed.pid;
        } catch {
          ownerPid = null;
        }
        if (ownerPid !== null && ownerPid !== process.pid && !this.isPidAlive(ownerPid)) {
          try {
            fs.unlinkSync(this.lockPath);
          } catch {
            // another process may have removed it
          }
          continue;
        }
        const lockErr = new Error(
          `SQLite-Datenbank ist bereits durch eine andere Instanz gesperrt (${this.lockPath}${ownerPid ? `, PID ${ownerPid}` : ""}).`,
        ) as Error & { code?: string };
        lockErr.code = "SQLITE_DB_LOCKED";
        throw lockErr;
      }
    }
  }

  private releaseLock() {
    if (!this.lockPath || !this.lockOwned) return;
    try {
      if (fs.existsSync(this.lockPath)) {
        fs.unlinkSync(this.lockPath);
      }
    } catch {
      // ignore cleanup failures on shutdown
    } finally {
      this.lockOwned = false;
    }
  }

  public close() {
    try {
      this.db.close();
    } catch {
      // ignore if already closed
    } finally {
      this.releaseLock();
    }
  }
}
