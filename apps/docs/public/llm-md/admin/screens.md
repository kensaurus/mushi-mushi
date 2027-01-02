# Screen scores

Source: https://kensaur.us/mushi-mushi/docs/admin/screens

---
title: Screen scores
description: Your app's screens on one map, with Claude's review beside each and the pages each check reached. Check a website or a phone app in one click.
---

# Screen scores

**Route:** `/screens` (sidebar: **Improve › Your screens › Screen scores**; formerly Screens)

> **Scenario:** You shipped a release. You want to see your app's screens in one
> place, know which pages each check reached, see what looks wrong or confusing,
> and check that last week's fixes made things better.

- **A website:** press **Check my site**. Mushi Mushi opens each signed-out page, takes its picture and has Claude review it. The cost cap shows before you press it. With no address saved yet, the field holds the one Mushi Mushi knows for your app and the button reads **Use … as this app's address**.
- **A phone app:** press **Open the pull request** once to add a capture workflow to your repo, merge it, then press **Capture now** whenever you want a new check.
- **By hand:** drop a folder of screenshots and press **Review with Claude**. The same picture twice is kept once.
- Click any screen on the map to read its review next to the picture. **Download all (.zip)** saves every screen.

## What you see

| Part | What it tells you |
| --- | --- |
| The check line | Which build the screens show: app version, build, update, OS, device and the day they were taken ("Acme 2.4.0 (build 240, OTA 12) · Android 15 · Pixel 8 · captured 30 Nov"). An older check whose device label names its version ("Acme 2.4.0") shows that label. "Version not recorded" when the capture did not say |
| An out-of-date check | When the last check is 3 or more days old, or one of its own problems was fixed after it, the page leads with its age and the fixes since ("Your last check is 12 days old, and 48 fixes shipped since.") and one **Check again** button. A check made from your own screenshots says **Upload new screenshots** and opens the folder picker. Its numbers say which day they are from |
| A check of an old address | When the check looked where your app no longer runs (Mushi Mushi stopped hearing from it there two weeks ago, and hears from another address now), the page says where it runs now and offers **Check** that address |
| A check that did not finish | One line with its reason and one button that retries it: **Check the site again** runs a site check again with its address and size, **Try again with the same files** while the tab still has them, else **Choose the screenshots again**. It never replaces your last good check |
| Numbers at the top | How many screens, how they spread over the three bands ("0 need work · 14 OK with problems · 56 good"), the serious problems, and the problems seen on 2 or more screens |
| Compared with | How many screens got better or worse since the last check of the same kind (same platform and screen size) |
| Fix these first | The five problems to fix first: serious ones first, then the ones seen on the most screens. A problem you made a bug, whose fix shipped after the check, moves to **Fixed since this check** with its pull request ("Fixed in PR #1346 on 3 Dec. Check again to confirm") and is not counted. A fix that shipped before the check that still sees the problem stays open: it did not clear it |
| The map | Every screen, grouped by section (Home, Practice, Chat…), with its score. A screen that is the same as another is greyed out |
| A screen, opened | The picture beside Claude's review: what is wrong, whether it is serious, and the fix |
| Past checks | Every earlier check with its build and the number of screens it saved, to open and compare |

## How the numbers work

- **Duplicates are set aside.** Two screens with the same picture, or the same text and buttons, count once. The other one shows "Same as …" and is not in any number.
- **No single score for a check.** A check says how its screens spread over three bands: 4 or less needs work, 5 or 6 is OK with problems, 7 or more is good. A score out of 10 is shown only on each screen. One number would hide a few broken screens behind many good ones.
- **What a website check covered** leads its line: "Your app, signed out" (the pages your code defines and visitors open), or "Public pages" (only your site map). Public pages such as marketing and blog pages are added only with **Public pages too**. A tile says when a page is a public page, showed a sign-in screen, opened another address, or stands for several pages like it. A page that shows your site's not-found page is shown, never scored.
- **Not measured is left out.** A screenshot has no load time, so speed is not part of its score. Accessibility from the picture alone is reviewed, but not scored.
- **Serious** means a problem that misleads people or stops the screen working, and that Claude could see on the screen. Every other problem is "other". The map, the card and the review all count them this way.
- **Better or worse** only counts a screen whose score moved by 2 or more. Smaller changes are the same score read twice.
- **Same picture, same score.** A screen you add again unchanged keeps its review from the last 30 days instead of being reviewed again.

## Adding screens

