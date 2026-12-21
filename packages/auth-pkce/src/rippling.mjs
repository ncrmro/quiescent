// Unsupervised / Rippling SSO provider for quiescent.
// Supports both direct Rippling OIDC claims and Rippling SAML bridged via
// Kanidm or Better Auth. Enforces quiescent's host-auth + service-token
// commit attribution invariants:
//   1. Terminated / non-active employees are blocked FAIL-CLOSED.
//   2. MissingAuthorEmailError prevents anonymous service-token commits.

/**
 * Mirrors quiescent/code/server/src/auth.ts MissingAuthorEmailError.
 * The service token must never author an anonymous commit: without an email
 * on the user there is nothing to attribute, so flush fails before any forge call.
 */
export class MissingAuthorEmailError extends Error {
  constructor(userId) {
    super(`user ${userId} has no email to attribute the commit to`);
    this.name = "MissingAuthorEmailError";
  }
}

/**
 * Thrown fail-closed whenever a Rippling employee's employment_status is
 * terminated, inactive, suspended, missing, or otherwise not in the active allowlist.
 */
export class TerminatedEmployeeError extends Error {
  constructor(userId, status) {
    super(
      `employee ${userId} is not active in Rippling (employment_status=${status ?? "missing"})`,
    );
    this.name = "TerminatedEmployeeError";
    this.userId = userId;
    this.employmentStatus = status ?? null;
  }
}

/**
 * Mirrors quiescent/code/server/src/auth.ts serviceTokenSource().
 * Single shared forge credential; commits attributed via git author override.
 */
export function serviceTokenSource(token) {
  if (!token || typeof token !== "string") {
    throw new Error("serviceTokenSource requires a non-empty forge token");
  }
  return {
    async getCommitIdentity(user) {
      const email = typeof user?.email === "string" ? user.email.trim() : "";
      if (!email) {
        throw new MissingAuthorEmailError(user?.id ?? "unknown");
      }
      return {
        token,
        author: {
          name: (typeof user?.name === "string" && user.name.trim()) || email,
          email,
        },
      };
    },
  };
}

export const DEFAULT_ACTIVE_STATUSES = Object.freeze(["active"]);

export const DEFAULT_RIPPLING_POLICY = {
  activeStatuses: DEFAULT_ACTIVE_STATUSES,
  /** Departments granted direct push (`canPush: true`) + `write` scope. */
  writeDepartments: ["engineering", "platform", "security"],
  /** Departments granted PR-proposal (`canPush: false`) + `propose` scope. */
  proposeDepartments: ["product", "research", "design", "operations"],
  /** Explicit Rippling / bridged group names overriding department defaults. */
  groupScopes: {
    "wiki-admins": { scopes: ["admin", "write", "read"], canPush: true },
    "wiki-editors": { scopes: ["write", "read"], canPush: true },
    "wiki-contributors": { scopes: ["propose", "read"], canPush: false },
  },
  /** Prefix for client/vault-scoped Rippling groups, e.g. `client-artera` -> `read:artera`. */
  clientGroupPrefix: "client-",
};

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map((v) => normalizeString(v)).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Extract normalized Rippling attributes from either direct Rippling OIDC
 * claims or a SAML-bridged (Kanidm / Better Auth) session assertion.
 */
export function extractRipplingAttributes(claims) {
  const email = normalizeString(claims?.email || claims?.work_email);
  const fullName =
    normalizeString(claims?.name) ||
    [normalizeString(claims?.given_name), normalizeString(claims?.family_name)]
      .filter(Boolean)
      .join(" ");
  const id = normalizeString(claims?.employee_id || claims?.sub || email);
  const department = normalizeString(
    claims?.department || claims?.rippling_department || claims?.dept,
  );
  const groups = normalizeList(claims?.groups ?? claims?.rippling_groups);
  const employmentStatus = normalizeString(
    claims?.employment_status ?? claims?.employmentStatus,
  ).toLowerCase();

  return {
    id: id || "unknown",
    name: fullName || email || undefined,
    email: email || undefined,
    department: department || undefined,
    groups,
    employmentStatus: employmentStatus || null,
  };
}

