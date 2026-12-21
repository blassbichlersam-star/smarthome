import type { DeviceTransportAdapter, TransportDevice } from "./types.js";

/**
 * Registry for pluggable device transport adapters.
 * Adapters depend solely on `./types.js` and never on `Store` or SQLite internals.
 */
export class TransportRegistry {
  private readonly adapters = new Map<string, DeviceTransportAdapter>();

  register(adapter: DeviceTransportAdapter): void {
    const id = String(adapter?.id || "").trim();
    if (!id) {
      throw new Error("Transport-Adapter-ID darf nicht leer sein.");
    }
    this.adapters.set(id, adapter);
  }

  unregister(id: string): boolean {
    return this.adapters.delete(id);
  }

  get(id: string): DeviceTransportAdapter | undefined {
    return this.adapters.get(id);
  }

  list(): DeviceTransportAdapter[] {
    return Array.from(this.adapters.values()).sort(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id),
    );
  }

  /**
   * Resolves the highest-priority adapter that declares support for `device`.
   */
  resolve(device: TransportDevice): DeviceTransportAdapter | null {
    for (const adapter of this.list()) {
      if (adapter.supports(device)) return adapter;
    }
    return null;
  }
}
