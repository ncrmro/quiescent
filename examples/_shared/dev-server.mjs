import crypto from "node:crypto";
import fs from "node:fs";

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export function loadEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^export\s+([A-Z0-9_]+)="(.*)"$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Allow only http:, https:, or single-slash relative paths in rendered href attributes. */
export function isSafeHref(rawUrl) {
  const s = String(rawUrl ?? "").trim();
  if (!s) return false;
  if (s.startsWith("/") && !s.startsWith("//")) return true;
  try {
    const parsed = new URL(s);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function safeTokenEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function readRequestBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Payload too large"), { status: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function toWebRequest(req, port, bodyText = null) {
  const host = req.headers.host || `127.0.0.1:${port}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else if (v !== undefined) {
      headers.set(k, v);
    }
  }
  return new Request(`http://${host}${req.url}`, {
    method: req.method,
    headers,
    ...(bodyText !== null && req.method !== "GET" && req.method !== "HEAD" ? { body: bodyText } : {}),
  });
}

export async function sendWebResponse(res, webRes) {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  res.end(Buffer.from(await webRes.arrayBuffer()));
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

export function sendError(res, err) {
  console.error(err);
  if (res.headersSent) return;
  if (err?.status === 413) {
    sendJson(res, 413, { error: "payload_too_large" });
    return;
  }
  sendJson(res, 500, { error: "internal_error" });
}

export function createDevAuthAdapter({ createBearerTokenAuthAdapter, apiToken, pkceToken, pkceUser }) {
  return createBearerTokenAuthAdapter({
    apiTokens: [apiToken],
    verifyPkceToken: async (token) => (safeTokenEqual(token, pkceToken) ? pkceUser : null),
  });
}

/**
 * Shared API dispatcher for Quiescent example dev servers:
 * `/api/health`, `/api/actions`, `/api/actions/:id`, and `/api/search/live`.
 */
export async function handleSharedApiRoutes({
  req,
  res,
  reqUrl,
  port,
  authAdapter,
  actionRegistry,
  connectors,
  buildLiveState,
  healthPayload,
  allowTierQuery = false,
  handleConnectorWriteRequest,
  handleLiveSearchRequest,
  searchGraph,
  policy,
}) {
  const pathname = reqUrl.pathname;

  if (pathname === "/api/health") {
    sendJson(res, 200, { ok: true, ...healthPayload });
    return true;
  }

  if (pathname === "/api/actions" || pathname.startsWith("/api/actions/")) {
    let actionId = null;
    if (pathname.startsWith("/api/actions/")) {
      try {
        actionId = decodeURIComponent(pathname.slice("/api/actions/".length));
      } catch {
        sendJson(res, 400, { error: "invalid_action_id" });
        return true;
      }
    }
    const bodyText = req.method === "POST" ? await readRequestBody(req) : null;
    const requestedTier =
      allowTierQuery && reqUrl.searchParams.get("tier") === "upstream" ? "upstream" : "local";
    const webRes = await handleConnectorWriteRequest(toWebRequest(req, port, bodyText), {
      registry: actionRegistry,
      actionId,
      policy,
      tier: requestedTier,
      authenticate: (r) => authAdapter.authenticate(r),
    });
    await sendWebResponse(res, webRes);
    return true;
  }

  if (pathname === "/api/search/live") {
    const webReq = toWebRequest(req, port);
    const caller = await authAdapter.authenticate(webReq);
    const state = caller ? await buildLiveState() : null;
    const requestedTier =
      allowTierQuery && reqUrl.searchParams.get("tier") === "upstream" ? "upstream" : "local";
    const webRes = await handleLiveSearchRequest(webReq, {
      graph: state?.mergedGraph ?? null,
      searchGraph,
      policy,
      tier: requestedTier,
      connectors,
      authenticate: async () => caller,
    });
    await sendWebResponse(res, webRes);
    return true;
  }

  return false;
}
