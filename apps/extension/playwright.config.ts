import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  timeout: 60_000,
  // every test has its own browser profile, so tests of one file needn't wait for each other
  fullyParallel: true,
  // CI's macOS runners have 3 cores, and Playwright's default (half of them) is a single worker.
  // Every test launches its own browser, so they load all three; see docs/testing.md on races.
  ...(process.env.CI && { workers: 3 }),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
});
