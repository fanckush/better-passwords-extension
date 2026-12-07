import { describe, expect, it } from "vitest";
import { siteMatch } from "../../src/accounts/site-match.ts";

describe("siteMatch", () => {
  it("shows the page's own host when the login is saved for it among others", () => {
    expect(siteMatch(["home-assistant.io", "https://home.example.com:8123/"], "home.example.com")).toEqual({
      site: "home.example.com",
      elsewhere: false,
    });
  });

  it("counts a parent or subdomain of the page as its own", () => {
    expect(siteMatch(["google.com"], "accounts.google.com")).toEqual({ site: "google.com", elsewhere: false });
    expect(siteMatch(["www.example.com"], "example.com")).toEqual({ site: "www.example.com", elsewhere: false });
  });

  it("marks a sibling subdomain or a related domain as elsewhere", () => {
    expect(siteMatch(["files.example.com"], "home.example.com")).toEqual({
      site: "files.example.com",
      elsewhere: true,
    });
  });

  it("treats a login without sites as the page's", () => {
    expect(siteMatch(undefined, "example.com")).toEqual({ elsewhere: false });
    expect(siteMatch([""], "example.com")).toEqual({ elsewhere: false });
  });
});
