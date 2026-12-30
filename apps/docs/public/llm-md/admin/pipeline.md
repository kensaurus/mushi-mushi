# Fix progress

Source: https://kensaur.us/mushi-mushi/docs/admin/pipeline

---
title: Fix progress
description: The Fix progress page in the Mushi Mushi console shows every bug from report to deploy, where it is stuck and why, with one-click fixes.
---

# Fix progress

**Route:** `/fixes?view=pipeline` (the **Progress** tab of **Fixes**; the old `/pipeline` address opens it)

In Mushi Mushi, every bug moves from a report to a fix PR, an Opus review, CI, a release train, a merge and a deploy. This page shows how many items are in each step now, which are stuck, and why. **This app** follows the app you have open. **All apps** reads every project you can see.

## Stages

| Stage | What is in it |
| --- | --- |
| **Reported** | Reports not triaged yet (stuck after an hour, or when triage failed), and reports the API refused at intake. |
| **Diagnosed** | Open bugs past diagnosis with no fix running: "bugs wait for a fix". Stuck after 3 days. Machine guesses stay on **Trouble nobody reported**. |
| **Fix being written** | Apps whose auto-fix cannot start, agents writing a fix, agents that failed without a PR, and drafts whose tests never ran. These are fix attempts, not open PRs. |
| **In review** | PRs waiting for the Opus review, and PRs Opus held or sent back ("fix first"). |
| **Tests** | PRs whose own CI is red, never ran, is still running, or stopped on the test machine. |
| **Waiting to merge** | Approved, green PRs in the merge queue, merging in a batch, held, or waiting on a conflict agent. |
| **Merged** | Fixes merged in the last 7 days and not seen live yet. Stuck after a day: the group says whether no deploy ran since the merge, or one ran but none is confirmed to contain the fix, and links to the next step. |
| **Deployed** | Merged fixes that a production deploy contains. When an app's deploys never name their commit, the first deploy after the merge counts. |

Each stage shows its count, how many are stuck, and how long the oldest item has been in it. The time is counted from when the item entered the stage, not from the last time a worker touched it. Click a stage to see only its groups.

A PR whose own CI is red counts under **CI**, even when it is in the merge queue. A red PR in a release train only makes the train fail. A test machine stop is not a code failure, and a skipped check is not a pass.

## Who opens fixes

One row per app: who opened fixes in the last 7 days (the server, your local `mushi work` lanes, both, or nobody), the server's agent keys, dispatches in 24 hours and last dispatch, and the local lanes' runs, how many are running and the last run. The **Fix being written** stage counts apps by who opened a fix in the last 24 hours.

The server opens fixes on its own only through spend-down, with an active Cursor (now Grok Build) key that has spend-down on. When an app has auto-fix on but no such key, or nobody (the server or a local worker) started a fix in 48 hours, the app is red here and in a stuck group in **Fix being written** that links to the switch on the Spend credits page.

