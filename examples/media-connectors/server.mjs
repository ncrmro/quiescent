#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  createActionRegistry,
  createForgejoConnector,
  createImmichConnector,
  createJellyfinConnector,
  mergeGraphs,
} from "@quiescent/connectors";
import { scanWiki, searchGraph } from "@quiescent/graph";
import { buildWikiIndex } from "@quiescent/wiki";
import { createBearerTokenAuthAdapter } from "@quiescent/server";
import { handleConnectorWriteRequest } from "@quiescent/agent-routes/connector-write";
import { handleLiveSearchRequest } from "@quiescent/agent-routes/live-search";
import { DEFAULT_POLICY } from "@quiescent/agent-routes/policy";
import {
  createDevAuthAdapter,
  escapeHtml,
  handleSharedApiRoutes,
  loadEnvFile,
  sendError,
  sendJson,
  toWebRequest,
} from "../_shared/dev-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIKI_DIR = path.join(__dirname, "wiki");
const AUTH_FILE = path.join(__dirname, ".local", "dev-auth.env");
const FORGEJO_AUTH_FILE = path.join(__dirname, "..", "forgejo-wiki", ".local", "dev-auth.env");

const env = loadEnvFile(AUTH_FILE);
const fjEnv = loadEnvFile(FORGEJO_AUTH_FILE);

