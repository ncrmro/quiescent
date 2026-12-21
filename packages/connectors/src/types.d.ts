export interface ConnectorAuthOptions {
  accessToken?: string;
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
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  userId?: string;
  clientName?: string;
  fetch?: typeof fetch;
}): {
  name: "jellyfin";
  baseUrl: string;
  getLibraries(userId?: string): Promise<Record<string, unknown>[]>;
  getItems(opts?: Record<string, unknown>): Promise<{ totalRecordCount: number; items: Record<string, unknown>[] }>;
  getPlaybackState(userId?: string): Promise<Record<string, unknown>[]>;
  toGraphNodes(items?: Record<string, unknown>[]): ConnectorGraphNode[];
  toGraph(items?: Record<string, unknown>[]): ConnectorGraphProjection;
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

export function createForgejoConnector(options: {
  baseUrl: string;
  accessToken?: string;
  getAccessToken?: () => string | Promise<string | null | undefined>;
  webAuthUser?: string;
  serviceToken?: string;
  serviceTokenSource?: ConnectorAuthOptions["serviceTokenSource"];
  fetch?: typeof fetch;
}): {
  name: "forgejo";
  baseUrl: string;
  listRepos(opts?: { owner?: string; page?: number; limit?: number }): Promise<Record<string, unknown>[]>;
  listIssues(owner: string, repo: string, opts?: { state?: string; page?: number; limit?: number }): Promise<Record<string, unknown>[]>;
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
