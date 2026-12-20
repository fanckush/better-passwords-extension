// Reads a report's copy of a page the way the page itself was read: before it's sent, to know whether
// the copy still tells the same, in tests, and in scripts/reports/ with the detection of the day.

import { type CardControl, cardPart } from "../autofill/card-fields.ts";
import { fieldKind, isUnsurePasswordField, maySignIn } from "../autofill/fields.ts";
import { deepQueryAll } from "../autofill/shadow.ts";
import type { FieldReading } from "./types.ts";

/** What we take `el` for, as its menu would. */
export function readField(el: Element): FieldReading {
  if (el instanceof HTMLTextAreaElement) return {};
  const part = cardPart(el as CardControl);
  if (!(el instanceof HTMLInputElement)) return part ? { kind: "card", part } : {};
  const kind = fieldKind(el);
  if (!kind) return {};
  return {
    kind,
    ...(kind === "card" && part ? { part } : {}),
    ...(isUnsurePasswordField(el) ? { unsure: true as const } : {}),
    ...(kind === "email" && maySignIn(el) ? { signIn: true as const } : {}),
  };
}

export const sameReading = (a: FieldReading, b: FieldReading) =>
  a.kind === b.kind && a.part === b.part && a.unsure === b.unsure && a.signIn === b.signIn;

/** A report's HTML as a page of its own, its components put back together. Nothing in it runs or loads. */
export function openCopy(html: string): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const build = (root: ParentNode) => {
    for (const template of root.querySelectorAll<HTMLTemplateElement>("template[shadowrootmode]")) {
      const host = template.parentElement;
      template.remove();
      if (!host) continue;
      const shadow = host.attachShadow({ mode: "open" });
      shadow.append(template.content);
      build(shadow);
    }
  };
  build(doc);
  return doc;
}

/** Each numbered field of a copy, with what we take it for. */
export function readCopy(html: string): Map<number, FieldReading> {
  return new Map(
    deepQueryAll(openCopy(html), "[data-field]").map((el) => [Number(el.getAttribute("data-field")), readField(el)]),
  );
}
