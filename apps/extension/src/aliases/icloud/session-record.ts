// What's remembered of this browser's icloud.com sign-in, so the menu knows whether to suggest "Keep
// me signed in" and the background when to renew a kept one. Nothing of the sign-in itself: one
// yes/no and a time. On disk, as the answer is needed after a restart, when the sign-in may be gone.

import type { SignInFound } from "./hide-my-email.ts";

const KEY = "icloudSignIn";
/** A kept sign-in lasts 30 days from its last check: checked this often, it never gets near that. */
const RENEW_AFTER_MS = 7 * 24 * 60 * 60_000;

interface Stored {
  /** The last sign-in was made with "Keep me signed in". */
  kept: boolean;
  /** When a kept sign-in was last checked; none once it's over. */
  checkedAt?: number;
}

export class SessionRecord {
  /** Writes one after another, as each depends on what's there. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly now: () => number = Date.now) {}

  async #load(): Promise<Stored | undefined> {
    return (await browser.storage.local.get(KEY))[KEY] as Stored | undefined;
  }

  #then<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#last.then(work);
    this.#last = done.catch(() => {});
    return done;
  }

  found(signIn: SignInFound): Promise<void> {
    return this.#then(async () => {
      let next: Stored;
      if (signIn === "ended") {
        const before = await this.#load();
        if (before?.checkedAt === undefined) return;
        next = { kept: before.kept };
      } else {
        next = signIn === "kept" ? { kept: true, checkedAt: this.now() } : { kept: false };
      }
      await browser.storage.local.set({ [KEY]: next });
    });
  }

  /** Whether the last sign-in was a kept one: someone who knows the box needs no tip about it. */
  wasKept(): Promise<boolean> {
    return this.#then(async () => (await this.#load())?.kept === true);
  }

  /** Whether a kept sign-in hasn't been checked for a while. */
  isDue(): Promise<boolean> {
    return this.#then(async () => {
      const checkedAt = (await this.#load())?.checkedAt;
      return checkedAt !== undefined && this.now() - checkedAt >= RENEW_AFTER_MS;
    });
  }

  clear(): Promise<void> {
    return this.#then(() => browser.storage.local.remove(KEY));
  }
}
