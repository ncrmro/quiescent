// Reusable Graphiti-style bi-temporal SQL query builders for Quiescent Parquet snapshots.
// Compatible with DuckDB CLI, Rust (duckdb-rs / DataFusion), and browser DuckDB-Wasm.

const SAFE_COMMIT_SHA_RE = /^[0-9A-Za-z._-]+$/;

export function assertValidCommitSha(sha, label = "commitSha") {
  if (
    typeof sha !== "string" ||
    !sha ||
    sha === "." ||
    sha === ".." ||
    sha.includes("..") ||
    sha.includes("/") ||
    sha.includes("\\") ||
    !SAFE_COMMIT_SHA_RE.test(sha)
  ) {
    throw new Error(`Invalid ${label}: ${String(sha)}`);
  }
  return sha;
}

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function normalizeSqlFilterList(value, { lowercase = false, allowWildcard = false } = {}) {
  if (value === undefined || value === null) return null;
  const raw = Array.isArray(value) ? value : String(value).split(",");
  const items = raw.map((v) => String(v).trim()).filter(Boolean);
  if (Array.isArray(value) && items.length === 0) return [];
  if (!Array.isArray(value) && items.length === 0) return null;
  if (allowWildcard && items.includes("*")) return null;
  return lowercase ? items.map((s) => s.toLowerCase()) : items;
}

function buildSourceAndTypeWhereClauses({ alias = "", sources = null, types = null } = {}) {
  const p = alias ? `${alias}.` : "";
  const clauses = [];

  const sourceList = normalizeSqlFilterList(sources, { lowercase: true, allowWildcard: true });
  if (sourceList !== null) {
    if (sourceList.length === 0) {
      clauses.push("1 = 0");
    } else {
      const quoted = sourceList.map((s) => sqlQuote(s)).join(", ");
      const sourceExpr = `LOWER(COALESCE(NULLIF(json_extract_string(${p}properties_json, '$.source'), ''), NULLIF(json_extract_string(${p}properties_json, '$.connector'), ''), 'wiki'))`;
      clauses.push(`${sourceExpr} IN (${quoted})`);
    }
  }

  const typeList = normalizeSqlFilterList(types, { lowercase: true });
  if (typeList !== null) {
    if (typeList.length === 0) {
      clauses.push("1 = 0");
    } else {
      const quoted = typeList.map((t) => sqlQuote(t)).join(", ");
      clauses.push(`LOWER(${p}type) IN (${quoted})`);
    }
  }

  return clauses;
}

function buildTimeFilter({ alias = "", branch, txTime, validTime }) {
  const p = alias ? `${alias}.` : "";
  const tx = sqlQuote(txTime);
  const valid = sqlQuote(validTime);
  const br = sqlQuote(branch);
  return [
    `${p}branch = ${br}`,
    `AND CAST(${p}tx_from_time AS TIMESTAMP) <= CAST(${tx} AS TIMESTAMP)`,
    `AND (${p}tx_to_time IS NULL OR CAST(${p}tx_to_time AS TIMESTAMP) > CAST(${tx} AS TIMESTAMP))`,
    `AND CAST(${p}valid_from AS TIMESTAMP) <= CAST(${valid} AS TIMESTAMP)`,
    `AND (${p}valid_to IS NULL OR CAST(${p}valid_to AS TIMESTAMP) > CAST(${valid} AS TIMESTAMP))`,
  ].join(" ");
}

function resolveTableFile(table, basePath = ".") {
  const prefix = String(basePath).replace(/\/+$/, "");
  if (table === "nodes" || table === "nodes_history") {
    return `${prefix}/history/nodes_history.parquet`;
  }
  if (table === "edges" || table === "edges_history") {
    return `${prefix}/history/edges_history.parquet`;
  }
  throw new Error(`Unsupported bi-temporal history table: ${table}`);
}

/**
 * Build a Graphiti-style bi-temporal point-in-time (`AS OF`) SQL query.
 *
 * - `txTime` (transaction time / knowledge time): when the fact was recorded in Git.
 * - `validTime` (valid time / event time): when the fact was true in the real world.
 *   Defaults to `txTime` when omitted.
 */
export function buildAsOfQuery({
  table = "nodes",
  txTime,
  validTime = txTime,
  branch = "main",
  basePath = ".",
  whereSql = "",
  sources = null,
  types = null,
} = {}) {
  if (!txTime) {
    throw new Error("buildAsOfQuery requires txTime (ISO-8601 timestamp)");
  }
  const file = resolveTableFile(table, basePath);
  const tx = sqlQuote(txTime);
  const valid = sqlQuote(validTime);
  const br = sqlQuote(branch);
  const filterClauses = buildSourceAndTypeWhereClauses({ sources, types });
  if (whereSql) filterClauses.push(`(${whereSql})`);
  const extraWhere = filterClauses.length > 0 ? `\n  AND ${filterClauses.join("\n  AND ")}` : "";

  return [
    `SELECT *`,
    `FROM read_parquet(${sqlQuote(file)})`,
    `WHERE branch = ${br}`,
    `  AND CAST(tx_from_time AS TIMESTAMP) <= CAST(${tx} AS TIMESTAMP)`,
    `  AND (tx_to_time IS NULL OR CAST(tx_to_time AS TIMESTAMP) > CAST(${tx} AS TIMESTAMP))`,
    `  AND CAST(valid_from AS TIMESTAMP) <= CAST(${valid} AS TIMESTAMP)`,
    `  AND (valid_to IS NULL OR CAST(valid_to AS TIMESTAMP) > CAST(${valid} AS TIMESTAMP))${extraWhere}`,
    `ORDER BY id;`,
  ].join("\n");
}

