import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_POLICY,
  PolicyValidationError,
  buildCacheHeaders,
  evaluateBoundaryPolicy,
  intersectAllowedSourcesForTier,
  isPathX402Gated,
  isSourceAllowedForTier,
  loadPolicy,
  parsePolicy,
  validatePolicy,
} from "../src/policy.mjs";
import {
  createCloudflareWorkerHandler,
  verifyX402Payment,
} from "../src/cloudflare-worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

function createMockBucket(entries = {}) {
  const store = new Map(Object.entries(entries));
  return {
    async get(key) {
      if (!store.has(key)) return null;
      const val = store.get(key);
      const text = typeof val === "string" ? val : JSON.stringify(val);
      return {
        body: text,
        httpMetadata: {},
        async text() {
          return text;
        },
        async arrayBuffer() {
          return new TextEncoder().encode(text).buffer;
        },
      };
    },
  };
}

function createSpyCache() {
  const store = new Map();
  const calls = { match: 0, put: 0 };
  return {
    calls,
    async match(req) {
      calls.match++;
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      calls.put++;
      store.set(req.url, res.clone());
    },
  };
}

describe("quiescent.policy.json & Draft-07 schema validation", () => {
  it("loads and validates the root quiescent.policy.json and schema file", async () => {
    const policyPath = path.join(repoRoot, "quiescent.policy.json");
    const schemaPath = path.join(repoRoot, "schemas/quiescent.policy.schema.json");

    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    assert.equal(schema.$schema, "http://json-schema.org/draft-07/schema#");
    assert.deepEqual(schema.required, [
      "version",
      "site",
      "storage",
      "boundaries",
      "routes",
      "cache",
      "payment",
    ]);

    const policy = await loadPolicy(policyPath);
    assert.equal(policy.version, "1.0");
    assert.equal(policy.boundaries.defaultTier, "upstream");
    assert.equal(policy.cache.authenticated.cacheControl, "private, no-store");
    assert.deepEqual(policy.cache.authenticated.vary, ["Accept", "Authorization", "X-Payment"]);
    assert.equal(policy.payment.x402.payToEnv, "X402_PAY_TO");
    assert.equal(policy.payment.x402.facilitatorApiKeyEnv, "X402_FACILITATOR_API_KEY");
    assert.deepEqual(validatePolicy(policy), []);
  });

  it("rejects policies missing private, no-store or required Vary headers", () => {
    const broken = structuredClone(DEFAULT_POLICY);
    broken.cache.authenticated.cacheControl = "public, max-age=60";
    broken.cache.authenticated.vary = ["Accept"];
    assert.throws(() => parsePolicy(broken), PolicyValidationError);
    const errors = validatePolicy(broken);
    assert.ok(errors.some((e) => e.includes("private")));
    assert.ok(errors.some((e) => e.includes("authorization")));
    assert.ok(errors.some((e) => e.includes("x-payment")));
  });

  it("enforces local vs upstream boundary tiers fail-closed", () => {
    // Missing/unknown tier fails closed to upstream (requireAuth: true)
    const unauthUpstream = evaluateBoundaryPolicy(DEFAULT_POLICY, {
      tier: "unknown-spoofed",
      pathname: "/Organization/artera.md",
      authenticated: false,
    });
    assert.equal(unauthUpstream.allowed, false);
    assert.equal(unauthUpstream.status, 401);
    assert.equal(unauthUpstream.tier, "upstream");

    // Authenticated upstream allows allowlisted route, denies non-allowlisted & search
    const allowedOrg = evaluateBoundaryPolicy(DEFAULT_POLICY, {
      tier: "upstream",
      pathname: "/Organization/artera.md",
      authenticated: true,
    });
    assert.equal(allowedOrg.allowed, true);

    const deniedPerson = evaluateBoundaryPolicy(DEFAULT_POLICY, {
      tier: "upstream",
      pathname: "/Person/alice.md",
      authenticated: true,
    });
    assert.equal(deniedPerson.allowed, false);
    assert.equal(deniedPerson.status, 404);

    const deniedSearch = evaluateBoundaryPolicy(DEFAULT_POLICY, {
      tier: "upstream",
      pathname: "/api/search",
      authenticated: true,
      isSearch: true,
    });
    assert.equal(deniedSearch.allowed, false);
    assert.equal(deniedSearch.status, 403);

    // Local tier allows search, raw markdown, and private boundaries
    const localSearch = evaluateBoundaryPolicy(DEFAULT_POLICY, {
      tier: "local",
      pathname: "/api/search",
      authenticated: false,
      isSearch: true,
      dataBoundary: "private",
    });
    assert.equal(localSearch.allowed, true);
  });

  it("matches x402 gatedPaths and builds authenticated vs public cache headers", () => {
    assert.equal(isPathX402Gated(DEFAULT_POLICY, "/Idea/orbital-relay.md"), true);
    assert.equal(isPathX402Gated(DEFAULT_POLICY, "/Organization/artera.md"), false);

    const authHeaders = buildCacheHeaders(DEFAULT_POLICY, { authenticated: true });
    assert.equal(authHeaders["Cache-Control"], "private, no-store");
    assert.equal(authHeaders.Vary, "Accept, Authorization, X-Payment");

    const pubHeaders = buildCacheHeaders(DEFAULT_POLICY, { authenticated: false });
    assert.match(pubHeaders["Cache-Control"], /^public/);
  });
});