| Way | What you do | What Mushi Mushi does |
| --- | --- | --- |
| **Check my site** | Confirm your app's address and a screen size, press the button | Lists up to 25 pages of the site (only under the address's own path, so apps that share a host stay apart), takes a picture of each with Firecrawl, keeps a copy, has Claude review them. Signed-out pages only. Needs a Firecrawl key |
| **Set up automatic captures** (phone app) | Enter your app id, open the pull request, add the `MUSHI_API_KEY` secret and `MUSHI_PROJECT_ID` variable it names, merge it | On **Capture now**, your repo's workflow builds the debug app, opens it on an Android emulator (iPhone only when you ask: it bills about 10 times an Android minute), takes the screens, records the version and build, and sends them here |
| **Check signed-in pages** | Save your app's address, run a worker (`mushi work --daemon`) on a computer of yours, turn on test accounts (**Test people**) for a signed-in check, press the button | Your computer opens the address in its own browser, signs in with a test account made for this check, takes up to 25 pages (the address and the pages visitors open most) and sends them here. The password goes to your computer only and is never stored. In Mushi Mushi's own sign-in, the test account can view the app it checks (read only) and is deleted within a day. Without test accounts the pages are taken signed out, and the card says why. In early access it can also explore your app as a persona (below) |
| **Drop screenshots** | Drop a folder of PNGs, set the app version (filled from the last check or the folder's `build.json`) | Reviews each screen. Up to 200 screens go in one check: the console sends them in parts of 60 |

Without GitHub connected, the page says how to connect it; dropping screenshots always works.

**Check my site** takes its pictures with Firecrawl's cloud. If your Firecrawl key points at
your own Firecrawl server ([Bring-your-own-key](/security/byok#your-own-firecrawl-server)),
the card says that server cannot take screenshots: a self-hosted Firecrawl reads and maps
pages only. Use **Check signed-in pages**, which takes the pictures on your own computer.

### Explore your app as a persona

On [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator) (`screens_explore`),
**Check signed-in pages** has a **What to check** choice:

- **The most visited pages**: the check above, up to 25 pages.
- **Every page, tab and dialog it can reach**: pick who to explore as under **As** (one of
  your personas, the visitors of the [First visit test](/admin/ux-runs#first-time-user-test), or **A plain visitor**). Your computer signs in with
  that persona's test account, opens every page it can reach, then the tabs, dialogs, menus
  and sections each page opens, and photographs each one. A state is named by its click
  path ("Settings › Billing tab › Change plan dialog").

It works in two passes. First it opens every route it knows once, without clicking: the
routes in your code, your sitemap, the pages visitors open, and the links on the pages it
reaches. A route with a value in it (`/reports/[id]`) is opened with an address from a link
your app shows, such as a report in a list. It never makes a value up. Then it spends the
rest of its budget on tabs, dialogs and menus, a few on each page in turn, starting with
the pages most linked to. Controls in the app's header or sidebar are clicked once per
check, not on every page.

The explorer stays inside a budget: 150 states, 3 clicks deep and 15 minutes by default.
Opening routes stops at 40% of the time, so the panels always get some. It
never clicks words such as delete, pay, upgrade, send, publish, invite, save or sign out, in
English or Japanese, and its browser can only read: a GraphQL mutation is always refused. It
needs the newest `mushi` and `@mushi-mushi/ux` on the computer; an older one fails with "too
old to explore" and uploads nothing.

Afterwards a coverage line says how much of your app it reached, for example "Your app as
Alice: 41 of 58 app routes reached · 6 need a role · 3 not found · 12 public pages". Your
app's routes come from its code (read on your computer, from the worker's own clone; they
never leave it), its sitemap and the routes real visitors opened. A page only the sitemap
lists is a public page, never "your app". **Every route** lists each route with why it was or
was not seen: **Reached**, **Opens another page**, **Needs a sign-in**, **Needs a role**,
**Needs an example value**, **Not found**, **Did not load**, **Not in the code or sitemap**,
**Public page, not in the code** or **Not tried** (the budget ran out first), with the click
path that reached each state.

### Your app's address

**Check my site** uses the address saved in **Settings → General → Your app's web address**.
With none saved, the field is filled with the best address Mushi Mushi knows: one the app already
set up (the site watch, the audit, the monitor), else where most of its bug reports come from,
else where the SDK reported from. An owner or admin presses **Use … as this app's address**
to save it and start the check in one go; anyone else sees who can.

When the saved address is where your app used to run (Mushi Mushi has not heard from the app there
for two weeks and hears from it at another address now), the card says so, fills in the new
address, and the button saves it before checking.

Mushi Mushi checks only your own app. The address must be on a host the app uses: an address it
set up, an origin its SDK reported from, or a host at least two of its bug reports came from.
Any other site is refused.

An address that shows your site's not-found page (a 404 status, or a page titled like
"404" or "Page not found") is shown with its picture but never scored, and the check line
counts it ("25 of 85 pages · 3 not found"). Pages people opened in your phone app are not
taken as website pages.

**Check my site** never signs in. An address with a user name or password in it is refused:
use **Check signed-in pages** for pages behind a sign-in.

### Check again after each deploy

On the **Check my site** card, an owner or admin can turn on **Check again after each deploy**.
About 10 minutes after each production deploy Mushi Mushi sees, it repeats your last website check:
a website check as a website check, signed-in pages on your computer as signed-in pages.
It runs at most once a day, never while a website check is open, and costs what a check you
start costs. A phone capture is another kind: it neither replaces your last website check nor
holds it back. A folder upload is not repeated; the card says why. The check line says which
deploy a check followed ("after deploy 1.4.2").

### A smaller check beside a fuller one

A check with under half the screens of a check of the same kind (website, Android, …)
from the same week is **partial**: Past checks lists it as "partial (5 screens)", and
Overview keeps the fuller check as the headline with a line that opens the newer one.

### A check that stopped early

When a check runs out of the AI budget held for it, or hits an error before it finishes,
Overview says so in one line: why it stopped, how many pages were not reviewed, and
whether the problems were grouped. **Check again** reviews what it left out.

Keep the page open while it sends a dropped folder's pictures (the browser asks before you
leave). Then you can close it: Mushi Mushi reviews every screen, writes the summary and
closes the check. A screen that fails is tried once more, then listed with the reason. The
line at the top of the page says how far the review is, and **Cancel** stops it.

If every picture was sent but the review did not start, press **Start the review**: nothing is
sent again. Left alone, Mushi Mushi starts it about 15 minutes after the upload began.

If the page closed while it was sending, **Past checks** marks the check "review stopped".
**Start the review** works when every picture had arrived, and **Stop it** closes the check
and gives back the budget it held. A check from an older console was reviewed by its page:
**Finish the review** reviews the screens left from where you are.

### How a phone capture opens each screen

A phone capture takes the launch screen, then opens each screen it plans:

- **A web view app (Capacitor):** inside its web view. Capture a debug build, which lets
  the computer open each page.
- **An app with no web view (React Native, Flutter, Kotlin, Swift):** by the app's own
  link, `<scheme>://<path>`, as `adb shell am start -a android.intent.action.VIEW` does.
  The computer reads the scheme from the installed app (an Expo app's `scheme`). The
  screens are the ones people opened in the 7 days before, as the Mushi SDK reported
  them, then, in an Expo Router app, the routes of its `app/` folder, up to 25. A route
  with a variable part (`/transaction/[id]`) has no link of its own and is left out.
- **A Maestro flow** at `.maestro/mushi-screens.yaml` in your repo runs instead, when the
  computer has [Maestro](https://maestro.mobile.dev) installed. Use one to pick the
  screens yourself, or to sign in with a test account first. Start from
  `docs/templates/ux-native/maestro-flow.yaml`, with one
  `takeScreenshot: ${OUT}/pages/<screen>/settled` per screen.

A screen whose link showed one already taken, usually a sign-in or onboarding screen, is
kept with its picture as **Not checked**, with the screen it showed. It has no score, and
the check line counts it ("12 of 53 screens · 3 not checked").

### Only the launch screen

When a capture took only the launch screen, Overview says why in one line:

- **Your app has no web view or link scheme Mushi can use.** Run the newest `mushi` on
  the capture computer (older workers take only the launch screen of an app with no web
  view), give the app a link scheme, or add a Maestro flow.
- **Mushi knew no other screen.** With no screen visits from the Mushi SDK and no Expo
  Router routes, the next capture adds the screens people open once they arrive. A
  Maestro flow picks the screens without waiting.

## Which build a check shows

A check records the app version, build number, over-the-air update, commit, web address, when the screens were taken, the OS and the device model when the capture knows them:

- **Check my site** records the address and the time.
- The capture workflow and the scripts in `docs/templates/ux-native/` write a `build.json` (from `dumpsys package` on Android, the app's `Info.plist` on iOS) that the page and `mushi-ux upload` read.
- `mushi-ux upload` also takes `--app-version`, `--build`, `--ota` and `--commit`; in CI the commit is filled in for you.
- A web scorecard (`mushi-ux scorecard`) reads the site's `<meta name="version">`, `/version.json` or `/__version`.

## Doing it by hand

- **Android phone or emulator:** open each screen and run `adb exec-out screencap -p > home.png` in Git Bash. Name each file after the screen.
- **A capture script or Maestro:** the templates in `docs/templates/ux-native/` write a folder you can drop on the page, or upload from a terminal with `mushi ux upload ./captures --platform android`, with `MUSHI_API_KEY` and `MUSHI_PROJECT_ID` set in that terminal.
- **A web app from your machine:** `mushi ux scorecard --url https://your.app --sync` captures and reviews up to 60 pages. For signed-in pages, see [Pages behind a sign-in](/sdks/ux-checks#pages-behind-a-sign-in).

Each screen can carry a `facts.json` next to its `settled.png` (its route, title, visible text and buttons). With it, the review reads the screen's text as well as its picture. A screen is keyed by the `path` in its `facts.json`; screens that share one path are keyed by their folder names.
