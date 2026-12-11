// Fields inside web components: a page may build its inputs into a component's shadow root (Reddit's
// sign-in, mdui, Material Web, Shoelace), out of reach of what reads only the page's own tree. Events
// from there reach the page with the component as their target, `document.activeElement` is the
// component, and the input belongs to no form. These read past that, into open shadow roots. A
// closed one stays closed: the page's own scripts can't see into it either.

/** The element an event happened on, inside any open shadow root: listeners outside get its host. */
export function deepTarget(event: Event): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

/** The focused element, inside any open shadow root. */
export function deepActiveElement(doc: Document = document): Element | null {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/** Whether `el` has the focus, wherever it is. */
export function isFocused(el: Element): boolean {
  return (el.getRootNode() as Document | ShadowRoot).activeElement === el;
}

/** The element's parent, stepping out of a shadow root to its host. */
export function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** Element.closest, going on past shadow roots to their hosts. */
export function composedClosest(el: Element, selector: string): Element | null {
  let at: Element | null = el;
  while (at) {
    const found = at.closest(selector);
    if (found) return found;
    const root = at.getRootNode();
    at = root instanceof ShadowRoot ? root.host : null;
  }
  return null;
}

/** Whether `node` is `scope` or inside it, shadow roots included. */
export function deepContains(scope: Node, node: Node): boolean {
  for (let at: Node | null = node; at; at = at.parentNode ?? (at instanceof ShadowRoot ? at.host : null)) {
    if (at === scope) return true;
  }
  return false;
}

/**
 * The form `el` is sent with: its own, or for a field inside a component, the form around the
 * component (a field in a shadow root belongs to no form of the page's).
 */
export function formOf(el: HTMLInputElement | HTMLSelectElement | HTMLButtonElement): HTMLFormElement | null {
  if (el.form) return el.form;
  const root = el.getRootNode();
  if (!(root instanceof ShadowRoot)) return null;
  const form = composedClosest(root.host, "form");
  return form instanceof HTMLFormElement ? form : null;
}

/**
 * The component a field inside a shadow root stands for, when it's that component's only field:
 * its own attributes say what the field is for (Reddit's `<faceplate-text-input name="username">`).
 */
export function componentOf(el: HTMLInputElement): Element | undefined {
  const root = el.getRootNode();
  if (!(root instanceof ShadowRoot)) return undefined;
  return root.querySelectorAll("input, select, textarea").length === 1 ? root.host : undefined;
}

/** The name and id a field goes by: its own, and its component's (see componentOf). */
export function namesOf(el: HTMLInputElement): string {
  const host = componentOf(el);
  return host ? `${el.name} ${el.id} ${host.getAttribute("name") ?? ""} ${host.id}` : `${el.name} ${el.id}`;
}

/**
 * querySelectorAll, inside open shadow roots too, in the order they show: a component's own
 * elements come right after it.
 */
export function deepQueryAll<E extends Element = Element>(scope: ParentNode, selector: string): E[] {
  // most pages have no components: the browser's own query then
  if (!hasComponents(scope)) return Array.from(scope.querySelectorAll<E>(selector));
  const found: E[] = [];
  const visit = (elements: NodeListOf<Element>) => {
    for (const el of elements) {
      if (el.matches(selector)) found.push(el as E);
      if (el.shadowRoot) visit(el.shadowRoot.querySelectorAll("*"));
    }
  };
  if (scope instanceof Element && scope.shadowRoot) visit(scope.shadowRoot.querySelectorAll("*"));
  visit(scope.querySelectorAll("*"));
  return found;
}

/** The page's components (elements with an open shadow root), found once for all the asking one task does. */
let pageComponents: { doc: Document; hosts: Element[] } | undefined;

/**
 * Whether `scope` holds a component, or is one. Looking at every element is what costs (a field's
 * kind asks many times, and minimal mode asks for every field): the page's are found once per task.
 */
function hasComponents(scope: ParentNode): boolean {
  if (!(scope as Node).isConnected) {
    return (
      (scope instanceof Element && scope.shadowRoot !== null) ||
      Array.prototype.some.call(scope.querySelectorAll("*"), (el: Element) => el.shadowRoot)
    );
  }
  // a document has no ownerDocument: it's its own
  const doc = (scope as Node).ownerDocument ?? (scope as Document);
  if (pageComponents?.doc !== doc) {
    const hosts: Element[] = [];
    const visit = (root: ParentNode) => {
      for (const el of root.querySelectorAll("*")) {
        if (!el.shadowRoot) continue;
        hosts.push(el);
        visit(el.shadowRoot);
      }
    };
    visit(doc);
    pageComponents = { doc, hosts };
    // the page can't change while our code runs; it may once it's done
    queueMicrotask(() => {
      pageComponents = undefined;
    });
  }
  return pageComponents.hosts.some((host) => deepContains(scope as Node, host));
}

/** The open shadow roots in `scope` (its own too, if it's a component), nested ones included. */
export function shadowRootsIn(scope: ParentNode): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  const visit = (root: ShadowRoot) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) visit(el.shadowRoot);
  };
  if (scope instanceof Element && scope.shadowRoot) visit(scope.shadowRoot);
  for (const el of scope.querySelectorAll("*")) if (el.shadowRoot) visit(el.shadowRoot);
  return roots;
}
