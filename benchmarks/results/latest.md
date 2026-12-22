# Quiescent Release Speed Benchmarks

- **Synthetic Wiki**: `benchmarks/synthetic-wiki/` (146 nodes, 583 edges)
- **Iterations**: 50 warm iterations per operation (5 warmup)
- **Runtime**: Node v24.22.2 / go version go1.26.5 linux/amd64 (linux/x64)
- **Recorded At**: 2026-12-22T22:41:38.769Z

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| @quiescent/graph: scanWiki | 50 | 4.233 | 6.066 | 4.469 | 223.8 |
| @quiescent/graph: queryGraph (2-hop BFS) | 50 | 0.173 | 0.260 | 0.191 | 5235.3 |
| @quiescent/graph: searchGraph (lexical BM25) | 50 | 1.353 | 1.545 | 1.341 | 745.9 |
| @quiescent/graph: searchGraph (hybrid RRF) | 50 | 4.379 | 6.749 | 4.621 | 216.4 |
| clients/go: qgraph-go -validate-only | 50 | 13.289 | 14.932 | 13.450 | 74.4 |
| @quiescent/agent-routes: handleWikiRequest (.md public) | 50 | 0.069 | 0.143 | 0.081 | 12421.8 |
| @quiescent/agent-routes: handleWikiRequest (agent-402 challenge) | 50 | 0.082 | 0.121 | 0.086 | 11600.9 |
| @quiescent/agent-routes: handleWikiRequest (private 404) | 50 | 0.057 | 0.079 | 0.061 | 16477.2 |
| @quiescent/agent-routes: handleIndexRequest (/index.json) | 50 | 0.281 | 0.498 | 0.319 | 3131.7 |
| @quiescent/connectors: resolveConnectorUri (5 URI forms) | 50 | 0.012 | 0.015 | 0.012 | 81732.6 |
| @quiescent/connectors: mergeGraphs (146 wiki + 50 connector) | 50 | 0.086 | 0.137 | 0.098 | 10237.7 |
| @quiescent/connectors: validateJsonSchema (oneOf + discriminator) | 50 | 0.009 | 0.013 | 0.010 | 104585.7 |
| @quiescent/connectors: renderStructuredMarkdown | 50 | 0.005 | 0.006 | 0.005 | 197153.1 |
| @quiescent/agent-routes: handleLiveSearchRequest (wiki + mock connector) | 50 | 1.444 | 1.817 | 1.529 | 654.0 |
| @quiescent/agent-routes: handleConnectorWriteRequest (auth + schema + exec) | 50 | 0.107 | 0.174 | 0.117 | 8570.4 |
