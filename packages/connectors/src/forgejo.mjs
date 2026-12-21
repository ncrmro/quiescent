// Server-agnostic Forgejo connector aligned with Ocean Envoy (`X-WEBAUTH-USER`),
// PKCE Bearer tokens, and @quiescent/auth-pkce `serviceTokenSource` commit attribution.

import { assertSafeConnectorPath, createConnectorClient, toConnectorGraphNode } from "./core.mjs";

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
  accessToken,
  getAccessToken,
  webAuthUser,
  serviceToken,
  serviceTokenSource: customTokenSource,
  fetch: fetchImpl = globalThis.fetch,
}) {
  const client = createConnectorClient({
    service: "forgejo",
    baseUrl,
    auth: {
      accessToken,
      getAccessToken,
      webAuthUser,
      serviceToken,
      serviceTokenSource: customTokenSource,
    },
    fetch: fetchImpl,
  });

  return {
    name: "forgejo",
    baseUrl: client.baseUrl,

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

    /** Project Forgejo issues into canonical Quiescent graph nodes. */
    issuesToGraphNodes(owner, repo, issues = []) {
      return issues.map((issue) =>
        toConnectorGraphNode({
          connector: "forgejo",
          type: "ForgejoIssue",
          slug: `${owner}-${repo}-${issue.number}`,
          label: `#${issue.number} ${issue.title}`,
          text: issue.body || "",
          properties: {
            owner,
            repo,
            number: issue.number,
            state: issue.state,
            url: issue.html_url ?? null,
          },
          provenancePath: `${owner}/${repo}/issues/${issue.number}`,
        }),
      );
    },
  };
}