Local lanes are read from the workers you registered (see [Workers](#workers) below), not guessed from past runs. An app with auto-fix on and no agent key is not red while one of its lanes is online and taking new reports.

## What's stuck

One row per reason, in plain words, with its count, its longest wait and its button. Open a row to see each PR with its report, how long it has waited, the failing checks, the Opus verdict and its findings, and the merge queue's last message. When a setting holds it (review follow-ups off), the row links to it. When one fix clears several reasons, the open row has one button for all of them.

| Action | What it does |
| --- | --- |
| **Send to CI repair** | Sends the PR to an agent that makes its CI green without weakening tests: Mushi Mushi's cloud agent when review follow-ups can run (they need a Cursor key on your team), otherwise your local `mushi work --followups` lanes on their next run. Says why when neither can. |
| **Send to follow-up** | The same for an Opus "fix first": an agent fixes the review's findings on the PR's branch. |
| **Re-run CI** | Re-runs the failed CI jobs on the PR's latest commit. |
| **Re-run review** | Asks Opus to review the PR again. |
| **Update branch** | GitHub merges the base branch into the PR. |
| **New conflict agent** | Hands a conflicted PR back to the merge queue, at most 2 agents per PR. Conflict agents are cloud agents: without one, the PR needs a person to resolve the conflict on GitHub, and the page says so with the PR link. |
| **Mark ready** | Takes a draft out of draft. Repos that skip CI on drafts then run their checks. |
| **Queue to merge** | Puts an approved, green PR in the merge queue. |
| **Remove from queue** / **Close PR** | Takes it out of the queue, or closes it without merging. The reason is kept as a team note on the report. Close PR can also post it on the pull request: tick "Also post the reason on the pull request" (off unless ticked; anyone who can see the repository reads it). |
| **Not a code bug** | Closes the report with a reason and tells its reporter. Nothing runs on it again unless someone reopens it. Offered on groups of reports, such as agents that failed without a PR. |
| **Requeue** | Puts a report back at the front of the local lane that ran it, when that lane's machine stopped the run (not the code). Mushi Mushi does this once on its own; after that the report waits here for you. It never counts against the report. |

Every action asks first, works on one PR or the whole group, shows each PR's result, and then the page reads again.

In **All apps**, an open group lists its items in one block per app: the app with the item that has waited longest comes first, its header shows how many of the group's items are in that app and how long the oldest has waited, and **Open →** switches to that app's own Pipeline at the same group. With one app, or in **This app**, the list stays flat.

The status line at the top names the group to start with, and in **All apps** the apps it is in. Its button is that group's first fix the server would take. When nothing is stuck but nothing opens fixes either, the button opens the **Workers** tab.

## Release trains

One row per repository with the trains of the last 7 days: green merged, red failed, blue on the way. Click a square for that train's detail. The checks that failed the trains most often are listed under the row. **Run merge queue now** checks the queue at once and says whether a train left, and if not, when the next one may leave or why it waits.

## Intake and deploys

Each app shows the reports the API refused (HTTP 400) in the last 7 days, with the first failing field and its check (`fingerprintHash:invalid_string`) and the SDK package that sent them. Requests that name no Mushi SDK, such as your own API tests, are not counted. They also form a red group in **Reported**. An app with none reads **0 rejected since** the day counting began; before anything was ever counted it reads **not recorded yet**, never 0. Each app also shows its last recorded deploy.

## Workers

The **Workers** tab shows your local workers: machines that run `mushi work --daemon` and fix reports with a coding agent on that machine. It replaces `lanectl status` and the queue text files. Set one up with [`mushi worker install`](/sdks/cli#mushi-worker).

| Part | What it shows |
| --- | --- |
| **Machines** | Each registered machine: online or offline, its last heartbeat, what it is doing now (working, idle, waiting for memory, for the GitHub quota, for the Cursor sign-in, or for a free agent space), its load, the Cursor account check and the `gh` sign-in as they last answered, which lane holds each agent space and in which stage, and its guards: how many agents may run at once, the free-memory floor and the GitHub API floor. The machine's owner changes the guards or revokes it. |
| **Lanes** | One app on one machine, listed under its machine. Each card leads with the model the lane actually runs and the usage it spends (for example `grok-4.7-xhigh · Cursor pool`, `claude-opus-5-5-medium · Other models pool`, or `Claude plan` for Claude Code); the lane's name comes second, so a name like `-opus` never stands in for the model. Then its mode, how many it runs at once, paused or not, its stop date, and drain (finish what runs, take nothing new). A fix lane also has **Takes**: every severity, medium and worse, high and worse, critical only, or **Queue only (nothing new)**. An audit lane also has a second model that may only veto a finding. |
| **Queue** | Reports the lane takes first, in order. Move a report up or down, remove it, or paste report ids (one or many) into **Add reports by id**. A report already being fixed somewhere else waits in the queue until it is free. |
| **Recent runs** | The last 7 days: runs, PRs opened, no change, timeouts, errors, and failures of the machine (infra) kept apart from failures of the code. |

A lane's **mode** says what it does:

| Mode | What the lane does |
| --- | --- |
| Fix reports and follow-ups | Its queue first, then the worst open reports down to its **Takes** floor (none at all with **Queue only**); a draft PR for each. It fixes a group of duplicate reports once: it takes no report while another report in its group is being fixed, and one report per group at a time |
| Review follow-ups only | Fixes what Opus asked for on PRs a local agent opened |
| Resolve merge conflicts | Merges the base branch into this repository's PRs that wait in the merge queue for a conflict agent. The agent may change only the conflicted files; anything else is refused. It counts toward the 2 conflict agents a PR may have, cloud and local together |
| Audit the code, screen by screen | A model proposes bugs; the machine files only those its own check reproduces, at most 12 an hour per app, into a fix lane for the same app on that machine |
| Run skill runs | Only the rounds of skill runs started on Spend credits with **Run on** set to this lane |

**One machine at a time.** Lanes are grouped under their machine: its name, online, offline or revoked, and how many lanes are paused. Two machines with the same name show a short id after it, such as `overseas-ci (id 2818ae7d)`. Each machine has one action: **Resume all N paused lanes** while any lane is paused, otherwise **Pause all lanes** (and **Pause all** beside Resume). It asks first, changes every lane on that machine in one step, records each lane in the audit log, and shows the result under the machine's name: which lanes changed, which were already so, which are still set to drain, and each lane left as it was with why. A lane whose stop date passed is not resumed: clear or move the date in its settings first. You change only lanes of apps where you are more than a viewer. A revoked machine has no action. Lanes of revoked machines are hidden; **Show N old lanes** lists them.

**Takes: Queue only (nothing new).** The lane takes only reports someone put in its queue, never a new report on its own, whatever its severity. Mushi Mushi enforces it when the machine asks for work, so every CLI version obeys it. Use it for a lane that should finish a chosen list (critical only still takes a fresh critical report).

**Takes: Captures only (no code).** The lane runs Screen scores captures and first visit tests, and never fixes code: it claims no report, and no report can be sent to it. Mushi Mushi enforces it when the machine asks for work and again when a claim is stored, so every CLI version obeys it. Use it for a machine that drives an emulator but runs coding agents without a sandbox: the rest of your machines keep fixing the same app. Reports queued before you switched stay on the card: **Move all** asks first, then sends them to the end of another lane of yours for the same app, where each one says where it came from and why. A revoked machine's lanes offer the same button, since their queues never run. A queued report that already has an open fix PR says so on its row ("waits: PR #N is open"); the lane takes it once that PR is merged or closed.

A lane change reaches the machine at its next heartbeat, within a minute. The machine opens no port: it asks Mushi Mushi for its settings, and the settings are values (a model id, a number, a date), never a command or a path. Viewers can read this tab but cannot change it.

Each machine also shows its **Sandbox**: **on** (agents and the code they write run in a sandbox with no access to the machine's files or keys, and reach only allowed hosts), **off** (turned off in the worker config; its lanes still take code work, and the card warns that agents can read the machine's files), **missing** (no working sandbox, so no lane takes work; the line says why) or **not reported** (an older CLI; it takes captures only until you update it). See [How local agents are isolated](/security/local-agents).

### When a worker stops doing useful work

Anything that stops a worker from fixing bugs is listed at the top of the tab, worst first, and never folded away. An **agent space** is one coding agent running at a time; each machine allows a set number at once (**Agents at once** in its limits). When every space is taken, other lanes wait.

| Problem | What you see | What fixes it |
| --- | --- | --- |
| Worker key | The machine's key has an end date: from 7 days before, the date; after it, **Access ended on** that date | A new key: see [When a worker key ends](#when-a-worker-key-ends) |
| Machine offline | No heartbeat for 3 minutes; how long, and how many queued reports wait | The command that shows the worker's service and its last log lines on that machine |
| Stuck run | A run has held an agent space for over 45 minutes: its stage (getting the repo ready, the coding agent, the repo's **commit hook**, its **pre-push hook**, opening the PR), how long it has been in that stage, and its last few log lines | **Stop this run**, open the report, or the command that finds it on the machine |
| Waiting for an agent space | Lanes waited over 15 minutes, with the runs that hold the spaces and in which stage | Stop the stuck runs, or let the machine run more at once |
| Cursor account | The account check said another account, signed out, not installed, or did not answer in time (with the load on the machine). On a worker with several Cursor accounts, **Who pays** replaces this: see [Several Cursor accounts](/sdks/cli#several-cursor-accounts-on-one-worker) | **Switch account** (the machine's owner signs it in as the right account from the console: it finishes its runs, then shows a Cursor sign-in link), **Re-check the account**, or the command to sign in on the machine |
| GitHub sign-in | `gh` is not signed in on the machine, so no branch can be pushed | `gh auth login` on the machine |
| Machine waiting | Low memory, the GitHub API quota or a sign-in has held the machine for over 5 minutes | The command that shows what uses the memory or the quota |
| Machine overloaded | Load of 2 or more per core: checks and git hooks time out | The command that lists what runs there |
| Git hooks failing | Two or more runs of a lane failed in the repo's own commit or pre-push check in 24 hours | **Pause this lane**, open the latest report or PR |
| Run outside the worker | A `mushi work` run that no worker claims has run for over 45 minutes: a script started it, so its stage cannot be seen or stopped here | Move that machine to `mushi worker install` |
| Credits idle | No agent has worked for 2 hours while Cursor credits expire within 7 days, with what blocks the work | Open Workers, or Spend credits |

The same problems show above the Pipeline tabs, in **Needs you** on Home (for that app), as "credits idle" on [Spend credits](/admin/credits), in `mushi worker status` and in the MCP tool `get_worker_status`.

**Stop this run** (the app's owner or an admin, or the machine's owner; asks first, and is recorded in the audit log) ends the run's claim at once, so the report is free again: the next lane or a cloud agent can take it (it is not put back in a queue). The machine stops the agent, and a git hook or test that is running, at its next heartbeat, within a minute, and commits or pushes nothing more. With a `mushi` older than 0.54, a git hook that is already running keeps its agent space until git's own time limit (25 minutes); the flag stays up as "a run that was stopped still holds an agent space" until it ends, with the command to end it on the machine. A review follow-up is not a claim: pause its lane and end it on the machine.

Log lines are cleaned on the machine and again by Mushi Mushi before they are stored: no keys, tokens or paths, e-mail addresses masked, and no lines a compiler quotes from your code. A machine whose Mushi Mushi CLI is older than these checks says so on its card instead of showing a problem.

### Send to my local worker

On a report's page, on a pipeline group, and on **Reports** when you select rows from one app, **Send to my local worker** puts the reports at the end of one of your lanes for that app (up to 50 at a time). A queued report goes whatever the lane's **Takes** floor says: you chose it. While a lane holds a report, no cloud agent is sent to it, and the lane does not take a report a cloud agent is already working on.

### Create a worker key

A worker key can only take reports for its lanes and record their fixes. It cannot merge, change settings or read keys. **Create a worker key** makes one for the apps you pick and shows it once; pass it to `mushi worker install --key-stdin` on the machine. `mushi worker install` can also make one with your CLI login. Revoking a machine here revokes its key, and the worker stops at its next heartbeat. A key no machine uses (made and never installed, or left when a machine was set up again) is listed under **Worker keys no machine uses**, with its own **Revoke**.

### When a worker key ends

**Expires in** gives a worker key an end date. The machine's row on the **Workers** tab shows it. In the last 7 days it is also a problem at the top of the tab and a row in **Needs you** on Home. A key made for a week or less is announced in the second half of its time. After the date the machine takes no reports, and its row says **Access ended on** that date.

Mushi Mushi never renews a key or makes it last longer. To go on with the machine:

1. Click **Create a worker key**, tick the same apps and copy the key.
2. Put it in place of the old one. On Linux and WSL2 the key is a file. Run this in bash as the user the worker runs as; it asks for the key, so the key stays out of your shell history:

   ```bash
   read -rsp 'New worker key: ' K && (umask 077; printf '%s\n' "$K" > "${XDG_CONFIG_HOME:-$HOME/.config}/mushi/worker.key"); unset K
   ```

   If the worker's service sets `MUSHI_WORKER_KEY`, change it there: it is read before the file. On macOS and Windows the key is in the OS keychain. Run the `mushi worker install` command you used the first time, with all of its lanes and with `--key-stdin`.
3. Restart the worker, for example with `systemctl --user restart mushi-worker.service`.
4. Within a minute or two the machine reports again on its old row, with its lanes, limits and models as they were. A lane for an app you did not tick is refused. The activity log says which key the machine changed to.
5. The old key is now listed under **Worker keys no machine uses**. Click **Revoke** there. Until its date and until then the old key still works, but Mushi Mushi cannot show it again: to be able to go back, copy the file before step 2.

The row is kept only when you made both keys yourself. With a key someone else made, or after you revoked the machine, it shows up as a new row with default settings.

Do not run `mushi worker install` on Linux or WSL2 only to change the key: it writes the list of lanes anew from the options you give it.
