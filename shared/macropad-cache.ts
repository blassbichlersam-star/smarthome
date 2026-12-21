import fs from "node:fs";
import path from "node:path";

function measureDirBytes(dirPath: string): number {
  let total = 0;
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += measureDirBytes(full);
      } else {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore disappearing temp file
        }
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return total;
}

/**
 * Safely deletes persistent Arduino/PlatformIO build caches inside `dataDir`
 * without touching projects, tokens, or toolchain binaries.
 */
export function clearMacropadBuildCaches(dataDir: string): { removed: string[]; bytesFreed: number } {
  const cacheNames = ["arduino-build-cache", "pio-build-cache"];
  const removed: string[] = [];
  let bytesFreed = 0;
  const resolvedRoot = path.resolve(dataDir);

  for (const name of cacheNames) {
    const target = path.resolve(resolvedRoot, name);
    if (!target.startsWith(resolvedRoot + path.sep)) continue;
    if (!fs.existsSync(target)) continue;
    bytesFreed += measureDirBytes(target);
    try {
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(name);
    } catch {
      // ignore locked files
    }
  }
  return { removed, bytesFreed };
}
