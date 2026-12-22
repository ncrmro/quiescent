// Connector-agnostic HTTP write-passthrough handler for Quiescent.
// Enforces:
//   1. Fail-closed authentication via caller-provided `options.authenticate(request)`
//   2. Explicit action authorization (`action.authorize` or `caller.user.canPush`)
//   3. Boundary-tier & datasource (`allowSources`) policy enforcement (on both GET discovery and POST)
//   4. 64 KiB body limit + Draft-07 JSON Schema root validation (no caller-controlled sub-schema bypass)
//   5. Deterministic Markdown rendering with escaped, header-first caller attribution
//   6. `Cache-Control: private, no-store` on every response

import {
  renderStructuredMarkdown,
  validateJsonSchema,
} from "@quiescent/connectors/actions";
import {
  buildCacheHeaders,
  DEFAULT_POLICY,
  evaluateBoundaryPolicy,
  isSourceAllowedForTier,
} from "./policy.mjs";

const MAX_BODY_BYTES = 64 * 1024;

function jsonResponse(payload, status, headers = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function sanitizeAttribution(str) {
  return String(str ?? "")
    .replace(/[\r\n<>_`*[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function isActionPermittedForTier(action, policy, decision) {
  const allowedBoundaries = new Set(decision.tierConfig.allowBoundaries ?? []);
  const boundary = action.dataBoundary || "local-only";
  return (
    isSourceAllowedForTier(policy, decision.tier, action.source) &&
    allowedBoundaries.has(boundary)
  );
}

export async function handleConnectorWriteRequest(request, options = {}) {
  const policy = options.policy ?? DEFAULT_POLICY;
  const authHeaders = buildCacheHeaders(policy, { authenticated: true });
  const registry = options.registry;

  if (!registry || typeof registry.get !== "function") {
    return jsonResponse(
      { error: "registry_unconfigured", message: "Connector action registry is required." },
      500,
      authHeaders,
    );
  }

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
        "WWW-Authenticate": 'Bearer realm="quiescent-connector-write"',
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
    isSearch: false,
  });
  if (!decision.allowed) {
    return jsonResponse(
      { error: decision.reason, tier: decision.tier },
      decision.status,
      authHeaders,
    );
  }

  // Schema discovery filtered by the exact same tier/source/boundary predicate as execution
  if (request.method === "GET") {
    const actionId = options.actionId ?? null;
    if (actionId) {
      const action = registry.get(actionId);
      if (!action || !isActionPermittedForTier(action, policy, decision)) {
        return jsonResponse({ error: "action_not_found", action: actionId }, 404, authHeaders);
      }
      return jsonResponse(
        {
          id: action.id,
          connector: action.connector,
          source: action.source,
          description: action.description,
          discriminatorKey: action.discriminatorKey,
          schema: action.schema,
        },
        200,
        authHeaders,
      );
    }
    const visible = registry
      .list()
      .filter((action) => isActionPermittedForTier(action, policy, decision));
    return jsonResponse({ actions: visible }, 200, authHeaders);
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, authHeaders);
  }

  // Enforce bounded request body size (64 KiB)
  const contentLength = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return jsonResponse(
      { error: "payload_too_large", maxBytes: MAX_BODY_BYTES },
      413,
      authHeaders,
    );
  }

  let rawText;
  let payload;
  try {
    rawText = await request.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_BODY_BYTES) {
      return jsonResponse(
        { error: "payload_too_large", maxBytes: MAX_BODY_BYTES },
        413,
        authHeaders,
      );
    }
    payload = JSON.parse(rawText);
  } catch {
    return jsonResponse(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      400,
      authHeaders,
    );
  }

  const actionId = options.actionId ?? null;
  if (!actionId) {
    return jsonResponse(
      { error: "missing_action", message: "Action ID must be specified in the route." },
      400,
      authHeaders,
    );
  }

  const action = registry.get(actionId);
  if (!action) {
    return jsonResponse({ error: "action_not_found", action: actionId }, 404, authHeaders);
  }

  // 3. Enforce datasource & data-boundary policy identically to GET discovery (404 when hidden)
  if (!isActionPermittedForTier(action, policy, decision)) {
    return jsonResponse(
      { error: "action_not_found", action: action.id },
      404,
      authHeaders,
    );
  }

  // 4. Explicit write authorization (fail-closed: defaults to caller.user.canPush)
  const authorized =
    typeof action.authorize === "function"
      ? Boolean(await action.authorize(caller, payload))
      : Boolean(caller.user.canPush);
  if (!authorized) {
    return jsonResponse(
      {
        error: "forbidden",
        message: `Caller "${caller.user.id}" is not authorized to execute "${action.id}".`,
      },
      403,
      authHeaders,
    );
  }

  // 5. Draft-07 JSON Schema validation against the root schema (never caller-selected)
  const validation = validateJsonSchema(payload, action.schema);
  if (!validation.valid) {
    return jsonResponse(
      {
        error: "schema_validation_failed",
        action: action.id,
        errors: validation.errors,
      },
      422,
      authHeaders,
    );
  }

  // 6. Render deterministic Markdown body with header-first escaped attribution
  const safeName = sanitizeAttribution(caller.user.name || caller.user.id);
  const safeEmail = caller.user.email ? ` (${sanitizeAttribution(caller.user.email)})` : "";
  const attributionHeader = `> Submitted via Quiescent (${sanitizeAttribution(caller.authMethod ?? "api-token")}) by **${safeName}**${safeEmail}`;
  const renderedBody =
    typeof action.renderBody === "function"
      ? await action.renderBody(payload, { caller, attributionHeader })
      : renderStructuredMarkdown(payload, { header: attributionHeader });

  // 7. Execute connector action (without forwarding Quiescent's own bearer secret)
  const startedAt = performance.now();
  try {
    const result = await action.execute({
      payload,
      renderedBody,
      caller: { user: caller.user, authMethod: caller.authMethod ?? "api-token" },
      user: caller.user,
      authMethod: caller.authMethod ?? "api-token",
    });
    return jsonResponse(
      {
        ok: true,
        action: action.id,
        connector: action.connector,
        authMethod: caller.authMethod ?? "api-token",
        caller: caller.user.id,
        latencyMs: Number((performance.now() - startedAt).toFixed(2)),
        renderedBody,
        result,
      },
      201,
      authHeaders,
    );
  } catch (err) {
    return jsonResponse(
      {
        error: "connector_execution_failed",
        action: action.id,
        upstreamStatus: typeof err?.status === "number" ? err.status : null,
        message: err instanceof Error ? err.message : String(err),
      },
      502,
      authHeaders,
    );
  }
}
