// Kanidm OIDC + PKCE (public client) provider for quiescent.
// No client_secret is ever sent or stored in browsers, CLIs, or edge workers.
// Maps Kanidm `groups` / `spn` claims into quiescent WikiUser scopes + canPush.

import {
  constantTimeEqual,
  createPkcePair,
  decodeJwtPayload,
  generateNonce,
  generateState,
  verifyState,
} from "./pkce.mjs";

export class KanidmAuthError extends Error {
  constructor(message, status = 400, url = "") {
    super(message);
    this.name = "KanidmAuthError";
    this.status = status;
    this.url = url;
  }
}

function trimTrailingSlash(url) {
  return String(url).replace(/\/+$/, "");
}

/**
 * Fetch and validate Kanidm OIDC discovery metadata.
 * Example issuerUrl: "https://idm.ncrmro.com/oauth2/openid/quiescent"
 */
export async function discoverKanidm(issuerUrl, { fetch: fetchImpl = globalThis.fetch } = {}) {
  if (!issuerUrl) {
    throw new KanidmAuthError("Kanidm issuerUrl is required", 400);
  }
  const base = trimTrailingSlash(issuerUrl);
  const url = `${base}/.well-known/openid-configuration`;
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Accept: "application/json", "User-Agent": "quiescent" },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new KanidmAuthError(
      `Kanidm discovery failed: ${response.status} ${body.slice(0, 200)}`,
      response.status,
      url,
    );
  }
  const doc = await response.json();
  for (const field of ["issuer", "authorization_endpoint", "token_endpoint"]) {
    if (!doc[field] || typeof doc[field] !== "string") {
      throw new KanidmAuthError(`Kanidm discovery missing required field: ${field}`, 502, url);
    }
  }
  if (
    Array.isArray(doc.code_challenge_methods_supported) &&
    !doc.code_challenge_methods_supported.includes("S256")
  ) {
    throw new KanidmAuthError("Kanidm discovery does not advertise PKCE S256 support", 502, url);
  }
  return doc;
}

/**
 * Create a PKCE authorization request for a Kanidm public client (no client_secret).
 * Returns the authorize URL plus the ephemeral transaction secrets to store in
 * session/cookie/CLI memory until the callback returns.
 */
export async function createKanidmAuthRequest(config, discovery, options = {}) {
  const pkce = options.pkce ?? (await createPkcePair());
  const state = options.state ?? generateState();
  const nonce = options.nonce ?? generateNonce();
  const scopes = options.scopes ?? config.scopes ?? ["openid", "profile", "email", "groups"];

  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", Array.isArray(scopes) ? scopes.join(" ") : String(scopes));
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", pkce.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");

  return {
    authorizeUrl: url.toString(),
    state,
    nonce,
    codeVerifier: pkce.codeVerifier,
    codeChallenge: pkce.codeChallenge,
  };
}

/**
 * Exchange an authorization code at Kanidm's token_endpoint using PKCE code_verifier.
 * Never transmits a client_secret. Verifies CSRF state in constant time before
 * making any network request, and validates id_token claims when present.
 */
export async function exchangeKanidmCode(
  config,
  discovery,
  {
    code,
    codeVerifier,
    expectedState,
    actualState,
    expectedNonce,
    now = Date.now(),
    clockSkewSeconds = 60,
  },
) {
  // Fail closed on CSRF mismatch before touching the network.
  verifyState(expectedState, actualState);

  if (!code || typeof code !== "string") {
    throw new KanidmAuthError("Authorization code is required", 400);
  }
  if (!codeVerifier || typeof codeVerifier !== "string") {
    throw new KanidmAuthError("PKCE code_verifier is required", 400);
  }

  const fetchImpl = config.fetch ?? globalThis.fetch;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    code,
    code_verifier: codeVerifier,
  });

  const response = await fetchImpl(discovery.token_endpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "quiescent",
    },
    body: form.toString(),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new KanidmAuthError(
      `Kanidm token exchange failed: ${response.status} ${body.slice(0, 300)}`,
      response.status,
      discovery.token_endpoint,
    );
  }

  const data = await response.json();
  if (!data.access_token) {
    throw new KanidmAuthError(
      `Kanidm token exchange failed: ${data.error ?? "no access_token"} ${data.error_description ?? ""}`.trim(),
      400,
      discovery.token_endpoint,
    );
  }

  let claims = null;
  if (data.id_token) {
    claims = decodeJwtPayload(data.id_token);
    validateIdTokenClaims(claims, {
      expectedIssuer: discovery.issuer,
      expectedAudience: config.clientId,
      expectedNonce,
      now,
      clockSkewSeconds,
    });
  }

  // Matches quiescent's TokenSet shape ({ accessToken, refreshToken, expiresAt })
  // plus OIDC metadata (idToken, scope, claims).
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: typeof data.expires_in === "number" ? now + data.expires_in * 1000 : undefined,
    idToken: data.id_token,
    tokenType: data.token_type ?? "Bearer",
    scope: data.scope,
    claims,
  };
}

