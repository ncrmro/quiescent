import fs from "node:fs";
import path from "node:path";
import {
  createConnectorUriResolver,
  extractOrgGitForges,
  toConnectorUriGraphEdge,
  toConnectorUriGraphNode,
} from "@quiescent/connectors";
import { normalizeFilterSet, resolveNodeSource } from "./search.mjs";

export const SCHEMA_VERSION = "1.0.0";
const NODE_ID_RE = /^[A-Z][A-Za-z0-9]*:[a-z0-9][a-z0-9-]*$/;
const PASCAL_TYPE_RE = /^[A-Z][A-Za-z0-9]*$/;
const WIKILINK_RE = /\[\[([A-Z][A-Za-z0-9]*)\/([a-zA-Z0-9_-]+)(?:\|[^\]]+)?\]\]/g;

const MOUNT_TYPE_MAP = {
  RQ: "ResearchQuestion",
  PRD: "ProductRequirement",
  WK: "WorkshopProject",
  EV: "EvalTask",
  MKT: "MarketingCampaign",
};

export function defaultFoundryMounts(owner = "ncrmro") {
  const workbenchSchema =
    "https://git.ncrmro.com/ncrmro/agents/src/branch/main/schemas/eval-workbench/workbench-manifest.schema.json";
  return [
    {
      prefix: "RQ",
      dir: "Research",
      repo: `${owner}/research`,
      ref: "main",
      entry: "questions/{id}-*/findings.md",
      fallbackEntry: "questions/{id}-*/question.md",
      pages: "https://pages.ncrmro.com/{repo}/{id}/",
      workbenchSchema,
    },
    {
      prefix: "PRD",
      dir: "Product",
      repo: `${owner}/product`,
      ref: "main",
      entry: "prds/{id}-*/prd.md",
      pages: "https://pages.ncrmro.com/{repo}/{id}/",
    },
    {
      prefix: "WK",
      dir: "Workshop",
      repo: `${owner}/workshop`,
      ref: "main",
      entry: "projects/*/project.yaml",
      pages: "https://pages.ncrmro.com/{repo}/{id}/",
      workbenchSchema,
    },
    {
      prefix: "EV",
      dir: "Evals",
      repo: `${owner}/evals`,
      ref: "main",
      entry: "tasks/*/*/README.md",
      pages: "https://pages.ncrmro.com/{repo}/{id}/",
      workbenchSchema,
    },
    {
      prefix: "MKT",
      dir: "Marketing",
      repo: `${owner}/marketing`,
      ref: "main",
      entry: "*/{id}-*/brief.md",
      pages: "https://pages.ncrmro.com/{repo}/{id}/",
      workbenchSchema,
    },
  ];
}

const FRONTMATTER_EDGE_MAP = {
  person: "Participant",
  organization: "InOrganization",
  host: "HostedBy",
  parents: "ChildOf",
  grandparents: "GrandchildOf",
};

export function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function titleFromSlug(slug) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Shallow YAML frontmatter parser (scalars + simple string lists).
 */
export function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { frontmatter: {}, body: raw };

  const fmBlock = match[1];
  const body = raw.slice(match[0].length);
  const frontmatter = {};
  let currentListKey = null;

  for (const line of fmBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentListKey) {
      frontmatter[currentListKey].push(stripQuotes(listMatch[1].trim()));
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kvMatch) {
      const [, key, rawVal] = kvMatch;
      const val = rawVal.trim();
      if (val === "") {
        frontmatter[key] = [];
        currentListKey = key;
      } else {
        frontmatter[key] = stripQuotes(val);
        currentListKey = null;
      }
    }
  }
  return { frontmatter, body };
}

function stripQuotes(str) {
  if (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith("'") && str.endsWith("'"))
  ) {
    return str.slice(1, -1);
  }
  return str;
}

function extractHeading(body, fallbackSlug) {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : titleFromSlug(fallbackSlug);
}

