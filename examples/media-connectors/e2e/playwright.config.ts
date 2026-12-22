import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import {
  ensureNixPlaywrightBrowsersPath,
  resolveChromiumExecutable,
} from "../../forgejo-wiki/e2e/runtime.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_ROOT = path.resolve(__dirname, "..");
const AUTH_FILE = path.join(EXAMPLE_ROOT, ".local", "dev-auth.env");

function loadAuth() {
  const out: Record<string, string> = {};
  if (fs.existsSync(AUTH_FILE)) {
    for (const line of fs.readFileSync(AUTH_FILE, "utf8").split(/\r?\n/)) {
      const m = line.match(/^export\s+([A-Z0-9_]+)="(.*)"$/);
      if (m) out[m[1]!] = m[2]!;
    }
  }
  return out;
}

ensureNixPlaywrightBrowsersPath();
const auth = loadAuth();
const evidence = process.env.E2E_EVIDENCE === "1";
const evidenceRoot = path.join(__dirname, "evidence", process.env.E2E_RELEASE_ID ?? "latest");
const wikiPort = Number(process.env.WIKI_PORT ?? auth.WIKI_PORT ?? 4110);
const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  outputDir: evidence ? path.join(evidenceRoot, "artifacts") : path.join(__dirname, "test-results"),
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: path.join(evidenceRoot, "report") }],
    ["json", { outputFile: path.join(evidenceRoot, "results.json") }],
  ],
  use: {
    baseURL: `http://127.0.0.1:${wikiPort}`,
    viewport: { width: 1440, height: 900 },
    video: evidence ? "on" : "off",
    trace: "off",
    screenshot: evidence ? "on" : "only-on-failure",
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node ${path.join(EXAMPLE_ROOT, "server.mjs")}`,
    url: `http://127.0.0.1:${wikiPort}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
