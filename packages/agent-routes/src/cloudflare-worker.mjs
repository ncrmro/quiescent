// Vendor-neutral Cloudflare Worker adapter for Quiescent.
// Enforces:
//   1. Cache-Control: private, no-store + Vary: Accept, Authorization, X-Payment
//      BEFORE any CDN cache (caches.default) lookup or store.
//   2. Boundary-tier access policy (local vs upstream, fail-closed to defaultTier).
//   3. x402 HTTP 402 Payment Required gating using X402_PAY_TO and X402_FACILITATOR_API_KEY.
//   4. R2 bucket snapshot reads (graph.json, index.json, llms.txt, snapshots/*.parquet, *.md).

import {
  DEFAULT_POLICY,
  buildCacheHeaders,
  evaluateBoundaryPolicy,
  intersectAllowedSourcesForTier,
  isPathX402Gated,
  isSafeRequestPath,
  parsePolicy,
} from "./policy.mjs";

function base64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function hasCredentialHeaders(request) {
  return Boolean(
    request.headers.get("authorization") ||
      request.headers.get("cookie") ||
      request.headers.get("x-payment") ||
      request.headers.get("payment-signature"),
  );
}

function extractBearerToken(request) {
  const auth = request.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

function extractPaymentProof(request) {
  return (
    request.headers.get("payment-signature") ??
    request.headers.get("x-payment") ??
    null
  );
}

function wantsMarkdown(request, policy) {
  const pathname = new URL(request.url).pathname;
  if (/\.md$/i.test(pathname)) return true;
  if (!policy.routes.markdown.contentNegotiation) return false;
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  const target = policy.routes.markdown.acceptHeader.toLowerCase();
  return accept.includes(target) || accept.includes("text/x-markdown");
}

function buildWorkerX402Challenge(pathname, policy, payTo) {
  const x402 = policy.payment.x402;
  const challenge = {
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: x402.network,
        asset: x402.currency,
        amount: x402.priceAtomic,
        payTo,
        resource: pathname,
        description: `Quiescent x402 access to ${pathname}`,
        mimeType: "text/markdown; charset=utf-8",
        maxTimeoutSeconds: 60,
      },
    ],
  };
  return {
    challenge,
    headerValue: base64EncodeUtf8(JSON.stringify(challenge)),
  };
}

/**
 * Verify an x402 payment proof via the configured facilitator endpoint (or custom hook).
 * Uses the secret referenced by `policy.payment.x402.facilitatorApiKeyEnv` (default: X402_FACILITATOR_API_KEY).
 */
export async function verifyX402Payment(
  proof,
  {
    pathname,
    policy,
    env = {},
    fetchImpl = globalThis.fetch,
    facilitatorUrl = env.X402_FACILITATOR_URL || "https://x402.org/facilitator/verify",
  },
) {
  if (!proof) return false;
  const apiKey = env[policy.payment.x402.facilitatorApiKeyEnv];
  const payTo = env[policy.payment.x402.payToEnv];
  if (!apiKey || !payTo) return false;

  try {
    const res = await fetchImpl(facilitatorUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        proof,
        resource: pathname,
        network: policy.payment.x402.network,
        currency: policy.payment.x402.currency,
        priceAtomic: policy.payment.x402.priceAtomic,
        payTo,
      }),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return Boolean(body && (body.valid === true || body.settled === true));
  } catch {
    return false;
  }
}

function parseListQueryParam(searchParams, key) {
  const values = searchParams.getAll(key);
  if (values.length === 0) return null;
  const items = values
    .flatMap((v) => String(v).split(","))
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? [...new Set(items)] : null;
}

function resolveWorkerNodeSource(node) {
  const raw =
    node?.properties?.source ||
    node?.properties?.connector ||
    node?.provenance?.source ||
    "wiki";
  return String(raw).trim().toLowerCase() || "wiki";
}

