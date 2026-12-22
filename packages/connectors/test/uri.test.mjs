import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createConnectorUriResolver,
  createForgejoConnector,
  extractOrgGitForges,
  mergeGraphs,
  toConnectorUriGraphNode,
} from "../src/index.mjs";
import { scanWiki } from "../../graph/src/graph.mjs";

test("connector URI resolver parses fj://, custom schemes, markdown links, and bare org/repo#num", () => {
  const resolver = createConnectorUriResolver({
    connectors: [
      { scheme: "fj", baseUrl: "http://127.0.0.1:3100" },
      { scheme: "fj-partner", baseUrl: "https://git.partner.example" },
    ],
    organizations: [
      {
        slug: "partner-labs",
        nodeId: "Organization:partner-labs",
        frontmatter: {
          git_forges: ["fj://partner-labs"],
        },
      },
    ],
  });

  // 1. Default fj:// issue URI
  const issue = resolver.resolve("fj://partner-labs/telemetry#12");
  assert.equal(issue.kind, "issue");
  assert.equal(issue.scheme, "fj");
  assert.equal(issue.org, "partner-labs");
  assert.equal(issue.repo, "telemetry");
  assert.equal(issue.number, 12);
  assert.equal(issue.nodeId, "ForgejoIssue:partner-labs-telemetry-12");
  assert.equal(issue.href, "http://127.0.0.1:3100/partner-labs/telemetry/issues/12");

  // 2. Default fj:// wiki path URI
  const note = resolver.resolve("fj://partner-labs/wiki/Architecture");
  assert.equal(note.kind, "path");
  assert.equal(note.nodeId, "ExternalNote:partner-labs-wiki-architecture");
  assert.equal(
    note.href,
    "http://127.0.0.1:3100/partner-labs/wiki/src/branch/main/Architecture.md",
  );

  // 3. Custom connector scheme alias
  const alt = resolver.resolve("fj-partner://partner-labs/telemetry#99");
  assert.equal(alt.scheme, "fj-partner");
  assert.equal(alt.connector, "forgejo:fj-partner");
  assert.equal(alt.nodeId, "ForgejoIssue:fj-partner-partner-labs-telemetry-99");
  assert.equal(alt.href, "https://git.partner.example/partner-labs/telemetry/issues/99");

  // 4. Bare org/repo#123 resolved via Organization frontmatter
  const bare = resolver.resolve("partner-labs/telemetry#12");
  assert.equal(bare.implicit, true);
  assert.equal(bare.scheme, "fj");
  assert.equal(bare.nodeId, "ForgejoIssue:partner-labs-telemetry-12");
  assert.equal(bare.href, "http://127.0.0.1:3100/partner-labs/telemetry/issues/12");

  // 5. Undeclared org bare ref fails closed (returns null)
  assert.equal(resolver.resolve("unknown-org/repo#1"), null);

  // 6. Reserved schemes like https:// are never treated as connector URIs
  assert.equal(resolver.resolve("https://example.com/a/b"), null);

  // 7. Path traversal segments in connector URIs are rejected fail-closed
  assert.equal(resolver.resolve("fj://partner-labs/wiki/../../admin"), null);

  // 8. Frontmatter with javascript: URL is rejected (stored XSS defense)
  const xssBindings = extractOrgGitForges(
    { git_forges: [{ scheme: "fj", org: "evil", url: "javascript:alert(1)//" }] },
    "evil",
  );
  assert.equal(xssBindings[0].baseUrl, null);
});

test("connector URI resolver supports immich:// and jf:// URIs alongside fj://", () => {
  const resolver = createConnectorUriResolver({
    connectors: [
      { scheme: "immich", source: "immich", baseUrl: "http://127.0.0.1:2283" },
      { scheme: "jf", source: "jellyfin", baseUrl: "http://127.0.0.1:8096" },
    ],
  });

  const album = resolver.resolve("immich://album/greenhouse-2026");
  assert.equal(album.source, "immich");
  assert.equal(album.nodeType, "PhotoAlbum");
  assert.equal(album.nodeId, "PhotoAlbum:greenhouse-2026");
  assert.equal(album.href, "http://127.0.0.1:2283/albums/greenhouse-2026");

  const asset = resolver.resolve("immich://asset/img-001");
  assert.equal(asset.nodeType, "PhotoAsset");
  assert.equal(asset.href, "http://127.0.0.1:2283/photos/img-001");

  const media = resolver.resolve("jf://movie/movie-42");
  assert.equal(media.source, "jellyfin");
  assert.equal(media.nodeType, "MediaItem");
  assert.equal(media.nodeId, "MediaItem:movie-movie-42");
  assert.equal(media.href, "http://127.0.0.1:8096/web/index.html#!/details?id=movie-42");

  // Strict media URI validation: reject traversal, unknown kinds, and extra paths/fragments
  assert.equal(resolver.resolve("immich://asset/.."), null);
  assert.equal(resolver.resolve("immich://bogus/abc123"), null);
  assert.equal(resolver.resolve("jf://wrong/abc123"), null);
  assert.equal(resolver.resolve("jf://item/abc123/extra"), null);
  assert.equal(resolver.resolve("jf://item/abc123#12"), null);
});

