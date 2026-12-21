export type AccessTier = "public" | "agent-402" | "private";

export type Agent402Mode = "paywall" | "block";

export interface AccessRule {
  prefix: string;
  tier: AccessTier;
}

export interface NodeProvenance {
  repo: string;
  path: string;
}

export interface OutgoingLink {
  id: string;
  url: string;
  mdUrl: string;
  access: AccessTier;
}

export interface AgentWikiNode {
  id: string;
  type: string;
  relPath: string;
  slug: string;
  url: string;
  mdUrl: string;
  title: string;
  basename: string;
  access: AccessTier;
  excerpt: string;
  frontmatter: Record<string, string | string[]>;
  rawLinks: string[];
  source: string;
  body: string;
  provenance: NodeProvenance;
  links: OutgoingLink[];
}

export interface AgentIndex {
  schema_version: "1.0.0";
  generated_at: string;
  repo: string;
  base: string;
  nodes: AgentWikiNode[];
  bySlug: Map<string, AgentWikiNode>;
  byRoute: Map<string, AgentWikiNode>;
  resolveNote(slugOrPath: string): AgentWikiNode | null;
}

export interface BuildAgentIndexOptions {
  dir: string;
  base?: string;
  repo?: string;
  accessRules?: AccessRule[];
  ignoredDirs?: Set<string>;
}

export interface GateOptions {
  slug?: string;
  forceMarkdown?: boolean;
  agent402Mode?: Agent402Mode;
  validTokens?: string[];
  validPaymentProofs?: string[];
  verifyAuth?: (
    token: string,
    request: Request,
    node: AgentWikiNode | null,
  ) => boolean | Promise<boolean>;
  verifyPayment?: (
    proof: string,
    node: AgentWikiNode,
    request: Request,
  ) => boolean | Promise<boolean>;
  renderHtml?: (node: AgentWikiNode, index: AgentIndex) => string | Promise<string>;
  scheme?: string;
  network?: string;
  asset?: string;
  priceAtomic?: string;
  payTo?: string;
  includePrivate?: boolean;
  siteTitle?: string;
}

export interface IndexMapDocument {
  schema_version: "1.0.0";
  repo: string;
  base: string;
  total: number;
  nodes: Array<{
    id: string;
    type: string;
    label: string;
    url: string;
    md_url: string;
    access: AccessTier;
    excerpt: string;
    provenance: NodeProvenance;
    links: Array<{ id: string; md_url: string; access: AccessTier }>;
  }>;
}

export const WIKILINK_RE: RegExp;
export const CANONICAL_ID_RE: RegExp;
export const DEFAULT_ACCESS_RULES: AccessRule[];

export function slugifySegment(segment: string): string;
export function toCanonicalNodeId(relPath: string, frontmatterType?: string): string;
export function toNoteSlug(relPath: string): string;
export function joinRoute(base: string, suffix: string): string;
export function normalizeName(name: string): string;
export function parseFrontmatter(source: string): {
  data: Record<string, string | string[]>;
  body: string;
};
export function resolveAccessTier(
  relPath: string,
  frontmatter?: Record<string, string | string[]>,
  rules?: AccessRule[],
): AccessTier;
export function buildAgentIndex(options: BuildAgentIndexOptions): AgentIndex;
export function buildIndexMap(
  index: AgentIndex,
  options?: { includePrivate?: boolean },
): IndexMapDocument;
export function renderLlmsTxt(
  index: AgentIndex,
  options?: { includePrivate?: boolean; siteTitle?: string },
): string;
export function buildX402Challenge(
  node: AgentWikiNode,
  gateConfig?: GateOptions,
): { challenge: Record<string, unknown>; headerValue: string };
export function wantsMarkdown(request: Request, explicitMd?: boolean): boolean;
export function renderNoteHtml(node: AgentWikiNode, index: AgentIndex): string;
export function handleWikiRequest(
  request: Request,
  index: AgentIndex,
  options?: GateOptions,
): Promise<Response>;
export function handleIndexRequest(
  request: Request,
  index: AgentIndex,
  options?: GateOptions,
): Promise<Response>;
export function handleLlmsTxtRequest(
  request: Request,
  index: AgentIndex,
  options?: GateOptions,
): Promise<Response>;
