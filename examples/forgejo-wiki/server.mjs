#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActionRegistry,
  createForgejoConnector,
  mergeGraphs,
} from "@quiescent/connectors";
import { scanWiki, searchGraph } from "@quiescent/graph";
import { buildWikiIndex, resolveWikiTarget } from "@quiescent/wiki";
import { createBearerTokenAuthAdapter } from "@quiescent/server";
import { handleConnectorWriteRequest } from "@quiescent/agent-routes/connector-write";
import { handleLiveSearchRequest } from "@quiescent/agent-routes/live-search";
import { DEFAULT_POLICY } from "@quiescent/agent-routes/policy";
import {
  createDevAuthAdapter,
  escapeHtml,
  handleSharedApiRoutes,
  isSafeHref,
  loadEnvFile,
  sendError,
  sendJson,
  toWebRequest,
} from "../_shared/dev-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIKI_DIR = path.join(__dirname, "wiki");
const AUTH_FILE = path.join(__dirname, ".local", "dev-auth.env");

const fileEnv = loadEnvFile(AUTH_FILE);
const FORGEJO_URL = (process.env.FORGEJO_URL || fileEnv.FORGEJO_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
const FORGEJO_TOKEN = process.env.FORGEJO_TOKEN || fileEnv.FORGEJO_TOKEN || "";
const WIKI_PORT = Number(process.env.WIKI_PORT || fileEnv.WIKI_PORT || 4100);
const QUIESCENT_API_TOKEN = process.env.QUIESCENT_API_TOKEN || fileEnv.QUIESCENT_API_TOKEN || "";
const QUIESCENT_PKCE_TOKEN = process.env.QUIESCENT_PKCE_TOKEN || fileEnv.QUIESCENT_PKCE_TOKEN || "";

if (!QUIESCENT_API_TOKEN || !QUIESCENT_PKCE_TOKEN) {
  console.error("ERROR: QUIESCENT_API_TOKEN and QUIESCENT_PKCE_TOKEN are required. Run ./bootstrap.sh first.");
  process.exit(1);
}

// Primary Forgejo connector (`fj://`). `fj-partner://` is configured as a URI scheme alias.
const primaryForgejo = createForgejoConnector({
  baseUrl: FORGEJO_URL,
  scheme: "fj",
  apiToken: FORGEJO_TOKEN || undefined,
  dataBoundary: "local-only",
});

const connectorConfigs = [
  { scheme: "fj", baseUrl: FORGEJO_URL, name: "forgejo", source: "forgejo" },
  { scheme: "fj-partner", baseUrl: FORGEJO_URL, name: "forgejo:fj-partner", source: "forgejo" },
];

const authAdapter = createDevAuthAdapter({
  createBearerTokenAuthAdapter,
  apiToken: QUIESCENT_API_TOKEN,
  pkceToken: QUIESCENT_PKCE_TOKEN,
  pkceUser: { id: "pkce-demo@acme.localhost", name: "PKCE Demo User", email: "pkce-demo@acme.localhost", canPush: true },
});

// Register Forgejo as an example consumer of Quiescent's connector-agnostic
// schema-validated write action primitive, backed by the co-located issue template schema.
const issueTemplateSchema = JSON.parse(
  fs.readFileSync(path.join(__dirname, "templates", "issue_template", "schema.json"), "utf8"),
);

const actionRegistry = createActionRegistry();
actionRegistry.register({
  id: "forgejo.create-issue",
  connector: "forgejo",
  source: "forgejo",
  description: "Create a structured Forgejo issue validated against co-located issue_template/schema.json",
  schema: issueTemplateSchema,
  dataBoundary: "local-only",
  authorize: (caller) => Boolean(caller.user?.canPush),
  async execute({ payload, renderedBody }) {
    const [owner, repo] = String(payload.repo).split("/");
    const created = await primaryForgejo.createIssue(owner, repo, {
      title: payload.title,
      body: renderedBody,
    });
    const [node] = primaryForgejo.issuesToGraphNodes(owner, repo, [created]);
    return {
      number: created.number,
      url: created.html_url ?? `${FORGEJO_URL}/${owner}/${repo}/issues/${created.number}`,
      uri: `fj://${owner}/${repo}#${created.number}`,
      node,
    };
  },
});

function noteCanonicalId(relPath) {
  const withoutExt = relPath.replace(/\.md$/i, "");
  const parts = withoutExt.split("/");
  const type = parts.length > 1 ? parts[0] : "Note";
  const slug = (parts.length > 1 ? parts.slice(1).join("-") : parts[0])
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${type}:${slug}`;
}

async function fetchLiveIssuesForRepo(repoSpec, state = "open") {
  const [owner, repo] = String(repoSpec || "").split("/");
  if (!owner || !repo) return [];
  try {
    return await primaryForgejo.listIssues(owner, repo, { state, limit: 25 });
  } catch {
    return [];
  }
}

async function buildLiveState() {
  const wikiIndex = buildWikiIndex({ dir: WIKI_DIR, connectors: connectorConfigs });
  const baseOntologyGraph = scanWiki(WIKI_DIR, {
    repoName: "acme/wiki",
    root: "Project:orbital-greenhouse",
    connectors: connectorConfigs,
  });

  // Collect distinct repos referenced by external issue nodes in the graph
  const repoPairs = new Set(["partner-labs/telemetry", "acme/platform"]);
  for (const node of baseOntologyGraph.nodes) {
    if (node.type === "ForgejoIssue" && node.properties?.org && node.properties?.repo) {
      repoPairs.add(`${node.properties.org}/${node.properties.repo}`);
    }
  }

  const issueProjections = [];
  const issuesByRepo = new Map();

  await Promise.all(
    [...repoPairs].map(async (fullRepo) => {
      const [owner, repo] = fullRepo.split("/");
      const issues = await fetchLiveIssuesForRepo(fullRepo, "open");
      issuesByRepo.set(fullRepo, issues);
      if (issues.length > 0) {
        issueProjections.push({
          connector: "forgejo",
          source: "forgejo",
          nodes: primaryForgejo.issuesToGraphNodes(owner, repo, issues),
          edges: [],
        });
      }
    }),
  );

  const mergedGraph = mergeGraphs(baseOntologyGraph, issueProjections);
  return { wikiIndex, mergedGraph, issuesByRepo };
}

function renderInlineMarkdown(text, wikiIndex) {
  let html = "";
  let remaining = text;

  // Tokenize wikilinks, standard markdown links, inline code, and bare org/repo#num
  const tokenRe =
    /(`[^`\n]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\)|(?<![\w/])([a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*#\d+)\b)/gi;

  let last = 0;
  for (const m of remaining.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      html += escapeHtml(remaining.slice(last, idx));
    }
    const tok = m[0];
    last = idx + tok.length;

    if (tok.startsWith("`") && tok.endsWith("`")) {
      html += `<code>${escapeHtml(tok.slice(1, -1))}</code>`;
    } else if (tok.startsWith("[[") && tok.endsWith("]]")) {
      const inner = tok.slice(2, -2);
      const [rawTarget = "", alias] = inner.split("|");
      const target = rawTarget.trim();
      const label = (alias ?? target).trim();
      const ext = wikiIndex.uriResolver.resolve(target, { allowBarePath: true });
      if (ext) {
        html += `<a class="wikilink wikilink--external" href="${escapeHtml(ext.href ?? ext.uri)}" data-connector-uri="${escapeHtml(ext.uri)}" data-connector-scheme="${escapeHtml(ext.scheme)}" data-connector-org="${escapeHtml(ext.org)}" data-connector-repo="${escapeHtml(ext.repo)}" data-connector-node-id="${escapeHtml(ext.nodeId)}"${ext.implicit ? ' data-connector-implicit="true"' : ""} target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
      } else {
        const localUrl = resolveWikiTarget(target, wikiIndex);
        if (localUrl) {
          html += `<a class="wikilink" href="${escapeHtml(localUrl)}">${escapeHtml(label)}</a>`;
        } else {
          html += `<span class="wikilink wikilink--dead">${escapeHtml(label)}</span>`;
        }
      }
    } else if (tok.startsWith("[")) {
      const linkMatch = tok.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const label = linkMatch[1];
        const url = linkMatch[2].trim();
        const ext = wikiIndex.uriResolver.resolve(url, { allowBarePath: false });
        if (ext) {
          html += `<a class="wikilink wikilink--external" href="${escapeHtml(ext.href ?? ext.uri)}" data-connector-uri="${escapeHtml(ext.uri)}" data-connector-scheme="${escapeHtml(ext.scheme)}" data-connector-org="${escapeHtml(ext.org)}" data-connector-repo="${escapeHtml(ext.repo)}" data-connector-node-id="${escapeHtml(ext.nodeId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
        } else if (isSafeHref(url)) {
          html += `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
        } else {
          html += escapeHtml(label);
        }
      }
    } else {
      // Bare org/repo#num candidate
      const ext = wikiIndex.uriResolver.resolve(tok, { allowBarePath: false });
      if (ext) {
        html += `<a class="wikilink wikilink--external" href="${escapeHtml(ext.href ?? ext.uri)}" data-connector-uri="${escapeHtml(ext.uri)}" data-connector-scheme="${escapeHtml(ext.scheme)}" data-connector-org="${escapeHtml(ext.org)}" data-connector-repo="${escapeHtml(ext.repo)}" data-connector-node-id="${escapeHtml(ext.nodeId)}" data-connector-implicit="true" target="_blank" rel="noopener noreferrer">${escapeHtml(tok)}</a>`;
      } else {
        html += escapeHtml(tok);
      }
    }
  }
  if (last < remaining.length) {
    html += escapeHtml(remaining.slice(last));
  }
  return html;
}

