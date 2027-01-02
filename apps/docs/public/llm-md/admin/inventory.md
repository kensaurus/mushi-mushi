# What people can do

Source: https://kensaur.us/mushi-mushi/docs/admin/inventory

---
title: What people can do
description: The page "What people can do" lists the pages, actions and stories your app should have (inventory.yaml), and shows which of them the checks cover.
---

# What people can do

**Route:** `/inventory` (sidebar: **Check › What people can do**; formerly User stories, and Inventory)

The page "What people can do" in Mushi Mushi is the v2 positive
side of the loop. Where Reports / Graph / Fixes catch what your users
*felt* break, the inventory describes what should *exist* — every page,
every action, every expected outcome — so the gates can fail when the
two diverge.

  This page needs a plan that includes it. On such a plan it is listed under
  **Check** in the sidebar; otherwise its card on [All checks in one list](/admin/checks) shows an
  Upgrade pill.

## What you see

With no map yet, the page is one step: **Map my live site**. It opens the
Discovery tab, where a crawl reads your live pages and Claude drafts the
stories. Writing the map file by hand is the other way in.

Once the map exists:

1. **Status sentence** across the top: how many actions are broken, then how
   many are in each state, with **Check every action** and **Crawl the app**.
   **Open the worst story** goes to the story that needs you most.
2. **The stories**, the ones with a broken action first, each with one mark
   per action. **Not proven** and **Stopped working** narrow the list.
3. **The story you are reading**, beside the list (on a phone it opens over
   it): its goal, its actions, and runs for that story alone.
4. **Each action**: what must happen, its open findings, what it calls and
   stores, its tests, its live probes and how its state changed.

An action's state comes from the checks, not from the map file. When the two
disagree, the action says both.

The tabs are **Stories**, **All actions** (the same, page by page,
`?tab=tree`), **Code checks** (open findings, `?tab=gates`), **Discovery** and
**Map file** (`?tab=yaml`). Live probes moved into each action, and what the
crawl finds out of sync is on **Code checks**; links to the old
`?tab=synthetic` and `?tab=drift` still open the right place. `?action=<id>`
opens one action.

## Check every action / Crawl the app

The status line has one **Check every action** and one **Crawl the app**
for the whole project. They call the same server routes the GitHub
Action uses ([`@mushi-mushi/mcp-ci`](/sdks/mcp-ci)):

- **Check every action** runs the server-side checks: status claims, API contract,
  unused backend endpoints and calls to unknown endpoints. Results show on the
  **Code checks** tab.
  It posts nothing to a pull request: the lint checks (dead handlers, mock data)
  need your ESLint report, which only the GitHub Action sends.
- **Crawl the app** crawls every page in the map and reconciles it with
  `inventory.yaml`. Differences land on the **Code checks** tab, under **Live route crawl**.

To run just one story, open it:

- **Check this story** runs the checks on that story's actions only.
- **Crawl its pages** crawls only the pages linked to that story.

## SDK-driven discovery

Most teams will never hand-author `inventory.yaml`. Turn on
`capture.discoverInventory` in the SDK config:

```ts
import { MushiProvider } from 'mushi-mushi/react'

<MushiProvider config={{
  projectId: '…',
  apiKey: '…',
  capture: { discoverInventory: true },
}}>
  <App />
</MushiProvider>
```

The SDK quietly observes routes, `data-testid`s, and outbound API paths
in production. Claude drafts a candidate `inventory.yaml` from the
stream every 24 h and the **Discovery** tab surfaces the diff for
review. You accept, edit, or skip — the production payload itself
never contains user data.

## The gates

The GitHub Action rolls these into one composite check. The **Code checks**
tab lists their findings under the names in the first column:

| Gate (console name)            | Id               | What it checks |
| ------------------------------ | ---------------- | -------------- |
| **Dead handlers**              | `dead_handler`   | ESLint `mushi-mushi/no-dead-handler`: buttons and links whose handler does nothing. Needs your ESLint report from CI |
| **Mock data in production**    | `mock_leak`      | ESLint `mushi-mushi/no-mock-leak`: faker or placeholder data in non-test paths. Needs your ESLint report from CI |
| **API contract**               | `api_contract`   | Frontend calls whose request or response does not match the API (server side) |
| **Live route crawl**           | `crawl`          | Every page in the map loaded live; runs through **Crawl the app**, not as part of the composite check |
| **Status claims**              | `status_claim`   | Actions marked `verified` or `wired` in the map whose derived status disagrees |
| **Unused backend endpoints**   | `orphan_endpoint`| Backend endpoints nothing calls |
| **Calls to unknown endpoints** | `unknown_call`   | Frontend calls to endpoints the backend does not have |

## Watch your live site

**Discovery → Watch your live site** asks Firecrawl to load your live pages once a day: the pages your site lists in its sitemap and that Firecrawl knows about, starting from the address you enter, up to your page limit. The list refreshes after each daily check. Mushi Mushi files a bug report, before a user finds the problem, for each page that:

