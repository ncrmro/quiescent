// Server-agnostic *arrs connector (Sonarr, Radarr, Lidarr, Prowlarr) aligned with arr-mcp.
// Uses X-Api-Key or PKCE Bearer auth and exposes unified catalog, queue, status, and diagnoseTitle().

import {
  createConnectorClient,
  slugifyConnectorId,
  toConnectorGraphEdge,
  toConnectorGraphNode,
} from "./core.mjs";

const ARR_SPECS = {
  sonarr: {
    apiPrefix: "/api/v3",
    catalogPath: "/series",
    queuePath: "/queue",
    labelField: "title",
    mediaKind: "Series",
  },
  radarr: {
    apiPrefix: "/api/v3",
    catalogPath: "/movie",
    queuePath: "/queue",
    labelField: "title",
    mediaKind: "Movie",
  },
  lidarr: {
    apiPrefix: "/api/v1",
    catalogPath: "/artist",
    queuePath: "/queue",
    labelField: "artistName",
    mediaKind: "Artist",
  },
  prowlarr: {
    apiPrefix: "/api/v1",
    catalogPath: "/indexer",
    queuePath: null,
    labelField: "name",
    mediaKind: "Indexer",
  },
};

function resolveArrCreditEdgeType(roleOrJob) {
  const r = String(roleOrJob || "").toLowerCase();
  if (r.includes("direct")) return "DirectedBy";
  if (r.includes("writ") || r.includes("screenplay") || r.includes("story")) return "WrittenBy";
  if (r.includes("produc")) return "ProducedBy";
  if (r.includes("compos")) return "ComposedBy";
  return "PerformedBy";
}

function normalizeNameList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : [value];
  return list
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      if (entry && typeof entry === "object") {
        return String(entry.name || entry.Name || entry.title || "").trim();
      }
      return "";
    })
    .filter(Boolean);
}

function resolveArrMediaKind(spec, item) {
  if (spec.mediaKind === "Artist" && (item.albumType || (item.title && !item.artistName))) {
    return "Album";
  }
  return spec.mediaKind;
}

