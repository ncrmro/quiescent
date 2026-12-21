# Quiescent Auth Design: Kanidm PKCE vs. Unsupervised Rippling SSO

## Core Architecture: Decoupled Identity & Commit Credential

`quiescent` (`archive/quiescent/code/server/src/auth.ts`) already splits authentication into two interfaces:

- **`AuthAdapter`** (`getUser(request, env) -> WikiUser | null`): answers *"who is editing and what can they do?"* (`id`, `name`, `email`, `canPush`, plus `scopes`).
- **`TokenSource`** (`getCommitIdentity(user) -> { token, author }`): answers *"what credential pushes to the Git forge?"*

Original `quiescent` (`archive/quiescent/code/git/src/oauth.ts`) used confidential Forge OAuth (`client_secret` + per-user Forgejo/GitHub tokens). Moving to **Host Auth + `serviceTokenSource`** eliminates per-user Forgejo accounts and per-user PATs:

1. Users authenticate against their **IdP** (Kanidm or Rippling), never against Forgejo.
2. A single **forge service token** (`SERVICE_TOKEN`) performs Git API writes.
3. Every commit carries the editing user's **git author override** (`{ name, email }`) and `Co-authored-by` trailer.
4. `MissingAuthorEmailError` guarantees the service token **never** authors an anonymous commit—if `user.email` is missing, flush fails before any forge call.

---

## Side-by-Side Comparison

| Dimension | Kanidm OIDC + PKCE (Personal / Self-Hosted Keystone) | Rippling SSO (Unsupervised Org) |
| :--- | :--- | :--- |
| **Deployment** | `idm.ncrmro.com` (Keystone homelab / Ocean K8s) | Unsupervised corporate Rippling (direct OIDC or SAML bridged via Kanidm / Better Auth) |
| **Client Type** | **Public client** — RFC 7636 `S256` PKCE, **no `client_secret`** in browser, CLI, or Cloudflare Worker | Host-managed session (Better Auth / Kanidm SAML→OIDC broker) or PKCE OIDC |
| **Discovery** | Per-client `/.well-known/openid-configuration` | Rippling OIDC discovery or IdP bridge session assertion |
| **CSRF / Replay** | Constant-time `state` verification + `id_token` `nonce`/`iss`/`aud`/`exp` checks | Session-bound state/nonce + signed assertion from broker |
| **Authorization** | Kanidm `groups` / `spn` → wiki scopes (`wiki_editors@idm.ncrmro.com` → `write` + `canPush: true`; `artera_readers@...` → `read:artera`) | Employee `department` + `groups` → wiki scopes (`Engineering` → `write` + `canPush: true`; `Product` → `propose` PR-only; `client-*` → `read:<client>`) |
| **Offboarding** | Account disabled/removed in Kanidm → OIDC login/refresh fails | **Fail-closed `employment_status` check**: anything other than `active` (`terminated`, `offboarded`, `suspended`, missing) throws `TerminatedEmployeeError` immediately |
| **Forge Credential** | Shared `SERVICE_TOKEN` via `serviceTokenSource` (zero per-user Forgejo tokens) | Shared `SERVICE_TOKEN` via `serviceTokenSource` (zero per-user Forgejo tokens) |

---

## How Both Plug Into `quiescent` Without Per-User Forgejo Tokens

```text
Browser / CLI / Worker
   │
   ├─ (Keystone)  Kanidm OIDC + S256 PKCE ──► wikiUserFromKanidmClaims() ──┐
   │                                                                        ├──► WikiUser { id, name, email, canPush, scopes }
   └─ (Unsup.)    Rippling OIDC/SAML ──────► mapRipplingClaimsToWikiUser() ┘              │
                     (fail-closed on employment_status !== "active")                      ▼
                                                                           serviceTokenSource(SERVICE_TOKEN)
                                                                              ├─ checks user.email (else MissingAuthorEmailError)
                                                                              └─ returns { token: SERVICE_TOKEN, author: { name, email } }
                                                                                          │
                                                                                          ▼
                                                                             Forgejo / GitHub API commit
```

## Key Design Takeaways for `ncrmro/quiescent`

1. **Public-client PKCE replaces `client_secret` in `oauth.ts`**: `pkce.mjs` uses `globalThis.crypto.subtle` with zero dependencies, so the exact same S256 verifier/challenge and constant-time `state` check run in the browser SPA, Cloudflare Workers, and Node CLI.
2. **IdP groups & HR attributes drive `canPush` and tenant scopes**: Read-only or tenant-scoped readers (`read:artera`) and PR-only contributors (`canPush: false`) are enforced from IdP claims without duplicating permissions in Forgejo.
3. **Two fail-closed invariants protect the shared service token**:
   - **Lifecycle gate (`TerminatedEmployeeError`)**: Rippling offboarding revokes write/read access even if a cached session or assertion still carries old groups.
   - **Attribution gate (`MissingAuthorEmailError`)**: No commit can ever be authored without a verified user email.
