import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyScdType2,
  createSnapshot,
  detectDuckDb,
  queryParquetWithDuckDb,
  upsertRef,
} from "../src/snapshot.mjs";
import {
  buildAsOfQuery,
  buildBranchDiffQuery,
  buildCommitDiffQuery,
  buildPointInTimeSubgraphQuery,
} from "../src/bitemporal-sql.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const qgraphBin = path.resolve(__dirname, "../bin/qgraph.mjs");
const hasDuckDb = detectDuckDb();

function makeTempWiki(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qgraph-wiki-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

describe("SCD Type-2 bi-temporal history evolution", () => {
  it("opens, updates (closing old row), preserves unchanged, and closes deleted rows", () => {
    const t1 = "2026-12-01T00:00:00Z";
    const t2 = "2026-12-10T00:00:00Z";

    const v1Rows = [
      { id: "Person:alice", content_hash: "aaa1", valid_from: t1, valid_to: null, label: "Alice" },
      { id: "Person:bob", content_hash: "bbb1", valid_from: t1, valid_to: null, label: "Bob" },
      { id: "Person:carol", content_hash: "ccc1", valid_from: t1, valid_to: null, label: "Carol" },
    ];

    const h1 = applyScdType2([], v1Rows, { commitSha: "sha1", txTime: t1, branch: "main" });
    assert.equal(h1.length, 3);
    assert.ok(h1.every((r) => r.tx_from_sha === "sha1" && r.tx_to_sha === null && r.branch === "main"));

    // v2: Alice unchanged, Bob updated, Carol deleted, Dave added
    const v2Rows = [
      { id: "Person:alice", content_hash: "aaa1", valid_from: t1, valid_to: null, label: "Alice" },
      { id: "Person:bob", content_hash: "bbb2", valid_from: t2, valid_to: null, label: "Bob v2" },
      { id: "Person:dave", content_hash: "ddd1", valid_from: t2, valid_to: null, label: "Dave" },
    ];

    const h2 = applyScdType2(h1, v2Rows, { commitSha: "sha2", txTime: t2, branch: "main" });
    // Alice (1 open), Bob (1 closed + 1 open), Carol (1 closed), Dave (1 open) => 5 rows total
    assert.equal(h2.length, 5);

    const aliceRows = h2.filter((r) => r.id === "Person:alice");
    assert.equal(aliceRows.length, 1);
    assert.equal(aliceRows[0].tx_from_sha, "sha1");
    assert.equal(aliceRows[0].tx_to_sha, null);

    const bobRows = h2.filter((r) => r.id === "Person:bob");
    assert.equal(bobRows.length, 2);
    assert.equal(bobRows[0].tx_to_sha, "sha2");
    assert.equal(bobRows[0].tx_to_time, t2);
    assert.equal(bobRows[0].valid_to, t2);
    assert.equal(bobRows[1].tx_from_sha, "sha2");
    assert.equal(bobRows[1].tx_to_sha, null);

    const carolRows = h2.filter((r) => r.id === "Person:carol");
    assert.equal(carolRows.length, 1);
    assert.equal(carolRows[0].tx_to_sha, "sha2");
    assert.equal(carolRows[0].valid_to, t2);

    const daveRows = h2.filter((r) => r.id === "Person:dave");
    assert.equal(daveRows.length, 1);
    assert.equal(daveRows[0].tx_from_sha, "sha2");
    assert.equal(daveRows[0].tx_to_sha, null);
  });

  it("upserts refs per branch cleanly", () => {
    const r1 = upsertRef([], { branch: "main", commitSha: "sha1", txTime: "2026-12-01T00:00:00Z" });
    const r2 = upsertRef(r1, { branch: "feat/x", commitSha: "sha2", txTime: "2026-12-02T00:00:00Z" });
    const r3 = upsertRef(r2, { branch: "main", commitSha: "sha3", txTime: "2026-12-03T00:00:00Z" });
    assert.equal(r3.length, 2);
    assert.equal(r3.find((r) => r.branch === "main").commit_sha, "sha3");
    assert.equal(r3.find((r) => r.branch === "feat/x").commit_sha, "sha2");
  });
});

describe("Bi-temporal SQL query builders", () => {
  it("generates valid AS OF, branch-diff, commit-diff, and point-in-time subgraph SQL", () => {
    const asOf = buildAsOfQuery({
      table: "nodes",
      txTime: "2026-12-15T00:00:00Z",
      validTime: "2026-12-10T00:00:00Z",
      branch: "main",
      basePath: "/lake",
    });
    assert.match(asOf, /read_parquet\('\/lake\/history\/nodes_history\.parquet'\)/);
    assert.match(asOf, /tx_from_time/);
    assert.match(asOf, /valid_from/);

    const branchDiff = buildBranchDiffQuery({
      table: "nodes",
      baseBranch: "main",
      headBranch: "feat/draft",
      basePath: "/lake",
    });
    assert.match(branchDiff, /FULL OUTER JOIN/);
    assert.match(branchDiff, /diff_status/);

    const commitDiff = buildCommitDiffQuery({
      table: "edges",
      fromSha: "sha1",
      toSha: "sha2",
      basePath: "/lake",
    });
    assert.match(commitDiff, /snapshots\/sha1\/edges\.parquet/);
    assert.match(commitDiff, /snapshots\/sha2\/edges\.parquet/);

    const subgraph = buildPointInTimeSubgraphQuery({
      rootId: "Person:alice",
      txTime: "2026-12-15T00:00:00Z",
      branch: "feat/branch-valid_from-tx_from",
      basePath: "/lake",
    });
    assert.match(subgraph, /edges_history\.parquet/);
    assert.match(subgraph, /nodes_history\.parquet/);
    // Branch literal containing column-like substrings MUST NOT be corrupted by alias prefixing
    assert.ok(
      subgraph.includes("n.branch = 'feat/branch-valid_from-tx_from'"),
      `Expected uncorrupted branch literal, got:\n${subgraph}`,
    );
    assert.ok(!subgraph.includes("feat/n.branch"));
  });

  it("rejects path traversal in commitSha, fromSha, and toSha", () => {
    for (const badSha of ["../history", "../../etc/passwd", "abc/def", "a\\b", ".."]) {
      assert.throws(() =>
        buildCommitDiffQuery({ table: "nodes", fromSha: badSha, toSha: "sha2" }),
      );
      assert.throws(() =>
        buildCommitDiffQuery({ table: "nodes", fromSha: "sha1", toSha: badSha }),
      );
      assert.throws(() =>
        createSnapshot(
          { schema_version: "1.0.0", root: "Person:alice", nodes: [], edges: [] },
          { outDir: os.tmpdir(), commitSha: badSha, branch: "main", txTime: "2026-12-01T00:00:00Z" },
        ),
      );
    }
  });
});

describe("qgraph snapshot CLI & Parquet bi-temporal queries", () => {
  it("emits snapshot layout, closes SCD Type-2 rows on update/delete, and supports AS OF + branch-diff queries", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "qgraph-snap-out-"));
    const t1 = "2026-12-01T00:00:00Z";
    const t2 = "2026-12-10T00:00:00Z";
    const t3 = "2026-12-15T00:00:00Z";

    // Commit 1 on main
    const wikiV1 = makeTempWiki({
      "onto.json": JSON.stringify({ root: "Person:alice", mounts: [] }),
      "Person/alice.md": "---\nrole: Founder\n---\n# Alice\nWorks at [[Organization/artera]].\n",
      "Organization/artera.md": "# Artera\nSpacecraft company.\n",
      "Person/carol.md": "# Carol\nAdvisor.\n",
    });

    const cliOut = execFileSync(
      process.execPath,
      [
        qgraphBin,
        "snapshot",
        wikiV1,
        "--out",
        outDir,
        "--commit",
        "sha111",
        "--branch",
        "main",
        "--tx-time",
        t1,
      ],
      { encoding: "utf8" },
    );
    const snap1 = JSON.parse(cliOut);
    assert.equal(snap1.commitSha, "sha111");
    assert.equal(snap1.branch, "main");
    assert.ok(fs.existsSync(snap1.files.nodes));
    assert.ok(fs.existsSync(snap1.files.edges));
    assert.ok(fs.existsSync(snap1.files.refs));
    assert.ok(fs.existsSync(snap1.files.nodesHistory));
    assert.ok(fs.existsSync(snap1.files.edgesHistory));

    // Commit 2 on main: update Alice, delete Carol
    const wikiV2 = makeTempWiki({
      "onto.json": JSON.stringify({ root: "Person:alice", mounts: [] }),
      "Person/alice.md": "---\nrole: CEO\n---\n# Alice Updated\nLeads [[Organization/artera]].\n",
      "Organization/artera.md": "# Artera\nSpacecraft company.\n",
    });
    const snap2 = createSnapshot(wikiV2, {
      outDir,
      commitSha: "sha222",
      branch: "main",
      txTime: t2,
    });
    assert.equal(snap2.counts.nodesHistory, 4); // Alice v1(closed), Alice v2(open), Artera(open), Carol(closed)

    // Commit 3 on branch feat/expansion: add Bob
    const wikiBranch = makeTempWiki({
      "onto.json": JSON.stringify({ root: "Person:alice", mounts: [] }),
      "Person/alice.md": "---\nrole: CEO\n---\n# Alice Updated\nLeads [[Organization/artera]].\n",
      "Organization/artera.md": "# Artera\nSpacecraft company.\n",
      "Person/bob.md": "# Bob\nEngineer.\n",
    });
    createSnapshot(wikiBranch, {
      outDir,
      commitSha: "sha333",
      branch: "feat/expansion",
      txTime: t3,
    });

    if (hasDuckDb) {
      // Verify real Parquet files exist at canonical paths
      assert.ok(fs.existsSync(path.join(outDir, "snapshots/sha111/nodes.parquet")));
      assert.ok(fs.existsSync(path.join(outDir, "snapshots/sha222/nodes.parquet")));
      assert.ok(fs.existsSync(path.join(outDir, "refs.parquet")));
      assert.ok(fs.existsSync(path.join(outDir, "history/nodes_history.parquet")));
      assert.ok(fs.existsSync(path.join(outDir, "history/edges_history.parquet")));

      // Verify refs.parquet maps main -> sha222 and feat/expansion -> sha333
      const refs = queryParquetWithDuckDb(
        `SELECT branch, commit_sha FROM read_parquet('${path.join(outDir, "refs.parquet")}') ORDER BY branch;`,
      );
      assert.deepEqual(refs, [
        { branch: "feat/expansion", commit_sha: "sha333" },
        { branch: "main", commit_sha: "sha222" },
      ]);

      // Bi-temporal AS OF t1 (2026-12-05): should see Alice v1 + Artera + Carol
      const asOfT1 = queryParquetWithDuckDb(
        buildAsOfQuery({
          table: "nodes",
          txTime: "2026-12-05T00:00:00Z",
          branch: "main",
          basePath: outDir,
        }),
      );
      assert.deepEqual(
        asOfT1.map((r) => [r.id, r.label]),
        [
          ["Organization:artera", "Artera"],
          ["Person:alice", "Alice"],
          ["Person:carol", "Carol"],
        ],
      );

      // Bi-temporal AS OF t2 (2026-12-12): should see Alice Updated + Artera (Carol closed)
      const asOfT2 = queryParquetWithDuckDb(
        buildAsOfQuery({
          table: "nodes",
          txTime: "2026-12-12T00:00:00Z",
          branch: "main",
          basePath: outDir,
        }),
      );
      assert.deepEqual(
        asOfT2.map((r) => [r.id, r.label]),
        [
          ["Organization:artera", "Artera"],
          ["Person:alice", "Alice Updated"],
        ],
      );

      // Branch diff: feat/expansion vs main -> Person:bob added
      const branchDiff = queryParquetWithDuckDb(
        buildBranchDiffQuery({
          table: "nodes",
          baseBranch: "main",
          headBranch: "feat/expansion",
          basePath: outDir,
        }),
      );
      assert.equal(branchDiff.length, 1);
      assert.equal(branchDiff[0].id, "Person:bob");
      assert.equal(branchDiff[0].diff_status, "added");

      // Commit diff: sha111 vs sha222 -> Person:alice modified, Person:carol removed
      const commitDiff = queryParquetWithDuckDb(
        buildCommitDiffQuery({
          table: "nodes",
          fromSha: "sha111",
          toSha: "sha222",
          basePath: outDir,
        }),
      );
      assert.deepEqual(
        commitDiff.map((r) => [r.id, r.diff_status]),
        [
          ["Person:alice", "modified"],
          ["Person:carol", "removed"],
        ],
      );
    }
  });
});
