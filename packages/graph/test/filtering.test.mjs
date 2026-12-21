import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SCHEMA_VERSION, queryGraph, validateGraph } from "../src/graph.mjs";
import { resolveNodeSource, searchGraph } from "../src/search.mjs";
import { DeterministicHashEmbeddingProvider } from "../src/embeddings.mjs";
import { buildAsOfQuery, buildPointInTimeSubgraphQuery } from "../src/bitemporal-sql.mjs";
import { createSnapshot, detectDuckDb, queryParquetWithDuckDb } from "../src/snapshot.mjs";

const hasDuckDb = detectDuckDb();

function buildMultiSourceGraph() {
  return {
    schema_version: SCHEMA_VERSION,
    root: "Note:cinema-guide",
    nodes: [
      {
        id: "Note:cinema-guide",
        type: "Note",
        label: "Cinema Guide",
        text: "Denis Villeneuve spacecraft science fiction films and jazz.",
        properties: {},
        provenance: { repo: "ncrmro/wiki", path: "Note/cinema-guide.md" },
      },
      {
        id: "Person:denis-villeneuve",
        type: "Person",
        label: "Denis Villeneuve",
        text: "Director of Arrival and Blade Runner 2049.",
        properties: { source: "Wiki" },
        provenance: { repo: "ncrmro/wiki", path: "Person/denis-villeneuve.md" },
      },
      {
        id: "MediaItem:arrival",
        type: "MediaItem",
        label: "Arrival",
        text: "Science fiction linguistics film directed by Denis Villeneuve.",
        properties: { connector: "Jellyfin", data_boundary: "local-only" },
        provenance: { repo: "connector:jellyfin", path: "MediaItem/arrival" },
      },
      {
        id: "MediaCatalogItem:radarr-7",
        type: "MediaCatalogItem",
        label: "Blade Runner 2049",
        text: "Science fiction neo-noir directed by Denis Villeneuve.",
        properties: { source: "radarr", connector: "radarr", data_boundary: "local-only" },
        provenance: { repo: "connector:radarr", path: "MediaCatalogItem/radarr-7" },
      },
      {
        id: "Genre:science-fiction",
        type: "Genre",
        label: "Science Fiction",
        text: "Science fiction genre.",
        properties: { source: "jellyfin", data_boundary: "local-only" },
        provenance: { repo: "connector:jellyfin", path: "Genre/science-fiction" },
      },
      {
        id: "TripLog:tokyo-2026",
        type: "TripLog",
        label: "Tokyo Science Museum",
        text: "Visited science museum in Tokyo.",
        properties: {},
        provenance: { repo: "ncrmro/trips", path: "TripLog/tokyo-2026.md", source: "Trips" },
      },
    ],
    edges: [
      {
        id: "Note:cinema-guide->RelatedTo->Person:denis-villeneuve",
        from: "Note:cinema-guide",
        to: "Person:denis-villeneuve",
        type: "RelatedTo",
        properties: {},
        provenance: { repo: "ncrmro/wiki", path: "Note/cinema-guide.md" },
      },
      {
        id: "MediaItem:arrival->DirectedBy->Person:denis-villeneuve",
        from: "MediaItem:arrival",
        to: "Person:denis-villeneuve",
        type: "DirectedBy",
        properties: { source: "jellyfin" },
        provenance: { repo: "connector:jellyfin", path: "DirectedBy/arrival" },
      },
      {
        id: "MediaCatalogItem:radarr-7->DirectedBy->Person:denis-villeneuve",
        from: "MediaCatalogItem:radarr-7",
        to: "Person:denis-villeneuve",
        type: "DirectedBy",
        properties: { source: "radarr" },
        provenance: { repo: "connector:radarr", path: "DirectedBy/radarr-7" },
      },
      {
        id: "MediaItem:arrival->HasGenre->Genre:science-fiction",
        from: "MediaItem:arrival",
        to: "Genre:science-fiction",
        type: "HasGenre",
        properties: { source: "jellyfin" },
        provenance: { repo: "connector:jellyfin", path: "HasGenre/arrival" },
      },
      {
        id: "MediaCatalogItem:radarr-7->HasGenre->Genre:science-fiction",
        from: "MediaCatalogItem:radarr-7",
        to: "Genre:science-fiction",
        type: "HasGenre",
        properties: { source: "radarr" },
        provenance: { repo: "connector:radarr", path: "HasGenre/radarr-7" },
      },
    ],
  };
}

