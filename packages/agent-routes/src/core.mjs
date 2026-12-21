// Zero-dependency ESM core for Quiescent agent .md routes, index map,
// llms.txt, content negotiation, and HTTP 402 (x402) / access-control gating.
// Aligned with archive/quiescent/code/wiki/src/{notes,graph}.ts and
// Draft-07 graph.schema.json (canonical node IDs: ^[A-Z][A-Za-z0-9]*:[a-z0-9][a-z0-9-]*$).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Matches Obsidian-style `[[target]]` or `[[target|alias]]`. */
export const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

/** Draft-07 graph.schema.json canonical node ID pattern. */
export const CANONICAL_ID_RE = /^[A-Z][A-Za-z0-9]*:[a-z0-9][a-z0-9-]*$/;

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  ".forgejo",
  ".github",
  "node_modules",
  "wiki.worktrees",
]);

/** Default directory-prefix access policy for ncrmro/wiki. */
export const DEFAULT_ACCESS_RULES = [
  { prefix: "Person/", tier: "private" },
  { prefix: "Relationship/", tier: "private" },
  { prefix: "Home/", tier: "private" },
  { prefix: "Idea/", tier: "agent-402" },
  { prefix: "Opportunity/", tier: "agent-402" },
  { prefix: "org/", tier: "agent-402" },
];

/**
 * Lightweight deterministic slugger (ASCII-normalized, lowercase, hyphen-separated).
 * Mirrors github-slugger behavior for typical wiki filenames without external deps.
 */
export function slugifySegment(segment) {
  return segment
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "note";
}

/**
 * Derive a PascalCase entity type prefix from a wiki-relative path.
 * Maps known ontology folders directly (Person, Organization, Relationship, Event, etc.).
 */
function inferNodeType(relPath, frontmatterType) {
  const raw =
    typeof frontmatterType === "string" && frontmatterType.trim()
      ? frontmatterType.trim()
      : relPath.includes("/")
        ? relPath.split("/")[0]
        : "Note";
  const cleaned = raw
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
  return /^[A-Z]/.test(cleaned) ? cleaned : `Note${cleaned}`;
}

/**
 * Derive a Draft-07 graph.schema.json canonical node ID (`Type:slug`) from relPath.
 */
export function toCanonicalNodeId(relPath, frontmatterType) {
  const type = inferNodeType(relPath, frontmatterType);
  const withoutExt = relPath.replace(/\.md$/i, "");
  const segments = withoutExt.split("/");
  const slugSource =
    segments.length > 1 ? segments.slice(1).join("-") : segments[0];
  const slug = slugifySegment(slugSource);
  return `${type}:${slug}`;
}

/** Derive URL slug path (no leading slash, no .md extension). */
export function toNoteSlug(relPath) {
  return relPath
    .replace(/\.md$/i, "")
    .split("/")
    .map((s) => slugifySegment(s))
    .join("/");
}

/** Join optional base prefix to a slug path. */
export function joinRoute(base, suffix) {
  const prefix = base ? `/${base.replace(/^\/+|\/+$/g, "")}` : "";
  const cleanSuffix = suffix.replace(/^\/+/, "");
  return `${prefix}/${cleanSuffix}`.replace(/\/+/g, "/");
}

/** Normalize a note name/title for wikilink lookup (aligned with quiescent/notes.ts). */
export function normalizeName(name) {
  return name
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—]/g, "-")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Minimal YAML frontmatter parser (zero dependencies).
 * Handles simple `key: value` scalars and inline/block string arrays.
 */
export function parseFrontmatter(source) {
  // Strip UTF-8 BOM so frontmatter `access: private` cannot fail open.
  const clean = source.replace(/^\uFEFF/, "");
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { data: {}, body: clean };

  const data = {};
  const lines = match[1].split(/\r?\n/);
  let currentListKey = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const listItem = line.match(/^\s*-\s+(.*)$/);
    if (listItem && currentListKey) {
      data[currentListKey].push(stripQuotes(listItem[1].trim()));
      continue;
    }

    currentListKey = null;
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();

    if (val === "") {
      data[key] = [];
      currentListKey = key;
    } else if (val.startsWith("[") && val.endsWith("]")) {
      data[key] = val
        .slice(1, -1)
        .split(",")
        .map((item) => stripQuotes(item.trim()))
        .filter(Boolean);
    } else {
      data[key] = stripQuotes(val);
    }
  }

  return { data, body: clean.slice(match[0].length) };
}

