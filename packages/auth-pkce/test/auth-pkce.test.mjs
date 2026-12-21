import test from "node:test";
import assert from "node:assert/strict";

import {
  base64UrlEncode,
  computeCodeChallenge,
  constantTimeEqual,
  createPkcePair,
  generateCodeVerifier,
  generateNonce,
  generateState,
  StateMismatchError,
  verifyState,
} from "../src/pkce.mjs";

import {
  createKanidmAuthRequest,
  discoverKanidm,
  exchangeKanidmCode,
  KanidmAuthError,
  mapKanidmGroupsToScopes,
  wikiUserFromKanidmClaims,
} from "../src/kanidm.mjs";

import {
  attributeRipplingCommit,
  createRipplingAuthAdapter,
  mapRipplingClaimsToWikiUser,
  MissingAuthorEmailError,
  serviceTokenSource,
  TerminatedEmployeeError,
} from "../src/rippling.mjs";

function makeUnsignedJwt(payload) {
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "ES256", typ: "JWT" })));
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  return `${header}.${body}.mock-signature`;
}

// ---------------------------------------------------------------------------
// 1. RFC 7636 S256 PKCE math
// ---------------------------------------------------------------------------
test("PKCE S256 matches RFC 7636 Appendix B test vector", async () => {
  // https://datatracker.ietf.org/doc/html/rfc7636#appendix-B
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  const actual = await computeCodeChallenge(verifier);
  assert.equal(actual, expectedChallenge);
});

test("createPkcePair generates valid S256 verifier/challenge pair and rejects invalid verifiers", async () => {
  const pair = await createPkcePair();
  assert.equal(pair.codeChallengeMethod, "S256");
  assert.equal(pair.codeVerifier.length, 43);
  assert.match(pair.codeVerifier, /^[A-Za-z0-9._~-]{43,128}$/);
  assert.equal(await computeCodeChallenge(pair.codeVerifier), pair.codeChallenge);

  await assert.rejects(() => computeCodeChallenge("too-short"), /Invalid PKCE code_verifier/);
  await assert.rejects(
    () => computeCodeChallenge("a".repeat(42) + "!"),
    /Invalid PKCE code_verifier/,
  );
  assert.throws(() => generateCodeVerifier(16), RangeError);
});

// ---------------------------------------------------------------------------
// 2. CSRF state verification (constant-time)
// ---------------------------------------------------------------------------
test("verifyState accepts matching state and rejects mismatches (same length, different length, empty)", () => {
  const state = generateState();
  const nonce = generateNonce();
  assert.ok(state.length >= 43);
  assert.ok(nonce.length >= 43);

  assert.equal(verifyState(state, state), true);
  assert.equal(constantTimeEqual(state, state), true);

  // Flip last character (same length)
  const mutated = state.slice(0, -1) + (state.endsWith("A") ? "B" : "A");
  assert.throws(() => verifyState(state, mutated), StateMismatchError);

  // Different length / empty / non-string
  assert.throws(() => verifyState(state, state + "x"), StateMismatchError);
  assert.throws(() => verifyState(state, ""), StateMismatchError);
  assert.throws(() => verifyState("", ""), StateMismatchError);
  assert.throws(() => verifyState(state, null), StateMismatchError);
  assert.equal(verifyState(state, mutated, { throwOnMismatch: false }), false);
});

