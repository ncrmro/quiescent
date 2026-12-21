import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { scanWiki, queryGraph, validateGraph, readWikiMarkdown } from "../src/graph.mjs";
import { searchGraph } from "../src/search.mjs";
import {
  DeterministicHashEmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
  WebGPUTransformersEmbeddingProvider,
  WEBGPU_TRANSFORMERS_HOOK_SPEC,
} from "../src/embeddings.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_WIKI_DIR = "/home/ncrmro/repos/ncrmro/wiki";
const CLI_PATH = path.join(__dirname, "..", "bin/qgraph.mjs");
const SCHEMA_PATH = path.join(__dirname, "..", "schema/graph.schema.json");
const MCP_TOOLS_PATH = path.join(__dirname, "..", "mcp-tools.json");

const graph = scanWiki(REAL_WIKI_DIR);
const nodeIds = new Set(graph.nodes.map((n) => n.id));

test("schema/graph.schema.json is valid minimal Draft-07 JSON Schema", () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
  assert.equal(schema.$schema, "http://json-schema.org/draft-07/schema#");
  assert.deepEqual(schema.required, ["schema_version", "root", "nodes", "edges"]);
  assert.equal(schema.additionalProperties, false);
});

test("scanWiki scans real /home/ncrmro/repos/ncrmro/wiki into canonical schema-valid graph", () => {
  assert.deepEqual(validateGraph(graph), []);
  assert.equal(graph.schema_version, "1.0.0");
  assert.equal(graph.root, "Person:nicholas-romero");

  // Required real-world entities
  const expectedIds = [
    "Person:nicholas-romero",
    "Person:shen-ge",
    "Person:heddin",
    "Person:raphael",
    "Organization:artera",
    "Relationship:nicholas-romero-shen-ge-baker-lecture",
    "ResearchQuestion:rq-0146",
    "Paper:2026-aiaa-spacecraft-recovery-paper",
  ];
  for (const id of expectedIds) {
    assert.ok(nodeIds.has(id), `Expected node ${id} in scanned graph`);
  }

  // Canonical sorting check
  const sortedNodeIds = [...graph.nodes.map((n) => n.id)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(graph.nodes.map((n) => n.id), sortedNodeIds);

  const sortedEdgeIds = [...graph.edges.map((e) => e.id)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(graph.edges.map((e) => e.id), sortedEdgeIds);

  // Determinism check
  const graph2 = scanWiki(REAL_WIKI_DIR);
  assert.equal(JSON.stringify(graph), JSON.stringify(graph2));

  // Verify Rice Mars meeting details and RQ-0146 mount provenance
  const bakerMeeting = graph.nodes.find(
    (n) => n.id === "Relationship:nicholas-romero-shen-ge-baker-lecture"
  );
  assert.match(bakerMeeting.label, /Rice/i);
  assert.match(bakerMeeting.text, /Becoming Martian/i);

  const rq146 = graph.nodes.find((n) => n.id === "ResearchQuestion:rq-0146");
  assert.equal(rq146.provenance.repo, "ncrmro/research");
  assert.match(rq146.provenance.path, /RQ-0146/);
});

test("2-hop BFS from Person:nicholas-romero reaches key people, Artera, Rice Mars meeting, and RQ-0146", () => {
  const sub = queryGraph(graph, "Person:nicholas-romero", { hops: 2 });
  assert.deepEqual(validateGraph(sub), []);
  assert.equal(sub.root, "Person:nicholas-romero");

  const reached = new Set(sub.nodes.map((n) => n.id));
  for (const id of [
    "Person:nicholas-romero",
    "Person:shen-ge",
    "Person:heddin",
    "Person:raphael",
    "Organization:artera",
    "Relationship:nicholas-romero-shen-ge-baker-lecture",
    "ResearchQuestion:rq-0146",
    "Paper:2026-aiaa-spacecraft-recovery-paper",
  ]) {
    assert.ok(reached.has(id), `Expected ${id} within 2 hops of Person:nicholas-romero`);
  }
});

test("lexical BM25 search finds Rice Mars meeting, RQ-0146 smoothies, and NASA Trick", async () => {
  const rice = await searchGraph(graph, "Becoming Martian Rice Baker Institute", {
    mode: "lexical",
    limit: 5,
  });
  assert.equal(rice.mode, "lexical");
  assert.ok(rice.results.length > 0);
  const riceIds = rice.results.map((r) => r.id);
  assert.ok(
    riceIds.includes("Relationship:nicholas-romero-shen-ge-baker-lecture"),
    `Expected baker-lecture in top lexical results, got: ${riceIds.join(", ")}`
  );

  const smoothies = await searchGraph(graph, "antioxidant smoothies whole produce", {
    mode: "lexical",
    limit: 5,
  });
  const smoothieIds = smoothies.results.map((r) => r.id);
  assert.ok(
    smoothieIds.includes("ResearchQuestion:rq-0146") || smoothieIds.includes("Organization:artera"),
    `Expected RQ-0146 or Artera in smoothie results, got: ${smoothieIds.join(", ")}`
  );

  const trick = await searchGraph(graph, "NASA Trick spacecraft simulation", {
    mode: "lexical",
    limit: 5,
  });
  const trickIds = trick.results.map((r) => r.id);
  assert.ok(
    trickIds.includes("Person:raphael") || trickIds.includes("Paper:2026-aiaa-spacecraft-recovery-paper"),
    `Expected Raphael or AIAA Paper in NASA Trick results, got: ${trickIds.join(", ")}`
  );
});

test("hybrid search combines BM25 lexical + DeterministicHashEmbeddingProvider via RRF", async () => {
  const provider = new DeterministicHashEmbeddingProvider({ dimensions: 256 });
  const res = await searchGraph(graph, "Artera spacecraft recovery paper NASA Trick", {
    mode: "hybrid",
    limit: 5,
    embeddingProvider: provider,
  });

  assert.equal(res.mode, "hybrid");
  assert.equal(res.provider, "deterministic-hash-bow");
  assert.ok(res.results.length > 0);
  assert.ok(res.results[0].lexical_score > 0);
  assert.ok(res.results[0].semantic_score > 0);
  const ids = res.results.map((r) => r.id);
  assert.ok(
    ids.includes("Paper:2026-aiaa-spacecraft-recovery-paper") ||
      ids.includes("Organization:artera") ||
      ids.includes("Person:raphael"),
    `Expected Artera/Paper/Raphael in hybrid top-5, got: ${ids.join(", ")}`
  );
});

test("EmbeddingProvider implementations: OpenAI-compatible and WebGPU/Transformers.js hook", async () => {
  // OpenAI-compatible provider with mock fetch
  let capturedUrl = null;
  let capturedBody = null;
  const openai = new OpenAICompatibleEmbeddingProvider({
    baseUrl: "https://router.example/v1",
    apiKey: "test-key",
    model: "text-embedding-3-small",
    allowRemoteCorpus: true,
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          data: [
            { index: 0, embedding: [3, 4] },
            { index: 1, embedding: [0, 5] },
          ],
        }),
      };
    },
  });
  const vecs = await openai.embed(["alpha", "beta"]);
  assert.equal(capturedUrl, "https://router.example/v1/embeddings");
  assert.equal(capturedBody.model, "text-embedding-3-small");
  assert.equal(vecs.length, 2);
  assert.ok(Math.abs(vecs[0][0] - 0.6) < 1e-5);
  assert.ok(Math.abs(vecs[1][1] - 1.0) < 1e-5);

  // WebGPU/Transformers.js hook spec & injected extractor
  assert.equal(WEBGPU_TRANSFORMERS_HOOK_SPEC.pipelineOptions.device, "webgpu");
  const webgpu = new WebGPUTransformersEmbeddingProvider({
    extractor: async (_text, opts) => {
      assert.equal(opts.pooling, "mean");
      assert.equal(opts.normalize, true);
      return { data: new Float32Array([0, 3, 4]) };
    },
  });
  const wVecs = await webgpu.embed(["martian greenhouse"]);
  assert.equal(wVecs.length, 1);
  assert.ok(Math.abs(wVecs[0][2] - 0.8) < 1e-5);
});

