/**
 * @quiescent/agent-routes/stats
 *
 * Fail-closed, connector-agnostic HTTP handlers for:
 *   - GET /api/stats          — O(1) per-connector headline counts (filtered by tier allowSources + allowBoundaries)
 *   - GET /api/entity-summary — Per-entity cross-source rollup counts + linked items
 */
import { collectConnectorStats } from "@quiescent/connectors";
import {
  DEFAULT_POLICY,
  buildCacheHeaders,
  evaluateBoundaryPolicy,
  intersectAllowedSourcesForTier,
} from "./policy.mjs";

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

function resolveCanonicalSource(node) {
  const raw =
    node?.properties?.source ??
    node?.properties?.connector ??
    node?.provenance?.source ??
    "wiki";
  return String(raw || "wiki").trim().toLowerCase() || "wiki";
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

async function authorizeAndCheckPolicy(request, options, defaultPath) {
  const policy = options.policy ?? DEFAULT_POLICY;
  const authHeaders = buildCacheHeaders(policy, { authenticated: true });

  if (request.method !== "GET") {
    return { error: jsonResponse({ error: "Method not allowed" }, 405, authHeaders), authHeaders };
  }
  if (typeof options.authenticate !== "function") {
    return { error: jsonResponse({ error: "Authentication adapter not configured" }, 401, authHeaders), authHeaders };
  }
  let caller;
  try {
    caller = await options.authenticate(request);
  } catch {
    return { error: jsonResponse({ error: "Unauthorized" }, 401, authHeaders), authHeaders };
  }
  if (!caller || typeof caller !== "object" || !caller.user?.id) {
    return { error: jsonResponse({ error: "Unauthorized" }, 401, authHeaders), authHeaders };
  }

  // Never trust client-supplied x-client-tier headers; derive exclusively from trusted server options/policy.
  const tier = options.tier ?? policy.boundaries?.defaultTier ?? "upstream";
  const tierCfg = policy.boundaries?.tiers?.[tier];
  if (!tierCfg) {
    return { error: jsonResponse({ error: "Forbidden" }, 403, authHeaders), authHeaders };
  }

  let pathname = defaultPath;
  try {
    pathname = new URL(request.url, "http://localhost").pathname;
  } catch {
    return { error: jsonResponse({ error: "Invalid request URL" }, 400, authHeaders), authHeaders };
  }

  // Enforce route allowlist & path safety via evaluateBoundaryPolicy when allowlistRoutes is configured
  // unless caller explicitly opted the route into policy.
  if (options.enforceRouteAllowlist !== false && Array.isArray(tierCfg.allowlistRoutes) && tierCfg.allowlistRoutes.length > 0) {
    const decision = evaluateBoundaryPolicy(policy, {
      tier,
      pathname,
      authenticated: true,
    });
    if (!decision.allowed) {
      return { error: jsonResponse({ error: "Forbidden" }, decision.status || 403, authHeaders), authHeaders };
    }
  }

  const allowedSources = intersectAllowedSourcesForTier(policy, tier, null);
  return { policy, authHeaders, tier, tierCfg, allowedSources, caller };
}

/**
 * Handle `GET /api/stats` with mandatory authentication, fail-closed tier
 * `allowSources` + `allowBoundaries` filtering, and `Cache-Control: private, no-store`.
 */
export async function handleStatsRequest(request, options = {}) {
  const ctx = await authorizeAndCheckPolicy(request, options, "/api/stats");
  if (ctx.error) return ctx.error;

  try {
    const allConnectors = Array.isArray(options.connectors) ? options.connectors : [];
    const allowedConnectors = allConnectors.filter((c) => {
      const src = String(c?.source || c?.name || "").toLowerCase();
      const boundary = c?.dataBoundary || "local-only";
      return src && isSourceAllowed(ctx.allowedSources, src) && isBoundaryAllowed(boundary, ctx.tierCfg);
    });

    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 2500;
    const result = await collectConnectorStats(allowedConnectors, { timeoutMs });

    return jsonResponse({ tier: ctx.tier, ...result }, 200, ctx.authHeaders);
  } catch {
    return jsonResponse({ error: "Failed to collect connector stats" }, 502, ctx.authHeaders);
  }
}

/**
 * Handle `GET /api/entity-summary?id=<canonicalId>` with mandatory
 * authentication, tier boundary/source filtering, anti-enumeration 404,
 * and `Cache-Control: private, no-store`.
 */
export async function handleEntitySummaryRequest(request, options = {}) {
  const ctx = await authorizeAndCheckPolicy(request, options, "/api/entity-summary");
  if (ctx.error) return ctx.error;

  try {
    const url = new URL(request.url, "http://localhost");
    const entityId = (url.searchParams.get("id") || "").trim();
    if (!entityId) {
      return jsonResponse({ error: "Missing required query parameter: id" }, 400, ctx.authHeaders);
    }
    const sampleLimit = Math.max(1, Math.min(25, Number.parseInt(url.searchParams.get("limit") || "10", 10) || 10));

    const graph = typeof options.getGraph === "function" ? await options.getGraph() : options.graph;
    const allNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const allEdges = Array.isArray(graph?.edges) ? graph.edges : [];

    const visibleById = new Map();
    for (const node of allNodes) {
      if (!node?.id) continue;
      const src = resolveCanonicalSource(node);
      const boundary = node.properties?.data_boundary || "local-only";
      if (!isSourceAllowed(ctx.allowedSources, src) || !isBoundaryAllowed(boundary, ctx.tierCfg)) continue;
      visibleById.set(node.id, { node, source: src });
    }

    const target = visibleById.get(entityId);
    if (!target) {
      return jsonResponse({ error: "Entity not found" }, 404, ctx.authHeaders);
    }

    const bySource = Object.create(null);
    const byEdgeType = Object.create(null);
    const relatedBySource = Object.create(null);
    let total = 0;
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

      total += 1;
      bySource[nb.source] = (bySource[nb.source] || 0) + 1;
      byEdgeType[etype] = (byEdgeType[etype] || 0) + 1;

      if (!relatedBySource[nb.source]) relatedBySource[nb.source] = [];
      if (relatedBySource[nb.source].length < sampleLimit) {
        relatedBySource[nb.source].push({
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
        tier: ctx.tier,
        entity: {
          id: target.node.id,
          type: target.node.type,
          label: target.node.label,
          source: target.source,
        },
        counts: { total, by_source: { ...bySource }, by_edge_type: { ...byEdgeType } },
        related_by_source: { ...relatedBySource },
      },
      200,
      ctx.authHeaders,
    );
  } catch {
    return jsonResponse({ error: "Failed to build entity summary" }, 500, ctx.authHeaders);
  }
}
