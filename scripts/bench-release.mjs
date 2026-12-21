#!/usr/bin/env node
/**
 * Release speed benchmark suite against benchmarks/synthetic-wiki/.
 *
 * Runs 50 warm iterations (after warmup) of each core operation:
 *   - @quiescent/graph: scanWiki, queryGraph (2-hop BFS), searchGraph (lexical BM25), searchGraph (hybrid RRF)
 *   - clients/go: strict qgraph-go -validate-only
 *   - @quiescent/agent-routes: handleWikiRequest (.md public, agent-402 challenge, private 404) & handleIndexRequest (/index.json)
 *
 * Writes benchmarks/results/latest.json and benchmarks/results/latest.md.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { queryGraph, scanWiki, searchGraph } from "../packages/graph/src/index.mjs";
import {
  buildAgentIndex,
  handleIndexRequest,
  handleWikiRequest,
} from "../packages/agent-routes/src/core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SYNTHETIC_DIR = path.join(ROOT, "benchmarks", "synthetic-wiki");
const RESULTS_DIR = path.join(ROOT, "benchmarks", "results");
const LATEST_JSON = path.join(RESULTS_DIR, "latest.json");
const LATEST_MD = path.join(RESULTS_DIR, "latest.md");

const ITERATIONS = Number(process.env.BENCH_ITERATIONS || 50);
const WARMUP = Number(process.env.BENCH_WARMUP || 5);
const NIX_GO_FALLBACK = "/nix/store/rcz9i4msbg3178grqll9h98b07dwk7zg-go-1.26.5/bin/go";

function resolveGoBinary() {
  if (process.env.GO_BIN && fs.existsSync(process.env.GO_BIN)) {
    return process.env.GO_BIN;
  }
  try {
    const found = execFileSync("which", ["go"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (found) return found;
  } catch {
    // fall through to nix store fallback
  }
  if (fs.existsSync(NIX_GO_FALLBACK)) {
    return NIX_GO_FALLBACK;
  }
  throw new Error(
    `Go binary not found on PATH or at ${NIX_GO_FALLBACK}. Set GO_BIN to run Go validation benchmarks.`,
  );
}

function summarize(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const percentile = (p) => {
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1));
    return sorted[idx];
  };
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const p50 = percentile(50);
  const p95 = percentile(95);
  const opsPerSec = mean > 0 ? 1000 / mean : 0;

  return {
    iterations: n,
    min_ms: Number(sorted[0].toFixed(3)),
    p50_ms: Number(p50.toFixed(3)),
    p95_ms: Number(p95.toFixed(3)),
    mean_ms: Number(mean.toFixed(3)),
    max_ms: Number(sorted[n - 1].toFixed(3)),
    ops_per_sec: Number(opsPerSec.toFixed(1)),
  };
}

async function bench(name, fn) {
  for (let i = 0; i < WARMUP; i++) {
    await fn();
  }
  const samples = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return { name, ...summarize(samples) };
}

function renderMarkdown(report) {
  const lines = [
    "# Quiescent Release Speed Benchmarks",
    "",
    `- **Synthetic Wiki**: \`benchmarks/synthetic-wiki/\` (${report.corpus.nodes} nodes, ${report.corpus.edges} edges)`,
    `- **Iterations**: ${report.iterations} warm iterations per operation (${report.warmup} warmup)`,
    `- **Runtime**: Node ${report.environment.node} / ${report.environment.go_version} (${report.environment.platform}/${report.environment.arch})`,
    `- **Recorded At**: ${report.recorded_at}`,
    "",
    "| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const r of report.results) {
    lines.push(
      `| ${r.name} | ${r.iterations} | ${r.p50_ms.toFixed(3)} | ${r.p95_ms.toFixed(3)} | ${r.mean_ms.toFixed(3)} | ${r.ops_per_sec.toFixed(1)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  if (!fs.existsSync(path.join(SYNTHETIC_DIR, "onto.json"))) {
    throw new Error(
      `Synthetic wiki not found at ${SYNTHETIC_DIR}. Run \`pnpm run bench:distill\` first.`,
    );
  }

  const goBin = resolveGoBinary();
  const goVersion = execFileSync(goBin, ["version"], { encoding: "utf8" }).trim();

  // Prepare graph & agent index
  const graph = scanWiki(SYNTHETIC_DIR, { repoName: "synthetic/wiki" });
  const agentIndex = buildAgentIndex({
    dir: SYNTHETIC_DIR,
    repo: "synthetic/wiki",
  });
  const gateConfig = {
    validTokens: ["bench-bearer-token"],
    validPaymentProofs: ["x402-bench-proof"],
    siteTitle: "synthetic/wiki",
  };

  // Build qgraph-go once and write synthetic graph.json to a temp dir
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "quiescent-bench-"));
  const qgraphGoBin = path.join(tmpDir, "qgraph-go");
  const graphJsonPath = path.join(tmpDir, "graph.json");
  fs.writeFileSync(graphJsonPath, JSON.stringify(graph), "utf8");

  execFileSync(goBin, ["build", "-o", qgraphGoBin, "."], {
    cwd: path.join(ROOT, "clients", "go"),
    stdio: "pipe",
  });

  // Sanity-check all operations before timing
  const bfsCheck = queryGraph(graph, "Organization:helion-labs", { hops: 2 });
  if (bfsCheck.nodes.length < 5) {
    throw new Error(`Expected >=5 nodes in 2-hop BFS, got ${bfsCheck.nodes.length}`);
  }
  const pubRes = await handleWikiRequest(
    new Request("https://wiki.example.com/organization/helion-labs.md", {
      headers: { Accept: "text/markdown" },
    }),
    agentIndex,
    gateConfig,
  );
  if (pubRes.status !== 200) {
    throw new Error(`Expected 200 for public .md route, got ${pubRes.status}`);
  }
  const paywallRes = await handleWikiRequest(
    new Request("https://wiki.example.com/idea/orbital-nutrition-mission-planning.md", {
      headers: { Accept: "text/markdown" },
    }),
    agentIndex,
    gateConfig,
  );
  if (paywallRes.status !== 402) {
    throw new Error(`Expected 402 for agent-402 route, got ${paywallRes.status}`);
  }
  const privRes = await handleWikiRequest(
    new Request("https://wiki.example.com/person/alex-mercer.md", {
      headers: { Accept: "text/markdown" },
    }),
    agentIndex,
    gateConfig,
  );
  if (privRes.status !== 404) {
    throw new Error(`Expected 404 for private route, got ${privRes.status}`);
  }
  const idxRes = await handleIndexRequest(
    new Request("https://wiki.example.com/index.json"),
    agentIndex,
    gateConfig,
  );
  if (idxRes.status !== 200) {
    throw new Error(`Expected 200 for /index.json, got ${idxRes.status}`);
  }

  try {
    const results = [];

    results.push(
      await bench("@quiescent/graph: scanWiki", () => {
        scanWiki(SYNTHETIC_DIR, { repoName: "synthetic/wiki" });
      }),
    );

    results.push(
      await bench("@quiescent/graph: queryGraph (2-hop BFS)", () => {
        queryGraph(graph, "Organization:helion-labs", { hops: 2 });
      }),
    );

    results.push(
      await bench("@quiescent/graph: searchGraph (lexical BM25)", async () => {
        await searchGraph(graph, "helion orbital simulation recovery", {
          mode: "lexical",
          limit: 10,
        });
      }),
    );

    results.push(
      await bench("@quiescent/graph: searchGraph (hybrid RRF)", async () => {
        await searchGraph(graph, "helion orbital simulation recovery", {
          mode: "hybrid",
          limit: 10,
        });
      }),
    );

    results.push(
      await bench("clients/go: qgraph-go -validate-only", () => {
        execFileSync(qgraphGoBin, ["-file", graphJsonPath, "-validate-only"], {
          stdio: "pipe",
        });
      }),
    );

    results.push(
      await bench("@quiescent/agent-routes: handleWikiRequest (.md public)", async () => {
        const res = await handleWikiRequest(
          new Request("https://wiki.example.com/organization/helion-labs.md", {
            headers: { Accept: "text/markdown" },
          }),
          agentIndex,
          gateConfig,
        );
        await res.text();
      }),
    );

    results.push(
      await bench("@quiescent/agent-routes: handleWikiRequest (agent-402 challenge)", async () => {
        const res = await handleWikiRequest(
          new Request("https://wiki.example.com/idea/orbital-nutrition-mission-planning.md", {
            headers: { Accept: "text/markdown" },
          }),
          agentIndex,
          gateConfig,
        );
        await res.text();
      }),
    );

    results.push(
      await bench("@quiescent/agent-routes: handleWikiRequest (private 404)", async () => {
        const res = await handleWikiRequest(
          new Request("https://wiki.example.com/person/alex-mercer.md", {
            headers: { Accept: "text/markdown" },
          }),
          agentIndex,
          gateConfig,
        );
        await res.text();
      }),
    );

    results.push(
      await bench("@quiescent/agent-routes: handleIndexRequest (/index.json)", async () => {
        const res = await handleIndexRequest(
          new Request("https://wiki.example.com/index.json"),
          agentIndex,
          gateConfig,
        );
        await res.text();
      }),
    );

    const report = {
      schema_version: "1.0.0",
      recorded_at: new Date().toISOString(),
      iterations: ITERATIONS,
      warmup: WARMUP,
      corpus: {
        path: "benchmarks/synthetic-wiki",
        nodes: graph.nodes.length,
        edges: graph.edges.length,
      },
      environment: {
        node: process.version,
        go_version: goVersion,
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
      },
      results,
    };

    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    fs.writeFileSync(LATEST_JSON, JSON.stringify(report, null, 2) + "\n", "utf8");
    const md = renderMarkdown(report);
    fs.writeFileSync(LATEST_MD, md, "utf8");

    const tagIdx = process.argv.indexOf("--tag");
    const releaseTag = tagIdx !== -1 ? process.argv[tagIdx + 1] : null;
    if (releaseTag && /^v?\d+\.\d+\.\d+/.test(releaseTag)) {
      const safeTag = releaseTag.replace(/[^A-Za-z0-9._-]/g, "");
      fs.writeFileSync(
        path.join(RESULTS_DIR, `${safeTag}.json`),
        JSON.stringify({ ...report, release_tag: safeTag }, null, 2) + "\n",
        "utf8",
      );
      fs.writeFileSync(path.join(RESULTS_DIR, `${safeTag}.md`), md, "utf8");
    }

    console.log(md);
    console.log(`Wrote ${path.relative(ROOT, LATEST_JSON)} and ${path.relative(ROOT, LATEST_MD)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
