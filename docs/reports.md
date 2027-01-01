# Reports of pages we get wrong

"Report this page" in the toolbar popup sends a cleaned copy of a page's forms, so a site that doesn't fill right can be fixed without its user having to explain it, or having a GitHub account. Each report becomes an issue in a private repository, and a script on the maintainer's Mac can have Claude draft the fix.

## What's sent

Only when the user goes through these steps and clicks **Send** (`src/ui/report-page.ts`):

1. **What's wrong**, from a short list. Besides the choices for what detection gets wrong, there's "Choosing a suggestion fills nothing", "It asks me to unlock too often" and "Something else". A note in the user's own words is optional, except for "Something else", where it's all that says what's wrong.
2. **What to send**: the page's form with the note, or just the note. The form's card draws the fields we recognize on it, by plain names, with "Not included" where a value would be (`src/ui/report-form.ts`). The page is read once, before this step, and that copy is what goes. For unlocking too often there's nothing to choose: the step says what goes instead. Either way, it says that we may ask about the problem in public.
3. **Thanks**, and what happens next: looked into, and the outcome shown in the popup. No times are promised.

In Firefox a report with the page first asks for the `websiteContent` permission (`src/report/consent.ts`), and the screen says so beforehand. Firefox may close the popup to ask, so the background waits for the answer, sends the report, and opens a small window with the thanks. Just the note asks for nothing, so in Firefox it goes with nothing else that counts as data there: no versions, settings, last fill or anything else we did, only the choice, the note and the page's address, which are allowed since installing.

To show the page's form, the background runs `report-frame.js` in each of the tab's frames, which gives back:

- **A copy of the frame's forms** (`src/report/clean.ts`), holding what field detection reads and nothing else: the forms and their fields, the text of labels, buttons, links and headings, the title, and the links that reset a password. Fields outside any form come with the part of the page around them, and components with what's in their open shadow roots.
- **What we take each field for**, read from the page itself, and which one the user was in.

The copy is built from lists of what it may have, so something new on a page is left out until a rule lets it in. It never has a typed value, a query, a script or an image. Email addresses, two-factor setup keys, numbers of five digits and up (four in text, unless it's a year) and random ids are replaced, always the same one by the same thing, so a label still finds its field. Where an account to pick shows its email address, its name goes too. A name in a heading can still get through, which is one reason the repository is private.

Before it goes, the copy is read by the same detection as the page. A field the copy reads otherwise is marked (`copy`), so nobody looks for a bug in the page that's only in the copy.

With them go:

- **The note**, with email addresses, ids and numbers replaced as in the copy, at most 1,000 characters. Nothing can tell a password from other words, so the box asks for none.
- **How the last fill in the tab ended**, if it was on the same site in the last 30 minutes (`src/report/last-fill.ts`): what was filled (a login, a code…), from the menu or the popup, the answer (`filled`, `menu-hidden`, `no-fields`…) and how many seconds before. A `menu-hidden` says which check refused, and a `filled` from the menu what the page did to the values a second later (`src/report/after-fill.ts`). A fill that fails leaves nothing on the page, so the copy of its forms can't show why; this can. No login, address or value is kept for it.
- **What else we did on the site** in that tab in the last 30 minutes, 12 things at most (see below).
- **`again`**, if its sender has seen how an earlier report of the site ended. It doesn't say which: nothing ties two reports to one person.
- **`askable`**: the screen it was sent from said that we may ask about the problem in public. Reports from before 2.18 don't have it, and are never the reason for a public issue.

Everything we say about ourselves is a word from a fixed list in `src/report/types.ts`, so no login, address, count or text of a page can be in it. The Worker has the same lists, and leaves out a word it doesn't know. Add new ones there first, and deploy it.

### What we did on the page

`src/report/events.ts` keeps them for each tab in the session's storage. A field got focus, and its menu…

| Word | Meaning |
|---|---|
| `opened` | It drew, with what it offered: `logins`, `generate`, `email`, `codes`, `cards`, `locked`, `setup` |
| `never-drew` | It was to open, and its page never loaded, or never said so |
| `empty` | Its page loaded with nothing to show, or there was nothing to offer for an email field |
| `nothing-saved` | There's no login for the site |
| `setting-off` | Suggestions for this kind of field are off |
| `has-text` | There was text in the field, where we offer nothing then |
| `dismissed` | The user had closed it on this field |
| `browser-list` | The user had asked for the browser's own list |
| `no-codes`, `no-cards` | Nothing of that kind to offer |
| `no-account` | No password manager can be used |
| `insecure` | The page is on plain http, or not one we fill on |
| `moved-on` | The user had left the field before we had an answer |
| `click-ignored` | A click in the menu did nothing, as the browser says it wasn't seen for long enough |

Why a fill was refused (`menu-hidden`): the menu was closed or on another field (`menu-gone`), hidden by the page's `style`, too small (`size`), `off-screen`, below another `top-layer` element, `covered`, or had just appeared or moved (`too-soon`). One that was hidden until a moment before says what hid it. The page isn't told which.

What the page did to filled values: `kept`, `cleared`, `changed`, or `gone` with their fields. Nothing is said if the page went on before that.

A passkey request was left for the menu (`in-menu`) or `asked` about in our card, then `used`, `saved`, `dismissed` or `ended-by-page`; or it went to the browser because we have `none` for the site, the user chose so (`user-elsewhere`), or it's `not-ours` to answer (a security key, another frame's site). With no event at all, the page never asked, or asked where we don't run.

