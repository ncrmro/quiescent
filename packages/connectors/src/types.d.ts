export interface ConnectorAuthOptions {
  accessToken?: string;
  apiToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  apiKey?: string;
  apiKeyHeader?: string;
  webAuthUser?: string;
  serviceToken?: string;
  serviceTokenSource?: {
    getCommitIdentity(user: { id?: string; name?: string; email?: string }): Promise<{
      token: string;
      author: { name: string; email: string };
    }>;
  };
}

export interface ConnectorGraphNode {
  id: string;
  type: string;
  label: string;
  text: string;
  properties: Record<string, unknown>;
  provenance: { repo: string; path: string };
}

export interface ConnectorGraphEdge {
  id: string;
  from: string;
  to: string;
  type: string;
  properties: Record<string, unknown>;
  provenance: { repo: string; path: string };
}

export interface ConnectorGraphProjection {
  nodes: ConnectorGraphNode[];
  edges: ConnectorGraphEdge[];
  source?: string;
  connector?: string;
  defaultBoundary?: string;
}

export interface QuiescentGraphLike {
  schema_version?: string;
  root: string;
  nodes: ConnectorGraphNode[];
  edges: ConnectorGraphEdge[];
}

export type ConnectorVisibility = "private" | "public";

export interface ConnectorPlugin<TInput = unknown> {
  name: string;
  source: string;
  defaultBoundary?: string;
  visibility?: ConnectorVisibility;
  toGraph(input?: TInput): ConnectorGraphProjection;
  [key: string]: unknown;
}

export interface ConnectorRegistry {
  register<TInput = unknown>(connectorPlugin: ConnectorPlugin<TInput>): ConnectorPlugin<TInput>;
  get(name: string): ConnectorPlugin | undefined;
  list(options?: { visibility?: ConnectorVisibility }): ConnectorPlugin[];
  mergeGraphs(
    baseGraph: QuiescentGraphLike | null | undefined,
    projections: ConnectorGraphProjection[],
    options?: { defaultBoundary?: string },
  ): QuiescentGraphLike;
}

export function mergeGraphs(
  baseGraph: QuiescentGraphLike | null | undefined,
  projections: ConnectorGraphProjection[],
  options?: { defaultBoundary?: string },
): QuiescentGraphLike;

export function createConnectorRegistry(): ConnectorRegistry;

export class ConnectorError extends Error {
  service: string;
  status: number;
  url: string;
  body: string;
  constructor(service: string, message: string, status?: number, url?: string, body?: string);
}

export function createConnectorClient(options: {
  service: string;
  baseUrl: string;
  auth?: ConnectorAuthOptions;
  defaultHeaders?: Record<string, string>;
  fetch?: typeof fetch;
}): {
  service: string;
  baseUrl: string;
  tokenSource: ConnectorAuthOptions["serviceTokenSource"] | null;
  request<T = unknown>(
    reqPath: string,
    opts?: {
      method?: string;
      query?: Record<string, unknown> | null;
      headers?: Record<string, string>;
      body?: unknown;
      raw?: boolean;
    },
  ): Promise<T>;
};

export function toConnectorGraphNode(opts: {
  connector: string;
  type: string;
  slug: string;
  label?: string;
  text?: string;
  properties?: Record<string, unknown>;
  provenancePath?: string;
  dataBoundary?: string;
}): ConnectorGraphNode;

export function toConnectorGraphEdge(opts: {
  connector: string;
  from: string;
  to: string;
  type: string;
  properties?: Record<string, unknown>;
  provenancePath?: string;
}): ConnectorGraphEdge;

export function createJellyfinConnector(options: {
  baseUrl: string;
  scheme?: string;
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  userId?: string;
  clientName?: string;
  dataBoundary?: string;
  fetch?: typeof fetch;
}): {
  name: "jellyfin";
  source: "jellyfin";
  scheme: string;
  baseUrl: string;
  dataBoundary: string;
  getLibraries(userId?: string): Promise<Record<string, unknown>[]>;
  getItems(opts?: Record<string, unknown>): Promise<{ totalRecordCount: number; items: Record<string, unknown>[] }>;
  getPlaybackState(userId?: string): Promise<Record<string, unknown>[]>;
  setFavorite(itemId: string, isFavorite?: boolean, userId?: string): Promise<Record<string, unknown>>;
  search(opts?: { query?: string; limit?: number; userId?: string }): Promise<LiveSearchHit[]>;
  toGraphNodes(items?: Record<string, unknown>[]): ConnectorGraphNode[];
  toGraph(items?: Record<string, unknown>[]): ConnectorGraphProjection;
};

