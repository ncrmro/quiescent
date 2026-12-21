#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { scanWiki, queryGraph, readWikiMarkdown } from "../src/graph.mjs";
import { searchGraph } from "../src/search.mjs";
import { createEmbeddingProvider } from "../src/embeddings.mjs";
import { createSnapshot } from "../src/snapshot.mjs";

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function usage() {
  console.error(
    [
      "Usage:",
      "  qgraph scan <wiki-dir> [--out graph.json]",
      "  qgraph snapshot <wiki-dir> --out <dir> [--commit <sha>] [--branch <branch>] [--tx-time <iso>] [--repo <name>] [--backend auto|duckdb|ndjson]",
      "  qgraph query <graph.json> <node-id> [--hops 2] [--directed]",
      "  qgraph search <graph.json> <query> [--mode lexical|hybrid] [--limit 10] [--provider hash|openai]",
      "  qgraph read <wiki-dir> <relative-md-path>",
    ].join("\n")
  );
  process.exit(1);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") usage();

  const { positionals, flags } = parseArgs(rest);

  if (cmd === "scan") {
    const [wikiDir] = positionals;
    if (!wikiDir) usage();
    const graph = scanWiki(wikiDir);
    const json = JSON.stringify(graph, null, 2) + "\n";
    if (flags.out) {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, json, "utf8");
    } else {
      process.stdout.write(json);
    }
    return;
  }

  if (cmd === "snapshot") {
    const [wikiDir] = positionals;
    if (!wikiDir || !flags.out) usage();
    const summary = createSnapshot(wikiDir, {
      outDir: flags.out,
      commitSha: typeof flags.commit === "string" ? flags.commit : undefined,
      branch: typeof flags.branch === "string" ? flags.branch : undefined,
      txTime: typeof flags["tx-time"] === "string" ? flags["tx-time"] : undefined,
      repoName: typeof flags.repo === "string" ? flags.repo : undefined,
      backend: typeof flags.backend === "string" ? flags.backend : "auto",
    });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    return;
  }

  if (cmd === "query") {
    const [graphPath, nodeId] = positionals;
    if (!graphPath || !nodeId) usage();
    const graph = JSON.parse(fs.readFileSync(path.resolve(graphPath), "utf8"));
    const hops = flags.hops !== undefined ? Number(flags.hops) : 2;
    const subgraph = queryGraph(graph, nodeId, { hops, directed: Boolean(flags.directed) });
    process.stdout.write(JSON.stringify(subgraph, null, 2) + "\n");
    return;
  }

  if (cmd === "search") {
    const [graphPath, ...queryParts] = positionals;
    const query = queryParts.join(" ").trim();
    if (!graphPath || !query) usage();
    const graph = JSON.parse(fs.readFileSync(path.resolve(graphPath), "utf8"));
    const mode = flags.mode || "lexical";
    const limit = flags.limit !== undefined ? Number(flags.limit) : 10;
    const embeddingProvider =
      mode === "hybrid" ? createEmbeddingProvider({ provider: flags.provider }) : null;
    const out = await searchGraph(graph, query, { mode, limit, embeddingProvider });
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    return;
  }

  if (cmd === "read") {
    const [wikiDir, relPath] = positionals;
    if (!wikiDir || !relPath) usage();
    const doc = readWikiMarkdown(wikiDir, relPath);
    process.stdout.write(JSON.stringify(doc, null, 2) + "\n");
    return;
  }

  usage();
}

main().catch((err) => {
  console.error(`qgraph error: ${err.message}`);
  process.exit(1);
});
