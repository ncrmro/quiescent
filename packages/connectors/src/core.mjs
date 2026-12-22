// Server-agnostic connector core reusing @quiescent/auth-pkce (PKCE Bearer,
// AuthAdapter, and serviceTokenSource). Compatible with browsers, Cloudflare Workers,
// Node.js, and local CLIs via standard Fetch API.

import { serviceTokenSource } from "@quiescent/auth-pkce";

export class ConnectorError extends Error {
  constructor(service, message, status = 500, url = "", body = "") {
    super(`[${service}] ${message}`);
    this.name = "ConnectorError";
    this.service = service;
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export function trimTrailingSlash(url) {
  return String(url || "").replace(/\/+$/, "");
}

export function slugifyConnectorId(value) {
  return (
    String(value ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item"
  );
}

/**
 * Project a connector entity into a canonical Draft-07 Quiescent graph node (`Type:slug`).
 * Defaults fail-closed to `data_boundary: "local-only"` and sets `properties.source = connector`.
 */
export function toConnectorGraphNode({
  connector,
  type,
  slug,
  label,
  text = "",
  properties = {},
  provenancePath,
  dataBoundary,
}) {
  const cleanType = /^[A-Z][A-Za-z0-9]*$/.test(type) ? type : "ConnectorEntity";
  const cleanSlug = slugifyConnectorId(slug);
  const resolvedSource =
    typeof properties.source === "string" && properties.source.trim()
      ? properties.source.trim().toLowerCase()
      : String(connector || "").trim().toLowerCase();
  const resolvedBoundary =
    dataBoundary ??
    (typeof properties.data_boundary === "string" && properties.data_boundary.trim()
      ? properties.data_boundary.trim()
      : "local-only");

  return {
    id: `${cleanType}:${cleanSlug}`,
    type: cleanType,
    label: String(label || cleanSlug),
    text: String(text || ""),
    properties: {
      ...properties,
      connector,
      source: resolvedSource,
      data_boundary: resolvedBoundary,
    },
    provenance: {
      repo: `connector:${connector}`,
      path: provenancePath || `${cleanType}/${cleanSlug}`,
    },
  };
}

/** Convert a projected connector graph node into a normalized live-search hit. */
export function toLiveHit(node, { snippet = "", score = 1.0, ...extra } = {}) {
  return {
    id: node.id,
    type: node.type,
    label: node.label,
    snippet: String(snippet || node.text || node.label || "").slice(0, 200),
    url: node.properties?.url ?? null,
    uri: node.properties?.uri ?? null,
    source: node.properties?.source || node.properties?.connector || "connector",
    connector: node.properties?.connector || "connector",
    scheme: node.properties?.scheme ?? null,
    data_boundary: node.properties?.data_boundary || "local-only",
    score,
    provenance: node.provenance,
    ...extra,
  };
}

/**
 * Project a connector relationship into a canonical Draft-07 Quiescent graph edge.
 */
export function toConnectorGraphEdge({
  connector,
  from,
  to,
  type,
  properties = {},
  provenancePath,
}) {
  const cleanType = /^[A-Z][A-Za-z0-9]*$/.test(type) ? type : "RelatedTo";
  const resolvedSource =
    typeof properties.source === "string" && properties.source.trim()
      ? properties.source.trim().toLowerCase()
      : String(connector || "").trim().toLowerCase();
  return {
    id: `${from}->${cleanType}->${to}`,
    from,
    to,
    type: cleanType,
    properties: {
      ...properties,
      connector,
      source: resolvedSource,
    },
    provenance: {
      repo: `connector:${connector}`,
      path: provenancePath || `${cleanType}/${from}`,
    },
  };
}

/**
 * Merge a base QuiescentGraph with one or more connector `{ nodes, edges }` projections
 * into a canonically sorted, deduplicated QuiescentGraph while enforcing each projection's
 * `source` and fail-closed `data_boundary` (`"local-only"` by default).
 */
export function mergeGraphs(
  baseGraph,
  projections = [],
  { defaultBoundary = "local-only" } = {},
) {
  const nodesMap = new Map();
  const edgesMap = new Map();

  if (baseGraph && Array.isArray(baseGraph.nodes)) {
    for (const node of baseGraph.nodes) {
      if (!node || !node.id) continue;
      nodesMap.set(node.id, {
        ...node,
        properties: { ...(node.properties || {}) },
      });
    }
  }

  if (baseGraph && Array.isArray(baseGraph.edges)) {
    for (const edge of baseGraph.edges) {
      if (!edge || !edge.id) continue;
      edgesMap.set(edge.id, {
        ...edge,
        properties: { ...(edge.properties || {}) },
      });
    }
  }

  const list = Array.isArray(projections) ? projections : [projections];
  for (const projection of list) {
    if (!projection || typeof projection !== "object") continue;
    const projSource =
      typeof projection.source === "string" && projection.source.trim()
        ? projection.source.trim().toLowerCase()
        : typeof projection.connector === "string" && projection.connector.trim()
          ? projection.connector.trim().toLowerCase()
          : null;
    const projBoundary =
      typeof projection.defaultBoundary === "string" && projection.defaultBoundary.trim()
        ? projection.defaultBoundary.trim()
        : defaultBoundary;

    for (const node of projection.nodes || []) {
      if (!node || !node.id) continue;
      const existing = nodesMap.get(node.id);
      const props = { ...(node.properties || {}) };
      const nodeSource =
        (typeof props.source === "string" && props.source.trim()) ||
        projSource ||
        (typeof props.connector === "string" && props.connector.trim()) ||
        null;
      if (nodeSource) {
        props.source = String(nodeSource).trim().toLowerCase();
      }
      if (!props.data_boundary) {
        props.data_boundary = projBoundary;
      }
      if (existing) {
        // Enrich external URI stub nodes only when both carry the exact same canonical URI
        // and the projection does not have a stricter/incompatible data_boundary.
        const existingBoundary = existing.properties?.data_boundary || "local-only";
        const projNodeBoundary = props.data_boundary || projBoundary;
        const sameUri =
          Boolean(existing.properties?.uri) &&
          Boolean(props.uri) &&
          existing.properties.uri === props.uri;
        const compatibleBoundary =
          existingBoundary === projNodeBoundary || existingBoundary === "local-only";
        if (existing.properties?.external && !existing.text && sameUri && compatibleBoundary) {
          nodesMap.set(node.id, {
            ...existing,
            ...node,
            label: node.label || existing.label,
            text: node.text || existing.text || "",
            properties: {
              ...existing.properties,
              ...props,
              data_boundary: existingBoundary,
            },
          });
        }
        continue;
      }
      nodesMap.set(node.id, {
        ...node,
        properties: props,
      });
    }

    for (const edge of projection.edges || []) {
      if (!edge || !edge.id || edgesMap.has(edge.id)) continue;
      const props = { ...(edge.properties || {}) };
      const edgeSource =
        (typeof props.source === "string" && props.source.trim()) ||
        projSource ||
        (typeof props.connector === "string" && props.connector.trim()) ||
        null;
      if (edgeSource) {
        props.source = String(edgeSource).trim().toLowerCase();
      }
      edgesMap.set(edge.id, {
        ...edge,
        properties: props,
      });
    }
  }

  const nodes = [...nodesMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = [...edgesMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    schema_version: baseGraph?.schema_version || "1.0.0",
    root: baseGraph?.root || nodes[0]?.id || "Person:root",
    nodes,
    edges,
  };
}

/**
 * Create a private-first connector plugin registry so private connectors in `ks-config`
 * (`visibility: "private"`, `defaultBoundary: "local-only"`) can register cleanly alongside
 * built-in public connectors without modifying `ncrmro/quiescent`.
 */
export function createConnectorRegistry() {
  const plugins = new Map();

  function register(connectorPlugin) {
    if (!connectorPlugin || typeof connectorPlugin !== "object") {
      throw new ConnectorError("registry", "connectorPlugin must be an object", 400);
    }
    const {
      name,
      source,
      defaultBoundary = "local-only",
      visibility = "private",
      toGraph,
      ...rest
    } = connectorPlugin;

    if (typeof name !== "string" || !name.trim()) {
      throw new ConnectorError("registry", "connectorPlugin.name must be a non-empty string", 400);
    }
    if (typeof source !== "string" || !source.trim()) {
      throw new ConnectorError("registry", `connectorPlugin "${name}" requires a non-empty source`, 400);
    }
    if (typeof defaultBoundary !== "string" || !defaultBoundary.trim()) {
      throw new ConnectorError(
        "registry",
        `connectorPlugin "${name}" defaultBoundary must be a non-empty string`,
        400,
      );
    }
    if (visibility !== "private" && visibility !== "public") {
      throw new ConnectorError(
        "registry",
        `connectorPlugin "${name}" visibility must be "private" or "public"`,
        400,
      );
    }
    if (typeof toGraph !== "function") {
      throw new ConnectorError("registry", `connectorPlugin "${name}" requires a toGraph() function`, 400);
    }

    const cleanName = name.trim();
    if (plugins.has(cleanName)) {
      throw new ConnectorError("registry", `Connector "${cleanName}" is already registered`, 409);
    }

    const entry = {
      ...rest,
      name: cleanName,
      source: source.trim().toLowerCase(),
      defaultBoundary: defaultBoundary.trim(),
      visibility,
      toGraph,
    };
    plugins.set(cleanName, entry);
    return entry;
  }

  function get(name) {
    return plugins.get(name);
  }

  function list({ visibility } = {}) {
    const all = [...plugins.values()];
    if (visibility === undefined || visibility === null) return all;
    return all.filter((p) => p.visibility === visibility);
  }

  return {
    register,
    get,
    list,
    mergeGraphs,
  };
}

/**
 * Resolve auth headers for a connector request with explicit precedence:
 * - Bearer (`getAccessToken()` / `accessToken`) takes precedence over `webAuthUser` (`X-WEBAUTH-USER`).
 * - `X-WEBAUTH-USER` is never sent when `Authorization` is already set.
 * - Custom API key header (`apiKeyHeader` + `apiKey`).
 */
export async function resolveAuthHeaders(auth = {}) {
  const headers = {};

  if (typeof auth.getAccessToken === "function") {
    const token = await auth.getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  } else if (typeof auth.accessToken === "string" && auth.accessToken) {
    headers.Authorization = `Bearer ${auth.accessToken}`;
  } else if (typeof auth.apiToken === "string" && auth.apiToken) {
    headers.Authorization = `token ${auth.apiToken}`;
  }

  if (auth.apiKey && auth.apiKeyHeader) {
    headers[auth.apiKeyHeader] = auth.apiKey;
  }

  if (auth.webAuthUser && !headers.Authorization) {
    headers["X-WEBAUTH-USER"] = auth.webAuthUser;
  }

  return headers;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control chars in connector paths
const UNSAFE_CONNECTOR_PATH_RE = /(?:%(?:2e|2f|5c|00|25)|\\|[\x00-\x1f\x7f])/i;

/** Validate a connector request path against `.` / `..` segments, backslashes, and encoded traversal. */
export function assertSafeConnectorPath(service, reqPath) {
  if (typeof reqPath !== "string" || !reqPath || UNSAFE_CONNECTOR_PATH_RE.test(reqPath)) {
    throw new ConnectorError(service, `Unsafe request path: ${String(reqPath)}`, 400);
  }
  const segments = reqPath.split("/");
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new ConnectorError(service, `Path traversal segment rejected: ${reqPath}`, 400);
    }
  }
  return reqPath.startsWith("/") ? reqPath : `/${reqPath}`;
}

/**
 * Create a server-agnostic JSON/text HTTP client bound to a connector baseUrl and auth config.
 */
export function createConnectorClient({
  service,
  baseUrl,
  auth = {},
  defaultHeaders = {},
  fetch: fetchImpl = globalThis.fetch,
}) {
  if (!baseUrl || typeof baseUrl !== "string") {
    throw new ConnectorError(service, "baseUrl is required", 400);
  }
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw new ConnectorError(service, `Invalid baseUrl: ${baseUrl}`, 400);
  }
  if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
    throw new ConnectorError(
      service,
      `Unsupported baseUrl scheme "${parsedBase.protocol}" (expected http: or https:)`,
      400,
    );
  }
  if (typeof fetchImpl !== "function") {
    throw new ConnectorError(service, "fetch implementation is required", 500);
  }

  const root = trimTrailingSlash(baseUrl);
  const tokenSource =
    auth.serviceTokenSource ??
    (typeof auth.serviceToken === "string" && auth.serviceToken
      ? serviceTokenSource(auth.serviceToken)
      : null);

  async function request(
    reqPath,
    {
      method = "GET",
      query = null,
      headers = {},
      body = null,
      raw = false,
      binary = false,
      returnHeaders = false,
      maxBytes = 5 * 1024 * 1024,
      timeoutMs = 15_000,
      redirect = "error",
    } = {},
  ) {
    const cleanPath = assertSafeConnectorPath(service, reqPath);
    const url = new URL(`${root}${cleanPath}`);
    if (query && typeof query === "object") {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const authHeaders = await resolveAuthHeaders(auth);
    const mergedHeaders = {
      Accept: raw || binary ? "*/*" : "application/json",
      "User-Agent": "quiescent-connectors",
      ...defaultHeaders,
      ...authHeaders,
      ...headers,
    };

    // Never send X-WEBAUTH-USER alongside an Authorization header.
    const hasAuthHeader = Object.keys(mergedHeaders).some((k) => k.toLowerCase() === "authorization");
    if (hasAuthHeader) {
      for (const k of Object.keys(mergedHeaders)) {
        if (k.toLowerCase() === "x-webauth-user") {
          delete mergedHeaders[k];
        }
      }
    }

    const init = {
      method,
      headers: mergedHeaders,
      redirect,
      ...(typeof AbortSignal?.timeout === "function" && timeoutMs > 0
        ? { signal: AbortSignal.timeout(timeoutMs) }
        : {}),
    };
    if (body !== null && body !== undefined) {
      if (typeof body === "string") {
        init.body = body;
      } else {
        mergedHeaders["Content-Type"] = mergedHeaders["Content-Type"] || "application/json";
        init.body = JSON.stringify(body);
      }
    }

    const res = await fetchImpl(url.toString(), init);
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new ConnectorError(
        service,
        `HTTP ${res.status} on ${method} ${cleanPath}`,
        res.status,
        url.toString(),
        errBody.slice(0, 500),
      );
    }

    if (binary) {
      const contentLength = Number.parseInt(res.headers.get("content-length") ?? "0", 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new ConnectorError(service, `Binary response exceeds ${maxBytes} bytes`, 413, url.toString());
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        throw new ConnectorError(service, `Binary response exceeds ${maxBytes} bytes`, 413, url.toString());
      }
      return {
        contentType: res.headers.get("content-type") || "application/octet-stream",
        bytes,
      };
    }

    if (raw) {
      return res.text();
    }
    if (res.status === 204) {
      return returnHeaders ? { data: null, headers: res.headers } : null;
    }
    const data = await res.json();
    return returnHeaders ? { data, headers: res.headers } : data;
  }

  return {
    service,
    baseUrl: root,
    tokenSource,
    request,
  };
}

/**
 * Collect O(1) headline stats from any list of pluggable Quiescent connectors.
 * Connectors without a `stats()` method are skipped; failing or timed-out
 * connectors are isolated into `degraded_sources` without failing the call.
 */
export async function collectConnectorStats(connectors = [], { timeoutMs = 2500 } = {}) {
  const updatedAt = new Date().toISOString();
  const list = Array.isArray(connectors) ? connectors.filter((c) => typeof c?.stats === "function") : [];

  const settled = await Promise.all(
    list.map(async (connector) => {
      const source = String(connector.source || connector.name || "connector").toLowerCase();
      let timer;
      try {
        const result = await Promise.race([
          connector.stats({ timeoutMs }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`stats timeout after ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
        const counts = result && typeof result.counts === "object" && result.counts !== null ? result.counts : {};
        return {
          ok: result?.status !== "degraded",
          source,
          entry: {
            source,
            status: result?.status === "degraded" ? "degraded" : "ok",
            counts,
            updatedAt: result?.updatedAt || updatedAt,
          },
        };
      } catch {
        return {
          ok: false,
          source,
          entry: { source, status: "degraded", counts: {}, updatedAt },
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );

  const stats = Object.create(null);
  const degraded_sources = [];
  for (const item of settled) {
    stats[item.source] = item.entry;
    if (!item.ok) degraded_sources.push(item.source);
  }
  return { stats: { ...stats }, degraded_sources, updatedAt };
}

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normLower(v) {
  return typeof v === "string" ? v.trim().toLowerCase() : "";
}

function finiteNumber(v) {
  if (v === null || v === undefined || v === "") return Number.NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
}

function matchPersonEdge(wikiNode, connNode) {
  if (wikiNode.type !== "Person") return null;
  const wp = wikiNode.properties || {};
  const cp = connNode.properties || {};
  const wikiImmichId = normLower(wp.immich_person_id || wp.immichPersonId);
  const connImmichIds = [
    normLower(cp.immichPersonId || cp.immich_person_id),
    ...(Array.isArray(cp.personIds) ? cp.personIds.map(normLower) : []),
  ].filter(Boolean);
  if (wikiImmichId && connImmichIds.length > 0) {
    return connImmichIds.includes(wikiImmichId)
      ? { type: "Depicts", properties: { match: "immich_person_id" } }
      : null;
  }
  const wikiName = normLower(wikiNode.label);
  const connNames = [
    normLower(cp.personName),
    ...(Array.isArray(cp.people) ? cp.people.map((p) => normLower(typeof p === "string" ? p : p?.name)) : []),
  ].filter(Boolean);
  if (wikiName && connNames.includes(wikiName)) {
    return { type: "Depicts", properties: { match: "person_name" } };
  }
  return null;
}

function matchPlaceOrHomeEdge(wikiNode, connNode) {
  if (wikiNode.type !== "Home" && wikiNode.type !== "Place") return null;
  const wp = wikiNode.properties || {};
  const cp = connNode.properties || {};
  const wLat = finiteNumber(wp.lat ?? wp.geo?.lat);
  const wLon = finiteNumber(wp.lon ?? wp.lng ?? wp.geo?.lon ?? wp.geo?.lng);
  const cLat = finiteNumber(cp.latitude ?? cp.lat);
  const cLon = finiteNumber(cp.longitude ?? cp.lon ?? cp.lng);
  const rawRadius = finiteNumber(wp.radius_m ?? wp.geo?.radius_m);
  const radius = Number.isFinite(rawRadius) ? Math.max(1, Math.min(50_000, rawRadius)) : 250;
  if (Number.isFinite(wLat) && Number.isFinite(wLon) && Number.isFinite(cLat) && Number.isFinite(cLon)) {
    return haversineMeters(wLat, wLon, cLat, cLon) <= radius
      ? { type: "TakenAt", properties: { match: "geofence" } }
      : null;
  }
  const wCity = normLower(wp.city);
  const cCity = normLower(cp.city);
  if (wCity && cCity && wCity === cCity) {
    return { type: "TakenAt", properties: { match: "city" } };
  }
  return null;
}

export const DEFAULT_ENTITY_MATCHERS = [matchPersonEdge, matchPlaceOrHomeEdge];

/**
 * Project pluggable cross-source edges from connector nodes onto wiki entity
 * nodes (e.g., `PhotoAsset --Depicts--> Person`, `PhotoAsset --TakenAt--> Home`).
 * Never mutates wiki node boundaries.
 */
export function projectEntityLinks(wikiGraph, connectorNodes = [], { matchers = DEFAULT_ENTITY_MATCHERS } = {}) {
  const wikiNodes = Array.isArray(wikiGraph?.nodes) ? wikiGraph.nodes : [];
  const edges = [];
  const seen = new Set();

  for (const connNode of Array.isArray(connectorNodes) ? connectorNodes : []) {
    if (!connNode?.id) continue;
    const source = normLower(connNode.properties?.source || connNode.provenance?.source) || "connector";
    for (const wikiNode of wikiNodes) {
      if (!wikiNode?.id || wikiNode.id === connNode.id) continue;
      for (const matcher of matchers) {
        const hit = matcher(wikiNode, connNode);
        if (!hit?.type) continue;
        const edge = toConnectorGraphEdge({
          connector: source,
          from: connNode.id,
          to: wikiNode.id,
          type: hit.type,
          properties: { source, ...(hit.properties || {}) },
          provenancePath: connNode.provenance?.path || connNode.id,
        });
        if (!seen.has(edge.id)) {
          seen.add(edge.id);
          edges.push(edge);
        }
      }
    }
  }
  return edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
