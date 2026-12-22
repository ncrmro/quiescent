// Cross-org and multi-forge connector URI parser, resolver, and graph projector.
// Supports explicit connector schemes (`fj://org/repo#123`, `fj://org/repo/Path`,
// custom schemes like `fj-partner://org/repo#42`) in wikilinks and standard Markdown
// links, plus bare `<org>/<repo>#123` and `<org>/<repo>/Path` references resolved
// via Organization frontmatter `git_forges` declarations.

import {
  slugifyConnectorId,
  toConnectorGraphEdge,
  toConnectorGraphNode,
  trimTrailingSlash,
} from "./core.mjs";

export const DEFAULT_FORGEJO_SCHEME = "fj";
export const DEFAULT_IMMICH_SCHEME = "immich";
export const DEFAULT_JELLYFIN_SCHEME = "jf";

const DEFAULT_BUILT_IN_SCHEMES = new Set([
  DEFAULT_FORGEJO_SCHEME,
  DEFAULT_IMMICH_SCHEME,
  DEFAULT_JELLYFIN_SCHEME,
]);

const RESERVED_SCHEMES = new Set([
  "http",
  "https",
  "mailto",
  "tel",
  "data",
  "javascript",
  "file",
  "ftp",
  "ssh",
  "git",
  "ws",
  "wss",
  "tag",
]);

