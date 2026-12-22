// Decouples "who is editing" (AuthAdapter) from "what credential commits"
// (TokenSource). Two built-in modes:
//
// - Forge OAuth (original quiescent): the user logs in against the forge and
//   commits with their own token. AuthAdapter = the session cookie, TokenSource
//   = forgeSessionTokenSource.
// - Host auth + service token: the host app already authenticates users
//   (better-auth, anything that can produce a WikiUser from a Request) and a
//   single forge token (PAT / app token) authors commits attributed to the
//   editing user via git author override.
import type { CommitSignature } from "@quiescent/git";
import type { Env } from "./env.ts";
import { getSessionById, getValidAccessToken, type Session } from "./session.ts";

export interface WikiUser {
  /**
   * Stable id used to key drafts. For better-auth prefer the email — ids from
   * non-persistent adapters change across restarts.
   */
  id: string;
  name?: string;
  email?: string;
  /** Direct commit to the default branch vs propose-via-pull-request. */
  canPush: boolean;
}

export interface AuthAdapter {
  /** Resolve the current user from a request, or null when unauthenticated. */
  getUser(request: Request, env: Env): Promise<WikiUser | null>;
}

export interface CommitIdentity {
  token: string;
  /** Author override passed to commitFiles; also mirrored as a Co-authored-by trailer. */
  author?: CommitSignature;
}

export interface TokenSource {
  /** sessionId is present only in forge-OAuth mode (token refresh needs it). */
  getCommitIdentity(user: WikiUser, sessionId?: string): Promise<CommitIdentity>;
}

/**
 * The service token must never author an anonymous commit: without an email
 * on the user there is nothing to attribute, so the flush fails before any
 * forge call. Hosts surface this as "set an email on your account to save".
 */
export class MissingAuthorEmailError extends Error {
  constructor(userId: string) {
    super(`user ${userId} has no email to attribute the commit to`);
    this.name = "MissingAuthorEmailError";
  }
}

/** Single shared forge credential; commits attributed via author override. */
export function serviceTokenSource(token: string): TokenSource {
  return {
    async getCommitIdentity(user) {
      if (!user.email) throw new MissingAuthorEmailError(user.id);
      return { token, author: { name: user.name || user.email, email: user.email } };
    },
  };
}

/** Original behavior: the user's own forge OAuth token, refreshed as needed. */
export function forgeSessionTokenSource(env: Env, origin: string): TokenSource {
  return {
    async getCommitIdentity(_user, sessionId) {
      if (!sessionId) throw new Error("forge-OAuth mode requires a sessionId");
      const session = await getSessionById(env, sessionId);
      if (!session) throw new Error(`session ${sessionId} expired or missing`);
      const token = await getValidAccessToken(env, origin, sessionId, session);
      return { token };
    },
  };
}

/** Picks the token source from the environment: SERVICE_TOKEN wins. */
export function resolveTokenSource(env: Env, origin: string): TokenSource {
  return env.SERVICE_TOKEN
    ? serviceTokenSource(env.SERVICE_TOKEN)
    : forgeSessionTokenSource(env, origin);
}

/** Adapts a forge-OAuth Session to the WikiUser shape used by drafts/flush. */
export function wikiUserFromSession(session: Session): WikiUser {
  return {
    id: String(session.userId),
    name: session.login,
    canPush: session.canPush,
  };
}

export interface AuthenticatedCaller {
  user: WikiUser;
  authMethod: "pkce" | "api-token";
}

export interface BearerTokenAuthOptions {
  /** Verify a PKCE Bearer access token (e.g. via JWKS / userinfo / session store). */
  verifyPkceToken?: (token: string, request: Request) => Promise<WikiUser | null> | WikiUser | null;
  /** Static API tokens (array or map of token -> WikiUser), compared in constant time. */
  apiTokens?: string[] | Record<string, WikiUser>;
  /** Custom async API token verifier. */
  verifyApiToken?: (token: string, request: Request) => Promise<WikiUser | null> | WikiUser | null;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0 && ab.length > 0;
}

/** Extract a Bearer token (`Authorization: Bearer ...`) or API key (`X-API-Key: ...`). */
export function extractBearerOrApiToken(
  request: Request,
): { token: string; header: "authorization" | "x-api-key" } | null {
  const auth = request.headers.get("authorization") ?? "";
  const bearer = auth.match(/^Bearer\s+(.+)$/i);
  if (bearer && bearer[1]?.trim()) {
    return { token: bearer[1].trim(), header: "authorization" };
  }
  const apiKey = (request.headers.get("x-api-key") ?? "").trim();
  if (apiKey) {
    return { token: apiKey, header: "x-api-key" };
  }
  return null;
}

/**
 * Create a fail-closed AuthAdapter + request authenticator supporting both
 * PKCE Bearer tokens and API tokens (via `Authorization: Bearer` or `X-API-Key`).
 */
export function createBearerTokenAuthAdapter(options: BearerTokenAuthOptions = {}): AuthAdapter & {
  authenticate(request: Request): Promise<AuthenticatedCaller | null>;
} {
  const staticTokenEntries: Array<[string, WikiUser]> = Array.isArray(options.apiTokens)
    ? options.apiTokens
        .filter((t) => typeof t === "string" && t.trim().length > 0)
        .map((t, idx) => [
          t.trim(),
          { id: `api-token-${idx + 1}`, name: "API Token Caller", canPush: false },
        ])
    : Object.entries(options.apiTokens ?? {}).filter(
        ([t]) => typeof t === "string" && t.trim().length > 0,
      );

  async function authenticate(request: Request): Promise<AuthenticatedCaller | null> {
    const extracted = extractBearerOrApiToken(request);
    if (!extracted) return null;

    const { token, header } = extracted;

    // 1. Try PKCE Bearer verification first when presented via Authorization: Bearer
    if (header === "authorization" && typeof options.verifyPkceToken === "function") {
      const user = await options.verifyPkceToken(token, request);
      if (user) {
        return { user, authMethod: "pkce" };
      }
    }

    // 2. Try custom API token verifier
    if (typeof options.verifyApiToken === "function") {
      const user = await options.verifyApiToken(token, request);
      if (user) {
        return { user, authMethod: "api-token" };
      }
    }

    // 3. Try static API token list/map in constant time
    for (const [candidate, user] of staticTokenEntries) {
      if (constantTimeStringEqual(candidate, token)) {
        return { user, authMethod: "api-token" };
      }
    }

    return null;
  }

  return {
    authenticate,
    async getUser(request: Request) {
      const caller = await authenticate(request);
      return caller ? caller.user : null;
    },
  };
}
