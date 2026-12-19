import "./style.css";
import { localizePage, t } from "@/src/i18n.ts";
import { SAVE_CARD_REFRESH, type SaveCardAnswer, type SaveCardDetails, send } from "@/src/messages.ts";
import {
  type AllRowView,
  type Destination,
  type ItemChange,
  offersNever,
  waitsForUnlock,
  writable,
} from "@/src/saving/plan.ts";
import type { AllView } from "@/src/saving/save-cards.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { CHECK, icon, KEY, LOCK, PASSKEY, PAYMENT_CARD, PERSON } from "@/src/ui/icons.ts";
import { providerTile } from "@/src/ui/providers.ts";

// The card asking whether to save a login or a payment card, shown in the page's top right corner
// (see SaveCardHost), and what it runs (see SaveCards: the background decides, this shows it). It's
// an extension page in a closed frame: the page can't read it or click it for the user (only
// trusted clicks count). The password never reaches it, nor a card's number but its last 4 digits:
// it shows that one is there, not what it is.

localizePage();
applySystemAccent();

const params = new URLSearchParams(window.location.hash.slice(1));
const scheme = params.get("scheme");
if (scheme === "light" || scheme === "dark") document.documentElement.dataset.scheme = scheme;
const nonce = params.get("nonce") ?? "";
const card = document.getElementById("card") as HTMLElement;

// the frame follows the card's height: measured as it renders (a hidden frame gets no layout
// callbacks), and again whenever its layout settles later
let reported = 0;
function reportSize() {
  const root = getComputedStyle(document.documentElement);
  const height = Math.ceil(
    card.offsetHeight + Number.parseFloat(root.borderTopWidth) + Number.parseFloat(root.borderBottomWidth),
  );
  if (height === reported) return;
  reported = height;
  void send({ type: "save-card-resize", nonce, height }).catch(() => {});
}
new ResizeObserver(reportSize).observe(card);

/**
 * Puts `text` on the clipboard, in the click that asks: this frame sits on a web page, where the
 * async clipboard API may be refused, and a copy command in a click is allowed. Whether it worked.
 */
function copyText(text: string): boolean {
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
  };
  document.addEventListener("copy", onCopy);
  try {
    return document.execCommand("copy");
  } finally {
    document.removeEventListener("copy", onCopy);
  }
}

function render(...children: (Node | null | false)[]) {
  card.replaceChildren(...children.filter((c): c is Node => c instanceof Node));
  reportSize();
}

function head(badge: Element, title: string, detail: string) {
  return h(
    "div",
    { class: "head" },
    badge,
    h("div", {}, h("div", { class: "title", textContent: title }), h("div", { class: "detail", textContent: detail })),
  );
}

/** The account's tile; a locked one with a lock on its corner. */
function tile(to: Destination) {
  const base = providerTile(to.provider);
  if (to.state !== "locked") return base;
  return h("span", { class: "tile-holder" }, base, h("span", { class: "lock-badge" }, icon(LOCK)));
}

const pad = (n: number) => String(n).padStart(2, "0");
const date = ({ month, year }: { month: number; year: number }) => `${pad(month)}/${pad(year % 100)}`;

/** From the old value to the new, the way the page reads. */
const arrow = document.documentElement.dir === "rtl" ? "←" : "→";

/** What an update changes, as a field's name and its new value: never a secret's. */
function changeRow(change: ItemChange): [label: string, value: string] | undefined {
  switch (change.part) {
    case "expiry":
      return [t("save_expiry"), change.from ? `${date(change.from)} ${arrow} ${date(change.to)}` : date(change.to)];
    case "holder":
      return [t("save_name_on_card"), change.from ? `${change.from} ${arrow} ${change.to}` : change.to];
    case "code":
      return [t("save_security_code"), t("save_changed")];
    default:
      return undefined;
  }
}

