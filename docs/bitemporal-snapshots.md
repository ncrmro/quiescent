# Git-Native Bi-Temporal DuckDB / Parquet Snapshots (`qgraph snapshot`)

`qgraph snapshot` turns any Git-backed Markdown wiki into immutable per-commit Apache Parquet snapshots plus Graphiti-style **SCD Type-2 bi-temporal history tables** (`tx_from_*` / `tx_to_*` for transaction/commit time, `valid_from` / `valid_to` for real-world validity time, and `branch` for multi-branch isolation).

## 1. Snapshot Directory Layout

```text
<out-dir>/
├── refs.parquet                           # ref, branch, commit_sha, tx_time
├── snapshots/
│   └── <commit_sha>/
│       ├── nodes.parquet                  # immutable per-commit node snapshot
│       └── edges.parquet                  # immutable per-commit edge snapshot
└── history/
    ├── nodes_history.parquet              # SCD Type-2 bi-temporal node history
    └── edges_history.parquet              # SCD Type-2 bi-temporal edge history
```

### SCD Type-2 History Columns

| Column | Type | Description |
| --- | --- | --- |
| `id` | `VARCHAR` | Canonical node (`Type:slug`) or edge (`From->Rel->To`) ID |
| `content_hash` | `VARCHAR` | 16-hex SHA-256 hash of canonical entity payload |
| `tx_from_sha` | `VARCHAR` | Commit SHA that opened this row version |
| `tx_from_time` | `VARCHAR` | ISO-8601 commit/transaction timestamp when opened |
| `tx_to_sha` | `VARCHAR` | Commit SHA that closed/superseded this version (`NULL` if active) |
| `tx_to_time` | `VARCHAR` | ISO-8601 commit/transaction timestamp when closed (`NULL` if active) |
| `valid_from` | `VARCHAR` | Real-world validity start (`frontmatter.valid_from` or `tx_time`) |
| `valid_to` | `VARCHAR` | Real-world validity end (`frontmatter.valid_to`, or closed on update/delete) |
| `branch` | `VARCHAR` | Git branch name (e.g. `main`, `feat/trip-story`) |

## 2. CLI Usage

```sh
# Emit immutable commit snapshot + update refs.parquet and history/*.parquet
qgraph snapshot /path/to/wiki --out ./lake-out --branch main --commit <sha> --tx-time 2026-12-21T12:00:00Z

# If --commit / --branch / --tx-time are omitted, qgraph reads HEAD from git automatically
qgraph snapshot /path/to/wiki --out ./lake-out
```

When the `duckdb` CLI is installed on `PATH`, `qgraph snapshot` writes native Apache Parquet files directly. If `duckdb` is absent (e.g. minimal CI), it falls back cleanly to newline-delimited JSON (`--backend ndjson`).

## 3. Bi-Temporal SQL Query Templates

All SQL builders are exported from `@quiescent/graph/bitemporal-sql`:
- `buildAsOfQuery({ table, txTime, validTime, branch, basePath })`
- `buildBranchDiffQuery({ table, baseBranch, headBranch, basePath })`
- `buildCommitDiffQuery({ table, fromSha, toSha, basePath })`
- `buildPointInTimeSubgraphQuery({ rootId, txTime, validTime, branch, basePath })`

### 3.1 DuckDB CLI (`AS OF` Point-in-Time Query)

```sql
SELECT id, type, label, tx_from_sha, valid_from, valid_to
FROM read_parquet('./lake-out/history/nodes_history.parquet')
WHERE branch = 'main'
  AND CAST(tx_from_time AS TIMESTAMP) <= CAST('2026-12-20T00:00:00Z' AS TIMESTAMP)
  AND (tx_to_time IS NULL OR CAST(tx_to_time AS TIMESTAMP) > CAST('2026-12-20T00:00:00Z' AS TIMESTAMP))
  AND CAST(valid_from AS TIMESTAMP) <= CAST('2026-12-20T00:00:00Z' AS TIMESTAMP)
  AND (valid_to IS NULL OR CAST(valid_to AS TIMESTAMP) > CAST('2026-12-20T00:00:00Z' AS TIMESTAMP))
ORDER BY id;
```

### 3.2 DuckDB CLI (Branch Diff Query)

```sql
WITH base_rows AS (
  SELECT * FROM read_parquet('./lake-out/history/nodes_history.parquet')
  WHERE branch = 'main' AND tx_to_sha IS NULL
),
head_rows AS (
  SELECT * FROM read_parquet('./lake-out/history/nodes_history.parquet')
  WHERE branch = 'feat/draft' AND tx_to_sha IS NULL
)
SELECT
  COALESCE(h.id, b.id) AS id,
  CASE
    WHEN b.id IS NULL THEN 'added'
    WHEN h.id IS NULL THEN 'removed'
    ELSE 'modified'
  END AS diff_status,
  b.content_hash AS base_hash,
  h.content_hash AS head_hash
FROM base_rows b
FULL OUTER JOIN head_rows h ON b.id = h.id
WHERE b.id IS NULL OR h.id IS NULL OR b.content_hash <> h.content_hash
ORDER BY id;
```

### 3.3 Rust (`duckdb-rs`)

```rust
use duckdb::{Connection, Result};

fn query_as_of(base_path: &str, tx_time: &str) -> Result<()> {
    let conn = Connection::open_in_memory()?;
    let sql = format!(
        "SELECT id, label, tx_from_sha FROM read_parquet('{base_path}/history/nodes_history.parquet')
         WHERE branch = 'main'
           AND CAST(tx_from_time AS TIMESTAMP) <= CAST('{tx_time}' AS TIMESTAMP)
           AND (tx_to_time IS NULL OR CAST(tx_to_time AS TIMESTAMP) > CAST('{tx_time}' AS TIMESTAMP))
         ORDER BY id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (id, label) = row?;
        println!("{id}: {label}");
    }
    Ok(())
}
```

### 3.4 Browser DuckDB-Wasm (Over Cloudflare R2 or Ocean RustFS)

```ts
import * as duckdb from "@duckdb/duckdb-wasm";
import { buildAsOfQuery } from "@quiescent/graph/bitemporal-sql";

// Point basePath at your R2/Worker URL (e.g. "https://wiki.ncrmro.com")
const sql = buildAsOfQuery({
  table: "nodes",
  txTime: "2026-12-21T12:00:00Z",
  branch: "main",
  basePath: "https://wiki.ncrmro.com",
});

// DuckDB-Wasm issues HTTP Range requests against the Parquet footer & row groups
const result = await conn.query(sql);
console.log(result.toArray().map((r) => r.toJSON()));
```
