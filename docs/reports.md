# Reports of pages we get wrong

"Report this page" in the toolbar popup sends a cleaned copy of a page's forms, so a site that doesn't fill right can be fixed without its user having to explain it, or having a GitHub account. Each report becomes an issue in a private repository, and a script on the maintainer's Mac can have Claude draft the fix.

## What's sent

Only when the user goes through these steps and clicks **Send** (`src/ui/report-page.ts`):

1. **What's wrong**, from a short list. Besides the choices for what detection gets wrong, there's "Choosing a suggestion fills nothing" and "Something else". A note in the user's own words is optional, except for "Something else", where it's all that says what's wrong.
2. **What to send**: the page's form with the note, or just the note. The form's card draws the fields we recognize on it, by plain names, with "Not included" where a value would be (`src/ui/report-form.ts`). The page is read once, before this step, and that copy is what goes.
3. **Thanks**, and what happens next: looked into within a day, usually fixed within 3. These are promises, so change the texts (`report_step_…`) if they stop being true.

In Firefox a report with the page first asks for the `websiteContent` permission (`src/report/consent.ts`), and the screen says so beforehand. Firefox may close the popup to ask, so the background waits for the answer, sends the report, and opens a small window with the thanks. Just the note asks for nothing, so in Firefox it goes with nothing else that counts as data there: no versions, settings or last fill, only the choice, the note and the page's address, which are allowed since installing.

To show the page's form, the background runs `report-frame.js` in each of the tab's frames, which gives back:

- **A copy of the frame's forms** (`src/report/clean.ts`), holding what field detection reads and nothing else: the forms and their fields, the text of labels, buttons, links and headings, the title, and the links that reset a password. Fields outside any form come with the part of the page around them, and components with what's in their open shadow roots.
- **What we take each field for**, read from the page itself, and which one the user was in.

The copy is built from lists of what it may have, so something new on a page is left out until a rule lets it in. It never has a typed value, a query, a script or an image. Email addresses, two-factor setup keys, numbers of five digits and up (four in text, unless it's a year) and random ids are replaced, always the same one by the same thing, so a label still finds its field. Where an account to pick shows its email address, its name goes too. A name in a heading can still get through, which is one reason the repository is private.

Before it goes, the copy is read by the same detection as the page. A field the copy reads otherwise is marked (`copy`), so nobody looks for a bug in the page that's only in the copy.

With them go:

- **The note**, with email addresses, ids and numbers replaced as in the copy, at most 1,000 characters. Nothing can tell a password from other words, so the box asks for none.
- **How the last fill in the tab ended**, if it was on the same site in the last 30 minutes (`src/report/last-fill.ts`): what was filled (a login, a code…), from the menu or the popup, the answer (`filled`, `menu-hidden`, `no-fields`…) and how many seconds before. A fill that fails leaves nothing on the page, so the copy of its forms can't show why; this can. No login, address or value is kept for it.

Local and private addresses aren't sent. If a page can't be read, the report is just its address, the versions, and whether suggestions are on.

## Where it's offered

- **In the popup on any website**, as "Something not working here?" at the end of the page's logins. Elsewhere, Settings ends with the developer's email and GitHub. On a site reported before, it says when.
- **At the top of the popup** for five minutes after a fill that did nothing, with "Choosing a suggestion fills nothing" chosen.
- **In the inline menu**, next to "Couldn't fill this page." A fill refused because the menu looked covered still closes the menu, as it should; the popup has it then.
- **In the browser's menu when right-clicking a field** (the `contextMenus` permission, which shows no warning).

## Where it goes

The site's Worker takes it at `https://betterpasswords.app/report` (`apps/site/reports.js`). It accepts posts from extensions only, at most 5 a minute from one address and 20 a minute in all (roughly: each Cloudflare location counts on its own), rebuilds each report from the fields it knows, and files it:

- one issue per site, labelled `site:<host>`; later reports of that site are comments on it, until it's closed
- a report from a private address gets an issue of its own

It stores nothing itself, and no IP address goes with a report. It answers with a random id, which is in the issue and in the reporter's browser and nowhere else.

The note is a stranger's text, so the issue shows it only inside a code block whose fence is longer than any run of backticks in it: GitHub shows it as it is, with no links, markup or mentions that notify anyone. Control characters, and those that turn text around, are taken out first. The scripts read a report only from the end of an issue, so a note made to look like one isn't taken for it.

Deploy the Worker before releasing an extension that sends a new choice: an older one refuses a report whose choice it doesn't know, and drops what it doesn't know of the rest.

### Telling reporters it's fixed

The extension keeps the ids of the reports it sent, with their sites, on the device (`src/report/sent.ts`: 30 at most, for 180 days). A version that fixes a report lists its id in `src/report/fixed.json`. After the update the toolbar icon gets a ✓, and the popup says the site is fixed. All of it is looked up on the device: nobody is asked, and nothing says who reported what.

Ids get into `fixed.json` with the commands below, staged with the fix, so the news and the fix ship together.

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
| `bun run report` | Lists the open reports: which have a fix ready, and which need you, and why |
| `bun run report 12` | Puts that site's fix into the project, staged, with a suggested commit message, and the ids of the reports it fixes. With no fix, shows each field as it was read then and is now, and where the form's HTML is |
| `bun run report 12 fixed` | For a site you fixed yourself: stages its reports' ids in `fixed.json`, so the next version tells their reporters, and closes the issue |
| `bun run report fixed` | The same for reports the daily run closed because an earlier change fixed them |
| `bun run report daily` | Does the daily run now |
| `bun run report daily on` / `off` | Has macOS start it every day at noon, or when the Mac next wakes |
| `bun run report try report.json` | Runs Claude's step on a report in a file, without GitHub |

Nothing here commits, pushes, releases or writes to anyone. It only adds labels to issues in the private repository and closes them. Its files and its log are in `~/Library/Application Support/Better Passwords Reports`.

### The daily run

It goes through the open reports, the most reported first, and sorts them without any AI (`triage` in `scripts/reports/report.ts`):

- **Closed:** issues with no report in them, suggestions the user had turned off, forms that detection reads differently by now (if it changed since the reporter's version), and fixes that are on `main` by now.
- **Needs you:** no fields found, a report without the page, or a problem the markup can't show (the browser's list in the way, no offer to save, a suggestion that filled nothing, something else). `bun run report 12` shows the note and the last fill.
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