/**
 * Build a SQL query diffing currently active (open) SCD Type-2 rows between two branches.
 * Emits `diff_status` in {'added', 'removed', 'modified'} for `headBranch` relative to `baseBranch`.
 */
export function buildBranchDiffQuery({
  table = "nodes",
  baseBranch = "main",
  headBranch,
  basePath = ".",
} = {}) {
  if (!headBranch) {
    throw new Error("buildBranchDiffQuery requires headBranch");
  }
  const file = resolveTableFile(table, basePath);
  const base = sqlQuote(baseBranch);
  const head = sqlQuote(headBranch);

  return [
    `WITH base_rows AS (`,
    `  SELECT * FROM read_parquet(${sqlQuote(file)})`,
    `  WHERE branch = ${base} AND tx_to_sha IS NULL`,
    `),`,
    `head_rows AS (`,
    `  SELECT * FROM read_parquet(${sqlQuote(file)})`,
    `  WHERE branch = ${head} AND tx_to_sha IS NULL`,
    `)`,
    `SELECT`,
    `  COALESCE(h.id, b.id) AS id,`,
    `  CASE`,
    `    WHEN b.id IS NULL THEN 'added'`,
    `    WHEN h.id IS NULL THEN 'removed'`,
    `    ELSE 'modified'`,
    `  END AS diff_status,`,
    `  b.content_hash AS base_hash,`,
    `  h.content_hash AS head_hash,`,
    `  b.tx_from_sha AS base_sha,`,
    `  h.tx_from_sha AS head_sha`,
    `FROM base_rows b`,
    `FULL OUTER JOIN head_rows h ON b.id = h.id`,
    `WHERE b.id IS NULL OR h.id IS NULL OR b.content_hash <> h.content_hash`,
    `ORDER BY id;`,
  ].join("\n");
}

/**
 * Build a SQL query diffing two immutable per-commit Parquet snapshots (`snapshots/<sha>/*.parquet`).
 */
export function buildCommitDiffQuery({
  table = "nodes",
  fromSha,
  toSha,
  basePath = ".",
} = {}) {
  if (!fromSha || !toSha) {
    throw new Error("buildCommitDiffQuery requires both fromSha and toSha");
  }
  assertValidCommitSha(fromSha, "fromSha");
  assertValidCommitSha(toSha, "toSha");
  const kind = table === "edges" ? "edges" : "nodes";
  const prefix = String(basePath).replace(/\/+$/, "");
  const fromFile = `${prefix}/snapshots/${fromSha}/${kind}.parquet`;
  const toFile = `${prefix}/snapshots/${toSha}/${kind}.parquet`;

  return [
    `WITH a AS (SELECT * FROM read_parquet(${sqlQuote(fromFile)})),`,
    `     b AS (SELECT * FROM read_parquet(${sqlQuote(toFile)}))`,
    `SELECT`,
    `  COALESCE(b.id, a.id) AS id,`,
    `  CASE`,
    `    WHEN a.id IS NULL THEN 'added'`,
    `    WHEN b.id IS NULL THEN 'removed'`,
    `    ELSE 'modified'`,
    `  END AS diff_status,`,
    `  a.content_hash AS from_hash,`,
    `  b.content_hash AS to_hash`,
    `FROM a`,
    `FULL OUTER JOIN b ON a.id = b.id`,
    `WHERE a.id IS NULL OR b.id IS NULL OR a.content_hash <> b.content_hash`,
    `ORDER BY id;`,
  ].join("\n");
}

/**
 * Build a 1-hop bi-temporal neighborhood SQL query centered on `rootId` at `(txTime, validTime)`.
 */
