import { describe, expect, it } from "vitest";
import type { FoundLogin } from "../../src/accounts/registry.ts";
import { appOnlySearch, offersAppSearch, searchResults } from "../../src/popup/search.ts";
import { appleView, bitwardenView } from "../support/views.ts";

const found = (username: string, more: Partial<FoundLogin> = {}): FoundLogin => ({
  ref: `apple:${username}`,
  account: "apple",
  username,
  thisSite: false,
  ...more,
});
const names = (logins: FoundLogin[]) => logins.map((l) => l.username);

describe("the popup's search results", () => {
  it("list this site's logins first, matched by username too, then other sites'", () => {
    const page = [found("alice"), found("bob")];
    const results = searchResults("ALI", page, [
      found("alicia", { site: "other.test" }),
      found("linked", { thisSite: true, site: "linked.test" }),
    ]);
    expect(names(results.here)).toEqual(["alice", "linked"]);
    expect(results.here[0]?.thisSite).toBe(true);
    expect(names(results.elsewhere)).toEqual(["alicia"]);
  });

  it("list a login once, as this site's, when the search finds the page's own", () => {
    const results = searchResults("alice", [found("alice")], [found("alice")]);
    expect(names(results.here)).toEqual(["alice"]);
    expect(results.elsewhere).toEqual([]);
  });
});

describe("an app's own search", () => {
  const apple = [appleView("unlocked")];

  it("is offered for accounts that find only full sites, for part of a name", () => {
    expect(appOnlySearch([appleView("unlocked"), bitwardenView("unlocked")]).map((a) => a.id)).toEqual(["apple"]);
    expect(offersAppSearch(apple, "my-bank", 1)).toBe(true);
  });

  it("isn't for a site typed in full that found something, nor without such an account", () => {
    expect(offersAppSearch(apple, "my-bank.test", 1)).toBe(false);
    expect(offersAppSearch(apple, "my-bank.test", 0)).toBe(true);
    expect(offersAppSearch([], "my-bank", 0)).toBe(false);
  });
});
