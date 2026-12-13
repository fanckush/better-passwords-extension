// iCloud's Hide My Email as an AliasProvider. It uses the icloud.com sign-in of this browser, so
// requests need icloud.com's Origin: a session rule sets it, only while the user has it turned on
// (session rules don't outlive the browser, so it's set again on every start).

import { t } from "../../i18n.ts";
import type { AliasProvider, AliasState } from "../types.ts";
import { HEADER_RULE_ID, HideMyEmail, headerRule, ICloudError } from "./hide-my-email.ts";
import { SessionRecord } from "./session-record.ts";

export interface ICloudAliasesDeps {
  /** Whether the user has it turned on and allowed its data permissions (Firefox). */
  allowed: () => Promise<boolean>;
  /** The account turned out to have no iCloud+: turn Hide My Email (and its hint) off. */
  withoutICloudPlus: () => Promise<void>;
}

/** Addresses made in Apple's sheet since the browser started, by site. In memory, never on disk. */
const CREATED = "hideMyEmailCreated";

/** How long each site's addresses are remembered, so reopening the menu is instant. */
const ADDRESS_CACHE_MS = 60_000;

export class ICloudAliases implements AliasProvider {
  readonly id = "icloud";
  readonly label = t("hide_my_email");
  readonly #service: HideMyEmail;
  readonly #addresses = new Map<string, { addresses: string[]; at: number }>();

  readonly #session = new SessionRecord();

  /** Setting the header rule, while it's on: requests wait for it, as iCloud refuses them without. */
  #rule: Promise<void> | undefined;

  constructor(private readonly deps: ICloudAliasesDeps) {
    this.#service = new HideMyEmail(
      async (input, init) => {
        if (!(await deps.allowed())) throw new Error(t("error_hme_turn_on"));
        // just started, the background may be asked before it has set the rule. A browser that won't
        // take it: iCloud refuses the request then, which is the error to show.
        await (this.#rule ?? this.#setRule()).catch(() => {});
        return fetch(input, init);
      },
      () => this.#setRule().catch(() => {}),
      Date.now,
      (signIn) => void this.#session.found(signIn).catch(() => {}),
    );
  }

  #setRule(): Promise<void> {
    const rule = browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [HEADER_RULE_ID],
      addRules: [headerRule(new URL(browser.runtime.getURL("/")).host)],
    });
    this.#rule = rule;
    // not set: the next request tries again
    rule.catch(() => {
      if (this.#rule === rule) this.#rule = undefined;
    });
    return rule;
  }

  async state(hostname: string): Promise<AliasState> {
    try {
      let cached = this.#addresses.get(hostname);
      if (!cached || Date.now() - cached.at > ADDRESS_CACHE_MS) {
        cached = { addresses: await this.#service.addressesFor(hostname), at: Date.now() };
        this.#addresses.set(hostname, cached);
      }
      // one just made in Apple's sheet may take iCloud a moment to list
      const addresses = cached.addresses.length > 0 ? cached.addresses : await this.#createdFor(hostname);
      return { state: "ready", addresses };
    } catch (error) {
      if (error instanceof ICloudError && error.code === "signed-out") {
        const kept = await this.#session.wasKept().catch(() => false);
        const addresses = await this.#createdFor(hostname);
        return { state: "signed-out", ...(kept ? {} : { keepTip: true }), addresses };
      }
      if (error instanceof ICloudError && error.code === "no-icloud-plus") {
        await this.deps.withoutICloudPlus();
        return { state: "needs-upgrade" };
      }
      return { state: "error", addresses: await this.#createdFor(hostname) };
    }
  }

  /** Whether this browser is signed out of icloud.com. Not when iCloud doesn't answer: signing in wouldn't help. */
  async signedOut(): Promise<boolean> {
    try {
      await this.#call(() => this.#service.check());
      return false;
    } catch (error) {
      return error instanceof ICloudError && error.code === "signed-out";
    }
  }

  generate(): Promise<string> {
    return this.#call(() => this.#service.generate());
  }

  async reserve(address: string, hostname: string): Promise<string> {
    const email = await this.#call(() => this.#service.reserve(address, hostname));
    // what was listed before may be gone, or never asked for: then iCloud is asked next time
    const listed = this.#addresses.get(hostname);
    if (listed) listed.addresses = [email, ...listed.addresses];
    return email;
  }

  async #created(): Promise<Record<string, string[]>> {
    return ((await browser.storage.session.get(CREATED))[CREATED] as Record<string, string[]> | undefined) ?? {};
  }

  async #createdFor(hostname: string): Promise<string[]> {
    const created = await this.#created().catch(() => ({}) as Record<string, string[]>);
    return (Object.hasOwn(created, hostname) ? created[hostname] : undefined) ?? [];
  }

  /** Remembers an address made for a site in Apple's sheet, which icloud.com can't list while signed out. */
  async created(address: string, hostname: string): Promise<void> {
    const addresses = [address, ...(await this.#createdFor(hostname))];
    await browser.storage.session.set({ [CREATED]: { ...(await this.#created()), [hostname]: addresses } });
  }

  /**
   * Renews a kept icloud.com sign-in that hasn't been used for a week, so it doesn't run out for
   * someone who rarely needs a new address. Does nothing for one that ends with the browser.
   */
  async renewIfDue(): Promise<void> {
    if (await this.#session.isDue()) await this.#call(() => this.#service.renew());
  }

  async setEnabled(on: boolean): Promise<void> {
    if (on) return this.#setRule();
    this.#rule = undefined;
    this.#service.reset();
    this.#addresses.clear();
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [HEADER_RULE_ID] });
    await this.#session.clear();
    await browser.storage.session.remove(CREATED);
  }

  /** Runs a call, turning Hide My Email off if the account turns out to lack iCloud+. */
  async #call<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ICloudError && error.code === "no-icloud-plus") await this.deps.withoutICloudPlus();
      // the menu asks again what to offer: not what it was while signed in
      if (error instanceof ICloudError && error.code === "signed-out") this.#addresses.clear();
      throw error;
    }
  }
}
