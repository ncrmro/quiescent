import test from "node:test";
import assert from "node:assert/strict";
import { handleEntitySummaryRequest, handleStatsRequest } from "../src/stats.mjs";
import { DEFAULT_POLICY } from "../src/policy.mjs";

const authed = async () => ({ user: { id: "u1", name: "Nicholas", canPush: true } });
const unauthed = async () => null;

test("handleStatsRequest enforces fail-closed 401, private cache headers, and tier allowSources", async () => {
  const connectors = [
    { source: "wiki", async stats() { return { source: "wiki", status: "ok", counts: { notes: 146 } }; } },
    { source: "immich", async stats() { return { source: "immich", status: "ok", counts: { photos: 14820 } }; } },
    { source: "forgejo", async stats() { return { source: "forgejo", status: "ok", counts: { open_issues: 19 } }; } },
  ];

  // Missing authenticate -> 401
  const noAuthRes = await handleStatsRequest(new Request("https://wiki.test/api/stats"), { connectors });
  assert.equal(noAuthRes.status, 401);
  assert.equal(noAuthRes.headers.get("cache-control"), "private, no-store");

  // Unauthenticated -> 401
  const denyRes = await handleStatsRequest(new Request("https://wiki.test/api/stats"), {
    authenticate: unauthed,
    connectors,
  });
  assert.equal(denyRes.status, 401);

  // Upstream tier only sees allowSources (wiki), never immich/forgejo
  const upstreamRes = await handleStatsRequest(new Request("https://wiki.test/api/stats"), {
    authenticate: authed,
    connectors,
    tier: "upstream",
    policy: DEFAULT_POLICY,
  });
  assert.equal(upstreamRes.status, 200);
  const upstreamJson = await upstreamRes.json();
  assert.deepEqual(Object.keys(upstreamJson.stats), ["wiki"]);

  // Local tier sees all connectors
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

test("handleEntitySummaryRequest enforces auth, anti-enumeration 404 on local-only, and returns cross-source rollups", async () => {
  const graph = {
    nodes: [
      { id: "Home:austin", type: "Home", label: "Austin", properties: { source: "wiki", data_boundary: "public" } },
      { id: "Home:secret-shed", type: "Home", label: "Shed", properties: { source: "wiki", data_boundary: "local-only" } },
      { id: "PhotoAsset:a1", type: "PhotoAsset", label: "Monstera", properties: { source: "immich", data_boundary: "local-only", uri: "immich://asset/a1" } },
      { id: "ForgejoIssue:i1", type: "ForgejoIssue", label: "#5 Sensor", properties: { source: "forgejo", data_boundary: "local-only", uri: "fj://ncrmro/wiki#5" } },
    ],
    edges: [
      { id: "e1", from: "PhotoAsset:a1", to: "Home:austin", type: "TakenAt" },
      { id: "e2", from: "ForgejoIssue:i1", to: "Home:austin", type: "TracksIssue" },
    ],
  };

  // Unauthenticated -> 401
  const deny = await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:austin"), {
    authenticate: unauthed,
    graph,
  });
  assert.equal(deny.status, 401);

  // Upstream tier cannot enumerate local-only entity (404) and does not see local-only neighbors on public entity
  const hidden = await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:secret-shed"), {
    authenticate: authed,
    graph,
    tier: "upstream",
  });
  assert.equal(hidden.status, 404);

  const pubUpstream = await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:austin"), {
    authenticate: authed,
    graph,
    tier: "upstream",
  });
  assert.equal(pubUpstream.status, 200);
  const pubJson = await pubUpstream.json();
  assert.equal(pubJson.counts.total, 0);

  // Local tier sees full cross-source rollups and sample links
  const localRes = await handleEntitySummaryRequest(new Request("https://wiki.test/api/entity-summary?id=Home:austin"), {
    authenticate: authed,
    graph,
    tier: "local",
  });
  assert.equal(localRes.status, 200);
  assert.equal(localRes.headers.get("cache-control"), "private, no-store");
  const localJson = await localRes.json();
  assert.equal(localJson.counts.total, 2);
  assert.deepEqual(localJson.counts.by_source, { immich: 1, forgejo: 1 });
  assert.equal(localJson.related_by_source.immich[0].uri, "immich://asset/a1");
  assert.equal(localJson.related_by_source.forgejo[0].uri, "fj://ncrmro/wiki#5");
});
