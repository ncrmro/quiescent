// Live connector + wiki graph search HTTP handler.
// Security invariants:
// - Requires caller-provided `options.authenticate(request)` (e.g. createBearerTokenAuthAdapter);
//   fails closed (401) when absent or unauthenticated.
// - Enforces `quiescent.policy.json` boundary-tier rules (`allowSearch`, `allowBoundaries`, `allowSources`).
// - Always sets `Cache-Control: private, no-store` and `Vary: Accept, Authorization, X-Payment`.

import {
  buildCacheHeaders,
  DEFAULT_POLICY,
  evaluateBoundaryPolicy,
  intersectAllowedSourcesForTier,
} from "./policy.mjs";

const ALLOWED_STATES = new Set(["open", "closed", "all"]);

function resolveNodeBoundary(node) {
  if (typeof node?.properties?.data_boundary === "string" && node.properties.data_boundary.trim()) {
    return node.properties.data_boundary.trim();
  }
  if (typeof node?.properties?.access === "string" && node.properties.access.trim()) {
    return node.properties.access.trim().toLowerCase();
  }
  return "local-only";
}

function isSourcePermitted(allowedSources, source) {
  if (allowedSources === null) return true;
  if (!Array.isArray(allowedSources) || allowedSources.length === 0) return false;
  const set = new Set(allowedSources.map((s) => s.toLowerCase()));
  return set.has("*") || (Boolean(source) && set.has(String(source).toLowerCase()));
}

function jsonResponse(payload, status, headers = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

export async function handleLiveSearchRequest(request, options = {}) {
  const startedAt = performance.now();
  const policy = options.policy ?? DEFAULT_POLICY;
  const authHeaders = buildCacheHeaders(policy, { authenticated: true });

  // 1. Fail-closed authentication via single injected authenticator
  const caller =
    typeof options.authenticate === "function" ? await options.authenticate(request) : null;
  if (!caller || typeof caller !== "object" || !caller.user?.id) {
    return jsonResponse(
      {
        error: "unauthorized",
        message: "Authentication required: provide a valid PKCE Bearer token or API token.",
      },
      401,
      {
        ...authHeaders,
        "WWW-Authenticate": 'Bearer realm="quiescent-live-search"',
      },
    );
  }

  const url = new URL(request.url);
  const tier = options.tier ?? policy.boundaries?.defaultTier ?? "upstream";

  // 2. Boundary-tier policy enforcement (fail-closed)
  const decision = evaluateBoundaryPolicy(policy, {
    tier,
    pathname: url.pathname,
    authenticated: true,
    isSearch: true,
  });
  if (!decision.allowed) {
    return jsonResponse(
      { error: decision.reason, tier: decision.tier },
      decision.status,
      authHeaders,
    );
  }

  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) {
    return jsonResponse(
      { error: "missing_query", message: 'Query parameter "q" is required.' },
      400,
      authHeaders,
    );
  }

  const maxLimit = options.maxLimit ?? policy.routes?.search?.maxLimit ?? 50;
  const defaultLimit = options.defaultLimit ?? 10;
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? String(defaultLimit), 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(rawLimit, maxLimit))
    : defaultLimit;

  const mode = url.searchParams.get("mode") === "hybrid" ? "hybrid" : "lexical";
  const rawState = (url.searchParams.get("state") || "open").toLowerCase();
  const state = ALLOWED_STATES.has(rawState) ? rawState : "open";
  const requestedSources = url.searchParams.get("sources");
  const types = url.searchParams.get("types");
  const edgeTypes = url.searchParams.get("edgeTypes");

  const allowedSources = intersectAllowedSourcesForTier(policy, decision.tier, requestedSources);
  const allowedBoundaries = new Set(decision.tierConfig.allowBoundaries ?? []);

  // 3. Query local wiki graph (filtered by tier data boundaries & allowedSources)
  let wikiHits = [];
  let wikiMs = 0;
  const graph = options.graph ?? null;
  if (graph && typeof options.searchGraph === "function") {
    const tWiki = performance.now();
    const filteredNodes = (graph.nodes ?? []).filter((node) =>
      allowedBoundaries.has(resolveNodeBoundary(node)),
    );
    const allowedIds = new Set(filteredNodes.map((n) => n.id));
    const filteredGraph = {
      ...graph,
      nodes: filteredNodes,
      edges: (graph.edges ?? []).filter((e) => allowedIds.has(e.from) && allowedIds.has(e.to)),
    };
    const res = await options.searchGraph(filteredGraph, query, {
      mode,
      limit,
      sources: allowedSources,
      types,
      edgeTypes,
    });
    wikiHits = Array.isArray(res?.results) ? res.results : [];
    wikiMs = Number((performance.now() - tWiki).toFixed(2));
  }

  // 4. Query configured live connectors in parallel (filtered by allowedSources & boundary)
  const connectors = Array.isArray(options.connectors) ? options.connectors : [];
  const connectorTimings = {};
  const connectorErrors = [];

  const connectorHitLists = await Promise.all(
    connectors.map(async (conn) => {
      if (!conn || typeof conn.search !== "function") return [];
      const source = conn.source || conn.name || "connector";
      const boundary = conn.dataBoundary || "local-only";

      if (!isSourcePermitted(allowedSources, source)) return [];
      if (!allowedBoundaries.has(boundary)) return [];

      const key = conn.name || source;
      const tConn = performance.now();
      try {
        const hits = await conn.search({ query, limit, state });
        connectorTimings[key] = Number((performance.now() - tConn).toFixed(2));
        return (Array.isArray(hits) ? hits : []).filter((hit) =>
          allowedBoundaries.has(hit.data_boundary || boundary),
        );
      } catch (err) {
        connectorTimings[key] = Number((performance.now() - tConn).toFixed(2));
        connectorErrors.push({
          connector: key,
          message: err instanceof Error ? err.message : String(err),
        });
        return [];
      }
    }),
  );

  const connectorHits = connectorHitLists.flat();

  // Deduplicate merged hits by canonical node ID (prefer live connector hit over static stub)
  const mergedMap = new Map();
  for (const hit of connectorHits) {
    mergedMap.set(hit.id, { ...hit, live: true });
  }
  for (const hit of wikiHits) {
    if (!mergedMap.has(hit.id)) {
      mergedMap.set(hit.id, { ...hit, live: false });
    }
  }
  const merged = [...mergedMap.values()].slice(0, limit * 2);

  return jsonResponse(
    {
      query,
      mode,
      tier: decision.tier,
      authMethod: caller.authMethod ?? "api-token",
      caller: caller.user.id,
      timingMs: {
        total: Number((performance.now() - startedAt).toFixed(2)),
        wiki: wikiMs,
        connectors: connectorTimings,
      },
      results: {
        wiki: wikiHits,
        connectors: connectorHits,
        merged,
      },
      ...(connectorErrors.length > 0 ? { warnings: connectorErrors } : {}),
    },
    200,
    authHeaders,
  );
}
