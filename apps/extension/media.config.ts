import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "media",
  testMatch: ["capture.spec.ts"],
  timeout: 120_000,
  fullyParallel: true,
  workers: 4,
  // now and then the browser aborts the first page load after unlocking; that language starts over
  retries: 2,
  reporter: "list",
  outputDir: ".output/media-test-results",
});
