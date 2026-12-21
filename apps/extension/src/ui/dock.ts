// The bar at the bottom of the popup (docs/popup.md): a tile for each password manager, in colour
// while it's unlocked and grey while it isn't, then Lock and Settings. It stays in place while the
// rest is drawn again, so a tile lights up as its account unlocks.

import type { AccountView } from "../accounts/types.ts";
import { t } from "../i18n.ts";
import { accountState } from "../popup/screens.ts";
import { h } from "./h.ts";
import { icon, LOCK, SETTINGS } from "./icons.ts";
import { providerTile } from "./providers.ts";

/** What stands between an account and filling from it, in a few words; unlocked needs none. */
export function stateText(account: AccountView): string | undefined {
  const state = accountState(account);
  if (state === undefined) return undefined;
  return {
    unavailable: t("not_available"),
    "signed-out": t("signed_out"),
    "not-set-up": t("not_set_up"),
    locked: t("locked"),
  }[state];
}

export interface DockActions {
  account(account: AccountView): void;
  lock(): void;
  settings(): void;
}

export class Dock {
  readonly element = h("nav", { class: "dock", hidden: true });
  readonly #tiles = h("div", { class: "dock-tiles" });
  readonly #lock = h("button", { class: "dock-button", type: "button" }, icon(LOCK));
  /** The accounts as last drawn, by id. */
  #accounts = new Map<string, AccountView>();

  constructor(private readonly actions: DockActions) {
    const settings = h(
      "button",
      {
        class: "dock-button",
        type: "button",
        title: t("popup_settings"),
        ariaLabel: t("popup_settings"),
        dataset: { opens: "settings" },
      },
      icon(SETTINGS),
    );
    settings.addEventListener("click", () => actions.settings());
    this.#lock.addEventListener("click", () => actions.lock());
    this.element.append(this.#tiles, this.#lock, settings);
  }

  /** Shows `accounts` as they are now; `open`: the one whose unlock is on screen. */
  update(accounts: AccountView[], open?: string): void {
    this.#accounts = new Map(accounts.map((account) => [account.id, account]));
    const drawn = [...this.#tiles.children] as HTMLButtonElement[];
    const same = drawn.map((tile) => tile.dataset.account).join() === accounts.map(({ id }) => id).join();
    const tiles = same ? drawn : accounts.map(({ id }) => this.#tile(id));
    if (!same) this.#tiles.replaceChildren(...tiles);
    for (const tile of tiles) {
      const account = this.#accounts.get(tile.dataset.account ?? "");
      if (!account) continue;
      const state = stateText(account);
      tile.classList.toggle("off", state !== undefined);
      tile.classList.toggle("open", account.id === open);
      tile.title = [account.label, account.detail, state].filter(Boolean).join(" · ");
      tile.ariaLabel = tile.title;
    }
    const lockable = accounts.some((a) => a.state === "unlocked");
    const label = accounts.length > 1 ? t("lock_all") : t("lock");
    this.#lock.hidden = !lockable;
    this.#lock.title = label;
    this.#lock.ariaLabel = label;
    this.element.hidden = false;
  }

  /** All grey, as they're locked (the popup closes just after). */
  dim(): void {
    for (const tile of this.#tiles.children) tile.classList.add("off");
    this.#lock.hidden = true;
  }

  #tile(id: string): HTMLButtonElement {
    const account = this.#accounts.get(id) as AccountView;
    const all = [...this.#accounts.values()];
    // two of the same password manager: told apart by their emails' first letters
    const twin = all.some((other) => other.id !== id && other.provider === account.provider);
    const button = h(
      "button",
      { class: "dock-tile", type: "button", dataset: { account: id, opens: `account:${id}` } },
      providerTile(account.provider),
      twin && account.detail
        ? h("span", { class: "dock-letter", textContent: (account.detail[0] ?? "").toUpperCase() })
        : null,
    );
    button.addEventListener("click", () => {
      const now = this.#accounts.get(id);
      if (now) this.actions.account(now);
    });
    return button;
  }
}
