# Robot tests

Source: https://kensaur.us/mushi-mushi/docs/admin/qa-coverage

---
title: Robot tests
description: Robot tests in the Mushi Mushi console turn plain-English user flows into browser tests on a schedule, so you find out when login or checkout breaks.
---

# Robot tests

**Route:** `/qa-coverage` (sidebar: **Check › Robot tests**; formerly Scheduled tests, and before that QA Coverage)

> **Scenario:** You shipped a login flow last week and want to know automatically
> if it still works — without writing a full Playwright suite from scratch.

Robot tests in Mushi Mushi let you describe user flows in plain English, run them on a schedule, and see which step failed when something breaks.

## The list and the test beside it

The list has the worst test first: failing ones, then tests Mushi Mushi wrote
that wait for you, then tests nothing was checked for, then passing ones and
those that are turned off. Pick one and it opens beside the list; on a phone it
takes the page, with a way back.

One line above the list says how things stand, and holds the button that helps:

| What it says | The button |
|--------------|-----------|
| *N tests failing in the last 24 hours.* | none: the worst one is open already |
| *N tests never ran: they are set to run on your computer only.* | **Run all N in the cloud** (switches them to Firecrawl, so the schedule runs them). Viewers get the `mushi qa run <id>` command instead |
| *N runs in progress.* / *All N tests passed in the last 24 hours.* | none: the page refreshes itself |

---

## Story lifecycle

```
Create story (NL prompt or Playwright script)
  → stored in qa_stories (schedule_cron: '0 * * * *' default)
  → pg_cron fires qa-story-runner every minute
  → BYOK key resolution (firecrawl / browserbase / openai)
  → execute via provider
  → write qa_story_runs (status, latency_ms, provider_session_url, assertion_failures)
  → screenshots and page text are not kept yet; a run keeps its result and, on Browserbase, a replay link
  → on fail/recover → Slack Block Kit (transition-aware) + Discord webhook + dispatchPluginEvent
```

---

## Execution providers

| Provider | Description | When to use |
|----------|-------------|-------------|
| **Firecrawl** | Cloud-hosted — no setup required | Default. Good for content checks and basic navigation |
| **Browserbase** | Full Chromium in the cloud | Complex UI interactions, video recording, HAR export |
| **Local** | Playwright on your machine via CLI | Full Playwright access; not schedulable via edge function |

To use Browserbase or Firecrawl, add your key in **Settings → Web tools** first,
then pick it when you create a test.

---

## Creating a test

1. Press **New test** (top right; on a phone it is behind **…**).
2. Fill in:
   - **Name**: a short label for the list
   - **Page address (target URL)**: the page the test opens first (needed for Firecrawl and Browserbase)
   - **What must be true**: the check in plain English (e.g. "Open the Reports page, click the first report, verify the classification badge is visible")
   - **Where it runs**: Cloud · Firecrawl (recommended), Cloud · Browserbase, or On your computer
   - **When**: every hour (default), every 6 hours, every day, every Monday, or your own cron
3. Press **Create test**.

Under **Set-up** in the test you can change the page address, turn the test off
or delete it.

**Generate test** on a bug's detail page creates a test and opens a draft GitHub PR
with a full Playwright script. The test uses the `local` provider and runs weekly
(Mondays 06:00 UTC).

---

## A test on the list

Each row has the test's name, the age of its newest run and:

- **State** as a mark and a word: ✓ Passed, ✕ Failed, ⊘ Did not run, ○ Never ran,
  Queued, To review, Turned off
- **Runs passed** in the last 24 hours, when not all of them did
- **7 days**: one cell per UTC day with a glyph: ✕ red when a run failed
  that day, ✓ green when every finished run passed, ⊘ grey when every run was
  skipped, blank with none. Skipped runs never count as failures. From `last_7d`
  on `GET /v1/admin/projects/:id/qa-coverage` (`{ day, passed, failed, skipped }`;
  `null` when the runs could not be read)

## The test in the pane

- **What it checks**, where it runs and when, how many of the day's runs passed,
  and a link to the replay of its last failure
- **Why the schedule skipped it**, with the fix:

  | Runner | Why the schedule skips it | The fix |
  |--------|---------------------------|---------|
  | On your computer | The cloud runner never runs it; only `mushi qa run <id>` on your computer does | **Run in the cloud**, or copy the command |
  | Cloud · Browserbase | Browserbase opens the session, but the test still needs the CLI runner | **Run in the cloud** (Firecrawl), or copy the command |
  | Cloud · Firecrawl | Too many tests ran at once for this app; the next tick runs it | none needed |

  A test that holds a Playwright script (the kind **Generate test from report**
  writes) stays on your computer: the cloud runner would ignore the script and
  could pass without running the test. The pane then shows only its command.

- **Run now** starts it at once, whatever its schedule. The test must be on;
  one that is off has **Turn on** beside it.
- **Runs**, newest first and open: the summary, each thing that did not match
  (what was expected, what was found), the error, and the replay if Browserbase
  ran it. While a run is active the list updates by itself.
- **Set-up**: the page it opens, where and when it runs, its script, **Turn off**
  and **Delete test**

## Tests to review

A test Mushi Mushi wrote from a user story, a bug report or a failing test says
**To review**. Read what it checks and its script, then **Approve** to add it to
the schedule or **Reject** to turn it off. A rejected test stays under **Turned
off**.

---

## Tabs

**All**, **To review** (only when something waits), **Failing**, **Passing**,
**Nothing checked in 24h** (no run finished: a test whose every attempt was skipped is here too)
and **Turned off**. The 24-hour pass rates come from the
`qa_story_coverage_24h` materialised view, refreshed every 15 minutes.

---

## Related pages

- [Mushi Mushi health](/admin/health) — verify Firecrawl / Browserbase keys
- [Draft and review rounds](/admin/iterate) — producer and judge iteration loop
- [Fixes](/admin/fixes) — act on test failures
