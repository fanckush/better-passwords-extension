import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "otp:unit", include: ["test/unit/**/*.test.ts"] },
});
