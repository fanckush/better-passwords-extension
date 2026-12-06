// The password managers a user can add, as the setup page and the popup show them: a tile (an
// original glyph, not the provider's logo) and a name, in one list to pick from.

import "./tiles.css";
import { OTHER_PROVIDER_ISSUE_URL } from "../config.ts";
import { t } from "../i18n.ts";
import { h } from "./h.ts";
import { CHEVRON_FORWARD, icon, KEY, MORE, OPEN, SHIELD } from "./icons.ts";

export type ProviderId = "apple" | "bitwarden";

const PROVIDERS: { id: ProviderId; name: string; glyph: string }[] = [
  { id: "apple", name: t("apple_passwords"), glyph: KEY },
  { id: "bitwarden", name: "Bitwarden", glyph: SHIELD },
];

/** The provider's tile, as on the picker and at the top of its setup. */
export function providerTile(id: string, size: "small" | "large" = "small"): HTMLElement {
  const glyph = PROVIDERS.find((p) => p.id === id)?.glyph ?? KEY;
  return h("span", { class: `tile tile-${id} ${size}`, attrs: { "aria-hidden": "true" } }, icon(glyph));
}

/** A login's source, as a small tile on its icon: named for screen readers and on hover. */
export function providerBadge(id: string, label: string): HTMLElement {
  const glyph = PROVIDERS.find((p) => p.id === id)?.glyph ?? KEY;
  return h(
    "span",
    {
      class: `tile tile-${id} source`,
      title: t("from_account", { account: label }),
      attrs: { role: "img", "aria-label": label },
    },
    icon(glyph),
  );
}

/**
 * One grouped list, a row per password manager that can be added (`hidden`: one that can't be
 * added twice and is already), then "Other", which asks for one on GitHub.
 */
export function providerPicker(options: { hidden?: (id: ProviderId) => boolean; choose: (id: ProviderId) => void }) {
  const rows = PROVIDERS.filter(({ id }) => !options.hidden?.(id)).map(({ id, name }) => {
    const row = h(
      "button",
      { class: "provider", type: "button" },
      providerTile(id),
      h("span", { class: "provider-text" }, h("span", { class: "name", textContent: name })),
      icon(CHEVRON_FORWARD),
    );
    row.addEventListener("click", () => options.choose(id));
    return row;
  });
  const other = h(
    "a",
    { class: "provider", href: OTHER_PROVIDER_ISSUE_URL, target: "_blank", rel: "noopener" },
    h("span", { class: "tile tile-other small", attrs: { "aria-hidden": "true" } }, icon(MORE)),
    h(
      "span",
      { class: "provider-text" },
      h("span", { class: "name", textContent: t("provider_another") }),
      h("span", { class: "provider-detail", textContent: t("provider_another_detail") }),
    ),
    icon(OPEN),
  );
  return h("div", { class: "providers" }, ...rows, other);
}
