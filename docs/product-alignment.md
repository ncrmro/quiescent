# Quiescent Product Alignment Matrix

This document maps how Quiescent's composable packages and conventions serve every active product in `ncrmro/product` and sibling Ocean platform repositories.

## Quiescent Primitives

| Primitive | Package / Path | Role |
| --- | --- | --- |
| **Ontology Graph & Hybrid Search** | `@quiescent/graph` (`packages/graph`) | Scans Git-backed Markdown + `onto.json` mounts into Draft-07 canonical `Type:slug` nodes/edges, bounded BFS traversal, BM25 + RRF hybrid search, MCP tools |
| **Bi-Temporal Parquet Snapshots** | `qgraph snapshot` (`@quiescent/graph/snapshot`, `@quiescent/graph/bitemporal-sql`) | Emits immutable `snapshots/<sha>/*.parquet`, `refs.parquet`, and SCD Type-2 `history/*.parquet` with Graphiti-style `AS OF` and branch-diff SQL for CLI, Rust, and DuckDB-Wasm |
| **Agent Routes & Vendor-Neutral Policy** | `@quiescent/agent-routes`, `quiescent.policy.json`, `schemas/quiescent.policy.schema.json`, `apps/cloudflare-worker` | `.md` content negotiation, `/index.json`, `/llms.txt`, fail-closed `local` vs `upstream` boundary tiers, `Cache-Control: private, no-store` + `Vary: Accept, Authorization, X-Payment` isolation, x402 HTTP 402 gating |
| **PKCE & Attributed Service Auth** | `@quiescent/auth-pkce` (`packages/auth-pkce`) | Zero-dependency Web Crypto S256 PKCE for Kanidm OIDC, fail-closed Rippling SSO, and `serviceTokenSource` commit attribution (`MissingAuthorEmailError`) |
| **Server-Agnostic Data Connectors** | `@quiescent/connectors` (`packages/connectors`) | Fetch-based typed adapters for Jellyfin, `*arrs` (`arr-mcp`), Forgejo (`X-WEBAUTH-USER` + PKCE + `serviceTokenSource`), and Grafana (`data-lake` read-only datasource queries) |

---

## Product-by-Product Mapping

### 1. `PRD-0010` — KS NAS 2-Bay Photo Backup & Trip Stories Pilot
- **Graph & Markdown publishing (`@quiescent/graph`, `@quiescent/agent-routes`)**: Draft trip stories generated from backed-up photo libraries are stored as Markdown notes with `access: private` frontmatter by default, preventing unauthenticated enumeration (`404`) until the user explicitly promotes a story to `public` or `upstream-ok`.
- **Policy & Edge Serving (`quiescent.policy.json`, `@quiescent/agent-routes/cloudflare`)**: Ensures private draft trip stories always carry `Cache-Control: private, no-store` and never enter shared CDN caches.
- **Bi-temporal snapshots (`qgraph snapshot`)**: Preserves immutable per-commit photo-story drafts so users can diff or roll back story revisions across branches.

### 2. `PRD-0013` — Chronograph (Local-First Personal Timeline Reconstruction)
- **Bi-Temporal Core (`qgraph snapshot`, `@quiescent/graph/bitemporal-sql`)**: Chronograph's central requirement is a durable, self-owned **bi-temporal timeline and knowledge graph** (`tx_from_time`/`tx_to_time` vs `valid_from`/`valid_to`). `qgraph snapshot` directly supplies the Git-native SCD Type-2 Parquet schema and `AS OF` / branch-diff SQL queries runnable in local DuckDB CLI, Rust (`duckdb-rs`), and browser DuckDB-Wasm.
- **Ingestion Connectors (`@quiescent/connectors`)**: Projects personal media playback (Jellyfin), Forgejo activity, and `data-lake` metrics (Grafana/Quack) into canonical `Type:slug` graph nodes with provenance.

### 3. `PRD-0011` — Keystone Resident Agents (`luce`, `vega`, `drago`)
- **Governance & Boundaries (`quiescent.policy.json`, `@quiescent/agent-routes/policy`)**: Resident agents operate under explicit `local` vs `upstream` boundary tiers (`evaluateBoundaryPolicy`), ensuring upstream/external agents can only read `upstream-ok` allowlisted routes while local residents retain bounded search and raw Markdown access.
- **Identity & Attribution (`@quiescent/auth-pkce`)**: Kanidm PKCE + `serviceTokenSource` guarantees every agent-assisted commit is attributed cleanly (fail-closed on missing email) and never leaks static tokens into browser bundles.
- **Read-Only Tooling (`@quiescent/connectors`)**: Agents query Forgejo issues/PRs, Grafana panels, and media stacks through uniform Fetch-based connectors without direct cluster or database credentials.