function stripQuotes(s) {
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1);
  }
  return s;
}

function extractFirstHeading(body) {
  const m = body.match(/^#\s+(.+?)\s*$/m);
  return m ? m[1].trim() : null;
}

function stripMarkdown(body) {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[\[([^\]]+)\]\]/g, (_, inner) => inner.split("|").pop() ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+|^\d+\.\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractWikilinks(source) {
  const out = [];
  for (const m of source.matchAll(new RegExp(WIKILINK_RE.source, "g"))) {
    out.push(m[1]);
  }
  return out;
}

function listMarkdownFiles(dir, ignoredDirs = DEFAULT_IGNORED_DIRS) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (ignoredDirs.has(entry.name)) continue;
      out.push(...listMarkdownFiles(path.join(dir, entry.name), ignoredDirs));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/**
 * Determine a note's access tier: frontmatter `access` overrides rule-based defaults.
 */
export function resolveAccessTier(relPath, frontmatter, rules = DEFAULT_ACCESS_RULES) {
  const fmAccess = typeof frontmatter?.access === "string"
    ? frontmatter.access.trim().toLowerCase()
    : "";
  if (fmAccess === "public" || fmAccess === "agent-402" || fmAccess === "private") {
    return fmAccess;
  }
  const lowerRel = relPath.toLowerCase();
  for (const rule of rules) {
    if (lowerRel.startsWith(rule.prefix.toLowerCase())) return rule.tier;
  }
  return "public";
}

/**
 * Build the in-memory agent index from a wiki directory.
 * Supports both bare `[[basename]]` / `[[title]]` and folder-qualified `[[Type/slug]]` wikilinks.
 */
export function buildAgentIndex(options) {
  const dir = path.resolve(options.dir);
  const base = options.base ?? "";
  const repo = options.repo ?? path.basename(dir);
  const rules = options.accessRules ?? DEFAULT_ACCESS_RULES;
  const files = listMarkdownFiles(dir, options.ignoredDirs ?? DEFAULT_IGNORED_DIRS).sort();

  const rawNotes = files.map((file) => {
    const relPath = path.relative(dir, file).split(path.sep).join("/");
    const source = readFileSync(file, "utf8");
    const { data: frontmatter, body } = parseFrontmatter(source);
    const slug = toNoteSlug(relPath);
    const url = joinRoute(base, slug);
    const mdUrl = `${url}.md`;
    const id = toCanonicalNodeId(relPath, frontmatter.type);
    const type = id.split(":")[0];
    const basename = path.basename(relPath, ".md");
    const title =
      (typeof frontmatter.title === "string" && frontmatter.title) ||
      extractFirstHeading(body) ||
      basename;
    const access = resolveAccessTier(relPath, frontmatter, rules);
    const plain = stripMarkdown(body);
    const excerpt = plain.slice(0, 280);
    const rawLinks = extractWikilinks(source);

    return {
      id,
      type,
      relPath,
      slug,
      url,
      mdUrl,
      title,
      basename,
      access,
      excerpt,
      frontmatter,
      rawLinks,
      source,
      body,
      provenance: { repo, path: relPath },
    };
  });

  // Lookup tables: folder-qualified path (`organization/artera`), canonical ID, basename, title.
  const bySlug = new Map();
  const byName = new Map();
  const ambiguousNames = new Set();

  for (const note of rawNotes) {
    bySlug.set(note.slug, note);
    bySlug.set(note.relPath.replace(/\.md$/i, "").toLowerCase(), note);
    bySlug.set(note.id.toLowerCase(), note);

    for (const candidate of [note.basename, note.title]) {
      if (!candidate) continue;
      const key = normalizeName(candidate);
      const existing = byName.get(key);
      if (existing && existing.id !== note.id) ambiguousNames.add(key);
      else byName.set(key, note);
    }
  }

  const resolveLinkTarget = (raw) => {
    const target = raw.split("|")[0].split("#")[0].trim();
    if (!target) return null;
    if (target.includes("/")) {
      const slugged = toNoteSlug(target);
      return bySlug.get(slugged) ?? bySlug.get(target.toLowerCase()) ?? null;
    }
    const key = normalizeName(target);
    if (ambiguousNames.has(key)) return null;
    return byName.get(key) ?? null;
  };

  const nodes = rawNotes.map((note) => {
    const seen = new Set();
    const links = [];
    for (const raw of note.rawLinks) {
      const target = resolveLinkTarget(raw);
      if (!target || target.id === note.id || seen.has(target.id)) continue;
      seen.add(target.id);
      links.push({
        id: target.id,
        url: target.url,
        mdUrl: target.mdUrl,
        access: target.access,
      });
    }
    return {
      ...note,
      links,
    };
  });

  const byRoute = new Map();
  for (const node of nodes) {
    byRoute.set(node.slug, node);
    byRoute.set(node.url.replace(/^\/+/, "").toLowerCase(), node);
  }

  return {
    schema_version: "1.0.0",
    generated_at: new Date().toISOString(),
    repo,
    base,
    nodes,
    bySlug,
    byRoute,
    resolveNote(slugOrPath) {
      const cleaned = decodeURIComponent(String(slugOrPath ?? ""))
        .replace(/^\/+/, "")
        .replace(/\.md$/i, "");
      if (!cleaned) return null;
      return (
        byRoute.get(cleaned.toLowerCase()) ??
        bySlug.get(toNoteSlug(cleaned)) ??
        null
      );
    },
  };
}

/**
 * Build the JSON-serializable agent index map (`index.json`).
 * Private nodes are excluded unless `includePrivate` is true.
 */
export function buildIndexMap(index, options = {}) {
  const includePrivate = Boolean(options.includePrivate);
  const visible = index.nodes.filter(
    (node) => includePrivate || node.access !== "private",
  );

  return {
    schema_version: index.schema_version,
    repo: index.repo,
    base: index.base || "/",
    total: visible.length,
    nodes: visible.map((node) => ({
      id: node.id,
      type: node.type,
      label: node.title,
      url: node.url,
      md_url: node.mdUrl,
      access: node.access,
      excerpt: node.excerpt,
      provenance: node.provenance,
      links: node.links
        .filter((link) => includePrivate || link.access !== "private")
        .map((link) => ({ id: link.id, md_url: link.mdUrl, access: link.access })),
    })),
  };
}

/**
 * Render an `llms.txt` directory map for AI agents.
 * Private nodes are omitted unless `includePrivate` is true.
 */
export function renderLlmsTxt(index, options = {}) {
  const includePrivate = Boolean(options.includePrivate);
  const siteTitle = options.siteTitle ?? `${index.repo} Knowledge Graph`;
  const indexUrl = joinRoute(index.base, "index.json");
  const visible = index.nodes.filter(
    (node) => includePrivate || node.access !== "private",
  );

  const byTier = {
    public: visible.filter((n) => n.access === "public"),
    "agent-402": visible.filter((n) => n.access === "agent-402"),
    private: visible.filter((n) => n.access === "private"),
  };

  const lines = [
    `# ${siteTitle}`,
    "",
    `> Agent-readable markdown knowledge graph. Canonical machine index: ${indexUrl}`,
    "",
  ];

  const renderSection = (heading, items) => {
    if (!items.length) return;
    lines.push(`## ${heading}`, "");
    for (const node of items) {
      const summary = node.excerpt ? ` — ${node.excerpt.slice(0, 140)}` : "";
      lines.push(`- [${node.title}](${node.mdUrl}) (\`${node.id}\`, \`${node.access}\`)${summary}`);
    }
    lines.push("");
  };

  renderSection("Public Notes", byTier.public);
  renderSection("Agent 402 (Payment or Auth Required)", byTier["agent-402"]);
  if (includePrivate) {
    renderSection("Private Notes (Authenticated)", byTier.private);
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** Encode an x402-compatible PaymentRequirements challenge object to base64. */
export function buildX402Challenge(node, gateConfig = {}) {
  const challenge = {
    x402Version: 2,
    accepts: [
      {
        scheme: gateConfig.scheme ?? "exact",
        network: gateConfig.network ?? "base-sepolia",
        asset: gateConfig.asset ?? "USDC",
        amount: gateConfig.priceAtomic ?? "1000", // 0.001 USDC (6 decimals)
        payTo: gateConfig.payTo ?? "0x000000000000000000000000000000000000dEaD",
        resource: node.mdUrl,
        description: `Agent markdown access to ${node.id} (${node.title})`,
        mimeType: "text/markdown; charset=utf-8",
        maxTimeoutSeconds: 60,
      },
    ],
    node: {
      id: node.id,
      title: node.title,
      access: node.access,
      md_url: node.mdUrl,
    },
  };
  const headerValue = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");
  return { challenge, headerValue };
}

/** Detect whether a request wants agent Markdown (explicit `.md` or `Accept: text/markdown`). */
export function wantsMarkdown(request, explicitMd = false) {
  if (explicitMd) return true;
  const pathname = new URL(request.url).pathname;
  if (/\.md$/i.test(pathname)) return true;
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/markdown") || accept.includes("text/x-markdown")) {
    return true;
  }
  return false;
}

function wantsJson(request) {
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  return accept.includes("application/json");
}

function extractAuthToken(request) {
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

/**
 * Default auth/payment verification helper.
 * Callers can override `verifyAuth(token, req)` and `verifyPayment(proof, node, req)`.
 */
async function evaluateCredentials(request, node, gateConfig = {}) {
  const token = extractAuthToken(request);
  const paymentProof = extractPaymentProof(request);

  let authenticated = false;
  if (token) {
    if (typeof gateConfig.verifyAuth === "function") {
      authenticated = Boolean(await gateConfig.verifyAuth(token, request, node));
    } else if (Array.isArray(gateConfig.validTokens)) {
      authenticated = gateConfig.validTokens.includes(token);
    }
  }

  let paid = false;
  if (paymentProof) {
    if (typeof gateConfig.verifyPayment === "function") {
      paid = Boolean(await gateConfig.verifyPayment(paymentProof, node, request));
    } else if (Array.isArray(gateConfig.validPaymentProofs)) {
      paid = gateConfig.validPaymentProofs.includes(paymentProof);
    }
  }

  return { authenticated, paid, hasToken: Boolean(token) };
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Minimal semantic HTML fallback for human browser requests. */
export function renderNoteHtml(node, index) {
  const indexUrl = joinRoute(index.base, "index.json");
  const escapedTitle = escapeHtml(node.title);
  const escapedBody = escapeHtml(node.body);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapedTitle}</title>
  <link rel="alternate" type="text/markdown" href="${escapeHtml(node.mdUrl)}" />
  <link rel="describedby" href="${escapeHtml(indexUrl)}" />
</head>
<body data-graph-node-id="${escapeHtml(node.id)}" data-access-tier="${escapeHtml(node.access)}">
  <article>
    <pre>${escapedBody}</pre>
  </article>
</body>
</html>`;
}

/**
 * Core Fetch-API request handler for a wiki note route (both canonical and `.md`).
 * Used directly by Astro endpoints and Next.js App Router route handlers.
 */
export async function handleWikiRequest(request, index, options = {}) {
  const url = new URL(request.url);
  const rawSlug = options.slug ?? url.pathname;
  const explicitMd = Boolean(options.forceMarkdown) || /\.md$/i.test(url.pathname);
  const isAgentMd = wantsMarkdown(request, explicitMd);
  const indexUrl = joinRoute(index.base, "index.json");
  const mode = options.agent402Mode ?? "paywall"; // "paywall" | "block"

  const notFoundResponse = () =>
    new Response("Not Found\n", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store",
        Link: `<${indexUrl}>; rel="describedby"`,
      },
    });

  const node = index.resolveNote(rawSlug);
  if (!node) {
    return notFoundResponse();
  }

  const { authenticated, paid } = await evaluateCredentials(
    request,
    node,
    options,
  );

  // 1. Private tier: return identical 404 to unauthenticated callers so private
  //    node existence cannot be enumerated via 403 vs 404 or X-Graph-Node-Id.
  if (node.access === "private" && !authenticated) {
    return notFoundResponse();
  }

  const commonHeaders = {
    "X-Graph-Node-Id": node.id,
    "X-Access-Tier": node.access,
    Link: `<${indexUrl}>; rel="describedby"`,
    Vary: "Accept, Authorization, PAYMENT-SIGNATURE, X-Payment",
    ...(node.access !== "public" ? { "Cache-Control": "private, no-store" } : {}),
  };

  // 2. Enforce `agent-402` gate BEFORE format negotiation so `Accept: text/html`
  //    cannot bypass the paywall or block policy (unless allowHumanHtml: true).
  if (node.access === "agent-402" && !paid && !authenticated) {
    if (!isAgentMd && options.allowHumanHtml === true) {
      const html =
        typeof options.renderHtml === "function"
          ? await options.renderHtml(node, index)
          : renderNoteHtml(node, index);
      return new Response(html, {
        status: 200,
        headers: {
          ...commonHeaders,
          "Content-Type": "text/html; charset=utf-8",
        },
      });
    }

    if (mode === "block") {
      return new Response(
        JSON.stringify({
          error: "agent_blocked",
          message: "Automated agent access to this document is disabled.",
          node_id: node.id,
        }),
        {
          status: 403,
          headers: {
            ...commonHeaders,
            "Content-Type": "application/json; charset=utf-8",
            "X-Robots-Tag": "noai, noimageai",
          },
        },
      );
    }

    const { challenge, headerValue } = buildX402Challenge(node, options);
    const challengeHeaders = {
      ...commonHeaders,
      "PAYMENT-REQUIRED": headerValue,
    };

    if (wantsJson(request)) {
      return new Response(JSON.stringify(challenge, null, 2), {
        status: 402,
        headers: {
          ...challengeHeaders,
          "Content-Type": "application/json; charset=utf-8",
        },
      });
    }

    const mdBody = [
      `# 402 Payment Required`,
      "",
      `Access to \`${node.id}\` (**${node.title}**) requires an x402 payment proof (\`PAYMENT-SIGNATURE\`) or authenticated bearer token.`,
      "",
      "```json",
      JSON.stringify(challenge, null, 2),
      "```",
      "",
    ].join("\n");

    return new Response(mdBody, {
      status: 402,
      headers: {
        ...challengeHeaders,
        "Content-Type": "text/markdown; charset=utf-8",
      },
    });
  }

  // 3. Allowed HTML response (`public`, paid/authed `agent-402`, or authed `private`).
  if (!isAgentMd) {
    const html =
      typeof options.renderHtml === "function"
        ? await options.renderHtml(node, index)
        : renderNoteHtml(node, index);
    return new Response(html, {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "text/html; charset=utf-8",
      },
    });
  }

  // 4. Allowed Markdown response (`public`, paid/authed `agent-402`, or authed `private`).
  const extraHeaders = {};
  if (node.access === "agent-402" && paid) {
    extraHeaders["PAYMENT-RESPONSE"] = Buffer.from(
      JSON.stringify({ settled: true, node: node.id }),
      "utf8",
    ).toString("base64");
  }

  return new Response(node.source, {
    status: 200,
    headers: {
      ...commonHeaders,
      ...extraHeaders,
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
}

/** Handle `/index.json` requests (excludes private nodes unless authenticated). */
export async function handleIndexRequest(request, index, options = {}) {
  const { authenticated } = await evaluateCredentials(request, null, options);
  const includePrivate = options.includePrivate ?? authenticated;
  const payload = buildIndexMap(index, { includePrivate });
  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Vary: "Authorization",
      ...(includePrivate ? { "Cache-Control": "private, no-store" } : {}),
    },
  });
}

/** Handle `/llms.txt` requests (excludes private nodes unless authenticated). */
export async function handleLlmsTxtRequest(request, index, options = {}) {
  const { authenticated } = await evaluateCredentials(request, null, options);
  const includePrivate = options.includePrivate ?? authenticated;
  const text = renderLlmsTxt(index, {
    includePrivate,
    siteTitle: options.siteTitle,
  });
  return new Response(text, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      Vary: "Authorization",
      ...(includePrivate ? { "Cache-Control": "private, no-store" } : {}),
    },
  });
}
