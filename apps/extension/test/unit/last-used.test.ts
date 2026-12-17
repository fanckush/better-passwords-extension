import { describe, expect, it, vi } from "vitest";
import { LAST_USED_SITES, LastUsed, type LastUsedMap } from "../../src/background/last-used.ts";

function store(stored: unknown = undefined) {
  const saved: LastUsedMap[] = [];
  const lastUsed = new LastUsed({
    load: async () => stored,
    save: vi.fn(async (entries: LastUsedMap) => {
      saved.push(entries);
    }),
  });
  return { lastUsed, saved };
}

const A = '["apple","alice"]';
const B = '["bw","bob"]';

describe("the last used login", () => {
  it("is the one last filled on the site, by its registrable domain", async () => {
    const { lastUsed } = store();
    await lastUsed.used("accounts.example.com", "apple", A);
    expect(await lastUsed.lastOf("example.com", [B, A])).toBe(A);
    expect(await lastUsed.lastOf("www.example.com", [B, A])).toBe(A);
    await lastUsed.used("example.com", "bw", B);
    expect(await lastUsed.lastOf("example.com", [A, B])).toBe(B);
    expect(await lastUsed.lastOf("example.org", [A, B])).toBeUndefined();
  });

  it("is none once it's no longer listed (deleted, or its account locked)", async () => {
    const { lastUsed } = store();
    await lastUsed.used("example.com", "apple", A);
    expect(await lastUsed.lastOf("example.com", [B])).toBeUndefined();
    expect(await lastUsed.lastOf("example.com", [])).toBeUndefined();
  });

  it("keeps neither the site nor the ref as they are, nor a history", async () => {
    const { lastUsed, saved } = store();
    await lastUsed.used("example.com", "apple", A);
    await lastUsed.used("example.com", "bw", B);
    const latest = JSON.stringify(saved.at(-1));
    expect(latest).not.toContain("example");
    expect(latest).not.toContain("alice");
    expect(latest).not.toContain("bob");
    expect(Object.keys(saved.at(-1) ?? {})).toHaveLength(1);
  });

  it("reads what was stored, dropping anything malformed", async () => {
    const first = store();
    await first.lastUsed.used("example.com", "apple", A);
    const stored = { ...first.saved.at(-1), junk: { account: 1 }, other: null };
    const { lastUsed } = store(stored);
    expect(await lastUsed.lastOf("example.com", [A])).toBe(A);
    expect(await store("nonsense").lastUsed.lastOf("example.com", [A])).toBeUndefined();
  });

  it("forgets what an account filled when it's removed", async () => {
    const { lastUsed, saved } = store();
    await lastUsed.used("example.com", "apple", A);
    await lastUsed.used("example.org", "bw", B);
    await lastUsed.forget("apple");
    expect(await lastUsed.lastOf("example.com", [A])).toBeUndefined();
    expect(await lastUsed.lastOf("example.org", [B])).toBe(B);
    const count = saved.length;
    await lastUsed.forget("apple");
    expect(saved).toHaveLength(count);
  });

  it(`remembers at most ${LAST_USED_SITES} sites, letting the longest unused go first`, async () => {
    const { lastUsed, saved } = store();
    await lastUsed.used("first.com", "apple", A);
    await lastUsed.used("second.com", "apple", A);
    for (let i = 2; i < LAST_USED_SITES; i++) await lastUsed.used(`site${i}.com`, "apple", A);
    // used again: no longer the oldest
    await lastUsed.used("first.com", "apple", A);
    await lastUsed.used("one-more.com", "apple", A);
    expect(Object.keys(saved.at(-1) ?? {})).toHaveLength(LAST_USED_SITES);
    expect(await lastUsed.lastOf("first.com", [A])).toBe(A);
    expect(await lastUsed.lastOf("second.com", [A])).toBeUndefined();
  });
});
