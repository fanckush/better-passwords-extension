import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "bitwarden:unit", include: ["test/unit/**/*.test.ts"], testTimeout: 30_000 },
});