### 4. `PRD-0012` — Keystone Fleet OS
- **Vendor-Neutral Deployment Matrix (`quiescent.policy.json`, `docs/cloudflare-x402.md`)**: One policy schema governs Fleet OS appliances (local CLI / DuckDB), Ocean k3s + Envoy Gateway clusters, Astro/Next.js apps, and Cloudflare Workers without rewriting access rules per runtime.
- **Immutable Auditability (`qgraph snapshot`)**: Fleet state and ontology graphs snapshotted by Git commit SHA provide deterministic rollback and branch-diff inspection across OCI-reconciled services.

### 5. `PRD-0016` — KS Foundry (Split-Privilege Foundry DAG over Forgejo & Actions)
- **Split-Privilege Forgejo Access (`@quiescent/connectors/forgejo`, `@quiescent/auth-pkce`)**: Aligns with Ocean Envoy's `X-WEBAUTH-USER` and Kanidm PKCE browser sessions for reads, while isolating writes through `serviceTokenSource` with mandatory `Co-authored-by` attribution.
- **Mounted Entity Federation (`@quiescent/graph`)**: `onto.json` mounts (`RQ`, `PRD`, `WK`, `EV`, `MKT`) stitch cross-repository Foundry DAG artifacts into a single searchable graph and bi-temporal Parquet history.

### 6. `PRD-0017` — Managed Local-First Smart Home & Living-Environment Service
- **Local-First, Cloud-Optional (`quiescent.policy.json`, `@quiescent/connectors`)**: Runs entirely on the homeowner's local tier (`local` boundary, local DuckDB Parquet snapshots, local Jellyfin/Grafana connectors) with zero vendor-cloud lock-in, while allowing optional remote access through Kanidm PKCE + fail-closed `upstream` policy.

### 7. `ncrmro/data-lake` (DuckLakes, TLS Quack & Grafana)
- **ETL-Only Resident Pattern (`@quiescent/connectors/grafana`)**: Agents and UIs query published DuckLake measures through Grafana's `/api/ds/query` endpoint rather than holding raw Postgres/RustFS/Quack TLS credentials.
- **Shared Parquet/DuckDB Convention (`qgraph snapshot`)**: Wiki/ontology snapshots land in the same Apache Parquet format and DuckDB query ecosystem used by `data-lake-<owner>` RustFS buckets.

### 8. `ncrmro/arr-mcp` (Sonarr, Radarr, Lidarr, Prowlarr, Jellyfin)
- **Typed Media Connectors (`@quiescent/connectors/arr`, `@quiescent/connectors/jellyfin`)**: Provides lightweight, browser/Worker/Node-portable TypeScript/ESM clients mirroring `arr-mcp`'s `diagnose_media` correlation (catalog + queue) and Jellyfin favourites/playback state, projecting media items directly into Quiescent graph nodes.

### 9. `wiki.ncrmro.com` (`ks-config/k8s-cluster/apps/wiki`)
- **Policy Parity (`quiescent.policy.json`, `docs/cloudflare-x402.md`)**: Codifies the exact dual defense-in-depth conventions already proven in `envoy-edge.lua` and `worker/worker.mjs` (fail-closed `upstream` default tier, `allowlistRoutes`, `private, no-store` cache isolation, and PKCE zero-token static SPA) into a portable Draft-07 schema reusable on Cloudflare Workers and SSR frameworks.

---

## Private-First Connector Lifecycle (`ks-config` -> `ncrmro/quiescent`)

Quiescent enforces a **private-first, fail-closed** lifecycle for every new datasource connector so personal or home-lab integrations can be authored privately in `ks-config` and promoted upstream to `ncrmro/quiescent` later with zero schema or runtime changes:

1. **Incubate privately in `ks-config`**: Implement the connector against the `@quiescent/connectors` plugin contract (`{ name, source, defaultBoundary: "local-only", visibility: "private", toGraph }`) and register it with `createConnectorRegistry()`. Every node emitted via `toConnectorGraphNode()` defaults to `properties.source = connector` and `properties.data_boundary = "local-only"`.
2. **Merge & filter locally**: `mergeGraphs(baseGraph, projections)` deduplicates nodes/edges across wiki notes and registered connectors while preserving each connector's `source` and `data_boundary`. Cross-datasource queries use the uniform `{ sources, types, edgeTypes }` filter contract across `searchGraph()`, `queryGraph()`, bi-temporal SQL (`buildAsOfQuery`, `buildPointInTimeSubgraphQuery`), and `/api/search`.
3. **Fail-closed boundary enforcement**: `quiescent.policy.json` restricts `upstream` tiers via `allowSources` (default `["wiki"]`) while `local` tiers default to `["*"]`. Private `ks-config` connectors never leak across `upstream` boundaries unless explicitly promoted and allowlisted.
4. **Promote to `ncrmro/quiescent`**: Once hardened and anonymized, move the connector module into `packages/connectors/src/` and flip `visibility` from `"private"` to `"public"`—no graph schema, search, SQL, or policy runtime changes are required.
