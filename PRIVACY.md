# Privacy policy

Better Passwords (the browser extension and the optional Mac companion app) handles the information described below to fill and save logins and suggest email addresses. The developer receives none of this information, unless you send a report about a page (see “Reporting a page” below). It works with the password managers you add to it: Apple Passwords, through Apple’s local password helper (built into macOS, or part of iCloud for Windows), Bitwarden, through Bitwarden’s servers or your own, and Strongbox, through the Strongbox app on your Mac. Optional Hide My Email connects to Apple’s iCloud.

## What it handles, and where

### Apple Passwords

- **Passwords and usernames.** The extension asks Apple's password helper (built into macOS, or part of iCloud for Windows) for the usernames saved for the site you're on. When you choose a login, it asks for that password and fills it into the page. Usernames, passwords and generated-password suggestions are held temporarily in browser memory, not saved to the extension’s disk storage. When you submit a form using a generated password, the extension asks Apple’s local helper to save the login in Apple Passwords. When you sign in with a password that isn’t a generated one, the extension keeps the username and password in memory until the next page loads (at most one minute), then hands them to Apple’s local helper, which asks you to save or update them unless Apple Passwords already has that password. Apple manages any iCloud Keychain syncing. Filling a login makes it available to the website you choose.
- **The site's address.** The extension sends the current site's hostname to Apple's helper, on your computer, to look up matching logins.
- **Verification codes.** On a page that asks for a two-factor code, the extension asks Apple's local helper which accounts have a verification code for that page's address. The helper answers with the account names only. When you choose one, macOS asks for Touch ID (or your Mac password) before the helper gives the code (on Windows, Apple's helper decides what it asks for), which the extension fills into the page, or copies to your clipboard if you choose Copy in the toolbar popup. Codes are never stored, not even in memory beyond that one fill or copy.
- **The pairing key.** Pairing with your Mac creates a key that stays in the browser's memory until you quit the browser or press Lock. It is never written to disk.

### Bitwarden (only if you add a Bitwarden account)

The extension is a Bitwarden client, like Bitwarden’s own extension. It talks to the server you choose when you sign in: bitwarden.com, bitwarden.eu, or a self-hosted server at the address you type.

- **Signing in.** The extension sends the server your email address and a hash derived from your master password, as Bitwarden’s own apps do, plus a two-step login or new-device code if the server asks for one. Your master password itself is never sent or saved. The server also gets a name and random identifier for this browser, so it can list it among your devices.
- **Your vault.** The server sends back your vault, encrypted. The extension keeps that encrypted copy, your email, the server’s address and the server’s sign-in tokens in the browser’s extension storage on your device, so it can unlock without the network. Nothing in it opens the vault without your master password.
- **Unlocking.** Your master password unlocks the vault on your device. The key it opens is kept in the browser’s memory, never on disk, until you lock, the browser quits, or the account’s lock time passes. Decrypted logins are read from it when needed and never saved.
- **Saving.** When you save a login, the extension encrypts it on your device and sends it to your server: the site’s address, the username and the password, all encrypted.
- **Sites you choose “Never” for** on the save card are kept in the extension’s storage on your device, so it doesn’t ask there again.
- **Removing the account** deletes everything the extension kept for it on this device. Your vault on the server isn’t touched.

### Strongbox (only if you add Strongbox, on a Mac)

The extension asks the Strongbox app on your Mac, through Strongbox’s own browser AutoFill program. Nothing goes over the network.

- **Filling and searching.** The extension sends Strongbox the address of the page you’re on, or what you type in the search, and gets back the matching logins. Passwords are read when you choose a login and never saved.
- **Saving.** A new login you save is sent to Strongbox, which adds it to your database.
- **On your device** the extension keeps only that Strongbox was added and your databases’ names. Removing Strongbox deletes them.
- **The companion app** reads Strongbox’s browser setup files to find its program, checks its signature, and writes a setup file for this browser. It sends nothing anywhere.

### Everything else

- **Adding a verification code.** When you click a code field on a page that shows a setup QR code, or open the popup there, the extension reads that code on your device. If the page's QR code can't be read directly, the popup reads it from a picture of the tab, which is discarded right away. The setup key is kept in the browser's memory for ten minutes at most, and goes only where you choose: to Apple Passwords on your Mac, encrypted to your Bitwarden server, or to your clipboard.
- **Settings.** Your settings (for example, whether to show suggestions in login fields) are saved in the browser's extension storage on your device.
- **Hide My Email (only if you turn it on).** The extension asks iCloud, using your icloud.com sign-in in that browser, for your Hide My Email addresses and creates new ones when you ask. It sends iCloud the site's hostname as the new address's label, as Safari does. The extension keeps temporary service information and site-specific alias suggestions in memory. It does not save them to disk. It saves two things about your icloud.com sign-in: whether you chose “Keep me signed in”, and when it last checked. If you did, it checks with iCloud about once a week so the sign-in doesn't run out. It also checks when you open the extension's popup, to show a sign-in link if you're signed out. Turning Hide My Email off deletes both. Your iCloud session cookies authenticate these requests to Apple. In Firefox, enabling this feature requests optional data permissions; revoking them prevents further iCloud requests.
- **Hide My Email with the companion app.** If you aren't signed in to icloud.com, or iCloud doesn't answer, the companion app can open Apple's own Hide My Email window instead. It gives Apple the site's hostname, and reads your iCloud account's ID from macOS to open the window for that account. The ID isn't stored or sent to the extension. The new address is passed to the extension on your Mac and kept in the browser's memory until you quit the browser.
- **Your email addresses (companion app only, if you allow Contacts).** The companion app reads the emails on your own contact card and passes them to the extension on your Mac, which shows them in email fields. They're kept in memory for ten minutes and are not saved to disk by the companion. Choosing an address fills it into the website’s form.
- **The pairing code (companion app only).** The companion app reads the 6-digit code from Apple's pairing window and passes it to the extension on your Mac. It asks for Touch ID or your Mac's password first, unless macOS asks for that each time a password is filled. The code isn't stored.
- **Unlocking Bitwarden without the master password (companion app only, if you turn it on).** The extension makes a random key and the companion app keeps it in your Mac's keychain. The extension keeps your vault's key encrypted with it, on your device. After you confirm with Touch ID, or with your Mac's password if you allowed that, the companion app passes the random key back to the extension on your Mac. Neither leaves your Mac.

## What it doesn't do

- No analytics, telemetry, crash reporting or ads.
- No account with us, and no server that your passwords, logins or settings go to. The extension's only network requests are to the Bitwarden server you sign in to, if you add a Bitwarden account, to Apple's iCloud, for Hide My Email, only if you turn it on, and to betterpasswords.app when you send a report about a page.
- **Reporting a page (only when you click Send).** “Report this page” in the toolbar popup tells the developer about a site that doesn't fill right, so it can be fixed. You choose whether to include a cleaned copy of the page's forms, or to send just your note. A report contains:
  - the page's address without its query (nothing after the “?”), or no address at all for a local or private one;
  - what you said is wrong, and your note if you write one;
  - if you include the page, how its forms are built: their fields, labels, buttons and headings, the links that reset a password, and what the extension took each field for, in the page and in the frames inside it;
  - the extension, browser and system versions, whether suggestions are turned on, whether a password manager was unlocked, and how the last fill on that site in the past 30 minutes ended (for example “a login, from the menu, nothing filled”, never which login);
  - what the extension did on that site in the past 30 minutes, in fixed words: whether a field's menu opened, and if not why, what became of the site's passkey requests, and whether the site kept what was filled. Never which login, or how many you have;
  - whether you've seen the answer to an earlier report of the site.

  “It asks me to unlock too often” isn't about a page, so that report has no address and no page. It says how your last sessions ended instead, 20 at most from the past week: which password manager, why it locked (for example “the Mac locked”), roughly how long it had been unlocked, and how many hours ago that was. “Something else” includes the same without the hours. The extension keeps this list on your device for a week.

  In Firefox, a report with just your note, or about unlocking, has only what you said is wrong, your note, and the page's address if it's about a page.

  It never contains what you typed into the page, your passwords, usernames or codes. Email addresses, long numbers and random IDs in the page's text and in your note are replaced before sending. Nothing can recognize a password written in a note, so please don't include one. A name the page shows in a heading or a button could still be included. Reports go through betterpasswords.app, which runs on Cloudflare, to a private GitHub repository only the developer can read. If we can't solve a problem alone, we may ask about it in a public issue on GitHub that names the site and describes the problem. It's written separately, without your note or the page, and never says who reported it. An AI model (Anthropic's Claude) may read reports to help with a fix. Your IP address isn't stored with a report; it's only used for a moment to limit how many are sent. In Firefox, the first report that includes the page asks for your permission to send website content. Each report gets a random ID. The extension keeps the IDs of the reports you sent, with the sites' names, in its storage on your device for up to 180 days, so it can tell you how one ended, for example when an update fixes it. That check happens on your device.
- **Update checks (companion app only).** Once a day the companion app fetches the list of releases from betterpasswords.app, and downloads an update from GitHub when you accept one. These requests carry the app's version and macOS version, as any download does, and your IP address; nothing else. You can turn the checks off in the app.
- **Reporting another problem (only when you click it).** "Email the developer" or "report it on GitHub" opens your mail app or GitHub's issue form, pre-filled with the extension, browser and macOS versions. Nothing is sent unless you submit the issue or send the email yourself.
- No sale of data or use for advertising. Information is shared only with Apple’s services, the local helper/companion, the Strongbox app on your Mac, the Bitwarden server you sign in to, the websites you choose, and the developer when you send a report, as described above.

## Contact

Questions: open an issue at https://github.com/fanckush/better-passwords-extension, or email fanckush@gmail.com. For security reports, see [SECURITY.md](SECURITY.md).

Last updated: December 2026.