const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/i;
const EXPLICIT_URI_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/\s#]+)\/([^/\s#]+)(?:(?:#(\d+))|(?:\/([^\s#]+)))?$/i;
const BARE_ISSUE_RE = /^([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)#(\d+)$/i;
const BARE_PATH_RE = /^([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)\/([^\s#]+)$/i;
export const BARE_ISSUE_TOKEN_RE = /(^|[\s([,;:])([a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*#\d+)\b/gi;
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;
const MARKDOWN_LINK_RE = /(?<!!)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function validateHttpBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimTrailingSlash(parsed.origin + parsed.pathname.replace(/\/+$/, ""));
  } catch {
    return null;
  }
}

function isSafeRelativePath(relPath) {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\\")) return false;
  if (/%(?:2e|2f|5c|00|25)/i.test(relPath)) return false;
  return relPath.split("/").every((seg) => seg !== "." && seg !== "..");
}

function isSafeSegment(seg) {
  return (
    typeof seg === "string" &&
    seg.length > 0 &&
    seg !== "." &&
    seg !== ".." &&
    !seg.includes("/") &&
    !seg.includes("\\") &&
    !/%(?:2e|2f|5c|00|25)/i.test(seg)
  );
}

export function normalizeConnectorScheme(scheme, fallback = DEFAULT_FORGEJO_SCHEME) {
  const raw = typeof scheme === "string" && scheme.trim() ? scheme.trim().toLowerCase() : fallback;
  if (!SCHEME_RE.test(raw) || RESERVED_SCHEMES.has(raw)) {
    throw new Error(`Invalid or reserved connector URI scheme: "${scheme}"`);
  }
  return raw;
}

/**
 * Extract normalized git forge bindings from an Organization node's frontmatter.
 * Supports:
 *   - `git_forges: ["fj://partner-labs", "fj-alt://partner-labs"]`
 *   - `git_forges: [{ scheme: "fj", org: "partner-labs", url: "http://...", defaultRepo: "wiki" }]`
 *   - `git_forge: "fj://partner-labs"` or `forge: "fj://partner-labs"`
 *   - `forges: [...]`
 */
export function extractOrgGitForges(frontmatter = {}, fallbackOrgSlug = "") {
  if (!frontmatter || typeof frontmatter !== "object") return [];
  const rawSources = [];
  for (const key of ["git_forges", "git_forge"]) {
    const val = frontmatter[key];
    if (val === undefined || val === null) continue;
    if (Array.isArray(val)) rawSources.push(...val);
    else rawSources.push(val);
  }

  const fallbackOrg = String(frontmatter.org || frontmatter.slug || fallbackOrgSlug || "")
    .trim()
    .toLowerCase();

  const bindings = [];
  for (const item of rawSources) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed) continue;

      const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):\/\/([^/\s#]+)/i);
      if (schemeMatch && !RESERVED_SCHEMES.has(schemeMatch[1].toLowerCase())) {
        bindings.push({
          scheme: schemeMatch[1].toLowerCase(),
          org: schemeMatch[2].trim(),
          baseUrl: null,
        });
        continue;
      }

      if (SCHEME_RE.test(trimmed) && !RESERVED_SCHEMES.has(trimmed.toLowerCase()) && fallbackOrg) {
        bindings.push({
          scheme: trimmed.toLowerCase(),
          org: fallbackOrg,
          baseUrl: null,
        });
      }
    } else if (item && typeof item === "object") {
      const rawScheme = typeof item.scheme === "string" ? item.scheme.trim().toLowerCase() : DEFAULT_FORGEJO_SCHEME;
      if (!SCHEME_RE.test(rawScheme) || RESERVED_SCHEMES.has(rawScheme)) continue;
      const org = String(item.org || fallbackOrg || "").trim();
      const baseUrl = validateHttpBaseUrl(item.url);
      if (org) {
        bindings.push({ scheme: rawScheme, org, baseUrl });
      }
    }
  }

  return bindings;
}

/**
 * Create a connector URI resolver context from administrator-configured connectors
 * and Organization frontmatter bindings. Content frontmatter never registers new schemes.
 */
export function createConnectorUriResolver({ connectors = [], organizations = [] } = {}) {
  const byScheme = new Map();
  const byOrg = new Map();

  for (const conn of connectors || []) {
    if (!conn || typeof conn !== "object") continue;
    const scheme = normalizeConnectorScheme(conn.scheme || conn.alias || DEFAULT_FORGEJO_SCHEME);
    const defaultSourceForScheme =
      scheme === DEFAULT_IMMICH_SCHEME
        ? "immich"
        : scheme === DEFAULT_JELLYFIN_SCHEME
          ? "jellyfin"
          : "forgejo";
    const entry = {
      scheme,
      name: conn.name || (scheme === DEFAULT_FORGEJO_SCHEME ? "forgejo" : `${defaultSourceForScheme}:${scheme}`),
      source: String(conn.source || conn.name || defaultSourceForScheme).trim().toLowerCase(),
      baseUrl: validateHttpBaseUrl(conn.baseUrl),
      defaultRef: conn.defaultRef || "main",
      dataBoundary: conn.dataBoundary || "local-only",
      connector: conn.connector || (typeof conn.listIssues === "function" ? conn : null),
    };
    byScheme.set(scheme, entry);
  }

  function hasScheme(scheme) {
    const clean = String(scheme || "").trim().toLowerCase();
    return DEFAULT_BUILT_IN_SCHEMES.has(clean) || byScheme.has(clean);
  }

  for (const orgEntry of organizations || []) {
    if (!orgEntry || typeof orgEntry !== "object") continue;
    const bindings = Array.isArray(orgEntry.gitForges)
      ? orgEntry.gitForges
      : extractOrgGitForges(orgEntry.frontmatter || orgEntry, orgEntry.slug || orgEntry.org || "");
    for (const binding of bindings) {
      // Content frontmatter may only bind to schemes configured by the host (or built-in defaults).
      if (!hasScheme(binding.scheme)) continue;
      const orgKey = binding.org.toLowerCase();
      if (!byOrg.has(orgKey)) {
        byOrg.set(orgKey, binding);
      }
    }
  }

  function getSchemeConfig(scheme) {
    const clean = String(scheme || "").trim().toLowerCase();
    return byScheme.get(clean) || null;
  }

  function getOrgBinding(org) {
    return byOrg.get(String(org || "").trim().toLowerCase()) || null;
  }

  /**
   * Parse an explicit connector URI (`fj://...`, `custom://...`) or a bare
   * org-scoped reference (`org/repo#123`, `org/repo/Path`) when `org` is declared
   * in an Organization node's frontmatter.
   */
  function parse(rawTarget, { allowBarePath = true } = {}) {
    const raw = String(rawTarget ?? "").trim();
    if (!raw) return null;

    // 1. Explicit scheme URI: `fj://org/repo#123`, `fj://org/repo/Path`, `fj://org/repo`
    const explicit = raw.match(EXPLICIT_URI_RE);
    if (explicit) {
      const scheme = explicit[1].toLowerCase();
      if (RESERVED_SCHEMES.has(scheme) || !hasScheme(scheme)) return null;
      const org = explicit[2];
      const repo = explicit[3];
      if (!isSafeSegment(org) || !isSafeSegment(repo)) return null;
      const issueNum = explicit[4] ? Number.parseInt(explicit[4], 10) : null;
      const relPath = explicit[5] || null;
      if (relPath && !isSafeRelativePath(relPath)) return null;
      const kind = issueNum !== null ? "issue" : relPath ? "path" : "repo";
      return {
        raw,
        implicit: false,
        scheme,
        org,
        repo,
        kind,
        ...(issueNum !== null ? { number: issueNum } : {}),
        ...(relPath ? { path: relPath } : {}),
      };
    }

    // 2. Bare org/repo#123 when `org` is declared in Organization frontmatter
    const bareIssue = raw.match(BARE_ISSUE_RE);
    if (bareIssue) {
      const org = bareIssue[1];
      const binding = getOrgBinding(org);
      if (!binding) return null;
      return {
        raw,
        implicit: true,
        scheme: binding.scheme,
        org,
        repo: bareIssue[2],
        kind: "issue",
        number: Number.parseInt(bareIssue[3], 10),
      };
    }

    // 3. Bare org/repo/Path (for wikilinks like `[[partner-labs/wiki/Architecture]]`)
    if (allowBarePath) {
      const barePath = raw.match(BARE_PATH_RE);
      if (barePath) {
        const org = barePath[1];
        const binding = getOrgBinding(org);
        if (!binding || !isSafeRelativePath(barePath[3])) return null;
        return {
          raw,
          implicit: true,
          scheme: binding.scheme,
          org,
          repo: barePath[2],
          kind: "path",
          path: barePath[3],
        };
      }
    }

    return null;
  }

  /**
   * Resolve a connector URI into canonical graph node ID, web href, and metadata.
   */
  function resolve(rawTarget, opts = {}) {
    const parsed = parse(rawTarget, opts);
    if (!parsed) return null;

    const schemeCfg = getSchemeConfig(parsed.scheme);
    const orgBinding = getOrgBinding(parsed.org);
    const orgBaseUrl =
      orgBinding && orgBinding.scheme === parsed.scheme ? orgBinding.baseUrl : null;
    const baseUrl = schemeCfg?.baseUrl || orgBaseUrl || null;
    const defaultRef = schemeCfg?.defaultRef || "main";
    const inferredSource =
      schemeCfg?.source ||
      (parsed.scheme === DEFAULT_IMMICH_SCHEME
        ? "immich"
        : parsed.scheme === DEFAULT_JELLYFIN_SCHEME
          ? "jellyfin"
          : "forgejo");
    const connectorName =
      schemeCfg?.name ||
      (inferredSource === "immich"
        ? "immich"
        : inferredSource === "jellyfin"
          ? "jellyfin"
          : parsed.scheme === DEFAULT_FORGEJO_SCHEME
            ? "forgejo"
            : `forgejo:${parsed.scheme}`);
    const source = inferredSource;
    const dataBoundary = schemeCfg?.dataBoundary || "local-only";

    let nodeType;
    let nodeSlug;
    let label;
    let href = null;
    let provenancePath;
    let canonicalUri;

    if (source === "immich") {
      // Strict allowlist: immich://album/<id>, immich://asset/<id>, immich://person/<id>
      if (parsed.number !== undefined || parsed.path !== undefined) return null;
      const entityKind = parsed.org.toLowerCase();
      const entityId = parsed.repo;
      if (!/^[a-zA-Z0-9_-]{2,64}$/.test(entityId)) return null;
      const prefix = parsed.scheme === DEFAULT_IMMICH_SCHEME ? "" : `${parsed.scheme}-`;
      if (entityKind === "album") {
        nodeType = "PhotoAlbum";
        nodeSlug = slugifyConnectorId(`${prefix}${entityId}`);
        label = `Immich Album ${entityId}`;
        provenancePath = `PhotoAlbum/${entityId}`;
        if (baseUrl) href = `${baseUrl}/albums/${encodeURIComponent(entityId)}`;
      } else if (entityKind === "person") {
        nodeType = "Person";
        nodeSlug = slugifyConnectorId(`${prefix}immich-${entityId}`);
        label = `Immich Person ${entityId}`;
        provenancePath = `Person/${entityId}`;
        if (baseUrl) href = `${baseUrl}/people/${encodeURIComponent(entityId)}`;
      } else if (entityKind === "asset") {
        nodeType = "PhotoAsset";
        nodeSlug = slugifyConnectorId(`${prefix}${entityId}`);
        label = `Immich Asset ${entityId}`;
        provenancePath = `PhotoAsset/${entityId}`;
        if (baseUrl) href = `${baseUrl}/photos/${encodeURIComponent(entityId)}`;
      } else {
        return null;
      }
      canonicalUri = `${parsed.scheme}://${entityKind}/${entityId}`;
    } else if (source === "jellyfin") {
      // Strict allowlist: jf://<kind>/<id>
      if (parsed.number !== undefined || parsed.path !== undefined) return null;
      const entityKind = parsed.org.toLowerCase();
      const entityId = parsed.repo;
      if (!/^[a-zA-Z0-9_-]{2,64}$/.test(entityId)) return null;
      const prefix = parsed.scheme === DEFAULT_JELLYFIN_SCHEME ? "" : `${parsed.scheme}-`;
      const JELLYFIN_ITEM_KINDS = new Set(["item", "movie", "series", "episode", "audio", "musicalbum"]);
      if (entityKind === "library") {
        nodeType = "MediaLibrary";
        nodeSlug = slugifyConnectorId(`${prefix}${entityId}`);
        label = `Jellyfin Library ${entityId}`;
        provenancePath = `MediaLibrary/${entityId}`;
        if (baseUrl) href = `${baseUrl}/web/index.html#!/list.html?topParentId=${encodeURIComponent(entityId)}`;
      } else if (JELLYFIN_ITEM_KINDS.has(entityKind)) {
        nodeType = "MediaItem";
        nodeSlug = slugifyConnectorId(`${prefix}${entityKind}-${entityId}`);
        label = `Jellyfin ${entityKind} ${entityId}`;
        provenancePath = `MediaItem/${entityId}`;
        if (baseUrl) href = `${baseUrl}/web/index.html#!/details?id=${encodeURIComponent(entityId)}`;
      } else {
        return null;
      }
      canonicalUri = `${parsed.scheme}://${entityKind}/${entityId}`;
    } else {
      const schemePrefix = parsed.scheme === DEFAULT_FORGEJO_SCHEME ? "" : `${parsed.scheme}-`;
      if (parsed.kind === "issue") {
        nodeType = "ForgejoIssue";
        nodeSlug = slugifyConnectorId(`${schemePrefix}${parsed.org}-${parsed.repo}-${parsed.number}`);
        label = `${parsed.org}/${parsed.repo}#${parsed.number}`;
        provenancePath = `${parsed.org}/${parsed.repo}/issues/${parsed.number}`;
        if (baseUrl) {
          href = `${baseUrl}/${encodeURIComponent(parsed.org)}/${encodeURIComponent(parsed.repo)}/issues/${parsed.number}`;
        }
      } else if (parsed.kind === "path") {
        nodeType = "ExternalNote";
        nodeSlug = slugifyConnectorId(`${schemePrefix}${parsed.org}-${parsed.repo}-${parsed.path}`);
        label = `${parsed.org}/${parsed.repo}/${parsed.path}`;
        const cleanPath = parsed.path.replace(/^\/+/, "");
        const filePath = /\.[a-z0-9]+$/i.test(cleanPath) ? cleanPath : `${cleanPath}.md`;
        provenancePath = `${parsed.org}/${parsed.repo}/${filePath}`;
        if (baseUrl) {
          const encoded = filePath
            .split("/")
            .map(encodeURIComponent)
            .join("/");
          href = `${baseUrl}/${encodeURIComponent(parsed.org)}/${encodeURIComponent(parsed.repo)}/src/branch/${encodeURIComponent(defaultRef)}/${encoded}`;
        }
      } else {
        nodeType = "ForgejoRepo";
        nodeSlug = slugifyConnectorId(`${schemePrefix}${parsed.org}-${parsed.repo}`);
        label = `${parsed.org}/${parsed.repo}`;
        provenancePath = `${parsed.org}/${parsed.repo}`;
        if (baseUrl) {
          href = `${baseUrl}/${encodeURIComponent(parsed.org)}/${encodeURIComponent(parsed.repo)}`;
        }
      }

      canonicalUri =
        parsed.kind === "issue"
          ? `${parsed.scheme}://${parsed.org}/${parsed.repo}#${parsed.number}`
          : parsed.kind === "path"
            ? `${parsed.scheme}://${parsed.org}/${parsed.repo}/${parsed.path}`
            : `${parsed.scheme}://${parsed.org}/${parsed.repo}`;
    }

    return {
      ...parsed,
      uri: canonicalUri,
      connector: connectorName,
      source,
      dataBoundary,
      baseUrl,
      href,
      nodeType,
      nodeSlug,
      nodeId: `${nodeType}:${nodeSlug}`,
      label,
      provenancePath,
    };
  }

  /**
   * Extract all resolved connector URI references from Markdown text:
   *   1. Wikilinks: `[[fj://org/repo#123|Label]]`, `[[partner-labs/wiki/Architecture]]`
   *   2. Standard Markdown links: `[Label](fj://org/repo#123)`
   *   3. Bare inline org issue refs: `partner-labs/telemetry#1` (outside code blocks)
   */
  function extractFromText(text) {
    const rawText = String(text || "");
    // Strip fenced code blocks and inline code so examples in code don't create false edges
    const stripped = rawText
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`\n]*`/g, " ");

    const found = [];
    const seen = new Set();
    const pushIfNew = (resolved, syntax, displayLabel = null) => {
      if (!resolved) return;
      const key = `${resolved.nodeId}\n${resolved.uri}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({
        ...resolved,
        syntax,
        displayLabel: displayLabel || resolved.label,
      });
    };

    // 1. Wikilinks
    for (const m of stripped.matchAll(WIKILINK_RE)) {
      const [target = "", alias] = m[1].split("|");
      const resolved = resolve(target.trim(), { allowBarePath: true });
      if (resolved) pushIfNew(resolved, "wikilink", alias?.trim() || null);
    }

    // 2. Standard Markdown links
    for (const m of stripped.matchAll(MARKDOWN_LINK_RE)) {
      const label = m[1].trim();
      const target = m[2].trim();
      const resolved = resolve(target, { allowBarePath: false });
      if (resolved) pushIfNew(resolved, "markdown", label || null);
    }

    // 3. Bare inline org/repo#123 references (only when org is declared in Organization frontmatter)
    if (byOrg.size > 0) {
      // Mask out already-matched wikilinks and markdown link targets so we don't double-match
      const proseOnly = stripped
        .replace(WIKILINK_RE, " ")
        .replace(MARKDOWN_LINK_RE, " ");
      for (const m of proseOnly.matchAll(BARE_ISSUE_TOKEN_RE)) {
        const candidate = m[2];
        const resolved = resolve(candidate, { allowBarePath: false });
        if (resolved) pushIfNew(resolved, "bare", candidate);
      }
    }

    return found;
  }

  return {
    schemes: byScheme,
    organizations: byOrg,
    hasScheme,
    getSchemeConfig,
    getOrgBinding,
    parse,
    resolve,
    extractFromText,
  };
}

/**
 * Convert a resolved connector URI into a canonical Draft-07 Quiescent graph node.
 */
export function toConnectorUriGraphNode(resolved) {
  return toConnectorGraphNode({
    connector: resolved.connector,
    type: resolved.nodeType,
    slug: resolved.nodeSlug,
    label: resolved.displayLabel || resolved.label,
    text: "",
    dataBoundary: resolved.dataBoundary || "local-only",
    properties: {
      source: resolved.source || "forgejo",
      scheme: resolved.scheme,
      uri: resolved.uri,
      org: resolved.org,
      repo: resolved.repo,
      external: true,
      ...(resolved.number !== undefined ? { number: resolved.number } : {}),
      ...(resolved.path !== undefined ? { path: resolved.path } : {}),
      ...(resolved.href ? { url: resolved.href } : {}),
    },
    provenancePath: resolved.provenancePath,
  });
}

/**
 * Convert a wiki-node -> resolved-connector-URI reference into a canonical graph edge.
 */
export function toConnectorUriGraphEdge(fromNodeId, resolved, provenance) {
  const edgeType = resolved.kind === "issue" ? "TracksIssue" : "LinksExternal";
  const edge = toConnectorGraphEdge({
    connector: resolved.connector,
    from: fromNodeId,
    to: resolved.nodeId,
    type: edgeType,
    properties: {
      source: resolved.source || "forgejo",
      scheme: resolved.scheme,
      uri: resolved.uri,
      org: resolved.org,
      repo: resolved.repo,
      implicit: Boolean(resolved.implicit),
      ...(resolved.syntax ? { syntax: resolved.syntax } : {}),
    },
    provenancePath: provenance?.path || resolved.provenancePath,
  });
  if (provenance?.repo && provenance?.path) {
    edge.provenance = { repo: provenance.repo, path: provenance.path };
  }
  return edge;
}
