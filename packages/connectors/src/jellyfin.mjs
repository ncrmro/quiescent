// Server-agnostic Jellyfin connector (media libraries, items, playback state, favourites).
// Supports PKCE Bearer tokens, Jellyfin API keys (`X-Emby-Token`), or MediaBrowser auth headers.

import {
  createConnectorClient,
  slugifyConnectorId,
  toConnectorGraphEdge,
  toConnectorGraphNode,
  toLiveHit,
} from "./core.mjs";

function resolveJellyfinPersonEdgeType(personType) {
  const t = String(personType || "").toLowerCase();
  if (t === "director") return "DirectedBy";
  if (t === "writer") return "WrittenBy";
  if (t === "composer") return "ComposedBy";
  if (t === "producer") return "ProducedBy";
  if (t === "actor" || t === "gueststar") return "ActedIn";
  if (t === "artist" || t === "albumartist" || t === "performer") return "PerformedBy";
  return "RelatedTo";
}

export function createJellyfinConnector({
  baseUrl,
  scheme = "jf",
  apiKey,
  accessToken,
  getAccessToken,
  userId,
  clientName = "Quiescent",
  dataBoundary = "local-only",
  fetch: fetchImpl = globalThis.fetch,
}) {
  const normalizedScheme = String(scheme || "jf").trim().toLowerCase();
  const auth = {
    accessToken,
    getAccessToken,
    ...(apiKey ? { apiKey, apiKeyHeader: "X-Emby-Token" } : {}),
  };

  const client = createConnectorClient({
    service: "jellyfin",
    baseUrl,
    auth,
    defaultHeaders: {
      "X-Emby-Client": clientName,
    },
    fetch: fetchImpl,
  });

  function resolveUser(overrideUserId) {
    const uid = overrideUserId || userId;
    if (!uid) {
      throw new Error("[jellyfin] userId is required for user-scoped queries");
    }
    return encodeURIComponent(uid);
  }

  const connector = {
    name: "jellyfin",
    source: "jellyfin",
    scheme: normalizedScheme,
    baseUrl: client.baseUrl,
    dataBoundary,

    /** List media libraries (views) for a Jellyfin user. */
    async getLibraries(overrideUserId) {
      const uid = resolveUser(overrideUserId);
      const data = await client.request(`/Users/${uid}/Views`);
      return Array.isArray(data?.Items) ? data.Items : [];
    },

    /** Query media library items (movies, episodes, albums, playlists, etc.). */
    async getItems({
      userId: overrideUserId,
      parentId,
      includeItemTypes,
      searchTerm,
      isFavorite,
      limit = 50,
      startIndex = 0,
      recursive = true,
    } = {}) {
      const uid = resolveUser(overrideUserId);
      const data = await client.request(`/Users/${uid}/Items`, {
        query: {
          ParentId: parentId,
          IncludeItemTypes: Array.isArray(includeItemTypes)
            ? includeItemTypes.join(",")
            : includeItemTypes,
          SearchTerm: searchTerm,
          IsFavorite: isFavorite === undefined ? undefined : String(Boolean(isFavorite)),
          Limit: limit,
          StartIndex: startIndex,
          Recursive: String(Boolean(recursive)),
          Fields: "Overview,Path,MediaSources,UserData,Genres,People,Studios,Tags",
        },
      });
      return {
        totalRecordCount: data?.TotalRecordCount ?? 0,
        items: Array.isArray(data?.Items) ? data.Items : [],
      };
    },

    /** List active playback sessions (optionally filtered to a user). */
    async getPlaybackState(overrideUserId) {
      const sessions = await client.request("/Sessions");
      const list = Array.isArray(sessions) ? sessions : [];
      const uid = overrideUserId || userId;
      const filtered = uid ? list.filter((s) => s.UserId === uid) : list;
      return filtered.map((s) => ({
        sessionId: s.Id,
        userId: s.UserId,
        userName: s.UserName,
        client: s.Client,
        deviceName: s.DeviceName,
        isPaused: Boolean(s.PlayState?.IsPaused),
        positionTicks: s.PlayState?.PositionTicks ?? 0,
        nowPlayingItem: s.NowPlayingItem
          ? {
              id: s.NowPlayingItem.Id,
              name: s.NowPlayingItem.Name,
              type: s.NowPlayingItem.Type,
              runTimeTicks: s.NowPlayingItem.RunTimeTicks ?? null,
            }
          : null,
      }));
    },

    /** Project Jellyfin items into canonical Quiescent graph nodes. */
    toGraphNodes(items = []) {
      return items
        .filter((item) => item && (item.Id || item.Name))
        .map((item) => {
          const id = String(item.Id || item.Name);
          const itemKind = slugifyConnectorId(item.Type || "item");
          const uri = `${normalizedScheme}://${itemKind}/${id}`;
          return toConnectorGraphNode({
            connector: "jellyfin",
            type: "MediaItem",
            slug: `${itemKind}-${id}`,
            label: item.Name || id,
            text: item.Overview || "",
            dataBoundary,
            properties: {
              source: "jellyfin",
              scheme: normalizedScheme,
              uri,
              jellyfinId: item.Id,
              mediaType: item.Type,
              productionYear: item.ProductionYear ?? null,
              played: Boolean(item.UserData?.Played),
              isFavorite: Boolean(item.UserData?.IsFavorite),
              url: `${client.baseUrl}/web/index.html#!/details?id=${encodeURIComponent(id)}`,
              ...(Array.isArray(item.Genres) && item.Genres.length > 0 ? { genres: item.Genres } : {}),
              ...(Array.isArray(item.Tags) && item.Tags.length > 0 ? { tags: item.Tags } : {}),
            },
            provenancePath: `MediaItem/${id}`,
          });
        });
    },

    /** Toggle favorite state for a Jellyfin item (write action primitive). */
    async setFavorite(itemId, isFavorite = true, overrideUserId) {
      const uid = resolveUser(overrideUserId);
      return client.request(
        `/Users/${uid}/FavoriteItems/${encodeURIComponent(String(itemId))}`,
        { method: isFavorite ? "POST" : "DELETE" },
      );
    },

    /** O(1) headline stats (movies, series, albums, songs via /Items/Counts). */
    async stats({ timeoutMs } = {}) {
      const data = await client.request("/Items/Counts", timeoutMs ? { timeoutMs } : {});
      const finiteOrZero = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };
      return {
        source: "jellyfin",
        status: "ok",
        counts: {
          movies: finiteOrZero(data?.MovieCount),
          series: finiteOrZero(data?.SeriesCount),
          albums: finiteOrZero(data?.AlbumCount),
          songs: finiteOrZero(data?.SongCount),
        },
        updatedAt: new Date().toISOString(),
      };
    },

    /** Live search across Jellyfin media items returning normalized Quiescent hits. */
    async search({ query = "", limit = 10, userId: overrideUserId } = {}) {
      const q = String(query ?? "").trim();
      if (!q) return [];
      let items = [];
      if (overrideUserId || userId) {
        const res = await connector.getItems({ userId: overrideUserId, searchTerm: q, limit });
        items = res.items;
      } else {
        const data = await client.request("/Items", {
          query: { SearchTerm: q, Recursive: "true", Limit: limit, Fields: "Overview,Genres,Tags" },
        });
        items = Array.isArray(data?.Items) ? data.Items : [];
      }
      return connector.toGraphNodes(items).map((node) =>
        toLiveHit(node, {
          snippet: (node.text || node.label || "").slice(0, 200),
          score: 1.0,
        }),
      );
    },

    /**
     * Project Jellyfin items into a canonical Quiescent graph `{ nodes, edges }`
     * with deduplicated Genre (`HasGenre`), Person (`DirectedBy`, `WrittenBy`,
     * `ComposedBy`, `ActedIn`, `ProducedBy`, `PerformedBy`), and Studio
     * (`ReleasedBy`) nodes and edges for multi-hop traversal.
     */
    toGraph(items = []) {
      const nodesById = new Map();
      const edgesById = new Map();

      const upsertNode = (node) => {
        if (!nodesById.has(node.id)) {
          nodesById.set(node.id, node);
        }
      };

      const addEdge = (from, to, type, properties, provenancePath) => {
        if (!from || !to || from === to) return;
        const edge = toConnectorGraphEdge({
          connector: "jellyfin",
          from,
          to,
          type,
          properties,
          provenancePath,
        });
        if (!edgesById.has(edge.id)) {
          edgesById.set(edge.id, edge);
        }
      };

      for (const item of items) {
        const [itemNode] = this.toGraphNodes([item]);
        upsertNode(itemNode);
        const itemProv = itemNode.provenance.path;

        // Genres -> Genre:<slug> + HasGenre
        const genreNames = new Set();
        for (const g of Array.isArray(item.Genres) ? item.Genres : []) {
          if (typeof g === "string" && g.trim()) genreNames.add(g.trim());
        }
        for (const g of Array.isArray(item.GenreItems) ? item.GenreItems : []) {
          if (g?.Name && String(g.Name).trim()) genreNames.add(String(g.Name).trim());
        }
        for (const genreName of genreNames) {
          const genreSlug = slugifyConnectorId(genreName);
          const genreNode = toConnectorGraphNode({
            connector: "jellyfin",
            type: "Genre",
            slug: genreSlug,
            label: genreName,
            provenancePath: `Genre/${genreSlug}`,
          });
          upsertNode(genreNode);
          addEdge(itemNode.id, genreNode.id, "HasGenre", {}, itemProv);
        }

        // People -> Person:<slug> + role-specific edges based on person.Type
        for (const person of Array.isArray(item.People) ? item.People : []) {
          const name = String(person?.Name || person?.name || "").trim();
          if (!name) continue;
          const personType = person?.Type || person?.type || "";
          const edgeType = resolveJellyfinPersonEdgeType(personType);
          const personSlug = slugifyConnectorId(name);
          const personNode = toConnectorGraphNode({
            connector: "jellyfin",
            type: "Person",
            slug: personSlug,
            label: name,
            provenancePath: `Person/${personSlug}`,
          });
          upsertNode(personNode);
          addEdge(
            itemNode.id,
            personNode.id,
            edgeType,
            {
              ...(personType ? { personType } : {}),
              ...(person?.Role ? { role: person.Role } : {}),
            },
            itemProv,
          );
        }

        // Studios -> Studio:<slug> + ReleasedBy
        for (const studio of Array.isArray(item.Studios) ? item.Studios : []) {
          const name =
            typeof studio === "string"
              ? studio.trim()
              : String(studio?.Name || studio?.name || "").trim();
          if (!name) continue;
          const studioSlug = slugifyConnectorId(name);
          const studioNode = toConnectorGraphNode({
            connector: "jellyfin",
            type: "Studio",
            slug: studioSlug,
            label: name,
            provenancePath: `Studio/${studioSlug}`,
          });
          upsertNode(studioNode);
          addEdge(itemNode.id, studioNode.id, "ReleasedBy", {}, itemProv);
        }
      }

      return {
        nodes: [...nodesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        edges: [...edgesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      };
    },
  };

  return connector;
}
