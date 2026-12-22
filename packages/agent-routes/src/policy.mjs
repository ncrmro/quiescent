// Vendor-neutral quiescent.policy.json loader, Draft-07 schema validator,
// boundary-tier evaluator, cache-header builder, and x402 path matcher.
// Zero external dependencies; compatible with Node.js, Cloudflare Workers, and browsers.

export const POLICY_VERSION = "1.0";

export class PolicyValidationError extends Error {
  constructor(errors) {
    super(`Invalid quiescent.policy.json:\n- ${errors.join("\n- ")}`);
    this.name = "PolicyValidationError";
    this.errors = errors;
  }
}

export const DEFAULT_POLICY = Object.freeze({
  version: "1.0",
  site: {
    name: "Quiescent Knowledge Graph",
    baseUrl: "https://wiki.ncrmro.com",
    description:
      "Local-first, agent-readable Markdown knowledge graph with boundary tiers and x402 gating.",
  },
  storage: {
    graphSnapshotPath: "graph.json",
    indexPath: "index.json",
    llmsTxtPath: "llms.txt",
    parquetPrefix: "snapshots/",
  },
  boundaries: {
    defaultTier: "upstream",
    tiers: {
      local: {
        allowBoundaries: ["public", "upstream-ok", "private", "internal", "local-only"],
        allowSources: ["*"],
        allowSearch: true,
        allowRawMarkdown: true,
        allowSpa: true,
        requireAuth: false,
      },
      upstream: {
        allowBoundaries: ["public", "upstream-ok"],
        allowSources: ["wiki"],
        allowSearch: false,
        allowRawMarkdown: false,
        allowSpa: false,
        requireAuth: true,
        allowlistRoutes: ["/index.json", "/llms.txt", "/Organization/*"],
      },
    },
  },
  routes: {
    search: {
      path: "/api/search",
      enabled: true,
      defaultHops: 2,
      maxHops: 4,
      maxLimit: 50,
    },
    index: { path: "/index.json", enabled: true },
    llms: { path: "/llms.txt", enabled: true },
    markdown: { contentNegotiation: true, acceptHeader: "text/markdown" },
  },
  cache: {
    authenticated: {
      cacheControl: "private, no-store",
      vary: ["Accept", "Authorization", "X-Payment"],
    },
    public: {
      cacheControl: "public, max-age=60, stale-while-revalidate=300",
      vary: ["Accept"],
    },
  },
  payment: {
    x402: {
      enabled: true,
      network: "base-sepolia",
      currency: "USDC",
      priceAtomic: "1000",
      payToEnv: "X402_PAY_TO",
      facilitatorApiKeyEnv: "X402_FACILITATOR_API_KEY",
      gatedPaths: ["/Idea/", "/Opportunity/", "/org/"],
    },
  },
});

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((item) => isNonEmptyString(item));
}

function validateTier(name, tier, errors, { requireAllowlist = false } = {}) {
  if (!isPlainObject(tier)) {
    errors.push(`boundaries.tiers.${name} must be an object`);
    return;
  }
  if (!isStringArray(tier.allowBoundaries)) {
    errors.push(`boundaries.tiers.${name}.allowBoundaries must be an array of strings`);
  }
  if (tier.allowSources !== undefined && !isStringArray(tier.allowSources)) {
    errors.push(`boundaries.tiers.${name}.allowSources must be an array of strings`);
  }
  for (const boolKey of ["allowSearch", "allowRawMarkdown", "allowSpa", "requireAuth"]) {
    if (typeof tier[boolKey] !== "boolean") {
      errors.push(`boundaries.tiers.${name}.${boolKey} must be a boolean`);
    }
  }
  if (requireAllowlist) {
    if (!isStringArray(tier.allowlistRoutes)) {
      errors.push(`boundaries.tiers.${name}.allowlistRoutes must be an array of strings`);
    }
  } else if (tier.allowlistRoutes !== undefined && !isStringArray(tier.allowlistRoutes)) {
    errors.push(`boundaries.tiers.${name}.allowlistRoutes must be an array of strings`);
  }
}

/**
 * Validate a parsed quiescent.policy.json object against the canonical Draft-07 schema.
 * Returns an array of error strings (empty when valid).
 */
