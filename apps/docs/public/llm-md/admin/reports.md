# Bugs

Source: https://kensaur.us/mushi-mushi/docs/admin/reports

---
title: Bugs
description: Bugs lists your users' reports and thrown errors. Mushi Mushi's own guesses are listed apart, with no Fix button, until you promote one.
---

# Bugs

**Route:** `/reports` (sidebar: **Catch › Bugs**; guesses nobody reported have their own page, **Catch › Trouble nobody reported**, `/signals`)

The **Bugs** page is your Mushi Mushi inbox: every report, filterable by status,
severity, category, component and free text. A recommended-action card at the top tells
you what needs attention first (for example, critical items waiting for a human look).

## Bugs, and trouble nobody reported [#bugs-and-signals]

Two pages share the list, and the tabs **Bugs** and **Guesses** at the top switch between them.

- **Bugs** lists what a person reported, errors your app threw (from Sentry or the SDK),
  and guesses someone promoted. Errors with the same cause are grouped into one row.
  Every count on this page and on Home counts bugs only.
- **Trouble nobody reported** lists guesses Mushi Mushi made on its own, with how many are open: code-audit
  findings, and rage or dead clicks that Sentry saw. Nobody reported them.

A guess has no Fix button, and a fix cannot be sent for it from the console, the CLI or
MCP. It gets a quick check, but not the full diagnosis, so it does not count against your
plan's diagnoses. Each row has two buttons:

| Button | What it does |
| --- | --- |
| **Promote to bug** | Moves it to Bugs and runs the full diagnosis, which counts as one diagnosis. Members only. |
| **Dismiss** | Closes it. Nobody is told, because nobody reported it. |

A guess leaves the page 14 days after it arrived. The row is kept, and its page still opens.
A guess that already had a fix sent before that page existed stays on Bugs with its pull request.

### What the page collects [#what-signals-collects]

The top of the page shows a card for each place a guess can come from, so an empty list says
why it is empty:

| Source | Collected when |
| --- | --- |
| Rage clicks (web SDK) | Your web app runs Mushi Mushi web SDK 1.47 or later. These are counted per session, not listed. The line says how many of this week's sessions counted them. |
| Rage and dead clicks (Sentry) | Sentry is connected and bringing issues in. |
| Slow pages, noise titles, issues under your minimum (Sentry) | The same, with the Sentry settings that file these here. |
| Code audit | A worker set to “Audit the code, screen by screen” (**Fixes › Workers**) has found something in the app. A run that finds nothing leaves no trace, so after 30 days with no finding the line says it cannot tell whether it ran. |

Each card says **Collecting** or **Not run yet** (and what it needs), never "Failed": nothing
here records a failed run. **Could not read** means Mushi Mushi could not read the source just
now (try again); it never means none were found. The web SDK card says how many of this week's
sessions it saw ("136 of 216 sessions seen"); the other sources do not know which sessions they
saw, so they give their own counts.

### The last 30 days, per screen

Below the list, one row per screen and one cell per day shows when guesses arrived:

| Cell | Means |
| --- | --- |
| Dashed outline | Not measured: no visit to the screen that day ran web SDK 1.47 or later |
| Grey | Measured, none: watched, and no guess arrived |
| Light amber | 1 or 2 guesses |
| Dark amber | 3 or more |

A rage click the web SDK counted is a guess on its visit's first screen. A guess from Sentry marks
its day too, but a quiet Sentry day is never counted as measured, because Sentry does not say
which screens it watched. The right edge counts days, "13 of 30 days", never a percentage. A
guess that left the list after 14 days keeps its day in the strip. Code-audit findings name
files, not screens, so they have a row of their own. The busiest screens come first; the line
under the strip says how many more there are. Days are your own days.

### Guesses that keep coming back [#signals-that-keep-coming-back]

