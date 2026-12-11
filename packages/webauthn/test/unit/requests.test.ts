import { describe, expect, it } from "vitest";
import { creationOptions, fromBase64Url, relyingPartyId, requestOptions } from "../../src/index.ts";

describe("relyingPartyId", () => {
  const at = (origin: string, requested?: string) => relyingPartyId(new URL(origin), requested);

  it("is the page's host when the page names none", () => {
    expect(at("https://login.example.com")).toBe("login.example.com");
  });

  it("may be the host or a parent domain that is a site of its own", () => {
    expect(at("https://login.example.com", "example.com")).toBe("example.com");
    expect(at("https://login.example.com", "LOGIN.example.com")).toBe("login.example.com");
    expect(at("https://a.b.example.co.uk", "b.example.co.uk")).toBe("b.example.co.uk");
  });

  it("is never another site, a public suffix, or a lookalike", () => {
    expect(at("https://login.example.com", "example.net")).toBeUndefined();
    expect(at("https://example.co.uk", "co.uk")).toBeUndefined();
    expect(at("https://me.github.io", "github.io")).toBeUndefined();
    expect(at("https://notexample.com", "example.com")).toBeUndefined();
    expect(at("https://login.example.com", "com")).toBeUndefined();
  });

  it("can only be itself on an IP address or localhost", () => {
    expect(at("https://192.168.1.2", "192.168.1.2")).toBe("192.168.1.2");
    expect(at("https://10.1.2.3", "2.3")).toBeUndefined();
    expect(at("http://localhost:3000", "localhost")).toBe("localhost");
  });

  it("refuses pages that aren't secure", () => {
    expect(at("http://example.com")).toBeUndefined();
    expect(at("http://localhost")).toBe("localhost");
  });
});

describe("requestOptions", () => {
  it("keeps what's used and drops the rest", () => {
    expect(
      requestOptions({
        challenge: "AAEC",
        rpId: "example.com",
        allowCredentials: [{ id: "AQID", type: "public-key", transports: ["internal", 4] }],
        userVerification: "required",
        timeout: 60000,
        extensions: { appid: "x" },
      }),
    ).toEqual({
      challenge: "AAEC",
      rpId: "example.com",
      allowCredentials: [{ id: "AQID", type: "public-key", transports: ["internal"] }],
      userVerification: "required",
      timeout: 60000,
    });
  });

  it("refuses requests it can't read", () => {
    expect(() => requestOptions({})).toThrow(TypeError);
    expect(() => requestOptions({ challenge: "not base64url!" })).toThrow(TypeError);
    expect(() => requestOptions({ challenge: "AA", allowCredentials: "x" })).toThrow(TypeError);
    expect(() => requestOptions({ challenge: "AA", rpId: 4 })).toThrow(TypeError);
  });
});

describe("creationOptions", () => {
  const valid = {
    rp: { id: "example.com", name: "Example" },
    user: { id: "dXNlcg", name: "alice@example.com", displayName: "Alice" },
    challenge: "AAEC",
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    extensions: { credProps: true },
  };

  it("keeps what's used", () => {
    expect(creationOptions(valid)).toEqual(valid);
    expect(fromBase64Url(creationOptions(valid).user.id)).toEqual(new TextEncoder().encode("user"));
  });

  it("refuses requests without a user, site or algorithms", () => {
    expect(() => creationOptions({ ...valid, user: { id: "dXNlcg", name: "a" } })).toThrow(TypeError);
    expect(() => creationOptions({ ...valid, rp: {} })).toThrow(TypeError);
    expect(() => creationOptions({ ...valid, pubKeyCredParams: undefined })).toThrow(TypeError);
  });
});