export function buildPointInTimeSubgraphQuery({
  rootId,
  txTime,
  validTime = txTime,
  branch = "main",
  basePath = ".",
  sources = null,
  types = null,
  edgeTypes = null,
} = {}) {
  if (!rootId || !txTime) {
    throw new Error("buildPointInTimeSubgraphQuery requires rootId and txTime");
  }
  const nodesFile = resolveTableFile("nodes", basePath);
  const edgesFile = resolveTableFile("edges", basePath);
  const root = sqlQuote(rootId);

  const edgeTimeFilter = buildTimeFilter({ alias: "", branch, txTime, validTime });
  const nodeTimeFilter = buildTimeFilter({ alias: "n", branch, txTime, validTime });

  const edgeClauses = [];
  const edgeTypeList = normalizeSqlFilterList(edgeTypes, { lowercase: true });
  if (edgeTypeList !== null) {
    if (edgeTypeList.length === 0) {
      edgeClauses.push("1 = 0");
    } else {
      edgeClauses.push(`LOWER(type) IN (${edgeTypeList.map((t) => sqlQuote(t)).join(", ")})`);
    }
  }
  const extraEdgeWhere =
    edgeClauses.length > 0 ? `\n    AND ${edgeClauses.join("\n    AND ")}` : "";

  const nodeClauses = buildSourceAndTypeWhereClauses({ alias: "n", sources, types });
  const extraNodeWhere =
    nodeClauses.length > 0 ? `\n  AND ${nodeClauses.join("\n  AND ")}` : "";

  return [
    `WITH active_edges AS (`,
    `  SELECT * FROM read_parquet(${sqlQuote(edgesFile)})`,
    `  WHERE ${edgeTimeFilter}`,
    `    AND (from_id = ${root} OR to_id = ${root})${extraEdgeWhere}`,
    `),`,
    `neighbor_ids AS (`,
    `  SELECT ${root} AS id`,
    `  UNION SELECT from_id AS id FROM active_edges`,
    `  UNION SELECT to_id AS id FROM active_edges`,
    `)`,
    `SELECT n.*`,
    `FROM read_parquet(${sqlQuote(nodesFile)}) n`,
    `JOIN neighbor_ids nb ON n.id = nb.id`,
    `WHERE ${nodeTimeFilter}${extraNodeWhere}`,
    `ORDER BY n.id;`,
  ].join("\n");
}

/**
 * Build a connector-agnostic DuckDB/Parquet SQL query that computes per-node
 * neighbor counts grouped by neighbor `source` and `edge_type`.
 *
 * Works against current (`tx_to_time IS NULL`) or point-in-time (`txTime`) rows.
 */
export function buildNodeRollupSql({
  branch = "main",
  txTime = null,
  validTime = txTime,
  basePath = ".",
  sources = null,
  nodeId = null,
} = {}) {
  const nodesFile = resolveTableFile("nodes", basePath);
  const edgesFile = resolveTableFile("edges", basePath);
  const br = sqlQuote(branch);

  const activeNodeWhere = txTime
    ? buildTimeFilter({ alias: "n", branch, txTime, validTime })
    : `n.branch = ${br} AND n.tx_to_time IS NULL`;
  const activeEdgeWhere = txTime
    ? buildTimeFilter({ alias: "e", branch, txTime, validTime })
    : `e.branch = ${br} AND e.tx_to_time IS NULL`;

  const sourceClauses = buildSourceAndTypeWhereClauses({ alias: "n", sources });
  const extraNodeWhere =
    sourceClauses.length > 0 ? `\n    AND ${sourceClauses.join("\n    AND ")}` : "";
  const nodeFilter = nodeId ? `\n  WHERE l.node_id = ${sqlQuote(nodeId)}` : "";

  return [
    `WITH active_nodes AS (`,
    `  SELECT`,
    `    n.id,`,
    `    LOWER(COALESCE(NULLIF(json_extract_string(n.properties_json, '$.source'), ''), NULLIF(json_extract_string(n.properties_json, '$.connector'), ''), 'wiki')) AS source`,
    `  FROM read_parquet(${sqlQuote(nodesFile)}) n`,
    `  WHERE ${activeNodeWhere}${extraNodeWhere}`,
    `),`,
    `active_edges AS (`,
    `  SELECT e.from_id, e.to_id, e.type`,
    `  FROM read_parquet(${sqlQuote(edgesFile)}) e`,
    `  WHERE ${activeEdgeWhere}`,
    `    AND e.from_id <> e.to_id`,
    `),`,
    `links AS (`,
    `  SELECT e.from_id AS node_id, nb.id AS neighbor_id, nb.source AS neighbor_source, e.type AS edge_type`,
    `  FROM active_edges e`,
    `  JOIN active_nodes nb ON nb.id = e.to_id`,
    `  JOIN active_nodes self_n ON self_n.id = e.from_id`,
    `  UNION ALL`,
    `  SELECT e.to_id AS node_id, nb.id AS neighbor_id, nb.source AS neighbor_source, e.type AS edge_type`,
    `  FROM active_edges e`,
    `  JOIN active_nodes nb ON nb.id = e.from_id`,
    `  JOIN active_nodes self_n ON self_n.id = e.to_id`,
    `)`,
    `SELECT`,
    `  l.node_id,`,
    `  l.neighbor_source,`,
    `  l.edge_type,`,
    `  COUNT(DISTINCT l.neighbor_id) AS link_count`,
    `FROM links l${nodeFilter}`,
    `GROUP BY l.node_id, l.neighbor_source, l.edge_type`,
    `ORDER BY l.node_id, l.neighbor_source, l.edge_type;`,
  ].join("\n");
}