/**
 * Map Rippling employee attributes into a quiescent WikiUser.
 *
 * FAIL-CLOSED: rejects any employee whose `employment_status` is not in the
 * allowed active set (default: `["active"]`). Terminated, offboarded,
 * suspended, or missing statuses all throw TerminatedEmployeeError.
 */
export function mapRipplingClaimsToWikiUser(claims, policy = DEFAULT_RIPPLING_POLICY) {
  const attrs = extractRipplingAttributes(claims);
  const allowedStatuses = new Set(
    (policy.activeStatuses ?? DEFAULT_ACTIVE_STATUSES).map((s) => s.toLowerCase()),
  );

  if (!attrs.employmentStatus || !allowedStatuses.has(attrs.employmentStatus)) {
    throw new TerminatedEmployeeError(attrs.id, attrs.employmentStatus);
  }

  const scopes = new Set(["read"]);
  let canPush = false;

  const dept = (attrs.department ?? "").toLowerCase();
  if ((policy.writeDepartments ?? []).map((d) => d.toLowerCase()).includes(dept)) {
    scopes.add("write");
    canPush = true;
  } else if ((policy.proposeDepartments ?? []).map((d) => d.toLowerCase()).includes(dept)) {
    scopes.add("propose");
  }

  const prefix = (policy.clientGroupPrefix ?? "client-").toLowerCase();
  for (const rawGroup of attrs.groups) {
    const group = rawGroup.toLowerCase();
    const mapped = policy.groupScopes?.[group];
    if (mapped) {
      for (const s of mapped.scopes) scopes.add(s);
      if (mapped.canPush) canPush = true;
      continue;
    }
    if (prefix && group.startsWith(prefix) && group.length > prefix.length) {
      const slug = group.slice(prefix.length);
      if (/^[a-z0-9-]+$/.test(slug)) {
        scopes.add(`read:${slug}`);
      }
    }
  }

  return {
    // Prefer email as stable draft key (matches quiescent WikiUser comment for Better Auth).
    id: attrs.email ?? attrs.id,
    name: attrs.name,
    email: attrs.email,
    canPush,
    scopes: [...scopes].sort(),
    department: attrs.department,
    groups: attrs.groups,
    employmentStatus: attrs.employmentStatus,
  };
}

/**
 * Build a quiescent-compatible AuthAdapter backed by Rippling SSO claims
 * (e.g. from Better Auth session middleware or a Kanidm SAML/OIDC bridge).
 *
 * `resolveClaims(request, env)` should return the verified SSO claims object,
 * or `null` if the request is unauthenticated.
 */
export function createRipplingAuthAdapter({ resolveClaims, policy = DEFAULT_RIPPLING_POLICY }) {
  if (typeof resolveClaims !== "function") {
    throw new Error("createRipplingAuthAdapter requires a resolveClaims(request, env) function");
  }
  return {
    async getUser(request, env) {
      const claims = await resolveClaims(request, env);
      if (!claims) return null;
      return mapRipplingClaimsToWikiUser(claims, policy);
    },
  };
}

/**
 * End-to-end helper: authenticate Rippling claims -> WikiUser -> CommitIdentity
 * using a single shared service token.
 *
 * Fails closed on:
 * - terminated / non-active / missing employment_status (TerminatedEmployeeError)
 * - missing or blank employee email (MissingAuthorEmailError)
 */
export async function attributeRipplingCommit({
  claims,
  serviceToken,
  policy = DEFAULT_RIPPLING_POLICY,
}) {
  const user = mapRipplingClaimsToWikiUser(claims, policy);
  const tokenSource = serviceTokenSource(serviceToken);
  const commitIdentity = await tokenSource.getCommitIdentity(user);
  return { user, commitIdentity };
}