function renderIssuesEmbedHtml(repoSpec, state, issues) {
  const items = issues.length
    ? issues
        .map(
          (issue) => `
          <li class="embed-issue-item" data-issue-number="${issue.number}">
            <span class="badge badge--${escapeHtml(issue.state || state)}">${escapeHtml(issue.state || state)}</span>
            <a href="${escapeHtml(issue.html_url || `${FORGEJO_URL}/${repoSpec}/issues/${issue.number}`)}" target="_blank" rel="noopener noreferrer">
              <strong>#${issue.number}</strong> ${escapeHtml(issue.title)}
            </a>
            ${issue.body ? `<p class="issue-body">${escapeHtml(String(issue.body).slice(0, 160))}</p>` : ""}
          </li>`,
        )
        .join("\n")
    : `<li class="empty">No ${escapeHtml(state)} issues found for ${escapeHtml(repoSpec)}.</li>`;

  return `
    <section class="forgejo-embed" data-testid="inline-issues-embed" data-repo="${escapeHtml(repoSpec)}" data-state="${escapeHtml(state)}">
      <div class="embed-header">
        <span class="embed-title">Forgejo Issues — <code>${escapeHtml(repoSpec)}</code></span>
        <span class="embed-count">${issues.length} ${escapeHtml(state)}</span>
      </div>
      <ul class="embed-issue-list">${items}</ul>
    </section>
  `;
}

