import { describe, expect, it } from "vitest";
import { appleDefaultSettings } from "../../src/accounts/apple/account.ts";

describe("appleDefaultSettings", () => {
  it("locks with the PC on Windows, where Apple's helper never asks before filling", () => {
    expect(appleDefaultSettings("windows").lockOnScreenLock).toBe(true);
  });
});