export function validatePolicy(policy) {
  const errors = [];
  if (!isPlainObject(policy)) {
    return ["Policy must be a JSON object"];
  }

  if (policy.version !== POLICY_VERSION) {
    errors.push(`version must be "${POLICY_VERSION}"`);
  }

  // site
  if (!isPlainObject(policy.site)) {
    errors.push("site must be an object");
  } else {
    if (!isNonEmptyString(policy.site.name)) errors.push("site.name must be a non-empty string");
    if (!isNonEmptyString(policy.site.baseUrl)) {
      errors.push("site.baseUrl must be a valid URL string");
    } else {
      try {
        new URL(policy.site.baseUrl);
      } catch {
        errors.push(`site.baseUrl is not a valid URL: ${policy.site.baseUrl}`);
      }
    }
    if (typeof policy.site.description !== "string") {
      errors.push("site.description must be a string");
    }
  }

  // storage
  if (!isPlainObject(policy.storage)) {
    errors.push("storage must be an object");
  } else {
    for (const key of ["graphSnapshotPath", "indexPath", "llmsTxtPath", "parquetPrefix"]) {
      if (!isNonEmptyString(policy.storage[key])) {
        errors.push(`storage.${key} must be a non-empty string`);
      }
    }
  }

  // boundaries
  if (!isPlainObject(policy.boundaries)) {
    errors.push("boundaries must be an object");
  } else {
    if (policy.boundaries.defaultTier !== "local" && policy.boundaries.defaultTier !== "upstream") {
      errors.push('boundaries.defaultTier must be "local" or "upstream"');
    }
    if (!isPlainObject(policy.boundaries.tiers)) {
      errors.push("boundaries.tiers must be an object");
    } else {
      validateTier("local", policy.boundaries.tiers.local, errors);
      validateTier("upstream", policy.boundaries.tiers.upstream, errors, {
        requireAllowlist: true,
      });
    }
  }

  // routes
  if (!isPlainObject(policy.routes)) {
    errors.push("routes must be an object");
  } else {
    const { search, index, llms, markdown } = policy.routes;
    if (!isPlainObject(search)) {
      errors.push("routes.search must be an object");
    } else {
      if (!isNonEmptyString(search.path) || !search.path.startsWith("/")) {
        errors.push('routes.search.path must start with "/"');
      }
      if (typeof search.enabled !== "boolean") errors.push("routes.search.enabled must be boolean");
      if (!Number.isInteger(search.defaultHops) || search.defaultHops < 0) {
        errors.push("routes.search.defaultHops must be a non-negative integer");
      }
      if (!Number.isInteger(search.maxHops) || search.maxHops < search.defaultHops) {
        errors.push("routes.search.maxHops must be an integer >= defaultHops");
      }
      if (!Number.isInteger(search.maxLimit) || search.maxLimit < 1) {
        errors.push("routes.search.maxLimit must be a positive integer");
      }
    }
    for (const [k, obj] of [
      ["index", index],
      ["llms", llms],
    ]) {
      if (!isPlainObject(obj)) {
        errors.push(`routes.${k} must be an object`);
      } else {
        if (!isNonEmptyString(obj.path) || !obj.path.startsWith("/")) {
          errors.push(`routes.${k}.path must start with "/"`);
        }
        if (typeof obj.enabled !== "boolean") errors.push(`routes.${k}.enabled must be boolean`);
      }
    }
    if (!isPlainObject(markdown)) {
      errors.push("routes.markdown must be an object");
    } else {
      if (typeof markdown.contentNegotiation !== "boolean") {
        errors.push("routes.markdown.contentNegotiation must be boolean");
      }
      if (!isNonEmptyString(markdown.acceptHeader)) {
        errors.push("routes.markdown.acceptHeader must be a non-empty string");
      }
    }
  }

  // cache
  if (!isPlainObject(policy.cache)) {
    errors.push("cache must be an object");
  } else {
    const authCache = policy.cache.authenticated;
    if (!isPlainObject(authCache)) {
      errors.push("cache.authenticated must be an object");
    } else {
      const cc = String(authCache.cacheControl ?? "").toLowerCase();
      if (!cc.includes("private") || !cc.includes("no-store")) {
        errors.push('cache.authenticated.cacheControl must contain both "private" and "no-store"');
      }
      if (!isStringArray(authCache.vary)) {
        errors.push("cache.authenticated.vary must be an array of header names");
      } else {
        const lowerVary = new Set(authCache.vary.map((h) => h.toLowerCase()));
        for (const required of ["accept", "authorization", "x-payment"]) {
          if (!lowerVary.has(required)) {
            errors.push(`cache.authenticated.vary must include "${required}"`);
          }
        }
      }
    }

    const pubCache = policy.cache.public;
    if (!isPlainObject(pubCache)) {
      errors.push("cache.public must be an object");
    } else {
      if (!isNonEmptyString(pubCache.cacheControl)) {
        errors.push("cache.public.cacheControl must be a non-empty string");
      }
      if (!isStringArray(pubCache.vary)) {
        errors.push("cache.public.vary must be an array of header names");
      }
    }
  }

  // payment
  if (!isPlainObject(policy.payment) || !isPlainObject(policy.payment.x402)) {
    errors.push("payment.x402 must be an object");
  } else {
    const x402 = policy.payment.x402;
    if (typeof x402.enabled !== "boolean") errors.push("payment.x402.enabled must be boolean");
    for (const key of ["network", "currency", "payToEnv", "facilitatorApiKeyEnv"]) {
      if (!isNonEmptyString(x402[key])) {
        errors.push(`payment.x402.${key} must be a non-empty string`);
      }
    }
    if (!isNonEmptyString(x402.priceAtomic) || !/^[0-9]+$/.test(x402.priceAtomic)) {
      errors.push("payment.x402.priceAtomic must be a numeric string in atomic units");
    }
    if (!isStringArray(x402.gatedPaths) || x402.gatedPaths.some((p) => !p.startsWith("/"))) {
      errors.push('payment.x402.gatedPaths must be an array of paths starting with "/"');
    }
  }

  return errors;
}

