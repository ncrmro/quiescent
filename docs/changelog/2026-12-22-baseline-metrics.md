# 2026-12-22 — Quiescent Baseline Metrics (Release Speed, 4B/14B Recall Eval & Live Connector E2E)

## Summary

Baseline performance, recall, and end-to-end verification metrics for `ncrmro/quiescent` following the introduction of:
- Cross-org & multi-forge connector URI linking (`fj://`, custom connector scheme aliases, and bare `<org>/<repo>#123` via `Organization` frontmatter `git_forges`) across `@quiescent/connectors`, `@quiescent/graph`, and `@quiescent/wiki`
- Live connector + wiki graph search API (`/api/search/live`) authenticated via PKCE Bearer token or API token (`@quiescent/agent-routes/live-search`, `@quiescent/server`, `@quiescent/connectors`)
- Local Forgejo 17.0.2 Compose + Quiescent wiki example stack (`examples/forgejo-wiki/`) verified with the simplified native Playwright evidence stack.

---

## 1. Wiki Release Speed Benchmarks

Source: [`benchmarks/results/latest.md`](../../benchmarks/results/latest.md) / [`benchmarks/results/latest.json`](../../benchmarks/results/latest.json)  
Corpus: `benchmarks/synthetic-wiki/` (**146 nodes**, **583 edges**) · 50 warm iterations (5 warmup) · Node `v24.22.2` / Go `1.26.5` (`linux/amd64`) · Recorded `2026-12-21T18:40:20.358Z`.

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
|---|---:|---:|---:|---:|---:|
| `@quiescent/graph`: `scanWiki` | 50 | 4.977 | 7.182 | 5.323 | 187.9 |
| `@quiescent/graph`: `queryGraph` (2-hop BFS) | 50 | 0.245 | 0.391 | 0.264 | 3,790.5 |
| `@quiescent/graph`: `searchGraph` (lexical BM25) | 50 | 1.742 | 2.646 | 1.914 | 522.5 |
| `@quiescent/graph`: `searchGraph` (hybrid RRF) | 50 | 4.633 | 7.026 | 4.931 | 202.8 |
| `clients/go`: `qgraph-go -validate-only` | 50 | 14.990 | 26.860 | 15.935 | 62.8 |
| `@quiescent/agent-routes`: `handleWikiRequest` (`.md` public) | 50 | 0.084 | 0.142 | 0.094 | 10,582.8 |
| `@quiescent/agent-routes`: `handleWikiRequest` (`agent-402` challenge) | 50 | 0.102 | 0.154 | 0.108 | 9,273.3 |
| `@quiescent/agent-routes`: `handleWikiRequest` (private `404`) | 50 | 0.056 | 0.100 | 0.063 | 15,956.0 |
| `@quiescent/agent-routes`: `handleIndexRequest` (`/index.json`) | 50 | 0.380 | 0.466 | 0.418 | 2,389.7 |

---

## 2. Self-Hosted 4B / 14B Model Recall & Speed-to-Recall Eval

Source: [`benchmarks/model-recall-eval/report.md`](../../benchmarks/model-recall-eval/report.md) / [`benchmarks/model-recall-eval/results.json`](../../benchmarks/model-recall-eval/results.json)  
Corpus: 100% synthetic, zero-PII 120-node wiki fixture (**120 nodes**, **181 edges**, 104 Markdown files, 43,418 chars, `scanWiki` = `16.9 ms`) · 8 multi-hop & needle-in-a-haystack questions · Recorded `2026-12-21T18:50:35.352Z`.

- **Arm A (`no-search-baseline`)**: Truncated raw Markdown dump (`12,000` chars; `18/104` files).
- **Arm B (`quiescent-search-endpoint`)**: Live `@quiescent/graph` retrieval (`searchGraph` top-5 hybrid BM25 + hash-embedding RRF + 2-hop `queryGraph` neighborhood; avg `2,328` chars). End-to-end Arm B latency includes graph search + traversal time.