/** What an update changes, under a heading of its own: the item above stays as it's named. */
function changesBox(changes: ItemChange[]) {
  const rows = changes.flatMap((change) => {
    const row = changeRow(change);
    if (!row) return [];
    const [label, value] = row;
    return [
      h(
        "div",
        { class: "row change" },
        h("span", { class: "label", textContent: label }),
        h("span", { class: "value", textContent: value }),
      ),
    ];
  });
  if (rows.length === 0) return null;
  return h(
    "div",
    { class: "changes" },
    h("div", { class: "caption", textContent: t("save_changes") }),
    h("div", { class: "login" }, ...rows),
  );
}

/**
 * What will be saved: a login's username and a password that's there but not shown, or a card's
 * name and the last digits of its number.
 */
function item({ subject }: SaveCardDetails) {
  if (subject.kind === "passkey") {
    return h(
      "div",
      { class: "login" },
      h(
        "div",
        { class: "row" },
        icon(PASSKEY),
        subject.username
          ? h("span", { class: "value", textContent: subject.username, dir: "auto" })
          : h("span", { class: "value none", textContent: t("save_no_username") }),
      ),
    );
  }
  const rows =
    subject.kind === "card"
      ? [
          h(
            "div",
            { class: "row" },
            icon(PAYMENT_CARD),
            h("span", { class: "value", textContent: `${subject.title} •••• ${subject.last4}` }),
          ),
        ]
      : [
          h(
            "div",
            { class: "row" },
            icon(PERSON),
            subject.username
              ? h("span", { class: "value", textContent: subject.username, dir: "auto" })
              : h("span", { class: "value none", textContent: t("save_no_username") }),
          ),
          h(
            "div",
            { class: "row" },
            icon(KEY),
            h("span", {
              class: "value dots",
              textContent: "••••••••••••",
              attrs: { "aria-label": t("save_password") },
            }),
          ),
        ];
  return h("div", { class: "login" }, ...rows);
}

let busy = false;
/** The background said the card changed while an answer was on its way: fetch it once that's back. */
let stale = false;

async function answer(choice: SaveCardAnswer) {
  if (busy) return;
  busy = true;
  for (const button of card.querySelectorAll("button")) button.disabled = true;
  try {
    show(await send({ type: "save-card-answer", nonce, answer: choice }));
  } catch {
    // the card ended meanwhile: it closes
    for (const button of card.querySelectorAll("button")) button.disabled = false;
  } finally {
    busy = false;
    if (stale) {
      stale = false;
      load();
    }
  }
}

function button(className: string, text: string, choice: SaveCardAnswer) {
  const el = h("button", { class: className, textContent: text });
  el.addEventListener("click", (event) => {
    if (event.isTrusted) void answer(choice);
  });
  return el;
}

/** Copies the password the page sent, for an account it can't be changed in from here. */
function copyButton(className: string, password: string, onCopied: () => void) {
  const copy = h("button", { class: className, textContent: t("copy_password") });
  copy.addEventListener("click", (event) => {
    if (!event.isTrusted || !copyText(password)) return;
    copy.textContent = t("copied");
    copy.disabled = true;
    onCopied();
    // cleared again in a while, as the popup's copies are
    void send({ type: "copied" }).catch(() => {});
  });
  return copy;
}

/** What one of all accounts has of the login, or how saving there went. */
function rowState({ check, progress, to }: AllRowView): string {
  switch (progress ?? check) {
    case "new":
      return t("save_row_new");
    case "changed":
      return t("save_row_changed");
    case "unsure":
      return t("save_row_there");
    case "same":
    case "had":
      return t("save_row_same");
    case "locked":
      return t("locked");
    case "unavailable":
      return t("save_row_unavailable");
    case "saving":
      return t("save_row_saving");
    case "asking":
      return t("save_row_asking");
    case "saved":
      return t("save_saved");
    case "updated":
      return t("save_row_updated");
    case "sent":
      return t("save_row_sent", { account: to.name });
    case "failed":
      return t("save_row_failed");
  }
}

