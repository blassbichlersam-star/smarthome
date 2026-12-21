import type { TransportBundle, TransportDevice } from "./types.js";
import { safeOutboundFetch, validateOutboundUrl } from "./net-guard.js";

export interface HttpCommandResult {
  ok: boolean;
  status?: number;
  body?: unknown;
  code?: string;
  error?: string;
}

export function resolveDeviceHttpUrl(dev: TransportDevice, suffix = "/api/cmd"): string {
  const endpoint = (dev.connection?.http_endpoint || "").trim();
  if (endpoint) {
    if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) {
      return endpoint;
    }
    const host = dev.connection?.host || dev.address || "";
    const port = dev.connection?.port || 80;
    const cleanPath = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
    return `http://${host}${port === 80 ? "" : `:${port}`}${cleanPath}`;
  }
  const host = (dev.connection?.host || dev.address || "").trim();
  if (host.startsWith("http://") || host.startsWith("https://")) {
    return `${host.replace(/\/+$/, "")}${suffix}`;
  }
  const port = dev.connection?.port || 80;
  return `http://${host}${port === 80 ? "" : `:${port}`}${suffix}`;
}

export async function sendHttpDeviceCommand(
  dev: TransportDevice,
  bundle: TransportBundle,
  pins: Record<number, number>,
  nextState: Record<string, unknown>,
  opts: { timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<HttpCommandResult> {
  const targetUrl = resolveDeviceHttpUrl(dev);
  const guard = validateOutboundUrl(targetUrl, { allowLan: true });
  if (!guard.ok) {
    return { ok: false, code: "INVALID_HTTP_ENDPOINT", error: guard.error };
  }

  const timeoutMs = opts.timeoutMs ?? 4000;
  try {
    const res = await safeOutboundFetch(
      guard.url.toString(),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/plain",
          ...(opts.headers || {}),
        },
        body: JSON.stringify({
          bundle_id: bundle.id,
          type: bundle.type,
          state: nextState,
          pins: Object.entries(pins).map(([pin, v]) => ({ pin: Number(pin), v })),
        }),
        timeoutMs,
        maxRedirects: 2,
      },
      { allowLan: true, allowedProtocols: ["http:", "https:"] },
    );

    const rawText = await res.text();
    let parsed: unknown = rawText;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      // plain text response
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        body: parsed,
        code: `HTTP_${res.status}`,
        error: `HTTP-Gerät antwortete mit Status ${res.status} (${res.statusText || "Fehler"}).`,
      };
    }

    if (parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).ok === false) {
      const msg = String((parsed as Record<string, unknown>).error || (parsed as Record<string, unknown>).message || "Gerät lehnte HTTP-Befehl ab.");
      return { ok: false, status: res.status, body: parsed, code: "HTTP_DEVICE_REJECTED", error: msg };
    }

    return { ok: true, status: res.status, body: parsed };
  } catch (err) {
    const ssrfCode = (err as { code?: string })?.code;
    if (ssrfCode === "SSRF_BLOCKED" || ssrfCode === "SSRF_REDIRECT_BLOCKED") {
      return {
        ok: false,
        code: "INVALID_HTTP_ENDPOINT",
        error: err instanceof Error ? err.message : "Ziel aus Sicherheitsgründen blockiert.",
      };
    }
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      code: isTimeout ? "HTTP_TIMEOUT" : "HTTP_UNREACHABLE",
      error: isTimeout
        ? `HTTP-Anfrage an ${guard.url.host} hat nach ${timeoutMs} ms nicht geantwortet.`
        : `HTTP-Verbindung zu ${guard.url.host} fehlgeschlagen (${err instanceof Error ? err.message : "Netzwerkfehler"}).`,
    };
  }
}

export async function probeHttpEndpoint(
  urlStr: string,
  timeoutMs = 2000,
): Promise<{ reachable: boolean; status?: number; rtt_ms?: number; code?: string; error?: string }> {
  const guard = validateOutboundUrl(urlStr, { allowLan: true });
  if (!guard.ok) return { reachable: false, code: "INVALID_HTTP_ENDPOINT", error: guard.error };
  const started = Date.now();
  try {
    const res = await safeOutboundFetch(
      guard.url.toString(),
      { method: "GET", timeoutMs, maxRedirects: 2 },
      { allowLan: true, allowedProtocols: ["http:", "https:"] },
    );
    return {
      reachable: res.status < 500,
      status: res.status,
      rtt_ms: Date.now() - started,
      code: res.status >= 500 ? `HTTP_${res.status}` : undefined,
      error: res.status >= 500 ? `HTTP Status ${res.status}` : undefined,
    };
  } catch (err) {
    const ssrfCode = (err as { code?: string })?.code;
    return {
      reachable: false,
      code: ssrfCode === "SSRF_BLOCKED" || ssrfCode === "SSRF_REDIRECT_BLOCKED" ? "INVALID_HTTP_ENDPOINT" : "HTTP_UNREACHABLE",
      error: err instanceof Error ? err.message : "HTTP-Endpunkt nicht erreichbar.",
    };
  }
}