test("mcp-tools.json defines wiki_graph_query, wiki_search, and wiki_read_md backed by CLI", () => {
  const mcp = JSON.parse(fs.readFileSync(MCP_TOOLS_PATH, "utf8"));
  const names = mcp.tools.map((t) => t.name);
  assert.deepEqual(names, ["wiki_graph_query", "wiki_search", "wiki_read_md"]);
  for (const tool of mcp.tools) {
    assert.ok(tool.inputSchema?.properties);
    assert.ok(tool.cli_binding?.command);
    assert.ok(tool.cli_binding?.export);
  }

  const doc = readWikiMarkdown(REAL_WIKI_DIR, "Organization/artera.md");
  assert.equal(doc.frontmatter.forgejo_org, "artera");
  assert.match(doc.body, /RQ-0146/);
});

test("CLI end-to-end: qgraph scan, query, search (lexical & hybrid), and read", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qgraph-test-"));
  const outGraph = path.join(tmpDir, "graph.json");

  execFileSync(process.execPath, [CLI_PATH, "scan", REAL_WIKI_DIR, "--out", outGraph], {
    encoding: "utf8",
  });
  assert.ok(fs.existsSync(outGraph));

  const queryOut = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, "query", outGraph, "Person:nicholas-romero", "--hops", "2"], {
      encoding: "utf8",
    })
  );
  assert.ok(queryOut.nodes.some((n) => n.id === "Organization:artera"));

  const lexOut = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI_PATH, "search", outGraph, "Becoming Martian", "--mode", "lexical", "--limit", "3"],
      { encoding: "utf8" }
    )
  );
  assert.equal(lexOut.mode, "lexical");
  assert.ok(lexOut.results.length > 0);

  const hybOut = JSON.parse(
    execFileSync(
      process.execPath,
      [CLI_PATH, "search", outGraph, "Artera smoothie RQ-0146", "--mode", "hybrid", "--limit", "3"],
      { encoding: "utf8" }
    )
  );
  assert.equal(hybOut.mode, "hybrid");
  assert.ok(hybOut.results.length > 0);

  const readOut = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, "read", REAL_WIKI_DIR, "Person/heddin.md"], {
      encoding: "utf8",
    })
  );
  assert.match(readOut.body, /Becoming Martian/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
