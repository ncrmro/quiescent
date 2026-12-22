#!/usr/bin/env node
// Idempotent declarative seeder for the local Forgejo Compose instance.
// Creates two organizations (`acme` and `partner-labs`), repositories, wiki files,
// and open issues so Quiescent can demonstrate cross-org URI linking and live search.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FORGEJO_URL = (process.env.FORGEJO_URL || "http://127.0.0.1:3100").replace(/\/+$/, "");
const FORGEJO_TOKEN = process.env.FORGEJO_TOKEN || "";

if (!FORGEJO_TOKEN) {
  console.error("ERROR: FORGEJO_TOKEN is required to seed Forgejo.");
  process.exit(1);
}

async function api(method, reqPath, body = undefined) {
  const res = await fetch(`${FORGEJO_URL}${reqPath}`, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `token ${FORGEJO_TOKEN}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, ok: res.ok, data: json };
}

async function ensureOrg(username, fullName, description) {
  const check = await api("GET", `/api/v1/orgs/${encodeURIComponent(username)}`);
  if (check.ok) {
    console.log(`    [ok] org ${username} exists`);
    return;
  }
  const create = await api("POST", "/api/v1/orgs", {
    username,
    full_name: fullName,
    description,
    visibility: "public",
  });
  if (!create.ok) {
    throw new Error(`Failed to create org ${username}: ${create.status} ${JSON.stringify(create.data)}`);
  }
  console.log(`    [+] created org ${username}`);
}

async function ensureRepo(org, name, description) {
  const check = await api("GET", `/api/v1/repos/${encodeURIComponent(org)}/${encodeURIComponent(name)}`);
  if (check.ok) {
    console.log(`    [ok] repo ${org}/${name} exists`);
    return;
  }
  const create = await api("POST", `/api/v1/orgs/${encodeURIComponent(org)}/repos`, {
    name,
    description,
    private: false,
    auto_init: true,
    default_branch: "main",
  });
  if (!create.ok) {
    throw new Error(`Failed to create repo ${org}/${name}: ${create.status} ${JSON.stringify(create.data)}`);
  }
  console.log(`    [+] created repo ${org}/${name}`);
}

async function ensureFile(org, repo, filePath, content, message) {
  const encoded = filePath.split("/").map(encodeURIComponent).join("/");
  const check = await api("GET", `/api/v1/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/contents/${encoded}`);
  if (check.ok) {
    console.log(`    [ok] file ${org}/${repo}/${filePath} exists`);
    return;
  }
  const create = await api(
    "POST",
    `/api/v1/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/contents/${encoded}`,
    {
      branch: "main",
      content: Buffer.from(content, "utf8").toString("base64"),
      message,
    },
  );
  if (!create.ok) {
    throw new Error(`Failed to create file ${org}/${repo}/${filePath}: ${create.status} ${JSON.stringify(create.data)}`);
  }
  console.log(`    [+] created file ${org}/${repo}/${filePath}`);
}

async function ensureIssue(org, repo, title, body) {
  const list = await api(
    "GET",
    `/api/v1/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues?state=all&type=issues&limit=50`,
  );
  if (!list.ok) {
    throw new Error(`Failed to list issues for ${org}/${repo}: ${list.status}`);
  }
  const existing = (Array.isArray(list.data) ? list.data : []).find((i) => i.title === title);
  if (existing) {
    console.log(`    [ok] issue ${org}/${repo}#${existing.number} "${title}" exists`);
    return existing;
  }
  const create = await api(
    "POST",
    `/api/v1/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues`,
    { title, body },
  );
  if (!create.ok) {
    throw new Error(`Failed to create issue on ${org}/${repo}: ${create.status} ${JSON.stringify(create.data)}`);
  }
  console.log(`    [+] created issue ${org}/${repo}#${create.data.number} "${title}"`);
  return create.data;
}

async function main() {
  // Org 1: Primary org (`acme`)
  await ensureOrg("acme", "Acme Orbital Systems", "Primary organization hosting the Quiescent wiki");
  await ensureRepo("acme", "platform", "Acme platform infrastructure and wiki connector sync");
  await ensureIssue(
    "acme",
    "platform",
    "Automate wiki connector graph sync",
    "Sync Forgejo open issues and cross-org connector edges into the Quiescent graph automatically.",
  );

  // Org 2: Secondary org (`partner-labs`)
  await ensureOrg("partner-labs", "Partner Labs", "External research partner organization");
  await ensureRepo("partner-labs", "wiki", "Partner Labs knowledge base");
  await ensureFile(
    "partner-labs",
    "wiki",
    "Architecture.md",
    [
      "# Partner Labs Telemetry Architecture",
      "",
      "Cross-org reference node hosted in `partner-labs/wiki`.",
      "",
      "The optical sensor array streams telemetry over authenticated PKCE Bearer endpoints.",
    ].join("\n"),
    "seed: add Architecture.md",
  );

  await ensureRepo("partner-labs", "telemetry", "Optical sensor array telemetry ingest and calibration");
  // Seed co-located Forgejo issue template + JSON Schema inside .forgejo/issue_template/
  const templateDir = path.join(__dirname, "templates", "issue_template");
  await ensureFile(
    "partner-labs",
    "telemetry",
    ".forgejo/issue_template/schema.json",
    fs.readFileSync(path.join(templateDir, "schema.json"), "utf8"),
    "seed: add co-located issue template JSON Schema",
  );
  await ensureFile(
    "partner-labs",
    "telemetry",
    ".forgejo/issue_template/sensor-calibration.yaml",
    fs.readFileSync(path.join(templateDir, "sensor-calibration.yaml"), "utf8"),
    "seed: add sensor-calibration issue template",
  );
  await ensureIssue(
    "partner-labs",
    "telemetry",
    "Calibrate optical sensor array for orbital greenhouse",
    "Run 24-hour thermal baseline calibration on the optical sensor array before greenhouse deployment.",
  );
  await ensureIssue(
    "partner-labs",
    "telemetry",
    "Add PKCE bearer token validation to telemetry ingest",
    "Require RFC 7636 PKCE S256 bearer tokens or scoped API tokens on all live telemetry search queries.",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
