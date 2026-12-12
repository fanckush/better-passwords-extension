// A bank's sign-in in a service's frame, such as Plaid's (docs/bank-connections.md). The background
// finds the tab's frames on a service's exact origin, asks each which bank it shows (its content
// script follows what the user picked there), looks up that bank's logins, and fills one into that
// frame when the popup says so. A frame on any other origin is never asked, and never filled.

import type { FoundLogin } from "../accounts/registry.ts";
import type { Credential } from "../accounts/types.ts";
import { bankSites } from "../bank-connections/bank-sites.ts";
import { serviceAt } from "../bank-connections/services/index.ts";
import type { BankConnectionService, BankReport } from "../bank-connections/types.ts";
import type { BankConnectionView } from "../messages.ts";

/** A frame of a tab and its origin, as the browser reports it. */
export interface TabFrame {
  frameId: number;
  origin: string;
}

export interface BankConnectionsDeps {
  /** Every frame of the tab, with its origin. */
  frames(tabId: number): Promise<TabFrame[]>;
  /** What the frame's content script answers: the bank it shows, if any. */
  ask(tabId: number, frameId: number): Promise<unknown>;
  /** The hostname of the page the tab is on, if it's a web page. */
  pageHostname(tabId: number): Promise<string | undefined>;
  /** The logins saved for a site, in every unlocked account. */
  logins(site: string): Promise<FoundLogin[]>;
  /** A found login's password: its account may ask the user first. */
  credential(ref: string, tabId: number): Promise<Credential>;
  /** Fills the service's frame, if it's still on its origin (see fillCredentials): "filled", "needs-password"… */
  fill(
    tabId: number,
    frame: TabFrame,
    service: BankConnectionService,
    username: string,
    password: string | null,
  ): Promise<string>;
}

export class BankConnections {
  readonly #deps: BankConnectionsDeps;

  constructor(deps: BankConnectionsDeps) {
    this.#deps = deps;
  }

  /** The banks the tab's service frames show a sign-in for, each with its logins. */
  async views(tabId: number): Promise<BankConnectionView[]> {
    const page = await this.#deps.pageHostname(tabId);
    const views: BankConnectionView[] = [];
    for (const frame of await this.#serviceFrames(tabId)) {
      const shown = await this.#shown(tabId, frame);
      if (!shown) continue;
      const { service, bank } = shown;
      views.push({
        service: service.name,
        bank: bank.name,
        ...(bank.website ? { website: bank.website } : {}),
        frameId: frame.frameId,
        logins: await this.#logins(bank, page),
      });
    }
    return views;
  }

  /**
   * Fills the login `ref` into the service's frame `frameId`, if that frame still shows a bank's
   * sign-in and `ref` is one of that bank's logins. Otherwise "origin-mismatch", and nothing is filled.
   */
  async fill(tabId: number, frameId: number, ref: string): Promise<string> {
    const frame = (await this.#serviceFrames(tabId)).find((f) => f.frameId === frameId);
    const shown = frame && (await this.#shown(tabId, frame));
    if (!frame || !shown) return "origin-mismatch";
    const login = (await this.#logins(shown.bank, await this.#deps.pageHostname(tabId))).find((l) => l.ref === ref);
    if (!login) return "origin-mismatch";
    // a username-only step gets the username; the password is read only for a form that asks for it
    const first = await this.#deps.fill(tabId, frame, shown.service, login.username, null);
    if (first !== "needs-password") return first;
    const credential = await this.#deps.credential(ref, tabId);
    return this.#deps.fill(tabId, frame, shown.service, login.username, credential.password);
  }

  async #serviceFrames(tabId: number): Promise<TabFrame[]> {
    const frames = await this.#deps.frames(tabId).catch(() => []);
    return frames.filter((frame) => serviceAt(frame.origin) !== undefined).sort((a, b) => a.frameId - b.frameId);
  }

  async #shown(tabId: number, frame: TabFrame) {
    const service = serviceAt(frame.origin);
    if (!service) return undefined;
    const bank = bankReport(await this.#deps.ask(tabId, frame.frameId).catch(() => undefined));
    return bank && { service, bank };
  }

  async #logins(bank: BankReport, page: string | undefined): Promise<FoundLogin[]> {
    const seen = new Set<string>();
    const found: FoundLogin[] = [];
    for (const site of bankSites(bank, page)) {
      for (const login of await this.#deps.logins(site).catch(() => [])) {
        if (seen.has(login.ref)) continue;
        seen.add(login.ref);
        found.push(login);
      }
    }
    return found;
  }
}

/** The longest a bank's name may be: anything longer isn't one. */
const MAX_NAME = 200;

/** A content script's answer, if it's a bank report. */
export function bankReport(answer: unknown): BankReport | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { name, website } = answer as { name?: unknown; website?: unknown };
  if (typeof name !== "string" || !name.trim() || name.length > MAX_NAME) return undefined;
  if (website !== undefined && (typeof website !== "string" || !/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(website))) {
    return undefined;
  }
  return website ? { name: name.trim(), website: website.toLowerCase() } : { name: name.trim() };
}
