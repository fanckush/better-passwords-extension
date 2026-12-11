import "./style.css";
import { localizePage, t } from "@/src/i18n.ts";
import { SAVE_CARD_REFRESH, send } from "@/src/messages.ts";
import type { PasskeyCardAnswer, PasskeyCardDetails, PasskeyChoice, PasskeyUnlock } from "@/src/passkeys/types.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { CANCEL, CHECK, icon, LOCK, PASSKEY } from "@/src/ui/icons.ts";
import { providerTile } from "@/src/ui/providers.ts";

// The card offering the site's passkeys when it asks for one (see PasskeyCards: the background
// decides, this shows it), in the page's top right corner like the save card. An extension page in
// a closed frame: the page can't read it or click it for the user (only trusted clicks count). It
// never sees a key: only who each passkey signs in as, and the account it's in.

localizePage();
applySystemAccent();

const params = new URLSearchParams(window.location.hash.slice(1));
const scheme = params.get("scheme");
if (scheme === "light" || scheme === "dark") document.documentElement.dataset.scheme = scheme;
const nonce = params.get("nonce") ?? "";
const card = document.getElementById("card") as HTMLElement;

// the frame follows the card's height (see the save card)
let reported = 0;
function reportSize() {
  const root = getComputedStyle(document.documentElement);
  const height = Math.ceil(
    card.offsetHeight + Number.parseFloat(root.borderTopWidth) + Number.parseFloat(root.borderBottomWidth),
  );
  if (height === reported) return;
  reported = height;
  void send({ type: "passkey-card-resize", nonce, height }).catch(() => {});
}
new ResizeObserver(reportSize).observe(card);

function render(...children: (Node | null | false)[]) {
  card.replaceChildren(...children.filter((c): c is Node => c instanceof Node));
  reportSize();
}

let busy = false;
/** The background said the card changed while an answer was on its way: fetch it once that's back. */
let stale = false;

async function answer(choice: PasskeyCardAnswer) {
  if (busy) return;
  busy = true;
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  try {
    show(await send({ type: "passkey-card-answer", nonce, answer: choice }));
  } catch {
    // the card ended meanwhile: it closes
  } finally {
    busy = false;
    for (const button of card.querySelectorAll("button")) button.disabled = false;
    if (stale) {
      stale = false;
      load();
    }
  }
}

/** Only the user's own clicks (and keys) count: a page can't click for them in here anyway. */
function onClick<T extends HTMLElement>(el: T, choice: PasskeyCardAnswer): T {
  el.addEventListener("click", (event) => {
    if (event.isTrusted) void answer(choice);
  });
  return el;
}

function head(badge: Element, title: string, detail: string) {
  return h(
    "div",
    { class: "head" },
    badge,
    h("div", {}, h("div", { class: "title", textContent: title }), h("div", { class: "detail", textContent: detail })),
  );
}

function closeButton() {
  return onClick(h("button", { class: "close", type: "button", ariaLabel: t("cancel") }, icon(CANCEL)), {
    choice: "close",
  });
}

/** A passkey to sign in with; the account it's in when the card lists more than one. */
function choiceRow(choice: PasskeyChoice, accounts: number, using: string | undefined) {
  const text = h(
    "span",
    { class: "text" },
    h("span", { class: "value", textContent: choice.username || t("save_no_username") }),
    accounts > 1 ? h("span", { class: "account", textContent: choice.account }) : null,
  );
  // the account's tile is on the card's head; with several accounts, on each row
  const row = h(
    "button",
    { class: "choice", type: "button" },
    icon(PASSKEY),
    text,
    accounts > 1 ? providerTile(choice.provider) : null,
  );
  if (using === choice.ref) text.append(h("span", { class: "account", textContent: t("passkey_signing_in") }));
  if (using !== undefined) row.disabled = true;
  return onClick(row, { choice: "passkey", ref: choice.ref });
}

/** A locked account that may have a passkey for the site. */
function unlockRow(unlock: PasskeyUnlock) {
  const tile = h(
    "span",
    { class: "tile-holder" },
    providerTile(unlock.provider),
    h("span", { class: "lock-badge" }, icon(LOCK)),
  );
  const row = h(
    "button",
    { class: "choice", type: "button" },
    tile,
    h(
      "span",
      { class: "text" },
      h("span", { class: "value", textContent: t("unlock_account", { account: unlock.name }) }),
    ),
  );
  return onClick(row, { choice: "unlock", account: unlock.account });
}

/** The head's tile: the account's, as on the save card; with several accounts, a passkey. */
function headTile(view: Extract<PasskeyCardDetails["view"], { phase: "choose" }>) {
  const accounts = new Set([...view.passkeys.map((p) => p.account), ...view.unlock.map((u) => u.name)]);
  const provider = view.passkeys[0]?.provider ?? view.unlock[0]?.provider;
  return accounts.size === 1 && provider ? providerTile(provider) : h("span", { class: "glyph" }, icon(PASSKEY));
}

function show({ view, hostname }: PasskeyCardDetails) {
  if (view.phase === "notice") {
    const done = h("span", { class: "done" }, icon(CHECK));
    const ok = onClick(h("button", { class: "primary", type: "button", textContent: t("done") }), { choice: "close" });
    render(
      head(done, t("passkey_already_saved_title"), hostname),
      h("div", { class: "note", textContent: t("passkey_already_saved", { account: view.account }) }),
      h("div", { class: "actions end" }, h("span", { class: "another" }), ok),
    );
    return;
  }
  const accounts = new Set(view.passkeys.map((p) => p.account)).size;
  const rows = [...view.passkeys.map((p) => choiceRow(p, accounts, view.using)), ...view.unlock.map(unlockRow)];
  const notes = view.unlock.map((u) =>
    h("div", {
      class: "note",
      textContent:
        view.waiting === u.account
          ? t("passkey_unlock_then_choose", { account: u.name })
          : t("passkey_locked_may_have", { account: u.name }),
    }),
  );
  const another = onClick(
    h("button", { class: "secondary another", type: "button", textContent: t("passkey_use_another") }),
    {
      choice: "elsewhere",
    },
  );
  if (view.using !== undefined) another.disabled = true;
  render(
    closeButton(),
    head(headTile(view), t("passkey_sign_in_title"), hostname),
    rows.length > 0 ? h("div", { class: "choices" }, ...rows) : null,
    ...notes,
    view.error ? h("div", { class: "error", textContent: view.error }) : null,
    h("div", { class: "actions" }, another),
  );
}

function load() {
  void send({ type: "passkey-card", nonce })
    .then(show)
    .catch(() => void send({ type: "passkey-card-answer", nonce, answer: { choice: "close" } }).catch(() => {}));
}

// Escape closes it, as it closes the browser's own passkey prompt
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && event.isTrusted) void answer({ choice: "close" });
});

// the background says what the card shows changed (through the page's content script): fetch it.
// The page could send this too: it only makes the card ask the background again.
window.addEventListener("message", (event) => {
  if (event.data !== SAVE_CARD_REFRESH) return;
  if (busy) stale = true;
  else load();
});
load();