| Self-Hosted Model | Arm A Recall | Arm B Recall | Recall Delta | Arm A p50 / p95 | Arm B p50 / p95 (incl. graph) | Speedup (p50) | Prompt Reduction (Arm A → Arm B) |
|---|---:|---:|---:|---:|---:|---:|---|
| `personal/workstation/qwen3-4b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 1066.3 ms / 1379.4 ms | 466.1 ms / 489.8 ms *(graph: 6.6 ms)* | **2.3×** | 3,223 → 768 tok (**-76.2%**) |
| `personal/workstation/nemotron-3-nano-4b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 1159.6 ms / 1326.3 ms | 607.4 ms / 679.6 ms *(graph: 6.5 ms)* | **1.9×** | 3,310 → 810 tok (**-75.5%**) |
| `personal/workstation/qwen3-14b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 2311.3 ms / 3091.7 ms | 1020.3 ms / 1243.3 ms *(graph: 8.7 ms)* | **2.3×** | 3,222 → 767 tok (**-76.2%**) |
| `personal/spark-cluster-0/GLM-5.3-Flash-EXL3` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 11589.6 ms / 27577.8 ms | 1555.8 ms / 10458.4 ms *(graph: 6.2 ms)* | **7.4×** | 2,980 → 713 tok (**-76.1%**) |

---

## 3. Live Connector Search & `examples/forgejo-wiki/` E2E Verification Metrics

Measured locally on `2026-12-22` against real Forgejo `17.0.2` (SQLite3, Docker/Podman Compose on `127.0.0.1:3100`) seeded with two organizations (`acme`, `partner-labs`), 3 repositories, `partner-labs/wiki/Architecture.md`, and 3 open issues.

### Local Forgejo Compose Bootstrap (`examples/forgejo-wiki/bootstrap.sh`)

| Run Mode | `composeUp` | `forgejoReady` | `adminUser` | `token` | `seed` | Total |
|---|---:|---:|---:|---:|---:|---:|
| Cold start (first init + org/repo/issue seed) | — | — | — | — | — | **4,144 ms** |
| Warm idempotent re-run (`bootstrap-timings.json`) | 225 ms | 36 ms | 229 ms | 42 ms | 198 ms | **757 ms** |

### Live Connector Search API (`GET /api/search/live?q=optical`, PKCE Bearer Auth)

Measured over 10 warm iterations (2 warmup) hitting both `@quiescent/graph` lexical BM25 and the live local Forgejo REST API (`/api/v1/repos/issues/search` + `/api/v1/repos/search`):

| Component | p50 (ms) | p95 (ms) | Mean (ms) |
|---|---:|---:|---:|
| End-to-end `/api/search/live` (`timingMs.total`) | **6.81** | **7.66** | 6.63 |
| Local wiki graph (`timingMs.wiki`) | **0.24** | **0.61** | 0.27 |
| Live Forgejo connector (`timingMs.connectors.forgejo`) | **6.41** | **7.00** | 6.30 |

### Native Playwright E2E Suite (`E2E_EVIDENCE=1`)

Runner: Playwright `1.59.1` (Nix Chromium + native `video: "on"`, `trace: "on"`, `screenshot: "on"`, `testInfo.attach()`, `html` + `json` reporters into `examples/forgejo-wiki/e2e/evidence/latest/`).

| Spec / Step | Status | Duration (ms) | Evidence Attached |
|---|---|---:|---|
| **Spec 1**: Open Forgejo issues in sidebar + inline embed & cross-org URI resolution | ✅ PASS | **798** | `01-orbital-greenhouse-sidebar-and-embed` PNG, `video.webm`, `trace.zip` |
| ↳ `wiki.load-project-page` | ✅ | 80 | |
| ↳ `uri.verify-cross-org-links` (`fj://`, `fj-partner://`, Markdown link, bare `org/repo#num`) | ✅ | 55 | |
| ↳ `ui.verify-inline-issues-embed` (`partner-labs/telemetry` open issues) | ✅ | 13 | |
| ↳ `ui.verify-graph-driven-sidebar` (graph issues, external note, local neighbors) | ✅ | 19 | |
| **Spec 2**: Fail-closed auth + live Forgejo/wiki search (API token & PKCE S256 Bearer) | ✅ PASS | **678** | `02-live-search-pkce-results` PNG, `video.webm`, `trace.zip` |
| ↳ `auth.reject-unauthenticated-live-search` (`401` + `private, no-store`) | ✅ | 36 | |
| ↳ `auth.api-token-live-search` (`200` wiki + live Forgejo hits) | ✅ | 21 | |
| ↳ `auth.pkce-s256-mint-and-live-search` (RFC 7636 S256 token + `200` live search) | ✅ | 26 | |
| ↳ `boundary.upstream-tier-blocks-live-search` (`403` fail-closed) | ✅ | 14 | |
| ↳ `ui.interactive-live-search-panel` (live UI query with PKCE Bearer token) | ✅ | 300 | |
| **Suite Total (`results.json`)** | **2/2 PASS** | **2,437** | `report/index.html`, `results.json` |

