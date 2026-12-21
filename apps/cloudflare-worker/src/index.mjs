// Cloudflare Worker entrypoint for Quiescent edge serving.
// Loads the canonical quiescent.policy.json and enforces:
//   - Cache-Control: private, no-store + Vary: Accept, Authorization, X-Payment before CDN cache lookup/store
//   - Boundary tier enforcement (local vs upstream)
//   - x402 402 Payment Required gating via X402_PAY_TO and X402_FACILITATOR_API_KEY secrets
//   - R2 bucket snapshot reads via env.QUIESCENT_SNAPSHOTS

import policy from "../../../quiescent.policy.json" with { type: "json" };
import { createCloudflareWorkerHandler } from "@quiescent/agent-routes/cloudflare";

const handler = createCloudflareWorkerHandler({
  policy,
  bucketBinding: "QUIESCENT_SNAPSHOTS",
  // Keep trustTierHeader: false on public Cloudflare edge so clients cannot spoof X-Client-Tier.
  trustTierHeader: false,
});

export default handler;
