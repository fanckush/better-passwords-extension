// The settings in a full tab, with a search over all of them (docs/popup.md): the pages at the side
// (pages.ts), and the one chosen, or while searching, every setting that matches.

import "./style.css";
import { DISPLAY_NAME } from "@/src/config.ts";
import { localizePage, t } from "@/src/i18n.ts";
import { type MenuMessage, send } from "@/src/messages.ts";
import { computerName, platform } from "@/src/platform.ts";
import { filterRows } from "@/src/popup/settings-search.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { icon, SEARCH } from "@/src/ui/icons.ts";
import { focusKey } from "@/src/ui/pages.ts";
import type { SettingsContext } from "../popup/settings.ts";
import { glyph } from "./glyphs.ts";
import { type TabPage, tabPages } from "./pages.ts";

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
    h("div", { class: "brand" }, h("img", { src: "/icon/96.png", alt: "" }), h("span", { textContent: DISPLAY_NAME })),
    h("label", { class: "search-field" }, icon(SEARCH), input),
    nav,
  ),
  h("div", { class: "main" }, failure, none, content),
);

interface Section {
  page: TabPage;
  element: HTMLElement;
}
let sections: Section[] = [];
let computer = "Mac";
/** Counts draws: one overtaken by another shows nothing. */
let turn = 0;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const context: SettingsContext = {
  // its rows open no pages: they're all here
  pages: { open: async () => {}, redraw: (error) => draw(error) },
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
const pages = tabPages(context);

async function ask(request: Promise<unknown>) {
  const error = await request.then(() => undefined, messageOf);
  await draw(error);
}

const inUse = () => sections.find(({ element }) => element.contains(document.activeElement));

/** Draws every page with what's true now, but `kept`, and shows the ones to show. */
async function draw(error?: string, kept?: Section): Promise<void> {
  const mine = ++turn;
  try {
    const drawn = await Promise.all(
      pages.map(async (page) => (kept?.page === page ? kept : sectionOf(page, await page.draw()))),
    );
    if (mine !== turn) return;
    place(drawn.filter((section) => section !== undefined));
  } catch (problem) {
    if (mine !== turn) return;
    error ??= messageOf(problem);
  }
  failure.textContent = error ?? "";
  failure.hidden = !error;
  show();
}

function sectionOf(page: TabPage, nodes: Node[]): Section | undefined {
  if (nodes.length === 0) return undefined;
  const title = h("h1", { textContent: page.title });
  const lead = h("p", { class: "page-lead", textContent: page.lead });
  return { page, element: h("section", { ariaLabel: page.title }, title, lead, ...nodes) };
}

/** Puts the sections in place of the old ones, with the focus where it was. */
function place(drawn: Section[]) {
  const page = inUse()?.page;
  const key = page && focusKey(document.activeElement);
  sections = drawn;
  // one that stays isn't taken out and put back, which would lose its focus
  const elements = sections.map(({ element }) => element);
  for (const old of [...content.children]) if (!elements.includes(old as HTMLElement)) old.remove();
  elements.forEach((element, i) => {
    if (content.children[i] !== element) content.insertBefore(element, content.children[i] ?? null);
  });
  const again = sections.find((section) => section.page === page)?.element;
  if (key && again && !again.contains(document.activeElement)) {
    again.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
  }
  // the links stay in place too, unless a page came or went
  const listed = [...nav.children].map((link) => (link as HTMLElement).dataset.page).join();
  if (listed !== sections.map((section) => section.page.id).join()) nav.replaceChildren(...sections.map(navLink));
}

function navLink({ page }: Section) {
  const link = h(
    "a",
    { href: `#${page.id}`, class: page.last ? "last" : "", dataset: { page: page.id } },
    glyph(page.glyph),
    h("span", { textContent: page.title }),
  );
  link.addEventListener("click", () => {
    input.value = "";
    show();
  });
  return link;
}

/** The page in the address, or while searching, every page with a setting that matches. */
function show() {
  const query = input.value.trim();
  const current = sections.find(({ page }) => `#${page.id}` === location.hash) ?? sections[0];
  let found = false;
  for (const { page, element } of sections) {
    const matches = filterRows(element, page.title, query);
    element.hidden = query ? !matches : page !== current?.page;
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
