// Local http hosts the user allowed filling on: the stored list, the browser's grants, and the
// content scripts registered for them (see docs/local-http.md).

import { afterEach, describe, expect, it } from "vitest";
import { hostPattern, InsecureHosts, PENDING_MS } from "../../src/background/insecure-hosts.ts";
import { fillableUrl, setAllowedInsecureHosts } from "../../src/url-policy.ts";

const NAS = "192.168.1.10";

function setup({ listed = [] as string[], granted = [] as string[], bitwarden = [] as string[] } = {}) {
  const state = {
    stored: [...listed],
    granted: new Set(granted.map(hostPattern)),
    registered: [] as string[],
    injected: [] as string[],
    removed: [] as string[],
    now: 0,
  };
  const hosts = new InsecureHosts({
    load: async () => [...state.stored],
    save: async (list) => {
      state.stored = [...list];
    },
    granted: async (pattern) => state.granted.has(pattern),
    removePermission: async (pattern) => {
      state.removed.push(pattern);
      state.granted.delete(pattern);
    },
    neededElsewhere: async (host) => bitwarden.includes(host),
    register: async (list) => {
      state.registered = [...list];
    },
    inject: async (host) => {
      state.injected.push(host);
    },
    now: () => state.now,
  });
  return { hosts, state };
}

afterEach(() => setAllowedInsecureHosts([]));

describe("InsecureHosts", () => {
  it("fills a listed host the browser grants, from the start", async () => {
    const { hosts, state } = setup({ listed: [NAS], granted: [NAS] });
    await hosts.ready;
    expect(hosts.has(NAS)).toBe(true);
    expect(state.registered).toEqual([NAS]);
    expect(fillableUrl(`http://${NAS}:8080/login`)?.hostname).toBe(NAS);
  });

  it("doesn't fill a listed host whose permission is gone", async () => {
    const { hosts, state } = setup({ listed: [NAS] });
    await hosts.ready;
    expect(hosts.has(NAS)).toBe(false);
    expect(state.registered).toEqual([]);
    expect(fillableUrl(`http://${NAS}/`)).toBeUndefined();
  });

  it("never fills a host only Bitwarden's sign-in was granted", async () => {
    const { hosts } = setup({ granted: [NAS] });
    await hosts.ready;
    expect(hosts.has(NAS)).toBe(false);
    expect(fillableUrl(`http://${NAS}/`)).toBeUndefined();
  });

  it("allows at once when the browser grants the host already", async () => {
    const { hosts, state } = setup({ granted: [NAS] });
    await hosts.ready;
    expect(await hosts.allow(NAS)).toBe("allowed");
    expect(state.stored).toEqual([NAS]);
    expect(state.registered).toEqual([NAS]);
    expect(state.injected).toEqual([NAS]);
  });

  it("waits for the permission a popup asked for, as Firefox closes the popup", async () => {
    const { hosts, state } = setup();
    await hosts.ready;
    expect(await hosts.allow(NAS)).toBe("pending");
    expect(hosts.has(NAS)).toBe(false);
    state.granted.add(hostPattern(NAS));
    await hosts.permissionsAdded();
    expect(hosts.has(NAS)).toBe(true);
    expect(state.stored).toEqual([NAS]);
  });

  it("forgets an ask the browser never answered in time", async () => {
    const { hosts, state } = setup();
    await hosts.ready;
    await hosts.allow(NAS);
    state.now = PENDING_MS + 1;
    state.granted.add(hostPattern(NAS));
    await hosts.permissionsAdded();
    expect(hosts.has(NAS)).toBe(false);
  });

  it("ignores another permission arriving meanwhile", async () => {
    const { hosts, state } = setup();
    await hosts.ready;
    await hosts.allow(NAS);
    state.granted.add(hostPattern("10.0.0.2"));
    await hosts.permissionsAdded();
    expect(hosts.has(NAS)).toBe(false);
    expect(hosts.has("10.0.0.2")).toBe(false);
  });

  it("lists a host once, however often it's allowed", async () => {
    const { hosts, state } = setup({ granted: [NAS] });
    await hosts.ready;
    await Promise.all([hosts.allow(NAS), hosts.allow(NAS)]);
    expect(state.stored).toEqual([NAS]);
  });

  it("stops: off the list, and its permission removed", async () => {
    const { hosts, state } = setup({ listed: [NAS], granted: [NAS] });
    await hosts.ready;
    await hosts.stop(NAS);
    expect(hosts.has(NAS)).toBe(false);
    expect(state.stored).toEqual([]);
    expect(state.registered).toEqual([]);
    expect(state.removed).toEqual([hostPattern(NAS)]);
    expect(fillableUrl(`http://${NAS}/`)).toBeUndefined();
  });

  it("keeps the permission a Bitwarden server on the host needs", async () => {
    const { hosts, state } = setup({ listed: [NAS], granted: [NAS], bitwarden: [NAS] });
    await hosts.ready;
    await hosts.stop(NAS);
    expect(hosts.has(NAS)).toBe(false);
    expect(state.removed).toEqual([]);
  });

  it("takes a host off once the browser's settings remove its permission, for good", async () => {
    const { hosts, state } = setup({ listed: [NAS, "nas.local"], granted: [NAS, "nas.local"] });
    await hosts.ready;
    state.granted.delete(hostPattern(NAS));
    await hosts.permissionsRemoved();
    expect(state.stored).toEqual(["nas.local"]);
    expect(state.registered).toEqual(["nas.local"]);
    // granted again later (a Bitwarden sign-in): still off
    state.granted.add(hostPattern(NAS));
    await hosts.permissionsAdded();
    expect(hosts.has(NAS)).toBe(false);
  });
});
