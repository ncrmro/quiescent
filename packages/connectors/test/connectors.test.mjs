import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MissingAuthorEmailError, serviceTokenSource } from "@quiescent/auth-pkce";
import { SCHEMA_VERSION, queryGraph, searchGraph, validateGraph } from "../../graph/src/index.mjs";
import {
  ConnectorError,
  createArrConnector,
  createConnectorRegistry,
  createForgejoConnector,
  createGrafanaConnector,
  createJellyfinConnector,
  mergeGraphs,
  toConnectorGraphEdge,
  toConnectorGraphNode,
} from "../src/index.mjs";

function makeJsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("@quiescent/connectors — Jellyfin", () => {
  it("lists libraries, items, playback state, and projects canonical graph nodes", async () => {
    const seen = [];
    const mockFetch = async (url, init) => {
      seen.push({ url, headers: init.headers });
      if (url.includes("/Views")) {
        return makeJsonResponse({ Items: [{ Id: "lib-1", Name: "Movies" }] });
      }
      if (url.includes("/Items")) {
        return makeJsonResponse({
          TotalRecordCount: 1,
          Items: [
            {
              Id: "mov-42",
              Name: "Blade Runner",
              Type: "Movie",
              ProductionYear: 1982,
              Overview: "Replicants in 2019.",
              UserData: { Played: true, IsFavorite: true },
            },
          ],
        });
      }
      if (url.includes("/Sessions")) {
        return makeJsonResponse([
          {
            Id: "sess-1",
            UserId: "user-1",
            UserName: "nicholas",
            Client: "Jellyfin Web",
            DeviceName: "Firefox",
            PlayState: { IsPaused: false, PositionTicks: 12000000 },
            NowPlayingItem: { Id: "mov-42", Name: "Blade Runner", Type: "Movie", RunTimeTicks: 70000000 },
          },
        ]);
      }
      return makeJsonResponse({}, 404);
    };

    const jf = createJellyfinConnector({
      baseUrl: "https://media.ncrmro.com/",
      apiKey: "jf-secret-key",
      userId: "user-1",
      fetch: mockFetch,
    });

    const libs = await jf.getLibraries();
    assert.equal(libs.length, 1);
    assert.equal(seen[0].headers["X-Emby-Token"], "jf-secret-key");

    const { totalRecordCount, items } = await jf.getItems({ includeItemTypes: ["Movie"], isFavorite: true });
    assert.equal(totalRecordCount, 1);
    assert.equal(items[0].Name, "Blade Runner");
    const itemsCall = seen.find((c) => c.url.includes("/Items"));
    assert.match(itemsCall.url, /Fields=.*Genres.*People.*Studios.*Tags/);

    const playback = await jf.getPlaybackState();
    assert.equal(playback.length, 1);
    assert.equal(playback[0].nowPlayingItem.name, "Blade Runner");

    const nodes = jf.toGraphNodes(items);
    assert.equal(nodes[0].id, "MediaItem:movie-mov-42");
    assert.equal(nodes[0].properties.isFavorite, true);
  });
});

