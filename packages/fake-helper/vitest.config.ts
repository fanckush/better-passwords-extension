import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "fake-helper:unit", include: ["test/unit/**/*.test.ts"], passWithNoTests: true },
});