function extractWikilinks(text) {
  const ids = [];
  for (const m of String(text).matchAll(WIKILINK_RE)) {
    const targetId = `${m[1]}:${slugify(m[2])}`;
    if (NODE_ID_RE.test(targetId)) ids.push(targetId);
  }
  return ids;
}

/**
 * Validate a graph object against the minimal Draft-07 schema rules.
 */
export function validateGraph(graph) {
  const errors = [];
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    return ["Graph must be an object"];
  }
  const allowedTop = new Set(["schema_version", "root", "nodes", "edges"]);
  for (const k of Object.keys(graph)) {
    if (!allowedTop.has(k)) errors.push(`Unexpected top-level key: ${k}`);
  }
  if (graph.schema_version !== SCHEMA_VERSION) {
    errors.push(`schema_version must be "${SCHEMA_VERSION}"`);
  }
  if (typeof graph.root !== "string" || !NODE_ID_RE.test(graph.root)) {
    errors.push(`Invalid root node ID: ${graph.root}`);
  }
  if (!Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    errors.push("nodes must be a non-empty array");
  } else {
    const allowedNode = new Set(["id", "type", "label", "text", "properties", "provenance"]);
    for (const n of graph.nodes) {
      for (const k of Object.keys(n)) {
        if (!allowedNode.has(k)) errors.push(`Unexpected node key ${k} on ${n.id}`);
      }
      if (!NODE_ID_RE.test(n.id)) errors.push(`Invalid node id: ${n.id}`);
      if (!PASCAL_TYPE_RE.test(n.type)) errors.push(`Invalid node type: ${n.type}`);
      if (typeof n.label !== "string" || !n.label) errors.push(`Empty label on ${n.id}`);
      if (!n.provenance?.repo || !n.provenance?.path) {
        errors.push(`Missing provenance.repo/path on ${n.id}`);
      }
    }
  }
  if (!Array.isArray(graph.edges)) {
    errors.push("edges must be an array");
  } else {
    const allowedEdge = new Set(["id", "from", "to", "type", "properties", "provenance"]);
    for (const e of graph.edges) {
      for (const k of Object.keys(e)) {
        if (!allowedEdge.has(k)) errors.push(`Unexpected edge key ${k} on ${e.id}`);
      }
      if (!NODE_ID_RE.test(e.from)) errors.push(`Invalid edge.from: ${e.from}`);
      if (!NODE_ID_RE.test(e.to)) errors.push(`Invalid edge.to: ${e.to}`);
      if (!PASCAL_TYPE_RE.test(e.type)) errors.push(`Invalid edge.type: ${e.type}`);
      if (!e.provenance?.repo || !e.provenance?.path) {
        errors.push(`Missing provenance.repo/path on edge ${e.id}`);
      }
    }
  }
  return errors;
}

function inferRootNode(absDir) {
  const personDir = path.join(absDir, "Person");
  if (fs.existsSync(personDir) && fs.statSync(personDir).isDirectory()) {
    const files = fs
      .readdirSync(personDir, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".md"))
      .map((f) => f.name)
      .sort();
    for (const fileName of files) {
      const raw = fs.readFileSync(path.join(personDir, fileName), "utf8");
      const { frontmatter } = parseFrontmatter(raw);
      if (frontmatter.root === "true" || frontmatter.root === true) {
        return `Person:${slugify(fileName.replace(/\.md$/, ""))}`;
      }
    }
  }
  return "Person:nicholas-romero";
}

/**
 * Scan a wiki directory into a canonical sorted QuiescentGraph using implicit
 * conventions (with optional overrides via options or quiescent.policy.json).
 */
