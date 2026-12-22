import test from "node:test";
import assert from "node:assert/strict";

import { handleLiveSearchRequest } from "../src/live-search.mjs";
import { DEFAULT_POLICY } from "../src/policy.mjs";
import { searchGraph } from "../../graph/src/search.mjs";
import { createForgejoConnector } from "../../connectors/src/forgejo.mjs";

function makeTestAuth({ apiTokens = [], pkceTokens = {} } = {}) {
  return async (request) => {
    const auth = request.headers.get("authorization") ?? "";
    const m = auth.match(/^Bearer\s+(.+)$/i);
    const token = m ? m[1].trim() : null;
    if (!token) return null;
    if (pkceTokens[token]) {
      return { user: pkceTokens[token], authMethod: "pkce", token };
    }
    if (apiTokens.includes(token)) {
      return { user: { id: "api-token-1", name: "API Token", canPush: false }, authMethod: "api-token", token };
    }
    return null;
  };
}

const sampleGraph = {
  schema_version: "1.0.0",
  root: "Project:orbital-greenhouse",
  nodes: [
    {
      id: "Project:orbital-greenhouse",
      type: "Project",
      label: "Orbital Greenhouse",
      text: "Optical sensor array calibration and telemetry pipeline.",
      properties: { data_boundary: "public" },
      provenance: { repo: "acme/wiki", path: "Project/orbital-greenhouse.md" },
    },
    {
      id: "Person:alex-chen",
      type: "Person",
      label: "Alex Chen",
      text: "Private contact notes on optical sensor calibration.",
      properties: { data_boundary: "private" },
      provenance: { repo: "acme/wiki", path: "Person/alex-chen.md" },
    },
  ],
  edges: [],
};

function createMockForgejo() {
  const mockFetch = async (urlStr) => {
    const url = new URL(urlStr);
    if (url.pathname === "/api/v1/repos/issues/search") {
      return new Response(
        JSON.stringify([
          {
            number: 1,
            title: "Calibrate optical sensor array",
            body: "Needs 24-hour thermal baseline calibration.",
            state: "open",
            html_url: "http://127.0.0.1:3100/partner-labs/telemetry/issues/1",
            repository: { full_name: "partner-labs/telemetry" },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.pathname === "/api/v1/repos/search") {
      return new Response(
        JSON.stringify({
          data: [
            {
              name: "telemetry",
              full_name: "partner-labs/telemetry",
              description: "Optical sensor telemetry ingest service",
              html_url: "http://127.0.0.1:3100/partner-labs/telemetry",
              owner: { login: "partner-labs" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  return createForgejoConnector({
    baseUrl: "http://127.0.0.1:3100",
    apiToken: "forgejo-test-token",
    fetch: mockFetch,
  });
}

test("live search fails closed (401) when unauthenticated, missing authenticate, or token is invalid", async () => {
  const forgejo = createMockForgejo();
  const authenticate = makeTestAuth({ apiTokens: ["secret-api-token"] });

  const resNoAuth = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical"),
    {
      graph: sampleGraph,
      searchGraph,
      tier: "local",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(resNoAuth.status, 401);
  assert.match(resNoAuth.headers.get("cache-control") ?? "", /private/);
  assert.match(resNoAuth.headers.get("cache-control") ?? "", /no-store/);

  const resNoAdapter = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer secret-api-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      tier: "local",
      connectors: [forgejo],
    },
  );
  assert.equal(resNoAdapter.status, 401);

  const resBadToken = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer wrong-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      tier: "local",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(resBadToken.status, 401);
});

test("live search authenticates API token and PKCE Bearer token and merges wiki + Forgejo hits", async () => {
  const forgejo = createMockForgejo();
  const authenticate = makeTestAuth({
    apiTokens: ["secret-api-token"],
    pkceTokens: {
      "pkce-jwt-token": { id: "alice@acme.test", name: "Alice", canPush: true },
    },
  });

  // 1. API token auth
  const apiRes = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer secret-api-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      tier: "local",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(apiRes.status, 200);
  const apiBody = await apiRes.json();
  assert.equal(apiBody.authMethod, "api-token");
  assert.ok(apiBody.results.wiki.some((h) => h.id === "Project:orbital-greenhouse"));
  assert.ok(apiBody.results.connectors.some((h) => h.id === "ForgejoIssue:partner-labs-telemetry-1"));
  assert.ok(apiBody.results.merged.some((h) => h.id === "ForgejoIssue:partner-labs-telemetry-1" && h.live === true));

  // 2. PKCE Bearer token auth
  const pkceRes = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer pkce-jwt-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      tier: "local",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(pkceRes.status, 200);
  const pkceBody = await pkceRes.json();
  assert.equal(pkceBody.authMethod, "pkce");
  assert.equal(pkceBody.caller, "alice@acme.test");
  assert.ok(pkceBody.results.connectors.length >= 1);
});

test("live search enforces upstream boundary tier (403 when allowSearch: false, excludes local-only connectors)", async () => {
  const forgejo = createMockForgejo();
  const authenticate = makeTestAuth({ apiTokens: ["secret-api-token"] });

  // Default upstream tier disallows search completely
  const denied = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer secret-api-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      policy: DEFAULT_POLICY,
      tier: "upstream",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(denied.status, 403);

  // Even if an upstream policy enables search, local-only connectors and private wiki nodes are excluded
  const customUpstreamPolicy = structuredClone(DEFAULT_POLICY);
  customUpstreamPolicy.boundaries.tiers.upstream.allowSearch = true;
  customUpstreamPolicy.boundaries.tiers.upstream.allowlistRoutes = ["/api/search/live"];

  const restricted = await handleLiveSearchRequest(
    new Request("http://localhost/api/search/live?q=optical", {
      headers: { Authorization: "Bearer secret-api-token" },
    }),
    {
      graph: sampleGraph,
      searchGraph,
      policy: customUpstreamPolicy,
      tier: "upstream",
      connectors: [forgejo],
      authenticate,
    },
  );
  assert.equal(restricted.status, 200);
  const body = await restricted.json();
  assert.equal(body.results.connectors.length, 0);
  assert.ok(body.results.wiki.every((h) => h.id !== "Person:alex-chen"));
  assert.ok(body.results.wiki.some((h) => h.id === "Project:orbital-greenhouse"));
});
