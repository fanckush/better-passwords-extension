import { describe, expect, it } from "vitest";
import { isSameHost, isSameSite, siteHost } from "../../src/sites.ts";

describe("isSameSite", () => {
  it("matches the same host, ignoring case, a trailing dot and a URL form", () => {
    expect(isSameSite("example.com", "example.com")).toBe(true);
    expect(isSameSite("Example.COM.", "example.com")).toBe(true);
    expect(isSameSite("https://example.com/login", "example.com")).toBe(true);
  });

  it("ignores a port, saved as a bare host or a URL", () => {
    expect(isSameSite("nas.home.example:8123", "nas.home.example")).toBe(true);
    expect(isSameSite("https://nas.home.example:8123/auth", "nas.home.example")).toBe(true);
  });

  it("matches subdomains in either direction", () => {
    expect(isSameSite("github.com", "gist.github.com")).toBe(true);
    expect(isSameSite("github.com", "www.github.com")).toBe(true);
    expect(isSameSite("accounts.google.com", "google.com")).toBe(true);
  });

  it("refuses unrelated domains and lookalikes", () => {
    expect(isSameSite("bank.com", "evil.com")).toBe(false);
    expect(isSameSite("bank.com", "evilbank.com")).toBe(false);
    expect(isSameSite("evilbank.com", "bank.com")).toBe(false);
    expect(isSameSite("bank.com", "bank.com.evil.com")).toBe(false);
  });

  it("keeps siblings on shared hosting apart", () => {
    expect(isSameSite("alice.github.io", "mallory.github.io")).toBe(false);
  });

  it("refuses empty or unparsable sites", () => {
    expect(isSameSite("", "example.com")).toBe(false);
    expect(isSameSite("https://", "example.com")).toBe(false);
  });
});

describe("isSameHost", () => {
  it("matches only the same host, in any form", () => {
    expect(isSameHost("https://Accio.Example.com/", "accio.example.com:443")).toBe(true);
    expect(isSameHost("accio.example.com", "example.com")).toBe(false);
    expect(isSameHost("", "")).toBe(false);
  });
});

describe("siteHost", () => {
  it("is the hostname to show for a saved site", () => {
    expect(siteHost("https://Cpanel.Example.com:2083/login")).toBe("cpanel.example.com");
    expect(siteHost("cpanel.example.com.")).toBe("cpanel.example.com");
  });
});
