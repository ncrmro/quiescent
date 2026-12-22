import { expect, test } from "@playwright/test";
import { loadExampleAuthEnv } from "../runtime.ts";

const auth = loadExampleAuthEnv();

test.describe("Quiescent × Forgejo cross-org connector wiki E2E", () => {
  test("surfaces open Forgejo issues in both the graph-driven sidebar and inline Markdown/MDX embed, and resolves cross-org URIs", async ({
    page,
    request,
  }, testInfo) => {
    await test.step("auth.reject-anonymous-local-only-wiki", async () => {
      const anonPage = await request.get("/project/orbital-greenhouse");
      expect(anonPage.status()).toBe(401);
      expect(anonPage.headers()["cache-control"]).toContain("no-store");

      const anonGraph = await request.get("/api/graph");
      expect(anonGraph.status()).toBe(200);
      const graphJson = await anonGraph.json();
      expect(graphJson.nodes.every((n: { properties?: { data_boundary?: string } }) => n.properties?.data_boundary === "public")).toBe(true);
    });

    await test.step("wiki.load-project-page", async () => {
      await page.setExtraHTTPHeaders({ Authorization: `Bearer ${auth.QUIESCENT_PKCE_TOKEN}` });
      await page.goto("/project/orbital-greenhouse");
      await expect(page.locator("h1")).toHaveText("Orbital Greenhouse");
    });

    await test.step("uri.verify-cross-org-links", async () => {
      const article = page.getByTestId("wiki-article");

      // 1. Default fj:// cross-org wiki node link
      const partnerWikiLink = article.locator('a[data-connector-uri="fj://partner-labs/wiki/Architecture"]');
      await expect(partnerWikiLink).toHaveText("Partner Labs Architecture");
      await expect(partnerWikiLink).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/partner-labs/wiki/src/branch/main/Architecture.md`,
      );

      // 2. Default fj:// cross-org issue wikilink
      const issueWikiLink = article.locator('a[data-connector-uri="fj://partner-labs/telemetry#1"]').first();
      await expect(issueWikiLink).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/partner-labs/telemetry/issues/1`,
      );

      // 3. Standard Markdown link `[Telemetry Ingest Auth](fj://partner-labs/telemetry#2)`
      const mdLink = article.locator('a[data-connector-uri="fj://partner-labs/telemetry#2"]');
      await expect(mdLink).toHaveText("Telemetry Ingest Auth");
      await expect(mdLink).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/partner-labs/telemetry/issues/2`,
      );

      // 4. Custom connector scheme alias `fj-partner://`
      const customSchemeLink = article.locator('a[data-connector-scheme="fj-partner"]');
      await expect(customSchemeLink).toHaveText("Partner Alias Issue #2");
      await expect(customSchemeLink).toHaveAttribute(
        "data-connector-uri",
        "fj-partner://partner-labs/telemetry#2",
      );
      await expect(customSchemeLink).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/partner-labs/telemetry/issues/2`,
      );

      // 5. Bare `<org>/<repo>#123` resolved automatically via Organization frontmatter
      const barePartnerRef = article.locator(
        'a[data-connector-implicit="true"][data-connector-org="partner-labs"]',
      );
      await expect(barePartnerRef).toHaveText("partner-labs/telemetry#1");
      await expect(barePartnerRef).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/partner-labs/telemetry/issues/1`,
      );

      const bareAcmeRef = article.locator(
        'a[data-connector-implicit="true"][data-connector-org="acme"]',
      );
      await expect(bareAcmeRef).toHaveText("acme/platform#1");
      await expect(bareAcmeRef).toHaveAttribute(
        "href",
        `${auth.FORGEJO_URL}/acme/platform/issues/1`,
      );
    });

    await test.step("ui.verify-inline-issues-embed", async () => {
      const embed = page.getByTestId("inline-issues-embed");
      await expect(embed).toBeVisible();
      await expect(embed).toHaveAttribute("data-repo", "partner-labs/telemetry");
      await expect(embed).toContainText("Calibrate optical sensor array for orbital greenhouse");
      await expect(embed).toContainText("Add PKCE bearer token validation to telemetry ingest");
    });

    await test.step("ui.verify-graph-driven-sidebar", async () => {
      const sidebarIssues = page.getByTestId("sidebar-issues");
      await expect(sidebarIssues).toContainText("Calibrate optical sensor array for orbital greenhouse");
      await expect(sidebarIssues).toContainText("Add PKCE bearer token validation to telemetry ingest");
      await expect(sidebarIssues).toContainText("Automate wiki connector graph sync");

      const sidebarExternal = page.getByTestId("sidebar-external");
      await expect(sidebarExternal).toContainText("Partner Labs Architecture");

      const sidebarNeighbors = page.getByTestId("sidebar-neighbors");
      await expect(sidebarNeighbors).toContainText("Partner Labs");
      await expect(sidebarNeighbors).toContainText("Acme Orbital Systems");
    });

    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach("01-orbital-greenhouse-sidebar-and-embed", {
      body: shot,
      contentType: "image/png",
    });
  });

  test("enforces fail-closed auth and returns live Forgejo + wiki results over API token and PKCE Bearer token", async ({
    page,
    request,
  }, testInfo) => {
    await test.step("auth.reject-unauthenticated-live-search", async () => {
      const unauthRes = await request.get("/api/search/live?q=optical");
      expect(unauthRes.status()).toBe(401);
      expect(unauthRes.headers()["cache-control"]).toContain("private");
      expect(unauthRes.headers()["cache-control"]).toContain("no-store");

      const badRes = await request.get("/api/search/live?q=optical", {
        headers: { Authorization: "Bearer invalid-token-xyz" },
      });
      expect(badRes.status()).toBe(401);
    });

    await test.step("auth.api-token-live-search", async () => {
      const apiRes = await request.get("/api/search/live?q=optical", {
        headers: { Authorization: `Bearer ${auth.QUIESCENT_API_TOKEN}` },
      });
      expect(apiRes.status()).toBe(200);
      const body = await apiRes.json();
      expect(body.authMethod).toBe("api-token");
      expect(body.results.wiki.some((h: { id: string }) => h.id === "Project:orbital-greenhouse")).toBe(true);
      expect(
        body.results.connectors.some(
          (h: { id: string; org: string; repo: string }) =>
            h.id === "ForgejoIssue:partner-labs-telemetry-1" && h.org === "partner-labs" && h.repo === "telemetry",
        ),
      ).toBe(true);
    });

    const livePkceToken = auth.QUIESCENT_PKCE_TOKEN;
    await test.step("auth.pkce-bearer-live-search", async () => {
      const pkceSearchRes = await request.get("/api/search/live?q=PKCE", {
        headers: { Authorization: `Bearer ${livePkceToken}` },
      });
      expect(pkceSearchRes.status()).toBe(200);
      const searchBody = await pkceSearchRes.json();
      expect(searchBody.authMethod).toBe("pkce");
      expect(searchBody.caller).toBe("pkce-demo@acme.localhost");
      expect(
        searchBody.results.connectors.some(
          (h: { id: string }) => h.id === "ForgejoIssue:partner-labs-telemetry-2",
        ),
      ).toBe(true);
    });

    await test.step("boundary.upstream-tier-blocks-live-search", async () => {
      const upstreamRes = await request.get("/api/search/live?q=optical&tier=upstream", {
        headers: { Authorization: `Bearer ${livePkceToken}` },
      });
      expect(upstreamRes.status()).toBe(403);
    });

    await test.step("ui.interactive-live-search-panel", async () => {
      await page.setExtraHTTPHeaders({ Authorization: `Bearer ${livePkceToken}` });
      await page.goto("/project/orbital-greenhouse");
      await page.evaluate((tok) => {
        (window as unknown as { __QUIESCENT_SEARCH_TOKEN__: string }).__QUIESCENT_SEARCH_TOKEN__ = tok;
      }, livePkceToken);

      await page.fill("#live-search-input", "optical");
      await page.click('#live-search-form button[type="submit"]');

      const results = page.locator("#live-search-results");
      await expect(results).toContainText("Calibrate optical sensor array for orbital greenhouse");
      await expect(page.locator("#live-search-meta")).toContainText("pkce");

      const shot = await page.screenshot({ fullPage: true });
      await testInfo.attach("02-live-search-pkce-results", {
        body: shot,
        contentType: "image/png",
      });
    });

    await test.step("write.schema-validated-forgejo-issue-passthrough", async () => {
      // 1. Unauthenticated write -> 401 fail-closed
      const unauthWrite = await request.post("/api/actions/forgejo.create-issue", {
        data: {
          template: "sensor-calibration",
          repo: "partner-labs/telemetry",
          title: "Unauthenticated attempt",
          sensor_model: "OPT-4000",
          calibration_hours: 12,
          summary: "Should be blocked before touching Forgejo.",
        },
      });
      expect(unauthWrite.status()).toBe(401);

      // 2. Schema-invalid payload for chosen `template` key -> 422 before hitting Forgejo
      const invalidWrite = await request.post("/api/actions/forgejo.create-issue", {
        headers: { Authorization: `Bearer ${livePkceToken}` },
        data: {
          template: "sensor-calibration",
          repo: "partner-labs/telemetry",
          title: "Missing required fields",
          calibration_hours: 0,
        },
      });
      expect(invalidWrite.status()).toBe(422);
      const invalidBody = await invalidWrite.json();
      expect(invalidBody.error).toBe("schema_validation_failed");
      expect(invalidBody.errors.some((e: { path: string }) => e.path === "/sensor_model")).toBe(true);
      expect(invalidBody.errors.some((e: { path: string }) => e.path === "/calibration_hours")).toBe(true);

      // 3. PKCE-authenticated, schema-valid write -> 201 Created in real local Forgejo
      const uniqueTitle = `Calibrate OPT-4000 thermal rig (${Date.now()})`;
      const okWrite = await request.post("/api/actions/forgejo.create-issue", {
        headers: { Authorization: `Bearer ${livePkceToken}` },
        data: {
          template: "sensor-calibration",
          repo: "partner-labs/telemetry",
          title: uniqueTitle,
          sensor_model: "OPT-4000",
          calibration_hours: 24,
          summary: "Run full 24-hour thermal calibration and publish baseline curve.",
          related_uris: ["fj://partner-labs/wiki/Architecture"],
        },
      });
      expect(okWrite.status()).toBe(201);
      const created = await okWrite.json();
      expect(created.authMethod).toBe("pkce");
      expect(created.result.number).toBeGreaterThanOrEqual(3);
      expect(created.result.url).toContain(`${auth.FORGEJO_URL}/partner-labs/telemetry/issues/`);
      expect(created.result.node.id).toBe(`ForgejoIssue:partner-labs-telemetry-${created.result.number}`);
      expect(created.renderedBody).toContain("### Sensor Model");
      expect(created.renderedBody).toContain("OPT-4000");

      // Reload wiki page and verify the newly created issue appears live in the inline embed
      await page.reload();
      await expect(page.getByTestId("inline-issues-embed")).toContainText(uniqueTitle);
    });
  });
});