describe("@quiescent/connectors — *arrs (arr-mcp aligned)", () => {
  it("queries Radarr catalog, queue, and diagnoses a title", async () => {
    const seen = [];
    const mockFetch = async (url, init) => {
      seen.push({ url, headers: init.headers });
      if (url.endsWith("/api/v3/movie")) {
        return makeJsonResponse([
          { id: 7, title: "Blade Runner 2049", monitored: true, hasFile: false, year: 2017 },
        ]);
      }
      if (url.includes("/api/v3/queue")) {
        return makeJsonResponse({
          totalRecords: 1,
          records: [{ id: 99, title: "Blade.Runner.2049.2160p.REMUX" }],
        });
      }
      return makeJsonResponse({ version: "5.14.0" });
    };

    const radarr = createArrConnector({
      kind: "radarr",
      baseUrl: "http://radarr.media.svc:7878",
      apiKey: "radarr-key-123",
      fetch: mockFetch,
    });

    const diag = await radarr.diagnoseTitle("Blade");
    assert.equal(diag.service, "radarr");
    assert.equal(diag.inCatalog, true);
    assert.equal(diag.inQueue, true);
    assert.equal(seen[0].headers["X-Api-Key"], "radarr-key-123");

    const nodes = radarr.toGraphNodes(diag.catalogMatches);
    assert.equal(nodes[0].id, "MediaCatalogItem:radarr-7");
  });

  it("supports Prowlarr with empty queue and rejects unknown *arr kinds", async () => {
    const prowlarr = createArrConnector({
      kind: "prowlarr",
      baseUrl: "http://prowlarr.media.svc:9696",
      apiKey: "prowlarr-key",
      fetch: async () => makeJsonResponse([{ id: 1, name: "NZBgeek" }]),
    });
    const queue = await prowlarr.getQueue();
    assert.equal(queue.totalRecords, 0);
    assert.throws(() => createArrConnector({ kind: "unknown", baseUrl: "http://x" }));
  });
});

describe("@quiescent/connectors — Forgejo (Ocean Envoy X-WEBAUTH-USER + PKCE + serviceTokenSource)", () => {
  it("enforces header exclusivity (Authorization vs X-WEBAUTH-USER), redirect:error, path traversal rejection, and serviceTokenSource attribution", async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body, redirect: init.redirect });
      if (url.includes("/raw/")) {
        return new Response("# Artera\n", { status: 200 });
      }
      if (url.includes("/issues")) {
        return makeJsonResponse([{ number: 42, title: "Add snapshots", state: "open", body: "Details" }]);
      }
      if (url.includes("/contents/")) {
        return makeJsonResponse({ commit: { sha: "abc123" } }, 201);
      }
      return makeJsonResponse([]);
    };

    // 1. When PKCE Bearer is set, Authorization takes precedence and X-WEBAUTH-USER is NOT sent.
    const forgejo = createForgejoConnector({
      baseUrl: "https://git.ncrmro.com",
      getAccessToken: async () => "pkce-jwt-token",
      webAuthUser: "ncrmro",
      serviceTokenSource: serviceTokenSource("forgejo-svc-pat"),
      fetch: mockFetch,
    });

    const raw = await forgejo.getRawFile("ncrmro", "wiki", "Organization/artera.md");
    assert.equal(raw, "# Artera\n");
    assert.equal(calls[0].headers.Authorization, "Bearer pkce-jwt-token");
    assert.equal(calls[0].headers["X-WEBAUTH-USER"], undefined);
    assert.equal(calls[0].redirect, "error");

    // 2. When only webAuthUser is configured (no Bearer), X-WEBAUTH-USER IS sent on reads,
    //    and stripped on commitFile where Authorization: token ... is sent.
    const envoyForgejo = createForgejoConnector({
      baseUrl: "https://git.ncrmro.com",
      webAuthUser: "ncrmro",
      serviceTokenSource: serviceTokenSource("forgejo-svc-pat"),
      fetch: mockFetch,
    });
    const issues = await envoyForgejo.listIssues("ncrmro", "quiescent");
    assert.equal(issues.length, 1);
    const issuesCall = calls.find((c) => c.url.includes("/issues"));
    assert.equal(issuesCall.headers["X-WEBAUTH-USER"], "ncrmro");
    assert.equal(issuesCall.headers.Authorization, undefined);
    const issueNodes = envoyForgejo.issuesToGraphNodes("ncrmro", "quiescent", issues);
    assert.equal(issueNodes[0].id, "ForgejoIssue:ncrmro-quiescent-42");

    // Attributed commit succeeds when user has email and strips X-WEBAUTH-USER
    const commitRes = await envoyForgejo.commitFile({
      owner: "ncrmro",
      repo: "wiki",
      filePath: "Organization/artera.md",
      content: "# Artera Updated\n",
      message: "docs: update artera",
      user: { id: "nicholas", name: "Nicholas Romero", email: "nicholas@ncrmro.com" },
    });
    assert.equal(commitRes.commit.sha, "abc123");
    const commitCall = calls.find((c) => c.url.includes("/contents/"));
    assert.equal(commitCall.headers.Authorization, "token forgejo-svc-pat");
    assert.equal(commitCall.headers["X-WEBAUTH-USER"], undefined);
    assert.equal(commitCall.redirect, "error");
    const parsedBody = JSON.parse(commitCall.body);
    assert.equal(parsedBody.author.email, "nicholas@ncrmro.com");
    assert.match(parsedBody.message, /Co-authored-by: Nicholas Romero <nicholas@ncrmro.com>/);

    // 3. Path traversal (`..`) and non-http(s) baseUrl are rejected fail-closed
    await assert.rejects(
      () => forgejo.getRawFile("ncrmro", "wiki", "../../etc/passwd"),
      ConnectorError,
    );
    assert.throws(
      () => createForgejoConnector({ baseUrl: "file:///etc/passwd", fetch: mockFetch }),
      ConnectorError,
    );

    // 4. Fail-closed: missing user email throws MissingAuthorEmailError BEFORE any HTTP call
    const beforeCount = calls.length;
    await assert.rejects(
      () =>
        forgejo.commitFile({
          owner: "ncrmro",
          repo: "wiki",
          filePath: "Organization/artera.md",
          content: "bad",
          message: "anon",
          user: { id: "anon-user", name: "Anon" },
        }),
      MissingAuthorEmailError,
    );
    assert.equal(calls.length, beforeCount);
  });
});

