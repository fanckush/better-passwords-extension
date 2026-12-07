import { defineConfig } from "vitest/config";

// One project per kind of test in each part of the repo, named "<part>:<kind>": run a kind with
// `vitest run --project '*:unit'`. Where each kind goes, and what it may touch: docs/testing.md.
export default defineConfig({
  test: {
    projects: [
      "packages/*",
      {
        extends: "./apps/extension/vitest.config.ts",
        root: "apps/extension",
        test: { name: "extension:unit", include: ["test/unit/**/*.test.ts"] },
      },
      {
        extends: "./apps/extension/vitest.config.ts",
        root: "apps/extension",
        test: { name: "extension:integration", include: ["test/integration/**/*.test.ts"] },
      },
      { test: { name: "scripts:unit", include: ["scripts/test/unit/**/*.test.ts"], environment: "node" } },
    ],
  },
});
