// Server-agnostic Forgejo connector aligned with Ocean Envoy (`X-WEBAUTH-USER`),
// PKCE Bearer tokens, and @quiescent/auth-pkce `serviceTokenSource` commit attribution.

import { assertSafeConnectorPath, createConnectorClient, toConnectorGraphNode, toLiveHit } from "./core.mjs";
import { DEFAULT_FORGEJO_SCHEME, normalizeConnectorScheme } from "./uri.mjs";

function base64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function createForgejoConnector({
  baseUrl,
  scheme = DEFAULT_FORGEJO_SCHEME,
  name,
  accessToken,
  apiToken,
  getAccessToken,
  webAuthUser,
  serviceToken,
  serviceTokenSource: customTokenSource,
  dataBoundary = "local-only",
  fetch: fetchImpl = globalThis.fetch,
}) {
  const normalizedScheme = normalizeConnectorScheme(scheme, DEFAULT_FORGEJO_SCHEME);
  const connectorName =
    typeof name === "string" && name.trim()
      ? name.trim()
      : normalizedScheme === DEFAULT_FORGEJO_SCHEME
        ? "forgejo"
        : `forgejo:${normalizedScheme}`;

  const client = createConnectorClient({
    service: connectorName,
    baseUrl,
    auth: {
      accessToken,
      apiToken,
      getAccessToken,
      webAuthUser,
      serviceToken,
      serviceTokenSource: customTokenSource,
    },
    fetch: fetchImpl,
  });

  const schemePrefix = normalizedScheme === DEFAULT_FORGEJO_SCHEME ? "" : `${normalizedScheme}-`;

  const connector = {
    name: connectorName,
    source: "forgejo",
    scheme: normalizedScheme,
    baseUrl: client.baseUrl,
    dataBoundary,

    /** List repositories accessible to the caller (or under an organization/user). */
    async listRepos({ owner, page = 1, limit = 50 } = {}) {
      const endpoint = owner
        ? `/api/v1/users/${encodeURIComponent(owner)}/repos`
        : `/api/v1/user/repos`;
      const repos = await client.request(endpoint, { query: { page, limit } });
      return Array.isArray(repos) ? repos : [];
    },

    /** List issues for a repository. */
    async listIssues(owner, repo, { state = "open", page = 1, limit = 50 } = {}) {
      const data = await client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
        { query: { state, type: "issues", page, limit } },
      );
      return Array.isArray(data) ? data : [];
    },

    /** Fetch a single issue by number. */
    async getIssue(owner, repo, number) {
      return client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(String(number))}`,
      );
    },

    /** Create an issue in `owner/repo` using the connector's configured Forgejo credentials. */
    async createIssue(owner, repo, { title, body = "", labels, assignees, ref } = {}) {
      if (!title || typeof title !== "string" || !title.trim()) {
        throw new Error("[forgejo] issue title is required");
      }
      return client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
        {
          method: "POST",
          body: {
            title: title.trim(),
            body,
            ...(Array.isArray(labels) ? { labels } : {}),
            ...(Array.isArray(assignees) ? { assignees } : {}),
            ...(ref ? { ref } : {}),
          },
        },
      );
    },

    /** Create a pull request in `owner/repo` using the connector's configured Forgejo credentials. */
    async createPullRequest(owner, repo, { title, head, base = "main", body = "", assignees, labels } = {}) {
      if (!title || typeof title !== "string" || !title.trim()) {
        throw new Error("[forgejo] pull request title is required");
      }
      if (!head || typeof head !== "string" || !head.trim()) {
        throw new Error("[forgejo] pull request head branch is required");
      }
      return client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
        {
          method: "POST",
          body: {
            title: title.trim(),
            head: head.trim(),
            base,
            body,
            ...(Array.isArray(assignees) ? { assignees } : {}),
            ...(Array.isArray(labels) ? { labels } : {}),
          },
        },
      );
    },

    /** Search repositories via Forgejo `/api/v1/repos/search`. */
    async searchRepos({ query = "", limit = 20, page = 1 } = {}) {
      const data = await client.request("/api/v1/repos/search", {
        query: { q: query, limit, page },
      });
      if (Array.isArray(data?.data)) return data.data;
      return Array.isArray(data) ? data : [];
    },

    /** Search issues across accessible repositories via Forgejo `/api/v1/repos/issues/search`. */
    async searchIssues({ query = "", state = "open", owner, repo, limit = 20, page = 1 } = {}) {
      const data = await client.request("/api/v1/repos/issues/search", {
        query: {
          q: query,
          state,
          type: "issues",
          ...(owner ? { owner } : {}),
          ...(repo ? { repo } : {}),
          limit,
          page,
        },
      });
      return Array.isArray(data) ? data : [];
    },

    /**
     * Live search across Forgejo issues and repositories, returning normalized
     * Quiescent search hits with canonical node IDs and URIs.
     */
    async search({ query = "", limit = 10, state = "open", owner, repo } = {}) {
      const q = String(query ?? "").trim();
      if (!q) return [];
      const [issues, repos] = await Promise.all([
        connector.searchIssues({ query: q, state, owner, repo, limit }),
        owner && repo
          ? Promise.resolve([])
          : connector.searchRepos({ query: q, limit: Math.min(limit, 5) }),
      ]);

      const hits = [];
      for (const issue of issues) {
        const fullName =
          issue.repository?.full_name ||
          (owner && repo ? `${owner}/${repo}` : "");
        const [issueOrg, issueRepo] = fullName.split("/");
        if (!issueOrg || !issueRepo) continue;
        const [node] = connector.issuesToGraphNodes(issueOrg, issueRepo, [issue]);
        hits.push(
          toLiveHit(node, {
            snippet: (issue.body || issue.title || "").slice(0, 200),
            score: 1.0,
            org: issueOrg,
            repo: issueRepo,
            number: issue.number,
            state: issue.state,
          }),
        );
      }

      for (const r of repos) {
        const repoOrg = r.owner?.login || r.owner?.username || (r.full_name || "").split("/")[0] || "unknown";
        const repoName = r.name || (r.full_name || "").split("/")[1] || "unknown";
        if (owner && repoOrg.toLowerCase() !== String(owner).toLowerCase()) continue;
        const uri = `${normalizedScheme}://${repoOrg}/${repoName}`;
        const node = toConnectorGraphNode({
          connector: connectorName,
          type: "ForgejoRepo",
          slug: `${schemePrefix}${repoOrg}-${repoName}`,
          label: r.full_name || `${repoOrg}/${repoName}`,
          text: r.description || "",
          dataBoundary,
          properties: {
            source: "forgejo",
            scheme: normalizedScheme,
            uri,
            org: repoOrg,
            owner: repoOrg,
            repo: repoName,
            url: r.html_url ?? `${client.baseUrl}/${repoOrg}/${repoName}`,
          },
          provenancePath: `${repoOrg}/${repoName}`,
        });
        hits.push(
          toLiveHit(node, {
            snippet: (r.description || r.full_name || "").slice(0, 200),
            score: 0.8,
            org: repoOrg,
            repo: repoName,
          }),
        );
      }

      return hits.slice(0, limit);
    },

    /** List pull requests for a repository. */
    async listPullRequests(owner, repo, { state = "open", page = 1, limit = 50 } = {}) {
      const data = await client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
        { query: { state, page, limit } },
      );
      return Array.isArray(data) ? data : [];
    },

    /** Read raw file content at a specific ref (default: `main`). */
    async getRawFile(owner, repo, filePath, { ref = "main" } = {}) {
      const safeRel = assertSafeConnectorPath("forgejo", filePath).replace(/^\/+/, "");
      const encodedPath = safeRel
        .split("/")
        .map(encodeURIComponent)
        .join("/");
      return client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/raw/${encodedPath}`,
        { query: { ref }, raw: true },
      );
    },

    /**
     * Commit a file update attributed to `user` via `@quiescent/auth-pkce` `serviceTokenSource`.
     * Fails closed with `MissingAuthorEmailError` if `user.email` is missing/blank.
     */
    async commitFile({ owner, repo, filePath, content, message, branch = "main", sha, user }) {
      if (!client.tokenSource) {
        throw new Error("[forgejo] serviceToken or serviceTokenSource is required for commitFile");
      }
      const safeRel = assertSafeConnectorPath("forgejo", filePath).replace(/^\/+/, "");
      const { token, author } = await client.tokenSource.getCommitIdentity(user);
      const encodedPath = safeRel
        .split("/")
        .map(encodeURIComponent)
        .join("/");

      const method = sha ? "PUT" : "POST";
      return client.request(
        `/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
        {
          method,
          headers: {
            Authorization: `token ${token}`,
          },
          body: {
            branch,
            content: base64EncodeUtf8(content),
            message: `${message}\n\nCo-authored-by: ${author.name} <${author.email}>`,
            author,
            committer: author,
            ...(sha ? { sha } : {}),
          },
        },
      );
    },

    /** O(1) headline stats (open issues across orgs + accessible repos via X-Total-Count). */
    async stats({ timeoutMs } = {}) {
      const reqOpts = timeoutMs ? { timeoutMs, returnHeaders: true } : { returnHeaders: true };
      const [issuesRes, reposRes] = await Promise.all([
        client.request("/api/v1/repos/issues/search", {
          ...reqOpts,
          query: { state: "open", type: "issues", limit: 1 },
        }),
        client.request("/api/v1/user/repos", {
          ...reqOpts,
          query: { limit: 1 },
        }),
      ]);
      const parseHeaderCount = (res) => {
        const rawHeader = res?.headers?.get?.("x-total-count");
        const parsed = Number.parseInt(rawHeader ?? "", 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
      };
      const openIssues = parseHeaderCount(issuesRes);
      const repos = parseHeaderCount(reposRes);
      const degraded = openIssues === null || repos === null;
      return {
        source: "forgejo",
        status: degraded ? "degraded" : "ok",
        counts: {
          ...(openIssues !== null ? { open_issues: openIssues } : {}),
          ...(repos !== null ? { repos } : {}),
        },
        updatedAt: new Date().toISOString(),
      };
    },

    /** Project Forgejo issues into canonical Quiescent graph nodes. */
    issuesToGraphNodes(owner, repo, issues = []) {
      return issues.map((issue) =>
        toConnectorGraphNode({
          connector: connectorName,
          type: "ForgejoIssue",
          slug: `${schemePrefix}${owner}-${repo}-${issue.number}`,
          label: `#${issue.number} ${issue.title}`,
          text: issue.body || "",
          dataBoundary,
          properties: {
            source: "forgejo",
            scheme: normalizedScheme,
            uri: `${normalizedScheme}://${owner}/${repo}#${issue.number}`,
            org: owner,
            owner,
            repo,
            number: issue.number,
            state: issue.state,
            labels: Array.isArray(issue.labels) ? issue.labels.map((l) => l.name || l) : [],
            url: issue.html_url ?? `${client.baseUrl}/${owner}/${repo}/issues/${issue.number}`,
          },
          provenancePath: `${owner}/${repo}/issues/${issue.number}`,
        }),
      );
    },
  };

  return connector;
}
