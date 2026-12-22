#!/usr/bin/env node
/**
 * Performance regression gate for Quiescent benchmarks.
 *
 * Compares benchmarks/results/latest.json against benchmarks/results/baseline.json.
 * Fails when an operation regresses by BOTH > MAX_RATIO (default 2.0x) AND > MIN_DELTA_MS
 * (default 1.0 ms) on p50, preventing sub-millisecond jitter from flaking CI while catching
 * real algorithmic regressions.
 *
 * Usage:
 *   node scripts/bench-check.mjs                   # compare latest.json vs baseline.json
 *   node scripts/bench-check.mjs --update-baseline # copy latest.json -> baseline.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = path.join(ROOT, "benchmarks", "results");
const LATEST_PATH = path.join(RESULTS_DIR, "latest.json");
const BASELINE_PATH = path.join(RESULTS_DIR, "baseline.json");

const MAX_RATIO = Number(process.env.BENCH_MAX_RATIO || 2.0);
const MIN_DELTA_MS = Number(process.env.BENCH_MIN_DELTA_MS || 1.0);

function main() {
  if (!fs.existsSync(LATEST_PATH)) {
    console.error(`ERROR: ${path.relative(ROOT, LATEST_PATH)} not found. Run \`pnpm run bench:release\` first.`);
    process.exit(1);
  }

  if (process.argv.includes("--update-baseline")) {
    fs.copyFileSync(LATEST_PATH, BASELINE_PATH);
    console.log(`Updated ${path.relative(ROOT, BASELINE_PATH)} from latest.json`);
    return;
  }

  if (!fs.existsSync(BASELINE_PATH)) {
    console.error(
      `ERROR: ${path.relative(ROOT, BASELINE_PATH)} not found. Run \`node scripts/bench-check.mjs --update-baseline\` to record one.`,
    );
    process.exit(1);
  }

  const latest = JSON.parse(fs.readFileSync(LATEST_PATH, "utf8"));
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
  const latestByName = new Map(latest.results.map((r) => [r.name, r]));

  const regressions = [];
  console.log("\nQuiescent Performance Regression Check (p50)");
  console.log(`Thresholds: > ${MAX_RATIO.toFixed(1)}x AND > +${MIN_DELTA_MS.toFixed(1)} ms`);
  console.log("──────────────────────────────────────────────────────────────────────────────────────────");
  console.log(
    `${"Operation".padEnd(62)} | ${"Base p50".padStart(9)} | ${"Now p50".padStart(9)} | ${"Ratio".padStart(6)} | Status`,
  );
  console.log("──────────────────────────────────────────────────────────────────────────────────────────");

  for (const base of baseline.results) {
    const cur = latestByName.get(base.name);
    if (!cur) {
      regressions.push(`Missing benchmark in latest.json: ${base.name}`);
      console.log(`${base.name.slice(0, 62).padEnd(62)} | ${base.p50_ms.toFixed(3).padStart(9)} | ${"MISSING".padStart(9)} | ${"-".padStart(6)} | FAIL`);
      continue;
    }
    const delta = cur.p50_ms - base.p50_ms;
    const ratio = base.p50_ms > 0 ? cur.p50_ms / base.p50_ms : 1;
    const failed = ratio > MAX_RATIO && delta > MIN_DELTA_MS;
    if (failed) {
      regressions.push(`${base.name}: p50 ${base.p50_ms.toFixed(3)}ms -> ${cur.p50_ms.toFixed(3)}ms (${ratio.toFixed(2)}x, +${delta.toFixed(3)}ms)`);
    }
    console.log(
      `${base.name.slice(0, 62).padEnd(62)} | ${base.p50_ms.toFixed(3).padStart(9)} | ${cur.p50_ms.toFixed(3).padStart(9)} | ${(ratio.toFixed(2) + "x").padStart(6)} | ${failed ? "FAIL" : "OK"}`,
    );
  }
  console.log("──────────────────────────────────────────────────────────────────────────────────────────");

  if (regressions.length > 0) {
    console.error("\nPerformance regression check FAILED:");
    for (const r of regressions) console.error(`  - ${r}`);
    process.exit(1);
  }
  console.log("PASS — no performance regressions detected.");
}

main();
