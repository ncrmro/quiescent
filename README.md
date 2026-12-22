# quiescent

Local-first, Git-backed knowledge graph, Markdown wiki, and authenticated connector toolkit.

Quiescent turns a directory of Markdown files into a queryable ontology graph (BM25 + hybrid RRF search, bi-temporal snapshots, agent `.md` / `index.json` / `llms.txt` routes) and connects it to external services (such as Forgejo) via cross-org connector URIs, live authenticated search, and JSON Schema–validated write actions.

## Quickstart

Requires **Node.js >= 22** and **pnpm 12** (or `direnv allow` with [devenv](https://devenv.sh)).

```bash
pnpm install
pnpm run build:packages
pnpm run test && pnpm run test:node
pnpm run typecheck
```

### Run the local Forgejo + Wiki Example

```bash
pnpm run example:bootstrap     # boots Forgejo 17.0.2 on :3100, mints 0600 .local/dev-auth.env, seeds 2 orgs
pnpm run example:e2e:evidence  # runs native Playwright E2E against the live Forgejo stack
```

See [`examples/README.md`](examples/README.md) for details on the cross-org connector demo, inline issue embeds, live search, and schema-validated writes.

## Workspace Layout

| Path | Package | Purpose |
| --- | --- | --- |
| `packages/graph` | `@quiescent/graph` | Ontology scanner (`scanWiki`), Draft-07 graph schema, BM25/RRF hybrid search, bi-temporal snapshots, `qgraph` CLI |
| `packages/connectors` | `@quiescent/connectors` | Server-agnostic connectors (Forgejo, Jellyfin, \*arrs, Grafana), cross-org connector URI resolver (`./uri`), JSON Schema write actions (`./actions`) |
| `packages/auth-pkce` | `@quiescent/auth-pkce` | RFC 7636 PKCE (S256), Kanidm/Rippling auth helpers, constant-time token comparison, `serviceTokenSource` |
| `packages/agent-routes` | `@quiescent/agent-routes` | Agent `.md` routes, `/index.json`, `/llms.txt`, x402 gating, `quiescent.policy.json` evaluator, live search (`./live-search`), authenticated write passthrough (`./connector-write`), Cloudflare Worker adapter (`./cloudflare`) |
| `packages/wiki` | `@quiescent/wiki` | Astro wiki toolkit: wikilinks + connector URI remark plugin, tag index, MiniSearch index, d3-force note graph (`virtual:quiescent-wiki`) |
| `packages/git` | `@quiescent/git` | GitHub / Gitea / Forgejo / Codeberg HTTP API client: multi-file commits, branches, forks, PRs, OAuth |
| `packages/server` | `@quiescent/server` | Sessions, KV draft storage, idle/cron flush-to-commit/PR, `createBearerTokenAuthAdapter` |
| `packages/editor` | `@quiescent/editor` | CodeMirror 6 Markdown editor with idle-flush signal |
| `apps/web` | `@quiescent/web` | Reference Astro + Cloudflare Workers app (auth, drafts, cron flush, `/demo` blog & wiki) |
| `apps/cloudflare-worker` | — | Edge Worker entrypoint enforcing `quiescent.policy.json` over R2 snapshots |
| `clients/go` | — | Go CLI (`qgraph-go`) for graph validation and traversal |
| `examples/forgejo-wiki` | `@quiescent/example-forgejo-wiki` | Real local Forgejo Compose + Quiescent wiki + native Playwright E2E stack |

## Cross-Org Connector URIs & Structured Writes

- **Explicit connector URIs** in wikilinks and Markdown links: `[[fj://org/repo/Path]]`, `[[fj://org/repo#123]]`, `[label](fj://org/repo#123)`, plus custom scheme aliases (`fj-partner://...`) when multiple Forgejo instances are connected.
- **Organization-scoped bare refs**: `<org>/<repo>#123` resolves automatically whenever `<org>` has an `Organization` note declaring `git_forges` in frontmatter.
- **Live connector search (`@quiescent/agent-routes/live-search`)**: queries `@quiescent/graph` and configured connectors in parallel behind fail-closed PKCE Bearer / API token auth.
- **Schema-validated connector writes (`@quiescent/connectors/actions` + `@quiescent/agent-routes/connector-write`)**: connector-agnostic Draft-07 JSON Schema validation (including discriminated-union sub-objects selected by a `template` key) with fail-closed auth/authorization and header-first caller attribution. Forgejo issue templates are wired as the reference example.

## Security Model

- **Fail-closed authentication & authorization**: Live search and write handlers require an explicit `authenticate(request)` adapter and fail closed (`401`) when absent or invalid. Write actions additionally enforce `authorize(caller, payload)` (defaulting to `caller.user.canPush`) and return `403` otherwise.
- **Boundary tiers & cache isolation**: Governed by [`quiescent.policy.json`](quiescent.policy.json) (`local` vs `upstream`, fail-closed to `defaultTier`). Authenticated, credentialed, x402-gated, and live search/write responses always emit `Cache-Control: private, no-store` and bypass CDN cache.
- **Untrusted content**: Frontmatter URLs are restricted to `http:`/`https:`, content frontmatter cannot register new connector schemes, and connector URI paths reject `.`/`..` traversal segments.

## Releases & Documentation

Releases are managed via `git-cliff` ([`cliff.toml`](cliff.toml)) and [`scripts/release.mjs`](scripts/release.mjs) (`pnpm run release:plan`, `pnpm run release:bump`, `pnpm run release:changelog`).

- [Contributing](CONTRIBUTING.md) · [Agent Instructions](AGENTS.md)
- [Content conventions](docs/conventions.md) · [Deploy on Cloudflare](docs/deploy-cloudflare.md) · [Deploy in a container](docs/deploy-container.md)
- [Cloudflare x402](docs/cloudflare-x402.md) · [Bi-temporal snapshots](docs/bitemporal-snapshots.md) · [Baseline metrics](docs/changelog/2026-12-22-baseline-metrics.md) · [Observability (OTel / Grafana / Loki)](docs/observability-otel.md)