describe("@quiescent/connectors — Grafana (data-lake ETL-only resident pattern)", () => {
  it("lists dashboards, flattens panels, and executes read-only /api/ds/query SQL", async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.includes("/api/search")) {
        return makeJsonResponse([
          { uid: "personal-lake", title: "Personal Data Lake", tags: ["data-lake", "duckdb"] },
        ]);
      }
      if (url.includes("/api/dashboards/uid/personal-lake")) {
        return makeJsonResponse({
          dashboard: {
            uid: "personal-lake",
            panels: [
              { id: 1, title: "Net Worth", type: "timeseries", datasource: { uid: "quack-ds" } },
              {
                id: 2,
                type: "row",
                panels: [{ id: 3, title: "Daily Steps", type: "stat", datasource: { uid: "quack-ds" } }],
              },
            ],
          },
        });
      }
      if (url.includes("/api/ds/query")) {
        return makeJsonResponse({ results: { A: { frames: [{ data: { values: [[12345]] } }] } } });
      }
      return makeJsonResponse({ message: "error" }, 500);
    };

    const grafana = createGrafanaConnector({
      baseUrl: "https://grafana.ncrmro.com",
      serviceToken: "glsa_resident_readonly",
      orgId: 1,
      fetch: mockFetch,
    });

    const dashboards = await grafana.listDashboards({ tag: "data-lake" });
    assert.equal(dashboards.length, 1);
    assert.equal(calls[0].headers.Authorization, "Bearer glsa_resident_readonly");
    assert.equal(calls[0].headers["X-Grafana-Org-Id"], "1");

    const panels = await grafana.listPanels("personal-lake");
    assert.deepEqual(
      panels.map((p) => p.title),
      ["Net Worth", "Daily Steps"],
    );

    const dsRes = await grafana.queryDatasource({
      datasourceUid: "quack-ds",
      rawSql: "SELECT count(*) FROM ncrmro.financial_records;",
    });
    assert.ok(dsRes.results.A);

    const nodes = grafana.dashboardsToGraphNodes(dashboards);
    assert.equal(nodes[0].id, "GrafanaDashboard:personal-lake");

    // Non-OK status surfaces as ConnectorError
    await assert.rejects(
      () => grafana.getDashboard("missing-uid"),
      (err) => err instanceof ConnectorError && err.status === 500 && err.service === "grafana",
    );
  });
});