Below the list, **Keeps coming back** adds up the last 30 days, guesses that already left
the list included: "Arrived on 9 of the last 30 days, first 28 days ago, most recently
2 days ago". Guesses of one cause count together (the same group, or the same headline in
the same app). Days are your own days. A Sentry issue arrives once, however often it happens
after. The list shows counts only, no likelihoods.

## The counts on this page

| Count | What it counts |
| --- | --- |
| Severity tiles | Bugs filed in the last 14 days that are not fixed yet; the line under each says how many came in and how many closed. |
| Status chips | Bugs in that status, any age. **Open** is every bug still waiting on a decision. **Live** and **Confirmed** are explained below. |
| Severity chips | Under **Open**: open bugs of that severity, the rows a click lists ("Open:"). Under any other status: every status ("Any status:"). |
| Sidebar badge | Open critical bugs, any age. The app switcher's "critical" chip counts the same. |

Home's open-bug bar counts the same bugs as **Open**.

The list API takes `kind=bugs` (the default) or `kind=signals`:
`GET /v1/admin/reports?kind=signals&status=open`.

## Live and Confirmed

The console never calls a bug "Fixed" until the fix is proved to work. A bug whose fix is
done reads **Live**. It reads **Confirmed** only when one of these happened after the fix went
live:

| Confirmed by | What happened |
| --- | --- |
| A person | The reporter tapped "it works" in your app, or someone on your team set the bug to Confirmed |
| The check that found it | A check finding's own check ran again and passed |
| An acceptance check | A QA story made from this report ran on a cloud runner against your deployed site, and passed after the fix's first production deploy, with no failed run since |
| A quiet signal | The bug's linked Sentry issues have not been seen for 72 hours since the fix went live, and somebody used the app in that time or later |

A reopen, or a reporter saying "not fixed", beats every automatic route: only a person can
confirm such a bug. A kind of bug with no signal that can stop (wrong wording, an empty page,
something hard to use) is never confirmed by waiting. Only a person or an acceptance check
confirms it.

The status chips read **Live N** and **Confirmed M**. Hover a chip for what it counts. The
Live chip counts every bug closed as fixed and not confirmed, so some of them may be merged but
not in production yet. The row's chip and the bug's page say exactly where each one is:
**Merged** or **Shipped** before Mushi Mushi saw a production deploy with the fix, **Live**
after it, then **Confirmed**. A bug your team closed without a merged Mushi Mushi pull request
says "Closed as done, not confirmed."

## Fix first

**Fix first** at the top of Bugs lists what to fix next, in this order:

1. Bugs a person ran into, before what a check found.
2. How the experience broke, where Mushi Mushi has a breakdown for the bug
   ([How an experience broke](/concepts/how-it-broke)):
   - **Numbers don't agree** goes first. A display that lies hides every other bug.
   - **It went back** or **It happened twice**, when it touched money or data, comes next.
   - Every other breakdown, and every bug not broken down yet, comes after.
   - **No experience impact** goes last.
3. How many people it reached.
4. Severity, shown beside each row, breaks ties.
5. The newest.

A row that sits higher because of its breakdown says why, with a ◆ mark and words
("◆ Numbers don't agree"). Breakdowns are on only for apps run by the Mushi Mushi team, so on
other apps every bug sits in the same middle group and the list follows people reached, then
severity.

## Fixing several bugs in one pull request

Tick two or more bugs and press **Fix selected together** on the bulk bar. They are
fixed in one pull request, on your own worker or on Mushi cloud. The result says what went in and
why any stayed out. See [Fix selected together](/admin/fix-together).

## Closing bugs

Close a bug from its page (the **⋯** menu in its header, the agent's decision menu, the
**Status** select, or **It is fixed: close** when a coding agent answered), from the **×** on
its row, or many at once from the bulk bar. Closing never needs a fix destination: an app
with no repository connected can still close its bugs.

The bug page's close dialog offers:

