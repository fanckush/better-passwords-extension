// Which pages may receive credentials. Fills target only the page the user is on, matched by origin.

/** This computer: plain http fills here without asking (local development servers). */
const THIS_COMPUTER = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Names only a local network resolves, and Tailscale's (resolved inside the tailnet only). */
const LOCAL_SUFFIXES = [".local", ".lan", ".home", ".home.arpa", ".internal", ".localdomain", ".ts.net"];

/**
 * Whether `hostname` (as URL.hostname gives it) is on a local network: a private, link-local or
 * shared (Tailscale's 100.64/10) address, or a name only a local network resolves. Plain http pages
 * on these may be allowed for filling, one host at a time (see docs/local-http.md).
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.startsWith("[")) {
    // IPv6: unique local fc00::/7, link-local fe80::/10
    return /^\[f[cd][0-9a-f]{2}:/.test(host) || /^\[fe[89ab][0-9a-f]:/.test(host);
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a = 0, b = 0] = ipv4.slice(1, 3).map(Number);
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  // URL.hostname has no trailing dot or port; one word is a name on the local network
  if (!host.includes(".")) return host !== "" && !THIS_COMPUTER.has(host);
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

/** Local http hosts the user allowed filling on: set by the background (see InsecureHosts). */
let allowedInsecureHosts: ReadonlySet<string> = new Set();

export function setAllowedInsecureHosts(hosts: Iterable<string>) {
  allowedInsecureHosts = new Set(hosts);
}

/** Returns the URL if passwords may be listed and filled on it, otherwise undefined. */
export function fillableUrl(rawUrl: string | undefined): URL | undefined {
  if (!rawUrl) return undefined;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (url.protocol === "https:") return url;
  if (url.protocol !== "http:") return undefined;
  // plain http: this computer (development servers), or a local host the user allowed
  if (THIS_COMPUTER.has(url.hostname)) return url;
  if (allowedInsecureHosts.has(url.hostname) && isLocalHost(url.hostname)) return url;
  return undefined;
}

/**
 * Whether filling here goes over a network in plain text: an allowed local http host. Such pages
 * get no cards, and the menu says they aren't secure.
 */
export function isInsecure(url: URL): boolean {
  return url.protocol === "http:" && !THIS_COMPUTER.has(url.hostname);
}

/** The match pattern covering a local http host on every port: what the browser grants for it. */
export function hostPattern(host: string): string {
  return `http://${host}/*`;
}

/** The match pattern a page's site is granted by: its scheme and host, on every port and path. */
export function sitePattern(url: URL): string {
  return `${url.protocol}//${url.hostname}/*`;
}

/**
 * Whether the match pattern `match` (as the manifest lists them) takes in all of `pattern` (as the
 * browser reports a grant): every https site's covers "https://example.com/*", and itself.
 */
export function covers(match: string, pattern: string): boolean {
  const parse = (p: string) => /^(\*|https?):\/\/([^/]+)\//.exec(p === "<all_urls>" ? "*://*/" : p);
  const [, outerScheme, outerHost] = parse(match) ?? [];
  const [, scheme, host] = parse(pattern) ?? [];
  if (!outerScheme || !outerHost || !scheme || !host) return false;
  if (outerScheme !== "*" && outerScheme !== scheme) return false;
  if (outerHost === "*" || outerHost === host) return true;
  return outerHost.startsWith("*.") && (host === outerHost.slice(2) || host.endsWith(outerHost.slice(1)));
}

/** The host of a plain http page on a local network, which the user may allow filling on. */
export function allowableHost(rawUrl: string | undefined): string | undefined {
  try {
    const url = new URL(rawUrl ?? "");
    return url.protocol === "http:" && isLocalHost(url.hostname) ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** Whether both URLs may be filled and share one origin. */
export function sameFillableOrigin(a: string | undefined, b: string | undefined): boolean {
  const origin = fillableUrl(a)?.origin;
  return origin !== undefined && origin === fillableUrl(b)?.origin;
}

/**
 * The origin of an HTTPS frame right inside the page, of any site. Only for the popup's "Fill
 * anyway": a login the user picked for another site goes into a frame that may be that site's own
 * (a bank's sign-in inside its customer's portal). Nothing else may call it: no other fill, and no
 * menu, goes to a frame of another site. Injected on its own, so it uses nothing from here.
 */
export function directFrameOrigin(view: Window = window): string | undefined {
  const { contentType } = view.document;
  if (contentType !== "text/html" && contentType !== "application/xhtml+xml") return undefined;
  const { protocol, origin } = view.location;
  return protocol === "https:" && view !== view.top && view.parent === view.top ? origin : undefined;
}

/**
 * This frame's origin if it may be filled, otherwise undefined: the page itself, an iframe of the
 * page's origin with only that origin around it, or an HTTPS iframe of another origin right inside
 * the page. The last can't read the page's address: where the browser shows the page's origin, a
 * frame on another domain is left out here; either way the background allows it only on the page's
 * own site (see isSameSiteFrame). Another site around a frame could cover it from where the frame
 * can't see. Also injected by scripting.executeScript, so it must not reference anything outside
 * its own body.
 */
export function frameOriginToFill(view: Window = window): string | undefined {
  // SVG and XML frames have no HTML hosts for the menu's closed shadow root.
  const { contentType } = view.document;
  if (contentType !== "text/html" && contentType !== "application/xhtml+xml") return undefined;
  try {
    for (let frame = view; frame !== frame.parent; frame = frame.parent) {
      // reading another origin's location throws
      if (frame.parent.location.origin !== view.location.origin) return undefined;
    }
    return view.location.origin;
  } catch {
    const { protocol, hostname, origin } = view.location;
    if (protocol !== "https:" || view.parent !== view.top) return undefined;
    // not in Firefox; the background decides there
    const page = view.location.ancestorOrigins?.item(0);
    if (page) {
      // a site shares at least its last two labels: anything else is another site for sure
      const lastTwo = (host: string) => host.split(".").slice(-2).join(".");
      if (!page.startsWith("https://") || lastTwo(new URL(page).hostname) !== lastTwo(hostname)) return undefined;
    }
    return origin;
  }
}
