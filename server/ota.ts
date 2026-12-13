import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FirmwareReleaseRow, OtaJobRow } from "./db.js";
import { Store } from "./store.js";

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
    release_notes?: string | null;
  }): FirmwareReleaseRow {
    const version = opts.version.trim().slice(0, 40);
    const chip = opts.chip.trim().slice(0, 40);
    if (!version || !chip) {
      throw new Error("Version und Ziel-Chip sind erforderlich.");
    }
    const cleanBase = path.basename(opts.filename || `fw-${chip}-${version}.bin`).replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeName = `${Date.now()}_${cleanBase.endsWith(".bin") ? cleanBase : `${cleanBase}.bin`}`;
    const buf = Buffer.from(opts.binaryBase64, "base64");
    if (buf.length === 0 || buf.length > 16 * 1024 * 1024) {
      throw new Error("Firmware-Datei ist leer oder größer als 16 MB.");
    }
    const digest = crypto.createHash("sha256").update(buf).digest("hex");
    const fullPath = path.join(this.releasesDir, safeName);
    fs.writeFileSync(fullPath, buf);

    return this.store.db.createFirmwareRelease({
      version,
      chip,
      board_id: opts.board_id || null,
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

  public findLatestReleaseForDevice(chip: string, boardId?: string): FirmwareReleaseRow | undefined {
    const releases = this.store.db.listFirmwareReleases();
    const normChip = chip.toLowerCase();
    return releases.find((r) => {
      if (boardId && r.board_id && r.board_id === boardId) return true;
      return r.chip.toLowerCase() === normChip;
    });
  }

  public createDeploymentJob(deviceId: number, releaseId: number): OtaJobRow {
    const dev = this.store.devices.get(deviceId);
    const rel = this.store.db.getFirmwareRelease(releaseId);
    if (!dev) throw new Error("Gerät nicht gefunden.");
    if (!rel) throw new Error("Firmware-Release nicht gefunden.");
    return this.store.db.createOtaJob(deviceId, releaseId);
  }
}
