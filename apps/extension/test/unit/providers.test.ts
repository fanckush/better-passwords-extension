import { describe, expect, it } from "vitest";
import { addable, PROVIDERS } from "../../src/accounts/providers.ts";

const ids = (list: { id: string }[]) => list.map((p) => p.id);

describe("the password managers offered", () => {
  it("are every provider on a Mac with nothing added yet", () => {
    expect(ids(addable("mac", []))).toEqual(ids([...PROVIDERS]));
  });

  it("leave out one that's added once and is added", () => {
    expect(ids(addable("mac", [{ provider: "apple" }]))).not.toContain("apple");
  });

  it("keep one that's added once per account", () => {
    expect(ids(addable("windows", [{ provider: "bitwarden" }]))).toContain("bitwarden");
  });

  it("leave out one that isn't offered on this platform", () => {
    for (const os of ["mac", "windows", "other"] as const) {
      for (const p of addable(os, [])) expect(p.platforms).toContain(os);
    }
  });
});
