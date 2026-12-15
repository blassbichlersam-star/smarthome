import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { resolveAndValidateOutboundUrl, safeOutboundFetch } from "./protocols/net-guard.js";
import { Store } from "./store.js";

export interface NotificationSettings {
  push_enabled: boolean;
  telegram_enabled: boolean;
  telegram_chat_id: string;
  telegram_configured: boolean;
  email_enabled: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_configured: boolean;
  smtp_from: string;
  smtp_to: string;
  events: {
    device_offline: boolean;
    device_online: boolean;
    water_leak: boolean;
    alarm: boolean;
    sensor_threshold: boolean;
    ota_error: boolean;
  };
}

export interface VapidKeyPair {
  publicKeyB64Url: string;
  privateKeyPem: string;
  subject: string;
}

function base64Url(buf: Buffer | string): string {
  const raw = typeof buf === "string" ? Buffer.from(buf, "utf8") : buf;
  return raw.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(str: string): Buffer {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function concatBuffers(...parts: Buffer[]): Buffer {
  return Buffer.concat(parts);
}

function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
  return crypto.createHmac("sha256", salt).update(ikm).digest();
}

function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
  const t = crypto.createHmac("sha256", prk).update(concatBuffers(info, Buffer.from([1]))).digest();
  return t.subarray(0, length);
}

/**
 * Encrypts a Web Push payload according to RFC 8291 (aes128gcm).
 */
function encryptWebPushPayload(
  clientPublicKeyB64Url: string,
  authSecretB64Url: string,
  payloadText: string,
): Buffer {
  const clientPub = base64UrlDecode(clientPublicKeyB64Url);
  const authSecret = base64UrlDecode(authSecretB64Url);

  const serverEcdh = crypto.createECDH("prime256v1");
  serverEcdh.generateKeys();
  const serverPub = serverEcdh.getPublicKey(undefined, "uncompressed");
  const sharedSecret = serverEcdh.computeSecret(clientPub);

  const salt = crypto.randomBytes(16);
  const prkKey = hkdfExtract(authSecret, sharedSecret);
  const keyInfo = concatBuffers(Buffer.from("WebPush: info\x00", "utf8"), clientPub, serverPub);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);

  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\x00", "utf8"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\x00", "utf8"), 12);

  const plaintext = concatBuffers(Buffer.from(payloadText, "utf8"), Buffer.from([2]));
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = concatBuffers(cipher.update(plaintext), cipher.final(), cipher.getAuthTag());

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const header = concatBuffers(salt, rsBuf, Buffer.from([serverPub.length]), serverPub);
  return concatBuffers(header, ciphertext);
}