/**
 * Parse and validate a policy from a JSON string or plain object.
 */
export function parsePolicy(raw) {
  const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
  const errors = validatePolicy(obj);
  if (errors.length > 0) {
    throw new PolicyValidationError(errors);
  }
  return obj;
}

/**
 * Load and validate a `quiescent.policy.json` file from disk (Node.js only).
 */
export async function loadPolicy(filePath) {
  const { readFile } = await import("node:fs/promises");
  const raw = await readFile(filePath, "utf8");
  return parsePolicy(raw);
}

const DANGEROUS_ENCODED_PATH_RE = /%(?:2e|2f|5c|00|25)/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control chars in URLs
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Validate a URL pathname fail-closed against traversal, double-slash bypasses (`//`),
 * backslashes, control/null bytes, and dangerous percent-encodings (`%2e`, `%2f`, `%5c`, `%00`, `%25`).
 */
export function isSafeRequestPath(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith("/")) return false;
  if (pathname.includes("//") || pathname.includes("\\") || pathname.includes("..")) return false;
  if (CONTROL_CHAR_RE.test(pathname) || DANGEROUS_ENCODED_PATH_RE.test(pathname)) return false;
  return true;
}

/** Match a request pathname against a route allowlist pattern (exact or trailing `*`). */
export function matchesRoutePattern(pathname, pattern) {
  if (pattern === pathname) return true;
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return pathname.startsWith(prefix);
  }
  return false;
}

/** Check whether a pathname is gated by `payment.x402.gatedPaths`. */
export function isPathX402Gated(policy, pathname) {
  const x402 = policy?.payment?.x402;
  if (!x402?.enabled) return false;
  if (!isSafeRequestPath(pathname)) return false;
  const lowerPath = pathname.toLowerCase();
  return x402.gatedPaths.some((prefix) => lowerPath.startsWith(prefix.toLowerCase()));
}

/**
 * Build Cache-Control and Vary headers from policy.
 * Always returns authenticated (`private, no-store`) headers when authenticated or gated.
 */
export function buildCacheHeaders(policy, { authenticated = false, gated = false } = {}) {
  const section = authenticated || gated ? policy.cache.authenticated : policy.cache.public;
  return {
    "Cache-Control": section.cacheControl,
    Vary: section.vary.join(", "),
  };
}

/**
 * Enforce boundary-tier access policy (fail-closed to `policy.boundaries.defaultTier`).
 *
 * Returns `{ allowed: true, tier, tierConfig }` or `{ allowed: false, status, reason, tier }`.
 */
