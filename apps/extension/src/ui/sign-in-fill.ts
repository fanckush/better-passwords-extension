// Filling our own forms from the user's other accounts (docs/sign-in-fill.md): the master password
// a sign-in or unlock asks for, and its two-step code, are often saved in another password manager
// already. Our pages are no website, so no content script runs on them: the form names whose
// sign-in it is (SignInFor), and the list under its field looks like the inline menu's.

import "./sign-in-fill.css";
import type { LoginRef, OneTimeCodeRef } from "../accounts/registry.ts";
import { t } from "../i18n.ts";
import type { ItemSource, SignInFor } from "../messages.ts";
import { send } from "../messages.ts";
import { h } from "./h.ts";
import { icon, TIMER } from "./icons.ts";
import { providerBadge } from "./providers.ts";

export interface SignInFillOptions {
  /** Whose sign-in the form is for, as it stands now. Undefined: nothing to look at (yet). */
  for: () => SignInFor | undefined;
  /** Shows why a fill failed. */
  onError: (error: unknown) => void;
}

/** One row: a login or a code, and what choosing it does. */
interface Item {
  title: string;
  detail: string;
  source?: ItemSource;
  /** What typing narrows the list by: rows whose `match` starts with what's typed. */
  match: string;
  choose: () => Promise<void>;
}

/**
 * Logins for the username and password fields: choosing one fills both (just the password, in a
 * form without a username). `prefer`: the username to list first (the account's own email).
 */
export function offerSignInLogins(
  fields: { username?: HTMLInputElement; password: HTMLInputElement },
  options: SignInFillOptions & { prefer?: () => string | undefined },
): void {
  const load = async (): Promise<Item[]> => {
    const target = options.for();
    if (!target) return [];
    const { hostname, logins, sources } = await send({ type: "sign-in-logins", for: target });
    const prefer = options.prefer?.()?.toLowerCase();
    const first = logins.filter((login) => login.username.toLowerCase() === prefer);
    return [...first, ...logins.filter((login) => !first.includes(login))].map((login) => ({
      title: login.username || t("no_username"),
      detail: login.site ?? hostname ?? "",
      ...sourceOf(sources, login),
      match: login.username,
      choose: () => fillLogin(target, login),
    }));
  };
  const fillLogin = async (target: SignInFor, login: LoginRef) => {
    const credential = await send({ type: "sign-in-credential", for: target, ref: login.ref });
    if (fields.username) setValue(fields.username, credential.username);
    setValue(fields.password, credential.password);
  };
  if (fields.username) suggest(fields.username, load, options, true);
  suggest(fields.password, load, options, false);
}

/** Verification codes for a two-step code field: choosing one types it in, as if typed. */
export function offerSignInCodes(input: HTMLInputElement, options: SignInFillOptions): void {
  const load = async (): Promise<Item[]> => {
    const target = options.for();
    if (!target) return [];
    const { codes } = await send({ type: "sign-in-codes", for: target });
    // as in the inline menu: a timer, not whose it is
    return codes.map((code) => ({
      title: t("verification_code"),
      detail: code.username ? `${code.username} · ${code.domain}` : code.domain,
      match: "",
      choose: () => fillCode(target, code),
    }));
  };
  const fillCode = async (target: SignInFor, code: OneTimeCodeRef) => {
    const { code: digits } = await send({ type: "sign-in-code", for: target, ref: code.ref });
    setValue(input, digits);
  };
  suggest(input, load, options, false);
}

function sourceOf(sources: ItemSource[], item: { account: string }): { source?: ItemSource } {
  const source = sources.find((s) => s.id === item.account);
  return source ? { source } : {};
}

/** Sets a field as typing would, so what listens to it (the code box's formatting) sees it. */
function setValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

let lists = 0;

/**
 * The list under `input`: it opens by itself when the field gets focus and there's something to
 * offer, or on a click or ↓; it stays away with nothing to offer. `narrow`: typing in the field
 * lists only what starts with it. Drawn in the top layer, so no box around the field clips it.
 */
