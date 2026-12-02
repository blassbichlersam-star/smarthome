export interface TestInstanceHealth {
  ok: boolean;
  mode: string;
  port: number;
  users: number;
  groups: number;
  devices: number;
  virtualBle: number;
  virtualMcu: number;
}

export class TestBridgeClient {
  public targetUrl: string;
  public apiKey: string;
  public verified = false;
  public lastHealth: TestInstanceHealth | null = null;

  constructor(targetUrl = "http://127.0.0.1:3001", apiKey = "smarthome-local-test-key") {
    this.targetUrl = targetUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
  }

  setTarget(targetUrl: string, apiKey: string) {
    this.targetUrl = targetUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.verified = false;
    this.lastHealth = null;
  }

  async verifyTestTarget(): Promise<TestInstanceHealth> {
    const parsed = new URL(this.targetUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("Ungültiges Protokoll. Nur http:// oder https:// ist erlaubt.");
    }
    const res = await fetch(`${this.targetUrl}/api/test-bridge/health`, {
      headers: { "X-Test-Api-Key": this.apiKey },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        detail = j?.detail || detail;
      } catch {
        // ignore
      }
      if (res.status === 404) {
        throw new Error(
          "Sicherheitsblockade: Ziel-URL ist eine Produktiv-Instanz ohne Test-Bridge (/api/test-bridge/health -> 404). Produktivsystem darf nicht verbunden werden.",
        );
      }
      throw new Error(`Test-Instanz nicht erreichbar oder Schlüssel abgelehnt: ${detail}`);
    }
    const data = (await res.json()) as TestInstanceHealth;
    if (data.mode !== "test") {
      throw new Error("Sicherheitsblockade: Ziel-Instanz meldet nicht mode='test'.");
    }
    this.verified = true;
    this.lastHealth = data;
    return data;
  }

  async request<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
    if (!this.verified) {
      await this.verifyTestTarget();
    }
    const headers = new Headers(init.headers || {});
    headers.set("X-Test-Api-Key", this.apiKey);
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${this.targetUrl}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const msg = (data as { detail?: string } | null)?.detail || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data as T;
  }

  wsDeviceUrl(): string {
    const u = new URL(this.targetUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/ws/device";
    u.search = "";
    return u.toString();
  }
}