function buildVapidAuthHeader(endpoint: string, keys: VapidKeyPair): { authorization: string; cryptoKey: string } {
  const u = new URL(endpoint);
  const aud = `${u.protocol}//${u.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = base64Url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claim = base64Url(JSON.stringify({ aud, exp, sub: keys.subject }));
  const input = `${header}.${claim}`;
  const sigDer = crypto.sign("sha256", Buffer.from(input), {
    key: keys.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  });
  const jwt = `${input}.${base64Url(sigDer)}`;
  return {
    authorization: `vapid t=${jwt}, k=${keys.publicKeyB64Url}`,
    cryptoKey: keys.publicKeyB64Url,
  };
}

async function sendRawSmtpMail(opts: {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
  to: string;
  subject: string;
  body: string;
}): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let socket: net.Socket | tls.TLSSocket = opts.secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
      : net.connect({ host: opts.host, port: opts.port });

    let settled = false;
    let buf = "";
    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve({ ok, error });
    };

    const timer = setTimeout(() => finish(false, "SMTP Timeout"), 8000);

    const readLine = (): Promise<{ code: number; text: string }> =>
      new Promise((resLine, rejLine) => {
        const onData = (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split(/\r?\n/);
          for (let i = 0; i < lines.length - 1; i++) {
            const line = lines[i];
            if (/^\d{3} /.test(line)) {
              const code = Number(line.slice(0, 3));
              const consumed = lines.slice(0, i + 1).join("\n").length + 1;
              buf = buf.slice(consumed);
              cleanup();
              resLine({ code, text: line });
              return;
            }
          }
        };
        const onErr = (e: Error) => {
          cleanup();
          rejLine(e);
        };
        const cleanup = () => {
          socket.off("data", onData);
          socket.off("error", onErr);
        };
        socket.on("data", onData);
        socket.on("error", onErr);
      });

    const cmd = async (line: string, expectedCodes: number[]) => {
      socket.write(`${line}\r\n`);
      const resp = await readLine();
      if (!expectedCodes.includes(resp.code)) {
        throw new Error(`SMTP ${resp.code}: ${resp.text}`);
      }
      return resp;
    };

    (async () => {
      const greet = await readLine();
      if (greet.code !== 220) throw new Error(`SMTP Greet ${greet.code}`);
      await cmd(`EHLO smarthome.local`, [250]);

      if (!opts.secure && opts.port === 587) {
        await cmd("STARTTLS", [220]);
        socket = tls.connect({ socket, servername: opts.host });
        await cmd(`EHLO smarthome.local`, [250]);
      }

      if (opts.user && opts.pass) {
        const authPlain = Buffer.from(`\x00${opts.user}\x00${opts.pass}`, "utf8").toString("base64");
        await cmd(`AUTH PLAIN ${authPlain}`, [235]);
      }

      await cmd(`MAIL FROM:<${opts.from}>`, [250]);
      await cmd(`RCPT TO:<${opts.to}>`, [250, 251]);
      await cmd("DATA", [354]);
      const msg = [
        `From: <${opts.from}>`,
        `To: <${opts.to}>`,
        `Subject: ${opts.subject.replace(/\r|\n/g, " ")}`,
        `MIME-Version: 1.0`,
        `Content-Type: text/plain; charset=utf-8`,
        ``,
        opts.body.replace(/^\./gm, ".."),
        `.`,
      ].join("\r\n");
      await cmd(msg, [250]);
      try {
        socket.write("QUIT\r\n");
      } catch {
        // ignore
      }
      finish(true);
    })().catch((err) => {
      finish(false, err instanceof Error ? err.message : "SMTP-Fehler");
    });
  });
}

export class NotificationManager {
  constructor(private readonly store: Store) {}

  public ensureVapidKeys(): VapidKeyPair {
    let pub = this.store.settings.get("vapid_public_key") || "";
    let priv = this.store.getSecretSetting("vapid_private_key") || "";
    const subject = process.env.SMARTHOME_VAPID_SUBJECT || this.store.settings.get("vapid_subject") || "mailto:admin@smarthome.local";
    if (!pub || !priv) {
      const ecdh = crypto.createECDH("prime256v1");
      ecdh.generateKeys();
      const pubRaw = ecdh.getPublicKey(undefined, "uncompressed");
      pub = base64Url(pubRaw);

      const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = privateKey.export({ format: "jwk" }) as { x: string; y: string; d: string };
      const pubBuf = concatBuffers(Buffer.from([0x04]), base64UrlDecode(jwk.x), base64UrlDecode(jwk.y));
      pub = base64Url(pubBuf);
      priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

      this.store.settings.set("vapid_public_key", pub);
      this.store.setSecretSetting("vapid_private_key", priv);
    }
    return { publicKeyB64Url: pub, privateKeyPem: priv, subject };
  }

  public getSettings(): NotificationSettings {
    const evRaw = this.store.settings.get("notify_events_json");
    let events = {
      device_offline: true,
      device_online: false,
      water_leak: true,
      alarm: true,
      sensor_threshold: true,
      ota_error: true,
    };
    if (evRaw) {
      try {
        events = { ...events, ...JSON.parse(evRaw) };
      } catch {
        // ignore
      }
    }
    return {
      push_enabled: this.store.settings.get("notify_push_enabled") !== "0",
      telegram_enabled: this.store.settings.get("telegram_enabled") === "1",
      telegram_chat_id: this.store.settings.get("telegram_chat_id") || "",
      telegram_configured: Boolean(this.store.getSecretSetting("telegram_bot_token")),
      email_enabled: this.store.settings.get("email_enabled") === "1",
      smtp_host: this.store.settings.get("smtp_host") || "",
      smtp_port: Number(this.store.settings.get("smtp_port") || 587),
      smtp_secure: this.store.settings.get("smtp_secure") === "1",
      smtp_user: this.store.settings.get("smtp_user") || "",
      smtp_configured: Boolean(this.store.getSecretSetting("smtp_pass")),
      smtp_from: this.store.settings.get("smtp_from") || "",
      smtp_to: this.store.settings.get("smtp_to") || "",
      events,
    };
  }

  public updateSettings(body: Record<string, unknown>) {
    if (body.push_enabled !== undefined) {
      this.store.settings.set("notify_push_enabled", body.push_enabled ? "1" : "0");
    }
    if (body.telegram_enabled !== undefined) {
      this.store.settings.set("telegram_enabled", body.telegram_enabled ? "1" : "0");
    }
    if (body.telegram_chat_id !== undefined) {
      this.store.settings.set("telegram_chat_id", String(body.telegram_chat_id).trim());
    }
    if (typeof body.telegram_bot_token === "string" && body.telegram_bot_token.trim()) {
      this.store.setSecretSetting("telegram_bot_token", body.telegram_bot_token.trim());
    }
    if (body.email_enabled !== undefined) {
      this.store.settings.set("email_enabled", body.email_enabled ? "1" : "0");
    }
    if (body.smtp_host !== undefined) this.store.settings.set("smtp_host", String(body.smtp_host).trim());
    if (body.smtp_port !== undefined) this.store.settings.set("smtp_port", String(Number(body.smtp_port) || 587));
    if (body.smtp_secure !== undefined) this.store.settings.set("smtp_secure", body.smtp_secure ? "1" : "0");
    if (body.smtp_user !== undefined) this.store.settings.set("smtp_user", String(body.smtp_user).trim());
    if (typeof body.smtp_pass === "string" && body.smtp_pass.trim()) {
      this.store.setSecretSetting("smtp_pass", body.smtp_pass);
    }
    if (body.smtp_from !== undefined) this.store.settings.set("smtp_from", String(body.smtp_from).trim());
    if (body.smtp_to !== undefined) this.store.settings.set("smtp_to", String(body.smtp_to).trim());
    if (body.events && typeof body.events === "object") {
      const cur = this.getSettings().events;
      this.store.settings.set("notify_events_json", JSON.stringify({ ...cur, ...(body.events as Record<string, boolean>) }));
    }
    this.store.save();
  }

  public shouldDispatchEvent(eventType: string): boolean {
    const ev = this.getSettings().events;
    switch (eventType) {
      case "device.offline":
        return ev.device_offline;
      case "device.online":
        return ev.device_online;
      case "water_leak":
        return ev.water_leak;
      case "alarm":
        return ev.alarm;
      case "sensor.threshold":
        return ev.sensor_threshold;
      case "ota.error":
        return ev.ota_error;
      default:
        return true;
    }
  }

  public async dispatch(opts: {
    eventType: string;
    title: string;
    message: string;
    channel?: "all" | "push" | "telegram" | "email";
    force?: boolean;
  }): Promise<Array<{ channel: string; ok: boolean; error?: string }>> {
    const cfg = this.getSettings();
    if (!opts.force && !this.shouldDispatchEvent(opts.eventType)) {
      return [];
    }
    const targetChannel = opts.channel || "all";
    const results: Array<{ channel: string; ok: boolean; error?: string }> = [];

    // 1) Web Push
    if ((targetChannel === "all" || targetChannel === "push") && cfg.push_enabled) {
      try {
        const subs = this.store.db.listPushSubscriptions();
        if (subs.length > 0) {
          const vapid = this.ensureVapidKeys();
          const bodyJson = JSON.stringify({
            title: opts.title,
            body: opts.message,
            event_type: opts.eventType,
            ts: new Date().toISOString(),
          });
          for (const sub of subs) {
            const check = await resolveAndValidateOutboundUrl(sub.endpoint, { allowLan: false, allowedProtocols: ["https:"] });
            if (!check.ok) {
              this.store.db.logNotification({
                channel: "push",
                event_type: opts.eventType,
                title: opts.title,
                message: opts.message,
                ok: false,
                error: check.error,
              });
              results.push({ channel: "push", ok: false, error: check.error });
              continue;
            }
            try {
              const keys = JSON.parse(sub.keys_json) as { p256dh: string; auth: string };
              const encrypted = encryptWebPushPayload(keys.p256dh, keys.auth, bodyJson);
              const auth = buildVapidAuthHeader(sub.endpoint, vapid);
              const resp = await safeOutboundFetch(
                sub.endpoint,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/octet-stream",
                    "Content-Encoding": "aes128gcm",
                    TTL: "120",
                    Authorization: auth.authorization,
                  },
                  body: new Uint8Array(encrypted),
                  timeoutMs: 6000,
                  maxRedirects: 0,
                },
                { allowLan: false, allowedProtocols: ["https:"] },
              );
              if (resp.status === 404 || resp.status === 410) {
                this.store.db.removePushSubscription(sub.endpoint);
              }
              const ok = resp.ok;
              this.store.db.logNotification({
                channel: "push",
                event_type: opts.eventType,
                title: opts.title,
                message: opts.message,
                ok,
                error: ok ? null : `HTTP ${resp.status}`,
              });
              results.push({ channel: "push", ok, error: ok ? undefined : `HTTP ${resp.status}` });
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Push fehlgeschlagen";
              this.store.db.logNotification({
                channel: "push",
                event_type: opts.eventType,
                title: opts.title,
                message: opts.message,
                ok: false,
                error: msg,
              });
              results.push({ channel: "push", ok: false, error: msg });
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Push-Versand fehlgeschlagen";
        console.error("[Notifications] Push-Fehler:", err);
        results.push({ channel: "push", ok: false, error: msg });
      }
    }

    // 2) Telegram Bot API
    if ((targetChannel === "all" || targetChannel === "telegram") && (cfg.telegram_enabled || targetChannel === "telegram")) {
      try {
        const botToken = this.store.getSecretSetting("telegram_bot_token");
        if (botToken && cfg.telegram_chat_id) {
          const resp = await safeOutboundFetch(
            `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                chat_id: cfg.telegram_chat_id,
                text: `${opts.title}\n${opts.message}`,
              }),
              timeoutMs: 6000,
              maxRedirects: 0,
            },
            { allowLan: false, allowedProtocols: ["https:"] },
          );
          const ok = resp.ok;
          const errMsg = ok ? undefined : `Telegram HTTP ${resp.status}`;
          this.store.db.logNotification({
            channel: "telegram",
            event_type: opts.eventType,
            title: opts.title,
            message: opts.message,
            ok,
            error: errMsg || null,
          });
          results.push({ channel: "telegram", ok, error: errMsg });
        } else if (targetChannel === "telegram") {
          results.push({ channel: "telegram", ok: false, error: "Bot-Token oder Chat-ID nicht konfiguriert." });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "Telegram-Fehler";
        try {
          this.store.db.logNotification({
            channel: "telegram",
            event_type: opts.eventType,
            title: opts.title,
            message: opts.message,
            ok: false,
            error: errMsg,
          });
        } catch {
          // ignore
        }
        results.push({ channel: "telegram", ok: false, error: errMsg });
      }
    }

    // 3) SMTP Email
    if ((targetChannel === "all" || targetChannel === "email") && (cfg.email_enabled || targetChannel === "email")) {
      try {
        if (cfg.smtp_host && cfg.smtp_from && cfg.smtp_to) {
          const res = await sendRawSmtpMail({
            host: cfg.smtp_host,
            port: cfg.smtp_port,
            secure: cfg.smtp_secure,
            user: cfg.smtp_user || undefined,
            pass: this.store.getSecretSetting("smtp_pass") || undefined,
            from: cfg.smtp_from,
            to: cfg.smtp_to,
            subject: `[Smarthome] ${opts.title}`,
            body: opts.message,
          });
          this.store.db.logNotification({
            channel: "email",
            event_type: opts.eventType,
            title: opts.title,
            message: opts.message,
            ok: res.ok,
            error: res.error || null,
          });
          results.push({ channel: "email", ...res });
        } else if (targetChannel === "email") {
          results.push({ channel: "email", ok: false, error: "SMTP-Host, Absender oder Empfänger fehlt." });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "E-Mail-Fehler";
        console.error("[Notifications] SMTP-Fehler:", err);
        results.push({ channel: "email", ok: false, error: errMsg });
      }
    }

    return results;
  }
}
