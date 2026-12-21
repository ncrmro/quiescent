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
export function lexicalSearch(graph, query, { limit = 10, k1 = 1.5, b = 0.75 } = {}) {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];

  const docs = graph.nodes.map((node) => {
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
  { mode = "lexical", limit = 10, embeddingProvider = null, rrfK = 60 } = {}
) {
  if (mode === "lexical") {
    return {
      mode: "lexical",
      query,
      results: lexicalSearch(graph, query, { limit }),
    };
  }

  if (mode !== "hybrid") {
    throw new Error(`Unsupported search mode: ${mode} (expected "lexical" or "hybrid")`);
  }

  const provider = embeddingProvider || createEmbeddingProvider();
  const lexAll = lexicalSearch(graph, query, { limit: graph.nodes.length });
  const lexRank = new Map(lexAll.map((r, idx) => [r.id, { rank: idx + 1, score: r.score }]));

  const docTexts = graph.nodes.map((n) => nodeToDocument(n));
  const [queryVec, ...docVecs] = await provider.embed([query, ...docTexts]);

  const semScored = graph.nodes.map((node, i) => ({
    node,
    semantic_score: Number(cosineSimilarity(queryVec, docVecs[i]).toFixed(6)),
  }));
  semScored.sort((a, b) => b.semantic_score - a.semantic_score || (a.node.id < b.node.id ? -1 : 1));
  const semRank = new Map(
    semScored.map((r, idx) => [r.node.id, { rank: idx + 1, score: r.semantic_score }])
  );

  const fused = graph.nodes.map((node) => {
    const lex = lexRank.get(node.id);
    const sem = semRank.get(node.id);
    const rrf =
      (lex ? 1 / (rrfK + lex.rank) : 0) +
      (sem && sem.score > 0 ? 1 / (rrfK + sem.rank) : 0);

    return {
      id: node.id,
      type: node.type,
      label: node.label,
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
