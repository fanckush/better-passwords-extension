# Site access

Both browsers let the user choose which sites the extension may access: every site (the default), only the ones they allow, or only when they click the toolbar button. Chromium has always offered this. Firefox offers it only to Manifest V3 extensions, which is why its build moved from V2 to V3 (#69).

The manifest still asks for every https site, `localhost` and `127.0.0.1` (`FILL_MATCHES`), and both browsers grant those on install. Everything below is about a user who takes some of that access back.

## What still works without it

- **The popup fills.** Opening it grants `activeTab` for that tab, which is all the popup needs to list and fill the page's logins.
- **Apple Passwords** talks to its helper through native messaging, which isn't a site.

## What stops, and how the user gets it back

| Without access to | What stops | What brings it back |
| --- | --- | --- |
| A website | The inline menu, field icons, offers to save, passkeys and the browser-list hiding on that site | **Allow** in the popup (below), or the browser's own site access |
| A Bitwarden server | Signing in, syncing and saving to that account (the vault already downloaded still unlocks and fills) | Signing in asks for it. While signed in, a line in the popup asks for it |
| icloud.com | Hide My Email, which turns off | Turning Hide My Email on asks for it |

Nothing here is asked for automatically: each prompt comes from something the user clicked, and the browser answers without asking at all when the access is there.

### A website

On an https page (or `localhost`) whose access was taken away, the popup adds one line under the page's logins (or on its own while everything is locked):

> ![key] Suggest passwords in this site's fields? **Allow**

**Allow** asks the browser for that site (`https://<host>/*`, every port). When it's granted, from the popup or the browser's own menu, the background's `permissions.onAdded` puts the content scripts into the site's open tabs, so the page doesn't need a reload. Local http hosts are left to their own flow ([local-http.md](local-http.md)): granting one of them never makes it fillable on its own.

### A Bitwarden server

`BitwardenAccount.sites` lists its server's sites: identity, API and web vault for bitwarden.com or .eu, the one host of a self-hosted server. The sign-in form asks for them every time, in the click: a server on plain http never had them, and the user may have taken an https one away. Without them, signing in says "Allow access to the server to sign in."

While signed in, the popup checks the same sites for each account and, when they're missing, shows a card:

> ![refresh] Bitwarden can't sync without access to its server. *email* **Allow**

Syncing fails quietly otherwise (the copy already downloaded is kept), so this card is the only sign.

### icloud.com

Hide My Email needs `https://*.icloud.com/*`, and in Firefox its data permissions too ([consent.ts](../apps/extension/src/aliases/icloud/consent.ts)). Turning it on asks for both at once. When either is taken away, `permissions.onRemoved` turns it off. Only the data permissions turn it back on by themselves (granted from about:addons). Granting a site, icloud.com included, or the clipboard never does, so a user who turned it off keeps it off.

## Firefox's Manifest V3

- **The background stops after 30 seconds** without an event, and what it holds in memory goes with it: unlocked Bitwarden accounts, open menus. A call to `runtime.getPlatformInfo` every 20 seconds keeps it running, as V2's persistent background did.
- **Updating from V2 asks nothing.** Firefox keeps the access V2 had: every site, the local hosts allowed, accounts and settings. Going back from V3 to V2 would make Firefox ask each user again for every site, and they'd stay on V3 until they accepted, so the build stays on V3.
- **Registering content scripts** (local http hosts) uses `scripting.registerContentScripts`, the same as Chromium. Firefox reports the manifest's script files as full `moz-extension://` addresses, which registering refuses, so `manifestScripts()` strips them to paths.

## Tested

In Firefox 161 and 142 (`strict_min_version`) on macOS, headless, driven with Marionette, with a fake self-hosted Bitwarden on `localhost`, through Firefox's real permission prompts (opened by native clicks in the popup and on the setup page, answered with their Allow and Cancel buttons):

- **Bitwarden sign-in** with its server taken away asks for "sites in localhost domains". Cancel says "Allow access to the server to sign in."; Allow signs in.
- **The site line** asks for "sites in example.com domains". Cancel leaves it blocked; Allow brings the content script back without a reload (the grant does it, not the popup), and the line goes.
- **The Bitwarden card** asks for the server, and goes once allowed.
- **Hide My Email** asks for icloud.com and Firefox's data permissions together; Cancel leaves it off, Allow turns it on. With only icloud.com taken away, it asks for icloud.com alone and turns on; the popup stays open while Firefox asks, so it hears the answer.
- With every site off, the content script stops on a reload, the background keeps running after 45 seconds idle, and granting a site or the clipboard leaves Hide My Email as the user set it.

**Firefox runs our content scripts on a page when the user clicks our toolbar button**, even without access to the site: Manifest V3's click grants that page for as long as it's open. So after opening the popup on a blocked site the inline menu works there until the page reloads or changes, and the popup still offers to allow the site for good.

**Firefox 162 on Windows 11 (ARM64, in a QEMU VM)**: the same tests, plus native messaging. `scripts/setup-windows.ps1` registered a fake of Apple's helper (`-HelperPath`), Firefox started it through the script's `.bat` launcher, and the extension paired with it and filled github.com's sign-in form from the popup. The prompts were answered with clicks through Windows' own input. Apple's real helper (iCloud for Windows) wasn't part of it: it needs an Apple ID signed in.

In Chromium, the existing end-to-end tests.