const WIKI_PORT = Number(process.env.WIKI_PORT || env.WIKI_PORT || 4110);
const IMMICH_URL = (process.env.IMMICH_URL || env.IMMICH_URL || "http://127.0.0.1:2383").replace(/\/+$/, "");
const IMMICH_API_KEY = process.env.IMMICH_API_KEY || env.IMMICH_API_KEY || "";
const JELLYFIN_URL = (process.env.JELLYFIN_URL || env.JELLYFIN_URL || "http://127.0.0.1:8196").replace(/\/+$/, "");
const JELLYFIN_API_KEY = process.env.JELLYFIN_API_KEY || env.JELLYFIN_API_KEY || "";
const JELLYFIN_USER_ID = process.env.JELLYFIN_USER_ID || env.JELLYFIN_USER_ID || "";
const FORGEJO_URL = (process.env.FORGEJO_URL || fjEnv.FORGEJO_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
const FORGEJO_TOKEN = process.env.FORGEJO_TOKEN || fjEnv.FORGEJO_TOKEN || "";
const QUIESCENT_API_TOKEN = process.env.QUIESCENT_API_TOKEN || env.QUIESCENT_API_TOKEN || "";
const QUIESCENT_PKCE_TOKEN = process.env.QUIESCENT_PKCE_TOKEN || env.QUIESCENT_PKCE_TOKEN || "";

if (!QUIESCENT_API_TOKEN || !QUIESCENT_PKCE_TOKEN) {
  console.error("ERROR: QUIESCENT_API_TOKEN and QUIESCENT_PKCE_TOKEN are required. Run ./bootstrap.sh first.");
  process.exit(1);
}

const immich = createImmichConnector({
  baseUrl: IMMICH_URL,
  apiKey: IMMICH_API_KEY,
  dataBoundary: "local-only",
});

const jellyfin = createJellyfinConnector({
  baseUrl: JELLYFIN_URL,
  apiKey: JELLYFIN_API_KEY,
  userId: JELLYFIN_USER_ID,
  dataBoundary: "local-only",
});

const forgejo = FORGEJO_TOKEN
  ? createForgejoConnector({
      baseUrl: FORGEJO_URL,
      apiToken: FORGEJO_TOKEN,
      dataBoundary: "local-only",
    })
  : null;

const activeConnectors = [immich, jellyfin, ...(forgejo ? [forgejo] : [])];
const connectorConfigs = [
  { scheme: "immich", source: "immich", baseUrl: IMMICH_URL, name: "immich" },
  { scheme: "jf", source: "jellyfin", baseUrl: JELLYFIN_URL, name: "jellyfin" },
  { scheme: "fj", source: "forgejo", baseUrl: FORGEJO_URL, name: "forgejo" },
];

const authAdapter = createDevAuthAdapter({
  createBearerTokenAuthAdapter,
  apiToken: QUIESCENT_API_TOKEN,
  pkceToken: QUIESCENT_PKCE_TOKEN,
  pkceUser: { id: "pkce-media@acme.localhost", name: "PKCE Media User", email: "pkce-media@acme.localhost", canPush: true },
});

const albumSchema = JSON.parse(
  fs.readFileSync(path.join(__dirname, "templates", "immich-album.schema.json"), "utf8"),
);

const actionRegistry = createActionRegistry();
actionRegistry.register({
  id: "immich.create-album",
  connector: "immich",
  source: "immich",
  description: "Create a schema-validated Immich photo album",
  schema: albumSchema,
  dataBoundary: "local-only",
  authorize: (caller) => Boolean(caller.user?.canPush),
  async execute({ payload }) {
    const created = await immich.createAlbum({
      albumName: payload.albumName,
      description: payload.description,
    });
    const [node] = immich.albumsToGraphNodes([created]);
    return {
      id: created.id,
      albumName: created.albumName,
      url: `${IMMICH_URL}/albums/${encodeURIComponent(created.id)}`,
      uri: `immich://album/${created.id}`,
      node,
    };
  },
});

function pickDailyIndex(items) {
  if (!items.length) return null;
  const day = Math.floor(Date.now() / 86_400_000);
  return items[day % items.length];
}

async function buildLiveState() {
  const wikiIndex = buildWikiIndex({ dir: WIKI_DIR, connectors: connectorConfigs });
  const baseGraph = scanWiki(WIKI_DIR, {
    repoName: "acme/media-wiki",
    root: "Home:home",
    connectors: connectorConfigs,
  });

  const [albums, jfMovies, jfAlbums, jfAudio, fjIssues] = await Promise.all([
    immich.listAlbums().catch(() => []),
    jellyfin.getItems({ includeItemTypes: ["Movie"], limit: 20 }).catch(() => ({ items: [] })),
    jellyfin.getItems({ includeItemTypes: ["MusicAlbum"], limit: 20 }).catch(() => ({ items: [] })),
    jellyfin.getItems({ includeItemTypes: ["Audio"], limit: 20 }).catch(() => ({ items: [] })),
    forgejo ? forgejo.listIssues("partner-labs", "telemetry", { state: "open" }).catch(() => []) : Promise.resolve([]),
  ]);

  const mediaItems = [...jfMovies.items, ...jfAlbums.items, ...jfAudio.items];
  const projections = [
    { connector: "immich", source: "immich", nodes: immich.albumsToGraphNodes(albums), edges: [] },
    { connector: "jellyfin", source: "jellyfin", nodes: jellyfin.toGraphNodes(mediaItems), edges: [] },
    ...(forgejo && fjIssues.length > 0
      ? [{ connector: "forgejo", source: "forgejo", nodes: forgejo.issuesToGraphNodes("partner-labs", "telemetry", fjIssues), edges: [] }]
      : []),
  ];

  const mergedGraph = mergeGraphs(baseGraph, projections);
  return {
    wikiIndex,
    mergedGraph,
    albums,
    movies: jfMovies.items,
    musicAlbums: jfAlbums.items.length > 0 ? jfAlbums.items : jfAudio.items,
    fjIssues,
  };
}

function renderImmichGallery(location, query, assets) {
  const cards = assets.length
    ? assets
        .map(
          (a) => `
      <figure class="photo-card" data-asset-id="${escapeHtml(a.id)}">
        <a href="${escapeHtml(`${IMMICH_URL}/photos/${encodeURIComponent(a.id)}`)}" target="_blank" rel="noopener noreferrer">
          <img src="/api/media/immich/${encodeURIComponent(a.id)}/thumbnail" alt="${escapeHtml(a.exifInfo?.description || a.originalFileName)}" width="120" height="90" />
        </a>
        <figcaption>
          <div class="photo-title">${escapeHtml(a.exifInfo?.description || a.originalFileName)}</div>
          <div class="meta">immich://asset/${escapeHtml(a.id.slice(0, 8))}</div>
        </figcaption>
      </figure>`,
        )
        .join("")
    : `<p class="empty">No Immich photos matched location="${escapeHtml(location)}" query="${escapeHtml(query)}".</p>`;

  return `
    <section class="embed-box" data-testid="immich-home-plants" data-location="${escapeHtml(location)}" data-query="${escapeHtml(query)}">
      <div class="embed-header">
        <span>Immich Gallery — <code>location:${escapeHtml(location)}</code> &amp; <code>${escapeHtml(query)}</code></span>
        <span class="badge">${assets.length} photos</span>
      </div>
      <div class="photo-grid">${cards}</div>
    </section>
  `;
}

function renderSafeInline(line, wikiIndex) {
  const re = /\[\[([^\]]+)\]\]/g;
  let out = "";
  let last = 0;
  for (const m of line.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out += escapeHtml(line.slice(last, idx));
    last = idx + m[0].length;
    const [target = "", alias] = m[1].split("|");
    const ext = wikiIndex.uriResolver.resolve(target.trim(), { allowBarePath: true });
    if (ext && ext.href) {
      out += `<a class="wikilink wikilink--external" href="${escapeHtml(ext.href)}" data-connector-uri="${escapeHtml(ext.uri)}" data-connector-source="${escapeHtml(ext.source)}" target="_blank" rel="noopener noreferrer">${escapeHtml((alias ?? target).trim())}</a>`;
    } else {
      out += escapeHtml((alias ?? target).trim());
    }
  }
  if (last < line.length) out += escapeHtml(line.slice(last));
  return out;
}

