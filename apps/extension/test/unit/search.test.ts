import { describe, expect, it } from "vitest";
import { siteQuery } from "../../src/accounts/search.ts";

describe("siteQuery", () => {
  it("reads a site typed in full, or pasted", () => {
    expect(siteQuery("my-bank.de")).toBe("my-bank.de");
    expect(siteQuery("  My-Bank.DE ")).toBe("my-bank.de");
    expect(siteQuery("www.my-bank.de")).toBe("www.my-bank.de");
    expect(siteQuery("https://www.my-bank.de/login?next=1")).toBe("www.my-bank.de");
    expect(siteQuery("http://192.168.1.1:8080/")).toBe("192.168.1.1");
    expect(siteQuery("my-bank.de.")).toBe("my-bank.de");
  });

  it("isn't a site without a dot between two names, which Apple's helper can't look up", () => {
    for (const query of ["", "  ", "my-bank", "bank", ".de", "my-bank.", "com", "*", "."]) {
      expect(siteQuery(query), query).toBeUndefined();
    }
  });

  it("isn't a site with spaces or another scheme", () => {
    expect(siteQuery("my bank.de")).toBeUndefined();
    expect(siteQuery("chrome://settings")).toBeUndefined();
    expect(siteQuery("ftp://my-bank.de")).toBeUndefined();
  });
});
