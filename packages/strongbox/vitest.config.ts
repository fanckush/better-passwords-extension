import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "strongbox:unit", include: ["test/unit/**/*.test.ts"] },
});