export function evaluateBoundaryPolicy(
  policy,
  {
    tier,
    pathname,
    authenticated = false,
    isSearch = false,
    isRawMarkdown = false,
    isSpa = false,
    dataBoundary = null,
  },
) {
  const resolvedTier =
    tier === "local" || tier === "upstream" ? tier : policy.boundaries.defaultTier;
  const tierConfig = policy.boundaries.tiers[resolvedTier];

  if (!tierConfig) {
    return {
      allowed: false,
      status: 403,
      reason: `unknown_tier:${resolvedTier}`,
      tier: resolvedTier,
    };
  }

  // Reject path traversal, double-slash bypasses (`//`), backslashes, null/control bytes,
  // and dangerous percent-encodings (`%2e`, `%2f`, `%5c`, `%00`, `%25`) fail-closed.
  if (!isSafeRequestPath(pathname)) {
    return {
      allowed: false,
      status: 400,
      reason: "invalid_path",
      tier: resolvedTier,
    };
  }

  if (tierConfig.requireAuth && !authenticated) {
    return {
      allowed: false,
      status: 401,
      reason: "auth_required",
      tier: resolvedTier,
    };
  }

  if (isSearch && !tierConfig.allowSearch) {
    return {
      allowed: false,
      status: 403,
      reason: "search_disallowed_for_tier",
      tier: resolvedTier,
    };
  }

  if (Array.isArray(tierConfig.allowlistRoutes) && tierConfig.allowlistRoutes.length > 0) {
    const matched = tierConfig.allowlistRoutes.some((pattern) =>
      matchesRoutePattern(pathname, pattern),
    );
    if (!matched) {
      return {
        allowed: false,
        status: 404,
        reason: "route_not_in_tier_allowlist",
        tier: resolvedTier,
      };
    }
  } else {
    if (isRawMarkdown && !tierConfig.allowRawMarkdown) {
      return {
        allowed: false,
        status: 403,
        reason: "raw_markdown_disallowed_for_tier",
        tier: resolvedTier,
      };
    }
    if (isSpa && !tierConfig.allowSpa) {
      return {
        allowed: false,
        status: 403,
        reason: "spa_disallowed_for_tier",
        tier: resolvedTier,
      };
    }
  }

  if (dataBoundary && !tierConfig.allowBoundaries.includes(dataBoundary)) {
    return {
      allowed: false,
      status: 404,
      reason: `boundary_disallowed:${dataBoundary}`,
      tier: resolvedTier,
    };
  }

  return {
    allowed: true,
    tier: resolvedTier,
    tierConfig,
  };
}

/**
 * Resolve the effective `allowSources` list for a tier (defaults to `["*"]` for `local`
 * and `["wiki"]` for `upstream`).
 */
export function getTierAllowedSources(policy, tier) {
  const resolvedTier =
    tier === "local" || tier === "upstream" ? tier : policy?.boundaries?.defaultTier;
  const tierConfig = policy?.boundaries?.tiers?.[resolvedTier];
  if (!tierConfig) return [];
  if (Array.isArray(tierConfig.allowSources)) {
    return tierConfig.allowSources
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean);
  }
  return resolvedTier === "local" ? ["*"] : ["wiki"];
}

/**
 * Check whether a datasource (`source`) is allowed for a given boundary tier.
 * `"*"` in `allowSources` permits all sources; otherwise matches case-insensitively.
 * Fails closed when tier or source is missing/invalid.
 */
export function isSourceAllowedForTier(policy, tier, source) {
  if (typeof source !== "string" || !source.trim()) return false;
  const allowSources = getTierAllowedSources(policy, tier);
  if (allowSources.length === 0) return false;
  if (allowSources.includes("*")) return true;
  return allowSources.includes(source.trim().toLowerCase());
}

/**
 * Intersect optional caller-requested sources with a tier's `allowSources`.
 * Returns `null` when all sources are allowed without restriction, or a lowercase `string[]`
 * (which may be empty `[]` when no requested sources are permitted — fail-closed).
 */
export function intersectAllowedSourcesForTier(policy, tier, requestedSources = null) {
  const allowSources = getTierAllowedSources(policy, tier);
  const tierAllowsAll = allowSources.includes("*");

  const normalizedRequested =
    requestedSources === null || requestedSources === undefined
      ? null
      : (Array.isArray(requestedSources) ? requestedSources : String(requestedSources).split(","))
          .map((s) => String(s).trim().toLowerCase())
          .filter(Boolean);

  if (!normalizedRequested || normalizedRequested.length === 0 || normalizedRequested.includes("*")) {
    return tierAllowsAll ? null : allowSources;
  }

  if (tierAllowsAll) {
    return [...new Set(normalizedRequested)];
  }

  const allowSet = new Set(allowSources);
  return [...new Set(normalizedRequested.filter((s) => allowSet.has(s)))];
}