describe("@quiescent/graph — cross-datasource filtering (sources, types, edgeTypes)", () => {
  it("resolveNodeSource normalizes properties.source, properties.connector, provenance.source, and defaults to wiki", () => {
    assert.equal(resolveNodeSource({ properties: { source: "Radarr" } }), "radarr");
    assert.equal(resolveNodeSource({ properties: { connector: "Jellyfin" } }), "jellyfin");
    assert.equal(resolveNodeSource({ provenance: { source: "Trips" } }), "trips");
    assert.equal(resolveNodeSource({ properties: {}, provenance: { repo: "ncrmro/wiki" } }), "wiki");
    assert.equal(resolveNodeSource(null), "wiki");
  });

  it("searchGraph pre-filters by sources, types, and edgeTypes before BM25 and RRF scoring", async () => {
    const graph = buildMultiSourceGraph();
    assert.deepEqual(validateGraph(graph), []);

    // Filter by single source string (case-insensitive)
    const jellyfinOnly = await searchGraph(graph, "science fiction Denis Villeneuve", {
      mode: "lexical",
      limit: 2,
      sources: "Jellyfin",
    });
    assert.ok(jellyfinOnly.results.length > 0);
    assert.ok(jellyfinOnly.results.every((r) => r.source === "jellyfin"));
    assert.ok(jellyfinOnly.results.some((r) => r.id === "MediaItem:arrival"));

    // Filter by sources array + types array
    const catalogOnly = await searchGraph(graph, "science fiction Denis Villeneuve", {
      mode: "lexical",
      limit: 5,
      sources: ["jellyfin", "radarr"],
      types: ["MediaCatalogItem"],
    });
    assert.deepEqual(
      catalogOnly.results.map((r) => r.id),
      ["MediaCatalogItem:radarr-7"],
    );

    // Filter by edgeTypes restricts to nodes incident to matching edges
    const hasGenreOnly = await searchGraph(graph, "science fiction Denis Villeneuve", {
      mode: "lexical",
      limit: 10,
      edgeTypes: ["HasGenre"],
    });
    const ids = new Set(hasGenreOnly.results.map((r) => r.id));
    assert.ok(ids.has("MediaItem:arrival"));
    assert.ok(ids.has("Genre:science-fiction"));
    assert.ok(!ids.has("Note:cinema-guide"));
    assert.ok(!ids.has("Person:denis-villeneuve"));

    // Hybrid search pre-filters before RRF so limit returns only matching hits
    const provider = new DeterministicHashEmbeddingProvider({ dimensions: 128 });
    const hybridTrips = await searchGraph(graph, "science", {
      mode: "hybrid",
      limit: 1,
      embeddingProvider: provider,
      sources: ["trips"],
    });
    assert.deepEqual(
      hybridTrips.results.map((r) => r.id),
      ["TripLog:tokyo-2026"],
    );

    // Explicit empty sources array fails closed with 0 results
    const emptyRes = await searchGraph(graph, "science", {
      mode: "hybrid",
      limit: 5,
      embeddingProvider: provider,
      sources: [],
    });
    assert.deepEqual(emptyRes.results, []);
  });

  it("queryGraph restricts BFS traversal by sources, types, and edgeTypes", () => {
    const graph = buildMultiSourceGraph();

    // Restrict to wiki source only: reaches Person:denis-villeneuve, blocks jellyfin/radarr
    const wikiSub = queryGraph(graph, "Note:cinema-guide", {
      hops: 3,
      sources: ["wiki"],
    });
    assert.deepEqual(
      wikiSub.nodes.map((n) => n.id),
      ["Note:cinema-guide", "Person:denis-villeneuve"],
    );

    // Restrict by edgeTypes: only RelatedTo + DirectedBy (excludes HasGenre -> Genre:science-fiction)
    const directedSub = queryGraph(graph, "Note:cinema-guide", {
      hops: 3,
      edgeTypes: ["RelatedTo", "DirectedBy"],
    });
    const directedIds = new Set(directedSub.nodes.map((n) => n.id));
    assert.ok(directedIds.has("Person:denis-villeneuve"));
    assert.ok(directedIds.has("MediaItem:arrival"));
    assert.ok(directedIds.has("MediaCatalogItem:radarr-7"));
    assert.ok(!directedIds.has("Genre:science-fiction"));
    assert.ok(directedSub.edges.every((e) => e.type === "RelatedTo" || e.type === "DirectedBy"));

    // Restrict by types: Person + MediaItem (excludes MediaCatalogItem and Genre)
    const typedSub = queryGraph(graph, "Note:cinema-guide", {
      hops: 3,
      types: ["Person", "MediaItem"],
    });
    const typedIds = new Set(typedSub.nodes.map((n) => n.id));
    assert.ok(typedIds.has("Note:cinema-guide"));
    assert.ok(typedIds.has("Person:denis-villeneuve"));
    assert.ok(typedIds.has("MediaItem:arrival"));
    assert.ok(!typedIds.has("MediaCatalogItem:radarr-7"));
    assert.ok(!typedIds.has("Genre:science-fiction"));
  });

  it("bitemporal-sql safely quotes sources and types in buildAsOfQuery and buildPointInTimeSubgraphQuery", () => {
    const asOfSql = buildAsOfQuery({
      table: "nodes",
      txTime: "2026-12-15T00:00:00Z",
      branch: "main",
      basePath: "/lake",
      sources: ["wiki", "o'reilly"],
      types: ["Person", "MediaItem"],
    });
    assert.ok(asOfSql.includes("'o''reilly'"), "single quotes must be SQL-escaped via sqlQuote");
    assert.ok(asOfSql.includes("LOWER(type) IN ('person', 'mediaitem')"));
    assert.ok(asOfSql.includes("json_extract_string(properties_json, '$.source')"));

    const subSql = buildPointInTimeSubgraphQuery({
      rootId: "Person:denis-villeneuve",
      txTime: "2026-12-15T00:00:00Z",
      branch: "main",
      basePath: "/lake",
      sources: ["jellyfin"],
      types: ["MediaItem"],
      edgeTypes: ["DirectedBy"],
    });
    assert.ok(subSql.includes("LOWER(type) IN ('directedby')"));
    assert.ok(subSql.includes("json_extract_string(n.properties_json, '$.source')"));
    assert.ok(subSql.includes("LOWER(n.type) IN ('mediaitem')"));

    // Empty arrays fail closed with 1 = 0
    const emptySql = buildAsOfQuery({
      table: "nodes",
      txTime: "2026-12-15T00:00:00Z",
      sources: [],
    });
    assert.ok(emptySql.includes("1 = 0"));

    // End-to-end DuckDB execution when duckdb CLI is available
    if (hasDuckDb) {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "qgraph-filter-sql-"));
      try {
        const graph = buildMultiSourceGraph();
        createSnapshot(graph, {
          outDir,
          commitSha: "snapfilter1",
          branch: "main",
          txTime: "2026-12-01T00:00:00Z",
        });

        const jellyfinRows = queryParquetWithDuckDb(
          buildAsOfQuery({
            table: "nodes",
            txTime: "2026-12-05T00:00:00Z",
            branch: "main",
            basePath: outDir,
            sources: ["jellyfin"],
            types: ["MediaItem"],
          }),
        );
        assert.deepEqual(
          jellyfinRows.map((r) => r.id),
          ["MediaItem:arrival"],
        );

        const subRows = queryParquetWithDuckDb(
          buildPointInTimeSubgraphQuery({
            rootId: "Person:denis-villeneuve",
            txTime: "2026-12-05T00:00:00Z",
            branch: "main",
            basePath: outDir,
            sources: ["radarr"],
            types: ["MediaCatalogItem"],
            edgeTypes: ["DirectedBy"],
          }),
        );
        assert.deepEqual(
          subRows.map((r) => r.id),
          ["MediaCatalogItem:radarr-7"],
        );
      } finally {
        fs.rmSync(outDir, { recursive: true, force: true });
      }
    }
  });
});
