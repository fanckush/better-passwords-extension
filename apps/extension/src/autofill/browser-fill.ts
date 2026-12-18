// Whether the browser's own password manager filled a login form, so the menu can offer to turn it
// off (src/browser-passwords.ts, issue #93). Chrome, Edge, Vivaldi, Opera, Firefox and Zen fill a
// saved password as the page loads; Brave when the user picks one from its list. The browser marks
// what it filled with the :autofill state, which no script can set: neither our fill nor another
// extension's sets it.
// Only password fields count: an email field the browser filled may be from its saved addresses.
// Checked in the browsers above in a macOS VM (2026-12-17).

const AUTOFILLED = ":autofill";
const AUTOFILLED_OLD = ":-webkit-autofill";

function autofilled(field: HTMLInputElement): boolean {
  try {
    return field.matches(AUTOFILLED);
  } catch {
    // a browser that doesn't know the standard name
    try {
      return field.matches(AUTOFILLED_OLD);
    } catch {
      return false;
    }
  }
}

/** Whether the browser filled a password field in `field`'s form (or its page, without a form). */
export function browserFilled(field: HTMLInputElement): boolean {
  if (field.type === "password" && autofilled(field)) return true;
  const scope: ParentNode = field.form ?? (field.getRootNode() as Document | ShadowRoot);
  for (const other of scope.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
    if (autofilled(other)) return true;
  }
  return false;
}
