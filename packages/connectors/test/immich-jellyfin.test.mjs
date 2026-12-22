import test from "node:test";
import assert from "node:assert/strict";
import { createImmichConnector, createJellyfinConnector } from "../src/index.mjs";

test("@quiescent/connectors — Immich albums, metadata search, graph projection, and album creation", async () => {
  const calls = [];
  const mockFetch = async (urlStr, init) => {
    const url = new URL(urlStr);
    calls.push({ method: init.method, path: url.pathname, apiKey: init.headers["x-api-key"] });

    if (url.pathname === "/api/server/ping") {
      return new Response(JSON.stringify({ res: "pong" }), { status: 200 });
    }
    if (url.pathname === "/api/albums" && init.method === "GET") {
      return new Response(
        JSON.stringify([
          {
            id: "alb-1",
            albumName: "Orbital Greenhouse Photos",
            description: "Optical sensor calibration bench photos",
            assetCount: 2,
            shared: false,
            assets: [
              { id: "ast-1", originalFileName: "sensor-rig-01.jpg", type: "IMAGE" },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    if (url.pathname === "/api/albums" && init.method === "POST") {
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ id: "alb-new", albumName: body.albumName, description: body.description }),
        { status: 201 },
      );
    }
    if (url.pathname === "/api/search/metadata" && init.method === "POST") {
      return new Response(
        JSON.stringify({
          assets: {
            items: [{ id: "ast-1", originalFileName: "optical-sensor-01.jpg", type: "IMAGE" }],
          },
        }),
        { status: 200 },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const immich = createImmichConnector({
    baseUrl: "http://127.0.0.1:2283",
    apiKey: "immich-test-key",
    fetch: mockFetch,
  });

  const pong = await immich.ping();
  assert.equal(pong.res, "pong");

  const albums = await immich.listAlbums();
  assert.equal(albums.length, 1);

  const graph = immich.toGraph({ albums });
  assert.ok(graph.nodes.some((n) => n.id === "PhotoAlbum:alb-1" && n.properties.data_boundary === "local-only"));
  assert.ok(graph.nodes.some((n) => n.id === "PhotoAsset:ast-1"));
  assert.ok(graph.edges.some((e) => e.id === "PhotoAsset:ast-1->InAlbum->PhotoAlbum:alb-1"));

  const hits = await immich.search({ query: "optical" });
  assert.ok(hits.some((h) => h.id === "PhotoAlbum:alb-1" && h.uri === "immich://album/alb-1"));
  assert.ok(hits.some((h) => h.id === "PhotoAsset:ast-1" && h.uri === "immich://asset/ast-1"));

  const created = await immich.createAlbum({ albumName: "Field Test 2026", description: "Seeded" });
  assert.equal(created.id, "alb-new");
  assert.equal(calls[0].apiKey, "immich-test-key");
});

test("@quiescent/connectors — Jellyfin live search returns jf:// URIs", async () => {
  const mockFetch = async (urlStr) => {
    const url = new URL(urlStr);
    if (url.pathname === "/Users/u1/Items") {
      return new Response(
        JSON.stringify({
          TotalRecordCount: 1,
          Items: [
            {
              Id: "m-42",
              Name: "Orbital Documentary",
              Type: "Movie",
              Overview: "Optical telemetry mission log",
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const jf = createJellyfinConnector({
    baseUrl: "http://127.0.0.1:8096",
    apiKey: "jf-test-key",
    userId: "u1",
    fetch: mockFetch,
  });

  const hits = await jf.search({ query: "Orbital" });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].uri, "jf://movie/m-42");
  assert.equal(hits[0].source, "jellyfin");
  assert.equal(hits[0].data_boundary, "local-only");
});
