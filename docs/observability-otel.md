# Continuous Observability with OpenTelemetry, Prometheus/Mimir, Loki, and Grafana

This guide describes a **deployment-agnostic** way to continuously measure Quiescent — or any repository hosted in Forgejo — over time using **OpenTelemetry (OTLP)**, **Prometheus or Grafana Mimir** (metrics), **Grafana Loki** (structured logs & run artifacts), and **Grafana** (dashboards & alerts), backed by S3-compatible object storage (such as RustFS, MinIO, or R2).

---

## 1. Architecture Overview

```text
  ┌──────────────────────────────────────────────────────────┐
  │ Any Forgejo Repository (CI on push / PR / nightly cron)  │
  │  • pnpm run lint          -> Biome errors + complexity   │
  │  • pnpm run coverage      -> coverage/summary.json       │
  │  • pnpm run bench:release -> benchmarks/results/latest   │
  │  • pnpm run bench:check   -> regression pass/fail        │
  └──────────────────────────┬───────────────────────────────┘
                             │ OTLP/HTTP JSON
                             │ (/v1/metrics, /v1/logs)
                             ▼
  ┌──────────────────────────────────────────────────────────┐
  │ OpenTelemetry Collector / Grafana Alloy                  │
  │  • Validates auth header / tenant                        │
  │  • Drops high-cardinality metric labels                  │
  │  • Routes metrics -> Prometheus / Mimir (S3 / RustFS)    │
  │  • Routes logs    -> Loki               (S3 / RustFS)    │
  └──────────────┬───────────────────────────┬───────────────┘
                 ▼                           ▼
      ┌───────────────────┐       ┌───────────────────┐
      │ Prometheus / Mimir│       │   Grafana Loki    │
      │ (time-series)     │       │ (commit_sha, run  │
      └─────────┬─────────┘       │  diffs, E2E JSON) │
                │                 └─────────┬─────────┘
                └─────────────┬─────────────┘
                              ▼
                  ┌───────────────────────┐
                  │   Grafana Dashboards  │
                  │   & Alert Rules       │
                  └───────────────────────┘
```

**Why split Metrics vs. Logs?**
- **Prometheus / Mimir** stores low-cardinality numeric series (`repo`, `branch`, `operation`, `suite`) for fast trend graphs and threshold alerts over months/years.
- **Loki** stores high-cardinality per-run JSON events (`commit_sha`, `pr_number`, `run_id`, failing benchmark names, Biome complexity hotspots, Playwright E2E step durations) so you can click a spike on a Grafana graph and immediately inspect the exact commit and diff.

---

## 2. Metric & Log Schema

### Low-Cardinality Prometheus / Mimir Metrics

Never attach `commit_sha`, `run_id`, or `pr_number` as Prometheus labels (those cause series explosion). Keep metric labels strictly bounded:

| Metric Name | Type | Labels | Source |
| --- | --- | --- | --- |
| `quiescent_bench_p50_ms` | Gauge | `repo`, `branch`, `operation` | `benchmarks/results/latest.json` |
| `quiescent_bench_p95_ms` | Gauge | `repo`, `branch`, `operation` | `benchmarks/results/latest.json` |
| `quiescent_bench_ops_per_sec` | Gauge | `repo`, `branch`, `operation` | `benchmarks/results/latest.json` |
| `quiescent_bench_regression_fail` | Gauge (`0`/`1`) | `repo`, `branch` | `pnpm run bench:check` |
| `quiescent_coverage_lines_pct` | Gauge | `repo`, `branch`, `suite` (`vitest`/`node`) | `coverage/summary.json` |
| `quiescent_coverage_branches_pct` | Gauge | `repo`, `branch`, `suite` (`vitest`/`node`) | `coverage/summary.json` |
| `quiescent_lint_errors` | Gauge | `repo`, `branch` | `pnpm run lint` |
| `quiescent_lint_complexity_warnings` | Gauge | `repo`, `branch` | `biome lint --only=complexity/noExcessiveCognitiveComplexity` |
| `quiescent_http_request_duration_ms` | Histogram | `service`, `route`, `status_class` | Runtime wiki / agent-routes |
| `quiescent_connector_query_duration_ms` | Histogram | `service`, `connector`, `operation`, `outcome` | Runtime connectors (`forgejo`, `immich`, `jellyfin`) |
| `quiescent_auth_decisions_total` | Counter | `service`, `method`, `outcome` | `createBearerTokenAuthAdapter` (`allow`, `401`, `403`) |

### Structured Loki Log Event (One JSON Line per CI Run)