export function createArrConnector({
  kind,
  baseUrl,
  apiKey,
  accessToken,
  getAccessToken,
  fetch: fetchImpl = globalThis.fetch,
}) {
  const normalizedKind = String(kind || "").toLowerCase();
  const spec = ARR_SPECS[normalizedKind];
  if (!spec) {
    throw new Error(
      `Unsupported *arr kind "${kind}". Expected one of: ${Object.keys(ARR_SPECS).join(", ")}`,
    );
  }

  const client = createConnectorClient({
    service: normalizedKind,
    baseUrl,
    auth: {
      accessToken,
      getAccessToken,
      ...(apiKey ? { apiKey, apiKeyHeader: "X-Api-Key" } : {}),
    },
    fetch: fetchImpl,
  });

  return {
    name: normalizedKind,
    kind: normalizedKind,
    baseUrl: client.baseUrl,

    /** Fetch service health / version info (`<apiPrefix>/system/status`). */
    async getSystemStatus() {
      return client.request(`${spec.apiPrefix}/system/status`);
    },

    /** Fetch the full catalog (series, movies, artists, or indexers). */
    async getCatalog() {
      const items = await client.request(`${spec.apiPrefix}${spec.catalogPath}`);
      return Array.isArray(items) ? items : [];
    },

    /** Fetch the active download/import queue (returns empty list for Prowlarr). */
    async getQueue({ page = 1, pageSize = 50 } = {}) {
      if (!spec.queuePath) return { totalRecords: 0, records: [] };
      const data = await client.request(`${spec.apiPrefix}${spec.queuePath}`, {
        query: { page, pageSize },
      });
      return {
        totalRecords: data?.totalRecords ?? (Array.isArray(data?.records) ? data.records.length : 0),
        records: Array.isArray(data?.records) ? data.records : [],
      };
    },

    /** Correlate catalog + queue for a title query (mirrors arr-mcp `diagnose_media`). */
    async diagnoseTitle(query) {
      const needle = String(query || "").toLowerCase().trim();
      const [catalog, queue] = await Promise.all([this.getCatalog(), this.getQueue()]);
      const catalogMatches = catalog.filter((item) =>
        String(item[spec.labelField] ?? "").toLowerCase().includes(needle),
      );
      const queueMatches = queue.records.filter((rec) =>
        String(rec.title ?? "").toLowerCase().includes(needle),
      );
      return {
        service: normalizedKind,
        query,
        inCatalog: catalogMatches.length > 0,
        inQueue: queueMatches.length > 0,
        catalogMatches,
        queueMatches,
      };
    },

    /** Project catalog entries into canonical Quiescent graph nodes. */
    toGraphNodes(items = []) {
      return items.map((item) => {
        const title = item[spec.labelField] || item.title || item.name || String(item.id);
        const mediaKind = resolveArrMediaKind(spec, item);
        return toConnectorGraphNode({
          connector: normalizedKind,
          type: "MediaCatalogItem",
          slug: `${normalizedKind}-${item.id ?? title}`,
          label: title,
          text: item.overview || "",
          properties: {
            arrService: normalizedKind,
            mediaKind,
            arrId: item.id,
            monitored: Boolean(item.monitored),
            hasFile: Boolean(item.hasFile),
            year: item.year ?? null,
            ...(Array.isArray(item.genres) && item.genres.length > 0 ? { genres: item.genres } : {}),
          },
          provenancePath: `${normalizedKind}/${item.id ?? title}`,
        });
      });
    },

    /**
     * Project catalog entries into a canonical Quiescent graph `{ nodes, edges }`
     * with deduplicated Genre (`HasGenre`), Person (`DirectedBy`, `WrittenBy`,
     * `ProducedBy`, `PerformedBy`, `ComposedBy`), and Studio/Network/Label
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
          connector: normalizedKind,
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
        for (const genreName of normalizeNameList(item.genres)) {
          const genreSlug = slugifyConnectorId(genreName);
          const genreNode = toConnectorGraphNode({
            connector: normalizedKind,
            type: "Genre",
            slug: genreSlug,
            label: genreName,
            provenancePath: `Genre/${genreSlug}`,
          });
          upsertNode(genreNode);
          addEdge(itemNode.id, genreNode.id, "HasGenre", {}, itemProv);
        }

        // People / credits -> Person:<slug> + role-specific edges
        const creditEntries = [];
        for (const name of normalizeNameList(item.director)) {
          creditEntries.push({ name, edgeType: "DirectedBy", role: "Director" });
        }
        for (const name of normalizeNameList(item.directors)) {
          creditEntries.push({ name, edgeType: "DirectedBy", role: "Director" });
        }
        for (const name of normalizeNameList(item.writer)) {
          creditEntries.push({ name, edgeType: "WrittenBy", role: "Writer" });
        }
        for (const name of normalizeNameList(item.writers)) {
          creditEntries.push({ name, edgeType: "WrittenBy", role: "Writer" });
        }
        for (const name of normalizeNameList(item.producer)) {
          creditEntries.push({ name, edgeType: "ProducedBy", role: "Producer" });
        }
        for (const name of normalizeNameList(item.producers)) {
          creditEntries.push({ name, edgeType: "ProducedBy", role: "Producer" });
        }
        for (const credit of [...(Array.isArray(item.credits) ? item.credits : []), ...(Array.isArray(item.people) ? item.people : [])]) {
          if (!credit) continue;
          const name =
            typeof credit === "string"
              ? credit.trim()
              : String(credit.personName || credit.name || credit.Name || "").trim();
          if (!name) continue;
          const role =
            typeof credit === "object"
              ? String(credit.job || credit.role || credit.Role || credit.type || credit.Type || "").trim()
              : "";
          creditEntries.push({
            name,
            edgeType: resolveArrCreditEdgeType(role),
            role: role || undefined,
          });
        }
        if (itemNode.properties.mediaKind === "Album") {
          const artistName = String(item.artist?.artistName || item.artistName || "").trim();
          if (artistName) {
            creditEntries.push({ name: artistName, edgeType: "PerformedBy", role: "Artist" });
          }
        }

        for (const { name, edgeType, role } of creditEntries) {
          const personSlug = slugifyConnectorId(name);
          const personNode = toConnectorGraphNode({
            connector: normalizedKind,
            type: "Person",
            slug: personSlug,
            label: name,
            provenancePath: `Person/${personSlug}`,
          });
          upsertNode(personNode);
          addEdge(itemNode.id, personNode.id, edgeType, role ? { role } : {}, itemProv);
        }

        // Studio / Network / Label -> Studio|Network|Label:<slug> + ReleasedBy
        const publisherSpecs = [
          { type: "Studio", values: [...normalizeNameList(item.studio), ...normalizeNameList(item.studios)] },
          { type: "Network", values: normalizeNameList(item.network) },
          { type: "Label", values: [...normalizeNameList(item.label), ...normalizeNameList(item.labels)] },
        ];
        for (const { type: pubType, values } of publisherSpecs) {
          for (const pubName of values) {
            const pubSlug = slugifyConnectorId(pubName);
            const pubNode = toConnectorGraphNode({
              connector: normalizedKind,
              type: pubType,
              slug: pubSlug,
              label: pubName,
              provenancePath: `${pubType}/${pubSlug}`,
            });
            upsertNode(pubNode);
            addEdge(itemNode.id, pubNode.id, "ReleasedBy", {}, itemProv);
          }
        }
      }

      return {
        nodes: [...nodesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        edges: [...edgesById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      };
    },
  };
}
