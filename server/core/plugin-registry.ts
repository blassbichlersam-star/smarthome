export interface PluginLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface PluginContext {
  logger: PluginLogger;
  signal?: AbortSignal;
}

export interface SmartHomePlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  init?(ctx: PluginContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface PluginStatusEntry {
  id: string;
  name: string;
  version: string;
  description?: string;
  state: "registered" | "initialized" | "error" | "disposed";
  lastError?: string;
}

const defaultLogger: PluginLogger = {
  info: (msg) => console.log(`[PLUGIN] ${msg}`),
  warn: (msg) => console.warn(`[PLUGIN] ${msg}`),
  error: (msg) => console.error(`[PLUGIN] ${msg}`),
};

interface InternalPluginRecord {
  plugin: SmartHomePlugin;
  state: PluginStatusEntry["state"];
  lastError?: string;
}

/**
 * Dependency-free lifecycle registry for optional SmartHome plugins.
 * Plugins can be registered, initialized, inspected, and disposed independently
 * with error isolation so one failing plugin never disrupts others.
 */
export class PluginRegistry {
  private readonly records = new Map<string, InternalPluginRecord>();
  private readonly logger: PluginLogger;

  constructor(opts: { logger?: PluginLogger } = {}) {
    this.logger = opts.logger ?? defaultLogger;
  }

  register(plugin: SmartHomePlugin): void {
    const id = String(plugin?.id || "").trim();
    if (!id) {
      throw new Error("Plugin-ID darf nicht leer sein.");
    }
    if (this.records.has(id)) {
      throw new Error(`Plugin '${id}' ist bereits registriert.`);
    }
    this.records.set(id, {
      plugin: { ...plugin, id },
      state: "registered",
    });
  }

  async unregister(id: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record) return false;
    if (record.state === "initialized" && typeof record.plugin.dispose === "function") {
      try {
        await record.plugin.dispose();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Fehler beim Bereinigen von Plugin '${id}': ${msg}`);
      }
    }
    record.state = "disposed";
    this.records.delete(id);
    return true;
  }

  get(id: string): SmartHomePlugin | undefined {
    return this.records.get(id)?.plugin;
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  list(): PluginStatusEntry[] {
    return Array.from(this.records.values()).map(({ plugin, state, lastError }) => ({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      state,
      ...(lastError ? { lastError } : {}),
    }));
  }

  async initAll(signal?: AbortSignal): Promise<{ initialized: string[]; failed: Array<{ id: string; error: string }> }> {
    const initialized: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];
    const ctx: PluginContext = { logger: this.logger, signal };

    for (const [id, record] of this.records.entries()) {
      if (record.state === "initialized") continue;
      if (typeof record.plugin.init !== "function") {
        record.state = "initialized";
        record.lastError = undefined;
        initialized.push(id);
        continue;
      }
      try {
        await record.plugin.init(ctx);
        record.state = "initialized";
        record.lastError = undefined;
        initialized.push(id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        record.state = "error";
        record.lastError = message;
        failed.push({ id, error: message });
        this.logger.error(`Initialisierung von Plugin '${id}' fehlgeschlagen: ${message}`);
      }
    }

    return { initialized, failed };
  }

  async disposeAll(): Promise<{ disposed: string[]; failed: Array<{ id: string; error: string }> }> {
    const disposed: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];

    // Dispose in reverse registration order to respect potential soft ordering.
    const entries = Array.from(this.records.entries()).reverse();
    for (const [id, record] of entries) {
      if (record.state === "disposed") continue;
      if (typeof record.plugin.dispose === "function" && record.state === "initialized") {
        try {
          await record.plugin.dispose();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          failed.push({ id, error: message });
          this.logger.warn(`Fehler beim Beenden von Plugin '${id}': ${message}`);
        }
      }
      record.state = "disposed";
      disposed.push(id);
    }

    return { disposed, failed };
  }
}
