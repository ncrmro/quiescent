# Quiescent Release Speed Benchmarks

- **Synthetic Wiki**: `benchmarks/synthetic-wiki/` (146 nodes, 583 edges)
- **Iterations**: 50 warm iterations per operation (5 warmup)
- **Runtime**: Node v24.22.2 / go version go1.26.5 linux/amd64 (linux/x64)
- **Recorded At**: 2026-12-22T23:45:56.727Z

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| @quiescent/graph: scanWiki | 50 | 4.054 | 5.641 | 4.208 | 237.7 |
| @quiescent/graph: queryGraph (2-hop BFS) | 50 | 0.185 | 0.526 | 0.224 | 4465.7 |
| @quiescent/graph: searchGraph (lexical BM25) | 50 | 1.369 | 2.396 | 1.450 | 689.5 |
| @quiescent/graph: searchGraph (hybrid RRF) | 50 | 4.351 | 4.530 | 4.394 | 227.6 |
| clients/go: qgraph-go -validate-only | 50 | 12.871 | 13.724 | 12.833 | 77.9 |
| @quiescent/agent-routes: handleWikiRequest (.md public) | 50 | 0.061 | 0.151 | 0.071 | 14046.8 |
| @quiescent/agent-routes: handleWikiRequest (agent-402 challenge) | 50 | 0.071 | 0.107 | 0.075 | 13257.2 |
| @quiescent/agent-routes: handleWikiRequest (private 404) | 50 | 0.046 | 0.066 | 0.050 | 20132.2 |
| @quiescent/agent-routes: handleIndexRequest (/index.json) | 50 | 0.271 | 0.370 | 0.303 | 3304.3 |
| @quiescent/connectors: resolveConnectorUri (5 URI forms) | 50 | 0.015 | 0.018 | 0.015 | 65218.0 |
| @quiescent/connectors: mergeGraphs (146 wiki + 50 connector) | 50 | 0.086 | 0.118 | 0.094 | 10607.0 |
| @quiescent/connectors: validateJsonSchema (oneOf + discriminator) | 50 | 0.009 | 0.015 | 0.014 | 72184.8 |
| @quiescent/connectors: renderStructuredMarkdown | 50 | 0.005 | 0.007 | 0.005 | 191331.2 |
| @quiescent/agent-routes: handleLiveSearchRequest (wiki + mock connector) | 50 | 1.397 | 1.834 | 1.488 | 672.2 |
| @quiescent/agent-routes: handleConnectorWriteRequest (auth + schema + exec) | 50 | 0.104 | 0.164 | 0.111 | 8976.6 |
