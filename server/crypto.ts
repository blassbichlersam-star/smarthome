import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PREFIX_V1 = "enc:v1:";
const PREFIX_V2 = "enc:v2:";
const CANARY_PLAINTEXT = "smarthome:vault-canary:v1";
const KDF_SALT_V2 = "smarthome:vault-kdf:v2";
const HEX_256_RE = /^[0-9a-fA-F]{64}$/;
const WEAK_KEY_RE = /^(?:secret|password|passwort|changeme|default|admin|smarthome|test|123456|qwerty)[0-9!@#$%^&*._-]*$/i;

export const MIN_SECRET_KEY_LENGTH = 16;

export interface DecryptResult {
  ok: boolean;
  value: string;
  legacyPlaintext?: boolean;
  legacyFormat?: boolean;
}

export interface SecretKeyValidation {
  ok: boolean;
  kind: "hex256" | "passphrase" | "weak";
  reason?: string;
}

export function validateSecretKeyStrength(rawKey: string): SecretKeyValidation {
  const clean = String(rawKey || "").trim();
  if (!clean) {
    return { ok: false, kind: "weak", reason: "SMARTHOME_SECRET_KEY ist leer." };
  }
  if (HEX_256_RE.test(clean)) {
    return { ok: true, kind: "hex256" };
  }
  if (clean.length < MIN_SECRET_KEY_LENGTH) {
    return {
      ok: false,
      kind: "weak",
      reason: `SMARTHOME_SECRET_KEY muss mindestens ${MIN_SECRET_KEY_LENGTH} Zeichen lang sein oder ein 64-stelliger Hex-Schlüssel (256 Bit).`,
    };
  }
  if (WEAK_KEY_RE.test(clean)) {
    return {
      ok: false,
      kind: "weak",
      reason: "SMARTHOME_SECRET_KEY ist zu leicht erratbar. Bitte einen zufälligen Schlüssel verwenden (z. B. openssl rand -hex 32).",
    };
  }
  return { ok: true, kind: "passphrase" };
}

function deriveKeyMaterial(raw: string): { primaryKey: Buffer; legacyShaKey: Buffer; kdf: "raw-hex256" | "scrypt" } {
  const legacyShaKey = crypto.createHash("sha256").update(raw, "utf8").digest();
  if (HEX_256_RE.test(raw)) {
    return {
      primaryKey: Buffer.from(raw, "hex"),
      legacyShaKey,
      kdf: "raw-hex256",
    };
  }
  const primaryKey = crypto.scryptSync(raw, KDF_SALT_V2, 32, { N: 16384, r: 8, p: 1 });
  return {
    primaryKey,
    legacyShaKey,
    kdf: "scrypt",
  };
}

export class SecretVault {
  private readonly key: Buffer;
  private readonly legacyKey: Buffer;
  readonly kdf: "raw-hex256" | "scrypt" | "ephemeral";
  private warnedKeyMismatch = false;

  constructor(opts: { dataDir?: string | null; env?: NodeJS.ProcessEnv } = {}) {
    const env = opts.env ?? process.env;
    const rawEnvKey = (env.SMARTHOME_SECRET_KEY || "").trim();
    const isProd = env.NODE_ENV === "production";
    const allowWeak = env.SMARTHOME_ALLOW_WEAK_KEY === "1";

    if (rawEnvKey) {
      const check = validateSecretKeyStrength(rawEnvKey);
      if (!check.ok && !allowWeak) {
        if (isProd) {
          throw new Error(check.reason || "Ungültiger SMARTHOME_SECRET_KEY.");
        }
        console.warn(`[VAULT-WARNUNG] ${check.reason}`);
      }
      const material = deriveKeyMaterial(rawEnvKey);
      this.key = material.primaryKey;
      this.legacyKey = material.legacyShaKey;
      this.kdf = material.kdf;
      return;
    }

    if (opts.dataDir) {
      fs.mkdirSync(opts.dataDir, { recursive: true });
      const keyFile = path.join(opts.dataDir, ".secret.key");
      if (fs.existsSync(keyFile)) {
        const stored = fs.readFileSync(keyFile, "utf8").trim();
        if (stored.length >= 32) {
          const material = deriveKeyMaterial(stored);
          this.key = material.primaryKey;
          this.legacyKey = material.legacyShaKey;
          this.kdf = material.kdf;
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
      const material = deriveKeyMaterial(generated);
      this.key = material.primaryKey;
      this.legacyKey = material.legacyShaKey;
      this.kdf = material.kdf;
      return;
    }

    // Memory-only / ephemeral instance key
    const ephemeral = crypto.randomBytes(32);
    this.key = ephemeral;
    this.legacyKey = ephemeral;
    this.kdf = "ephemeral";
  }

  getKeyFingerprint(): string {
    return crypto.createHmac("sha256", this.key).update("smarthome-vault-fp-v2").digest("hex").slice(0, 16);
  }

  createKeyCanary(): string {
    return this.encrypt(CANARY_PLAINTEXT);
  }

  verifyKeyCanary(canary: string): boolean {
    if (!canary || !this.isEncrypted(canary)) return false;
    const res = this.tryDecrypt(canary);
    return res.ok && res.value === CANARY_PLAINTEXT;
  }

  isEncrypted(value: string): boolean {
    return typeof value === "string" && (value.startsWith(PREFIX_V1) || value.startsWith(PREFIX_V2));
  }

  encrypt(plaintext: string): string {
    if (!plaintext) return "";
    if (this.isEncrypted(plaintext)) return plaintext;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX_V2}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
  }

  private decryptWithKey(body: string, key: Buffer): string | null {
    const parts = body.split(":");
    if (parts.length !== 3) return null;
    try {
      const iv = Buffer.from(parts[0], "base64url");
      const tag = Buffer.from(parts[1], "base64url");
      const payload = Buffer.from(parts[2], "base64url");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }

  tryDecrypt(stored: string): DecryptResult {
    if (!stored) return { ok: true, value: "" };
    if (!this.isEncrypted(stored)) {
      return { ok: true, value: stored, legacyPlaintext: true };
    }
    if (stored.startsWith(PREFIX_V2)) {
      const val = this.decryptWithKey(stored.slice(PREFIX_V2.length), this.key);
      return val !== null ? { ok: true, value: val } : { ok: false, value: "" };
    }
    // Backward compatibility: enc:v1: encrypted with previous SHA-256 derived key
    const body = stored.slice(PREFIX_V1.length);
    const legacyVal = this.decryptWithKey(body, this.legacyKey);
    if (legacyVal !== null) {
      return { ok: true, value: legacyVal, legacyFormat: true };
    }
    const primaryVal = this.decryptWithKey(body, this.key);
    if (primaryVal !== null) {
      return { ok: true, value: primaryVal, legacyFormat: true };
    }
    return { ok: false, value: "" };
  }

  decrypt(stored: string): string {
    const res = this.tryDecrypt(stored);
    if (!res.ok && !this.warnedKeyMismatch) {
      this.warnedKeyMismatch = true;
      console.error(
        `[VAULT-FEHLER] Entschlüsselung fehlgeschlagen (aktueller Key-Fingerprint: ${this.getKeyFingerprint()}). Prüfe SMARTHOME_SECRET_KEY oder <DATA_DIR>/.secret.key.`,
      );
    }
    return res.value;
  }

  /**
   * Re-encrypts a secret from an older SecretVault (or legacy enc:v1: format)
   * into this vault's current AES-256-GCM enc:v2: format to support key rotation.
   */
  reencrypt(stored: string, previousVault?: SecretVault): { ok: boolean; value: string; rotated: boolean } {
    if (!stored) return { ok: true, value: "", rotated: false };
    if (stored.startsWith(PREFIX_V2) && !previousVault) {
      const check = this.tryDecrypt(stored);
      return check.ok ? { ok: true, value: stored, rotated: false } : { ok: false, value: stored, rotated: false };
    }
    const src = previousVault ?? this;
    const dec = src.tryDecrypt(stored);
    if (!dec.ok) return { ok: false, value: stored, rotated: false };
    if (!dec.value) return { ok: true, value: "", rotated: false };
    return { ok: true, value: this.encrypt(dec.value), rotated: true };
  }
}