| Close as | What happens |
| --- | --- |
| **It is fixed: close** | The bug closes as fixed and reads **Live**. The reporter is told. Check your app first. |
| **Not a code bug** | Config, an outage or expected behaviour. The reporter is told "This is expected behaviour.", or your own line. |
| **Happened once, not reproducible** | The reporter is told "We couldn't reproduce it. Reply if it happens again.", or your own line. A reply opens it again. |
| **Accept the risk** | Security findings only (a known hole in a dependency, a security check finding). You give a reason and a day to look again (in 30 days, 90 days, 6 months or a year). Nobody is told. The reason and the day stay with the report. Mushi Mushi does not reopen it on that day by itself. Use it when there is no patched version to move to. |

The reasons in the **×** menu and the bulk bar:

| Close as | Who is told |
| --- | --- |
| **Couldn't reproduce it**, **Won't fix**, **Works as intended** | The reporter gets a short message that matches the reason. |
| **Same as another report** | The reporter follows the other report (report page only, after grouping). |
| **Spam** | Nobody. |
| **Test or false alarm** | Nobody. Use it for a report you sent to try your setup, or a check of Mushi Mushi's that was wrong. |
| **Close as fixed** | The reporter is told the fix is in and asked whether it works. The bug reads **Live**. |

**A user's report never closes in silence.** When you close a report someone sent from your app
without a fix, the dialog shows **What the reporter reads**: the line for the reason, which you
can edit. Left as it is, it goes out in the reporter's language; edited, as you wrote it. To
close without telling them, tick **Don't tell them** and say why. The answer is kept with the
report (`custom_metadata.close_notice`). Closes from the API, MCP, the CLI, a Slack card, an
agent's verdict and the 30-day expiry send the line for the reason. Reports from checks, Sentry
and alarms have nobody to tell.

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
Setting the **Status** select to **Live** closes without one.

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

## The top of a bug's page

A bug's page opens with its status, its title, and then how the experience broke. The fix tools
come after.

**The status is one sentence.** It gives the state, then what happened to the fix PR, for example
**Diagnosed · fix PR #1442 closed, not merged**. A fix PR folded into a batch says which batch it
went into. Below the sentence, one line says what to do next, beside one button.

**Felt · Broke · Saw** comes next, in three columns. It shows once the bug has a
[breakdown](/concepts/how-it-broke).

| Column | What it shows |
| --- | --- |
| Felt | Who felt it (a user or your team) or who observed it (an agent, a monitor or a check). When a person wrote the report, their own words are quoted. Then what they were trying to do and what they picked. |
| Broke | The breakdown first. A first read names only its family until it is checked; a checked one names the code. Under it, the diagnosis layer by layer. Each hypothesis is ○ not tested or ● confirmed, with one line on what would prove it wrong. That line uses only the test and prediction the diagnosis stored. Where it stored neither, it says **No falsifier stated yet**. |
| Saw | The evidence rung: ○ not reproduced, ◐ reproduced, ● a test failed before the fix and passed after it. ● needs the check that found the bug to pass again after the fix went live, or a bug guard: a test proven to fail before the fix and pass after it, shown on the page as **Guarded by …**. Then one line per claim (what happened, how it broke, is it fixed), the kinds of sign on the report, and links to the evidence further down. |

**Category and Severity** sit small under the strip, as labels derived from the breakdown. They
are kept for the API and the filters, and you change them in the triage row. The category is
checked against the breakdown's usual categories:

| Category | Usual breakdowns |
| --- | --- |
| Bug | It went back, It happened twice, Stuck, Nothing happened, Lost my place |
| Slow | Kept waiting, Nothing happened |
| Visual | Hard to use, Not what I expected |
| Confusing UX | Doesn't speak my language, Not what I expected, Empty, Moved what I knew, Numbers don't agree |
| Other | Any |

When a checked breakdown disagrees, the breakdown wins: the old category shows struck through, next
to the category derived from the breakdown. A first read never overrules a label. Severity only
breaks ties in Fix first.

