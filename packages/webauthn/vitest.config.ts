import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "webauthn:unit", include: ["test/unit/**/*.test.ts"] },
});
