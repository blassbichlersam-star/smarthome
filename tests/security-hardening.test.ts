import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { SecretVault, validateSecretKeyStrength } from "../server/crypto.js";

test("SecretVault: validates key strength, uses raw 256-bit hex or scrypt, rejects weak keys in production", () => {
  assert.equal(validateSecretKeyStrength("short").ok, false);
  assert.equal(validateSecretKeyStrength("password123456789").ok, false);
  assert.equal(validateSecretKeyStrength("changeme!12345678").ok, false);

  const hexKey = crypto.randomBytes(32).toString("hex");
  assert.deepEqual(validateSecretKeyStrength(hexKey), { ok: true, kind: "hex256" });
  assert.deepEqual(validateSecretKeyStrength("SuperStrongPassphrase!2026"), { ok: true, kind: "passphrase" });

  assert.throws(
    () => new SecretVault({ env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: "weak" } }),
    /mindestens 16 Zeichen/,
  );

  // Legacy migration escape hatch still works when explicitly opted in
  const weakAllowed = new SecretVault({
    env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: "weak", SMARTHOME_ALLOW_WEAK_KEY: "1" },
  });
  assert.equal(weakAllowed.kdf, "scrypt");

  const hexVault = new SecretVault({ env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: hexKey } });
  assert.equal(hexVault.kdf, "raw-hex256");
  const encHex = hexVault.encrypt("geheim-hex");
  assert.ok(encHex.startsWith("enc:v2:"));
  assert.equal(hexVault.decrypt(encHex), "geheim-hex");

  const scryptVault = new SecretVault({
    env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: "AnotherStrongVaultKey!2026" },
  });
  assert.equal(scryptVault.kdf, "scrypt");
  const encScrypt = scryptVault.encrypt("geheim-scrypt");
  assert.ok(encScrypt.startsWith("enc:v2:"));
  assert.equal(scryptVault.decrypt(encScrypt), "geheim-scrypt");
  assert.equal(scryptVault.verifyKeyCanary(scryptVault.createKeyCanary()), true);
});

test("SecretVault: decrypts legacy enc:v1: SHA-256 secrets and supports key rotation via reencrypt()", () => {
  const rawOld = "LegacyMasterKeyForTest!2026";
  const oldShaKey = crypto.createHash("sha256").update(rawOld, "utf8").digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", oldShaKey, iv);
  const enc = Buffer.concat([cipher.update("MeinAltesPasswort!", "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const legacyV1 = `enc:v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;

  const oldVault = new SecretVault({ env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: rawOld } });
  const dec = oldVault.tryDecrypt(legacyV1);
  assert.equal(dec.ok, true);
  assert.equal(dec.legacyFormat, true);
  assert.equal(dec.value, "MeinAltesPasswort!");

  const newVault = new SecretVault({
    env: { NODE_ENV: "production", SMARTHOME_SECRET_KEY: crypto.randomBytes(32).toString("hex") },
  });
  const rotated = newVault.reencrypt(legacyV1, oldVault);
  assert.equal(rotated.ok, true);
  assert.equal(rotated.rotated, true);
  assert.ok(rotated.value.startsWith("enc:v2:"));
  assert.equal(newVault.decrypt(rotated.value), "MeinAltesPasswort!");
  assert.equal(oldVault.tryDecrypt(rotated.value).ok, false);
});

test("Hardening artifacts: CI workflow, docker-compose safe defaults, install.sh --ref/--sha256, and docs/SECURITY.md", () => {
  const ciPath = path.resolve(".github/workflows/ci.yml");
  assert.ok(fs.existsSync(ciPath), "CI workflow must exist");
  const ci = fs.readFileSync(ciPath, "utf8");
  assert.match(ci, /npm run lint/);
  assert.match(ci, /npm test/);
  assert.match(ci, /bash -n install\.sh/);

  const compose = fs.readFileSync(path.resolve("docker-compose.yml"), "utf8");
  assert.match(compose, /\$\{SMARTHOME_BIND:-127\.0\.0\.1\}:\$\{SMARTHOME_PORT:-3000\}:3000/);
  assert.match(compose, /\$\{SMARTHOME_BIND:-127\.0\.0\.1\}:\$\{SMARTHOME_HTTPS_PORT:-3443\}:3443/);
  assert.match(compose, /profiles:\s*\["proxy"\]/);

  const installer = fs.readFileSync(path.resolve("install.sh"), "utf8");
  execFileSync("bash", ["-n", path.resolve("install.sh")], { stdio: "pipe" });
  assert.match(installer, /--ref/);
  assert.match(installer, /--sha256/);
  assert.match(installer, /verify_sha256/);
  assert.match(installer, /Ungepinnte Installation vom Branch 'main'/);

  assert.ok(fs.existsSync(path.resolve("docs/SECURITY.md")));
});

test("Modularization: admin settings and macropad plugin routes are extracted out of server/index.ts", () => {
  assert.ok(fs.existsSync(path.resolve("server/routes/admin-settings.ts")));
  assert.ok(fs.existsSync(path.resolve("server/routes/macropad-plugin.ts")));
  const indexSrc = fs.readFileSync(path.resolve("server/index.ts"), "utf8");
  assert.match(indexSrc, /registerAdminSettingsRoutes\(/);
  assert.match(indexSrc, /registerMacropadPluginRoutes\(/);
  assert.equal(indexSrc.includes('app.get("/api/admin/settings"'), false);
  assert.equal(indexSrc.includes('app.post("/api/plugins/macropad/pairing-request"'), false);
  const lineCount = indexSrc.split("\n").length;
  assert.ok(lineCount < 10100, `Expected server/index.ts < 10100 lines after extraction, got ${lineCount}`);
});
