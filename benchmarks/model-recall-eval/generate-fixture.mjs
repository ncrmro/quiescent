#!/usr/bin/env node
/**
 * Generates a 100% synthetic, zero-PII 120-node wiki fixture under ./fixture-wiki/
 * and the 8-question ground-truth eval suite under ./questions.json.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanWiki, searchGraph, queryGraph } from "../../packages/graph/src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, "fixture-wiki");
const QUESTIONS_PATH = path.join(__dirname, "questions.json");

function writeMd(relPath, content) {
  const full = path.join(FIXTURE_DIR, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content.trim() + "\n", "utf8");
}

// Clean existing fixture
fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
fs.mkdirSync(FIXTURE_DIR, { recursive: true });

// 1. onto.json with mounts (RQ, PRD, WK)
fs.writeFileSync(
  path.join(FIXTURE_DIR, "onto.json"),
  JSON.stringify(
    {
      root: "Person:alex-rivera",
      mounts: [
        { prefix: "RQ", repo: "synthetic/research", ref: "main", entry: "RQ/{id}.md" },
        { prefix: "PRD", repo: "synthetic/product", ref: "main", entry: "PRD/{id}.md" },
        { prefix: "WK", repo: "synthetic/workshop", ref: "main", entry: "WK/{id}.md" },
      ],
    },
    null,
    2
  ) + "\n",
  "utf8"
);

// --- 28 Synthetic People (zero PII, purely fictional) ---
const people = [
  ["alex-rivera", "Alex Rivera", "Systems Architect", "Austin", "Maintains the synthetic engineering knowledge graph and coordinates quarterly architecture reviews across aerospace and embedded systems teams."],
  ["maya-lin", "Maya Lin", "Bioinstrumentation Lead", "Seattle", "Designs microgravity cell culture chambers and closed-loop telemetry payloads for orbital biology experiments."],
  ["david-okafor", "David Okafor", "Computational Biologist", "Boston", "Builds statistical models of radiation-induced transcription shifts in low-Earth-orbit yeast and algae strains."],
  ["clara-dubois", "Clara Dubois", "Flight Surgeon Advisor", "Lyon", "Advises on astronaut circadian rhythms, hydration protocols, and cellular oxidative stress countermeasures."],
  ["kenji-takahashi", "Kenji Takahashi", "Guidance & Simulation Engineer", "Tokyo", "Specializes in 6-DOF atmospheric entry dynamics, parachute canopy inflation modeling, and Monte Carlo dispersion analysis."],
  ["sofia-lindholm", "Sofia Lindholm", "Chief Hardware Architect", "Gothenburg", "Co-founded Northstar Robotics to build long-endurance autonomous marine gliders and subsea acoustic relays."],
  ["priya-nair", "Priya Nair", "Distributed Systems Staff Engineer", "Toronto", "Leads local-first conflict-free graph replication, compact binary serialization, and sub-15ms client sync engines."],
  ["jonas-meyer", "Jonas Meyer", "Cryogenic Propulsion Engineer", "Munich", "Develops high-cycle liquid oxygen check valves, bellows seals, and cold-soak test benches."],
  ["elena-morales", "Elena Morales", "Optical Instrumentation Engineer", "Denver", "Calibrates multispectral plant-health spectrometers and LED photoperiod controllers for controlled-environment agriculture."],
  ["marcus-reed", "Marcus Reed", "RF Mesh Engineer", "Portland", "Designs low-power sub-GHz telemetry transceivers and directional antenna arrays for remote weather buoys."],
  ["hana-sato", "Hana Sato", "Materials Scientist", "Osaka", "Evaluates nickel superalloy fatigue curves under rapid thermal cycling from 77 K to 320 K."],
  ["lucas-silva", "Lucas Silva", "Embedded Rust Developer", "Curitiba", "Writes deterministic real-time firmware for STM32 and RISC-V flight controllers."],
  ["amara-mensah", "Amara Mensah", "Nutritional Biochemist", "Accra", "Studies anthocyanin degradation kinetics and polyphenol absorption in cold-blended fruit matrices."],
  ["tobias-weber", "Tobias Weber", "Thermal Systems Engineer", "Zurich", "Models multi-layer insulation blankets and heat-pipe radiators for CubeSat buses."],
  ["nadia-petrova", "Nadia Petrova", "Acoustic Signal Analyst", "Prague", "Processes passive hydrophone arrays to classify autonomous underwater vehicle signatures."],
  ["omar-hassan", "Omar Hassan", "Power Electronics Engineer", "Cairo", "Designs GaN DC-DC converters and MPPT solar charge regulators for off-grid sensor nodes."],
  ["chloe-bennett", "Chloe Bennett", "UX Research Lead", "Vancouver", "Studies information scent and progressive disclosure in local-first knowledge workspaces."],
  ["mateo-castro", "Mateo Castro", "Structural Dynamics Analyst", "Madrid", "Runs finite-element modal vibration checks on composite fairing mounts and payload adapters."],
  ["ingrid-solberg", "Ingrid Solberg", "Marine Autonomy Scientist", "Oslo", "Develops buoyancy-engine path planners for trans-oceanic glider fleets."],
  ["ravi-patel", "Ravi Patel", "Verification Engineer", "Bengaluru", "Maintains hardware-in-the-loop regression suites and deterministic fault-injection harnesses."],
  ["tessa-vogel", "Tessa Vogel", "Botanical Systems Designer", "Utrecht", "Optimizes hydroponic nutrient dosing and root-zone dissolved oxygen in modular greenhouse rigs."],
  ["daniel-cho", "Daniel Cho", "Compiler Engineer", "Seoul", "Works on WebAssembly SIMD kernels for in-browser vector search and graph layout."],
  ["fatima-al-mansoor", "Fatima Al-Mansoor", "Battery Chemist", "Abu Dhabi", "Tests silicon-anode cycle life and low-temperature electrolyte conductivity for stratospheric balloons."],
  ["benjamin-grant", "Benjamin Grant", "Field Operations Coordinator", "Halifax", "Manages maritime recovery vessels, range safety clearances, and telemetry ground stations."],
  ["linnea-berg", "Linnea Berg", "Data Visualization Designer", "Stockholm", "Creates high-contrast 2D force-directed graph layouts and timeline inspection views."],
  ["gabriel-costa", "Gabriel Costa", "Control Theory Researcher", "Lisbon", "Designs model-predictive attitude controllers for reaction-wheel microsatellites."],
  ["mei-wu", "Mei Wu", "Firmware Security Auditor", "Taipei", "Audits secure boot chains, signed over-the-air updates, and hardware root-of-trust modules."],
  ["samuel-brooks", "Samuel Brooks", "Technical Writer", "Chicago", "Maintains engineering onboarding handbooks, postmortem templates, and API reference guides."],
];

for (const [slug, name, role, city, bio] of people) {
  writeMd(
    `Person/${slug}.md`,
    `---
role: "${role}"
city: "${city}"
---
# ${name}

${bio}

## Working Group Profile
Maintains technical documentation, peer review notes, and quarterly milestone logs in the synthetic knowledge graph. Coordinates with partner labs on verification checklists, reproducible test fixtures, and design reviews.
`
  );
}

// --- 14 Synthetic Organizations ---
const orgs = [
  ["helion-aerospace", "Helion Aerospace Lab", "Pasadena", "Aerospace research group developing reusable atmospheric entry capsules and precision parafoil recovery systems."],
  ["solaris-biolabs", "Solaris BioLabs", "Seattle", "Life-sciences laboratory specializing in microgravity cell biology, orbital bioreactors, and radiation countermeasures."],
  ["northstar-robotics", "Northstar Robotics", "Gothenburg", "Autonomous marine robotics company building long-endurance subsea gliders and oceanographic telemetry relays."],
  ["meridian-institute", "Meridian Institute", "Zurich", "Independent European research institute focused on resilient mesh telemetry, time-synchronized sensor networks, and alpine relay stations."],
  ["aurora-agritech", "Aurora AgriTech", "Utrecht", "Controlled-environment agriculture collective engineering modular hydroponic greenhouse rigs and optical crop diagnostics."],
  ["cobalt-propulsion", "Cobalt Propulsion Works", "Munich", "Precision fluid-handling workshop manufacturing cryogenic valves, regulators, and pressure transducers."],
  ["veridian-nutrition", "Veridian Nutrition Lab", "Accra", "Food-science research group measuring micronutrient stability, antioxidant kinetics, and cold-chain preservation."],
  ["lattice-systems", "Lattice Systems", "Toronto", "Local-first software engineering studio building offline-capable ontology graphs and peer-to-peer sync protocols."],
  ["pelagic-dynamics", "Pelagic Dynamics", "Oslo", "Maritime engineering consultancy running coastal buoy arrays and acoustic localization ranges."],
  ["stratos-energy", "Stratos Energy", "Abu Dhabi", "High-altitude energy storage laboratory developing cold-tolerant lithium cells for stratospheric platforms."],
  ["kestrel-avionics", "Kestrel Avionics", "Denver", "Flight-computer manufacturer specializing in radiation-tolerant RISC-V avionics modules."],
  ["baltic-photonics", "Baltic Photonics", "Stockholm", "Optical sensor manufacturer producing compact grating spectrometers and narrowband calibration lamps."],
  ["monolith-foundry", "Monolith Foundry", "Osaka", "Metallurgical testing lab providing cryogenic tensile testing and scanning electron fractography."],
  ["harbor-range", "Harbor Range Operations", "Halifax", "Coastal launch and marine recovery logistics provider supporting uncrewed flight campaigns."],
];

for (const [slug, name, city, desc] of orgs) {
  writeMd(
    `Organization/${slug}.md`,
    `---
city: "${city}"
---
# ${name}

${desc} Headquartered in ${city}.
`
  );
}

// --- 10 Synthetic Relationships (including founder shortcut for Q4) ---
const relationships = [
  ["sofia-lindholm-northstar-robotics", "founder", "Chief Hardware Architect", "sofia-lindholm", "northstar-robotics", "Sofia Lindholm co-founded Northstar Robotics and serves as Chief Hardware Architect leading glider hull and actuator engineering."],
  ["kenji-takahashi-helion-aerospace", "advisor", "Principal Recovery Advisor", "kenji-takahashi", "helion-aerospace", "Kenji Takahashi advises Helion Aerospace Lab on atmospheric entry simulation tools and parachute dispersion modeling."],
  ["maya-lin-solaris-biolabs", "founder", "Director of Bioinstrumentation", "maya-lin", "solaris-biolabs", "Maya Lin co-founded Solaris BioLabs to build compact orbital cell-culture payloads."],
  ["priya-nair-lattice-systems", "founder", "Principal Sync Architect", "priya-nair", "lattice-systems", "Priya Nair co-founded Lattice Systems and leads the local-first graph synchronization roadmap."],
  ["jonas-meyer-cobalt-propulsion", "founder", "Lead Valve Engineer", "jonas-meyer", "cobalt-propulsion", "Jonas Meyer founded Cobalt Propulsion Works to manufacture cryogenic check valves and cold-soak manifolds."],
  ["elena-morales-aurora-agritech", "advisor", "Optical Calibration Lead", "elena-morales", "aurora-agritech", "Elena Morales oversees optical spectrometer calibration for Aurora AgriTech greenhouse rigs."],
  ["amara-mensah-veridian-nutrition", "founder", "Lead Biochemist", "amara-mensah", "veridian-nutrition", "Amara Mensah directs polyphenol and antioxidant smoothie stability studies at Veridian Nutrition Lab."],
  ["tobias-weber-meridian-institute", "advisor", "Fellow in Telemetry Systems", "tobias-weber", "meridian-institute", "Tobias Weber coordinates thermal and RF payload integration at Meridian Institute."],
  ["ingrid-solberg-pelagic-dynamics", "founder", "Chief Autonomy Scientist", "ingrid-solberg", "pelagic-dynamics", "Ingrid Solberg leads autonomous buoy path planning at Pelagic Dynamics."],
  ["fatima-al-mansoor-stratos-energy", "founder", "Chief Battery Scientist", "fatima-al-mansoor", "stratos-energy", "Fatima Al-Mansoor leads low-temperature cell chemistry research at Stratos Energy."],
];

for (const [slug, kind, role, personSlug, orgSlug, body] of relationships) {
  writeMd(
    `Relationship/${slug}.md`,
    `---
kind: "${kind}"
role: "${role}"
person: "[[Person/${personSlug}]]"
organization: "[[Organization/${orgSlug}]]"
---
# ${slug.replace(/-/g, " ")}

${body}
`
  );
}

// --- 18 Synthetic Events (including Q2 and Q6) ---
const events = [
  ["2026-01-12-winter-avionics-briefing", "2026-01-12", "kestrel-avionics", ["lucas-silva", "ravi-patel"], "Reviewed watchdog timer failover tests for RISC-V flight boards and finalized deterministic boot timings."],
  ["2026-01-24-subsea-acoustic-trial", "2026-01-24", "pelagic-dynamics", ["ingrid-solberg", "nadia-petrova"], "Conducted coastal hydrophone baseline calibration across three anchored telemetry buoys."],
  ["2026-02-04-cryo-seal-inspection", "2026-02-04", "cobalt-propulsion", ["jonas-meyer", "hana-sato"], "Inspected PTFE and metallic bellows wear patterns after 500 liquid-nitrogen thermal cycles."],
  ["2026-02-19-orbital-biology-lecture", "2026-02-19", "solaris-biolabs", ["maya-lin", "david-okafor", "clara-dubois"], "Quarterly orbital biology lecture covering microgravity transcription drift, fluid shear inside microfluidic chambers, and radiation shielding protocols."],
  ["2026-02-27-glider-hull-review", "2026-02-27", "northstar-robotics", ["sofia-lindholm", "mateo-castro"], "Evaluated carbon-fiber pressure hull buckling margins for 1,200-meter autonomous dives."],
  ["2026-03-06-nutrition-assay-workshop", "2026-03-06", "veridian-nutrition", ["amara-mensah", "clara-dubois"], "Compared HPLC anthocyanin extraction curves across chilled berry blends and lyophilized powders."],
  ["2026-03-14-graph-schema-sprint", "2026-03-14", "lattice-systems", ["priya-nair", "alex-rivera", "daniel-cho"], "Benchmarked canonical JSON serialization and hybrid BM25+vector search latencies on 10,000-node synthetic graphs."],
  ["2026-03-22-photonics-calibration-day", "2026-03-22", "baltic-photonics", ["elena-morales", "tessa-vogel"], "Verified narrowband mercury-argon reference lines for agricultural reflectance sensors."],
  ["2026-04-02-stratospheric-battery-test", "2026-04-02", "stratos-energy", ["fatima-al-mansoor", "omar-hassan"], "Measured -40 C discharge curves for silicon-anode pouch cells under pulsed RF transmission loads."],
  ["2026-04-11-mesh-telemetry-summit", "2026-04-11", "meridian-institute", ["marcus-reed", "tobias-weber", "benjamin-grant"], "Annual mesh telemetry summit focused on multi-hop sub-GHz packet scheduling, time-slotted alpine relays, and maritime ground-station handoffs."],
  ["2026-04-19-recovery-drop-debrief", "2026-04-19", "helion-aerospace", ["kenji-takahashi", "benjamin-grant"], "Reviewed high-altitude parafoil release telemetry and wind-shear compensation gains."],
  ["2026-05-03-ui-quietness-critique", "2026-05-03", "lattice-systems", ["chloe-bennett", "linnea-berg"], "Conducted progressive disclosure audit for local-first graph explorer sidebars and keyboard navigation."],
  ["2026-05-15-firmware-security-drill", "2026-05-15", "kestrel-avionics", ["mei-wu", "lucas-silva"], "Simulated signed bootloader rollback attacks and verified hardware fuse enforcement."],
  ["2026-05-28-greenhouse-photoperiod-sync", "2026-05-28", "aurora-agritech", ["tessa-vogel", "elena-morales"], "Tuned red/far-red LED duty cycles for leafy greens inside modular hydroponic bays."],
  ["2026-06-09-metallurgy-fatigue-colloquium", "2026-06-09", "monolith-foundry", ["hana-sato", "mateo-castro"], "Presented fractography micrographs comparing forged and additive-manufactured nickel alloys."],
  ["2026-06-18-maritime-recovery-rehearsal", "2026-06-18", "harbor-range", ["benjamin-grant", "ingrid-solberg"], "Practiced beacon acquisition and crane hoist recovery in 2-meter Atlantic swell."],
  ["2026-06-29-attitude-control-seminar", "2026-06-29", "helion-aerospace", ["gabriel-costa", "kenji-takahashi"], "Discussed reaction-wheel desaturation schedules during low-altitude aerobraking passes."],
  ["2026-07-08-docs-architecture-retro", "2026-07-08", "lattice-systems", ["samuel-brooks", "alex-rivera"], "Standardized wiki frontmatter conventions and mounted repository reference prefixes."],
];

for (const [slug, date, hostOrg, attendees, body] of events) {
  const personList = attendees.map((p) => `  - "[[Person/${p}]]"`).join("\n");
  writeMd(
    `Event/${slug}.md`,
    `---
date: "${date}"
host: "[[Organization/${hostOrg}]]"
person:
${personList}
---
# ${slug.replace(/-/g, " ")}

${body}

## Session Logistics & Archive Summary
Recorded in the synthetic engineering wiki archive for quarterly review tracking. Action items, slide references, and follow-up telemetry checklists were circulated to the host working group and linked to the corresponding project topics for long-term traceability across engineering teams.
`
  );
}

// --- 16 Synthetic Topics (including mounted RQ-0041..0046, PRD-0011..0014, WK-0005..0007, and 3 Papers) ---
const topics = [
  [
    "spacecraft-recovery",
    "Spacecraft Recovery",
    `Precision atmospheric entry, parafoil guidance, and marine recovery workflows for reusable capsules.

- **Helion 2026 Recovery Paper** (\`helion/helion-2026-recovery\`, https://example.org/papers/helion-2026-recovery) — Entry dispersion and canopy inflation study referencing [[Note/simcore-benchmark-memo]] and [[Person/kenji-takahashi]].
- [RQ-0041](https://example.org/research/RQ-0041) — Wind-shear gust rejection during autonomous parafoil final approach.`,
  ],
  [
    "orbital-biology",
    "Orbital Biology",
    `Microgravity cell culture instrumentation, radiation dosimetry, and biological telemetry in low-Earth orbit.

- **Orbital Transcriptomics Paper** (\`solaris/orbital-transcriptomics-2026\`, https://example.org/papers/orbital-transcriptomics) — Longitudinal yeast gene-expression dataset led by [[Person/david-okafor]] and [[Person/maya-lin]].
- [RQ-0042](https://example.org/research/RQ-0042) — Fluid shear thresholds for microgravity endothelial cell cultures.
- See [[Event/2026-02-19-orbital-biology-lecture]].`,
  ],
  [
    "antioxidant-nutrition",
    "Antioxidant Nutrition",
    `Biochemical stability of polyphenols, anthocyanins, and vitamin C in cold-processed whole-food beverages.

- [RQ-0043](https://example.org/research/RQ-0043) — Polyphenol bioavailability in daily antioxidant smoothies and berry blends.
- Research coordinated by [[Person/amara-mensah]] at [[Organization/veridian-nutrition]] with field notes in [[Note/polyphenol-blending-protocol]].`,
  ],
  [
    "cryogenic-valves",
    "Cryogenic Valves",
    `High-cycle fluid-control components rated for liquid oxygen and liquid methane propellant feedlines.

- [WK-0006](https://example.org/workshop/WK-0006) — Cryogenic check valve machining and cold-soak qualification assembly.
- Detailed alloy selection recorded in [[Note/valve-seat-metallurgy]] by [[Person/jonas-meyer]] and [[Person/hana-sato]].`,
  ],
  [
    "local-first-graphs",
    "Local-First Graphs",
    `Deterministic Markdown-backed ontology graphs with canonical JSON Schema validation and hybrid BM25/vector retrieval.

- [PRD-0013](https://example.org/product/PRD-0013) — Sub-15ms offline graph sync target and incremental delta indexing.
- Ownership and protocol notes tracked in [[Note/sync-protocol-ownership]] and [[Organization/lattice-systems]].`,
  ],
  [
    "aurora-greenhouse-rig",
    "Aurora Greenhouse Rig",
    `Modular hydroponic plant-growth bay with closed-loop nutrient dosing and optical leaf-reflectance monitoring.

- [WK-0005](https://example.org/workshop/WK-0005) — Modular greenhouse bay frame and irrigation manifold build.
- Optical sensor calibration requirements documented in [[Note/spectrometer-calibration-log]] by [[Person/elena-morales]].`,
  ],
  [
    "marine-glider-autonomy",
    "Marine Glider Autonomy",
    `Buoyancy-driven autonomous underwater gliders capable of multi-month ocean-basin transects.

- **Subsea Glider Endurance Paper** (\`northstar/subsea-endurance-2026\`, https://example.org/papers/subsea-endurance) — Hull drag reduction and acoustic modem scheduling with [[Person/sofia-lindholm]].
- [PRD-0011](https://example.org/product/PRD-0011) — Autonomous buoy-to-glider acoustic handoff specification.`,
  ],
  [
    "mesh-telemetry-networks",
    "Mesh Telemetry Networks",
    `Low-power sub-GHz multi-hop sensor meshes operating across alpine and coastal relay stations.

- [PRD-0012](https://example.org/product/PRD-0012) — Time-slotted sub-GHz relay frame format and duty-cycle budget.
- See [[Event/2026-04-11-mesh-telemetry-summit]] and [[Note/alpine-relay-link-budget]].`,
  ],
  [
    "stratospheric-energy-storage",
    "Stratospheric Energy Storage",
    `Cold-tolerant electrochemical cells and thermal enclosures for high-altitude long-endurance balloons.

- [RQ-0044](https://example.org/research/RQ-0044) — Silicon-anode impedance growth below -35 C under pulsed loads.
- Maintained with [[Person/fatima-al-mansoor]] at [[Organization/stratos-energy]].`,
  ],
  [
    "risc-v-flight-avionics",
    "RISC-V Flight Avionics",
    `Radiation-tolerant embedded flight controllers running deterministic Rust firmware.

- [PRD-0014](https://example.org/product/PRD-0014) — Dual-lockstep watchdog failover and signed OTA telemetry partition.
- See [[Note/lockstep-boot-timing]] and [[Organization/kestrel-avionics]].`,
  ],
  [
    "hydrophone-classification",
    "Hydrophone Classification",
    `Passive underwater acoustic signal processing for marine autonomy and environmental monitoring.

- [RQ-0045](https://example.org/research/RQ-0045) — Low-SNR spectral beamforming for glider propulsion noise.
- Led by [[Person/nadia-petrova]] at [[Organization/pelagic-dynamics]].`,
  ],
  [
    "cubesat-thermal-blankets",
    "CubeSat Thermal Blankets",
    `Multi-layer insulation layups and variable-conductance heat pipes for 6U and 12U spacecraft buses.

- [WK-0007](https://example.org/workshop/WK-0007) — Aluminized Kapton MLI blanket fixture and vacuum chamber test rig.
- Notes in [[Note/mli-outgassing-checklist]] by [[Person/tobias-weber]].`,
  ],
  [
    "wasm-vector-indexing",
    "WASM Vector Indexing",
    `In-browser SIMD vector distance kernels and hybrid lexical-semantic ranking pipelines.

- [RQ-0046](https://example.org/research/RQ-0046) — Quantized int8 cosine similarity throughput in WebAssembly SIMD.
- Notes in [[Note/wasm-simd-benchmarks]] by [[Person/daniel-cho]].`,
  ],
  [
    "progressive-disclosure-ui",
    "Progressive Disclosure UI",
    `Anti-clutter interface architecture separating calm spatial canvases from on-demand inspector drawers.

- See [[Note/inspector-chrome-budget]] by [[Person/chloe-bennett]] and [[Person/linnea-berg]].`,
  ],
  [
    "reaction-wheel-control",
    "Reaction Wheel Control",
    `Model-predictive attitude control and magnetic torquer momentum dumping for microsatellites.

- See [[Note/momentum-dump-schedule]] by [[Person/gabriel-costa]].`,
  ],
  [
    "secure-bootloader-design",
    "Secure Bootloader Design",
    `Hardware root-of-trust verification, Ed25519 image signing, and anti-rollback fuse management.

- See [[Note/ed25519-boot-chain]] by [[Person/mei-wu]].`,
  ],
];

for (const [slug, title, body] of topics) {
  writeMd(
    `Topic/${slug}.md`,
    `# ${title}

${body}
`
  );
}

// --- 18 Synthetic Notes (including Q1, Q5, Q7, Q8 needles) ---
const notes = [
  [
    "simcore-benchmark-memo",
    "SimCore Benchmark Memo",
    "kenji-takahashi",
    "spacecraft-recovery",
    `Evaluated three 6-DOF atmospheric trajectory solvers for the \`helion-2026-recovery\` paper. Kenji Takahashi recommended the simulation engine \`SimCore\` for the \`helion-2026-recovery\` paper because its adaptive Runge-Kutta integrator cut 10,000-run Monte Carlo parachute dispersion runtime by 4.2x while matching flight drop data within 1.8 meters.`,
  ],
  [
    "valve-seat-metallurgy",
    "Valve Seat Metallurgy",
    "jonas-meyer",
    "cryogenic-valves",
    `Cold-soak qualification report for the cryogenic check valve built under Workshop project WK-0006. After testing 316L stainless steel and Ti-6Al-4V, the team selected alloy **Inconel 718** for the cryogenic check valve body and poppet seat in WK-0006 due to zero galling across 1,000 liquid-oxygen cycles.`,
  ],
  [
    "sync-protocol-ownership",
    "Sync Protocol Ownership",
    "priya-nair",
    "local-first-graphs",
    `Engineering ownership assignment for local-first graph replication. Priya Nair owns PRD-0013, which specifies the sub-15ms offline graph sync target using incremental Merkle-tree edge diffs and deterministic canonical JSON checkpoints.`,
  ],
  [
    "spectrometer-calibration-log",
    "Spectrometer Calibration Log",
    "elena-morales",
    "aurora-greenhouse-rig",
    `Calibration procedure for the Aurora greenhouse rig optical canopy monitor. The rig specifies the **SpectraLite-420** optical sensor model (manufactured by [[Organization/baltic-photonics]]) with a mandatory **14-day** calibration interval against a dual-band reference tile to keep NDVI drift under 0.4%.`,
  ],
  [
    "polyphenol-blending-protocol",
    "Polyphenol Blending Protocol",
    "amara-mensah",
    "antioxidant-nutrition",
    `Standardized vacuum-blending protocol for RQ-0043 antioxidant smoothie trials. Keeping shear time under 45 seconds at 4 C preserves 92% of monomeric anthocyanins compared to open-air high-speed blenders.`,
  ],
  [
    "alpine-relay-link-budget",
    "Alpine Relay Link Budget",
    "marcus-reed",
    "mesh-telemetry-networks",
    `Calculated 14.5 dB fade margin at 868 MHz across a 22 km mountain-ridge hop using 6 dBi collinear antennas and SF9 LoRa modulation.`,
  ],
  [
    "lockstep-boot-timing",
    "Lockstep Boot Timing",
    "lucas-silva",
    "risc-v-flight-avionics",
    `Measured cold-boot to attitude-control loop entry at 38 ms on the Kestrel RV32IMAC dual-core flight board with CRC32 flash scrubbing enabled.`,
  ],
  [
    "mli-outgassing-checklist",
    "MLI Outgassing Checklist",
    "tobias-weber",
    "cubesat-thermal-blankets",
    `Bakeout schedule for WK-0007 thermal blankets: 72 hours at 85 C under 1e-5 Torr vacuum prior to optical payload integration.`,
  ],
  [
    "wasm-simd-benchmarks",
    "WASM SIMD Benchmarks",
    "daniel-cho",
    "wasm-vector-indexing",
    `Benchmarking int8 dot-product kernels under RQ-0046 achieved 1.9M 384-d vector comparisons per second on a single browser worker thread.`,
  ],
  [
    "inspector-chrome-budget",
    "Inspector Chrome Budget",
    "chloe-bennett",
    "progressive-disclosure-ui",
    `Layer 0 workspace canvas stays under 4 persistent controls; metadata editors and provenance diffs open strictly on demand in Layer 1 drawers.`,
  ],
  [
    "momentum-dump-schedule",
    "Momentum Dump Schedule",
    "gabriel-costa",
    "reaction-wheel-control",
    `Scheduled magnetorquer desaturation windows at high-latitude geomagnetic crossings to keep reaction wheel speeds below 2,400 RPM.`,
  ],
  [
    "ed25519-boot-chain",
    "Ed25519 Boot Chain",
    "mei-wu",
    "secure-bootloader-design",
    `Verified constant-time Ed25519 signature checks in ROM stage-0 with monotonic counter fuses preventing downgrade attacks.`,
  ],
  [
    "hydroponic-dosing-curve",
    "Hydroponic Dosing Curve",
    "tessa-vogel",
    "aurora-greenhouse-rig",
    `Maintained electrical conductivity at 1.6 mS/cm and pH 5.9 across vegetative lettuce bays using peristaltic micro-dosing pumps.`,
  ],
  [
    "glider-ballast-trim",
    "Glider Ballast Trim",
    "sofia-lindholm",
    "marine-glider-autonomy",
    `Trimmed syntactic foam buoyancy blocks to within 12 grams neutral mass in 35 PSU seawater before sea trials.`,
  ],
  [
    "cold-electrolyte-screening",
    "Cold Electrolyte Screening",
    "fatima-al-mansoor",
    "stratospheric-energy-storage",
    `Methyl-propionate co-solvent blends retained 78% nominal capacity at -40 C during 0.5C pulsed discharge tests.`,
  ],
  [
    "acoustic-beacon-recovery",
    "Acoustic Beacon Recovery",
    "benjamin-grant",
    "spacecraft-recovery",
    `Dual-frequency 37.5 kHz pinger and Iridium SBD splashdown beacon confirmed 4.1 nautical mile acquisition range in sea state 3.`,
  ],
  [
    "hil-fault-injection-matrix",
    "HIL Fault Injection Matrix",
    "ravi-patel",
    "risc-v-flight-avionics",
    `Automated 48 sensor-dropout and bus-contention test cases executed nightly against Kestrel avionics engineering units.`,
  ],
  [
    "graph-onboarding-guide",
    "Graph Onboarding Guide",
    "samuel-brooks",
    "local-first-graphs",
    `Explains PascalCase entity folders, frontmatter wikilink typing, and mounted repository reference conventions for new contributors.`,
  ],
];

for (const [slug, title, personSlug, topicSlug, body] of notes) {
  writeMd(
    `Note/${slug}.md`,
    `---
person: "[[Person/${personSlug}]]"
topic: "[[Topic/${topicSlug}]]"
---
# ${title}

${body}
`
  );
}

// --- 8 Ground-Truth Multi-Hop / Needle-in-a-Haystack Questions ---
const questions = [
  {
    id: "Q1",
    category: "multi-hop-paper-recommender",
    question: "Who recommended the simulation engine SimCore for the helion-2026-recovery paper?",
    expectedGroups: [["kenji"], ["takahashi"]],
    groundTruth: "Kenji Takahashi",
  },
  {
    id: "Q2",
    category: "event-multi-entity-attendance",
    question: "Which 3 people attended the 2026-02-19 orbital biology lecture?",
    expectedGroups: [["maya", "lin"], ["david", "okafor"], ["clara", "dubois"]],
    groundTruth: "Maya Lin, David Okafor, and Clara Dubois",
  },
  {
    id: "Q3",
    category: "mounted-rq-needle",
    question: "Which RQ code tracks antioxidant smoothies research?",
    expectedGroups: [["rq-0043"]],
    groundTruth: "RQ-0043",
  },
  {
    id: "Q4",
    category: "multi-hop-founder-role",
    question: "Who is the co-founder of Northstar Robotics and what is their role?",
    expectedGroups: [["sofia"], ["lindholm"], ["chief hardware architect"]],
    groundTruth: "Sofia Lindholm (Chief Hardware Architect)",
  },
  {
    id: "Q5",
    category: "multi-hop-workshop-alloy",
    question: "Which alloy and Workshop project code (WK) are used for the cryogenic check valve?",
    expectedGroups: [["inconel"], ["718"], ["wk-0006"]],
    groundTruth: "Inconel 718 and WK-0006",
  },
  {
    id: "Q6",
    category: "two-hop-event-org-city",
    question: "Which organization hosted the 2026-04-11 mesh telemetry summit, and in which city is that organization headquartered?",
    expectedGroups: [["meridian"], ["zurich"]],
    groundTruth: "Meridian Institute, headquartered in Zurich",
  },
  {
    id: "Q7",
    category: "multi-hop-prd-owner",
    question: "Which PRD code specifies the sub-15ms offline graph sync target, and who owns it?",
    expectedGroups: [["prd-0013"], ["priya"], ["nair"]],
    groundTruth: "PRD-0013, owned by Priya Nair",
  },
  {
    id: "Q8",
    category: "multi-hop-sensor-calibration",
    question: "What optical sensor model and calibration interval are specified for the Aurora greenhouse rig?",
    expectedGroups: [["spectralite-420", "spectralite 420"], ["14-day", "14 day", "14 days"]],
    groundTruth: "SpectraLite-420 with a 14-day calibration interval",
  },
];

fs.writeFileSync(QUESTIONS_PATH, JSON.stringify(questions, null, 2) + "\n", "utf8");

// Validate graph node count & retrieval coverage
const graph = scanWiki(FIXTURE_DIR, { repoName: "synthetic/wiki" });
console.log(`Generated fixture-wiki: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);

const typeCounts = {};
for (const n of graph.nodes) typeCounts[n.type] = (typeCounts[n.type] || 0) + 1;
console.log("Node counts by type:", typeCounts);

// Verify Arm B retrieval covers every single question's ground-truth tokens
let allCovered = true;
for (const q of questions) {
  const searchRes = await searchGraph(graph, q.question, { mode: "hybrid", limit: 5 });
  const nodeMap = new Map();
  const edgeMap = new Map();
  for (const hit of searchRes.results) {
    const sub = queryGraph(graph, hit.id, { hops: 2, limit: 15 });
    for (const n of sub.nodes) nodeMap.set(n.id, n);
    for (const e of sub.edges) edgeMap.set(e.id, e);
  }
  const compact = JSON.stringify({
    top_hits: searchRes.results.map((r) => ({ id: r.id, label: r.label, score: r.score })),
    nodes: [...nodeMap.values()].map((n) => ({
      id: n.id,
      type: n.type,
      label: n.label,
      properties: n.properties,
      text: n.text,
    })),
    edges: [...edgeMap.values()].map((e) => ({
      from: e.from,
      type: e.type,
      to: e.to,
      properties: e.properties,
    })),
  });
  const lower = compact.toLowerCase();
  const missing = q.expectedGroups.filter((alts) => !alts.some((tok) => lower.includes(tok)));
  console.log(
    `${q.id}: top1=${searchRes.results[0]?.id} | subNodes=${nodeMap.size} | payload=${compact.length} chars | missing=${missing.length ? JSON.stringify(missing) : "NONE"}`
  );
  if (missing.length) allCovered = false;
}

if (!allCovered) {
  console.error("ERROR: Not all questions were covered by Arm B retrieval!");
  process.exit(1);
}
