# Spend credits

Source: https://kensaur.us/mushi-mushi/docs/admin/credits

---
title: Spend credits
description: Spend credits lists expiring Cursor and Firecrawl credits and every way Mushi Mushi can spend them fixing bugs, improving apps with skills and checking sites.
robots:
  index: false
  follow: true
---

# Spend credits

**Route:** `/credits` (sidebar: **Settings › Account › Spend credits**)

Cursor (now Grok Build) and Firecrawl credits that lapse at the end of a period are worth more spent on your apps. This page shows when each key's credits expire and lists every place Mushi Mushi can spend them, with a switch for each. The full form behind each switch stays where it was (Settings → AI keys, Settings → Web tools, What people can do → Discovery); this page answers one question: is anything spending them, and on what?

## What the credit bought

The page has two tabs. **Your credits** opens with one row per key, the one that ends first on
top, and **Turn on spend-down** when a key is not being spent. Below it, for each Cursor account,
is what its credit bought in its current period (the month before its meter resets):

- **Written, approved, shipped, confirmed**: four bars on one scale, for pull requests, not fix runs, because one pull
  request can take several runs. Shipped counts every way a fix merged, the console included.
  Confirmed means the bug reads verified after the fix shipped.
- **One bar per pool**: Cursor meters first-party models and other models apart, so the two are
  never added. Each bar splits the pool's use into writing fixes, reviewing them, planning, and
  the part no run claims (audits, or your own editor use).
- **At most … per shipped fix**: Cursor reports no cost per run, so a run gets its share of the
  meter's rise while it ran. Other use of the account in that time lands on it too, so each share
  is an upper bound. A chip says how many runs of each kind have a share at all.
- **Stuck**: approved but not merged, waiting for you, or closed without merging, each linked.

Fix runs with no routing record are counted apart below the accounts: their credit is not known.

## Who fixes your bugs, and who pays

The second tab answers, for every app in the team, whether a bug can be fixed now, who
fixes it and which account is billed. Pipeline's **Set up who fixes** opens it.