function renderJellyfinSpotlight(movies, musicAlbums) {
  const movie = pickDailyIndex(movies);
  const album = pickDailyIndex(musicAlbums);
  const renderCard = (kind, item) =>
    item
      ? `<div class="spotlight-card" data-testid="spotlight-${kind}">
           <div class="spotlight-kicker">${kind === "movie" ? "Movie of the Day" : "Album of the Day"}</div>
           <a class="spotlight-title" href="${escapeHtml(`${JELLYFIN_URL}/web/index.html#!/details?id=${encodeURIComponent(item.Id)}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.Name)}</a>
           <div class="meta">${escapeHtml(item.Type)}${item.ProductionYear ? ` · ${escapeHtml(String(item.ProductionYear))}` : ""} · jf://item/${escapeHtml(String(item.Id || "").slice(0, 8))}</div>
         </div>`
      : `<div class="spotlight-card" data-testid="spotlight-${kind}"><div class="empty">No ${kind} indexed yet.</div></div>`;

  return `
    <section class="embed-box" data-testid="jellyfin-spotlight">
      <div class="embed-header"><span>Jellyfin Daily Spotlight</span><span class="badge">Live Library</span></div>
      <div class="spotlight-grid">
        ${renderCard("movie", movie)}
        ${renderCard("album", album)}
      </div>
    </section>
  `;
}

async function renderBody(rawBody, wikiIndex, state) {
  const blocks = [];
  for (const rawLine of String(rawBody || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const immichDir = trimmed.match(/^:::immich-photos\{([^}]+)\}$/);
    if (immichDir) {
      const loc = immichDir[1].match(/location="([^"]*)"/)?.[1] || "";
      const q = immichDir[1].match(/query="([^"]*)"/)?.[1] || "";
      const assets = await immich.findAssets({ location: loc, query: q, limit: 12 }).catch(() => []);
      blocks.push(renderImmichGallery(loc, q, assets));
      continue;
    }

    if (/^:::jellyfin-spotlight\{[^}]*\}$/.test(trimmed)) {
      blocks.push(renderJellyfinSpotlight(state.movies, state.musicAlbums));
      continue;
    }

    if (trimmed.startsWith("# ")) {
      blocks.push(`<h1>${escapeHtml(trimmed.slice(2))}</h1>`);
      continue;
    }
    if (trimmed.startsWith("## ")) {
      blocks.push(`<h2>${escapeHtml(trimmed.slice(3))}</h2>`);
      continue;
    }

    if (trimmed.startsWith("- ")) {
      blocks.push(`<li>${renderSafeInline(trimmed.slice(2), wikiIndex)}</li>`);
    } else {
      blocks.push(`<p>${renderSafeInline(trimmed, wikiIndex)}</p>`);
    }
  }
  return blocks.join("\n");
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
      connectors: activeConnectors,
      buildLiveState,
      healthPayload: { connectors: activeConnectors.map((c) => c.source) },
      handleConnectorWriteRequest,
      handleLiveSearchRequest,
      searchGraph,
      policy: DEFAULT_POLICY,
    });
    if (handled) return;

    // Authenticated server-side Immich thumbnail proxy (keeps x-api-key server-side, fails closed 401)
    const thumbMatch = pathname.match(/^\/api\/media\/immich\/([a-zA-Z0-9_-]{8,64})\/thumbnail$/);
    if (thumbMatch) {
      const caller = await authAdapter.authenticate(toWebRequest(req, WIKI_PORT));
      if (!caller) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      const thumb = await immich.fetchThumbnail(thumbMatch[1]);
      if (!thumb) {
        res.writeHead(404, { "Cache-Control": "private, no-store" });
        res.end("Not Found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": thumb.contentType,
        "Cache-Control": "private, no-store",
        Vary: "Authorization",
      });
      res.end(Buffer.from(thumb.bytes));
      return;
    }

    if (pathname === "/" || pathname === "/home/home") {
      const caller = await authAdapter.authenticate(toWebRequest(req, WIKI_PORT));
      if (!caller) {
        sendJson(
          res,
          401,
          { error: "unauthorized", message: "Authentication required for local-only Home connectors." },
          { "WWW-Authenticate": 'Bearer realm="quiescent-home"' },
        );
        return;
      }
      const state = await buildLiveState();
      const note = state.wikiIndex.notes.find((n) => n.url === "/home/home") ?? state.wikiIndex.notes[0];
      const bodyHtml = await renderBody(note?.rawBody || "", state.wikiIndex, state);
      const albumItems = state.albums
        .map((a) => `<li><a href="${escapeHtml(`${IMMICH_URL}/albums/${a.id}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.albumName)}</a></li>`)
        .join("");
      const mediaItems = [...state.movies, ...state.musicAlbums]
        .map((m) => `<li><a href="${escapeHtml(`${JELLYFIN_URL}/web/index.html#!/details?id=${m.Id}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.Name)}</a> <span class="meta">(${escapeHtml(m.Type)})</span></li>`)
        .join("");

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(note?.title || "Home")} — Quiescent Multi-Connector Wiki</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f1115; color: #e6ebf5; line-height: 1.5; }
    .wrap { max-width: 1180px; margin: 0 auto; padding: 28px 24px; display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 24px; }
    main, .panel { background: #171a21; border: 1px solid #282d38; border-radius: 12px; padding: 22px 26px; }
    aside { display: flex; flex-direction: column; gap: 16px; }
    h1 { margin-top: 0; }
    h2 { margin-top: 24px; font-size: 18px; }
    h3 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: #8b95a7; }
    a { color: #6aa6ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .embed-box { border: 1px solid #282d38; border-radius: 10px; background: #12151b; margin: 14px 0; overflow: hidden; }
    .embed-header { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid #282d38; font-size: 13px; color: #8b95a7; }
    .badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: rgba(63,185,80,0.16); color: #3fb950; border: 1px solid rgba(63,185,80,0.35); }
    .photo-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; padding: 14px; }
    .photo-card { margin: 0; background: #171a21; border: 1px solid #282d38; border-radius: 8px; overflow: hidden; }
    .photo-card img { display: block; width: 100%; height: 110px; object-fit: cover; }
    .photo-card figcaption { padding: 8px 10px; }
    .photo-title { font-size: 13px; font-weight: 500; }
    .spotlight-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 14px; }
    .spotlight-card { background: #171a21; border: 1px solid #282d38; border-radius: 8px; padding: 14px; }
    .spotlight-kicker { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #a371f7; margin-bottom: 6px; font-weight: 600; }
    .spotlight-title { font-size: 16px; font-weight: 600; display: block; margin-bottom: 4px; }
    .meta { font-size: 12px; color: #8b95a7; font-family: ui-monospace, monospace; }
    ul { margin: 0; padding-left: 18px; }
    li { margin-bottom: 6px; }
  </style>
</head>
<body>
  <div class="wrap">
    <main data-testid="wiki-article">${bodyHtml}</main>
    <aside data-testid="media-sidebar">
      <section class="panel" data-testid="sidebar-immich"><h3>Immich Albums</h3><ul>${albumItems}</ul></section>
      <section class="panel" data-testid="sidebar-jellyfin"><h3>Jellyfin Library</h3><ul>${mediaItems}</ul></section>
    </aside>
  </div>
</body>
</html>`;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        Vary: "Authorization",
      });
      res.end(html);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "private, no-store" });
    res.end("Not Found\n");
  } catch (err) {
    sendError(res, err);
  }
});

server.listen(WIKI_PORT, "127.0.0.1", () => {
  console.log(`Quiescent media-connectors wiki listening on http://127.0.0.1:${WIKI_PORT}`);
});
