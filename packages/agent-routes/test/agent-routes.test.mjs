import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CANONICAL_ID_RE,
  buildAgentIndex,
  buildIndexMap,
  renderLlmsTxt,
} from "../src/core.mjs";
import {
  createAstroMdRoute,
  createAstroNegotiatedRoute,
} from "../src/astro-md-route.mjs";
import {
  createAstroIndexRoute,
  createAstroLlmsTxtRoute,
} from "../src/astro-index-route.mjs";
import {
  createNextIndexRoute,
  createNextLlmsTxtRoute,
  createNextWikiRoute,
} from "../src/nextjs-route.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_WIKI_DIR = path.resolve(__dirname, "../../../benchmarks/synthetic-wiki");
const WIKI_DIR = "/home/ncrmro/repos/ncrmro/wiki";
const HAS_REAL_WIKI = fs.existsSync(WIKI_DIR);
const VALID_TOKEN = "test-agent-bearer-token";
const VALID_PAYMENT = "x402-signed-proof-valid";

const gateConfig = {
  validTokens: [VALID_TOKEN],
  validPaymentProofs: [VALID_PAYMENT],
  siteTitle: "ncrmro/wiki",
};

describe("agent-routes against synthetic wiki (CI-safe)", () => {
  const synthIndex = buildAgentIndex({
    dir: SYNTHETIC_WIKI_DIR,
    repo: "quiescent/synthetic-wiki",
  });
  const synthNextIndex = buildAgentIndex({
    dir: SYNTHETIC_WIKI_DIR,
    repo: "quiescent/synthetic-wiki",
    base: "/wiki",
  });

  it("indexes synthetic wiki and serves Astro & Next.js routes with access gating", async () => {
    assert.ok(synthIndex.nodes.length >= 100);
    for (const node of synthIndex.nodes) {
      assert.match(node.id, CANONICAL_ID_RE);
    }

    const publicIndex = buildIndexMap(synthIndex, { includePrivate: false });
    assert.ok(publicIndex.nodes.every((n) => n.access !== "private"));
    const llms = renderLlmsTxt(synthIndex, { includePrivate: false, siteTitle: "Synthetic" });
    assert.match(llms, /Organization:helion-labs/);

    const mdRoute = createAstroMdRoute(synthIndex, gateConfig);
    const negotiatedRoute = createAstroNegotiatedRoute(synthIndex, gateConfig);
    const indexRoute = createAstroIndexRoute(synthIndex, gateConfig);
    const llmsRoute = createAstroLlmsTxtRoute(synthIndex, gateConfig);

    const pubRes = await mdRoute.GET({
      request: new Request("https://wiki.example.com/organization/helion-labs.md", {
        headers: { Accept: "text/markdown" },
      }),
      params: { slug: "organization/helion-labs" },
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get("x-graph-node-id"), "Organization:helion-labs");

    const unpaidRes = await negotiatedRoute.GET({
      request: new Request("https://wiki.example.com/idea/orbital-nutrition-mission-planning", {
        headers: { Accept: "text/html" },
      }),
      params: { slug: "idea/orbital-nutrition-mission-planning" },
    });
    assert.equal(unpaidRes.status, 402);

    const paidRes = await mdRoute.GET({
      request: new Request("https://wiki.example.com/idea/orbital-nutrition-mission-planning.md", {
        headers: { Accept: "text/markdown", "X-Payment": VALID_PAYMENT },
      }),
      params: { slug: "idea/orbital-nutrition-mission-planning" },
    });
    assert.equal(paidRes.status, 200);

    const idxRes = await indexRoute.GET({
      request: new Request("https://wiki.example.com/index.json"),
    });
    assert.equal(idxRes.status, 200);

    const llmsRes = await llmsRoute.GET({
      request: new Request("https://wiki.example.com/llms.txt"),
    });
    assert.equal(llmsRes.status, 200);

    const nextWikiRoute = createNextWikiRoute(synthNextIndex, gateConfig);
    const nextIdxRoute = createNextIndexRoute(synthNextIndex, gateConfig);
    const nextLlmsRoute = createNextLlmsTxtRoute(synthNextIndex, gateConfig);

    const nextRes = await nextWikiRoute.GET(
      new Request("https://app.example.com/wiki/organization/helion-labs.md"),
      { params: Promise.resolve({ slug: ["organization", "helion-labs.md"] }) },
    );
    assert.equal(nextRes.status, 200);
    assert.equal((await nextIdxRoute.GET(new Request("https://app.example.com/wiki/index.json"))).status, 200);
    assert.equal((await nextLlmsRoute.GET(new Request("https://app.example.com/wiki/llms.txt"))).status, 200);
  });
});

if (HAS_REAL_WIKI) {
const wikiIndex = buildAgentIndex({
  dir: WIKI_DIR,
  repo: "ncrmro/wiki",
});

const nextWikiIndex = buildAgentIndex({
  dir: WIKI_DIR,
  repo: "ncrmro/wiki",
  base: "/wiki",
});

describe("core index builder against real /home/ncrmro/repos/ncrmro/wiki", () => {
  it("indexes wiki notes with Draft-07 canonical node IDs and resolves folder-qualified wikilinks", () => {
    assert.ok(wikiIndex.nodes.length > 50, "expected real wiki to have >50 notes");

    for (const node of wikiIndex.nodes) {
      assert.match(
        node.id,
        CANONICAL_ID_RE,
        `node ID ${node.id} (${node.relPath}) must match Draft-07 graph.schema.json pattern`,
      );
    }

    const artera = wikiIndex.resolveNote("organization/artera");
    assert.ok(artera, "Organization/artera.md should resolve");
    assert.equal(artera.id, "Organization:artera");
    assert.equal(artera.access, "public");
    assert.ok(
      artera.links.some((l) => l.id === "Organization:sunny"),
      "Artera should have resolved outgoing wikilink to Organization:sunny",
    );
    assert.ok(
      artera.links.some((l) => l.id === "Idea:fitness-nutrition-mission-planning"),
      "Artera should have resolved outgoing wikilink to Idea:fitness-nutrition-mission-planning",
    );

    const bakerMeeting = wikiIndex.resolveNote(
      "Relationship/nicholas-romero-shen-ge-baker-lecture.md",
    );
    assert.ok(bakerMeeting, "Relationship baker-lecture note should resolve");
    assert.equal(
      bakerMeeting.id,
      "Relationship:nicholas-romero-shen-ge-baker-lecture",
    );
    assert.equal(bakerMeeting.access, "private");
    assert.ok(
      bakerMeeting.links.some((l) => l.id === "Organization:rice-university"),
      "Baker lecture relationship should link to Organization:rice-university",
    );
    assert.ok(
      bakerMeeting.links.some((l) => l.id === "Organization:baker-institute"),
      "Baker lecture relationship should link to Organization:baker-institute",
    );
  });

  it("builds unauthenticated index.json and llms.txt with Artera, Rice Mars event, and AIAA paper while redacting private nodes", () => {
    const publicIndex = buildIndexMap(wikiIndex, { includePrivate: false });
    const serialized = JSON.stringify(publicIndex);

    assert.equal(publicIndex.schema_version, "1.0.0");
    assert.ok(
      publicIndex.nodes.every((n) => n.access !== "private"),
      "unauthenticated index.json must exclude private nodes",
    );
    assert.ok(
      publicIndex.nodes.every((n) => n.links.every((l) => l.access !== "private")),
      "unauthenticated index.json must not leak private link targets",
    );

    // Must contain Artera, Rice Becoming Martian event, and AIAA paper
    assert.match(serialized, /Organization:artera/);
    assert.match(serialized, /Becoming Martian/i);
    assert.match(serialized, /Rice/i);
    assert.match(serialized, /AIAA/i);

    const llmsTxt = renderLlmsTxt(wikiIndex, {
      includePrivate: false,
      siteTitle: "ncrmro/wiki",
    });
    assert.match(llmsTxt, /Organization:artera/);
    assert.match(llmsTxt, /Becoming Martian/i);
    assert.match(llmsTxt, /Rice/i);
    assert.match(llmsTxt, /AIAA/i);
    assert.doesNotMatch(llmsTxt, /Person:heddin/);
    assert.doesNotMatch(
      llmsTxt,
      /Relationship:nicholas-romero-shen-ge-baker-lecture/,
    );
  });

  it("includes private nodes in authenticated index.json and llms.txt", () => {
    const authedIndex = buildIndexMap(wikiIndex, { includePrivate: true });
    assert.ok(
      authedIndex.nodes.some(
        (n) => n.id === "Relationship:nicholas-romero-shen-ge-baker-lecture",
      ),
    );
    assert.ok(authedIndex.nodes.some((n) => n.id === "Person:heddin"));

    const llmsTxt = renderLlmsTxt(wikiIndex, { includePrivate: true });
    assert.match(llmsTxt, /Relationship:nicholas-romero-shen-ge-baker-lecture/);
    assert.match(llmsTxt, /Person:heddin/);
  });
});

describe("Astro route handlers (src/pages/[...slug].md.ts, index.json.ts, llms.txt.ts)", () => {
  const mdRoute = createAstroMdRoute(wikiIndex, gateConfig);
  const blockMdRoute = createAstroMdRoute(wikiIndex, {
    ...gateConfig,
    agent402Mode: "block",
  });
  const negotiatedRoute = createAstroNegotiatedRoute(wikiIndex, gateConfig);
  const indexRoute = createAstroIndexRoute(wikiIndex, gateConfig);
  const llmsRoute = createAstroLlmsTxtRoute(wikiIndex, gateConfig);

  it("serves public .md docs with 200 OK, X-Graph-Node-Id, and describedby Link header", async () => {
    const req = new Request("https://wiki.example.com/organization/artera.md", {
      headers: { Accept: "text/markdown" },
    });
    const res = await mdRoute.GET({
      request: req,
      params: { slug: "organization/artera" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(res.headers.get("x-graph-node-id"), "Organization:artera");
    assert.equal(res.headers.get("link"), '</index.json>; rel="describedby"');

    const body = await res.text();
    assert.match(body, /# Artera/);
    assert.match(body, /2026 AIAA Spacecraft Recovery Paper/);
  });

  it("blocks unpaid Accept: text/html bypass on agent-402 routes by default and serves HTML on public routes", async () => {
    const unpaidHtmlReq = new Request(
      "https://wiki.example.com/idea/fitness-nutrition-mission-planning",
      { headers: { Accept: "text/html" } },
    );
    const unpaidRes = await negotiatedRoute.GET({
      request: unpaidHtmlReq,
      params: { slug: "idea/fitness-nutrition-mission-planning" },
    });
    assert.equal(unpaidRes.status, 402);
    assert.equal(unpaidRes.headers.get("cache-control"), "private, no-store");
    assert.match(unpaidRes.headers.get("vary") ?? "", /X-Payment/);

    const pubReq = new Request("https://wiki.example.com/organization/artera", {
      headers: { Accept: "text/html" },
    });
    const pubRes = await negotiatedRoute.GET({
      request: pubReq,
      params: { slug: "organization/artera" },
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get("content-type"), "text/html; charset=utf-8");
    const html = await pubRes.text();
    assert.match(
      html,
      /<link rel="alternate" type="text\/markdown" href="\/organization\/artera\.md"/,
    );
  });

  it("returns 402 Payment Required with x402 PAYMENT-REQUIRED header on unpaid agent-402 doc", async () => {
    const req = new Request(
      "https://wiki.example.com/idea/fitness-nutrition-mission-planning.md",
      { headers: { Accept: "text/markdown" } },
    );
    const res = await mdRoute.GET({
      request: req,
      params: { slug: "idea/fitness-nutrition-mission-planning" },
    });

    assert.equal(res.status, 402);
    const paymentHeader = res.headers.get("payment-required");
    assert.ok(paymentHeader, "PAYMENT-REQUIRED header must be present");

    const decoded = JSON.parse(
      Buffer.from(paymentHeader, "base64").toString("utf8"),
    );
    assert.equal(decoded.x402Version, 2);
    assert.equal(decoded.node.id, "Idea:fitness-nutrition-mission-planning");
    assert.equal(decoded.accepts[0].mimeType, "text/markdown; charset=utf-8");

    const body = await res.text();
    assert.match(body, /402 Payment Required/);
    assert.doesNotMatch(body, /RQ-0146/, "unpaid 402 body must not leak note content");
  });

  it("returns 200 OK Markdown on agent-402 doc with valid x402 PAYMENT-SIGNATURE proof", async () => {
    const req = new Request(
      "https://wiki.example.com/idea/fitness-nutrition-mission-planning.md",
      {
        headers: {
          Accept: "text/markdown",
          "PAYMENT-SIGNATURE": VALID_PAYMENT,
        },
      },
    );
    const res = await mdRoute.GET({
      request: req,
      params: { slug: "idea/fitness-nutrition-mission-planning" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.ok(res.headers.get("payment-response"), "PAYMENT-RESPONSE header expected");
    const body = await res.text();
    assert.match(body, /Fitness|Nutrition|Mission/i);
  });

  it("returns 200 OK Markdown on agent-402 doc with valid Bearer token", async () => {
    const req = new Request(
      "https://wiki.example.com/idea/fitness-nutrition-mission-planning.md",
      {
        headers: {
          Accept: "text/markdown",
          Authorization: `Bearer ${VALID_TOKEN}`,
        },
      },
    );
    const res = await mdRoute.GET({
      request: req,
      params: { slug: "idea/fitness-nutrition-mission-planning" },
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
  });

  it("returns 403 Forbidden + X-Robots-Tag: noai, noimageai in block mode", async () => {
    const req = new Request(
      "https://wiki.example.com/idea/fitness-nutrition-mission-planning.md",
      { headers: { Accept: "text/markdown" } },
    );
    const res = await blockMdRoute.GET({
      request: req,
      params: { slug: "idea/fitness-nutrition-mission-planning" },
    });

    assert.equal(res.status, 403);
    assert.equal(res.headers.get("x-robots-tag"), "noai, noimageai");
    const body = await res.json();
    assert.equal(body.error, "agent_blocked");
  });

  it("returns 404 Not Found without existence leakage on private Person/* and Relationship/* docs without auth", async () => {
    for (const slug of [
      "person/heddin",
      "relationship/nicholas-romero-shen-ge-baker-lecture",
    ]) {
      const req = new Request(`https://wiki.example.com/${slug}.md`, {
        headers: { Accept: "text/markdown" },
      });
      const res = await mdRoute.GET({ request: req, params: { slug } });
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("x-graph-node-id"), null);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const body = await res.text();
      assert.doesNotMatch(body, /Becoming Martian/i);
      assert.doesNotMatch(body, /DeepWork/i);
    }

    // Human browser also gets identical 404 without credentials (no existence oracle)
    const humanReq = new Request("https://wiki.example.com/person/heddin", {
      headers: { Accept: "text/html" },
    });
    const humanRes = await negotiatedRoute.GET({
      request: humanReq,
      params: { slug: "person/heddin" },
    });
    assert.equal(humanRes.status, 404);
    assert.equal(humanRes.headers.get("x-graph-node-id"), null);

    // Authenticated agent gets 200 OK
    const authedReq = new Request("https://wiki.example.com/person/heddin.md", {
      headers: {
        Accept: "text/markdown",
        Authorization: `Bearer ${VALID_TOKEN}`,
      },
    });
    const authedRes = await mdRoute.GET({
      request: authedReq,
      params: { slug: "person/heddin" },
    });
    assert.equal(authedRes.status, 200);
    assert.match(await authedRes.text(), /Becoming Martian/);
  });

  it("getStaticPaths only emits public notes", () => {
    const paths = mdRoute.getStaticPaths();
    assert.ok(paths.length > 0);
    for (const entry of paths) {
      const node = wikiIndex.resolveNote(entry.params.slug);
      assert.equal(node.access, "public");
    }
  });

  it("serves Astro /index.json and /llms.txt endpoints", async () => {
    const idxRes = await indexRoute.GET({
      request: new Request("https://wiki.example.com/index.json"),
    });
    assert.equal(idxRes.status, 200);
    const idxJson = await idxRes.json();
    assert.ok(idxJson.nodes.some((n) => n.id === "Organization:artera"));
    assert.ok(idxJson.nodes.every((n) => n.access !== "private"));

    const llmsRes = await llmsRoute.GET({
      request: new Request("https://wiki.example.com/llms.txt"),
    });
    assert.equal(llmsRes.status, 200);
    const llmsText = await llmsRes.text();
    assert.match(llmsText, /Organization:artera/);
    assert.match(llmsText, /Becoming Martian/i);
    assert.match(llmsText, /AIAA/i);
  });
});

describe("Next.js App Router route handlers (app/wiki/[...slug]/route.ts)", () => {
  const wikiRoute = createNextWikiRoute(nextWikiIndex, gateConfig);
  const blockRoute = createNextWikiRoute(nextWikiIndex, {
    ...gateConfig,
    agent402Mode: "block",
  });
  const indexRoute = createNextIndexRoute(nextWikiIndex, gateConfig);
  const llmsRoute = createNextLlmsTxtRoute(nextWikiIndex, gateConfig);

  it("handles public .md, agent-402 (402 / paid 200 / block 403), private (403), and async params", async () => {
    // 1. Public .md with Next.js 15+ Promise params
    const pubRes = await wikiRoute.GET(
      new Request("https://app.example.com/wiki/organization/artera.md"),
      { params: Promise.resolve({ slug: ["organization", "artera.md"] }) },
    );
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get("x-graph-node-id"), "Organization:artera");
    assert.equal(pubRes.headers.get("link"), '</wiki/index.json>; rel="describedby"');

    // 2. Agent-402 unpaid via Accept: text/markdown (JSON challenge)
    const unpaidRes = await wikiRoute.GET(
      new Request("https://app.example.com/wiki/org/artera/research", {
        headers: { Accept: "text/markdown, application/json" },
      }),
      { params: Promise.resolve({ slug: ["org", "artera", "research"] }) },
    );
    assert.equal(unpaidRes.status, 402);
    assert.ok(unpaidRes.headers.get("payment-required"));
    const challenge = await unpaidRes.json();
    assert.equal(challenge.x402Version, 2);

    // 3. Agent-402 paid
    const paidRes = await wikiRoute.GET(
      new Request("https://app.example.com/wiki/org/artera/research.md", {
        headers: { "PAYMENT-SIGNATURE": VALID_PAYMENT },
      }),
      { params: Promise.resolve({ slug: ["org", "artera", "research.md"] }) },
    );
    assert.equal(paidRes.status, 200);

    // 4. Agent-402 block mode
    const blockedRes = await blockRoute.GET(
      new Request("https://app.example.com/wiki/org/artera/research.md"),
      { params: Promise.resolve({ slug: ["org", "artera", "research.md"] }) },
    );
    assert.equal(blockedRes.status, 403);
    assert.equal(blockedRes.headers.get("x-robots-tag"), "noai, noimageai");

    // 5. Private doc without auth (404 to prevent existence enumeration)
    const privRes = await wikiRoute.GET(
      new Request(
        "https://app.example.com/wiki/relationship/nicholas-romero-shen-ge-baker-lecture.md",
      ),
      {
        params: Promise.resolve({
          slug: ["relationship", "nicholas-romero-shen-ge-baker-lecture.md"],
        }),
      },
    );
    assert.equal(privRes.status, 404);
    assert.equal(privRes.headers.get("x-graph-node-id"), null);

    // 6. Index and llms.txt
    const idxRes = await indexRoute.GET(
      new Request("https://app.example.com/wiki/index.json"),
    );
    assert.equal(idxRes.status, 200);
    const idxJson = await idxRes.json();
    assert.equal(idxJson.base, "/wiki");
    assert.ok(idxJson.nodes.some((n) => n.md_url === "/wiki/organization/artera.md"));

    const llmsRes = await llmsRoute.GET(
      new Request("https://app.example.com/wiki/llms.txt"),
    );
    assert.equal(llmsRes.status, 200);
    assert.match(await llmsRes.text(), /\/wiki\/organization\/artera\.md/);
  });
});
}
