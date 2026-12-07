import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  badge,
  chromeFromStatus,
  chromeState,
  compare,
  diagnose,
  firefoxFromVersions,
  latestRelease,
  plan,
  type StoreState,
} from "../../../stores/stores.ts";

describe("compare", () => {
  it("compares versions by number, not text", () => {
    expect(compare("2.10.0", "2.9.9")).toBe(1);
    expect(compare("2.4", "2.4.0")).toBe(0);
    expect(compare("1.0.0", "2.0.0")).toBe(-1);
  });
});

describe("plan", () => {
  const behind: StoreState = { live: "2.3.0" };

  it("submits a release the store doesn't have", () => {
    expect(plan("chrome", behind, "2.4.1", {}).action).toBe("submit");
    expect(plan("firefox", {}, "2.4.1", {}).action).toBe("submit");
  });

  it("does nothing once the release is live or in review", () => {
    expect(plan("chrome", { live: "2.4.1" }, "2.4.1", {}).action).toBe("none");
    expect(
      plan("chrome", { live: "2.3.0", review: { version: "2.4.1", status: "in review" } }, "2.4.1", {}).action,
    ).toBe("none");
  });

  it("lets Chrome finish reviewing an older version instead of restarting its review", () => {
    const reviewing: StoreState = { live: "2.3.0", review: { version: "2.4.0", status: "in review" } };
    expect(plan("chrome", reviewing, "2.4.1", {}).action).toBe("wait");
    expect(plan("chrome", reviewing, "2.4.1", {}, { replacePending: true }).action).toBe("submit");
    // Firefox reviews versions one by one, so the newest goes in
    expect(plan("firefox", reviewing, "2.4.1", {}).action).toBe("submit");
  });

  it("replaces a rejected version with a newer one, but doesn't resend the rejected one", () => {
    const rejected = (version: string): StoreState => ({ live: "2.3.0", review: { version, status: "rejected" } });
    expect(plan("chrome", rejected("2.4.0"), "2.4.1", {}).action).toBe("submit");
    expect(plan("chrome", rejected("2.4.1"), "2.4.1", {}).action).toBe("none");
  });

  it("retries a failed submission on a release or a manual run, not every hour", () => {
    expect(plan("firefox", behind, "2.4.1", { failed: "2.4.1" }, { scheduled: true }).action).toBe("none");
    expect(plan("firefox", behind, "2.4.1", { failed: "2.4.1" }).action).toBe("submit");
    expect(plan("firefox", behind, "2.4.2", { failed: "2.4.1" }, { scheduled: true }).action).toBe("submit");
  });

  it("leaves a taken-down extension alone", () => {
    expect(plan("chrome", { ...behind, takenDown: true }, "2.4.1", {}).action).toBe("none");
  });
});

describe("badge", () => {
  const message = (state: StoreState, latest = "2.4.1", failed?: string) =>
    badge("chrome", state, latest, failed ? { failed } : {}).message;

  it("shows the live version, then what's on its way", () => {
    expect(badge("chrome", { live: "2.4.1" }, "2.4.1", {})).toMatchObject({ message: "v2.4.1", color: "brightgreen" });
    expect(message({ live: "2.3.0", review: { version: "2.4.1", status: "in review" } })).toBe(
      "v2.3.0 · v2.4.1 in review",
    );
    expect(message({ live: "2.3.0" })).toBe("v2.3.0 · v2.4.1 not submitted");
    expect(message({ live: "2.3.0" }, "2.4.1", "2.4.1")).toBe("v2.3.0 · v2.4.1 failed to submit");
    expect(message({ live: "2.3.0", review: { version: "2.4.1", status: "rejected" } })).toBe(
      "v2.3.0 · v2.4.1 rejected",
    );
    expect(message({ review: { version: "1.0.0", status: "in review" } }, "1.0.0")).toBe("v1.0.0 in review");
  });

  it("is a shields.io endpoint", () => {
    expect(badge("firefox", {}, undefined, {})).toEqual({
      schemaVersion: 1,
      label: "Firefox Add-ons",
      namedLogo: "firefoxbrowser",
      message: "not live",
      color: "lightgrey",
    });
  });
});