export function createImmichConnector(options: {
  baseUrl: string;
  scheme?: string;
  name?: string;
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  dataBoundary?: string;
  fetch?: typeof fetch;
}): {
  name: string;
  source: "immich";
  scheme: string;
  baseUrl: string;
  dataBoundary: string;
  ping(): Promise<Record<string, unknown>>;
  listAlbums(opts?: { shared?: boolean }): Promise<Record<string, unknown>[]>;
  getAlbum(albumId: string): Promise<Record<string, unknown>>;
  createAlbum(opts: { albumName: string; description?: string; assetIds?: string[] }): Promise<Record<string, unknown>>;
  deleteAlbum(albumId: string): Promise<unknown>;
  listPeople(): Promise<Record<string, unknown>[]>;
  searchMetadata(opts?: {
    query?: string;
    description?: string;
    city?: string;
    withExif?: boolean;
    page?: number;
    size?: number;
  }): Promise<Record<string, unknown>[]>;
  findAssets(opts?: {
    query?: string;
    location?: string;
    limit?: number;
    maxPages?: number;
  }): Promise<Record<string, unknown>[]>;
  fetchThumbnail(assetId: string): Promise<{ contentType: string; bytes: Uint8Array } | null>;
  search(opts?: { query?: string; limit?: number }): Promise<LiveSearchHit[]>;
  albumsToGraphNodes(albums?: Record<string, unknown>[]): ConnectorGraphNode[];
  assetsToGraphNodes(assets?: Record<string, unknown>[]): ConnectorGraphNode[];
  toGraph(opts?: {
    albums?: Record<string, unknown>[];
    assets?: Record<string, unknown>[];
    people?: Record<string, unknown>[];
  }): ConnectorGraphProjection;
};

export type ArrKind = "sonarr" | "radarr" | "lidarr" | "prowlarr";

export function createArrConnector(options: {
  kind: ArrKind;
  baseUrl: string;
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  fetch?: typeof fetch;
}): {
  name: ArrKind;
  kind: ArrKind;
  baseUrl: string;
  getSystemStatus(): Promise<Record<string, unknown>>;
  getCatalog(): Promise<Record<string, unknown>[]>;
  getQueue(opts?: { page?: number; pageSize?: number }): Promise<{ totalRecords: number; records: Record<string, unknown>[] }>;
  diagnoseTitle(query: string): Promise<{
    service: ArrKind;
    query: string;
    inCatalog: boolean;
    inQueue: boolean;
    catalogMatches: Record<string, unknown>[];
    queueMatches: Record<string, unknown>[];
  }>;
  toGraphNodes(items?: Record<string, unknown>[]): ConnectorGraphNode[];
  toGraph(items?: Record<string, unknown>[]): ConnectorGraphProjection;
};

export interface LiveSearchHit {
  id: string;
  type: string;
  label: string;
  snippet: string;
  url: string | null;
  uri: string;
  source: string;
  connector: string;
  scheme: string;
  org: string;
  repo: string;
  number?: number;
  state?: string;
  data_boundary: string;
  score: number;
  provenance: { repo: string; path: string };
}

export function createForgejoConnector(options: {
  baseUrl: string;
  scheme?: string;
  name?: string;
  accessToken?: string;
  apiToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  webAuthUser?: string;
  serviceToken?: string;
  serviceTokenSource?: ConnectorAuthOptions["serviceTokenSource"];
  dataBoundary?: string;
  fetch?: typeof fetch;
}): {
  name: string;
  source: "forgejo";
  scheme: string;
  baseUrl: string;
  dataBoundary: string;
  listRepos(opts?: { owner?: string; page?: number; limit?: number }): Promise<Record<string, unknown>[]>;
  listIssues(owner: string, repo: string, opts?: { state?: string; page?: number; limit?: number }): Promise<Record<string, unknown>[]>;
  getIssue(owner: string, repo: string, number: number | string): Promise<Record<string, unknown>>;
  createIssue(
    owner: string,
    repo: string,
    opts: {
      title: string;
      body?: string;
      labels?: number[];
      assignees?: string[];
      ref?: string;
      authToken?: string;
      authScheme?: string;
    },
  ): Promise<Record<string, unknown>>;
  createPullRequest(
    owner: string,
    repo: string,
    opts: {
      title: string;
      head: string;
      base?: string;
      body?: string;
      assignees?: string[];
      labels?: number[];
      authToken?: string;
      authScheme?: string;
    },
  ): Promise<Record<string, unknown>>;
  searchRepos(opts?: { query?: string; limit?: number; page?: number }): Promise<Record<string, unknown>[]>;
  searchIssues(opts?: { query?: string; state?: string; owner?: string; repo?: string; limit?: number; page?: number }): Promise<Record<string, unknown>[]>;
  search(opts?: { query?: string; limit?: number; state?: string; owner?: string; repo?: string }): Promise<LiveSearchHit[]>;
  listPullRequests(owner: string, repo: string, opts?: { state?: string; page?: number; limit?: number }): Promise<Record<string, unknown>[]>;
  getRawFile(owner: string, repo: string, filePath: string, opts?: { ref?: string }): Promise<string>;
  commitFile(opts: {
    owner: string;
    repo: string;
    filePath: string;
    content: string;
    message: string;
    branch?: string;
    sha?: string;
    user: { id?: string; name?: string; email?: string };
  }): Promise<Record<string, unknown>>;
  issuesToGraphNodes(owner: string, repo: string, issues?: Record<string, unknown>[]): ConnectorGraphNode[];
};