- returns a server error (5xx);
- returns a 404 or another 4xx from a link on your own site (sign-in walls and rate limits don't count);
- fails to load;
- changed in a way Firecrawl's checker calls broken: an error message, a blank page, or missing main content. Normal wording and layout edits are ignored.

Pages your `robots.txt` blocks, links that only differ by `?utm_…` parameters, and pages you removed are not reported.

A page has to fail twice before it becomes a report. When a check finds a broken page, Mushi Mushi loads that page again, waits about 10 seconds for it to finish loading, and files only if it is still broken. A page caught mid-load (a loading screen, only a "Skip to content" link, a status line waiting on a request) is not a broken page. A server error or a page that won't load also files when two checks in a row see it. If your whole site is down, Mushi Mushi files one report within the hour. Two cases file at low severity: a page Firecrawl's checker keeps calling broken that Mushi Mushi can't load again to confirm (marked "unconfirmed"), and a server error that keeps coming back but loads fine each time Mushi Mushi looks again (3 times in 7 days, marked "intermittent"). These second loads use your app's own Firecrawl key: at most 6 per hourly read, shared across your apps, 1 credit each.

Each broken page files one report. When 5 or more pages break at once (the site is down, or a deploy broke a shared layout), they file one report that lists them all. While a page stays broken, Mushi Mushi doesn't file again. When it is no longer broken, it leaves the "Broken right now" list; its report stays as it is for you to close. If it breaks again later, it has to fail twice again before it files.

**Check now** runs a check straight away, and results show in 1 to 3 minutes. Each app can run 6 checks an hour this way; the daily check always runs.

The watch uses your Firecrawl key, or a key shared with all your apps. It costs 1 credit per page per day, about 750 a month for 25 pages. Firecrawl's own estimate is up to twice that, because it holds back 1 credit per page for checking changed pages. It also uses 1 credit a day to refresh the page list. **Turn off** deletes the monitor in Firecrawl and needs the key to do so; reports already filed stay. Only public pages are checked; flows behind sign-in belong in [Robot tests](/admin/qa-coverage).

Firecrawl's browser arrives with a `https://www.google.com/` referrer, so without a filter the daily check counts as Google visitors. Every Mushi Mushi page load of your app (the watch, the site audit, Production Check, QA stories) adds `mushi_monitor=watch`, `audit` or `qa` to the page URL, plus `utm_source=mushi-monitor`, which Firecrawl strips before loading. It also sends `MushiSiteWatch` in its `User-Agent` header (`MushiSiteWatch/1.0 (+https://kensaur.us/mushi-mushi)`, after a normal Chrome user agent). Exclude page views whose URL contains `mushi_monitor=` from your analytics, and drop Sentry events in `beforeSend` when the URL contains `mushi_monitor=` or the request's user agent contains `MushiSiteWatch`. Every page the watch loads carries the URL marker. The header is on the HTTP request only: the page's `navigator.userAgent` doesn't show it. A watch turned on before 2026-11-13 switches to the marked page list by itself within the hour, with nothing to re-save.

## Synthetic monitor

Mushi Mushi re-walks the inventory's `expected_outcome` checks against your
staging URL every 15 minutes once you enable it. The monitor is
**fail-closed by default**: write paths (POST / PUT / DELETE actions)
are skipped unless you turn on **Let probes change data** for the project in
**Map file → Crawler and live probes** (the `synthetic_monitor_allow_mutations`
project setting; it is not an `inventory.yaml` key).

Set this only when staging is fully isolated from production and the
write endpoints have an idempotency key or roll back cleanly.

## Spec traceability — every fix carries the originating Action

As of the 2026-05-09 release every fix dispatched against a report that
has been linked to an inventory `Action` (via the `reports_against`
graph edge `classify-report` writes) carries that link end-to-end:

- The dispatch row (`fix_dispatch_jobs.inventory_action_node_id`) and
  the resulting attempt (`fix_attempts.inventory_action_node_id`) both
  store the FK to the `graph_nodes` row for the originating Action.
- The fix-worker LLM prompt includes a Markdown spec-context block
  with the action description, page, story, and every assertion in
  the contract — see
  [Concepts → Spec traceability — read AND write side](/concepts/inventory-and-gates#spec-traceability--read-and-write-side).
- A deterministic `validateAgainstSpec` gate runs before the PR opens.
  Soft warnings (no changed file references the contract's required
  DB table or page route) land on
  `fix_attempts.spec_validation_warnings JSONB` and surface in the
  fix's detail panel under **Spec validation warnings**.
- A targeted post-PR synthetic probe is queued for the originating
  Action immediately after the PR opens. The synthetic-monitor cron
  drains the queue with priority on its next tick — so a fix that
  immediately makes the action `regressed` shows up here within
  minutes of merge, not on the next 15-min reconciler sweep.

External AI agents (Cursor (now Grok Build), Claude Code, OpenAI Agents SDK,
LangGraph, CrewAI, A2A v1.0.0) get the same anchor — see
[Connecting your AI agent](/concepts/orchestrator-interop) for the
per-surface details.

## See also

- [Concepts → Inventory and gates](/concepts/inventory-and-gates) — the
  conceptual model.
- [`@mushi-mushi/inventory-schema`](/sdks/inventory-schema) — the Zod /
  JSON Schema for `inventory.yaml`.
- [`@mushi-mushi/mcp-ci`](/sdks/mcp-ci) — the GitHub Action.
- [`mushi-mushi/eslint`](/sdks/eslint-plugin) — the lint rules.
- [`@mushi-mushi/inventory-auth-runner`](/sdks/inventory-auth-runner) —
  bootstrap an authenticated session for the crawler / monitor.