- **Accounts that pay** lists each Cursor key the apps can use (one app's, shared, or an
  owner's key for every app), each app's Cursor key from Integrations, and the sign-in on
  each of your [workers](pipeline#workers). A key's state is a mark and a few words:
  works, Cursor refused it, used up, turned off or never tested. "Checked just now" means
  Mushi Mushi asked Cursor while the page loaded; otherwise the line gives the key's last
  test, or says it could not be checked. The last column names the apps a key pays for.
- **Your apps** has one row per app, apps that cannot be fixed first:
  - **Can it be fixed now**: yes or no, and why not.
  - **Who fixes it, in order**: your workers that take the app's bugs, then Cursor spending
    credits on its own, then the fix that starts when you press **Fix it**. A key that is
    skipped shows struck through, with why: Cursor refused it, it is used up, or its Cursor
    account cannot open the repo.
  - **Who pays**: the account behind each line, in the same order.
  - **Answers review findings**: the key Cursor uses to answer the review of a fix, or Off.
  - **Next step**: the one thing to do, linked to where it is done (add or replace a key,
    start or sign in a worker, connect a repo, or fix one now).

The key a fix uses is the one Mushi Mushi's server picks for that app. When it is the app's
Integrations key, Mushi Mushi asks Cursor about it first. If Cursor refuses it, fixes go on
with the next key, and that key is shown as the one that pays. The row then asks you to
remove the refused key.

## Cursor: fix bugs

Each Cursor key shows its hint, label and expiry ("expires Oct 28 (6 days)"). Once the
date passes the card says **Credits ended**: the free credits are gone, but the key
itself may still work. When another key still has credits, the page says "The free
credits on 2 old Cursor keys ended. The current key works, so fixes still run.", and
the Cursor card on Integrations says the same.

- **Fix open bugs before the credits expire** turns [spend-down](../concepts/agent-pr-review#spend-down-and-its-safety-stop) on or off for that key. While it is on, Mushi Mushi sends your best open reports to Cursor on its own, inside each app's auto-fix limits, and every fix opens a draft pull request. The switch is off until the key has an expiry date; set it in Settings → AI keys. Spend-down also paces each key by its account's usage meter. It sends nothing once the account is at its cap. It waits a tick when the account is using its plan faster than it needs to reach the cap by its reset. Without a reading, the daily limit alone applies. A key your organization shares can be changed by an owner or admin, and someone else's universal key only by its owner.
- When every app has nothing left to send, the row says so. Watching more of your live sites (below) is the way to find more.
- **Review follow-ups** sends a pull request the Opus review marked "fix first" back to a new Cursor agent with the review's findings, at most twice per pull request and never on a "hold". The line names the model each round uses; when a **Last round model** is set in Settings → AI keys, the second round, which only happens after the first did not satisfy the reviewer, runs on it (for example Opus while the first stays on Grok).

## Cursor: improve your apps with skills

A **skill run** applies one skill from your synced skills catalog to one part of one app, for a few rounds, on that app's own Cursor key. Pick:

- **App** and **Skill**: only skills whose result an agent can measure and that need no product decision are offered, such as accessibility, layouts at every width, loading/empty/error states, page UX, readability, forms, native feel, one design system, translations, SEO, performance, bundle size, error handling, dead code, unit tests and the parked-work register (BACKLOG.md, measured by what it adds and closes). Under the picker, the page says what each round measures.
- **What to work on**: a part of the app, such as "the /settings pages", "the checkout flow" or "src/components/cards". A run never works outside it.
- **Rounds at most** (1 to 5) and **Merge each round when Opus approves and CI passes** (off by default: each round waits for you to merge its pull request).
- **Run on**, when you have a [local worker](pipeline#workers) lane for the app in fix or skill mode: Cursor in the cloud, or that lane on your machine. A round for a lane waits in its queue and never goes to the cloud.

Each round is a report that spend-down sends to Cursor with the skill's instructions. The agent measures first, makes the changes in that part only, and opens a pull request with the numbers before and after. Opus reviews it like any fix. With merging on, an approved round goes into the [merge queue](fixes#merge-when-ready), and the next round builds on what merged. A run ends when the agent finds nothing left to change or after its last round. It stops when the agent says the rest needs your decision, when you dismiss a round, or when you press **Stop**. Each app can have up to 5 runs going.

## Firecrawl: find bugs on your live sites

The first line is the Firecrawl balance and when it resets. Unused credits do not roll over. The next line is the pace: what the site watches use a day, what that comes to before the reset, and what would go unused at that pace.

Each app has a row:

- **Watch the live site daily** turns its [live-site watch](./inventory) on or off. Turning it on uses the address shown, the app's suggested address, or one you type, at 25 pages a check. Turning it off asks first, then deletes the Firecrawl monitor; reports it already filed stay.
- **Watch up to 100 pages** appears when a watch reads fewer pages than one check allows.
- An app with no Firecrawl key it can use says so. Add a key, or share yours with all your apps, in Settings → Web tools.

A broken page becomes a bug report only after a second check confirms it, and spend-down can then send it to Cursor.

### Site audit

Under each app's watch, **Audit links, accessibility and translations** turns its [site audit](https://github.com/kensaurus/mushi-mushi/blob/master/docs/adr/0040-site-audit-deterministic-live-site-checks.md) on or off. It starts weekly and reads up to 200 pages. While it is on, **Daily**, **Every 3 days** or **Weekly** sets how often it runs (a schedule outside those three stays shown), and the page menu sets how many pages a run reads: 50, 100, 200, 500, or the limit already saved. One Firecrawl credit a page; the row shows that cost. The first run starts within the hour. Mushi Mushi maps the live site, reads every page under its address up to that limit, and checks:

- links to the site's own pages, to other sites and to images that are 404, 410, 5xx or unreachable (a 401, 403 or 429 is often a bot wall and does not count; Facebook, Instagram, LinkedIn, X and calendar links are skipped);
- pages with no title, meta description or `<html lang>`;
- on `/th`, `/zh`, `/en` … pages: a title or description in another language, another locale's text in the page, and links that drop the visitor's language;
- images without alt text.

Each failing rule files one report listing the pages and evidence, with how to check it is fixed, and spend-down can send it to Cursor. While that report is open, later runs refresh it instead of filing again; a report you dismiss is not filed again; a fixed one that fails again files a new report. **Run now** starts a run (3 an hour per app). The row shows the last run: pages read, rules failing and reports filed.

### Search rank

Each app can also track where it ranks in web search for the words its users would type. **Add keywords** opens a box: one query per line, at most 10, with `@JP`, `@TH` … at the end for another country (US by default). Mushi Mushi looks for the app's watched or audited address in the top 20 results, once a week per keyword (about 4 Firecrawl credits each), and **Check now** reads them straight away (3 an hour). Each keyword shows its position, the change since the last check ("#2 (was #5)"), or "not in the top 20"; hover it to see the leading sites. It is a visibility number for you and files no reports.

## Where the fixes go

Fixes these levers open are on [Fixes](./fixes). The **Opus: merge** filter there lists the open pull requests the Opus review already said to merge.
