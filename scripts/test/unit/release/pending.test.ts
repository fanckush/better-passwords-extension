import { describe, expect, it } from "vitest";
import { pending } from "../../../release/pending.js";

const commits = (...messages: string[]) => messages.map((message, i) => ({ hash: `${i}`.padStart(7, "0"), message }));

describe("pending", () => {
  it("is the release a component's own commits call for", async () => {
    const log = commits("feat(companion): Touch ID for Bitwarden", "fix: menu height", "docs: readme");
    expect(await pending("extension", log)).toBe("patch");
    expect(await pending("companion", log)).toBe("minor");
  });

  it("is nothing for commits that don't release", async () => {
    expect(await pending("companion", commits("fix: menu height", "ci: faster e2e"))).toBeNull();
  });
});
