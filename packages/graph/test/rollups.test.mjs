import test from "node:test";
import assert from "node:assert/strict";
import { computeNodeRollups } from "../src/graph.mjs";
import { buildNodeRollupSql } from "../src/bitemporal-sql.mjs";

test("computeNodeRollups aggregates connector-agnostic cross-source counts per node", () => {
  const graph = {
    nodes: [
      { id: "Home:austin", type: "Home", label: "Austin", properties: { source: "wiki" } },
      { id: "Person:johnny", type: "Person", label: "Johnny", properties: { source: "wiki" } },
      { id: "PhotoAsset:p1", type: "PhotoAsset", label: "Plant 1", properties: { source: "immich" } },
      { id: "PhotoAsset:p2", type: "PhotoAsset", label: "Plant 2", properties: { source: "immich" } },
      { id: "ForgejoIssue:i1", type: "ForgejoIssue", label: "#12 CAD", properties: { source: "forgejo" } },
    ],
    edges: [
      { id: "e1", from: "PhotoAsset:p1", to: "Home:austin", type: "TakenAt" },
      { id: "e2", from: "PhotoAsset:p2", to: "Home:austin", type: "TakenAt" },
      { id: "e3", from: "Person:johnny", to: "Home:austin", type: "LivesAt" },
      { id: "e4", from: "ForgejoIssue:i1", to: "Home:austin", type: "TracksIssue" },
      // duplicate edge should not double-count
      { id: "e1-dup", from: "PhotoAsset:p1", to: "Home:austin", type: "TakenAt" },
    ],
  };

  const rollups = computeNodeRollups(graph);
  assert.equal(rollups.total_nodes, 5);
  assert.deepEqual(rollups.global_by_source, { wiki: 2, immich: 2, forgejo: 1 });
  assert.deepEqual(rollups.node_counts["Home:austin"], {
    total: 4,
    by_source: { immich: 2, wiki: 1, forgejo: 1 },
    by_edge_type: { TakenAt: 2, LivesAt: 1, TracksIssue: 1 },
  });

  const wikiOnly = computeNodeRollups(graph, { sources: ["wiki"] });
  assert.equal(wikiOnly.total_nodes, 2);
  assert.deepEqual(wikiOnly.node_counts["Home:austin"].by_source, { wiki: 1 });
});

test("buildNodeRollupSql emits valid DuckDB Parquet rollup SQL for current and point-in-time queries", () => {
  const currentSql = buildNodeRollupSql({ basePath: "/data/snap", branch: "main", sources: ["wiki", "immich"], nodeId: "Home:austin" });
  assert.match(currentSql, /read_parquet\('\/data\/snap\/history\/nodes_history\.parquet'\)/);
  assert.match(currentSql, /read_parquet\('\/data\/snap\/history\/edges_history\.parquet'\)/);
  assert.match(currentSql, /n\.tx_to_time IS NULL/);
  assert.match(currentSql, /'wiki', 'immich'/);
  assert.match(currentSql, /l\.node_id = 'Home:austin'/);
  assert.match(currentSql, /COUNT\(DISTINCT l\.neighbor_id\) AS link_count/);

  const asOfSql = buildNodeRollupSql({ txTime: "2026-12-22T00:00:00Z", branch: "main" });
  assert.match(asOfSql, /CAST\(n\.tx_from_time AS TIMESTAMP\)/);
  assert.match(asOfSql, /CAST\(e\.tx_from_time AS TIMESTAMP\)/);
});
