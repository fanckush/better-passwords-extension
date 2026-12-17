# Last used login

On a site with two or more saved logins, the one last filled there is listed first, in the inline menu (login and email fields) and in the toolbar popup, with a muted "Last used" at the end of its row. Nothing is preselected: the order changes, and the label says why. With one login there's no label.

## What counts as used

A login filled from our UI: the inline menu, or the popup's list for the tab. Both go through `fillLogin` in the background, which records it once the fill succeeds (the username step, or the password). Not recorded:

- a login of another site, filled from the popup's search (it isn't the site's own)
- a passkey sign-in, and logins filled into our own sign-in and unlock forms
- anything the user typed or pasted themselves

## Order

1. A login of another site linked to the tab by the popup's search
2. The login chosen on this sign-in's previous step
3. The login last used on the site
4. The rest, as the accounts list them

Sites are matched by registrable domain: one used on `accounts.example.com` is first on `example.com` too. Logins saved for a sibling or related domain stay below the line with the others, wherever the last used one is.

## What's stored

`storage.local` (`lastUsedLogins`), in this browser only, never synced:

- one entry per site, overwritten each time, so there's no history
- the site and the login's ref only as SHA-256 hashes (an Apple Passwords ref holds the username)
- the account id in plain text, so removing an account forgets its entries
- at most 500 sites: the ones used longest ago go first

The hashes aren't salted, so someone who can read the extension's storage can check a guessed site against them. They keep the list from being readable at a glance. They don't make it secret.

A login that's gone (deleted, renamed, or its account locked) isn't listed, so nothing is moved up. Its entry stays until the site's next fill overwrites it.