export function scanWiki(
  wikiDir,
  { repoName = "ncrmro/wiki", root: rootOpt, mounts: mountsOpt, connectors: connectorsOpt } = {},
) {
  const absDir = path.resolve(wikiDir);
  const owner = repoName.split("/")[0] || "ncrmro";
  const policyPath = path.join(absDir, "quiescent.policy.json");
  const policy = fs.existsSync(policyPath)
    ? JSON.parse(fs.readFileSync(policyPath, "utf8"))
    : {};

  const root = rootOpt || policy.graph?.root || inferRootNode(absDir);
  const mounts = Array.isArray(mountsOpt)
    ? mountsOpt
    : Array.isArray(policy.graph?.mounts)
      ? policy.graph.mounts
      : defaultFoundryMounts(owner);
  const connectors = Array.isArray(connectorsOpt)
    ? connectorsOpt
    : Array.isArray(policy.connectors)
      ? policy.connectors
      : [];
  const mountByPrefix = new Map(mounts.map((m) => [m.prefix, m]));
  const mountPrefixes = mounts.map((m) => m.prefix).filter(Boolean);
  const mountRe = mountPrefixes.length
    ? new RegExp(`\\b(${mountPrefixes.join("|")})-(\\d+)\\b`, "g")
    : null;

  const nodesMap = new Map();
  const edgesMap = new Map();

  const upsertNode = (node) => {
    const existing = nodesMap.get(node.id);
    if (!existing) {
      nodesMap.set(node.id, node);
      return;
    }
    // Prefer local wiki file node over auto-created stub
    if (existing.properties?._stub && !node.properties?._stub) {
      nodesMap.set(node.id, node);
    } else if (node.text && !existing.text) {
      existing.text = node.text;
    }
  };

  const addEdge = (from, to, type, properties, provenance) => {
    if (!NODE_ID_RE.test(from) || !NODE_ID_RE.test(to) || from === to) return;
    const id = `${from}->${type}->${to}`;
    if (!edgesMap.has(id)) {
      edgesMap.set(id, { id, from, to, type, properties: properties || {}, provenance });
    }
  };

  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  const entityDirs = entries
    .filter((d) => d.isDirectory() && PASCAL_TYPE_RE.test(d.name))
    .map((d) => d.name)
    .sort();

  // Pass 1: Read all markdown files and discover Organization frontmatter git_forges bindings
  // so bare `<org>/<repo>#123` references resolve across the entire wiki.
  const scannedFiles = [];
  const organizations = [];

  for (const typeDir of entityDirs) {
    const dirPath = path.join(absDir, typeDir);
    const mdFiles = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".md"))
      .map((f) => f.name)
      .sort();

    for (const fileName of mdFiles) {
      const slug = slugify(fileName.replace(/\.md$/, ""));
      const nodeId = `${typeDir}:${slug}`;
      if (!NODE_ID_RE.test(nodeId)) continue;

      const relPath = `${typeDir}/${fileName}`;
      const raw = fs.readFileSync(path.join(dirPath, fileName), "utf8");
      const { frontmatter, body } = parseFrontmatter(raw);
      scannedFiles.push({ typeDir, fileName, slug, nodeId, relPath, frontmatter, body });

      if (typeDir === "Organization" || String(frontmatter.type || "").toLowerCase() === "organization") {
        const gitForges = extractOrgGitForges(frontmatter, slug);
        if (gitForges.length > 0) {
          organizations.push({ slug, nodeId, frontmatter, gitForges });
        }
      }
    }
  }

  const uriResolver = createConnectorUriResolver({ connectors, organizations });

  // Pass 2: Build wiki nodes, local wikilink edges, mounted refs, and external connector URI nodes/edges.
  for (const { typeDir, slug, nodeId, relPath, frontmatter, body } of scannedFiles) {
    const label = extractHeading(body, slug);
    const prov = { repo: repoName, path: relPath };

    const properties = {};
    const fmLinksByKey = new Map();

    for (const [k, v] of Object.entries(frontmatter)) {
      const vals = Array.isArray(v) ? v : [v];
      const links = vals.flatMap((item) => extractWikilinks(item));
      if (links.length > 0) {
        fmLinksByKey.set(k, links);
        const edgeType = FRONTMATTER_EDGE_MAP[k] || "RelatedTo";
        for (const targetId of links) {
          addEdge(nodeId, targetId, edgeType, { field: k }, prov);
        }
      } else {
        properties[k] = v;
      }
    }

    // Direct semantic shortcut for founder relationships (Person -> Organization)
    if (typeDir === "Relationship" && frontmatter.kind === "founder") {
      const persons = fmLinksByKey.get("person") || [];
      const orgs = fmLinksByKey.get("organization") || [];
      for (const p of persons) {
        for (const o of orgs) {
          addEdge(
            p,
            o,
            "FounderOf",
            frontmatter.role ? { role: frontmatter.role } : {},
            prov
          );
        }
      }
    }

    upsertNode({
      id: nodeId,
      type: typeDir,
      label,
      text: body.trim(),
      properties,
      provenance: prov,
    });

    // Body wikilinks
    for (const targetId of extractWikilinks(body)) {
      addEdge(nodeId, targetId, "Mentions", {}, prov);
    }

    // Cross-org / multi-forge connector URI references (wikilinks, markdown links, bare org/repo#num)
    const externalRefs = uriResolver.extractFromText(body);
    for (const resolved of externalRefs) {
      const extNode = toConnectorUriGraphNode(resolved);
      upsertNode(extNode);
      const extEdge = toConnectorUriGraphEdge(nodeId, resolved, prov);
      if (!edgesMap.has(extEdge.id)) {
        edgesMap.set(extEdge.id, extEdge);
      }
    }

    // Mounted references (RQ-*, PRD-*, WK-*, EV-*, MKT-*)
    if (mountRe) {
      const lines = body.split(/\r?\n/);
      for (const line of lines) {
        for (const m of line.matchAll(mountRe)) {
          const prefix = m[1];
          const num = m[2];
          const refCode = `${prefix}-${num}`;
          const mount = mountByPrefix.get(prefix);
          const mountType = MOUNT_TYPE_MAP[prefix] || "MountedEntity";
          const mountId = `${mountType}:${slugify(refCode)}`;

          const urlMatch = line.match(
            new RegExp(`\\[${refCode}\\]\\((https?:\\/\\/[^)]+)\\)`)
          );
          const entryPath = (mount.entry || `${prefix}/${refCode}`).replace(
            "{id}",
            refCode
          );

          upsertNode({
            id: mountId,
            type: mountType,
            label: refCode,
            text: line.replace(/^[-*]\s*/, "").trim(),
            properties: {
              mount: prefix,
              repo: mount.repo,
              ...(urlMatch ? { url: urlMatch[1] } : {}),
            },
            provenance: {
              repo: mount.repo,
              ref: mount.ref || "main",
              path: entryPath,
            },
          });

          const edgeType = prefix === "RQ" ? "TracksResearch" : "ReferencesMount";
          addEdge(nodeId, mountId, edgeType, { mount: prefix }, prov);
        }

        // Paper references: e.g. **2026 AIAA Spacecraft Recovery Paper** (`artera/2026-aiaa-v2`, ...)
        const paperMatch = line.match(/\*\*([^*]*\bPaper\b[^*]*)\*\*/i);
        if (paperMatch) {
          const paperTitle = paperMatch[1].trim();
          const paperId = `Paper:${slugify(paperTitle)}`;
          const repoMatch = line.match(/`([a-z0-9_-]+\/[a-z0-9._-]+)`/i);
          const urlMatch = line.match(/\((https?:\/\/pages\.ncrmro\.com\/[^)]+)\)/);
          const paperRepo = repoMatch ? repoMatch[1] : repoName;

          upsertNode({
            id: paperId,
            type: "Paper",
            label: paperTitle,
            text: line.replace(/^[-*]\s*/, "").trim(),
            properties: {
              repo: paperRepo,
              ...(urlMatch ? { url: urlMatch[1] } : {}),
            },
            provenance: {
              repo: paperRepo,
              path: relPath,
            },
          });

          addEdge(nodeId, paperId, "RelatedPaper", {}, prov);
          for (const personId of extractWikilinks(line)) {
            if (personId.startsWith("Person:")) {
              addEdge(personId, paperId, "Mentions", {}, prov);
            }
          }
        }
      }
    }
  }

  // Ensure every edge endpoint exists as a node (stubs for unresolved links)
  for (const edge of edgesMap.values()) {
    for (const endpoint of [edge.from, edge.to]) {
      if (!nodesMap.has(endpoint)) {
        const [type, slug] = endpoint.split(":");
        nodesMap.set(endpoint, {
          id: endpoint,
          type,
          label: titleFromSlug(slug),
          properties: { unresolved: true },
          provenance: { repo: repoName, path: `${type}/${slug}.md` },
        });
      }
    }
  }

  const nodes = [...nodesMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = [...edgesMap.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const graph = { schema_version: SCHEMA_VERSION, root, nodes, edges };
  const errors = validateGraph(graph);
  if (errors.length > 0) {
    throw new Error(`Graph schema validation failed:\n${errors.join("\n")}`);
  }
  return graph;
}

/**
 * Bounded BFS traversal returning the reachable canonical subgraph.
 */
export function queryGraph(
  graph,
  startId,
  {
    hops = 2,
    directed = false,
    excludeHubTypes = ["Index"],
    excludeIntermediateEdges = ["Mentions"],
    limit = 100,
    sources = null,
    types = null,
    edgeTypes = null,
  } = {},
) {
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeById.has(startId)) {
    throw new Error(`Node not found in graph: ${startId}`);
  }
  const hubSet = new Set(excludeHubTypes);
  const skipEdgeSet = new Set(excludeIntermediateEdges);
  const sourceSet = normalizeFilterSet(sources, { lowercase: true, allowWildcard: true });
  const typeSet = normalizeFilterSet(types, { lowercase: true });
  const edgeTypeSet = normalizeFilterSet(edgeTypes, { lowercase: true });

  const isEdgeAllowed = (edgeType) =>
    edgeTypeSet === null || edgeTypeSet.has(String(edgeType || "").toLowerCase());

  const isNeighborAllowed = (node) => {
    if (!node) return false;
    if (hubSet.has(node.type)) return false;
    if (sourceSet !== null && !sourceSet.has(resolveNodeSource(node))) return false;
    if (typeSet !== null && !typeSet.has(String(node.type || "").toLowerCase())) return false;
    return true;
  };

  const adj = new Map();
  const pushAdj = (a, b, edgeType) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push({ to: b, type: edgeType });
  };
  for (const e of graph.edges) {
    if (!isEdgeAllowed(e.type)) continue;
    pushAdj(e.from, e.to, e.type);
    if (!directed) pushAdj(e.to, e.from, e.type);
  }
  // Prioritize strongly typed edges before generic `Mentions` so bounded BFS
  // reaches semantic neighbors before hub/mention noise.
  for (const list of adj.values()) {
    list.sort((a, b) => {
      const aM = skipEdgeSet.has(a.type) ? 1 : 0;
      const bM = skipEdgeSet.has(b.type) ? 1 : 0;
      return aM - bM || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0);
    });
  }

  const visited = new Map([[startId, 0]]);
  const queue = [startId];

  while (queue.length > 0 && visited.size < limit) {
    const cur = queue.shift();
    const depth = visited.get(cur);
    if (depth >= hops) continue;
    // Do not expand *through* high-degree hub nodes (e.g. Index/*) unless it is the seed.
    if (depth > 0 && hubSet.has(nodeById.get(cur)?.type)) continue;
    for (const { to: next, type: edgeType } of adj.get(cur) || []) {
      if (depth > 0 && skipEdgeSet.has(edgeType)) continue;
      if (!isNeighborAllowed(nodeById.get(next))) continue;
      if (!visited.has(next)) {
        visited.set(next, depth + 1);
        queue.push(next);
        if (visited.size >= limit) break;
      }
    }
  }

  const nodes = graph.nodes
    .filter((n) => visited.has(n.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const edges = graph.edges
    .filter((e) => visited.has(e.from) && visited.has(e.to) && isEdgeAllowed(e.type))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    schema_version: graph.schema_version || SCHEMA_VERSION,
    root: startId,
    nodes,
    edges,
  };
}

