import { describe, expect, it } from "vitest";
import { serverSites } from "../../src/accounts/bitwarden/sites.ts";

describe("a Bitwarden server's sites", () => {
  it("are the cloud region's identity, API and web vault hosts", () => {
    expect(serverSites("us")).toEqual([
      "https://identity.bitwarden.com/*",
      "https://api.bitwarden.com/*",
      "https://vault.bitwarden.com/*",
    ]);
  });

  it("are one site for a self-hosted server, on any port", () => {
    expect(serverSites({ url: "http://vault.home.arpa:8080/bitwarden" })).toEqual(["http://vault.home.arpa/*"]);
  });
});
