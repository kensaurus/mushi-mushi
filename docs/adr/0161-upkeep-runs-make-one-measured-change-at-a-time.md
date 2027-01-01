<!-- SPDX-License-Identifier: CC-BY-4.0 -->
# 0161. Upkeep runs make one small, measured change at a time and end in one pull request

Status: Accepted for a trial on this repository only (2027-01-01). The owner asked the agent to decide; three
independent reviews agreed. Upkeep stays off for every other app until the trial is judged.
Trial: from 2027-01-04, unused code only, at most 10 jobs, one pull request, a person merges. Packages published to
npm are left out: what is unused here may be used by someone else. It ends when 10 jobs are done, 3 of 10 are
thrown away, a merged change breaks anything, or its pull request waits 7 days.
Date: 2026-12-24
Serves promise: N4, N6 (ADR [0131](0131-the-experience-promise-and-seven-promises.md))
Extends: ADR [0042](0042-skill-runs-apply-a-catalog-skill-round-by-round.md) (skill runs), ADR
[0048](0048-local-workers.md) (local workers, claims), ADR
[0080](0080-each-app-on-a-worker-picks-its-coding-agent.md) (which agent a lane runs), ADR
[0087](0087-local-coding-agents-run-in-a-sandbox.md) (the sandbox)
Related: ADR [0044](0044-release-trains-batch-approved-fixes.md) (release trains), ADR
[0082](0082-already-fixed-needs-proof.md) (proof that something is done), ADR
[0145](0145-audits-file-no-faster-than-the-app-closes-bugs.md) (filing), ADR
[0154](0154-files-that-steer-agents-and-keys-wait-for-a-person.md) (files a person reads)

## Context

Code gathers unused functions, copies and backlog rows that were done long ago. A skill run (ADR 0042) can
already work on such things, but a person has to start each one, its scope is a sentence, and every round is
a pull request of its own that someone has to read.

Two things we learned from the runs so far:

- Rounds whose result a tool can count (unused code, accessibility faults) were merged far more often than
  rounds about layout or design, where the result is a matter of taste.
- A tool's word alone is not enough to delete code. "Unused" files can be called from outside the
  repository, and an automatic fix can break tests.

So upkeep needs a list made by a tool, a small change made by an agent, and a program that checks the change.
It also has to work for anyone who uses Mushi Mushi: on a server of their own, with another language, with
no Cursor account, no AI key and no Slack.

## Decision

### 1. An upkeep run is a skill run that collects

