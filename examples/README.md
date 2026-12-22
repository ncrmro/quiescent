# Quiescent Examples

## `forgejo-wiki` — Local Forgejo Compose + Cross-Org Connector Wiki + Native Playwright E2E

End-to-end reference stack demonstrating:

1. **Local Forgejo 17.0.2 Compose stack** (`compose.yaml` + `bootstrap.sh` + `seed.mjs`) with gitignored `0600` local secrets in `.local/dev-auth.env` and two declaratively seeded organizations (`acme` and `partner-labs`).
2. **Cross-org & multi-forge connector URI resolution**:
   - Default `fj://` wikilinks & standard Markdown links (`[[fj://partner-labs/wiki/Architecture]]`, `[[fj://partner-labs/telemetry#1]]`, `[label](fj://partner-labs/telemetry#2)`)
   - Custom connector scheme alias (`[[fj-partner://partner-labs/telemetry#2]]`)
   - Bare `<org>/<repo>#123` references (`partner-labs/telemetry#1`, `acme/platform#1`) resolved automatically via `Organization/*.md` frontmatter `git_forges`
3. **Dual UI surfacing of live Forgejo issues & external graph edges**:
   - Graph-driven sidebar / backlinks panel automatically populated from merged Quiescent graph edges
   - Inline Markdown/MDX embed (`:::forgejo-issues{repo="partner-labs/telemetry" state="open"}` / `<ForgejoIssues ... />`)
4. **Live Connector Search API** (`/api/search/live`) authenticated via RFC 7636 PKCE Bearer token or API token, enforcing fail-closed auth and boundary-tier policies.
5. **Simplified Native Playwright E2E stack** (`e2e/playwright.config.ts`) using Playwright's built-in `video`, `trace`, `screenshot`, `testInfo.attach()`, and native `html`/`json` reporters.

### Quickstart

```bash
cd examples/forgejo-wiki
pnpm run bootstrap         # starts Forgejo on :3100, mints 0600 secrets, seeds acme + partner-labs
pnpm run dev               # starts Quiescent wiki on http://127.0.0.1:4100
pnpm run test:e2e:evidence # runs Playwright E2E with native HTML/JSON/video/trace/screenshot evidence
```

## `media-connectors` — Local Immich + Jellyfin + Forgejo Multi-Connector Stack

Validates all three target `ncrmro/wiki` connectors (`fj://`, `immich://`, `jf://`) against real Docker Compose containers:

- **Immich** (`ghcr.io/immich-app/immich-server:release` + Postgres + Valkey on `:2383`): album/asset graph projection, live search, and schema-validated album creation (`POST /api/actions/immich.create-album`).
- **Jellyfin** (`docker.io/jellyfin/jellyfin:10.10.7` on `:8196`): automated wizard + library seeding, `jf://item/<id>` URI resolution, and live media search.
- **Forgejo** (connects to `examples/forgejo-wiki` on `:3100`): unified `/api/search/live` returning live hits across Forgejo, Immich, and Jellyfin simultaneously.

### Quickstart

```bash
pnpm run example:bootstrap             # starts Forgejo on :3100
pnpm run example:media:bootstrap       # starts Immich (:2383) + Jellyfin (:8196) & seeds fixtures
pnpm run example:media:e2e:evidence    # runs multi-connector Playwright E2E (fj + immich + jf)
```
