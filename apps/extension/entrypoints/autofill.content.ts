import { BrowserDropdown } from "@/src/autofill/browser-dropdown.ts";
import {
  ATTRIBUTE_ORIGINAL,
  asksForPasskeys,
  hasHiddenAddressList,
  hasHiddenPasskeyList,
  restoreBrowserLists,
  showBrowserListsOnce,
  skipAddressListThisClick,
  stopShowingBrowserLists,
} from "@/src/autofill/browser-lists.ts";
import { cardFields } from "@/src/autofill/card-fields.ts";
import { FieldIcon } from "@/src/autofill/field-icon.ts";
import {
  type FieldKind,
  fieldKind,
  isOneTimeCodeField,
  isUnsurePasswordField,
  maySignIn,
  mayTakeNewPassword,
  oneTimeCodeGroup,
} from "@/src/autofill/fields.ts";
import { HostedMenus } from "@/src/autofill/hosted-menus.ts";
import { InlineMenu } from "@/src/autofill/inline-menu.ts";
import { MenuHost } from "@/src/autofill/menu-host.ts";
import { MenuIcons } from "@/src/autofill/menu-icons.ts";
import { SaveCardHost } from "@/src/autofill/save-card-host.ts";
import { holdsCard, readCard, sentCardNumber } from "@/src/autofill/sent-card.ts";
import {
  isGone,
  isUsernameInput,
  isUserSubmit,
  type SentLogin,
  sentLogin,
  submittedScope,
  watchUntilGone,
} from "@/src/autofill/submission.ts";
import { FILL_MATCHES } from "@/src/config.ts";
import {
  asksForUsername,
  fillCard,
  fillCredentials,
  fillEmail,
  fillNewPassword,
  fillOneTimeCode,
  newPasswordRules,
  usernameNear,
} from "@/src/fill.ts";
import {
  type ContentMessage,
  type MenuMessage,
  type NewPasswordContext,
  type Settings,
  type SignInState,
  send,
} from "@/src/messages.ts";
import { CONTACT_CARD, PASSKEY } from "@/src/ui/icons.ts";
import { frameOriginToFill } from "@/src/url-policy.ts";