describe("@quiescent/connectors — toGraph() rich media projections & 2-hop traversal", () => {
  it("projects deduplicated Genre, Person, and Studio/Network/Label nodes across Lidarr, Radarr, Sonarr, Jellyfin, and wiki nodes", async () => {
    const noopFetch = async () => makeJsonResponse([]);
    const lidarr = createArrConnector({
      kind: "lidarr",
      baseUrl: "http://lidarr.media.svc:8686",
      apiKey: "k",
      fetch: noopFetch,
    });
    const radarr = createArrConnector({
      kind: "radarr",
      baseUrl: "http://radarr.media.svc:7878",
      apiKey: "k",
      fetch: noopFetch,
    });
    const sonarr = createArrConnector({
      kind: "sonarr",
      baseUrl: "http://sonarr.media.svc:8989",
      apiKey: "k",
      fetch: noopFetch,
    });
    const jellyfin = createJellyfinConnector({
      baseUrl: "https://media.ncrmro.com",
      apiKey: "k",
      userId: "u1",
      fetch: noopFetch,
    });

    const lidarrGraph = lidarr.toGraph([
      {
        id: 101,
        artistName: "Miles Davis",
        overview: "Modal jazz trumpeter.",
        genres: ["Jazz", "Modal Jazz"],
        label: "Blue Note",
        monitored: true,
      },
      {
        id: 102,
        artistName: "John Coltrane",
        overview: "Spiritual and modal jazz saxophonist.",
        genres: ["Jazz", "Avant-Garde"],
        label: "Impulse!",
        monitored: true,
      },
    ]);

    // Deduplicated Genre:jazz shared by both Lidarr artists
    const jazzNodes = lidarrGraph.nodes.filter((n) => n.id === "Genre:jazz");
    assert.equal(jazzNodes.length, 1);
    assert.ok(
      lidarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:lidarr-101" && e.type === "HasGenre" && e.to === "Genre:jazz",
      ),
    );
    assert.ok(
      lidarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:lidarr-102" && e.type === "HasGenre" && e.to === "Genre:jazz",
      ),
    );
    assert.ok(
      lidarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:lidarr-101" && e.type === "ReleasedBy" && e.to === "Label:blue-note",
      ),
    );

    const radarrGraph = radarr.toGraph([
      {
        id: 7,
        title: "Blade Runner 2049",
        year: 2017,
        overview: "Officer K uncovers a buried secret.",
        genres: ["Science Fiction", "Neo-Noir"],
        director: "Denis Villeneuve",
        studio: "Alcon Entertainment",
        credits: [
          { personName: "Hampton Fancher", job: "Writer" },
          { personName: "Ridley Scott", job: "Executive Producer" },
          { personName: "Ryan Gosling", job: "Actor" },
        ],
      },
      {
        id: 8,
        title: "Dune",
        year: 2021,
        overview: "Paul Atreides travels to Arrakis.",
        genres: ["Science Fiction"],
        directors: ["Denis Villeneuve"],
        studio: "Legendary Pictures",
      },
    ]);

    // Deduplicated Person:denis-villeneuve and Genre:science-fiction
    assert.equal(radarrGraph.nodes.filter((n) => n.id === "Person:denis-villeneuve").length, 1);
    assert.equal(radarrGraph.nodes.filter((n) => n.id === "Genre:science-fiction").length, 1);
    assert.ok(
      radarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:radarr-7" && e.type === "WrittenBy" && e.to === "Person:hampton-fancher",
      ),
    );
    assert.ok(
      radarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:radarr-7" && e.type === "ProducedBy" && e.to === "Person:ridley-scott",
      ),
    );
    assert.ok(
      radarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:radarr-7" && e.type === "PerformedBy" && e.to === "Person:ryan-gosling",
      ),
    );

    const sonarrGraph = sonarr.toGraph([
      {
        id: 301,
        title: "Andor",
        year: 2022,
        genres: ["Science Fiction"],
        network: "Disney+",
      },
    ]);
    assert.ok(
      sonarrGraph.edges.some(
        (e) => e.from === "MediaCatalogItem:sonarr-301" && e.type === "ReleasedBy" && e.to === "Network:disney",
      ),
    );

    const jellyfinGraph = jellyfin.toGraph([
      {
        Id: "mov-arrival",
        Name: "Arrival",
        Type: "Movie",
        ProductionYear: 2016,
        Overview: "A linguist communicates with heptapods.",
        Genres: ["Science Fiction", "Drama"],
        Tags: ["linguistics", "first-contact"],
        People: [
          { Name: "Denis Villeneuve", Type: "Director" },
          { Name: "Eric Heisserer", Type: "Writer" },
          { Name: "Jóhann Jóhannsson", Type: "Composer" },
          { Name: "Amy Adams", Type: "Actor", Role: "Louise Banks" },
        ],
        Studios: [{ Name: "FilmNation Entertainment" }],
        UserData: { Played: true, IsFavorite: true },
      },
    ]);

    assert.ok(
      jellyfinGraph.edges.some(
        (e) => e.from === "MediaItem:movie-mov-arrival" && e.type === "DirectedBy" && e.to === "Person:denis-villeneuve",
      ),
    );
    assert.ok(
      jellyfinGraph.edges.some(
        (e) => e.from === "MediaItem:movie-mov-arrival" && e.type === "WrittenBy" && e.to === "Person:eric-heisserer",
      ),
    );
    assert.ok(
      jellyfinGraph.edges.some(
        (e) => e.from === "MediaItem:movie-mov-arrival" && e.type === "ComposedBy" && e.to === "Person:johann-johannsson",
      ),
    );
    assert.ok(
      jellyfinGraph.edges.some(
        (e) =>
          e.from === "MediaItem:movie-mov-arrival" &&
          e.type === "ActedIn" &&
          e.to === "Person:amy-adams" &&
          e.properties.role === "Louise Banks",
      ),
    );
    assert.ok(
      jellyfinGraph.edges.some(
        (e) =>
          e.from === "MediaItem:movie-mov-arrival" &&
          e.type === "ReleasedBy" &&
          e.to === "Studio:filmnation-entertainment",
      ),
    );

    // Merge Lidarr + Radarr + Sonarr + Jellyfin + a wiki Note node into one QuiescentGraph
    const wikiNote = {
      id: "Note:cinema-notes",
      type: "Note",
      label: "Cinema & Jazz Notes",
      text: "Favorite Denis Villeneuve sci-fi films and modal jazz records.",
      properties: {},
      provenance: { repo: "ncrmro/wiki", path: "Note/cinema-notes.md" },
    };
    const wikiEdge = {
      id: "Note:cinema-notes->RelatedTo->Person:denis-villeneuve",
      from: "Note:cinema-notes",
      to: "Person:denis-villeneuve",
      type: "RelatedTo",
      properties: {},
      provenance: { repo: "ncrmro/wiki", path: "Note/cinema-notes.md" },
    };

    const mergedNodes = new Map([[wikiNote.id, wikiNote]]);
    const mergedEdges = new Map([[wikiEdge.id, wikiEdge]]);
    for (const part of [lidarrGraph, radarrGraph, sonarrGraph, jellyfinGraph]) {
      for (const n of part.nodes) {
        if (!mergedNodes.has(n.id)) mergedNodes.set(n.id, n);
      }
      for (const e of part.edges) {
        if (!mergedEdges.has(e.id)) mergedEdges.set(e.id, e);
      }
    }

    const mergedGraph = {
      schema_version: SCHEMA_VERSION,
      root: "Note:cinema-notes",
      nodes: [...mergedNodes.values()],
      edges: [...mergedEdges.values()],
    };

    // Must pass canonical Draft-07 schema validation with zero errors
    assert.deepEqual(validateGraph(mergedGraph), []);

    // 2-hop traversal from Lidarr artist Miles Davis reaches John Coltrane via Genre:jazz
    const jazzSubgraph = queryGraph(mergedGraph, "MediaCatalogItem:lidarr-101", { hops: 2 });
    const jazzIds = new Set(jazzSubgraph.nodes.map((n) => n.id));
    assert.ok(jazzIds.has("Genre:jazz"));
    assert.ok(jazzIds.has("MediaCatalogItem:lidarr-102"));

    // 2-hop traversal from Radarr Blade Runner 2049 reaches Jellyfin Arrival, Radarr Dune,
    // Sonarr Andor, and the wiki Note via Person:denis-villeneuve & Genre:science-fiction!
    const scifiSubgraph = queryGraph(mergedGraph, "MediaCatalogItem:radarr-7", { hops: 2 });
    const scifiIds = new Set(scifiSubgraph.nodes.map((n) => n.id));
    assert.ok(scifiIds.has("Person:denis-villeneuve"));
    assert.ok(scifiIds.has("MediaItem:movie-mov-arrival"));
    assert.ok(scifiIds.has("MediaCatalogItem:radarr-8"));
    assert.ok(scifiIds.has("MediaCatalogItem:sonarr-301"));
    assert.ok(scifiIds.has("Note:cinema-notes"));

    // searchGraph finds Denis Villeneuve across merged graph
    const searchRes = await searchGraph(mergedGraph, "Denis Villeneuve", { mode: "lexical", limit: 5 });
    assert.equal(searchRes.results[0].id, "Person:denis-villeneuve");
  });
});

