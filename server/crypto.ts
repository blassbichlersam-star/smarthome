import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREFIX = "enc:v1:";

export class SecretVault {
  private readonly key: Buffer;

  constructor(opts: { dataDir?: string | null; env?: NodeJS.ProcessEnv } = {}) {
    const env = opts.env ?? process.env;
    const rawEnvKey = (env.SMARTHOME_SECRET_KEY || "").trim();
    if (rawEnvKey) {
      this.key = crypto.createHash("sha256").update(rawEnvKey, "utf8").digest();
      return;
    }

    if (opts.dataDir) {
      fs.mkdirSync(opts.dataDir, { recursive: true });
      const keyFile = path.join(opts.dataDir, ".secret.key");
      if (fs.existsSync(keyFile)) {
        const stored = fs.readFileSync(keyFile, "utf8").trim();
        if (stored.length >= 32) {
          this.key = crypto.createHash("sha256").update(stored, "utf8").digest();
          return;
        }
      }
      const generated = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(keyFile, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(keyFile, 0o600);
      } catch {
        // Windows / restricted FS ignore
      }
      this.key = crypto.createHash("sha256").update(generated, "utf8").digest();
      return;
    }

    // Memory-only / ephemeral instance key
    this.key = crypto.randomBytes(32);
  }

  isEncrypted(value: string): boolean {
    return typeof value === "string" && value.startsWith(PREFIX);
  }

  encrypt(plaintext: string): string {
    if (!plaintext) return "";
    if (this.isEncrypted(plaintext)) return plaintext;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
  }

  decrypt(stored: string): string {
    if (!stored) return "";
    if (!this.isEncrypted(stored)) {
      // Legacy plaintext value before encryption upgrade
      return stored;
    }
    const parts = stored.slice(PREFIX.length).split(":");
    if (parts.length !== 3) return "";
    try {
      const iv = Buffer.from(parts[0], "base64url");
      const tag = Buffer.from(parts[1], "base64url");
      const payload = Buffer.from(parts[2], "base64url");
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAuthTag(tag);
      const out = Buffer.concat([decipher.update(payload), decipher.final()]);
      return out.toString("utf8");
    } catch {
      return "";
    }
  }
}