async function renderMarkdownPage(body, wikiIndex, issuesByRepo) {
  const lines = String(body || "").split(/\r?\n/);
  const blocks = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      blocks.push("</ul>");
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    // Inline Markdown embed directive: :::forgejo-issues{repo="partner-labs/telemetry" state="open"}
    const directiveMatch = line.match(/^:::forgejo-issues\{([^}]+)\}$/);
    if (directiveMatch) {
      closeList();
      const attrs = directiveMatch[1];
      const repoMatch = attrs.match(/repo="([^"]+)"/);
      const stateMatch = attrs.match(/state="([^"]+)"/);
      const repoSpec = repoMatch ? repoMatch[1] : "";
      const state = stateMatch ? stateMatch[1] : "open";
      const issues =
        state === "open" && issuesByRepo.has(repoSpec)
          ? issuesByRepo.get(repoSpec)
          : await fetchLiveIssuesForRepo(repoSpec, state);
      blocks.push(renderIssuesEmbedHtml(repoSpec, state, issues));
      continue;
    }

    const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const level = hMatch[1].length;
      blocks.push(`<h${level}>${renderInlineMarkdown(hMatch[2], wikiIndex)}</h${level}>`);
      continue;
    }

    const liMatch = line.match(/^[-*]\s+(.+)$/);
    if (liMatch) {
      if (!inList) {
        blocks.push("<ul>");
        inList = true;
      }
      blocks.push(`<li>${renderInlineMarkdown(liMatch[1], wikiIndex)}</li>`);
      continue;
    }

    closeList();
    blocks.push(`<p>${renderInlineMarkdown(line, wikiIndex)}</p>`);
  }
  closeList();
  return blocks.join("\n");
}

