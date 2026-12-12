import { describe, expect, it } from "vitest";
import { bankSites, MAX_BANK_SITES, nameLabels } from "../../src/bank-connections/bank-sites.ts";

describe("bankSites", () => {
  it("looks up the website the service showed, and its site", () => {
    expect(bankSites({ name: "PayPal", website: "www.paypal.com" }, "app.useorigin.com")).toEqual([
      "www.paypal.com",
      "paypal.com",
    ]);
  });

  it("looks up a website that's a site already once", () => {
    expect(bankSites({ name: "DKB", website: "dkb.de" }, undefined)).toEqual(["dkb.de"]);
  });

  it("tries a name on .com", () => {
    expect(bankSites({ name: "Chase" }, "app.useorigin.com")).toEqual(["chase.com"]);
  });

  it("also tries the page's ending", () => {
    expect(bankSites({ name: "Commerzbank" }, "www.vergleich.de")).toEqual(["commerzbank.com", "commerzbank.de"]);
    expect(bankSites({ name: "Barclays" }, "shop.example.co.uk")).toEqual(["barclays.com", "barclays.co.uk"]);
  });

  it("tries a name of several words joined and with dashes", () => {
    expect(bankSites({ name: "Bank of America" }, undefined)).toEqual(["bankofamerica.com", "bank-of-america.com"]);
  });

  it("tries the brand before a dash first, and never what follows it alone", () => {
    const sites = bankSites({ name: "First Platypus Bank - OAuth" }, undefined);
    expect(sites.slice(0, 2)).toEqual(["firstplatypusbank.com", "first-platypus-bank.com"]);
    expect(sites).not.toContain("oauth.com");
  });

  it("looks up no more than its limit", () => {
    const sites = bankSites({ name: "Deutsche Kreditbank Berlin - DKB Online Banking" }, "example.de");
    expect(sites.length).toBe(MAX_BANK_SITES);
  });
});

describe("nameLabels", () => {
  it.each([
    ["U.S. Bank", ["usbank", "us-bank"]],
    ["ING (DE)", ["ing"]],
    [
      "Deutsche Kreditbank - DKB",
      ["deutschekreditbank", "deutsche-kreditbank", "deutschekreditbankdkb", "deutsche-kreditbank-dkb"],
    ],
    ["Société Générale", ["societegenerale", "societe-generale"]],
    ["Charles Schwab & Co.", ["charlesschwabco", "charles-schwab-co"]],
    ["N26 (DE)", ["n26"]],
  ])("%s", (name, labels) => {
    expect(nameLabels(name)).toEqual(labels);
  });

  it("gives nothing for a name without letters or digits", () => {
    expect(nameLabels("— (DE)")).toEqual([]);
  });
});
