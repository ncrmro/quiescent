import { cosineSimilarity, createEmbeddingProvider } from "./embeddings.mjs";

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from",
  "has", "he", "in", "is", "it", "its", "of", "on", "or", "she",
  "that", "the", "their", "they", "this", "to", "was", "were", "with",
]);

export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Resolve the normalized lowercase datasource identifier for a graph node.
 * Checks `node.properties?.source || node.properties?.connector || node.provenance?.source || "wiki"`.
 */
export function resolveNodeSource(node) {
  const raw =
    node?.properties?.source ||
    node?.properties?.connector ||
    node?.provenance?.source ||
    "wiki";
  return String(raw).trim().toLowerCase() || "wiki";
}

/**
 * Normalize a filter value (string, comma-separated string, or string[]) into a Set,
 * or `null` when no filtering should be applied.
 * An explicit empty array `[]` returns an empty `Set()` (fail-closed: matches nothing).
 */
export function normalizeFilterSet(value, { lowercase = true, allowWildcard = false } = {}) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    const items = value.map((v) => String(v).trim()).filter(Boolean);
    if (items.length === 0) return new Set();
    if (allowWildcard && items.includes("*")) return null;
    return new Set(lowercase ? items.map((s) => s.toLowerCase()) : items);
  }
  const str = String(value).trim();
  if (!str) return null;
  const items = str
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) return null;
  if (allowWildcard && items.includes("*")) return null;
  return new Set(lowercase ? items.map((s) => s.toLowerCase()) : items);
}

function filterCandidateNodes(graph, { sources = null, types = null, edgeTypes = null } = {}) {
  const sourceSet = normalizeFilterSet(sources, { lowercase: true, allowWildcard: true });
  const typeSet = normalizeFilterSet(types, { lowercase: true });
  const edgeTypeSet = normalizeFilterSet(edgeTypes, { lowercase: true });

  let allowedEdgeNodeIds = null;
  if (edgeTypeSet !== null) {
    allowedEdgeNodeIds = new Set();
    for (const edge of graph.edges || []) {
      if (edgeTypeSet.has(String(edge.type || "").toLowerCase())) {
        allowedEdgeNodeIds.add(edge.from);
        allowedEdgeNodeIds.add(edge.to);
      }
    }
  }

  return (graph.nodes || []).filter((node) => {
    if (sourceSet !== null && !sourceSet.has(resolveNodeSource(node))) return false;
    if (typeSet !== null && !typeSet.has(String(node.type || "").toLowerCase())) return false;
    if (allowedEdgeNodeIds !== null && !allowedEdgeNodeIds.has(node.id)) return false;
    return true;
  });
}

function nodeToDocument(node) {
  const propsText = Object.entries(node.properties || {})
    .map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(" ") : v}`)
    .join(" ");
  // Boost label & id by repeating them in the indexed document
  return [node.id, node.type, node.label, node.label, propsText, node.text || ""]
    .filter(Boolean)
    .join("\n");
}

/**
 * Local BM25 lexical search over graph nodes.
 */
export function lexicalSearch(
  graph,
  query,
  { limit = 10, k1 = 1.5, b = 0.75, sources = null, types = null, edgeTypes = null } = {}
) {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];

  const candidateNodes = filterCandidateNodes(graph, { sources, types, edgeTypes });
  if (candidateNodes.length === 0) return [];

  const docs = candidateNodes.map((node) => {
    const tokens = tokenize(nodeToDocument(node));
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { node, tokens, tf, length: tokens.length };
  });

  const N = docs.length;
  const avgdl = docs.reduce((acc, d) => acc + d.length, 0) / Math.max(N, 1);

  const df = new Map();
  for (const qt of new Set(qTokens)) {
    let count = 0;
    for (const d of docs) {
      if (d.tf.has(qt)) count++;
    }
    df.set(qt, count);
  }

  const scored = [];
  for (const d of docs) {
    let score = 0;
    for (const qt of qTokens) {
      const f = d.tf.get(qt) || 0;
      if (f === 0) continue;
      const nq = df.get(qt) || 0;
      const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.length / Math.max(avgdl, 1)))));
    }
    if (score > 0) {
      scored.push({
        id: d.node.id,
        type: d.node.type,
        label: d.node.label,
        source: resolveNodeSource(d.node),
        score: Number(score.toFixed(6)),
        lexical_score: Number(score.toFixed(6)),
        provenance: d.node.provenance,
        snippet: (d.node.text || d.node.label).slice(0, 180),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return scored.slice(0, limit);
}

/**
 * Hybrid search: BM25 lexical + pluggable EmbeddingProvider fused via Reciprocal Rank Fusion (RRF).
 */
export async function searchGraph(
  graph,
  query,
  {
    mode = "lexical",
    limit = 10,
    embeddingProvider = null,
    rrfK = 60,
    sources = null,
    types = null,
    edgeTypes = null,
  } = {}
) {
  if (mode === "lexical") {
    return {
      mode: "lexical",
      query,
      results: lexicalSearch(graph, query, { limit, sources, types, edgeTypes }),
    };
  }

  if (mode !== "hybrid") {
    throw new Error(`Unsupported search mode: ${mode} (expected "lexical" or "hybrid")`);
  }

  const provider = embeddingProvider || createEmbeddingProvider();
  const candidateNodes = filterCandidateNodes(graph, { sources, types, edgeTypes });
  if (candidateNodes.length === 0) {
    return {
      mode: "hybrid",
      provider: provider.name,
      query,
      results: [],
    };
  }

  const filteredGraph = { ...graph, nodes: candidateNodes };
  const lexAll = lexicalSearch(filteredGraph, query, { limit: candidateNodes.length });
  const lexRank = new Map(lexAll.map((r, idx) => [r.id, { rank: idx + 1, score: r.score }]));

  const docTexts = candidateNodes.map((n) => nodeToDocument(n));
  const [queryVec, ...docVecs] = await provider.embed([query, ...docTexts]);

  const semScored = candidateNodes.map((node, i) => ({
    node,
    semantic_score: Number(cosineSimilarity(queryVec, docVecs[i]).toFixed(6)),
  }));
  semScored.sort((a, b) => b.semantic_score - a.semantic_score || (a.node.id < b.node.id ? -1 : 1));
  const semRank = new Map(
    semScored.map((r, idx) => [r.node.id, { rank: idx + 1, score: r.semantic_score }])
  );

  const fused = candidateNodes.map((node) => {
    const lex = lexRank.get(node.id);
    const sem = semRank.get(node.id);
    const rrf =
      (lex ? 1 / (rrfK + lex.rank) : 0) +
      (sem && sem.score > 0 ? 1 / (rrfK + sem.rank) : 0);

    return {
      id: node.id,
      type: node.type,
      label: node.label,
      source: resolveNodeSource(node),
      score: Number(rrf.toFixed(6)),
      lexical_score: lex ? lex.score : 0,
      semantic_score: sem ? sem.score : 0,
      provenance: node.provenance,
      snippet: (node.text || node.label).slice(0, 180),
    };
  });

  fused.sort(
    (a, b) =>
      b.score - a.score ||
      b.lexical_score - a.lexical_score ||
      b.semantic_score - a.semantic_score ||
      (a.id < b.id ? -1 : 1)
  );

  return {
    mode: "hybrid",
    provider: provider.name,
    query,
    results: fused.filter((r) => r.score > 0).slice(0, limit),
  };
}