function suggest(
  input: HTMLInputElement,
  load: () => Promise<Item[]>,
  options: SignInFillOptions,
  narrow: boolean,
): void {
  const list = h("div", {
    class: "sign-in-fill",
    id: `sign-in-fill-${++lists}`,
    attrs: { role: "listbox", popover: "manual", "aria-label": t("saved_in_password_managers") },
  });
  let items: Item[] = [];
  /** Counts loads, so only the newest one draws. */
  let loads = 0;
  /** Closed with Escape, or chosen from: stays shut until asked for again (a click, ↓). */
  let dismissed = false;

  const isOpen = () => list.matches(":popover-open");
  // the field taken off the page while the list is open (the form moved on to its next step)
  const gone = new MutationObserver(() => {
    if (!input.isConnected) close();
  });
  const close = () => {
    gone.disconnect();
    if (isOpen()) list.hidePopover();
    list.remove();
  };
  const within = (node: unknown) => node === input || (node instanceof Node && list.contains(node));
  const shown = () => {
    const typed = narrow ? input.value.trim().toLowerCase() : "";
    return items.filter((item) => item.match.toLowerCase().startsWith(typed));
  };

  const draw = () => {
    const rows = shown();
    if (rows.length === 0 || dismissed || !input.isConnected || !within(document.activeElement)) return close();
    list.replaceChildren(...rows.map(row));
    if (!list.isConnected) document.body.append(list);
    if (!isOpen()) {
      list.showPopover();
      gone.observe(document.body, { childList: true, subtree: true });
    }
    place();
  };

  const row = (item: Item) => {
    const button = h(
      "button",
      { class: "row", type: "button", attrs: { role: "option" } },
      item.source
        ? h(
            "span",
            { class: "avatar" },
            (item.title[0] ?? "?").toUpperCase(),
            providerBadge(item.source.provider, item.source.label),
          )
        : icon(TIMER),
      h(
        "span",
        { class: "text" },
        h("span", { class: "title", textContent: item.title }),
        item.detail ? h("span", { class: "detail", textContent: item.detail }) : null,
      ),
    );
    // the field keeps focus on a click, so the list doesn't close under it
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => void pick(item));
    return button;
  };

  const pick = async (item: Item) => {
    dismissed = true;
    close();
    input.focus();
    try {
      await item.choose();
    } catch (error) {
      // chosen again (after dismissing Touch ID, say): that newer choice carries on
      if ((error as { code?: string }).code !== "superseded") options.onError(error);
    }
  };

  /**
   * Under the field, or above it where there's no room below (a small popup); as wide as its form,
   * where a button shares the field's row (the popup's Unlock).
   */
  const place = () => {
    const box = (input.closest(".reveal") ?? input).getBoundingClientRect();
    const across = (input.form ?? input).getBoundingClientRect();
    const height = list.offsetHeight;
    const below = box.bottom + 4 + height <= window.innerHeight || box.top - 4 - height < 0;
    list.style.left = `${across.left}px`;
    list.style.width = `${across.width}px`;
    list.style.top = `${below ? box.bottom + 4 : box.top - 4 - height}px`;
  };

  const open = async () => {
    const load_ = ++loads;
    let loaded: Item[];
    try {
      loaded = await load();
    } catch {
      // locked since, or no answer: nothing to offer
      loaded = [];
    }
    if (load_ !== loads) return;
    items = loaded;
    draw();
  };

  input.form?.addEventListener("submit", close);
  input.addEventListener("focus", (event) => {
    shownOnce = true;
    // back from its own list (Escape, a choice) it stays as it was; from anywhere else it offers again
    if (!within(event.relatedTarget)) dismissed = false;
    void open();
  });
  input.addEventListener("click", () => {
    dismissed = false;
    void open();
  });
  input.addEventListener("input", () => {
    if (isOpen() || !dismissed) draw();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (isOpen()) list.querySelector<HTMLElement>(".row")?.focus();
      else {
        dismissed = false;
        void open();
      }
    } else if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      dismissed = true;
      close();
    }
  });
  list.addEventListener("keydown", (event) => {
    const rows = [...list.querySelectorAll<HTMLElement>(".row")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") rows[Math.min(at + 1, rows.length - 1)]?.focus();
    else if (event.key === "ArrowUp") (at <= 0 ? input : rows[at - 1])?.focus();
    else if (event.key === "Escape") {
      dismissed = true;
      close();
      input.focus();
    } else return;
    event.preventDefault();
  });
  // focus left the field and its list: it closes
  for (const target of [input, list]) {
    target.addEventListener("focusout", (event) => {
      if (!within(event.relatedTarget)) close();
    });
  }
  window.addEventListener("resize", () => isOpen() && place());
  window.addEventListener("scroll", () => isOpen() && place(), true);
  // an account unlocked or locked elsewhere (the popup): what's offered may have changed
  let shownOnce = false;
  const changed = (message: { type?: string }) => {
    shownOnce ||= input.isConnected;
    // a form drawn again (the popup does, often) has new fields: this one is done
    if (shownOnce && !input.isConnected) browser.runtime.onMessage.removeListener(changed);
    else if (message.type === "accounts-changed" && document.activeElement === input && !dismissed) void open();
    return false;
  };
  browser.runtime.onMessage.addListener(changed);
}
