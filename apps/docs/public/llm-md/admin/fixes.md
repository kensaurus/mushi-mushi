# Fixes

Source: https://kensaur.us/mushi-mushi/docs/admin/fixes

---
title: Fixes
description: Fixes is one queue for every fix. What needs you comes first, then what a coding agent is writing, then what merged in the last 30 days.
---

# Fixes

**Route:** `/fixes` (sidebar: **Fixes**)

Fixes is one queue for every fix. You read it top to bottom:

| Section | What is in it |
| ------- | ------------- |
| **Needs you** | A pull request to review, a fix that failed, a bug that needs your decision (a PR the review held is a decision), a bug Mushi Mushi has stopped trying to fix, or a serious bug nobody has decided about |
| **Working on it** | A coding agent is writing the fix |
| **Merged or live in 30 days** | Bugs whose Mushi fix merged or went live in the last 30 days, counted once per bug. A row that says **Merged** may not have reached your users yet. Home's "Fixes merged" and Billing count merged fix PRs instead. The page "What went live" and the Timeline count bugs closed as fixed however they were fixed ("Live, last 30 days"). None of these says a fix works: only a bug that reads **Confirmed** on Bugs is proved to work ([Live and Confirmed](/admin/reports#live-and-confirmed)) |

Each row is one bug. It shows the bug's status, one plain sentence and one main
button, and the proposed fix in up to three plain sentences, with **Show more** when
the summary is longer. The agent's raw notes sit behind **Show agent log**.

When the coding agent stopped to ask you something (an approved version, where a
test goes, whether a narrower scope is fine), the row reads **Your decision** and
offers **Answer and retry** next to **Not a code bug**, **It is fixed: close**
and **Send to my worker**. It shows the agent's question; type your answer (at
most 8,000 characters) and press **Retry with my answer**. The retry sends
your answer to the agent with its question, as your decision for this fix. It
never widens what the agent may touch. Only a console session can answer: a key
can ask for a fix, but cannot answer for a person.

When the agent stopped without a question, the row reads **Your call**. It
then offers **Retry**, and what you add is optional.

When a fix opened a pull request that is close but not right, press **Details** on its
row, then **Ask for changes** next to the PR link and write what to change (at most
8,000 characters).

On Mushi Mushi's own apps first, an agent adds your changes to the same pull request, on
its own branch. The pull request stays open. Choose who makes them: Cursor (now Grok Build), your
own worker, or Mushi Mushi's fixer (for a fix of one finding). On Cursor you also choose
who pays, starting with the account that paid for the fix. While the agent works,
the pull request cannot merge on its own. If the agent fails with no message, Mushi Mushi
tries once more on your **Fallback model** (Integrations, Cursor), if you set one.
If the changes are not made, the fix says **Needs you** and why, and the pull
request is still open. If its branch is gone or conflicts with the base branch,
Mushi Mushi says so, and you can start over.

On every other app, **Ask for changes** says it cannot add to the pull request yet. Nothing
is sent, and the pull request stays open.

**Start over**, a separate choice in the same dialog, closes the pull request instead. Write what
to change, then press **Close it and redo the fix**. Mushi Mushi closes the pull request and does
the fix again with your words, for the same findings: a fix of several findings stays one pull
request. It goes back to the worker that made it, or to
Mushi cloud if no worker of yours did; you can pick Mushi cloud instead. When it runs on Cursor, you choose who pays, starting with the account that paid for the fix. The
comment Mushi Mushi leaves on GitHub does not quote you. If the worker's Mushi CLI is
too old to pass your words to its agent, or a safety stop holds fixes, nothing
closes: the message says what to update, and the pull request stays open.

The **Needs you** count is the same number that Home and **Needs you** at the top of the menu show. Machine
guesses wait on **Trouble nobody reported** (`/signals`) and are not in Needs you. A bug
whose PR was closed without merging goes back to waiting for a fix. It joins Needs you, as
**Fix closed**, when Mushi Mushi has stopped trying: its two automatic tries are used up, or
three days passed since the close with no new one. A bug that waits in a worker's queue stays out.
**Serious bug** means: critical or high, a person reported it in the last
30 days, Mushi Mushi knows the likely cause, and nobody has started a fix or closed it.
Several reports of the same bug are one row.

Inside **Needs you**, pull requests to review and serious bugs come first, then failed
fixes, then decisions. Within each, the more severe bug comes first, and at the same severity a
report a person wrote (someone using your app, or your team) comes before one a check
or an agent filed; then the newest. A pull request that fixes several reports
together is one row, "N fixes in this PR", and the count counts it once.

