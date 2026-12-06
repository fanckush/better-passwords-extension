// Where the Chrome Web Store and Firefox Add-ons stand against the newest GitHub release, what
// to send them, and the README badge that shows it. Built-ins only (fetch, node:crypto): this
// runs with the store credentials, so no dependency's code runs next to them.

import { createHmac, randomUUID, sign } from "node:crypto";

export type Store = "chrome" | "firefox";
export const STORES: Store[] = ["chrome", "firefox"];

/** A store's view of the extension. `review` is a submitted version newer than the live one. */
export interface StoreState {
  live?: string;
  review?: { version: string; status: "in review" | "approved" | "rejected" };
  takenDown?: boolean;
}

/** What this repo remembers between runs: the version whose submission failed, and why. */
export interface Memory {
  failed?: string;
  hint?: string;
}

export type Action = "submit" | "wait" | "none";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

const LABEL: Record<Store, string> = { chrome: "Chrome Web Store", firefox: "Firefox Add-ons" };
const LOGO: Record<Store, string> = { chrome: "googlechrome", firefox: "firefoxbrowser" };
const TAG = "extension-v";

/** Compares dotted versions numerically: -1, 0 or 1. */
export function compare(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/**
 * What to do so the store gets `latest`. Chrome takes one submission at a time: a new upload
 * cancels the one in review, and its review starts over, so a version in review is left to finish
 * unless `replacePending`. Firefox reviews each version on its own, so it always gets the newest.
 * A version that failed to submit is retried by a release or a manual run, not by the schedule,
 * so a problem only a person can fix fails one run instead of every hour.
 */
export function plan(
  store: Store,
  state: StoreState,
  latest: string,
  memory: Memory,
  { scheduled = false, replacePending = false } = {},
): { action: Action; why: string } {
  if (state.takenDown) return { action: "none", why: "the store took the extension down" };
  if (state.live && compare(state.live, latest) >= 0) return { action: "none", why: `v${state.live} is live` };
  const review = state.review;
  if (review && review.version === latest) {
    return review.status === "rejected"
      ? { action: "none", why: `the store rejected v${latest}; see its dashboard` }
      : { action: "none", why: `v${latest} is ${review.status}` };
  }
  if (scheduled && memory.failed === latest) {
    return { action: "none", why: `v${latest} failed to submit; a release or a manual run retries it` };
  }
  if (store === "chrome" && review && review.status !== "rejected" && !replacePending) {
    return { action: "wait", why: `v${review.version} is ${review.status}; v${latest} follows once it's done` };
  }
  return { action: "submit", why: `the store doesn't have v${latest} yet` };
}

/** A shields.io endpoint badge: the live version, then what's on its way. */
export function badge(store: Store, state: StoreState, latest: string | undefined, memory: Memory) {
  const shown = (message: string, color: string) => ({
    schemaVersion: 1,
    label: LABEL[store],
    namedLogo: LOGO[store],
    message,
    color,
  });
  if (state.takenDown) return shown("taken down", "red");
  const live = state.live ? `v${state.live}` : "not live";
  if (!latest || (state.live && compare(state.live, latest) >= 0))
    return shown(live, state.live ? "brightgreen" : "lightgrey");
  const next = (text: string, color: string) => shown(state.live ? `${live} · ${text}` : text, color);
  const review = state.review;
  if (review?.version === latest && review.status === "rejected") return next(`v${latest} rejected`, "red");
  if (memory.failed === latest) return next(`v${latest} failed to submit`, "red");
  if (review && review.status !== "rejected") return next(`v${review.version} ${review.status}`, "yellow");
  return next(`v${latest} not submitted`, "orange");
}

/** A person's next step for a submission error, when it's one of the known ones. */
export function diagnose(store: Store, log: string): string | undefined {
  if (store === "firefox" && /Distribution Agreement/i.test(log)) {
    return "Mozilla wants its updated Add-on Distribution Agreement accepted: sign in at https://addons.mozilla.org/developers/addon/api/key/ and accept it, then re-run this workflow.";
  }
  if (store === "firefox" && /\b401\b|Unauthorized|signature/i.test(log)) {
    return "AMO refused the API key: create a new one at https://addons.mozilla.org/developers/addon/api/key/ and update FIREFOX_JWT_ISSUER and FIREFOX_JWT_SECRET.";
  }
  if (store === "chrome" && /does not meet the requirements/i.test(log)) {
    return "Chrome wants something fixed in the listing first (privacy practices, a permission justification or a policy notice): see https://chrome.google.com/webstore/devconsole, then re-run this workflow.";
  }
  if (store === "chrome" && /invalid_grant|PERMISSION_DENIED|\b403\b/.test(log)) {
    return "Chrome refused the service account: check it is still added under Account → Service accounts in https://chrome.google.com/webstore/devconsole and that CHROME_SERVICE_ACCOUNT_* match it.";
  }
  if (/version .*(already|must be greater|higher)/i.test(log)) {
    return "The store already has this version number. A new release (fix: or feat:) gets the next one.";
  }
  return undefined;
}

// --- the stores' APIs ---

const jwt = (header: object, claims: object, signer: (input: string) => string) => {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${signer(input)}`;
};

const required = (env: Env, name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
};

async function json(response: Response, what: string) {
  if (!response.ok) throw new Error(`${what}: ${response.status} ${(await response.text()).slice(0, 500)}`);
  return response.json();
}

export async function chromeState(env: Env, fetch: Fetch = globalThis.fetch): Promise<StoreState> {
  const now = Math.floor(Date.now() / 1000);
  // a key pasted from the JSON key file keeps its "\n"s
  const key = required(env, "CHROME_SERVICE_ACCOUNT_PRIVATE_KEY").replaceAll("\\n", "\n");
  const assertion = jwt(
    { alg: "RS256", typ: "JWT" },
    {
      iss: required(env, "CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL"),
      scope: "https://www.googleapis.com/auth/chromewebstore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 300,
    },
    (input) => sign("RSA-SHA256", Buffer.from(input), key).toString("base64url"),
  );
  const token = await json(
    await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    }),
    "Google sign-in",
  );
  const name = `publishers/${required(env, "CHROME_PUBLISHER_ID")}/items/${required(env, "CHROME_EXTENSION_ID")}`;
  const status = await json(
    await fetch(`https://chromewebstore.googleapis.com/v2/${name}:fetchStatus`, {
      headers: { authorization: `Bearer ${token.access_token}` },
    }),
    "Chrome Web Store status",
  );
  return chromeFromStatus(status);
}

