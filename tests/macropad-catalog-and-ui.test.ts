import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();

test("Frontend JS syntax check: app.js, studio-modules.js, studio-enhancements.js parse cleanly", () => {
  for (const rel of [
    "macropad-app/public/app.js",
    "macropad-app/public/studio-modules.js",
    "macropad-app/public/studio-enhancements.js",
  ]) {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { stdio: "pipe" });
  }
});

test("Stage 3 parity: every FUNCTION_CATALOG entry maps to a real handler in server/macropad-engine.ts", () => {
  const enhSrc = fs.readFileSync(path.join(ROOT, "macropad-app/public/studio-enhancements.js"), "utf8");
  const engineSrc = fs.readFileSync(path.join(ROOT, "server/macropad-engine.ts"), "utf8");

  const catalogBlockMatch = enhSrc.match(/const FUNCTION_CATALOG = \[([\s\S]*?)\];/);
  assert.ok(catalogBlockMatch, "FUNCTION_CATALOG array must exist in studio-enhancements.js");
  const ids = Array.from(catalogBlockMatch[1].matchAll(/\{\s*id:\s*"([a-z0-9_]+)"/g)).map((m) => m[1]);
  assert.ok(ids.length >= 30, `Expected comprehensive catalog, got ${ids.length}`);

  const handled = new Set<string>();
  for (const m of engineSrc.matchAll(/(?:eff|action)\s*===\s*"([a-z0-9_]+)"/g)) {
    handled.add(m[1]);
  }
  const missing = ids.filter((id) => !handled.has(id));
  assert.deepEqual(missing, [], `FUNCTION_CATALOG actions missing engine handlers: ${missing.join(", ")}`);
});

test("Stage 2, 10, 11 & Flash UX checks in Macropad Studio frontend files", () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, "macropad-app/public/index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "macropad-app/public/app.js"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "macropad-app/public/style.css"), "utf8");

  assert.ok(indexHtml.includes('/studio-enhancements.js'), "index.html must load studio-enhancements.js");
  assert.ok(indexHtml.includes('mp-skip-link'), "index.html must include skip link");
  assert.ok(indexHtml.includes('aria-live="polite"'), "index.html must include aria-live region");

  // Setup Wizard defaults to 3x3 with 8 keys
  assert.ok(appJs.includes('label: isProf ? "Key 8 (Profil)" : `Key ${pos.keyNum}`'), "Wizard must create 8-key layout");
  assert.ok(appJs.includes("data-flash-pct"), "Flash modal must update progress bar in-place");
  const pollStart = appJs.indexOf("while (Date.now() < deadline)");
  assert.ok(pollStart > 0, "Flash polling loop must exist");
  const pollSlice = appJs.slice(pollStart, pollStart + 1400);
  assert.ok(!pollSlice.includes("renderModal()"), "Flash polling loop must not call destructive renderModal()");
  assert.ok(pollSlice.includes("liveLogEl.textContent = flashLogText"), "Flash polling loop must update log in-place");

  // Style overhaul rules present
  assert.ok(css.includes("@media (max-width: 680px)"), "Mobile breakpoint <=680px must exist");
  assert.ok(css.includes(".mp-mobile-tabbar"), "Mobile bottom tab bar styles must exist");
  assert.ok(css.includes("prefers-reduced-motion: reduce"), "Reduced motion media query must exist");
  assert.ok(css.includes(":focus-visible"), "Accessible focus rings must exist");
  assert.ok(css.includes('data-mp-theme-style="gaming"'), "Optional Gaming/RGB theme must exist");
});