### What holds fixes, and how they were supervised

When something holds or stops fixes for the app, the queue shows one row per cause above
the list: why ("Merged fixes broke things", "Fixes failed many times in a row", "Held by the
quality gate"), how many, since when, and one decision. A safety stop offers **Reset**, with
your reason; a fix held by the quality gate offers **Open the oldest**. Beside them,
**Pause …** turns on the one switch that stops that cause, and **Pause all fixes** stops new
fixes, coding agents and merges (AI calls and triage keep running). Owners and admins can
change them; everyone else sees the links and who can. See [Automatic safety stops](/admin/safety-stops).

A strip shows how the app's AI fixes were supervised over the last 30 days:
**Shipped before anyone read the diff (all fixes)** (shipped with nobody reading the diff first,
out of all shipped), **Shipped with no decision (all fixes)** (shipped in a batch or merged
outside, with no merge or fold decision recorded, out of all shipped). Both count every fix, held
or not; [Changes to read](/admin/sign-offs) counts held fixes only, and a read after they shipped.
Then **N decisions, by** (every merge, fold, rejection and close
in the window, by a person, an agent folding fixes, a Mushi Mushi rule, or outside Mushi Mushi;
the parts add up to N), **Broke something after merging**
(shipped fixes the regression watch flagged: CI failed on the merge, an error rose, or the bug
returned; the Experience goals page's "came back" counts only the same problem seen again), **Fixed by hand** (fixes a person made in their
own pull request) and **The same, by maker** (AI fixes against hand fixes). With fewer than 10
watched fixes on a side, the cell says "few" next to the count. A number Mushi Mushi could not
read says **Not checked yet**, never 0.

### The other tabs

| Tab | What it shows | Old address (still works) |
| --- | ------------- | ------------------------- |
| **Queue** | The list above | |
| **All attempts** | Every fix run, with filters | |
| **Pull requests** | Every fix branch and pull request, with CI | `/repo` |
| **Progress** | Every bug on its way to a merged fix, step by step | `/pipeline` |
| **Timeline** | Your app release by release | `/timeline` |

To-do (`/inbox`) is retired. Its link opens this queue. **Shipped past a hold** is the
top-level [Changes to read](/admin/sign-offs) page now; `?view=holds` links open it.

---

## All attempts

Multi-repo coordination rows appear when one report spans several repos.

Tiles above the list count **Attempts (30d)**, **Reports fixed**, **In flight**,
**PRs open** and, when any exist, **Spec warnings** and why auto-fix stopped.

The table has these columns (Pipeline and CI / Agent are hidden in the compact
layout):

| Column | What it is |
| ------ | ---------- |
| **Status** | Where the attempt is, for example queued, running, completed or failed |
| **Report** | The bug the fix is for |
| **Pipeline** | The fix's stages, from dispatch to PR |
| **CI / Agent** | The PR's CI result and the agent that wrote it (a ◆ chip on Cursor Cloud rows links to the run in Cursor) |
| **Started** | When the run started |

Click a row to expand it: branch, token use, CI sync, the PDCA timeline, the
agent's rationale, the files changed, spec-validation warnings and, for Cursor
Cloud runs, the artifact gallery. The Opus review shows in the merge dialog. Coordination rows expand to the
per-repo child attempts grouped underneath.

---

## Live status

While a dispatch runs, the console follows it over a server-sent event stream
(`GET /v1/admin/fixes/dispatch/:id/stream`) and falls back to polling if the stream
drops. The stream carries run status events (started, status, completed, failed) in
the AG-UI envelope format. The server JSON-encodes every payload
([CVE-2026-29085](https://github.com/advisories/GHSA-p6xx-57qc-3wxr)) so an untrusted
string can't inject extra event frames.

---

## Spec-validation warnings

When the fix-worker runs `validateAgainstSpec()` before opening a PR and finds
soft issues — e.g. the diff doesn't touch any file that references the contract's
required DB table — the warnings land in `fix_attempts.spec_validation_warnings`
and appear under **Spec validation warnings** when you expand the fix row, and in
the **Spec warnings** tile above the list.

Hard errors (removing a json_path field the contract asserts on) abort the run
before the PR opens.

---

## Cursor Cloud Agent runs

When `agent = cursor_cloud`, the fix row shows two additional UI elements:

- **Cursor badge**: a ◆ `bc-…` chip that links to the agent run in Cursor's web interface.
- **Artifact gallery**: screenshots, videos and log files the agent produced during the run, fetched after the run ends.

The artifact gallery is visible in the expanded fix detail when artifacts are present.

### Notes-only pull requests

A cloud agent (Cursor or the GitHub Copilot agent) that cannot find the cause
is told to finish without a pull request. If it opens one anyway, Mushi Mushi reads
the PR's changed files before trusting it. A PR whose changes are only notes
is not a fix. Notes are a `NEEDS_INVESTIGATION` file, a new markdown file, or
TODO comments. Editing an existing doc page counts as a real change, and so
does any `.txt` file such as `requirements.txt`.

The GitHub Copilot agent opens its draft PR before it pushes anything. So
while an agent is still working, a PR with no files or only notes is attached
to the fix but not judged yet. The report does not move and nobody is
notified. The PR is judged on the files the agent left once the agent
finishes. An empty PR from a finished agent also needs investigation.

When the PR is not a fix:

- the fix row is marked **needs investigation** (`failure_category:
  validation_rejected`) and keeps the PR link so you can read the notes and
  close the PR;
- the report keeps its status instead of moving to **Fixing**;
- your team gets the usual "fix failed" notification.

Mushi Mushi reads the files with the project's GitHub token. If it cannot read them
while the agent is still working (GitHub errors, rate limits, a missing
token), the PR waits like an empty one and is read again when the agent
finishes. If the files still cannot be read after the agent has finished, the
PR is trusted and the fix timeline says the contents were not checked.

## Dispatching a fix

You can dispatch a fix from three places:

1. **Report detail** → "Dispatch fix" button (single-repo or auto multi-repo).
   A report with no stack trace, source file or failed request (most web
   vitals and native crashes) leads with "Not a code bug" instead, and the
   button reads "Dispatch anyway": a fix agent usually has nothing to change.
2. **Bugs list** → the **Dispatch fix →** button on a row, which first shows a
   preflight of what is needed.
3. **MCP / A2A / CLI**: `dispatch_fix` tool (`agent=cursor_cloud`), `POST /v1/a2a/tasks`, or `mushi fix <reportId> --agent cursor_cloud`.

All paths produce the same `fix_dispatch_jobs` row and emit the same
`fix.dispatched` webhook to subscribed plugins.

When a project has more than one linked repo, pick the repo the PR opens
against: the **Repo** select beside "Dispatch fix" (it starts on the primary
repo), `targetRepoId` on `dispatch_fix` and `POST /v1/admin/fixes/dispatch`, or
`mushi fix <reportId> --repo <repoId|owner/name>`. Without it, the fix goes to
the primary repo; another project's repo id is refused with
`400 TARGET_REPO_NOT_IN_PROJECT`.

### Who pays

When the fix runs on Cursor, **Start a fix**, **Answer and retry** and
**Retry** ask who pays. The default is **Mushi picks**: saved accounts with the
same priority take turns, and one that fails its check is skipped. Or choose an
account yourself. The list shows only accounts that can pay for this fix: the
key works, it is under its usage cap, and it can reach the repository. An app
with a Cursor key under Integrations also lists **This app's Cursor connection**;
when it paid for a fix, a follow-up starts on it.

Only the account you choose is billed. If it runs out, the fix stops and asks
you; Mushi Mushi never moves it to another account by itself.

The fix's row names the account that paid. The pull request names it too, on
private repositories only. Choosing an account needs the console: a project API
key that sends `cursorKeyId` gets `403 CONSOLE_ONLY`.

---

## Webhooks

| Event | When |
| ----- | ---- |
| `fix.requested` | Immediately after a fix dispatch is requested (pre-agent launch) |
| `fix.dispatched` | Immediately after the dispatch row is created and agent has started |
| `fix.proposed` | Orchestrator opens a draft PR (Cursor or standard agent) |
| `fix.applied` | Fix completed and PR is merged |
| `fix.failed` | Orchestrator exhausted retries |

Configure webhook endpoints by installing a webhook plugin with `POST /v1/admin/plugins` (the console's
Plugins page is retired). Each delivery is logged with its status, latency and the
start of the response.

---

## CI feedback on open PRs

When a fix-worker or Cursor agent opens a draft PR, GitHub Actions runs on the branch.
The fix detail card shows a **CI badge** with the latest check-run conclusion
(`success`, `failure`, `pending`, etc.).

| Control | What it does |
| ------- | ------------ |
| **Refresh CI status** | Calls `POST /v1/admin/fixes/:id/refresh-ci` → `ci-sync` edge function. Use when webhooks dropped or the badge is stale. |
| **View GitHub Actions log →** | Deep link to the check run on GitHub. |

A background `mushi-ci-sync-10m` pg_cron also refreshes completed attempts every
10 minutes, but on-demand refresh closes the loop immediately after you push a fix
to the PR branch.

From the CLI:

```bash
npx mushi-mushi fixes refresh-ci <fixId>
```

---

## Merging from the console

After CI passes (or you've reviewed manually), merge the draft PR without leaving
Mushi Mushi. This is **user-confirmed**: Mushi Mushi merges only what you merge or queue,
or what passes [verified merge](/admin/verified-merge) or **Decide for me** when you turned one of them on.

### Where merge appears

- **Report detail** → fix card → **Merge PR** (confirm popover)
- **Fixes list** → completed row with open PR. The **Opus: merge** filter
  (`/fixes?status=review_merge`) lists only the open PRs whose latest Opus
  review said merge; select them and use the bulk **Merge** action
  (see [Merge when ready](#merge-when-ready)).
- **Pipeline flow** on the report detail page

The UI picks the **primary fix attempt** — if a later retry failed but an earlier
attempt still has an open PR, the merge button targets the mergeable attempt, not
the failed retry.

### Merge flow

```mermaid
sequenceDiagram
  participant You
  participant Console
  participant API
  participant GitHub
  participant DB

  You->>Console: Confirm squash merge
  Console->>API: POST /v1/admin/fixes/:id/merge
  API->>GitHub: markPullRequestReadyForReview (if draft)
  API->>GitHub: PUT /pulls/:n/merge
  API->>DB: merged_at, report → fixed (reads Live)
  API->>DB: reporter notification + fix.applied webhooks
  Console-->>You: Report reads Live
```

**Draft PRs:** fix-worker opens PRs as drafts. The PR is marked ready (GitHub's
GraphQL `markPullRequestReadyForReview`, the same as `gh pr ready`) only when the
Opus review says merge on its head. If your repo skips CI on drafts, CI then runs only
on an approved commit; otherwise it already ran on the draft. A
console merge of a PR that is still a draft marks it ready first.
A draft from a local worker (or another agent Mushi Mushi did not start) is marked
ready only when an owner or admin turns on **Ready worker drafts** in the merge
queue on the Fixes page; otherwise it stays a draft until you mark it ready on
GitHub. "Decide for me" and release trains never mark a draft ready themselves.
"Decide for me" also never closes a high-risk fix, or one whose risk it cannot tell, because the AI
review held it: it stays open until you read it. On [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator),
a low-risk fix the review holds goes back to a coding agent for up to two tries before it is closed.

**What counts as high risk:** Mushi Mushi reads three things, and any one is enough. The files a fix
changes (the database, sign-in, permissions, payments, tax and accounting, dependencies, CI, server
functions). The lines it changes. And what the bug's report and diagnosis are about: money, tax and
payroll, or who may see or change whose data. The AI review can raise the risk, never lower it.

**Only the owner merges:** turn this on per app, in the merge queue on the Fixes page. Mushi Mushi
then merges nothing there: not the queue, a release train, "Decide for me" or an AI agent's account.
An owner merges from the fix, after a fresh check that it is them. It does not change who can merge
on GitHub itself; use a branch protection rule for that. An owner or admin can turn it on. Only an
owner can turn it off.

**Review gate:** while the PR's latest Opus review says **hold**, the merge is
refused unless an owner or admin overrides it in the console with a reason.
API keys (CLI, MCP) and a browser driven by automation cannot override.

On the bug's page, a fix the review held or asked to change shows **Merge
anyway** beside the disabled Merge. Write one line saying why; Mushi Mushi
keeps it with the merge. A change in a high-risk area first opens its diff on
the page and says why: Merge anyway turns on once you have read it for a
minute, or reviewed it on GitHub. The page has one **Ask for changes**: it
starts from the review's findings, which you can edit, and it says so when the
automatic review changes have used up their rounds.

**Merge methods:** squash (default), merge commit, or rebase — chosen in the confirm
popover.

**Already merged:** if GitHub shows merged but the webhook was missed, merge is
idempotent — `finalizeFixMerge()` backfills `merged_at` and report status.

From the CLI (a key with `fixes:merge`). The CLI only asks: a person approves
the merge under [Waiting for your OK](/admin/approvals), and every check runs
again on the PR's latest commit:

```bash
npx mushi-mushi fixes merge <fixId>
npx mushi-mushi fixes merge <fixId> --method squash
```

### Merge when ready

The bulk **Merge** action queues the selected PRs by default (ADR 0041). Most
repos require a branch to be up to date before it merges, so merging one PR
leaves the others in that repo behind; the queue does the clicks for you:

1. One PR per repo at a time. A branch that is behind gets GitHub's
   **Update branch**; then the queue waits for CI on the new commit.
2. It merges only when the Opus review of that exact commit says **merge**
   (the update is a new commit, so Opus reviews it again first) and CI is
   green. A hold or fix-first stops the PR until you decide.
3. A merge conflict goes to a Cursor agent on the PR's branch, with your
   review follow-up key and model, only while
   [review follow-ups](/concepts/agent-pr-review#when-the-review-says-fix-first) are on, at most twice per PR.
4. Each merge closes the report as fixed (it reads **Live**) and tells the
   reporter, as a console merge does.

The **Merge when ready** panel on `/fixes` shows each queued PR, what it is
waiting for, and why one is held (red CI, an Opus "fix first" or "hold", no review). **Remove** takes a PR out
after you confirm; the PR stays open on GitHub. **Undo** in the message that follows puts it back within 15
minutes. Both are in the audit log. A PR closed or merged on GitHub leaves the queue on its own, so the
queue and its "next train leaves" line count only PRs that can still merge. You can leave
the page; the queue runs every 5 minutes.

#### Release trains

By default (ADR 0044) approved PRs do not merge one by one. Each merge to
your main branch is a deploy and, for a mobile app, an OTA update, so the
queue batches them into a **release train**:

1. Once every 6 hours, or as soon as 15 PRs are approved, Mushi Mushi merges a
   repo's approved PRs into one `mushi/train/…` branch and opens one train
   PR that lists them. A PR that conflicts waits for the next train.
2. CI runs once, on the train. When it is green, Mushi Mushi checks each PR's
   Opus review again and merges the train PR with a merge commit. GitHub
   marks every PR in it merged, and each report closes as fixed and reads **Live**.
3. When the train's CI fails, Mushi Mushi retries its first half and holds back
   the rest, until it finds the PR that breaks CI. That PR is held, with the
   failing checks named.
4. Fixes for known vulnerabilities and critical bugs skip the wait and merge
   on their own.

In the **Merge when ready** panel, **Release** switches between **Batch**
(trains) and **Each PR**, and the menu sets how often a train leaves. Each
repo shows its train on the way, or when the next one leaves.

If your repo requires a linear history (or has merge commits turned off),
Mushi Mushi squash-merges the train instead, then closes each PR in it as shipped
and closes its report as fixed (**Live**).

**Merge now** (in the same dialog) tries each PR once. The PRs that did not
merge stay listed above the table with GitHub's reason and a
**Merge them when ready** button.

#### Fixes you fold into a batch yourself

You can also fold fix PRs into your own batch PR and close them. Put a
`Mushi report: <id>` line in the batch PR's description for each report, or
comment `Folded into #<batch>` on each fix PR you close. When the batch
merges, Mushi Mushi finds each fix's lines in the merged code and closes the
report as fixed (**Live**). **Refresh from GitHub** on the fix checks it now.

If you changed a fix while folding it, Mushi Mushi may not recognise it.
Its row says **PR #N closed without merging. Shipped in another PR? Link
it**, and the bug's page shows the same form, whatever the bug's status
(even one you already closed as fixed). Enter the batch PR's number under
**Shipped in PR #** and press **Link**. Mushi Mushi records it only when that
PR is merged and names the fix. The row and the bug's page then say
**Shipped in PR #N**, linked to that PR.

#### When a merge does not close the report

A merge closes a report only when the fix is in the code that merged. The
report stays open when:

- the description names it under a heading such as **Taken out**, **Left out**
  or **Not in this pull request**, or no longer names it;
- its commits name other reports and none names this one;
- a later commit in the same pull request took the fix back out;
- less than 60% of the fix's lines are in the final diff, or its files are not.

The bug's page then says why, for example **#71 merged, but a later commit in
it took this fix back out. The report stays open.** On [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator),
the next pull request with its `Mushi report: <id>` line becomes the fix. If the fix did ship in
another form, press **It is fixed: close** beside that line and say how. The
same button is there when a batch merged without the lines of a fix folded into it.

#### Quality gate and rollback

Every fix names who made it: **Made by Cursor · composer-2.5 · lane
my-app** in the fix's details, and a `Mushi-Model` line in the commits a
local worker makes (ADR 0102). Mushi Mushi records the model the lane ran when
it took the report, so a lane that changes model later does not rewrite
history.

Before Mushi Mushi merges an agent's PR on its own (**Decide for me**, a
verified merge, the merge queue or a release train), the quality gate checks
its latest commit and gives one verdict:

| Verdict | When | What happens |
| ------- | ---- | ------------ |
| **Ship** | Nothing it checked got worse, and the model may ship this kind of change. | Queued as before. |
| **Held** | A screen's score dropped, a design rule broke (a hex colour instead of a token, a removed focus outline or screen-reader name, a word your app bans), a first-time user test stalled, the AI review said do not merge, or the PR title says nothing ("fix: fix the reported bug"). | Not merged and not closed. Push a better commit (or rename the PR), or approve it. |
| **Needs you** | It is high risk: it changes the database, CI, dependencies, sign-in, payments, tax rules or agent instructions, or its bug is about one of those or about whose data people can see; or it changes screens or copy and your app does not let its model ship those on its own; or nothing checked its screens; or its model lost trust on its record. | Not merged on its own until you press **Approve this commit**, or merge it yourself. |

Checks Mushi Mushi could not run (no screen score yet, no user test) are
listed as **Not checked** with every verdict; they never count as a pass. A
screen change that neither a screen score nor a user test checked is
**Needs you**.

##### A fix's screens, before and after

When a fix changes screens or copy, a worker of your app scores them on the
fix's own branch (ADR 0112). It serves the commit the fix started from and the
fix's latest commit, one after the other, in its sandbox with no secrets, using
the command you set under **Quality gate → Change → Fix screens** (for example
`npm run dev -- --port {port}`). It takes the same pages from both: your start
page, the pages the fix changes, then your most visited pages, 8 at most. If the
repository also holds an Expo phone app, that app's own screens are left out, and
the check says how many. That needs a Next.js web app and a serve command that
names its folder (`npm --prefix web run dev`) when it is not at the root; in doubt
nothing is left out. A fix that changes the phone app is then not passed on
its web pages alone.

- A page that looks the same on both sides is not compared.
- A changed page **holds** the fix when its score fell by your hold line
  (2 points by default) on two looks at each side. A single look can move by
  half a point, sometimes 3, with no code change, so one look never holds a
  fix.
- A page that loaded before the fix and does not load with it holds the fix. So
  does an address that now shows your not-found page, and a page that finished
  loading twice before and never does after. A large block that pulses for ever as
  decoration looks the same as a placeholder, so a fix that adds one is held too.
- Every page is opened once before the first picture, then loaded twice on each
  side. What is measured without a score (a missing button, a new error, sideways
  scroll, an accessibility problem) counts only when both loads before and both
  loads after agree.
- A page that looks different, but was still loading after 15 seconds, changed
  from one load to the next, or failed its second load, **could not be
  compared**. That is neither worse nor fine. The check names the page and the
  reason: run it again, or look at the two pictures.
- An address your web app does not have, before or after, is named as that. There
  is nothing to compare.
- A page Mushi Mushi could not compare (it needs a sign-in, it did not load
  without your secrets, or it has no "before") is **Not checked**, and a
  person looks.

The fix's row says it in one line, such as **Screens: 7 → 5 on /settings
(held)**. Its details show how many pages were compared, why the rest were
not, and the noise: "4 of 6 pages compared · 2 need a sign-in · noise ±0.5,
held at a drop of 2".

Captures run signed out. To check pages behind a sign-in, press **Score this
fix's screens** on the fix (an owner or admin; it signs in with one of your
test accounts, on your own computer, within 2 hours), or let automatic
captures sign in under **Fix screens → Let them sign in**: an owner gives a
reason and a length (7 to 30 days). The reason goes to the audit log, and
**Revoke** stops it at once. Only your app's test accounts are used, never a
real user's, and only on your app's own worker.

Without a serve command nothing is captured, and the fix says which setting
to fill. A worker takes these captures only with its sandbox on.

A model loses your app's trust when two of its fixes were reverted, or when
three or more of its fixes (30% or more) were held or reverted, in the last 30
days. Until its record improves, a person looks at every fix it makes. The
panel lists each model's record.

The gate has three modes: **Block** (the default), **Warn** (shows each
verdict but stops nothing) and **Off**. Changing the mode asks why; the reason
goes to the audit log.

Next to **Decide for me**, **Quality gate → Change** sets which models may ship
screen changes without you (by default `claude-opus-*`, `claude-fable-*`,
`grok-4.7-*` and `gpt-6*`), how big a score drop holds a fix, whether a screen
change needs a score, and an optional deploy workflow.

To undo something that shipped:

- **Revert this fix** (a merged fix's details) opens a pull request that puts
  the fix's files back as they were before it merged. It refuses when a later
  commit touched the same files, and says which.
- **Roll back** (under **Released in the last day**) opens one revert pull
  request for the whole release. If you set a deploy workflow (a
  `workflow_dispatch` workflow such as `.github/workflows/deploy.yml`), it also
  runs it on a `mushi/rollback-…` branch at the commit before the release, so
  the old version goes live at once.

Both show every step they ran, what failed and why. Mushi Mushi never merges a
revert on its own.

A rolled-back release **freezes** its repository: no release train opens and
no agent's fix merges there until the revert pull request merges. The panel
shows **Frozen** with the reason; an owner or admin can **Lift** it with a
reason (audited).

With **Decide for me** off, the panel says **Paused**: Mushi Mushi queues and
closes nothing on its own, and only fixes a person queues can merge.

Turning **Decide for me** on asks why (5 to 300 characters); turning it off
takes a reason if you give one. The reason goes into the audit log, and the
panel says when it changed last, who changed it and why: "Paused 5 Dec 14:43 by
Alex Kim: pause auto-merge during the audit." When the person has no name
on file, it shows a masked address, or leaves "by" out.

#### Mushi check on every pull request

The quality gate above judges Mushi Mushi's own fixes. **Mushi check on pull
requests** (its switch is on **Pull requests**, above the open pull requests; All attempts
shows its mode with a link there) runs the same screen and design checks on
**every** pull request of the app's repositories: yours, a teammate's, a
release batch an agent wrote. It shows on GitHub as a check named
**Mushi check** and on each row of **Pull requests**. It runs on Mushi Mushi's
side, so it costs no GitHub Actions minutes.

It checks:

- **Screens:** a worker of the app serves the pull request's base and its
  head, captures the same pages and scores both. A page holds when it stopped
  loading, scrolls sideways, shows new console errors or more accessibility
  problems, or lost a button or link, whatever its score. A link with new
  words on the same address counts as renamed: the check names it and does not
  hold. A renamed button still holds. On scores, a page holds only
  when it fell 2 points or more **and** more than its score usually varies
  (each side's score is the middle of its judgments); a fall inside that
  variation reads **Not conclusive**, never OK. A page that fell below the
  app's floor holds too: 6 of 10 for apps added from 5 December 2026, none for apps that existed before
  (set it next to the switch).
  **See the screens** opens each page before and after, and says why a page got
  worse. It is on the row when a person should look, and beside each of the last
  pull requests checked, merged ones included.
- **Design rules:** the same rules as the quality gate. Findings of this item and the
  next two are shown as a **Note**: counted, never a hold, until these rules have proved
  right often enough.
- **Easy to understand:** the same sentence twice in one screen, a raw id
  (a key, a hash, an API path) outside a developer-details disclosure, two
  words for one status, a framed box inside another.
- **Destructive actions:** a delete or remove selection that starts ticked, a
  destroy button with no confirm, and code that builds `DROP` statements to run
  on a database (a database can serve several apps).
- **CI and workflows:** any change to `.github/workflows`, `.github/actions`,
  CODEOWNERS, Dependabot or git hooks waits for a person, whoever
  opened the pull request. Mushi Mushi never merges one on its own. A change that only
  moves actions pinned by commit to a newer minor version is a note.
- **Content facts:** a changed price, percentage, date, opening hours,
  duration or limit in the copy, any change to legal, terms, privacy or tax
  text, and any changed number in plan or pricing configuration. The check
  lists each fact before and after, side by side, for you to confirm. A "last
  updated" date moved to the day of the latest commit passes, and so does copy
  that goes because its whole file or panel is deleted: both are still listed.
  A legal or plan file deleted whole still holds.
- **Folded fixes:** a pull request that lists `Mushi report: <id>` lines waits
  while a folded fix's latest AI review said hold or fix first, until a person
  decides it in Mushi Mushi: the check links to the fix under Fixes, **Shipped
  past a hold**, where you choose **I read it: fine** or **Needs a fix**. Only a
  signed-in person in the console decides; an API key, MCP or an agent's
  browser cannot. A line `Resolved <first 8 characters of the id>: <what changed>`
  in the description still helps the person decide, but it does not clear the
  hold. The decision counts for the fix's current commit: a new commit needs a
  new decision. A folded fix that touches a high-risk area (the database, CI,
  dependencies, sign-in, payments, server functions and the like) also waits
  until a person has read its diff, here or on GitHub. A folded fix the quality
  gate held, or asked a person about, waits until an owner approves it.
- **Migrations:** SQL a pull request adds to a migration that drops a policy, a
  column or a table, takes a permission away, turns row level security off, adds
  a required column with no default or changes a column type. If a statement is
  safe, write `-- mushi:allow <rule> <why>` above it. A missing lock timeout and
  a plain index build are notes. A `DO` block and the text it runs with `EXECUTE`
  are read like the rest of the file. So is the body of a function when the same
  file makes it and calls it; a function the file only makes is not run, so its
  body is not read. A risky statement whose table is only known when it runs
  reads **Not checked**, with its line. So does a call of a function whose body
  the check can't read, and a file it could not read to the end.
- **Tests:** on a pull request a Mushi Mushi fix opened, a deleted test file, a
  skipped test, more assertions removed than added, or a snapshot changed with
  no code change. On anyone else's pull request these are notes.

Each pull request reads **OK**, **Needs you** (held, with the reason and every
problem by file and line), **Not checked** (and why, for example no worker
serves branches yet) or **Running**. A pull request from a fork gets every
rule except screens: Mushi Mushi never runs a stranger's code on your worker.

The switch has three settings, and a change asks why (audited):

- **Block:** a held or unchecked commit cannot merge from the console, and on
  GitHub wherever **Mushi check** is a required check. An owner or admin can
  **Override…** one commit with a reason; the reason is kept in the audit log
  and shown on GitHub. A new commit is checked again. On
  [the operator's own apps](/admin/safety-stops#features-that-stay-with-the-operator), the override carries to a new commit
  only when every line the check flagged is exactly the same as before (a
  rebase or a refresh from main); the check then says "Carried from" and the
  earlier commit. Any changed line, or a screen, CI or folded-fix hold, waits
  for a person again.
- **Report only:** every pull request is checked and shown; nothing waits,
  except a Mushi fix the AI review held: until a person decides it, the check
  fails on GitHub in this mode too. That hold is Mushi Mushi's own person check
  on its fixes, not your pull request policy.
- **Off** (the default).

The safe order: turn on **Report only**, wait for the check to show on one real pull
request, then make **Mushi check** a required check in the repository's ruleset (Report only
never fails it, so nothing waits on a verdict yet). Switch to **Block** once the check has shown on
10 pull requests in a row and none of its holds was wrong.

A pull request that was open before you turned it on shows **Check this pull
request now**. The panel lists what the check still needs, with the place to
fix each: the Mushi GitHub App's **Checks: Read and write** permission, adding
**Mushi check** to the repository's required checks, a serve command, a worker
that serves branches (`mushi work` 0.46.0 or newer, with the sandbox). A
missing serve command is one setup step for the app, not a problem of each
pull request: the check says **Screens: not compared (no serve command set)**,
says what to set up and links to it, and the pull request does not wait for it.

A pull request that changes who may read or write a table (a grant, a revoke,
a policy or row level security) also has a **Policies** item. It names the
rules on *other* tables that read what changed, and holds until a person has
looked. It reads them from your app's last security scan. With no scan from the
last 14 days the check says so and links to **Is it safe to ship?**, where you start one;
the pull request does not wait for it.

If a statement names its table only when it runs, or an SQL file could not be
read to the end, the item says **Not checked** with the line or the file, and a
person looks. The same goes for a role that skips row level security, a role
given to visitors or signed-in people, and more than `USAGE` on a schema or a
sequence for `anon` or `PUBLIC`: the Security scan does not cover those. When a policy is created only if none of that name exists, the
item says that too: a policy already there under that name stays as it is.

### Prerequisites

| Requirement | Why |
| ----------- | --- |
| Fix status `completed` | Agent finished and opened a PR |
| Open PR (`pr_url`, `pr_number`) | Nothing to merge otherwise |
| GitHub connected | App installation or PAT with merge permission |
| CI green (recommended) | Merge popover warns on failing checks; you can override |

---

## See also

- [Verified merge](/admin/verified-merge): the gates an agent's PR passes before Mushi Mushi merges it on its own.
- [Concepts → Fix drafts & PRs](/concepts/fix-orchestrator): how auto-fix works internally.
- [Concepts → Multi-repo coordinated fixes](/concepts/multi-repo-fixes): coordinated multi-repo runs.
- [Connecting your orchestrator](/concepts/orchestrator-interop): dispatch via MCP, A2A, or REST.
