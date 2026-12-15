import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const ROOT = process.cwd();
const OUT_DIR = path.resolve(ROOT, "dist-macropad");
const STAGE_DIR = path.join(OUT_DIR, ".stage");

function resetDir(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

async function build() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  resetDir(STAGE_DIR);

  const bundleFile = path.join(STAGE_DIR, "server.cjs");
  const buildId = `studio-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  console.log(`1/3 Bündele Macropad Studio TypeScript -> CJS (${buildId})...`);
  await esbuild.build({
    entryPoints: [path.resolve(ROOT, "macropad-app", "main.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: bundleFile,
    define: {
      __MACROPAD_BUILD_ID__: JSON.stringify(buildId),
    },
    logLevel: "info",
  });

  console.log("2/3 Kopiere Boards & Web-UI Assets...");
  fs.cpSync(path.resolve(ROOT, "boards"), path.join(STAGE_DIR, "boards"), { recursive: true });
  fs.cpSync(path.resolve(ROOT, "macropad-app", "public"), path.join(STAGE_DIR, "public"), { recursive: true });
  fs.copyFileSync(path.resolve(ROOT, "shared", "tokens.css"), path.join(STAGE_DIR, "public", "tokens.css"));

  fs.writeFileSync(
    path.join(STAGE_DIR, "package.json"),
    JSON.stringify(
      {
        name: "macropad-studio",
        version: "1.0.0",
        private: true,
        bin: "server.cjs",
        pkg: {
          assets: ["boards/**/*", "public/**/*"],
        },
      },
      null,
      2,
    ),
    "utf8",
  );

  const pkgBin = path.resolve(
    ROOT,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "pkg.cmd" : "pkg",
  );

  const winOut = path.join(OUT_DIR, "Macropad-Studio-win.exe");
  const linuxOut = path.join(OUT_DIR, "Macropad-Studio-linux");
  const crossArchFlags =
    process.arch === "x64"
      ? []
      : ["--no-bytecode", "--public", "--public-packages", "*"];

  console.log("3/3 Erzeuge ausführbare Dateien (.exe + Linux)...");
  execFileSync(
    pkgBin,
    [STAGE_DIR, "--targets", "node22-win-x64", "--compress", "GZip", ...crossArchFlags, "--output", winOut],
    { cwd: ROOT, stdio: "inherit" },
  );

  execFileSync(
    pkgBin,
    [STAGE_DIR, "--targets", "node22-linux-x64", "--compress", "GZip", ...crossArchFlags, "--output", linuxOut],
    { cwd: ROOT, stdio: "inherit" },
  );

  // Switch Windows PE Subsystem from CUI (3 = Console) to GUI (2 = No background terminal window)
  setPeWindowsGuiSubsystem(winOut);

  fs.chmodSync(linuxOut, 0o755);
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });

  const winMb = (fs.statSync(winOut).size / (1024 * 1024)).toFixed(1);
  const linuxMb = (fs.statSync(linuxOut).size / (1024 * 1024)).toFixed(1);
  console.log(`Fertig (ohne Hintergrund-Terminal):\n  - ${winOut} (${winMb} MB)\n  - ${linuxOut} (${linuxMb} MB)`);
}

export function setPeWindowsGuiSubsystem(exePath: string): void {
  const fd = fs.openSync(exePath, "r+");
  try {
    const hdr = Buffer.alloc(1024);
    fs.readSync(fd, hdr, 0, hdr.length, 0);
    if (hdr.readUInt16LE(0) !== 0x5a4d) throw new Error("Keine gültige MZ-Signatur in Windows-EXE.");
    const peOff = hdr.readUInt32LE(0x3c);
    if (hdr.toString("ascii", peOff, peOff + 4) !== "PE\0\0") {
      throw new Error("Keine gültige PE-Signatur in Windows-EXE.");
    }
    const optOff = peOff + 24;
    const magic = hdr.readUInt16LE(optOff);
    if (magic !== 0x10b && magic !== 0x20b) {
      throw new Error(`Unbekanntes PE Optional Header Format: 0x${magic.toString(16)}`);
    }
    const subsysBuf = Buffer.alloc(2);
    subsysBuf.writeUInt16LE(2, 0); // IMAGE_SUBSYSTEM_WINDOWS_GUI
    fs.writeSync(fd, subsysBuf, 0, 2, optOff + 68);
    const zeroChecksum = Buffer.alloc(4);
    fs.writeSync(fd, zeroChecksum, 0, 4, optOff + 64);
  } finally {
    fs.closeSync(fd);
  }
}

const isCliEntry =
  Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isCliEntry) {
  build().catch((err) => {
    console.error("Build fehlgeschlagen:", err);
    process.exit(1);
  });
}