// ---------------------------------------------------------------------------
// 3. Kanidm OIDC discovery + public-client PKCE token exchange + scope mapping
// ---------------------------------------------------------------------------
test("Kanidm discovery, public-client authorize URL, and PKCE token exchange with mock fetch", async () => {
  const issuer = "https://idm.ncrmro.com/oauth2/openid/quiescent";
  const discoveryDoc = {
    issuer,
    authorization_endpoint: "https://idm.ncrmro.com/ui/oauth2",
    token_endpoint: "https://idm.ncrmro.com/oauth2/token",
    userinfo_endpoint: `${issuer}/userinfo`,
    code_challenge_methods_supported: ["S256"],
  };

  let tokenRequestBody = null;
  const mockFetch = async (url, init) => {
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify(discoveryDoc), { status: 200 });
    }
    if (url === discoveryDoc.token_endpoint) {
      tokenRequestBody = new URLSearchParams(init.body);
      const idToken = makeUnsignedJwt({
        iss: issuer,
        aud: "quiescent",
        sub: "f00-bar-uuid",
        spn: "ncrmro@idm.ncrmro.com",
        name: "Nicholas Romero",
        email: "ncrmro@gmail.com",
        nonce: authReq.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
        groups: [
          "wiki_editors@idm.ncrmro.com",
          "artera_readers@idm.ncrmro.com",
        ],
      });
      return new Response(
        JSON.stringify({
          access_token: "kanidm-access-token-123",
          refresh_token: "kanidm-refresh-token-456",
          expires_in: 3600,
          token_type: "Bearer",
          scope: "openid profile email groups",
          id_token: idToken,
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const discovery = await discoverKanidm(issuer, { fetch: mockFetch });
  assert.equal(discovery.token_endpoint, discoveryDoc.token_endpoint);

  const config = {
    clientId: "quiescent",
    redirectUri: "https://wiki.ncrmro.com/auth/callback",
    fetch: mockFetch,
  };

  const authReq = await createKanidmAuthRequest(config, discovery);
  const parsedAuthUrl = new URL(authReq.authorizeUrl);
  assert.equal(parsedAuthUrl.searchParams.get("client_id"), "quiescent");
  assert.equal(parsedAuthUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(parsedAuthUrl.searchParams.get("code_challenge"), authReq.codeChallenge);
  assert.equal(parsedAuthUrl.searchParams.get("state"), authReq.state);
  assert.equal(parsedAuthUrl.searchParams.get("nonce"), authReq.nonce);
  // Public client: never leak client_secret
  assert.equal(parsedAuthUrl.searchParams.get("client_secret"), null);

  const tokens = await exchangeKanidmCode(config, discovery, {
    code: "auth-code-xyz",
    codeVerifier: authReq.codeVerifier,
    expectedState: authReq.state,
    actualState: authReq.state,
    expectedNonce: authReq.nonce,
  });

  assert.equal(tokens.accessToken, "kanidm-access-token-123");
  assert.equal(tokens.refreshToken, "kanidm-refresh-token-456");
  assert.ok(typeof tokens.expiresAt === "number" && tokens.expiresAt > Date.now());
  assert.equal(tokenRequestBody.get("code_verifier"), authReq.codeVerifier);
  assert.equal(tokenRequestBody.get("client_secret"), null);

  // Group claim -> quiescent scope mapping & WikiUser
  const wikiUser = wikiUserFromKanidmClaims(tokens.claims, { allowedDomain: "idm.ncrmro.com" });
  assert.equal(wikiUser.id, "ncrmro@gmail.com");
  assert.equal(wikiUser.email, "ncrmro@gmail.com");
  assert.equal(wikiUser.canPush, true);
  assert.deepEqual(wikiUser.scopes, ["read", "read:artera", "write"]);

  // Plugs directly into quiescent's serviceTokenSource without per-user Forgejo token
  const commitId = await serviceTokenSource("forgejo-service-pat").getCommitIdentity(wikiUser);
  assert.deepEqual(commitId, {
    token: "forgejo-service-pat",
    author: { name: "Nicholas Romero", email: "ncrmro@gmail.com" },
  });
});

test("Kanidm token exchange rejects CSRF state mismatch before making any network request", async () => {
  let fetchCalled = false;
  const config = {
    clientId: "quiescent",
    redirectUri: "https://wiki.ncrmro.com/auth/callback",
    fetch: async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called on state mismatch");
    },
  };
  const discovery = {
    issuer: "https://idm.ncrmro.com/oauth2/openid/quiescent",
    authorization_endpoint: "https://idm.ncrmro.com/ui/oauth2",
    token_endpoint: "https://idm.ncrmro.com/oauth2/token",
  };

  await assert.rejects(
    () =>
      exchangeKanidmCode(config, discovery, {
        code: "code-1",
        codeVerifier: generateCodeVerifier(),
        expectedState: "expected-state-value-1234567890",
        actualState: "tampered-state-value-1234567890",
      }),
    StateMismatchError,
  );
  assert.equal(fetchCalled, false);
});

test("Kanidm token exchange rejects id_token nonce mismatch", async () => {
  const issuer = "https://idm.ncrmro.com/oauth2/openid/quiescent";
  const discovery = {
    issuer,
    authorization_endpoint: "https://idm.ncrmro.com/ui/oauth2",
    token_endpoint: "https://idm.ncrmro.com/oauth2/token",
  };
  const state = generateState();
  const config = {
    clientId: "quiescent",
    redirectUri: "https://wiki.ncrmro.com/auth/callback",
    fetch: async () =>
      new Response(
        JSON.stringify({
          access_token: "tok",
          id_token: makeUnsignedJwt({
            iss: issuer,
            aud: "quiescent",
            sub: "u1",
            nonce: "wrong-nonce",
            exp: Math.floor(Date.now() / 1000) + 300,
          }),
        }),
        { status: 200 },
      ),
  };

  await assert.rejects(
    () =>
      exchangeKanidmCode(config, discovery, {
        code: "code-1",
        codeVerifier: generateCodeVerifier(),
        expectedState: state,
        actualState: state,
        expectedNonce: "expected-nonce",
      }),
    (err) => err instanceof KanidmAuthError && /nonce mismatch/i.test(err.message),
  );
});

test("Kanidm group mapping filters foreign domains and maps tenant readers vs editors", () => {
  const mapped = mapKanidmGroupsToScopes(
    {
      groups: [
        "artera_readers@idm.ncrmro.com",
        "wiki_editors@evil.example.com",
      ],
    },
    { allowedDomain: "idm.ncrmro.com" },
  );
  assert.deepEqual(mapped.scopes, ["read:artera"]);
  assert.equal(mapped.canPush, false);
});

// ---------------------------------------------------------------------------
// 4. Rippling SSO active employee attribution
// ---------------------------------------------------------------------------
test("Rippling active employee maps to WikiUser and attributes commit via serviceTokenSource", async () => {
  const claims = {
    employee_id: "rip_emp_42",
    email: "alice@unsupervised.com",
    given_name: "Alice",
    family_name: "Chen",
    department: "Engineering",
    groups: ["client-artera"],
    employment_status: "active",
  };

  const { user, commitIdentity } = await attributeRipplingCommit({
    claims,
    serviceToken: "forgejo-org-service-token",
  });

  assert.equal(user.id, "alice@unsupervised.com");
  assert.equal(user.name, "Alice Chen");
  assert.equal(user.email, "alice@unsupervised.com");
  assert.equal(user.canPush, true);
  assert.deepEqual(user.scopes, ["read", "read:artera", "write"]);
  assert.deepEqual(commitIdentity, {
    token: "forgejo-org-service-token",
    author: {
      name: "Alice Chen",
      email: "alice@unsupervised.com",
    },
  });

  // Non-engineering department gets PR-proposal (`propose`, `canPush: false`)
  const productUser = mapRipplingClaimsToWikiUser({
    employee_id: "rip_emp_99",
    email: "bob@unsupervised.com",
    name: "Bob Rivera",
    department: "Product",
    groups: [],
    employment_status: "active",
  });
  assert.equal(productUser.canPush, false);
  assert.deepEqual(productUser.scopes, ["propose", "read"]);
});

// ---------------------------------------------------------------------------
// 5. Rippling terminated / non-active employee fail-closed rejection
// ---------------------------------------------------------------------------
test("Rippling blocks terminated, suspended, and missing-status employees fail-closed", async () => {
  for (const badStatus of ["terminated", "TERMINATED", "inactive", "suspended", "offboarded", "", undefined]) {
    const claims = {
      employee_id: "rip_emp_ex",
      email: "former@unsupervised.com",
      name: "Former Employee",
      department: "Engineering",
      groups: ["wiki-admins"],
      employment_status: badStatus,
    };

    assert.throws(
      () => mapRipplingClaimsToWikiUser(claims),
      TerminatedEmployeeError,
      `expected fail-closed rejection for status=${String(badStatus)}`,
    );

    await assert.rejects(
      () => attributeRipplingCommit({ claims, serviceToken: "forgejo-org-service-token" }),
      TerminatedEmployeeError,
    );
  }

  // AuthAdapter also fails closed for terminated users
  const adapter = createRipplingAuthAdapter({
    resolveClaims: async () => ({
      employee_id: "rip_emp_ex",
      email: "former@unsupervised.com",
      employment_status: "terminated",
    }),
  });
  await assert.rejects(() => adapter.getUser(new Request("https://wiki.unsupervised.com/"), {}), TerminatedEmployeeError);
});

// ---------------------------------------------------------------------------
// 6. MissingAuthorEmailError invariant
// ---------------------------------------------------------------------------
test("MissingAuthorEmailError blocks service-token commits when email is missing or blank", async () => {
  // Active Rippling employee without email
  await assert.rejects(
    () =>
      attributeRipplingCommit({
        claims: {
          employee_id: "rip_emp_no_email",
          name: "No Email",
          department: "Engineering",
          employment_status: "active",
        },
        serviceToken: "forgejo-org-service-token",
      }),
    MissingAuthorEmailError,
  );

  // Blank whitespace email also rejected
  await assert.rejects(
    () =>
      serviceTokenSource("forgejo-org-service-token").getCommitIdentity({
        id: "rip_emp_blank",
        name: "Blank Email",
        email: "   ",
        canPush: true,
      }),
    MissingAuthorEmailError,
  );

  // Kanidm user without email also rejected by serviceTokenSource
  const kanidmNoEmail = wikiUserFromKanidmClaims({
    sub: "sub-123",
    spn: "bot@idm.ncrmro.com",
    groups: ["wiki_editors@idm.ncrmro.com"],
  });
  await assert.rejects(
    () => serviceTokenSource("forgejo-service-pat").getCommitIdentity(kanidmNoEmail),
    MissingAuthorEmailError,
  );
});
