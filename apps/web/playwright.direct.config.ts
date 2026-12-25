import { defineConfig, devices } from "@playwright/test";

/**
 * The direct client (src/direct) against a real, throwaway Parachute and in a real browser:
 *   PARACHUTE_CORE=<parachute-core checkout, `bun install` done> npm run test:direct -w @prism/web
 * One worker: every spec file starts its own hub and vault. Chromium unless `--project=webkit` asks for
 * Safari's engine (CI runs both, .github/workflows/ci.yml). CHROMIUM=<path> uses that browser instead of
 * Playwright's own Chromium.
 */
// As in playwright.config.ts: worker processes don't see the arguments, so the flag goes into the environment.
if (process.argv.some((a, i, all) => a === "--project=webkit" || (a === "--project" && all[i + 1] === "webkit"))) process.env.E2E_WEBKIT = "1";
const webkit = process.env.E2E_WEBKIT === "1";
export default defineConfig({
  testDir: "./e2e-direct",
  outputDir: "./test-results/direct",
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 120_000,
  reporter: "list",
  use: { actionTimeout: 30_000, trace: process.env.CI ? "retain-on-failure" : "off" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {} } },
    ...(webkit ? [{ name: "webkit", use: { ...devices["Desktop Safari"] } }] : []),
  ],
});
