import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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
  console.log("1/3 Bündele Macropad Studio TypeScript -> CJS...");
  await esbuild.build({
    entryPoints: [path.resolve(ROOT, "macropad-app", "main.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: bundleFile,
    logLevel: "info",
  });

  console.log("2/3 Kopiere Boards & Web-UI Assets...");
  fs.cpSync(path.resolve(ROOT, "boards"), path.join(STAGE_DIR, "boards"), { recursive: true });
  fs.cpSync(path.resolve(ROOT, "macropad-app", "public"), path.join(STAGE_DIR, "public"), { recursive: true });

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

  fs.chmodSync(linuxOut, 0o755);
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });

  const winMb = (fs.statSync(winOut).size / (1024 * 1024)).toFixed(1);
  const linuxMb = (fs.statSync(linuxOut).size / (1024 * 1024)).toFixed(1);
  console.log(`Fertig:\n  - ${winOut} (${winMb} MB)\n  - ${linuxOut} (${linuxMb} MB)`);
}

build().catch((err) => {
  console.error("Build fehlgeschlagen:", err);
  process.exit(1);
});