/**
 * Safe local Markdown reader for wiki_read_md MCP tool & CLI.
 * Enforces realpath containment under wikiDir and restricts reads to regular .md files.
 */
export function readWikiMarkdown(wikiDir, relPath) {
  if (!relPath || typeof relPath !== "string" || !relPath.toLowerCase().endsWith(".md")) {
    throw new Error(`Only regular .md files may be read: ${relPath}`);
  }
  const realRoot = fs.realpathSync(path.resolve(wikiDir));
  const candidate = path.resolve(realRoot, relPath);
  if (!candidate.startsWith(realRoot + path.sep)) {
    throw new Error(`Path escapes wiki root: ${relPath}`);
  }
  if (!fs.existsSync(candidate)) {
    throw new Error(`Markdown file not found: ${relPath}`);
  }
  const realTarget = fs.realpathSync(candidate);
  if (!realTarget.startsWith(realRoot + path.sep)) {
    throw new Error(`Symlink escapes wiki root: ${relPath}`);
  }
  const stat = fs.statSync(realTarget);
  if (!stat.isFile()) {
    throw new Error(`Target is not a regular file: ${relPath}`);
  }
  const content = fs.readFileSync(realTarget, "utf8");
  const { frontmatter, body } = parseFrontmatter(content);
  return { path: relPath, frontmatter, body, raw: content };
}

