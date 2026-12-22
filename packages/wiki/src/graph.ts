// Build-time only — see notes.ts. Indexes every note by the names an
// Obsidian-style `[[wikilink]]` may reference it by: its filename basename and
// its frontmatter `title` (source notes are `<dir>/source.md`, so they only
// resolve by title). Shared by the remark plugin, the dead-link validator,
// and the graph/search builders — one source of truth.
import path from "node:path";
import {
  createConnectorUriResolver,
  type ConnectorUriResolver,
  type ResolvedConnectorUri,
} from "@quiescent/connectors";
import { normalizeName, scanNotes, type WikiNote, type WikiOptions } from "./notes.ts";

export interface WikiIndex {
  /** Normalised name (basename or title) → note URL. */
  urlByName: Map<string, string>;
  /** Names that map to more than one distinct URL (excluded from resolution). */
  ambiguous: Set<string>;
  notes: WikiNote[];
  /** Cross-org / multi-forge connector URI resolver built from options + Organization notes. */
  uriResolver: ConnectorUriResolver;
}

const cache = new Map<string, WikiIndex>();

export function buildWikiIndex(options: WikiOptions): WikiIndex {
  // Keyed on base + connectors too so different connector configs don't collide in cache.
  const connectorKey = JSON.stringify(
    (options.connectors ?? []).map(({ connector: _c, ...rest }) => rest),
  );
  const key = `${path.resolve(options.dir)}\n${options.base ?? ""}\n${connectorKey}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const notes = scanNotes(options);
  const urlByName = new Map<string, string>();
  const ambiguous = new Set<string>();
  const organizations: Array<{ slug: string; nodeId: string; gitForges: NonNullable<WikiNote["gitForges"]> }> = [];

  for (const note of notes) {
    for (const name of [note.basename, note.title]) {
      if (!name) continue;
      const nameKey = normalizeName(name);
      const existing = urlByName.get(nameKey);
      if (existing && existing !== note.url) ambiguous.add(nameKey);
      else urlByName.set(nameKey, note.url);
    }
    if (note.gitForges && note.gitForges.length > 0) {
      organizations.push({
        slug: note.basename,
        nodeId: note.url,
        gitForges: note.gitForges,
      });
    }
  }

  const uriResolver = createConnectorUriResolver({
    connectors: options.connectors ?? [],
    organizations,
  });

  const index: WikiIndex = { urlByName, ambiguous, notes, uriResolver };
  cache.set(key, index);
  return index;
}

/**
 * Resolve a wikilink target (the part before any `|alias`) to a note URL or
 * external connector href, or `null` if it is dead/ambiguous.
 */
export function resolveWikiTarget(target: string, index: WikiIndex): string | null {
  const trimmed = target.trim();
  if (!trimmed) return null;

  // Check connector URIs first (`fj://org/repo#123`, `fj://org/repo/Path`,
  // custom schemes, or bare `org/repo#123` for declared organizations).
  const external = index.uriResolver.resolve(trimmed, { allowBarePath: true });
  if (external) {
    return external.href ?? external.uri;
  }

  const name = trimmed.split("#")[0]!.trim();
  if (!name) return null;
  const key = normalizeName(name);
  if (index.ambiguous.has(key)) return null;
  return index.urlByName.get(key) ?? null;
}

export interface WikiGraphNode {
  /** Note URL, `tag:<tag>` for tag nodes, or canonical connector node ID (`ForgejoIssue:...`). */
  id: string;
  url?: string;
  label: string;
  kind: "note" | "tag" | "external";
  type?: string;
  /** Connector metadata for external nodes. */
  uri?: string;
  scheme?: string;
  org?: string;
  repo?: string;
  number?: number;
  /** Edge count, for sizing. */
  degree: number;
}

export interface WikiGraphEdge {
  source: string;
  target: string;
  kind: "link" | "tag" | "external";
}

export interface WikiGraph {
  nodes: WikiGraphNode[];
  edges: WikiGraphEdge[];
}

/**
 * Notes as nodes, resolved wikilinks as edges; with `includeTags`, tags join
 * as their own nodes with membership edges — and external connector URI links
 * (`fj://...`, custom schemes, and org-scoped `org/repo#123`) join as external
 * nodes so the graph-driven sidebar/backlinks panel surfaces them automatically.
 */
export function buildWikiGraph(
  index: WikiIndex,
  options: { includeTags?: boolean; includeExternal?: boolean } = {},
): WikiGraph {
  const nodes = new Map<string, WikiGraphNode>();
  const edges: WikiGraphEdge[] = [];
  const seenEdges = new Set<string>();
  const includeExternal = options.includeExternal ?? true;

  for (const note of index.notes) {
    nodes.set(note.url, {
      id: note.url,
      url: note.url,
      label: note.title ?? note.basename,
      kind: "note",
      type: note.type,
      degree: 0,
    });
  }

  const addEdge = (source: string, target: string, kind: "link" | "tag" | "external") => {
    if (source === target) return;
    const key = source < target ? `${source}\n${target}` : `${target}\n${source}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push({ source, target, kind });
    nodes.get(source)!.degree++;
    nodes.get(target)!.degree++;
  };

  const addExternalNode = (resolved: ResolvedConnectorUri, sourceNoteUrl: string) => {
    if (!nodes.has(resolved.nodeId)) {
      nodes.set(resolved.nodeId, {
        id: resolved.nodeId,
        url: resolved.href ?? resolved.uri,
        label: resolved.displayLabel ?? resolved.label,
        kind: "external",
        type: resolved.nodeType,
        uri: resolved.uri,
        scheme: resolved.scheme,
        org: resolved.org,
        repo: resolved.repo,
        ...(resolved.number !== undefined ? { number: resolved.number } : {}),
        degree: 0,
      });
    }
    addEdge(sourceNoteUrl, resolved.nodeId, "external");
  };

  for (const note of index.notes) {
    for (const raw of note.links) {
      const target = raw.split("|")[0]!;
      const external = includeExternal
        ? index.uriResolver.resolve(target, { allowBarePath: true })
        : null;
      if (external) {
        addExternalNode(external, note.url);
        continue;
      }
      const url = resolveWikiTarget(target, index);
      if (url && nodes.has(url)) addEdge(note.url, url, "link");
    }
    if (includeExternal && note.rawBody) {
      for (const resolved of index.uriResolver.extractFromText(note.rawBody)) {
        addExternalNode(resolved, note.url);
      }
    }
    if (options.includeTags) {
      for (const tag of note.tags) {
        const id = `tag:${tag}`;
        if (!nodes.has(id)) nodes.set(id, { id, label: tag, kind: "tag", degree: 0 });
        addEdge(note.url, id, "tag");
      }
    }
  }

  return { nodes: [...nodes.values()], edges };
}

/** Tag → notes carrying it, for tag index pages. Sorted by tag then title. */
export function buildTagIndex(
  index: WikiIndex,
): Record<string, Array<{ url: string; title: string }>> {
  const tags: Record<string, Array<{ url: string; title: string }>> = {};
  for (const note of index.notes) {
    for (const tag of note.tags) {
      if (!tags[tag]) tags[tag] = [];
      tags[tag].push({ url: note.url, title: note.title ?? note.basename });
    }
  }
  const sorted: typeof tags = {};
  for (const tag of Object.keys(tags).sort()) {
    sorted[tag] = tags[tag]!.sort((a, b) => a.title.localeCompare(b.title));
  }
  return sorted;
}
