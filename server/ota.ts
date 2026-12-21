import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FirmwareReleaseRow, OtaJobRow } from "./db.js";
import { Store } from "./store.js";

export function compareVersions(a: string, b: string): number {
  const clean = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((p) => {
        const n = Number(p);
        return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
      });
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export class OtaManager {
  readonly releasesDir: string;

  constructor(private readonly store: Store) {
    this.releasesDir = this.store.dataDir
      ? path.join(this.store.dataDir, "firmware-releases")
      : path.resolve(process.cwd(), "data", "tmp-firmware-releases");
    fs.mkdirSync(this.releasesDir, { recursive: true });
  }

  public registerRelease(opts: {
    version: string;
    chip: string;
    board_id?: string | null;
    filename: string;
    binaryBase64: string;
    expected_sha256?: string | null;
    release_notes?: string | null;
  }): FirmwareReleaseRow {
    const version = opts.version.trim().slice(0, 40);
    const chip = opts.chip.trim().slice(0, 40);
    if (!version || !chip) {
      throw new Error("Version und Ziel-Chip sind erforderlich.");
    }
    const rawB64 = String(opts.binaryBase64 || "").replace(/\s+/g, "");
    if (!rawB64 || !/^[A-Za-z0-9+/=]+$/.test(rawB64)) {
      throw new Error("Ungültige Base64-Firmware-Daten.");
    }
    const cleanBase = path.basename(opts.filename || `fw-${chip}-${version}.bin`).replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeName = `${Date.now()}_${cleanBase.endsWith(".bin") ? cleanBase : `${cleanBase}.bin`}`;
    const buf = Buffer.from(rawB64, "base64");
    if (buf.length === 0 || buf.length > 16 * 1024 * 1024) {
      throw new Error("Firmware-Datei ist leer oder größer als 16 MB.");
    }
    const digest = crypto.createHash("sha256").update(buf).digest("hex");
    if (opts.expected_sha256) {
      const exp = String(opts.expected_sha256).trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(exp)) {
        throw new Error("expected_sha256 muss eine 64-stellige SHA-256-Hex-Zeichenkette sein.");
      }
      const expBuf = Buffer.from(exp, "hex");
      const digBuf = Buffer.from(digest, "hex");
      if (expBuf.length !== digBuf.length || !crypto.timingSafeEqual(expBuf, digBuf)) {
        throw new Error(`SHA-256-Prüfsumme stimmt nicht überein (erwartet ${exp.slice(0, 12)}…, berechnet ${digest.slice(0, 12)}…).`);
      }
    }
    const fullPath = path.join(this.releasesDir, safeName);
    fs.writeFileSync(fullPath, buf);

    return this.store.db.createFirmwareRelease({
      version,
      chip,
      board_id: opts.board_id ? opts.board_id.trim() : null,
      filename: safeName,
      sha256: digest,
      size_bytes: buf.length,
      release_notes: opts.release_notes || null,
    });
  }

  public deleteRelease(id: number): boolean {
    const rel = this.store.db.getFirmwareRelease(id);
    if (!rel) return false;
    const full = this.resolveReleaseFile(rel.filename);
    if (full && fs.existsSync(full)) {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore
      }
    }
    this.store.db.deleteFirmwareRelease(id);
    return true;
  }

  public resolveReleaseFile(filename: string): string | null {
    const safe = path.basename(filename);
    if (!safe || safe !== filename) return null;
    const resolved = path.resolve(this.releasesDir, safe);
    if (!resolved.startsWith(path.resolve(this.releasesDir) + path.sep)) return null;
    return fs.existsSync(resolved) && fs.statSync(resolved).isFile() ? resolved : null;
  }

  public verifyReleaseIntegrity(rel: FirmwareReleaseRow): { ok: true; filePath: string; sha256: string } | { ok: false; error: string } {
    const filePath = this.resolveReleaseFile(rel.filename);
    if (!filePath) {
      return { ok: false, error: "Firmware-Binärdatei nicht gefunden." };
    }
    const buf = fs.readFileSync(filePath);
    if (buf.length !== rel.size_bytes) {
      return { ok: false, error: `Dateigröße weicht ab (${buf.length} statt ${rel.size_bytes} Bytes).` };
    }
    const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
    const expectedSha = rel.sha256.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
      return { ok: false, error: "Ungültige gespeicherte SHA-256-Prüfsumme." };
    }
    if (!crypto.timingSafeEqual(Buffer.from(actualSha, "hex"), Buffer.from(expectedSha, "hex"))) {
      return { ok: false, error: "Firmware-Integritätsprüfung fehlgeschlagen (SHA-256 stimmt nicht überein)." };
    }
    return { ok: true, filePath, sha256: actualSha };
  }

  public isReleaseCompatibleWithDevice(
    rel: FirmwareReleaseRow,
    dev: { chip?: string | null; board_id?: string | null },
  ): { ok: true } | { ok: false; error: string } {
    const devChip = (dev.chip || "").trim().toLowerCase();
    const relChip = (rel.chip || "").trim().toLowerCase();
    if (devChip && relChip && devChip !== relChip) {
      return { ok: false, error: `Chip-Inkompatibilität: Gerät nutzt ${dev.chip}, Release ist für ${rel.chip}.` };
    }
    if (rel.board_id && (!dev.board_id || rel.board_id !== dev.board_id)) {
      return {
        ok: false,
        error: `Board-Inkompatibilität: Gerät ist ${dev.board_id || "unbekannt"}, Release ist für ${rel.board_id}.`,
      };
    }
    return { ok: true };
  }

  public findLatestReleaseForDevice(chip: string, boardId?: string): FirmwareReleaseRow | undefined {
    const releases = this.store.db.listFirmwareReleases();
    const normChip = chip.trim().toLowerCase();
    const matching = releases.filter((r) => {
      if (r.chip.trim().toLowerCase() !== normChip) return false;
      // Releases tied to a specific board_id must NEVER be offered to another board
      if (r.board_id) return Boolean(boardId && r.board_id === boardId);
      return true;
    });
    if (matching.length === 0) return undefined;
    matching.sort((a, b) => {
      const aBoardScore = boardId && a.board_id === boardId ? 1 : 0;
      const bBoardScore = boardId && b.board_id === boardId ? 1 : 0;
      const verCmp = compareVersions(b.version, a.version);
      if (verCmp !== 0) return verCmp;
      if (bBoardScore !== aBoardScore) return bBoardScore - aBoardScore;
      return b.id - a.id;
    });
    return matching[0];
  }

  public createDeploymentJob(deviceId: number, releaseId: number): OtaJobRow {
    const dev = this.store.devices.get(deviceId);
    const rel = this.store.db.getFirmwareRelease(releaseId);
    if (!dev) throw new Error("Gerät nicht gefunden.");
    if (!rel) throw new Error("Firmware-Release nicht gefunden.");
    const compat = this.isReleaseCompatibleWithDevice(rel, dev);
    if (!compat.ok) {
      throw new Error(compat.error);
    }
    const integrity = this.verifyReleaseIntegrity(rel);
    if (!integrity.ok) {
      throw new Error(integrity.error);
    }
    return this.store.db.createOtaJob(deviceId, releaseId);
  }
}
