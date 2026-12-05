# Bugs

Source: https://kensaur.us/mushi-mushi/docs/admin/reports

---
title: Bugs
description: Bugs lists your users' reports and thrown errors. Signals holds Mushi Mushi's own guesses, with no Fix button, until you promote one.
---

# Bugs

**Route:** `/reports` (sidebar: **Bugs**)

The **Bugs** page is your Mushi Mushi inbox: every report, filterable by status,
severity, category, component and free text. A recommended-action card at the top tells
you what needs attention first (for example, critical items waiting for a human look).

## Bugs and Signals

The page has two tabs.

- **Bugs** lists what a person reported, errors your app threw (from Sentry or the SDK),
  and guesses someone promoted. Errors with the same cause are grouped into one row.
  Every count on this page and on Home counts bugs only.
- **Signals** lists guesses Mushi Mushi made on its own, with how many are open: code-audit
  findings, and rage or dead clicks that Sentry saw. Nobody reported them.

A signal has no Fix button, and a fix cannot be sent for it from the console, the CLI or
MCP. It gets a quick check, but not the full diagnosis, so it does not count against your
plan's diagnoses. Each row has two buttons:

| Button | What it does |
| --- | --- |
| **Promote to bug** | Moves it to Bugs and runs the full diagnosis, which counts as one diagnosis. Members only. |
| **Dismiss** | Closes it. Nobody is told, because nobody reported it. |

A signal leaves the tab 14 days after it arrived. The row is kept, and its page still opens.
A guess that already had a fix sent before Signals existed stays on Bugs with its pull request.

## The counts on this page

| Count | What it counts |
| --- | --- |
| Severity tiles | Bugs filed in the last 14 days that are not fixed yet; the line under each says how many came in and how many closed. |
| Status chips | Bugs in that status, any age. **Open** is every bug still waiting on a decision. |
| Severity chips | Under **Open**: open bugs of that severity, the rows a click lists ("Open:"). Under any other status: every status ("Any status:"). |
| Sidebar badge | Open critical bugs, any age. The app switcher's "critical" chip counts the same. |

Home's open-bug bar counts the same bugs as **Open**.

The list API takes `kind=bugs` (the default) or `kind=signals`:
`GET /v1/admin/reports?kind=signals&status=open`.

## Fixing several bugs in one pull request

Tick two or more bugs and press **Fix selected together** on the bulk bar. One agent fixes them
all in one pull request, on your own worker or on Mushi cloud. The result says what went in and
why any stayed out. See [Fix selected together](/admin/fix-together).

## Closing bugs

Close a bug from its page (**Not a code bug**, the **Status** select, or **It is fixed: close**
when a coding agent answered), from the **×** on its row, or many at once from the bulk bar.

| Close as | Who is told |
| --- | --- |
| **Couldn't reproduce it**, **Won't fix**, **Works as intended** | The reporter gets a short message that matches the reason. |
| **Same as another report** | The reporter follows the other report (report page only, after grouping). |
| **Spam** | Nobody. |
| **Test or false alarm** | Nobody. Use it for a report you sent to try your setup, or a check of Mushi Mushi's that was wrong. |
| **Fixed** | The reporter is told it is fixed. |

**Closing stops the fix running on it.** Closing from the console, the API (one bug or many) or
the **Resolve** and **Dismiss** buttons on a Slack card stops it. On the bug's page, if a worker is running a fix, the close dialog says so and its button reads **Close report and stop the fix**. Closing ends that run
(the machine stops the agent within a minute), takes the bug out of every worker queue and
cancels a cloud fix, started or not. The result tells you what it stopped. GitHub's cloud agent
has no stop, so its run may still finish: the result says so. Close any PR it opens.