Emit one compact JSON log record per CI run to OTLP `/v1/logs` (or Loki Push API) with stream labels `{service_name="quiescent-ci", repo="<owner>/<repo>", branch="<branch>"}`:

```json
{
  "event": "ci.metrics.summary",
  "repo": "org/quiescent",
  "branch": "main",
  "commit_sha": "a1b2c3d4",
  "run_id": "4821",
  "regression_failed": false,
  "coverage": {
    "vitest": { "lines": 65.94, "branches": 80.11 },
    "node": { "lines": 88.40, "branches": 65.05 }
  },
  "lint": { "errors": 0, "complexity_warnings": 56 },
  "bench_p50_ms": {
    "scanWiki": 4.08,
    "searchGraph_hybrid": 4.37,
    "resolveConnectorUri": 0.012,
    "handleLiveSearchRequest": 1.41
  }
}
```

---

## 3. Continuous Collection in Any Forgejo Repository

Add a reusable Forgejo Actions workflow (e.g. `.forgejo/workflows/metrics.yml`) to any repository. Configure two repository/org secrets in Forgejo:
- `OTEL_EXPORTER_OTLP_ENDPOINT` — e.g. `https://otlp.internal.example.com` (OTel Collector or Grafana Alloy OTLP/HTTP receiver)
- `OTEL_EXPORTER_OTLP_TOKEN` — optional bearer token if your collector is authenticated

```yaml
name: Continuous Metrics (OTel)

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: "0 6 * * *" # nightly drift check

jobs:
  measure:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Install & build
        run: |
          pnpm install --frozen-lockfile
          pnpm run build

      - name: Lint, coverage & benchmarks
        run: |
          pnpm run lint
          pnpm run coverage
          pnpm run bench:release
          pnpm run bench:check

      - name: Publish metrics & run log via OTLP/HTTP
        if: ${{ always() && secrets.OTEL_EXPORTER_OTLP_ENDPOINT != '' }}
        env:
          OTEL_EXPORTER_OTLP_ENDPOINT: ${{ secrets.OTEL_EXPORTER_OTLP_ENDPOINT }}
          OTEL_EXPORTER_OTLP_TOKEN: ${{ secrets.OTEL_EXPORTER_OTLP_TOKEN }}
          FORGEJO_REPO: ${{ github.repository }}
          FORGEJO_BRANCH: ${{ github.ref_name }}
          FORGEJO_SHA: ${{ github.sha }}
          FORGEJO_RUN_ID: ${{ github.run_id }}
        run: |
          node -e '
            import fs from "node:fs";
            const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/+$/, "");
            const headers = {
              "Content-Type": "application/json",
              ...(process.env.OTEL_EXPORTER_OTLP_TOKEN
                ? { Authorization: `Bearer ${process.env.OTEL_EXPORTER_OTLP_TOKEN}` }
                : {}),
            };
            const nowNs = String(BigInt(Date.now()) * 1_000_000n);
            const baseAttrs = [
              { key: "repo", value: { stringValue: process.env.FORGEJO_REPO } },
              { key: "branch", value: { stringValue: process.env.FORGEJO_BRANCH } },
            ];

            const metrics = [];
            const gauge = (name, val, extra = []) => ({
              name,
              gauge: { dataPoints: [{ timeUnixNano: nowNs, asDouble: Number(val), attributes: [...baseAttrs, ...extra] }] },
            });

            if (fs.existsSync("benchmarks/results/latest.json")) {
              const bench = JSON.parse(fs.readFileSync("benchmarks/results/latest.json", "utf8"));
              for (const r of bench.results || []) {
                const op = [{ key: "operation", value: { stringValue: r.name } }];
                metrics.push(gauge("quiescent_bench_p50_ms", r.p50_ms, op));
                metrics.push(gauge("quiescent_bench_p95_ms", r.p95_ms, op));
                metrics.push(gauge("quiescent_bench_ops_per_sec", r.ops_per_sec, op));
              }
            }
            if (fs.existsSync("coverage/summary.json")) {
              const cov = JSON.parse(fs.readFileSync("coverage/summary.json", "utf8"));
              for (const suite of ["vitest", "node"]) {
                if (!cov[suite]) continue;
                const sAttr = [{ key: "suite", value: { stringValue: suite } }];
                metrics.push(gauge("quiescent_coverage_lines_pct", cov[suite].lines, sAttr));
                metrics.push(gauge("quiescent_coverage_branches_pct", cov[suite].branches, sAttr));
              }
            }

            const metricRes = await fetch(`${endpoint}/v1/metrics`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                resourceMetrics: [{
                  resource: { attributes: [{ key: "service.name", value: { stringValue: "quiescent-ci" } }] },
                  scopeMetrics: [{ scope: { name: "quiescent.ci" }, metrics }],
                }],
              }),
            });
            if (!metricRes.ok) throw new Error(`OTLP metrics push failed: ${metricRes.status}`);

            const logBody = JSON.stringify({
              event: "ci.metrics.summary",
              repo: process.env.FORGEJO_REPO,
              branch: process.env.FORGEJO_BRANCH,
              commit_sha: process.env.FORGEJO_SHA,
              run_id: process.env.FORGEJO_RUN_ID,
              metrics_count: metrics.length,
            });
            const logRes = await fetch(`${endpoint}/v1/logs`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                resourceLogs: [{
                  resource: { attributes: [
                    { key: "service.name", value: { stringValue: "quiescent-ci" } },
                    ...baseAttrs,
                  ] },
                  scopeLogs: [{ logRecords: [{ timeUnixNano: nowNs, body: { stringValue: logBody } }] }],
                }],
              }),
            });
            if (!logRes.ok) throw new Error(`OTLP logs push failed: ${logRes.status}`);
          '
```

