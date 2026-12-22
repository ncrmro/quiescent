import test from "node:test";
import assert from "node:assert/strict";

import {
  createActionRegistry,
  renderStructuredMarkdown,
  validateJsonSchema,
} from "@quiescent/connectors/actions";
import { handleConnectorWriteRequest } from "../src/connector-write.mjs";
import { DEFAULT_POLICY } from "../src/policy.mjs";

const discriminatedSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  "x-discriminator": "template",
  oneOf: [
    { $ref: "#/$defs/bug-report" },
    { $ref: "#/$defs/feature-request" },
  ],
  $defs: {
    "bug-report": {
      type: "object",
      additionalProperties: false,
      required: ["template", "title", "severity", "steps"],
      properties: {
        template: { const: "bug-report" },
        title: { type: "string", minLength: 3 },
        severity: { enum: ["low", "medium", "high"] },
        steps: { type: "array", minItems: 1, items: { type: "string" } },
      },
    },
    "feature-request": {
      type: "object",
      additionalProperties: false,
      required: ["template", "title", "motivation"],
      properties: {
        template: { const: "feature-request" },
        title: { type: "string", minLength: 3 },
        motivation: { type: "string", minLength: 5 },
      },
    },
  },
};

function makeAuth(tokens) {
  return async (request) => {
    const m = (request.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
    if (!m) return null;
    return tokens[m[1].trim()] ?? null;
  };
}

test("validateJsonSchema selects sub-object by discriminator key and reports field-level errors", () => {
  const validBug = validateJsonSchema(
    {
      template: "bug-report",
      title: "Fix cache header",
      severity: "high",
      steps: ["Send Bearer header", "Inspect Cache-Control"],
    },
    discriminatedSchema,
  );
  assert.equal(validBug.valid, true);
  assert.equal(validBug.errors.length, 0);

  const invalidBug = validateJsonSchema(
    {
      template: "bug-report",
      title: "Bad",
      severity: "critical",
      extra_field: true,
    },
    discriminatedSchema,
  );
  assert.equal(invalidBug.valid, false);
  assert.ok(invalidBug.errors.some((e) => e.path === "/steps" && e.keyword === "required"));
  assert.ok(invalidBug.errors.some((e) => e.path === "/severity" && e.keyword === "enum"));
  assert.ok(invalidBug.errors.some((e) => e.path === "/extra_field" && e.keyword === "additionalProperties"));
});

test("createActionRegistry fails closed on unsupported keywords, cycles, and duplicate IDs", () => {
  const registry = createActionRegistry();
  assert.throws(
    () =>
      registry.register({
        id: "bad.unsupported",
        schema: { type: "object", not: { type: "null" } },
        execute: async () => ({}),
      }),
    /Unsupported JSON Schema keyword "not"/,
  );
  assert.throws(
    () =>
      registry.register({
        id: "bad.cycle",
        schema: { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/a" } } },
        execute: async () => ({}),
      }),
    /Cyclic JSON Schema \$ref/,
  );
  registry.register({ id: "ok.one", schema: discriminatedSchema, execute: async () => ({}) });
  assert.throws(
    () => registry.register({ id: "ok.one", schema: discriminatedSchema, execute: async () => ({}) }),
    /already registered/,
  );
});

test("handleConnectorWriteRequest enforces auth (401), authorization (403), schema validation (422), and header-first attribution", async () => {
  const executed = [];
  const registry = createActionRegistry();
  registry.register({
    id: "generic.create-ticket",
    connector: "forgejo",
    source: "forgejo",
    schema: discriminatedSchema,
    dataBoundary: "local-only",
    async execute(ctx) {
      executed.push(ctx);
      return { id: "ticket-42", title: ctx.payload.title };
    },
  });

  const authenticate = makeAuth({
    "readonly-api-tok": {
      user: { id: "ro@acme.test", name: "ReadOnly", canPush: false },
      authMethod: "api-token",
    },
    "pkce-writer-tok": {
      user: { id: "alice@acme.test", name: "Alice", email: "alice@acme.test", canPush: true },
      authMethod: "pkce",
    },
  });

  // 1. Unauthenticated -> 401 fail-closed
  const unauth = await handleConnectorWriteRequest(
    new Request("http://localhost/api/actions/generic.create-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template: "feature-request", title: "Test", motivation: "Testing auth" }),
    }),
    { registry, actionId: "generic.create-ticket", policy: DEFAULT_POLICY, tier: "local", authenticate },
  );
  assert.equal(unauth.status, 401);

  // 2. Authenticated but canPush: false -> 403 forbidden
  const forbidden = await handleConnectorWriteRequest(
    new Request("http://localhost/api/actions/generic.create-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer readonly-api-tok" },
      body: JSON.stringify({ template: "feature-request", title: "Test", motivation: "Testing authz" }),
    }),
    { registry, actionId: "generic.create-ticket", policy: DEFAULT_POLICY, tier: "local", authenticate },
  );
  assert.equal(forbidden.status, 403);

  // 3. Schema-invalid payload -> 422 before hitting connector
  const badPayload = await handleConnectorWriteRequest(
    new Request("http://localhost/api/actions/generic.create-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer pkce-writer-tok" },
      body: JSON.stringify({ template: "feature-request", title: "Missing motivation" }),
    }),
    { registry, actionId: "generic.create-ticket", policy: DEFAULT_POLICY, tier: "local", authenticate },
  );
  assert.equal(badPayload.status, 422);
  const badJson = await badPayload.json();
  assert.equal(badJson.error, "schema_validation_failed");
  assert.ok(badJson.errors.some((e) => e.path === "/motivation"));
  assert.equal(executed.length, 0);

  // 4. Authorized PKCE valid payload -> 201 Created, header-first attribution, no raw token leaked
  const ok = await handleConnectorWriteRequest(
    new Request("http://localhost/api/actions/generic.create-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer pkce-writer-tok" },
      body: JSON.stringify({
        template: "feature-request",
        title: "Add JSON Schema PR validation",
        motivation: "Keep structured writes consistent across all connectors",
      }),
    }),
    { registry, actionId: "generic.create-ticket", policy: DEFAULT_POLICY, tier: "local", authenticate },
  );
  assert.equal(ok.status, 201);
  assert.match(ok.headers.get("cache-control") ?? "", /private/);
  assert.match(ok.headers.get("cache-control") ?? "", /no-store/);
  const okJson = await ok.json();
  assert.equal(okJson.authMethod, "pkce");
  assert.equal(okJson.result.id, "ticket-42");
  assert.ok(okJson.renderedBody.startsWith("> Submitted via Quiescent (pkce) by **Alice**"));
  assert.equal(executed.length, 1);
  assert.equal("token" in executed[0], false);
});

test("renderStructuredMarkdown places attribution header first", () => {
  const md = renderStructuredMarkdown(
    { template: "bug", title: "Ignore me", severity: "high", steps: ["One", "Two"] },
    { header: "> Header" },
  );
  assert.ok(md.startsWith("> Header\n\n### Severity\n\nhigh"));
  assert.match(md, /### Steps\n\n- One\n- Two/);
});

test("register() rejects malformed required keyword and enforces oneOf exclusivity", () => {
  const reg = createActionRegistry();
  assert.throws(
    () =>
      reg.register({
        id: "bad.required",
        connector: "generic",
        schema: { type: "object", required: "not-an-array" },
        execute: async () => ({}),
      }),
    /required/i,
  );

  const overlappingSchema = {
    type: "object",
    "x-discriminator": "kind",
    oneOf: [
      { type: "object", required: ["kind"], properties: { kind: { const: "a" } } },
      { type: "object", required: ["kind"], properties: { kind: { const: "a" } } },
    ],
  };
  const result = validateJsonSchema({ kind: "a" }, overlappingSchema);
  assert.equal(result.valid, false);
  assert.match(result.errors[0].message, /expected exactly 1/i);
});
