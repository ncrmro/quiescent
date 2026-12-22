import { BARE_ISSUE_TOKEN_RE, type ResolvedConnectorUri } from "@quiescent/connectors";
import { buildWikiIndex, resolveWikiTarget, type WikiIndex } from "./graph.ts";
import { WIKILINK, type WikiOptions } from "./notes.ts";

/**
 * Remark plugin (build-time) that turns:
 * - Obsidian-style `[[Target]]`, `[[Target|alias]]`, and connector URI wikilinks
 *   (`[[fj://org/repo/Path]]`, `[[fj://org/repo#123]]`, `[[custom://...]]`, `[[org/repo#123]]`)
 * - Standard Markdown connector URI links (`[label](fj://org/repo#123)`)
 * - Bare org-scoped issue refs (`org/repo#123`) when `org` is declared in an
 *   Organization note's frontmatter `git_forges`
 * into resolved links. Unresolved wikilinks render as `.wikilink--dead`.
 */

// Minimal mdast shapes — enough to split text nodes without pulling @types/mdast.
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  url?: string;
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

function externalLinkProps(resolved: ResolvedConnectorUri): Record<string, unknown> {
  return {
    className: ["wikilink", "wikilink--external"],
    "data-connector-uri": resolved.uri,
    "data-connector-scheme": resolved.scheme,
    "data-connector-org": resolved.org,
    "data-connector-repo": resolved.repo,
    "data-connector-node-id": resolved.nodeId,
    ...(resolved.implicit ? { "data-connector-implicit": "true" } : {}),
    target: "_blank",
    rel: "noopener noreferrer",
  };
}

/** Linkify bare `org/repo#123` tokens inside plain text segments when org is declared. */
function splitBareOrgRefs(value: string, index: WikiIndex): MdNode[] {
  if (index.uriResolver.organizations.size === 0) {
    return [{ type: "text", value }];
  }
  const re = new RegExp(BARE_ISSUE_TOKEN_RE.source, "gi");
  let match = re.exec(value);
  if (match === null) return [{ type: "text", value }];

  const out: MdNode[] = [];
  let last = 0;
  let matchedAny = false;
  for (; match !== null; match = re.exec(value)) {
    const prefix = match[1] ?? "";
    const token = match[2] ?? "";
    const resolved = index.uriResolver.resolve(token, { allowBarePath: false });
    if (!resolved) continue;

    matchedAny = true;
    const tokenStart = match.index + prefix.length;
    if (tokenStart > last) {
      out.push({ type: "text", value: value.slice(last, tokenStart) });
    }
    last = tokenStart + token.length;
    out.push({
      type: "link",
      url: resolved.href ?? resolved.uri,
      data: { hProperties: externalLinkProps(resolved) },
      children: [{ type: "text", value: token }],
    });
  }
  if (!matchedAny) return [{ type: "text", value }];
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** Split one text node's value into text + link/dead nodes; null if unchanged. */
function splitWikiLinks(value: string, index: WikiIndex, file: string): MdNode[] | null {
  const wikilink = new RegExp(WIKILINK.source, "g");
  let match = wikilink.exec(value);
  if (match === null) {
    const bare = splitBareOrgRefs(value, index);
    return bare.length === 1 && bare[0]?.type === "text" ? null : bare;
  }

  const out: MdNode[] = [];
  let last = 0;
  for (; match !== null; match = wikilink.exec(value)) {
    if (match.index > last) {
      out.push(...splitBareOrgRefs(value.slice(last, match.index), index));
    }
    last = match.index + match[0].length;

    const [target = "", alias] = match[1]!.split("|");
    const trimmedTarget = target.trim();
    const label = (alias ?? trimmedTarget).trim();

    const external = index.uriResolver.resolve(trimmedTarget, { allowBarePath: true });
    if (external) {
      if (external.href) {
        out.push({
          type: "link",
          url: external.href,
          data: { hProperties: externalLinkProps(external) },
          children: [{ type: "text", value: label }],
        });
      } else {
        out.push({ type: "text", value: label });
      }
      continue;
    }

    const url = resolveWikiTarget(trimmedTarget, index);
    if (url) {
      out.push({
        type: "link",
        url,
        data: { hProperties: { className: ["wikilink"] } },
        children: [{ type: "text", value: label }],
      });
    } else {
      console.warn(`[quiescent-wiki] dead link [[${match[1]}]] in ${file}`);
      out.push({
        type: "span",
        data: {
          hName: "span",
          hProperties: {
            className: ["wikilink", "wikilink--dead"],
            title: `unresolved link: ${trimmedTarget}`,
          },
        },
        children: [{ type: "text", value: label }],
      });
    }
  }
  if (last < value.length) {
    out.push(...splitBareOrgRefs(value.slice(last), index));
  }
  return out;
}

function transform(node: MdNode, index: WikiIndex, file: string): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      const split = splitWikiLinks(child.value, index, file);
      if (split) {
        next.push(...split);
        continue;
      }
    }
    // Transform standard Markdown links targeting connector URIs (`[label](fj://org/repo#123)`).
    if (child.type === "link") {
      if (child.url) {
        const external = index.uriResolver.resolve(child.url, { allowBarePath: false });
        if (external && external.href) {
          child.url = external.href;
          child.data = {
            ...(child.data ?? {}),
            hProperties: {
              ...(child.data?.hProperties ?? {}),
              ...externalLinkProps(external),
            },
          };
        }
      }
      next.push(child);
      continue;
    }
    // Don't descend into code; recurse elsewhere.
    if (child.type !== "inlineCode" && child.type !== "code") {
      transform(child, index, file);
    }
    next.push(child);
  }
  node.children = next;
}

export function remarkWikiLinks(options: WikiOptions) {
  return () => {
    const index = buildWikiIndex(options);
    return (tree: MdNode, vfile: { path?: string }) => {
      transform(tree, index, vfile?.path ?? "<unknown>");
    };
  };
}