function validateIdTokenClaims(
  claims,
  { expectedIssuer, expectedAudience, expectedNonce, now, clockSkewSeconds },
) {
  if (expectedIssuer && trimTrailingSlash(claims.iss ?? "") !== trimTrailingSlash(expectedIssuer)) {
    throw new KanidmAuthError(
      `ID token issuer mismatch: got ${claims.iss}, expected ${expectedIssuer}`,
      401,
    );
  }
  if (expectedAudience) {
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(expectedAudience)) {
      throw new KanidmAuthError(`ID token audience does not include ${expectedAudience}`, 401);
    }
  }
  if (expectedNonce && !constantTimeEqual(expectedNonce, claims.nonce)) {
    throw new KanidmAuthError("ID token nonce mismatch", 401);
  }
  if (typeof claims.exp === "number") {
    const nowSec = Math.floor(now / 1000);
    if (claims.exp + clockSkewSeconds < nowSec) {
      throw new KanidmAuthError("ID token has expired", 401);
    }
  }
}

/**
 * Fetch OIDC userinfo from Kanidm when groups/email are not embedded in id_token.
 */
export async function fetchKanidmUserInfo(
  discovery,
  accessToken,
  { fetch: fetchImpl = globalThis.fetch } = {},
) {
  if (!discovery.userinfo_endpoint) {
    throw new KanidmAuthError("Kanidm discovery has no userinfo_endpoint", 400);
  }
  const response = await fetchImpl(discovery.userinfo_endpoint, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "quiescent",
    },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new KanidmAuthError(
      `Kanidm userinfo failed: ${response.status} ${body.slice(0, 200)}`,
      response.status,
      discovery.userinfo_endpoint,
    );
  }
  return response.json();
}

/**
 * Default Kanidm group → quiescent wiki scope rules.
 * Kanidm emits groups as `<group>@<domain>` (e.g. `wiki_editors@idm.ncrmro.com`)
 * or bare group names depending on `claim-map` / `prefer-short-username` settings.
 */
export const DEFAULT_KANIDM_GROUP_RULES = {
  // Exact group local-part mappings
  exact: {
    wiki_admins: { scopes: ["admin", "write", "read"], canPush: true },
    wiki_editors: { scopes: ["write", "read"], canPush: true },
    wiki_contributors: { scopes: ["propose", "read"], canPush: false },
    wiki_readers: { scopes: ["read"], canPush: false },
  },
  // Pattern rules for tenant/vault-scoped Kanidm groups:
  // e.g. `artera_readers@idm.ncrmro.com` -> `read:artera`
  //      `artera_editors@idm.ncrmro.com` -> `write:artera`, `read:artera`
  patterns: [
    {
      match: /^([a-z0-9-]+)_readers$/,
      toScopes: (m) => [`read:${m[1]}`],
      canPush: false,
    },
    {
      match: /^([a-z0-9-]+)_editors$/,
      toScopes: (m) => [`write:${m[1]}`, `read:${m[1]}`],
      canPush: true,
    },
  ],
};

function parseKanidmPrincipal(entry) {
  if (typeof entry !== "string") return null;
  const trimmed = entry.trim().toLowerCase();
  if (!trimmed) return null;
  const at = trimmed.indexOf("@");
  if (at === -1) return { name: trimmed, domain: null };
  return { name: trimmed.slice(0, at), domain: trimmed.slice(at + 1) };
}

/**
 * Map Kanidm `groups` (and optional `spn` domain check) into quiescent wiki scopes.
 */
export function mapKanidmGroupsToScopes(
  claims,
  { allowedDomain = null, rules = DEFAULT_KANIDM_GROUP_RULES } = {},
) {
  const rawGroups = Array.isArray(claims?.groups) ? claims.groups : [];
  const scopes = new Set();
  let canPush = false;

  for (const raw of rawGroups) {
    const parsed = parseKanidmPrincipal(raw);
    if (!parsed) continue;
    if (allowedDomain && parsed.domain && parsed.domain !== allowedDomain.toLowerCase()) {
      continue;
    }

    const exactHit = rules.exact?.[parsed.name];
    if (exactHit) {
      for (const s of exactHit.scopes) scopes.add(s);
      if (exactHit.canPush) canPush = true;
      continue;
    }

    for (const pattern of rules.patterns ?? []) {
      const m = parsed.name.match(pattern.match);
      if (m) {
        for (const s of pattern.toScopes(m)) scopes.add(s);
        if (pattern.canPush) canPush = true;
      }
    }
  }

  return {
    scopes: [...scopes].sort(),
    canPush,
  };
}

/**
 * Adapt Kanidm OIDC claims (`sub`, `spn`, `email`, `name`, `preferred_username`, `groups`)
 * into quiescent's WikiUser shape, ready for Host Auth + serviceTokenSource.
 */
export function wikiUserFromKanidmClaims(claims, options = {}) {
  const email = typeof claims?.email === "string" ? claims.email.trim() || undefined : undefined;
  const spn = typeof claims?.spn === "string" ? claims.spn.trim() || undefined : undefined;
  const id = email || spn || claims?.sub;
  if (!id) {
    throw new KanidmAuthError("Kanidm claims missing stable identity (email, spn, or sub)", 401);
  }
  const { scopes, canPush } = mapKanidmGroupsToScopes(claims, options);
  return {
    id,
    name: claims?.name || claims?.preferred_username || spn || email,
    email,
    canPush,
    scopes,
    spn,
    groups: Array.isArray(claims?.groups) ? [...claims.groups] : [],
  };
}
