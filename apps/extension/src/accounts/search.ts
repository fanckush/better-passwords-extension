// The popup's search over every saved login (docs/view-all.md). Accounts find logins their own way
// (LoginSearch.matches): any text, or only a site typed in full. This decides when a query is a site.

/**
 * The hostname a query names, if it's a site: `my-bank.de`, `www.my-bank.de`, or a pasted
 * `https://www.my-bank.de/login`. Anything without a dot (`my-bank`, `bank`) isn't: Apple's helper
 * finds nothing for those, and an empty site makes it quit.
 */
export function siteQuery(query: string): string | undefined {
  const text = query.trim().toLowerCase();
  if (!text || /\s/.test(text)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const hostname = url.hostname.replace(/\.$/, "");
  // a dot between two labels: "my-bank.de", not "my-bank" or ".de"
  if (!/^[^.]+(\.[^.]+)+$/.test(hostname)) return undefined;
  return hostname;
}