/** The card for all accounts: each with what saving does there, and what it needs first. */
function showAll(details: SaveCardDetails, view: AllView) {
  const { rows, finished } = view;
  const begun = rows.some((row) => row.progress);
  const close = button("secondary", begun ? t("done") : t("not_now"), { choice: "not-now" });
  const cantChange = (row: AllRowView) => !row.progress && row.check === "changed" && !row.to.updates;

  const list = rows.map((row) => {
    const { to, progress, check, error } = row;
    const state = progress ?? check;
    const there = state === "same" || state === "had" || state === "saved" || state === "updated" || state === "sent";
    let action: HTMLButtonElement | undefined;
    if (waitsForUnlock(row)) action = button("secondary", t("unlock"), { choice: "unlock", account: to.account });
    else if (state === "failed") {
      action = button("secondary", t("try_again"), { choice: "retry", account: to.account });
    } else if (cantChange(row) && details.copy !== undefined) {
      action = copyButton("secondary", details.copy, () => {
        if (!rows.some((r) => waitsForUnlock(r) || writable(r))) close.textContent = t("done");
      });
    }
    // several rows may have the same button: each is named with its account
    action?.setAttribute("aria-label", `${action.textContent} – ${to.name}`);
    return h(
      "li",
      { class: "account" },
      tile(to),
      h(
        "div",
        { class: "account-text" },
        h("div", { class: "account-name", textContent: to.name, title: to.name }),
        h("div", { class: state === "failed" ? "error" : "detail", textContent: error ?? rowState(row) }),
      ),
      there ? h("span", { class: "there" }, icon(CHECK)) : null,
      action ?? null,
    );
  });

  const locked = rows.some(waitsForUnlock);
  const left = rows.filter((row) => !row.progress && (waitsForUnlock(row) || writable(row)));
  const byHand = rows.find(cantChange);
  const title = finished
    ? t("save_saved")
    : left.length === 0 && byHand
      ? t("save_copy_title", { account: byHand.to.name })
      : rows.some((row) => row.progress === "failed")
        ? t("save_all_partly")
        : t("save_all_title");
  const saveAll = left.length > 0 ? button("primary", t("save_to_all"), { choice: "save-all" }) : null;
  const unlockedOnly =
    locked && rows.some(writable) ? button("link", t("save_to_unlocked"), { choice: "save-unlocked" }) : null;
  render(
    finished
      ? head(h("span", { class: "done" }, icon(CHECK)), title, details.hostname)
      : h(
          "div",
          {},
          h("div", { class: "title", textContent: title }),
          h("div", { class: "detail", textContent: details.hostname }),
        ),
    item(details),
    h("ul", { class: "accounts" }, ...list),
    byHand && !finished ? h("div", { class: "note", textContent: t("save_copy_note") }) : null,
    finished
      ? null
      : h(
          "div",
          { class: "actions" },
          view.never ? button("link never", t("save_never"), { choice: "never" }) : h("span", { class: "never" }),
          h("div", { class: "answers" }, close, saveAll),
        ),
    !finished && unlockedOnly ? h("div", { class: "instead" }, unlockedOnly) : null,
  );
  // while it saves, nothing else is to be answered; and all of them means none is left locked
  if (view.busy) for (const el of card.querySelectorAll("button")) el.disabled = true;
  else if (saveAll) saveAll.disabled = locked;
}