**How was it fixed?** The **It is fixed: close** dialogs (on a bug's page, on **Fix progress**
and **What's stuck**) and the bulk **Close as fixed** have an optional field for a commit, a PR
link or a short note. It is kept as a team note on the report. The reporter does not see it.
When a bug's fix PR was closed without merging, its status bar also has **Close as fixed**,
with the same question.
Setting the **Status** select to Fixed closes without one.

**Check this commit.** When a coding agent says a bug is already fixed and names a commit, the
bug page offers **Check this commit**. Mushi Mushi reads that commit from the app's connected
GitHub repository and tells you whether it is on the default branch. If it is, the close
dialog opens with the commit filled in as the evidence. If it cannot tell (no GitHub
connection, no access, the commit is not on the default branch yet, or the agent named no
commit), it says which.

### Closing many at once

1. Open **More filters** and pick **Agent says already fixed** (or any other filter).
2. Tick **Select all on this page**.
3. In the bulk bar, press **Close as fixed**, add one note for all of them if you like, and confirm.

One request closes them. The result says how many closed, which were skipped because they
were already closed, and which failed and why. **Undo** puts the status back for 10 minutes. It
cannot take back the messages reporters were sent, and it does not restart a fix it stopped or put
the bug back in a worker queue. The bulk bar also has **Set status**,
**Set severity**, **Dismiss** (with a reason) and **Send to my worker**.

The API: `POST /v1/admin/reports/bulk` with `{ "ids": [...], "action": "close_fixed", "note": "..." }`,
and `GET /v1/admin/reports?verdict=already_fixed` for the list.

## Diagnosis + Fix hero

The top of every report detail leads with the brand promise — *plain-English
diagnosis + a paste-ready fix* — as a single block:

1. **"Here's why it broke"**: a 1–3 sentence plain-English diagnosis (the
   Stage-2 `summary`) with severity, category, and a **confidence chip**
   (`NN% sure`), plus the likely component.
2. **"Fix it with your coding agent"**: **Copy fix prompt** copies one
   self-contained prompt: what broke, why, the suggested fix, how to reproduce,
   the page, browser and OS, the most relevant console and network lines, the
   likely files, what "done" means, and a last step to open a PR that
   references the report. It works pasted into any agent (Claude Code, Cursor,
   Codex, Windsurf) with no MCP setup. **Use with Claude Code**, **Use with
   Cursor** (IDE deeplink or cloud agent) and **Use MCP** (the tool-driven
   prompt for agents with Mushi Mushi MCP connected) sit underneath.

**Fail-graceful, by design.** Accuracy matters most for this audience: a
confident-but-wrong diagnosis is worse than none. So when classifier
confidence is **below 0.7** (or the summary is missing), the header flips to
**"Not sure yet — here's what I'd check first"** and lists the most concrete
signals (component, reproduction hint, raw summary) instead of asserting a
single root cause. The detailed sections below are unchanged; the hero just
lifts the answer to the top.

## Compact diagnosis preview

Press **Space** on the focused row in the list to open a preview drawer without
leaving the list. It shows the same confidence-aware label and, when a fix brief is
ready, a **Copy fix prompt** button, so you get the answer before you open the report.

Selecting a report opens the full detail view:

- **Recommended action**: single-sentence guidance derived from the
  report's status, severity and elapsed time, with one button.
- **Description + screenshot + breadcrumbs** captured by the SDK. The
  screenshot is click-to-zoom.
- **Classification panel**: category, severity, confidence, the LLM summary,
  component, reproduction hint, and the model and latency of the triage call.
- **Console / network / performance**: always rendered, with informative
  empty states when the SDK didn't capture data (so silence is visible).
- **Comments + presence**: the header shows **Also viewing:** with anyone else on
  the same report, and comments arrive live.
- **Actions**: change status, dispatch a fix, close as "Not a code bug", and sync
  the report to your tracker (Jira, Linear, GitHub Issues or PagerDuty, whichever
  are connected in Integrations). When the report has no stack trace, source file
  or failed request, "Not a code bug" is the main button and dispatch moves to
  "Dispatch anyway".
- **Fix card + pipeline flow**: when a fix is dispatched, the detail page shows
  the active attempt, CI badge, and merge controls.
- **Related links**: other reports for this component, this reporter's history,
  the knowledge graph, the dispatched PR and the auto-fix pipeline.

---

## Pipeline strip on report detail

Below **The story so far**, the **Pipeline** strip shows where this report is:
**Reported → Quick check → Diagnosis → Fix → PR → CI → Merged → Live**. Each stage has
its state (✓ passed, ● running, ◷ waiting, ⧗ slow, ✕ failed, ○ not started), a bar for
how long it took against the longest stage, and the time itself. A stage still open
shows the time so far. A stage that did not need to run reads **not needed**: a
confident quick check skips the full diagnosis, and a report you sorted by hand skips
triage.

When a stage failed or is stuck, the strip names it with the reason in one plain line
("The AI key or the internal worker token was refused.") and the try count. The raw
error, with keys removed, is behind **Details**, with the triage job's history. The
button next to it retries that stage:

| Stage | Button | What it does |
| --- | --- | --- |
| Quick check, Diagnosis | **Retry triage** / **Re-run diagnosis** | Runs triage again for this report. A job the worker already has answers "already running" and starts nothing. A report that is already triaged or diagnosed is refused: it would spend AI budget again and could overwrite a severity set by hand. Members only, at most 30 an hour per person. |
| Fix | **Retry fix** | The page's own dispatch, with the same checks. Disabled with the reason when a fix PR is still open, or when a retry would reach the same answer (the agent found nothing to change, for example). |
| CI | **CI repair ↑** | Jumps to the fix actions bar at the top of the page, which holds CI repair and the other PR actions. |

While triage runs, the strip checks again every few seconds and the page updates when
it finishes. The unified timeline also lists the triage job: when it was queued, and
when it finished, failed or gave up.

In **All apps**, the list groups its rows by app: the app with the most urgent open bug
first (critical, then high, then untriaged), the counts per state in its header and
**Open →** to that app alone. Rows inside an app keep your sort. Grouping covers the
page you are on.

---

## Merging a fix from report detail

When a fix attempt completes with an open PR, the report detail page shows:

1. **CI feedback**: check-run status with **Refresh CI status** and a link to
   GitHub Actions.
2. **Merge PR**: confirm popover (squash by default). Disabled when the report
   is already **Fixed** or the PR is merged.
3. **Primary attempt selection**: if a retry failed after a successful PR open,
   the UI surfaces the mergeable attempt, not the failed retry.

The merge goes through the review gate: while the PR's latest Opus review says
**hold**, the merge is refused unless a team member (not a viewer) overrides it from
the console with a reason. API keys (CLI, MCP) cannot override.

After merge, the report status becomes **Fixed**, the reporter widget receives a
resolution notification, and `fix.applied` webhooks fire.

Equivalent CLI:

```bash
mushi fixes refresh-ci <fixId>
mushi fixes merge <fixId>
```

See [Fixes → Merging from the console](/admin/fixes#merging-from-the-console)
for the full sequence diagram and prerequisites.
