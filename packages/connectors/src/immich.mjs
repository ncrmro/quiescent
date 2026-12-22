// Server-agnostic Immich connector (albums, assets, people, metadata search, album creation).
// Supports Immich API keys (`x-api-key`) and PKCE Bearer tokens (`Authorization: Bearer ...`).

import {
  createConnectorClient,
  slugifyConnectorId,
  toConnectorGraphEdge,
  toConnectorGraphNode,
  toLiveHit,
} from "./core.mjs";

export function createImmichConnector({
  baseUrl,
  scheme = "immich",
  name = "immich",
  apiKey,
  accessToken,
  getAccessToken,
  dataBoundary = "local-only",
  fetch: fetchImpl = globalThis.fetch,
}) {
  const auth = {
    accessToken,
    getAccessToken,
    ...(apiKey ? { apiKey, apiKeyHeader: "x-api-key" } : {}),
  };

  const client = createConnectorClient({
    service: name,
    baseUrl,
    auth,
    fetch: fetchImpl,
  });

  const connector = {
    name,
    source: "immich",
    scheme: String(scheme || "immich").trim().toLowerCase(),
    baseUrl: client.baseUrl,
    dataBoundary,

    /** Check Immich server health (`GET /api/server/ping`). */
    async ping() {
      return client.request("/api/server/ping");
    },

    /** List albums accessible to the authenticated user. */
    async listAlbums({ shared } = {}) {
      const data = await client.request("/api/albums", {
        query: shared === undefined ? null : { shared: String(Boolean(shared)) },
      });
      return Array.isArray(data) ? data : [];
    },

    /** Fetch a single album with its assets. */
    async getAlbum(albumId) {
      return client.request(`/api/albums/${encodeURIComponent(String(albumId))}`);
    },

    /** Create an Immich album (structured write action primitive). */
    async createAlbum({ albumName, description = "", assetIds = [] } = {}) {
      if (!albumName || typeof albumName !== "string" || !albumName.trim()) {
        throw new Error("[immich] albumName is required");
      }
      return client.request("/api/albums", {
        method: "POST",
        body: {
          albumName: albumName.trim(),
          description,
          ...(Array.isArray(assetIds) && assetIds.length > 0 ? { assetIds } : {}),
        },
      });
    },

    /** List recognized people in Immich. */
    async listPeople() {
      const data = await client.request("/api/people");
      return Array.isArray(data?.people) ? data.people : Array.isArray(data) ? data : [];
    },

    /** Search assets by metadata (`POST /api/search/metadata`). */
    async searchMetadata({ query = "", description, city, withExif = true, page = 1, size = 20 } = {}) {
      const data = await client.request("/api/search/metadata", {
        method: "POST",
        body: {
          ...(query ? { originalFileName: query } : {}),
          ...(description ? { description } : {}),
          ...(city ? { city } : {}),
          withExif,
          page,
          size,
        },
      });
      return Array.isArray(data?.assets?.items) ? data.assets.items : [];
    },

    /**
     * Query Immich assets using server-side metadata filtering and pagination
     * across `assets.nextPage` until `limit` matches are collected.
     */
    async findAssets({ query = "", location = "", limit = 20, maxPages = 5 } = {}) {
      const qTerm = String(query || "").trim();
      const locTerm = String(location || "").trim().toLowerCase();
      const matched = [];
      let page = 1;

      while (matched.length < limit && page <= maxPages) {
        const data = await client.request("/api/search/metadata", {
          method: "POST",
          body: {
            ...(qTerm ? { description: qTerm } : {}),
            withExif: true,
            page,
            size: Math.min(Math.max(limit * 2, 25), 100),
          },
        });
        const items = Array.isArray(data?.assets?.items) ? data.assets.items : [];
        for (const asset of items) {
          if (locTerm) {
            const hay = [
              asset.originalFileName || "",
              asset.exifInfo?.description || "",
              asset.exifInfo?.city || "",
              asset.exifInfo?.state || "",
              asset.exifInfo?.country || "",
            ]
              .join(" ")
              .toLowerCase();
            if (!hay.includes(locTerm)) continue;
          }
          matched.push(asset);
          if (matched.length >= limit) break;
        }
        const nextPage = data?.assets?.nextPage;
        if (!nextPage || items.length === 0) break;
        page = Number(nextPage);
        if (!Number.isFinite(page) || page <= 1) break;
      }

      return matched;
    },

    /**
     * Fetch image thumbnail bytes via the shared connector client (preserving
     * PKCE/API-key auth, path validation, size cap, and timeout). Returns `null`
     * only on HTTP 404; propagates auth/server errors and rejects non-image MIME types.
     */
    async fetchThumbnail(assetId) {
      const id = String(assetId ?? "").trim();
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
        throw new Error(`[${name}] Invalid Immich asset ID: "${id}"`);
      }
      try {
        const res = await client.request(`/api/assets/${encodeURIComponent(id)}/thumbnail`, {
          binary: true,
          maxBytes: 2 * 1024 * 1024,
        });
        if (!res.contentType.toLowerCase().startsWith("image/")) {
          throw new Error(`[${name}] Unexpected thumbnail content-type: ${res.contentType}`);
        }
        return res;
      } catch (err) {
        if (err?.status === 404) return null;
        throw err;
      }
    },

    /** Delete an album by ID (useful for cleanup and management actions). */
    async deleteAlbum(albumId) {
      return client.request(`/api/albums/${encodeURIComponent(String(albumId))}`, {
        method: "DELETE",
      });
    },

    /** Project Immich albums into canonical Quiescent graph nodes. */
    albumsToGraphNodes(albums = []) {
      return albums.map((album) => {
        const id = String(album.id || album.albumName || "album");
        const uri = `${connector.scheme}://album/${id}`;
        return toConnectorGraphNode({
          connector: name,
          type: "PhotoAlbum",
          slug: slugifyConnectorId(id),
          label: album.albumName || id,
          text: album.description || "",
          dataBoundary,
          properties: {
            source: "immich",
            scheme: connector.scheme,
            uri,
            immichId: id,
            assetCount: album.assetCount ?? (Array.isArray(album.assets) ? album.assets.length : 0),
            shared: Boolean(album.shared),
            url: `${client.baseUrl}/albums/${encodeURIComponent(id)}`,
          },
          provenancePath: `PhotoAlbum/${id}`,
        });
      });
    },

    /** Project Immich assets into canonical Quiescent graph nodes. */
    assetsToGraphNodes(assets = []) {
      return assets.map((asset) => {
        const id = String(asset.id || asset.originalFileName || "asset");
        const uri = `${connector.scheme}://asset/${id}`;
        return toConnectorGraphNode({
          connector: name,
          type: "PhotoAsset",
          slug: slugifyConnectorId(id),
          label: asset.originalFileName || id,
          text: asset.exifInfo?.description || asset.exifInfo?.city || "",
          dataBoundary,
          properties: {
            source: "immich",
            scheme: connector.scheme,
            uri,
            immichId: id,
            mediaType: asset.type || "IMAGE",
            fileCreatedAt: asset.fileCreatedAt ?? null,
            ...(asset.exifInfo?.city ? { city: asset.exifInfo.city } : {}),
            ...(typeof asset.exifInfo?.latitude === "number" ? { latitude: asset.exifInfo.latitude } : {}),
            ...(typeof asset.exifInfo?.longitude === "number" ? { longitude: asset.exifInfo.longitude } : {}),
            ...(Array.isArray(asset.people) && asset.people.length > 0
              ? {
                  personIds: asset.people.map((p) => p?.id).filter(Boolean),
                  people: asset.people.map((p) => (typeof p === "string" ? p : p?.name)).filter(Boolean),
                }
              : {}),
            url: `${client.baseUrl}/photos/${encodeURIComponent(id)}`,
          },
          provenancePath: `PhotoAsset/${id}`,
        });
      });
    },

    /** Project albums, assets, and people into a canonical Quiescent graph `{ nodes, edges }`. */
    toGraph({ albums = [], assets = [], people = [] } = {}) {
      const nodesById = new Map();
      const edgesById = new Map();

      const upsert = (node) => {
        if (!nodesById.has(node.id)) nodesById.set(node.id, node);
      };
      const link = (from, to, type, provPath) => {
        if (!from || !to || from === to) return;
        const edge = toConnectorGraphEdge({
          connector: name,
          from,
          to,
          type,
          properties: { source: "immich" },
          provenancePath: provPath,
        });
        if (!edgesById.has(edge.id)) edgesById.set(edge.id, edge);
      };

      for (const album of albums) {
        const [albumNode] = connector.albumsToGraphNodes([album]);
        upsert(albumNode);
        for (const asset of Array.isArray(album.assets) ? album.assets : []) {
          const [assetNode] = connector.assetsToGraphNodes([asset]);
          upsert(assetNode);
          link(assetNode.id, albumNode.id, "InAlbum", albumNode.provenance.path);
        }
      }

      for (const asset of assets) {
        const [assetNode] = connector.assetsToGraphNodes([asset]);
        upsert(assetNode);
      }

      for (const person of people) {
        const pname = String(person.name || "").trim();
        if (!pname || !person.id) continue;
        const pnode = toConnectorGraphNode({
          connector: name,
          type: "Person",
          slug: `immich-${slugifyConnectorId(String(person.id))}`,
          label: pname,
          dataBoundary,
          properties: {
            source: "immich",
            scheme: connector.scheme,
            uri: `${connector.scheme}://person/${person.id}`,
            immichPersonId: person.id,
            url: `${client.baseUrl}/people/${encodeURIComponent(String(person.id))}`,
          },
          provenancePath: `Person/${person.id}`,
        });
        upsert(pnode);
      }

      return {
        nodes: [...nodesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        edges: [...edgesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      };
    },

    /** O(1) headline stats (photos, videos, usage bytes, and named people). */
    async stats({ timeoutMs } = {}) {
      const reqOpts = timeoutMs ? { timeoutMs } : {};
      let peopleFailed = false;
      const [serverStats, peopleRes] = await Promise.all([
        client.request("/api/server/statistics", reqOpts),
        client.request("/api/people", reqOpts).catch(() => {
          peopleFailed = true;
          return null;
        }),
      ]);
      const finiteOrZero = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };
      const rawPeople = Array.isArray(peopleRes) ? peopleRes : Array.isArray(peopleRes?.people) ? peopleRes.people : [];
      const namedPeople = rawPeople.filter((p) => typeof p?.name === "string" && p.name.trim().length > 0).length;
      return {
        source: "immich",
        status: peopleFailed ? "degraded" : "ok",
        counts: {
          photos: finiteOrZero(serverStats?.photos),
          videos: finiteOrZero(serverStats?.videos),
          usage_bytes: finiteOrZero(serverStats?.usage),
          ...(!peopleFailed ? { people: namedPeople } : {}),
        },
        updatedAt: new Date().toISOString(),
      };
    },

    /** Live search across Immich albums and assets returning normalized Quiescent hits. */
    async search({ query = "", limit = 10 } = {}) {
      const q = String(query ?? "").trim().toLowerCase();
      if (!q) return [];

      const [albums, assets] = await Promise.all([
        connector.listAlbums(),
        connector.searchMetadata({ query: q, size: limit }),
      ]);

      const hits = [];
      for (const album of albums) {
        const hay = `${album.albumName || ""} ${album.description || ""}`.toLowerCase();
        if (!hay.includes(q)) continue;
        const [node] = connector.albumsToGraphNodes([album]);
        hits.push(
          toLiveHit(node, {
            snippet: (album.description || `${node.properties.assetCount} asset(s)`).slice(0, 200),
            score: 1.0,
          }),
        );
      }

      for (const asset of assets) {
        const [node] = connector.assetsToGraphNodes([asset]);
        hits.push(
          toLiveHit(node, {
            snippet: (node.text || asset.originalFileName || "").slice(0, 200),
            score: 0.9,
          }),
        );
      }

      return hits.slice(0, limit);
    },
  };

  return connector;
}