function show(details: SaveCardDetails) {
  if (details.view.phase === "all") return showAll(details, details.view);
  const { view, subject, hostname } = details;
  const isCard = subject.kind === "card";
  const isPasskey = subject.kind === "passkey";
  if (view.phase === "done") {
    const done = h("span", { class: "done" }, icon(CHECK));
    const title =
      view.result === "already"
        ? t("save_already_saved")
        : view.result === "updated"
          ? isCard
            ? t("save_card_updated")
            : t("save_password_updated")
          : t("save_saved");
    render(head(done, title, t("save_in_account", { account: view.in.name })), item(details));
    return;
  }

  const { plan } = view;
  const { to } = plan;
  const notNow = button("secondary", t("not_now"), { choice: "not-now" });
  const lines: (Node | false)[] = [];
  let title: string;
  let primary: HTMLButtonElement | undefined;
  const instead: HTMLButtonElement[] = [];

  if (plan.step === "update" && !to.updates && details.copy !== undefined) {
    // the account can't change a saved password from here: the user pastes the new one there
    const password = details.copy;
    title = t("save_copy_title", { account: to.name });
    lines.push(h("div", { class: "note", textContent: t("save_copy_note") }));
    primary = copyButton("primary", password, () => {
      notNow.textContent = t("done");
    });
    for (const other of plan.others) {
      const label = t("save_update_in_instead", { account: other.name });
      instead.push(button("link", label, { choice: "save", account: other.account }));
    }
  } else if (plan.step === "update") {
    title = isCard
      ? t("save_update_card_title", { account: to.name })
      : t("save_update_password_title", { account: to.name });
    primary = button("primary", t("update"), { choice: "save", account: to.account });
    if (view.found) {
      const already = isCard ? t("save_already_card") : t("save_already_password");
      lines.push(h("div", { class: "note", textContent: already }));
    }
    for (const other of plan.others) {
      const label = t("save_update_in_instead", { account: other.name });
      instead.push(button("link", label, { choice: "save", account: other.account }));
    }
  } else {
    for (const other of plan.others) {
      const label = t("save_to_instead", { account: other.name });
      instead.push(button("link", label, { choice: "save", account: other.account }));
    }
    if (to.state === "unavailable") {
      title = t("save_unavailable_title", { account: to.name });
    } else {
      title = isCard
        ? t("save_card_title", { account: to.name })
        : isPasskey
          ? t("save_passkey_title", { account: to.name })
          : t("save_password_title", { account: to.name });
      const label = to.state === "ready" ? t("save") : to.asksFirst ? t("unlock") : t("save_unlock_and_save");
      primary = button("primary", label, { choice: "save", account: to.account });
    }
    if (view.waiting === to.account && to.state === "locked") {
      lines.push(h("div", { class: "note", textContent: t("save_unlock_then_saves", { account: to.name }) }));
    }
    for (const locked of plan.mayHave) {
      lines.push(h("div", { class: "note", textContent: t("save_may_have_card", { account: locked.name }) }));
    }
  }

  // a passkey can go where the browser keeps them instead (the Mac's, Google's, a security key)
  if (details.elsewhere) instead.unshift(button("link", t("save_another_way"), { choice: "elsewhere" }));
  const never = offersNever(plan)
    ? button("link never", t("save_never"), { choice: "never" })
    : h("span", { class: "never" });
  const detail = [to.state === "locked" ? t("locked") : "", hostname].filter(Boolean).join(" · ");
  render(
    head(tile(to), title, detail),
    item(details),
    plan.step === "update" ? changesBox(plan.changes) : null,
    ...lines,
    view.error ? h("div", { class: "error", textContent: view.error }) : null,
    h("div", { class: "actions" }, never, h("div", { class: "answers" }, notNow, primary ?? null)),
    instead.length > 0 ? h("div", { class: "instead" }, ...instead) : null,
  );
}

function load() {
  void send({ type: "save-card", nonce })
    .then(show)
    .catch(() => void send({ type: "save-card-answer", nonce, answer: { choice: "not-now" } }).catch(() => {}));
}

// the background says what the card shows changed (through the page's content script): fetch it.
// The page could send this too: it only makes the card ask the background again.
window.addEventListener("message", (event) => {
  if (event.data !== SAVE_CARD_REFRESH) return;
  if (busy) stale = true;
  else load();
});
load();