export interface ConnectorUriConfig {
  scheme?: string;
  alias?: string;
  name?: string;
  source?: string;
  baseUrl?: string;
  defaultRef?: string;
  dataBoundary?: string;
  connector?: unknown;
}

export interface OrgGitForgeBinding {
  scheme: string;
  org: string;
  defaultRepo: string | null;
  baseUrl: string | null;
  organizationNodeId?: string | null;
}

export interface ParsedConnectorUri {
  raw: string;
  implicit: boolean;
  scheme: string;
  org: string;
  repo: string;
  kind: "issue" | "path" | "repo";
  number?: number;
  path?: string;
  organizationNodeId?: string | null;
}

export interface ResolvedConnectorUri extends ParsedConnectorUri {
  uri: string;
  connector: string;
  source: string;
  dataBoundary: string;
  baseUrl: string | null;
  href: string | null;
  nodeType: string;
  nodeSlug: string;
  nodeId: string;
  label: string;
  provenancePath: string;
  syntax?: "wikilink" | "markdown" | "bare";
  displayLabel?: string;
}

export interface ConnectorUriResolver {
  schemes: Map<string, ConnectorUriConfig>;
  organizations: Map<string, OrgGitForgeBinding>;
  hasScheme(scheme: string): boolean;
  getSchemeConfig(scheme: string): ConnectorUriConfig | null;
  getOrgBinding(org: string): OrgGitForgeBinding | null;
  parse(rawTarget: string, opts?: { allowBarePath?: boolean }): ParsedConnectorUri | null;
  resolve(rawTarget: string, opts?: { allowBarePath?: boolean }): ResolvedConnectorUri | null;
  extractFromText(text: string): ResolvedConnectorUri[];
}

export const DEFAULT_FORGEJO_SCHEME: "fj";
export const BARE_ISSUE_TOKEN_RE: RegExp;
export function normalizeConnectorScheme(scheme?: string, fallback?: string): string;
export function extractOrgGitForges(frontmatter?: Record<string, unknown>, fallbackOrgSlug?: string): OrgGitForgeBinding[];
export function createConnectorUriResolver(opts?: {
  connectors?: ConnectorUriConfig[];
  organizations?: Array<{
    slug?: string;
    org?: string;
    id?: string;
    nodeId?: string;
    frontmatter?: Record<string, unknown>;
    gitForges?: OrgGitForgeBinding[];
  }>;
}): ConnectorUriResolver;
export function toConnectorUriGraphNode(resolved: ResolvedConnectorUri): ConnectorGraphNode;
export function toConnectorUriGraphEdge(
  fromNodeId: string,
  resolved: ResolvedConnectorUri,
  provenance?: { repo?: string; path?: string },
): ConnectorGraphEdge;

export function createGrafanaConnector(options: {
  baseUrl: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  serviceToken?: string;
  orgId?: number | string;
  fetch?: typeof fetch;
}): {
  name: "grafana";
  baseUrl: string;
  listDashboards(opts?: { query?: string; tag?: string; limit?: number }): Promise<Record<string, unknown>[]>;
  getDashboard(uid: string): Promise<Record<string, unknown>>;
  listPanels(uid: string): Promise<Record<string, unknown>[]>;
  queryDatasource(opts: {
    datasourceUid: string;
    rawSql: string;
    refId?: string;
    from?: string;
    to?: string;
    format?: string;
  }): Promise<Record<string, unknown>>;
  dashboardsToGraphNodes(dashboards?: Record<string, unknown>[]): ConnectorGraphNode[];
};
