// Thin Next.js App Router route handler adapters for:
//   - `app/wiki/[...slug]/route.ts`
//   - `app/index.json/route.ts`
//   - `app/llms.txt/route.ts`
//
// Usage in Next.js (`app/wiki/[...slug]/route.ts`):
//   import { buildAgentIndex } from "./core.mjs";
//   import { createNextWikiRoute } from "./nextjs-route.mjs";
//   const index = buildAgentIndex({ dir: "/path/to/wiki", base: "/wiki" });
//   export const { GET } = createNextWikiRoute(index, { ... });

import {
  handleIndexRequest,
  handleLlmsTxtRequest,
  handleWikiRequest,
} from "./core.mjs";

/**
 * Create Next.js App Router `GET` handler for `app/wiki/[...slug]/route.ts`.
 * Supports both Next.js 15+ Promise-based `context.params` and sync `params`,
 * and automatically detects `.md` suffix or `Accept: text/markdown`.
 */
export function createNextWikiRoute(index, gateOptions = {}) {
  return {
    async GET(request, context = {}) {
      const resolvedParams = await Promise.resolve(context.params ?? {});
      const slugParam = resolvedParams.slug;
      const joined = Array.isArray(slugParam)
        ? slugParam.join("/")
        : typeof slugParam === "string"
          ? slugParam
          : "";
      const explicitMd = /\.md$/i.test(joined);
      const slug = joined.replace(/\.md$/i, "");

      return handleWikiRequest(request, index, {
        ...gateOptions,
        slug,
        forceMarkdown: explicitMd,
      });
    },
  };
}

/** Create Next.js App Router `GET` handler for `app/index.json/route.ts`. */
export function createNextIndexRoute(index, gateOptions = {}) {
  return {
    async GET(request) {
      return handleIndexRequest(request, index, gateOptions);
    },
  };
}

/** Create Next.js App Router `GET` handler for `app/llms.txt/route.ts`. */
export function createNextLlmsTxtRoute(index, gateOptions = {}) {
  return {
    async GET(request) {
      return handleLlmsTxtRequest(request, index, gateOptions);
    },
  };
}
