// Hide My Email through icloud.com's web service, using the browser's icloud.com sign-in.
// Background worker only: the menu and pages never talk to iCloud.
//
// The service is undocumented; the calls follow what icloud.com itself makes, as worked out by
// dedoussis/icloud-hide-my-email-browser-extension (MIT, see NOTICE). It accepts requests only
// with icloud.com's Origin, so while Hide My Email is on, a session rule sets Origin and Referer
// on our background's own requests to iCloud (see headerRule).

import { t } from "../../i18n.ts";

const SETUP_URL = "https://setup.icloud.com/setup/ws/1";
const ICLOUD_WEB = "https://www.icloud.com";

export class ICloudError extends Error {
  constructor(
    message: string,
    /**
     * "signed-out": not signed in to icloud.com in this browser, as iCloud itself says;
     * "no-icloud-plus": the account has no Hide My Email (it comes with iCloud+); "failed":
     * anything else, such as no connection, where signing in again wouldn't help.
     */
    readonly code: "signed-out" | "no-icloud-plus" | "failed",
  ) {
    super(message);
  }
}

export interface HmeAddress {
  hme: string;
  label: string;
  isActive: boolean;
  /** When it was made, in milliseconds. */
  createTimestamp?: number;
}

/** What setup.icloud.com says about this browser's sign-in. */
interface ValidateReply {
  webservices?: Record<string, { url?: string; status?: string } | undefined>;
  /** The password was right, but the two-factor code is still to come: not all services are listed yet. */
  hsaChallengeRequired?: boolean;
  /** Signed in with "Keep me signed in": 30 days, starting again with every check like this one. */
  isExtendedLogin?: boolean;
  error?: unknown;
}

interface ServiceReply<T> {
  success?: boolean;
  result?: T;
  error?: { errorMessage?: string };
}

const RULE_ID = 1;

/**
 * Sets icloud.com's Origin and Referer on our own background's requests to iCloud, and nobody
 * else's. `tabIds: [-1]` alone isn't enough: a website's service worker belongs to no tab either,
 * so the rule also requires our extension as the initiator. `extensionHost` is the host of our
 * extension's URLs: its ID in Chromium, its per-install UUID in Firefox.
 */
export function headerRule(extensionHost: string) {
  return {
    id: RULE_ID,
    priority: 1,
    action: {
      type: "modifyHeaders" as const,
      requestHeaders: [
        { header: "Origin", operation: "set" as const, value: ICLOUD_WEB },
        { header: "Referer", operation: "set" as const, value: `${ICLOUD_WEB}/` },
      ],
    },
    condition: {
      requestDomains: ["icloud.com"],
      initiatorDomains: [extensionHost],
      tabIds: [-1],
      resourceTypes: ["xmlhttprequest" as const],
    },
  };
}

export const HEADER_RULE_ID = RULE_ID;

/**
 * What an address made in Apple's own sheet is listed under in iCloud. Apple takes no dots there, so
 * the companion app writes a dot as a dash and a dash as two: a hostname never has a dash next to a
 * dot, so no two sites share a name (HideMyEmail.swift in apps/companion: change both together).
 */
export function sheetLabel(hostname: string): string {
  return hostname.replaceAll("-", "--").replaceAll(".", "-");
}

/** Whether iCloud refused a request for its Origin: "Invalid or missing Origin header", with a 421. */
function refusedOrigin(body: ValidateReply | undefined): boolean {
  return typeof body?.error === "string" && /\borigin\b/i.test(body.error);
}

/**
 * What a check found about this browser's sign-in. "kept": with "Keep me signed in"; "until-quit":
 * without it (a passkey never offers it), so it ends with the browser; "ended": signed out.
 */
