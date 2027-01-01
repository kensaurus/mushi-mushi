# Screen repairs

Source: https://kensaur.us/mushi-mushi/docs/admin/ux-runs

---
title: Screen repairs
description: Screen repairs shows each screen your agent worked on in a mushi ux run, with its plan, attempts, before/after screenshots, and what was kept.
robots:
  index: false
  follow: true
---

# Screen repairs

**Route:** `/ux-runs` (sidebar: **Fix › Screen repairs**, operators only; formerly UX runs. It is optional and shown by default: hide it under **Settings → Display & sidebar → Choose sidebar pages**)

> **Scenario:** You let your coding agent work through every page, tab and dialog of
> your app overnight and want to see, screen by screen, what it changed and whether
> anything got worse.

New here? Start with [Repair your app's screens](/sdks/ux): it walks you through a
first run. You need no console page for it; this page shows runs you chose to mirror.

`mushi ux` (the `@mushi-mushi/ux` package) runs on your machine. It maps your running app, gives one screen at a
time to the agent you choose (Claude Code, Cursor (now Grok Build), Codex) in a separate git branch, and
keeps an edit only when accessibility, layout and console measurements did not get
worse. With `--sync` it mirrors the run here as it goes.

```bash
npx mushi-mushi ux ui      # pick the agent, a model from your account, a skill and the pages, then start
# or straight from the terminal:
npx mushi-mushi ux run --dev "pnpm dev --port {port}" --agent claude-code --sync
```

The page leads with the open run: how many screens it improved, how many need a
look, and one mark per screen that opens it. Every other run in the list has the
same marks. A synced run shows here as it goes: its phase (installing, mapping,
working on "Home, attempt 2") and the screen the agent is on.
While an attempt runs you see its step count, the file it last read or edited,
the files changed so far, and the time used out of its time box. A running
run checks in every 30 seconds; when it stops, the run reads **No news** and the
page says how long it has been quiet and how to resume it.

A run that fails, or that you stop (**Stop** in the studio, Ctrl+C in the terminal),
ends here too. Close the studio in the middle of a run and it reads **No news**
instead. Resume it and it adds to the same run: pictures already here stay. If some pictures do not upload,
the run still ends here, and your terminal says how many are missing. If your key
expired, your terminal asks you to run `mushi login`.

Each screen keeps every attempt's screenshot at phone and desktop width; pick
one to compare it with the baseline. **What the agent did in attempt N** lists
the files that attempt read and edited. The agent's own words and the commands
it ran stay on the machine that ran it. A run only syncs to the project its
app reports to: if your login is for another project, `--sync` says so and
stops.

  Exploring your app never sends a write request: every request that is not a read is
  blocked and forms are not submitted. Buttons with an English label such as Delete or Pay are not clicked either.

## Run in the cloud

No machine to leave running? The card **Run in the cloud** has a button, **Start a cloud run**. It starts the same pass on your repo's
GitHub Actions, with a [Cursor Cloud](https://cursor.com/docs/cloud-agent/api/endpoints)
agent making the edits. It appears on this page like a local run and ends with one
draft PR. You need, in the app's front end repo:

1. [`.github/workflows/mushi-ux.yml`](https://github.com/kensaurus/mushi-mushi/blob/master/docs/templates/mushi-ux.yml)
   on the default branch, with `dev-command` set to how your app starts.
2. Secrets `CURSOR_API_KEY` and `MUSHI_API_KEY` (a key with `mcp:write`), the variable
   `MUSHI_PROJECT_ID`, and optionally `ANTHROPIC_API_KEY` for the review.
3. **Settings → Actions → General → Allow GitHub Actions to create pull requests**, or
   the run ends with a compare link instead of a draft PR.

Before you start, step 1 on the card says whether the workflow file is there: **Found**,
**Missing** (with a link to the file to add) or **Could not check**, with the reason. It
does not check the secrets.

Pick the model from your Cursor account's list (with its settings, such as
effort and context; this needs a Cursor key under Settings → AI keys) and,
optionally, a skill from the synced skills catalog. Mushi Mushi starts it with a
`repository_dispatch` event through your GitHub connection,
at most three times an hour per app. When it cannot (no workflow, no connection,
GitHub refused), the card shows the `gh workflow run` command to start it yourself.

  A cloud run sees your app signed out: screens behind sign-in show as **No
  result**. Each attempt is a commit Cursor pushes to `mushi-ux/<run id>`; if your CI runs
  on every push, add `branches-ignore: ['mushi-ux/**']` to it.

---

## What you see

| Status | Meaning | What to do |
|--------|---------|------------|
| **Moved by another fix** | A change kept on another screen (often a shared component or token) changed this one. | Check it first. |
| **Rolled back** | Every attempt was undone: it made a measured problem worse, changed too much for one step, or lost the second look. | File it as a bug, or run again with a different model. |
| **No result** | The screen did not render for capture, or the agent never finished an attempt. | If the page needs a sign-in, see [My pages are behind a sign-in](/sdks/ux#signed-in-pages). Or allow the reads your app makes with POST (`--allow`). |
| **Improved** | An edit was kept. | Review it on the run's branch. |
| **No change needed** | The agent made no edit, or nothing visible changed. | Nothing. |
| **Not finished** | The run ended before this screen was done. | Resume the run. |

Select a screen to see a before/after slider, the changed pixels, the problems still
measured, each attempt with its commit, and the optional review by a second model. A screen
nobody could measure says **Not measured**, never that it is fine.
The review is advisory: it never keeps or reverts anything.

## File as bug

**File as bug** adds the screen to your normal bug queue (source `ux_loop`) with the
measurements and the review's notes. It makes no AI call.

## Audit signed-in screens

`mushi ux audit` lists what is wrong on the screens behind your sign-in, without
editing code, and can file it as reports. See
[Check your running app](/sdks/ux-checks#pages-behind-a-sign-in).

## First visit test [#first-time-user-test]

The **First visit test** page (sidebar: **Improve › Your people**; formerly First-time user test) tests the path
a stranger takes: a model that has never seen your app tries one goal from your start
page, such as "sign up and start using the app", reading only what is on screen. Code
decides everything else:

- **Time to first value**: how long the app made the visitor wait, plus the time to read
  each new screen, until the goal check passes (a URL, visible text, a selector or an API
  that answers with data). The model's own thinking time is never counted.
- **Where it stalled**: a sign-in it cannot pass, a captcha (never solved), a dead end, an
  error, or a step that needs something outside the app (an inbox, an API key, a
  terminal, another account).
- **What gets filed**: measured problems once a replay of the steps without the model
  shows them again; opinions such as "confusing" only when two sessions agree. Reports
  come in as source `fresh_eyes`, at most 15 a run.

**New test** opens the form, and **Run now** in it starts the test. The start page comes from your app (its last
test, its live-site watch or site audit address) and the goal is plain words you can
change. The test runs on your own computer, where its browser and AI run: if Mushi Mushi runs
there for this app (`mushi worker install`, shown on Fixes → Progress → Workers), it picks the
test up within a minute and the page follows it live. The line above the tests shows your
computer's state (online, busy, offline, paused, out of date) and, when it cannot run a
test, the one command that fixes it with a copy button: `mushi work --daemon`
to start an offline worker, `mushi worker install` the first time, or
`npm i -g @mushi-mushi/cli@latest` (then restart the worker; see [Updating a worker](/sdks/cli#updating-a-worker)) when it is too old. A paused
computer gets **Open Workers**, where you turn a lane back on. Pick **Look around, file nothing** to see where a visitor gets
stuck, or **File what stops them** to turn each problem into a bug report.

From a terminal it is the same run:

```bash
npx mushi-mushi ux fresh-eyes --url https://your-app.com --goal "get my first report" --dry-run
# with a test account for your app, mirrored here and filed:
MUSHI_FRESH_EYES_EMAIL=… MUSHI_FRESH_EYES_PASSWORD=… \
  npx mushi-mushi ux fresh-eyes --url https://your-app.com --goal "get my first report" --sync --file
```

The run is signed out in a clean browser. It may only write to your app's own origins
(`--app-host` adds its API); payments, "Continue with Google/GitHub/Apple", public sign-up
forms and anything labelled delete or revoke are refused. Without an account it stops at
your sign-up page and says so; `--dry-run` never writes to your app.

The line above the tests says how the last one went: how many visitors reached the goal,
the time to the goal, and how much faster or slower that is than the test before. The newest
30 tests are a list, each with a state mark (reached ✓, stalled ✕, running, waiting, stopped),
its goal, and a bar for its time, all on one scale. Pick one to see each visitor's try on a
line: every step as long as it took, ending at the goal or, in red, where the visitor stopped.
Under it are what the test found, the bugs filed for it, and the steps of the visitor you
pick: a screenshot, what they did, and how long the app made them wait and read. A visitor
who got stuck opens first, with the screen that stopped them shown large. A waiting test can be cancelled; a failed one says why. The address keeps the open
test (`?run=…`), so you can send the link. Once an app has a finished test, Home shows a
**First-time setup** light with the minutes and steps.

## Where the changes are

Kept edits are commits on the branch shown above the screen list
(`mushi-ux/<run id>`). Nothing is merged for you: review the branch and open a draft pull request
with **Open draft pull request** in the studio (`mushi ux ui`). Once a run has a pull request,
this page shows it with its required checks and a **Merge to &lt;base&gt;** button that asks
you to confirm first. Screenshots are kept for the project's retention window (30 days by default).

See also: [Command reference](/sdks/ux-reference).
