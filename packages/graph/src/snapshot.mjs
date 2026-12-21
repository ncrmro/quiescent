// Git-native bi-temporal DuckDB/Parquet snapshot adapter (`qgraph snapshot`).
// Emits:
//   - snapshots/<commit_sha>/nodes.parquet
//   - snapshots/<commit_sha>/edges.parquet
//   - refs.parquet
//   - history/nodes_history.parquet   (SCD Type-2 bi-temporal table)
//   - history/edges_history.parquet   (SCD Type-2 bi-temporal table)
//
// Uses local `duckdb` CLI when available to emit real Apache Parquet files.
// Falls back cleanly to NDJSON + DuckDB materialization SQL when `duckdb` is absent
// so CI environments without native DuckDB binaries never fail.

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanWiki } from "./graph.mjs";
import { assertValidCommitSha } from "./bitemporal-sql.mjs";

const DUCKDB_BASE_ARGS = ["-light-mode", "-batch"];

/** Check whether the `duckdb` CLI binary is available on PATH. */
export function detectDuckDb(bin = "duckdb") {
  try {
    execFileSync(bin, [...DUCKDB_BASE_ARGS, ":memory:", "-c", "SELECT 1;"], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

/** Compute a deterministic SHA-256 content hash for a canonical node or edge row. */
export function computeContentHash(row) {
  const canonical = JSON.stringify(row);
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** Resolve git commit SHA and branch name from a directory, falling back cleanly if not a git repo. */
export function resolveGitMetadata(dir) {
  const absDir = path.resolve(dir);
  let commitSha = null;
  let branch = null;
  let txTime = null;
  try {
    commitSha = execFileSync("git", ["-C", absDir, "rev-parse", "HEAD"], {
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString("utf8")
      .trim();
  } catch {
    commitSha = null;
  }
  try {
    branch = execFileSync("git", ["-C", absDir, "rev-parse", "--abbrev-ref", "HEAD"], {
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString("utf8")
      .trim();
  } catch {
    branch = null;
  }
  try {
    txTime = execFileSync("git", ["-C", absDir, "show", "-s", "--format=%cI", "HEAD"], {
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString("utf8")
      .trim();
  } catch {
    txTime = null;
  }
  return {
    commitSha: commitSha || crypto.randomBytes(20).toString("hex"),
    branch: branch && branch !== "HEAD" ? branch : "main",
    txTime: txTime || new Date().toISOString(),
  };
}

/** Convert a QuiescentGraph's nodes into flat columnar rows suitable for Parquet. */
export function flattenNodes(graph, { commitSha, txTime, branch }) {
  return graph.nodes.map((node) => {
    const props = node.properties || {};
    const propertiesJson = JSON.stringify(props);
    const explicitValidFrom =
      typeof props.valid_from === "string" && props.valid_from ? props.valid_from : null;
    const explicitValidTo =
      typeof props.valid_to === "string" && props.valid_to ? props.valid_to : null;
    const contentCore = {
      id: node.id,
      type: node.type,
      label: node.label,
      text: node.text ?? "",
      properties_json: propertiesJson,
      provenance_repo: node.provenance?.repo ?? "",
      provenance_path: node.provenance?.path ?? "",
      valid_from: explicitValidFrom,
      valid_to: explicitValidTo,
    };
    return {
      ...contentCore,
      valid_from: explicitValidFrom ?? txTime,
      valid_to: explicitValidTo,
      content_hash: computeContentHash(contentCore),
      commit_sha: commitSha,
      tx_time: txTime,
      branch,
    };
  });
}

/** Convert a QuiescentGraph's edges into flat columnar rows suitable for Parquet. */
export function flattenEdges(graph, { commitSha, txTime, branch }) {
  return graph.edges.map((edge) => {
    const props = edge.properties || {};
    const propertiesJson = JSON.stringify(props);
    const explicitValidFrom =
      typeof props.valid_from === "string" && props.valid_from ? props.valid_from : null;
    const explicitValidTo =
      typeof props.valid_to === "string" && props.valid_to ? props.valid_to : null;
    const contentCore = {
      id: edge.id,
      from_id: edge.from,
      to_id: edge.to,
      type: edge.type,
      properties_json: propertiesJson,
      provenance_repo: edge.provenance?.repo ?? "",
      provenance_path: edge.provenance?.path ?? "",
      valid_from: explicitValidFrom,
      valid_to: explicitValidTo,
    };
    return {
      ...contentCore,
      valid_from: explicitValidFrom ?? txTime,
      valid_to: explicitValidTo,
      content_hash: computeContentHash(contentCore),
      commit_sha: commitSha,
      tx_time: txTime,
      branch,
    };
  });
}

/**
 * Apply SCD Type-2 bi-temporal history evolution for a branch.
 *
 * Rules for rows on `branch` where `tx_to_sha === null`:
 * - Unchanged (`content_hash` equal): keep existing open row untouched.
 * - Updated (`content_hash` changed): close old row (`tx_to_sha`, `tx_to_time`, `valid_to`),
 *   append new open row (`tx_from_sha`, `tx_from_time`, `tx_to_sha: null`, `tx_to_time: null`).
 * - Deleted (missing from `currentRows`): close old row (`tx_to_sha`, `tx_to_time`, `valid_to`).
 * - Added (not present in open rows): append new open row.
 *
 * Rows belonging to other branches or already closed are preserved verbatim.
 */
export function applyScdType2(existingHistory, currentRows, { commitSha, txTime, branch }) {
  const currentById = new Map(currentRows.map((r) => [r.id, r]));
  const nextHistory = [];
  const seenOpenIds = new Set();

  for (const row of existingHistory) {
    if (row.branch !== branch || row.tx_to_sha !== null) {
      nextHistory.push(row);
      continue;
    }

    seenOpenIds.add(row.id);
    const incoming = currentById.get(row.id);

    if (!incoming) {
      // Deleted on this branch: close the open SCD Type-2 row.
      nextHistory.push({
        ...row,
        tx_to_sha: commitSha,
        tx_to_time: txTime,
        valid_to: row.valid_to ?? txTime,
      });
    } else if (incoming.content_hash === row.content_hash) {
      // Unchanged: keep open row as-is.
      nextHistory.push(row);
    } else {
      // Updated: close previous version and open a new version.
      nextHistory.push({
        ...row,
        tx_to_sha: commitSha,
        tx_to_time: txTime,
        valid_to: incoming.valid_from || txTime,
      });
      nextHistory.push(toHistoryRow(incoming, { commitSha, txTime, branch }));
    }
  }

  for (const incoming of currentRows) {
    if (!seenOpenIds.has(incoming.id)) {
      nextHistory.push(toHistoryRow(incoming, { commitSha, txTime, branch }));
    }
  }

  return nextHistory;
}

function toHistoryRow(flatRow, { commitSha, txTime, branch }) {
  const { commit_sha: _c, tx_time: _t, ...rest } = flatRow;
  return {
    ...rest,
    tx_from_sha: commitSha,
    tx_from_time: txTime,
    tx_to_sha: null,
    tx_to_time: null,
    valid_from: flatRow.valid_from ?? txTime,
    valid_to: flatRow.valid_to ?? null,
    branch,
  };
}

/** Update or insert a branch ref entry in `refs`. */
export function upsertRef(existingRefs, { branch, commitSha, txTime }) {
  const ref = `refs/heads/${branch}`;
  const filtered = existingRefs.filter((r) => r.ref !== ref);
  filtered.push({
    ref,
    branch,
    commit_sha: commitSha,
    tx_time: txTime,
  });
  return filtered.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

const SCHEMAS = {
  snapshot_nodes: {
    id: "VARCHAR",
    type: "VARCHAR",
    label: "VARCHAR",
    text: "VARCHAR",
    properties_json: "VARCHAR",
    provenance_repo: "VARCHAR",
    provenance_path: "VARCHAR",
    valid_from: "VARCHAR",
    valid_to: "VARCHAR",
    content_hash: "VARCHAR",
    commit_sha: "VARCHAR",
    tx_time: "VARCHAR",
    branch: "VARCHAR",
  },
  snapshot_edges: {
    id: "VARCHAR",
    from_id: "VARCHAR",
    to_id: "VARCHAR",
    type: "VARCHAR",
    properties_json: "VARCHAR",
    provenance_repo: "VARCHAR",
    provenance_path: "VARCHAR",
    valid_from: "VARCHAR",
    valid_to: "VARCHAR",
    content_hash: "VARCHAR",
    commit_sha: "VARCHAR",
    tx_time: "VARCHAR",
    branch: "VARCHAR",
  },
  refs: {
    ref: "VARCHAR",
    branch: "VARCHAR",
    commit_sha: "VARCHAR",
    tx_time: "VARCHAR",
  },
  nodes_history: {
    id: "VARCHAR",
    type: "VARCHAR",
    label: "VARCHAR",
    text: "VARCHAR",
    properties_json: "VARCHAR",
    provenance_repo: "VARCHAR",
    provenance_path: "VARCHAR",
    valid_from: "VARCHAR",
    valid_to: "VARCHAR",
    content_hash: "VARCHAR",
    tx_from_sha: "VARCHAR",
    tx_from_time: "VARCHAR",
    tx_to_sha: "VARCHAR",
    tx_to_time: "VARCHAR",
    branch: "VARCHAR",
  },
  edges_history: {
    id: "VARCHAR",
    from_id: "VARCHAR",
    to_id: "VARCHAR",
    type: "VARCHAR",
    properties_json: "VARCHAR",
    provenance_repo: "VARCHAR",
    provenance_path: "VARCHAR",
    valid_from: "VARCHAR",
    valid_to: "VARCHAR",
    content_hash: "VARCHAR",
    tx_from_sha: "VARCHAR",
    tx_from_time: "VARCHAR",
    tx_to_sha: "VARCHAR",
    tx_to_time: "VARCHAR",
    branch: "VARCHAR",
  },
};

function sqlQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

function writeNdjson(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  fs.writeFileSync(filePath, content, "utf8");
}

function readNdjson(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).map((line) => JSON.parse(line));
}

function writeParquetViaDuckDb(rows, schemaName, outPath, duckdbBin = "duckdb") {
  const schema = SCHEMAS[schemaName];
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpFile = path.join(
    os.tmpdir(),
    `qgraph-${schemaName}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.ndjson`,
  );
  try {
    writeNdjson(tmpFile, rows);
    const colsSpec = Object.entries(schema)
      .map(([k, t]) => `'${k}': '${t}'`)
      .join(", ");
    const selectList = Object.entries(schema)
      .map(([k, t]) => `CAST(NULL AS ${t}) AS ${k}`)
      .join(", ");

    const sql =
      rows.length > 0
        ? `COPY (SELECT * FROM read_json(${sqlQuote(tmpFile)}, format='newline_delimited', columns={${colsSpec}})) TO ${sqlQuote(outPath)} (FORMAT PARQUET);`
        : `COPY (SELECT ${selectList} WHERE FALSE) TO ${sqlQuote(outPath)} (FORMAT PARQUET);`;

    execFileSync(duckdbBin, [...DUCKDB_BASE_ARGS, ":memory:", "-c", sql], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
}

/** Execute a SQL query against DuckDB and return parsed JSON rows. */
export function queryParquetWithDuckDb(sql, { duckdbBin = "duckdb" } = {}) {
  const stdout = execFileSync(
    duckdbBin,
    [...DUCKDB_BASE_ARGS, "-json", ":memory:", "-c", sql],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .toString("utf8")
    .trim();
  if (!stdout) return [];
  return JSON.parse(stdout);
}

function readExistingRows(parquetPath, ndjsonPath, backend, duckdbBin) {
  if (backend === "duckdb" && fs.existsSync(parquetPath)) {
    return queryParquetWithDuckDb(`SELECT * FROM read_parquet(${sqlQuote(parquetPath)});`, {
      duckdbBin,
    });
  }
  if (fs.existsSync(ndjsonPath)) {
    return readNdjson(ndjsonPath);
  }
  return [];
}

/**
 * Scan a wiki directory (or accept a pre-scanned graph) and emit a Git-native
 * bi-temporal Parquet snapshot + updated `refs.parquet` and SCD Type-2 `history/*.parquet`.
 */
export function createSnapshot(
  wikiDirOrGraph,
  {
    outDir,
    commitSha,
    branch,
    txTime,
    repoName = "ncrmro/wiki",
    backend = "auto",
    duckdbBin = "duckdb",
  } = {},
) {
  if (!outDir) {
    throw new Error("createSnapshot requires outDir");
  }
  const absOut = path.resolve(outDir);
  const graph =
    typeof wikiDirOrGraph === "string"
      ? scanWiki(wikiDirOrGraph, { repoName })
      : wikiDirOrGraph;

  const gitMeta =
    typeof wikiDirOrGraph === "string"
      ? resolveGitMetadata(wikiDirOrGraph)
      : {
          commitSha: crypto.randomBytes(20).toString("hex"),
          branch: "main",
          txTime: new Date().toISOString(),
        };

  const resolvedCommit = assertValidCommitSha(commitSha || gitMeta.commitSha, "commitSha");
  const resolvedBranch = branch || gitMeta.branch;
  const resolvedTxTime = txTime || gitMeta.txTime;

  const resolvedBackend =
    backend === "auto" ? (detectDuckDb(duckdbBin) ? "duckdb" : "ndjson") : backend;

  const snapshotNodes = flattenNodes(graph, {
    commitSha: resolvedCommit,
    txTime: resolvedTxTime,
    branch: resolvedBranch,
  });
  const snapshotEdges = flattenEdges(graph, {
    commitSha: resolvedCommit,
    txTime: resolvedTxTime,
    branch: resolvedBranch,
  });

  const snapshotsRoot = path.resolve(absOut, "snapshots");
  const snapDir = path.resolve(snapshotsRoot, resolvedCommit);
  if (!snapDir.startsWith(snapshotsRoot + path.sep)) {
    throw new Error(`Snapshot directory escapes snapshots root: ${resolvedCommit}`);
  }
  const historyDir = path.join(absOut, "history");
  fs.mkdirSync(snapDir, { recursive: true });
  fs.mkdirSync(historyDir, { recursive: true });

  const refsParquet = path.join(absOut, "refs.parquet");
  const refsNdjson = path.join(absOut, "refs.ndjson");
  const nodesHistParquet = path.join(historyDir, "nodes_history.parquet");
  const nodesHistNdjson = path.join(historyDir, "nodes_history.ndjson");
  const edgesHistParquet = path.join(historyDir, "edges_history.parquet");
  const edgesHistNdjson = path.join(historyDir, "edges_history.ndjson");

  const existingRefs = readExistingRows(refsParquet, refsNdjson, resolvedBackend, duckdbBin);
  const existingNodesHistory = readExistingRows(
    nodesHistParquet,
    nodesHistNdjson,
    resolvedBackend,
    duckdbBin,
  );
  const existingEdgesHistory = readExistingRows(
    edgesHistParquet,
    edgesHistNdjson,
    resolvedBackend,
    duckdbBin,
  );

  const nextRefs = upsertRef(existingRefs, {
    branch: resolvedBranch,
    commitSha: resolvedCommit,
    txTime: resolvedTxTime,
  });
  const nextNodesHistory = applyScdType2(existingNodesHistory, snapshotNodes, {
    commitSha: resolvedCommit,
    txTime: resolvedTxTime,
    branch: resolvedBranch,
  });
  const nextEdgesHistory = applyScdType2(existingEdgesHistory, snapshotEdges, {
    commitSha: resolvedCommit,
    txTime: resolvedTxTime,
    branch: resolvedBranch,
  });

  const snapNodesParquet = path.join(snapDir, "nodes.parquet");
  const snapEdgesParquet = path.join(snapDir, "edges.parquet");

  if (resolvedBackend === "duckdb") {
    writeParquetViaDuckDb(snapshotNodes, "snapshot_nodes", snapNodesParquet, duckdbBin);
    writeParquetViaDuckDb(snapshotEdges, "snapshot_edges", snapEdgesParquet, duckdbBin);
    writeParquetViaDuckDb(nextRefs, "refs", refsParquet, duckdbBin);
    writeParquetViaDuckDb(nextNodesHistory, "nodes_history", nodesHistParquet, duckdbBin);
    writeParquetViaDuckDb(nextEdgesHistory, "edges_history", edgesHistParquet, duckdbBin);
  } else {
    writeNdjson(path.join(snapDir, "nodes.ndjson"), snapshotNodes);
    writeNdjson(path.join(snapDir, "edges.ndjson"), snapshotEdges);
    writeNdjson(refsNdjson, nextRefs);
    writeNdjson(nodesHistNdjson, nextNodesHistory);
    writeNdjson(edgesHistNdjson, nextEdgesHistory);
  }

  return {
    backend: resolvedBackend,
    outDir: absOut,
    commitSha: resolvedCommit,
    branch: resolvedBranch,
    txTime: resolvedTxTime,
    counts: {
      snapshotNodes: snapshotNodes.length,
      snapshotEdges: snapshotEdges.length,
      refs: nextRefs.length,
      nodesHistory: nextNodesHistory.length,
      edgesHistory: nextEdgesHistory.length,
    },
    files:
      resolvedBackend === "duckdb"
        ? {
            nodes: snapNodesParquet,
            edges: snapEdgesParquet,
            refs: refsParquet,
            nodesHistory: nodesHistParquet,
            edgesHistory: edgesHistParquet,
          }
        : {
            nodes: path.join(snapDir, "nodes.ndjson"),
            edges: path.join(snapDir, "edges.ndjson"),
            refs: refsNdjson,
            nodesHistory: nodesHistNdjson,
            edgesHistory: edgesHistNdjson,
          },
  };
}