export type SignInFound = "kept" | "until-quit" | "ended";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class HideMyEmail {
  #service: { url: string; at: number } | undefined;

  constructor(
    private readonly fetchImpl: Fetch = (input, init) => fetch(input, init),
    /** Sets icloud.com's Origin on our requests again (see headerRule), when iCloud says it's missing. */
    private readonly restoreOrigin: () => Promise<void> = async () => {},
    private readonly now: () => number = Date.now,
    private readonly found: (signIn: SignInFound) => void = () => {},
  ) {}

  /** Forgets the iCloud session (on sign-out, or when turned off). */
  reset(): void {
    this.#service = undefined;
  }

  /** A request that fails for want of a connection says so as iCloud's other failures do. */
  async #fetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, { ...init, credentials: "include" });
    } catch (error) {
      // what fetch throws when no answer came; anything else is our own
      if (error instanceof TypeError) throw new ICloudError(t("error_icloud_failed"), "failed");
      throw error;
    }
  }

  async #validate(): Promise<{ response: Response; body: ValidateReply | undefined }> {
    const response = await this.#fetch(`${SETUP_URL}/validate`, { method: "POST" });
    return { response, body: (await response.json().catch(() => undefined)) as ValidateReply | undefined };
  }

  /** The Hide My Email service for the signed-in account. Cached for five minutes. */
  async #serviceUrl(): Promise<string> {
    if (this.#service && this.now() - this.#service.at < 5 * 60_000) return this.#service.url;
    let { response, body } = await this.#validate();
    // a 421 like a sign-out's: without icloud.com's Origin, iCloud doesn't look at the sign-in at all
    if (refusedOrigin(body)) {
      await this.restoreOrigin();
      ({ response, body } = await this.#validate());
    }
    const refused = [401, 403, 421].includes(response.status) && !refusedOrigin(body);
    const incomplete = response.ok && body !== undefined && (!body.webservices || body.hsaChallengeRequired === true);
    if (refused || incomplete) {
      this.found("ended");
      throw new ICloudError(t("error_icloud_sign_in"), "signed-out");
    }
    if (!response.ok || !body?.webservices) throw new ICloudError(t("error_icloud_failed"), "failed");
    this.found(body.isExtendedLogin === true ? "kept" : "until-quit");
    // signed in, but the account has no Hide My Email service (no iCloud+)
    const service = body.webservices.premiummailsettings;
    if (!service?.url || (service.status !== undefined && service.status !== "active")) {
      throw new ICloudError(t("error_hme_needs_plus"), "no-icloud-plus");
    }
    const { url } = service;
    this.#service = { url, at: this.now() };
    return url;
  }

  /** Throws unless signed in with iCloud+, as of five minutes ago at most. */
  async check(): Promise<void> {
    await this.#serviceUrl();
  }

  /** Checks the sign-in now, which is what starts a kept one's 30 days again. */
  async renew(): Promise<void> {
    this.reset();
    await this.check();
  }

  async #call<T>(method: "GET" | "POST", path: string, data?: Record<string, unknown>): Promise<T> {
    const request = async () =>
      this.#fetch(`${await this.#serviceUrl()}${path}`, {
        method,
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
    const refused = (response: Response) => response.status === 401 || response.status === 421;
    let response = await request();
    if (refused(response)) {
      // the sign-in may have changed since it was last checked: checked again, which says so if it's over
      this.reset();
      response = await request();
      if (refused(response)) {
        this.reset();
        throw new ICloudError(t("error_icloud_failed"), "failed");
      }
    }
    const reply = (await response.json().catch(() => undefined)) as ServiceReply<T> | undefined;
    if (!response.ok || !reply?.success || reply.result === undefined) {
      const text = reply?.error?.errorMessage || t("error_icloud_failed");
      // iCloud's own wording when the account has no subscription
      const code = /icloud\+|subscri|upgrade/i.test(text) ? "no-icloud-plus" : "failed";
      throw new ICloudError(code === "no-icloud-plus" ? t("error_hme_needs_plus") : text, code);
    }
    return reply.result;
  }

  /** The active addresses made for this site, here or in Apple's sheet (matched by their label), newest first. */
  async addressesFor(hostname: string): Promise<string[]> {
    const { hmeEmails = [] } = await this.#call<{ hmeEmails?: HmeAddress[] }>("GET", "/v2/hme/list");
    const labels = [hostname, sheetLabel(hostname)];
    return hmeEmails
      .filter((address) => address.isActive && labels.includes(address.label))
      .sort((a, b) => (b.createTimestamp ?? 0) - (a.createTimestamp ?? 0))
      .map((address) => address.hme);
  }

  /** A fresh random address, not yet reserved. */
  async generate(): Promise<string> {
    return (await this.#call<{ hme: string }>("POST", "/v1/hme/generate")).hme;
  }

  /** Reserves a generated address for this site; from then on it forwards to the user's inbox. */
  async reserve(address: string, hostname: string): Promise<string> {
    const result = await this.#call<{ hme: { hme: string } }>("POST", "/v1/hme/reserve", {
      hme: address,
      label: hostname,
      note: t("hme_note"),
    });
    return result.hme.hme;
  }
}