/**
 * Compute O(V + E) connector-agnostic cross-source rollups for every node in a
 * Quiescent graph. Returns per-node neighbor counts grouped by neighbor source
 * and edge type, plus global node counts by source.
 */
export function computeNodeRollups(graph, { sources = null } = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const rawSources = Array.isArray(sources)
    ? sources
    : typeof sources === "string"
      ? sources.split(",")
      : null;
  const cleanedSources = rawSources ? rawSources.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : null;
  const sourceSet = cleanedSources && !cleanedSources.includes("*") ? new Set(cleanedSources) : null;

  const nodeById = new Map();
  const global_by_source = Object.create(null);
  for (const node of nodes) {
    if (!node?.id) continue;
    const src = resolveNodeSource(node);
    if (sourceSet && !sourceSet.has(src)) continue;
    nodeById.set(node.id, { node, source: src });
    global_by_source[src] = (global_by_source[src] || 0) + 1;
  }

  const node_counts = Object.create(null);
  const ensure = (id) => {
    if (!node_counts[id]) {
      node_counts[id] = {
        total: 0,
        by_source: Object.create(null),
        by_edge_type: Object.create(null),
      };
    }
    return node_counts[id];
  };

  for (const id of nodeById.keys()) {
    ensure(id);
  }

  const seenNeighbors = new Map();
  const recordLink = (targetId, neighborId, neighborSource, edgeType) => {
    let seen = seenNeighbors.get(targetId);
    if (!seen) {
      seen = new Set();
      seenNeighbors.set(targetId, seen);
    }
    const key = `${neighborId}\0${edgeType}`;
    if (seen.has(key)) return;
    seen.add(key);

    const entry = ensure(targetId);
    entry.total += 1;
    entry.by_source[neighborSource] = (entry.by_source[neighborSource] || 0) + 1;
    entry.by_edge_type[edgeType] = (entry.by_edge_type[edgeType] || 0) + 1;
  };

  for (const edge of edges) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    const fromRec = nodeById.get(edge.from);
    const toRec = nodeById.get(edge.to);
    if (!fromRec || !toRec) continue;
    const etype = String(edge.type || "Related");
    recordLink(edge.from, edge.to, toRec.source, etype);
    recordLink(edge.to, edge.from, fromRec.source, etype);
  }

  const plainCounts = {};
  for (const [id, c] of Object.entries(node_counts)) {
    plainCounts[id] = {
      total: c.total,
      by_source: { ...c.by_source },
      by_edge_type: { ...c.by_edge_type },
    };
  }

  return {
    total_nodes: nodeById.size,
    global_by_source: { ...global_by_source },
    node_counts: plainCounts,
  };
}