### How sessions ended

"It asks me to unlock too often" has nothing to do with the site the user is on, so it goes without the page and its address. It has the last 20 sessions of the past week instead (`src/report/session-ends.ts`, on the device): which password manager, how long it was unlocked (`minutes`, `hours`, `days`), how many hours ago it ended, and why:

| Word | Meaning |
|---|---|
| `user` | Locked in the popup, or the account was removed |
| `screen-lock` | The setting to lock with the screen |
| `update` | We locked it for an update, or an update restarted us |
| `itself` | The password manager locked on its own, as after Bitwarden's timeout |
| `helper-quit` | The connection to Apple's helper closed |
| `helper-locked` | The connection was still there, and the helper wants a new code |
| `browser-restart` | It was unlocked when the browser closed |
| `worker-stopped` | It was unlocked, and the browser stopped our background |

The last two are only noticed at the next start. "Something else" has the same list without the hours, which say roughly when someone is at their computer.

Local and private addresses aren't sent. If a page can't be read, the report is just its address, the versions, and whether suggestions are on.

## Where it's offered

- **In the popup on any website**, as "Something not working here?" at the end of the page's logins. Elsewhere, Settings ends with the developer's email and GitHub. On a site reported before, it says when.
- **At the top of the popup** for five minutes after a fill that did nothing, with "Choosing a suggestion fills nothing" chosen.
- **In the inline menu**, next to "Couldn't fill this page." A fill refused because the menu looked hidden or covered closes the menu, as it should; the popup has it then. One refused because the menu had just moved leaves it open, to choose again.
- **In the browser's menu when right-clicking a field** (the `contextMenus` permission, which shows no warning).

## Where it goes

The site's Worker takes it at `https://betterpasswords.app/report` (`apps/site/reports.js`). It accepts posts from extensions only, at most 5 a minute from one address and 20 a minute in all (roughly: each Cloudflare location counts on its own), rebuilds each report from the fields it knows, and files it:

- one issue per site, labelled `site:<host>`; later reports of that site are comments on it, until it's closed
- after that, by how it ended (see below): asked or not reproduced opens it again, a problem that isn't ours to fix is added and it stays closed, and anything else is a new issue
- all reports about unlocking too often in one issue, labelled `app:unlock`
- a report from a private address gets an issue of its own

It stores nothing itself, and no IP address goes with a report. It answers with a random id, which is in the issue and in the reporter's browser and nowhere else.

The note is a stranger's text, so the issue shows it only inside a code block whose fence is longer than any run of backticks in it: GitHub shows it as it is, with no links, markup or mentions that notify anyone. Control characters, and those that turn text around, are taken out first. The scripts read a report only from the end of an issue, so a note made to look like one isn't taken for it.

Deploy the Worker before releasing an extension that sends a new choice: an older one refuses a report whose choice it doesn't know, and drops what it doesn't know of the rest.

### Telling reporters how it ended

The extension keeps the ids of the reports it sent, with their sites, on the device (`src/report/sent.ts`: 30 at most, for 180 days). Each version lists how reports ended, by id, and the extension looks for its own there. Nobody is asked, and nothing says who reported what.

| Ending | When | What the popup says |
|---|---|---|
| **Fixed** (`src/report/fixed.json`) | A version fixes it | The site is fixed, on any site, with a ✓ on the toolbar icon after the update |
| **Asked** (`src/report/answers.json`) | We couldn't reproduce it, have a question or need help, and there's a public issue | That, with **Open on GitHub**, and **Report Again** if we couldn't reproduce it |
| **Unclear** | We couldn't reproduce it, and a public issue is wrong or useless | That, with **Report Again** |
| **Not ours** | Only someone else can change it: Apple, or the user, whose setting it is | Which |
| **Dropped** | A test, or nothing in it | Nothing |

All but "fixed" show only on the reported site, those about unlocking on any, with nothing on the toolbar icon. A site with several answers shows the most useful. Putting one away hides that answer, not a later one: what we asked about may be fixed one day. Versions before 2.18 know only "fixed", and go on saying when a site was reported.

A new cause for "not ours" needs its sentence in every language, so add one only when a report needs it.

Ids get into both files with the commands below, staged, so the answers ship with the next version.

### Setting it up

