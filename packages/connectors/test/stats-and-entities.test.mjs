import test from "node:test";
import assert from "node:assert/strict";
import {
  collectConnectorStats,
  createForgejoConnector,
  createImmichConnector,
  createJellyfinConnector,
  haversineMeters,
  projectEntityLinks,
} from "../src/index.mjs";

test("Forgejo, Immich, and Jellyfin stats() return O(1) counts and collectConnectorStats isolates failures", async () => {
  const forgejo = createForgejoConnector({
    baseUrl: "https://git.example.test",
    serviceToken: "fj-tok",
    fetch: async (url) => {
      if (url.includes("/issues/search")) {
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Total-Count": "42" },
        });
      }
      if (url.includes("/user/repos")) {
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Total-Count": "17" },
        });
      }
      throw new Error(`unexpected forgejo url: ${url}`);
    },
  });

  const immich = createImmichConnector({
    baseUrl: "https://photos.example.test",
    apiKey: "im-key",
    fetch: async (url) => {
      if (url.endsWith("/api/server/statistics")) {
        return new Response(JSON.stringify({ photos: 14820, videos: 312, usage: 987654321 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/people")) {
        return new Response(JSON.stringify({ people: [{ id: "p1", name: "Alex" }, { id: "p2", name: "Johnny" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected immich url: ${url}`);
    },
  });

  const jellyfin = createJellyfinConnector({
    baseUrl: "https://media.example.test",
    apiKey: "jf-key",
    fetch: async (url) => {
      if (url.endsWith("/Items/Counts")) {
        return new Response(JSON.stringify({ MovieCount: 120, SeriesCount: 25, AlbumCount: 88, SongCount: 950 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected jellyfin url: ${url}`);
    },
  });

  const broken = {
    source: "cad-workshop",
    async stats() {
      throw new Error("upstream offline");
    },
  };

  const res = await collectConnectorStats([forgejo, immich, jellyfin, broken], { timeoutMs: 500 });
  assert.deepEqual(res.stats.forgejo.counts, { open_issues: 42, repos: 17 });
  assert.deepEqual(res.stats.immich.counts, { photos: 14820, videos: 312, usage_bytes: 987654321, people: 2 });
  assert.deepEqual(res.stats.jellyfin.counts, { movies: 120, series: 25, albums: 88, songs: 950 });
  assert.equal(res.stats["cad-workshop"].status, "degraded");
  assert.deepEqual(res.degraded_sources, ["cad-workshop"]);
});

test("projectEntityLinks joins Immich photos to Person and Home nodes and supports custom pluggable matchers", () => {
  assert.ok(haversineMeters(30.2672, -97.7431, 30.2673, -97.7431) < 20);

  const wikiGraph = {
    nodes: [
      { id: "Person:johnny", type: "Person", label: "Johnny", properties: { immich_person_id: "imm-p-9" } },
      { id: "Person:alex", type: "Person", label: "Alex", properties: {} },
      { id: "Home:austin", type: "Home", label: "Austin House", properties: { lat: 30.2672, lon: -97.7431, radius_m: 300, city: "Austin" } },
      { id: "Project:nas-enclosure", type: "Project", label: "NAS Enclosure", properties: { cad_project: "nas-enclosure" } },
    ],
  };

  const connectorNodes = [
    {
      id: "PhotoAsset:a1",
      type: "PhotoAsset",
      label: "Garden photo",
      properties: { source: "immich", personIds: ["imm-p-9"], people: ["Alex"], latitude: 30.2675, longitude: -97.7432 },
      provenance: { source: "immich", path: "PhotoAsset/a1" },
    },
    {
      id: "CadModel:enclosure-v3",
      type: "CadModel",
      label: "Enclosure v3 STEP",
      properties: { source: "workshop", projectSlug: "nas-enclosure" },
      provenance: { source: "workshop", path: "CadModel/enclosure-v3" },
    },
  ];

  const cadMatcher = (wikiNode, connNode) =>
    wikiNode.type === "Project" && wikiNode.properties?.cad_project === connNode.properties?.projectSlug
      ? { type: "ProducesArtifact", properties: { match: "cad_project" } }
      : null;

  const edges = projectEntityLinks(wikiGraph, connectorNodes, {
    matchers: [
      ...[],
      // default + custom pluggable matcher
      (w, c) => (w.type === "Person" && w.properties?.immich_person_id && c.properties?.personIds?.includes(w.properties.immich_person_id) ? { type: "Depicts" } : null),
      cadMatcher,
    ],
  });
  assert.ok(edges.some((e) => e.from === "PhotoAsset:a1" && e.to === "Person:johnny" && e.type === "Depicts"));
  assert.ok(edges.some((e) => e.from === "CadModel:enclosure-v3" && e.to === "Project:nas-enclosure" && e.type === "ProducesArtifact"));

  const defaultEdges = projectEntityLinks(wikiGraph, connectorNodes);
  assert.ok(defaultEdges.some((e) => e.from === "PhotoAsset:a1" && e.to === "Person:johnny" && e.type === "Depicts"));
  assert.ok(defaultEdges.some((e) => e.from === "PhotoAsset:a1" && e.to === "Person:alex" && e.type === "Depicts"));
  assert.ok(defaultEdges.some((e) => e.from === "PhotoAsset:a1" && e.to === "Home:austin" && e.type === "TakenAt"));
});

test("real immich.assetsToGraphNodes() output projects Depicts and TakenAt edges and respects stronger contradictory evidence", () => {
  const immich = createImmichConnector({
    baseUrl: "https://photos.example.test",
    apiKey: "im-key",
    fetch: async () => new Response("{}", { status: 200 }),
  });

  const wikiGraph = {
    nodes: [
      { id: "Person:johnny", type: "Person", label: "Johnny", properties: { immich_person_id: "imm-p-9" } },
      { id: "Home:austin", type: "Home", label: "Austin House", properties: { lat: 30.2672, lon: -97.7431, radius_m: 300, city: "Austin" } },
    ],
  };

  const projectedNodes = immich.assetsToGraphNodes([
    {
      id: "asset-near",
      originalFileName: "greenhouse.jpg",
      exifInfo: { city: "Austin", latitude: 30.2674, longitude: -97.7432 },
      people: [{ id: "imm-p-9", name: "Johnny" }],
    },
    {
      id: "asset-far-same-city",
      originalFileName: "airport.jpg",
      exifInfo: { city: "Austin", latitude: 30.1945, longitude: -97.6699 },
      people: [{ id: "imm-p-other", name: "Johnny" }],
    },
  ]);

  const edges = projectEntityLinks(wikiGraph, projectedNodes);
  assert.ok(edges.some((e) => e.from === "PhotoAsset:asset-near" && e.to === "Person:johnny" && e.type === "Depicts"));
  assert.ok(edges.some((e) => e.from === "PhotoAsset:asset-near" && e.to === "Home:austin" && e.type === "TakenAt"));
  // Contradictory personId and outside-geofence coordinates must NOT fall back to weak name/city match
  assert.ok(!edges.some((e) => e.from === "PhotoAsset:asset-far-same-city" && e.to === "Person:johnny"));
  assert.ok(!edges.some((e) => e.from === "PhotoAsset:asset-far-same-city" && e.to === "Home:austin"));
});
