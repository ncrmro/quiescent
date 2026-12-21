// Thin Astro endpoint adapters for `src/pages/index.json.ts` and `src/pages/llms.txt.ts`.
//
// Usage in Astro (`src/pages/index.json.ts`):
//   export const prerender = false;
//   export const { GET } = createAstroIndexRoute(index, { validTokens: [...] });
//
// Usage in Astro (`src/pages/llms.txt.ts`):
//   export const prerender = false;
//   export const { GET } = createAstroLlmsTxtRoute(index, { siteTitle: "ncrmro/wiki" });

import { handleIndexRequest, handleLlmsTxtRequest } from "./core.mjs";

/** Create Astro `GET` handler for `/index.json`. */
export function createAstroIndexRoute(index, gateOptions = {}) {
  return {
    async GET(context) {
      return handleIndexRequest(context.request, index, gateOptions);
    },
  };
}

/** Create Astro `GET` handler for `/llms.txt`. */
export function createAstroLlmsTxtRoute(index, gateOptions = {}) {
  return {
    async GET(context) {
      return handleLlmsTxtRequest(context.request, index, gateOptions);
    },
  };
}
