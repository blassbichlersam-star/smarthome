import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "100.100.100.200",
  "instance-data",
  "fd00:ec2::254",
]);

function expandIpv6(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 (e.g., ::ffff:127.0.0.1) to 2 hextets
  const lastColon = addr.lastIndexOf(":");
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes(".")) {
    const v4Part = addr.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dbl = addr.indexOf("::");
  if (dbl !== -1) {
    if (addr.indexOf("::", dbl + 2) !== -1) return null;
    const left = addr.slice(0, dbl) ? addr.slice(0, dbl).split(":") : [];
    const right = addr.slice(dbl + 2) ? addr.slice(dbl + 2).split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    const mid = new Array<string>(missing).fill("0");
    const full = [...left, ...mid, ...right];
    if (full.length !== 8) return null;
    return full.map((h) => parseInt(h || "0", 16));
  }

  const parts = addr.split(":");
  if (parts.length !== 8) return null;
  return parts.map((h) => parseInt(h || "0", 16));
}

function isForbiddenIpv4Parts(parts: number[], allowLan: boolean): { forbidden: boolean; reason?: string } {
  const [a, b] = parts;
  // Always blocked (even with allowLan): link-local / cloud metadata / unspecified / multicast / reserved
  if (a === 169 && b === 254) {
    return { forbidden: true, reason: "Link-Local-/Metadaten-Adressen (169.254.x.x) sind aus Sicherheitsgründen blockiert." };
  }
  if (a === 0) {
    return { forbidden: true, reason: "Ungültige Zieladresse (0.0.0.0/8) blockiert." };
  }
  if (a === 100 && b === 100 && parts[2] === 100 && parts[3] === 200) {
    return { forbidden: true, reason: "Cloud-Metadaten-Adresse blockiert." };
  }
  if (a >= 224) {
    return { forbidden: true, reason: "Multicast-/reservierte IPv4-Adresse blockiert." };
  }
  if (!allowLan) {
    if (a === 127 || a === 10) {
      return { forbidden: true, reason: "Lokale oder private IP-Adressen sind für dieses Ziel nicht erlaubt." };
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return { forbidden: true, reason: "Lokale oder private IP-Adressen sind für dieses Ziel nicht erlaubt." };
    }
    if (a === 192 && b === 168) {
      return { forbidden: true, reason: "Lokale oder private IP-Adressen sind für dieses Ziel nicht erlaubt." };
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return { forbidden: true, reason: "CGNAT-Adressen (100.64.0.0/10) sind für dieses Ziel nicht erlaubt." };
    }
  }
  return { forbidden: false };
}

