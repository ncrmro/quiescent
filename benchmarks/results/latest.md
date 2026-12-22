# Quiescent Release Speed Benchmarks

- **Synthetic Wiki**: `benchmarks/synthetic-wiki/` (146 nodes, 583 edges)
- **Iterations**: 50 warm iterations per operation (5 warmup)
- **Runtime**: Node v24.22.2 / go version go1.26.5 linux/amd64 (linux/x64)
- **Recorded At**: 2026-12-22T23:52:52.319Z

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| @quiescent/graph: scanWiki | 50 | 4.074 | 5.166 | 4.225 | 236.7 |
| @quiescent/graph: queryGraph (2-hop BFS) | 50 | 0.184 | 0.380 | 0.212 | 4726.9 |
| @quiescent/graph: searchGraph (lexical BM25) | 50 | 1.459 | 1.997 | 1.500 | 666.9 |
| @quiescent/graph: searchGraph (hybrid RRF) | 50 | 4.394 | 5.608 | 4.625 | 216.2 |
| clients/go: qgraph-go -validate-only | 50 | 13.350 | 14.288 | 13.376 | 74.8 |
| @quiescent/agent-routes: handleWikiRequest (.md public) | 50 | 0.062 | 0.164 | 0.075 | 13276.0 |
| @quiescent/agent-routes: handleWikiRequest (agent-402 challenge) | 50 | 0.074 | 0.110 | 0.080 | 12577.9 |
| @quiescent/agent-routes: handleWikiRequest (private 404) | 50 | 0.045 | 0.067 | 0.050 | 20077.4 |
| @quiescent/agent-routes: handleIndexRequest (/index.json) | 50 | 0.261 | 0.422 | 0.299 | 3345.5 |
| @quiescent/connectors: resolveConnectorUri (5 URI forms) | 50 | 0.012 | 0.016 | 0.012 | 82249.6 |
| @quiescent/connectors: mergeGraphs (146 wiki + 50 connector) | 50 | 0.089 | 0.128 | 0.102 | 9846.6 |
| @quiescent/connectors: validateJsonSchema (oneOf + discriminator) | 50 | 0.009 | 0.012 | 0.009 | 107776.7 |
| @quiescent/connectors: renderStructuredMarkdown | 50 | 0.005 | 0.006 | 0.005 | 195498.1 |
| @quiescent/agent-routes: handleLiveSearchRequest (wiki + mock connector) | 50 | 1.408 | 1.651 | 1.478 | 676.8 |
| @quiescent/agent-routes: handleConnectorWriteRequest (auth + schema + exec) | 50 | 0.107 | 0.160 | 0.115 | 8669.1 |