test("extractOrgGitForges supports string URIs, object arrays, and URL forms", () => {
  const bindings = extractOrgGitForges(
    {
      git_forges: [
        "fj://partner-labs",
        { scheme: "fj-alt", org: "partner-alt", url: "https://alt.example.com" },
      ],
    },
    "partner-labs",
  );
  assert.equal(bindings.length, 2);
  assert.equal(bindings[0].scheme, "fj");
  assert.equal(bindings[0].org, "partner-labs");
  assert.equal(bindings[1].scheme, "fj-alt");
  assert.equal(bindings[1].baseUrl, "https://alt.example.com");
});

test("scanWiki projects cross-org wikilinks, markdown links, custom schemes, and bare org refs into graph and merges live issues", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "quiescent-uri-graph-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "Organization"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "Project"), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, "Organization", "partner-labs.md"),
      [
        "---",
        "title: Partner Labs",
        "git_forges:",
        "  - fj://partner-labs",
        "---",
        "# Partner Labs",
        "",
        "Partner research organization.",
      ].join("\n"),
    );

    fs.writeFileSync(
      path.join(tmpDir, "Project", "greenhouse.md"),
      [
        "---",
        "title: Orbital Greenhouse",
        "---",
        "# Orbital Greenhouse",
        "",
        "- Architecture: [[fj://partner-labs/wiki/Architecture|Partner Architecture]]",
        "- Tracking: [Auth Spec](fj://partner-labs/telemetry#2)",
        "- Alternate forge: [[fj-partner://partner-labs/telemetry#5]]",
        "- Bare org ref: see partner-labs/telemetry#1 for calibration.",
      ].join("\n"),
    );

    const graph = scanWiki(tmpDir, {
      repoName: "acme/wiki",
      root: "Project:greenhouse",
      connectors: [
        { scheme: "fj", baseUrl: "http://127.0.0.1:3100" },
        { scheme: "fj-partner", baseUrl: "http://127.0.0.1:3100" },
      ],
    });

    const nodeIds = new Set(graph.nodes.map((n) => n.id));
    assert.ok(nodeIds.has("ExternalNote:partner-labs-wiki-architecture"));
    assert.ok(nodeIds.has("ForgejoIssue:partner-labs-telemetry-2"));
    assert.ok(nodeIds.has("ForgejoIssue:fj-partner-partner-labs-telemetry-5"));
    assert.ok(nodeIds.has("ForgejoIssue:partner-labs-telemetry-1"));

    const edgeIds = new Set(graph.edges.map((e) => e.id));
    assert.ok(edgeIds.has("Project:greenhouse->LinksExternal->ExternalNote:partner-labs-wiki-architecture"));
    assert.ok(edgeIds.has("Project:greenhouse->TracksIssue->ForgejoIssue:partner-labs-telemetry-2"));
    assert.ok(edgeIds.has("Project:greenhouse->TracksIssue->ForgejoIssue:fj-partner-partner-labs-telemetry-5"));
    assert.ok(edgeIds.has("Project:greenhouse->TracksIssue->ForgejoIssue:partner-labs-telemetry-1"));

    // Merging live Forgejo issue projection enriches the stub node in place
    const fj = createForgejoConnector({ baseUrl: "http://127.0.0.1:3100" });
    const liveNodes = fj.issuesToGraphNodes("partner-labs", "telemetry", [
      {
        number: 1,
        title: "Calibrate optical sensor array",
        body: "Live issue body from Forgejo",
        state: "open",
        html_url: "http://127.0.0.1:3100/partner-labs/telemetry/issues/1",
      },
    ]);

    const merged = mergeGraphs(graph, [{ connector: "forgejo", nodes: liveNodes, edges: [] }]);
    const enriched = merged.nodes.find((n) => n.id === "ForgejoIssue:partner-labs-telemetry-1");
    assert.equal(enriched.label, "#1 Calibrate optical sensor array");
    assert.equal(enriched.text, "Live issue body from Forgejo");
    assert.equal(enriched.properties.state, "open");
    assert.equal(enriched.properties.external, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("security invariants: rejects traversal in org/repo, unconfigured frontmatter schemes, and cross-boundary enrichment", () => {
  const resolver = createConnectorUriResolver({
    connectors: [{ scheme: "fj", baseUrl: "http://127.0.0.1:3100" }],
    organizations: [
      {
        org: "evil-org",
        scheme: "evil-unconfigured",
        baseUrl: "https://evil.example",
      },
    ],
  });

  // Traversal in org/repo segments must fail closed
  assert.equal(resolver.resolve("fj://../repo#1"), null);
  assert.equal(resolver.resolve("fj://org/..#1"), null);

  // Unconfigured frontmatter scheme must not resolve via bare ref
  assert.equal(resolver.hasScheme("evil-unconfigured"), false);
  assert.equal(resolver.resolve("evil-org/repo#1"), null);

  // mergeGraphs must never promote a local-only projection onto a public stub
  const baseGraph = {
    nodes: [
      {
        id: "ForgejoIssue:acme-repo-1",
        type: "ForgejoIssue",
        label: "Public stub",
        text: "",
        properties: { uri: "fj://acme/repo#1", data_boundary: "public" },
      },
    ],
    edges: [],
  };
  const merged = mergeGraphs(baseGraph, [
    {
      connector: "forgejo",
      nodes: [
        {
          id: "ForgejoIssue:acme-repo-1",
          type: "ForgejoIssue",
          label: "Private secret issue",
          text: "Secret body",
          properties: { uri: "fj://acme/repo#1", data_boundary: "local-only" },
        },
      ],
      edges: [],
    },
  ]);
  assert.equal(merged.nodes[0].label, "Public stub");
  assert.equal(merged.nodes[0].text, "");
});
