import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  timeout: 60_000,
  // every test has its own browser profile, so tests of one file needn't wait for each other
  fullyParallel: true,
  // CI's runners have 3 (macOS) or 4 (Linux) cores, and Playwright's default (half of them) is one or
  // two workers. Every test launches its own browser, so 3 load them fully; see docs/testing.md on races.
  ...(process.env.CI && { workers: 3 }),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
});
