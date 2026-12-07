import { defineConfig } from "vitest/config";

// What the extension's Vitest projects share (see the root vitest.config.ts, which adds one per
// kind of test: unit and integration). Playwright runs test/e2e on its own (playwright.config.ts).
export default defineConfig({
  // the pages import with WXT's "@/" (the extension's root): test/support/page.ts runs them
  resolve: { alias: { "@/": `${import.meta.dirname}/` } },
  test: {
    environment: "happy-dom",
    setupFiles: ["test/support/i18n.ts"],
  },
});
