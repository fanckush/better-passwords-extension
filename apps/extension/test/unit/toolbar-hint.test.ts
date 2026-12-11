// The toolbar hint's address pattern (Chromium checks it, with RE2) against isLocalHost, which
// decides what the popup offers: the hint never shows where the popup has nothing to allow.

import { describe, expect, it } from "vitest";
import { LOCAL_HTTP_PAGE } from "../../src/background/toolbar-hint.ts";
import { isLocalHost } from "../../src/url-policy.ts";

const pattern = new RegExp(LOCAL_HTTP_PAGE);
/** What Chromium matches: the address's origin and path, without query or fragment. */
const matches = (url: string) => {
  const { origin, pathname } = new URL(url);
  return pattern.test(origin + pathname);
};

describe("LOCAL_HTTP_PAGE", () => {
  it.each([
    "http://192.168.1.10/login",
    "http://192.168.1.10:8080/",
    "http://10.0.0.1/",
    "http://172.20.1.1/admin",
    "http://169.254.10.1/",
    "http://100.101.102.103:3000/",
    "http://[fd00::1]:8080/",
    "http://[fe80::1]/",
    "http://nas.local/",
    "http://router.lan:81/",
    "http://grafana.internal/login",
    "http://server.home.arpa/",
    "http://nas.tail1234.ts.net/",
  ])("marks %s, which the popup offers", (url) => {
    expect(matches(url)).toBe(true);
    expect(isLocalHost(new URL(url).hostname)).toBe(true);
  });

  it.each([
    "http://localhost:3000/",
    "http://127.0.0.1/",
    "http://example.com/",
    "http://8.8.8.8/",
    "http://172.32.0.1/",
    "http://100.128.0.1/",
    "http://local.example.com/",
    "http://192.168.1.10.example.com/",
    "https://192.168.1.10/",
    "http://[2001:db8::1]/",
  ])("leaves %s alone", (url) => {
    expect(matches(url)).toBe(false);
  });
});
