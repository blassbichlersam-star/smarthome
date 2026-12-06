export class TestBridgeClient {
  readonly baseUrl: string;
  readonly apiKey: string;
  verified = false;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
  }

  wsDeviceUrl(): string {
    return this.baseUrl.replace(/^http/i, "ws") + "/ws/device";
  }

  async verifyTestTarget(): Promise<{ ok: boolean; mode: string }> {
    let data: { ok: boolean; mode: string };
    try {
      data = await this.request<{ ok: boolean; mode: string }>("/api/test-bridge/health");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("404")) {
        throw new Error("Sicherheitsblockade: Zielserver läuft im Produktivbetrieb (keine Test-Bridge aktiv).");
      }
      throw err;
    }
    if (!data?.ok || data.mode !== "test") {
      throw new Error("Sicherheitsblockade: Zielserver ist keine SmartHome Test-Instanz.");
    }
    this.verified = true;
    return data;
  }

  async request<T = unknown>(endpoint: string, init: RequestInit = {}): Promise<T> {
    const url = endpoint.startsWith("http") ? endpoint : `${this.baseUrl}${endpoint}`;
    const headers = new Headers(init.headers || {});
    headers.set("X-Test-Api-Key", this.apiKey);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(url, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data?.detail === "string" ? data.detail : `Bridge-Fehler ${res.status}`);
    }
    return data as T;
  }
}
