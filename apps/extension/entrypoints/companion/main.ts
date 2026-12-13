import "./style.css";
import { COMPANION_DOWNLOAD_URL, REPO_URL } from "@/src/config.ts";
import { localizePage, t } from "@/src/i18n.ts";
import { send } from "@/src/messages.ts";
import { applySystemAccent } from "@/src/ui/accent.ts";
import { h } from "@/src/ui/h.ts";
import { ENVELOPE, icon, LOCK, PERSON, SAFE, SHIELD } from "@/src/ui/icons.ts";

// What the optional Mac app adds, in plain words, with what it asks for and one way to get it.
// Every "Get the App" in the extension opens this page.

localizePage();
document.title = t("companion_title");
applySystemAccent();

const page = document.getElementById("page") as HTMLElement;

function feature(path: string, title: string, detail: string) {
  return h("li", {}, icon(path), h("div", {}, h("strong", { textContent: title }), h("p", { textContent: detail })));
}

async function render() {
  const status = await send({ type: "get-status" }).catch(() => undefined);
  const installed = status?.companion === "ready" || status?.companion === "needs-setup";
  const update = installed ? status?.companionUpdate : undefined;
  // an app from before updates were built in is replaced by downloading the new one
  const download = !installed || update?.how === "download";
  let label = installed ? t("companion_open") : t("companion_download");
  if (update) {
    label =
      update.how === "download" ? t("download_update") : t("companion_update_to", { version: update.version ?? "" });
  }

  const primary = h("a", {
    class: "button primary",
    href: download ? COMPANION_DOWNLOAD_URL : "#",
    textContent: label,
  });
  if (!download) {
    primary.addEventListener("click", async (event) => {
      event.preventDefault();
      await send({ type: "open-companion-app" }).catch(() => {});
    });
  }

  page.replaceChildren(
    h("img", { class: "app-icon", src: "/icon/128.png", alt: "" }),
    h("h1", { textContent: t("companion_title") }),
    h("p", { class: "lead", textContent: t("companion_lead") }),
    h(
      "ul",
      { class: "features" },
      feature(LOCK, t("companion_skip_code"), t("companion_skip_code_detail")),
      feature(SHIELD, t("companion_bitwarden"), t("companion_bitwarden_detail")),
      feature(PERSON, t("companion_emails"), t("companion_emails_detail")),
      feature(ENVELOPE, t("companion_hme"), t("companion_hme_detail")),
      feature(SAFE, t("companion_strongbox"), t("companion_strongbox_detail")),
    ),
    h(
      "section",
      { class: "asks" },
      h("h2", { textContent: t("companion_asks") }),
      h(
        "ul",
        {},
        h("li", { textContent: t("companion_asks_touch_id") }),
        h("li", { textContent: t("companion_asks_accessibility") }),
        h("li", { textContent: t("companion_asks_contacts") }),
      ),
    ),
    h(
      "div",
      { class: "actions" },
      primary,
      h("a", { class: "button", href: `${REPO_URL}/blob/main/docs/companion.md`, textContent: t("how_it_works") }),
    ),
    h("p", {
      class: "fine",
      textContent: t("companion_fine"),
    }),
  );
}

void render();