- `skill_runs` gets a second `kind`: `scope` (today's runs, unchanged) and `upkeep`.
- **One round is one job is one commit.** A job names one item on a tool's list: one unused export or one pair
  of copies.
- **One run is one branch.** Each accepted commit builds on the one before it, so the branch of the last
  accepted job holds them all. When the run ends it becomes the branch `mushi/upkeep/<run>`.
- **Every run ends in one pull request of its own**, with release trains (ADR 0044) and without. It opens when a
  person presses, 7 days after the first accepted job, or when the run is full: at 15 accepted jobs with trains;
  without them at 5 jobs or 400 changed lines without tests. Nothing is opened while upkeep is off for the app.
- **One press takes it along.** Where a person sends the app's fixes to the merge queue, upkeep is one line of
  its own ("12 upkeep changes, 480 lines"). Saying yes closes the run, opens its pull request and
  queues it for that person. From there it rides in the next train like any other fix. Without that yes it is
  never queued.
- **Upkeep never holds a fix back.** An open upkeep pull request takes no place in the limits that make new fixes wait.
  It is merged into a train last, and is the first to stay behind when the train
  is full. Conflicts keep it out. When the checks of a train with upkeep fail, the train goes again without it
  first; only then does the usual search among the fixes begin. A pull request that takes out assertions (ADR 0083)
  stays out before a train is put together, and its row says why they left. A person sends upkeep on for
  the commit they saw: the press names it, and one that names another commit is refused. The row of the queue keeps
  who sent it on (`queued_by`) and for which commit (`head_sha`). With any other commit, also when the queue merged
  the base branch in, and after a red train, `queued_by` is empty and the row waits until a person sends it on again.
  Nothing reads this from the text on the row, which many places write. Undo after Remove gives back what was
  there and is no press. A train without upkeep works exactly as before.
- **Four ways to close a run**: with a pull request, with the next release, "I merge the branch myself", or drop
  it. A person can change the choice until the pull request is open. "With the next release" closes the run with
  its own pull request, reads the jobs again when none can come in any more, and sends it on only if the last commit is
  the one the person saw. Otherwise the run stays closed with its own pull request. Only a person sends upkeep on: an AI
  agent's own account can close or drop a run and open its pull request, but not queue or merge it.
- With no accepted job a run ends without a pull request.
- **One run per app**, beside the five `scope` runs an app may have. The next one starts when this
  one is merged or closed, so upkeep never piles up work for the reader.
- Its pull request gets the AI review any fix gets, if the app has an AI key.
- **Only a person sends it on.** The run's `auto_merge` is off, and automatic merge (ADR 0035)
  and "Decide for me" (ADR 0055) leave upkeep alone: they neither queue nor close it.
- **No cloud agent works on it afterwards either.** Review findings, a failed check or a conflict in upkeep
  commits are shown to the person. No cloud agent and no worker lane gets them, and "Ask for changes" and
  "Start over" are refused for this pull request. A person changes its branch on GitHub, or closes it.

This changes one rule of ADR 0042 for this kind only: there each round is a report. Here the run files **one**
report (`source = 'skill_run'`), right after its pull request is open, already in Fixing with its fix attempt.
The report and the fix have the id of the run. That is how every other part knows that a fix is upkeep: it looks the
id up among the runs. A branch name, a label or a text on GitHub never decides it. When the lookup fails, the fix
counts as upkeep and is left alone.

Why: a job without a report is invisible to everything that hands out reports. No cloud agent, no spend-down
and no ranked list of a lane can pick it up, so upkeep can never move to a paid agent by accident. The Bugs
page does not fill up either. If the pull request is closed without a merge, the report is dismissed, so it does not
go back to the open bugs.

Upkeep fixes no bug anybody reported. So a merge sends no notice that something was fixed, and it is not counted as a
fix that worked, neither for a bill nor for "your first fix".

**The pull request.** The scheduled function that works on skill runs opens it. On GitHub it creates the run's branch at
the last accepted commit, opens the pull request, and, when the app lets its machines' pull requests be ready, marks it
ready and gives it the label `mushi-upkeep`. It pushes no commit, moves or deletes no branch and merges nothing.

- It uses the app's own GitHub connection, never the server's token: a GitHub App with the right to write contents and
  pull requests, for this one repository. A personal token that somebody stored cannot be narrowed down like that.
- The run's branch may hold exactly the accepted commits, in their order, on top of the default branch. Commits that
  only a machine vouched for are read by the server first. Anything else: no pull request, and the page says why.
- What it does is written down on GitHub and in the tables, so after a crash the next look goes on from there. There is
  never a second pull request.
- A branch or a pull request with the run's name at another commit is left alone.
- The proof is about one commit. When somebody pushes to the pull request later, the page says that the proof does not
  cover it.
- Its text lists each change with its commit, says what the server read and what was "checked on your machine", the
  places to look at, and how to take it back. Names and paths in it come from a machine, so they stand in code spans only
  and cannot mention anybody, close an issue or name a report.
- To take upkeep back: before the pull request, drop the run; after it, close it; after the merge, revert it.

### 2. The list comes from tools and stays a list

- `mushi code-health find` runs on the person's machine. With `--send` it gives the list to the app, per item: tool, rule, file, line, name and
  size, and for an item left to a person the one name that says why. **Never code.** A copy is identified by a hash that is made on the machine. Each unused name is an item
  of its own, so that "leave this one alone" survives other changes to its file.
- **A name that its own file still uses is listed, but is no job.** Only its `export` is unused, and dropping that
  removes nothing. In five measured projects that was between a quarter and three quarters of the unused
  names.
- Built-in readers in the first version: Knip (unused code) and jscpd (copied code). A reader uses the tool the repository already has. It downloads nothing, and it says which
  tool is missing.
- **The built-in tools run with the project's own words.** `readers` in `.mushi/upkeep.json` gives Knip and jscpd
  their extra words, such as `--config`. `prove` makes the list the same way as `find`. A tool that is there and
  fails makes no list at all, so a crash never looks like "nothing left".
- **Any other tool works too.** The project's settings name a `find` command that prints the same few fields, so
  a Python or Go project brings its own. It has to be a command, because the check after the change runs it
  again. Items sent once from a file (`--from result.json --send`) are listed for the person and never given to an agent.
- Items are stored as gate findings under a gate of their own, `upkeep`. The Code health page counts only the
  newest `code_health` run and calls every row in it a large file, so the two must not share a gate.
- Each item has a `finding_key` without a line number. "Leave this one alone" is remembered by that key and
  still counts after the next run of the tool. A tool that finds nothing also stores a run, so "zero" is
  different from "not looked".

**How the next job is chosen** (a fixed rule, no model): the largest gain first within a kind; unused code
before copies. Skipped are items a person left alone, items tried in the last 30 days,
items larger than the limit, items in a file that an open fix of Mushi Mushi changes, and files on the "never
touch" list. Each entry that is passed over says why.

### 3. Two ways to do a job, one way to check it

| | Your own agent | A local worker |
| --- | --- | --- |
| Who asks | Claude Code, or any MCP client, on a schedule the person sets there | `mushi work --daemon`, when the lane has no bug to work on |
| How | MCP `get_next_upkeep_job` and `finish_upkeep_job` | the claim route, new claim kind `upkeep` |
| Where the agent runs | in the person's own session, with their permissions | in the sandbox (ADR 0087) |
| Sign-in to the AI | the person's own; Mushi Mushi never sees it | as today |

Both use the same commands on the machine. `<job>` is the number of a job of the open run, or a file that describes one:

1. `mushi upkeep open <job>` checks out the exact commit the job starts from, in a folder of its own, and looks
   whether the item is still there: an unused name still stands in the code of its file, or the files of a copy
   still exist. That reads a few files. It installs nothing and runs nothing from the repository. Item already
   gone: the job ends, no agent runs. For copies the finder in `prove` says whether they are still copies.
2. `mushi upkeep send <job>`, after the agent, checks the limits on the diff, makes the commit and pushes it to
   `mushi/upkeep-job/<run>-<n>`. `finish_upkeep_job` then gives this commit to the server, with the key that holds the
   job, and the job is `awaiting_proof`.
3. `mushi upkeep prove <job> <commit>` installs what the project needs and runs the tool, the type check and the
   tests, on the start commit and on the job's commit, and reports what it measured. Tests already red on the
   start commit: the job goes back, with that reason.

`finish_upkeep_job` gives the commit, or the reason why nothing was changed. The server accepts a commit only
with the report from `prove`, which sends it itself. Without MCP, `mushi upkeep next` takes a job, `send` gives its
commit to the server, and `mushi upkeep give-back <job> --reason <code>` gives it back: the same calls and the same
checks. A key that asks for a job while it has one gets that job again, so a lost answer never uses up a second. The steps stand in the description of `get_next_upkeep_job`. The
names and paths in its answer are marked as data.

- **`prove` may run on another machine**: a build server, a second computer, a CI job. It needs the repository
  and a key of the app, and no sign-in to any AI. So a small laptop can do the change while a larger machine does
  the installs and the test runs. For a job in a file, `prove <file>` does step 2 as well. A proof names the commit, not
  the hold: a job that changed hands has no commit or another one, so an old proof is refused. `send` and giving a
  job back need the hold and the key that holds it.
- **The run waits for the proof.** `awaiting_proof` is its own state, for up to 24 hours, and the next job starts
  only after it, because it builds on this commit. The page names the command to run and the commit. After 24
  hours the job goes back.
- **The start commit is measured once.** The numbers after an accepted job are the numbers before the next one.
- **The project's commands run without keys.** `prove` runs them as the person, with no Mushi Mushi, GitHub or AI key
  in their environment; `--pass-env` names what an install needs. It starts them as lists of words, not through a
  shell.
- **The commands come from the repository, never from the server.** `.mushi/upkeep.json` holds the
  install, `find`, type check and test commands, the words for the built-in tools and extra "never touch" paths. It is read from
  the start commit, so a job cannot change the commands that check it. npm, pnpm and yarn projects need no
  install command. Without the file, the CLI proposes
  what it finds in the project and the person saves it. No test command: no jobs.
- **The task text is written by the server from its own words**, the item's kind and its place. It holds no
  text from a report and needs no skill catalog. File names and names in code must match a plain pattern, or
  the item is only listed.
- **Upkeep has its own short agent contract**: keep the behaviour, change only what the item needs, answer
  "nothing to do" with a reason when the tool is wrong. The rule "write a failing test first" does not fit a
  change that keeps behaviour, so the red-green check is replaced by "the same tests pass before and after".

**Claude sign-in.** Anthropic does not let other products offer Claude sign-in, pass requests through a
person's plan, or collect or store the sign-in ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).
So the main way is that the person's own, unmodified Claude Code asks for the job. On this way Mushi Mushi never
asks for, reads, sends or stores a Claude sign-in or token. Upkeep adds no new handling of sign-ins to the
worker either; ADR 0087 stays as it is.

### 4. Limits that a program enforces

| Limit | On the machine (`send`, `prove`) | On the server (reads the commit from GitHub) |
| --- | --- | --- |
| 100 changed lines per job, added plus removed, without tests; 100 more in tests | yes | yes |
| 15 jobs per run; with a pull request of its own 5 jobs and 400 changed lines | - | yes |
| At most 8 files per job | yes | yes |
| Only the item's files, files that import them, their tests, comments or docs that name the item, and for copies the place that takes in the shared code, if it only gains lines | yes | no: stores the list of changed files |
| No file deleted, unless the item is that file | yes | yes |
| Nothing hidden instead of removed: an unused item's definition is gone, not only its `export`; the same files hold no other copy; no new comment that tells a tool to ignore something or marks code as public | yes | the comments: yes; the rest: no |
| Existing tests stay: none removed, skipped or loosened, see below | yes | yes |
| No change to the settings of the tools that check: finder, type check, test runner, lint | yes | yes |
| Never touch: everything ADR 0154 calls high risk (sign-in, payments, stored data, migrations, CI, agent and editor settings, keys), `.mushi/`, and the person's own list | yes | yes, except the person's own list |
| The item's file imports or exports no name after money, sign-in or deleting, see below | yes | no: takes the mark from the list |
| One commit, whose parent is the last accepted commit | yes | yes |
| The item is off the list, the total did not grow, and nothing new of the job's own is on it: no unused code under another name, no changed copy in the same files | yes | no: takes the machine's numbers |
| Type check and tests pass, before and after | yes | no: takes the machine's result; the app's CI runs on the pull request |
| One job at a time per app | - | yes, by a unique index |
| At most 3 jobs in 24 hours per app (1 to 50) | - | yes |
| Three failed jobs in a row: no more jobs until a person has looked and closed the run. "Nothing to do" is no failure | - | yes |
| How much of the AI plan is used | not in the first version, see 5 | no |

**Where the numbers come from.** They are starting values, and measured jobs decide them, not this text. A run of
jobs on real repositories was going on when this was written. Before the ADR is accepted, its finished and
proven jobs replace the values here. What the 64 changes made so far show, thrown-away ones included:

| Kind | Changes | Changed lines without tests | Of those not moved | Fits 100? |
| --- | --- | --- | --- | --- |
| Unused code | 13 | 11 to 99 | the same | yes |
| Copied code | 12 | 55 to 167 | counted in full | all but one |
| One piece taken out of a large file | 39 | 162 to 1,039 | 5 to 67 | only without the moved lines |

- So 100 lines fits the kinds of the first version. The limit belongs to the kind, not to upkeep as a whole.
- For a piece out of a large file, moved lines are counted apart. A line counts as moved only in a block of at least
  three lines that stands in the same order on both sides, so equal lines by chance do not count. All 39 fit 100
  lines that way; one moved more than 1,000. Three also added a comment that hides code from a finder, and the
  rules caught them.
- A job that ended before an agent did anything, because the item was gone or is for a person, does not count as a job
  of the day. A project that was red before the change does not use up the item's turn.
- 15 jobs in a run, 5 in one pull request, 3 a day and 30 days of rest after a failed try are not measured yet.

**Tests.** Lines may be added to a test, and import lines may change. Lines may be removed for one reason only: an
unused-code job may take out what tested the removed item. Every assertion it takes out uses that item, or stands
in a test that uses it and leaves whole. A test file goes only when that is true of all its assertions. The first
four unused-code results all did this: they took out the tests of the removed code and nothing else. A plain "tests
only gain lines" would have refused all four.

The same word is not enough, since an item can be called `get`. In JavaScript, TypeScript and Python it has to be the
name this test imports from the item's file. In other languages it has to stand on its own or behind the name of its
file. A test file that could not be read loses nothing.

**ADR 0083 stays as it is.** The merge rules hold every change that removes assertions, upkeep too. Upkeep only adds
the reason in one sentence, so a person can decide quickly: "3 assertions removed, all of them test `x`, which this
change deletes." The person answers it together with the question a release asks anyway.

The checks:

- The server never trusts the agent's words for anything in its own column. A refused commit stays on its job
  branch; nothing builds on it.
- **Backlog rows are no jobs in the first version**, see "Later". The rules for one are in the code, behind the
  same switch that keeps large files out: a job may only close a row that is already done. It writes the commit
  beside the row, and the program checks that the commit is on the main branch, is newer than the row and changes a file the
  row names (ADR 0082). Every other row has to stay as it is. No code changes, so `prove` installs and runs
  nothing for it. The commit is evidence that the work was touched, not that it is complete: the person who reads
  the pull request decides.
- The path rule is the server's own (`quality-gate-risk.ts`). The CLI gets a byte-identical copy of it and of the
  files it reads, with a test that compares them. It does not know every finder's and test runner's settings
  file, so upkeep has a list of its own for those.
- The path rule is strict on purpose: server functions, dependencies and anything named after money or sign-in
  are left to people. Items there stay on the list, marked "for a person". It costs some harmless ones: of
  the 25 unused-code and copied-code changes above it would have left five to a person.
- **Names say what a path does not.** Code about money is often in a file called something else. So an item is also
  left to a person when its file imports or exports a name with one of those words in it as a whole part:
  `cardPayment` and `CARD_PAYMENT` have "payment" in them, `repayments` has not. The words are those of the path
  rule without "session", "role", "permission" and "crypto", which are in harmless names too, plus words for taking
  data away: delete, deletion, erase, erasure, purge and wipe. A project adds its own with `neverTouchWords` in
  `.mushi/upkeep.json`. Only the machine sees the code, so `find` marks the item, `open` gives it back, and
  `send` and `prove` refuse a change to it.
- **Who uses the file stops nothing, but the reader is told.** When a file that imports the item's file has such a
  word in its path or its names, the pull request says "Used by: `<file>`, which has "payment" in it. Please look at
  that place.", for at most three files. Stopping there too would have left 29 of 43 good changes to a person.
- What is known about this rule: it catches the three changes of the first run that a person threw away because of
  where they were, and those three are also what it was made from, so they prove little. It stops 7 of 43 good
  changes, and 18% of 950 items on the lists of eight apps, between none and 27% per app. It does not see code that
  says nothing in its names, a use through a file that only passes the code on, or, for the "Used by" line,
  languages other than JavaScript, TypeScript and Python. Such files belong on the project's own "never touch" list.
  After ten more changes that a person threw away it is measured again.
- `open`, `send` and `prove` compare commits, never the folder, and turn git hooks off. `prove` repeats every limit
  itself before it installs or runs anything, because it may run on another machine.
- **GitHub does not answer** is not the same as no GitHub connection. While the server cannot read a connected
  repository it gives out no job and decides nothing about a commit; the job stays with its holder.
- With **no GitHub connection** the server cannot read the commit. The job then says "checked on your machine
  only", and no pull request is opened for you: the console names the branch that holds all accepted changes.

### 5. A worker that runs Claude Code stops before the plan is used up

- **In the first version nothing reads the plan.** Workers run upkeep on Cursor, and with your own agent the daily
  number of jobs and the person's own schedule are the limit, and the page says so. The table has
  columns for the two settings of the plan; no route shows or takes them until something reads them. The next step for your own agent is that
  `mushi upkeep open` asks the person's own Claude Code for the report on the same machine.

What follows is how it works once a worker runs upkeep on Claude Code:

- Before each job the worker asks Claude Code itself for its usage report, by sending `/usage`. The Agent SDK
  reference documents it ([`SDKUsageReport`](https://code.claude.com/docs/en/agent-sdk/typescript#sdkusagereport)): one row per
  limit, with percent and reset time.
- **No reading, no upkeep.** An API key, a cloud provider or a token without the right to read the plan gives
  no report, so upkeep cannot land on a bill that way.
- Default: upkeep runs only in the last 48 hours before the weekly reset, and only while the weekly and the
  session limit are both under 80%. The person can change the number and allow the whole week. The numbers
  belong to the account, not to upkeep: other work counts too.
- The type is marked experimental and may change. A shape the worker does not know is "no reading".
- **What was measured (step 0).** Claude Code 2.1.358 with an ordinary sign-in on the machine gives the report
  before the first job, without a model call: no tokens, no cost. During a job, the output of `claude -p` also
  carries the weekly share, but only after the first answer.
- **Not measured: a run inside the sandbox.** The documentation says a setup token gives no report by default, and
  that is what the sandbox uses. Until a reading there is proven, workers do upkeep only on lanes the person has
  set to Cursor, inside the limits that account already has.

### 6. What is stored

One additive migration, `20261226100000_upkeep_runs`. The way back is a file of its own that never runs by
itself: `packages/server/supabase/scripts/20261226100000_upkeep_runs.rollback.sql`.

- **`skill_runs`**: `kind` (default `scope`; an upkeep run has `skill_slug = 'upkeep'` and the scope "whole
  repository"), `run_on` (`lane` or `own_agent`), `base_sha`, `head_sha` (last
  accepted commit), `branch`, `sealed_at`, and how it ends and who said so (`end_as`, `end_by`). A unique index allows one open `upkeep` run per app. An open upkeep run has the status `collecting`,
  not `active`: every older server works only on `active` runs, so it cannot pick an upkeep run up by mistake.
  Closing a run for new jobs (`sealed_at`) is refused while somebody works on a job. A job whose time ran out is
  given back in the same step, and how the run ends is written with it.
- **`skill_run_rounds`** (new, one row per job): run, app, number, item, `finding_key`; state (`held`,
  `awaiting_proof`, `accepted`, `machine_only`, `refused`, `nothing_to_do`, `given_back`); start commit, commit,
  job branch, reason.
  - Who holds it: a worker claim **or** an API key, never both, with `held_until` (45 minutes while the change is
    made, 24 hours while the proof is owed) and a `hold_id` that is new at every hold. Whoever held the job before
    has an old one and is refused, also when it is the same person. Members cannot read it in the table.
  - Two kinds of evidence in two columns. `server_check` is what the server read in the commit: lines, files, removed
    test lines. `machine_proof` is what a machine reported: the tool's numbers, type check, tests. The database allows
    `accepted` only with both. A job the server could not read ends as `machine_only`, shown as "checked on
    your machine". The key that gave the proof is named beside it. Neither replaces CI or an approval.
  - Names, paths, reasons and proofs come from outside, so each has a length limit in the table.
  A unique index allows one job per run that is held or awaits its proof.
  Members of the app can read it, only the server writes it, like `skill_runs`. It holds no code.
- **`work_claims`**: kind `upkeep` and `skill_run_round_id`. Claims without a report exist already
  (`conflict`, `audit`, `capture`), so heartbeat, lease, stop and the Workers page work as they do now.
- **`work_hosts.takes`**: the value `upkeep`.
- **`gate_runs.gate`**: the value `upkeep`. **`gate_findings`**: `finding_key`. The list is work somebody may do,
  not problems, so every place that counts checks or findings leaves this gate out, and a test finds new places.
- **`project_settings`**: upkeep on or off (default off), item kinds, who runs it, jobs per day, stop percent,
  "last 48 hours" or "any time".
- Letting a worker do more needs the check of ADR 0144 (`upkeep_worker` in `setting_marks`): choosing the worker, also
  while upkeep is off; turning upkeep on while the worker is chosen; and more jobs a day for it. The change names the
  number of jobs a day, and the check is good for that number only. It is saved only over the values it was judged on,
  so two changes at the same moment are judged one after the other. An agent's account is refused; a person without an
  authenticator can save, and it reads "not verified". Turning off, fewer jobs and the own agent never ask.

A job whose time ran out goes to the next one who asks, in one statement and without a scheduled job. After a
second time the item waits 30 days.

A worker's running claim is what shows that a job is its own: `send` and giving back ask for that claim, for the
machine's key and for the hold. When the claim ends, the job goes with it. A worker that went silent leaves its job to the
next one who asks; a commit it has already sent keeps its time, because any machine may prove it. A person who
stops the run, the job or upkeep ends both. A fault of the machine never counts against the item: `worker_failed`
when no agent had worked yet, which counts as nothing, else `worker_stopped`, which counts as a job of the day and
as one that failed.
Five `worker_failed` in 24 hours end the trying for that long, and the page says so. A commit that was sent stays
where it is when its worker goes away: the next claim on a lane makes only its proof, at most three claims per job.

On the machine the job goes the same way as on a person's (`packages/cli/src/worker/upkeep.ts`): the host reads the
commit, the limits and the project's settings from git; the install, the agent, the commit, the finder and the tests
run in the sandbox. The branch and the agent's text are made on the machine from the entry of the list, never taken
from the server. A lane whose Cursor cannot run gives the job back and never uses another agent for it.

Where each part runs on the server, by the room left in each function and the sign-in it already accepts:

| Part | Function | Sign-in |
| --- | --- | --- |
| Findings in, next job, send, proof, finish, give back (`/v1/admin/projects/:id/upkeep/…`) | `api-repo`, beside the skill-run and Code health routes | an app key (`mcp:write` or `worker:run`), because a job belongs to the key that asked for it. A person in the console can stop a job without its hold |
| Turn on, settings, close a run | `api-repo` | console session |
| "Leave this one alone" | the route that dismisses any finding, where it is today | console session |
| "Put it back", for that entry in every list of the app | `api-repo` | console session of a person, not of an agent's account |
| The list and the numbers for the page | `api-repo` | console session, or an app key with `mcp:write` or `worker:run` |
| A worker's claim, renew and done (`/v1/worker/claim…`) | `api-more`, where they are today; only the choice "is there an upkeep job" is added, and its size is measured before the worker step is built | `worker:run` |
| The run's pull request, its report and its place in the queue | `skill-runs` (scheduled, and right after a person closes a run) | service |
| Merging it, alone or in a train | `merge-queue`, like any fix | service |
| `get_next_upkeep_job`, `finish_upkeep_job` | `mcp` (hosted) and the npm package, both calling `api-repo` | app key |

`api` and `api-more` get no upkeep route. An app's SDK key is public, so every upkeep route refuses it, also for
reading.

### 7. Older versions and servers

- An older worker never gets an upkeep job, because it does not send `takes: upkeep`. The settings come with
  the claim, beside the lane's settings. A new lane setting or guard would make older workers refuse the whole
  answer (ADR 0048, ADR 0080).
- A newer CLI or MCP package on an older server says "This server has no upkeep yet. Update it." and changes
  nothing.
- Turning upkeep on or changing its settings needs a console session. An API key can fetch and finish jobs of
  an app that has it on (`mcp:write`; a worker with `worker:run`). None of the upkeep routes merges. Merging with
  a key keeps its own scope and a person's approval, as today.
- Every waiting state names the next step in the person's own terms: "No test command yet: add one to
  `.mushi/upkeep.json`", "Knip is not installed in this project", "Waiting for a proof: run `mushi upkeep prove 12 3f2a91c`
  on a machine that can run your tests", "Its 3 changes go out in one pull request".

## Later, not in this version

The owner asked for four more kinds by name. Each waits for something specific:

| Kind | What the first version does | What the rest waits for |
| --- | --- | --- |
| **Large files** | nothing, unless the running jobs change that | the proof of the jobs that take one piece out of a file. If they pass, this kind moves into the first version, with a line limit that counts moved lines apart |
| **Backlog** | nothing; the reader and the proof for closing a row are in the code, switched off | a list in which at least half of the rows are really done, see below. Rows that need new code wait for a "done when" in the row that a program can check |
| **App size** | nothing | a build before and after on the proving machine, compared per file. Removing a package also changes a file from the "never touch" list, so it needs a rule of its own |
| **CI** | nothing | measuring and proposing can come next: which jobs take longest and fail most. The change itself stays with a person, because a wrong one can switch off a safety net |

**Why backlog rows wait.** The reader lists an open row when it names a file that has changed since the row was
written. That was compared with the backlogs of three projects, where an agent had read every row and its "done" had
been checked again:

| | Rows |
| --- | --- |
| The reader lists | 475 |
| Of those, known to be done | 7 |
| Done, but not in the reader's list | 11 |
| Look done but are not, and in the reader's list | 4 of 4 |

- By these numbers, nearly every job would end in "nothing to do", and the four are rows an agent could close by mistake.
- The limits of these numbers: 7 is a minimum, because nobody checked the rows the agent called open. They compare
  lists; no backlog job has run.
- What a list needs: proof for each thing a row asks for, none from code alone for rows that need a device, live data
  or a look at the screen, and a second reading that tries to prove the first one wrong. Reading the rows may have to
  be the first step of the job, with a list that a person confirms.

- **Letting such a change through without the hold of ADR 0083.** That is a question for the owner, with numbers from
  real runs: how many upkeep changes were held for removed assertions, and how many of those were fine.
- Upkeep by cloud agents: the checks before and after the change run on a machine the person controls.

## Rejected

- **A second engine for upkeep.** Runs, claims, review, queue and trains exist (ADR 0042, 0044, 0048).
- **A pull request per job.** One CI run, one review and one question for 15 changed lines.
- **The run's bare commits as a member of a train, without a pull request.** Reviews, checks, the page of a fix, undo
  and the merge rules all hang on a pull request. Each would need an exception, and one that is missed merges
  something nobody could look at. The person still gets one question: the pull request rides with the release.
- **Proof only on the machine that makes the change.** Shuts out everyone whose computer cannot run the whole test
  suite, and nothing is gained: the numbers come from a person's machine either way.
- **A report per job.** Needs an exception in every place that hands out reports; one that is missed sends
  upkeep to a paid agent.
- **The tool's own automatic fix.** It can hide an item from the list without removing any code, and it does
  not know who calls the code from outside.
- **Mushi Mushi starts Claude Code with the plan of somebody else, or keeps the sign-in.** See 3.
- **Limits only in the prompt.** An instruction is not a limit.
- **Commands sent by the server.** ADR 0048: a server that can send a command can run code on the machine.

## How it is built

Each step is one commit with its own test, on master after the release that is being put together now. The rules
come first and are tried on real commits; anything stored or public comes after one real job has gone all the way.

0. **Measure, no code.** Done for the machine (see 5). Open: the sandbox, as soon as one has a sign-in.
1. **Rules** (pure, the same file on the server and in the CLI, with a test that compares them): limits, tests,
   "never touch", choosing, when a run closes, task text and contract. The diff reader is the one the merge rules
   use (`fix-verify.ts`), moved into a file of its own. Tests: every row of the table in 4, and the commits of the
   trial and of the running jobs, replayed.
2. **CLI `upkeep open`, `send` and `prove` with a job from a local file**, and one real job from start to end with
   Claude Code. Tests: each limit in a real small repository, `export` dropped or an ignore comment added instead
   of a removal, a weakened test, changed commands, a project without npm, red tests before the change, item
   already gone, proof in a second checkout.
3. **CLI `code-health find`**: the readers and `--from`; the backlog reader and its proof stay switched off. Tests: fixtures per tool, no code in the output.
4. **Migration.** Section 6. Test: additive, both kinds of holder, unique indexes, read rights.
5. **Items in** (`api-repo`). Tests: empty result stored, "leave alone" kept, Code health numbers unchanged,
   unusual file names only listed, older server.
6. **Jobs** (`api-repo`). Tests: two callers at once get one job; a commit over a limit, with a wrong parent or a
   deleted file is refused; a proof from another machine; a proof for another commit; 24 hours without one; no
   GitHub connection; one app's key cannot reach another app's job.
7. **The run's end**: open one pull request, file one report, dismiss it when closed without a merge. One shared
   check, "is this upkeep", is asked by the merge queue, the trains, "Decide for me", the bookkeeping after a merge or
   a close, and the repair of bugs that are stuck in Fixing. `fix-verifier` and `review-followup` work only on agents they
   know by name, and upkeep is none of them. Tests: a crash after each step; no report before the pull request, one
   after, never back in the open bugs; each of those leaves it alone; a red train goes again without it; `scope` runs
   behave as before, and trains without upkeep write and call exactly what they did before.
8. **MCP `get_next_upkeep_job` and `finish_upkeep_job`**, in the npm package and the hosted server. Tests: same
   tool in both, older server, the answer needs no knowledge of Mushi Mushi.
9. **Worker**: claim kind (measured in `api-more` first), sandbox run, Cursor lanes; Claude Code lanes when step 0
   has a reading from the sandbox. Tests: a lane on Claude Code, an older worker and a machine without the sandbox get
   nothing. With Claude Code lanes: no reading, unknown shape, 80%, outside the 48 hours.
10. **Console**: a page of its own under Health, Upkeep. On or off, what waits, before and after numbers, "Leave this one
    alone", "Close this run". Tests: every waiting text, no Cursor, no AI key, own server.
11. **Docs and package notes**: one page "Routine upkeep", with the schedule for Claude Code, another MCP client
    and a worker, how to prove on a second machine, and what is checked where.

**Release order.** The migration first, then all functions, then somebody may turn upkeep on. The list, start, stop
and schedule of the skill runs that exist today filter on the new column, so they fail without the migration. An
older function that reads checks or findings does not leave upkeep out, so all of them come before the switch. The
way back is the other way round: the functions first, then the SQL of the rollback file.

Steps 1 to 8 are complete without 9: a person with Claude Code and a repository can use upkeep then.

## Consequences

- With release trains upkeep adds one line to a question the person gets anyway. Without that yes, and without
  trains, it asks once per run, at most once a week for a run that never fills up.
- The tests run once per job, and once more at the start of a run. A project with a slow suite can name a shorter
  command or prove on another machine.
- A release that carries upkeep is larger. Its reader sees the upkeep commits apart from the fixes.
- On the machine's side the proof is as good as the machine: whoever runs it could report a wrong number. It is
  their own repository, and the pull request's CI runs without them.
- If main moves while a run collects, the pull request can conflict. A person
  solves it, or closes the pull request. Its items rest for 30 days and then come back with the next list.
- A repository whose CI starts on every branch runs it for job branches too. The docs show how to leave out
  `mushi/upkeep-job/**`.
