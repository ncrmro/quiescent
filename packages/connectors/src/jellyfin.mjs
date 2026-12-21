// Server-agnostic Jellyfin connector (media libraries, items, playback state, favourites).
// Supports PKCE Bearer tokens, Jellyfin API keys (`X-Emby-Token`), or MediaBrowser auth headers.

import {
  createConnectorClient,
  slugifyConnectorId,
  toConnectorGraphEdge,
  toConnectorGraphNode,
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
  apiKey,
  accessToken,
  getAccessToken,
  userId,
  clientName = "Quiescent",
  fetch: fetchImpl = globalThis.fetch,
}) {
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

  return {
    name: "jellyfin",
    baseUrl: client.baseUrl,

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
      return items.map((item) =>
        toConnectorGraphNode({
          connector: "jellyfin",
          type: "MediaItem",
          slug: `${item.Type || "item"}-${item.Id || item.Name}`,
          label: item.Name || item.Id,
          text: item.Overview || "",
          properties: {
            jellyfinId: item.Id,
            mediaType: item.Type,
            productionYear: item.ProductionYear ?? null,
            played: Boolean(item.UserData?.Played),
            isFavorite: Boolean(item.UserData?.IsFavorite),
            ...(Array.isArray(item.Genres) && item.Genres.length > 0 ? { genres: item.Genres } : {}),
            ...(Array.isArray(item.Tags) && item.Tags.length > 0 ? { tags: item.Tags } : {}),
          },
          provenancePath: `MediaItem/${item.Id}`,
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
}
