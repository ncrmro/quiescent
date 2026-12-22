import test from "node:test";
import assert from "node:assert/strict";
import { handleEntitySummaryRequest, handleStatsRequest } from "../src/stats.mjs";
import { DEFAULT_POLICY } from "../src/policy.mjs";

const authed = async () => ({ user: { id: "u1", name: "Nicholas", canPush: true } });
const unauthed = async () => null;

const policyWithStatsRoutes = {
  ...DEFAULT_POLICY,
  boundaries: {
    ...DEFAULT_POLICY.boundaries,
    tiers: {
      ...DEFAULT_POLICY.boundaries.tiers,
      upstream: {
        ...DEFAULT_POLICY.boundaries.tiers.upstream,
        allowlistRoutes: [
          ...(DEFAULT_POLICY.boundaries.tiers.upstream.allowlistRoutes || []),
          "/api/stats",
          "/api/entity-summary",
        ],
      },
    },
  },
};

test("handleStatsRequest enforces fail-closed 401, ignores spoofed x-client-tier, and checks source + dataBoundary", async () => {
  const connectors = [
    { source: "wiki", dataBoundary: "public", async stats() { return { source: "wiki", status: "ok", counts: { notes: 146 } }; } },
    { source: "wiki-private", dataBoundary: "local-only", async stats() { return { source: "wiki-private", status: "ok", counts: { secret: 9 } }; } },
    { source: "immich", dataBoundary: "local-only", async stats() { return { source: "immich", status: "ok", counts: { photos: 14820 } }; } },
    { source: "forgejo", dataBoundary: "local-only", async stats() { return { source: "forgejo", status: "ok", counts: { open_issues: 19 } }; } },
  ];

  // Missing authenticate -> 401
  const noAuthRes = await handleStatsRequest(new Request("https://wiki.test/api/stats"), { connectors });
  assert.equal(noAuthRes.status, 401);
  assert.equal(noAuthRes.headers.get("cache-control"), "private, no-store");

  // Unauthenticated or invalid caller shape -> 401
  assert.equal(
    (await handleStatsRequest(new Request("https://wiki.test/api/stats"), { authenticate: unauthed, connectors })).status,
    401,
  );
  assert.equal(
    (await handleStatsRequest(new Request("https://wiki.test/api/stats"), { authenticate: async () => ({}), connectors })).status,
    401,
  );

  // Default policy hides /api/stats on upstream tier (anti-enumeration 404 via evaluateBoundaryPolicy)
  const blockedRes = await handleStatsRequest(
    new Request("https://wiki.test/api/stats", { headers: { "x-client-tier": "local" } }),
    { authenticate: authed, connectors, policy: DEFAULT_POLICY },
  );
  assert.equal(blockedRes.status, 404);

  // Spoofed x-client-tier: local without server options.tier stays upstream & sees only public allowed sources
  const spoofedRes = await handleStatsRequest(
    new Request("https://wiki.test/api/stats", { headers: { "x-client-tier": "local" } }),
    { authenticate: authed, connectors, policy: policyWithStatsRoutes },
  );
  assert.equal(spoofedRes.status, 200);
  const spoofedJson = await spoofedRes.json();
  assert.equal(spoofedJson.tier, "upstream");
  assert.deepEqual(Object.keys(spoofedJson.stats), ["wiki"]);

  // Trusted server options.tier: "local" sees all connectors
  const localRes = await handleStatsRequest(new Request("https://wiki.test/api/stats"), {
    authenticate: authed,
    connectors,
    tier: "local",
    policy: DEFAULT_POLICY,
  });
  assert.equal(localRes.status, 200);
  const localJson = await localRes.json();
  assert.equal(localJson.stats.immich.counts.photos, 14820);
  assert.equal(localJson.stats.forgejo.counts.open_issues, 19);
});

test("handleEntitySummaryRequest enforces auth, anti-enumeration 404, canonical connector source, and no x-client-tier spoofing", async () => {
  const graph = {
    nodes: [
      { id: "Home:austin", type: "Home", label: "Austin", properties: { source: "wiki", data_boundary: "public" } },
      { id: "Home:secret-shed", type: "Home", label: "Shed", properties: { source: "wiki", data_boundary: "local-only" } },
      { id: "PhotoAsset:a1", type: "PhotoAsset", label: "Monstera", properties: { source: "immich", data_boundary: "local-only", uri: "immich://asset/a1" } },
      { id: "PhotoAsset:conn-only", type: "PhotoAsset", label: "Mis-tagged", properties: { connector: "immich", data_boundary: "public", uri: "immich://asset/c1" } },
      { id: "ForgejoIssue:i1", type: "ForgejoIssue", label: "#5 Sensor", properties: { source: "forgejo", data_boundary: "local-only", uri: "fj://ncrmro/wiki#5" } },
    ],
    edges: [
      { id: "e1", from: "PhotoAsset:a1", to: "Home:austin", type: "TakenAt" },
      { id: "e2", from: "ForgejoIssue:i1", to: "Home:austin", type: "TracksIssue" },
      { id: "e3", from: "PhotoAsset:conn-only", to: "Home:austin", type: "TakenAt" },
    ],
  };

  // Unauthenticated -> 401
  assert.equal(
    (await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:austin"), {
      authenticate: unauthed,
      graph,
      policy: policyWithStatsRoutes,
    })).status,
    401,
  );

  // Spoofed x-client-tier: local cannot bypass upstream anti-enumeration or source filtering
  const spoofHidden = await handleEntitySummaryRequest(
    new Request("https://wiki.test/api/entity-summary?id=Home:secret-shed", { headers: { "x-client-tier": "local" } }),
    { authenticate: authed, graph, policy: policyWithStatsRoutes },
  );
  assert.equal(spoofHidden.status, 404);

  const pubUpstream = await handleEntitySummaryRequest(
    new Request("https://wiki.test/api/entity-summary?id=Home:austin", { headers: { "x-client-tier": "local" } }),
    { authenticate: authed, graph, policy: policyWithStatsRoutes },
  );
  assert.equal(pubUpstream.status, 200);
  const pubJson = await pubUpstream.json();
  assert.equal(pubJson.tier, "upstream");
  // Neither local-only nor connector:"immich" nodes leak to upstream
  assert.equal(pubJson.counts.total, 0);

  // Trusted local tier sees full cross-source rollups and sample links
  const localRes = await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:austin"), {
    authenticate: authed,
    graph,
    tier: "local",
    policy: DEFAULT_POLICY,
  });
  assert.equal(localRes.status, 200);
  assert.equal(localRes.headers.get("cache-control"), "private, no-store");
  const localJson = await localRes.json();
  assert.equal(localJson.counts.total, 3);
  assert.deepEqual(localJson.counts.by_source, { immich: 2, forgejo: 1 });
  assert.equal(localJson.related_by_source.immich[0].uri, "immich://asset/a1");
  assert.equal(localJson.related_by_source.forgejo[0].uri, "fj://ncrmro/wiki#5");
});
