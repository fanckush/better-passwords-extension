# Reports of pages we get wrong

"Report this page" in the toolbar popup sends a cleaned copy of a page's forms, so a site that doesn't fill right can be fixed without its user having to explain it, or having a GitHub account. Each report becomes an issue in a private repository, and a script on the maintainer's Mac can have Claude draft the fix.

## What's sent

Only when the user picks what's wrong and clicks **Send** (`src/ui/report-page.ts`). In Firefox the first report also asks for the `websiteContent` permission (`src/report/consent.ts`). The background then runs `report-frame.js` in each of the tab's frames, which sends back:

- **A copy of the frame's forms** (`src/report/clean.ts`), holding what field detection reads and nothing else: the forms and their fields, the text of labels, buttons, links and headings, the title, and the links that reset a password. Fields outside any form come with the part of the page around them, and components with what's in their open shadow roots.
- **What we take each field for**, read from the page itself, and which one the user was in.

The copy is built from lists of what it may have, so something new on a page is left out until a rule lets it in. It never has a typed value, a query, a script or an image. Email addresses, two-factor setup keys, numbers of five digits and up (four in text, unless it's a year) and random ids are replaced, always the same one by the same thing, so a label still finds its field. Where an account to pick shows its email address, its name goes too. A name in a heading can still get through, which is one reason the repository is private.

Before it goes, the copy is read by the same detection as the page. A field the copy reads otherwise is marked (`copy`), so nobody looks for a bug in the page that's only in the copy.

Local and private addresses aren't sent. If a page can't be read, the report is just its address, the versions, and whether suggestions are on.

## Where it goes

The site's Worker takes it at `https://betterpasswords.app/report` (`apps/site/reports.js`). It accepts posts from extensions only, at most 5 a minute from one address and 20 a minute in all (roughly: each Cloudflare location counts on its own), rebuilds each report from the fields it knows, and files it:

- one issue per site, labelled `site:<host>`; later reports of that site are comments on it, until it's closed
- a report from a private address gets an issue of its own

It stores nothing itself, and no IP address goes with a report.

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
| `bun run report 12` | Puts that site's fix into the project, staged, with a suggested commit message. With no fix, shows each field as it was read then and is now, and where the form's HTML is |
| `bun run report daily` | Does the daily run now |
| `bun run report daily on` / `off` | Has macOS start it every day at noon, or when the Mac next wakes |
| `bun run report try report.json` | Runs Claude's step on a report in a file, without GitHub |

Nothing here commits, pushes, releases or writes to anyone. It only adds labels to issues in the private repository and closes them. Its files and its log are in `~/Library/Application Support/Better Passwords Reports`.

### The daily run

It goes through the open reports, the most reported first, and sorts them without any AI (`triage` in `scripts/reports/report.ts`):

- **Closed:** issues with no report in them, suggestions the user had turned off, forms that detection reads differently by now (if it changed since the reporter's version), and fixes that are on `main` by now.
- **Needs you:** no fields found, or a problem the markup can't show (the browser's list in the way, no offer to save).
- **The rest**, up to 3 sites a day, go to Claude.

Claude writes a test that shows the bug, and the fix. The script then checks that:

1. the report's own copy of the page is read as the fix says, and its other fields as before
2. types, linting and every unit and integration test pass
3. the new test fails without the fix

If something fails, Claude gets the output and tries again, three times in all. A fix that passes is kept as a patch, the issue is labelled `fix ready`, and you get a notification. Otherwise it's labelled `needs you`, with no notification. If anything is waiting, there's one reminder a week.

## Safety

Anyone can send a report, so its text may be written to give Claude orders. The run assumes it is (`scripts/reports/workshop.ts`):

- **Claude can only read and edit files in a throwaway copy of the project.** It has no shell, no web access, no connectors and no tokens. The copy has no `.git`, whose settings could run commands, and no installed packages.
- **What it changed is checked before anything runs.** Only field detection, filling and their unit tests may change. Anything else, ignored files included, and the fix is dropped.
- **The copy's code runs in a macOS sandbox** with no network, which can't read your files outside the copy and the tools it needs, or write outside the workshop.
- **You review every fix.** It only reaches your project when you ask for it, staged and uncommitted.

A fix could still be wrong, or subtly harmful in the files it may change. Read the diff as you would a stranger's pull request.