describe("diagnose", () => {
  it("names the fix for errors only a person can fix", () => {
    const amo =
      'Fetch request failed with code 403 : {"detail":"Please read and accept our Firefox Add-on Distribution Agreement';
    expect(diagnose("firefox", amo)).toMatch(/accept it/);
    expect(diagnose("chrome", '"message": "Your submission does not meet the requirements to be published"')).toMatch(
      /devconsole/,
    );
    expect(diagnose("chrome", "ECONNRESET")).toBeUndefined();
  });
});

describe("chromeFromStatus", () => {
  const revision = (state: string, crxVersion: string) => ({ state, distributionChannels: [{ crxVersion }] });

  it("reads the live and the submitted revision", () => {
    expect(chromeFromStatus({ publishedItemRevisionStatus: revision("PUBLISHED", "2.3.0") })).toEqual({
      live: "2.3.0",
    });
    expect(
      chromeFromStatus({
        publishedItemRevisionStatus: revision("PUBLISHED", "2.3.0"),
        submittedItemRevisionStatus: revision("PENDING_REVIEW", "2.4.1"),
      }),
    ).toEqual({ live: "2.3.0", review: { version: "2.4.1", status: "in review" } });
  });

  it("ignores a cancelled or already-live submission", () => {
    const live = { publishedItemRevisionStatus: revision("PUBLISHED", "2.3.0") };
    expect(chromeFromStatus({ ...live, submittedItemRevisionStatus: revision("CANCELLED", "2.4.1") })).toEqual({
      live: "2.3.0",
    });
    expect(chromeFromStatus({ ...live, submittedItemRevisionStatus: revision("PUBLISHED", "2.3.0") })).toEqual({
      live: "2.3.0",
    });
  });
});

describe("firefoxFromVersions", () => {
  const version = (v: string, status: string, is_disabled = false) => ({ version: v, is_disabled, file: { status } });

  it("finds the public version and a newer one waiting for review", () => {
    expect(firefoxFromVersions([version("2.4.1", "unreviewed"), version("2.0.1", "public")])).toEqual({
      live: "2.0.1",
      review: { version: "2.4.1", status: "in review" },
    });
    expect(firefoxFromVersions([version("2.4.1", "disabled"), version("2.0.1", "public")]).review?.status).toBe(
      "rejected",
    );
    // disabled by the developer, not rejected
    expect(firefoxFromVersions([version("2.4.1", "disabled", true), version("2.0.1", "public")])).toEqual({
      live: "2.0.1",
    });
  });
});

describe("latestRelease", () => {
  it("is the newest stable extension release", async () => {
    const release = (tag_name: string, prerelease = false) => ({ tag_name, prerelease, draft: false });
    const fetch = vi.fn(async () =>
      Response.json([
        release("extension-v2.10.0-beta.1", true),
        release("companion-v3.0.0"),
        release("extension-v2.9.0"),
        release("extension-v2.10.0"),
      ]),
    );
    expect(await latestRelease("o/r", undefined, fetch as unknown as typeof globalThis.fetch)).toBe("2.10.0");
  });
});

describe("chromeState", () => {
  it("signs in with the service account and reads the item", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().replaceAll("\n", "\\n");
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) {
        const assertion = new URLSearchParams(init?.body as URLSearchParams).get("assertion") ?? "";
        const [header, claims, signature] = assertion.split(".");
        expect(
          verify(
            "RSA-SHA256",
            Buffer.from(`${header}.${claims}`),
            publicKey,
            Buffer.from(signature ?? "", "base64url"),
          ),
        ).toBe(true);
        expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString())).toMatchObject({ iss: "ci@example.iam" });
        return Response.json({ access_token: "token" });
      }
      expect(url).toBe("https://chromewebstore.googleapis.com/v2/publishers/pub/items/ext:fetchStatus");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
      return Response.json({ publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "2.3.0" }] } });
    });
    const env = {
      CHROME_SERVICE_ACCOUNT_PRIVATE_KEY: pem,
      CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL: "ci@example.iam",
      CHROME_PUBLISHER_ID: "pub",
      CHROME_EXTENSION_ID: "ext",
    };
    expect(await chromeState(env, fetch as unknown as typeof globalThis.fetch)).toEqual({ live: "2.3.0" });
  });
});
