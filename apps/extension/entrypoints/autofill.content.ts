import { BrowserDropdown } from "@/src/autofill/browser-dropdown.ts";
import { browserFilled } from "@/src/autofill/browser-fill.ts";
import {
  ATTRIBUTE_ORIGINAL,
  asksForPasskeys,
  focusWithoutBrowserLists,
  hasHiddenAddressList,
  hasHiddenPasskeyList,
  isReadOnly,
  listsSavedPasswords,
  readOnlyAfterTyping,
  readOnlyThisClick,
  restoreBrowserLists,
  showBrowserListsOnce,
  skipBrowserListsThisClick,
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
import { HeldBlur, onFocusLeft } from "@/src/autofill/flutter.ts";
import { HostedMenus } from "@/src/autofill/hosted-menus.ts";
import { InlineMenu } from "@/src/autofill/inline-menu.ts";
import { MenuHost } from "@/src/autofill/menu-host.ts";
import { MenuIcons } from "@/src/autofill/menu-icons.ts";
import { SaveCardHost } from "@/src/autofill/save-card-host.ts";
import { SentForms } from "@/src/autofill/sent-forms.ts";
import { deepActiveElement, deepQueryAll, deepTarget, formOf, isFocused } from "@/src/autofill/shadow.ts";
import { isGone } from "@/src/autofill/submission.ts";
import { setupImages, setupLinks } from "@/src/codes/candidates.ts";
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
import { type ContentMessage, type MenuMessage, type NewPasswordContext, type Settings, send } from "@/src/messages.ts";
import { watchFill } from "@/src/report/after-fill.ts";
import type { HiddenReason, MenuResult } from "@/src/report/types.ts";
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
    const placed = (above: boolean) => tellMenu({ type: "menu-placement", above });
    const menu = new InlineMenu(menuUrl, menuHost, placed, undefined, () => heldBlur.closed());
    // Flutter's sign-ins, which can't be filled once they hear that the menu took the focus
    const heldBlur = new HeldBlur(menu);
    onFocusLeft((event) => heldBlur.left(event));
    ctx.onInvalidated(() => onFocusLeft(undefined));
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
    // the card offering the site's passkeys (docs/passkeys.md), drawn like the save card
    const passkeyCard =
      window === window.top ? new SaveCardHost(browser.runtime.getURL("/passkey.html"), "app-passkey-card") : undefined;
    let request = 0;
    // the field the last request was about, until it's answered: its menu may be about to open
    let asking: HTMLInputElement | undefined;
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
    // point out the browser's own password manager when it fills a login form too (a setting)
    let browserFillHint = true;
    // the user turned the browser's own password manager off (a copy of the browser's setting)
    let browserPasswordsOff = false;
    // the menu opens by itself (a setting)
    let inlineMenu = true;
    // the last menu asked for on this page can't show that line (not set up yet, or no menu here)
    let noBrowserFillLine = false;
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

    /**
     * Shows a field icon on the field under the mouse, else on the focused one, if it hides a list.
     * Not on one the page made read-only: the browser has no list there, so the icon would do nothing.
     */
    function placeFieldIcon() {
      const focused = deepActiveElement();
      const field = [hoveredField, focused].find(
        (el): el is HTMLInputElement =>
          el instanceof HTMLInputElement && !isReadOnly(el) && (hasHiddenPasskeyList(el) || hasHiddenAddressList(el)),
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
      // Firefox reads the field's autocomplete as the field gets focus, not on a click: it gets focus
      // again now, which opens Firefox's list at once (see browser-lists.ts)
      const refocus = import.meta.env.FIREFOX && isFocused(field);
      if (refocus) field.blur();
      const shown = showBrowserListsOnce(field, done);
      if (shown) {
        browserList = field;
        browserListUsed = now || import.meta.env.FIREFOX;
      }
      if (refocus || (shown && import.meta.env.FIREFOX)) field.focus({ preventScroll: true });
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

    /** `asked`: the user clicked the field or pressed ↓; on focus alone, an empty menu stays hidden. */
    async function offer(field: HTMLInputElement, kind: FieldKind, asked: boolean) {
      if (menu.anchor === field || fillingCode) return;
      if (dismissed === field || dismissedGroup.has(field)) return notOpened(kind, "dismissed");
      if (field === browserList) return notOpened(kind, "browser-list");
      // like Safari: a code is offered while the field is empty, not over one being typed
      if (kind === "one-time-code" && oneTimeCodeGroup(field).some((box) => box.value !== "")) {
        return notOpened(kind, "has-text");
      }
      const ticket = ++request;
      asking = field;
      const before = field.value;
      typed = undefined;
      const unsure = kind === "login" && isUnsurePasswordField(field);
      const signIn = kind === "email" && maySignIn(field);
      const setup = kind === "one-time-code" && lookForSetup();
      const { show, nonce, orGenerate } = await send({
        type: "autofill-status",
        kind,
        unsure,
        signIn,
        setup,
      }).catch(() => ({
        show: "none" as const,
        nonce: undefined,
        orGenerate: undefined,
      }));
      if (ticket === request) asking = undefined;
      // the user may have moved on while we asked
      if (ticket !== request || !isFocused(field)) {
        if (nonce !== undefined) notOpened(kind, "moved-on", nonce);
        return;
      }
      const passkeys = hasHiddenPasskeyList(field);
      const quiet = !asked;
      if (kind === "login" || kind === "email") {
        noBrowserFillLine = nonce === undefined || show === "none" || show === "setup";
      }
      const browserFill = hintsBrowserFill(field, kind);
      if (nonce === undefined) {
        menu.close();
        // no menu here, so nothing can show the browser's lists on request: give them back
        restoreBrowserLists(field);
        placeFieldIcon();
      } else if ((kind === "new-password" || (unsure && field === sentForms.generated?.field)) && field.value !== "") {
        const generated = sentForms.generated;
        // our own password: say it's saved; one the user typed: stay out of the way
        if (
          show !== "none" &&
          generated &&
          formOf(generated.field) === formOf(field) &&
          field.value === generated.value
        ) {
          menu.open(field, generated.saved ? "generated" : "generated-unsaved", kind, nonce, {
            weaker: generated.weaker,
          });
        } else {
          notOpened(kind, "has-text", nonce);
          menu.close();
        }
      } else if (show === "email" && kind === "email") {
        menu.open(field, "email", kind, nonce, { logins: signIn, passkeys, quiet, browserFilled: browserFill });
        typedWhileAsking(field, kind, before);
      } else if (show === "codes" && kind === "one-time-code") {
        menu.open(field, "codes", kind, nonce, { quiet });
      } else if (show === "cards" && kind === "card") {
        menu.open(field, "cards", kind, nonce, { quiet });
      } else if (show === "logins" || show === "generate" || show === "locked" || show === "setup") {
        // "locked" and "setup" too: login fields include guessed usernames, but only next to a
        // password field, and the email field is usually the first one people click
        menu.open(field, show, kind, nonce, {
          orGenerate: orGenerate ?? false,
          passkeys,
          quiet,
          browserFilled: browserFill,
        });
        typedWhileAsking(field, kind, before);
      } else {
        menu.close();
      }
    }

    /** Notes why a field got no menu, for a report of the page (docs/reports.md). */
    function notOpened(kind: FieldKind, why: MenuResult, nonce?: string): void {
      void send({ type: "menu-not-opened", kind, why, ...(nonce === undefined ? {} : { nonce }) }).catch(() => {});
    }

    /** Fills with `fill`, and notes what became of the values, for a report of the page. */
    function watched<T extends string>(fill: () => T): T {
      return watchFill(fill, (after) => void send({ type: "fill-settled", after }).catch(() => {}));
    }

    // the images last seen while in a code field that may be an authenticator setup's QR code
    let setupImagesSeen = new Set<Element>();

    /** Whether the page may show an authenticator setup, for the code field the user is in (docs/adding-codes.md). */
    function lookForSetup(): boolean {
      setupImagesSeen = new Set(setupImages());
      return setupImagesSeen.size > 0 || setupLinks().length > 0;
    }

    /** A code field the user is in already, on a page whose QR code only showed now: asked about again. */
    function lookAgainForSetup(asked: boolean) {
      const field = deepActiveElement();
      if (minimal !== false || fillingCode || !(field instanceof HTMLInputElement)) return;
      if (fieldKind(field) !== "one-time-code" || dismissed === field || dismissedGroup.has(field)) return;
      if (setupImages().every((image) => setupImagesSeen.has(image))) return;
      if (menu.anchor === field) menu.close();
      void offer(field, "one-time-code", asked);
    }

    /** Whether `field` is one whose menu narrows down as the user types (see the "input" listener). */
    function filters(field: HTMLInputElement, kind: FieldKind | undefined): boolean {
      return kind === "email" || (kind === "login" && field.type !== "password");
    }

    /** What the user last typed, and in which field: never text the page's script put there. */
    let typed: { field: HTMLInputElement; value: string } | undefined;
    /**
     * The field a keystroke (a paste, dictation…) is about to change. A script's execCommand sends a
     * trusted "input" event too, but no "beforeinput": that tells the two apart.
     */
    let typingIn: EventTarget | null = null;

    /** The user typed while the menu was being asked for: it opens with that text, once it has drawn. */
    function typedWhileAsking(field: HTMLInputElement, kind: FieldKind, before: string) {
      if (menu.nonce && filters(field, kind) && typed?.field === field && typed.value !== before) {
        typedEarly = { nonce: menu.nonce, query: typed.value };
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

    /**
     * Tells the open menu that the browser's own password manager filled its form after the menu
     * opened: the user picked one of the browser's passwords, or the browser filled the page as it
     * loaded under a menu already open on an autofocused field. The menu ignores repeats.
     */
    function offerBrowserFillHint() {
      if (menu.isOpen && menu.anchor && hintsBrowserFill(menu.anchor)) tellMenu({ type: "menu-browser-filled" });
    }

    /** Whether the menu on `field` points out that the browser filled its form too (see browser-fill.ts). */
    function hintsBrowserFill(field: HTMLInputElement, kind = fieldKind(field)): boolean {
      return browserFillHint && (kind === "login" || kind === "email") && browserFilled(field);
    }
    const listsHidden = new MutationObserver((records) => {
      if (records.some((record) => record.target === menu.anchor)) offerPasskeys();
      placeFieldIcon();
    });
    const listsHiddenOptions = { subtree: true, attributes: true, attributeFilter: [ATTRIBUTE_ORIGINAL] };
    listsHidden.observe(document, listsHiddenOptions);
    ctx.onInvalidated(() => listsHidden.disconnect());
    // a field inside a component: its shadow root is watched too once the user gets to it
    const listsWatched = new WeakSet<ShadowRoot>();
    function watchListsOn(field: HTMLInputElement) {
      const root = field.getRootNode();
      if (!(root instanceof ShadowRoot) || listsWatched.has(root)) return;
      listsWatched.add(root);
      listsHidden.observe(root, listsHiddenOptions);
    }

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
      watchListsOn(target as HTMLInputElement);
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
      // focused without the browser's list (see focusWithoutBrowserLists). Already focused by a
      // click, it may show one, which would stay open over our menu: that closes it.
      if (!isFocused(field)) focusWithoutBrowserLists(field, { preventScroll: true });
      else browserDropdown.close(field);
      offerFor(field, true);
    }

    /** Minimal mode on or off, from the settings; on, any change to them may change which fields get icons. */
    function applySettings(settings: unknown) {
      browserFillHint = (settings as Partial<Settings> | undefined)?.browserFillHint !== false;
      browserPasswordsOff = (settings as Partial<Settings> | undefined)?.browserPasswordsOff === true;
      inlineMenu = (settings as Partial<Settings> | undefined)?.inlineMenu !== false;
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

    /** Turned off, the browser would still list the passwords it saved before, over our menu. */
    function keepsListClosed(field: HTMLInputElement): boolean {
      return browserPasswordsOff && listsSavedPasswords(field, fieldKind(field));
    }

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
        const target = deepTarget(event);
        hostedMenus?.dismissUnless(target);
        if (target === menu.element || fillingCode) return;
        // minimal mode: focus alone opens nothing (and before the settings are read, nothing yet)
        if (minimal !== false) {
          if (menu.isOpen && target !== menu.anchor) menu.close();
          return;
        }
        const asked = target === pressed;
        pressed = undefined;
        if (target !== dismissed) dismissed = undefined;
        if (!dismissedGroup.has(target as HTMLInputElement)) dismissedGroup.clear();
        if (!offerFor(target, asked) && menu.isOpen) menu.close();
        placeFieldIcon();
      },
      { capture: true },
    );
    // before the page hears it, and moves the field ("focusout" comes after)
    ctx.addEventListener(document, "blur", (event) => menu.fieldLeft(deepTarget(event)), { capture: true });
    ctx.addEventListener(
      document,
      "focusout",
      (event) => {
        browserDropdown.left(deepTarget(event));
        setTimeout(placeFieldIcon);
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "mouseover",
      (event) => {
        const target = deepTarget(event);
        for (const icon of fieldIcons) if (target !== icon.field) icon.hover(false);
        const field = target instanceof HTMLInputElement ? target : undefined;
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
        const target = deepTarget(event);
        for (const icon of fieldIcons) {
          if (target === icon.field) icon.hover(icon.hits(event.clientX, event.clientY));
        }
      },
      { capture: true, passive: true },
    );
    ctx.addEventListener(
      document,
      "mousedown",
      (event) => {
        const target = deepTarget(event);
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
        // the browser's list skips it where "off" no longer hides it (see browser-lists.ts)
        if (event.button === 0 && browserList && target === browserList) {
          if (!browserListUsed) {
            browserListUsed = true;
            return;
          }
          const field = browserList;
          browserList = undefined;
          stopShowingBrowserLists(field);
          skipBrowserListsThisClick(field);
          // the browser's address list is likely still open, and stays open until the field loses
          // focus (no script can press Escape): a moment out of the field closes it
          if (hasHiddenAddressList(field)) {
            field.blur();
            field.focus();
          }
          offerFor(field, true);
          return;
        }
        // a click on the field's label is one on the field: the menu stays (the browser takes focus
        // off the field and gives it back, which the menu, still on that field, rides out)
        const field = fieldPressed(target);
        pressed = event.button === 0 ? field : undefined;
        // any later click in a field where the browser has shown its list, or on its label: it skips
        // this one (a label's click gives the field focus, which Firefox opens its list on)
        if (event.button === 0 && field) skipBrowserListsThisClick(field);
        // the browser filled the form: its list of saved passwords would open over our menu, right on
        // the line that says so. Minimal mode: a click in the field is the browser's
        if (
          event.isTrusted &&
          event.button === 0 &&
          field &&
          minimal === false &&
          inlineMenu &&
          !noBrowserFillLine &&
          hintsBrowserFill(field)
        ) {
          readOnlyThisClick(field);
        }
        if (event.isTrusted && event.button === 0 && field && keepsListClosed(field)) readOnlyThisClick(field);
        if (event.button === 0 && field && isFocused(field)) lookAgainForSetup(true);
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
        // the browser filled the form as the page loaded, under a menu opened on focus before that
        if (menu.isOpen && clicked === menu.anchor) offerBrowserFillHint();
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
        // the page's script can't lead the user into the menu: their next Enter would choose a row
        if (!event.isTrusted) return;
        const target = deepTarget(event);
        // minimal mode: ↓ in a field with an icon opens its menu, as a click on the icon does
        if (minimal && event.key === "ArrowDown" && !menu.isOpen && menuIcons.has(target)) {
          event.preventDefault();
          toggleFromIcon(target);
          return;
        }
        const wasDismissed = target === dismissed || dismissedGroup.has(target as HTMLInputElement);
        if (event.key === "ArrowDown" && !menu.isOpen && wasDismissed) {
          event.preventDefault();
          dismiss(undefined);
          offerFor(target, true);
          return;
        }
        // Escape before the field's menu has opened counts too: it would open late, over what comes
        // next (a sign-in's button)
        const escaped = event.key === "Escape" ? [asking, menu.anchor].find((field) => field === target) : undefined;
        if (escaped) {
          // it closes the menu the user sees, as for the browser's own lists: not the page's dialog
          // or popover around the field too, nor whatever else the page does on Escape
          if (menu.isShowing) {
            event.preventDefault();
            event.stopPropagation();
          }
          request++;
          asking = undefined;
          dismiss(escaped);
          menu.close();
          return;
        }
        if (!menu.isOpen || target !== menu.anchor) return;
        // the arrow pointing at the menu leads into it (↑ when it sits above the field)
        if (event.key === (menu.isAbove ? "ArrowUp" : "ArrowDown")) {
          event.preventDefault();
          if (!menu.isShowing) filterMenu("", true);
          menu.focusMenu();
        }
      },
      { capture: true },
    );
    ctx.addEventListener(
      document,
      "beforeinput",
      (event) => {
        if (event.isTrusted) typingIn = deepTarget(event);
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
        // the browser filling a password it saved (a pick from its own list): it marks the fields
        // filled right after this event
        if (event.isTrusted && menu.isOpen) setTimeout(offerBrowserFillHint);
        // only the user's own typing: text the page sets itself must not probe which logins match
        const target = deepTarget(event);
        if (
          event.isTrusted &&
          !(event as InputEvent).isComposing &&
          target instanceof HTMLInputElement &&
          target !== browserList &&
          keepsListClosed(target)
        ) {
          readOnlyAfterTyping(target);
        }
        const byUser = event.isTrusted && target === typingIn;
        typingIn = null;
        if (byUser && target instanceof HTMLInputElement) typed = { field: target, value: target.value };
        if (!event.isTrusted || !menu.isOpen || target !== menu.anchor) return;
        const kind = fieldKind(target);
        if (byUser && filters(menu.anchor, kind)) {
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
    // an image drawn after its step's code field got focus (load doesn't bubble, but is captured)
    ctx.addEventListener(
      document,
      "load",
      (event) => {
        if (event.target instanceof HTMLImageElement) lookAgainForSetup(false);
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

    // what the page sends that may be worth saving (see SentForms); its listeners run after the menu's
    const sentForms = new SentForms({
      tell: (message) => void send(message).catch(() => {}),
      listen: (target, type, listener) => ctx.addEventListener(target, type as "change", listener, { capture: true }),
    });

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
      if (message.type === "show-passkey-card") {
        passkeyCard?.open(message.nonce);
        return false;
      }
      if (message.type === "passkey-card-resize") {
        passkeyCard?.resize(message.nonce, message.height);
        return false;
      }
      if (message.type === "passkey-card-close") {
        passkeyCard?.close(message.nonce);
        return false;
      }
      if (message.type === "passkey-card-refresh") {
        passkeyCard?.refresh(message.nonce);
        return false;
      }
      // for our passkey content script, which shares the frame
      if (message.type === "passkey-reply") return false;
      if (message.type === "generated-password-saved") {
        sentForms.generatedSaved(message.password);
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
        const result = watched(() => fillNewPassword(message.origin, message.password, field));
        if (result === "filled") sentForms.generatedFilled(field, message.password, message.strength !== "strong");
        if (menu.isCurrent(message.nonce)) {
          dismissed = field;
          menu.close();
        }
        sendResponse({ result });
        return false;
      }
      if (message.type === "generated-username-now") {
        sendResponse(sentForms.usernameFor(message.password));
        return false;
      }
      if (message.type === "sign-in-state") {
        sendResponse(sentForms.signInState());
        return false;
      }
      if (message.type === "fill-one-time-code") {
        // from the popup: the focused code field, else the page's first one
        const focused = deepActiveElement();
        const field =
          focused instanceof HTMLInputElement && isOneTimeCodeField(focused)
            ? focused
            : deepQueryAll<HTMLInputElement>(document, "input").find(
                (el) => fieldKind(el) === "one-time-code" && !isGone(el),
              );
        sendResponse({ result: field ? fillCode(message.origin, message.code, field) : "no-fields" });
        return false;
      }
      if (!menu.isCurrent(message.nonce)) return false;
      switch (message.type) {
        case "menu-resize":
          menu.resize(message.height, message.busy);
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
          void menu.doubt().then((why) => {
            const context: NewPasswordContext = {
              // the limits of every field the password goes into, the confirmation's too
              rules: newPasswordRules(field),
              // or the one typed on an earlier step (multi-step sign-ups): then nobody's account is guessed
              username: usernameNear(field) || sentForms.lastUsername,
              asksForUsername: asksForUsername(field),
              visible: why === undefined && menu.anchor === field,
              ...(why ? { why } : {}),
            };
            sendResponse(context);
          });
          return true;
        }
        case "menu-fill-email":
          fillChecked(message.nonce, sendResponse, (anchor) => {
            const result = fillEmail(message.origin, message.email, anchor);
            // (one that did nothing leaves the menu up, to say so)
            if (result === "filled") {
              dismissed = anchor;
              menu.close();
            }
            return result;
          });
          return true;
        case "menu-visible":
          // true, or why not: nothing but true counts
          void menu.choiceDoubt().then((why) => sendResponse(why ?? (menu.isCurrent(message.nonce) || "menu-gone")));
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
            // "needs-password": the background reads the password and asks again, menu still open. One
            // that did nothing leaves it up too, to say so, and offer to report the page
            if (result === "filled") {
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
     * been genuinely visible long enough (see InlineMenu.doubt); else answers "menu-hidden". A menu
     * that only just moved stays open, to say so and be chosen from again; a hidden one closes.
     */
    function fillChecked(
      nonce: string,
      sendResponse: (reply: { result: string; why?: HiddenReason }) => void,
      fill: (anchor: HTMLInputElement) => string,
    ) {
      const anchor = menu.anchor;
      void menu.choiceDoubt().then((why) => {
        // the menu may have closed, or moved to another field, while that was asked
        if (!anchor || why !== undefined || !menu.isCurrent(nonce) || menu.anchor !== anchor) {
          // (why goes to the background, for a report: the page hears neither)
          sendResponse({ result: "menu-hidden", why: why ?? "menu-gone" });
          if (menu.isCurrent(nonce) && why !== "too-soon") menu.close();
          return;
        }
        sendResponse({ result: watched(() => fill(anchor)) });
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
        if (!minimal) offerFor(deepActiveElement());
      });
  },
});
