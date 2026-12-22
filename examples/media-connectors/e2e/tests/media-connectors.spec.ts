import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_FILE = path.resolve(__dirname, "..", "..", ".local", "dev-auth.env");

function loadAuth(): Record<string, string> {
  const out: Record<string, string> = {};
  if (fs.existsSync(AUTH_FILE)) {
    for (const line of fs.readFileSync(AUTH_FILE, "utf8").split(/\r?\n/)) {
      const m = line.match(/^export\s+([A-Z0-9_]+)="(.*)"$/);
      if (m) out[m[1]!] = m[2]!;
    }
  }
  return out;
}

const auth = loadAuth();

test.describe("Quiescent × Home (Immich plants + Jellyfin movie/album + Forgejo) E2E", () => {
  test("Home wiki page & thumbnail proxy fail closed anonymously and render Immich 'home + plants' + Jellyfin spotlight when authenticated", async ({
    page,
    request,
  }, testInfo) => {
    // 0. Anonymous requests to Home page and thumbnail proxy fail closed (401 + private, no-store)
    const anonHome = await request.get("/home/home");
    expect(anonHome.status()).toBe(401);
    expect(anonHome.headers()["cache-control"]).toContain("private");
    expect(anonHome.headers()["cache-control"]).toContain("no-store");

    const anonThumb = await request.get("/api/media/immich/00000000-0000-0000-0000-000000000000/thumbnail");
    expect(anonThumb.status()).toBe(401);

    // Authenticate browser context (covers both document and proxied thumbnail <img> requests)
    await page.setExtraHTTPHeaders({
      Authorization: `Bearer ${auth.QUIESCENT_PKCE_TOKEN}`,
    });

    await page.goto("/home/home");
    await expect(page.locator("h1")).toHaveText("Home");

    // 1. Immich "home" + "plants" gallery section shows the 3 plant photos and excludes the non-plant garage photo
    const gallery = page.getByTestId("immich-home-plants");
    await expect(gallery).toBeVisible();
    await expect(gallery.locator(".photo-card")).toHaveCount(3);
    await expect(gallery).toContainText("Monstera deliciosa plants at home sunroom");
    await expect(gallery).toContainText("Sweet basil herb plants at home kitchen window");
    await expect(gallery).toContainText("Boston fern plants at home patio shelf");
    await expect(gallery).not.toContainText("Soldering workbench");

    // Every proxied Immich thumbnail loads as a real image
    const loadedWidths = await gallery.locator("img").evaluateAll((imgs) =>
      imgs.map((img) => (img as HTMLImageElement).naturalWidth),
    );
    expect(loadedWidths.length).toBe(3);
    for (const w of loadedWidths) expect(w).toBeGreaterThan(0);

    // 2. Jellyfin Pick of the Day shows both Movie of the Day and Album of the Day
    const spotlight = page.getByTestId("jellyfin-spotlight");
    await expect(spotlight.getByTestId("spotlight-movie")).toContainText("Movie of the Day");
    await expect(spotlight.getByTestId("spotlight-movie")).toContainText("Orbital Greenhouse Documentary");
    await expect(spotlight.getByTestId("spotlight-album")).toContainText("Album of the Day");
    await expect(spotlight.getByTestId("spotlight-album")).toContainText("Plantasia");

    // 3. Cross-connector URIs resolve cleanly
    const article = page.getByTestId("wiki-article");
    await expect(article.locator('a[data-connector-source="immich"]')).toHaveAttribute(
      "href",
      `${auth.IMMICH_URL}/albums/${auth.IMMICH_ALBUM_ID}`,
    );
    await expect(article.locator('a[data-connector-source="jellyfin"]').first()).toHaveAttribute(
      "href",
      `${auth.JELLYFIN_URL}/web/index.html#!/details?id=${auth.JELLYFIN_ITEM_ID}`,
    );
    await expect(article.locator('a[data-connector-source="forgejo"]')).toHaveAttribute(
      "data-connector-uri",
      "fj://partner-labs/telemetry#1",
    );

    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach("01-home-plants-and-jellyfin-spotlight", {
      body: shot,
      contentType: "image/png",
    });
  });

  test("queries live Immich + Jellyfin + Forgejo via /api/search/live and creates a schema-validated Immich album", async ({
    request,
  }) => {
    const unauth = await request.get("/api/search/live?q=Orbital");
    expect(unauth.status()).toBe(401);

    const searchRes = await request.get("/api/search/live?q=Orbital", {
      headers: { Authorization: `Bearer ${auth.QUIESCENT_PKCE_TOKEN}` },
    });
    expect(searchRes.status()).toBe(200);
    const body = await searchRes.json();
    const sources = new Set(body.results.connectors.map((h: { source: string }) => h.source));
    expect(sources.has("immich")).toBe(true);
    expect(sources.has("jellyfin")).toBe(true);
    expect(sources.has("forgejo")).toBe(true);

    const badWrite = await request.post("/api/actions/immich.create-album", {
      headers: { Authorization: `Bearer ${auth.QUIESCENT_PKCE_TOKEN}` },
      data: { template: "photo-album", albumName: "x" },
    });
    expect(badWrite.status()).toBe(422);

    const albumTitle = `E2E Field Run ${Date.now()}`;
    const okWrite = await request.post("/api/actions/immich.create-album", {
      headers: { Authorization: `Bearer ${auth.QUIESCENT_PKCE_TOKEN}` },
      data: {
        template: "photo-album",
        albumName: albumTitle,
        description: "Created via Quiescent schema-validated Immich connector write action.",
      },
    });
    expect(okWrite.status()).toBe(201);
    const created = await okWrite.json();
    expect(created.result.albumName).toBe(albumTitle);
    expect(created.result.uri).toMatch(/^immich:\/\/album\//);

    // Clean up E2E-created Immich album so repeated runs don't accumulate test albums
    if (created.result.id && auth.IMMICH_URL && auth.IMMICH_API_KEY) {
      await request.delete(`${auth.IMMICH_URL}/api/albums/${encodeURIComponent(created.result.id)}`, {
        headers: { "x-api-key": auth.IMMICH_API_KEY },
      });
    }
  });
});
