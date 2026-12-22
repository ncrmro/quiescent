#!/usr/bin/env node
/**
 * Unified Option A coverage runner for Quiescent:
 *   1. Vitest V8 coverage for TypeScript packages (git, server, editor, wiki)
 *   2. Node 24 built-in --experimental-test-coverage for ESM packages (graph, agent-routes, auth-pkce, connectors)
 *
 * Prints a unified summary table, writes coverage/summary.json, and enforces
 * minimum line/branch ratchet floors so coverage never silently regresses.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COVERAGE_DIR = path.join(ROOT, "coverage");
const VITEST_SUMMARY = path.join(COVERAGE_DIR, "vitest", "coverage-summary.json");
const OUT_SUMMARY = path.join(COVERAGE_DIR, "summary.json");

// Ratchet floors (set ~2pp below measured baseline; raise as coverage improves)
const FLOORS = {
  vitest: { lines: 64, branches: 78 },
  node: { lines: 86, branches: 63 },
};

const NODE_TEST_FILES = [
  "packages/graph/test/*.test.mjs",
  "packages/agent-routes/test/*.test.mjs",
  "packages/auth-pkce/test/*.test.mjs",
  "packages/connectors/test/*.test.mjs",
];

function runVitestCoverage() {
  execFileSync("pnpm", ["exec", "vitest", "run", "--coverage"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  const raw = JSON.parse(fs.readFileSync(VITEST_SUMMARY, "utf8"));
  return {
    lines: Number(raw.total?.lines?.pct ?? 0),
    branches: Number(raw.total?.branches?.pct ?? 0),
    functions: Number(raw.total?.functions?.pct ?? 0),
    statements: Number(raw.total?.statements?.pct ?? 0),
  };
}

function runNodeCoverage() {
  const args = [
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-include=packages/graph/src/**/*.mjs",
    "--test-coverage-include=packages/agent-routes/src/**/*.mjs",
    "--test-coverage-include=packages/auth-pkce/src/**/*.mjs",
    "--test-coverage-include=packages/connectors/src/**/*.mjs",
    ...NODE_TEST_FILES,
  ];
  const output = execFileSync("node", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Parse Node's "all files | line% | branch% | funcs%" summary row
  const match = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/i);
  if (!match) {
    throw new Error(`Could not parse Node test coverage summary from output:\n${output.slice(-800)}`);
  }
  return {
    lines: Number(match[1]),
    branches: Number(match[2]),
    functions: Number(match[3]),
  };
}

function main() {
  fs.mkdirSync(COVERAGE_DIR, { recursive: true });
  const vitest = runVitestCoverage();
  const node = runNodeCoverage();

  const summary = {
    recorded_at: new Date().toISOString(),
    vitest,
    node,
    floors: FLOORS,
  };
  fs.writeFileSync(OUT_SUMMARY, JSON.stringify(summary, null, 2) + "\n", "utf8");

  console.log("\nQuiescent Unified Coverage Summary (Option A)");
  console.log("─────────────────────────────────────────────────────────────");
  console.log(
    `Vitest TS packages (git/server/editor/wiki):  lines ${vitest.lines.toFixed(2)}% (floor ${FLOORS.vitest.lines}%) | branches ${vitest.branches.toFixed(2)}% (floor ${FLOORS.vitest.branches}%) | funcs ${vitest.functions.toFixed(2)}%`,
  );
  console.log(
    `Node ESM packages  (graph/routes/pkce/conn):  lines ${node.lines.toFixed(2)}% (floor ${FLOORS.node.lines}%) | branches ${node.branches.toFixed(2)}% (floor ${FLOORS.node.branches}%) | funcs ${node.functions.toFixed(2)}%`,
  );
  console.log("─────────────────────────────────────────────────────────────");

  const failures = [];
  if (vitest.lines < FLOORS.vitest.lines) {
    failures.push(`Vitest line coverage ${vitest.lines}% < floor ${FLOORS.vitest.lines}%`);
  }
  if (vitest.branches < FLOORS.vitest.branches) {
    failures.push(`Vitest branch coverage ${vitest.branches}% < floor ${FLOORS.vitest.branches}%`);
  }
  if (node.lines < FLOORS.node.lines) {
    failures.push(`Node line coverage ${node.lines}% < floor ${FLOORS.node.lines}%`);
  }
  if (node.branches < FLOORS.node.branches) {
    failures.push(`Node branch coverage ${node.branches}% < floor ${FLOORS.node.branches}%`);
  }

  if (failures.length > 0) {
    console.error("\nCoverage ratchet check FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`PASS — wrote ${path.relative(ROOT, OUT_SUMMARY)}`);
}

main();
