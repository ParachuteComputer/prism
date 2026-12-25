import { defineConfig } from "@playwright/test";

/**
 * The direct client (src/direct) against a real, throwaway Parachute and in a real browser:
 *   PARACHUTE_CORE=<parachute-core checkout, `bun install` done> npm run test:direct -w @prism/web
 * One worker: every spec file starts its own hub and vault. CHROMIUM=<path> uses that browser
 * instead of Playwright's own.
 */
export default defineConfig({
  testDir: "./e2e-direct",
  outputDir: "./test-results/direct",
  workers: 1,
  fullyParallel: false,
  timeout: 240_000, // hang guards, not measurements: the machine may be busy
  expect: { timeout: 30_000 },
  reporter: "list",
  use: { actionTimeout: 60_000, launchOptions: process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {} },
});
