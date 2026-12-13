import net from "node:net";

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "100.100.100.200",
]);

function isPrivateOrLoopbackIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean === "localhost" || clean === "::1" || clean === "::") return true;
  if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split(".").map(Number);
    if (parts[0] === 127 || parts[0] === 0 || parts[0] === 10) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  return false;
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
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return { ok: false, error: "Ziel-Hostname fehlt." };
  }
  if (BLOCKED_METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    return { ok: false, error: "Link-Local-/Metadaten-Adressen (169.254.x.x) sind aus Sicherheitsgründen blockiert." };
  }
  if (!opts.allowLan && isPrivateOrLoopbackIp(host)) {
    return { ok: false, error: "Lokale oder private IP-Adressen sind für dieses Ziel nicht erlaubt." };
  }
  return { ok: true, url: parsed };
}