describe("@quiescent/connectors — Private-First Connector Registry & mergeGraphs", () => {
  it("sets properties.source and fail-closed data_boundary: local-only by default in toConnectorGraphNode", () => {
    const node = toConnectorGraphNode({
      connector: "jellyfin",
      type: "MediaItem",
      slug: "arrival",
      label: "Arrival",
    });
    assert.equal(node.properties.source, "jellyfin");
    assert.equal(node.properties.data_boundary, "local-only");

    const upstreamNode = toConnectorGraphNode({
      connector: "eonmun",
      type: "Document",
      slug: "public-post",
      label: "Public Post",
      dataBoundary: "upstream-ok",
    });
    assert.equal(upstreamNode.properties.source, "eonmun");
    assert.equal(upstreamNode.properties.data_boundary, "upstream-ok");
  });

  it("registers private ks-config-style connectors alongside public connectors, merges safely with wiki, and filters by sources/types/edgeTypes", async () => {
    const registry = createConnectorRegistry();

    // Private ks-config connector (strictly local-only, visibility: "private")
    const privateFinanceConnector = {
      name: "ks-home-finance",
      source: "home-finance",
      defaultBoundary: "local-only",
      visibility: "private",
      toGraph(records) {
        const nodes = [];
        const edges = [];
        for (const rec of records) {
          const itemNode = toConnectorGraphNode({
            connector: "home-finance",
            type: "FinanceRecord",
            slug: rec.id,
            label: rec.title,
            text: rec.notes,
            properties: { amount: rec.amount },
          });
          nodes.push(itemNode);
          if (rec.personId) {
            edges.push(
              toConnectorGraphEdge({
                connector: "home-finance",
                from: itemNode.id,
                to: rec.personId,
                type: "OwnedBy",
              }),
            );
          }
        }
        return { nodes, edges };
      },
    };

    // Public built-in style connector
    const publicTripsConnector = {
      name: "trips",
      source: "trips",
      defaultBoundary: "upstream-ok",
      visibility: "public",
      toGraph(trips) {
        return {
          nodes: trips.map((t) =>
            toConnectorGraphNode({
              connector: "trips",
              type: "TripStory",
              slug: t.slug,
              label: t.title,
              text: t.summary,
              dataBoundary: "upstream-ok",
            }),
          ),
          edges: trips.map((t) =>
            toConnectorGraphEdge({
              connector: "trips",
              from: `TripStory:${t.slug}`,
              to: t.personId,
              type: "TraveledBy",
            }),
          ),
        };
      },
    };

    registry.register(privateFinanceConnector);
    registry.register(publicTripsConnector);

    assert.equal(registry.list().length, 2);
    assert.deepEqual(
      registry.list({ visibility: "private" }).map((p) => p.name),
      ["ks-home-finance"],
    );
    assert.deepEqual(
      registry.list({ visibility: "public" }).map((p) => p.name),
      ["trips"],
    );

    // Reject duplicate registration or invalid visibility
    assert.throws(() => registry.register(privateFinanceConnector), ConnectorError);
    assert.throws(
      () => registry.register({ name: "bad", source: "bad", visibility: "internal", toGraph: () => ({ nodes: [], edges: [] }) }),
      ConnectorError,
    );

    const wikiBase = {
      schema_version: SCHEMA_VERSION,
      root: "Person:nicholas",
      nodes: [
        {
          id: "Person:nicholas",
          type: "Person",
          label: "Nicholas",
          text: "Home lab and Tokyo travel planner.",
          properties: { data_boundary: "public" },
          provenance: { repo: "ncrmro/wiki", path: "Person/nicholas.md" },
        },
      ],
      edges: [],
    };

    const financeProj = privateFinanceConnector.toGraph([
      {
        id: "tokyo-budget-2026",
        title: "Tokyo 2026 Budget",
        notes: "Private flight and hotel budget for Tokyo.",
        amount: 4200,
        personId: "Person:nicholas",
      },
    ]);
    const tripsProj = publicTripsConnector.toGraph([
      {
        slug: "tokyo-2026",
        title: "Tokyo 2026 Trip",
        summary: "Public itinerary for Tokyo museums and trains.",
        personId: "Person:nicholas",
      },
    ]);

    const merged = registry.mergeGraphs(wikiBase, [
      { ...financeProj, source: privateFinanceConnector.source, defaultBoundary: privateFinanceConnector.defaultBoundary },
      { ...tripsProj, source: publicTripsConnector.source, defaultBoundary: publicTripsConnector.defaultBoundary },
    ]);

    assert.deepEqual(validateGraph(merged), []);
    assert.equal(merged.nodes.length, 3);
    assert.equal(merged.edges.length, 2);

    const financeNode = merged.nodes.find((n) => n.id === "FinanceRecord:tokyo-budget-2026");
    assert.equal(financeNode.properties.source, "home-finance");
    assert.equal(financeNode.properties.data_boundary, "local-only");

    const tripNode = merged.nodes.find((n) => n.id === "TripStory:tokyo-2026");
    assert.equal(tripNode.properties.source, "trips");
    assert.equal(tripNode.properties.data_boundary, "upstream-ok");

    // Standalone mergeGraphs also enforces defaultBoundary when a raw projection omits it
    const rawMerged = mergeGraphs(wikiBase, [
      {
        source: "private-sensor",
        nodes: [
          {
            id: "SensorReading:living-room",
            type: "SensorReading",
            label: "Living Room CO2",
            text: "420 ppm",
            properties: {},
            provenance: { repo: "connector:private-sensor", path: "SensorReading/living-room" },
          },
        ],
        edges: [],
      },
    ]);
    const sensorNode = rawMerged.nodes.find((n) => n.id === "SensorReading:living-room");
    assert.equal(sensorNode.properties.source, "private-sensor");
    assert.equal(sensorNode.properties.data_boundary, "local-only");

    // Filter merged graph by sources, types, and edgeTypes
    const publicOnlySearch = await searchGraph(merged, "Tokyo", {
      mode: "lexical",
      sources: ["wiki", "trips"],
    });
    assert.ok(publicOnlySearch.results.every((r) => r.source !== "home-finance"));
    assert.ok(publicOnlySearch.results.some((r) => r.id === "TripStory:tokyo-2026"));

    const privateOnlySubgraph = queryGraph(merged, "Person:nicholas", {
      hops: 1,
      sources: ["home-finance"],
      types: ["FinanceRecord"],
      edgeTypes: ["OwnedBy"],
    });
    assert.deepEqual(
      privateOnlySubgraph.nodes.map((n) => n.id),
      ["FinanceRecord:tokyo-budget-2026", "Person:nicholas"],
    );
    assert.deepEqual(
      privateOnlySubgraph.edges.map((e) => e.type),
      ["OwnedBy"],
    );
  });
});
