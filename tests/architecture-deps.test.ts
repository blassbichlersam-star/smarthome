import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const SCAN_DIRS = ["server", "macropad-app", "shared"] as const;

function collectTsFiles(dirRel: string): string[] {
  const absDir = path.join(ROOT, dirRel);
  if (!fs.existsSync(absDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const childRel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      results.push(...collectTsFiles(childRel));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      results.push(childRel);
    }
  }
  return results.sort();
}

function extractImportSpecifiers(source: string): string[] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");

  const specs = new Set<string>();
  const staticRe = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

  for (const re of [staticRe, dynamicRe]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(stripped)) !== null) {
      specs.add(m[1]);
    }
  }
  return [...specs];
}

function resolveRelativeImport(fromRel: string, spec: string, fileSet: Set<string>): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const candidates = [base];
  if (base.endsWith(".js")) candidates.push(base.slice(0, -3) + ".ts");
  if (base.endsWith(".mjs")) candidates.push(base.slice(0, -4) + ".mts");
  candidates.push(`${base}.ts`, `${base}/index.ts`);
  for (const c of candidates) {
    if (fileSet.has(c)) return c;
  }
  return null;
}

function buildDependencyGraph() {
  const files = SCAN_DIRS.flatMap((d) => collectTsFiles(d));
  const fileSet = new Set(files);
  const graph = new Map<string, string[]>();
  const rawSpecifiers = new Map<string, string[]>();

  for (const file of files) {
    const content = fs.readFileSync(path.join(ROOT, file), "utf8");
    const specs = extractImportSpecifiers(content);
    rawSpecifiers.set(file, specs);
    const targets = new Set<string>();
    for (const spec of specs) {
      const resolved = resolveRelativeImport(file, spec, fileSet);
      if (resolved) targets.add(resolved);
    }
    graph.set(file, [...targets].sort());
  }

  return { files, graph, rawSpecifiers };
}

function findCycles(graph: Map<string, string[]>): string[][] {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seen = new Set<string>();

  function dfs(node: string) {
    state.set(node, 1);
    stack.push(node);

    for (const next of graph.get(node) || []) {
      const st = state.get(next) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        const cycle = [...stack.slice(idx), next];
        const canonical = cycle.slice(0, -1).sort().join("|");
        if (!seen.has(canonical)) {
          seen.add(canonical);
          cycles.push(cycle);
        }
      } else if (st === 0) {
        dfs(next);
      }
    }

    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if ((state.get(node) ?? 0) === 0) dfs(node);
  }

  return cycles;
}

const { files, graph, rawSpecifiers } = buildDependencyGraph();

test("architecture: dependency graph contains zero circular dependencies", () => {
  assert.ok(files.length > 0, "expected TypeScript source files to be scanned");
  const cycles = findCycles(graph);
  assert.deepEqual(
    cycles,
    [],
    `Circular dependencies detected:\n${cycles.map((c) => `  - ${c.join(" -> ")}`).join("\n")}`,
  );
});

test("architecture: server/ never imports from macropad-app/", () => {
  const violations: string[] = [];
  for (const [from, deps] of graph.entries()) {
    if (!from.startsWith("server/")) continue;
    for (const to of deps) {
      if (to.startsWith("macropad-app/")) violations.push(`${from} -> ${to}`);
    }
  }
  assert.deepEqual(violations, [], `Forbidden server/ -> macropad-app/ imports:\n${violations.join("\n")}`);
});

test("architecture: server/protocols/ is decoupled from store, db, and composition root", () => {
  const forbidden = new Set(["server/store.ts", "server/db.ts", "server/index.ts"]);
  const violations: string[] = [];
  for (const [from, deps] of graph.entries()) {
    if (!from.startsWith("server/protocols/")) continue;
    for (const to of deps) {
      if (forbidden.has(to)) violations.push(`${from} -> ${to}`);
    }
  }
  assert.deepEqual(violations, [], `Forbidden server/protocols/ imports:\n${violations.join("\n")}`);
});

test("architecture: server/core/ never depends on concrete store, db, or server/index.ts", () => {
  const forbidden = new Set(["server/store.ts", "server/db.ts", "server/index.ts"]);
  const violations: string[] = [];
  for (const [from, deps] of graph.entries()) {
    if (!from.startsWith("server/core/")) continue;
    for (const to of deps) {
      if (forbidden.has(to)) violations.push(`${from} -> ${to}`);
    }
  }
  assert.deepEqual(violations, [], `Forbidden server/core/ imports:\n${violations.join("\n")}`);
});

test("architecture: shared/ has no upward imports into server/ or macropad-app/", () => {
  const violations: string[] = [];
  for (const [from, deps] of graph.entries()) {
    if (!from.startsWith("shared/")) continue;
    for (const to of deps) {
      if (to.startsWith("server/") || to.startsWith("macropad-app/")) violations.push(`${from} -> ${to}`);
    }
  }
  assert.deepEqual(violations, [], `Forbidden shared/ upward imports:\n${violations.join("\n")}`);
});

test("architecture: route modules stay isolated from each other and from server/index.ts", () => {
  const violations: string[] = [];
  for (const [from, deps] of graph.entries()) {
    if (!from.startsWith("server/routes/")) continue;
    for (const to of deps) {
      if (to === "server/index.ts" || (to.startsWith("server/routes/") && to !== from)) {
        violations.push(`${from} -> ${to}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Forbidden server/routes/ cross-imports:\n${violations.join("\n")}`);
});

test("architecture: decoupled route modules do not access store.db directly", () => {
  const guarded = [
    "server/routes/scenes.ts",
    "server/routes/notifications.ts",
    "server/routes/integrations.ts",
    "server/routes/devices.ts",
    "server/routes/automations.ts",
    "server/routes/ble.ts",
  ];
  const violations: string[] = [];
  for (const rel of guarded) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (/\bstore\.db\b/.test(content)) violations.push(rel);
  }
  assert.deepEqual(violations, [], `Direct store.db usage found in decoupled route modules: ${violations.join(", ")}`);
});

test("architecture: only server/db.ts imports node:sqlite directly", () => {
  const violations: string[] = [];
  for (const [file, specs] of rawSpecifiers.entries()) {
    if (file === "server/db.ts") continue;
    if (specs.includes("node:sqlite")) violations.push(file);
  }
  assert.deepEqual(violations, [], `Direct node:sqlite imports outside server/db.ts: ${violations.join(", ")}`);
});
