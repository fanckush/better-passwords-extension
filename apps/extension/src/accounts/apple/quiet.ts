// Connecting to Apple Passwords without asking (docs/companion.md): when the companion app may enter
// the code without macOS checking it's the user first.
//
// Being connected shows no password where macOS asks at every fill, so asking to connect as well only
// asks twice. Apple's helper says whether macOS does, with each list of logins. Until it has said so,
// or where it doesn't (a Mac without Touch ID, or with it turned off for AutoFill), connecting is what
// guards the passwords, and asks. So does unlocking after the user locked.

export interface QuietState {
  /** macOS asks before every fill, as the helper last said. */
  asksAtFill?: boolean;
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
      (state) => state ?? {},
      () => ({}),
    );
  }

  async allowed(): Promise<boolean> {
    const { asksAtFill, locked } = await this.#state;
    return asksAtFill === true && locked !== true && (await this.appCan());
  }

  asksAtFill(asks: boolean): Promise<void> {
    return this.#set({ asksAtFill: asks });
  }

  locked(locked: boolean): Promise<void> {
    return this.#set({ locked });
  }

  /** Counts at once, before it's saved: a lock mustn't leave a gap. */
  async #set(change: QuietState): Promise<void> {
    const before = this.#state;
    this.#state = before.then((state) => ({ ...state, ...change }));
    const [was, now] = await Promise.all([before, this.#state]);
    if (now.asksAtFill === was.asksAtFill && (now.locked ?? false) === (was.locked ?? false)) return;
    // the latest, should another change have come in meanwhile
    await this.store.save(await this.#state);
  }
}
