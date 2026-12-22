# Quiescent Release Speed Benchmarks

- **Synthetic Wiki**: `benchmarks/synthetic-wiki/` (146 nodes, 583 edges)
- **Iterations**: 50 warm iterations per operation (5 warmup)
- **Runtime**: Node v24.22.2 / go version go1.26.5 linux/amd64 (linux/x64)
- **Recorded At**: 2026-12-22T22:37:45.988Z

| Operation | Iterations | p50 (ms) | p95 (ms) | Mean (ms) | Throughput (ops/s) |
| --- | ---: | ---: | ---: | ---: | ---: |
| @quiescent/graph: scanWiki | 50 | 4.245 | 5.604 | 4.400 | 227.3 |
| @quiescent/graph: queryGraph (2-hop BFS) | 50 | 0.178 | 0.273 | 0.194 | 5143.6 |
| @quiescent/graph: searchGraph (lexical BM25) | 50 | 1.370 | 1.570 | 1.380 | 724.8 |
| @quiescent/graph: searchGraph (hybrid RRF) | 50 | 4.432 | 6.238 | 4.608 | 217.0 |
| clients/go: qgraph-go -validate-only | 50 | 13.221 | 13.963 | 13.215 | 75.7 |
| @quiescent/agent-routes: handleWikiRequest (.md public) | 50 | 0.071 | 0.167 | 0.088 | 11369.8 |
| @quiescent/agent-routes: handleWikiRequest (agent-402 challenge) | 50 | 0.073 | 0.112 | 0.080 | 12537.3 |
| @quiescent/agent-routes: handleWikiRequest (private 404) | 50 | 0.050 | 0.072 | 0.053 | 18988.7 |
| @quiescent/agent-routes: handleIndexRequest (/index.json) | 50 | 0.298 | 0.465 | 0.328 | 3050.7 |
| @quiescent/connectors: resolveConnectorUri (5 URI forms) | 50 | 0.012 | 0.015 | 0.012 | 81962.6 |
| @quiescent/connectors: mergeGraphs (146 wiki + 50 connector) | 50 | 0.087 | 0.160 | 0.102 | 9766.8 |
| @quiescent/connectors: validateJsonSchema (oneOf + discriminator) | 50 | 0.009 | 0.016 | 0.010 | 102057.3 |
| @quiescent/connectors: renderStructuredMarkdown | 50 | 0.005 | 0.007 | 0.005 | 198329.3 |
| @quiescent/agent-routes: handleLiveSearchRequest (wiki + mock connector) | 50 | 1.444 | 2.216 | 1.573 | 635.8 |
| @quiescent/agent-routes: handleConnectorWriteRequest (auth + schema + exec) | 50 | 0.103 | 0.165 | 0.109 | 9175.7 |