function filterAndSearchGraphSnapshot(
  graph,
  {
    query = "",
    limit = 10,
    sources = null,
    types = null,
    edgeTypes = null,
    allowBoundaries = null,
    tier = "upstream",
  } = {},
) {
  const sourceSet =
    sources === null
      ? null
      : new Set(sources.map((s) => String(s).trim().toLowerCase()).filter(Boolean));
  const typeSet =
    types === null
      ? null
      : new Set(types.map((t) => String(t).trim().toLowerCase()).filter(Boolean));
  const edgeTypeSet =
    edgeTypes === null
      ? null
      : new Set(edgeTypes.map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const boundarySet = Array.isArray(allowBoundaries)
    ? new Set(allowBoundaries.map((b) => String(b).trim().toLowerCase()))
    : null;

  let allowedEdgeNodeIds = null;
  if (edgeTypeSet !== null) {
    allowedEdgeNodeIds = new Set();
    for (const edge of graph?.edges || []) {
      if (edgeTypeSet.has(String(edge.type || "").toLowerCase())) {
        allowedEdgeNodeIds.add(edge.from);
        allowedEdgeNodeIds.add(edge.to);
      }
    }
  }

  const candidates = (graph?.nodes || []).filter((node) => {
    const src = resolveWorkerNodeSource(node);
    if (sourceSet !== null && !sourceSet.has(src)) return false;
    if (typeSet !== null && !typeSet.has(String(node.type || "").toLowerCase())) return false;
    if (allowedEdgeNodeIds !== null && !allowedEdgeNodeIds.has(node.id)) return false;
    const nodeBoundary = node?.properties?.data_boundary;
    if (boundarySet && typeof nodeBoundary === "string" && nodeBoundary.trim()) {
      const normalizedBoundary = nodeBoundary.trim().toLowerCase();
      const allowedByLocal = tier === "local" && normalizedBoundary === "local-only";
      if (!allowedByLocal && !boundarySet.has(normalizedBoundary)) {
        return false;
      }
    }
    return true;
  });

  const qTerms = String(query || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 1);

  if (qTerms.length === 0) {
    return candidates.slice(0, limit).map((node) => ({
      id: node.id,
      type: node.type,
      label: node.label,
      source: resolveWorkerNodeSource(node),
      score: 1,
      provenance: node.provenance,
      snippet: String(node.text || node.label || "").slice(0, 180),
    }));
  }

  const scored = [];
  for (const node of candidates) {
    const haystack = [
      node.id,
      node.type,
      node.label,
      node.text || "",
      Object.values(node.properties || {})
        .map((v) => (Array.isArray(v) ? v.join(" ") : String(v ?? "")))
        .join(" "),
    ]
      .join(" ")
      .toLowerCase();
    let score = 0;
    for (const term of qTerms) {
      if (haystack.includes(term)) score += 1;
    }
    if (score > 0) {
      scored.push({
        id: node.id,
        type: node.type,
        label: node.label,
        source: resolveWorkerNodeSource(node),
        score,
        provenance: node.provenance,
        snippet: String(node.text || node.label || "").slice(0, 180),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return scored.slice(0, limit);
}

function resolveR2Key(pathname, policy) {
  if (pathname === policy.routes.index.path) {
    return { key: policy.storage.indexPath, contentType: "application/json; charset=utf-8" };
  }
  if (pathname === policy.routes.llms.path) {
    return { key: policy.storage.llmsTxtPath, contentType: "text/plain; charset=utf-8" };
  }
  if (pathname === `/${policy.storage.graphSnapshotPath}`) {
    return { key: policy.storage.graphSnapshotPath, contentType: "application/json; charset=utf-8" };
  }
  const clean = pathname.replace(/^\/+/, "");
  if (clean.startsWith(policy.storage.parquetPrefix)) {
    return { key: clean, contentType: "application/vnd.apache.parquet" };
  }
  const mdKey = clean.endsWith(".md") ? clean : `${clean}.md`;
  return { key: mdKey, contentType: "text/markdown; charset=utf-8" };
}

/**
 * Create a Cloudflare Worker `fetch(request, env, ctx)` handler governed by `quiescent.policy.json`.
 *
 * Security & cache-isolation invariant:
 *   When a request carries credentials (`Authorization`, `Cookie`, `X-Payment`, `PAYMENT-SIGNATURE`)
 *   OR hits an x402-gated / auth-required / non-public route, `Cache-Control: private, no-store`
 *   and `Vary: Accept, Authorization, X-Payment` are applied BEFORE any `caches.default`
 *   lookup or store — CDN cache is completely bypassed.
 */
export function createCloudflareWorkerHandler(options = {}) {
  const policy = options.policy ? parsePolicy(options.policy) : DEFAULT_POLICY;
  const bucketBinding = options.bucketBinding ?? "QUIESCENT_SNAPSHOTS";
  const tierHeader = options.tierHeader ?? "x-client-tier";
  const trustTierHeader = options.trustTierHeader ?? false;
  const getCache = options.getCache ?? (() => globalThis.caches?.default ?? null);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    policy,
    async fetch(request, env = {}, ctx = null) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed\n", {
          status: 405,
          headers: buildCacheHeaders(policy, { authenticated: true }),
        });
      }

      // 0. Check raw request path BEFORE WHATWG `new URL()` normalizes `%2e%2e` or dot-segments.
      const rawPathMatch = String(request.url).match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+([^?#]*)/);
      const rawPathname = rawPathMatch ? rawPathMatch[1] || "/" : "";
      const url = new URL(request.url);
      const pathname = url.pathname;

      if (pathname === "/healthz" && rawPathname === "/healthz") {
        return new Response(JSON.stringify({ ok: true, version: policy.version }), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      // Reject malformed/encoded/double-slash paths fail-closed BEFORE policy, x402, cache, or R2.
      if (!isSafeRequestPath(rawPathname) || !isSafeRequestPath(pathname)) {
        return new Response(JSON.stringify({ error: "invalid_path" }), {
          status: 400,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...buildCacheHeaders(policy, { authenticated: true }),
          },
        });
      }

      // 1. Determine boundary tier (fail-closed to policy.boundaries.defaultTier).
      const rawTier =
        (trustTierHeader ? request.headers.get(tierHeader) : null) ??
        env.QUIESCENT_DEFAULT_TIER ??
        policy.boundaries.defaultTier;

      const bearerToken = extractBearerToken(request);
      const paymentProof = extractPaymentProof(request);
      const hasCreds = hasCredentialHeaders(request);
      const isGated = isPathX402Gated(policy, pathname);

      let authenticated = false;
      if (bearerToken) {
        if (typeof options.verifyAuth === "function") {
          authenticated = Boolean(await options.verifyAuth(bearerToken, request, env));
        } else if (typeof env.QUIESCENT_AUTH_TOKEN === "string" && env.QUIESCENT_AUTH_TOKEN) {
          authenticated = bearerToken === env.QUIESCENT_AUTH_TOKEN;
        }
      }

      const isSearch = policy.routes.search.enabled && pathname === policy.routes.search.path;
      const isRawMarkdown = wantsMarkdown(request, policy);
      const isSpa =
        !isSearch &&
        !isRawMarkdown &&
        pathname !== policy.routes.index.path &&
        pathname !== policy.routes.llms.path;

      // 2. Enforce cache-isolation headers BEFORE any CDN cache lookup/store.
      const bypassCache = hasCreds || authenticated || isGated || isSearch;
      const cacheHeaders = buildCacheHeaders(policy, {
        authenticated: bypassCache,
        gated: isGated,
      });

      // 3. Enforce boundary tier policy BEFORE cache or storage access.
      const boundaryDecision = evaluateBoundaryPolicy(policy, {
        tier: rawTier,
        pathname,
        authenticated,
        isSearch,
        isRawMarkdown,
        isSpa,
      });

      if (!boundaryDecision.allowed) {
        return new Response(
          JSON.stringify({
            error: boundaryDecision.reason,
            tier: boundaryDecision.tier,
          }),
          {
            status: boundaryDecision.status,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              ...buildCacheHeaders(policy, { authenticated: true }),
            },
          },
        );
      }

      // 4. Enforce x402 payment gate for gatedPaths (unless authenticated or valid proof).
      if (isGated && !authenticated) {
        const payTo = env[policy.payment.x402.payToEnv];
        const facilitatorApiKey = env[policy.payment.x402.facilitatorApiKeyEnv];
        const hasCustomVerifier = typeof options.verifyPayment === "function";

        // Fail closed with 503 if x402 settlement secrets are missing — never fall back to a burn address.
        if (!payTo || (!hasCustomVerifier && !facilitatorApiKey)) {
          return new Response(
            JSON.stringify({
              error: "x402_misconfigured",
              message: "Required x402 payment secrets are not configured on this worker.",
            }),
            {
              status: 503,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                ...buildCacheHeaders(policy, { authenticated: true, gated: true }),
              },
            },
          );
        }

        let paid = false;
        if (paymentProof) {
          if (hasCustomVerifier) {
            paid = Boolean(await options.verifyPayment(paymentProof, { pathname, policy, env, request }));
          } else {
            paid = await verifyX402Payment(paymentProof, {
              pathname,
              policy,
              env,
              fetchImpl,
            });
          }
        }

        if (!paid) {
          const { challenge, headerValue } = buildWorkerX402Challenge(
            pathname,
            policy,
            payTo,
          );
          return new Response(JSON.stringify(challenge, null, 2), {
            status: 402,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "PAYMENT-REQUIRED": headerValue,
              ...buildCacheHeaders(policy, { authenticated: true, gated: true }),
            },
          });
        }
      }

      // 4b. Handle /api/search with standardized ?sources=...&types=...&edgeTypes=... filtering,
      //     intersecting requested sources with the resolved tier's `allowSources`.
      if (isSearch) {
        const query = url.searchParams.get("q") ?? "";
        const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
        const limit =
          Number.isFinite(rawLimit) && rawLimit > 0
            ? Math.min(rawLimit, policy.routes.search.maxLimit)
            : Math.min(10, policy.routes.search.maxLimit);

        const requestedSources = parseListQueryParam(url.searchParams, "sources");
        const effectiveSources = intersectAllowedSourcesForTier(
          policy,
          boundaryDecision.tier,
          requestedSources,
        );
        const types = parseListQueryParam(url.searchParams, "types");
        const edgeTypes = parseListQueryParam(url.searchParams, "edgeTypes");

        if (typeof options.onSearch === "function") {
          const customResult = await options.onSearch({
            query,
            limit,
            sources: effectiveSources,
            types,
            edgeTypes,
            tier: boundaryDecision.tier,
            policy,
            request,
            env,
          });
          if (customResult instanceof Response) return customResult;
          return new Response(JSON.stringify(customResult), {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "X-Quiescent-Tier": boundaryDecision.tier,
              ...buildCacheHeaders(policy, { authenticated: true }),
            },
          });
        }

        const bucket = env[bucketBinding];
        if (!bucket || typeof bucket.get !== "function") {
          return new Response(
            JSON.stringify({ error: "r2_bucket_unbound", binding: bucketBinding }),
            {
              status: 503,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                ...buildCacheHeaders(policy, { authenticated: true }),
              },
            },
          );
        }

        const graphObj = await bucket.get(policy.storage.graphSnapshotPath);
        if (!graphObj) {
          return new Response(JSON.stringify({ error: "graph_snapshot_not_found" }), {
            status: 404,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              ...buildCacheHeaders(policy, { authenticated: true }),
            },
          });
        }

        const rawText =
          typeof graphObj.text === "function"
            ? await graphObj.text()
            : typeof graphObj.arrayBuffer === "function"
              ? new TextDecoder().decode(await graphObj.arrayBuffer())
              : String(graphObj.body ?? "{}");
        const graph = JSON.parse(rawText);
        const results = filterAndSearchGraphSnapshot(graph, {
          query,
          limit,
          sources: effectiveSources,
          types,
          edgeTypes,
          allowBoundaries: boundaryDecision.tierConfig.allowBoundaries,
          tier: boundaryDecision.tier,
        });

        return new Response(
          JSON.stringify({
            query,
            tier: boundaryDecision.tier,
            filters: {
              sources: effectiveSources,
              types,
              edgeTypes,
            },
            results,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "X-Quiescent-Tier": boundaryDecision.tier,
              ...buildCacheHeaders(policy, { authenticated: true }),
            },
          },
        );
      }

      // 5. Only check CDN cache (`caches.default`) for unauthenticated, non-gated public reads.
      const cache = !bypassCache ? getCache() : null;
      const cacheKey = cache ? new Request(url.toString(), { method: "GET" }) : null;
      if (cache && cacheKey) {
        const cached = await cache.match(cacheKey);
        if (cached) {
          return cached;
        }
      }

      // 6. Read snapshot/document from R2 bucket binding.
      const bucket = env[bucketBinding];
      if (!bucket || typeof bucket.get !== "function") {
        return new Response(
          JSON.stringify({ error: "r2_bucket_unbound", binding: bucketBinding }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              ...buildCacheHeaders(policy, { authenticated: true }),
            },
          },
        );
      }

      const { key, contentType } = resolveR2Key(pathname, policy);
      const object = await bucket.get(key);
      if (!object) {
        return new Response("Not Found\n", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            ...buildCacheHeaders(policy, { authenticated: true }),
          },
        });
      }

      const body =
        typeof object.arrayBuffer === "function"
          ? await object.arrayBuffer()
          : typeof object.text === "function"
            ? await object.text()
            : object.body;

      const responseHeaders = {
        "Content-Type": object.httpMetadata?.contentType || contentType,
        "X-Quiescent-Tier": boundaryDecision.tier,
        "X-Quiescent-Key": key,
        ...cacheHeaders,
      };
      if (isGated && paymentProof && !authenticated) {
        responseHeaders["PAYMENT-RESPONSE"] = base64EncodeUtf8(
          JSON.stringify({ settled: true, resource: pathname }),
        );
      }

      const response = new Response(request.method === "HEAD" ? null : body, {
        status: 200,
        headers: responseHeaders,
      });

      // 7. Store in CDN cache ONLY for unauthenticated, non-gated public responses.
      if (cache && cacheKey && request.method === "GET") {
        const putPromise = cache.put(cacheKey, response.clone());
        if (ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(putPromise);
        } else {
          await putPromise;
        }
      }

      return response;
    },
  };
}