### Repository Unit, Coverage, Lint & Benchmark Verification

- `pnpm run lint` (Biome 2.6.11): ✅ **0 errors** across 114 files (~30 ms), with `noExcessiveCognitiveComplexity` (`maxAllowedComplexity: 15`) active as warnings to surface hotspots without formatting churn.
- `pnpm run build`: ✅ All 8 workspace packages + `@quiescent/web` Astro SSR build
- `pnpm run typecheck`: ✅ 0 errors, 0 warnings across 12 workspace projects (`tsc` + `astro check`)
- `pnpm run test` (Vitest): ✅ 8 test files, **48/48** tests passed
- `pnpm run test:node` (`node:test`): ✅ 15 suites, **74/74** tests passed
- `pnpm run coverage` (Option A — Vitest V8 + Node 24 native `--experimental-test-coverage`):
  - Vitest TS packages (`git`, `server`, `editor`, `wiki`): **65.94% lines** (floor 64%) | **80.11% branches** (floor 78%) | **80.00% funcs**
  - Node ESM packages (`graph`, `agent-routes`, `auth-pkce`, `connectors`): **88.40% lines** (floor 86%) | **65.05% branches** (floor 63%) | **90.82% funcs**

---

## 4. Connector, Schema Write & Live Search Microbenchmarks (`pnpm run bench:release && pnpm run bench:check`)

Baseline committed to [`benchmarks/results/baseline.json`](../../benchmarks/results/baseline.json) (50 warm iterations, 5 warmup, Node `v24.22.2`). Regression gate (`pnpm run bench:check`) fails if any operation regresses by **> 2.0× AND > +1.0 ms** on p50.

| Operation | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
|---|---:|---:|---:|---:|
| `@quiescent/connectors`: `resolveConnectorUri` (5 URI forms) | 0.012 | 0.013 | 0.012 | 84,971.2 |
| `@quiescent/connectors`: `mergeGraphs` (146 wiki + 50 connector) | 0.086 | 0.239 | 0.120 | 8,325.7 |
| `@quiescent/connectors`: `validateJsonSchema` (`oneOf` + discriminator) | 0.009 | 0.016 | 0.009 | 105,545.1 |
| `@quiescent/connectors`: `renderStructuredMarkdown` | 0.005 | 0.007 | 0.008 | 118,255.9 |
| `@quiescent/agent-routes`: `handleLiveSearchRequest` (wiki + mock connector) | 1.412 | 1.729 | 1.491 | 670.9 |
| `@quiescent/agent-routes`: `handleConnectorWriteRequest` (auth + schema + exec) | 0.106 | 0.165 | 0.110 | 9,050.8 |

---

## 5. Multi-Connector Media Stack (`examples/media-connectors/`) E2E Verification

Measured against real local Immich (`v4.0.1` + Postgres + Valkey on `:2383`), Jellyfin (`10.10.7` on `:8196`), and Forgejo (`17.0.2` on `:3100`):

- **Spec 1**: Fail-closed anonymous `401` on `/home/home` & thumbnail proxy + authenticated Immich `"home" + "plants"` gallery & Jellyfin Movie/Album of the Day — ✅ PASS (**441 ms**)
- **Spec 2**: Unified `/api/search/live` across Immich + Jellyfin + Forgejo + schema-validated `immich.create-album` (`422` invalid / `201` valid) — ✅ PASS (**56 ms**)
- **Suite Total**: **2/2 PASS** (**1.3 s** with native Playwright evidence capture, `trace: "off"` on credential-bearing specs).
