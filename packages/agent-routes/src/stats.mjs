/**
 * @quiescent/agent-routes/stats
 *
 * Fail-closed, connector-agnostic HTTP handlers for:
 *   - GET /api/stats          — O(1) per-connector headline counts (filtered by tier allowSources)
 *   - GET /api/entity-summary — Per-entity cross-source rollup counts + linked items
 */
import { collectConnectorStats } from "@quiescent/connectors";
import { DEFAULT_POLICY, buildCacheHeaders, intersectAllowedSourcesForTier } from "./policy.mjs";

function resolveTierName(request, policy, overrideTier) {
  const defaultTier = policy?.boundaries?.defaultTier || "upstream";
  const candidate = String(overrideTier || request.headers.get("x-client-tier") || defaultTier).trim().toLowerCase();
  return policy?.boundaries?.tiers?.[candidate] ? candidate : defaultTier;
}

function isSourceAllowed(allowedSources, source) {
  if (allowedSources === null) return true;
  if (!Array.isArray(allowedSources) || allowedSources.length === 0) return false;
  return allowedSources.map((s) => String(s).toLowerCase()).includes(String(source || "").toLowerCase());
}

function isBoundaryAllowed(boundary, tierCfg) {
  const allow = Array.isArray(tierCfg?.allowBoundaries) ? tierCfg.allowBoundaries : [];
  const norm = String(boundary || "").trim().toLowerCase() || "local-only";
  return allow.map((b) => String(b).toLowerCase()).includes(norm);
}

function nodeSource(node) {
  return String(node?.properties?.source || node?.provenance?.source || "wiki").trim().toLowerCase() || "wiki";
}

function jsonResponse(payload, status, headers) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

/**
 * Handle `GET /api/stats` with mandatory authentication, policy `allowSources`
 * filtering, and `Cache-Control: private, no-store`.
 */
export async function handleStatsRequest(request, options = {}) {
  const policy = options.policy ?? DEFAULT_POLICY;
  const authHeaders = buildCacheHeaders(policy, { authenticated: true });

  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405, authHeaders);
  }
  if (typeof options.authenticate !== "function") {
    return jsonResponse({ error: "Authentication adapter not configured" }, 401, authHeaders);
  }
  const caller = await options.authenticate(request);
  if (!caller) {
    return jsonResponse({ error: "Unauthorized" }, 401, authHeaders);
  }

  const tier = resolveTierName(request, policy, options.tier);
  const tierCfg = policy.boundaries?.tiers?.[tier];
  if (!tierCfg) {
    return jsonResponse({ error: "Forbidden" }, 403, authHeaders);
  }
  const allowedSources = intersectAllowedSourcesForTier(policy, tier, null);

  const allConnectors = Array.isArray(options.connectors) ? options.connectors : [];
  const allowedConnectors = allConnectors.filter((c) => {
    const src = String(c?.source || c?.name || "").toLowerCase();
    return src && isSourceAllowed(allowedSources, src);
  });

  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 2500;
  const result = await collectConnectorStats(allowedConnectors, { timeoutMs });

  return jsonResponse(
    {
      tier,
      ...result,
    },
    200,
    authHeaders,
  );
}

/**
 * Handle `GET /api/entity-summary?id=<canonicalId>` with mandatory
 * authentication, tier boundary/source filtering, and `Cache-Control: private, no-store`.
 */
export async function handleEntitySummaryRequest(request, options = {}) {
  const policy = options.policy ?? DEFAULT_POLICY;
  const authHeaders = buildCacheHeaders(policy, { authenticated: true });

  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405, authHeaders);
  }
  if (typeof options.authenticate !== "function") {
    return jsonResponse({ error: "Authentication adapter not configured" }, 401, authHeaders);
  }
  const caller = await options.authenticate(request);
  if (!caller) {
    return jsonResponse({ error: "Unauthorized" }, 401, authHeaders);
  }

  const tier = resolveTierName(request, policy, options.tier);
  const tierCfg = policy.boundaries?.tiers?.[tier];
  if (!tierCfg) {
    return jsonResponse({ error: "Forbidden" }, 403, authHeaders);
  }
  const allowedSources = intersectAllowedSourcesForTier(policy, tier, null);

  const url = new URL(request.url, "http://localhost");
  const entityId = (url.searchParams.get("id") || "").trim();
  if (!entityId) {
    return jsonResponse({ error: "Missing required query parameter: id" }, 400, authHeaders);
  }
  const sampleLimit = Math.max(1, Math.min(25, Number.parseInt(url.searchParams.get("limit") || "10", 10) || 10));

  const graph = typeof options.getGraph === "function" ? await options.getGraph() : options.graph;
  const allNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const allEdges = Array.isArray(graph?.edges) ? graph.edges : [];

  const visibleById = new Map();
  for (const node of allNodes) {
    if (!node?.id) continue;
    const src = nodeSource(node);
    const boundary = node.properties?.data_boundary || "local-only";
    if (!isSourceAllowed(allowedSources, src) || !isBoundaryAllowed(boundary, tierCfg)) continue;
    visibleById.set(node.id, { node, source: src });
  }

  const target = visibleById.get(entityId);
  if (!target) {
    return jsonResponse({ error: "Entity not found" }, 404, authHeaders);
  }

  const counts = { total: 0, by_source: {}, by_edge_type: {} };
  const related_by_source = {};
  const seen = new Set();

  for (const edge of allEdges) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    let neighborId = null;
    if (edge.from === entityId) neighborId = edge.to;
    else if (edge.to === entityId) neighborId = edge.from;
    else continue;

    const nb = visibleById.get(neighborId);
    if (!nb) continue;

    const etype = String(edge.type || "Related");
    const dedupeKey = `${neighborId}\0${etype}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    counts.total += 1;
    counts.by_source[nb.source] = (counts.by_source[nb.source] || 0) + 1;
    counts.by_edge_type[etype] = (counts.by_edge_type[etype] || 0) + 1;

    if (!related_by_source[nb.source]) related_by_source[nb.source] = [];
    if (related_by_source[nb.source].length < sampleLimit) {
      related_by_source[nb.source].push({
        id: nb.node.id,
        type: nb.node.type,
        label: nb.node.label,
        edge_type: etype,
        uri: nb.node.properties?.uri || null,
        url: nb.node.properties?.url || null,
      });
    }
  }

  return jsonResponse(
    {
      tier,
      entity: {
        id: target.node.id,
        type: target.node.type,
        label: target.node.label,
        source: target.source,
      },
      counts,
      related_by_source,
    },
    200,
    authHeaders,
  );
}
