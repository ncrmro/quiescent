# Contributing to Quiescent

## Environment Setup

- **Node.js >= 22** and **pnpm 12** (see `packageManager` in [`package.json`](package.json)).
- On NixOS or with [devenv](https://devenv.sh), run `direnv allow` to load Node, Go, and Nix-managed Playwright browsers (`PLAYWRIGHT_BROWSERS_PATH` is set automatically — do **not** run `playwright install`).
- Install dependencies and build workspace packages before running tests:

```bash
pnpm install
pnpm run build:packages
```

## Test Matrix

Quiescent uses four test runners depending on package language:

| Command | Scope |
| --- | --- |
| `pnpm run test` | Root Vitest suite for TypeScript packages (`packages/{git,server,editor,wiki}`) |
| `pnpm run test:node` | Built-in `node --test` for zero-build ESM packages (`packages/{graph,agent-routes,auth-pkce,connectors}`) |
| `pnpm run test:go` | Go tests in `clients/go` |
| `pnpm run test:all` | Runs Vitest + Node + Go suites |
| `pnpm run typecheck` | `tsc --noEmit`, per-file `node --check`, and `astro check` across the workspace |
| `pnpm run build` | Builds all 8 packages plus `@quiescent/web` |
| `pnpm run test:e2e` | Playwright specs against `apps/web` `/demo` routes |
| `pnpm run example:e2e` / `example:e2e:evidence` | Native Playwright E2E against the local Forgejo Compose stack in `examples/forgejo-wiki/` (not run in default CI) |

> **Note:** Always run Vitest from the repo root (`pnpm run test`), not inside individual package directories — the root [`vitest.config.ts`](vitest.config.ts) holds the test include globs.

## Package Dependency Direction

Keep dependencies acyclic and minimal:

1. `@quiescent/auth-pkce` — zero dependencies
2. `@quiescent/connectors` — depends on `@quiescent/auth-pkce`
3. `@quiescent/graph`, `@quiescent/wiki`, `@quiescent/agent-routes` — may depend on `@quiescent/connectors`
4. `@quiescent/git` → `@quiescent/server` → `apps/web`, `examples/*`

## Running the Local Forgejo Example

```bash
pnpm run example:bootstrap       # idempotent: starts Forgejo on :3100, writes 0600 .local/dev-auth.env, seeds orgs/repos/issues
pnpm run example:e2e:evidence    # runs Playwright E2E with HTML/JSON/video/screenshot evidence
```

To tear down the local Forgejo container and **destructively delete** its local volume:

```bash
pnpm --filter @quiescent/example-forgejo-wiki run down
```

Never commit `.local/` secrets or `e2e/evidence/` artifacts (both are gitignored). Keep Playwright `trace: "off"` on credential-bearing specs so Bearer tokens are never captured in shareable trace zips.

## Adding a Connector or Structured Write Action

1. **Connector**: Add a factory under `packages/connectors/src/`, export it from `src/index.mjs` and `package.json`, add types to `src/types.d.ts`, and default `data_boundary` to `"local-only"`.
2. **Structured Write Action**: Register the action via `createActionRegistry().register({ id, connector, source, schema, dataBoundary, authorize, execute })`. Use Draft-07 `x-discriminator` + `oneOf` + `$defs` for key-selected templates. Schemas are validated fail-closed at registration time.

## Commits & Releases

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`). Releases use `scripts/release.mjs` and `git-cliff` (`cliff.toml`); do not run release/publish commands without explicit maintainer approval.
