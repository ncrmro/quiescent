// Thin Astro endpoint adapter for `src/pages/[...slug].md.ts` (and optional
// content-negotiated `src/pages/[...slug].ts`).
//
// Usage in Astro (`src/pages/[...slug].md.ts`):
//   export const prerender = false; // required for dynamic 402/403 auth gating
//   import { buildAgentIndex } from "./core.mjs";
//   import { createAstroMdRoute } from "./astro-md-route.mjs";
//   const index = buildAgentIndex({ dir: "/path/to/wiki" });
//   export const { GET, getStaticPaths } = createAstroMdRoute(index, { ... });

import { handleWikiRequest } from "./core.mjs";

/**
 * Create Astro `GET` and `getStaticPaths` exports for `src/pages/[...slug].md.ts`.
 * `getStaticPaths()` intentionally only enumerates `public` notes so static
 * builds never emit `private` or `agent-402` markdown into public assets.
 */
export function createAstroMdRoute(index, gateOptions = {}) {
  return {
    async GET(context) {
      const slug = context.params?.slug;
      return handleWikiRequest(context.request, index, {
        ...gateOptions,
        slug,
        forceMarkdown: true,
      });
    },
    getStaticPaths() {
      return index.nodes
        .filter((node) => node.access === "public")
        .map((node) => ({
          params: { slug: node.slug },
          props: { nodeId: node.id },
        }));
    },
  };
}

/**
 * Create an Astro SSR route (`src/pages/[...slug].ts`) that performs
 * Accept-header content negotiation (HTML for browsers, Markdown/402/403 for agents).
 */
export function createAstroNegotiatedRoute(index, gateOptions = {}) {
  return {
    async GET(context) {
      const slug = context.params?.slug;
      return handleWikiRequest(context.request, index, {
        ...gateOptions,
        slug,
        forceMarkdown: false,
      });
    },
  };
}
