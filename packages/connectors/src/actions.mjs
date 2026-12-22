// Connector-agnostic structured write primitives for Quiescent:
//   1. Zero-dependency Draft-07 JSON Schema validator supporting `$defs`/`definitions`,
//      `$ref`, `oneOf`/`anyOf`/`allOf`, `if`/`then`/`else`, `const`, `enum`, and
//      discriminated-union sub-object selection by key (e.g. `template: "bug-report"`).
//   2. Deterministic structured-object -> Markdown renderer for issue/PR bodies.
//   3. Generic Connector Action Registry so any connector (Forgejo, GitHub, Linear,
//      custom private connectors) can expose schema-validated, auth-passthrough writes.

import { ConnectorError } from "./core.mjs";

function resolveJsonPointer(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) {
    throw new Error(`Only local JSON Pointer $ref is supported (got "${ref}")`);
  }
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur = root;
  for (const part of parts) {
    if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part];
    } else {
      throw new Error(`Unresolved JSON Schema $ref: "${ref}"`);
    }
  }
  return cur;
}

function matchesType(value, expectedType) {
  if (Array.isArray(expectedType)) {
    return expectedType.some((t) => matchesType(value, t));
  }
  switch (expectedType) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return Boolean(value) && typeof value === "object" && !Array.isArray(value);
    default:
      return true;
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function validateNode(value, schema, rootSchema, instancePath, errors) {
  if (!schema || typeof schema !== "object") return;

  if (typeof schema.$ref === "string") {
    const target = resolveJsonPointer(rootSchema, schema.$ref);
    validateNode(value, target, rootSchema, instancePath, errors);
    // Continue validating sibling keywords if any (Draft 2019-09+ / common extension)
  }

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push({
      path: instancePath || "/",
      keyword: "const",
      message: `must equal ${JSON.stringify(schema.const)}`,
    });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(value, item))) {
    errors.push({
      path: instancePath || "/",
      keyword: "enum",
      message: `must be one of: ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`,
    });
  }

  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    errors.push({
      path: instancePath || "/",
      keyword: "type",
      message: `must be of type ${Array.isArray(schema.type) ? schema.type.join("|") : schema.type}`,
    });
    return;
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push({
        path: instancePath || "/",
        keyword: "minLength",
        message: `must be at least ${schema.minLength} character(s)`,
      });
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push({
        path: instancePath || "/",
        keyword: "maxLength",
        message: `must be at most ${schema.maxLength} character(s)`,
      });
    }
    if (typeof schema.pattern === "string") {
      const re = new RegExp(schema.pattern, "u");
      if (!re.test(value)) {
        errors.push({
          path: instancePath || "/",
          keyword: "pattern",
          message: `must match pattern /${schema.pattern}/`,
        });
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push({
        path: instancePath || "/",
        keyword: "minimum",
        message: `must be >= ${schema.minimum}`,
      });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push({
        path: instancePath || "/",
        keyword: "maximum",
        message: `must be <= ${schema.maximum}`,
      });
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push({
        path: instancePath || "/",
        keyword: "minItems",
        message: `must contain at least ${schema.minItems} item(s)`,
      });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push({
        path: instancePath || "/",
        keyword: "maxItems",
        message: `must contain at most ${schema.maxItems} item(s)`,
      });
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < value.length; i++) {
        validateNode(value[i], schema.items, rootSchema, `${instancePath}/${i}`, errors);
      }
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          errors.push({
            path: `${instancePath}/${reqKey}`,
            keyword: "required",
            message: `missing required property "${reqKey}"`,
          });
        }
      }
    }

    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [key, propVal] of Object.entries(value)) {
      const childPath = `${instancePath}/${key}`;
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        validateNode(propVal, props[key], rootSchema, childPath, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({
          path: childPath,
          keyword: "additionalProperties",
          message: `unexpected property "${key}"`,
        });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateNode(propVal, schema.additionalProperties, rootSchema, childPath, errors);
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      validateNode(value, sub, rootSchema, instancePath, errors);
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const branchErrors = schema.anyOf.map((sub) => {
      const subErrs = [];
      validateNode(value, sub, rootSchema, instancePath, subErrs);
      return subErrs;
    });
    if (!branchErrors.some((e) => e.length === 0)) {
      errors.push({
        path: instancePath || "/",
        keyword: "anyOf",
        message: "did not match any allowed schema branch",
      });
    }
  }

  // Discriminated-union friendly `oneOf`: if a branch matches the discriminator `const`
  // (e.g. `template: "sensor-calibration"`), report that specific branch's field errors
  // instead of an opaque generic "failed oneOf" message.
  if (Array.isArray(schema.oneOf)) {
    const discriminatorKey =
      typeof schema["x-discriminator"] === "string"
        ? schema["x-discriminator"]
        : typeof schema.discriminator?.propertyName === "string"
          ? schema.discriminator.propertyName
          : null;

    let matchedBranches = [];
    if (discriminatorKey && value && typeof value === "object" && !Array.isArray(value)) {
      const discVal = value[discriminatorKey];
      for (const rawBranch of schema.oneOf) {
        const resolvedBranch =
          typeof rawBranch?.$ref === "string"
            ? resolveJsonPointer(rootSchema, rawBranch.$ref)
            : rawBranch;
        const propConst = resolvedBranch?.properties?.[discriminatorKey]?.const;
        if (propConst !== undefined && deepEqual(discVal, propConst)) {
          matchedBranches.push(resolvedBranch);
        }
      }
    }

    if (matchedBranches.length === 1) {
      validateNode(value, matchedBranches[0], rootSchema, instancePath, errors);
    } else if (matchedBranches.length > 1) {
      errors.push({
        path: instancePath || "/",
        keyword: "oneOf",
        message: `matched ${matchedBranches.length} oneOf variants for "${discriminatorKey}" (expected exactly 1)`,
      });
    } else {
      let validCount = 0;
      for (const sub of schema.oneOf) {
        const subErrs = [];
        validateNode(value, sub, rootSchema, instancePath, subErrs);
        if (subErrs.length === 0) validCount++;
      }
      if (validCount !== 1) {
        errors.push({
          path: instancePath || "/",
          keyword: "oneOf",
          message:
            validCount === 0
              ? discriminatorKey
                ? `unrecognized or invalid "${discriminatorKey}" variant`
                : "did not match any allowed oneOf schema variant"
              : `matched ${validCount} oneOf variants (expected exactly 1)`,
        });
      }
    }
  }

  if (schema.if && typeof schema.if === "object") {
    const ifErrs = [];
    validateNode(value, schema.if, rootSchema, instancePath, ifErrs);
    if (ifErrs.length === 0 && schema.then) {
      validateNode(value, schema.then, rootSchema, instancePath, errors);
    } else if (ifErrs.length > 0 && schema.else) {
      validateNode(value, schema.else, rootSchema, instancePath, errors);
    }
  }
}

