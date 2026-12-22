# AGENTS.md — Operational Rules for `ncrmro/quiescent`

## Required Verification Before Finishing

Run from the repository root after changes:

```bash
pnpm run lint && pnpm run build && pnpm run typecheck && pnpm run coverage && pnpm run bench:release && pnpm run bench:check
```

When modifying `examples/forgejo-wiki/`, `examples/media-connectors/`, connector URI resolution, live search, or write passthrough, also run:

```bash
pnpm run example:e2e:evidence && pnpm run example:media:e2e:evidence
```

- **Never run `vitest` inside a sub-package** — root [`vitest.config.ts`](vitest.config.ts) defines the include globs.
- **Never run `playwright install`** — Nix/devenv provides Chromium and Playwright browsers.

## Architecture & Security Invariants

1. **Single auth primitive, fail-closed everywhere**: Never duplicate token parsing or `constantTimeEqual` inside route handlers. `@quiescent/agent-routes` handlers (`live-search`, `connector-write`) must require an injected `authenticate(request)` callback and return `401` when missing or invalid.
2. **Explicit write authorization**: Every write action in `createActionRegistry()` must enforce `authorize(caller, payload)` (defaulting fail-closed to `caller.user.canPush`) and return `403` when denied. Never forward Quiescent's own API/session bearer token to an upstream forge.
3. **Fail-closed boundaries & policy**: Unlabeled graph nodes and connector projections default to `data_boundary: "local-only"`. Never hardcode special-case boundary overrides inside handlers — express allowed boundaries in `quiescent.policy.json` / `DEFAULT_POLICY` and filter discovery (`GET`) with the same predicate as execution (`POST`).
4. **No caller-controlled schema selection**: Always validate structured writes against the action's root JSON Schema (`oneOf` + `x-discriminator` + `$defs`). Never accept a request-controlled schema key that bypasses root constraints. Validate schemas fail-closed at `register()` time.
5. **Untrusted wiki content**: Validate any frontmatter URL against `http:`/`https:`, never allow content frontmatter to register new connector schemes, reject `.`/`..` path traversal in connector URIs, and never interpolate unescaped Markdown text into raw HTML.
6. **Cache isolation**: All authenticated, credentialed, x402-gated, live search, and write responses must emit `Cache-Control: private, no-store` and bypass CDN caches.
7. **Secrets & evidence hygiene**: Never commit `.local/`, `.dev.vars`, or `examples/*/e2e/evidence/`. Keep Playwright `trace: "off"` on credential-bearing specs so tokens are not written into trace archives.
8. **Examples exercise real packages**: Keep `examples/` thin — reuse `@quiescent/*` primitives rather than duplicating parallel implementations.
9. **Releases**: Never bump versions, tag, or publish without explicit user authorization.
