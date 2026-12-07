import { describe, expect, it } from "vitest";
import { misplaced } from "../../test-layout.ts";

const files = (contents: Record<string, string>) => (path: string) => contents[path] ?? "";

describe("the test layout check", () => {
  it("accepts each kind of test in its place, in any part of the repo", () => {
    expect(
      misplaced(
        [
          "apps/extension/test/unit/fields.test.ts",
          "apps/extension/test/integration/popup.test.ts",
          "apps/extension/test/e2e/signup.spec.ts",
          "apps/extension/media/capture.spec.ts",
          "packages/otp/test/unit/totp.test.ts",
          "scripts/test/unit/release/thanks.test.ts",
          "apps/extension/src/fill.ts",
        ],
        files({}),
      ),
    ).toEqual([]);
  });

  it("refuses a test next to its module, or loose in test/", () => {
    expect(
      misplaced(
        ["scripts/release/thanks.test.ts", "apps/extension/test/fields.test.ts", "apps/extension/e2e/a.spec.ts"],
        files({}),
      ),
    ).toHaveLength(3);
  });

  it("refuses a unit test that loads a page or the page harness", () => {
    const harness = 'import { openPage } from "../support/page.ts";';
    const page = 'await import("../../entrypoints/popup/main.ts");';
    expect(
      misplaced(
        [
          "apps/extension/test/unit/a.test.ts",
          "apps/extension/test/unit/b.test.ts",
          "apps/extension/test/integration/c.test.ts",
        ],
        files({
          "apps/extension/test/unit/a.test.ts": harness,
          "apps/extension/test/unit/b.test.ts": page,
          "apps/extension/test/integration/c.test.ts": harness,
        }),
      ),
    ).toEqual([
      "apps/extension/test/unit/a.test.ts: a unit test doesn't load pages; one that does goes in test/integration",
      "apps/extension/test/unit/b.test.ts: a unit test doesn't load pages; one that does goes in test/integration",
    ]);
  });
});