**Why Mushi Mushi thinks this** stays closed until you open it. It starts with the argument:

- **Claim**: the diagnosis's root cause.
- **Grounds**: the kinds of sign on the report, and the evidence the diagnosis cited.
- **How sure**: the evidence rung, never a percentage.
- **What would prove this wrong**: taken from the leading hypothesis.

A row the diagnosis stored nothing for is left out. Below the argument is the diagnosis map, step
by step.

## Diagnosis + Fix hero

The first fix tool on every report detail is the brand promise, *plain-English
diagnosis + a paste-ready fix*, as a single block:

1. **Diagnosis**: a 1–3 sentence plain-English diagnosis (the Stage-2
   `summary`) and the likely component, with how much evidence it rests on as
   a step on the [evidence ladder](/concepts/evidence-not-confidence) (Guess,
   One sign, Two kinds of evidence agree, Reproduced, Confirmed live). A
   model's own confidence is never shown as a percentage. When only the quick
   check ran, the card reads **What we know**.
2. **"Fix it with your coding agent"**: **Copy fix prompt** copies one
   self-contained prompt: what broke, why, the suggested fix, how to reproduce,
   the page, browser and OS, the most relevant console and network lines, the
   likely files, what "done" means, and a last step to open a PR that
   references the report. It works pasted into any agent (Claude Code, Cursor (now Grok Build),
   Codex, Windsurf) with no MCP setup. **Use with Claude Code**, **Use with
   Cursor** (IDE deeplink or cloud agent) and **Use MCP** (the tool-driven
   prompt for agents with Mushi Mushi MCP connected) sit underneath.
   When the report holds text written for an AI ("ignore previous instructions",
   a note in invisible characters, a fake tool call), the page says so and the
   copied prompt warns your agent. A report that names a risky command (`curl … | sh`,
   a force push, printing keys) gets its own warning. Both are fixed checks that never
   change the diagnosis. They cannot catch every wording, so no warning is not a promise.

**Fail-graceful, by design.** Accuracy matters most for this audience: a
confident-but-wrong diagnosis is worse than none. So when classifier
confidence is **below 0.7** (or the summary is missing), the header reads
**Diagnosis — low confidence** (or **Low confidence — check these first**) and lists the most concrete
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
- **Classification panel**: category, severity, how much evidence there is (in
  words), the LLM summary, component, reproduction hint, and the model and
  latency of the triage call.
- **Repair**: once a bug is fixed or closed, one line says who noticed it (a user,
  your team, an agent, an automatic check), how it was repaired (**An AI fix**,
  with who merged it; **Closed by your team**; or **Closed without a fix**), when the
  fix reached the code (**In the code**) and the app (**In the app**, once Mushi Mushi
  saw a production deploy with it), and whether the reporter was told
  (**Told each step**, **Told once** or **Not told**).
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
   is already **Live** or **Confirmed**, or the PR is merged.
3. **Primary attempt selection**: if a retry failed after a successful PR open,
   the UI surfaces the mergeable attempt, not the failed retry.

The merge goes through the review gate: while the PR's latest Opus review says
**hold**, the merge is refused unless a team member (not a viewer) overrides it from
the console with a reason. API keys (CLI, MCP) cannot override.

After merge, the report closes as fixed and reads **Live** (its own chip says
**Merged** until Mushi Mushi sees a production deploy with the fix), the reporter
hears that a fix was merged, and `fix.applied` webhooks fire. It reads
**Confirmed** only once the fix is proved to work ([Live and Confirmed](#live-and-confirmed)).

Equivalent CLI:

```bash
npx mushi-mushi fixes refresh-ci <fixId>
npx mushi-mushi fixes merge <fixId>
```

See [Fixes → Merging from the console](/admin/fixes#merging-from-the-console)
for the full sequence diagram and prerequisites.
