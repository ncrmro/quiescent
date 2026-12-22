import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  EXAMPLE_ROOT,
  ensureNixPlaywrightBrowsersPath,
  getEvidenceRoot,
  isEvidenceEnabled,
  loadExampleAuthEnv,
  resolveChromiumExecutable,
} from "./runtime.ts";

ensureNixPlaywrightBrowsersPath();
const auth = loadExampleAuthEnv();
const evidence = isEvidenceEnabled();
const evidenceRoot = getEvidenceRoot();
const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  outputDir: evidence ? path.join(evidenceRoot, "artifacts") : path.join(EXAMPLE_ROOT, "e2e", "test-results"),
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: path.join(evidenceRoot, "report") }],
    ["json", { outputFile: path.join(evidenceRoot, "results.json") }],
  ],
  use: {
    baseURL: auth.WIKI_URL,
    viewport: { width: 1440, height: 900 },
    video: evidence ? "on" : "off",
    // Keep traces disabled for credential-bearing specs so Bearer tokens are not captured in trace zips.
    trace: "off",
    screenshot: evidence ? "on" : "only-on-failure",
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `node ${path.join(EXAMPLE_ROOT, "server.mjs")}`,
    url: `${auth.WIKI_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    env: {
      ...process.env,
      FORGEJO_URL: auth.FORGEJO_URL,
      FORGEJO_TOKEN: auth.FORGEJO_TOKEN,
      WIKI_PORT: String(auth.WIKI_PORT),
      QUIESCENT_API_TOKEN: auth.QUIESCENT_API_TOKEN,
      QUIESCENT_PKCE_TOKEN: auth.QUIESCENT_PKCE_TOKEN,
    },
  },
});