### Collector / Alloy Routing (Mimir + Loki + RustFS)

If you run Grafana Mimir (with `otlp_http` enabled) and Grafana Loki (v3+ native OTLP ingestion) backed by RustFS/S3, an OTel Collector or Grafana Alloy sits in front and fans out:
- `/v1/metrics` → Mimir `http://mimir:9009/otlp/v1/metrics` (or Prometheus Remote Write)
- `/v1/logs` → Loki `http://loki:3100/otlp/v1/logs`

Both Mimir and Loki persist compacted blocks/chunks to your S3/RustFS buckets for long-term retention.

---

## 4. Grafana Queries & Alerting

Use template variables `$repo` (`label_values(quiescent_bench_p50_ms, repo)`) and `$branch` (`main`) so one dashboard covers **every repository in Forgejo**.

### PromQL Panels
- **Benchmark p50 Latency Trend**:
  ```promql
  quiescent_bench_p50_ms{repo=~"$repo", branch="$branch"}
  ```
- **24h Benchmark Regression Ratio** (flag > 1.5× slowdown vs. yesterday):
  ```promql
  quiescent_bench_p50_ms{repo=~"$repo", branch="main"}
    /
  (quiescent_bench_p50_ms{repo=~"$repo", branch="main"} offset 24h)
  ```
- **Test Coverage Ratchet Trend**:
  ```promql
  quiescent_coverage_lines_pct{repo=~"$repo", branch="$branch"}
  ```
- **Cognitive Complexity Hotspot Burn-Down**:
  ```promql
  quiescent_lint_complexity_warnings{repo=~"$repo", branch="$branch"}
  ```
- **Runtime Connector p95 Latency** (when instrumenting live Quiescent servers):
  ```promql
  histogram_quantile(0.95, sum by (le, connector) (rate(quiescent_connector_query_duration_ms_bucket[5m])))
  ```

### LogQL Panels (Loki)
- **Per-Commit Run History**:
  ```logql
  {service_name="quiescent-ci", repo=~"$repo", branch="$branch"} | json
  ```
- **Failed Regression Runs Only**:
  ```logql
  {service_name="quiescent-ci", repo=~"$repo"} | json | regression_failed="true"
  ```

### Suggested Alert Rules
1. **Benchmark Regression (`main`)**: `quiescent_bench_regression_fail{branch="main"} == 1` for 1 evaluation.
2. **Coverage Drop**: `delta(quiescent_coverage_lines_pct{branch="main"}[24h]) < -2`.
3. **Runtime Connector Error Burst**: `sum by (connector) (rate(quiescent_connector_query_duration_ms_count{outcome="error"}[5m])) > 0.1`.

---

## 5. Privacy & Security Guardrails

- **No secrets or `local-only` payloads in telemetry**: Never emit bearer tokens, API keys, raw search query strings, wiki note bodies, or Immich/Jellyfin filenames/descriptions into OTLP metrics or Loki logs.
- **No PII in metric labels**: Keep labels strictly to bounded identifiers (`repo`, `branch`, `operation`, `suite`, `connector`, `status_class`).
- **Fail-open observability, fail-closed auth**: If the OTLP collector is unreachable, CI may warn without masking test results, whereas authentication and boundary checks in Quiescent always fail closed.
