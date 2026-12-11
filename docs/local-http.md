# Filling on local http addresses

Self-hosted services, NAS boxes and routers are often reached at a local address over plain http (`http://192.168.1.10:8080`). Autofill works only on https pages and this computer (`localhost`, `127.0.0.1`), so it offers nothing there (#63). The user can allow filling on one local address at a time, from the popup.

Plain http isn't encrypted: any device on the same network can read the password when the form is sent, and a local address isn't unique (a café's network can have its own `192.168.1.10`). So it's off for every address until the user allows it, the menu says the page isn't secure, and nothing is ever filled without the user choosing a login.

## Which addresses qualify

Plain `http:` pages whose host is local (`isLocalHost` in `src/url-policy.ts`):

- private IPv4: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, link-local `169.254.0.0/16`, and `100.64.0.0/10` (Tailscale's addresses, 100.64 to 100.127, and other overlay networks)
- private IPv6: `fc00::/7`, `fe80::/10`
- names only a local network resolves: one word (`nas`), or ending in `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.localdomain`
- Tailscale's MagicDNS names (`nas.tailnet-name.ts.net`): they resolve only inside the tailnet, whose traffic Tailscale encrypts itself

Public http sites never qualify, so the popup never offers to lower security on the open internet. `localhost` and `127.0.0.1` already fill without asking, as before.

An allowed address covers **the host on every port**: `http://192.168.1.10/*` is the match pattern, and neither the browsers' patterns nor Apple's helper (which lists logins by hostname) tell ports apart.

## Allowing it

The allowed hosts are kept in local storage (`insecureHosts`). A host fills only while it's in that list **and** the browser grants `http://<host>/*`. The list is needed because a self-hosted Bitwarden server on plain http is granted the same kind of permission when signing in: that grant alone never makes its host fillable.

`http://*/*` is already an optional permission (for those Bitwarden servers), so nothing changes in the manifest and an update asks nobody for anything.

1. **Popup, on a local http page that isn't allowed:** where the page's logins go, one line and a button:
   > ![open lock] This page isn't secure. Allow filling passwords here anyway? **Allow**
2. **Allow** asks the browser for `http://<host>/*`. The browser's own prompt names the address.
   - **Allowed:** the host is added to the list, the content script is registered for it and injected into the open tabs on it (no reload needed), and the popup lists the page's logins.
   - **Denied or dismissed:** nothing changes, and nothing is said.
   - **Already granted** (a Bitwarden server on that host): the browser shows no prompt; the click was the consent.
   - **Firefox** may close the popup as its prompt opens, before it hears the answer. The popup tells the background which host it's asking for first, and the background finishes when the permission arrives (`permissions.onAdded`), within two minutes.
   - **The tab moved to another host meanwhile:** the host that was asked for is allowed (the user saw it named), and the popup shows the page it's on now.

## Once allowed

- The page works like an https page: the inline menu, the popup's logins, verification codes, password generation, Hide My Email, and offering to save a sent login. A login is saved for the hostname, as on any site.
- **No cards.** A card is never offered or saved on an insecure page: a home server doesn't take payments, and a card is the worst thing to send to the wrong device.
- **Frames:** the page's own-origin frames fill, as on https. A frame of another site never does (the sign-in frame rule stays https-only).
- **The menu** ends its login lists (and "No saved passwords") with one row, under the line with the other footer rows:
  > ![open lock] **Stop Filling Here** — This page isn't secure.
- **The popup** shows the same row below the page's logins.

## Stopping

**Stop Filling Here**, in the menu or the popup:

- removes the host from the list,
- removes the browser permission, unless a Bitwarden account's server is on that host (it still needs it),
- updates the registered content script, and closes the menu.

A content script already in an open page stays until it reloads, but the background refuses it everything at once: the host isn't fillable any more.

Removing the permission in the browser (Chrome's site access, Firefox's add-on permissions) does the same: `permissions.onRemoved` takes the host off the list. Granting it again later, for Bitwarden or anything else, doesn't bring filling back; only Allow in the popup does.

## Cases

| Situation | What happens |
|---|---|
| Local http page, not allowed, an account set up | Popup: the Allow line, unlocked or locked. Search works, with Copy only. The menu never appears (the extension can't run on the page). |
| Local http page, no account set up yet | The popup's setup, as on any page; no Allow line |
| Public http page | As before: "Open a website to see its saved passwords." |
| Allowed page, account locked | Like https: the menu offers to unlock |
| Allowed page, another port of the same host | Allowed too, same logins |
| Same IP on another network | Allowed, since the browser can't tell them apart. The menu row says it isn't secure, and nothing fills without a choice. |
| Allowed host also a Bitwarden server | Stopping keeps the permission for Bitwarden; filling stops |
| Bitwarden account on that host removed | Filling stays (its own entry in the list) |
| Browser restarted, extension updated | The list is in storage; the background registers the content script again on start |
| The page navigates to another local host | Not allowed: the menu goes, the popup shows Allow for that host |
| Allow clicked twice, or in two windows | Adding a host already listed changes nothing |
| Extension uninstalled | The list and the permissions go with it |

## The toolbar hint (Chromium)

The extension can't run on a page it isn't allowed on, so nothing in the page can point to the popup. Chromium's `declarativeContent` can: the browser itself checks a page's address and whether it has a password field, and changes our toolbar icon, without our code running there. It's a permission with no install warning, so an update doesn't stop on it.

On a local http page with a password field, the toolbar icon gets an open-lock mark, allowed or not: the page isn't secure either way. The rules match by address prefix and suffix (`192.168.`, `.local`, …), which is looser than `isLocalHost`; the popup decides what's offered.

Firefox has no `declarativeContent`, so it has no hint: the popup is the only way in.

## Not done

- **A list in settings:** the browser's own site access lists the allowed hosts.

## To check

- Apple's helper with an IP address as the site: whether `192.168.1.10` lists and saves like a hostname.
- Firefox MV2: `scripting.registerContentScripts` for an optional host.
