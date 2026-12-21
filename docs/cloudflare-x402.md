# Cloudflare Workers + x402 Edge Setup

This guide covers deploying the vendor-neutral `quiescent.policy.json` policy on **Cloudflare Workers + R2** using `apps/cloudflare-worker/` and `@quiescent/agent-routes/cloudflare`.

## 1. Provision R2 Bucket

Create the R2 bucket that holds your Quiescent snapshots (`graph.json`, `index.json`, `llms.txt`, `snapshots/<commit_sha>/*.parquet`, `history/*.parquet`, and raw `.md` files):

```sh
wrangler r2 bucket create quiescent-snapshots
wrangler r2 bucket create quiescent-snapshots-preview
```

Upload your built graph and Parquet snapshots (for example, after running `qgraph scan` and `qgraph snapshot`):

```sh
wrangler r2 object put quiescent-snapshots/graph.json --file=./graph.json --content-type=application/json
wrangler r2 object put quiescent-snapshots/index.json --file=./index.json --content-type=application/json
wrangler r2 object put quiescent-snapshots/llms.txt --file=./llms.txt --content-type=text/plain
```

## 2. Configure x402 & Auth Secrets

Never commit settlement addresses or facilitator keys to `wrangler.jsonc` or `quiescent.policy.json`. Instead, reference env var names (`payToEnv`, `facilitatorApiKeyEnv`) in `quiescent.policy.json` and provision the secrets via Wrangler:

```sh
cd apps/cloudflare-worker

# EVM/Base address that receives x402 USDC micro-payments
wrangler secret put X402_PAY_TO

# API key used by the Worker to verify incoming X-Payment / PAYMENT-SIGNATURE proofs
wrangler secret put X402_FACILITATOR_API_KEY

# Optional bearer token for authenticated upstream/local access
wrangler secret put QUIESCENT_AUTH_TOKEN
```

## 3. Deploy the Worker

```sh
cd apps/cloudflare-worker
wrangler dev     # local preview
wrangler deploy  # production deploy
```

## 4. Cache-Isolation & Fail-Closed Guarantees

The Worker handler (`@quiescent/agent-routes/cloudflare`) enforces two invariants **before** any `caches.default.match()` or `caches.default.put()` call:

1. **Authenticated & gated requests never touch CDN cache**: any request with `Authorization`, `Cookie`, `X-Payment`, or `PAYMENT-SIGNATURE` headers — or targeting an x402-gated or search route — receives `Cache-Control: private, no-store` and `Vary: Accept, Authorization, X-Payment` and completely bypasses `caches.default`.
2. **Fail-closed boundary tier**: `trustTierHeader` defaults to `false` so external callers cannot spoof `X-Client-Tier: local`. Unknown or missing tiers fall back to `policy.boundaries.defaultTier` (`"upstream"`).

## 5. Four-Platform Convention Matrix

`quiescent.policy.json` (validated by `schemas/quiescent.policy.schema.json`) is vendor-neutral and maps cleanly across all four supported Quiescent deployment targets:

| Capability | Cloudflare Workers + R2 (`apps/cloudflare-worker`) | Ocean k3s + Envoy Gateway (`wiki.ncrmro.com`) | Astro / Next.js SSR (`@quiescent/agent-routes`) | Local CLI + Browser DuckDB-Wasm (`qgraph`) |
| --- | --- | --- | --- | --- |
| **Policy source** | Bundled `quiescent.policy.json` validated via `parsePolicy()` | `EnvoyExtensionPolicy/wiki-edge` Lua + worker env | `loadPolicy("quiescent.policy.json")` at boot | `loadPolicy()` in CLI / fetched JSON in browser |
| **Boundary tier derivation** | Fail-closed `defaultTier: "upstream"` (`trustTierHeader: false` at public edge) | `downstreamDirectRemoteAddress()` Tailnet CIDR -> `local`, else `upstream` | Middleware sets tier from request/session; fail-closed to `upstream` | Always `local` (user's own workstation / local files) |
| **Auth mechanism** | Bearer token (`Authorization`) / OIDC PKCE JWT | Kanidm PKCE + `__Host-wiki_auth` cookie promoted to Bearer on `same-origin`/`none` + Forgejo `X-WEBAUTH-USER` | `AuthAdapter` / `@quiescent/auth-pkce` (`Kanidm` / `Rippling`) | Local filesystem / local Git / PKCE CLI token |
| **Cache isolation** | `Cache-Control: private, no-store` + `Vary: Accept, Authorization, X-Payment` enforced before `caches.default` | Envoy strips `Cookie` upstream; private responses emit `private, no-store` | `buildCacheHeaders()` on route responses | No shared CDN cache |
| **x402 Payment Gate** | `402` + `PAYMENT-REQUIRED` using `X402_PAY_TO` & `X402_FACILITATOR_API_KEY` | Optional edge/worker 402 hook on `agent-402` paths | `handleWikiRequest()` built-in `paywall` / `block` modes | Bypassed locally (`local` tier) |
| **Storage backend** | Cloudflare R2 (`QUIESCENT_SNAPSHOTS` binding) | Ocean RustFS (`foundry-wiki`) + Forgejo raw (`?ref=main`) | Local filesystem / Git repo / R2 / S3 | Local disk (`snapshots/<sha>/*.parquet`) + HTTP Range reads in DuckDB-Wasm |
| **Bi-temporal queries** | Serves immutable `snapshots/<sha>/*.parquet` & `history/*.parquet` via R2 | Serves Parquet snapshots from RustFS / DuckLake via Quack | SSR API route or client DuckDB-Wasm | Native `duckdb` CLI, Rust (`duckdb-rs`), or browser DuckDB-Wasm |