interface Revision {
  state?: string;
  distributionChannels?: { crxVersion?: string }[];
}

/** The Chrome Web Store API's item status, as a StoreState. */
export function chromeFromStatus(status: {
  publishedItemRevisionStatus?: Revision;
  submittedItemRevisionStatus?: Revision;
  takenDown?: boolean;
}): StoreState {
  const version = (revision?: Revision) => revision?.distributionChannels?.find((c) => c.crxVersion)?.crxVersion;
  const live = version(status.publishedItemRevisionStatus);
  const submitted = status.submittedItemRevisionStatus;
  const reviewed = version(submitted);
  const statuses: Record<string, "in review" | "approved" | "rejected"> = {
    PENDING_REVIEW: "in review",
    STAGED: "approved",
    REJECTED: "rejected",
  };
  const reviewStatus = statuses[submitted?.state ?? ""];
  return {
    ...(live && { live }),
    ...(reviewed &&
      reviewStatus &&
      (!live || compare(reviewed, live) > 0) && {
        review: { version: reviewed, status: reviewStatus },
      }),
    ...(status.takenDown && { takenDown: true }),
  };
}

export async function firefoxState(env: Env, fetch: Fetch = globalThis.fetch): Promise<StoreState> {
  const now = Math.floor(Date.now() / 1000);
  const secret = required(env, "FIREFOX_JWT_SECRET");
  const token = jwt(
    { alg: "HS256", typ: "JWT" },
    { iss: required(env, "FIREFOX_JWT_ISSUER"), jti: randomUUID(), iat: now, exp: now + 60 },
    (input) => createHmac("sha256", secret).update(input).digest("base64url"),
  );
  const id = encodeURIComponent(required(env, "FIREFOX_EXTENSION_ID"));
  const page = await json(
    await fetch(`https://addons.mozilla.org/api/v5/addons/addon/${id}/versions/?filter=all_without_unlisted`, {
      headers: { authorization: `JWT ${token}` },
    }),
    "Firefox Add-ons versions",
  );
  return firefoxFromVersions(page.results ?? []);
}

/** AMO's listed versions, newest first, as a StoreState. */
export function firefoxFromVersions(
  versions: { version: string; is_disabled?: boolean; file?: { status?: string } }[],
): StoreState {
  const live = versions.find((v) => v.file?.status === "public" && !v.is_disabled)?.version;
  const newest = versions.find((v) => !v.is_disabled && (!live || compare(v.version, live) > 0));
  const status =
    newest?.file?.status === "unreviewed" ? "in review" : newest?.file?.status === "disabled" ? "rejected" : undefined;
  return { ...(live && { live }), ...(newest && status && { review: { version: newest.version, status } }) };
}

/** The newest stable extension release on GitHub, e.g. "2.4.1". */
export async function latestRelease(
  repo: string,
  token?: string,
  fetch: Fetch = globalThis.fetch,
): Promise<string | undefined> {
  const releases: { tag_name: string; draft: boolean; prerelease: boolean }[] = await json(
    await fetch(`https://api.github.com/repos/${repo}/releases?per_page=50`, {
      headers: { accept: "application/vnd.github+json", ...(token && { authorization: `Bearer ${token}` }) },
    }),
    "GitHub releases",
  );
  return releases
    .filter((r) => !r.draft && !r.prerelease && r.tag_name.startsWith(TAG))
    .map((r) => r.tag_name.slice(TAG.length))
    .sort(compare)
    .at(-1);
}
