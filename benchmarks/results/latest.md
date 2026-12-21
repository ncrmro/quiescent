# Quiescent Release Speed Benchmarks

- **Synthetic Wiki**: `benchmarks/synthetic-wiki/` (146 nodes, 583 edges)
- **Iterations**: 50 warm iterations per operation (5 warmup)
- **Runtime**: Node v24.22.2 / go version go1.26.5 linux/amd64 (linux/x64)
- **Recorded At**: 2026-12-21T18:40:20.358Z

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| @quiescent/graph: scanWiki | 50 | 4.977 | 7.182 | 5.323 | 187.9 |
| @quiescent/graph: queryGraph (2-hop BFS) | 50 | 0.245 | 0.391 | 0.264 | 3790.5 |
| @quiescent/graph: searchGraph (lexical BM25) | 50 | 1.742 | 2.646 | 1.914 | 522.5 |
| @quiescent/graph: searchGraph (hybrid RRF) | 50 | 4.633 | 7.026 | 4.931 | 202.8 |
| clients/go: qgraph-go -validate-only | 50 | 14.990 | 26.860 | 15.935 | 62.8 |
| @quiescent/agent-routes: handleWikiRequest (.md public) | 50 | 0.084 | 0.142 | 0.094 | 10582.8 |
| @quiescent/agent-routes: handleWikiRequest (agent-402 challenge) | 50 | 0.102 | 0.154 | 0.108 | 9273.3 |
| @quiescent/agent-routes: handleWikiRequest (private 404) | 50 | 0.056 | 0.100 | 0.063 | 15956.0 |
| @quiescent/agent-routes: handleIndexRequest (/index.json) | 50 | 0.380 | 0.466 | 0.418 | 2389.7 |
