// The popup's settings in a full tab, with a search over all of them (docs/popup.md). The pages are
// the popup's own (entrypoints/popup/settings.ts), drawn side by side instead of over each other.

import "./style.css";
import type { AccountView } from "@/src/accounts/types.ts";
import { DISPLAY_NAME } from "@/src/config.ts";
import { localizePage, t } from "@/src/i18n.ts";
import { type MenuMessage, send } from "@/src/messages.ts";
import { computerName, platform } from "@/src/platform.ts";
import { listedAccounts } from "@/src/popup/screens.ts";
import { filterRows } from "@/src/popup/settings-search.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { icon, SEARCH } from "@/src/ui/icons.ts";
import { focusKey, type Page } from "@/src/ui/pages.ts";
import { providerTile } from "@/src/ui/providers.ts";
import { accountPage, browserPage, type SettingsContext, settingsPage, suggestPage } from "../popup/settings.ts";

localizePage();
applySystemAccent();
document.title = `${t("popup_settings")} · ${DISPLAY_NAME}`;

const app = document.getElementById("app") as HTMLElement;
const input = h("input", { class: "search", type: "search", placeholder: t("settings_search") });
input.ariaLabel = t("settings_search");
const nav = h("nav", { ariaLabel: t("popup_settings") });
const failure = h("p", { class: "error", hidden: true, attrs: { role: "alert" } });
const none = h("p", { class: "none", attrs: { role: "status" } });
const content = h("div", { class: "pages" });
app.append(
  h(
    "header",
    { class: "side" },
    h("h1", { textContent: DISPLAY_NAME }),
    h("label", { class: "search-field" }, icon(SEARCH), input),
    nav,
  ),
  h("div", { class: "main" }, failure, none, content),
);

interface Section {
  page: Page;
  element: HTMLElement;
}
let sections: Section[] = [];
let computer = "Mac";
/** Counts draws: one overtaken by another shows nothing. */
let turn = 0;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const addressOf = (id: string) => `#${encodeURIComponent(id)}`;

const context: SettingsContext = {
  pages: {
    open: async (page) => {
      input.value = "";
      if (location.hash === addressOf(page.id)) show();
      else location.hash = addressOf(page.id);
    },
    redraw: (error) => draw(error),
  },
  tabId: () => undefined,
  computer: () => computer,
  // the page in use is right already, and its switch is still sliding: only the others follow
  changed: () => void draw(undefined, inUse()),
  unlock: ({ id }) => void ask(send({ type: "open-unlock", account: id })),
  lock: ({ id }) => void ask(send({ type: "lock", account: id })),
  openSetup: (route) => void browser.tabs.create({ url: browser.runtime.getURL(`/setup.html#${route}`) }),
  openCompanion: (type) => void ask(send({ type })),
  leave: () => {},
};

async function ask(request: Promise<unknown>) {
  const error = await request.then(() => undefined, messageOf);
  await draw(error);
}

const inUse = () => sections.find(({ element }) => element.contains(document.activeElement));

/** Draws every page with what's true now, but `kept`, and shows the ones to show. */
async function draw(error?: string, kept?: Section): Promise<void> {
  const mine = ++turn;
  try {
    const accounts = listedAccounts(await send({ type: "get-status" }));
    const pages = [
      settingsPage(context),
      suggestPage(context),
      browserPage(context),
      ...accounts.map((a) => accountPage(context, a)),
    ];
    const drawn = await Promise.all(
      pages.map(async (page) => (kept?.page.id === page.id ? kept : sectionOf(page, (await page.draw()) ?? []))),
    );
    if (mine !== turn) return;
    place(drawn);
    nav.replaceChildren(...pages.map((page) => navLink(page, accounts)));
  } catch (problem) {
    if (mine !== turn) return;
    error ??= messageOf(problem);
  }
  failure.textContent = error ?? "";
  failure.hidden = !error;
  show();
}

function sectionOf(page: Page, nodes: Node[]): Section {
  const title = h("h2", { textContent: page.title ?? "" });
  return { page, element: h("section", { ariaLabel: page.title ?? "" }, title, ...nodes) };
}

/** Puts the sections in place of the old ones, with the focus where it was. */
function place(drawn: Section[]) {
  const id = inUse()?.page.id;
  const key = id === undefined ? undefined : focusKey(document.activeElement);
  sections = drawn;
  // one that stays isn't taken out and put back, which would lose its focus
  const elements = sections.map(({ element }) => element);
  for (const old of [...content.children]) if (!elements.includes(old as HTMLElement)) old.remove();
  elements.forEach((element, i) => {
    if (content.children[i] !== element) content.insertBefore(element, content.children[i] ?? null);
  });
  const again = sections.find(({ page }) => page.id === id)?.element;
  if (key && again && !again.contains(document.activeElement)) {
    again.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
  }
}

function navLink(page: Page, accounts: AccountView[]) {
  const account = accounts.find((a) => page.id === `account:${a.id}`);
  const link = h(
    "a",
    { href: addressOf(page.id), dataset: { page: page.id } },
    account ? providerTile(account.provider) : null,
    h(
      "span",
      { class: "text" },
      h("span", { textContent: page.title ?? "" }),
      account?.detail ? h("span", { class: "detail", textContent: account.detail, dir: "auto" }) : null,
    ),
  );
  link.addEventListener("click", () => {
    input.value = "";
    show();
  });
  return link;
}

/** The page in the address, or while searching, every page with a row that matches. */
function show() {
  const query = input.value.trim();
  const current = sections.find(({ page }) => addressOf(page.id) === location.hash) ?? sections[0];
  let found = false;
  for (const section of sections) {
    const matches = filterRows(section.element, section.page.title ?? "", query);
    section.element.hidden = query ? !matches : section !== current;
    found ||= matches;
  }
  app.classList.toggle("searching", query !== "");
  none.textContent = query && !found ? t("settings_none") : "";
  for (const link of nav.querySelectorAll<HTMLElement>("a")) {
    if (!query && link.dataset.page === current?.page.id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

input.addEventListener("input", show);
addEventListener("hashchange", () => {
  show();
  scrollTo(0, 0);
});

// changed elsewhere (the popup, an account locking): followed here too
browser.runtime.onMessage.addListener((message: MenuMessage, sender) => {
  if (sender.id === browser.runtime.id && message.type === "accounts-changed") void draw();
  return false;
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.settings || changes.accounts) && !document.hasFocus()) void draw();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void draw();
});

void platform()
  .then((os) => {
    computer = computerName(os);
  })
  .finally(() => void draw());