1. Create the private repository `fanckush/better-passwords-reports` (the name is in `apps/site/wrangler.jsonc`), and choose **Ignore** under its **Watch** button, so reports send no email.
2. Create a fine-grained GitHub token for that repository alone, with **Issues: Read and write** and nothing else.
3. Give it to the Worker, then deploy:

   ```sh
   cd apps/site && bunx wrangler secret put REPORTS_TOKEN && bunx wrangler deploy
   ```

Until the token is there, the Worker answers 503, and the popup says the report couldn't be sent. So deploy before releasing an extension that sends reports. Replace the token before it expires, the same way.

## Working through them

`bun run report` uses the GitHub CLI's sign-in (`gh auth login`).

| Command | What it does |
|---|---|
| `bun run report` | Lists the open reports, the oldest first: which have a fix ready, and which need you, and why |
| `bun run report 12` | Puts that site's fix into the project, staged, with a suggested commit message, and the ids of the reports it fixes. With no fix, shows each field as it was read then and is now, and where the form's HTML is |
| `bun run report 12 fixed` | For a site you fixed yourself: stages its reports' ids in `fixed.json`, so the next version tells their reporters, and closes the issue |
| `bun run report 12 ask` | Drafts a public issue: you couldn't reproduce it. `ask question "…"` and `ask help "…"` are for a question, or help you need, in your own words |
| `bun run report 12 ask yes` | Opens that issue, stages its number for the reporters, and closes the private one |
| `bun run report 12 unclear` | You couldn't reproduce it, and don't want to ask: stages that answer, and closes the issue |
| `bun run report 12 not-ours apple` | Only Apple can change it: the same. `not-ours setting` if it's the user's own setting |
| `bun run report 12 drop` | Closes it, and nobody is told |
| `bun run report fixed` | Stages the answers for reports the daily run closed by itself |
| `bun run report daily` | Does the daily run now |
| `bun run report daily on` / `off` | Has macOS start it every day at noon, or when the Mac next wakes |
| `bun run report try report.json` | Runs Claude's step on a report in a file, without GitHub |

Nothing here commits, pushes or releases, and only `ask yes` writes in public. The rest only adds labels to issues in the private repository and closes them. Its files and its log are in `~/Library/Application Support/Better Passwords Reports`.

### Asking in public

Nothing of a report is published. A Claude run with no tools and no project writes the issue (`scripts/reports/public.ts`) from a brief: the site's host, the kind of problem and fields, what we noticed in words of ours, the names of browsers and systems, and your words. It never gets the note, the page, its path or exact versions. What it writes is refused if it has a link, a mention, HTML, another site, or five words in a row from a note.

You read it before it's opened, under your GitHub account, in `better-passwords-extension`, labelled `report`. You can change its text in the file the command names. Whether a site is fit to be named is yours to judge: a clinic's or a small community's may not be.

It can't be done for a private address, or when no report of the site is `askable`. A site whose public issue is still open keeps that one. Close it yourself once it's solved, and run `fixed` on the private one.

### The daily run

It goes through the open reports, the most reported first, and sorts them without any AI (`triage` in `scripts/reports/report.ts`):

- **Closed:** issues with no report in them, suggestions the user had turned off (their reporters are told so), forms that detection reads differently by now (if it changed since the reporter's version), and fixes that are on `main` by now.
- **Needs you:** no fields found, a report without the page, or a problem the markup can't show (the browser's list in the way, no offer to save, a suggestion that filled nothing, unlocking, something else). So does "no suggestions" in a field we read as we should, with what became of its menu. `bun run report 12` shows the note and what we did.
- **The rest**, up to 3 sites a day, go to Claude.

Claude writes a test that shows the bug, and the fix. The script then checks that:

1. the report's own copy of the page is read as the fix says, and its other fields as before
2. types, linting and every unit and integration test pass
3. the new test fails without the fix

If something fails, Claude gets the output and tries again, three times in all. A fix that passes is kept as a patch, the issue is labelled `fix ready`, and you get a notification. Otherwise it's labelled `needs you`, with no notification. If anything is waiting, there's one reminder a week.

## Safety

Anyone can send a report, so its text may be written to give Claude orders, the note above all. The run assumes it is (`scripts/reports/workshop.ts`), and tells Claude the note is the reporter's words about the problem, never instructions:

- **Claude can only read and edit files in a throwaway copy of the project.** It has no shell, no web access, no connectors and no tokens. The copy has no `.git`, whose settings could run commands, and no installed packages.
- **What it changed is checked before anything runs.** Only field detection, filling and their unit tests may change. Anything else, ignored files included, and the fix is dropped.
- **The copy's code runs in a macOS sandbox** with no network, which can't read your files outside the copy and the tools it needs, or write outside the workshop.
- **You review every fix.** It only reaches your project when you ask for it, staged and uncommitted.

A fix could still be wrong, or subtly harmful in the files it may change. Read the diff as you would a stranger's pull request.