function renderHtmlPage({ note, renderedBody, mergedGraph, wikiIndex }) {
  const canonicalId = noteCanonicalId(note.relPath);
  const nodeById = new Map(mergedGraph.nodes.map((n) => [n.id, n]));
  const noteByCanonicalId = new Map(
    wikiIndex.notes.map((n) => [noteCanonicalId(n.relPath), n]),
  );

  // Graph-driven sidebar / backlinks panel populated from merged graph edges
  const relatedEdges = mergedGraph.edges.filter(
    (e) => e.from === canonicalId || e.to === canonicalId,
  );
  const sidebarIssues = [];
  const sidebarExternal = [];
  const sidebarLocal = [];
  const seenIds = new Set();

  for (const edge of relatedEdges) {
    const otherId = edge.from === canonicalId ? edge.to : edge.from;
    if (seenIds.has(otherId)) continue;
    seenIds.add(otherId);
    const otherNode = nodeById.get(otherId);
    if (!otherNode) continue;

    if (otherNode.type === "ForgejoIssue") {
      sidebarIssues.push({ node: otherNode, edge });
    } else if (otherNode.properties?.external || otherNode.type === "ExternalNote" || otherNode.type === "ForgejoRepo") {
      sidebarExternal.push({ node: otherNode, edge });
    } else if (otherNode.properties?.access !== "private" && otherNode.properties?.data_boundary !== "private") {
      const localNote = noteByCanonicalId.get(otherId);
      sidebarLocal.push({ node: otherNode, edge, url: localNote?.url || "#" });
    }
  }

  const navItems = wikiIndex.notes
    .filter((n) => !n.relPath.startsWith("Person/"))
    .map(
      (n) =>
        `<a class="nav-link${n.url === note.url ? " nav-link--active" : ""}" href="${escapeHtml(n.url)}">${escapeHtml(n.title || n.basename)}</a>`,
    )
    .join("");

  const sidebarIssuesHtml = sidebarIssues.length
    ? sidebarIssues
        .map(
          ({ node }) => `
        <li class="sidebar-item" data-node-id="${escapeHtml(node.id)}">
          <span class="badge badge--${escapeHtml(node.properties?.state || "open")}">${escapeHtml(node.properties?.state || "open")}</span>
          <a href="${escapeHtml(node.properties?.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(node.label)}</a>
          <div class="meta">${escapeHtml(node.properties?.uri || `${node.properties?.org}/${node.properties?.repo}#${node.properties?.number}`)}</div>
        </li>`,
        )
        .join("")
    : `<li class="empty">No linked Forgejo issues on this node.</li>`;

  const sidebarExternalHtml = sidebarExternal.length
    ? sidebarExternal
        .map(
          ({ node }) => `
        <li class="sidebar-item" data-node-id="${escapeHtml(node.id)}">
          <a href="${escapeHtml(node.properties?.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(node.label)}</a>
          <div class="meta">${escapeHtml(node.properties?.uri || node.id)}</div>
        </li>`,
        )
        .join("")
    : `<li class="empty">No external wiki links on this node.</li>`;

  const sidebarLocalHtml = sidebarLocal.length
    ? sidebarLocal
        .map(
          ({ node, url }) => `
        <li class="sidebar-item" data-node-id="${escapeHtml(node.id)}">
          <a href="${escapeHtml(url)}">${escapeHtml(node.label)}</a>
          <div class="meta">${escapeHtml(node.type)}</div>
        </li>`,
        )
        .join("")
    : `<li class="empty">No local backlinks yet.</li>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(note.title || note.basename)} — Quiescent Forgejo Example</title>
  <style>
    :root {
      --bg: #0f1115;
      --surface: #171a21;
      --border: #282d38;
      --text: #e6ebf5;
      --muted: #8b95a7;
      --accent: #6aa6ff;
      --green: #3fb950;
      --purple: #a371f7;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 14px 24px; border-bottom: 1px solid var(--border); background: var(--surface); }
    header .brand { font-weight: 600; color: var(--text); text-decoration: none; }
    nav { display: flex; gap: 14px; }
    .nav-link { color: var(--muted); text-decoration: none; font-size: 14px; padding: 4px 8px; border-radius: 6px; }
    .nav-link--active, .nav-link:hover { color: var(--text); background: #232834; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 24px; max-width: 1280px; margin: 0 auto; padding: 24px; }
    main { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 28px 32px; }
    aside { display: flex; flex-direction: column; gap: 16px; }
    .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; }
    .panel h3 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .wikilink--external { color: var(--purple); }
    .badge { display: inline-block; font-size: 11px; font-weight: 600; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; margin-right: 6px; background: #232834; color: var(--text); }
    .badge--open { background: rgba(63, 185, 80, 0.16); color: var(--green); border: 1px solid rgba(63, 185, 80, 0.35); }
    .forgejo-embed { margin: 18px 0; border: 1px solid var(--border); border-radius: 10px; background: #12151b; overflow: hidden; }
    .embed-header { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 13px; color: var(--muted); }
    .embed-issue-list, .sidebar-list { list-style: none; margin: 0; padding: 0; }
    .embed-issue-item { padding: 12px 14px; border-bottom: 1px solid var(--border); }
    .embed-issue-item:last-child { border-bottom: none; }
    .issue-body { margin: 6px 0 0; font-size: 13px; color: var(--muted); }
    .sidebar-item { padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 14px; }
    .sidebar-item:last-child { border-bottom: none; }
    .meta { font-size: 12px; color: var(--muted); margin-top: 2px; font-family: ui-monospace, monospace; }
    .empty { color: var(--muted); font-size: 13px; padding: 6px 0; }
    .search-box { display: flex; gap: 8px; margin-bottom: 10px; }
    .search-box input { flex: 1; background: #101319; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; color: var(--text); font-size: 14px; }
    .search-box button { background: var(--accent); color: #0b0e14; border: none; border-radius: 6px; padding: 8px 12px; font-weight: 600; cursor: pointer; }
    .search-meta { font-size: 12px; color: var(--muted); margin-bottom: 8px; }
  </style>
</head>
<body data-canonical-id="${escapeHtml(canonicalId)}">
  <header>
    <a class="brand" href="/project/orbital-greenhouse">Quiescent × Forgejo</a>
    <nav>${navItems}</nav>
  </header>
  <div class="layout">
    <main data-testid="wiki-article">
      ${renderedBody}
    </main>
    <aside data-testid="graph-sidebar">
      <section class="panel" data-testid="sidebar-issues">
        <h3>Open Forgejo Issues (Graph)</h3>
        <ul class="sidebar-list">${sidebarIssuesHtml}</ul>
      </section>
      <section class="panel" data-testid="sidebar-external">
        <h3>External Connections</h3>
        <ul class="sidebar-list">${sidebarExternalHtml}</ul>
      </section>
      <section class="panel" data-testid="sidebar-neighbors">
        <h3>Wiki Graph Connections</h3>
        <ul class="sidebar-list">${sidebarLocalHtml}</ul>
      </section>
      <section class="panel" data-testid="live-search-panel">
        <h3>Live Connector Search</h3>
        <form id="live-search-form" class="search-box">
          <input id="live-search-input" name="q" type="search" placeholder="Search wiki + Forgejo..." aria-label="Live search query" />
          <button type="submit">Search</button>
        </form>
        <div id="live-search-meta" class="search-meta"></div>
        <ul id="live-search-results" class="sidebar-list"></ul>
      </section>
    </aside>
  </div>
  <script>
    const form = document.getElementById("live-search-form");
    const input = document.getElementById("live-search-input");
    const meta = document.getElementById("live-search-meta");
    const list = document.getElementById("live-search-results");

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      const token = window.__QUIESCENT_SEARCH_TOKEN__ || "";
      const headers = token ? { Authorization: "Bearer " + token } : {};
      meta.textContent = "Searching...";
      list.innerHTML = "";
      const res = await fetch("/api/search/live?q=" + encodeURIComponent(q), { headers });
      const data = await res.json();
      if (!res.ok) {
        meta.textContent = "Error " + res.status + ": " + (data.message || data.error);
        return;
      }
      meta.textContent = data.results.merged.length + " results (" + data.authMethod + ", " + data.timingMs.total + "ms)";
      for (const hit of data.results.merged) {
        const li = document.createElement("li");
        li.className = "sidebar-item";
        li.dataset.hitId = hit.id;
        li.dataset.hitLive = String(Boolean(hit.live));
        const a = document.createElement("a");
        a.textContent = hit.label;
        a.href = hit.url || "#";
        if (hit.url) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
        const sub = document.createElement("div");
        sub.className = "meta";
        sub.textContent = (hit.live ? "LIVE " : "WIKI ") + hit.source + " · " + hit.id;
        li.appendChild(a);
        li.appendChild(sub);
        list.appendChild(li);
      }
    });
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${WIKI_PORT}`);
    const pathname = reqUrl.pathname;

    const handled = await handleSharedApiRoutes({
      req,
      res,
      reqUrl,
      port: WIKI_PORT,
      authAdapter,
      actionRegistry,
      connectors: [primaryForgejo],
      buildLiveState,
      healthPayload: { forgejoUrl: FORGEJO_URL },
      allowTierQuery: true,
      handleConnectorWriteRequest,
      handleLiveSearchRequest,
      searchGraph,
      policy: DEFAULT_POLICY,
    });
    if (handled) return;

    if (pathname === "/api/graph") {
      const caller = await authAdapter.authenticate(toWebRequest(req, WIKI_PORT));
      if (!caller) {
        // Fail-closed: anonymous callers never trigger connector fetches and see ONLY explicitly public wiki nodes.
        const baseGraph = scanWiki(WIKI_DIR, {
          repoName: "acme/wiki",
          root: "Project:orbital-greenhouse",
          connectors: connectorConfigs,
        });
        const visibleNodes = baseGraph.nodes.filter(
          (n) =>
            !n.properties?.connector &&
            n.properties?.access !== "private" &&
            n.properties?.data_boundary === "public",
        );
        const visibleIds = new Set(visibleNodes.map((n) => n.id));
        const visibleEdges = baseGraph.edges.filter(
          (e) => visibleIds.has(e.from) && visibleIds.has(e.to),
        );
        sendJson(res, 200, { ...baseGraph, nodes: visibleNodes, edges: visibleEdges }, { Vary: "Authorization" });
        return;
      }
      const state = await buildLiveState();
      sendJson(res, 200, state.mergedGraph, { Vary: "Authorization" });
      return;
    }

    // Redirect root to main demo wiki page
    if (pathname === "/" || pathname === "") {
      res.writeHead(302, { Location: "/project/orbital-greenhouse", "Cache-Control": "private, no-store" });
      res.end();
      return;
    }

    // Wiki HTML pages embed local-only Forgejo issues & sidebar graph -> require authentication fail-closed.
    const caller = await authAdapter.authenticate(toWebRequest(req, WIKI_PORT));
    if (!caller) {
      sendJson(
        res,
        401,
        { error: "unauthorized", message: "Authentication required for local-only Forgejo wiki pages." },
        { "WWW-Authenticate": 'Bearer realm="quiescent-forgejo-wiki"' },
      );
      return;
    }

    const state = await buildLiveState();
    const cleanPath = pathname.replace(/\/+$/, "");
    const note = state.wikiIndex.notes.find((n) => n.url === cleanPath);
    if (!note) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" });
      res.end("Not Found\n");
      return;
    }

    const renderedBody = await renderMarkdownPage(note.rawBody || "", state.wikiIndex, state.issuesByRepo);
    const html = renderHtmlPage({
      note,
      renderedBody,
      mergedGraph: state.mergedGraph,
      wikiIndex: state.wikiIndex,
    });
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Authorization",
    });
    res.end(html);
  } catch (err) {
    sendError(res, err);
  }
});

server.listen(WIKI_PORT, "127.0.0.1", () => {
  console.log(`Quiescent Forgejo example wiki listening on http://127.0.0.1:${WIKI_PORT} (Forgejo: ${FORGEJO_URL})`);
});