const SUPPORTED_TYPES = new Set(["null", "boolean", "string", "number", "integer", "array", "object"]);
const SUPPORTED_KEYWORDS = new Set([
  "$schema", "$id", "$defs", "definitions", "$ref",
  "title", "description", "default", "examples", "x-discriminator", "discriminator",
  "type", "const", "enum",
  "minLength", "maxLength", "pattern",
  "minimum", "maximum",
  "items", "minItems", "maxItems",
  "required", "properties", "additionalProperties",
  "allOf", "anyOf", "oneOf", "if", "then", "else",
]);

function assertSupportedSchema(schema, rootSchema, visitedRefs = new Set()) {
  if (typeof schema === "boolean") {
    throw new ConnectorError("actions", "Boolean JSON Schemas are not supported; use an explicit object schema", 400);
  }
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    throw new ConnectorError("actions", "JSON Schema node must be a plain object", 400);
  }
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) {
      throw new ConnectorError("actions", `Unsupported JSON Schema keyword "${key}" (fail-closed)`, 400);
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || !schema.required.every((k) => typeof k === "string")) {
      throw new ConnectorError("actions", "JSON Schema `required` must be an array of strings", 400);
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    for (const t of types) {
      if (!SUPPORTED_TYPES.has(t)) {
        throw new ConnectorError("actions", `Unsupported JSON Schema type "${t}"`, 400);
      }
    }
  }
  if (typeof schema.pattern === "string") {
    try {
      new RegExp(schema.pattern, "u");
    } catch (err) {
      throw new ConnectorError("actions", `Invalid JSON Schema regex pattern "${schema.pattern}": ${err.message}`, 400);
    }
  }
  if (typeof schema.$ref === "string") {
    if (visitedRefs.has(schema.$ref)) {
      throw new ConnectorError("actions", `Cyclic JSON Schema $ref detected: "${schema.$ref}"`, 400);
    }
    const target = resolveJsonPointer(rootSchema, schema.$ref);
    const nextVisited = new Set(visitedRefs);
    nextVisited.add(schema.$ref);
    assertSupportedSchema(target, rootSchema, nextVisited);
  }
  if (schema.properties && typeof schema.properties === "object") {
    for (const sub of Object.values(schema.properties)) {
      assertSupportedSchema(sub, rootSchema, visitedRefs);
    }
  }
  if (schema.items !== undefined) {
    if (Array.isArray(schema.items)) {
      throw new ConnectorError("actions", "Tuple array `items` schemas are not supported", 400);
    }
    assertSupportedSchema(schema.items, rootSchema, visitedRefs);
  }
  if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
    assertSupportedSchema(schema.additionalProperties, rootSchema, visitedRefs);
  }
  for (const listKey of ["allOf", "anyOf", "oneOf"]) {
    if (Array.isArray(schema[listKey])) {
      for (const sub of schema[listKey]) {
        assertSupportedSchema(sub, rootSchema, visitedRefs);
      }
    }
  }
  for (const condKey of ["if", "then", "else"]) {
    if (schema[condKey] !== undefined) {
      assertSupportedSchema(schema[condKey], rootSchema, visitedRefs);
    }
  }
}

