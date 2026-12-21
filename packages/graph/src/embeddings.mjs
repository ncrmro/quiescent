/**
 * Pluggable EmbeddingProvider interface for local-first & hybrid graph search.
 *
 * Implementations:
 *  1. DeterministicHashEmbeddingProvider — zero-dependency offline hash/BoW projection
 *  2. OpenAICompatibleEmbeddingProvider  — Agent Router / OpenRouter / OpenAI / local vLLM
 *  3. WebGPUTransformersEmbeddingProvider — browser WebGPU / Transformers.js hook
 */

export class EmbeddingProvider {
  constructor(name, dimensions) {
    this.name = name;
    this.dimensions = dimensions;
  }

  /** @param {string[]} _texts @returns {Promise<Float32Array[]>} */
  async embed(_texts) {
    throw new Error("EmbeddingProvider.embed(texts) must be implemented");
  }
}

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function normalizeVector(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  }
  return vec;
}

export function cosineSimilarity(a, b) {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * (a) Local deterministic hash/BoW + char-trigram projection for offline tests.
 */
export class DeterministicHashEmbeddingProvider extends EmbeddingProvider {
  constructor({ dimensions = 256 } = {}) {
    super("deterministic-hash-bow", dimensions);
  }

  async embed(texts) {
    return texts.map((text) => {
      const vec = new Float32Array(this.dimensions);
      const tokens = String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 1);

      for (const tok of tokens) {
        const h1 = fnv1a32(`w:${tok}`);
        const sign1 = (h1 & 1) === 0 ? 1 : -1;
        vec[h1 % this.dimensions] += sign1 * 2.0;

        // Character trigrams give partial-match & morphology resilience
        if (tok.length >= 3) {
          for (let i = 0; i <= tok.length - 3; i++) {
            const tri = tok.slice(i, i + 3);
            const h2 = fnv1a32(`g:${tri}`);
            const sign2 = (h2 & 1) === 0 ? 1 : -1;
            vec[h2 % this.dimensions] += sign2 * 0.5;
          }
        }
      }
      return normalizeVector(vec);
    });
  }
}

/**
 * (b) OpenAI-compatible /v1/embeddings provider (Agent Router, OpenRouter, vLLM, Ollama).
 */
export class OpenAICompatibleEmbeddingProvider extends EmbeddingProvider {
  constructor({
    baseUrl = process.env.QGRAPH_EMBEDDING_URL || "",
    apiKey = process.env.QGRAPH_EMBEDDING_API_KEY || "",
    model = process.env.QGRAPH_EMBEDDING_MODEL || "text-embedding-3-small",
    dimensions = 1536,
    allowRemoteCorpus = false,
    fetchImpl = globalThis.fetch,
    headers = {},
  } = {}) {
    super(`openai-compatible:${model}`, dimensions);
    if (!baseUrl) {
      throw new Error(
        "OpenAICompatibleEmbeddingProvider requires an explicit baseUrl (or QGRAPH_EMBEDDING_URL) to avoid sending credentials to an unintended host.",
      );
    }
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    // Only allow OPENAI_API_KEY fallback when targeting api.openai.com explicitly.
    const isOpenAI = /^https:\/\/api\.openai\.com(\/|$)/i.test(this.baseUrl);
    this.apiKey = apiKey || (isOpenAI ? process.env.OPENAI_API_KEY || "" : "");
    this.model = model;
    this.allowRemoteCorpus = Boolean(allowRemoteCorpus);
    this.fetchImpl = fetchImpl;
    this.headers = headers;
  }

  async embed(texts) {
    if (!texts.length) return [];
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(this.baseUrl);
    if (!isLocal && texts.length > 1 && !this.allowRemoteCorpus) {
      throw new Error(
        `Refusing to send ${texts.length} documents to remote embedding endpoint ${this.baseUrl} without explicit allowRemoteCorpus: true opt-in.`,
      );
    }
    const endpoint = this.baseUrl.endsWith("/embeddings")
      ? this.baseUrl
      : `${this.baseUrl}/embeddings`;

    const res = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        ...this.headers,
      },
      body: JSON.stringify({ model: this.model, input: texts }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Embedding request failed (${res.status}): ${body}`);
    }

    const payload = await res.json();
    const rows = [...(payload.data || [])].sort((a, b) => a.index - b.index);
    return rows.map((row) => normalizeVector(Float32Array.from(row.embedding)));
  }
}

/**
 * (c) Browser WebGPU / Transformers.js hook specification & adapter.
 *
 * In a browser or WebWorker with `@huggingface/transformers`, initialize:
 *   const extractor = await pipeline(spec.task, spec.model, spec.pipelineOptions);
 *   const provider = new WebGPUTransformersEmbeddingProvider({ extractor });
 */
export const WEBGPU_TRANSFORMERS_HOOK_SPEC = Object.freeze({
  runtime: "browser-webgpu",
  library: "@huggingface/transformers",
  task: "feature-extraction",
  model: "Xenova/all-MiniLM-L6-v2",
  dimensions: 384,
  pipelineOptions: {
    device: "webgpu",
    dtype: "q8",
  },
  invokeOptions: {
    pooling: "mean",
    normalize: true,
  },
});

export class WebGPUTransformersEmbeddingProvider extends EmbeddingProvider {
  constructor({
    extractor = null,
    spec = WEBGPU_TRANSFORMERS_HOOK_SPEC,
  } = {}) {
    super(`webgpu-transformers:${spec.model}`, spec.dimensions);
    this.spec = spec;
    this.extractor = extractor;
  }

  async embed(texts) {
    if (typeof this.extractor !== "function") {
      throw new Error(
        `WebGPUTransformersEmbeddingProvider requires an injected Transformers.js pipeline extractor (model=${this.spec.model}, device=${this.spec.pipelineOptions.device})`
      );
    }
    const out = [];
    for (const text of texts) {
      const tensor = await this.extractor(text, this.spec.invokeOptions);
      const data = tensor?.data ?? tensor;
      out.push(normalizeVector(Float32Array.from(data)));
    }
    return out;
  }
}

export function createEmbeddingProvider(options = {}) {
  const kind = options.provider || process.env.QGRAPH_EMBEDDING_PROVIDER || "hash";
  if (kind === "openai" || kind === "openai-compatible") {
    return new OpenAICompatibleEmbeddingProvider(options);
  }
  if (kind === "webgpu" || kind === "transformers") {
    return new WebGPUTransformersEmbeddingProvider(options);
  }
  return new DeterministicHashEmbeddingProvider(options);
}
