#!/usr/bin/env node
/**
 * Monorepo release helper powered by git-cliff.
 *
 * Modes:
 *   node scripts/release.mjs --list-publish-order   Print topological JSON array of publishable packages/*
 *   node scripts/release.mjs --plan                 Show next git-cliff version & unreleased changelog
 *   node scripts/release.mjs --bump [vX.Y.Z]        Bump all packages/* in lockstep & write CHANGELOG.md
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = path.join(ROOT, "packages");

function readPublishablePackages() {
  const dirs = fs
    .readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const pkgs = [];
  for (const dir of dirs) {
    const pkgJsonPath = path.join(PACKAGES_DIR, dir, "package.json");
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    if (pkg.private) continue;
    pkgs.push({
      dir: `packages/${dir}`,
      name: pkg.name,
      version: pkg.version,
      deps: Object.keys({ ...(pkg.dependencies || {}), ...(pkg.peerDependencies || {}) }),
      pkgJsonPath,
      pkg,
    });
  }
  return pkgs;
}

/** Topological sort so internal @quiescent/* dependencies build/publish first. */
export function topoSortPackages(pkgs) {
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const visited = new Set();
  const visiting = new Set();
  const ordered = [];

  function visit(p) {
    if (visited.has(p.name)) return;
    if (visiting.has(p.name)) {
      throw new Error(`Circular workspace dependency involving ${p.name}`);
    }
    visiting.add(p.name);
    for (const dep of p.deps) {
      if (byName.has(dep)) visit(byName.get(dep));
    }
    visiting.delete(p.name);
    visited.add(p.name);
    ordered.push(p);
  }

  for (const p of pkgs) visit(p);
  return ordered;
}

function runCliff(args) {
  const cliffBin = process.env.GIT_CLIFF_BIN || "git-cliff";
  return execFileSync(cliffBin, args, { cwd: ROOT, encoding: "utf8" }).trim();
}

const args = process.argv.slice(2);
const pkgs = topoSortPackages(readPublishablePackages());

if (args.includes("--list-publish-order")) {
  console.log(JSON.stringify(pkgs.map((p) => p.dir)));
} else if (args.includes("--plan")) {
  const nextTag = runCliff(["--bumped-version"]);
  const notes = runCliff(["--unreleased", "--strip", "header"]);
  console.log(`Next tag: ${nextTag}`);
  console.log(`Publish order (${pkgs.length} packages):`);
  for (const p of pkgs) {
    console.log(`  - ${p.name} (${p.dir}, current ${p.version})`);
  }
  console.log("\n--- Unreleased changelog preview ---\n");
  console.log(notes);
} else if (args.includes("--bump")) {
  const idx = args.indexOf("--bump");
  const explicit = args[idx + 1] && !args[idx + 1].startsWith("-") ? args[idx + 1] : null;
  const nextTag = explicit || runCliff(["--bumped-version"]);
  const version = nextTag.replace(/^v/, "");
  const names = new Set(pkgs.map((p) => p.name));

  for (const p of pkgs) {
    p.pkg.version = version;
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      if (!p.pkg[field]) continue;
      for (const dep of Object.keys(p.pkg[field])) {
        if (names.has(dep) && !String(p.pkg[field][dep]).startsWith("workspace:")) {
          p.pkg[field][dep] = `^${version}`;
        }
      }
    }
    fs.writeFileSync(p.pkgJsonPath, JSON.stringify(p.pkg, null, 2) + "\n", "utf8");
  }
  runCliff(["--tag", nextTag, "-o", "CHANGELOG.md"]);

  // Automatically run release speed benchmarks and record summary for this release.
  execFileSync(
    process.execPath,
    [path.join(ROOT, "scripts", "bench-release.mjs"), "--tag", nextTag],
    { cwd: ROOT, stdio: "inherit" },
  );

  const latestBenchMdPath = path.join(ROOT, "benchmarks", "results", "latest.md");
  const changelogPath = path.join(ROOT, "CHANGELOG.md");
  if (fs.existsSync(latestBenchMdPath) && fs.existsSync(changelogPath)) {
    const benchBody = fs
      .readFileSync(latestBenchMdPath, "utf8")
      .replace(/^# .*\r?\n+/, "")
      .trim();
    const markerStart = `<!-- release-benchmarks:${nextTag}:start -->`;
    const markerEnd = `<!-- release-benchmarks:${nextTag}:end -->`;
    const benchSection = [
      markerStart,
      `### Speed Benchmarks (${nextTag})`,
      "",
      benchBody,
      markerEnd,
    ].join("\n");

    let changelog = fs.readFileSync(changelogPath, "utf8");
    const existingRe = new RegExp(
      `${markerStart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${markerEnd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    );
    if (existingRe.test(changelog)) {
      changelog = changelog.replace(existingRe, benchSection);
    } else {
      changelog = `${changelog.trimEnd()}\n\n${benchSection}\n`;
    }
    fs.writeFileSync(changelogPath, changelog, "utf8");
  }

  console.log(
    `Bumped ${pkgs.length} packages to ${version}, recorded speed benchmarks, and updated CHANGELOG.md.`,
  );
  console.log(`Next: git add -A && git commit -m "chore(release): ${nextTag}" && git tag ${nextTag}`);
} else {
  console.error("Usage: node scripts/release.mjs [--list-publish-order | --plan | --bump [vX.Y.Z]]");
  process.exit(2);
}