export function isForbiddenIp(rawIp: string, allowLan: boolean): { forbidden: boolean; reason?: string } {
  const clean = rawIp.replace(/^\[|\]$/g, "").split("%")[0].trim().toLowerCase();
  if (!clean) return { forbidden: true, reason: "Leere IP-Adresse." };

  if (net.isIPv4(clean)) {
    return isForbiddenIpv4Parts(clean.split(".").map(Number), allowLan);
  }

  if (net.isIPv6(clean)) {
    const words = expandIpv6(clean);
    if (!words) return { forbidden: true, reason: "Ungültige IPv6-Adresse." };

    const allZeroExceptLast = words.slice(0, 7).every((w) => w === 0);
    // Unspecified (::)
    if (allZeroExceptLast && words[7] === 0) {
      return { forbidden: true, reason: "Nicht spezifizierte IPv6-Adresse (::) blockiert." };
    }
    // Loopback (::1)
    if (allZeroExceptLast && words[7] === 1) {
      if (!allowLan) {
        return { forbidden: true, reason: "IPv6-Loopback (::1) ist für dieses Ziel nicht erlaubt." };
      }
    }

    // IPv4-mapped IPv6 (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
    const isIpv4Mapped = words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff;
    const isIpv4Compatible = words.slice(0, 6).every((w) => w === 0) && !(words[6] === 0 && words[7] <= 1);
    if (isIpv4Mapped || isIpv4Compatible) {
      const v4 = [(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff];
      return isForbiddenIpv4Parts(v4, allowLan);
    }

    // IPv6 Link-Local fe80::/10 -> always blocked
    if ((words[0] & 0xffc0) === 0xfe80) {
      return { forbidden: true, reason: "IPv6-Link-Local-Adressen (fe80::/10) sind blockiert." };
    }
    // IPv6 Multicast ff00::/8 -> always blocked
    if ((words[0] & 0xff00) === 0xff00) {
      return { forbidden: true, reason: "IPv6-Multicast-Adressen sind blockiert." };
    }
    // AWS EC2 IPv6 metadata fd00:ec2::254 -> always blocked
    if (words[0] === 0xfd00 && words[1] === 0x0ec2 && words.slice(2, 7).every((w) => w === 0) && words[7] === 0x0254) {
      return { forbidden: true, reason: "Cloud-Metadaten-IPv6-Adresse blockiert." };
    }
    // IPv6 Unique Local Addresses fc00::/7 -> blocked when !allowLan
    if (!allowLan && (words[0] & 0xfe00) === 0xfc00) {
      return { forbidden: true, reason: "Private IPv6-ULA-Adressen (fc00::/7) sind für dieses Ziel nicht erlaubt." };
    }
  }

  return { forbidden: false };
}

export function normalizeHost(rawHost: string): string {
  return rawHost
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
}

export function validateOutboundUrl(
  rawUrl: string,
  opts: { allowLan?: boolean; allowedProtocols?: string[] } = {},
): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Ungültige Ziel-URL." };
  }
  const protocols = opts.allowedProtocols ?? ["http:", "https:"];
  if (!protocols.includes(parsed.protocol)) {
    return { ok: false, error: `Nicht unterstütztes URL-Protokoll: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    // Allow only when explicitly present on http(s) endpoints? Keep normal URL check, host is primary
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) {
    return { ok: false, error: "Ziel-Hostname fehlt." };
  }
  if (
    BLOCKED_METADATA_HOSTS.has(host) ||
    host.endsWith(".metadata.google.internal") ||
    host.startsWith("169.254.")
  ) {
    return { ok: false, error: "Link-Local-/Metadaten-Adressen (169.254.x.x) sind aus Sicherheitsgründen blockiert." };
  }
  if (!opts.allowLan && (host === "localhost" || host.endsWith(".localhost"))) {
    return { ok: false, error: "Lokale Hostnamen (localhost) sind für dieses Ziel nicht erlaubt." };
  }
  if (net.isIP(host) !== 0) {
    const check = isForbiddenIp(host, Boolean(opts.allowLan));
    if (check.forbidden) {
      return { ok: false, error: check.reason || "Ziel-IP aus Sicherheitsgründen blockiert." };
    }
  }
  return { ok: true, url: parsed };
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface OutboundGuardOptions {
  allowLan?: boolean;
  allowedProtocols?: string[];
  lookupFn?: DnsLookupFn;
}

export async function resolveAndValidateOutboundUrl(
  rawUrl: string,
  opts: OutboundGuardOptions = {},
): Promise<{ ok: true; url: URL; resolvedIp: string; family: 4 | 6 } | { ok: false; error: string }> {
  const syncCheck = validateOutboundUrl(rawUrl, opts);
  if (!syncCheck.ok) return syncCheck;

  const allowLan = Boolean(opts.allowLan);
  const cleanHost = normalizeHost(syncCheck.url.hostname);
  const literalFamily = net.isIP(cleanHost);
  if (literalFamily === 4 || literalFamily === 6) {
    return {
      ok: true,
      url: syncCheck.url,
      resolvedIp: cleanHost,
      family: literalFamily,
    };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = opts.lookupFn
      ? await opts.lookupFn(cleanHost)
      : await dns.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    return { ok: false, error: `Hostname '${cleanHost}' konnte nicht aufgelöst werden.` };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, error: `Keine DNS-Einträge für '${cleanHost}' gefunden.` };
  }

  for (const rec of records) {
    const check = isForbiddenIp(rec.address, allowLan);
    if (check.forbidden) {
      return {
        ok: false,
        error: check.reason || `Aufgelöste IP (${rec.address}) für '${cleanHost}' ist aus Sicherheitsgründen blockiert.`,
      };
    }
  }

  const chosen = records[0];
  const fam = chosen.family === 6 || net.isIPv6(chosen.address) ? 6 : 4;
  return {
    ok: true,
    url: syncCheck.url,
    resolvedIp: chosen.address,
    family: fam,
  };
}

export interface SafeOutboundFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxRedirects?: number;
}

export interface SafeOutboundResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  url: string;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
}

function sendPinnedRequest(
  url: URL,
  resolvedIp: string,
  family: 4 | 6,
  init: SafeOutboundFetchInit,
): Promise<{ status: number; statusText: string; headers: http.IncomingHttpHeaders; bodyBuf: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const mod = isHttps ? https : http;
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const timeoutMs = init.timeoutMs ?? 5000;
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (init.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) {
      const byteLen =
        typeof init.body === "string" ? Buffer.byteLength(init.body, "utf8") : init.body.byteLength;
      headers["Content-Length"] = String(byteLen);
    }

    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: normalizeHost(url.hostname),
        port,
        path: `${url.pathname}${url.search}`,
        method: init.method || "GET",
        headers,
        servername: isHttps && net.isIP(normalizeHost(url.hostname)) === 0 ? normalizeHost(url.hostname) : undefined,
        lookup: (_host, _opts, cb) => {
          cb(null, resolvedIp, family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          cleanup();
          resolve({
            status: res.statusCode || 0,
            statusText: res.statusMessage || "",
            headers: res.headers,
            bodyBuf: Buffer.concat(chunks),
          });
        });
        res.on("error", (err) => {
          cleanup();
          reject(err);
        });
      },
    );

    const onAbort = () => {
      const err = new Error("Zeitüberschreitung oder Abbruch");
      err.name = "AbortError";
      req.destroy(err);
    };

    const timer = setTimeout(() => {
      const err = new Error(`Zeitüberschreitung nach ${timeoutMs} ms`);
      err.name = "TimeoutError";
      req.destroy(err);
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      if (init.signal) {
        init.signal.removeEventListener("abort", onAbort);
      }
    };

    if (init.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", (err) => {
      cleanup();
      reject(err);
    });

    if (init.body !== undefined) {
      req.write(typeof init.body === "string" ? init.body : Buffer.from(init.body));
    }
    req.end();
  });
}

export async function safeOutboundFetch(
  rawUrl: string,
  init: SafeOutboundFetchInit = {},
  guardOpts: OutboundGuardOptions = {},
): Promise<SafeOutboundResponse> {
  const maxRedirects = init.maxRedirects ?? 3;
  let currentUrl = rawUrl;
  let method = init.method || "GET";
  let body = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resolved = await resolveAndValidateOutboundUrl(currentUrl, guardOpts);
    if (!resolved.ok) {
      const err = new Error(resolved.error);
      (err as Error & { code?: string }).code = "SSRF_BLOCKED";
      throw err;
    }

    const res = await sendPinnedRequest(resolved.url, resolved.resolvedIp, resolved.family, {
      ...init,
      method,
      body,
    });

    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (hop >= maxRedirects) {
        throw new Error("Zu viele HTTP-Weiterleitungen.");
      }
      const nextUrl = new URL(String(res.headers.location), resolved.url).toString();
      const nextGuard = await resolveAndValidateOutboundUrl(nextUrl, guardOpts);
      if (!nextGuard.ok) {
        const err = new Error(`Weiterleitung blockiert: ${nextGuard.error}`);
        (err as Error & { code?: string }).code = "SSRF_REDIRECT_BLOCKED";
        throw err;
      }
      currentUrl = nextUrl;
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }

    const rawText = res.bodyBuf.toString("utf8");
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      url: resolved.url.toString(),
      text: async () => rawText,
      json: async () => JSON.parse(rawText),
    };
  }

  throw new Error("Weiterleitungsfehler.");
}
