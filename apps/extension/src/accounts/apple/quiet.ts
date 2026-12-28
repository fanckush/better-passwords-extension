// Connecting to Apple Passwords without asking (docs/companion.md): when the companion app may enter
// the code without macOS checking it's the user first.
//
// Safari's rule: passwords are there for whoever uses the unlocked Mac, and where macOS asks before a
// fill (Touch ID), it does that itself. So the user confirms once in this browser, and again only
// after locking.

export interface QuietState {
  /** The user confirmed with Touch ID or the Mac's password once, for the app to enter the code. */
  confirmed?: boolean;
  /** Locked by the user, or with the computer: only the user unlocks it. */
  locked?: boolean;
}

export interface QuietStore {
  load(): Promise<QuietState | undefined>;
  save(state: QuietState): Promise<void>;
}

export class QuietConnect {
  #state: Promise<QuietState>;

  constructor(
    private readonly store: QuietStore,
    /** Whether the companion app can do it. */
    private readonly appCan: () => Promise<boolean>,
  ) {
    this.#state = store.load().then(
      (state) => ({ confirmed: state?.confirmed === true, locked: state?.locked === true }),
      () => ({}),
    );
  }

  async allowed(): Promise<boolean> {
    const { confirmed, locked } = await this.#state;
    return confirmed === true && locked !== true && (await this.appCan());
  }

  confirmed(): Promise<void> {
    return this.#set({ confirmed: true });
  }

  locked(locked: boolean): Promise<void> {
    return this.#set({ locked });
  }

  /** Counts at once, before it's saved: a lock mustn't leave a gap. */
  async #set(change: QuietState): Promise<void> {
    const before = this.#state;
    this.#state = before.then((state) => ({ ...state, ...change }));
    const [was, now] = await Promise.all([before, this.#state]);
    if ((now.confirmed ?? false) === (was.confirmed ?? false) && (now.locked ?? false) === (was.locked ?? false))
      return;
    // the latest, should another change have come in meanwhile
    await this.store.save(await this.#state);
  }
}
