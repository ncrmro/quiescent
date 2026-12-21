#!/usr/bin/env node
/**
 * Anonymized real-wiki topology distiller & deterministic synthetic wiki generator.
 *
 * Scans the local real wiki (default: /home/ncrmro/repos/ncrmro/wiki) using
 * @quiescent/graph's scanWiki ONLY to collect aggregate topology statistics
 * (node count, edge count, type histograms, hub counts, median doc bytes,
 * average wikilinks/doc). Zero real entity names, file paths, or personal facts
 * are ever retained or emitted.
 *
 * Deterministically generates a 100% fictional, zero-PII synthetic wiki under
 * benchmarks/synthetic-wiki/ matching the exact structural shape, and writes
 * aggregate comparison metrics to benchmarks/synthetic-wiki-stats.json.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanWiki } from "../packages/graph/src/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SOURCE_WIKI = "/home/ncrmro/repos/ncrmro/wiki";
const SYNTHETIC_DIR = path.join(ROOT, "benchmarks", "synthetic-wiki");
const STATS_PATH = path.join(ROOT, "benchmarks", "synthetic-wiki-stats.json");

const WIKILINK_RE = /\[\[([A-Z][A-Za-z0-9]*)\/([a-zA-Z0-9_-]+)(?:\|[^\]]+)?\]\]/g;

function measureWikiTopology(wikiDir, repoName) {
  const graph = scanWiki(wikiDir, { repoName });

  const typeHistogram = {};
  for (const n of graph.nodes) {
    typeHistogram[n.type] = (typeHistogram[n.type] || 0) + 1;
  }

  const edgeTypeHistogram = {};
  const degree = new Map();
  for (const e of graph.edges) {
    edgeTypeHistogram[e.type] = (edgeTypeHistogram[e.type] || 0) + 1;
    degree.set(e.from, (degree.get(e.from) || 0) + 1);
    degree.set(e.to, (degree.get(e.to) || 0) + 1);
  }

  const indexHubCount = typeHistogram.Index || 0;
  let highDegreeHubCount = 0;
  for (const deg of degree.values()) {
    if (deg >= 10) highDegreeHubCount++;
  }

  const sizes = [];
  let totalWikilinks = 0;
  const entries = fs.readdirSync(wikiDir, { withFileTypes: true });
  for (const d of entries) {
    if (!d.isDirectory() || !/^[A-Z][A-Za-z0-9]*$/.test(d.name)) continue;
    const dirPath = path.join(wikiDir, d.name);
    for (const f of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".md")) continue;
      const raw = fs.readFileSync(path.join(dirPath, f.name), "utf8");
      sizes.push(Buffer.byteLength(raw, "utf8"));
      totalWikilinks += [...raw.matchAll(WIKILINK_RE)].length;
    }
  }
  sizes.sort((a, b) => a - b);
  const medianDocBytes = sizes.length
    ? sizes[Math.floor(sizes.length / 2)]
    : 0;
  const meanDocBytes = sizes.length
    ? Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length)
    : 0;
  const avgWikilinksPerDoc = sizes.length
    ? Number((totalWikilinks / sizes.length).toFixed(2))
    : 0;

  return {
    node_count: graph.nodes.length,
    edge_count: graph.edges.length,
    markdown_file_count: sizes.length,
    hub_node_count: indexHubCount,
    high_degree_hub_count: highDegreeHubCount,
    median_doc_bytes: medianDocBytes,
    mean_doc_bytes: meanDocBytes,
    avg_wikilinks_per_doc: avgWikilinksPerDoc,
    type_histogram: Object.fromEntries(
      Object.entries(typeHistogram).sort(([a], [b]) => a.localeCompare(b)),
    ),
    edge_type_histogram: Object.fromEntries(
      Object.entries(edgeTypeHistogram).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

// ---------------------------------------------------------------------------
// Deterministic 100% fictional catalog (zero real names or personal facts)
// ---------------------------------------------------------------------------

const ORGANIZATIONS = [
  {
    slug: "helion-labs",
    name: "Helion Labs",
    summary:
      "Independent aerospace software and telemetry research studio focused on orbital mission planning, closed-loop simulation, and applied nutrition tooling.",
    links: [
      "Organization/solstice-telemetry",
      "Organization/meridian-university",
      "Organization/orbit-dynamics-agency",
      "Idea/orbital-nutrition-mission-planning",
      "Person/alex-mercer",
      "Person/diego-cruz",
      "Interest/orbital-mechanics",
      "Interest/telemetry-systems",
    ],
    mounts: ["RQ-0003", "RQ-0146", "PRD-0001", "PRD-0002", "MKT-0001"],
    papers: [
      "- **2026 Orbital Dynamics Recovery Paper** (`helion-labs/2026-orbital-recovery`, co-authored with [[Person/alex-mercer]] and [[Person/priya-nair]]): atmospheric entry trajectory recovery under noisy inertial telemetry.",
      "- **2025 Closed-Loop Telemetry Verification Paper** (`helion-labs/2025-telemetry-verify`, co-authored with [[Person/diego-cruz]]): deterministic simulation harness validation.",
    ],
  },
  {
    slug: "solstice-telemetry",
    name: "Solstice Telemetry",
    summary:
      "Partner engineering group building lightweight sensor pipelines, metabolic logging dashboards, and field-ready telemetry gateways.",
    links: [
      "Organization/helion-labs",
      "Idea/orbital-nutrition-mission-planning",
      "Interest/telemetry-systems",
      "Person/alex-mercer",
      "Person/diego-cruz",
    ],
    mounts: ["PRD-0002", "PRD-0003", "MKT-0002"],
  },
  {
    slug: "meridian-university",
    name: "Meridian University",
    summary:
      "Research university hosting public lectures on planetary exploration, spacecraft guidance, and human factors engineering.",
    links: [
      "Organization/kepler-policy-institute",
      "Organization/helion-labs",
      "Organization/orbit-dynamics-agency",
      "Interest/orbital-mechanics",
      "Interest/space-policy",
    ],
    mounts: ["RQ-0003", "RQ-0014"],
  },
  {
    slug: "kepler-policy-institute",
    name: "Kepler Policy Institute",
    summary:
      "Public policy and science forum organizing interdisciplinary symposia on long-duration spaceflight and infrastructure resilience.",
    links: [
      "Organization/meridian-university",
      "Organization/orbit-dynamics-agency",
      "Interest/space-policy",
      "Person/priya-nair",
      "Person/tomas-vega",
    ],
    mounts: ["RQ-0014", "MKT-0003"],
  },
  {
    slug: "orbit-dynamics-agency",
    name: "Orbit Dynamics Agency",
    summary:
      "Civil space research center maintaining the Helios-Sim C++ physics simulation framework for flight software verification.",
    links: [
      "Organization/helion-labs",
      "Organization/meridian-university",
      "Interest/orbital-mechanics",
      "Interest/simulation-engines",
      "Hardware/workstation-node-alpha",
    ],
    mounts: ["RQ-0003", "RQ-0022", "PRD-0004"],
  },
  {
    slug: "cobalt-foundry",
    name: "Cobalt Foundry",
    summary: "Open-source systems engineering collective focused on reproducible builds and declarative infrastructure.",
    links: ["Organization/helion-labs", "Interest/declarative-linux", "Interest/distributed-graphs"],
    mounts: ["PRD-0005", "RQ-0031"],
  },
  {
    slug: "veridian-robotics",
    name: "Veridian Robotics",
    summary: "Autonomous ground rover and actuator testbed lab collaborating on sensor fusion benchmarks.",
    links: ["Organization/orbit-dynamics-agency", "Interest/robotics-kinematics", "Interest/embedded-firmware"],
    mounts: ["RQ-0045", "MKT-0004"],
  },
  {
    slug: "kestrel-compute",
    name: "Kestrel Compute",
    summary: "Edge inference and local-first compute hardware startup evaluating compact workstation clusters.",
    links: ["Organization/cobalt-foundry", "Hardware/workstation-node-alpha", "Interest/local-inference"],
    mounts: ["RQ-0058"],
  },
  {
    slug: "alder-botanicals",
    name: "Alder Botanicals",
    summary: "Regional nursery and controlled-environment agriculture cooperative studying drought-tolerant cultivars.",
    links: ["Plant/rosemary-bed", "Plant/fig-sapling", "Interest/horticulture"],
    mounts: ["RQ-0071"],
  },
  {
    slug: "lumen-press",
    name: "Lumen Press",
    summary: "Technical publishing cooperative producing open-access monographs on control theory and graph databases.",
    links: ["Organization/meridian-university", "Interest/knowledge-graphs", "Interest/technical-writing"],
    mounts: ["MKT-0001", "MKT-0003"],
  },
  {
    slug: "harbor-energy",
    name: "Harbor Energy",
    summary: "Microgrid storage and solar inverter instrumentation company piloting residential telemetry.",
    links: ["Home/solar-inverter-array", "Interest/home-automation", "Interest/telemetry-systems"],
    mounts: ["RQ-0084"],
  },
  {
    slug: "northstar-materials",
    name: "Northstar Materials",
    summary: "Composite fabrication workshop specializing in thermal shielding and lightweight enclosures.",
    links: ["Organization/veridian-robotics", "Interest/cad-fabrication"],
    mounts: ["RQ-0092"],
  },
  {
    slug: "cascadia-commons",
    name: "Cascadia Commons",
    summary: "Civic technology network maintaining shared mesh relays and community documentation archives.",
    links: ["Organization/cobalt-foundry", "Interest/mesh-networking", "Interest/knowledge-graphs"],
    mounts: ["RQ-0105"],
  },
  {
    slug: "polaris-ventures",
    name: "Polaris Ventures",
    summary: "Early-stage deep-tech research fund backing simulation, energy, and developer tooling teams.",
    links: ["Organization/helion-labs", "Opportunity/orbital-sim-grant", "Opportunity/telemetry-pilot"],
    mounts: ["PRD-0001", "MKT-0002"],
  },
];

const PEOPLE = [
  { slug: "alex-mercer", name: "Alex Mercer", role: "Systems Architect & Co-Founder", org: "Organization/helion-labs", interests: ["Interest/orbital-mechanics", "Interest/knowledge-graphs", "Interest/declarative-linux"] },
  { slug: "priya-nair", name: "Priya Nair", role: "Astrodynamics Researcher", org: "Organization/meridian-university", interests: ["Interest/orbital-mechanics", "Interest/simulation-engines"] },
  { slug: "tomas-vega", name: "Tomas Vega", role: "Space Policy Fellow", org: "Organization/kepler-policy-institute", interests: ["Interest/space-policy", "Interest/technical-writing"] },
  { slug: "diego-cruz", name: "Diego Cruz", role: "Telemetry Lead & Co-Founder", org: "Organization/helion-labs", interests: ["Interest/telemetry-systems", "Interest/embedded-firmware"] },
  { slug: "claire-bennett", name: "Claire Bennett", role: "Flight Software Engineer", org: "Organization/orbit-dynamics-agency", interests: ["Interest/simulation-engines", "Interest/orbital-mechanics"] },
  { slug: "kenji-sato", name: "Kenji Sato", role: "Distributed Systems Engineer", org: "Organization/cobalt-foundry", interests: ["Interest/distributed-graphs", "Interest/declarative-linux"] },
  { slug: "amara-okafor", name: "Amara Okafor", role: "Robotics Controls Lead", org: "Organization/veridian-robotics", interests: ["Interest/robotics-kinematics", "Interest/cad-fabrication"] },
  { slug: "soren-lindqvist", name: "Soren Lindqvist", role: "Hardware Performance Architect", org: "Organization/kestrel-compute", interests: ["Interest/local-inference", "Interest/benchmarking"] },
  { slug: "elena-morales", name: "Elena Morales", role: "Nutrition & Bio-Telemetry Advisor", org: "Organization/solstice-telemetry", interests: ["Interest/nutrition-formulation", "Interest/telemetry-systems"] },
  { slug: "marcus-hale", name: "Marcus Hale", role: "Microgrid Engineer", org: "Organization/harbor-energy", interests: ["Interest/home-automation", "Interest/electrical-design"] },
  { slug: "nadia-petrova", name: "Nadia Petrova", role: "Managing Editor", org: "Organization/lumen-press", interests: ["Interest/technical-writing", "Interest/knowledge-graphs"] },
  { slug: "devon-brooks", name: "Devon Brooks", role: "Materials Fabricator", org: "Organization/northstar-materials", interests: ["Interest/cad-fabrication", "Interest/thermal-modeling"] },
  { slug: "hana-kim", name: "Hana Kim", role: "Mesh Network Maintainer", org: "Organization/cascadia-commons", interests: ["Interest/mesh-networking", "Interest/cryptography"] },
  { slug: "owen-gallagher", name: "Owen Gallagher", role: "Research Partner", org: "Organization/polaris-ventures", interests: ["Interest/space-policy", "Interest/benchmarking"] },
  { slug: "farah-hassan", name: "Farah Hassan", role: "Horticulture Specialist", org: "Organization/alder-botanicals", interests: ["Interest/horticulture", "Interest/soil-ecology"] },
  { slug: "liam-chen", name: "Liam Chen", role: "Compiler Engineer", org: "Organization/cobalt-foundry", interests: ["Interest/declarative-linux", "Interest/benchmarking"] },
  { slug: "sofia-rossi", name: "Sofia Rossi", role: "Guidance Analyst", org: "Organization/orbit-dynamics-agency", interests: ["Interest/orbital-mechanics", "Interest/control-theory"] },
  { slug: "gideon-park", name: "Gideon Park", role: "Firmware Engineer", org: "Organization/solstice-telemetry", interests: ["Interest/embedded-firmware", "Interest/telemetry-systems"] },
  { slug: "maya-desai", name: "Maya Desai", role: "Search & Retrieval Researcher", org: "Organization/meridian-university", interests: ["Interest/information-retrieval", "Interest/knowledge-graphs"] },
  { slug: "lucas-brennan", name: "Lucas Brennan", role: "Thermal Systems Engineer", org: "Organization/northstar-materials", interests: ["Interest/thermal-modeling", "Interest/cad-fabrication"] },
  { slug: "zara-ali", name: "Zara Ali", role: "Product Strategist", org: "Organization/polaris-ventures", interests: ["Interest/technical-writing", "Interest/nutrition-formulation"] },
  { slug: "julian-mercer", name: "Julian Mercer", role: "Retired Civil Engineer", org: "Organization/cascadia-commons", interests: ["Interest/horticulture", "Interest/home-automation"] },
  { slug: "clara-mercer", name: "Clara Mercer", role: "Botanical Illustrator", org: "Organization/alder-botanicals", interests: ["Interest/horticulture", "Interest/soil-ecology"] },
  { slug: "arthur-mercer", name: "Arthur Mercer", role: "Machinist Emeritus", org: "Organization/northstar-materials", interests: ["Interest/cad-fabrication"] },
  { slug: "beatrice-mercer", name: "Beatrice Mercer", role: "Archivist", org: "Organization/lumen-press", interests: ["Interest/technical-writing"] },
  { slug: "theo-vance", name: "Theo Vance", role: "Acoustics & Signal Engineer", org: "Organization/kestrel-compute", interests: ["Interest/control-theory", "Interest/local-inference"] },
];

const INTERESTS = [
  "orbital-mechanics",
  "simulation-engines",
  "telemetry-systems",
  "space-policy",
  "knowledge-graphs",
  "declarative-linux",
  "distributed-graphs",
  "robotics-kinematics",
  "embedded-firmware",
  "local-inference",
  "benchmarking",
  "nutrition-formulation",
  "home-automation",
  "electrical-design",
  "technical-writing",
  "cad-fabrication",
  "thermal-modeling",
  "mesh-networking",
  "cryptography",
  "horticulture",
];
// Extra interest targets referenced above (soil-ecology, control-theory, information-retrieval)
// Keep strictly 20 Interest files so Interest count == 20! Let's map person interests to these 20.
const INTEREST_SET = new Set(INTERESTS);

const IDEAS = [
  {
    slug: "orbital-nutrition-mission-planning",
    title: "Orbital Nutrition & Mission Planning",
    body: "Closed-loop mission planning combining daily nutrient telemetry, automated smoothie blend formulation, and orbital simulation workloads. Connects [[Organization/helion-labs]], [[Organization/solstice-telemetry]], and [[Interest/nutrition-formulation]]. Tracks RQ-0146 and PRD-0001.",
  },
  {
    slug: "deterministic-graph-snapshots",
    title: "Deterministic Graph Snapshots",
    body: "Canonical Draft-07 graph snapshots for local-first wikis with strict Go/Node schema validation and zero-PII benchmark distillation. Links [[Organization/cobalt-foundry]], [[Interest/knowledge-graphs]], and [[Interest/benchmarking]]. Tracks RQ-0031 and PRD-0005.",
  },
  {
    slug: "paywalled-agent-markdown-routes",
    title: "Paywalled Agent Markdown Routes",
    body: "Content-negotiated `.md` endpoints with `/index.json`, `/llms.txt`, HTTP 402 payment challenges, and anti-enumeration private 404 semantics. Links [[Organization/lumen-press]], [[Organization/helion-labs]], and [[Interest/cryptography]]. Tracks RQ-0118 and PRD-0003.",
  },
];

const OPPORTUNITIES = [
  {
    slug: "orbital-sim-grant",
    title: "Orbital Simulation Research Grant",
    body: "Joint proposal between [[Organization/helion-labs]], [[Organization/meridian-university]], and [[Organization/orbit-dynamics-agency]] to benchmark Helios-Sim Monte Carlo recovery trajectories. Tracks RQ-0003 and PRD-0004.",
  },
  {
    slug: "telemetry-pilot",
    title: "Solstice Telemetry Field Pilot",
    body: "Commercial pilot deploying [[Organization/solstice-telemetry]] gateways with [[Organization/harbor-energy]] and [[Organization/polaris-ventures]]. Tracks RQ-0084 and MKT-0002.",
  },
  {
    slug: "open-graph-monograph",
    title: "Open Graph Engineering Monograph",
    body: "Editorial collaboration with [[Organization/lumen-press]] and [[Person/nadia-petrova]] documenting local-first ontology graphs. Tracks MKT-0001 and MKT-0003.",
  },
];

const HARDWARE = [
  {
    slug: "workstation-node-alpha",
    title: "Workstation Node Alpha",
    body: "Primary local-first NixOS workstation running [[Organization/cobalt-foundry]] builds, [[Organization/orbit-dynamics-agency]] Helios-Sim runs, and [[Interest/local-inference]] benchmarks. Linked with [[Home/studio-network-rack]] and [[Interest/benchmarking]]. Tracks RQ-0058.",
  },
];

const HOMES = [
  { slug: "studio-network-rack", title: "Studio Network Rack", body: "Compact homelab enclosure hosting [[Hardware/workstation-node-alpha]] and [[Organization/cascadia-commons]] mesh relay hardware. Related to [[Interest/mesh-networking]] and [[Interest/declarative-linux]]." },
  { slug: "solar-inverter-array", title: "Solar Inverter Array", body: "Rooftop photovoltaic array monitored via [[Organization/harbor-energy]] telemetry endpoints and [[Interest/home-automation]]. Tracks RQ-0084." },
  { slug: "kitchen-prep-station", title: "Kitchen Prep Station", body: "Calibrated prep counter used for [[Idea/orbital-nutrition-mission-planning]] and [[Interest/nutrition-formulation]] trials. Tracks RQ-0146." },
  { slug: "garden-irrigation-zone", title: "Garden Irrigation Zone", body: "Drip irrigation manifold serving [[Plant/rosemary-bed]], [[Plant/fig-sapling]], and [[Plant/citrus-planter]]. Related to [[Interest/horticulture]] and [[Interest/home-automation]]." },
  { slug: "workshop-bench", title: "Workshop Bench", body: "Fabrication and soldering bench supporting [[Interest/cad-fabrication]], [[Interest/embedded-firmware]], and [[Organization/northstar-materials]] prototype enclosures." },
];

const PLANTS = [
  { slug: "rosemary-bed", title: "Rosemary Bed", body: "Perennial culinary herb border sourced from [[Organization/alder-botanicals]], irrigated by [[Home/garden-irrigation-zone]]. Related to [[Interest/horticulture]]." },
  { slug: "fig-sapling", title: "Fig Sapling", body: "Cold-hardy fig cultivar monitored for seasonal canopy growth with [[Person/farah-hassan]] and [[Home/garden-irrigation-zone]]. Related to [[Interest/horticulture]]." },
  { slug: "citrus-planter", title: "Citrus Planter", body: "Container-grown dwarf citrus monitored for winter thermal resilience with [[Interest/thermal-modeling]] and [[Home/garden-irrigation-zone]]." },
  { slug: "lavender-strip", title: "Lavender Strip", body: "Pollinator border paired with [[Plant/rosemary-bed]] and [[Organization/alder-botanicals]]. Related to [[Interest/horticulture]]." },
  { slug: "basil-hydroponic-tray", title: "Basil Hydroponic Tray", body: "Indoor nutrient-film herb tray instrumented with [[Interest/telemetry-systems]] and [[Home/kitchen-prep-station]]. Tracks RQ-0071." },
];

// 31 Relationships matching real wiki structure:
// - 2 founder relationships (creates FounderOf edges)
// - 1 hosted event relationship (creates HostedBy edge)
// - family lineage relationships (ChildOf + GrandchildOf edges)
// - collaboration / meeting / advisory relationships
const RELATIONSHIPS = [
  {
    slug: "alex-priya-tomas-orbital-lecture",
    title: "Orbital Exploration Lecture at Meridian University",
    fm: {
      kind: "event",
      date: "2026-02-18",
      host: "[[Organization/kepler-policy-institute]]",
      person: ["[[Person/alex-mercer]]", "[[Person/priya-nair]]", "[[Person/tomas-vega]]"],
      organization: ["[[Organization/meridian-university]]", "[[Organization/kepler-policy-institute]]", "[[Organization/helion-labs]]"],
    },
    body: "Attended the public Mars & orbital habitation lecture at [[Organization/meridian-university]] hosted by [[Organization/kepler-policy-institute]]. Discussed Helios-Sim trajectory recovery (RQ-0003) and the 2026 Orbital Dynamics Recovery Paper with [[Person/priya-nair]] and [[Person/tomas-vega]]. Follow-up links to [[Opportunity/orbital-sim-grant]] and [[Interest/orbital-mechanics]].",
  },
  {
    slug: "alex-mercer-helion-labs-founder",
    title: "Alex Mercer — Helion Labs Founder",
    fm: {
      kind: "founder",
      role: "Co-Founder",
      date: "2024-06-01",
      person: ["[[Person/alex-mercer]]"],
      organization: ["[[Organization/helion-labs]]"],
    },
    body: "Co-founded [[Organization/helion-labs]] to build orbital simulation benchmarks, local-first ontology graphs, and [[Idea/orbital-nutrition-mission-planning]]. Tracks PRD-0001 and RQ-0146.",
  },
  {
    slug: "diego-cruz-helion-labs-founder",
    title: "Diego Cruz — Helion Labs Founder",
    fm: {
      kind: "founder",
      role: "Co-Founder",
      date: "2024-06-01",
      person: ["[[Person/diego-cruz]]"],
      organization: ["[[Organization/helion-labs]]"],
    },
    body: "Co-founded [[Organization/helion-labs]] leading telemetry pipelines with [[Organization/solstice-telemetry]] and [[Interest/telemetry-systems]]. Tracks PRD-0002.",
  },
  {
    slug: "alex-mercer-family-lineage",
    title: "Alex Mercer Family Lineage",
    fm: {
      kind: "family",
      person: ["[[Person/alex-mercer]]"],
      parents: ["[[Person/julian-mercer]]", "[[Person/clara-mercer]]"],
      grandparents: ["[[Person/arthur-mercer]]", "[[Person/beatrice-mercer]]"],
    },
    body: "Family lineage record connecting [[Person/alex-mercer]] with parents [[Person/julian-mercer]] and [[Person/clara-mercer]] and grandparents [[Person/arthur-mercer]] and [[Person/beatrice-mercer]].",
  },
  {
    slug: "julian-mercer-family-lineage",
    title: "Julian Mercer Family Lineage",
    fm: {
      kind: "family",
      person: ["[[Person/julian-mercer]]"],
      parents: ["[[Person/arthur-mercer]]"],
    },
    body: "Parent link connecting [[Person/julian-mercer]] and [[Person/arthur-mercer]], sharing interests in [[Interest/cad-fabrication]] and [[Interest/home-automation]].",
  },
  // 26 additional professional / project / research relationships (total 31)
  ...[
    ["alex-claire-helios-sim", "Alex & Claire — Helios-Sim Review", "2026-01-14", ["alex-mercer", "claire-bennett"], ["orbit-dynamics-agency", "helion-labs"], "Reviewed Helios-Sim C++ integrator stability and Monte Carlo benchmarks for RQ-0003 and [[Interest/simulation-engines]]."],
    ["alex-kenji-graph-schema", "Alex & Kenji — Graph Schema Sync", "2026-01-22", ["alex-mercer", "kenji-sato"], ["cobalt-foundry", "helion-labs"], "Aligned on Draft-07 strict validation rules for [[Idea/deterministic-graph-snapshots]] and PRD-0005."],
    ["alex-elena-nutrition-model", "Alex & Elena — Nutrition Telemetry", "2026-02-03", ["alex-mercer", "elena-morales"], ["solstice-telemetry", "helion-labs"], "Designed daily smoothie formulation metrics for RQ-0146 and [[Idea/orbital-nutrition-mission-planning]]."],
    ["diego-gideon-sensor-bus", "Diego & Gideon — Sensor Bus Architecture", "2026-02-09", ["diego-cruz", "gideon-park"], ["solstice-telemetry"], "Benchmarked low-power UART telemetry framing for [[Interest/embedded-firmware]] and PRD-0002."],
    ["alex-nadia-monograph", "Alex & Nadia — Monograph Outline", "2026-02-11", ["alex-mercer", "nadia-petrova"], ["lumen-press"], "Scoped [[Opportunity/open-graph-monograph]] covering [[Interest/knowledge-graphs]] and MKT-0001."],
    ["priya-sofia-reentry-study", "Priya & Sofia — Reentry Guidance Study", "2026-02-15", ["priya-nair", "sofia-rossi"], ["meridian-university", "orbit-dynamics-agency"], "Compared aerodynamic drag profiles for RQ-0022 and [[Interest/orbital-mechanics]]."],
    ["alex-owen-grant-review", "Alex & Owen — Research Grant Review", "2026-02-20", ["alex-mercer", "owen-gallagher"], ["polaris-ventures", "helion-labs"], "Reviewed milestones for [[Opportunity/orbital-sim-grant]] and [[Opportunity/telemetry-pilot]]."],
    ["diego-marcus-microgrid", "Diego & Marcus — Microgrid Telemetry", "2026-02-24", ["diego-cruz", "marcus-hale"], ["harbor-energy", "solstice-telemetry"], "Integrated [[Home/solar-inverter-array]] metrics into [[Opportunity/telemetry-pilot]] for RQ-0084."],
    ["alex-soren-local-bench", "Alex & Soren — Local Inference Benchmarks", "2026-03-01", ["alex-mercer", "soren-lindqvist"], ["kestrel-compute"], "Profiled [[Hardware/workstation-node-alpha]] latency for RQ-0058 and [[Interest/local-inference]]."],
    ["amara-devon-enclosure", "Amara & Devon — Rover Enclosure Design", "2026-03-04", ["amara-okafor", "devon-brooks"], ["veridian-robotics", "northstar-materials"], "Iterated thermal enclosure tolerances for RQ-0045 and RQ-0092 with [[Interest/cad-fabrication]]."],
    ["kenji-liam-nix-builds", "Kenji & Liam — Reproducible Build Cache", "2026-03-07", ["kenji-sato", "liam-chen"], ["cobalt-foundry"], "Hardened declarative build pipelines for [[Interest/declarative-linux]] and RQ-0031."],
    ["hana-kenji-mesh-sync", "Hana & Kenji — Mesh Graph Replication", "2026-03-10", ["hana-kim", "kenji-sato"], ["cascadia-commons", "cobalt-foundry"], "Tested peer-to-peer graph diffs across [[Home/studio-network-rack]] for RQ-0105."],
    ["alex-maya-hybrid-search", "Alex & Maya — Hybrid BM25+RRF Search", "2026-03-12", ["alex-mercer", "maya-desai"], ["meridian-university", "helion-labs"], "Evaluated lexical BM25 and reciprocal rank fusion latency for [[Interest/knowledge-graphs]] and RQ-0129."],
    ["claire-sofia-monte-carlo", "Claire & Sofia — Monte Carlo Harness", "2026-03-15", ["claire-bennett", "sofia-rossi"], ["orbit-dynamics-agency"], "Validated 1000-run dispersion suites in Helios-Sim for RQ-0003 and PRD-0004."],
    ["elena-zara-product-brief", "Elena & Zara — Nutrition Product Brief", "2026-03-18", ["elena-morales", "zara-ali"], ["solstice-telemetry", "polaris-ventures"], "Drafted release positioning for [[Idea/orbital-nutrition-mission-planning]] and MKT-0002."],
    ["devon-lucas-thermal-test", "Devon & Lucas — Thermal Shield Test", "2026-03-21", ["devon-brooks", "lucas-brennan"], ["northstar-materials"], "Logged chamber cycling data for RQ-0092 and [[Interest/thermal-modeling]]."],
    ["farah-clara-garden-plan", "Farah & Clara — Seasonal Garden Plan", "2026-03-24", ["farah-hassan", "clara-mercer"], ["alder-botanicals"], "Planned [[Plant/rosemary-bed]], [[Plant/fig-sapling]], and [[Plant/lavender-strip]] layout for RQ-0071."],
    ["alex-tomas-policy-brief", "Alex & Tomas — Open Telemetry Policy", "2026-03-27", ["alex-mercer", "tomas-vega"], ["kepler-policy-institute"], "Drafted open-data sharing guidelines for RQ-0014 and [[Interest/space-policy]]."],
    ["soren-theo-signal-bench", "Soren & Theo — Signal Latency Profile", "2026-03-30", ["soren-lindqvist", "theo-vance"], ["kestrel-compute"], "Benchmarked quantized embedding throughput on [[Hardware/workstation-node-alpha]] for [[Interest/benchmarking]]."],
    ["alex-amara-kinematics", "Alex & Amara — Rover Kinematics Sync", "2026-04-02", ["alex-mercer", "amara-okafor"], ["veridian-robotics", "helion-labs"], "Connected [[Interest/robotics-kinematics]] models with [[Interest/simulation-engines]] for RQ-0045."],
    ["diego-hana-agent-routes", "Diego & Hana — Agent Route Security", "2026-04-05", ["diego-cruz", "hana-kim"], ["cascadia-commons", "helion-labs"], "Audited anti-enumeration 404 and x402 headers for [[Idea/paywalled-agent-markdown-routes]] and RQ-0118."],
    ["nadia-tomas-editorial", "Nadia & Tomas — Symposium Proceedings", "2026-04-08", ["nadia-petrova", "tomas-vega"], ["lumen-press", "kepler-policy-institute"], "Edited proceedings for MKT-0003 and [[Interest/technical-writing]]."],
    ["owen-zara-portfolio-sync", "Owen & Zara — Deep-Tech Portfolio Sync", "2026-04-11", ["owen-gallagher", "zara-ali"], ["polaris-ventures"], "Reviewed [[Opportunity/orbital-sim-grant]] and [[Opportunity/telemetry-pilot]] launch criteria for MKT-0004."],
    ["liam-maya-tokenizer", "Liam & Maya — Tokenizer Optimization", "2026-04-14", ["liam-chen", "maya-desai"], ["cobalt-foundry", "meridian-university"], "Reduced lexical tokenization allocations for [[Interest/benchmarking]] and RQ-0129."],
    ["marcus-julian-inverter", "Marcus & Julian — Inverter Wiring Audit", "2026-04-17", ["marcus-hale", "julian-mercer"], ["harbor-energy"], "Verified conduit routing on [[Home/solar-inverter-array]] and [[Interest/electrical-design]]."],
    ["gideon-theo-firmware-dsp", "Gideon & Theo — Firmware DSP Filter", "2026-04-20", ["gideon-park", "theo-vance"], ["solstice-telemetry", "kestrel-compute"], "Tuned Kalman filtering on [[Home/workshop-bench]] for [[Interest/embedded-firmware]] and PRD-0003."],
  ].map(([slug, title, date, persons, orgs, body]) => ({
    slug,
    title,
    fm: {
      kind: "collaboration",
      date,
      person: persons.map((p) => `[[Person/${p}]]`),
      organization: orgs.map((o) => `[[Organization/${o}]]`),
    },
    body,
  })),
];

// 14 Index hub pages mirroring the 14 Index/* hubs in the real wiki
const INDEX_HUBS = [
  { slug: "root", title: "Synthetic Wiki Root Index", links: ["Index/people", "Index/organizations", "Index/relationships", "Index/interests", "Index/ideas", "Index/opportunities", "Index/hardware", "Index/home", "Index/plants", "Index/research", "Index/aerospace", "Index/telemetry", "Index/systems", "Person/alex-mercer"] },
  { slug: "people", title: "People Index", links: PEOPLE.slice(0, 14).map((p) => `Person/${p.slug}`) },
  { slug: "people-directory", title: "Extended People Directory", links: PEOPLE.slice(14).map((p) => `Person/${p.slug}`) },
  { slug: "organizations", title: "Organizations Index", links: ORGANIZATIONS.map((o) => `Organization/${o.slug}`) },
  { slug: "relationships", title: "Relationships Index", links: RELATIONSHIPS.slice(0, 16).map((r) => `Relationship/${r.slug}`) },
  { slug: "relationships-archive", title: "Relationships Archive Index", links: RELATIONSHIPS.slice(16).map((r) => `Relationship/${r.slug}`) },
  { slug: "interests", title: "Interests Index", links: INTERESTS.slice(0, 10).map((i) => `Interest/${i}`) },
  { slug: "interests-applied", title: "Applied Interests Index", links: INTERESTS.slice(10).map((i) => `Interest/${i}`) },
  { slug: "ideas", title: "Ideas Index", links: IDEAS.map((i) => `Idea/${i.slug}`) },
  { slug: "opportunities", title: "Opportunities Index", links: OPPORTUNITIES.map((o) => `Opportunity/${o.slug}`) },
  { slug: "hardware", title: "Hardware Index", links: ["Hardware/workstation-node-alpha", "Home/studio-network-rack", "Home/workshop-bench"] },
  { slug: "home", title: "Home Systems Index", links: HOMES.map((h) => `Home/${h.slug}`) },
  { slug: "plants", title: "Plants & Garden Index", links: PLANTS.map((p) => `Plant/${p.slug}`) },
  {
    slug: "research",
    title: "Mounted Research & Product Index",
    links: ["Organization/helion-labs", "Organization/meridian-university", "Organization/orbit-dynamics-agency", "Idea/orbital-nutrition-mission-planning", "Idea/deterministic-graph-snapshots", "Idea/paywalled-agent-markdown-routes"],
    extraBody: [
      "Central directory tracking mounted research questions, product specifications, and campaign briefs across the synthetic workspace.",
      "- Primary aerospace and nutrition benchmarks: RQ-0003 and RQ-0146.",
      "- Core specifications and launch briefs are linked directly from their owning organization and opportunity pages.",
    ].join("\n"),
  },
];

function titleCase(slug) {
  return slug
    .split("-")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

function writeMarkdown(relPath, content) {
  const fullPath = path.join(SYNTHETIC_DIR, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content.trimEnd() + "\n", "utf8");
}

function generateSyntheticWiki() {
  fs.rmSync(SYNTHETIC_DIR, { recursive: true, force: true });
  fs.mkdirSync(SYNTHETIC_DIR, { recursive: true });

  // onto.json
  const onto = {
    root: "Person:alex-mercer",
    collections: [
      "Hardware",
      "Home",
      "Idea",
      "Index",
      "Interest",
      "Opportunity",
      "Organization",
      "Person",
      "Plant",
      "Relationship",
    ],
    mounts: [
      { prefix: "RQ", repo: "synthetic/research", ref: "main", entry: "questions/{id}/findings.md" },
      { prefix: "PRD", repo: "synthetic/product", ref: "main", entry: "prds/{id}/prd.md" },
      { prefix: "WK", repo: "synthetic/workshop", ref: "main", entry: "projects/{id}/project.yaml" },
      { prefix: "EV", repo: "synthetic/evals", ref: "main", entry: "tasks/{id}/README.md" },
      { prefix: "MKT", repo: "synthetic/marketing", ref: "main", entry: "campaigns/{id}/brief.md" },
    ],
  };
  fs.writeFileSync(
    path.join(SYNTHETIC_DIR, "onto.json"),
    JSON.stringify(onto, null, 2) + "\n",
    "utf8",
  );

  // Organizations (14)
  for (const org of ORGANIZATIONS) {
    const linkLines = org.links.map((l) => `- [[${l}]]`).join("\n");
    const mountLine = org.mounts?.length ? `\n## Mounted References\n\nTracked items: ${org.mounts.join(", ")}.\n` : "";
    const paperBlock = org.papers?.length ? `\n## Papers\n\n${org.papers.join("\n")}\n` : "";
    writeMarkdown(
      `Organization/${org.slug}.md`,
      `---
type: Organization
status: active
related:
  - "[[Index/organizations]]"
---

# ${org.name}

${org.summary}

## Connections

${linkLines}
${mountLine}${paperBlock}`,
    );
  }

  // People (26)
  for (let idx = 0; idx < PEOPLE.length; idx++) {
    const person = PEOPLE[idx];
    const safeInterests = person.interests.map((i) => {
      const s = i.replace(/^Interest\//, "");
      return INTEREST_SET.has(s) ? i : "Interest/knowledge-graphs";
    });
    const primaryInterest = safeInterests[0];
    const includeOrgFm = idx < 12;
    const fmOrgLine = includeOrgFm ? `organization: "[[${person.org}]]"\n` : "";
    writeMarkdown(
      `Person/${person.slug}.md`,
      `---
type: Person
role: "${person.role}"
${fmOrgLine}related:
  - "[[${primaryInterest}]]"
---

# ${person.name}

${person.name} serves as ${person.role}, collaborating with [[${person.org}]] on applied engineering, documentation standards, and reproducible evaluation workflows.

Primary technical focus spans ${titleCase(primaryInterest.replace(/^Interest\//, "")).toLowerCase()} and cross-team review cycles across the synthetic benchmark corpus.`,
    );
  }

  // Interests (20)
  for (let i = 0; i < INTERESTS.length; i++) {
    const slug = INTERESTS[i];
    const org = ORGANIZATIONS[i % ORGANIZATIONS.length];
    writeMarkdown(
      `Interest/${slug}.md`,
      `---
type: Interest
related:
  - "[[Index/interests]]"
---

# ${titleCase(slug)}

Domain topic covering methods, tooling, reproducible benchmarks, and technical literature for ${titleCase(slug).toLowerCase()}. Active collaboration with [[Organization/${org.slug}]] and ongoing review across the synthetic benchmark corpus to maintain consistent graph density and realistic document byte length.`,
    );
  }

  // Ideas (3)
  for (const idea of IDEAS) {
    writeMarkdown(
      `Idea/${idea.slug}.md`,
      `---
type: Idea
status: active
related:
  - "[[Index/ideas]]"
---

# ${idea.title}

${idea.body}`,
    );
  }

  // Opportunities (3)
  for (const opp of OPPORTUNITIES) {
    writeMarkdown(
      `Opportunity/${opp.slug}.md`,
      `---
type: Opportunity
status: open
related:
  - "[[Index/opportunities]]"
---

# ${opp.title}

${opp.body}`,
    );
  }

  // Hardware (1)
  for (const hw of HARDWARE) {
    writeMarkdown(
      `Hardware/${hw.slug}.md`,
      `---
type: Hardware
status: operational
related:
  - "[[Index/hardware]]"
---

# ${hw.title}

${hw.body}`,
    );
  }

  // Home (5)
  for (const home of HOMES) {
    writeMarkdown(
      `Home/${home.slug}.md`,
      `---
type: Home
related:
  - "[[Index/home]]"
---

# ${home.title}

${home.body}`,
    );
  }

  // Plant (5)
  for (const plant of PLANTS) {
    writeMarkdown(
      `Plant/${plant.slug}.md`,
      `---
type: Plant
related:
  - "[[Index/plants]]"
---

# ${plant.title}

${plant.body}`,
    );
  }

  // Relationships (31)
  for (let rIdx = 0; rIdx < RELATIONSHIPS.length; rIdx++) {
    const rel = RELATIONSHIPS[rIdx];
    const fmLines = ["---", "type: Relationship"];
    for (const [k, v] of Object.entries(rel.fm)) {
      if (k === "organization" && rIdx >= 9) continue;
      if (Array.isArray(v)) {
        fmLines.push(`${k}:`);
        for (const item of v) fmLines.push(`  - "${item}"`);
      } else {
        fmLines.push(`${k}: "${v}"`);
      }
    }
    fmLines.push("---");
    writeMarkdown(
      `Relationship/${rel.slug}.md`,
      `${fmLines.join("\n")}

# ${rel.title}

${rel.body}

Notes recorded for deterministic graph traversal, bounded multi-hop queries, and access-control benchmarking.`,
    );
  }

  // Index hubs (14)
  for (const hub of INDEX_HUBS) {
    const linksBlock = hub.links
      .filter((l) => !l.startsWith("Index/aerospace") && !l.startsWith("Index/telemetry") && !l.startsWith("Index/systems"))
      .map((l) => `- [[${l}]]`)
      .join("\n");
    const extra = hub.extraBody ? `\n## Tracked Mounts\n\n${hub.extraBody}\n` : "";
    writeMarkdown(
      `Index/${hub.slug}.md`,
      `---
type: Index
---

# ${hub.title}

Curated hub directory for the anonymized synthetic benchmark graph.

${linksBlock}
${extra}`,
    );
  }
}

function main() {
  const args = process.argv.slice(2);
  const srcIdx = args.indexOf("--source");
  const sourceDir =
    (srcIdx !== -1 && args[srcIdx + 1]) ||
    process.env.SOURCE_WIKI_DIR ||
    DEFAULT_SOURCE_WIKI;

  let realStats = null;
  if (fs.existsSync(sourceDir)) {
    realStats = measureWikiTopology(sourceDir, "real-wiki-anonymized");
  }

  generateSyntheticWiki();
  const syntheticStats = measureWikiTopology(SYNTHETIC_DIR, "synthetic/wiki");

  const statsReport = {
    schema_version: "1.0.0",
    privacy_guarantee:
      "Aggregate structural topology statistics only. Zero real entity names, file paths, or personal facts.",
    source_measured: Boolean(realStats),
    real_wiki: realStats,
    synthetic_wiki: syntheticStats,
    delta: realStats
      ? {
          node_count_diff: syntheticStats.node_count - realStats.node_count,
          edge_count_diff: syntheticStats.edge_count - realStats.edge_count,
          markdown_file_count_diff:
            syntheticStats.markdown_file_count - realStats.markdown_file_count,
          hub_node_count_diff:
            syntheticStats.hub_node_count - realStats.hub_node_count,
          median_doc_bytes_diff:
            syntheticStats.median_doc_bytes - realStats.median_doc_bytes,
          avg_wikilinks_per_doc_diff: Number(
            (
              syntheticStats.avg_wikilinks_per_doc -
              realStats.avg_wikilinks_per_doc
            ).toFixed(2),
          ),
        }
      : null,
  };

  fs.mkdirSync(path.dirname(STATS_PATH), { recursive: true });
  fs.writeFileSync(STATS_PATH, JSON.stringify(statsReport, null, 2) + "\n", "utf8");

  console.log(`Generated anonymized synthetic wiki at ${path.relative(ROOT, SYNTHETIC_DIR)}`);
  console.log(
    `Synthetic topology: ${syntheticStats.node_count} nodes, ${syntheticStats.edge_count} edges, ${syntheticStats.markdown_file_count} files, ${syntheticStats.hub_node_count} Index hubs, median ${syntheticStats.median_doc_bytes} bytes, ${syntheticStats.avg_wikilinks_per_doc} wikilinks/doc`,
  );
  if (realStats) {
    console.log(
      `Real wiki topology: ${realStats.node_count} nodes, ${realStats.edge_count} edges, ${realStats.markdown_file_count} files, ${realStats.hub_node_count} Index hubs, median ${realStats.median_doc_bytes} bytes, ${realStats.avg_wikilinks_per_doc} wikilinks/doc`,
    );
  }
  console.log(`Wrote stats comparison to ${path.relative(ROOT, STATS_PATH)}`);
}

main();
