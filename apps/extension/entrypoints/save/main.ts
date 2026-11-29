import "./style.css";
import { type SaveCardAnswer, type SaveCardDetails, send } from "@/src/messages.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { CHECK, icon, KEY, PERSON } from "@/src/ui/icons.ts";
import { providerTile } from "@/src/ui/providers.ts";

// The card asking whether to save a login, shown in the page's top right corner (see SaveCardHost)
// for password managers that don't ask themselves. It's an extension page in a closed frame: the
// page can't read it or click it for the user (only trusted clicks count). The password never
// reaches it: the card shows that one is there, not what it is.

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

function render(...children: (Node | null)[]) {
  card.replaceChildren(...children.filter((c): c is Node => c !== null));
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

/** The login as it will be saved: its username, and a password that's there but not shown. */
function login(details: SaveCardDetails) {
  const username = details.username
    ? h("span", { class: "value", textContent: details.username })
    : h("span", { class: "value none", textContent: "No username" });
  return h(
    "div",
    { class: "login" },
    h("div", { class: "row" }, icon(PERSON), username),
    h(
      "div",
      { class: "row" },
      icon(KEY),
      h("span", { class: "value dots", textContent: "••••••••••••", attrs: { "aria-label": "Password" } }),
    ),
  );
}

async function answer(choice: SaveCardAnswer, details: SaveCardDetails, buttons: HTMLButtonElement[]) {
  for (const button of buttons) button.disabled = true;
  try {
    const { saved } = await send({ type: "save-card-answer", nonce, answer: choice });
    if (!saved) return;
    const done = h("span", { class: "done" }, icon(CHECK));
    render(head(done, details.update ? "Password Updated" : "Saved", `In ${details.account}`), login(details));
  } catch (e) {
    show(details, e instanceof Error ? e.message : String(e));
  }
}

function show(details: SaveCardDetails, error?: string) {
  const title = details.update ? `Update Password in ${details.account}?` : `Save to ${details.account}?`;
  const save = h("button", { class: "primary", textContent: details.update ? "Update" : "Save" });
  const notNow = h("button", { class: "secondary", textContent: "Not Now" });
  const never = h("button", { class: "link never", textContent: "Never for This Site" });
  const buttons = [save, notNow, never];
  const on = (button: HTMLButtonElement, choice: SaveCardAnswer) =>
    button.addEventListener("click", (event) => {
      if (event.isTrusted) void answer(choice, details, buttons);
    });
  on(save, "save");
  on(notNow, "not-now");
  on(never, "never");
  render(
    head(providerTile(details.provider), title, details.hostname),
    login(details),
    error ? h("div", { class: "error", textContent: error }) : null,
    h("div", { class: "actions" }, details.update ? h("span", { class: "never" }) : never, notNow, save),
  );
}

void send({ type: "save-card", nonce })
  .then((details) => show(details))
  .catch(() => void send({ type: "save-card-answer", nonce, answer: "not-now" }).catch(() => {}));