/**
 * Validate a structured JSON payload against a Draft-07 JSON Schema.
 * Always validates against the root schema (no caller-controlled sub-schema bypass).
 */
export function validateJsonSchema(data, schema) {
  const errors = [];
  if (!schema || typeof schema !== "object") {
    return { valid: false, errors: [{ path: "/", keyword: "schema", message: "Schema must be an object" }] };
  }
  validateNode(data, schema, schema, "", errors);
  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Render a validated structured payload into clean, deterministic Markdown sections
 * suitable for Forgejo/GitHub issue bodies, PR descriptions, or wiki entries.
 * Places any attribution `header` FIRST so user-supplied body text cannot forge it.
 */
export function renderStructuredMarkdown(payload, { excludeFields = ["template", "title"], header = "" } = {}) {
  if (!payload || typeof payload !== "object") return header ? `${header}\n` : "";
  const skip = new Set(excludeFields);
  const sections = [];
  if (header) {
    sections.push(header);
  }

  for (const [key, val] of Object.entries(payload)) {
    if (skip.has(key) || val === undefined || val === null || val === "") continue;
    const heading = key
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());

    if (Array.isArray(val)) {
      if (val.length === 0) continue;
      const items = val.map((item) => `- ${typeof item === "object" ? JSON.stringify(item) : String(item)}`).join("\n");
      sections.push(`### ${heading}\n\n${items}`);
    } else if (typeof val === "object") {
      const lines = Object.entries(val)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `- **${k}**: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
        .join("\n");
      if (lines) sections.push(`### ${heading}\n\n${lines}`);
    } else {
      sections.push(`### ${heading}\n\n${String(val)}`);
    }
  }

  return sections.join("\n\n").trim() + "\n";
}

/**
 * Create a connector-agnostic registry of JSON Schema–validated write actions.
 * Validates each action's JSON Schema fail-closed at registration time.
 */
export function createActionRegistry() {
  const actions = new Map();

  function register(actionDef) {
    if (!actionDef || typeof actionDef !== "object") {
      throw new ConnectorError("actions", "actionDef must be an object", 400);
    }
    const {
      id,
      connector = "custom",
      source = connector,
      description = "",
      schema,
      discriminatorKey = null,
      dataBoundary = "local-only",
      authorize = null,
      renderBody = null,
      execute,
    } = actionDef;

    if (typeof id !== "string" || !id.trim()) {
      throw new ConnectorError("actions", "actionDef.id must be a non-empty string", 400);
    }
    if (!schema || typeof schema !== "object") {
      throw new ConnectorError("actions", `action "${id}" requires a JSON Schema object`, 400);
    }
    if (typeof execute !== "function") {
      throw new ConnectorError("actions", `action "${id}" requires an execute() function`, 400);
    }
    const cleanId = id.trim();
    if (actions.has(cleanId)) {
      throw new ConnectorError("actions", `Action "${cleanId}" is already registered`, 409);
    }
    // Fail-closed schema validation at registration time (rejects unsupported keywords, cycles, bad regex)
    assertSupportedSchema(schema, schema);

    const entry = {
      id: cleanId,
      connector: String(connector).trim(),
      source: String(source).trim().toLowerCase(),
      description,
      schema,
      discriminatorKey:
        discriminatorKey ||
        (typeof schema["x-discriminator"] === "string" ? schema["x-discriminator"] : null),
      dataBoundary,
      authorize,
      renderBody,
      execute,
    };
    actions.set(cleanId, entry);
    return entry;
  }

  function get(id) {
    return actions.get(id) ?? null;
  }

  function list() {
    return [...actions.values()].map(({ execute: _exec, renderBody: _render, authorize: _auth, ...meta }) => meta);
  }

  return { register, get, list };
}