describe("Cloudflare Worker adapter (@quiescent/agent-routes/cloudflare)", () => {
  it("enforces Cache-Control: private, no-store and Vary BEFORE any CDN cache lookup or store", async () => {
    const spyCache = createSpyCache();
    const bucket = createMockBucket({
      "index.json": { total: 1, nodes: [] },
      "Organization/artera.md": "# Artera\n",
    });

    const worker = createCloudflareWorkerHandler({
      policy: DEFAULT_POLICY,
      getCache: () => spyCache,
    });

    // Authenticated upstream request MUST NOT touch caches.default at all
    const authedReq = new Request("https://wiki.ncrmro.com/Organization/artera.md", {
      headers: {
        Authorization: "Bearer secret-token",
        Accept: "text/markdown",
      },
    });
    const res = await worker.fetch(authedReq, {
      QUIESCENT_SNAPSHOTS: bucket,
      QUIESCENT_AUTH_TOKEN: "secret-token",
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("vary"), "Accept, Authorization, X-Payment");
    assert.equal(await res.text(), "# Artera\n");
    assert.equal(spyCache.calls.match, 0, "authenticated request must bypass CDN cache lookup");
    assert.equal(spyCache.calls.put, 0, "authenticated request must bypass CDN cache store");
  });

  it("caches unauthenticated public local-tier reads in CDN cache", async () => {
    const spyCache = createSpyCache();
    const bucket = createMockBucket({
      "index.json": { total: 2, nodes: [] },
    });

    const worker = createCloudflareWorkerHandler({
      policy: DEFAULT_POLICY,
      getCache: () => spyCache,
    });

    const req = new Request("https://wiki.ncrmro.com/index.json");
    const env = {
      QUIESCENT_SNAPSHOTS: bucket,
      QUIESCENT_DEFAULT_TIER: "local",
    };

    const first = await worker.fetch(req, env);
    assert.equal(first.status, 200);
    assert.match(first.headers.get("cache-control"), /^public/);
    assert.equal(spyCache.calls.match, 1);
    assert.equal(spyCache.calls.put, 1);

    const second = await worker.fetch(req, env);
    assert.equal(second.status, 200);
    assert.equal(spyCache.calls.match, 2);
    assert.equal(spyCache.calls.put, 1);
  });

  it("returns 402 Payment Required on x402-gated paths and verifies proof via facilitator hook", async () => {
    const spyCache = createSpyCache();
    const bucket = createMockBucket({
      "Idea/orbital-relay.md": "# Orbital Relay\nPaid agent content.\n",
    });

    let facilitatorCalledWith = null;
    const mockFetch = async (url, init) => {
      facilitatorCalledWith = { url, headers: init.headers, body: JSON.parse(init.body) };
      const ok = facilitatorCalledWith.body.proof === "valid-x402-proof";
      return new Response(JSON.stringify({ valid: ok }), {
        status: ok ? 200 : 402,
        headers: { "Content-Type": "application/json" },
      });
    };

    const worker = createCloudflareWorkerHandler({
      policy: DEFAULT_POLICY,
      getCache: () => spyCache,
      fetch: mockFetch,
    });

    const env = {
      QUIESCENT_SNAPSHOTS: bucket,
      QUIESCENT_DEFAULT_TIER: "local",
      X402_PAY_TO: "0x1111111111111111111111111111111111111111",
      X402_FACILITATOR_API_KEY: "fac_live_test_key",
    };

    // 1. Unpaid request -> 402 with PAYMENT-REQUIRED challenge & private, no-store
    const unpaid = await worker.fetch(new Request("https://wiki.ncrmro.com/Idea/orbital-relay.md"), env);
    assert.equal(unpaid.status, 402);
    assert.equal(unpaid.headers.get("cache-control"), "private, no-store");
    assert.equal(unpaid.headers.get("vary"), "Accept, Authorization, X-Payment");
    const encodedChallenge = unpaid.headers.get("payment-required");
    assert.ok(encodedChallenge);
    const decoded = JSON.parse(Buffer.from(encodedChallenge, "base64").toString("utf8"));
    assert.equal(decoded.accepts[0].payTo, env.X402_PAY_TO);
    assert.equal(decoded.accepts[0].amount, "1000");
    assert.equal(spyCache.calls.match, 0);

    // 2. Paid request with valid X-Payment proof -> facilitator verified -> 200 + PAYMENT-RESPONSE
    const paid = await worker.fetch(
      new Request("https://wiki.ncrmro.com/Idea/orbital-relay.md", {
        headers: { "X-Payment": "valid-x402-proof" },
      }),
      env,
    );
    assert.equal(paid.status, 200);
    assert.equal(paid.headers.get("cache-control"), "private, no-store");
    assert.ok(paid.headers.get("payment-response"));
    assert.equal(await paid.text(), "# Orbital Relay\nPaid agent content.\n");
    assert.equal(facilitatorCalledWith.headers.Authorization, "Bearer fac_live_test_key");
    assert.equal(facilitatorCalledWith.body.payTo, env.X402_PAY_TO);
    assert.equal(spyCache.calls.match, 0);
    assert.equal(spyCache.calls.put, 0);

    // 3. Direct verifyX402Payment returns false when secrets are missing
    const missingSecrets = await verifyX402Payment("valid-x402-proof", {
      pathname: "/Idea/orbital-relay.md",
      policy: DEFAULT_POLICY,
      env: {},
      fetchImpl: mockFetch,
    });
    assert.equal(missingSecrets, false);
  });

  it("ignores spoofed X-Client-Tier header when trustTierHeader is false", async () => {
    const bucket = createMockBucket({ "Person/alice.md": "# Alice\n" });
    const worker = createCloudflareWorkerHandler({
      policy: DEFAULT_POLICY,
      trustTierHeader: false,
    });

    const req = new Request("https://wiki.ncrmro.com/Person/alice.md", {
      headers: { "X-Client-Tier": "local" },
    });
    const res = await worker.fetch(req, { QUIESCENT_SNAPSHOTS: bucket });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  });

  it("rejects double-slash (//) and encoded traversal paths before x402 or R2 lookup", async () => {
    const bucket = createMockBucket({ "Idea/secret.md": "# Secret\n" });
    const worker = createCloudflareWorkerHandler({ policy: DEFAULT_POLICY });
    const env = { QUIESCENT_SNAPSHOTS: bucket, QUIESCENT_DEFAULT_TIER: "local" };

    for (const badPath of ["//Idea/secret", "/%2e%2e/secret", "/%2fsecret", "/Idea/%252e%252e/secret"]) {
      const evalRes = evaluateBoundaryPolicy(DEFAULT_POLICY, {
        tier: "local",
        pathname: badPath,
      });
      assert.equal(evalRes.allowed, false, `evaluateBoundaryPolicy must reject ${badPath}`);
      assert.equal(evalRes.status, 400);

      // Use a raw request-like object for `/%2e%2e/` since Node's `new Request()` eagerly
      // collapses `%2e%2e` via WHATWG URL parsing before the worker ever sees `request.url`.
      const req = badPath.includes("%2e")
        ? { method: "GET", url: `https://wiki.ncrmro.com${badPath}`, headers: new Headers() }
        : new Request(`https://wiki.ncrmro.com${badPath}`);
      const res = await worker.fetch(req, env);
      assert.equal(res.status, 400, `worker must reject ${badPath} with 400`);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    }
  });

  it("fails closed with 503 when X402_PAY_TO or X402_FACILITATOR_API_KEY is unset and catches facilitator errors", async () => {
    const bucket = createMockBucket({ "Idea/orbital-relay.md": "# Paid\n" });
    const worker = createCloudflareWorkerHandler({ policy: DEFAULT_POLICY });

    // Missing X402_PAY_TO -> 503 (never burn address 0x...dEaD)
    const missingPayTo = await worker.fetch(
      new Request("https://wiki.ncrmro.com/Idea/orbital-relay.md"),
      {
        QUIESCENT_SNAPSHOTS: bucket,
        QUIESCENT_DEFAULT_TIER: "local",
        X402_FACILITATOR_API_KEY: "fac_key",
      },
    );
    assert.equal(missingPayTo.status, 503);
    assert.equal(missingPayTo.headers.get("cache-control"), "private, no-store");
    assert.equal(missingPayTo.headers.get("vary"), "Accept, Authorization, X-Payment");
    const bodyText = await missingPayTo.text();
    assert.ok(!bodyText.includes("dEaD"));

    // Missing X402_FACILITATOR_API_KEY -> 503
    const missingKey = await worker.fetch(
      new Request("https://wiki.ncrmro.com/Idea/orbital-relay.md"),
      {
        QUIESCENT_SNAPSHOTS: bucket,
        QUIESCENT_DEFAULT_TIER: "local",
        X402_PAY_TO: "0x1111111111111111111111111111111111111111",
      },
    );
    assert.equal(missingKey.status, 503);

    // Network error in verifyX402Payment -> returns false cleanly
    const networkFail = await verifyX402Payment("proof-123", {
      pathname: "/Idea/orbital-relay.md",
      policy: DEFAULT_POLICY,
      env: {
        X402_PAY_TO: "0x1111111111111111111111111111111111111111",
        X402_FACILITATOR_API_KEY: "fac_key",
      },
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(networkFail, false);
  });

  it("validates allowSources and enforces isSourceAllowedForTier + /api/search source intersection", async () => {
    const policyPath = path.join(repoRoot, "quiescent.policy.json");
    const rootPolicy = await loadPolicy(policyPath);
    assert.deepEqual(rootPolicy.boundaries.tiers.local.allowSources, ["*"]);
    assert.deepEqual(rootPolicy.boundaries.tiers.upstream.allowSources, ["wiki", "eonmun", "trips"]);

    // DEFAULT_POLICY defaults: local -> ["*"], upstream -> ["wiki"]
    assert.equal(isSourceAllowedForTier(DEFAULT_POLICY, "local", "jellyfin"), true);
    assert.equal(isSourceAllowedForTier(DEFAULT_POLICY, "local", "home-finance"), true);
    assert.equal(isSourceAllowedForTier(DEFAULT_POLICY, "upstream", "wiki"), true);
    assert.equal(isSourceAllowedForTier(DEFAULT_POLICY, "upstream", "jellyfin"), false);
    assert.equal(isSourceAllowedForTier(DEFAULT_POLICY, "unknown-tier", "jellyfin"), false);
    assert.equal(isSourceAllowedForTier(rootPolicy, "upstream", "Trips"), true);
    assert.equal(isSourceAllowedForTier(rootPolicy, "upstream", "radarr"), false);

    // Intersecting requested sources with tier allowSources
    assert.deepEqual(intersectAllowedSourcesForTier(rootPolicy, "upstream", ["wiki", "radarr"]), ["wiki"]);
    assert.deepEqual(intersectAllowedSourcesForTier(rootPolicy, "upstream", ["radarr"]), []);
    assert.equal(intersectAllowedSourcesForTier(rootPolicy, "local", null), null);
    assert.deepEqual(intersectAllowedSourcesForTier(rootPolicy, "local", ["radarr", "wiki"]), ["radarr", "wiki"]);

    // Invalid allowSources rejected by validatePolicy
    const badPolicy = structuredClone(DEFAULT_POLICY);
    badPolicy.boundaries.tiers.upstream.allowSources = ["wiki", ""];
    assert.throws(() => parsePolicy(badPolicy), PolicyValidationError);

    // Cloudflare Worker /api/search parses ?sources=&types=&edgeTypes= and intersects with allowSources
    const graphSnapshot = {
      schema_version: "1.0.0",
      root: "Note:cinema",
      nodes: [
        {
          id: "Note:cinema",
          type: "Note",
          label: "Cinema Notes",
          text: "Denis Villeneuve science fiction notes.",
          properties: { source: "wiki", data_boundary: "public" },
          provenance: { repo: "ncrmro/wiki", path: "Note/cinema.md" },
        },
        {
          id: "MediaItem:arrival",
          type: "MediaItem",
          label: "Arrival",
          text: "Denis Villeneuve science fiction movie.",
          properties: { source: "jellyfin", data_boundary: "local-only" },
          provenance: { repo: "connector:jellyfin", path: "MediaItem/arrival" },
        },
      ],
      edges: [
        {
          id: "MediaItem:arrival->DirectedBy->Note:cinema",
          from: "MediaItem:arrival",
          to: "Note:cinema",
          type: "DirectedBy",
          properties: {},
          provenance: { repo: "connector:jellyfin", path: "DirectedBy/arrival" },
        },
      ],
    };

    const bucket = createMockBucket({ "graph.json": graphSnapshot });

    // Local tier: allows jellyfin + local-only boundary
    const localWorker = createCloudflareWorkerHandler({ policy: rootPolicy });
    const localSearchRes = await localWorker.fetch(
      new Request(
        "https://wiki.ncrmro.com/api/search?q=science&sources=jellyfin&types=MediaItem&edgeTypes=DirectedBy",
      ),
      { QUIESCENT_SNAPSHOTS: bucket, QUIESCENT_DEFAULT_TIER: "local" },
    );
    assert.equal(localSearchRes.status, 200);
    assert.equal(localSearchRes.headers.get("cache-control"), "private, no-store");
    const localPayload = await localSearchRes.json();
    assert.deepEqual(localPayload.filters.sources, ["jellyfin"]);
    assert.deepEqual(
      localPayload.results.map((r) => r.id),
      ["MediaItem:arrival"],
    );

    // Upstream tier with allowSearch enabled: requesting sources=wiki,jellyfin intersects to ["wiki"]
    const upstreamSearchPolicy = structuredClone(rootPolicy);
    upstreamSearchPolicy.boundaries.tiers.upstream.allowSearch = true;
    upstreamSearchPolicy.boundaries.tiers.upstream.allowlistRoutes.push("/api/search");
    const upstreamWorker = createCloudflareWorkerHandler({ policy: upstreamSearchPolicy });

    const upstreamRes = await upstreamWorker.fetch(
      new Request("https://wiki.ncrmro.com/api/search?q=science&sources=wiki,jellyfin", {
        headers: { Authorization: "Bearer tok" },
      }),
      { QUIESCENT_SNAPSHOTS: bucket, QUIESCENT_AUTH_TOKEN: "tok" },
    );
    assert.equal(upstreamRes.status, 200);
    assert.equal(upstreamRes.headers.get("cache-control"), "private, no-store");
    const upstreamPayload = await upstreamRes.json();
    assert.deepEqual(upstreamPayload.filters.sources, ["wiki"]);
    assert.deepEqual(
      upstreamPayload.results.map((r) => r.id),
      ["Note:cinema"],
    );

    // Requesting only disallowed source on upstream returns 0 results (fail-closed)
    const blockedRes = await upstreamWorker.fetch(
      new Request("https://wiki.ncrmro.com/api/search?q=science&sources=jellyfin", {
        headers: { Authorization: "Bearer tok" },
      }),
      { QUIESCENT_SNAPSHOTS: bucket, QUIESCENT_AUTH_TOKEN: "tok" },
    );
    assert.equal(blockedRes.status, 200);
    const blockedPayload = await blockedRes.json();
    assert.deepEqual(blockedPayload.filters.sources, []);
    assert.deepEqual(blockedPayload.results, []);
  });
});