/** Omit for each member of a union. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// The page, its own iframes, and sign-in frames of the page's site on another of its hosts (see
// frameOriginToFill and isSameSiteFrame). Logins in iframes of other sites are never filled.
export default defineContentScript({
  matches: FILL_MATCHES,
  allFrames: true,
  runAt: "document_idle",
  main(ctx) {
    if (!frameOriginToFill()) return;
    const menuUrl = browser.runtime.getURL("/menu.html");
    // draws menus in this document: ours, and in the top frame those of frames inside the page too
    const menuHost = new MenuHost(() => [...fieldIcons.map((icon) => icon.element), ...menuIcons.elements()]);
    const menu = new InlineMenu(menuUrl, menuHost, (above) => tellMenu({ type: "menu-placement", above }));
    // the page draws the menus of frames inside it, which can't draw past their own edges (#47)
    const hostedMenus =
      window === window.top
        ? new HostedMenus(menuHost, menuUrl, (nonce, event) => {
            void send({ type: "menu-host-event", nonce, event }).catch(() => {});
          })
        : undefined;
    if (hostedMenus) {
      ctx.addEventListener(window, "message", (event) => hostedMenus.heard(event), { capture: true });
      ctx.onInvalidated(() => hostedMenus.closeAll());
    }
    // the card asking to save a login (for password managers that don't ask), in the top frame only
    const saveCard = window === window.top ? new SaveCardHost(browser.runtime.getURL("/save.html")) : undefined;
    let request = 0;
    // the field whose menu the user just dismissed; it stays closed there until they ask again
    let dismissed: HTMLInputElement | undefined;
    // the same for the fields that go together: a code split into one box per digit (focus moves
    // across them), a payment form (filling one fills them all)
    let dismissedGroup = new Set<HTMLInputElement>();
    // a code being filled moves focus from box to box: no menu for those
    let fillingCode = false;
    // the field showing the browser's lists instead of our menu, until the user leaves it
    let browserList: HTMLInputElement | undefined;
    // whether the browser has had its click there yet ("Use a Passkey" promises it the next one)
    let browserListUsed = false;
    // the icon at the end of a field whose browser list is hidden (see browser-lists.ts): a click on
    // it opens that list at once, as the click is the field's (see field-icon.ts, and the mousedown
    // handler below). The field to show it on is the one under the mouse, else the focused one. One
    // per field: the passkey icon when its passkey list is hidden (it gives back the address list
    // too), else the address icon.
    const passkeyIcon = new FieldIcon({ tag: "app-passkey-icon", art: PASSKEY });
    const addressIcon = new FieldIcon({ tag: "app-address-icon", art: CONTACT_CARD });
    const fieldIcons = [passkeyIcon, addressIcon];
    let hoveredField: HTMLInputElement | undefined;
    ctx.onInvalidated(() => {
      for (const icon of fieldIcons) icon.hide();
    });
    // minimal mode (a setting): the menu never opens by itself. An icon at the end of each field that
    // would have one opens it (so does ↓ in the field). A click in the field is the page's and the
    // browser's, so the browser's lists aren't hidden then (see browser-lists.content.ts).
    // Undefined until the settings are read: nothing opens on focus meanwhile.
    let minimal: boolean | undefined;
    const menuIcons = new MenuIcons((fields) => send({ type: "menu-icons", fields }));
    // the browser's own list on a field, which a click on our icon must close (see browser-dropdown.ts)
    const browserDropdown = new BrowserDropdown();
    ctx.onInvalidated(() => menuIcons.stop());
    // the field the mouse was last pressed on, or on its label: a focus that follows is a click's,
    // which shows the menu even with nothing saved (see the menu's "quiet")
    let pressed: HTMLInputElement | undefined;
    // what was typed into the field before its menu could hear it (still loading, or not even open
    // yet), for the menu once it has drawn: else it lists what the text already rules out
    let typedEarly: { nonce: string; query: string } | undefined;

    /** Shows a field icon on the field under the mouse, else on the focused one, if it hides a list. */
    function placeFieldIcon() {
      const focused = document.activeElement;
      const field = [hoveredField, focused].find(
        (el): el is HTMLInputElement =>
          el instanceof HTMLInputElement && (hasHiddenPasskeyList(el) || hasHiddenAddressList(el)),
      );
      const shown = field && (hasHiddenPasskeyList(field) ? passkeyIcon : addressIcon);
      for (const icon of fieldIcons) {
        if (icon === shown && field) icon.show(field);
        else icon.hide();
      }
    }

    /** The field icon a mouse event at (x, y) on `target` is on, if any. */
    function fieldIconAt(target: EventTarget | null, x: number, y: number): FieldIcon | undefined {
      return fieldIcons.find((icon) => target === icon.field && icon.hits(x, y));
    }

    /** The browser shows its lists on `field` for this click (`now`), or the next one there. */
    function showBrowserList(field: HTMLInputElement, now: boolean) {
      const done = () => {
        if (browserList === field) browserList = undefined;
      };
      if (!showBrowserListsOnce(field, done)) return;
      browserList = field;
      browserListUsed = now;
    }

    /** Keeps the menu closed on `field`, and on the fields that go with it (see dismissedGroup). */
    function dismiss(field: HTMLInputElement | undefined) {
      dismissed = field;
      const kind = field && fieldKind(field);
      const group =
        kind === "one-time-code"
          ? oneTimeCodeGroup(field as HTMLInputElement)
          : kind === "card"
            ? cardFields(field as HTMLInputElement).flatMap(({ field: f }) =>
                f instanceof HTMLInputElement ? [f] : [],
              )
            : [];
      dismissedGroup = new Set(group);
    }
    // new-password fields by menu nonce: a save can outlast the menu (macOS asks the user first)
    const newPasswordFields = new Map<string, HTMLInputElement>();
    // the last generated password we filled: to recognise it, and to save it once the form is sent
    let generated:
      | { field: HTMLInputElement; value: string; saved: boolean; username: string; weaker: boolean }
      | undefined;

    /** `asked`: the user clicked the field or pressed ↓; on focus alone, an empty menu stays hidden. */
    async function offer(field: HTMLInputElement, kind: FieldKind, asked: boolean) {
      if (menu.anchor === field || dismissed === field || dismissedGroup.has(field) || fillingCode) return;
      if (field === browserList) return;
      // like Safari: a code is offered while the field is empty, not over one being typed
      if (kind === "one-time-code" && oneTimeCodeGroup(field).some((box) => box.value !== "")) return;
      const ticket = ++request;
      const before = field.value;
      const unsure = kind === "login" && isUnsurePasswordField(field);
      const signIn = kind === "email" && maySignIn(field);
      const { show, nonce, orGenerate } = await send({ type: "autofill-status", kind, unsure, signIn }).catch(() => ({
        show: "none" as const,
        nonce: undefined,
        orGenerate: undefined,
      }));
      // the user may have moved on while we asked
      if (ticket !== request || document.activeElement !== field) return;
      const passkeys = hasHiddenPasskeyList(field);
      const quiet = !asked;
      if (nonce === undefined) {
        menu.close();
        // no menu here, so nothing can show the browser's lists on request: give them back
        restoreBrowserLists(field);
        placeFieldIcon();
      } else if ((kind === "new-password" || (unsure && field === generated?.field)) && field.value !== "") {
        // our own password: say it's saved; one the user typed: stay out of the way
        if (show !== "none" && generated?.field.form === field.form && field.value === generated.value) {
          menu.open(field, generated.saved ? "generated" : "generated-unsaved", kind, nonce, {
            weaker: generated.weaker,
          });
        } else {
          menu.close();
        }
      } else if (show === "email" && kind === "email") {
        menu.open(field, "email", kind, nonce, { logins: signIn, passkeys, quiet });
        typedWhileAsking(field, kind, before);
      } else if (show === "codes" && kind === "one-time-code") {
        menu.open(field, "codes", kind, nonce, { quiet });
      } else if (show === "cards" && kind === "card") {
        menu.open(field, "cards", kind, nonce, { quiet });
      } else if (show === "logins" || show === "generate" || show === "locked" || show === "setup") {
        // "locked" and "setup" too: login fields include guessed usernames, but only next to a
        // password field, and the email field is usually the first one people click
        menu.open(field, show, kind, nonce, { orGenerate: orGenerate ?? false, passkeys, quiet });
        typedWhileAsking(field, kind, before);
      } else {
        menu.close();
      }
    }

    /** Whether `field` is one whose menu narrows down as the user types (see the "input" listener). */
    function filters(field: HTMLInputElement, kind: FieldKind | undefined): boolean {
      return kind === "email" || (kind === "login" && field.type !== "password");
    }

    /** The user typed while the menu was being asked for: it opens with that text, once it has drawn. */
    function typedWhileAsking(field: HTMLInputElement, kind: FieldKind, before: string) {
      if (menu.nonce && filters(field, kind) && field.value !== before) {
        typedEarly = { nonce: menu.nonce, query: field.value };
      }
    }

    /** Sends the open menu a message straight (see MenuMessage); in Firefox, the background passes it on. */
    function tellMenu(message: DistributiveOmit<MenuMessage, "nonce">) {
      const nonce = menu.nonce;
      if (!nonce) return;
      void browser.runtime.sendMessage({ ...message, nonce } as MenuMessage).catch(() => {});
    }

    /**
     * Tells the open menu that the browser's passkey list is hidden on its field, when the page tagged
     * the field after the menu opened (GitHub's autofocused username field). The menu ignores repeats.
     */
    function offerPasskeys() {
      if (menu.isOpen && menu.anchor && hasHiddenPasskeyList(menu.anchor)) tellMenu({ type: "menu-passkeys" });
    }
    const listsHidden = new MutationObserver((records) => {
      if (records.some((record) => record.target === menu.anchor)) offerPasskeys();
      placeFieldIcon();
    });
    listsHidden.observe(document, { subtree: true, attributes: true, attributeFilter: [ATTRIBUTE_ORIGINAL] });
    ctx.onInvalidated(() => listsHidden.disconnect());

    /**
     * Tells the open menu what's typed in its username field, so it lists only the logins that match.
     * `asked`: an empty query from a click or ↓, which shows the menu even with nothing saved.
     */
    function filterMenu(query: string, asked = false) {
      tellMenu({ type: "menu-filter", query, asked });
    }

    /** Offers a menu for `target` if it gets one; returns whether it does. */
    function offerFor(target: EventTarget | null, asked = false): boolean {
      const kind = fieldKind(target);
      if (!kind) return false;
      void offer(target as HTMLInputElement, kind, asked);
      return true;
    }

    /** Minimal mode: the icon on `field` (or ↓ there) opens its menu, or closes it if it's open. */
    function toggleFromIcon(field: HTMLInputElement) {
      if (menu.isOpen && menu.anchor === field) {
        dismiss(field);
        menu.close();
        return;
      }
      dismiss(undefined);
      // focused by script, not a click: the browser shows no passkey list for that. Already focused
      // by a click, it may show one, which would stay open over our menu: that closes it.
      if (document.activeElement !== field) field.focus({ preventScroll: true });
      else browserDropdown.close(field);
      offerFor(field, true);
    }

    /** Minimal mode on or off, from the settings; on, any change to them may change which fields get icons. */
    function applySettings(settings: unknown) {
      const on = (settings as Partial<Settings> | undefined)?.minimalMode === true;
      if (on === minimal) {
        if (on) menuIcons.refresh();
        return;
      }
      minimal = on;
      if (on) {
        menu.close();
        menuIcons.start();
      } else {
        menuIcons.stop();
      }
    }
    const settingsChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes.settings) applySettings(changes.settings.newValue);
    };
    browser.storage.onChanged.addListener(settingsChanged);
    // an orphaned copy (extension updated or disabled) has lost browser.storage by now
    ctx.onInvalidated(() => browser.storage?.onChanged.removeListener(settingsChanged));

    /** The field a press on `target` is for: the field itself, or the one its label is for. */
    function fieldPressed(target: EventTarget | null): HTMLInputElement | undefined {
      if (target instanceof HTMLInputElement) return target;
      const control = target instanceof Element ? target.closest("label")?.control : undefined;
      return control instanceof HTMLInputElement ? control : undefined;
    }

    ctx.addEventListener(
      document,
      "focusin",
      (event) => {
        hostedMenus?.dismissUnless(event.target);
        if (event.target === menu.element || fillingCode) return;
        // minimal mode: focus alone opens nothing (and before the settings are read, nothing yet)
        if (minimal !== false) {
          if (menu.isOpen && event.target !== menu.anchor) menu.close();
          return;
        }
        const asked = event.target === pressed;
        pressed = undefined;
        if (event.target !== dismissed) dismissed = undefined;
        if (!dismissedGroup.has(event.target as HTMLInputElement)) dismissedGroup.clear();
        if (!offerFor(event.target, asked) && menu.isOpen) menu.close();
        placeFieldIcon();
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "focusout",
      (event) => {
        browserDropdown.left(event.target);
        setTimeout(placeFieldIcon);
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "mouseover",
      (event) => {
        for (const icon of fieldIcons) if (event.target !== icon.field) icon.hover(false);
        const field = event.target instanceof HTMLInputElement ? event.target : undefined;
        if (field === hoveredField) return;
        hoveredField = field;
        placeFieldIcon();
      },
      { capture: true, passive: true },
    );
    ctx.addEventListener(
      document,
      "mousemove",
      (event) => {
        for (const icon of fieldIcons) {
          if (event.target === icon.field) icon.hover(icon.hits(event.clientX, event.clientY));
        }
      },
      { capture: true, passive: true },
    );
    ctx.addEventListener(
      document,
      "mousedown",
      (event) => {
        const target = event.target;
        hostedMenus?.dismissUnless(target);
        // minimal mode's icon opens (or closes) the menu. The click is on our own element, never the
        // field's: the page doesn't hear of it, and the browser shows no passkey list for it.
        const iconField = menuIcons.fieldOf(target);
        if (iconField) {
          if (!event.isTrusted) return;
          event.preventDefault();
          event.stopPropagation();
          pressed = undefined;
          if (event.button === 0) toggleFromIcon(iconField);
          return;
        }
        browserDropdown.pressed(target, { trusted: event.isTrusted, button: event.button });
        // a click on a field icon is a click on its field: the browser's list opens for it, ours closes
        if (
          event.button === 0 &&
          target instanceof HTMLInputElement &&
          fieldIconAt(target, event.clientX, event.clientY)
        ) {
          if (menu.isOpen) menu.close();
          if (browserList !== target) showBrowserList(target, true);
          return;
        }
        // after the browser's turn, a click on the field's text is ours again: the token goes out
        // before the browser sees this click (with no passkeys, its list never even showed), and
        // the address list skips it (see browser-lists.ts)
        if (event.button === 0 && browserList && target === browserList) {
          if (!browserListUsed) {
            browserListUsed = true;
            return;
          }
          const field = browserList;
          browserList = undefined;
          stopShowingBrowserLists(field);
          skipAddressListThisClick(field);
          // the browser's address list is likely still open, and stays open until the field loses
          // focus (no script can press Escape): a moment out of the field closes it
          if (hasHiddenAddressList(field)) {
            field.blur();
            field.focus();
          }
          offerFor(field, true);
          return;
        }
        // any later click in a field whose address list the browser has shown: it skips this one
        if (event.button === 0 && target instanceof HTMLInputElement) skipAddressListThisClick(target);
        // a click on the field's label is one on the field: the menu stays (the browser takes focus
        // off the field and gives it back, which the menu, still on that field, rides out)
        const field = fieldPressed(target);
        pressed = event.button === 0 ? field : undefined;
        const clicked = field ?? target;
        if (menu.isOpen && clicked !== menu.element && clicked !== menu.anchor) menu.close();
        // minimal mode: a click in a passkey field is the browser's, which shows its list over our menu
        if (minimal && menu.isOpen && clicked === menu.anchor && asksForPasskeys(menu.anchor)) {
          dismiss(menu.anchor);
          menu.close();
        }
        // clicking the field while nothing typed matches brings every login back, and shows the
        // menu that opened hidden for having nothing saved
        if (menu.isOpen && !menu.isShowing && clicked === menu.anchor) filterMenu("", true);
        // clicking a field whose menu was dismissed asks for it again (minimal mode: its icon does)
        if (!minimal && field && (field === dismissed || dismissedGroup.has(field))) {
          dismiss(undefined);
          offerFor(field, true);
        }
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "keydown",
      (event) => {
        // minimal mode: ↓ in a field with an icon opens its menu, as a click on the icon does
        if (minimal && event.key === "ArrowDown" && !menu.isOpen && menuIcons.has(event.target)) {
          event.preventDefault();
          toggleFromIcon(event.target);
          return;
        }
        const wasDismissed = event.target === dismissed || dismissedGroup.has(event.target as HTMLInputElement);
        if (event.key === "ArrowDown" && !menu.isOpen && wasDismissed) {
          event.preventDefault();
          dismiss(undefined);
          offerFor(event.target, true);
          return;
        }
        if (!menu.isOpen || event.target !== menu.anchor) return;
        if (event.key === "Escape") {
          // it closes the menu the user sees, as for the browser's own lists: not the page's dialog
          // or popover around the field too, nor whatever else the page does on Escape
          if (menu.isShowing) {
            event.preventDefault();
            event.stopPropagation();
          }
          dismiss(menu.anchor);
          menu.close();
        }
        // the arrow pointing at the menu leads into it (↑ when it sits above the field)
        if (event.key === (menu.isAbove ? "ArrowUp" : "ArrowDown")) {
          event.preventDefault();
          if (!menu.isShowing) filterMenu("", true);
          menu.focusMenu();
        }
      },
      { capture: true },
    );
    // typing a username (or a sign-up email) narrows the suggestions down; typing a sign-in password
    // hides them until it's emptied or they're asked for again; typing a new password of one's own
    // closes the suggestions
    ctx.addEventListener(
      document,
      "input",
      (event) => {
        // only the user's own typing: text the page sets itself must not probe which logins match
        if (!event.isTrusted || !menu.isOpen || event.target !== menu.anchor) return;
        const kind = fieldKind(event.target);
        if (filters(menu.anchor, kind)) {
          filterMenu(menu.anchor.value);
          // a menu still loading misses that message: it gets the text once it has drawn
          if (!menu.hasRendered && menu.nonce) typedEarly = { nonce: menu.nonce, query: menu.anchor.value };
        }
        if (kind === "login" && menu.anchor.type === "password") {
          tellMenu({ type: "menu-typing", typing: menu.anchor.value !== "" });
        }
        // typing a code of one's own (one sent by SMS, say), or a card's number, closes the suggestions too
        if (kind !== "new-password" && kind !== "one-time-code" && kind !== "card") return;
        dismiss(menu.anchor);
        menu.close();
      },
      { capture: true },
    );
    ctx.addEventListener(window, "scroll", () => menu.position(), { capture: true, passive: true });
    ctx.addEventListener(window, "resize", () => menu.position());
    // a click outside an iframe never reaches it, but focus moving out to the page around it does
    if (window !== window.top) ctx.addEventListener(window, "blur", () => menu.frameBlurred());
    ctx.onInvalidated(() => menu.close());
    // the page may be drawing this frame's menu: it goes with the frame
    ctx.addEventListener(window, "pagehide", () => menu.close());

    // Like Safari: a generated password is filled right away, and offered for saving once the
    // page moves on with it: the password field goes away (a dialog closes, a step
    // moves on) or the tab navigates (watched by the background). An invalid or rejected form
    // keeps the field, so it isn't asked. Asking once too often beats missing a save: the prompt
    // has Not Now.
    let lastUsername = "";
    let stopWatching = () => {};

    /** The username to save with: the form's, or the last one typed on the page (multi-step sign-ups). */
    function trackUsername() {
      if (!generated || isGone(generated.field)) return;
      const username = usernameNear(generated.field) || lastUsername;
      if (username === generated.username) return;
      generated.username = username;
      void send({ type: "generated-username", username }).catch(() => {});
    }
    ctx.addEventListener(
      document,
      "change",
      (event) => {
        if (isUsernameInput(event.target) && event.target.value.trim()) lastUsername = event.target.value.trim();
        trackUsername();
      },
      { capture: true },
    );

    function watchGenerated(field: HTMLInputElement) {
      stopWatching();
      stopWatching = watchUntilGone(field, () => {
        if (generated?.field !== field || field.value !== generated.value) return;
        void send({ type: "generated-form-gone", username: generated.username }).catch(() => {});
      });
    }

    // A password (typed, or filled) is captured as its form is sent (a submit, Enter, a click on a
    // button) and offered for saving once the page moves on, as with a generated one: its field
    // goes away, or the tab navigates (the background then asks, see saveSentLogin). The user is
    // asked only about a new account or password (see offerSave).
    let sent: SentLogin | undefined;
    let stopWatchingSent = () => {};

    // A card typed into a payment form is offered for saving the same way (see offerCardSave)
    let sentCard: { field: HTMLInputElement; key: string } | undefined;
    let stopWatchingCard = () => {};

    function noteCard(scope: ParentNode | undefined) {
      const field = scope && sentCardNumber(scope);
      const card = field && readCard(field);
      if (!field || !card) return;
      const key = JSON.stringify(card);
      if (sentCard?.field === field && sentCard.key === key) return;
      sentCard = { field, key };
      void send({ type: "card-sent", card }).catch(() => {});
      stopWatchingCard();
      stopWatchingCard = watchUntilGone(field, () => {
        if (sentCard?.field !== field) return;
        sentCard = undefined;
        void send({ type: "card-form-gone" }).catch(() => {});
      });
    }

    function noteSent(scope: ParentNode | undefined, cardScope = scope) {
      noteCard(cardScope);
      const login = scope && sentLogin(scope, lastUsername);
      // a password we generated has its own save
      if (!login || login.password === generated?.value) return;
      const same = sent?.field === login.field && sent.password === login.password;
      if (same && sent?.username === login.username) return;
      sent = login;
      void send({ type: "login-sent", username: login.username, password: login.password }).catch(() => {});
      stopWatchingSent();
      // the background has it from here; the page keeps no copy past the form
      stopWatchingSent = watchUntilGone(login.field, () => {
        if (sent?.field !== login.field) return;
        sent = undefined;
        void send({ type: "login-form-gone" }).catch(() => {});
      });
    }
    ctx.addEventListener(
      document,
      "submit",
      (event) => {
        if (isUserSubmit(event)) noteSent(event.target as HTMLFormElement);
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "click",
      (event) => {
        if (event.isTrusted) noteSent(submittedScope(event.target), submittedScope(event.target, undefined, holdsCard));
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "keydown",
      (event) => {
        if (event.isTrusted && event.key === "Enter") {
          noteSent(submittedScope(event.target, "Enter"), submittedScope(event.target, "Enter", holdsCard));
        }
      },
      { capture: true },
    );
    // typing the password again (the site said it was wrong): the one sent is no good
    ctx.addEventListener(
      document,
      "input",
      (event) => {
        if (!event.isTrusted || !sent || event.target !== sent.field || sent.field.value === sent.password) return;
        sent = undefined;
        stopWatchingSent();
        void send({ type: "login-edited" }).catch(() => {});
      },
      { capture: true },
    );

    /** Whether the sign-in with the sent login went through: the page moved on without asking again. */
    function signInState(): SignInState {
      if (sent && !isGone(sent.field)) return "watching";
      // a password field on the page that loaded next: back at the sign-in, the password was wrong
      const inputs = Array.from(document.querySelectorAll("input"));
      return inputs.some((el) => el.type === "password" && !isGone(el)) ? "failed" : "moved-on";
    }

    // messages relayed by the background from our menu page; only our extension can send these
    browser.runtime.onMessage.addListener((message: ContentMessage, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id) return false;
      if (message.type === "show-save-card") {
        saveCard?.open(message.nonce);
        return false;
      }
      if (message.type === "save-card-resize") {
        saveCard?.resize(message.nonce, message.height);
        return false;
      }
      if (message.type === "save-card-close") {
        saveCard?.close(message.nonce);
        return false;
      }
      if (message.type === "save-card-refresh") {
        saveCard?.refresh(message.nonce);
        return false;
      }
      if (message.type === "generated-password-saved") {
        if (generated?.value === message.password) generated.saved = true;
        return false;
      }
      if (message.type === "menu-host") {
        // a frame inside the page asks the page to draw its menu (see HostedMenus)
        if (!hostedMenus) return false;
        hostedMenus.handle(message.nonce, message.op).then(sendResponse, () => sendResponse(null));
        return true;
      }
      if (message.type === "menu-host-event") {
        menu.hostEvent(message.nonce, message.event);
        return false;
      }
      if (message.type === "menu-fill-new-password") {
        const field = newPasswordFields.get(message.nonce);
        newPasswordFields.delete(message.nonce);
        if (!field) {
          sendResponse({ result: "no-fields" });
          return false;
        }
        const result = fillNewPassword(message.origin, message.password, field);
        if (result === "filled") {
          generated = {
            field,
            value: message.password,
            saved: false,
            username: "",
            weaker: message.strength !== "strong",
          };
          trackUsername();
          watchGenerated(field);
        }
        if (menu.isCurrent(message.nonce)) {
          dismissed = field;
          menu.close();
        }
        sendResponse({ result });
        return false;
      }
      if (message.type === "sign-in-state") {
        sendResponse(signInState());
        return false;
      }
      if (message.type === "fill-one-time-code") {
        // from the popup: the focused code field, else the page's first one
        const focused = document.activeElement;
        const field =
          focused instanceof HTMLInputElement && isOneTimeCodeField(focused)
            ? focused
            : Array.from(document.querySelectorAll("input")).find(
                (el) => fieldKind(el) === "one-time-code" && !isGone(el),
              );
        sendResponse({ result: field ? fillCode(message.origin, message.code, field) : "no-fields" });
        return false;
      }
      if (!menu.isCurrent(message.nonce)) return false;
      switch (message.type) {
        case "menu-resize":
          menu.resize(message.height);
          // the menu has drawn, so it hears a message that came too early for it
          offerPasskeys();
          if (typedEarly?.nonce === message.nonce) filterMenu(typedEarly.query);
          typedEarly = undefined;
          return false;
        case "menu-close": {
          const anchor = menu.anchor;
          dismissed = anchor;
          void menu.focusField().then(() => {
            if (menu.isCurrent(message.nonce)) menu.close();
          });
          return false;
        }
        case "menu-focus-field":
          void menu.focusField();
          return false;
        case "menu-show-passkeys": {
          // the browser shows its list on the user's next click in the field (it shows suggestions
          // for clicks only); our menu stays out of its way there until the user leaves the field
          const field = menu.anchor;
          menu.close();
          if (field) showBrowserList(field, false);
          return false;
        }
        case "menu-new-password-context": {
          const field = menu.anchor;
          if (!field || !mayTakeNewPassword(field)) {
            sendResponse(undefined);
            return false;
          }
          newPasswordFields.set(message.nonce, field);
          void menu.isTrustworthy().then((visible) => {
            const context: NewPasswordContext = {
              // the limits of every field the password goes into, the confirmation's too
              rules: newPasswordRules(field),
              // or the one typed on an earlier step (multi-step sign-ups): then nobody's account is guessed
              username: usernameNear(field) || lastUsername,
              asksForUsername: asksForUsername(field),
              visible: visible && menu.anchor === field,
            };
            sendResponse(context);
          });
          return true;
        }
        case "menu-fill-email":
          fillChecked(message.nonce, sendResponse, (anchor) => {
            const result = fillEmail(message.origin, message.email, anchor);
            dismissed = anchor;
            menu.close();
            return result;
          });
          return true;
        case "menu-visible":
          void menu.isTrustworthy().then((visible) => sendResponse(visible && menu.isCurrent(message.nonce)));
          return true;
        case "menu-fill-one-time-code":
          fillChecked(message.nonce, sendResponse, (anchor) => fillCode(message.origin, message.code, anchor));
          return true;
        case "menu-fill-card":
          fillChecked(message.nonce, sendResponse, (anchor) => {
            // first: the fill may focus the form's security code, which mustn't get the menu again
            dismiss(anchor);
            menu.close();
            return fillCard(message.origin, message.card, anchor);
          });
          return true;
        case "menu-fill":
          fillChecked(message.nonce, sendResponse, (anchor) => {
            const result = fillCredentials(message.origin, message.username, message.password, anchor);
            // "needs-password": the background reads the password and asks again, menu still open
            if (result !== "needs-password") {
              dismissed = anchor;
              menu.close();
            }
            return result;
          });
          return true;
      }
    });

    /**
     * Fills with `fill` into the field of the menu `nonce`, if that menu is still open there and has
     * been genuinely visible long enough (see InlineMenu.isTrustworthy); else answers "menu-hidden".
     */
    function fillChecked(
      nonce: string,
      sendResponse: (reply: { result: string }) => void,
      fill: (anchor: HTMLInputElement) => string,
    ) {
      const anchor = menu.anchor;
      void menu.isTrustworthy().then((trustworthy) => {
        // the menu may have closed, or moved to another field, while that was asked
        if (!anchor || !trustworthy || !menu.isCurrent(nonce) || menu.anchor !== anchor) {
          sendResponse({ result: "menu-hidden" });
          if (menu.isCurrent(nonce)) menu.close();
          return;
        }
        sendResponse({ result: fill(anchor) });
      });
    }

    /** Fills a code; the menu stays closed on its boxes, which the fill focuses one by one. */
    function fillCode(origin: string, code: string, field: HTMLInputElement) {
      fillingCode = true;
      try {
        const result = fillOneTimeCode(origin, code, field);
        dismiss(field);
        menu.close();
        return result;
      } finally {
        fillingCode = false;
      }
    }

    // a field focused before the content script ran (autofocus) gets its menu now, unless minimal
    void browser.storage.local
      .get("settings")
      .then(
        ({ settings }) => applySettings(settings),
        () => applySettings(undefined),
      )
      .then(() => {
        if (!minimal) offerFor(document.activeElement);
      });
  },
});
