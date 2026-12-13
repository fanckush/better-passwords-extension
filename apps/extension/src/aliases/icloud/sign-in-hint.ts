// What to point at in Apple's sign-in form on icloud.com, for a sign-in that lasts: "Keep me signed
// in" comes only after the email, on the password's step, and never with a passkey, whose sign-in
// ends with the browser. Found by the form's own ids (2026-12); anything else there: no hint.

export type SignInHint =
  /** The first step offers a passkey too: the email is the way that can last. */
  | { say: "use-password"; at: HTMLElement }
  /** The checkbox is there and not ticked. */
  | { say: "keep-signed-in"; at: HTMLElement };

/** Apple hides a step's parts in several ways, some by covering or collapsing them. */
function shows(element: HTMLElement | null): element is HTMLElement {
  if (!element || element.closest("[aria-hidden='true']")) return false;
  const { width, height } = element.getBoundingClientRect();
  return width > 0 && height > 0 && getComputedStyle(element).visibility !== "hidden";
}

export function signInHint(doc: Document = document): SignInHint | undefined {
  const keep = doc.querySelector<HTMLInputElement>("input#remember-me[type='checkbox']");
  if (shows(keep)) return keep.checked ? undefined : { say: "keep-signed-in", at: keep };
  const email = doc.querySelector<HTMLInputElement>("input#account_name_text_field");
  const passkey = doc.querySelector<HTMLElement>("button#swp");
  return shows(email) && shows(passkey) ? { say: "use-password", at: email } : undefined;
}
