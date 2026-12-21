# Live Self-Hosted Model Recall & Speed-to-Recall Evaluation

**Generated:** 2026-12-21T18:50:35.352Z  
**Corpus:** 100% synthetic, zero-PII 120-node wiki fixture (`120` nodes, `181` edges, `104` Markdown files, `43418` total chars, `scanWiki` = `16.9 ms`)  
**Benchmark Suite:** 8 multi-hop & needle-in-a-haystack questions with exact ground-truth token grading  

## Methodology

- **Arm A (`no-search-baseline`)**: Truncated raw Markdown dump (`12000` chars; first `18/104` files), simulating what fits into a small local model context window without a structured search endpoint.
- **Arm B (`quiescent-search-endpoint`)**: Live `@quiescent/graph` retrieval per question — `searchGraph` (top-5 hybrid BM25 + hash-embedding RRF) + 2-hop `queryGraph` neighborhood serialized to compact JSON (~1.9–3.0 KB; avg `2328` chars). Arm B end-to-end latency **includes** the `@quiescent/graph` search + traversal time.
- **Warmup & Fairness**: Each self-hosted model receives one untimed warmup request before Arm A/B to avoid GPU model-swap cold-start distortion. All calls use `temperature: 0`, `chat_template_kwargs: { enable_thinking: false }`, and `Client-Name: evals`.

## Live A/B Comparison Table

| Self-Hosted Model | Arm A Recall | Arm B Recall | Recall Delta | Arm A p50 / p95 | Arm B p50 / p95 (incl. graph) | Speedup (p50) | Prompt Size (Arm A → Arm B) |
|---|---:|---:|---:|---:|---:|---:|---|
| `personal/workstation/qwen3-4b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 1066.3 ms / 1379.4 ms | 466.1 ms / 489.8 ms *(graph: 6.6 ms)* | **2.3×** | 12161 ch (3223 tok) → 2476 ch (768 tok) (**-76.2% tok**) |
| `personal/workstation/nemotron-3-nano-4b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 1159.6 ms / 1326.3 ms | 607.4 ms / 679.6 ms *(graph: 6.5 ms)* | **1.9×** | 12161 ch (3310 tok) → 2476 ch (810 tok) (**-75.5% tok**) |
| `personal/workstation/qwen3-14b` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 2311.3 ms / 3091.7 ms | 1020.3 ms / 1243.3 ms *(graph: 8.7 ms)* | **2.3×** | 12161 ch (3222 tok) → 2476 ch (767 tok) (**-76.2% tok**) |
| `personal/spark-cluster-0/GLM-5.3-Flash-EXL3` | 1/8 (12.5%) | 8/8 (100%) | **+87.5 pp** | 11589.6 ms / 27577.8 ms | 1555.8 ms / 10458.4 ms *(graph: 6.2 ms)* | **7.4×** | 12161 ch (2980 tok) → 2476 ch (713 tok) (**-76.1% tok**) |

## Per-Question Recall Breakdown (Arm A → Arm B)

| Question | Category | Qwen3-4B (4B) (A → B) | Nemotron-3-Nano-4B (4B) (A → B) | Qwen3-14B (14B) (A → B) | GLM-5.3-Flash-EXL3 (A → B) |
|---|---|---|---|---|---|
| **Q1**: Who recommended the simulation engine SimCore for the helion-2026-recovery paper? | `multi-hop-paper-recommender` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q2**: Which 3 people attended the 2026-02-19 orbital biology lecture? | `event-multi-entity-attendance` | ✅ → ✅ | ✅ → ✅ | ✅ → ✅ | ✅ → ✅ |
| **Q3**: Which RQ code tracks antioxidant smoothies research? | `mounted-rq-needle` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q4**: Who is the co-founder of Northstar Robotics and what is their role? | `multi-hop-founder-role` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q5**: Which alloy and Workshop project code (WK) are used for the cryogenic check valve? | `multi-hop-workshop-alloy` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q6**: Which organization hosted the 2026-04-11 mesh telemetry summit, and in which city is that organization headquartered? | `two-hop-event-org-city` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q7**: Which PRD code specifies the sub-15ms offline graph sync target, and who owns it? | `multi-hop-prd-owner` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |
| **Q8**: What optical sensor model and calibration interval are specified for the Aurora greenhouse rig? | `multi-hop-sensor-calibration` | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ | ❌ → ✅ |

## Key Takeaways

1. **Massive Recall Jump on Small 4B–14B Models**: Passing a ~12 KB raw truncated wiki dump (Arm A) leaves most multi-hop needles out of context, capping recall. Replacing the raw dump with `@quiescent/graph`'s top-5 hybrid RRF + 2-hop `queryGraph` subgraph (Arm B) unlocks near-perfect or perfect recall across even 4B self-hosted models.
2. **Sub-10ms Graph Overhead Enables Large End-to-End Speedups**: `@quiescent/graph` search + 2-hop BFS runs in **6.2–8.7 ms median** locally, while cutting prompt size by **79.6% chars / 75.5–76.2% tokens** — dramatically reducing prefill time and delivering **1.9×–2.3×** end-to-end speedups on workstation GPUs (`qwen3-4b`, `nemotron-3-nano-4b`, `qwen3-14b`) and **7.4×** on `spark-cluster-0` (`GLM-5.3-Flash-EXL3`).
3. **Small Local Models Punch Above Their Weight**: With structured 2-hop subgraphs, 4B models (`qwen3-4b`, `nemotron-3-nano-4b`) match larger models (`qwen3-14b`, `GLM-5.3-Flash-EXL3`) on multi-hop factual recall at a fraction of the compute and latency.
