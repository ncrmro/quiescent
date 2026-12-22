import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E2E_ROOT = __dirname;
export const EXAMPLE_ROOT = path.resolve(__dirname, "..");
export const AUTH_FILE = path.join(EXAMPLE_ROOT, ".local", "dev-auth.env");

export function isEvidenceEnabled(): boolean {
  return process.env.E2E_EVIDENCE === "1" || process.env.E2E_EVIDENCE === "true";
}

export function getEvidenceRoot(): string {
  if (process.env.E2E_EVIDENCE_DIR) {
    return path.resolve(process.env.E2E_EVIDENCE_DIR);
  }
  const releaseId = process.env.E2E_RELEASE_ID ?? "latest";
  return path.join(E2E_ROOT, "evidence", releaseId);
}

/**
 * Auto-detect a Nix-managed Playwright browsers bundle (including ffmpeg for video)
 * when PLAYWRIGHT_BROWSERS_PATH is not already set by devenv/direnv.
 */
export function ensureNixPlaywrightBrowsersPath(): string | undefined {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    return process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
  if (!fs.existsSync("/etc/NIXOS")) return undefined;
  try {
    const entries = fs.readdirSync("/nix/store");
    for (const entry of entries) {
      if (entry.endsWith("-playwright-browsers") && !entry.endsWith(".drv")) {
        const dir = path.join("/nix/store", entry);
        if (fs.existsSync(path.join(dir, "ffmpeg-1011"))) {
          process.env.PLAYWRIGHT_BROWSERS_PATH = dir;
          return dir;
        }
      }
    }
  } catch {
    // ignore
  }
  return undefined;
}

/**
 * Resolve Chromium on NixOS / devenv without running `playwright install`.
 * Checks PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, PATH binaries, and /nix/store fallback.
 */
export function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  if (fs.existsSync("/etc/NIXOS")) {
    for (const bin of ["chromium", "chromium-browser", "google-chrome-stable", "google-chrome"]) {
      try {
        const resolved = execFileSync("which", [bin], {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (resolved && fs.existsSync(resolved)) return resolved;
      } catch {
        // try next
      }
    }
    try {
      const entries = fs.readdirSync("/nix/store");
      for (const entry of entries) {
        if (entry.includes("chromium-") && !entry.endsWith(".drv")) {
          const candidate = path.join("/nix/store", entry, "bin", "chromium");
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export interface ExampleAuthEnv {
  FORGEJO_URL: string;
  FORGEJO_TOKEN: string;
  WIKI_PORT: number;
  WIKI_URL: string;
  QUIESCENT_API_TOKEN: string;
  QUIESCENT_PKCE_TOKEN: string;
}

export function loadExampleAuthEnv(): ExampleAuthEnv {
  const parsed: Record<string, string> = {};
  if (fs.existsSync(AUTH_FILE)) {
    for (const line of fs.readFileSync(AUTH_FILE, "utf8").split(/\r?\n/)) {
      const m = line.match(/^export\s+([A-Z0-9_]+)="(.*)"$/);
      if (m) parsed[m[1]!] = m[2]!;
    }
  }
  const wikiPort = Number(process.env.WIKI_PORT ?? parsed.WIKI_PORT ?? 4100);
  return {
    FORGEJO_URL: (process.env.FORGEJO_URL ?? parsed.FORGEJO_URL ?? "http://127.0.0.1:3100").replace(/\/+$/, ""),
    FORGEJO_TOKEN: process.env.FORGEJO_TOKEN ?? parsed.FORGEJO_TOKEN ?? "",
    WIKI_PORT: wikiPort,
    WIKI_URL: process.env.WIKI_URL ?? `http://127.0.0.1:${wikiPort}`,
    QUIESCENT_API_TOKEN: process.env.QUIESCENT_API_TOKEN ?? parsed.QUIESCENT_API_TOKEN ?? "",
    QUIESCENT_PKCE_TOKEN: process.env.QUIESCENT_PKCE_TOKEN ?? parsed.QUIESCENT_PKCE_TOKEN ?? "",
  };
}
