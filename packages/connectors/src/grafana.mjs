// Server-agnostic Grafana connector aligned with ncrmro/data-lake's ETL-only resident pattern.
// Supports PKCE Bearer tokens, Grafana Service Account tokens, and read-only datasource queries
// (e.g., querying Quack / DuckLake dashboards without exposing raw cluster credentials).

import { createConnectorClient, toConnectorGraphNode } from "./core.mjs";

export function createGrafanaConnector({
  baseUrl,
  accessToken,
  getAccessToken,
  serviceToken,
  orgId,
  fetch: fetchImpl = globalThis.fetch,
}) {
  const client = createConnectorClient({
    service: "grafana",
    baseUrl,
    auth: {
      accessToken: accessToken || serviceToken,
      getAccessToken,
    },
    defaultHeaders: orgId ? { "X-Grafana-Org-Id": String(orgId) } : {},
    fetch: fetchImpl,
  });

  return {
    name: "grafana",
    baseUrl: client.baseUrl,

    /** Search dashboards by query string or tag. */
    async listDashboards({ query, tag, limit = 50 } = {}) {
      const results = await client.request("/api/search", {
        query: {
          type: "dash-db",
          query,
          tag,
          limit,
        },
      });
      return Array.isArray(results) ? results : [];
    },

    /** Fetch a full dashboard document by UID. */
    async getDashboard(uid) {
      if (!uid) throw new Error("[grafana] dashboard uid is required");
      return client.request(`/api/dashboards/uid/${encodeURIComponent(uid)}`);
    },

    /** Extract flattened panel metadata from a dashboard UID. */
    async listPanels(uid) {
      const doc = await this.getDashboard(uid);
      const panels = Array.isArray(doc?.dashboard?.panels) ? doc.dashboard.panels : [];
      const flat = [];
      for (const p of panels) {
        if (p.type === "row" && Array.isArray(p.panels)) {
          for (const child of p.panels) flat.push(child);
        } else {
          flat.push(p);
        }
      }
      return flat.map((p) => ({
        id: p.id,
        title: p.title || `Panel ${p.id}`,
        type: p.type,
        datasourceUid: p.datasource?.uid ?? null,
        targets: Array.isArray(p.targets) ? p.targets : [],
      }));
    },

    /**
     * Execute a read-only Grafana `/api/ds/query` datasource query (e.g., DuckDB/Quack SQL).
     */
    async queryDatasource({
      datasourceUid,
      rawSql,
      refId = "A",
      from = "now-30d",
      to = "now",
      format = "table",
    }) {
      if (!datasourceUid || !rawSql) {
        throw new Error("[grafana] datasourceUid and rawSql are required");
      }
      return client.request("/api/ds/query", {
        method: "POST",
        body: {
          from,
          to,
          queries: [
            {
              refId,
              datasource: { uid: datasourceUid },
              rawSql,
              format,
            },
          ],
        },
      });
    },

    /** Project Grafana dashboards into canonical Quiescent graph nodes. */
    dashboardsToGraphNodes(dashboards = []) {
      return dashboards.map((d) =>
        toConnectorGraphNode({
          connector: "grafana",
          type: "GrafanaDashboard",
          slug: d.uid || d.title,
          label: d.title || d.uid,
          text: Array.isArray(d.tags) ? `Tags: ${d.tags.join(", ")}` : "",
          properties: {
            uid: d.uid,
            url: d.url ?? null,
            folderTitle: d.folderTitle ?? null,
            tags: d.tags ?? [],
          },
          provenancePath: `dashboards/${d.uid}`,
        }),
      );
    },
  };
}
